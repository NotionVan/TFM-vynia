-- ============================================================
-- 014 — INGESTA DEL SYNC DE PEDIDOS (T42) + corrección manual (T57 base)
--
-- Normativa: docs/sync-produccion.md §3.3 (idempotencia por clave natural),
-- §5.1 (soft-delete simétrico, sin cola de aprobación), §5.2 (días con informe
-- fijado: NADA se muta; discrepancia_post_cierre), §5.3 (última escritura gana,
-- auditada), §7.1 (contadores del run). Fuente: docs/contrato-notion-pedidos.md.
--
-- pedidos_ref es REFERENCIA, no compliance: mutable vía estas RPCs con audit
-- normal. El trigger fn_pedidos_ref_canonica ya exige rpc ∈ {ejecutar_sync,
-- reprocesar_pendientes, corregir_pedido_ref} — aquí se definen las tres.
--
-- Superficie:
--   · ejecutar_sync / reprocesar_pendientes → service_role (la Edge Function
--     sync-pedidos resuelve la api_key del cliente 'sync' y pasa tenant).
--   · corregir_pedido_ref → authenticated (web de Javi, tenant del JWT).
-- ============================================================

-- ============================================================
-- ejecutar_sync: ingesta idempotente de un batch de pedidos leídos de la fuente.
--   p_pedidos: [{id_externo, fecha 'YYYY-MM-DD', producto_crudo, cantidad}, …]
--   p_filas_invalidas: filas de la fuente que no formaron DTO (a errores del run).
--   Ventana [p_desde, p_hasta]: los pedidos vigentes de la ventana que NO llegan
--   en el batch se anulan (soft-delete); si reaparecen, se reactivan.
--   Días con informe fijado: cero mutaciones; todo cuenta como discrepancia.
--   Devuelve el run con contadores (§7.1).
-- ============================================================
create or replace function public.ejecutar_sync(
  p_tenant          uuid,
  p_fuente          text,
  p_desde           date,
  p_hasta           date,
  p_pedidos         jsonb,
  p_disparo         text,
  p_actor           text default null,
  p_filas_invalidas jsonb default '[]'::jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  run_id uuid;
  ped jsonb;
  existente record;
  dias_fijados date[];
  v_fecha date;
  n_leidos int := 0; n_insertados int := 0; n_actualizados int := 0;
  n_sin_cambio int := 0; n_anulados int := 0; n_reactivados int := 0;
  n_pendientes_mapeo int := 0; n_discrepancias int := 0;
  detalle_discrepancias jsonb := '[]'::jsonb;
  ids_batch text[];
begin
  if not exists (select 1 from public.tenants where id = p_tenant) then
    raise exception 'tenant_invalido: ese obrador no existe';
  end if;
  if p_disparo not in ('cron','manual_web','bot_intradia','bot_cierre') then
    raise exception 'disparo_invalido: % (cron|manual_web|bot_intradia|bot_cierre)', p_disparo;
  end if;
  if p_desde is null or p_hasta is null or p_desde > p_hasta then
    raise exception 'rango_invalido: se espera desde <= hasta';
  end if;
  if p_hasta - p_desde > 31 then
    raise exception 'rango_excesivo: máximo 31 días por run (backfills acotados, §3.2)';
  end if;
  if jsonb_typeof(coalesce(p_pedidos, 'null'::jsonb)) <> 'array' then
    raise exception 'pedidos_invalidos: se espera un array de pedidos (puede ser vacío)';
  end if;

  -- Contexto para audit: canal sistema, sin perfil (actor humano no aplica al cron).
  perform set_config('app.tenant_id', p_tenant::text, true);
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.rpc', 'ejecutar_sync', true);

  insert into public.sync_runs (tenant_id, disparo, rango_desde, rango_hasta, actor, estado)
  values (p_tenant, p_disparo, p_desde, p_hasta, p_actor, 'ok'::public.estado_sync_run)
  returning id into run_id;

  -- Días de la ventana con informe fijado: intocables (§5.2).
  select coalesce(array_agg(distinct fecha), '{}') into dias_fijados
    from public.informes_generados
   where tenant_id = p_tenant and fecha between p_desde and p_hasta;

  -- ---------- upsert por clave natural ----------
  for ped in select * from jsonb_array_elements(p_pedidos)
  loop
    n_leidos := n_leidos + 1;
    -- Validación mínima del DTO; una fila mala no tumba el run (§5.4).
    begin
      v_fecha := (ped->>'fecha')::date;
    exception when others then
      v_fecha := null;
    end;
    if coalesce(trim(ped->>'id_externo'), '') = '' or v_fecha is null
       or coalesce(trim(ped->>'producto_crudo'), '') = ''
       or (ped->>'cantidad') is null then
      p_filas_invalidas := p_filas_invalidas || jsonb_build_array(jsonb_build_object(
        'id_externo', ped->>'id_externo', 'motivo', 'dto_incompleto (id_externo/fecha/producto_crudo/cantidad)'));
      continue;
    end if;
    ids_batch := array_append(ids_batch, ped->>'id_externo');

    select * into existente from public.pedidos_ref
     where tenant_id = p_tenant and fuente = p_fuente and id_externo = ped->>'id_externo';

    if not found then
      if v_fecha = any(dias_fijados) then
        n_discrepancias := n_discrepancias + 1;
        detalle_discrepancias := detalle_discrepancias || jsonb_build_array(jsonb_build_object(
          'tipo', 'discrepancia_post_cierre', 'accion_rechazada', 'insertar',
          'id_externo', ped->>'id_externo', 'fecha', v_fecha));
        continue;
      end if;
      insert into public.pedidos_ref
        (tenant_id, fuente, id_externo, fecha, producto_crudo, cantidad, sync_run_id)
      values
        (p_tenant, p_fuente, ped->>'id_externo', v_fecha,
         ped->>'producto_crudo', (ped->>'cantidad')::int, run_id);
      n_insertados := n_insertados + 1;
    else
      -- ¿cambió algo relevante (o está anulado y debe reactivarse)?
      if existente.producto_crudo = ped->>'producto_crudo'
         and existente.cantidad = (ped->>'cantidad')::int
         and existente.fecha = v_fecha
         and existente.anulado_en is null then
        n_sin_cambio := n_sin_cambio + 1;  -- cero escrituras (§3.3)
        continue;
      end if;
      -- Protección de días fijados: tanto la fecha vieja como la nueva (§5.2).
      if existente.fecha = any(dias_fijados) or v_fecha = any(dias_fijados) then
        n_discrepancias := n_discrepancias + 1;
        detalle_discrepancias := detalle_discrepancias || jsonb_build_array(jsonb_build_object(
          'tipo', 'discrepancia_post_cierre', 'accion_rechazada',
          case when existente.anulado_en is not null then 'reactivar' else 'actualizar' end,
          'id_externo', ped->>'id_externo', 'fecha', v_fecha));
        continue;
      end if;
      if existente.anulado_en is not null then n_reactivados := n_reactivados + 1;
      else n_actualizados := n_actualizados + 1; end if;
      update public.pedidos_ref
         set fecha = v_fecha,
             producto_crudo = ped->>'producto_crudo',
             cantidad = (ped->>'cantidad')::int,
             anulado_en = null,              -- reaparición = reactivación (§5.1)
             sync_run_id = run_id,
             actualizado_en = now()
       where id = existente.id;
    end if;
  end loop;

  -- ---------- anulaciones: vigentes de la ventana ausentes del batch (§5.1) ----------
  for existente in
    select * from public.pedidos_ref
     where tenant_id = p_tenant and fuente = p_fuente
       and fecha between p_desde and p_hasta
       and anulado_en is null
       and (ids_batch is null or not (id_externo = any(ids_batch)))
  loop
    if existente.fecha = any(dias_fijados) then
      n_discrepancias := n_discrepancias + 1;
      detalle_discrepancias := detalle_discrepancias || jsonb_build_array(jsonb_build_object(
        'tipo', 'discrepancia_post_cierre', 'accion_rechazada', 'anular',
        'id_externo', existente.id_externo, 'fecha', existente.fecha));
      continue;
    end if;
    update public.pedidos_ref
       set anulado_en = now(), sync_run_id = run_id, actualizado_en = now()
     where id = existente.id;
    n_anulados := n_anulados + 1;
  end loop;

  select count(*) into n_pendientes_mapeo from public.pedidos_ref
   where tenant_id = p_tenant and fuente = p_fuente
     and fecha between p_desde and p_hasta
     and anulado_en is null and producto_id is null;

  update public.sync_runs
     set fin = now(),
         estado = (case when jsonb_array_length(p_filas_invalidas) > 0 then 'parcial' else 'ok' end)::public.estado_sync_run,
         contadores = jsonb_build_object(
           'leidos', n_leidos, 'insertados', n_insertados, 'actualizados', n_actualizados,
           'sin_cambio', n_sin_cambio, 'anulados', n_anulados, 'reactivados', n_reactivados,
           'pendientes_mapeo', n_pendientes_mapeo,
           'discrepancias_post_cierre', n_discrepancias,
           'filas_invalidas', jsonb_array_length(p_filas_invalidas)),
         errores = case when jsonb_array_length(p_filas_invalidas) > 0 then p_filas_invalidas end,
         discrepancias = case when n_discrepancias > 0 then detalle_discrepancias end
   where id = run_id;

  perform set_config('app.rpc', '', true);

  return jsonb_build_object(
    'sync_run_id', run_id, 'estado',
    case when jsonb_array_length(p_filas_invalidas) > 0 then 'parcial' else 'ok' end,
    'contadores', jsonb_build_object(
      'leidos', n_leidos, 'insertados', n_insertados, 'actualizados', n_actualizados,
      'sin_cambio', n_sin_cambio, 'anulados', n_anulados, 'reactivados', n_reactivados,
      'pendientes_mapeo', n_pendientes_mapeo,
      'discrepancias_post_cierre', n_discrepancias,
      'filas_invalidas', jsonb_array_length(p_filas_invalidas)));
end $$;

-- ============================================================
-- reprocesar_pendientes: re-mapea producto_crudo → producto_id de las filas
-- vigentes sin resolver, usando los alias APRENDIDOS (match automático score
-- 1.0 únicamente — jamás asignación difusa sin humano, T18).
-- ============================================================
create or replace function public.reprocesar_pendientes(
  p_tenant uuid,
  p_fuente text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare fila record; m jsonb; n_resueltos int := 0; n_pendientes int := 0;
begin
  if not exists (select 1 from public.tenants where id = p_tenant) then
    raise exception 'tenant_invalido: ese obrador no existe';
  end if;
  perform set_config('app.tenant_id', p_tenant::text, true);
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.rpc', 'reprocesar_pendientes', true);

  for fila in
    select * from public.pedidos_ref
     where tenant_id = p_tenant
       and (p_fuente is null or fuente = p_fuente)
       and anulado_en is null and producto_id is null
  loop
    m := public.match_entidad('producto', fila.producto_crudo);
    if m->>'resultado' = 'alias' then
      update public.pedidos_ref
         set producto_id = (m->>'entidad_id')::uuid, actualizado_en = now()
       where id = fila.id;
      n_resueltos := n_resueltos + 1;
    else
      n_pendientes := n_pendientes + 1;
    end if;
  end loop;

  perform set_config('app.rpc', '', true);
  return jsonb_build_object('resueltos', n_resueltos, 'pendientes', n_pendientes);
end $$;

-- ============================================================
-- corregir_pedido_ref: corrección manual desde la web (T57 base, §5.3).
-- Última escritura gana (el siguiente run puede sobrescribir, auditado).
-- Días con informe fijado: la corrección exige motivo (deja el badge de
-- divergencia al regenerar el informe, §5.2 — decisión humana explícita).
-- ============================================================
create or replace function public.corregir_pedido_ref(
  p_pedido_ref_id uuid,
  p_producto_id   uuid default null,
  p_cantidad      int default null,
  p_anular        boolean default null,   -- true anula, false reactiva, null no toca
  p_motivo        text default null,
  p_canal         public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare perfil uuid; t uuid; fila record; fijado boolean;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  select * into fila from public.pedidos_ref
   where id = p_pedido_ref_id and tenant_id = t;
  if not found then
    raise exception 'pedido_no_encontrado: ese pedido de referencia no existe en este obrador';
  end if;

  fijado := exists (select 1 from public.informes_generados
                     where tenant_id = t and fecha = fila.fecha);
  if fijado and coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: el día % tiene informe fijado; corregir su referencia exige motivo', fila.fecha;
  end if;
  if p_producto_id is not null and not exists (
       select 1 from public.productos where id = p_producto_id and tenant_id = t) then
    raise exception 'producto_ajeno: ese producto no pertenece a este obrador';
  end if;

  if p_motivo is not null and trim(p_motivo) <> '' then
    perform set_config('app.motivo', p_motivo, true);
  end if;
  perform set_config('app.rpc', 'corregir_pedido_ref', true);
  update public.pedidos_ref
     set producto_id = coalesce(p_producto_id, producto_id),
         cantidad = coalesce(p_cantidad, cantidad),
         anulado_en = case when p_anular is true then now()
                           when p_anular is false then null
                           else anulado_en end,
         actualizado_en = now()
   where id = p_pedido_ref_id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object('pedido_ref_id', p_pedido_ref_id, 'corregido', true);
end $$;

-- ---------- Grants ----------
do $$
begin
  -- ingesta: exclusiva de service_role (la Edge Function autentica la api_key del sync)
  execute 'revoke execute on function public.ejecutar_sync(uuid,text,date,date,jsonb,text,text,jsonb) from public, anon, authenticated';
  execute 'grant execute on function public.ejecutar_sync(uuid,text,date,date,jsonb,text,text,jsonb) to service_role';
  execute 'revoke execute on function public.reprocesar_pendientes(uuid,text) from public, anon, authenticated';
  execute 'grant execute on function public.reprocesar_pendientes(uuid,text) to service_role';
  -- corrección manual: la web (authenticated) y service_role
  execute 'revoke execute on function public.corregir_pedido_ref(uuid,uuid,int,boolean,text,public.canal_captura) from public, anon';
  execute 'grant execute on function public.corregir_pedido_ref(uuid,uuid,int,boolean,text,public.canal_captura) to authenticated, service_role';
end $$;

comment on function public.ejecutar_sync(uuid,text,date,date,jsonb,text,text,jsonb) is
  'T42: ingesta idempotente de pedidos de referencia — upsert por clave natural, soft-delete simétrico, días fijados intocables (discrepancia_post_cierre).';

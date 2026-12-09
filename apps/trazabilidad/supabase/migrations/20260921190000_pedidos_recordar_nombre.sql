-- ============================================================
-- 032 — PEDIDOS SIN IDENTIFICAR: RECORDAR EL NOMBRE, NO SOLO LA FILA.
--
-- Origen: Javi, 21-sep-2026. En Informes → «Pedidos sin identificar» había 44
-- pedidos de Vynia. «Es este producto…» llamaba a corregir_pedido_ref, que
-- arregla UNA fila y no aprende nada: el mismo nombre volvía a aparecer
-- pendiente en el pedido siguiente, y los 44 se resolvían de uno en uno.
--
-- Qué hace esta migración (todo ADITIVO: una tabla nueva, tres RPCs nuevas y
-- `create or replace` de tres funciones existentes con su misma firma):
--
--   A. resolver_pedidos_por_nombre(texto, producto, motivo?)
--      · aprende el alias producto_crudo → producto en `public.alias` (la misma
--        tabla y la misma clave normalizada que usa el sync, T18), y
--      · resuelve de golpe TODOS los pedidos vigentes sin producto del obrador
--        cuyo nombre normalizado es ese.
--      · Los siguientes que lleguen con ese nombre los casa solo el sync:
--        reprocesar_pendientes busca exactamente en esa tabla.
--
--   B. descartar_pedidos_por_nombre(texto, motivo, recordar)
--      · anula de golpe todos los pedidos vigentes sin producto con ese nombre,
--      · y, si `recordar`, apunta el nombre en `pedidos_nombres_descartados`
--        para que los que lleguen después entren ya anulados.
--      POR QUÉ RECORDAR (decisión, no adorno): hoy una anulación manual NO
--      sobrevive al sync. ejecutar_sync trata toda fila anulada que sigue en
--      Notion como «reaparecida» y la reactiva (§5.1), y el cron relee los
--      últimos 3 días. O sea: lo que Elena anulaba de hoy volvía en el
--      siguiente run. Sin recordar el nombre, anular «en bloque» sería anular
--      durante unos minutos.
--      Y es REVERSIBLE: dejar_de_descartar_nombre() lo retira (queda la fila con
--      quién y cuándo), y resolver ese mismo nombre como producto también lo
--      retira. Los pedidos ya anulados siguen anulados: retirarlo mira al futuro.
--
--   C. ejecutar_sync (misma firma): un pedido cuyo nombre está descartado entra
--      anulado y no se reactiva. Nada más cambia; en particular, el sync SIGUE
--      sin tocar producto_id (ni antes ni ahora pisa un pedido ya resuelto).
--      Contador nuevo en el run: `descartados_por_nombre`.
--
--   D. reprocesar_pendientes (misma firma):
--      · el alias se busca EXPLÍCITAMENTE en el obrador del run. Antes pasaba
--        por match_entidad, que filtra por RLS; dentro de una SECURITY DEFINER
--        llamada por service_role, RLS no filtra, así que un alias de otro
--        obrador con el mismo texto podía casar (hoy solo Vynia tiene sync, por
--        eso no había ocurrido).
--      · red de seguridad: anula los pendientes cuyo nombre esté descartado
--        (salvo días con informe fijado, que el sync nunca muta, §5.2).
--
-- NORMALIZACIÓN: la misma de siempre, public.fn_normalizar (minúsculas + sin
-- tildes). NO recorta espacios ni junta dobles espacios: «Brownie» y «Brownie »
-- son nombres distintos para el sync, así que aquí también. Agrupar con una
-- regla más laxa que la del sync haría que la pantalla prometiese «se
-- recordará» sobre un texto que el sync luego no casa.
--
-- DÍAS CON INFORME FIJADO: igual que corregir_pedido_ref. Si alguno de los
-- pedidos que se van a tocar es de un día fijado, hace falta motivo; sin él,
-- la RPC no toca NADA (ni aprende el alias) y dice qué días son. El fijado no
-- se modifica nunca; el contraste de pedidos del informe sale del cierre
-- confirmado (cierres_dia.contraste_pedidos), no de pedidos_ref en vivo.
-- ============================================================

-- ---------- A — Nombres que «no son un producto» ----------
create table public.pedidos_nombres_descartados (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id),
  texto_original    text not null check (coalesce(trim(texto_original), '') <> ''),
  texto_normalizado text generated always as (public.fn_normalizar(texto_original)) stored,
  motivo            text not null check (coalesce(trim(motivo), '') <> ''),
  creado_en         timestamptz not null default now(),
  creado_por        uuid references public.perfiles(id),
  canal             public.canal_captura not null,
  -- Retirar no borra: deja de aplicarse a lo que llegue a partir de ahora.
  retirado_en       timestamptz,
  retirado_por      uuid references public.perfiles(id)
);

comment on table public.pedidos_nombres_descartados is
  'Nombres de pedido (pedidos_ref.producto_crudo, normalizados con fn_normalizar) que una persona '
  'marcó como «no es un producto». El sync los mete ya anulados. Retirar (retirado_en) deja de '
  'aplicarlo a lo nuevo; no reactiva lo ya anulado. Solo se escribe por RPC.';

-- Un nombre vivo por obrador; los retirados quedan como historial.
create unique index pedidos_nombres_descartados_vivo
  on public.pedidos_nombres_descartados (tenant_id, texto_normalizado)
  where retirado_en is null;

alter table public.pedidos_nombres_descartados enable row level security;
create policy aislamiento_tenant on public.pedidos_nombres_descartados
  for all
  using (tenant_id = public.current_tenant_id())
  with check (tenant_id = public.current_tenant_id());

-- El REVOKE va primero: Supabase concede por defecto escritura a authenticated
-- sobre toda tabla nueva de `public` (ver 021 y 031).
revoke all on public.pedidos_nombres_descartados from anon, authenticated;
grant all on public.pedidos_nombres_descartados to service_role;
grant select on public.pedidos_nombres_descartados to authenticated;

-- Guarda: inserción solo por descartar_pedidos_por_nombre; la única
-- actualización posible es retirar (y solo por RPC); nunca DELETE.
create or replace function public.fn_pedidos_nombres_descartados_guarda()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'pedidos_nombres_descartados: DELETE prohibido; se retira con dejar_de_descartar_nombre()';
  end if;
  if tg_op = 'INSERT' then
    if not public.fn_rpc_activa(array['descartar_pedidos_por_nombre']) then
      raise exception 'pedidos_nombres_descartados: inserción exclusiva de descartar_pedidos_por_nombre()';
    end if;
    return new;
  end if;
  if not public.fn_rpc_activa(array['dejar_de_descartar_nombre','resolver_pedidos_por_nombre']) then
    raise exception 'pedidos_nombres_descartados: solo se retira vía dejar_de_descartar_nombre() o resolver_pedidos_por_nombre()';
  end if;
  if old.retirado_en is not null then
    raise exception 'pedidos_nombres_descartados: ya estaba retirado';
  end if;
  if (new.id, new.tenant_id, new.texto_original, new.motivo, new.creado_en, new.creado_por, new.canal)
     is distinct from
     (old.id, old.tenant_id, old.texto_original, old.motivo, old.creado_en, old.creado_por, old.canal)
     or new.retirado_en is null then
    raise exception 'pedidos_nombres_descartados: lo único que se puede cambiar es retirarlo';
  end if;
  return new;
end $$;

create trigger trg_guarda before insert or update or delete on public.pedidos_nombres_descartados
  for each row execute function public.fn_pedidos_nombres_descartados_guarda();
create trigger trg_audit after insert or update or delete on public.pedidos_nombres_descartados
  for each row execute function public.fn_audit();

-- ---------- B — pedidos_ref admite las dos RPCs nuevas ----------
-- Idéntica a la de 20260707090200 + las dos RPCs de esta migración.
create or replace function public.fn_pedidos_ref_canonica()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'pedidos_ref: DELETE prohibido; anula con anulado_en';
  end if;
  if not public.fn_rpc_activa(array['ejecutar_sync','reprocesar_pendientes','corregir_pedido_ref',
                                    'resolver_pedidos_por_nombre','descartar_pedidos_por_nombre']) then
    raise exception 'pedidos_ref: escritura exclusiva del sync o de corregir_pedido_ref()';
  end if;
  return new;
end $$;

-- ---------- C — RPC: resolver todos los pedidos de un nombre y recordarlo ----------
create or replace function public.resolver_pedidos_por_nombre(
  p_texto       text,
  p_producto_id uuid,
  p_motivo      text default null,
  p_canal       public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil   uuid;
  t        uuid;
  norm     text;
  producto record;
  previo   uuid;
  n_total  int;
  fechas_fijadas date[];
  n_resueltos int;
  alias_estado text;
  retirado boolean := false;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  if coalesce(trim(p_texto), '') = '' then
    raise exception 'texto_vacio: falta el nombre del pedido que hay que recordar';
  end if;
  select id, nombre into producto from public.productos
   where id = p_producto_id and tenant_id = t;
  if not found then
    raise exception 'producto_ajeno: ese producto no pertenece a este obrador';
  end if;
  norm := public.fn_normalizar(p_texto);

  -- Qué se va a tocar, y si algo cae en un día con informe fijado.
  select count(*),
         array_agg(distinct p.fecha order by p.fecha) filter (
           where exists (select 1 from public.informes_generados ig
                          where ig.tenant_id = t and ig.fecha = p.fecha))
    into n_total, fechas_fijadas
    from public.pedidos_ref p
   where p.tenant_id = t and p.anulado_en is null and p.producto_id is null
     and public.fn_normalizar(p.producto_crudo) = norm;

  if coalesce(array_length(fechas_fijadas, 1), 0) > 0 and coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: hay pedidos con ese nombre en días con informe fijado (%); resolverlos exige motivo',
      array_to_string(array(select to_char(f, 'DD/MM/YYYY') from unnest(fechas_fijadas) f), ', ');
  end if;

  if coalesce(trim(p_motivo), '') <> '' then
    perform set_config('app.motivo', trim(p_motivo), true);
  end if;
  perform set_config('app.rpc', 'resolver_pedidos_por_nombre', true);

  -- 1) Aprender: misma tabla y misma clave que lee el sync. Idempotente; si el
  --    nombre ya apuntaba a otro producto, gana la última decisión humana
  --    (queda en audit_log con el valor anterior).
  select a.entidad_id into previo from public.alias a
   where a.tenant_id = t and a.tipo = 'producto' and a.texto_normalizado = norm;
  if previo is null then
    insert into public.alias (tenant_id, tipo, texto_original, entidad_id)
    values (t, 'producto', p_texto, producto.id);
    alias_estado := 'aprendido';
  elsif previo = producto.id then
    alias_estado := 'ya_estaba';
  else
    update public.alias set entidad_id = producto.id, texto_original = p_texto
     where tenant_id = t and tipo = 'producto' and texto_normalizado = norm;
    alias_estado := 'cambiado';
  end if;

  -- 2) Si ese nombre estaba marcado como «no es un producto», deja de estarlo.
  update public.pedidos_nombres_descartados
     set retirado_en = now(), retirado_por = perfil
   where tenant_id = t and texto_normalizado = norm and retirado_en is null;
  retirado := found;

  -- 3) Resolver todos los pendientes vigentes con ese nombre.
  update public.pedidos_ref p
     set producto_id = producto.id, actualizado_en = now()
   where p.tenant_id = t and p.anulado_en is null and p.producto_id is null
     and public.fn_normalizar(p.producto_crudo) = norm;
  get diagnostics n_resueltos = row_count;

  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object(
    'texto', p_texto,
    'producto_id', producto.id,
    'producto', producto.nombre,
    'alias', alias_estado,
    'alias_anterior', case when alias_estado = 'cambiado' then previo end,
    'descarte_retirado', retirado,
    'resueltos', n_resueltos,
    'fechas_fijadas', coalesce(to_jsonb(fechas_fijadas), '[]'::jsonb));
end $$;

comment on function public.resolver_pedidos_por_nombre(text, uuid, text, public.canal_captura) is
  '032: aprende el alias producto_crudo → producto (tabla alias, T18) y resuelve de golpe todos los '
  'pedidos vigentes sin producto con ese nombre normalizado. Idempotente. Días fijados: exige motivo.';

-- ---------- D — RPC: anular todos los pedidos de un nombre (y recordarlo) ----------
create or replace function public.descartar_pedidos_por_nombre(
  p_texto    text,
  p_motivo   text,
  p_recordar boolean default true,
  p_canal    public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil  uuid;
  t       uuid;
  norm    text;
  con_producto record;
  fechas_fijadas date[];
  n_anulados int;
  recordado text := 'no';
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  if coalesce(trim(p_texto), '') = '' then
    raise exception 'texto_vacio: falta el nombre del pedido que hay que anular';
  end if;
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: di por qué ese nombre no es un producto';
  end if;
  norm := public.fn_normalizar(p_texto);

  -- Un nombre no puede ser a la vez «este producto» y «no es un producto».
  select pr.nombre into con_producto from public.alias a
    join public.productos pr on pr.id = a.entidad_id
   where a.tenant_id = t and a.tipo = 'producto' and a.texto_normalizado = norm;
  if found then
    raise exception 'nombre_con_producto: «%» ya está asociado al producto «%»; no se puede marcar como «no es un producto»',
      p_texto, con_producto.nombre;
  end if;

  select array_agg(distinct p.fecha order by p.fecha) filter (
           where exists (select 1 from public.informes_generados ig
                          where ig.tenant_id = t and ig.fecha = p.fecha))
    into fechas_fijadas
    from public.pedidos_ref p
   where p.tenant_id = t and p.anulado_en is null and p.producto_id is null
     and public.fn_normalizar(p.producto_crudo) = norm;

  perform set_config('app.motivo', trim(p_motivo), true);
  perform set_config('app.rpc', 'descartar_pedidos_por_nombre', true);

  update public.pedidos_ref p
     set anulado_en = now(), actualizado_en = now()
   where p.tenant_id = t and p.anulado_en is null and p.producto_id is null
     and public.fn_normalizar(p.producto_crudo) = norm;
  get diagnostics n_anulados = row_count;

  if p_recordar then
    insert into public.pedidos_nombres_descartados
      (tenant_id, texto_original, motivo, creado_por, canal)
    values (t, p_texto, trim(p_motivo), perfil, p_canal)
    on conflict (tenant_id, texto_normalizado) where retirado_en is null do nothing;
    recordado := case when found then 'si' else 'ya_estaba' end;
  end if;

  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object(
    'texto', p_texto,
    'anulados', n_anulados,
    'recordado', recordado,
    'fechas_fijadas', coalesce(to_jsonb(fechas_fijadas), '[]'::jsonb));
end $$;

comment on function public.descartar_pedidos_por_nombre(text, text, boolean, public.canal_captura) is
  '032: anula todos los pedidos vigentes sin producto con ese nombre y, si p_recordar, apunta el '
  'nombre para que el sync meta anulados los siguientes. Motivo obligatorio. Idempotente.';

-- ---------- E — RPC: dejar de descartar un nombre ----------
create or replace function public.dejar_de_descartar_nombre(
  p_descarte_id uuid,
  p_canal       public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare perfil uuid; t uuid; fila record;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  select * into fila from public.pedidos_nombres_descartados
   where id = p_descarte_id and tenant_id = t;
  if not found then
    raise exception 'descarte_no_encontrado: ese nombre no está marcado en este obrador';
  end if;
  if fila.retirado_en is not null then
    return jsonb_build_object('descarte_id', fila.id, 'texto', fila.texto_original,
      'resultado', 'ya_retirado', 'retirado_en', fila.retirado_en);
  end if;

  perform set_config('app.rpc', 'dejar_de_descartar_nombre', true);
  update public.pedidos_nombres_descartados
     set retirado_en = now(), retirado_por = perfil
   where id = fila.id;
  perform set_config('app.rpc', '', true);

  return jsonb_build_object('descarte_id', fila.id, 'texto', fila.texto_original,
    'resultado', 'retirado');
end $$;

comment on function public.dejar_de_descartar_nombre(uuid, public.canal_captura) is
  '032: retira un nombre de pedidos_nombres_descartados: los pedidos nuevos con ese nombre vuelven '
  'a quedar pendientes. No reactiva los ya anulados. Idempotente.';

-- ---------- F — ejecutar_sync: un nombre descartado entra anulado ----------
-- Idéntica a la de 20260709190000 salvo lo marcado con «032».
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
  v_descartado boolean;               -- 032
  v_queda_anulado boolean;            -- 032
  n_descartados_nombre int := 0;      -- 032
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

    -- 032: ¿una persona dijo que este nombre no es un producto?
    v_descartado := exists (
      select 1 from public.pedidos_nombres_descartados d
       where d.tenant_id = p_tenant and d.retirado_en is null
         and d.texto_normalizado = public.fn_normalizar(ped->>'producto_crudo'));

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
        (tenant_id, fuente, id_externo, fecha, producto_crudo, cantidad, sync_run_id, anulado_en)
      values
        (p_tenant, p_fuente, ped->>'id_externo', v_fecha,
         ped->>'producto_crudo', (ped->>'cantidad')::int, run_id,
         case when v_descartado then now() end);                       -- 032
      n_insertados := n_insertados + 1;
      if v_descartado then n_descartados_nombre := n_descartados_nombre + 1; end if;  -- 032
    else
      -- 032: una fila sin producto cuyo nombre está descartado se queda anulada
      -- (si ya tenía producto, la decisión humana sobre ESA fila manda).
      v_queda_anulado := v_descartado and existente.producto_id is null;
      -- ¿cambió algo relevante (o está anulado y debe reactivarse)?
      if existente.producto_crudo = ped->>'producto_crudo'
         and existente.cantidad = (ped->>'cantidad')::int
         and existente.fecha = v_fecha
         and (existente.anulado_en is null or v_queda_anulado) then        -- 032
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
      if v_queda_anulado then n_descartados_nombre := n_descartados_nombre + 1; end if;  -- 032
      if existente.anulado_en is not null and not v_queda_anulado then n_reactivados := n_reactivados + 1;
      else n_actualizados := n_actualizados + 1; end if;
      update public.pedidos_ref
         set fecha = v_fecha,
             producto_crudo = ped->>'producto_crudo',
             cantidad = (ped->>'cantidad')::int,
             -- reaparición = reactivación (§5.1), salvo nombre descartado (032)
             anulado_en = case when v_queda_anulado then coalesce(existente.anulado_en, now()) end,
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
           'descartados_por_nombre', n_descartados_nombre,                -- 032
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
      'descartados_por_nombre', n_descartados_nombre,                      -- 032
      'filas_invalidas', jsonb_array_length(p_filas_invalidas)));
end $$;

-- ---------- G — reprocesar_pendientes: alias del propio obrador + red de descartes ----------
-- Misma firma y mismas claves de respuesta (+ `anulados_por_nombre`).
create or replace function public.reprocesar_pendientes(
  p_tenant uuid,
  p_fuente text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare n_resueltos int := 0; n_anulados int := 0; n_pendientes int := 0;
begin
  if not exists (select 1 from public.tenants where id = p_tenant) then
    raise exception 'tenant_invalido: ese obrador no existe';
  end if;
  perform set_config('app.tenant_id', p_tenant::text, true);
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.rpc', 'reprocesar_pendientes', true);

  -- Solo alias APRENDIDOS y solo del propio obrador (score 1.0; jamás difuso, T18).
  update public.pedidos_ref p
     set producto_id = a.entidad_id, actualizado_en = now()
    from public.alias a
   where a.tenant_id = p_tenant and a.tipo = 'producto'
     and a.texto_normalizado = public.fn_normalizar(p.producto_crudo)
     and p.tenant_id = p_tenant
     and (p_fuente is null or p.fuente = p_fuente)
     and p.anulado_en is null and p.producto_id is null;
  get diagnostics n_resueltos = row_count;

  -- 032: red de seguridad — pendientes con un nombre marcado «no es un producto».
  -- Los días con informe fijado no se tocan (§5.2), como en ejecutar_sync.
  perform set_config('app.motivo', 'nombre marcado como «no es un producto»', true);
  update public.pedidos_ref p
     set anulado_en = now(), actualizado_en = now()
   where p.tenant_id = p_tenant
     and (p_fuente is null or p.fuente = p_fuente)
     and p.anulado_en is null and p.producto_id is null
     and exists (select 1 from public.pedidos_nombres_descartados d
                  where d.tenant_id = p_tenant and d.retirado_en is null
                    and d.texto_normalizado = public.fn_normalizar(p.producto_crudo))
     and not exists (select 1 from public.informes_generados ig
                      where ig.tenant_id = p_tenant and ig.fecha = p.fecha);
  get diagnostics n_anulados = row_count;
  perform set_config('app.motivo', '', true);

  select count(*) into n_pendientes from public.pedidos_ref p
   where p.tenant_id = p_tenant
     and (p_fuente is null or p.fuente = p_fuente)
     and p.anulado_en is null and p.producto_id is null;

  perform set_config('app.rpc', '', true);
  return jsonb_build_object('resueltos', n_resueltos, 'pendientes', n_pendientes,
                            'anulados_por_nombre', n_anulados);
end $$;

-- ---------- Grants ----------
-- Las dos redefinidas conservan sus grants (create or replace no los toca).
revoke execute on function
  public.resolver_pedidos_por_nombre(text, uuid, text, public.canal_captura),
  public.descartar_pedidos_por_nombre(text, text, boolean, public.canal_captura),
  public.dejar_de_descartar_nombre(uuid, public.canal_captura),
  public.fn_pedidos_nombres_descartados_guarda()
from public, anon;
grant execute on function
  public.resolver_pedidos_por_nombre(text, uuid, text, public.canal_captura),
  public.descartar_pedidos_por_nombre(text, text, boolean, public.canal_captura),
  public.dejar_de_descartar_nombre(uuid, public.canal_captura)
to authenticated, service_role;

-- ============================================================
-- 004 — RPCs CANÓNICAS DE LOTES (E2: T25 abrir/agotar/corregir fechas,
-- T26 asignar_lote_a_produccion).
--
-- Convenciones (docs/esquema-001.md §3.7):
--   · SECURITY DEFINER: única vía que atraviesa los grants (los clientes no
--     tienen UPDATE sobre lotes ni INSERT sobre produccion_lotes).
--   · Cada RPC fija set_config('app.rpc', '<nombre>', true) antes de mutar;
--     los triggers solo abren la puerta a los nombres permitidos.
--   · Validación de tenant explícita para TODA fila tocada o referenciada
--     (el owner salta el RLS, así que se comprueba a mano, D22).
--   · Autoría: fn_perfil_actual() — perfil del JWT o GUC app.perfil_id
--     (Edge Functions con api_key). Sin perfil → error tipado.
--   · Errores tipados: 'codigo_error: mensaje claro en español'. Catálogo en
--     docs/contrato-rpcs-lotes.md.
--   · app.canal: la RPC lo fija desde su parámetro (fn_audit falla cerrado sin él).
-- ============================================================

-- ---------- helpers privados ----------
create or replace function public.fn_rpc_contexto(p_canal public.canal_captura)
returns uuid language plpgsql stable set search_path = '' as $$
declare perfil uuid;
begin
  perfil := public.fn_perfil_actual();
  if perfil is null then
    raise exception 'sin_perfil: no se pudo identificar quién hace la operación (ni JWT ni app.perfil_id)';
  end if;
  if public.current_tenant_id() is null then
    raise exception 'sin_tenant: no se pudo determinar el obrador de la petición';
  end if;
  return perfil;
end $$;

-- Día local del obrador (T03 §7: Europe/Madrid, jamás ::date sobre UTC).
create or replace function public.fn_hoy_local()
returns date language sql stable set search_path = '' as $$
  select (now() at time zone 'Europe/Madrid')::date
$$;

-- ============================================================
-- T25 — abrir_lote(lote, fecha?, canal)
-- Abre un lote CERRADO; si hay otro abierto del mismo ingrediente lo agota
-- en la misma transacción con la misma fecha (P1: relevo atómico, siempre
-- anunciado antes por el cliente — T67). Devuelve ambos lotes.
-- ============================================================
create or replace function public.abrir_lote(
  p_lote_id uuid,
  p_fecha   date default null,
  p_canal   public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  fecha  date := coalesce(p_fecha, public.fn_hoy_local());
  lote   record;
  anterior record;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);

  select * into lote from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id();
  if not found then
    raise exception 'lote_no_encontrado: ese lote no existe en este obrador';
  end if;
  if lote.corregido_por is not null then
    raise exception 'lote_corregido: este registro fue corregido; opera sobre la versión vigente';
  end if;
  if lote.estado = 'abierto' then
    raise exception 'lote_ya_abierto: el lote % ya está abierto desde el %', lote.n_lote, lote.fecha_apertura;
  end if;
  if lote.estado = 'agotado' then
    raise exception 'lote_ya_agotado: el lote % se agotó el %; reabrirlo es una corrección (corregir_fechas_lote)', lote.n_lote, lote.fecha_agotamiento;
  end if;
  if fecha > public.fn_hoy_local() then
    raise exception 'fecha_futura: no se puede abrir un lote con fecha futura (%)', fecha;
  end if;

  -- Relevo: agotar el abierto actual del ingrediente en la misma transacción.
  select * into anterior from public.lotes
   where tenant_id = public.current_tenant_id()
     and ingrediente_id = lote.ingrediente_id
     and estado = 'abierto' and corregido_por is null;
  perform set_config('app.rpc', 'abrir_lote', true);
  if anterior.id is not null then
    if anterior.fecha_apertura > fecha then
      raise exception 'fecha_incoherente: el lote % que quedaría agotado se abrió el %, posterior a la fecha de apertura pedida (%)',
        anterior.n_lote, anterior.fecha_apertura, fecha;
    end if;
    update public.lotes
       set estado = 'agotado', fecha_agotamiento = fecha
     where id = anterior.id;
  end if;
  update public.lotes
     set estado = 'abierto', fecha_apertura = fecha
   where id = lote.id;
  perform set_config('app.rpc', '', true);

  return jsonb_build_object(
    'abierto', public.fn_lote_json(lote.id) || jsonb_build_object('fecha_apertura', fecha),
    'agotado', case when anterior.id is null then null
                    else public.fn_lote_json(anterior.id) end);
end $$;

-- ============================================================
-- T25 — agotar_lote(lote, fecha?, canal)
-- ============================================================
create or replace function public.agotar_lote(
  p_lote_id uuid,
  p_fecha   date default null,
  p_canal   public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  fecha  date := coalesce(p_fecha, public.fn_hoy_local());
  lote   record;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);

  select * into lote from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id();
  if not found then
    raise exception 'lote_no_encontrado: ese lote no existe en este obrador';
  end if;
  if lote.corregido_por is not null then
    raise exception 'lote_corregido: este registro fue corregido; opera sobre la versión vigente';
  end if;
  if lote.estado = 'agotado' then
    raise exception 'lote_ya_agotado: el lote % ya consta agotado el %', lote.n_lote, lote.fecha_agotamiento;
  end if;
  if lote.estado = 'cerrado' then
    raise exception 'lote_no_abierto: el lote % nunca se abrió; no se puede agotar', lote.n_lote;
  end if;
  if fecha < lote.fecha_apertura then
    raise exception 'fecha_incoherente: agotamiento (%) anterior a la apertura (%)', fecha, lote.fecha_apertura;
  end if;
  if fecha > public.fn_hoy_local() then
    raise exception 'fecha_futura: no se puede agotar un lote con fecha futura (%)', fecha;
  end if;

  perform set_config('app.rpc', 'agotar_lote', true);
  update public.lotes
     set estado = 'agotado', fecha_agotamiento = fecha
   where id = lote.id;
  perform set_config('app.rpc', '', true);

  return public.fn_lote_json(lote.id);
end $$;

-- ============================================================
-- T25 — corregir_fechas_lote(lote, apertura?, agotamiento?, motivo)
-- Corrección auditada de las fechas de ciclo de vida (D7: por columna, con
-- motivo obligatorio; el estado se deriva de las fechas). Ambas nulas =
-- deshacer una apertura errónea (vuelve a 'cerrado').
-- ============================================================
create or replace function public.corregir_fechas_lote(
  p_lote_id          uuid,
  p_fecha_apertura   date,
  p_fecha_agotamiento date,
  p_motivo           text,
  p_canal            public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  lote   record;
  nuevo_estado public.estado_lote;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: una corrección de fechas necesita motivo';
  end if;

  select * into lote from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id();
  if not found then
    raise exception 'lote_no_encontrado: ese lote no existe en este obrador';
  end if;
  if lote.corregido_por is not null then
    raise exception 'lote_corregido: este registro fue corregido; opera sobre la versión vigente';
  end if;
  if p_fecha_apertura is null and p_fecha_agotamiento is not null then
    raise exception 'fechas_incoherentes: no puede haber agotamiento sin apertura';
  end if;
  if p_fecha_agotamiento is not null and p_fecha_agotamiento < p_fecha_apertura then
    raise exception 'fechas_incoherentes: agotamiento (%) anterior a la apertura (%)',
      p_fecha_agotamiento, p_fecha_apertura;
  end if;

  nuevo_estado := case
    when p_fecha_apertura is null then 'cerrado'
    when p_fecha_agotamiento is null then 'abierto'
    else 'agotado' end;

  -- P1: si el resultado es 'abierto', no puede haber otro abierto del ingrediente
  -- (el índice único lo garantiza; aquí solo damos un error legible).
  if nuevo_estado = 'abierto' and exists (
      select 1 from public.lotes l
      where l.tenant_id = lote.tenant_id and l.ingrediente_id = lote.ingrediente_id
        and l.estado = 'abierto' and l.corregido_por is null and l.id <> lote.id) then
    raise exception 'otro_lote_abierto: ya hay otro lote abierto de este ingrediente; agótalo o corrígelo primero';
  end if;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'corregir_registro', true);
  update public.lotes
     set estado = nuevo_estado,
         fecha_apertura = p_fecha_apertura,
         fecha_agotamiento = p_fecha_agotamiento
   where id = lote.id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return public.fn_lote_json(lote.id);
end $$;

-- ============================================================
-- T26 — asignar_lote_a_produccion(producto, fecha, ingrediente, lote, ...)
-- Override manual (gana siempre al motor, T03 §4.3). Clave natural
-- (producto, fecha, ingrediente): registrable a mediodía, antes de que exista
-- la fila de producciones (decisión 6). Corrección = anulación + fila nueva.
-- Validación dura: lote del ingrediente y alguna vez abierto.
-- Validación blanda (avisa, no bloquea): fuera de vigencia (exige p_forzar),
-- ingrediente fuera del BOM de la receta mapeada.
-- ============================================================
create or replace function public.asignar_lote_a_produccion(
  p_producto_id    uuid,
  p_fecha          date,
  p_ingrediente_id uuid,
  p_lote_id        uuid,
  p_canal          public.canal_captura default 'web',
  p_forzar         boolean default false,
  p_motivo         text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  lote record;
  anterior record;
  produccion_id uuid;
  avisos jsonb := '[]'::jsonb;
  vigente boolean;
  receta_congelada uuid;
  nuevo_id uuid;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  -- Tenant explícito en TODAS las referencias (D22).
  if not exists (select 1 from public.productos where id = p_producto_id and tenant_id = t) then
    raise exception 'producto_no_encontrado: ese producto no existe en este obrador';
  end if;
  if not exists (select 1 from public.ingredientes where id = p_ingrediente_id and tenant_id = t) then
    raise exception 'ingrediente_no_encontrado: ese ingrediente no existe en este obrador';
  end if;
  select * into lote from public.lotes where id = p_lote_id and tenant_id = t;
  if not found then
    raise exception 'lote_no_encontrado: ese lote no existe en este obrador';
  end if;
  if lote.corregido_por is not null then
    raise exception 'lote_corregido: este registro fue corregido; asigna la versión vigente';
  end if;
  if lote.ingrediente_id <> p_ingrediente_id then
    raise exception 'lote_de_otro_ingrediente: el lote % es de otro ingrediente', lote.n_lote;
  end if;
  if lote.fecha_apertura is null then
    raise exception 'lote_nunca_abierto: el lote % no se ha abierto nunca; ábrelo antes de asignarlo', lote.n_lote;
  end if;

  -- Vigencia en la fecha (blanda: T26 "permite forzar", el motor lo anota).
  vigente := lote.fecha_apertura <= p_fecha
             and (lote.fecha_agotamiento is null or lote.fecha_agotamiento >= p_fecha);
  if not vigente then
    if not p_forzar then
      raise exception 'lote_fuera_de_vigencia: el lote % no estaba vigente el %; repite con forzar=true si es lo que quieres declarar', lote.n_lote, p_fecha;
    end if;
    avisos := avisos || jsonb_build_array(jsonb_build_object(
      'aviso', 'fuera_de_vigencia',
      'detalle', format('El lote %s no estaba vigente el %s; el informe lo mostrará anotado.', lote.n_lote, p_fecha)));
  end if;

  -- Validación blanda contra el BOM: receta congelada de la producción si
  -- existe; si no, el mapeo activo (solo para avisar — el motor jamás lo lee).
  select p.id, p.receta_id into produccion_id, receta_congelada
    from public.producciones p
   where p.tenant_id = t and p.producto_id = p_producto_id
     and p.fecha = p_fecha and p.corregida_por is null;
  if receta_congelada is null then
    select pm.receta_id into receta_congelada
      from public.producto_mapeos pm
     where pm.tenant_id = t and pm.producto_id = p_producto_id and pm.activo;
  end if;
  if receta_congelada is not null and not exists (
      select 1
      from jsonb_array_elements(public.bom_expandido(receta_congelada)) l
      where l->>'ingrediente_id' = p_ingrediente_id::text) then
    avisos := avisos || jsonb_build_array(jsonb_build_object(
      'aviso', 'ingrediente_fuera_de_bom',
      'detalle', 'La receta de este producto no lleva ese ingrediente; se asigna igualmente.'));
  end if;

  -- Corrección por anulación + fila nueva (a lo sumo un override activo).
  select * into anterior from public.produccion_lotes
   where tenant_id = t and producto_id = p_producto_id
     and fecha = p_fecha and ingrediente_id = p_ingrediente_id
     and anulada_en is null;
  perform set_config('app.rpc', 'asignar_lote_a_produccion', true);
  if anterior.id is not null then
    if coalesce(trim(p_motivo), '') = '' then
      raise exception 'motivo_obligatorio: ya hay una asignación activa (lote %); sustituirla exige motivo',
        (select n_lote from public.lotes where id = anterior.lote_id);
    end if;
    update public.produccion_lotes
       set anulada_en = now(), anulada_por = perfil, motivo_anulacion = p_motivo
     where id = anterior.id;
  end if;
  insert into public.produccion_lotes
    (tenant_id, producto_id, fecha, ingrediente_id, lote_id, produccion_id,
     asignado_por, canal)
  values (t, p_producto_id, p_fecha, p_ingrediente_id, p_lote_id, produccion_id,
          perfil, p_canal)
  returning id into nuevo_id;
  perform set_config('app.rpc', '', true);

  return jsonb_build_object(
    'asignacion_id', nuevo_id,
    'lote', public.fn_lote_json(p_lote_id),
    'produccion_id', produccion_id,          -- null si la producción aún no existe (se enlaza en el cierre)
    'anulada_anterior', anterior.id,
    'avisos', avisos);
end $$;

-- ---------- Grants ----------
revoke execute on function
  public.abrir_lote(uuid, date, public.canal_captura),
  public.agotar_lote(uuid, date, public.canal_captura),
  public.corregir_fechas_lote(uuid, date, date, text, public.canal_captura),
  public.asignar_lote_a_produccion(uuid, date, uuid, uuid, public.canal_captura, boolean, text),
  public.fn_rpc_contexto(public.canal_captura), public.fn_hoy_local()
from public, anon;
grant execute on function
  public.abrir_lote(uuid, date, public.canal_captura),
  public.agotar_lote(uuid, date, public.canal_captura),
  public.corregir_fechas_lote(uuid, date, date, text, public.canal_captura),
  public.asignar_lote_a_produccion(uuid, date, uuid, uuid, public.canal_captura, boolean, text),
  public.fn_rpc_contexto(public.canal_captura), public.fn_hoy_local()
to authenticated, service_role;

comment on function public.abrir_lote(uuid, date, public.canal_captura) is
  'T25: abre un lote cerrado y agota el abierto anterior del ingrediente en la misma transacción (P1).';
comment on function public.agotar_lote(uuid, date, public.canal_captura) is
  'T25: agota un lote abierto. Errores tipados; agotar un agotado falla.';
comment on function public.corregir_fechas_lote(uuid, date, date, text, public.canal_captura) is
  'T25: corrección auditada de fechas de ciclo de vida (motivo obligatorio, estado derivado).';
comment on function public.asignar_lote_a_produccion(uuid, date, uuid, uuid, public.canal_captura, boolean, text) is
  'T26: override manual por clave natural (producto, fecha, ingrediente); corrección por anulación + fila nueva.';

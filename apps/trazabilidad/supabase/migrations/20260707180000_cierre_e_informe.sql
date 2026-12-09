-- ============================================================
-- 007 — CIERRE DE DÍA E INFORME (E2):
--   T41 fn_lote_interno (generador determinista {SLUG}-{YYYYMMDD})
--   cerrar_dia_produccion / crear_produccion_manual / descartar_cierre
--   T30 pendientes_dia (consultas de dashboard/recordatorio)
--   T31 informe_dia (vista viva) + fijar_informe (snapshot append-only)
--
-- Reglas clave:
--   · La receta se CONGELA al confirmar el cierre contra el mapeo activo en
--     ese instante (T03 §4.6); el motor jamás vuelve a leer producto_mapeos.
--   · Línea de la hoja sin cantidad o sin producto → NO crea producción:
--     queda estampada en cierres_dia.lineas_pendientes y el informe la
--     muestra como produccion_sin_registrar (T03 §5 motivo 7).
--   · El cierre enlaza los overrides registrados a mediodía por clave natural.
--   · informe_dia es vista viva (cabezas de cadena); fijar_informe hace
--     snapshot completo + hash en informes_generados (append-only, D15).
-- ============================================================

-- ---------- T41 — generador de lote interno ----------
create or replace function public.fn_lote_interno(p_slug text, p_fecha date)
returns text language sql immutable set search_path = '' as $$
  select p_slug || '-' || to_char(p_fecha, 'YYYYMMDD')
$$;
comment on function public.fn_lote_interno(text, date) is
  'T41: determinista — mismo (slug congelado, día local Europe/Madrid) → mismo id, siempre (D11).';

-- ---------- Cierre del día ----------
-- p_lineas: [{"producto_id": uuid|null, "texto": "…", "cantidad": int|null,
--             "cantidad_pedidos": int|null, "sobrante": int|null,
--             "candidatos": [..]?}]
-- producto_id NULL o cantidad NULL/<=0 → línea pendiente (motivo tipado).
create or replace function public.cerrar_dia_produccion(
  p_cierre_id uuid,
  p_lineas    jsonb,
  p_canal     public.canal_captura default 'bot')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  cierre record;
  linea jsonb;
  producto record;
  receta uuid;
  prod_id uuid;
  pendientes jsonb := '[]'::jsonb;
  creadas jsonb := '[]'::jsonb;
  contraste jsonb;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  select * into cierre from public.cierres_dia
   where id = p_cierre_id and tenant_id = t;
  if not found then
    raise exception 'cierre_no_encontrado: ese cierre no existe en este obrador';
  end if;
  if cierre.estado <> 'borrador' then
    raise exception 'cierre_no_es_borrador: este cierre ya está % — el día se corrige por producción, no re-cerrando', cierre.estado;
  end if;
  if p_lineas is null or jsonb_typeof(p_lineas) <> 'array' then
    raise exception 'lineas_invalidas: se espera un array de líneas de la hoja (puede ser vacío)';
  end if;

  perform set_config('app.rpc', 'cerrar_dia_produccion', true);

  for linea in select * from jsonb_array_elements(p_lineas) loop
    if linea->>'producto_id' is null then
      pendientes := pendientes || jsonb_build_array(jsonb_build_object(
        'texto_crudo', coalesce(linea->>'texto', ''),
        'motivo', 'producto_sin_match',
        'candidatos', coalesce(linea->'candidatos', '[]'::jsonb)));
      continue;
    end if;
    if coalesce((linea->>'cantidad')::int, 0) <= 0 then
      pendientes := pendientes || jsonb_build_array(jsonb_build_object(
        'texto_crudo', coalesce(linea->>'texto', ''),
        'producto_id', linea->>'producto_id',
        'motivo', 'cantidad_sin_resolver',
        'candidatos', coalesce(linea->'candidatos', '[]'::jsonb)));
      continue;
    end if;

    select * into producto from public.productos
     where id = (linea->>'producto_id')::uuid and tenant_id = t;
    if not found then
      raise exception 'producto_no_encontrado: la línea «%» referencia un producto inexistente en este obrador',
        coalesce(linea->>'texto', linea->>'producto_id');
    end if;

    -- Congelación de la receta: el mapeo activo EN ESTE INSTANTE (T03 §4.6).
    select pm.receta_id into receta from public.producto_mapeos pm
     where pm.tenant_id = t and pm.producto_id = producto.id and pm.activo;

    begin
      insert into public.producciones
        (tenant_id, producto_id, receta_id, fecha, lote_interno, cantidad,
         cantidad_pedidos, sobrante, origen, cierre_id, confirmada_por, canal)
      values
        (t, producto.id, receta, cierre.fecha,
         public.fn_lote_interno(producto.slug, cierre.fecha),
         (linea->>'cantidad')::int,
         (linea->>'cantidad_pedidos')::int, (linea->>'sobrante')::int,
         'cierre_dia', cierre.id, perfil, p_canal)
      returning id into prod_id;
    exception when unique_violation then
      raise exception 'producto_duplicado: «%» aparece dos veces en el día % (P2: nunca se repite producto el mismo día)',
        producto.nombre, cierre.fecha;
    end;

    -- Enlaza los overrides registrados a mediodía (clave natural, T03 dec. 6).
    update public.produccion_lotes
       set produccion_id = prod_id
     where tenant_id = t and producto_id = producto.id and fecha = cierre.fecha
       and anulada_en is null and produccion_id is null;

    creadas := creadas || jsonb_build_array(jsonb_build_object(
      'produccion_id', prod_id, 'producto', producto.nombre,
      'lote_interno', public.fn_lote_interno(producto.slug, cierre.fecha),
      'cantidad', (linea->>'cantidad')::int));
  end loop;

  -- Contraste vs pedidos (informativo, jamás bloqueante — Adenda 1).
  select coalesce(jsonb_agg(jsonb_build_object(
      'producto_id', pr.producto_id, 'producto_crudo', pr.producto_crudo,
      'pedido', pr.cantidad,
      'declarado', (select sum((l->>'cantidad_pedidos')::int)
                      from jsonb_array_elements(p_lineas) l
                     where l->>'producto_id' = pr.producto_id::text))), '[]'::jsonb)
    into contraste
    from public.pedidos_ref pr
   where pr.tenant_id = t and pr.fecha = cierre.fecha and pr.anulado_en is null;

  update public.cierres_dia
     set estado = 'confirmado', confirmado_en = now(), confirmado_por = perfil,
         canal_confirmacion = p_canal,
         lineas_pendientes = case when pendientes = '[]'::jsonb then null else pendientes end,
         contraste_pedidos = case when contraste = '[]'::jsonb then null else contraste end
   where id = cierre.id;

  perform set_config('app.rpc', '', true);

  return jsonb_build_object(
    'cierre_id', cierre.id, 'fecha', cierre.fecha,
    'producciones', creadas,
    'pendientes', pendientes,
    'contraste_pedidos', coalesce(contraste, '[]'::jsonb));
end $$;

-- Alta manual (resuelve una línea pendiente o añade un producto olvidado).
create or replace function public.crear_produccion_manual(
  p_producto_id uuid,
  p_fecha       date,
  p_cantidad    integer,
  p_canal       public.canal_captura default 'web',
  p_cantidad_pedidos integer default null,
  p_sobrante    integer default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  producto record;
  receta uuid;
  prod_id uuid;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  select * into producto from public.productos
   where id = p_producto_id and tenant_id = t;
  if not found then
    raise exception 'producto_no_encontrado: ese producto no existe en este obrador';
  end if;
  if coalesce(p_cantidad, 0) <= 0 then
    raise exception 'cantidad_invalida: la cantidad debe ser mayor que cero';
  end if;

  select pm.receta_id into receta from public.producto_mapeos pm
   where pm.tenant_id = t and pm.producto_id = producto.id and pm.activo;

  perform set_config('app.rpc', 'crear_produccion_manual', true);
  begin
    insert into public.producciones
      (tenant_id, producto_id, receta_id, fecha, lote_interno, cantidad,
       cantidad_pedidos, sobrante, origen, confirmada_por, canal)
    values (t, producto.id, receta, p_fecha,
            public.fn_lote_interno(producto.slug, p_fecha), p_cantidad,
            p_cantidad_pedidos, p_sobrante, 'manual', perfil, p_canal)
    returning id into prod_id;
  exception when unique_violation then
    raise exception 'producto_duplicado: ya hay una producción de «%» el % (P2); corrígela en vez de duplicarla',
      producto.nombre, p_fecha;
  end;
  update public.produccion_lotes
     set produccion_id = prod_id
   where tenant_id = t and producto_id = producto.id and fecha = p_fecha
     and anulada_en is null and produccion_id is null;
  perform set_config('app.rpc', '', true);

  return jsonb_build_object('produccion_id', prod_id,
    'lote_interno', public.fn_lote_interno(producto.slug, p_fecha),
    'receta_congelada', receta is not null);
end $$;

create or replace function public.descartar_cierre(
  p_cierre_id uuid,
  p_motivo    text,
  p_canal     public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare perfil uuid; cierre record;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: descartar un cierre exige motivo';
  end if;
  select * into cierre from public.cierres_dia
   where id = p_cierre_id and tenant_id = public.current_tenant_id();
  if not found then
    raise exception 'cierre_no_encontrado: ese cierre no existe en este obrador';
  end if;
  if cierre.estado <> 'borrador' then
    raise exception 'cierre_no_es_borrador: solo se descarta un borrador (estado: %)', cierre.estado;
  end if;
  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'descartar_cierre', true);
  update public.cierres_dia
     set estado = 'descartado', motivo_descarte = p_motivo
   where id = cierre.id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);
  return jsonb_build_object('cierre_id', cierre.id, 'estado', 'descartado');
end $$;

-- ---------- T30 — pendientes y dashboard ----------
-- SECURITY INVOKER: RLS del llamante. Una sola llamada para dashboard (T62),
-- pantalla lotes (T51) y recordatorio del bot (T70).
create or replace function public.pendientes_dia(p_umbral_caducidad int default 7)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'lotes_abiertos', (
      select coalesce(jsonb_agg(public.fn_lote_json(l.id) order by l.fecha_apertura), '[]'::jsonb)
        from public.lotes l
       where l.estado = 'abierto' and l.corregido_por is null),
    'caducidades_proximas', (
      -- incluye caducados sin cerrar: lo grave primero
      select coalesce(jsonb_agg(public.fn_lote_json(l.id)
               || jsonb_build_object('dias_restantes', (l.caducidad - (now() at time zone 'Europe/Madrid')::date))
               order by l.caducidad), '[]'::jsonb)
        from public.lotes l
       where l.estado in ('abierto','cerrado') and l.corregido_por is null
         and l.caducidad <= (now() at time zone 'Europe/Madrid')::date + p_umbral_caducidad),
    'recepciones_borrador', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'recepcion_id', r.id, 'fecha', r.fecha, 'creado_en', r.creado_en,
               'proveedor', (select pv.nombre from public.proveedores pv where pv.id = r.proveedor_id))
               order by r.creado_en), '[]'::jsonb)
        from public.recepciones r where r.estado = 'borrador'),
    'checks_sg_problema', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'recepcion_id', r.id, 'fecha', r.fecha,
               'incidencia', r.etiquetado_incidencia)), '[]'::jsonb)
        from public.recepciones r
       where r.estado = 'confirmada'
         and (r.check_etiquetado_sg = false or r.etiquetado_incidencia is not null)),
    'temperaturas_pendientes', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'recepcion_id', r.id, 'fecha', r.fecha)), '[]'::jsonb)
        from public.recepciones r
       where r.estado = 'confirmada' and r.temperatura_estado = 'pendiente'),
    'ingredientes_sin_lote_abierto', (
      -- con producción reciente (7 días) cuyo BOM los usa y sin lote abierto hoy
      select coalesce(jsonb_agg(distinct jsonb_build_object(
               'ingrediente_id', i.id, 'nombre', i.nombre)), '[]'::jsonb)
        from public.producciones p
        join public.receta_lineas rl on rl.receta_id = p.receta_id and rl.ingrediente_id is not null
        join public.ingredientes i on i.id = rl.ingrediente_id
       where p.corregida_por is null
         and p.fecha >= (now() at time zone 'Europe/Madrid')::date - 7
         and not exists (select 1 from public.lotes l
                          where l.ingrediente_id = i.id and l.estado = 'abierto'
                            and l.corregido_por is null)),
    'cierres_borrador', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'cierre_id', c.id, 'fecha', c.fecha)), '[]'::jsonb)
        from public.cierres_dia c where c.estado = 'borrador'))
$$;

-- ---------- T31 — informe_dia (vista viva) ----------
create or replace function public.fn_informe_payload(p_fecha date)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'fecha', p_fecha,
    'producciones', (
      select coalesce(jsonb_agg(public.trazabilidad_produccion(p.id) order by p.lote_interno), '[]'::jsonb)
        from public.producciones p
       where p.fecha = p_fecha and p.corregida_por is null),
    -- T03 §5 motivo 7: líneas de la hoja confirmadas sin producción computable.
    'producciones_sin_registrar', (
      select coalesce(jsonb_agg(lp.linea || jsonb_build_object('motivo', 'produccion_sin_registrar')), '[]'::jsonb)
        from public.cierres_dia c,
             lateral (select value as linea from jsonb_array_elements(coalesce(c.lineas_pendientes, '[]'::jsonb))) lp
       where c.fecha = p_fecha and c.estado = 'confirmado'),
    'recepciones', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'recepcion_id', r.id, 'estado', r.estado,
          'proveedor', (select pv.nombre from public.proveedores pv where pv.id = r.proveedor_id),
          'check_etiquetado_sg', r.check_etiquetado_sg,
          'etiquetado_incidencia', r.etiquetado_incidencia,
          'temperatura_estado', r.temperatura_estado,
          'temperatura_rango', r.temperatura_rango,
          'lineas', (select coalesce(jsonb_agg(jsonb_build_object(
                       'descripcion', rl.descripcion_original,
                       'ingrediente', (select i.nombre from public.ingredientes i where i.id = rl.ingrediente_id),
                       'n_lote', rl.n_lote, 'caducidad', rl.caducidad,
                       'lote', (select public.fn_lote_json(l.id) from public.lotes l
                                 where l.recepcion_linea_id = rl.id and l.corregido_por is null))), '[]'::jsonb)
                       from public.recepcion_lineas rl
                      where rl.recepcion_id = r.id and rl.corregida_por is null))
          order by r.creado_en), '[]'::jsonb)
        from public.recepciones r
       where r.fecha = p_fecha and r.estado <> 'descartada'),
    -- §8.1: única sección que lee audit — hora/autor de REGISTRO, no del acto.
    'aperturas_lote', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'momento_registro', a.creado_en,
          'accion', case when (a.datos_despues->>'estado') = 'abierto' then 'abierto' else 'agotado' end,
          'lote', public.fn_lote_json((a.datos_despues->>'id')::uuid),
          'autor', (select pf.nombre from public.perfiles pf where pf.id = a.autor_perfil_id),
          'canal', a.canal)
          order by a.creado_en), '[]'::jsonb)
        from public.audit_log a
       where a.tabla = 'lotes' and a.rpc in ('abrir_lote','agotar_lote')
         and a.tenant_id = public.current_tenant_id()
         and ((a.datos_despues->>'fecha_apertura')::date = p_fecha and (a.datos_despues->>'estado') = 'abierto'
              or (a.datos_despues->>'fecha_agotamiento')::date = p_fecha and (a.datos_despues->>'estado') = 'agotado')),
    'contraste_pedidos', (
      select c.contraste_pedidos from public.cierres_dia c
       where c.fecha = p_fecha and c.estado = 'confirmado'),
    'resumen_huecos', jsonb_build_object(
      'motor', (
        select coalesce(jsonb_agg(h), '[]'::jsonb)
          from public.producciones p,
               lateral jsonb_array_elements(coalesce(public.trazabilidad_produccion(p.id)->'huecos', '[]'::jsonb)) h
         where p.fecha = p_fecha and p.corregida_por is null),
      'produccion_sin_registrar', (
        select count(*) from public.cierres_dia c,
               lateral jsonb_array_elements(coalesce(c.lineas_pendientes, '[]'::jsonb))
         where c.fecha = p_fecha and c.estado = 'confirmado'),
      'captura', jsonb_build_object(
        'temperaturas_pendientes', (select count(*) from public.recepciones r
          where r.fecha = p_fecha and r.estado = 'confirmada' and r.temperatura_estado = 'pendiente'),
        'recepciones_borrador', (select count(*) from public.recepciones r
          where r.fecha = p_fecha and r.estado = 'borrador'),
        'cierre_confirmado', exists (select 1 from public.cierres_dia c
          where c.fecha = p_fecha and c.estado = 'confirmado'))))
$$;

create or replace function public.fn_informe_hash(p_payload jsonb)
returns text language sql immutable set search_path = '' as $$
  select encode(extensions.digest(p_payload::text, 'sha256'), 'hex')
$$;

create or replace function public.informe_dia(p_fecha date)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  payload jsonb := public.fn_informe_payload(p_fecha);
  ultimo record;
begin
  select version, hash, fijado_en into ultimo
    from public.informes_generados
   where fecha = p_fecha
   order by version desc limit 1;
  return payload || jsonb_build_object('metadatos', jsonb_build_object(
    'generado_en', now(),
    'ultimo_sync', (select max(s.inicio) from public.sync_runs s),
    'fijado', ultimo.version is not null,
    'version_fijada', ultimo.version,
    'fijado_en', ultimo.fijado_en,
    -- D14: la divergencia se muestra, el snapshot jamás se toca.
    'difiere_del_fijado', case when ultimo.hash is null then null
                               else public.fn_informe_hash(payload) <> ultimo.hash end));
end $$;

-- ---------- T31 — fijar_informe (snapshot append-only) ----------
create or replace function public.fijar_informe(
  p_fecha date,
  p_canal public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  payload jsonb;
  v int;
  h text;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  payload := public.fn_informe_payload(p_fecha);
  h := public.fn_informe_hash(payload);
  select coalesce(max(version), 0) + 1 into v
    from public.informes_generados where tenant_id = t and fecha = p_fecha;

  perform set_config('app.rpc', 'fijar_informe', true);
  insert into public.informes_generados
    (tenant_id, fecha, version, payload, hash, fijado_por, canal)
  values (t, p_fecha, v, payload, h, perfil, p_canal);
  perform set_config('app.rpc', '', true);

  return jsonb_build_object('fecha', p_fecha, 'version', v, 'hash', h);
end $$;

-- ---------- Grants ----------
revoke execute on function
  public.fn_lote_interno(text, date),
  public.cerrar_dia_produccion(uuid, jsonb, public.canal_captura),
  public.crear_produccion_manual(uuid, date, integer, public.canal_captura, integer, integer),
  public.descartar_cierre(uuid, text, public.canal_captura),
  public.pendientes_dia(int),
  public.fn_informe_payload(date), public.fn_informe_hash(jsonb),
  public.informe_dia(date),
  public.fijar_informe(date, public.canal_captura)
from public, anon;
grant execute on function
  public.fn_lote_interno(text, date),
  public.cerrar_dia_produccion(uuid, jsonb, public.canal_captura),
  public.crear_produccion_manual(uuid, date, integer, public.canal_captura, integer, integer),
  public.descartar_cierre(uuid, text, public.canal_captura),
  public.pendientes_dia(int),
  public.fn_informe_payload(date), public.fn_informe_hash(jsonb),
  public.informe_dia(date),
  public.fijar_informe(date, public.canal_captura)
to authenticated, service_role;

comment on function public.cerrar_dia_produccion(uuid, jsonb, public.canal_captura) is
  'T78/E2: confirma el cierre — crea producciones (receta congelada, lote interno), enlaza overrides, estampa pendientes.';
comment on function public.informe_dia(date) is
  'T31: vista viva del día (fuente única web/bot/export) con badge de divergencia contra el último fijado.';
comment on function public.fijar_informe(date, public.canal_captura) is
  'T31: snapshot completo + sha256 en informes_generados (append-only, versión N+1 por re-fijado).';

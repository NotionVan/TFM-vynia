-- ============================================================
-- 008 — ALTA RÁPIDA (T28), REGISTRO DE TEMPERATURA (T63, pieza BD) y
-- CORRECCIÓN DE RECEPCIÓN CONFIRMADA CON PROPAGACIÓN (T29).
--
-- T29 es el caso "Elena confirmó un OCR erróneo y se detecta días después":
--   · línea corregida = fila NUEVA con corrige_a; la errónea queda marcada.
--   · lote corregido = fila NUEVA enlazada (corrige_a) heredando el ciclo de
--     vida; el erróneo queda marcado (corregido_por), jamás borrado.
--   · devuelve INFORME DE IMPACTO: elaboraciones y producciones que
--     consumieron el lote erróneo e informes ya fijados de días afectados.
--   · motivo obligatorio; todo pasa por audit con app.motivo.
-- El motor lee cabezas de cadena (T03 §4.5): la corrección cambia la vista
-- viva de los días no fijados; los fijados muestran divergencia (badge).
-- ============================================================

-- ---------- T28 — alta rápida de proveedor/ingrediente + alias ----------
create or replace function public.alta_rapida(
  p_tipo           public.tipo_entidad_alias,
  p_nombre         text,
  p_texto_original text default null,   -- texto del documento; guarda alias si se pasa
  p_refrigerado    boolean default false,
  p_canal          public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  entidad uuid;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();
  if coalesce(trim(p_nombre), '') = '' then
    raise exception 'nombre_vacio: el alta necesita un nombre curado';
  end if;
  if p_tipo = 'producto' then
    raise exception 'tipo_no_soportado: los productos se dan de alta en su pantalla (el slug se congela, D11)';
  end if;

  if p_tipo = 'ingrediente' then
    insert into public.ingredientes (tenant_id, nombre, refrigerado)
    values (t, trim(p_nombre), coalesce(p_refrigerado, false))
    on conflict (tenant_id, nombre) do update set activo = true
    returning id into entidad;
  else
    insert into public.proveedores (tenant_id, nombre)
    values (t, trim(p_nombre))
    on conflict (tenant_id, nombre) do update set activo = true
    returning id into entidad;
  end if;

  if coalesce(trim(p_texto_original), '') <> ''
     and public.fn_normalizar(p_texto_original) <> public.fn_normalizar(p_nombre) then
    perform public.confirmar_alias(p_tipo, p_texto_original, entidad, p_canal);
  end if;

  return jsonb_build_object('tipo', p_tipo, 'entidad_id', entidad, 'nombre', trim(p_nombre),
    'alias_guardado', coalesce(trim(p_texto_original), '') <> ''
      and public.fn_normalizar(p_texto_original) <> public.fn_normalizar(p_nombre));
end $$;

-- ---------- T63 (pieza BD) — cierre de la temperatura pendiente ----------
create or replace function public.registrar_temperatura(
  p_recepcion_id uuid,
  p_rango        text,
  p_canal        public.canal_captura default 'bot')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare perfil uuid; rcp record;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  if coalesce(trim(p_rango), '') = '' then
    raise exception 'rango_obligatorio: indica el rango de temperatura (p. ej. ≤4°, 4-7°, >7°)';
  end if;
  select * into rcp from public.recepciones
   where id = p_recepcion_id and tenant_id = public.current_tenant_id();
  if not found then
    raise exception 'recepcion_no_encontrada: esa recepción no existe en este obrador';
  end if;
  if rcp.estado <> 'confirmada' or rcp.temperatura_estado <> 'pendiente' then
    raise exception 'temperatura_no_pendiente: esta recepción no tiene temperatura pendiente (estado: %/%)',
      rcp.estado, rcp.temperatura_estado;
  end if;
  perform set_config('app.rpc', 'registrar_temperatura', true);
  update public.recepciones
     set temperatura_estado = 'registrada', temperatura_rango = trim(p_rango)
   where id = rcp.id;
  perform set_config('app.rpc', '', true);
  return jsonb_build_object('recepcion_id', rcp.id, 'temperatura_rango', trim(p_rango));
end $$;

-- ---------- T29 — corrección de cabecera confirmada ----------
create or replace function public.corregir_cabecera_recepcion(
  p_recepcion_id uuid,
  p_motivo       text,
  p_proveedor_id uuid default null,
  p_fecha        date default null,
  p_check_etiquetado_sg boolean default null,
  p_etiquetado_incidencia text default null,
  p_canal        public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare perfil uuid; t uuid; rcp record;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: corregir una cabecera confirmada exige motivo';
  end if;
  select * into rcp from public.recepciones
   where id = p_recepcion_id and tenant_id = t;
  if not found then
    raise exception 'recepcion_no_encontrada: esa recepción no existe en este obrador';
  end if;
  if rcp.estado <> 'confirmada' then
    raise exception 'recepcion_no_confirmada: la cabecera en borrador se edita directamente';
  end if;
  if p_proveedor_id is not null and not exists (
      select 1 from public.proveedores where id = p_proveedor_id and tenant_id = t) then
    raise exception 'proveedor_no_encontrado: ese proveedor no existe en este obrador';
  end if;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'corregir_recepcion_confirmada', true);
  update public.recepciones
     set proveedor_id = coalesce(p_proveedor_id, proveedor_id),
         fecha = coalesce(p_fecha, fecha),
         check_etiquetado_sg = coalesce(p_check_etiquetado_sg, check_etiquetado_sg),
         etiquetado_incidencia = coalesce(p_etiquetado_incidencia, etiquetado_incidencia)
   where id = rcp.id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);
  return jsonb_build_object('recepcion_id', rcp.id, 'corregida', true);
end $$;

-- ---------- T29 — corrección de LÍNEA confirmada con propagación ----------
-- Parámetros NULL = conservar el valor de la línea original.
create or replace function public.corregir_linea_recepcion(
  p_linea_id       uuid,
  p_motivo         text,
  p_ingrediente_id uuid default null,
  p_n_lote         text default null,
  p_caducidad      date default null,
  p_cantidad       numeric default null,
  p_unidad         text default null,
  p_canal          public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  vieja record;
  est public.estado_recepcion;
  lote_viejo record;
  linea_nueva uuid;
  lote_nuevo uuid;
  impacto jsonb;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: corregir una línea confirmada exige motivo';
  end if;

  select * into vieja from public.recepcion_lineas
   where id = p_linea_id and tenant_id = t;
  if not found then
    raise exception 'linea_no_encontrada: esa línea no existe en este obrador';
  end if;
  if vieja.corregida_por is not null then
    raise exception 'linea_corregida: esa línea ya fue corregida; opera sobre la vigente';
  end if;
  select estado into est from public.recepciones where id = vieja.recepcion_id;
  if est <> 'confirmada' then
    raise exception 'recepcion_no_confirmada: las líneas en borrador se editan directamente';
  end if;
  if p_ingrediente_id is not null and not exists (
      select 1 from public.ingredientes where id = p_ingrediente_id and tenant_id = t) then
    raise exception 'ingrediente_no_encontrado: ese ingrediente no existe en este obrador';
  end if;

  select * into lote_viejo from public.lotes
   where recepcion_linea_id = vieja.id and corregido_por is null;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'corregir_recepcion_confirmada', true);

  -- 1) Línea nueva enlazada; la vieja queda marcada.
  insert into public.recepcion_lineas
    (tenant_id, recepcion_id, descripcion_original, ingrediente_id, n_lote,
     caducidad, cantidad, unidad, foto_etiqueta_path, confianza, extraido,
     corrige_a, motivo_correccion)
  values
    (t, vieja.recepcion_id, vieja.descripcion_original,
     coalesce(p_ingrediente_id, vieja.ingrediente_id),
     coalesce(p_n_lote, vieja.n_lote),
     coalesce(p_caducidad, vieja.caducidad),
     coalesce(p_cantidad, vieja.cantidad),
     coalesce(p_unidad, vieja.unidad),
     vieja.foto_etiqueta_path, vieja.confianza, vieja.extraido,
     vieja.id, p_motivo)
  returning id into linea_nueva;
  update public.recepcion_lineas
     set corregida_por = linea_nueva, motivo_correccion = p_motivo
   where id = vieja.id;

  -- 2) Lote nuevo enlazado al erróneo, heredando el ciclo de vida.
  --    (Primero nace cerrado; al marcar el viejo, hereda estado/fechas sin
  --     chocar con el índice P1 de "un abierto por ingrediente".)
  if lote_viejo.id is not null then
    insert into public.lotes
      (tenant_id, ingrediente_id, recepcion_linea_id, n_lote, caducidad,
       estado, corrige_a, motivo_correccion)
    values
      (t, coalesce(p_ingrediente_id, lote_viejo.ingrediente_id), linea_nueva,
       coalesce(p_n_lote, lote_viejo.n_lote),
       coalesce(p_caducidad, lote_viejo.caducidad),
       'cerrado', lote_viejo.id, p_motivo)
    returning id into lote_nuevo;
    update public.lotes
       set corregido_por = lote_nuevo, motivo_correccion = p_motivo
     where id = lote_viejo.id;
    if lote_viejo.fecha_apertura is not null then
      update public.lotes
         set estado = lote_viejo.estado,
             fecha_apertura = lote_viejo.fecha_apertura,
             fecha_agotamiento = lote_viejo.fecha_agotamiento
       where id = lote_nuevo;
    end if;
  end if;

  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  -- 3) Informe de impacto (obligatorio, D13): qué consumió el lote erróneo.
  --    fn_producciones_que_consumen se ejecuta sobre el NUEVO (cabeza de
  --    cadena): es lo que la vista viva mostrará a partir de ahora.
  impacto := jsonb_build_object(
    'elaboraciones_afectadas', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'elaboracion_id', e.id, 'receta', rc.nombre, 'fecha', e.fecha,
          'lote_interno', e.lote_interno)), '[]'::jsonb)
        from public.elaboracion_lotes el
        join public.elaboraciones e on e.id = el.elaboracion_id and e.corregida_por is null
        join public.recetas rc on rc.id = e.receta_id
       where el.lote_id = lote_viejo.id),
    'producciones_afectadas', case when lote_nuevo is null then '[]'::jsonb
      else public.fn_producciones_que_consumen(lote_nuevo) end,
    'informes_fijados_afectados', (
      select coalesce(jsonb_agg(distinct jsonb_build_object(
          'fecha', ig.fecha, 'version', ig.version)), '[]'::jsonb)
        from public.informes_generados ig
       where lote_viejo.id is not null
         and lote_viejo.fecha_apertura is not null
         and ig.fecha >= lote_viejo.fecha_apertura
         and ig.fecha <= coalesce(lote_viejo.fecha_agotamiento,
                                  (now() at time zone 'Europe/Madrid')::date)));

  return jsonb_build_object(
    'linea_original', vieja.id, 'linea_nueva', linea_nueva,
    'lote_original', lote_viejo.id, 'lote_nuevo', lote_nuevo,
    'impacto', impacto);
end $$;

-- ---------- Grants ----------
revoke execute on function
  public.alta_rapida(public.tipo_entidad_alias, text, text, boolean, public.canal_captura),
  public.registrar_temperatura(uuid, text, public.canal_captura),
  public.corregir_cabecera_recepcion(uuid, text, uuid, date, boolean, text, public.canal_captura),
  public.corregir_linea_recepcion(uuid, text, uuid, text, date, numeric, text, public.canal_captura)
from public, anon;
grant execute on function
  public.alta_rapida(public.tipo_entidad_alias, text, text, boolean, public.canal_captura),
  public.registrar_temperatura(uuid, text, public.canal_captura),
  public.corregir_cabecera_recepcion(uuid, text, uuid, date, boolean, text, public.canal_captura),
  public.corregir_linea_recepcion(uuid, text, uuid, text, date, numeric, text, public.canal_captura)
to authenticated, service_role;

comment on function public.alta_rapida(public.tipo_entidad_alias, text, text, boolean, public.canal_captura) is
  'T28: alta mínima de proveedor/ingrediente + alias del texto original en una llamada.';
comment on function public.registrar_temperatura(uuid, text, public.canal_captura) is
  'T63 (BD): única puerta de cierre de la temperatura pendiente (transición por lista cerrada).';
comment on function public.corregir_linea_recepcion(uuid, text, uuid, text, date, numeric, text, public.canal_captura) is
  'T29: línea + lote corregidos por fila nueva enlazada (nada se borra) con informe de impacto obligatorio.';

-- ============================================================
-- 012 — VALIDACIÓN DE RECETAS DESDE PDF (T50/T73)
--
-- Cierra el circuito del recetario por PDF: T36 dejó la extracción cruda en
-- receta_pdfs (receta:{nombre,rendimiento} + lineas:{componente_texto,…}) SIN
-- resolver componente→ingrediente|subreceta ni fijar tipo. Aquí, la revisión
-- humana la materializa en recetas + receta_lineas.
--
-- Flujo de DOS pasos (decisión de Javi, 9 jul), espejo de borrador→confirmado:
--   1) crear_receta_desde_pdf  → receta en BORRADOR (validada_en null) desde el
--      PDF extraído; nombre/rendimiento precargados. Las líneas se editan luego
--      directamente (authenticated tiene grant clase D sobre receta_lineas: la
--      web resuelve cada componente a ingrediente|subreceta y las inserta).
--   2) validar_receta          → congela (validada_en/por). Tras validar, los
--      triggers (fn_recetas_endurecidas / fn_receta_lineas_endurecidas) la hacen
--      inmutable; correcciones = versión nueva (corregir_receta_validada, T-futuro).
--
-- receta_lineas NO admite líneas sin resolver (check ingrediente XOR subreceta),
-- por eso el borrador nace SIN líneas y el buffer de líneas pendientes vive en la
-- web (leyendo receta_pdfs.extraccion); solo las líneas resueltas llegan a la BD.
--
-- Superficie WEB (authenticated), no service_role: tenant/perfil se derivan del
-- JWT (current_tenant_id / fn_perfil_actual), como confirmar_recepcion/alta_rapida.
-- SECURITY DEFINER ⇒ RLS no aplica dentro: se valida el tenant en CADA fila tocada.
-- ============================================================

-- La extracción trae 'rendimiento' (texto crudo, «12 unidades»); recetas no tenía
-- dónde guardarlo. Columna aditiva: solo se fija en borrador (edición libre) y
-- queda congelada tras validar (no está en la lista mutable de fn_recetas_endurecidas).
alter table public.recetas add column if not exists rendimiento text;

-- ============================================================
-- crear_receta_desde_pdf: receta en BORRADOR desde un PDF ya extraído.
-- Idempotente: si ya hay una receta vigente ligada a ese PDF, la devuelve.
-- ============================================================
create or replace function public.crear_receta_desde_pdf(
  p_pdf_id uuid,
  p_tipo   public.tipo_receta default 'final',
  p_canal  public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  pdf record;
  v_nombre text;
  v_rendimiento text;
  rid uuid;
  existente uuid;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  select * into pdf from public.receta_pdfs where id = p_pdf_id and tenant_id = t;
  if not found then
    raise exception 'receta_pdf_no_encontrado: ese PDF no existe en este obrador';
  end if;
  if pdf.estado <> 'extraido' then
    raise exception 'receta_pdf_no_extraido: el PDF está en estado % (se necesita una extracción válida)', pdf.estado;
  end if;

  -- Idempotencia: un doble clic no crea dos recetas para el mismo PDF.
  select id into existente from public.recetas
   where tenant_id = t and pdf_id = p_pdf_id and corregida_por is null;
  if existente is not null then
    return jsonb_build_object('receta_id', existente, 'idempotente', true);
  end if;

  v_nombre := nullif(trim(pdf.extraccion->'extraccion'->'receta'->'nombre'->>'valor'), '');
  v_rendimiento := nullif(trim(pdf.extraccion->'extraccion'->'receta'->'rendimiento'->>'valor'), '');
  if v_nombre is null then
    raise exception 'nombre_ilegible: el PDF no trae un nombre de receta legible; edítalo en la revisión antes de crearla';
  end if;

  -- slug se autocompleta por trigger (fn_slug_por_defecto). El unique parcial
  -- (tenant, nombre) sobre filas vigentes puede chocar con una receta ya existente.
  begin
    insert into public.recetas (tenant_id, nombre, tipo, pdf_id, rendimiento)
    values (t, v_nombre, p_tipo, p_pdf_id, v_rendimiento)
    returning id into rid;
  exception when unique_violation then
    raise exception 'receta_nombre_existe: ya hay una receta «%» en el catálogo; renómbrala o edita la existente', v_nombre;
  end;

  return jsonb_build_object('receta_id', rid, 'estado', 'borrador',
                            'nombre', v_nombre, 'rendimiento', v_rendimiento, 'tipo', p_tipo);
end $$;

-- ============================================================
-- guardar_lineas_receta: reemplaza TODAS las líneas de una receta en borrador
-- (borra + reinserta, como srv_guardar_extraccion con recepcion_lineas). Cada
-- línea trae ingrediente_id XOR subreceta_id (+ cantidad?, unidad?). El check de
-- la tabla y fn_bom_dos_niveles validan XOR y el BOM de 2 niveles; aquí se valida
-- además que las entidades referidas pertenezcan al obrador (RLS no aplica dentro).
-- ============================================================
create or replace function public.guardar_lineas_receta(
  p_receta_id uuid,
  p_lineas    jsonb,
  p_canal     public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  rec record;
  linea jsonb;
  v_ing uuid;
  v_sub uuid;
  n int := 0;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  select * into rec from public.recetas where id = p_receta_id and tenant_id = t;
  if not found then
    raise exception 'receta_no_encontrada: esa receta no existe en este obrador';
  end if;
  if rec.validada_en is not null then
    raise exception 'receta_validada_inmutable: una receta validada no admite cambios de líneas; corrígela por versión nueva';
  end if;
  if jsonb_typeof(coalesce(p_lineas, 'null'::jsonb)) <> 'array' then
    raise exception 'lineas_invalidas: se espera un array de líneas';
  end if;

  delete from public.receta_lineas where receta_id = p_receta_id and tenant_id = t;

  for linea in select * from jsonb_array_elements(p_lineas)
  loop
    v_ing := nullif(linea->>'ingrediente_id', '')::uuid;
    v_sub := nullif(linea->>'subreceta_id', '')::uuid;
    if num_nonnulls(v_ing, v_sub) <> 1 then
      raise exception 'linea_sin_resolver: cada línea debe ser un ingrediente O una subreceta (exactamente uno)';
    end if;
    if v_ing is not null and not exists (
         select 1 from public.ingredientes where id = v_ing and tenant_id = t) then
      raise exception 'ingrediente_ajeno: un ingrediente de la línea no pertenece a este obrador';
    end if;
    if v_sub is not null and not exists (
         select 1 from public.recetas where id = v_sub and tenant_id = t) then
      raise exception 'subreceta_ajena: una subreceta de la línea no pertenece a este obrador';
    end if;
    -- fn_bom_dos_niveles exige: receta padre 'final' + subreceta 'intermedia'.
    insert into public.receta_lineas
      (tenant_id, receta_id, ingrediente_id, subreceta_id, cantidad, unidad)
    values
      (t, p_receta_id, v_ing, v_sub,
       nullif(linea->>'cantidad','')::numeric, nullif(linea->>'unidad',''));
    n := n + 1;
  end loop;

  return jsonb_build_object('receta_id', p_receta_id, 'lineas', n);
end $$;

-- ============================================================
-- validar_receta: congela el borrador (validada_en/por). Exige >=1 línea. Las
-- cantidades NO son obligatorias en F1 (el BOM es para trazabilidad; el escandallo
-- con cantidades es F2). La transición borrador→validada es libre en los triggers
-- mientras validada_en era null; aquí solo se estampa autor + sello.
-- ============================================================
create or replace function public.validar_receta(
  p_receta_id uuid,
  p_canal     public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare perfil uuid; t uuid; rec record; n int;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  select * into rec from public.recetas where id = p_receta_id and tenant_id = t;
  if not found then
    raise exception 'receta_no_encontrada: esa receta no existe en este obrador';
  end if;
  if rec.validada_en is not null then
    raise exception 'receta_ya_validada: esta receta ya se validó el %',
      (rec.validada_en at time zone 'Europe/Madrid')::date;
  end if;
  select count(*) into n from public.receta_lineas where receta_id = p_receta_id and tenant_id = t;
  if n = 0 then
    raise exception 'receta_sin_lineas: no se valida una receta sin componentes';
  end if;

  perform set_config('app.rpc', 'validar_receta', true);
  update public.recetas
     set validada_en = now(), validada_por = perfil
   where id = p_receta_id;
  perform set_config('app.rpc', '', true);

  return jsonb_build_object('receta_id', p_receta_id, 'estado', 'validada', 'lineas', n);
end $$;

-- ============================================================
-- descartar_receta_borrador: DELETE está prohibido en recetas (compliance); un
-- borrador no deseado se DESACTIVA (activa=false). No libera el nombre vigente
-- (el unique parcial ignora 'activa'): renombrar antes si se quiere reutilizar.
-- ============================================================
create or replace function public.descartar_receta_borrador(
  p_receta_id uuid,
  p_motivo    text default null,
  p_canal     public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare perfil uuid; t uuid; rec record;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  select * into rec from public.recetas where id = p_receta_id and tenant_id = t;
  if not found then
    raise exception 'receta_no_encontrada: esa receta no existe en este obrador';
  end if;
  if rec.validada_en is not null then
    raise exception 'receta_validada_inmutable: una receta validada no se descarta; (des)actívala con motivo';
  end if;

  if p_motivo is not null and trim(p_motivo) <> '' then
    perform set_config('app.motivo', p_motivo, true);
  end if;
  update public.recetas set activa = false where id = p_receta_id;
  perform set_config('app.motivo', '', true);

  return jsonb_build_object('receta_id', p_receta_id, 'activa', false);
end $$;

-- ---------- Grants: superficie de la web (authenticated) ----------
do $$
declare fn text;
begin
  foreach fn in array array[
    'crear_receta_desde_pdf(uuid,public.tipo_receta,public.canal_captura)',
    'guardar_lineas_receta(uuid,jsonb,public.canal_captura)',
    'validar_receta(uuid,public.canal_captura)',
    'descartar_receta_borrador(uuid,text,public.canal_captura)']
  loop
    execute format('revoke execute on function public.%s from public, anon', fn);
    execute format('grant execute on function public.%s to authenticated, service_role', fn);
  end loop;
end $$;

comment on function public.crear_receta_desde_pdf(uuid,public.tipo_receta,public.canal_captura) is
  'T50/T73: crea una receta en borrador desde un PDF extraído (idempotente por pdf_id).';
comment on function public.validar_receta(uuid,public.canal_captura) is
  'T50/T73: congela una receta borrador (validada_en/por); exige >=1 línea.';

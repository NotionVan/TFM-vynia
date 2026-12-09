-- ============================================================
-- 010 — API DE PDFs DE RECETA PARA LA EXTRACCIÓN (E3: T36)
--
-- Superficie EXCLUSIVA de la Edge Function extraer-receta (service_role): sube
-- el PDF, crea la fila receta_pdfs y persiste la extracción. La receta como tal
-- (recetas + receta_lineas) NO se crea aquí: eso es la revisión/validación
-- humana (T50/T73), que resuelve componente→ingrediente|subreceta y fija el tipo.
--
-- Convenciones idénticas a 009: SECURITY DEFINER, fn_srv_contexto fija GUCs y
-- valida perfil∈tenant, errores tipados, EXECUTE solo service_role.
-- ============================================================

-- srv_crear_receta_pdf: registra el PDF subido (estado 'subido').
create or replace function public.srv_crear_receta_pdf(
  p_tenant       uuid,
  p_perfil       uuid,
  p_storage_path text,
  p_canal        public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare pid uuid;
begin
  perform public.fn_srv_contexto(p_tenant, p_perfil, p_canal, 'srv_crear_receta_pdf');
  if coalesce(trim(p_storage_path), '') = '' then
    raise exception 'storage_obligatorio: falta la ruta del PDF en Storage';
  end if;
  insert into public.receta_pdfs (tenant_id, storage_path, estado)
  values (p_tenant, p_storage_path, 'subido')
  returning id into pid;
  return jsonb_build_object('receta_pdf_id', pid, 'estado', 'subido');
end $$;

-- srv_guardar_extraccion_receta: persiste el sobre {extraccion, metadatos} en el
-- PDF; estado 'extraido' si válido, 'error' (con error_motivo) si no. El bruto
-- se guarda SIEMPRE (T06 §3.6). No materializa recetas ni líneas.
create or replace function public.srv_guardar_extraccion_receta(
  p_tenant uuid,
  p_perfil uuid,
  p_pdf_id uuid,
  p_sobre  jsonb,
  p_canal  public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  r record;
  extr     jsonb   := p_sobre->'extraccion';
  modelo   text    := p_sobre->'metadatos'->>'modelo';
  pversion text    := p_sobre->'metadatos'->>'prompt_version';
  valida   boolean := coalesce((p_sobre->'metadatos'->>'valida')::boolean, true);
  errmsg   text    := p_sobre->'metadatos'->>'error_validacion';
begin
  perform public.fn_srv_contexto(p_tenant, p_perfil, p_canal, 'srv_guardar_extraccion_receta');
  if p_sobre->'metadatos' is null or extr is null then
    raise exception 'sobre_invalido: se espera {extraccion, metadatos} (T06 §4.7)';
  end if;
  select * into r from public.receta_pdfs where id = p_pdf_id and tenant_id = p_tenant;
  if not found then
    raise exception 'receta_pdf_no_encontrado: ese PDF no existe en este obrador';
  end if;
  if r.estado = 'extraido' then
    raise exception 'receta_pdf_ya_extraido: este PDF ya tiene extracción (re-subir es un PDF nuevo)';
  end if;
  update public.receta_pdfs
     set extraccion = p_sobre,
         modelo_version = modelo,
         prompt_version = pversion,
         estado = (case when valida then 'extraido' else 'error' end)::public.estado_receta_pdf,
         error_motivo = case when valida then null else coalesce(errmsg, 'extraccion_invalida') end
   where id = p_pdf_id;
  return jsonb_build_object('receta_pdf_id', p_pdf_id,
                            'estado', case when valida then 'extraido' else 'error' end);
end $$;

-- ---------- Grants: superficie exclusiva de service_role ----------
do $$
declare fn text;
begin
  foreach fn in array array[
    'srv_crear_receta_pdf(uuid,uuid,text,public.canal_captura)',
    'srv_guardar_extraccion_receta(uuid,uuid,uuid,jsonb,public.canal_captura)']
  loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', fn);
    execute format('grant execute on function public.%s to service_role', fn);
  end loop;
end $$;

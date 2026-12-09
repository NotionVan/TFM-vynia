-- ============================================================
-- Suite de la API de PDFs de receta para extracción — 010 (E3: T36)
-- Aceptaciones:
--   · srv_crear_receta_pdf registra el PDF (estado 'subido').
--   · srv_guardar_extraccion_receta persiste el sobre y marca 'extraido' si
--     válido, 'error' con motivo si no; el bruto se guarda siempre; no se
--     re-extrae un PDF ya extraído.
--   · superficie exclusiva de service_role; perfil de otro tenant rechazado.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite recetas PDF (010) ==='

begin;

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
  r jsonb; pid uuid; sobre jsonb;
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.perfil_id', javi::text, true);
  perform set_config('app.tenant_id', t1::text, true);

  -- ---------- crear ----------
  r := public.srv_crear_receta_pdf(t1, javi, 'vynia/receta_pdf/brownie.pdf', 'web');
  pid := (r->>'receta_pdf_id')::uuid;
  perform pg_temp.chk(
    (select estado = 'subido' and storage_path = 'vynia/receta_pdf/brownie.pdf'
       from public.receta_pdfs where id = pid),
    '(010a): PDF de receta registrado en estado subido');

  begin
    perform public.srv_crear_receta_pdf(t1, javi, '   ', 'web');
    raise exception 'FAIL (010b): PDF sin ruta no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('storage_obligatorio:' in sqlerrm) <> 1 then
      raise exception 'FAIL (010b): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (010b): exige ruta de Storage';

  -- ---------- guardar extracción válida ----------
  sobre := jsonb_build_object(
    'extraccion', jsonb_build_object(
      'schema_version','receta-pdf.v0','tipo_documento','receta_pdf',
      'ilegible',false,'motivo_ilegible',null,
      'receta', jsonb_build_object('nombre', jsonb_build_object('valor','Brownie sin gluten','confianza',0.97,'ilegible',false)),
      'lineas', jsonb_build_array(
        jsonb_build_object('texto_original','Chocolate 200 g',
          'componente_texto', jsonb_build_object('valor','Chocolate negro','confianza',0.95,'ilegible',false),
          'cantidad', jsonb_build_object('valor',200,'confianza',0.94,'ilegible',false),
          'unidad', jsonb_build_object('valor','g','confianza',0.95,'ilegible',false)))),
    'metadatos', jsonb_build_object('modelo','claude-test','prompt_version','prompt-receta-pdf.v1','valida',true));
  r := public.srv_guardar_extraccion_receta(t1, javi, pid, sobre, 'web');
  perform pg_temp.chk(
    (r->>'estado') = 'extraido'
    and (select estado = 'extraido' and modelo_version = 'claude-test'
             and prompt_version = 'prompt-receta-pdf.v1' and error_motivo is null
             and extraccion->'extraccion'->'receta'->'nombre'->>'valor' = 'Brownie sin gluten'
           from public.receta_pdfs where id = pid),
    '(010c): extracción válida → estado extraido, sobre y versiones persistidos');

  begin
    perform public.srv_guardar_extraccion_receta(t1, javi, pid, sobre, 'web');
    raise exception 'FAIL (010d): re-extraer un PDF ya extraído no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('receta_pdf_ya_extraido:' in sqlerrm) <> 1 then
      raise exception 'FAIL (010d): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (010d): un PDF ya extraído no se re-extrae';

  -- ---------- extracción inválida → error, bruto igualmente ----------
  r := public.srv_crear_receta_pdf(t1, javi, 'vynia/receta_pdf/ilegible.pdf', 'web');
  pid := (r->>'receta_pdf_id')::uuid;
  r := public.srv_guardar_extraccion_receta(t1, javi, pid,
        jsonb_build_object('extraccion', jsonb_build_object('salida_no_json','blah'),
                           'metadatos', jsonb_build_object('modelo','claude-test',
                             'prompt_version','prompt-receta-pdf.v1','valida',false,
                             'error_validacion','no valida contra el esquema')), 'web');
  perform pg_temp.chk(
    (r->>'estado') = 'error'
    and (select estado = 'error' and error_motivo = 'no valida contra el esquema'
             and extraccion is not null
           from public.receta_pdfs where id = pid),
    '(010e): extracción inválida → estado error con motivo, bruto igualmente guardado');
end $$;

-- ---------- superficie exclusiva de service_role ----------
do $$
begin
  perform pg_temp.chk(
    not has_function_privilege('authenticated',
      'public.srv_crear_receta_pdf(uuid,uuid,text,public.canal_captura)', 'execute')
    and not has_function_privilege('anon',
      'public.srv_guardar_extraccion_receta(uuid,uuid,uuid,jsonb,public.canal_captura)', 'execute')
    and has_function_privilege('service_role',
      'public.srv_crear_receta_pdf(uuid,uuid,text,public.canal_captura)', 'execute'),
    '(010f): la superficie de recetas PDF es exclusiva de service_role');
end $$;

-- ---------- perfil de otro tenant, rechazado ----------
do $$
begin
  begin
    perform public.srv_crear_receta_pdf(
      '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000ff',
      'x.pdf', 'web');
    raise exception 'FAIL (010g): perfil inexistente no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('perfil_invalido:' in sqlerrm) <> 1 then
      raise exception 'FAIL (010g): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (010g): perfil de otro obrador rechazado';
end $$;

rollback;
\echo '=== Suite recetas PDF: todos los tests PASS (fixtures revertidos) ==='

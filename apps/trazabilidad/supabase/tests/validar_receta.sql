-- ============================================================
-- Suite de validación de recetas desde PDF — 012 (T50/T73)
-- Aceptaciones:
--   · crear_receta_desde_pdf: borrador desde un PDF 'extraido', idempotente por
--     pdf_id; rechaza PDF no extraído y nombre ilegible.
--   · guardar_lineas_receta: reemplaza líneas (borra+reinserta), exige XOR
--     ingrediente/subreceta, valida tenant, respeta BOM de 2 niveles.
--   · validar_receta: exige >=1 línea, congela (validada_en/por); ya validada e
--     inmutable después.
--   · descartar_receta_borrador: desactiva un borrador (nunca DELETE).
--   · superficie de la web: authenticated ejecuta; anon no.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite validación de recetas (012) ==='

begin;

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

do $$
declare
  t1   constant uuid := '00000000-0000-4000-8000-000000000001';
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
  sobre jsonb; r jsonb;
  pid_ok uuid; pid_subido uuid; pid_sinnombre uuid;
  rid uuid; rid_inter uuid;
  ing_choco uuid; ing_harina uuid;
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.perfil_id', javi::text, true);
  perform set_config('app.tenant_id', t1::text, true);

  -- ---------- Fixtures: ingredientes + PDF extraído + subreceta intermedia ----------
  insert into public.ingredientes (tenant_id, nombre) values (t1, 'Chocolate Test 012')
    returning id into ing_choco;
  insert into public.ingredientes (tenant_id, nombre) values (t1, 'Harina Test 012')
    returning id into ing_harina;
  -- subreceta intermedia (validada) para el caso BOM correcto
  insert into public.recetas (tenant_id, nombre, tipo, validada_en, validada_por)
    values (t1, 'Relleno Intermedio 012', 'intermedia', now(), javi) returning id into rid_inter;

  sobre := jsonb_build_object(
    'extraccion', jsonb_build_object(
      'schema_version','receta-pdf.v0','tipo_documento','receta_pdf',
      'ilegible',false,'motivo_ilegible',null,
      'receta', jsonb_build_object(
        'nombre', jsonb_build_object('valor','Tarta Test 012','confianza',0.97,'ilegible',false),
        'rendimiento', jsonb_build_object('valor','12 unidades','confianza',0.9,'ilegible',false)),
      'lineas', jsonb_build_array()),
    'metadatos', jsonb_build_object('modelo','claude-test','prompt_version','prompt-receta-pdf.v1','valida',true));

  r := public.srv_crear_receta_pdf(t1, javi, 'vynia/receta_pdf/tarta-012.pdf', 'web');
  pid_ok := (r->>'receta_pdf_id')::uuid;
  perform public.srv_guardar_extraccion_receta(t1, javi, pid_ok, sobre, 'web');

  -- ---------- crear_receta_desde_pdf ----------
  r := public.crear_receta_desde_pdf(pid_ok, 'final', 'web');
  rid := (r->>'receta_id')::uuid;
  perform pg_temp.chk(
    (r->'idempotente') is null and r->>'estado' = 'borrador' and r->>'rendimiento' = '12 unidades'
    and (select validada_en is null and tipo = 'final' and pdf_id = pid_ok
             and rendimiento = '12 unidades' and slug is not null and slug <> ''
           from public.recetas where id = rid),
    '(012a): crea receta borrador desde el PDF (nombre/rendimiento/tipo/pdf_id, slug auto)');

  -- idempotencia por pdf_id
  r := public.crear_receta_desde_pdf(pid_ok, 'final', 'web');
  perform pg_temp.chk(
    (r->>'receta_id')::uuid = rid and (r->>'idempotente')::boolean = true
    and (select count(*) = 1 from public.recetas where pdf_id = pid_ok and corregida_por is null),
    '(012b): un segundo crear con el mismo PDF devuelve la receta existente (no duplica)');

  -- PDF en estado 'subido' (no extraído) → rechazo
  r := public.srv_crear_receta_pdf(t1, javi, 'vynia/receta_pdf/subido-012.pdf', 'web');
  pid_subido := (r->>'receta_pdf_id')::uuid;
  begin
    perform public.crear_receta_desde_pdf(pid_subido, 'final', 'web');
    raise exception 'FAIL (012c): PDF no extraído no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('receta_pdf_no_extraido:' in sqlerrm) <> 1 then
      raise exception 'FAIL (012c): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (012c): un PDF sin extracción no puede crear receta';

  -- nombre ilegible (extracción sin nombre) → rechazo
  r := public.srv_crear_receta_pdf(t1, javi, 'vynia/receta_pdf/sinnombre-012.pdf', 'web');
  pid_sinnombre := (r->>'receta_pdf_id')::uuid;
  perform public.srv_guardar_extraccion_receta(t1, javi, pid_sinnombre,
    jsonb_build_object(
      'extraccion', jsonb_build_object(
        'schema_version','receta-pdf.v0','tipo_documento','receta_pdf','ilegible',false,
        'motivo_ilegible',null,
        'receta', jsonb_build_object(
          'nombre', jsonb_build_object('valor',null,'confianza',0,'ilegible',true),
          'rendimiento', jsonb_build_object('valor',null,'confianza',0,'ilegible',true)),
        'lineas', jsonb_build_array()),
      'metadatos', jsonb_build_object('modelo','claude-test','prompt_version','prompt-receta-pdf.v1','valida',true)), 'web');
  begin
    perform public.crear_receta_desde_pdf(pid_sinnombre, 'final', 'web');
    raise exception 'FAIL (012d): nombre ilegible no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('nombre_ilegible:' in sqlerrm) <> 1 then
      raise exception 'FAIL (012d): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (012d): un PDF sin nombre legible no crea receta';

  -- ---------- guardar_lineas_receta ----------
  r := public.guardar_lineas_receta(rid,
    jsonb_build_array(
      jsonb_build_object('ingrediente_id', ing_choco, 'cantidad', 200, 'unidad', 'g'),
      jsonb_build_object('ingrediente_id', ing_harina)),  -- cantidad/unidad opcionales
    'web');
  perform pg_temp.chk(
    (r->>'lineas')::int = 2
    and (select count(*) = 2 from public.receta_lineas where receta_id = rid)
    and (select cantidad = 200 and unidad = 'g' from public.receta_lineas
          where receta_id = rid and ingrediente_id = ing_choco),
    '(012e): guardar_lineas materializa las líneas resueltas (cantidad/unidad opcionales)');

  -- re-guardar reemplaza (no acumula): 1 línea de ingrediente + 1 de subreceta intermedia
  r := public.guardar_lineas_receta(rid,
    jsonb_build_array(
      jsonb_build_object('ingrediente_id', ing_choco),
      jsonb_build_object('subreceta_id', rid_inter)),
    'web');
  perform pg_temp.chk(
    (r->>'lineas')::int = 2
    and (select count(*) = 2 from public.receta_lineas where receta_id = rid)
    and (select count(*) = 1 from public.receta_lineas where receta_id = rid and subreceta_id = rid_inter),
    '(012f): re-guardar líneas reemplaza (borra+reinserta); admite subreceta intermedia (BOM 2 niveles)');

  -- línea sin resolver (ni ingrediente ni subreceta) → rechazo
  begin
    perform public.guardar_lineas_receta(rid,
      jsonb_build_array(jsonb_build_object('cantidad', 5)), 'web');
    raise exception 'FAIL (012g): línea sin resolver no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('linea_sin_resolver:' in sqlerrm) <> 1 then
      raise exception 'FAIL (012g): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (012g): una línea sin ingrediente ni subreceta se rechaza';

  -- ingrediente de otro obrador (uuid inexistente en el tenant) → rechazo
  begin
    perform public.guardar_lineas_receta(rid,
      jsonb_build_array(jsonb_build_object('ingrediente_id', '00000000-0000-4000-8000-0000000000fe')), 'web');
    raise exception 'FAIL (012h): ingrediente ajeno no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('ingrediente_ajeno:' in sqlerrm) <> 1 then
      raise exception 'FAIL (012h): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (012h): un ingrediente que no es del obrador se rechaza';

  -- BOM: una subreceta que NO es intermedia (usamos la propia receta final) → rechazo por trigger
  begin
    perform public.guardar_lineas_receta(rid,
      jsonb_build_array(jsonb_build_object('subreceta_id', rid)), 'web');
    raise exception 'FAIL (012i): subreceta no-intermedia no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if sqlerrm not like '%intermedia%' then
      raise exception 'FAIL (012i): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (012i): el BOM exige que la subreceta sea intermedia';

  -- dejar 2 líneas válidas para poder validar
  perform public.guardar_lineas_receta(rid,
    jsonb_build_array(
      jsonb_build_object('ingrediente_id', ing_choco),
      jsonb_build_object('subreceta_id', rid_inter)), 'web');

  -- ---------- validar_receta ----------
  r := public.validar_receta(rid, 'web');
  perform pg_temp.chk(
    (r->>'estado') = 'validada' and (r->>'lineas')::int = 2
    and (select validada_en is not null and validada_por = javi from public.recetas where id = rid),
    '(012j): validar congela la receta con autor y sello');

  -- ya validada: guardar_lineas y validar de nuevo, ambos rechazados
  begin
    perform public.guardar_lineas_receta(rid, jsonb_build_array(jsonb_build_object('ingrediente_id', ing_choco)), 'web');
    raise exception 'FAIL (012k): editar líneas de validada no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('receta_validada_inmutable:' in sqlerrm) <> 1 then
      raise exception 'FAIL (012k): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (012k): una receta validada no admite cambios de líneas';

  begin
    perform public.validar_receta(rid, 'web');
    raise exception 'FAIL (012l): revalidar no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('receta_ya_validada:' in sqlerrm) <> 1 then
      raise exception 'FAIL (012l): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (012l): una receta ya validada no se revalida';

  -- validar sin líneas → rechazo (usamos una receta nueva vacía)
  insert into public.recetas (tenant_id, nombre, tipo) values (t1, 'Vacia Test 012', 'final') returning id into rid;
  begin
    perform public.validar_receta(rid, 'web');
    raise exception 'FAIL (012m): validar sin líneas no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('receta_sin_lineas:' in sqlerrm) <> 1 then
      raise exception 'FAIL (012m): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (012m): no se valida una receta sin componentes';

  -- ---------- descartar_receta_borrador ----------
  r := public.descartar_receta_borrador(rid, 'PDF equivocado', 'web');
  perform pg_temp.chk(
    (r->>'activa')::boolean = false and (select activa = false from public.recetas where id = rid),
    '(012n): descartar un borrador lo desactiva (jamás DELETE)');
end $$;

-- ---------- 016 — crear_receta_manual (alta sin PDF) ----------
do $$
declare
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
  t1   constant uuid := '00000000-0000-4000-8000-000000000001';
  r jsonb;
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.perfil_id', javi::text, true);
  perform set_config('app.tenant_id', t1::text, true);

  r := public.crear_receta_manual('Receta Manual Test 016', 'intermedia', '2 kg', 'web');
  perform pg_temp.chk(
    (r->>'receta_id') is not null
    and (select tipo = 'intermedia' and validada_en is null and slug = public.fn_slug('Receta Manual Test 016')
           from public.recetas where id = (r->>'receta_id')::uuid),
    '(016a): crear_receta_manual crea el borrador con slug y tipo congelados');

  begin
    perform public.crear_receta_manual('Receta Manual Test 016', 'final', null, 'web');
    raise exception 'FAIL (016b): permitió duplicar el nombre vigente';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('receta_duplicada:' in sqlerrm) <> 1 then
      raise exception 'FAIL (016b): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (016b): nombre vigente duplicado, rechazado';

  begin
    perform public.crear_receta_manual('   ', 'final', null, 'web');
    raise exception 'FAIL (016c): permitió nombre vacío';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('nombre_vacio:' in sqlerrm) <> 1 then
      raise exception 'FAIL (016c): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (016c): nombre vacío, rechazado';

  -- (017) descartar libera el nombre: se puede volver a crear (caso Brookie)
  perform public.descartar_receta_borrador(
    ((public.crear_receta_manual('Receta Reutilizable 017', 'final', null, 'web'))->>'receta_id')::uuid,
    'borrador equivocado', 'web');
  r := public.crear_receta_manual('Receta Reutilizable 017', 'intermedia', null, 'web');
  perform pg_temp.chk(
    (r->>'receta_id') is not null and (r->>'tipo') = 'intermedia',
    '(017a): un nombre descartado se puede reutilizar (incluso con otro tipo)');
end $$;

-- ---------- superficie de la web: authenticated sí, anon no ----------
do $$
begin
  perform pg_temp.chk(
    has_function_privilege('authenticated',
      'public.crear_receta_desde_pdf(uuid,public.tipo_receta,public.canal_captura)', 'execute')
    and has_function_privilege('authenticated',
      'public.validar_receta(uuid,public.canal_captura)', 'execute')
    and not has_function_privilege('anon',
      'public.guardar_lineas_receta(uuid,jsonb,public.canal_captura)', 'execute')
    and not has_function_privilege('anon',
      'public.validar_receta(uuid,public.canal_captura)', 'execute')
    and has_function_privilege('authenticated',
      'public.crear_receta_manual(text,public.tipo_receta,text,public.canal_captura)', 'execute')
    and not has_function_privilege('anon',
      'public.crear_receta_manual(text,public.tipo_receta,text,public.canal_captura)', 'execute'),
    '(012o): las RPCs de validación las ejecuta authenticated, nunca anon');
end $$;

rollback;
\echo '=== Suite validación de recetas: todos los tests PASS (fixtures revertidos) ==='

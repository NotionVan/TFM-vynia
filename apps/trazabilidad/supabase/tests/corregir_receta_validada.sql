-- ============================================================
-- Suite de corrección de recetas validadas — 031
-- Aceptaciones:
--   · corregir_receta_validada abre un BORRADOR (copia con líneas, corrige_a y
--     motivo); la validada sigue vigente e intacta hasta validar; idempotente.
--   · Rechaza: borrador, versión ya sustituida, receta retirada, sin motivo.
--   · validar_receta sobre una corrección hace el swap atómico: la vieja queda
--     corregida_por, la nueva vigente, UN solo nombre/slug vigente, los mapeos
--     producto→receta pasan a la versión nueva, y devuelve el informe de impacto.
--   · Lo pasado NO se reescribe en la tabla: producciones.receta_id sigue en la
--     versión vieja (el motor sigue la cadena hasta la cabeza), y un cierre
--     posterior congela la versión nueva.
--   · El día con informe fijado muestra divergencia; el snapshot no se toca.
--   · Cancelar (descartar el borrador) deja la validada intacta.
--   · La versión vieja sigue inmutable (UPDATE / líneas / DELETE prohibidos).
--   · Avisos de validación: sin rendimiento / líneas sin cantidad (no bloquean).
--   · Rendimiento propuesto desde el PDF cuando la validada no lo tenía.
--   · Subrecetas: la copia apunta a la cabeza de la intermedia corregida.
--   · Aislamiento: un usuario de otro obrador no puede corregir ni validar.
--   · Superficie: anon no ejecuta corregir_receta_validada.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite corrección de recetas validadas (031) ==='

begin;

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- Ejecuta una sentencia y comprueba que falla con un mensaje que empieza por p_prefijo.
create or replace function pg_temp.falla(p_sql text, p_prefijo text, p_msg text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FAIL % (no falló)', p_msg;
exception when others then
  if sqlerrm like 'FAIL %' then raise; end if;
  if sqlerrm not like p_prefijo || '%' then
    raise exception 'FAIL % (falló con otro error: %)', p_msg, sqlerrm;
  end if;
  raise notice 'PASS %', p_msg;
end $$;

do $$
declare
  t1   constant uuid := '00000000-0000-4000-8000-000000000001';
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
  ing_a uuid; ing_b uuid; ing_nuevo uuid;
  banana uuid; borrador uuid; corr uuid; corr2 uuid; nueva uuid;
  pid uuid; prod_pasada uuid;
  r jsonb; a jsonb;
  n int; hoy date := public.fn_hoy_local();
  pasado constant date := date '2026-07-01';
  pdf uuid; sobre jsonb;
  rid_pdf uuid; rid_pdf_corr uuid;
  inter uuid; inter2 uuid; final_i uuid; final_i_corr uuid;
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.perfil_id', javi::text, true);
  perform set_config('app.tenant_id', t1::text, true);

  insert into public.ingredientes (tenant_id, nombre) values (t1, 'Plátano 031') returning id into ing_a;
  insert into public.ingredientes (tenant_id, nombre) values (t1, 'Harina 031') returning id into ing_b;
  insert into public.ingredientes (tenant_id, nombre) values (t1, 'Harina de arroz 031') returning id into ing_nuevo;

  -- «banana bread»: validada SIN rendimiento y con una línea sin cantidad (caso real).
  insert into public.recetas (tenant_id, nombre, tipo) values (t1, 'Banana bread 031', 'final') returning id into banana;
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id, cantidad, unidad) values (t1, banana, ing_a, 3, 'ud');
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id) values (t1, banana, ing_b);
  r := public.validar_receta(banana, 'sistema');
  perform pg_temp.chk(r->'avisos' ? 'sin_rendimiento' and r->'avisos' ? 'lineas_sin_cantidad'
    and r->>'estado' = 'validada' and r->'corrige_a' = 'null'::jsonb and r->'impacto' = 'null'::jsonb,
    '(031a): validar un borrador normal sigue igual y AVISA de sin_rendimiento y líneas sin cantidad (no bloquea)');

  -- Producto con la receta asignada, una producción PASADA (congela la vieja) y su informe fijado.
  r := public.crear_producto('Banana bread producto 031', 'web');
  pid := (r->>'producto_id')::uuid;
  perform public.asignar_receta_a_producto(pid, banana, 'web');
  r := public.crear_produccion_manual(pid, pasado, 4, 'sistema', null, null);
  select id into prod_pasada from public.producciones where producto_id = pid and fecha = pasado;
  perform public.fijar_informe(pasado, 'sistema');

  -- ---------- Rechazos de corregir ----------
  insert into public.recetas (tenant_id, nombre, tipo) values (t1, 'Borrador 031', 'final') returning id into borrador;
  perform pg_temp.falla(format('select public.corregir_receta_validada(%L, %L, ''sistema'')', borrador, 'x'),
    'receta_sin_validar:', '(031b): no se corrige un borrador (se edita directamente)');
  perform pg_temp.falla(format('select public.corregir_receta_validada(%L, %L, ''sistema'')', banana, '  '),
    'motivo_obligatorio:', '(031c): la corrección exige motivo');
  perform pg_temp.falla(format('select public.corregir_receta_validada(%L, %L, ''sistema'')', gen_random_uuid(), 'x'),
    'receta_no_encontrada:', '(031d): receta inexistente');

  -- ---------- Abrir la corrección ----------
  r := public.corregir_receta_validada(banana, 'Faltaba el rendimiento y la cantidad de harina', 'sistema');
  corr := (r->>'receta_id')::uuid;
  perform pg_temp.chk(corr is not null and corr <> banana and (r->>'lineas')::int = 2
    and r->>'estado' = 'borrador' and r->>'corrige_a' = banana::text,
    '(031e): abre un borrador de corrección con las 2 líneas copiadas');
  perform pg_temp.chk((select validada_en is null and corrige_a = banana and nombre = 'Banana bread 031'
        and slug = (select slug from public.recetas where id = banana)
        and motivo_correccion = 'Faltaba el rendimiento y la cantidad de harina'
        and tipo = 'final' and activa from public.recetas where id = corr),
    '(031f): el borrador lleva el mismo nombre y slug, corrige_a y el motivo');
  perform pg_temp.chk((select corregida_por is null and validada_en is not null from public.recetas where id = banana)
    and (select count(*) from public.producto_mapeos where producto_id = pid and activo and receta_id = banana) = 1,
    '(031g): mientras tanto la validada SIGUE vigente y su mapeo intacto');

  r := public.corregir_receta_validada(banana, 'otro motivo', 'sistema');
  perform pg_temp.chk((r->>'receta_id')::uuid = corr and (r->>'idempotente')::boolean,
    '(031h): idempotente: una segunda corrección abierta devuelve la misma');

  -- El nombre sigue reservado: crear otra receta con ese nombre falla.
  perform pg_temp.falla(format('select public.crear_receta_manual(%L, ''final'', null, ''sistema'')', 'Banana bread 031'),
    'receta_duplicada:', '(031i): el nombre sigue ocupado por la vigente mientras hay corrección abierta');

  -- ---------- La vieja sigue inmutable ----------
  perform pg_temp.falla(format('update public.recetas set rendimiento = ''hack'' where id = %L', banana),
    'recetas: una receta validada es inmutable', '(031j): UPDATE directo de la validada, prohibido');
  perform pg_temp.falla(format('delete from public.receta_lineas where receta_id = %L', banana),
    'receta_lineas: las líneas de una receta validada son inmutables', '(031k): borrar líneas de la validada, prohibido');
  perform pg_temp.falla(format('delete from public.recetas where id = %L', banana),
    'recetas: DELETE prohibido', '(031l): DELETE de la validada, prohibido');
  perform pg_temp.falla(format('select public.guardar_lineas_receta(%L, ''[]''::jsonb, ''sistema'')', banana),
    'receta_validada_inmutable:', '(031m): guardar_lineas sobre la validada, prohibido');

  -- ---------- Editar el borrador y validar la corrección ----------
  update public.recetas set rendimiento = '1 pan de 900 g' where id = corr;
  perform public.guardar_lineas_receta(corr, jsonb_build_array(
    jsonb_build_object('ingrediente_id', ing_a, 'cantidad', 3, 'unidad', 'ud'),
    jsonb_build_object('ingrediente_id', ing_b, 'cantidad', 0.25, 'unidad', 'kg'),
    jsonb_build_object('ingrediente_id', ing_nuevo, 'cantidad', 0.1, 'unidad', 'kg')), 'sistema');

  r := public.validar_receta(corr, 'sistema');
  perform pg_temp.chk(r->>'estado' = 'validada' and (r->>'lineas')::int = 3
    and jsonb_array_length(r->'avisos') = 0 and (r->>'mapeos_movidos')::int = 1
    and r->>'corrige_a' = banana::text,
    '(031n): validar la corrección: 3 líneas, sin avisos, 1 mapeo movido');
  perform pg_temp.chk((r->'impacto'->>'producciones_pasadas')::int = 1
    and (r->'impacto'->>'dias_con_informe_fijado')::int = 1,
    '(031o): informe de impacto: 1 producción pasada, 1 día con informe fijado');
  perform pg_temp.chk((select corregida_por = corr from public.recetas where id = banana)
    and (select validada_en is not null and corregida_por is null from public.recetas where id = corr),
    '(031p): la vieja queda sustituida (corregida_por) y la nueva es la vigente');
  perform pg_temp.chk((select count(*) from public.recetas where nombre = 'Banana bread 031' and corregida_por is null and activa) = 1,
    '(031q): un solo «Banana bread» vigente');
  perform pg_temp.chk((select count(*) from public.producto_mapeos where producto_id = pid and activo) = 1
    and (select receta_id from public.producto_mapeos where producto_id = pid and activo) = corr
    and (select count(*) from public.producto_mapeos where producto_id = pid and receta_id = banana and not activo and desactivado_en is not null) = 1,
    '(031r): el producto apunta a la versión nueva; el mapeo viejo queda desactivado, no borrado');
  perform pg_temp.chk((select receta_id from public.producciones where id = prod_pasada) = banana,
    '(031s): la producción pasada sigue congelada con la versión vieja (inmutable)');

  -- El motor sigue la cadena: la vista viva del día pasado ve el BOM nuevo; el fijado diverge.
  a := public.trazabilidad_produccion(prod_pasada);
  perform pg_temp.chk(a::text like '%Harina de arroz 031%',
    '(031t): el motor expande la cabeza de la cadena (vista viva de un día pasado ve la versión nueva)');
  perform pg_temp.chk((public.informe_dia(pasado)->'metadatos'->>'difiere_del_fijado')::boolean,
    '(031u): el día fijado muestra divergencia (visible, no silenciosa)');
  perform pg_temp.chk((select count(*) from public.informes_generados where fecha = pasado) = 1
    and (select payload::text not like '%Harina de arroz 031%' from public.informes_generados where fecha = pasado),
    '(031v): el snapshot fijado NO se toca (sigue sin el ingrediente nuevo)');

  -- Un cierre POSTERIOR congela la versión nueva.
  r := public.crear_produccion_manual(pid, hoy, 6, 'sistema', null, null);
  perform pg_temp.chk((select receta_id from public.producciones where producto_id = pid and fecha = hoy) = corr,
    '(031w): la producción de hoy congela la versión NUEVA');

  -- ---------- Cadena: la sustituida no se corrige; la vigente sí ----------
  perform pg_temp.falla(format('select public.corregir_receta_validada(%L, %L, ''sistema'')', banana, 'x'),
    'receta_no_vigente:', '(031x): no se corrige una versión ya sustituida');
  r := public.corregir_receta_validada(corr, 'Segunda corrección', 'sistema');
  corr2 := (r->>'receta_id')::uuid;
  perform pg_temp.chk((select rendimiento from public.recetas where id = corr2) = '1 pan de 900 g'
    and (r->>'lineas')::int = 3, '(031y): la segunda corrección copia rendimiento y líneas de la vigente');

  -- Cancelar: descartar el borrador deja la vigente intacta y libera otra corrección.
  perform public.descartar_receta_borrador(corr2, 'me equivoqué', 'sistema');
  perform pg_temp.chk((select corregida_por is null and activa from public.recetas where id = corr)
    and (select count(*) from public.producto_mapeos where producto_id = pid and activo and receta_id = corr) = 1,
    '(031z): cancelar la corrección no toca la vigente ni su mapeo');
  r := public.corregir_receta_validada(corr, 'Tercera', 'sistema');
  corr2 := (r->>'receta_id')::uuid;
  perform pg_temp.chk(corr2 is not null and not coalesce((r->>'idempotente')::boolean, false),
    '(031aa): tras cancelar se puede abrir otra corrección');

  -- Corrección obsoleta: un borrador que apunta a una versión ya sustituida no valida.
  insert into public.recetas (tenant_id, nombre, slug, tipo, corrige_a, motivo_correccion, activa)
    select t1, nombre, slug, tipo, banana, 'forjado', true from public.recetas where id = banana
    returning id into nueva;
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id) values (t1, nueva, ing_a);
  perform pg_temp.falla(format('select public.validar_receta(%L, ''sistema'')', nueva),
    'correccion_obsoleta:', '(031ab): un borrador que corrige una versión ya sustituida no se puede validar');
  perform public.descartar_receta_borrador(nueva, null, 'sistema');
  perform public.descartar_receta_borrador(corr2, null, 'sistema');

  -- Renombrar la corrección a un nombre ya ocupado por OTRA receta vigente: error claro y sin swap a medias.
  r := public.corregir_receta_validada(corr, 'Cuarta', 'sistema');
  corr2 := (r->>'receta_id')::uuid;
  insert into public.recetas (tenant_id, nombre, tipo, validada_en, validada_por)
    values (t1, 'Nombre ocupado 031', 'final', now(), javi);
  update public.recetas set nombre = 'Nombre ocupado 031' where id = corr2;
  perform pg_temp.falla(format('select public.validar_receta(%L, ''sistema'')', corr2),
    'receta_nombre_existe:', '(031ac): renombrar la corrección a un nombre ocupado falla con mensaje claro');
  perform pg_temp.chk((select corregida_por is null from public.recetas where id = corr),
    '(031ac2): y no deja el swap a medias (la vigente sigue siendo la vigente)');
  -- Una corrección cancelada no se puede validar después
  perform public.descartar_receta_borrador(corr2, null, 'sistema');
  perform pg_temp.falla(format('select public.validar_receta(%L, ''sistema'')', corr2),
    'correccion_cancelada:', '(031ac3): una corrección cancelada no se puede validar');

  -- ---------- Rendimiento propuesto desde el PDF ----------
  sobre := jsonb_build_object(
    'extraccion', jsonb_build_object(
      'schema_version','receta-pdf.v0','tipo_documento','receta_pdf','ilegible',false,'motivo_ilegible',null,
      'receta', jsonb_build_object(
        'nombre', jsonb_build_object('valor','Tarta PDF 031','confianza',0.97,'ilegible',false),
        'rendimiento', jsonb_build_object('valor','12 unidades','confianza',0.9,'ilegible',false)),
      'lineas', jsonb_build_array()),
    'metadatos', jsonb_build_object('modelo','claude-test','prompt_version','prompt-receta-pdf.v1','valida',true));
  r := public.srv_crear_receta_pdf(t1, javi, 'vynia/receta_pdf/tarta-031.pdf', 'web');
  pdf := (r->>'receta_pdf_id')::uuid;
  perform public.srv_guardar_extraccion_receta(t1, javi, pdf, sobre, 'web');
  r := public.crear_receta_desde_pdf(pdf, 'final', 'web');
  rid_pdf := (r->>'receta_id')::uuid;
  -- Se valida como en el caso real: sin haber tocado el rendimiento (queda el del PDF)… lo quitamos
  -- para reproducir la receta antigua con rendimiento nulo.
  update public.recetas set rendimiento = null where id = rid_pdf;
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id, cantidad, unidad) values (t1, rid_pdf, ing_a, 1, 'kg');
  perform public.validar_receta(rid_pdf, 'sistema');
  r := public.corregir_receta_validada(rid_pdf, 'Falta el rendimiento', 'sistema');
  rid_pdf_corr := (r->>'receta_id')::uuid;
  perform pg_temp.chk((r->>'rendimiento_propuesto_del_pdf')::boolean
    and (select rendimiento from public.recetas where id = rid_pdf_corr) = '12 unidades'
    and (select pdf_id from public.recetas where id = rid_pdf_corr) = pdf,
    '(031ad): si la validada no tenía rendimiento y su PDF sí, se PROPONE en el borrador (y conserva el pdf_id)');

  -- ---------- Subrecetas: la copia apunta a la cabeza de la intermedia corregida ----------
  insert into public.recetas (tenant_id, nombre, tipo) values (t1, 'Crema 031', 'intermedia') returning id into inter;
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id, cantidad, unidad) values (t1, inter, ing_b, 1, 'kg');
  perform public.validar_receta(inter, 'sistema');
  insert into public.recetas (tenant_id, nombre, tipo) values (t1, 'Tarta con crema 031', 'final') returning id into final_i;
  insert into public.receta_lineas (tenant_id, receta_id, subreceta_id, cantidad, unidad) values (t1, final_i, inter, 1, 'ud');
  perform public.validar_receta(final_i, 'sistema');
  -- se corrige la INTERMEDIA
  r := public.corregir_receta_validada(inter, 'Cambia la crema', 'sistema');
  inter2 := (r->>'receta_id')::uuid;
  perform public.validar_receta(inter2, 'sistema');
  perform pg_temp.chk((select corregida_por = inter2 from public.recetas where id = inter), '(031ae): intermedia corregida');
  -- ahora se corrige la FINAL: su copia debe apuntar a la cabeza (inter2), no a la sustituida
  r := public.corregir_receta_validada(final_i, 'Añado nota', 'sistema');
  final_i_corr := (r->>'receta_id')::uuid;
  perform pg_temp.chk((select subreceta_id from public.receta_lineas where receta_id = final_i_corr) = inter2,
    '(031af): la copia de una final apunta a la CABEZA de su intermedia corregida');
  perform public.validar_receta(final_i_corr, 'sistema');
  perform pg_temp.chk((select corregida_por is not null from public.recetas where id = final_i), '(031ag): final corregida con subreceta');
end $$;

-- ---------- Aislamiento entre obradores + superficie ----------
do $$
declare
  tA constant uuid := '00000000-0000-4000-8000-000000000001';
  tB constant uuid := '00000000-0000-4000-8000-0000000000b3';
  uB constant uuid := '00000000-0000-4000-8000-00000000bbb3';
  pB constant uuid := '00000000-0000-4000-8000-00000000bb03';
  ing uuid; rec uuid; corr uuid; r jsonb; n int;
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.tenant_id', tA::text, true);
  perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
  insert into auth.users (id, email) values (uB, 'corr-b@test') on conflict do nothing;
  insert into public.tenants (id, nombre, slug) values (tB, 'Obrador B 031', 'obrador-b-031') on conflict do nothing;
  perform set_config('app.tenant_id', tB::text, true);
  insert into public.perfiles (id, tenant_id, user_id, nombre, rol, activo) values (pB, tB, uB, 'Usuario B', 'admin', true);
  perform set_config('app.tenant_id', tA::text, true);

  insert into public.ingredientes (tenant_id, nombre) values (tA, 'Ing aislamiento 031') returning id into ing;
  insert into public.recetas (tenant_id, nombre, tipo) values (tA, 'Receta aislada 031', 'final') returning id into rec;
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id) values (tA, rec, ing);
  perform public.validar_receta(rec, 'sistema');
  r := public.corregir_receta_validada(rec, 'motivo', 'sistema');
  corr := (r->>'receta_id')::uuid;

  -- Usuario del obrador B (rol authenticated + claim JWT)
  perform set_config('app.tenant_id', '', true);
  perform set_config('app.perfil_id', '', true);
  perform set_config('app.canal', '', true);
  perform set_config('request.jwt.claim.sub', uB::text, true);
  set local role authenticated;
  perform pg_temp.falla(format('select public.corregir_receta_validada(%L, ''hack'', ''web'')', rec),
    'receta_no_encontrada:', '(031ah): otro obrador no puede corregir una receta ajena');
  perform pg_temp.falla(format('select public.validar_receta(%L, ''web'')', corr),
    'receta_no_encontrada:', '(031ai): otro obrador no puede validar un borrador de corrección ajeno');
  update public.recetas set corregida_por = corr where id = rec;
  get diagnostics n = row_count;
  perform pg_temp.chk(n = 0, '(031aj): el cliente de otro obrador no ve ni puede tocar la receta ajena (UPDATE = 0 filas)');
  reset role;

  -- anon no ejecuta
  set local role anon;
  perform pg_temp.falla(format('select public.corregir_receta_validada(%L, ''x'', ''web'')', rec),
    'permission denied', '(031ak): anon no ejecuta corregir_receta_validada');
  reset role;
end $$;

rollback;
\echo '=== Suite corrección de recetas validadas: todos los tests PASS (fixtures revertidos) ==='

-- ============================================================
-- Suite de líneas añadidas a mano a un borrador de recepción
-- (petición de Javi, 21-sep-2026: un albarán/ticket ilegible o de un tipo que
-- el modelo no sabe leer quedaba en la cola sin forma de meter un producto).
--
-- NO hay migración: la web ya escribe las líneas de un borrador con el rol
-- `authenticated` (grant insert/update/delete sobre recepcion_lineas, 001).
-- Esta suite fija, como cliente real (rol authenticated + claim JWT), que ese
-- camino sigue cerrado por donde tiene que estarlo:
--   1. insertar una línea manual en un borrador propio funciona y el audit la
--      registra con canal web, autor y origen 'manual';
--   2. NO se puede insertar con el tenant_id de otro obrador (RLS), en ninguna
--      dirección (ver la nota del bloque 2 sobre un hueco preexistente);
--   3. NO se puede añadir una línea a un albarán ya confirmado (trigger);
--   4. la confirmación exige ingrediente + nº de lote + caducidad también en
--      una línea manual, y sin líneas no se confirma;
--   5. confirmar un borrador que estaba vacío y se rellenó a mano crea lotes.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite líneas manuales en borrador de recepción ==='

begin;

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- ---------- Fixtures: dos obradores, un usuario Auth en cada uno ----------
do $$
declare
  tA constant uuid := '00000000-0000-4000-8000-000000000001';  -- Vynia (seed)
  tB constant uuid := '00000000-0000-4000-8000-0000000000e2';
  uA constant uuid := '00000000-0000-4000-8000-00000000ea01';
  uB constant uuid := '00000000-0000-4000-8000-00000000eb01';
  pA constant uuid := '00000000-0000-4000-8000-00000000ea11';
  pB constant uuid := '00000000-0000-4000-8000-00000000eb11';
  ingA constant uuid := '00000000-0000-4000-8000-00000000ea21';
  provA constant uuid := '00000000-0000-4000-8000-00000000ea31';
  rVacio constant uuid := '00000000-0000-4000-8000-00000000ea41';  -- borrador sin líneas (extracción ilegible)
  rMixto constant uuid := '00000000-0000-4000-8000-00000000ea42';  -- borrador con una línea leída
  rBOtro constant uuid := '00000000-0000-4000-8000-00000000eb41';  -- borrador del obrador B
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.tenant_id', tA::text, true);
  perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);

  insert into auth.users (id, email) values (uA, 'lm-a@test'), (uB, 'lm-b@test') on conflict do nothing;
  insert into public.tenants (id, nombre, slug) values (tB, 'Obrador B LM', 'obrador-b-lm') on conflict do nothing;
  insert into public.perfiles (id, tenant_id, user_id, nombre, rol, activo)
    values (pA, tA, uA, 'Usuario A LM', 'admin', true);
  perform set_config('app.tenant_id', tB::text, true);
  insert into public.perfiles (id, tenant_id, user_id, nombre, rol, activo)
    values (pB, tB, uB, 'Usuario B LM', 'admin', true);
  insert into public.recepciones (id, tenant_id, tipo_documento, estado, foto_path, temperatura_estado)
    values (rBOtro, tB, 'albaran', 'borrador', 'b/lm.jpg', 'no_aplica');

  perform set_config('app.tenant_id', tA::text, true);
  insert into public.ingredientes (id, tenant_id, nombre, refrigerado) values (ingA, tA, 'LM harina', false);
  insert into public.proveedores (id, tenant_id, nombre) values (provA, tA, 'LM proveedor');
  insert into public.recepciones (id, tenant_id, tipo_documento, estado, foto_path, temperatura_estado)
    values (rVacio, tA, 'albaran', 'borrador', 'a/lm-vacio.jpg', 'no_aplica'),
           (rMixto, tA, 'albaran', 'borrador', 'a/lm-mixto.jpg', 'no_aplica');
  insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original, ingrediente_id, n_lote, caducidad, extraido)
    values (tA, rMixto, 'HARINA LEIDA', ingA, 'LM-LEIDA', date '2027-05-31', '{"origen":"modelo"}'::jsonb);

  perform set_config('app.tenant_id', '', true);
  perform set_config('app.perfil_id', '', true);
  perform set_config('app.canal', '', true);
end $$;

-- ---------- 1) Insertar una línea manual en un borrador propio ----------
do $$
declare
  tA constant uuid := '00000000-0000-4000-8000-000000000001';
  uA constant uuid := '00000000-0000-4000-8000-00000000ea01';
  rVacio constant uuid := '00000000-0000-4000-8000-00000000ea41';
  rMixto constant uuid := '00000000-0000-4000-8000-00000000ea42';
  ingA constant uuid := '00000000-0000-4000-8000-00000000ea21';
  linea uuid; n int; a record;
begin
  perform set_config('request.jwt.claim.sub', uA::text, true);
  set local role authenticated;

  insert into public.recepcion_lineas
    (tenant_id, recepcion_id, descripcion_original, ingrediente_id, n_lote, caducidad, cantidad, unidad, extraido)
  values (tA, rVacio, 'Azúcar 1kg Hipercor', ingA, 'LM-M1', date '2027-06-30', 3, 'kg', '{"origen":"manual"}'::jsonb)
  returning id into linea;

  -- caso (b): añadir a un borrador que ya tiene líneas leídas
  insert into public.recepcion_lineas
    (tenant_id, recepcion_id, descripcion_original, extraido)
  values (tA, rMixto, 'Producto que el modelo no vio', '{"origen":"manual"}'::jsonb);

  reset role;
  perform pg_temp.chk((select count(*) from public.recepcion_lineas where recepcion_id = rVacio) = 1,
    '1a: un borrador vacío admite una línea manual insertada por el usuario del obrador');
  perform pg_temp.chk((select count(*) from public.recepcion_lineas where recepcion_id = rMixto) = 2,
    '1b: un borrador con líneas leídas admite una manual más');

  select * into a from public.audit_log
   where tabla = 'recepcion_lineas' and registro_id = linea and operacion = 'INSERT';
  perform pg_temp.chk(a.canal = 'web', '1c: el audit registra la línea manual con canal web');
  perform pg_temp.chk(a.autor_perfil_id = '00000000-0000-4000-8000-00000000ea11',
    '1d: el audit registra quién la añadió');
  perform pg_temp.chk(a.datos_despues->'extraido'->>'origen' = 'manual',
    '1e: el audit distingue la línea manual (extraido.origen = manual) de las leídas por el modelo');
end $$;

-- ---------- 2) Aislamiento entre obradores ----------
do $$
declare
  tA constant uuid := '00000000-0000-4000-8000-000000000001';
  tB constant uuid := '00000000-0000-4000-8000-0000000000e2';
  uA constant uuid := '00000000-0000-4000-8000-00000000ea01';
  uB constant uuid := '00000000-0000-4000-8000-00000000eb01';
  rMixto constant uuid := '00000000-0000-4000-8000-00000000ea42';
  rBOtro constant uuid := '00000000-0000-4000-8000-00000000eb41';
  rechazado boolean;
begin
  -- B intenta escribir en el borrador de A con tenant_id de A
  perform set_config('request.jwt.claim.sub', uB::text, true);
  set local role authenticated;
  rechazado := false;
  begin
    insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original)
      values (tA, rMixto, 'Intruso B con tenant A');
  exception when others then rechazado := true; end;
  reset role;
  perform pg_temp.chk(rechazado, '2a: el obrador B no inserta una línea con el tenant_id del A (RLS)');

  -- 2b (044, 27-oct-2026): el hueco que la nota del 21-sep dejaba fuera. B escribe una
  -- línea con SU tenant_id y el recepcion_id de un borrador de A: la RLS solo mira el
  -- tenant de la línea, y el trigger, al leer la recepción ajena bajo RLS, no la veía
  -- (est = NULL, y `NULL <> 'borrador'` no es verdadero). Al confirmar A, esa línea se
  -- convertía en un lote de A con un ingrediente de B.
  perform set_config('request.jwt.claim.sub', uB::text, true);
  set local role authenticated;
  rechazado := false;
  begin
    insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original)
      values (tB, rMixto, 'Intruso B con su tenant en el borrador de A');
  exception when others then rechazado := true; end;
  reset role;
  perform pg_temp.chk(rechazado,
    '2b: el obrador B no cuelga una línea con su propio tenant_id de un borrador del A');
  perform pg_temp.chk(
    (select count(*) from public.recepcion_lineas
      where recepcion_id = rMixto and descripcion_original like 'Intruso B%') = 0,
    '2b2: el borrador de A no tiene ninguna línea del intruso');

  -- A intenta escribir en el borrador de B
  perform set_config('request.jwt.claim.sub', uA::text, true);
  set local role authenticated;
  rechazado := false;
  begin
    insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original)
      values (tB, rBOtro, 'Intruso A con tenant B');
  exception when others then rechazado := true; end;
  perform pg_temp.chk(rechazado, '2c: el obrador A no inserta en el borrador de B (RLS)');
  reset role;
end $$;

-- ---------- 3) Un albarán confirmado no admite líneas nuevas ----------
do $$
declare
  tA constant uuid := '00000000-0000-4000-8000-000000000001';
  uA constant uuid := '00000000-0000-4000-8000-00000000ea01';
  rMixto constant uuid := '00000000-0000-4000-8000-00000000ea42';
  ingA constant uuid := '00000000-0000-4000-8000-00000000ea21';
  provA constant uuid := '00000000-0000-4000-8000-00000000ea31';
  rConf constant uuid := '00000000-0000-4000-8000-00000000ea43';
  rechazado boolean := false;
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.tenant_id', tA::text, true);
  perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg, tipo_documento, estado, foto_path, temperatura_estado)
    values (rConf, tA, provA, date '2026-09-10', true, 'albaran', 'borrador', 'a/lm-conf.jpg', 'no_aplica');
  insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original, ingrediente_id, n_lote, caducidad)
    values (tA, rConf, 'LM confirmada', ingA, 'LM-C1', date '2027-07-31');
  perform public.confirmar_recepcion(rConf, 'sistema');
  perform set_config('app.canal', '', true);
  perform set_config('app.tenant_id', '', true);
  perform set_config('app.perfil_id', '', true);

  perform set_config('request.jwt.claim.sub', uA::text, true);
  set local role authenticated;
  begin
    insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original, extraido)
      values (tA, rConf, 'Línea manual sobre confirmada', '{"origen":"manual"}'::jsonb);
  exception when others then rechazado := true; end;
  reset role;
  perform pg_temp.chk(rechazado, '3: no se añade una línea a mano a un albarán ya confirmado');
end $$;

-- ---------- 4) La confirmación exige lo mismo a una línea manual ----------
do $$
declare
  uA constant uuid := '00000000-0000-4000-8000-00000000ea01';
  rVacio constant uuid := '00000000-0000-4000-8000-00000000ea41';
  rMixto constant uuid := '00000000-0000-4000-8000-00000000ea42';
  ingA constant uuid := '00000000-0000-4000-8000-00000000ea21';
  provA constant uuid := '00000000-0000-4000-8000-00000000ea31';
  r jsonb; msg text;
begin
  perform set_config('request.jwt.claim.sub', uA::text, true);
  set local role authenticated;

  -- cabecera completa para poder confirmar
  update public.recepciones set proveedor_id = provA, fecha = date '2026-09-21', check_etiquetado_sg = true
   where id in (rVacio, rMixto);

  -- rMixto: su línea manual no tiene ingrediente/lote/caducidad → no se confirma
  begin
    perform public.confirmar_recepcion(rMixto, 'web');
    raise exception 'FAIL 4a: se confirmó con una línea manual sin ingrediente, lote ni caducidad';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    msg := sqlerrm;
  end;
  perform pg_temp.chk(msg like '%sin resolver%', '4a: una línea manual sin ingrediente/lote/caducidad bloquea la confirmación (' || msg || ')');

  -- rMixto: se completa la manual → se confirma con las dos líneas
  update public.recepcion_lineas
     set ingrediente_id = ingA, n_lote = 'LM-M2', caducidad = date '2027-08-31'
   where recepcion_id = rMixto and descripcion_original = 'Producto que el modelo no vio';
  r := public.confirmar_recepcion(rMixto, 'web');
  perform pg_temp.chk(jsonb_array_length(r->'lotes') = 2,
    '4b: completada la línea manual, el albarán mixto confirma y crea un lote por cada línea (leída y manual)');

  -- rVacio: la línea manual de la prueba 1 ya está completa → se confirma
  r := public.confirmar_recepcion(rVacio, 'web');
  perform pg_temp.chk(jsonb_array_length(r->'lotes') = 1,
    '5: un borrador que llegó vacío y se rellenó a mano confirma y crea su lote');
  reset role;
end $$;

-- ---------- 6) Sin ninguna línea no se confirma ----------
do $$
declare
  tA constant uuid := '00000000-0000-4000-8000-000000000001';
  uA constant uuid := '00000000-0000-4000-8000-00000000ea01';
  provA constant uuid := '00000000-0000-4000-8000-00000000ea31';
  rSin constant uuid := '00000000-0000-4000-8000-00000000ea44';
  rechazado boolean := false;
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.tenant_id', tA::text, true);
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg, tipo_documento, estado, foto_path, temperatura_estado)
    values (rSin, tA, provA, date '2026-09-21', true, 'albaran', 'borrador', 'a/lm-sin.jpg', 'no_aplica');
  perform set_config('app.canal', '', true);
  perform set_config('app.tenant_id', '', true);

  perform set_config('request.jwt.claim.sub', uA::text, true);
  set local role authenticated;
  begin
    perform public.confirmar_recepcion(rSin, 'web');
  exception when others then rechazado := sqlerrm like '%sin líneas%'; end;
  reset role;
  perform pg_temp.chk(rechazado, '6: un borrador sin ninguna línea no se confirma');
end $$;

rollback;
\echo '=== Suite líneas manuales: todos los tests PASS (fixtures revertidos) ==='

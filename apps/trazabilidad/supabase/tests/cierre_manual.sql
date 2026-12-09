-- ============================================================
-- Suite de crear_cierre_manual (migración 033, VYNIA-GESTION-PEDIDOS-17)
--
-- Un cierre del día puede nacer SIN foto de la hoja de jornada y se confirma
-- con la misma RPC que el de foto. Verifica:
--   1) crea un borrador sin foto ni extracción, con la fecha pedida;
--   2) el borrador se confirma con cerrar_dia_produccion: producciones con su
--      lote interno, contraste de pedidos y el informe ve el día cerrado;
--   3) fecha obligatoria y nunca futura;
--   4) un solo cierre vivo por día: choca con un borrador (de foto o manual)
--      y con un cerrado; tras DESCARTAR el borrador, sí se puede crear;
--   5) el cierre manual confirmado es tan inmutable como cualquier otro;
--   6) audit_log registra la creación con la RPC y el canal;
--   7) los cierres de foto siguen igual (srv_crear_borrador_cierre guarda la foto);
--   8) RLS entre dos obradores con el rol authenticated: cada uno crea el suyo,
--      no ve el del otro, y anon no puede llamar a la RPC; y las guardas de la
--      tabla valen también para la escritura directa (sin RPC): no nace un
--      cierre sin foto, a un borrador no se le quita la foto, y un cierre a mano
--      no cambia de fecha;
--   9) un cierre a mano no se confirma vacío ni con líneas incompletas, y el
--      fallo no deja nada a medias (sigue en borrador, sin producciones).
-- NO se ejerce: la carrera real entre dos conexiones (rama unique_violation de
-- crear_cierre_manual y de srv_crear_borrador_cierre); en una sola sesión la
-- comprobación previa siempre gana.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite cierre manual (033) ==='

begin;

select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

create or replace function pg_temp.falla(sentencia text, codigo text, msg text) returns void language plpgsql as $$
begin
  execute sentencia;
  raise exception 'FAIL % (no falló)', msg;
exception when others then
  if sqlerrm like 'FAIL %' then raise; end if;
  if position(codigo in sqlerrm) = 0 then
    raise exception 'FAIL % — error inesperado «%» (esperaba «%»)', msg, sqlerrm, codigo;
  end if;
  raise notice 'PASS %', msg;
end $$;

-- ---------- Fixtures: dos productos y un pedido de Notion del día ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
begin
  insert into public.productos (id, tenant_id, nombre, slug) values
    ('00000000-0000-4000-8000-0000000c3101', t1, 'CM Hogazas', 'CM-HOGAZAS'),
    ('00000000-0000-4000-8000-0000000c3102', t1, 'CM Bollitos', 'CM-BOLLITOS');
  -- pedidos_ref solo la escribe el sync: se simula su contexto.
  perform set_config('app.rpc', 'ejecutar_sync', true);
  insert into public.pedidos_ref (tenant_id, id_externo, fecha, producto_id, producto_crudo, cantidad)
    values (t1, 'cm-ext-1', date '2026-05-10', '00000000-0000-4000-8000-0000000c3101', 'Hogazas', 4);
  perform set_config('app.rpc', '', true);
end $$;

-- ---------- 1) Crear el borrador ----------
do $$
declare r jsonb; c record;
begin
  r := public.crear_cierre_manual(date '2026-05-10', 'sistema');
  select * into c from public.cierres_dia where id = (r->>'cierre_id')::uuid;
  perform pg_temp.chk(
    c.estado = 'borrador' and c.fecha = date '2026-05-10'
    and c.foto_path is null and c.extraccion_bruta is null
    and (r->>'manual')::boolean and r->>'fecha' = '2026-05-10',
    '(1): crea un borrador sin foto ni extracción, con la fecha pedida');
  perform set_config('test.cierre', r->>'cierre_id', true);
end $$;

-- ---------- 2) Se confirma con la RPC de siempre ----------
do $$
declare r jsonb; inf jsonb; c record;
begin
  r := public.cerrar_dia_produccion(current_setting('test.cierre')::uuid,
    jsonb_build_array(
      jsonb_build_object('producto_id', '00000000-0000-4000-8000-0000000c3101', 'texto', 'CM Hogazas',
                         'cantidad', 6, 'cantidad_pedidos', 5, 'sobrante', 1),
      jsonb_build_object('producto_id', '00000000-0000-4000-8000-0000000c3102', 'texto', 'CM Bollitos',
                         'cantidad', 12, 'cantidad_pedidos', 12, 'sobrante', 0)),
    'sistema');
  select * into c from public.cierres_dia where id = current_setting('test.cierre')::uuid;
  perform pg_temp.chk(
    jsonb_array_length(r->'producciones') = 2
    and exists (select 1 from public.producciones
                 where cierre_id = c.id and lote_interno = 'CM-HOGAZAS-20260510' and cantidad = 6)
    and c.estado = 'confirmado' and c.confirmado_por is not null
    and c.lineas_pendientes is null,
    '(2a): el cierre manual se confirma con cerrar_dia_produccion y crea las producciones con su lote interno');
  perform pg_temp.chk(
    jsonb_array_length(c.contraste_pedidos) = 1
    and (c.contraste_pedidos->0->>'pedido')::int = 4
    and (c.contraste_pedidos->0->>'declarado')::int = 5,
    '(2b): el contraste contra pedidos se calcula igual (pedido 4 en Notion, declarado 5 a mano)');
  inf := public.informe_dia(date '2026-05-10');
  perform pg_temp.chk(
    (inf->'resumen_huecos'->'captura'->>'cierre_confirmado')::boolean
    and jsonb_array_length(inf->'producciones') = 2,
    '(2c): el informe del día lo da por cerrado y enseña las 2 producciones');
end $$;

-- ---------- 3) Fecha obligatoria y nunca futura ----------
select pg_temp.falla($$select public.crear_cierre_manual(null, 'sistema')$$,
  'fecha_obligatoria', '(3a): sin fecha no se crea');
select pg_temp.falla($$select public.crear_cierre_manual(public.fn_hoy_local() + 1, 'sistema')$$,
  'fecha_futura', '(3b): un día futuro no se cierra');
do $$
declare r jsonb;
begin
  r := public.crear_cierre_manual(public.fn_hoy_local(), 'sistema');
  perform pg_temp.chk(r->>'estado' = 'borrador', '(3c): el día de hoy sí se puede cerrar a mano');
end $$;

-- ---------- 4) Un solo cierre vivo por día ----------
select pg_temp.falla($$select public.crear_cierre_manual(date '2026-05-10', 'sistema')$$,
  'cierre_ya_existe', '(4a): un día ya cerrado no admite otro cierre manual');
do $$
begin
  perform public.srv_crear_borrador_cierre('00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000011', 'fixtures/hoja-cm.jpg', date '2026-05-11', 'sistema', null);
end $$;
select pg_temp.falla($$select public.crear_cierre_manual(date '2026-05-11', 'sistema')$$,
  'cierre_ya_existe', '(4b): un día con la foto de la hoja pendiente de revisar no admite un cierre manual');
select pg_temp.falla($$select public.crear_cierre_manual(public.fn_hoy_local(), 'sistema')$$,
  'cierre_ya_existe', '(4c): tampoco dos cierres manuales del mismo día');
do $$
declare cid uuid; r jsonb;
begin
  select id into cid from public.cierres_dia
   where tenant_id = '00000000-0000-4000-8000-000000000001' and fecha = date '2026-05-11';
  perform public.descartar_cierre(cid, 'La foto salió movida; lo cierro a mano', 'sistema');
  r := public.crear_cierre_manual(date '2026-05-11', 'sistema');
  perform pg_temp.chk(r->>'estado' = 'borrador',
    '(4d): tras descartar el borrador de foto, el día sí admite un cierre manual');
end $$;
-- Y al revés: con un cierre manual en borrador, la foto del bot choca (mismo guardarraíl que siempre).
select pg_temp.falla($$select public.srv_crear_borrador_cierre('00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000011', 'fixtures/hoja-cm-2.jpg', date '2026-05-11', 'sistema', null)$$,
  'cierre_ya_existe', '(4e): con un cierre manual en borrador, la foto de ese día no crea un segundo cierre');

-- ---------- 5) Inmutable una vez confirmado ----------
select pg_temp.falla(
  format($$update public.cierres_dia set foto_path = 'x.jpg' where id = %L$$, current_setting('test.cierre')),
  'es inmutable', '(5a): un cierre manual confirmado no se puede editar (ni para añadirle una foto)');
select pg_temp.falla(
  format($$select public.cerrar_dia_produccion(%L, '[]'::jsonb, 'sistema')$$, current_setting('test.cierre')),
  'cierre_no_es_borrador', '(5b): ni volver a cerrar');

-- ---------- 6) Audit ----------
do $$
begin
  perform pg_temp.chk(
    exists (select 1 from public.audit_log
             where tabla = 'cierres_dia' and operacion = 'INSERT'
               and rpc = 'crear_cierre_manual' and canal = 'sistema'
               and registro_id = current_setting('test.cierre')::uuid),
    '(6): audit_log registra la creación con la RPC y el canal');
end $$;

-- ---------- 7) Los cierres de foto no cambian ----------
do $$
declare r jsonb;
begin
  r := public.srv_crear_borrador_cierre('00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000011', 'fixtures/hoja-cm-3.jpg', date '2026-05-12', 'sistema', null);
  perform pg_temp.chk(
    (select foto_path from public.cierres_dia where id = (r->>'cierre_id')::uuid) = 'fixtures/hoja-cm-3.jpg',
    '(7): el cierre que nace de la foto sigue guardando su foto');
end $$;

-- ---------- 9) Un cierre a mano no se confirma vacío ni incompleto ----------
do $$
declare cid uuid;
begin
  select id into cid from public.cierres_dia
   where tenant_id = '00000000-0000-4000-8000-000000000001' and fecha = date '2026-05-11' and estado = 'borrador';
  perform set_config('test.manual_11', cid::text, true);
end $$;
select pg_temp.falla(
  format($$select public.cerrar_dia_produccion(%L, '[]'::jsonb, 'sistema')$$, current_setting('test.manual_11')),
  'lineas_obligatorias', '(9a): un cierre a mano no se confirma sin ningún producto');
select pg_temp.falla(
  format($$select public.cerrar_dia_produccion(%L, jsonb_build_array(
      jsonb_build_object('producto_id', '00000000-0000-4000-8000-0000000c3101', 'texto', 'CM Hogazas', 'cantidad', 3),
      jsonb_build_object('producto_id', null, 'texto', '', 'cantidad', 2)), 'sistema')$$,
    current_setting('test.manual_11')),
  'lineas_incompletas', '(9b): ni con una línea sin producto');
do $$
begin
  perform pg_temp.chk(
    (select estado from public.cierres_dia where id = current_setting('test.manual_11')::uuid) = 'borrador'
    and not exists (select 1 from public.producciones where cierre_id = current_setting('test.manual_11')::uuid),
    '(9c): el intento fallido no deja nada a medias: sigue en borrador y sin producciones');
end $$;
-- Un cierre DE FOTO sí puede cerrarse vacío o con pendientes, como siempre.
do $$
declare cid uuid;
begin
  select id into cid from public.cierres_dia
   where tenant_id = '00000000-0000-4000-8000-000000000001' and fecha = date '2026-05-12';
  perform public.cerrar_dia_produccion(cid, jsonb_build_array(
    jsonb_build_object('producto_id', null, 'texto', '<- ilegible')), 'sistema');
  perform pg_temp.chk(
    (select estado = 'confirmado' and lineas_pendientes is not null from public.cierres_dia where id = cid),
    '(9d): un cierre de foto sigue pudiendo cerrarse con líneas pendientes');
end $$;

-- ---------- 8) Dos obradores + rol authenticated ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  t2 constant uuid := '00000000-0000-4000-8000-0000000c3002';
  u1 constant uuid := '00000000-0000-4000-8000-0000000cc001';
  u2 constant uuid := '00000000-0000-4000-8000-0000000cc002';
  pf1 constant uuid := '00000000-0000-4000-8000-0000000cc101';
  pf2 constant uuid := '00000000-0000-4000-8000-0000000cc102';
  r jsonb; n int;
begin
  insert into auth.users (id, email) values (u1, 'cm-1@test'), (u2, 'cm-2@test') on conflict do nothing;
  insert into public.tenants (id, nombre, slug) values (t2, 'CM Obrador 2', 'cm-obrador-2');
  insert into public.perfiles (id, tenant_id, user_id, nombre, rol, activo) values (pf1, t1, u1, 'CM Usuario 1', 'admin', true);
  perform set_config('app.tenant_id', t2::text, true);
  insert into public.perfiles (id, tenant_id, user_id, nombre, rol, activo) values (pf2, t2, u2, 'CM Usuario 2', 'admin', true);

  perform set_config('app.tenant_id', '', true);
  perform set_config('app.perfil_id', '', true);
  perform set_config('app.canal', '', true);

  -- Obrador 2: el 10-may está cerrado en el obrador 1, pero en el suyo no.
  perform set_config('request.jwt.claim.sub', u2::text, true);
  set local role authenticated;
  r := public.crear_cierre_manual(date '2026-05-10', 'web');
  select count(*) into n from public.cierres_dia where fecha = date '2026-05-10';
  reset role;
  perform pg_temp.chk(
    (select tenant_id from public.cierres_dia where id = (r->>'cierre_id')::uuid) = t2
    and (select canal from public.audit_log
          where tabla = 'cierres_dia' and registro_id = (r->>'cierre_id')::uuid and operacion = 'INSERT') = 'web'
    and n = 1,
    '(8a): el otro obrador crea SU cierre del mismo día (canal web) y solo ve el suyo');

  -- Obrador 1 por web: su 10-may sigue cerrado.
  perform set_config('request.jwt.claim.sub', u1::text, true);
  set local role authenticated;
  begin
    perform public.crear_cierre_manual(date '2026-05-10', 'web');
    raise exception 'FAIL (8b): el obrador 1 creó un segundo cierre de un día cerrado';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('cierre_ya_existe' in sqlerrm) = 0 then
      raise exception 'FAIL (8b): error inesperado «%»', sqlerrm;
    end if;
  end;
  reset role;
  raise notice 'PASS (8b): el obrador 1 sigue sin poder duplicar su día cerrado';

  -- Escritura directa (sin RPC) como authenticated del obrador 1: las guardas
  -- de la tabla valen igual.
  set local role authenticated;
  begin
    insert into public.cierres_dia (tenant_id, fecha, estado, foto_path)
      values (t1, public.fn_hoy_local() + 30, 'borrador', null);
    raise exception 'FAIL (8d): un INSERT directo creó un cierre sin foto (y con fecha futura)';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('cierre_sin_foto' in sqlerrm) = 0 then
      raise exception 'FAIL (8d): error inesperado «%»', sqlerrm;
    end if;
  end;
  begin
    insert into public.cierres_dia (tenant_id, fecha, estado, foto_path)
      values (t1, date '2026-05-14', 'borrador', 'fixtures/hoja-cm-4.jpg');
    update public.cierres_dia set foto_path = null
     where tenant_id = t1 and fecha = date '2026-05-14';
    raise exception 'FAIL (8e): un UPDATE directo le quitó la foto a un borrador';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('foto_inmutable' in sqlerrm) = 0 then
      raise exception 'FAIL (8e): error inesperado «%»', sqlerrm;
    end if;
  end;
  begin
    update public.cierres_dia set fecha = public.fn_hoy_local() + 60
     where tenant_id = t1 and fecha = date '2026-05-11' and estado = 'borrador';
    raise exception 'FAIL (8f): un UPDATE directo movió la fecha de un cierre a mano';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('fecha_inmutable' in sqlerrm) = 0 then
      raise exception 'FAIL (8f): error inesperado «%»', sqlerrm;
    end if;
  end;
  reset role;
  raise notice 'PASS (8d-f): sin RPC no nace un cierre sin foto, no se quita la foto de un borrador ni se mueve la fecha de uno a mano';

  -- anon no llega a la RPC: ni por privilegio ni en la práctica.
  perform pg_temp.chk(
    not has_function_privilege('anon', 'public.crear_cierre_manual(date, public.canal_captura)', 'execute')
    and has_function_privilege('authenticated', 'public.crear_cierre_manual(date, public.canal_captura)', 'execute'),
    '(8c): anon no tiene EXECUTE sobre crear_cierre_manual; authenticated sí');
  set local role anon;
  begin
    perform public.crear_cierre_manual(date '2026-05-13', 'web');
    raise exception 'FAIL (8c2): anon creó un cierre';
  exception when insufficient_privilege then null;
  end;
  reset role;
  raise notice 'PASS (8c2): anon recibe insufficient_privilege al llamar a crear_cierre_manual';
end $$;

rollback;

\echo '=== Suite cierre manual: todos los tests PASS (fixtures revertidos) ==='

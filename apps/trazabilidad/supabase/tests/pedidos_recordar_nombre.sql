-- ============================================================
-- Suite de «recordar el nombre» de los pedidos sin identificar (migración 032)
--
--   1) resolver_pedidos_por_nombre aprende el alias y resuelve TODOS los
--      pendientes vigentes con ese nombre normalizado (mayúsculas y tildes
--      dan igual; un espacio de más, no — igual que el sync);
--   2) idempotencia: repetir no crea alias ni toca pedidos;
--   3) el sync posterior casa solo lo nuevo, y no pisa un producto ya resuelto;
--   4) otro obrador: no se resuelve con el alias ajeno, ni con un producto ajeno;
--   5) días con informe fijado: sin motivo no se toca nada (ni el alias);
--      con motivo, sí, y el motivo queda en audit_log;
--   6) descartar_pedidos_por_nombre anula todos y los recuerda: el sync ya no
--      los reactiva y los nuevos entran anulados (control: sin recordar, el
--      sync SÍ reactiva una anulación manual — por eso existe el recuerdo);
--   7) un nombre no puede ser producto y descarte a la vez; resolver retira el
--      descarte; dejar_de_descartar_nombre lo retira (idempotente);
--   8) la tabla de descartes solo se escribe por RPC, no se borra, y RLS aísla;
--   9) grants.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite pedidos: recordar el nombre (032) ==='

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

-- Pedido para los batches del sync.
create or replace function pg_temp.ped(id text, f date, crudo text, cant int) returns jsonb
language sql as $$
  select jsonb_build_object('id_externo', id, 'fecha', f, 'producto_crudo', crudo, 'cantidad', cant)
$$;

-- Contexto «web» de Javi en el obrador 1 (tras un ejecutar_sync, que deja canal sistema).
create or replace function pg_temp.web1() returns void language plpgsql as $$
begin
  perform set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);
  perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
end $$;

-- ---------- Fixtures ----------
create temp table fx (clave text primary key, id uuid) on commit drop;

do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  d1 constant date := date '2026-06-01';
  d2 constant date := date '2026-06-02';
  d3 constant date := date '2026-06-03';
  tarta uuid; brownie uuid; hogaza uuid; r jsonb;
begin
  insert into public.productos (tenant_id, nombre, slug) values (t1, 'Tarta de queso 032', 'tarta-queso-032') returning id into tarta;
  insert into public.productos (tenant_id, nombre, slug) values (t1, 'Brownie 032', 'brownie-032') returning id into brownie;
  insert into public.productos (tenant_id, nombre, slug) values (t1, 'Hogaza 032', 'hogaza-032') returning id into hogaza;
  insert into fx values ('tarta', tarta), ('brownie', brownie), ('hogaza', hogaza);

  r := public.ejecutar_sync(t1, 'notion', d1, d3, jsonb_build_array(
    pg_temp.ped('rn-1', d1, 'Tarta de Queso', 2),
    pg_temp.ped('rn-2', d2, 'tarta de queso', 1),
    pg_temp.ped('rn-3', d3, 'Tárta de queso', 4),
    pg_temp.ped('rn-4', d3, 'Tarta de queso ', 1),     -- espacio final: otro nombre para el sync
    pg_temp.ped('rn-5', d1, 'Envío', 1),
    pg_temp.ped('rn-6', d2, 'Envío', 1),
    pg_temp.ped('rn-7', d2, 'Brownie raro', 3),
    pg_temp.ped('rn-8', d1, 'Tarta de queso', 9),       -- este lo anula una persona
    pg_temp.ped('rn-9', d2, 'Otro marcador', 1)), 'cron', 'test-032');
  perform pg_temp.chk((r->'contadores'->>'insertados')::int = 9, '(0) fixtures: 9 pedidos entran pendientes');

  perform pg_temp.web1();
  perform public.corregir_pedido_ref(
    (select id from public.pedidos_ref where tenant_id = t1 and id_externo = 'rn-8'),
    null, null, true, 'duplicado', 'web');
end $$;

-- ---------- 1) resolver: aprende y resuelve todos los del nombre ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  tarta uuid := (select id from fx where clave = 'tarta');
  r jsonb;
begin
  perform pg_temp.web1();
  r := public.resolver_pedidos_por_nombre('Tarta de Queso', tarta, null, 'web');
  perform pg_temp.chk(
    (r->>'resueltos')::int = 3 and r->>'alias' = 'aprendido' and r->>'producto' = 'Tarta de queso 032',
    '(1a) resuelve los 3 pendientes del nombre (mayúsculas y tildes dan igual) y aprende el alias');
  perform pg_temp.chk(
    (select count(*) = 3 from public.pedidos_ref
      where tenant_id = t1 and id_externo in ('rn-1','rn-2','rn-3') and producto_id = tarta),
    '(1b) rn-1, rn-2 y rn-3 apuntan al producto elegido');
  perform pg_temp.chk(
    (select producto_id is null and anulado_en is null from public.pedidos_ref where id_externo = 'rn-4'),
    '(1c) «Tarta de queso » (espacio final) sigue pendiente: el sync tampoco lo casaría');
  perform pg_temp.chk(
    (select producto_id is null and anulado_en is not null from public.pedidos_ref where id_externo = 'rn-8'),
    '(1d) el pedido anulado a mano no se toca (ni se resuelve ni se reactiva)');
  perform pg_temp.chk(
    (select producto_id is null from public.pedidos_ref where id_externo = 'rn-7'),
    '(1e) otros nombres no se tocan');
  perform pg_temp.chk(
    exists (select 1 from public.alias
             where tenant_id = t1 and tipo = 'producto'
               and texto_normalizado = public.fn_normalizar('tarta de queso') and entidad_id = tarta),
    '(1f) el alias queda en public.alias con la misma clave que lee el sync');
  perform pg_temp.chk(
    exists (select 1 from public.audit_log where tabla = 'pedidos_ref' and rpc = 'resolver_pedidos_por_nombre'),
    '(1g) audit_log registra la resolución con su rpc');
end $$;

-- ---------- 2) idempotencia ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  tarta uuid := (select id from fx where clave = 'tarta');
  r jsonb; n_alias bigint; n_audit bigint;
begin
  perform pg_temp.web1();
  select count(*) into n_alias from public.alias where tenant_id = t1;
  select count(*) into n_audit from public.audit_log where tabla in ('pedidos_ref','alias');
  r := public.resolver_pedidos_por_nombre('TARTA DE QUESO', tarta, null, 'web');
  perform pg_temp.chk(
    (r->>'resueltos')::int = 0 and r->>'alias' = 'ya_estaba'
    and (select count(*) from public.alias where tenant_id = t1) = n_alias
    and (select count(*) from public.audit_log where tabla in ('pedidos_ref','alias')) = n_audit,
    '(2) repetir (doble clic, reintento) no crea alias ni escribe nada');
end $$;

-- ---------- 3) el sync posterior casa solo y no pisa lo resuelto ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  d1 constant date := date '2026-06-01';
  d3 constant date := date '2026-06-03';
  tarta uuid := (select id from fx where clave = 'tarta');
  r jsonb; batch jsonb;
begin
  batch := jsonb_build_array(
    pg_temp.ped('rn-1', d1, 'Tarta de Queso', 5),         -- cambia la cantidad de uno resuelto
    pg_temp.ped('rn-2', date '2026-06-02', 'tarta de queso', 1),
    pg_temp.ped('rn-3', d3, 'Tárta de queso', 4),
    pg_temp.ped('rn-4', d3, 'Tarta de queso ', 1),
    pg_temp.ped('rn-5', d1, 'Envío', 1),
    pg_temp.ped('rn-6', date '2026-06-02', 'Envío', 1),
    pg_temp.ped('rn-7', date '2026-06-02', 'Brownie raro', 3),
    pg_temp.ped('rn-9', date '2026-06-02', 'Otro marcador', 1),
    pg_temp.ped('rn-10', d3, 'TARTA DE QUESO', 6));        -- nuevo, con el nombre aprendido
  r := public.ejecutar_sync(t1, 'notion', d1, d3, batch, 'cron', 'test-032');
  perform pg_temp.chk(
    (select producto_id = tarta and cantidad = 5 from public.pedidos_ref where id_externo = 'rn-1'),
    '(3a) el sync actualiza la cantidad de un pedido resuelto sin pisar su producto');
  perform pg_temp.chk(
    (select producto_id is null from public.pedidos_ref where id_externo = 'rn-10'),
    '(3b) el pedido nuevo entra pendiente (ejecutar_sync no resuelve; lo hace reprocesar)');
  r := public.reprocesar_pendientes(t1, 'notion');
  perform pg_temp.chk(
    (r->>'resueltos')::int = 1
    and (select producto_id = tarta from public.pedidos_ref where id_externo = 'rn-10'),
    '(3c) reprocesar_pendientes lo casa solo con el alias aprendido');
  perform pg_temp.chk(
    (select anulado_en is not null and producto_id is null from public.pedidos_ref where id_externo = 'rn-8'),
    '(3d) el pedido anulado que ya no llega de la fuente sigue anulado y sin producto');
end $$;

-- ---------- 4) otro obrador ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  t2 constant uuid := '00000000-0000-4000-8000-0000000e0002';
  pf2 constant uuid := '00000000-0000-4000-8000-0000000ee102';
  tarta uuid := (select id from fx where clave = 'tarta');
  prod2 uuid; r jsonb;
begin
  insert into public.tenants (id, nombre, slug) values (t2, '032 otro obrador', 'otro-032');
  perform set_config('app.tenant_id', t2::text, true);
  insert into public.perfiles (id, tenant_id, nombre, rol, activo) values (pf2, t2, 'Otro 032', 'admin', true);
  insert into public.productos (tenant_id, nombre, slug) values (t2, 'Tarta ajena 032', 'tarta-ajena-032') returning id into prod2;
  insert into fx values ('t2', t2), ('pf2', pf2), ('prod2', prod2);

  r := public.ejecutar_sync(t2, 'notion', date '2026-06-01', date '2026-06-01',
         jsonb_build_array(pg_temp.ped('rn-1', date '2026-06-01', 'Tarta de queso', 1)), 'cron', 'test-032');
  r := public.reprocesar_pendientes(t2, 'notion');
  perform pg_temp.chk(
    (r->>'resueltos')::int = 0
    and (select producto_id is null from public.pedidos_ref where tenant_id = t2 and id_externo = 'rn-1'),
    '(4a) reprocesar del obrador 2 no usa el alias del obrador 1 (antes podía, vía RLS saltada)');

  -- El obrador 1 no puede resolver con un producto ajeno…
  perform pg_temp.web1();
  perform pg_temp.falla(
    format('select public.resolver_pedidos_por_nombre(%L, %L::uuid, null, %L)', 'Brownie raro', prod2, 'web'),
    'producto_ajeno', '(4b) resolver con un producto de otro obrador → producto_ajeno');

  -- …y resolver en el obrador 2 no toca los del obrador 1.
  perform set_config('app.tenant_id', t2::text, true);
  perform set_config('app.perfil_id', pf2::text, true);
  r := public.resolver_pedidos_por_nombre('Brownie raro', prod2, null, 'web');
  perform pg_temp.chk(
    (r->>'resueltos')::int = 0
    and (select producto_id is null from public.pedidos_ref where tenant_id = t1 and id_externo = 'rn-7'),
    '(4c) resolver un nombre en el obrador 2 no toca los pedidos del obrador 1');
  perform pg_temp.web1();
end $$;

-- ---------- 5) días con informe fijado ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
  df constant date := date '2026-06-05';
  hogaza uuid := (select id from fx where clave = 'hogaza');
  r jsonb; n_alias bigint;
begin
  r := public.ejecutar_sync(t1, 'notion', df, df,
         jsonb_build_array(pg_temp.ped('rn-f1', df, 'Hogaza grande', 2)), 'cron', 'test-032');
  perform set_config('app.rpc', 'fijar_informe', true);
  insert into public.informes_generados (tenant_id, fecha, version, payload, hash, fijado_por, canal)
  values (t1, df, 1, '{}'::jsonb, 'h-032', javi, 'web');
  perform set_config('app.rpc', '', true);

  perform pg_temp.web1();
  select count(*) into n_alias from public.alias where tenant_id = t1;
  perform pg_temp.falla(
    format('select public.resolver_pedidos_por_nombre(%L, %L::uuid, null, %L)', 'Hogaza grande', hogaza, 'web'),
    'motivo_obligatorio', '(5a) sin motivo, un nombre con pedidos en día fijado no se resuelve');
  perform pg_temp.chk(
    (select count(*) from public.alias where tenant_id = t1) = n_alias
    and (select producto_id is null from public.pedidos_ref where id_externo = 'rn-f1'),
    '(5b) …y no se toca NADA: ni el alias ni el pedido');

  r := public.resolver_pedidos_por_nombre('Hogaza grande', hogaza, 'Revisado con la hoja del día', 'web');
  perform pg_temp.chk(
    (r->>'resueltos')::int = 1 and r->'fechas_fijadas' = to_jsonb(array[df])
    and (select producto_id = hogaza from public.pedidos_ref where id_externo = 'rn-f1')
    and exists (select 1 from public.audit_log
                 where tabla = 'pedidos_ref' and rpc = 'resolver_pedidos_por_nombre'
                   and motivo = 'Revisado con la hoja del día'),
    '(5c) con motivo se resuelve, avisa del día fijado y el motivo queda en audit_log');
  perform pg_temp.chk(
    (select count(*) = 1 from public.informes_generados where tenant_id = t1 and fecha = df),
    '(5d) el informe fijado no se toca');
end $$;

-- ---------- 6) descartar: anula todos, recuerda, y el sync lo respeta ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  d1 constant date := date '2026-06-01';
  d2 constant date := date '2026-06-02';
  r jsonb; batch jsonb;
begin
  perform pg_temp.web1();
  perform pg_temp.falla(
    format('select public.descartar_pedidos_por_nombre(%L, %L, true, %L)', 'Envío', '  ', 'web'),
    'motivo_obligatorio', '(6a) descartar exige motivo');

  r := public.descartar_pedidos_por_nombre('Envío', 'Gastos de envío, no es un producto', true, 'web');
  perform pg_temp.chk(
    (r->>'anulados')::int = 2 and r->>'recordado' = 'si'
    and (select count(*) = 2 from public.pedidos_ref
          where tenant_id = t1 and id_externo in ('rn-5','rn-6') and anulado_en is not null),
    '(6b) anula los 2 pedidos «Envío» y recuerda el nombre');

  r := public.descartar_pedidos_por_nombre('ENVIO', 'otra vez', true, 'web');
  perform pg_temp.chk(
    (r->>'anulados')::int = 0 and r->>'recordado' = 'ya_estaba'
    and (select count(*) = 1 from public.pedidos_nombres_descartados where tenant_id = t1 and retirado_en is null),
    '(6c) idempotente: repetir (con otra grafía) no duplica ni pisa el motivo');

  batch := jsonb_build_array(
    pg_temp.ped('rn-5', d1, 'Envío', 1),
    pg_temp.ped('rn-6', d2, 'Envío', 1),
    pg_temp.ped('rn-11', d2, 'envio', 1),
    pg_temp.ped('rn-2', d2, 'tarta de queso', 1),
    pg_temp.ped('rn-7', d2, 'Brownie raro', 3),
    pg_temp.ped('rn-9', d2, 'Otro marcador', 1));
  -- El pedido «Otro marcador» se anula A MANO sin recordar: control de la regla vieja.
  perform public.corregir_pedido_ref(
    (select id from public.pedidos_ref where tenant_id = t1 and id_externo = 'rn-9'),
    null, null, true, 'marcador', 'web');
  r := public.ejecutar_sync(t1, 'notion', d2, d2, batch, 'cron', 'test-032');
  perform pg_temp.chk(
    (select anulado_en is not null from public.pedidos_ref where id_externo = 'rn-6')
    and (select anulado_en is not null from public.pedidos_ref where id_externo = 'rn-11')
    and (r->'contadores'->>'descartados_por_nombre')::int = 1
    and (r->'contadores'->>'reactivados')::int = 1,
    '(6d) el sync no reactiva los «Envío» anulados, mete anulado el nuevo, y solo reactiva el marcador no recordado');
  perform pg_temp.chk(
    (select anulado_en is null from public.pedidos_ref where id_externo = 'rn-9'),
    '(6e) control: sin recordar, una anulación manual NO sobrevive al sync (el porqué de recordar)');

  -- Segundo run idéntico: cero escrituras.
  r := public.ejecutar_sync(t1, 'notion', d2, d2, batch, 'cron', 'test-032');
  perform pg_temp.chk(
    (r->'contadores'->>'sin_cambio')::int = 6 and (r->'contadores'->>'actualizados')::int = 0
    and (r->'contadores'->>'reactivados')::int = 0,
    '(6f) repetir el run no toca los descartados (idempotencia §3.3)');

  perform pg_temp.chk(
    (public.reprocesar_pendientes(t1, 'notion')->>'anulados_por_nombre')::int = 0,
    '(6g) reprocesar no encuentra nada que anular: el sync ya los metió anulados');
end $$;

-- ---------- 7) coherencia entre producto y descarte; retirar ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  brownie uuid := (select id from fx where clave = 'brownie');
  d2 constant date := date '2026-06-02';
  r jsonb; desc_id uuid;
begin
  perform pg_temp.web1();
  perform pg_temp.falla(
    format('select public.descartar_pedidos_por_nombre(%L, %L, true, %L)', 'tarta de queso', 'x', 'web'),
    'nombre_con_producto', '(7a) no se descarta un nombre que ya tiene producto');

  -- Descartar y luego resolver el mismo nombre: el descarte se retira.
  r := public.descartar_pedidos_por_nombre('Brownie raro', 'creía que era un marcador', true, 'web');
  r := public.resolver_pedidos_por_nombre('Brownie raro', brownie, null, 'web');
  perform pg_temp.chk(
    (r->>'descarte_retirado')::boolean
    and not exists (select 1 from public.pedidos_nombres_descartados
                     where tenant_id = t1 and texto_normalizado = 'brownie raro' and retirado_en is null),
    '(7b) resolver un nombre descartado retira el descarte (queda en el historial)');

  -- dejar_de_descartar_nombre: los nuevos vuelven a entrar pendientes.
  select id into desc_id from public.pedidos_nombres_descartados
   where tenant_id = t1 and texto_normalizado = 'envio' and retirado_en is null;
  r := public.dejar_de_descartar_nombre(desc_id, 'web');
  perform pg_temp.chk(r->>'resultado' = 'retirado', '(7c) dejar de descartar retira el nombre');
  r := public.dejar_de_descartar_nombre(desc_id, 'web');
  perform pg_temp.chk(r->>'resultado' = 'ya_retirado', '(7d) idempotente');
  r := public.ejecutar_sync(t1, 'notion', d2, d2,
         jsonb_build_array(pg_temp.ped('rn-12', d2, 'Envío', 1)), 'cron', 'test-032');
  perform pg_temp.chk(
    (select anulado_en is null and producto_id is null from public.pedidos_ref where id_externo = 'rn-12'),
    '(7e) tras retirarlo, un «Envío» nuevo entra pendiente');

  perform pg_temp.web1();
  perform pg_temp.falla(
    format('select public.dejar_de_descartar_nombre(%L::uuid, %L)', gen_random_uuid(), 'web'),
    'descarte_no_encontrado', '(7f) retirar un descarte inexistente → descarte_no_encontrado');
end $$;

-- ---------- 8) la tabla de descartes: solo por RPC, sin DELETE, con RLS ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  t2 uuid := (select id from fx where clave = 't2');
  pf2 uuid := (select id from fx where clave = 'pf2');
  u1 constant uuid := '00000000-0000-4000-8000-0000000ee001';
  u2 constant uuid := '00000000-0000-4000-8000-0000000ee002';
  pf1 constant uuid := '00000000-0000-4000-8000-0000000ee101';
  n int;
begin
  perform pg_temp.web1();
  perform pg_temp.falla(
    format('insert into public.pedidos_nombres_descartados (tenant_id, texto_original, motivo, canal) values (%L, %L, %L, %L)',
           t1, 'Directo', 'x', 'web'),
    'inserción exclusiva', '(8a) ni siquiera el propietario inserta fuera de la RPC');
  perform pg_temp.falla(
    'delete from public.pedidos_nombres_descartados',
    'DELETE prohibido', '(8b) DELETE prohibido');
  perform set_config('app.rpc', 'dejar_de_descartar_nombre', true);
  perform pg_temp.falla(
    'update public.pedidos_nombres_descartados set motivo = ''otro'' where retirado_en is not null',
    'ya estaba retirado', '(8c) un descarte retirado no se reescribe');
  perform set_config('app.rpc', '', true);

  -- Un descarte vivo del obrador 1 para mirar RLS.
  perform public.descartar_pedidos_por_nombre('Bolsa', 'bolsa de regalo', true, 'web');

  insert into auth.users (id, email) values (u1, 'rn-1@test'), (u2, 'rn-2@test') on conflict do nothing;
  insert into public.perfiles (id, tenant_id, user_id, nombre, rol, activo) values (pf1, t1, u1, 'RN Usuario 1', 'admin', true);
  perform set_config('app.tenant_id', t2::text, true);
  update public.perfiles set user_id = u2 where id = pf2;
  perform set_config('app.tenant_id', '', true);
  perform set_config('app.perfil_id', '', true);
  perform set_config('app.canal', '', true);

  perform set_config('request.jwt.claim.sub', u2::text, true);
  set local role authenticated;
  select count(*) into n from public.pedidos_nombres_descartados;
  if n <> 0 then raise exception 'FAIL (8d): el obrador 2 ve % descarte(s) del obrador 1', n; end if;
  reset role;
  raise notice 'PASS (8d) el otro obrador no ve los nombres descartados del obrador 1';

  perform set_config('request.jwt.claim.sub', u1::text, true);
  set local role authenticated;
  select count(*) into n from public.pedidos_nombres_descartados where retirado_en is null;
  if n <> 1 then raise exception 'FAIL (8e): el obrador 1 ve % descartes vivos (esperaba 1)', n; end if;
  -- Por la web (JWT, sin GUCs de fixture) la RPC funciona…
  if (public.resolver_pedidos_por_nombre('Tarta de queso ', (select id from public.productos where slug = 'tarta-queso-032'), null, 'web')->>'resueltos')::int <> 1 then
    raise exception 'FAIL (8f): resolver por la web no resolvió «Tarta de queso »';
  end if;
  -- …y la tabla no se escribe directo.
  begin
    insert into public.pedidos_nombres_descartados (tenant_id, texto_original, motivo, canal)
      values (t1, 'directo', 'x', 'web');
    raise exception 'FAIL (8g): authenticated insertó directo en la tabla de descartes';
  exception when insufficient_privilege then null;
            when others then if sqlerrm like 'FAIL %' then raise; end if;
  end;
  reset role;
  raise notice 'PASS (8e-g) el obrador 1 ve lo suyo, resuelve por RPC con su JWT y no escribe directo';
end $$;

-- ---------- 9) grants ----------
do $$
begin
  perform pg_temp.chk(
    has_function_privilege('authenticated', 'public.resolver_pedidos_por_nombre(text,uuid,text,public.canal_captura)', 'execute')
    and has_function_privilege('authenticated', 'public.descartar_pedidos_por_nombre(text,text,boolean,public.canal_captura)', 'execute')
    and has_function_privilege('authenticated', 'public.dejar_de_descartar_nombre(uuid,public.canal_captura)', 'execute')
    and not has_function_privilege('anon', 'public.resolver_pedidos_por_nombre(text,uuid,text,public.canal_captura)', 'execute')
    and not has_function_privilege('anon', 'public.descartar_pedidos_por_nombre(text,text,boolean,public.canal_captura)', 'execute')
    and not has_function_privilege('anon', 'public.dejar_de_descartar_nombre(uuid,public.canal_captura)', 'execute')
    and not has_function_privilege('authenticated', 'public.reprocesar_pendientes(uuid,text)', 'execute')
    and not has_function_privilege('authenticated', 'public.ejecutar_sync(uuid,text,date,date,jsonb,text,text,jsonb)', 'execute'),
    '(9) las RPCs nuevas para authenticated (no anon); las del sync siguen solo para service_role');
end $$;

rollback;
\echo '=== Suite pedidos recordar nombre: todos los tests PASS (fixtures revertidos) ==='

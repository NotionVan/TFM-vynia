-- ============================================================
-- Suite de `perfiles.activo` EN EL EMBUDO — migración 037
-- (20261017170000_perfil_activo_en_contexto.sql).
--
-- Lo que esta suite tiene que probar no es «un perfil de baja no corrige una
-- línea» (eso ya lo probaba `(034-8a)` con la comprobación que la 034 metió
-- DENTRO de `corregir_linea_recepcion`), sino que la comprobación está en
-- `fn_rpc_contexto`, o sea que **vale para toda la app**. Por eso aquí NO se
-- usa `corregir_linea_recepcion`: se usan RPC que no tienen comprobación propia
-- (`abrir_lote`, `confirmar_recepcion`, `crear_producto`, `registrar_appcc`,
-- `fijar_informe`). Si alguien revirtiera la 037 y dejara solo el chequeo de
-- la 034, `(034-8a)` seguiría verde y esta suite se pondría roja: ésa es la
-- diferencia, y es la razón de que exista.
--
-- Medido contra su ausencia, no supuesto: la suite se corrió contra la misma BD
-- con la 037 aplicada y sin ella (PostgreSQL 16.15 + las 45 migraciones + seed).
-- Resultado en el informe del PR.
--
-- Fixtures con ROLLBACK final, mismo patrón que `correcciones.sql`.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite perfil activo en fn_rpc_contexto (037) ==='

begin;

select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

create or replace function pg_temp.espera_error(sql_text text, codigo text, msg text)
returns void language plpgsql as $$
begin
  begin
    execute sql_text;
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position(codigo || ':' in sqlerrm) <> 1 then
      raise exception 'FAIL %: esperaba «%:» y salió «%»', msg, codigo, sqlerrm;
    end if;
    raise notice 'PASS %', msg;
    return;
  end;
  raise exception 'FAIL %: no falló (esperaba %)', msg, codigo;
end $$;

-- ---------- Fixture: un obrador B, perfiles de baja y un lote que abrir ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  tB constant uuid := '00000000-0000-4000-8000-000000000f00';
begin
  insert into public.tenants (id, nombre, slug) values (tB, 'Obrador B 037', 'obrador-b-037');
  -- de baja EN ESTE obrador
  insert into public.perfiles (id, tenant_id, nombre, rol, activo) values
    ('00000000-0000-4000-8000-000000000f01', t1, 'Operadora de baja 037', 'operadora', false);
  -- ACTIVA, pero de OTRO obrador: el caso que `fn_rpc_contexto` nunca miró
  insert into public.perfiles (id, tenant_id, nombre, rol, activo) values
    ('00000000-0000-4000-8000-000000000f02', tB, 'Operadora del obrador B', 'operadora', true);
  -- activa y de este obrador: el control, para que un cero probado contra un
  -- solo caso no se confunda con un cero (lección de la revisión de la 034).
  insert into public.perfiles (id, tenant_id, nombre, rol, activo) values
    ('00000000-0000-4000-8000-000000000f03', t1, 'Operadora activa 037', 'operadora', true);

  insert into public.ingredientes (id, tenant_id, nombre) values
    ('00000000-0000-4000-8000-000000000f10', t1, 'Harina 037');
  insert into public.proveedores (id, tenant_id, nombre) values
    ('00000000-0000-4000-8000-000000000f11', t1, 'Molino 037');
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg, temperatura_estado)
    values ('00000000-0000-4000-8000-000000000f12', t1, '00000000-0000-4000-8000-000000000f11',
            public.fn_hoy_local(), true, 'pendiente');
  insert into public.recepcion_lineas (id, tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, n_lote, caducidad, cantidad, unidad)
    values ('00000000-0000-4000-8000-000000000f13', t1, '00000000-0000-4000-8000-000000000f12',
            'HARINA 037', '00000000-0000-4000-8000-000000000f10', 'L-037', date '2027-12-01', 10, 'kg');
end $$;

-- ---------- 1 · Lo que ya valía sigue valiendo (orden de códigos intacto) ----------
do $$ begin perform set_config('app.perfil_id', '', true); end $$;
select pg_temp.espera_error(
  $$select public.crear_producto('Producto 037 sin perfil', 'sistema')$$,
  'sin_perfil', '(037-1a): sin perfil identificable sigue saliendo sin_perfil, no perfil_inactivo');

do $$ begin
  perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
  perform set_config('app.tenant_id', '', true);
end $$;
select pg_temp.espera_error(
  $$select public.crear_producto('Producto 037 sin tenant', 'sistema')$$,
  'sin_tenant', '(037-1b): sin obrador identificable sigue saliendo sin_tenant');
do $$ begin perform set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true); end $$;

-- ---------- 2 · El perfil de baja NO escribe, y no solo en una RPC ----------
-- Cinco RPC de familias distintas, ninguna con comprobación propia de `activo`:
-- es lo único que demuestra que el chequeo está en el embudo.
do $$ begin perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000f01', true); end $$;

select pg_temp.espera_error(
  $$select public.crear_producto('Producto de un perfil de baja', 'sistema')$$,
  'perfil_inactivo', '(037-2a): crear_producto rechaza un perfil desactivado');
select pg_temp.espera_error(
  $$select public.confirmar_recepcion('00000000-0000-4000-8000-000000000f12', 'sistema')$$,
  'perfil_inactivo', '(037-2b): confirmar_recepcion rechaza un perfil desactivado');
select pg_temp.espera_error(
  $$select public.alta_rapida('ingrediente', 'Ingrediente de un perfil de baja', null, false, 'sistema')$$,
  'perfil_inactivo', '(037-2c): alta_rapida rechaza un perfil desactivado');
select pg_temp.espera_error(
  $$select public.registrar_appcc('[{"tipo":"temperatura_camara","valor":4}]'::jsonb, null, null, 'sistema')$$,
  'perfil_inactivo', '(037-2d): registrar_appcc rechaza un perfil desactivado');
select pg_temp.espera_error(
  $$select public.fijar_informe(public.fn_hoy_local(), 'sistema')$$,
  'perfil_inactivo', '(037-2e): fijar_informe rechaza un perfil desactivado');

-- Y nada de lo anterior escribió: la recepción sigue en borrador y no hay
-- producto nuevo. Una RPC que rechaza DESPUÉS de escribir no sirve de nada.
select pg_temp.chk(
  (select estado from public.recepciones where id = '00000000-0000-4000-8000-000000000f12') = 'borrador'
  and not exists (select 1 from public.productos where nombre like '%perfil de baja%'),
  '(037-2f): ninguna de las cinco dejó rastro antes de rechazar');

-- ---------- 3 · Perfil ACTIVO pero de OTRO obrador ----------
-- `fn_perfil_actual()` lo resuelve por el GUC y `current_tenant_id()` por otro:
-- las dos vías podían discrepar y nadie las ataba. Es el caso que la 034 cazó
-- de paso dentro de una sola RPC y que la 037 cierra para las 36.
do $$ begin perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000f02', true); end $$;
select pg_temp.espera_error(
  $$select public.crear_producto('Producto desde otro obrador', 'sistema')$$,
  'perfil_inactivo', '(037-3a): un perfil ACTIVO de otro obrador no escribe en este');

-- Y el `detail` dice CUÁL de los tres casos es, que es lo que no se puede
-- adivinar leyendo solo `perfil_inactivo` en Sentry.
do $$
declare det text;
begin
  begin
    perform public.crear_producto('Producto desde otro obrador 2', 'sistema');
    raise exception 'FAIL (037-3b): no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    get stacked diagnostics det = pg_exception_detail;
  end;
  perform pg_temp.chk(det like '%pertenece a otro obrador%',
    '(037-3b): el detail distingue «de otro obrador» de «desactivado»');
end $$;

-- ---------- 4 · Un perfil que NO EXISTE ----------
-- Antes de la 037 el embudo lo dejaba pasar (`fn_perfil_actual` devuelve el
-- uuid del GUC tal cual, sin mirar si hay fila) y la llamada moría más abajo
-- contra la FK de `audit_log.autor_perfil_id`, con un error de Postgres sin
-- traducir. Ahora muere en el embudo, tipado.
do $$ begin perform set_config('app.perfil_id', '00000000-0000-4000-8000-0000000000aa', true); end $$;
select pg_temp.espera_error(
  $$select public.crear_producto('Producto de un perfil fantasma', 'sistema')$$,
  'perfil_inactivo', '(037-4a): un app.perfil_id que no existe muere en el embudo, con código tipado');
do $$
declare det text;
begin
  begin
    perform public.crear_producto('Producto de un perfil fantasma 2', 'sistema');
    raise exception 'FAIL (037-4b): no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    get stacked diagnostics det = pg_exception_detail;
  end;
  perform pg_temp.chk(det like '%no existe%', '(037-4b): y el detail dice que no existe');
end $$;

-- ---------- 5 · El CONTROL: una operadora activa sí trabaja ----------
-- Es la decisión de producto de Javi del 17-oct y hay que probarla en positivo:
-- el ROL no se exige, así que una `operadora` activa escribe con normalidad.
-- Sin este bloque, la 037 podría estar bloqueándolo todo y los demás tests
-- (que solo miran rechazos) seguirían verdes.
do $$
declare prod uuid; lote uuid;
begin
  perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000f03', true);
  prod := (public.crear_producto('Producto de una operadora activa 037', 'sistema')->>'producto_id')::uuid;
  perform pg_temp.chk(prod is not null, '(037-5a): una operadora ACTIVA crea un producto (el rol no se exige)');
  perform public.confirmar_recepcion('00000000-0000-4000-8000-000000000f12', 'sistema');
  select id into lote from public.lotes where recepcion_linea_id = '00000000-0000-4000-8000-000000000f13';
  perform pg_temp.chk(lote is not null, '(037-5b): y confirma un albarán, que crea su lote');
  perform public.abrir_lote(lote, public.fn_hoy_local(), 'sistema');
  perform pg_temp.chk(
    (select estado from public.lotes where id = lote) = 'abierto',
    '(037-5c): y abre el lote');
end $$;

-- ---------- 6 · Y el admin del seed también, que es quien usa la app hoy ----------
do $$
declare prod uuid;
begin
  perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
  prod := (public.crear_producto('Producto del admin 037', 'sistema')->>'producto_id')::uuid;
  perform pg_temp.chk(prod is not null, '(037-6a): el admin activo del seed sigue escribiendo igual');
end $$;

-- ---------- 7 · LA VÍA DEL BOT, que no pasa por `app.perfil_id` a mano ----------
-- El test que pedía la revisión de Rosi, y lo primero que hubo que averiguar
-- (no estaba escrito en ningún sitio): el bot NO fija `app.perfil_id` él. Llama
-- a las `srv_*`, que arrancan con `fn_srv_contexto(p_tenant, p_perfil, ...)`, y
-- es ESA función la que valida y fija los GUCs. O sea que el embudo de la 037
-- (`fn_rpc_contexto`) ni se roza en ese camino.
--
-- Consecuencia que conviene tener escrita, porque es un contrato de dos códigos
-- distintos para el mismo problema:
--   · por la vía WEB   → `perfil_inactivo`  (fn_rpc_contexto, 037)
--   · por la vía BOT   → `perfil_invalido`  (fn_srv_contexto, 009)
-- No se unifican aquí: cambiar el código que ve el bot es tocar lo que enseña
-- en pantalla una pieza que vive en otro repo y que no se despliega con esto.
-- Lo que sí hay que probar es que el bot está CERRADO igual de bien.
--
-- ⚠ Y qué clase de test es, para que nadie lo cuente como más de lo que es:
-- `fn_srv_contexto` **ya exigía `activo`** desde la migración 009
-- (20260708090000), así que estos cuatro asserts **no pueden ponerse rojos por
-- nada de la 037** — documentan un contrato preexistente que no estaba escrito
-- en ningún sitio, y vigilan que no se rompa. Lo señaló la revisión de
-- `calidad-seguridad`. Lo que sí es regresión de la 037 son los bloques 1-5.
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  tB constant uuid := '00000000-0000-4000-8000-000000000f00';
  antes int; cod text;
begin
  select count(*) into antes from public.recepciones;

  -- (a) perfil DE BAJA en este obrador, por la vía del bot
  begin
    perform public.srv_crear_borrador_recepcion(
      t1, '00000000-0000-4000-8000-000000000f01', 'albaran', 'fotos/037-bot.jpg', 'bot');
    perform pg_temp.chk(false, '(037-7a): un perfil de baja NO debería crear borradores desde el bot');
  exception when others then
    cod := split_part(sqlerrm, ':', 1);
    perform pg_temp.chk(cod = 'perfil_invalido',
      '(037-7a): por la vía del bot un perfil de baja se rechaza con perfil_invalido (no perfil_inactivo)');
  end;

  -- (b) perfil ACTIVO pero de OTRO obrador, declarando este tenant
  begin
    perform public.srv_crear_borrador_recepcion(
      t1, '00000000-0000-4000-8000-000000000f02', 'albaran', 'fotos/037-bot2.jpg', 'bot');
    perform pg_temp.chk(false, '(037-7b): un perfil de otro obrador NO debería crear borradores aquí');
  exception when others then
    perform pg_temp.chk(split_part(sqlerrm, ':', 1) = 'perfil_invalido',
      '(037-7b): y un perfil activo de OTRO obrador, igual: el bot no cruza obradores');
  end;

  -- (c) y NADA se escribió: una comprobación que rechaza después de escribir no
  --     sirve de nada (mismo criterio que el bloque 2).
  perform pg_temp.chk((select count(*) from public.recepciones) = antes,
    '(037-7c): ninguno de los dos intentos dejó una recepción a medias');

  -- (d) el CONTROL: por la vía del bot, una operadora activa de este obrador sí
  --     trabaja. Sin esto, (a) y (b) podrían estar pasando porque la RPC está
  --     rota para todo el mundo.
  perform pg_temp.chk(
    (public.srv_crear_borrador_recepcion(
       t1, '00000000-0000-4000-8000-000000000f03', 'albaran', 'fotos/037-bot-ok.jpg', 'bot')
     ->>'recepcion_id') is not null,
    '(037-7d): y la operadora ACTIVA sí crea su borrador desde el bot');
end $$;

rollback;
\echo '=== Suite perfil activo en fn_rpc_contexto (037): todos los tests PASS (fixtures revertidos) ==='

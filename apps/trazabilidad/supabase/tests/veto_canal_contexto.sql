-- ============================================================
-- Suite del VETO DE CANAL EN EL EMBUDO — migración 040
-- (20261017200000_veto_canal_en_contexto.sql).
--
-- Lo que esta suite tiene que probar NO es «desde el navegador no se puede
-- firmar una corrección como bot» (eso ya lo prueban `(034-5b)` y
-- `(038-12b)`…`(038-12e)` con el veto que la 034 y la 038 metieron DENTRO de
-- las 3 RPC de corrección), sino que el veto está en `fn_rpc_contexto`, o sea
-- que **vale para las 36**. Por eso aquí NO se usa ninguna de esas tres: se
-- usan RPC que no tienen veto propio (`crear_producto`, `confirmar_recepcion`,
-- `registrar_appcc`, `abrir_lote`, `fijar_informe`, `quitar_linea_recepcion`,
-- `anular_recepcion`). Si alguien revirtiera la 040 y dejara solo los vetos de
-- la 034/038, esos asserts seguirían verdes y esta suite se pondría roja: ésa
-- es la diferencia, y es la razón de que exista. Mismo razonamiento, y mismo
-- molde, que `perfil_activo_contexto.sql` para la 037.
--
-- Las 7 RPC de aquí son de familias distintas a propósito (catálogo,
-- recepciones, APPCC, lotes, informes), porque un cero probado contra un único
-- caso de control no es un cero — lección de la revisión de la 034, donde el
-- primer veto tapaba 'sistema' y dejaba pasar 'bot'.
--
-- Y las dos direcciones, que es lo que de verdad hace falta: lo que debe
-- RECHAZAR (bloque 2) y lo que debe DEJAR PASAR (bloques 3 y 4). Un veto
-- probado solo por el lado que rechaza es medio veto: el día que se pase de
-- listo, deja a Elena sin poder trabajar y nada se pone rojo.
--
-- Fixtures con ROLLBACK final, mismo patrón que `perfil_activo_contexto.sql`.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite veto de canal en fn_rpc_contexto (040) ==='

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

-- ---------- Fixture: un albarán con dos líneas y un lote que abrir ----------
-- Dos líneas porque `quitar_linea_recepcion` no deja quitar la última vigente
-- (030): con una sola, el error sería otro y el test probaría otra cosa.
do $$
declare t1 constant uuid := '00000000-0000-4000-8000-000000000001';
begin
  insert into public.ingredientes (id, tenant_id, nombre) values
    ('00000000-0000-4000-8000-000000000c10', t1, 'Harina 040'),
    ('00000000-0000-4000-8000-000000000c14', t1, 'Azúcar 040');
  insert into public.proveedores (id, tenant_id, nombre) values
    ('00000000-0000-4000-8000-000000000c11', t1, 'Molino 040');
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg, temperatura_estado)
    values ('00000000-0000-4000-8000-000000000c12', t1, '00000000-0000-4000-8000-000000000c11',
            public.fn_hoy_local(), true, 'pendiente');
  insert into public.recepcion_lineas (id, tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, n_lote, caducidad, cantidad, unidad)
    values ('00000000-0000-4000-8000-000000000c13', t1, '00000000-0000-4000-8000-000000000c12',
            'HARINA 040', '00000000-0000-4000-8000-000000000c10', 'L-040', date '2027-12-01', 10, 'kg'),
           ('00000000-0000-4000-8000-000000000c15', t1, '00000000-0000-4000-8000-000000000c12',
            'AZUCAR 040', '00000000-0000-4000-8000-000000000c14', 'L-040-B', date '2027-12-01', 5, 'kg');
end $$;

-- ---------- 1 · El revoke: `authenticated` ya no llama al embudo directamente ----------
-- Por qué esto es un test y no un detalle de grants: el veto llama a
-- `fn_rol_jwt()`, cuyo EXECUTE la 039 le quitó a `authenticated`; y el embudo
-- es security INVOKER. Sin este revoke, una llamada directa a
-- `/rpc/fn_rpc_contexto` con JWT de persona contestaba
-- «permission denied for function fn_rol_jwt» (42501) en vez de un código
-- tipado — reproducido ejecutándolo antes de escribir la migración.
select pg_temp.chk(
  not has_function_privilege('authenticated', 'public.fn_rpc_contexto(public.canal_captura)', 'EXECUTE'),
  '(040-1a): authenticated NO puede ejecutar el embudo directamente (cerrado el 42501)');
select pg_temp.chk(
  has_function_privilege('service_role', 'public.fn_rpc_contexto(public.canal_captura)', 'EXECUTE'),
  '(040-1b): service_role lo conserva (las Edge Functions siguen entrando)');
select pg_temp.chk(
  not has_function_privilege('anon', 'public.fn_rpc_contexto(public.canal_captura)', 'EXECUTE'),
  '(040-1c): y anon sigue sin poder');
-- Las 36 son `security definer`, así que dentro de ellas el veto sigue
-- pudiendo llamar a `fn_rol_jwt`. Los bloques 2-4 lo demuestran ejecutándolas.

-- ---------- 2 · Con JWT de navegador, un canal que no es 'web' se RECHAZA ----------
-- El JWT se pone y se quita DENTRO del bloque, y el reset va fuera del `do`:
-- si el bloque reventara antes del reset, los siguientes heredarían el JWT y
-- caerían en cascada con `canal_no_permitido`, enmascarando el fallo de verdad
-- (misma precaución que `endurecer_corregir_linea.sql` y `avisos_correccion.sql`).
do $$
begin
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  perform pg_temp.chk(public.fn_rol_jwt() = 'authenticated',
    '(040-2a): fn_rol_jwt lee el rol del JWT (dentro de una SECURITY DEFINER sigue viva pese al revoke de la 039)');
end $$;

-- Siete RPC de cinco familias, NINGUNA con veto propio. Y los dos valores del
-- enum que no son 'web', porque vetar uno y dejar el otro es lo que pasó en la 034.
select pg_temp.espera_error(
  $$select public.crear_producto('Producto firmado como bot', 'bot')$$,
  'canal_no_permitido', '(040-2b): crear_producto no se firma como «bot» desde el navegador');
select pg_temp.espera_error(
  $$select public.crear_producto('Producto firmado como sistema', 'sistema')$$,
  'canal_no_permitido', '(040-2c): ni como «sistema»');
select pg_temp.espera_error(
  $$select public.confirmar_recepcion('00000000-0000-4000-8000-000000000c12', 'bot')$$,
  'canal_no_permitido', '(040-2d): confirmar_recepcion tampoco');
select pg_temp.espera_error(
  $$select public.registrar_appcc('{"temperatura_nevera": 4}'::jsonb, null, null, 'bot')$$,
  'canal_no_permitido', '(040-2e): registrar_appcc tampoco (es un registro de compliance)');
select pg_temp.espera_error(
  $$select public.fijar_informe(public.fn_hoy_local(), 'sistema')$$,
  'canal_no_permitido', '(040-2f): fijar_informe tampoco (y eso sella el papel del inspector)');
select pg_temp.espera_error(
  $$select public.quitar_linea_recepcion('00000000-0000-4000-8000-000000000c13', 'quitando como el bot', 'bot')$$,
  'canal_no_permitido', '(040-2g): quitar_linea_recepcion tampoco');
select pg_temp.espera_error(
  $$select public.anular_recepcion('00000000-0000-4000-8000-000000000c12', 'anulando como el bot', 'bot')$$,
  'canal_no_permitido', '(040-2h): anular_recepcion tampoco');

-- Y el veto va ANTES de escribir: ni rastro en las tablas ni en audit_log.
-- Si estuviera después del `set_config('app.canal', …)` pero antes de la
-- escritura seguiría estando bien; lo que esto caza es un veto puesto DESPUÉS.
select pg_temp.chk(
  (select estado from public.recepciones where id = '00000000-0000-4000-8000-000000000c12') = 'borrador'
  and (select count(*) from public.recepcion_lineas
        where recepcion_id = '00000000-0000-4000-8000-000000000c12' and corregida_por is null
          and anulada_en is null) = 2
  and not exists (select 1 from public.productos where nombre like '%firmado como%')
  and not exists (select 1 from public.audit_log where motivo like '%como el bot%'),
  '(040-2i): ninguna de las siete dejó rastro antes de rechazar (ni en audit_log)');

-- El canal 'web' con el MISMO JWT sigue pasando. Es lo que de verdad hay que no
-- romper: si esto fallara, el veto habría dejado a Elena sin poder trabajar,
-- que es peor que el agujero que cierra.
do $$
begin
  perform public.crear_producto('Producto legitimo desde la web 040', 'web');
  perform pg_temp.chk(
    exists (select 1 from public.productos where nombre = 'Producto legitimo desde la web 040'),
    '(040-2j): con el mismo JWT, el canal «web» sigue escribiendo');
  perform public.confirmar_recepcion('00000000-0000-4000-8000-000000000c12', 'web');
  perform pg_temp.chk(
    (select estado from public.recepciones where id = '00000000-0000-4000-8000-000000000c12') = 'confirmada',
    '(040-2k): y confirmar_recepcion también (la pantalla de Recepciones intacta)');
end $$;

-- ---------- 3 · `service_role` con canal 'bot': PASA ----------
-- El caso que de verdad va a ocurrir: una Edge Function llama con la service
-- key y declara el canal del bot. El veto es sobre QUIÉN llama, no sobre el
-- valor del enum. Si esto cayera, el veto habría dejado al bot sin poder
-- escribir — y eso no se vería hasta producción.
do $$
declare lote uuid;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.chk(public.fn_rol_jwt() = 'service_role',
    '(040-3a): fn_rol_jwt distingue al service_role del authenticated');

  perform public.crear_producto('Producto del bot 040', 'bot');
  perform pg_temp.chk(
    exists (select 1 from public.productos where nombre = 'Producto del bot 040'),
    '(040-3b): con service_role, crear_producto acepta el canal «bot»');

  perform public.registrar_appcc('{"temperatura_nevera": 5}'::jsonb, null, null, 'bot');
  perform pg_temp.chk(
    exists (select 1 from public.registros_appcc
             where canal = 'bot' and fecha = public.fn_hoy_local()),
    '(040-3c): y registrar_appcc, firmado de verdad como «bot»');

  select l.id into lote from public.lotes l
   where l.recepcion_linea_id = '00000000-0000-4000-8000-000000000c13' and l.corregido_por is null;
  perform pg_temp.chk(lote is not null,
    '(040-3d): la confirmación del bloque 2 creó el lote (si no, lo de abajo probaría otra cosa)');
  perform public.abrir_lote(lote, public.fn_hoy_local(), 'bot');
  perform pg_temp.chk(
    (select estado from public.lotes where id = lote) = 'abierto',
    '(040-3e): y abrir_lote, que es el gesto que Elena hace por Telegram');
end $$;

-- El reset FUERA del bloque, a propósito (ver arriba).
select set_config('request.jwt.claims', '', true);

-- ---------- 4 · Sin JWT (crons, `psql`, la propia suite): 'sistema' sigue valiendo ----------
-- `fn_rol_jwt()` devuelve '' cuando no hay claims, así que el veto no se
-- dispara. Es lo que mantiene en verde las ~40 llamadas con canal 'sistema' del
-- resto de la suite y lo que deja funcionar al cron de `sync-pedidos`.
do $$
begin
  perform pg_temp.chk(public.fn_rol_jwt() = '',
    '(040-4a): sin claims, fn_rol_jwt devuelve cadena vacía (no null, no «authenticated»)');
  perform public.crear_producto('Producto del sistema 040', 'sistema');
  perform pg_temp.chk(
    exists (select 1 from public.productos where nombre = 'Producto del sistema 040'),
    '(040-4b): sin JWT, el canal «sistema» sigue escribiendo');
end $$;

-- ---------- 5 · Precedencia: el canal se mira ANTES que el perfil ----------
-- Decisión de la 040, y conviene que esté fijada: quien incumple las dos cosas
-- ve `canal_no_permitido`, no `sin_perfil`. Así una petición desde el navegador
-- no averigua si existe o no un perfil probando canales.
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  perform set_config('app.perfil_id', '', true);
end $$;
select pg_temp.espera_error(
  $$select public.crear_producto('Sin perfil y con canal falso', 'bot')$$,
  'canal_no_permitido', '(040-5a): el canal se veta antes de mirar el perfil');
-- Y sin JWT, ese mismo caso vuelve a ser `sin_perfil`: el orden de los códigos
-- que ya existían no cambia para quien no viene del navegador.
do $$ begin perform set_config('request.jwt.claims', '', true); end $$;
select pg_temp.espera_error(
  $$select public.crear_producto('Sin perfil y sin JWT', 'bot')$$,
  'sin_perfil', '(040-5b): sin JWT de navegador, sigue saliendo sin_perfil (037-1a intacto)');
do $$ begin perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true); end $$;

-- ---------- 6 · Con el ROL REAL de Postgres (`set local role authenticated`) ----------
-- Revisión de Rosi, 17-oct: los bloques 2-5 corren como `postgres` y solo
-- cambian los claims, así que probaban `fn_rol_jwt()` pero nunca el rol de
-- sesión que PostgREST fija de verdad. Aquí la sesión ES `authenticated`, SIN
-- claims: si el veto dependiera solo del JWT (como antes de este arreglo), esto
-- dejaría pasar el canal falso. Los `reset role` van fuera de los `do`, por la
-- misma razón que el reset del JWT arriba.
select set_config('request.jwt.claims', '', true);
set local role authenticated;
select pg_temp.chk(current_setting('role') = 'authenticated',
  '(040-6a): la sesión es de verdad `authenticated`');
select pg_temp.espera_error(
  $$select public.crear_producto('Rol real firmado como bot', 'bot')$$,
  'canal_no_permitido', '(040-6b): con el rol real y SIN claims, «bot» se rechaza (segunda señal)');
select pg_temp.espera_error(
  $$select public.crear_producto('Rol real firmado como sistema', 'sistema')$$,
  'canal_no_permitido', '(040-6c): y «sistema» también');
do $$ begin
  perform public.crear_producto('Rol real desde la web 040', 'web');
  perform pg_temp.chk(
    exists (select 1 from public.productos where nombre = 'Rol real desde la web 040'),
    '(040-6d): con el rol real, el canal «web» sigue pasando');
end $$;
-- Llamada DIRECTA al embudo: el revoke la corta con 42501, no con una excepción nuestra.
do $$ begin
  begin
    perform public.fn_rpc_contexto('web');
    raise exception 'FAIL (040-6e): authenticated pudo llamar al embudo directamente';
  exception when insufficient_privilege then
    raise notice 'PASS (040-6e): llamar a fn_rpc_contexto directamente da 42501';
  end;
end $$;
reset role;

-- ---------- 7 · Catálogo: los vetos internos de las tres RPC de corrección siguen ahí ----------
-- Como el embudo ya veta por ellas, los asserts de canal de la 034/038 dejarían
-- de notar que alguien borra el veto interno (ver cabecera de la 040). Este los
-- fija mirando el código: es deliberado que haya doble cerrojo.
select pg_temp.chk(
  (select count(*) from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('corregir_linea_recepcion','corregir_cabecera_recepcion','corregir_fechas_lote')
      and p.prosrc like '%canal_no_permitido%') = 3,
  '(040-7a): las tres RPC de corrección conservan su veto interno de canal');
select pg_temp.chk(
  (select prosrc from pg_proc where proname = 'fn_rpc_contexto' and pronamespace = 'public'::regnamespace)
    like '%current_setting(''role'', true)%',
  '(040-7b): el embudo mira también el rol de sesión (no solo el JWT)');

rollback;
\echo '=== Suite veto de canal en fn_rpc_contexto (040): todos los tests PASS (fixtures revertidos) ==='

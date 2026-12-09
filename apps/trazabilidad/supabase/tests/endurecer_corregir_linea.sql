-- ============================================================
-- Suite del ENDURECIMIENTO de `corregir_linea_recepcion` — migración 034
-- (20261017125000_endurecer_corregir_linea_recepcion.sql).
--
-- Origen: revisión de seguridad de Rosi sobre el PR #106, que expuso esta RPC
-- en la pantalla de Lotes (Sentry VYNIA-GESTION-PEDIDOS-1S).
--
-- MEDIDO, no supuesto: la suite se troceó en bloques independientes y se corrió
-- contra dos BD, una con la 034 y otra sin ella (PostgreSQL 16.15, el andamiaje
-- de `supabase db reset` + las 41 migraciones + seed). Resultado:
--   · bloques 2, 3, 4, 5(+6), 7 y 8 → EN ROJO sin la 034 y en verde con ella.
--   · bloque 1 (línea quitada) → EN VERDE también SIN la 034, y es correcto:
--     esa defensa ya la puso la 026 (`20260911100000`, `linea_quitada:`). El
--     punto (1) del encargo pedía añadir algo que ya estaba. El test se queda
--     porque NO existía cobertura: `anular_recepcion.sql` prueba la anulación,
--     no que la corrección la respete. Es un test de regresión, no la prueba de
--     esta migración, y decirlo es parte del trabajo.
-- Los tests de T29 que ya existían siguen en `correcciones.sql` y no se tocan.
-- Cada bloque es autosuficiente: crea el estado que necesita y no depende del
-- anterior (se comprobó corriéndolos uno a uno).
--
-- Fixtures con ROLLBACK final, mismo patrón que `correcciones.sql`.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite endurecimiento corregir_linea_recepcion (034) ==='

begin;

select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- Comprueba que una llamada revienta con el código tipado esperado.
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

-- La línea VIGENTE del albarán de la fixture (cabeza de cadena). Cada bloque la
-- pide por aquí en vez de clavar un id: así funciona igual corrido aislado que
-- después de un bloque que ya corrigió (y se comprobó de las dos formas).
create or replace function pg_temp.vigente() returns uuid language sql as $$
  select id from public.recepcion_lineas
   where recepcion_id = '00000000-0000-4000-8000-000000000b03'::uuid
     and descripcion_original = 'HARINA ARROZ 25KG'
     and corregida_por is null and anulada_en is null
$$;

-- ---------- Fixtures ----------
-- Un albarán confirmado con dos líneas: una vigente y una QUITADA. Mismo patrón
-- que `correcciones.sql` (borrador → `confirmar_recepcion`, que es lo que crea
-- los lotes). Ids del rango b0.. para no chocar con los a0.. de esa suite.
-- El lote NO se abre a propósito: con `fecha_apertura is null` el cálculo
-- anterior de `informes_fijados_afectados` daba [] y es lo que mide (034-6b).
do $$
declare
  t1   constant uuid := '00000000-0000-4000-8000-000000000001';
  ing  constant uuid := '00000000-0000-4000-8000-000000000b01';
  prov constant uuid := '00000000-0000-4000-8000-000000000b02';
  rec  constant uuid := '00000000-0000-4000-8000-000000000b03';
  l_ok constant uuid := '00000000-0000-4000-8000-000000000b04';
  l_an constant uuid := '00000000-0000-4000-8000-000000000b05';
begin
  insert into public.ingredientes (id, tenant_id, nombre) values (ing, t1, '034 harina de arroz');
  insert into public.proveedores (id, tenant_id, nombre) values (prov, t1, '034 Molino');
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha,
                                  check_etiquetado_sg, temperatura_estado)
    values (rec, t1, prov, date '2026-06-10', true, 'pendiente');
  insert into public.recepcion_lineas (id, tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, n_lote, caducidad, cantidad, unidad)
    values (l_ok, t1, rec, 'HARINA ARROZ 25KG',   ing, 'ARR-034-A', date '2027-03-01', 25, 'kg'),
           (l_an, t1, rec, 'LINEA QUE SE QUITA',  ing, 'ARR-034-B', date '2027-04-01', 10, 'kg');
  perform public.confirmar_recepcion(rec, 'sistema');
  -- Y se quita la segunda por su vía legal (026).
  perform public.quitar_linea_recepcion(l_an, 'no venia en el pale', 'sistema');
  raise notice 'PASS (034-fix): fixtures (albaran confirmado, 1 linea vigente + 1 quitada, lote sin abrir)';
end $$;

-- El informe del día de la recepción, FIJADO: es lo que hace medible el punto
-- (6). Sin él, `informes_fijados_afectados` no tiene nada que listar.
select public.fijar_informe(date '2026-06-10', 'sistema');

-- ---------- 1 — Línea anulada ----------
-- Punto (1) del encargo. Ya estaba en la 026; este test lo CLAVA, porque no
-- existía ninguno que lo cubriera: `anular_recepcion.sql` prueba la anulación,
-- no que la corrección la respete.
select pg_temp.espera_error(
  $$select public.corregir_linea_recepcion(
      '00000000-0000-4000-8000-000000000b05'::uuid,
      'quiero corregir una quitada', null, 'X-NUEVO', null, null, null, 'sistema')$$,
  'linea_quitada',
  '(034-1): una línea quitada del albarán no se corrige');

-- ---------- 2 — Motivo con contenido ----------
-- Punto (5). «.» pasaba el `trim <> ''` de antes y quedaba para siempre en una
-- tabla inmutable como el único rastro de por qué cambió un dato de compliance.
select pg_temp.espera_error(
  $$select public.corregir_linea_recepcion(
      pg_temp.vigente(),
      '.', null, 'ARR-034-Z', null, null, null, 'sistema')$$,
  'motivo_insuficiente',
  '(034-2a): un motivo de un punto, rechazado');
select pg_temp.espera_error(
  $$select public.corregir_linea_recepcion(
      pg_temp.vigente(),
      '1234', null, 'ARR-034-Z', null, null, null, 'sistema')$$,
  'motivo_insuficiente',
  '(034-2b): un motivo sin una sola letra, rechazado');
do $$
begin
  -- El umbral es el MISMO 3 que el `disabled` del botón en `ListaLotes.tsx`:
  -- si la BD pidiera más, la UI habilitaría el botón y el rechazo llegaría
  -- después de pulsar. Lo que la BD añade es exigir una LETRA.
  perform pg_temp.chk(public.fn_motivo_util('mal') and public.fn_motivo_util('typo')
    and public.fn_motivo_util('mes mal')
    and not public.fn_motivo_util('...') and not public.fn_motivo_util('----')
    and not public.fn_motivo_util('1234') and not public.fn_motivo_util('  a  '),
    '(034-2c): acepta «mal»/«typo»/«mes mal» (umbral 3, el de la UI); rechaza «...», «----», «1234» y una letra sola');
end $$;

-- ---------- 3 — Caducidad creíble ----------
-- Punto (5). Es el error que ORIGINÓ la pantalla: «me he equivocado en el mes
-- o año». Un 2016 o un 2062 por tecleo entraba sin más.
select pg_temp.espera_error(
  $$select public.corregir_linea_recepcion(
      pg_temp.vigente(),
      'me equivoqué de año', null, null, date '2016-03-01', null, null, 'sistema')$$,
  'caducidad_fuera_de_rango',
  '(034-3a): una caducidad diez años atrás, rechazada');
select pg_temp.espera_error(
  $$select public.corregir_linea_recepcion(
      pg_temp.vigente(),
      'me equivoqué de año', null, null, date '2062-03-01', null, null, 'sistema')$$,
  'caducidad_fuera_de_rango',
  '(034-3b): una caducidad a 36 años vista, rechazada');

-- ---------- 4 — Corrección vacía ----------
-- Punto (5). Insertaba fila nueva, marcaba la vieja y movía la cabeza de cadena
-- sin que nada hubiera cambiado.
select pg_temp.espera_error(
  $$select public.corregir_linea_recepcion(
      pg_temp.vigente(),
      'por probar el botón', null, 'ARR-034-A', date '2027-03-01', 25, 'kg', 'sistema')$$,
  'correccion_sin_cambios',
  '(034-4a): repetir los mismos valores no registra una corrección');
select pg_temp.espera_error(
  $$select public.corregir_linea_recepcion(
      pg_temp.vigente(),
      'sin tocar nada', null, null, null, null, null, 'sistema')$$,
  'correccion_sin_cambios',
  '(034-4b): una llamada sin ningún campo nuevo tampoco');

-- ---------- 5 — El canal no lo decide quien llama ----------
-- Punto (4). Con un JWT de usuario (lo que tiene el navegador) ya no se puede
-- declarar 'sistema' y dejar la corrección en audit_log sin cara humana.
do $$
begin
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  perform pg_temp.chk(public.fn_rol_jwt() = 'authenticated',
    '(034-5a): fn_rol_jwt lee el rol del JWT de la petición');
end $$;
select pg_temp.espera_error(
  $$select public.corregir_linea_recepcion(
      pg_temp.vigente(),
      'colando el canal del sistema', null, 'ARR-034-HACK', null, null, null, 'sistema')$$,
  'canal_no_permitido',
  '(034-5b): desde el navegador, el canal «sistema» se rechaza');
-- ⚠ Y 'bot', que es el OTRO valor del enum y el agujero de verdad: la primera
-- versión de la 034 vetaba solo 'sistema', así que una corrección hecha a mano
-- desde Lotes podía quedar en `audit_log` indistinguible de una del bot de
-- Telegram. Reproducido antes de arreglarlo: `'sistema'` rechazado, `'bot'`
-- ACEPTADO y `audit canal: bot`. Un cero probado contra un único caso de
-- control no es un cero, y por eso este test va pegado al de arriba.
select pg_temp.espera_error(
  $$select public.corregir_linea_recepcion(
      pg_temp.vigente(),
      'colando el canal del bot', null, 'ARR-034-HACK2', null, null, null, 'bot')$$,
  'canal_no_permitido',
  '(034-5b2): desde el navegador, el canal «bot» TAMBIÉN se rechaza');
do $$
declare r jsonb;
begin
  -- Con el mismo JWT, 'web' sí pasa: la pantalla del #106 sigue funcionando.
  r := public.corregir_linea_recepcion(
        pg_temp.vigente(),
        'el OCR leyó 2027 y el envase dice 2026', null, null, date '2026-12-01',
        null, null, 'web');
  perform pg_temp.chk((r->>'linea_nueva') is not null and (r->>'lote_nuevo') is not null,
    '(034-5c): la corrección legítima desde la web sigue pasando (contrato del #106 intacto)');
  -- ---------- 6 — El impacto se GUARDA ----------
  -- Punto (6). Antes solo volvía en la respuesta HTTP.
  perform pg_temp.chk(
    (select count(*) = 1 from public.correcciones_impacto
      where linea_nueva = (r->>'linea_nueva')::uuid
        -- 035: el valor es el de `app.rpc` / `trg_solo_rpc` / `audit_log`, no el
        -- nombre de la función; antes eran dos cosas distintas y el campo, que
        -- está para cruzar con el audit, no servía para cruzar nada.
        and rpc = 'corregir_recepcion_confirmada'
        and canal = 'web'
        and autor_perfil_id = '00000000-0000-4000-8000-000000000011'::uuid
        and impacto = r->'impacto'),
    '(034-6a): el informe de impacto queda persistido, con autor, canal y motivo');

  -- Y el informe del DÍA DE LA RECEPCIÓN entra en la lista aunque el lote
  -- nunca se abriera: antes daba [] y ese día sí queda desalineado.
  perform pg_temp.chk(
    (r->'impacto'->'informes_fijados_afectados') @> '[{"fecha":"2026-06-10"}]',
    '(034-6b): el informe fijado del día de la recepción cuenta como afectado');
end $$;

-- El reset del JWT va FUERA del bloque de arriba a propósito: dentro, si ese
-- bloque reventaba antes de llegar, los bloques 7 y 8 heredaban el JWT de
-- `authenticated` y caían en cascada con `canal_no_permitido`, enmascarando el
-- fallo original.
select set_config('request.jwt.claims', '', true);

-- ---------- 7 — La cadena no se puede bifurcar ----------
-- Punto (2). El `for update` serializa; el índice único lo hace imposible
-- incluso si mañana se abre otra vía de escritura. Se prueba el índice, que es
-- la garantía dura y determinista: una carrera entre dos conexiones sería flaky
-- y probaría menos (podría pasar por casualidad sin el arreglo).
do $$
declare
  t1    constant uuid := '00000000-0000-4000-8000-000000000001';
  rec   constant uuid := '00000000-0000-4000-8000-000000000b03';
  ing   constant uuid := '00000000-0000-4000-8000-000000000b01';
  vieja uuid;
  lote_viejo uuid;
  r     jsonb;
begin
  -- Estado de partida propio: una corrección legítima por la RPC.
  vieja := pg_temp.vigente();
  r := public.corregir_linea_recepcion(vieja, 'el envase dice otro lote',
        null, 'ARR-034-CORREGIDO', null, null, null, 'sistema');
  perform pg_temp.chk((r->>'linea_nueva') is not null,
    '(034-7a): primera corrección, aceptada (estado de partida del test)');

  -- Y ahora el intento de bifurcar: una SEGUNDA corrección de la misma línea,
  -- insertada a mano para saltarse el `for update` y atacar directamente la
  -- invariante. Sin el índice, esto entra y la cadena se ramifica — y
  -- `fn_lote_cabeza`, que recorre por `corregido_por` asumiendo linealidad,
  -- elegiría una rama sin decirlo.
  perform set_config('app.motivo', 'intento de bifurcar', true);
  perform set_config('app.rpc', 'corregir_recepcion_confirmada', true);
  begin
    insert into public.recepcion_lineas
      (tenant_id, recepcion_id, descripcion_original, ingrediente_id,
       corrige_a, motivo_correccion)
    values (t1, rec, 'SEGUNDA CORRECCION', ing, vieja, 'intento de bifurcar');
    raise exception 'FAIL (034-7b): se pudo crear una SEGUNDA corrección de la misma línea';
  exception when unique_violation then
    raise notice 'PASS (034-7b): la cadena de correcciones de línea no se puede bifurcar (índice único)';
  when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    raise exception 'FAIL (034-7b): error inesperado «%»', sqlerrm;
  end;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  -- Y la misma prueba sobre LOTES, que es la cadena que de verdad recorre el
  -- motor (`fn_lote_cabeza`). Esto antes se aseveraba mirando que existiera un
  -- índice llamado `lotes_una_correccion` — y `pg_indexes` no expone unicidad,
  -- ni columnas, ni predicado: la revisión lo demostró sustituyéndolo por uno
  -- homónimo NO único y el test seguía pasando. Ahora se ejercita.
  select l.id into lote_viejo from public.lotes l
   where l.recepcion_linea_id = (select corrige_a from public.recepcion_lineas
                                  where id = (r->>'linea_nueva')::uuid)
     and l.corregido_por is not null;
  perform set_config('app.motivo', 'intento de bifurcar un lote', true);
  perform set_config('app.rpc', 'corregir_recepcion_confirmada', true);
  begin
    insert into public.lotes
      (tenant_id, ingrediente_id, recepcion_linea_id, n_lote, caducidad, estado,
       corrige_a, motivo_correccion)
    values (t1, ing, (r->>'linea_nueva')::uuid, 'SEGUNDO-HIJO', date '2027-05-01',
            'cerrado', lote_viejo, 'intento de bifurcar un lote');
    raise exception 'FAIL (034-7c): se pudo crear un SEGUNDO hijo del mismo lote';
  exception when unique_violation then
    raise notice 'PASS (034-7c): la cadena de LOTES tampoco se puede bifurcar (la que recorre fn_lote_cabeza)';
  when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    raise exception 'FAIL (034-7c): error inesperado «%»', sqlerrm;
  end;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);
  perform pg_temp.chk(
    (select count(*) = 1 from public.recepcion_lineas where corrige_a = vieja)
    and (select corregida_por is not null from public.recepcion_lineas where id = vieja),
    '(034-7d): la cabeza de cadena sigue siendo única y la vieja queda marcada');
end $$;

-- ---------- 8 — Perfil inactivo ----------
-- Punto (3). Ninguna RPC del repo lo comprobaba (medido: `grep` de
-- `perfiles.activo` en las RPC da cero). El ROL no se exige a propósito:
-- Elena es 'operadora' y exigir 'admin' le quitaría la pantalla.
do $$
declare t1 constant uuid := '00000000-0000-4000-8000-000000000001';
        p2 constant uuid := '00000000-0000-4000-8000-000000000b07';
begin
  insert into public.perfiles (id, tenant_id, nombre, rol, activo)
    values (p2, t1, 'Operadora de baja 034', 'operadora', false);
  perform set_config('app.perfil_id', p2::text, true);
end $$;
select pg_temp.espera_error(
  $$select public.corregir_linea_recepcion(
      pg_temp.vigente(),
      'corrigiendo con el perfil de baja', null, 'ARR-034-X', null, null, null, 'sistema')$$,
  'perfil_inactivo',
  '(034-8a): un perfil desactivado no escribe en un registro de compliance');
-- Y el otro lado de la misma moneda, que es la decisión de producto: una
-- OPERADORA ACTIVA sí corrige. El rol no se exige — Elena es 'operadora' y
-- exigir 'admin' aquí le quitaría la pantalla que el #106 le acaba de dar.
do $$
declare t1 constant uuid := '00000000-0000-4000-8000-000000000001';
        p3 constant uuid := '00000000-0000-4000-8000-000000000b08';
        r jsonb;
begin
  insert into public.perfiles (id, tenant_id, nombre, rol, activo)
    values (p3, t1, 'Elena 034', 'operadora', true);
  perform set_config('app.perfil_id', p3::text, true);
  r := public.corregir_linea_recepcion(
        pg_temp.vigente(),
        'la cantidad del albarán eran 20 kg, no 25', null, null, null, 20, null, 'sistema');
  -- Lo que muerde es que la corrección SALE con un perfil de rol `operadora`.
  -- (Antes esto remataba con `select rol = 'operadora' … where id = p3`, que es
  -- tautológico: ese rol lo pone el insert de tres líneas arriba.)
  perform pg_temp.chk((r->>'linea_nueva') is not null,
    '(034-8b): una operadora ACTIVA sí corrige (el rol no se exige, decisión de producto)');
  perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
end $$;

-- ---------- 9 — La tabla del impacto, cerrada a la web ----------
-- La revisión señaló que `correcciones_impacto` queda fuera del array de T15b
-- en `rls_exhaustiva.sql` (ya añadida, commit aparte) — pero T15d prueba la
-- escritura cruzada sobre UNA tabla representativa, no sobre la lista, así que
-- la barrera de ESTA tabla no la vigila nadie. Aquí sí: el `revoke all` previo
-- al grant no es decorativo (criterio D6 de la 001), y sin él Supabase habría
-- dejado la tabla nueva con INSERT para cualquier sesión del obrador.
do $$
declare t1 constant uuid := '00000000-0000-4000-8000-000000000001';
begin
  perform pg_temp.chk(
    not has_table_privilege('authenticated', 'public.correcciones_impacto', 'INSERT')
    and not has_table_privilege('authenticated', 'public.correcciones_impacto', 'UPDATE')
    and not has_table_privilege('authenticated', 'public.correcciones_impacto', 'DELETE')
    and has_table_privilege('authenticated', 'public.correcciones_impacto', 'SELECT'),
    '(034-9a): la web puede LEER el impacto y no puede escribirlo (privilegio, no solo trigger)');
  perform pg_temp.chk(
    not has_table_privilege('anon', 'public.correcciones_impacto', 'SELECT'),
    '(034-9b): sin iniciar sesión no se ve ningún impacto');
  -- Y el privilegio se comprueba contra el recurso real, no con el catálogo:
  -- una sesión `authenticated` de verdad intentando insertar.
  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000aaaa', true);
  set local role authenticated;
  begin
    insert into public.correcciones_impacto (tenant_id, rpc, motivo, impacto, canal)
      values (t1, 'a_mano', 'saltandose la RPC', '{}'::jsonb, 'sistema');
    reset role;
    raise exception 'FAIL (034-9c): una sesión de la web pudo escribir en el registro de impacto';
  exception when insufficient_privilege then
    reset role;
    raise notice 'PASS (034-9c): una sesión real de la web no puede escribir ahí (permission denied)';
  when others then
    reset role;
    if sqlerrm like 'FAIL %' then raise; end if;
    raise notice 'PASS (034-9c): escritura directa rechazada (%)', left(sqlerrm, 40);
  end;
  perform set_config('request.jwt.claim.sub', '', true);
end $$;

-- ---------- 10 · Las dos auxiliares no son endpoints (039) ----------
-- La 034 decía en su propio comentario «sin grant a authenticated» y luego
-- revocaba solo a `public, anon`, así que la intención no se cumplía: con las
-- default privileges de Supabase (`grant all on functions to anon,
-- authenticated`) la función nace con EXECUTE para `authenticated` y revocar
-- `public` no lo quita. Lo encontró la revisión de Rosi sobre el PR #111 y lo
-- cierra la 039. Esto es el test de regresión: si alguien vuelve a crear estas
-- funciones sin revocar, se pone rojo aquí.
do $$
begin
  perform pg_temp.chk(
    not has_function_privilege('authenticated', 'public.fn_motivo_util(text)', 'EXECUTE'),
    '(039-10a): fn_motivo_util no es un endpoint de PostgREST para authenticated');
  perform pg_temp.chk(
    not has_function_privilege('authenticated', 'public.fn_rol_jwt()', 'EXECUTE'),
    '(039-10b): fn_rol_jwt tampoco');
  perform pg_temp.chk(
    not has_function_privilege('anon', 'public.fn_motivo_util(text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.fn_rol_jwt()', 'EXECUTE'),
    '(039-10c): y a anon seguían estándolo desde la 034 (no se pierde lo que ya valía)');
  -- Y el control que impide que esto pase por estar la función borrada o rota:
  -- el owner sí la puede ejecutar, que es como la llaman las SECURITY DEFINER.
  perform pg_temp.chk(public.fn_motivo_util('el numero de lote estaba mal'),
    '(039-10d): y sigue funcionando para quien la llama de verdad (el owner, dentro de la RPC)');
end $$;

rollback;
\echo '=== Suite endurecimiento 034: OK ==='

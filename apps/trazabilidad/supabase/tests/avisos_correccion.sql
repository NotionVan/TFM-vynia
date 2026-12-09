-- ============================================================
-- Suite de los AVISOS DE CORRECCIÓN — migración 038
-- (20261017180000_avisos_correccion.sql).
--
-- Lo que prueba: que corregir un registro confirmado deja encolado un aviso
-- legible (quién, qué, motivo, antes → después) en la MISMA transacción, que el
-- contenido de ese aviso es inmutable, que solo `service_role` lo mueve, y que
-- la marca de entrega no se puede poner dos veces (que es lo que evitaría un
-- aviso duplicado si la Edge Function reintenta).
--
-- Lo que NO prueba, y hay que decirlo: aquí no sale ni un byte a Telegram. El
-- envío lo hace `supabase/functions/avisar-correccion/`, que no se puede
-- ejercitar desde SQL. Lo que esta suite garantiza es el lado de la BD: que lo
-- que se le dará a esa función es correcto y completo.
--
-- Medido contra su ausencia: la suite se corrió contra la misma BD con la 038 y
-- sin ella. Resultado en el informe del PR.
--
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite avisos de corrección (038) ==='

begin;

select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000012', true);  -- Elena
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- Todas las líneas del aviso, pegadas, para buscar dentro sin pelearse con el array.
-- Comprueba que una llamada revienta con el código tipado esperado. Copiado de
-- `endurecer_corregir_linea.sql`: `pg_temp` muere con la sesión, así que cada
-- fichero de la suite define los suyos (se ejecutan en psql distintos).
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

create or replace function pg_temp.texto(p_id uuid) returns text language sql as $$
  select array_to_string(lineas, ' | ') from public.avisos_correccion where id = p_id
$$;

-- 041 (B1): `corregir_cabecera_recepcion` ya no deja mover la fecha de un albarán
-- a DESPUÉS de la apertura de uno de sus lotes (aquí HA-038, abierto el 14-oct)
-- ni a una fecha futura. Los cambios de fecha de esta suite son solo «una
-- corrección cualquiera» para generar avisos, así que bajan de uno en uno por
-- debajo del 14-oct en vez de subir.
-- ---------- Fixture: un albarán confirmado de verdad ----------
do $$
declare t1 constant uuid := '00000000-0000-4000-8000-000000000001';
begin
  insert into public.ingredientes (id, tenant_id, nombre) values
    ('00000000-0000-4000-8000-000000000e10', t1, 'Harina de arroz 038'),
    ('00000000-0000-4000-8000-000000000e14', t1, 'Harina de mijo 038');
  insert into public.proveedores (id, tenant_id, nombre) values
    ('00000000-0000-4000-8000-000000000e11', t1, 'Molino del Sur 038'),
    ('00000000-0000-4000-8000-000000000e15', t1, 'Molino del Norte 038');
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg, temperatura_estado)
    values ('00000000-0000-4000-8000-000000000e12', t1, '00000000-0000-4000-8000-000000000e11',
            date '2026-10-12', true, 'pendiente');
  insert into public.recepcion_lineas (id, tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, n_lote, caducidad, cantidad, unidad)
    values ('00000000-0000-4000-8000-000000000e13', t1, '00000000-0000-4000-8000-000000000e12',
            'HARINA ARROZ 25KG', '00000000-0000-4000-8000-000000000e10', 'HA-038', date '2027-03-12', 25, 'kg');
  perform public.confirmar_recepcion('00000000-0000-4000-8000-000000000e12', 'sistema');
end $$;

select pg_temp.chk((select count(*) from public.avisos_correccion) = 0,
  '(038-0): confirmar un albarán NO genera aviso (solo las correcciones)');

-- ---------- 1 · Corregir una LÍNEA deja su aviso, completo ----------
do $$
declare a record;
begin
  perform public.corregir_linea_recepcion(
    '00000000-0000-4000-8000-000000000e13',
    'la caducidad estaba mal teclada, era 2026 no 2027',
    null, null, date '2026-03-12', null, null, 'sistema');
  -- Se elige por su clave y NO por `creado_en desc`: `now()` es constante
  -- dentro de una transacción, así que todos los avisos de esta suite empatan
  -- en la hora. (Lo destapó este test y por eso la 038 ordena por `creado_en, id`.)
  select * into a from public.avisos_correccion where rpc = 'corregir_linea_recepcion';

  perform pg_temp.chk((select count(*) from public.avisos_correccion) = 1,
    '(038-1a): una corrección de línea deja EXACTAMENTE un aviso');
  perform pg_temp.chk(a.enviado_en is null and a.intentos = 0 and a.ultimo_error is null,
    '(038-1b): nace pendiente de entregar (la BD no envía nada)');
  perform pg_temp.chk(a.rpc = 'corregir_linea_recepcion' and a.entidad = 'línea de albarán'
                      and a.entidad_id = '00000000-0000-4000-8000-000000000e13'
                      and a.canal = 'sistema' and a.tenant_id = '00000000-0000-4000-8000-000000000001',
    '(038-1c): queda clasificado (rpc, entidad, id, canal y obrador)');
  perform pg_temp.chk(a.autor_nombre = 'Elena'
                      and a.autor_perfil_id = '00000000-0000-4000-8000-000000000012',
    '(038-1d): el aviso dice QUIÉN con su nombre, no con un uuid');
  perform pg_temp.chk(a.referencia like '%Molino del Sur 038%'
                      and a.referencia like '%12-10-2026%'
                      and a.referencia like '%Harina de arroz 038%',
    '(038-1e): el DÓNDE es legible: proveedor, fecha del albarán y producto');
  perform pg_temp.chk(pg_temp.texto(a.id) like '%Motivo: la caducidad estaba mal teclada, era 2026 no 2027%',
    '(038-1f): el aviso lleva el motivo que escribió la persona, literal');
  -- El dato que pidió Javi: valor viejo y valor nuevo, y en formato de persona.
  perform pg_temp.chk(pg_temp.texto(a.id) like '%Caducidad: 12-03-2027 → 12-03-2026%',
    '(038-1g): y el antes → después de lo que cambió, en DD-MM-YYYY');
  perform pg_temp.chk(pg_temp.texto(a.id) not like '%2027-03-12%',
    '(038-1h): ninguna fecha sale en ISO (nadie lee un albarán en ISO)');
  perform pg_temp.chk(a.titulo like 'Corrección en Trazabilidad — %',
    '(038-1i): el título dice de qué obrador es (hay más de uno)');
  -- Lo que NO cambió no se cuenta: un aviso con cinco campos iguales sería ruido.
  perform pg_temp.chk(pg_temp.texto(a.id) not like '%Cantidad:%'
                      and pg_temp.texto(a.id) not like '%Ingrediente:%',
    '(038-1j): los campos que no cambiaron no aparecen');
end $$;

-- ---------- 2 · Una corrección que FALLA no deja aviso ----------
-- El outbox es transaccional: si la corrección se cae, el aviso se cae con
-- ella. Sin esto se avisaría de algo que no pasó.
do $$
declare antes integer;
begin
  antes := (select count(*) from public.avisos_correccion);
  begin
    perform public.corregir_linea_recepcion(
      (select id from public.recepcion_lineas
        where recepcion_id = '00000000-0000-4000-8000-000000000e12' and corregida_por is null),
      'esta no cambia nada', null, null, null, null, null, 'sistema');
  exception when others then null;
  end;
  perform pg_temp.chk((select count(*) from public.avisos_correccion) = antes,
    '(038-2a): una corrección rechazada (correccion_sin_cambios) no deja aviso');
end $$;

-- ---------- 3 · Corregir la CABECERA ----------
do $$
declare a record;
begin
  perform public.corregir_cabecera_recepcion(
    '00000000-0000-4000-8000-000000000e12', 'el albarán era del otro molino',
    '00000000-0000-4000-8000-000000000e15', date '2026-10-13', null, null, 'sistema');
  select * into a from public.avisos_correccion
   where rpc = 'corregir_cabecera_recepcion' and motivo = 'el albarán era del otro molino';
  perform pg_temp.chk(a.rpc = 'corregir_cabecera_recepcion' and a.entidad = 'cabecera de albarán',
    '(038-3a): corregir la cabecera también avisa');
  perform pg_temp.chk(pg_temp.texto(a.id) like '%Proveedor: Molino del Sur 038 → Molino del Norte 038%',
    '(038-3b): el proveedor sale por su nombre, no por su uuid');
  perform pg_temp.chk(pg_temp.texto(a.id) like '%Fecha del albarán: 12-10-2026 → 13-10-2026%',
    '(038-3c): y la fecha, con su antes → después');
end $$;

-- Una corrección de cabecera SIN cambios es legal (esa RPC no la rechaza):
-- se avisa igual, diciendo que no cambió nada. Un silencio ahí sería peor.
do $$
declare a record;
begin
  perform public.corregir_cabecera_recepcion(
    '00000000-0000-4000-8000-000000000e12', 'reviso y no toco nada',
    null, null, null, null, 'sistema');
  select * into a from public.avisos_correccion where motivo = 'reviso y no toco nada';
  perform pg_temp.chk(pg_temp.texto(a.id) like '%Cambios: ninguno%',
    '(038-3d): una corrección de cabecera sin cambios avisa diciendo que no cambió nada');
end $$;

-- ---------- 4 · Corregir las FECHAS de un lote ----------
do $$
declare a record; l uuid;
begin
  select id into l from public.lotes
   where recepcion_linea_id = (select id from public.recepcion_lineas
                                where recepcion_id = '00000000-0000-4000-8000-000000000e12'
                                  and corregida_por is null)
     and corregido_por is null;
  perform public.corregir_fechas_lote(l, date '2026-10-14', null, 'lo abrí el miércoles, no hoy', 'sistema');
  select * into a from public.avisos_correccion where rpc = 'corregir_fechas_lote';
  perform pg_temp.chk(a.rpc = 'corregir_fechas_lote' and a.entidad = 'fechas de lote' and a.entidad_id = l,
    '(038-4a): corregir las fechas de un lote también avisa');
  perform pg_temp.chk(a.referencia like '%Harina de arroz 038%',
    '(038-4b): el DÓNDE nombra el lote y su ingrediente');
  perform pg_temp.chk(pg_temp.texto(a.id) like '%Fecha de apertura: (vacío) → 14-10-2026%',
    '(038-4c): un valor que antes no existía se cuenta como (vacío), no como NULL');
  perform pg_temp.chk(pg_temp.texto(a.id) like '%Estado del lote: cerrado → abierto%',
    '(038-4d): y el cambio de estado que eso implica');
end $$;

-- ---------- 5 · El contenido del aviso es inmutable ----------
do $$
declare a uuid;
begin
  select id into a from public.avisos_correccion limit 1;
  begin
    update public.avisos_correccion set motivo = 'otro motivo' where id = a;
    raise exception 'FAIL (038-5a): se pudo reescribir el motivo de un aviso';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    perform pg_temp.chk(sqlerrm like '%inmutable%', '(038-5a): el motivo de un aviso no se reescribe');
  end;
  begin
    update public.avisos_correccion set lineas = array['otra cosa'] where id = a;
    raise exception 'FAIL (038-5b): se pudo reescribir el texto de un aviso';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    perform pg_temp.chk(sqlerrm like '%inmutable%', '(038-5b): el texto de un aviso no se reescribe');
  end;
  begin
    delete from public.avisos_correccion where id = a;
    raise exception 'FAIL (038-5c): se pudo borrar un aviso';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    perform pg_temp.chk(sqlerrm like '%DELETE prohibido%', '(038-5c): un aviso no se borra nunca');
  end;
  -- Y marcar la entrega A MANO, sin pasar por la RPC, tampoco.
  begin
    update public.avisos_correccion set enviado_en = now() where id = a;
    raise exception 'FAIL (038-5d): se pudo marcar la entrega sin pasar por la RPC';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    perform pg_temp.chk(sqlerrm like '%srv_marcar_aviso_correccion%',
      '(038-5d): la entrega solo se marca desde su RPC de servicio');
  end;
end $$;

-- ---------- 6 · Marcar la entrega: una vez y solo una ----------
do $$
declare a uuid; ok boolean; t1 constant uuid := '00000000-0000-4000-8000-000000000001';
begin
  select id into a from public.avisos_correccion where enviado_en is null order by creado_en, id limit 1;
  ok := public.srv_marcar_aviso_correccion(a, t1, true, null);
  perform pg_temp.chk(ok and (select enviado_en is not null and intentos = 1
                                from public.avisos_correccion where id = a),
    '(038-6a): marcar la entrega la marca y cuenta el intento');
  -- La red contra el aviso duplicado: si la Edge Function reintenta, el
  -- segundo marcado no pasa y ella lo sabe por el `false`.
  ok := public.srv_marcar_aviso_correccion(a, t1, true, null);
  perform pg_temp.chk(not ok, '(038-6b): marcarlo dos veces devuelve false (no hay doble entrega)');
  perform pg_temp.chk((select intentos from public.avisos_correccion where id = a) = 1,
    '(038-6c): y no vuelve a contar el intento');
end $$;

-- Un fallo de entrega se cuenta y se guarda, sin marcar como enviado: es lo
-- que deja el aviso pendiente para el siguiente barrido.
do $$
declare a uuid; ok boolean; t1 constant uuid := '00000000-0000-4000-8000-000000000001';
begin
  select id into a from public.avisos_correccion where enviado_en is null order by creado_en, id limit 1;
  ok := public.srv_marcar_aviso_correccion(a, t1, false, 'el panel devolvió 502');
  perform pg_temp.chk(ok and (select enviado_en is null and intentos = 1
                                and ultimo_error = 'el panel devolvió 502'
                                from public.avisos_correccion where id = a),
    '(038-6d): un fallo de entrega se guarda y el aviso sigue PENDIENTE');
  ok := public.srv_marcar_aviso_correccion(a, '00000000-0000-4000-8000-0000000000ff', true, null);
  perform pg_temp.chk(not ok and (select enviado_en is null from public.avisos_correccion where id = a),
    '(038-6e): con el obrador equivocado no marca nada (D22)');
end $$;

-- ---------- 7 · La cola que lee la Edge Function ----------
-- ⚠ Desde la revisión de Rosi esta RPC **RESERVA**, no solo lee: devuelve un
-- objeto (`{avisos, insistentes, en_vuelo, avisar_desde_intentos}`) y escribe
-- `reclamado_en`. Las claves son las de ahora, no las de la primera versión:
-- el `tope_intentos` y los `abandonados` que decía esta cabecera se cambiaron
-- por backoff en el commit siguiente, y la cabecera se quedó describiendo un
-- contrato que ya no existía.
-- Por eso el primer bloque de abajo mide la primera llamada y el segundo
-- comprueba que la segunda ya no vuelve a traer lo mismo.
do $$
declare r jsonb; t1 constant uuid := '00000000-0000-4000-8000-000000000001'; disponibles int;
begin
  -- ⚠ El conteo va ANTES de la llamada, y no es un detalle de estilo: la RPC
  -- RESERVA lo que devuelve, así que medir después mide el efecto de haber
  -- medido. (La primera versión contaba después y fallaba aquí: lo cazó
  -- ejecutarlo, no releerlo.) Y se cuentan los pendientes DISPONIBLES, no
  -- todos: desde el backoff, uno que acaba de fallar espera su turno.
  select count(*) into disponibles
    from public.avisos_correccion
   where tenant_id = t1 and enviado_en is null
     and (reclamado_en is null
          or reclamado_en < now() - least(greatest(interval '2 minutes',
                                                   interval '2 minutes' * intentos),
                                          interval '1 hour'));
  r := public.srv_avisos_correccion_pendientes(t1, 50);
  perform pg_temp.chk(jsonb_array_length(r->'avisos') = disponibles,
    '(038-7a): la cola trae exactamente los pendientes DISPONIBLES (el backoff retiene el resto)');
  perform pg_temp.chk((r->'avisos'->0->>'titulo') is not null
      and jsonb_typeof(r->'avisos'->0->'lineas') = 'array',
    '(038-7b): y trae ya compuesto lo que hay que enviar (título + líneas)');
  perform pg_temp.chk((r->>'insistentes') = '0' and (r->>'avisar_desde_intentos') = '5',
    '(038-7b2): y dice cuántos insisten en fallar y desde qué número de intentos se cuentan');
  perform pg_temp.chk(
    public.srv_avisos_correccion_pendientes('00000000-0000-4000-8000-0000000000ff', 50)->'avisos' = '[]'::jsonb,
    '(038-7d): la cola de otro obrador sale vacía');
end $$;

-- ---------- 7bis · La RESERVA: dos barridos no mandan el mismo aviso ----------
-- El hallazgo de la revisión: `srv_avisos_correccion_pendientes` era `stable` y
-- solo LEÍA, así que dos barridos simultáneos (dos pestañas, o dos correcciones
-- seguidas) se llevaban la MISMA lista y a Javi le sonaba el móvil dos veces por
-- la misma corrección. El duplicado solo se cazaba en `srv_marcar_*`, o sea
-- DESPUÉS de haberlo enviado.
do $$
declare t1 constant uuid := '00000000-0000-4000-8000-000000000001'; n1 int; n2 int;
begin
  -- Hace falta un aviso FRESCO: el bloque 7 ya reservó los que había, que es
  -- precisamente lo que esto viene a comprobar. Así que primero se corrige otra
  -- vez la cabecera (el camino legal de siempre) y se mide sobre eso.
  perform public.corregir_cabecera_recepcion(
    '00000000-0000-4000-8000-000000000e12', 'una correccion mas para medir la reserva',
    null, date '2026-10-14', null, null, 'sistema');

  -- Nota: en una sola sesión esto no prueba el `skip locked` (una transacción se
  -- ve a sí misma); lo que prueba es que la reserva QUEDA ESCRITA, que es lo que
  -- hace que el segundo barrido —en otra transacción— no la coja.
  -- ⚠ La primera versión de este comentario decía que «el cruce real entre dos
  -- sesiones lo cubre orden_bloqueo_concurrencia.sh» y era FALSO: esa suite no
  -- tocaba esta RPC (`grep srv_avisos_correccion_pendientes supabase/tests/*.sh`
  -- → 0). Lo cazó la revisión de `calidad-seguridad`. Ahora sí lo cubre, y el
  -- test tiene nombre: **(035-8a/8b)**, dos barridos simultáneos de verdad.
  n1 := jsonb_array_length(public.srv_avisos_correccion_pendientes(t1, 50)->'avisos');
  n2 := jsonb_array_length(public.srv_avisos_correccion_pendientes(t1, 50)->'avisos');
  perform pg_temp.chk(n1 = 1, '(038-7e): el primer barrido se lleva el aviso nuevo');
  perform pg_temp.chk(n2 = 0, '(038-7f): el segundo barrido inmediato NO repite ninguno (los reservó el primero)');
  perform pg_temp.chk(
    (select count(*) from public.avisos_correccion
      where tenant_id = t1 and enviado_en is null and reclamado_en is null) = 0,
    '(038-7g): la reserva queda ESCRITA en reclamado_en, no solo en un lock que muere con la transacción');
end $$;

-- ---------- 7ter · El BACKOFF: un fallo no entierra el aviso, lo retrasa ----------
-- ⚠ Este bloque se reescribió tras la revisión de `calidad-seguridad`, que
-- tumbó la primera versión del arreglo: tenía un tope duro (`intentos < 5`) y
-- eso **cambiaba un fallo recuperable por uno que no lo era**. Un 4xx sistémico
-- (token del panel rotado, o el panel cambiando el contrato del cuerpo) quema
-- un intento de los 20 avisos de la tanda en UNA pasada, así que cinco
-- correcciones enterraban la cola entera — y de ahí no salía, porque el DELETE
-- está prohibido y ninguna RPC baja el contador.
-- Ahora el freno es una espera que crece (2 min x intentos, techo 1 h) y nada
-- se abandona nunca.
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  a  uuid; r jsonb;
begin
  -- Aviso FRESCO otra vez, y por el camino legal: los bloques anteriores ya han
  -- marcado y reintentado algunos, así que coger «el más viejo pendiente»
  -- heredaría su contador de intentos y este bloque mediría otra cosa. (La
  -- primera versión de esto lo hacía y fallaba en `intentos = 1`: lo cazó
  -- comparar el número de asserts contra el de `main`, no una relectura.)
  perform public.corregir_cabecera_recepcion(
    '00000000-0000-4000-8000-000000000e12', 'correccion para medir el backoff',
    null, date '2026-10-13', null, null, 'sistema');
  select id into a from public.avisos_correccion
   where tenant_id = t1 and motivo = 'correccion para medir el backoff';

  -- Fallo del canal: el aviso NO se da por enviado, cuenta el intento, y
  -- `reclamado_en` se queda puesto — es la marca de «cuándo se intentó», que es
  -- de donde sale el backoff.
  perform public.srv_marcar_aviso_correccion(a, t1, false, 'HTTP 502');
  perform pg_temp.chk(
    (select enviado_en is null and intentos = 1 and reclamado_en is not null
       from public.avisos_correccion where id = a),
    '(038-7h): un fallo cuenta el intento, NO marca el aviso como enviado y deja la marca del intento');

  -- Y por eso no sale en el barrido inmediato: está esperando su backoff.
  perform pg_temp.chk(
    not exists (select 1 from jsonb_array_elements(
              public.srv_avisos_correccion_pendientes(t1, 50)->'avisos') x
             where (x->>'id')::uuid = a),
    '(038-7i): el reintento espera su turno en vez de martillear el canal');

  -- Pasado el backoff (se simula envejeciendo la marca), VUELVE. Esto es lo que
  -- el tope duro hacía imposible.
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.rpc', 'reclamar_aviso_correccion', true);
  update public.avisos_correccion set reclamado_en = now() - interval '10 minutes' where id = a;
  perform set_config('app.rpc', '', true);
  perform pg_temp.chk(
    exists (select 1 from jsonb_array_elements(
              public.srv_avisos_correccion_pendientes(t1, 50)->'avisos') x
             where (x->>'id')::uuid = a),
    '(038-7j): pasado el backoff el aviso vuelve a la cola');

  -- Aunque lleve MUCHOS intentos. Nada se abandona: lo que hay es ruido en
  -- Sentry, no un entierro.
  for i in 1..9 loop
    perform public.srv_marcar_aviso_correccion(a, t1, false, 'HTTP 400');
  end loop;
  perform set_config('app.rpc', 'reclamar_aviso_correccion', true);
  update public.avisos_correccion set reclamado_en = now() - interval '2 hours' where id = a;
  perform set_config('app.rpc', '', true);
  r := public.srv_avisos_correccion_pendientes(t1, 50);
  perform pg_temp.chk(
    exists (select 1 from jsonb_array_elements(r->'avisos') x where (x->>'id')::uuid = a),
    '(038-7k): con 10 intentos fallidos SIGUE volviendo — el aviso no se entierra nunca');
  perform pg_temp.chk((r->>'insistentes')::int >= 1,
    '(038-7l): y se cuenta como insistente, para que su insistencia se vea en Sentry');
  perform pg_temp.chk(
    (select enviado_en is null and ultimo_error is not null from public.avisos_correccion where id = a),
    '(038-7m): sigue en la tabla, sin enviar y con su último error: nada se da por entregado');
end $$;

-- ---------- 7quater · `en_vuelo`: la cola «vacía» que en realidad tiene dueño ----------
-- El segundo hallazgo de la revisión: tras reservar, un barrido que no marca
-- nada (porque muere, o porque el canal se cayó en el primero) dejaba a los
-- demás respondiendo `estado: 'nada_pendiente'` con avisos sin entregar en la
-- tabla y sin que nada lo desmintiera. Ahora la RPC dice cuántos tiene otro.
do $$
declare t1 constant uuid := '00000000-0000-4000-8000-000000000001'; r jsonb;
begin
  perform public.corregir_cabecera_recepcion(
    '00000000-0000-4000-8000-000000000e12', 'correccion para medir los avisos en vuelo',
    null, date '2026-10-12', null, null, 'sistema');
  -- Primer barrido: se los lleva (los reserva).
  perform public.srv_avisos_correccion_pendientes(t1, 50);
  -- Segundo barrido: no hay candidatos, pero NO está todo entregado.
  r := public.srv_avisos_correccion_pendientes(t1, 50);
  perform pg_temp.chk(jsonb_array_length(r->'avisos') = 0,
    '(038-7n): el segundo barrido no se lleva nada (lo tiene el primero)');
  perform pg_temp.chk((r->>'en_vuelo')::int > 0,
    '(038-7o): pero dice cuántos están en vuelo, así que «vacío» no se confunde con «nada pendiente»');
end $$;

-- `en_vuelo` cuenta los de OTRO barrido, nunca los que esta llamada acaba de
-- reservar. El conteo corre DESPUÉS del `update` que reserva, así que sin
-- excluirlos un barrido normal se contaba a sí mismo y la Edge Function
-- registraba «pendientes: 5, en_vuelo: 6»: un número que manda a buscar un
-- barrido ajeno que no existe. Se mide contra la tabla y no contra una cifra
-- fija, porque a esta altura del fichero ya hay avisos reservados por los
-- bloques anteriores — y precisamente ésos SÍ cuentan.
do $$
declare t1 constant uuid := '00000000-0000-4000-8000-000000000001'; r jsonb; reservados_total int;
begin
  perform public.corregir_cabecera_recepcion(
    '00000000-0000-4000-8000-000000000e12', 'correccion para medir de quien son los en_vuelo',
    null, date '2026-10-11', null, null, 'sistema');
  r := public.srv_avisos_correccion_pendientes(t1, 50);
  select count(*) into reservados_total
    from public.avisos_correccion
   where tenant_id = t1 and enviado_en is null and reclamado_en is not null;
  perform pg_temp.chk(jsonb_array_length(r->'avisos') >= 1,
    '(038-7p-fix): el barrido tenía que traer al menos el aviso recién encolado');
  perform pg_temp.chk((r->>'en_vuelo')::int = reservados_total - jsonb_array_length(r->'avisos'),
    '(038-7p): `en_vuelo` descuenta los que ESTA llamada acaba de reservar (van en `avisos`)');
end $$;

-- ---------- 8 · Permisos: `authenticated` no fabrica ni mueve avisos ----------
-- Criterio D6 de la 034: quien fije `app.rpc` a mano debe fallar por PERMISOS,
-- no solo por trigger.
do $$
declare t1 constant uuid := '00000000-0000-4000-8000-000000000001';
begin
  perform pg_temp.chk(
    not has_table_privilege('authenticated', 'public.avisos_correccion', 'INSERT')
    and not has_table_privilege('authenticated', 'public.avisos_correccion', 'UPDATE')
    and not has_table_privilege('authenticated', 'public.avisos_correccion', 'DELETE')
    and has_table_privilege('authenticated', 'public.avisos_correccion', 'SELECT'),
    '(038-8a): authenticated lee la tabla y no la escribe');
  perform pg_temp.chk(
    not has_function_privilege('authenticated',
      'public.fn_encolar_aviso_correccion(text,text,uuid,text,text,jsonb,uuid,public.canal_captura)', 'EXECUTE')
    and not has_function_privilege('authenticated',
      'public.srv_avisos_correccion_pendientes(uuid,integer,integer)', 'EXECUTE')
    and not has_function_privilege('authenticated',
      'public.srv_marcar_aviso_correccion(uuid,uuid,boolean,text)', 'EXECUTE'),
    '(038-8b): ni encola, ni lee la cola, ni marca entregas (ningún endpoint de más en PostgREST)');
  perform pg_temp.chk(
    has_function_privilege('service_role',
      'public.srv_avisos_correccion_pendientes(uuid,integer,integer)', 'EXECUTE')
    and has_function_privilege('service_role',
      'public.srv_marcar_aviso_correccion(uuid,uuid,boolean,text)', 'EXECUTE'),
    '(038-8c): service_role sí (es quien vacía la cola)');
end $$;

-- ---------- 9 · RLS y multi-tenant (restricción #1) ----------
do $$
declare pol integer;
begin
  perform pg_temp.chk(
    (select relrowsecurity from pg_class where oid = 'public.avisos_correccion'::regclass),
    '(038-9a): la tabla nueva tiene RLS activado');
  select count(*) into pol from pg_policies
   where schemaname = 'public' and tablename = 'avisos_correccion'
     and qual like '%current_tenant_id%';
  perform pg_temp.chk(pol >= 1, '(038-9b): y su política aísla por obrador');
end $$;

-- ---------- 10 · Todo queda además en audit_log ----------
-- El aviso es una notificación, no el registro. El registro duro sigue siendo
-- `audit_log`, y esto comprueba que el aviso no lo sustituye ni lo estorba.
do $$
begin
  perform pg_temp.chk(
    (select count(*) from public.audit_log where tabla = 'avisos_correccion' and operacion = 'INSERT') =
    (select count(*) from public.avisos_correccion),
    '(038-10a): cada aviso tiene su fila de audit_log');
  perform pg_temp.chk(
    exists (select 1 from public.audit_log
             where tabla = 'avisos_correccion' and operacion = 'UPDATE' and canal = 'sistema'),
    '(038-10b): y marcar la entrega también queda auditado, como operación de sistema');
end $$;

-- ---------- 11 · El canal caído NO se lleva la corrección ----------
-- ⚠ Qué clase de test es esto, dicho antes de que alguien lo cuente mal: es un
-- INVARIANTE (restricción #2), no una regresión. Simula el corte del canal
-- llamando a `srv_marcar_aviso_correccion(..., false, ...)` en la misma
-- transacción, sin tocar la Edge Function, así que **nada de este diff puede
-- ponerlo rojo** — lo haría un cambio futuro que metiera el envío dentro de la
-- transacción de la corrección, que es exactamente lo que vigila. Lo señaló la
-- revisión de `calidad-seguridad`, con razón.
--
-- El test que pedía la revisión de Rosi, y el requisito de fondo de todo este
-- diseño: la corrección de compliance ya está escrita cuando el aviso se
-- intenta enviar, así que un Telegram caído puede costar un aviso tarde, pero
-- NUNCA una corrección perdida. Aquí se simula el fallo del canal (lo que hace
-- la Edge Function cuando el panel devuelve 502) y se comprueba que la
-- corrección, su histórico y su rastro siguen intactos.
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  lin_vieja uuid; lin_nueva uuid; av uuid;
begin
  -- La línea VIGENTE de la cadena, no la del fixture: los bloques anteriores ya
  -- la corrigieron, y corregir una línea ya corregida se rechaza con
  -- `linea_corregida` (es la regla de la 034, no un fallo del test).
  select id into lin_vieja from public.recepcion_lineas
   where recepcion_id = '00000000-0000-4000-8000-000000000e12' and corregida_por is null
     and anulada_en is null;

  -- Una corrección de línea de verdad, con su cadena y su informe de impacto.
  perform public.corregir_linea_recepcion(
    lin_vieja, 'el numero de lote venia mal en el albaran',
    null, 'HA-038-BIS', null, null, null, 'sistema');
  select id into lin_nueva from public.recepcion_lineas where corrige_a = lin_vieja;
  select id into av from public.avisos_correccion
   where motivo = 'el numero de lote venia mal en el albaran';

  -- El canal se cae en los dos sentidos posibles: 5xx (panel/Telegram) y red.
  perform public.srv_marcar_aviso_correccion(av, t1, false, 'HTTP 502: Telegram no acepto el mensaje');
  perform public.srv_marcar_aviso_correccion(av, t1, false, 'TimeoutError: el panel no respondio en 8 s');

  perform pg_temp.chk(lin_nueva is not null,
    '(038-11a): la corrección se escribió: existe la línea nueva de la cadena');
  perform pg_temp.chk(
    (select corregida_por is not null from public.recepcion_lineas where id = lin_vieja),
    '(038-11b): y la línea vieja quedó marcada como corregida (el histórico, intacto)');
  perform pg_temp.chk(
    (select n_lote = 'HA-038-BIS' from public.recepcion_lineas where id = lin_nueva),
    '(038-11c): con el valor nuevo, aunque el aviso no haya salido');
  perform pg_temp.chk(
    (select enviado_en is null and intentos = 2 and ultimo_error like 'TimeoutError%'
       from public.avisos_correccion where id = av),
    '(038-11d): el aviso sigue pendiente, con su cuenta de intentos y el último error');
  perform pg_temp.chk(
    exists (select 1 from public.audit_log
             where tabla = 'recepcion_lineas' and rpc = 'corregir_recepcion_confirmada'
               and motivo = 'el numero de lote venia mal en el albaran'),
    '(038-11e): y el rastro duro de la corrección está en audit_log, que es el registro de verdad');
  -- Lo contrario también importa: que el fallo del canal no haya «deshecho»
  -- nada por el camino (no hay rollback parcial ni fila fantasma).
  perform pg_temp.chk(
    (select count(*) from public.recepcion_lineas
      where recepcion_id = '00000000-0000-4000-8000-000000000e12' and corregida_por is null) = 1,
    '(038-11f): queda exactamente UNA línea vigente: ni se duplicó ni se perdió');
end $$;

-- ---------- 11bis · La RESERVA dura más que el peor barrido ----------
-- Segunda revisión de Rosi: la reserva eran 2 min y el peor barrido 20 avisos ×
-- 8 s de timeout = 160 s, así que un barrido lento podía ver re-reservados «sus»
-- avisos y Javi recibir dos veces la misma corrección. Y midiendo la plataforma
-- era peor: plan free ⇒ 150 s de wall clock, o sea que ese barrido ni terminaba.
-- Ahora: reserva 5 min, tope 10 por barrido (techo 25) y presupuesto de 100 s en
-- la propia función. Esto prueba el eslabón de la BD; el del barrido está en
-- `logica.test.ts` («presupuesto: el barrido PARA…»).
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  a uuid;
  vuelve_a_3 boolean;
  vuelve_a_6 boolean;
begin
  perform public.corregir_cabecera_recepcion(
    '00000000-0000-4000-8000-000000000e12', 'correccion para medir la ventana de reserva',
    null, date '2026-10-10', null, null, 'sistema');
  select id into a from public.avisos_correccion
   where tenant_id = t1 and motivo = 'correccion para medir la ventana de reserva';

  -- Lo reserva un barrido (el que «va lento»).
  perform public.srv_avisos_correccion_pendientes(t1, 25);

  -- A los 3 minutos NO puede volver: con la reserva vieja de 2 min, sí volvía, y
  -- ahí estaba el duplicado. Se envejece la marca en vez de esperar.
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.rpc', 'reclamar_aviso_correccion', true);
  update public.avisos_correccion set reclamado_en = now() - interval '3 minutes' where id = a;
  perform set_config('app.rpc', '', true);
  vuelve_a_3 := exists (select 1 from jsonb_array_elements(
                  public.srv_avisos_correccion_pendientes(t1, 25)->'avisos') x
                 where (x->>'id')::uuid = a);
  perform pg_temp.chk(not vuelve_a_3,
    '(038-11g): a los 3 min el aviso SIGUE reservado (con la reserva vieja de 2 min ya se habría duplicado)');

  -- A los 6, sí: la reserva no es una cárcel, es una ventana.
  perform set_config('app.rpc', 'reclamar_aviso_correccion', true);
  update public.avisos_correccion set reclamado_en = now() - interval '6 minutes' where id = a;
  perform set_config('app.rpc', '', true);
  vuelve_a_6 := exists (select 1 from jsonb_array_elements(
                  public.srv_avisos_correccion_pendientes(t1, 25)->'avisos') x
                 where (x->>'id')::uuid = a);
  perform pg_temp.chk(vuelve_a_6,
    '(038-11h): pasados los 5 min de la reserva, vuelve a la cola (nada se queda encerrado)');
end $$;

-- El tope: el techo de la RPC acota lo que puede pedir un cliente, porque pedir
-- más avisos de los que caben en el barrido solo sirve para reservar los que no
-- se van a poder tocar. Se prueban los tres valores que deciden: el techo (25),
-- el suelo (1) y el valor por defecto (10).
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  perfil constant uuid := '00000000-0000-4000-8000-000000000011';
  n integer;
begin
  -- 30 avisos de mentira, encolados por el camino de siempre (la función que
  -- usan las tres RPC), que es más barato que 30 correcciones completas.
  perform set_config('app.canal', 'sistema', true);
  -- `app.rpc` tiene que ser uno de los que la tabla admite (`fn_insert_solo_rpc`
  -- del trigger: 'corregir_recepcion_confirmada,corregir_registro'), que es la
  -- misma puerta por la que entran los avisos de verdad. No se relaja el trigger
  -- para un test: lo que se prueba es el tope, no la puerta.
  perform set_config('app.rpc', 'corregir_recepcion_confirmada', true);
  for i in 1..30 loop
    perform public.fn_encolar_aviso_correccion(
      'corregir_cabecera_recepcion', 'cabecera de albarán',
      '00000000-0000-4000-8000-000000000e12', 'albarán de prueba del tope',
      'midiendo el tope ' || i, '[]'::jsonb, perfil, 'sistema');
  end loop;
  perform set_config('app.rpc', '', true);

  -- ⚠ Cada llamada RESERVA lo que se lleva, así que entre medición y medición hay
  -- que soltar las reservas o la siguiente mide la cola ya vaciada (es lo que
  -- hizo fallar la primera versión de este bloque, y está bien que fallara: es
  -- exactamente la propiedad que el bloque de arriba comprueba).
  -- El default primero, que es el que usa la Edge Function si algún día deja de
  -- pasar `p_limite`: tiene que ser 10, no 20.
  n := jsonb_array_length(public.srv_avisos_correccion_pendientes(t1)->'avisos');
  perform pg_temp.chk(n = 10,
    '(038-11i): sin límite explícito, el default son 10 avisos (lo que cabe en un barrido)');

  perform set_config('app.rpc', 'reclamar_aviso_correccion', true);
  update public.avisos_correccion set reclamado_en = null
   where tenant_id = t1 and enviado_en is null;
  perform set_config('app.rpc', '', true);
  n := jsonb_array_length(public.srv_avisos_correccion_pendientes(t1, 100)->'avisos');
  perform pg_temp.chk(n = 25,
    '(038-11j): pedir 100 devuelve como mucho 25 (el techo de la RPC, no lo que pida el cliente)');

  perform set_config('app.rpc', 'reclamar_aviso_correccion', true);
  update public.avisos_correccion set reclamado_en = null
   where tenant_id = t1 and enviado_en is null;
  perform set_config('app.rpc', '', true);
  n := jsonb_array_length(public.srv_avisos_correccion_pendientes(t1, 0)->'avisos');
  perform pg_temp.chk(n = 1,
    '(038-11k): pedir 0 devuelve 1, no «ninguno para siempre»');
end $$;

-- ---------- 12 · El VETO DE CANAL en las otras dos correcciones ----------
-- Segunda revisión de Rosi sobre este PR: `corregir_linea_recepcion` tenía el
-- veto de la 034 y estas dos no, así que desde la consola del navegador se podía
-- registrar una corrección como 'bot' o 'sistema'. El riesgo se MIDIÓ contra la
-- base de producción antes de escribir nada —`has_function_privilege`
-- ('authenticated','EXECUTE') → true en las TRES—, o sea que las tres son
-- endpoints `/rpc/` reales, no teoría. Y se reprodujo ejecutándolo sobre la 038
-- de `origin`: con un JWT `{"role":"authenticated"}`, `'bot'` entraba en la
-- cabecera y `'sistema'` en las fechas, y el aviso a Javi salía con ese canal.
--
-- El JWT se pone y se quita DENTRO de este bloque, y el reset va fuera del `do`
-- (misma precaución que `endurecer_corregir_linea.sql`: si el bloque reventara
-- antes de llegar al reset, los siguientes heredarían el JWT y caerían en
-- cascada con `canal_no_permitido`, enmascarando el fallo de verdad).
do $$
begin
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  perform pg_temp.chk(public.fn_rol_jwt() = 'authenticated',
    '(038-12a): fn_rol_jwt lee el rol del JWT de la petición (la 039 le revoca EXECUTE, pero dentro de una SECURITY DEFINER sigue viva)');
end $$;

-- La cabecera: ni 'bot' ni 'sistema'. Los dos, porque un cero probado contra un
-- único caso de control no es un cero (es la lección de la 034, donde la primera
-- versión vetaba 'sistema' y dejaba pasar 'bot', que era el agujero de verdad).
select pg_temp.espera_error(
  $$select public.corregir_cabecera_recepcion(
      '00000000-0000-4000-8000-000000000e12', 'colando el canal del bot',
      null, date '2026-10-20', null, null, 'bot')$$,
  'canal_no_permitido',
  '(038-12b): desde el navegador, la CABECERA no se puede corregir declarando canal «bot»');
select pg_temp.espera_error(
  $$select public.corregir_cabecera_recepcion(
      '00000000-0000-4000-8000-000000000e12', 'colando el canal del sistema',
      null, date '2026-10-21', null, null, 'sistema')$$,
  'canal_no_permitido',
  '(038-12c): ni declarando canal «sistema»');

-- Y las fechas de lote, igual. El lote es el que creó la corrección de línea del
-- bloque 4 (ya tiene fechas), así que esto no depende de un fixture nuevo.
select pg_temp.espera_error(
  $$select public.corregir_fechas_lote(
      (select id from public.lotes
        where tenant_id = '00000000-0000-4000-8000-000000000001'
          and corregido_por is null and recepcion_linea_id is not null
        order by creado_en desc limit 1),
      date '2026-10-22', null, 'colando el canal del bot', 'bot')$$,
  'canal_no_permitido',
  '(038-12d): desde el navegador, las FECHAS DE LOTE tampoco se corrigen como «bot»');
select pg_temp.espera_error(
  $$select public.corregir_fechas_lote(
      (select id from public.lotes
        where tenant_id = '00000000-0000-4000-8000-000000000001'
          and corregido_por is null and recepcion_linea_id is not null
        order by creado_en desc limit 1),
      date '2026-10-23', null, 'colando el canal del sistema', 'sistema')$$,
  'canal_no_permitido',
  '(038-12e): ni como «sistema»');

-- El veto va ANTES de tocar nada: ni se escribe la corrección, ni se encola el
-- aviso, ni queda rastro en audit_log con el canal falso. Si el veto estuviera
-- después del `set_config`, esto es lo que lo cazaría.
do $$
declare t1 constant uuid := '00000000-0000-4000-8000-000000000001';
begin
  perform pg_temp.chk(
    not exists (select 1 from public.avisos_correccion
                 where tenant_id = t1 and canal in ('bot','sistema')
                   and motivo like 'colando el canal%'),
    '(038-12f): el intento rechazado NO deja aviso encolado con el canal falso');
  perform pg_temp.chk(
    not exists (select 1 from public.audit_log
                 where motivo like 'colando el canal%'),
    '(038-12g): ni rastro en audit_log: el veto corta antes de escribir');
  -- Y lo contrario, que es lo que de verdad hay que no romper: con el MISMO JWT
  -- de navegador, 'web' sigue pasando. Si este test fallara, el veto habría
  -- dejado a Elena sin poder corregir, que es peor que el agujero.
  perform public.corregir_cabecera_recepcion(
    '00000000-0000-4000-8000-000000000e12', 'la fecha del albaran estaba mal teclada',
    null, date '2026-10-09', null, null, 'web');
  perform pg_temp.chk(
    (select fecha = date '2026-10-09' from public.recepciones
      where id = '00000000-0000-4000-8000-000000000e12'),
    '(038-12h): con el mismo JWT, el canal «web» sigue corrigiendo (la pantalla del #106 intacta)');
  perform pg_temp.chk(
    exists (select 1 from public.avisos_correccion
             where tenant_id = t1 and canal = 'web'
               and motivo = 'la fecha del albaran estaba mal teclada'),
    '(038-12i): y su aviso se encola con el canal de verdad');
end $$;

-- El reset FUERA del bloque, a propósito (ver arriba).
select set_config('request.jwt.claims', '', true);

-- Con el JWT ya quitado —o sea desde el bot o desde un cron, que no son
-- 'authenticated'— 'sistema' vuelve a ser legítimo. El veto es sobre QUIÉN
-- llama, no sobre el valor del enum: eso es lo que lo hace una lista blanca del
-- navegador y no una prohibición del canal.
do $$
begin
  perform public.corregir_fechas_lote(
    (select id from public.lotes
      where tenant_id = '00000000-0000-4000-8000-000000000001'
        and corregido_por is null and recepcion_linea_id is not null
      order by creado_en desc limit 1),
    public.fn_hoy_local(), null, 'correccion legitima del sistema', 'sistema');
  perform pg_temp.chk(
    exists (select 1 from public.avisos_correccion
             where canal = 'sistema' and motivo = 'correccion legitima del sistema'),
    '(038-12j): sin JWT de navegador (bot/cron), el canal «sistema» sigue valiendo');
end $$;

-- ---------- 13 · El veto es SOLO para `authenticated`: `service_role` con
-- canal «bot» PASA ----------
-- 3.ª revisión de Rosi (17-oct-2026), punto 3. Lo que había hasta aquí probaba
-- el agujero (12b-12e: desde el navegador no se puede firmar como bot) y el
-- caso legítimo con el JWT QUITADO (12j). Faltaba el caso que de verdad va a
-- ocurrir: el bot corrige a través de una Edge Function, que llama con la
-- service key, o sea con un JWT cuyo `role` es `service_role`. Nadie lo
-- probaba, y la diferencia importa: un veto escrito como `p_canal <> 'web'` a
-- secas, o como `fn_rol_jwt() is distinct from 'service_role'`, seguiría
-- pasando los tests de arriba y dejaría al bot sin poder corregir el día que
-- tenga pantalla. Un veto que no se prueba por el lado que debe DEJAR PASAR es
-- medio veto.
--
-- Las tres RPC, y con 'bot' (no con 'sistema'): 'bot' es la identidad real de
-- Elena por Telegram, que es la que el 034 descubrió que se colaba.
do $$
declare t1 constant uuid := '00000000-0000-4000-8000-000000000001';
        linea uuid; lote uuid;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.chk(public.fn_rol_jwt() = 'service_role',
    '(038-13a): fn_rol_jwt distingue al service_role del authenticated');

  -- (1) La CABECERA.
  perform public.corregir_cabecera_recepcion(
    '00000000-0000-4000-8000-000000000e12', 'el bot corrige la fecha del albaran',
    null, date '2026-10-08', null, null, 'bot');
  perform pg_temp.chk(
    exists (select 1 from public.avisos_correccion
             where tenant_id = t1 and canal = 'bot'
               and motivo = 'el bot corrige la fecha del albaran'),
    '(038-13b): con service_role, la CABECERA se corrige declarando canal «bot»');

  -- (2) La LÍNEA. Se elige una vigente (sin corregir) de ese mismo albarán:
  -- corregir una ya corregida choca con el índice `*_una_correccion`, y eso
  -- daría un verde falso por el error equivocado.
  select rl.id into linea from public.recepcion_lineas rl
   where rl.recepcion_id = '00000000-0000-4000-8000-000000000e12'
     and rl.corregida_por is null and rl.anulada_en is null
   order by rl.creado_en limit 1;
  perform pg_temp.chk(linea is not null,
    '(038-13c): hay una línea vigente que corregir (si no, lo de abajo probaría otra cosa)');
  perform public.corregir_linea_recepcion(
    linea, 'el bot corrige el numero de lote', null, 'LOTE-BOT-038', null, null, null, 'bot');
  perform pg_temp.chk(
    exists (select 1 from public.avisos_correccion
             where tenant_id = t1 and canal = 'bot'
               and motivo = 'el bot corrige el numero de lote'),
    '(038-13d): y la LÍNEA también');

  -- (3) Las FECHAS DE LOTE.
  select l.id into lote from public.lotes l
   where l.tenant_id = t1 and l.corregido_por is null and l.recepcion_linea_id is not null
   order by l.creado_en desc limit 1;
  perform pg_temp.chk(lote is not null, '(038-13e): hay un lote vigente que corregir');
  perform public.corregir_fechas_lote(
    lote, public.fn_hoy_local(), null, 'el bot corrige la apertura', 'bot');
  perform pg_temp.chk(
    exists (select 1 from public.avisos_correccion
             where tenant_id = t1 and canal = 'bot'
               and motivo = 'el bot corrige la apertura'),
    '(038-13f): y las FECHAS DE LOTE');

  -- Y el contraste, en la misma transacción y con el mismo canal: lo que
  -- decide es QUIÉN llama. Si este assert cayera, el veto habría dejado de
  -- mirar el rol y estaría permitiendo 'bot' a todo el mundo.
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  begin
    perform public.corregir_cabecera_recepcion(
      '00000000-0000-4000-8000-000000000e12', 'el navegador NO deberia poder',
      null, date '2026-10-28', null, null, 'bot');
    perform pg_temp.chk(false,
      '(038-13g): el mismo canal «bot» desde el navegador sigue rechazado');
  exception when others then
    perform pg_temp.chk(sqlerrm like 'canal_no_permitido%',
      '(038-13g): el mismo canal «bot» desde el navegador sigue rechazado (canal_no_permitido)');
  end;
end $$;

-- El reset FUERA del bloque, por lo mismo que arriba.
select set_config('request.jwt.claims', '', true);

rollback;
\echo '=== Suite avisos de corrección (038): todos los tests PASS (fixtures revertidos) ==='

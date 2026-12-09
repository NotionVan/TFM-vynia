-- ============================================================
-- Suite 046 + 047 (peticiones de Elena del 3-nov-2026):
--   046  cloro del agua: hora de la toma + examen organoléptico
--   047  incidencias del obrador
--
-- Lo que se prueba es lo que hace que estos apuntes valgan ante el inspector:
--   · los datos nuevos se guardan, y SOLO cuelgan del cloro;
--   · un hueco es un hueco (sin hora ni examen no se inventa nada);
--   · un examen no conforme exige describirlo;
--   · NADIE puede pisar ni borrar (ni con SQL directo), ni escribir sin RPC;
--   · corregir deja las dos versiones, con motivo y rastro en audit_log;
--   · las filas anteriores a la 046 siguen siendo válidas;
--   · aislamiento por obrador (RLS) y grants de solo lectura.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite 046 (hora de toma + organoléptico) y 047 (incidencias) ==='

begin;

select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- Ejecuta una sentencia que DEBE fallar y comprueba el prefijo del código.
create or replace function pg_temp.falla(sentencia text, codigo text, msg text) returns void language plpgsql as $$
begin
  begin
    execute sentencia;
  exception when others then
    if position(codigo in sqlerrm) = 0 then
      raise exception 'FAIL % — error inesperado «%» (esperaba %)', msg, sqlerrm, codigo;
    end if;
    raise notice 'PASS %', msg;
    return;
  end;
  raise exception 'FAIL % — no falló', msg;
end $$;

-- ================= 046 =================

-- (a) cloro con hora y examen
do $$
declare r jsonb; hoy date := public.fn_hoy_local(); fila record;
begin
  r := public.registrar_appcc('{"cloro_agua": 0.6, "temperatura_nevera": 4}'::jsonb,
         hoy - 5, null, 'sistema', '09:30', 'conforme');
  select * into fila from public.registros_appcc
   where fecha = hoy - 5 and tipo = 'cloro_agua';
  perform pg_temp.chk(fila.hora_toma = '09:30'::time and fila.examen_organoleptico = 'conforme',
    '(046-a1): el cloro guarda la hora de la toma y el examen organoléptico');
  select * into fila from public.registros_appcc
   where fecha = hoy - 5 and tipo = 'temperatura_nevera';
  perform pg_temp.chk(fila.hora_toma is null and fila.examen_organoleptico is null,
    '(046-a2): la temperatura de la misma llamada NO hereda hora ni examen');
end $$;

-- (b) un hueco es un hueco
do $$
declare hoy date := public.fn_hoy_local(); fila record;
begin
  perform public.registrar_appcc('{"cloro_agua": 0.5}'::jsonb, hoy - 6, null, 'sistema');
  select * into fila from public.registros_appcc where fecha = hoy - 6 and tipo = 'cloro_agua';
  perform pg_temp.chk(fila.hora_toma is null and fila.examen_organoleptico is null,
    '(046-b1): sin hora ni examen, quedan en NULL (no se inventa nada)');
end $$;

-- (c) validaciones
select pg_temp.falla($$select public.registrar_appcc('{"cloro_agua": 0.5}'::jsonb, public.fn_hoy_local() - 7, null, 'sistema', null, 'regular')$$,
  'examen_desconocido:', '(046-c1): un resultado fuera de conforme/no_conforme se rechaza');
select pg_temp.falla($$select public.registrar_appcc('{"cloro_agua": 0.5}'::jsonb, public.fn_hoy_local() - 7, null, 'sistema', null, 'no_conforme')$$,
  'observaciones_obligatorias:', '(046-c2): no conforme sin describir qué pasa se rechaza');
select pg_temp.falla($$select public.registrar_appcc('{"temperatura_nevera": 4}'::jsonb, public.fn_hoy_local() - 7, null, 'sistema', '10:00', null)$$,
  'extras_sin_cloro:', '(046-c3): hora de toma sin medición de cloro se rechaza (no se tira en silencio)');
select pg_temp.falla($$select public.registrar_appcc('{"cloro_agua": 0.5}'::jsonb, public.fn_hoy_local(), null, 'sistema', ((now() at time zone 'Europe/Madrid')::time + interval '2 hours')::time, null)$$,
  'hora_futura:', '(046-c4): una hora de toma que todavía no ha llegado se rechaza')
  where (now() at time zone 'Europe/Madrid')::time < '21:59'::time;   -- a las 22:00+ no hay hora futura posible sin dar la vuelta
do $$
declare hoy date := public.fn_hoy_local();
begin
  -- no_conforme CON observaciones sí pasa
  perform public.registrar_appcc('{"cloro_agua": 0.1}'::jsonb, hoy - 8, 'Agua turbia y olor a lejía', 'sistema', '08:15', 'no_conforme');
  perform pg_temp.chk(exists (select 1 from public.registros_appcc
      where fecha = hoy - 8 and tipo = 'cloro_agua' and examen_organoleptico = 'no_conforme'
        and observaciones = 'Agua turbia y olor a lejía'),
    '(046-c5): un examen no conforme con su descripción se guarda');
  -- y lo rechazado no dejó nada a medias
  perform pg_temp.chk(not exists (select 1 from public.registros_appcc where fecha = hoy - 7),
    '(046-c6): las llamadas rechazadas no dejaron ninguna fila a medias');
end $$;

-- (d) la BD rechaza hora/examen en una temperatura aunque alguien lo intente por la fuerza
do $$
begin
  begin
    perform set_config('app.rpc', 'registrar_appcc', true);
    insert into public.registros_appcc (tenant_id, fecha, tipo, valor, canal, hora_toma)
    values ('00000000-0000-4000-8000-000000000001', public.fn_hoy_local() - 9, 'temperatura_arcon', -20, 'sistema', '10:00');
    raise exception 'FAIL (046-d1): una temperatura aceptó hora de toma';
  exception when check_violation then
    raise notice 'PASS (046-d1): la BD rechaza hora de toma en una temperatura (check)';
  end;
  perform set_config('app.rpc', '', true);
end $$;

-- (e) corregir: añade hora/examen a un cloro antiguo y conserva las dos versiones
do $$
declare
  hoy date := public.fn_hoy_local(); viejo uuid; r jsonb; nuevo record; a jsonb;
begin
  select id into viejo from public.registros_appcc where fecha = hoy - 6 and tipo = 'cloro_agua';
  r := public.corregir_appcc(viejo, 0.5, 'Faltaba la hora de la toma', 'sistema', '11:45', 'conforme');
  select * into nuevo from public.registros_appcc where id = (r->>'id')::uuid;
  perform pg_temp.chk(nuevo.hora_toma = '11:45'::time and nuevo.examen_organoleptico = 'conforme'
                  and nuevo.corrige_a = viejo and nuevo.valor = 0.5,
    '(046-e1): corregir añade hora y examen a un cloro antiguo (versión nueva enlazada)');
  perform pg_temp.chk(exists (select 1 from public.registros_appcc where id = viejo and hora_toma is null),
    '(046-e2): la versión original sigue entera, sin hora (append-only)');

  -- corregir SOLO el valor conserva hora y examen de la versión anterior
  r := public.corregir_appcc((r->>'id')::uuid, 0.7, 'Medición repetida', 'sistema');
  select * into nuevo from public.registros_appcc where id = (r->>'id')::uuid;
  perform pg_temp.chk(nuevo.hora_toma = '11:45'::time and nuevo.examen_organoleptico = 'conforme' and nuevo.valor = 0.7,
    '(046-e3): corregir solo el valor CONSERVA la hora y el examen anteriores');

  select to_jsonb(al) into a from public.audit_log al
   where al.tabla = 'registros_appcc' and al.rpc = 'corregir_appcc' and al.registro_id = (r->>'id')::uuid;
  perform pg_temp.chk(a->>'motivo' = 'Medición repetida', '(046-e4): audit_log recoge el motivo de la corrección');
end $$;
select pg_temp.falla($$select public.corregir_appcc((select id from public.registros_appcc where tipo = 'temperatura_nevera' and fecha = public.fn_hoy_local() - 5), 4, 'x', 'sistema', '10:00', null)$$,
  'extras_sin_cloro:', '(046-e5): no se puede colgar hora de toma a una temperatura al corregir');

-- (f) inmutabilidad de los datos nuevos
select pg_temp.falla($$update public.registros_appcc set hora_toma = '01:00' where tipo = 'cloro_agua'$$,
  'append-only', '(046-f1): la hora de la toma no se pisa con UPDATE');
select pg_temp.falla($$delete from public.registros_appcc where tipo = 'cloro_agua'$$,
  'append-only', '(046-f2): un cloro no se borra');

-- (g) las firmas viejas ya no existen (evita sobrecargas ambiguas en PostgREST)
do $$
begin
  perform pg_temp.chk(
    (select count(*) from pg_proc where proname = 'registrar_appcc' and pronamespace = 'public'::regnamespace) = 1
    and (select count(*) from pg_proc where proname = 'corregir_appcc' and pronamespace = 'public'::regnamespace) = 1,
    '(046-g1): solo una firma de registrar_appcc y de corregir_appcc');
end $$;

-- ================= 047 =================

-- (h) alta, varias el mismo día, abierta/resuelta
do $$
declare
  hoy date := public.fn_hoy_local(); r1 jsonb; r2 jsonb; fila record;
begin
  r1 := public.registrar_incidencia('Se fundió el fusible del cuadro general', true, hoy - 8, '18:00', 'sistema');
  select * into fila from public.incidencias_obrador where id = (r1->>'id')::uuid;
  perform pg_temp.chk(fila.descripcion = 'Se fundió el fusible del cuadro general'
                  and fila.hora_resolucion = '18:00'::time and fila.afecto_apertura and fila.fecha = hoy - 8
                  and fila.registrado_por = '00000000-0000-4000-8000-000000000011' and fila.canal = 'sistema',
    '(047-h1): la incidencia guarda fecha, descripción, hora de resolución, apertura, autor y canal');
  r2 := public.registrar_incidencia('Corte de agua en la zona', false, hoy - 8, null, 'sistema');
  perform pg_temp.chk((select count(*) from public.incidencias_obrador where fecha = hoy - 8) = 2,
    '(047-h2): varias incidencias el mismo día son válidas');
  perform pg_temp.chk((select hora_resolucion from public.incidencias_obrador where id = (r2->>'id')::uuid) is null,
    '(047-h3): sin hora de resolución queda abierta (NULL, no inventada)');
end $$;

-- (i) validaciones
select pg_temp.falla($$select public.registrar_incidencia('   ', false, null, null, 'sistema')$$,
  'descripcion_obligatoria:', '(047-i1): sin descripción se rechaza');
select pg_temp.falla($$select public.registrar_incidencia(null, false, null, null, 'sistema')$$,
  'descripcion_obligatoria:', '(047-i2): descripción nula se rechaza');
select pg_temp.falla($$select public.registrar_incidencia('algo', null, null, null, 'sistema')$$,
  'apertura_obligatoria:', '(047-i3): hay que decir sí o no a «afectó a la apertura»');
select pg_temp.falla($$select public.registrar_incidencia('algo', false, public.fn_hoy_local() + 1, null, 'sistema')$$,
  'fecha_futura:', '(047-i4): una incidencia de mañana se rechaza');
select pg_temp.falla($$select public.registrar_incidencia(repeat('x', 2001), false, null, null, 'sistema')$$,
  'descripcion_larga:', '(047-i5): descripción de más de 2000 caracteres se rechaza');
select pg_temp.falla($$select public.registrar_incidencia('algo', false, public.fn_hoy_local(), ((now() at time zone 'Europe/Madrid')::time + interval '2 hours')::time, 'sistema')$$,
  'hora_futura:', '(047-i6): hora de resolución que todavía no ha llegado se rechaza')
  where (now() at time zone 'Europe/Madrid')::time < '21:59'::time;

-- (j) resolver
do $$
declare
  hoy date := public.fn_hoy_local(); abierta uuid; r jsonb; nueva record; a jsonb;
begin
  select id into abierta from public.incidencias_obrador
   where fecha = hoy - 8 and hora_resolucion is null;
  r := public.resolver_incidencia(abierta, '16:30', 'sistema');
  select * into nueva from public.incidencias_obrador where id = (r->>'id')::uuid;
  perform pg_temp.chk(nueva.hora_resolucion = '16:30'::time and nueva.corrige_a = abierta
                  and nueva.motivo_correccion = 'Incidencia resuelta'
                  and nueva.descripcion = 'Corte de agua en la zona' and nueva.afecto_apertura = false,
    '(047-j1): resolver escribe una versión nueva enlazada, con el resto de datos intactos');
  perform pg_temp.chk(exists (select 1 from public.incidencias_obrador where id = abierta and hora_resolucion is null),
    '(047-j2): la versión abierta sigue en la tabla (append-only)');
  select to_jsonb(al) into a from public.audit_log al
   where al.tabla = 'incidencias_obrador' and al.rpc = 'resolver_incidencia' and al.registro_id = (r->>'id')::uuid;
  perform pg_temp.chk(a->>'motivo' = 'Incidencia resuelta'
                  and a->>'autor_perfil_id' = '00000000-0000-4000-8000-000000000011',
    '(047-j3): audit_log guarda quién la resolvió y el motivo');
end $$;
select pg_temp.falla($$select public.resolver_incidencia((select id from public.incidencias_obrador where hora_resolucion = '18:00' and fecha = public.fn_hoy_local() - 8), '19:00', 'sistema')$$,
  'ya_resuelta:', '(047-j4): resolver una incidencia que ya tiene hora se rechaza (se corrige)');
select pg_temp.falla($$select public.resolver_incidencia((select id from public.incidencias_obrador where hora_resolucion is null and fecha = public.fn_hoy_local() - 8), '17:00', 'sistema')$$,
  'incidencia_corregida:', '(047-j5): resolver la versión vieja (ya sustituida) se rechaza');
select pg_temp.falla($$select public.resolver_incidencia(gen_random_uuid(), '17:00', 'sistema')$$,
  'incidencia_no_encontrada:', '(047-j6): una incidencia que no existe se rechaza');

-- (k) corregir
do $$
declare
  hoy date := public.fn_hoy_local(); fusible uuid; r jsonb; nueva record;
begin
  select id into fusible from public.incidencias_obrador
   where fecha = hoy - 8 and descripcion like 'Se fundió%';
  begin
    perform public.corregir_incidencia(fusible, 'Fusible del cuadro general', '18:00', true, '  ', 'sistema');
    raise exception 'FAIL (047-k1): se corrigió sin motivo';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('motivo_obligatorio:' in sqlerrm) <> 1 then raise exception 'FAIL (047-k1): «%»', sqlerrm; end if;
  end;
  raise notice 'PASS (047-k1): corregir sin motivo es imposible';

  r := public.corregir_incidencia(fusible, 'Fusible del cuadro general (hubo que llamar al electricista)', '18:20', true, 'La hora real fue las 18:20', 'sistema');
  select * into nueva from public.incidencias_obrador where id = (r->>'id')::uuid;
  perform pg_temp.chk(nueva.hora_resolucion = '18:20'::time and nueva.corrige_a = fusible
                  and nueva.motivo_correccion = 'La hora real fue las 18:20',
    '(047-k2): corregir deja la versión nueva con motivo');
  perform pg_temp.chk(exists (select 1 from public.incidencias_obrador where id = fusible and hora_resolucion = '18:00'),
    '(047-k3): y la original sigue entera');
end $$;
select pg_temp.falla($$select public.corregir_incidencia((select id from public.incidencias_obrador where descripcion = 'Se fundió el fusible del cuadro general'), 'x', null, false, 'otra vez', 'sistema')$$,
  'incidencia_corregida:', '(047-k4): una versión se corrige una vez; lo siguiente corrige a la vigente');

-- (l) inmutabilidad y solo-RPC
select pg_temp.falla($$update public.incidencias_obrador set descripcion = 'cambiada'$$,
  'append-only', '(047-l1): UPDATE directo imposible');
select pg_temp.falla($$delete from public.incidencias_obrador$$,
  'append-only', '(047-l2): DELETE imposible');
select pg_temp.falla($$insert into public.incidencias_obrador (tenant_id, fecha, descripcion, afecto_apertura, canal)
   values ('00000000-0000-4000-8000-000000000001', public.fn_hoy_local(), 'colada', false, 'sistema')$$,
  'inserción exclusiva', '(047-l3): INSERT directo (sin RPC) imposible');

-- (m) aislamiento por obrador
do $$
declare
  tB constant uuid := '00000000-0000-4000-8000-0000000000b2';
  uB constant uuid := '00000000-0000-4000-8000-00000000bbbb';
  pB constant uuid := '00000000-0000-4000-8000-00000000bb01';
  ajena uuid; n int; vynia_ve int;
begin
  insert into public.tenants (id, nombre, slug) values (tB, 'Obrador B', 'obrador-b') on conflict do nothing;
  perform set_config('app.rpc', 'registrar_incidencia', true);
  insert into public.incidencias_obrador (tenant_id, fecha, descripcion, afecto_apertura, canal)
  values (tB, public.fn_hoy_local(), 'Incidencia del obrador B', false, 'sistema') returning id into ajena;
  perform set_config('app.rpc', '', true);

  begin
    perform public.resolver_incidencia(ajena, '10:00', 'sistema');
    raise exception 'FAIL (047-m1): se resolvió la incidencia de OTRO obrador';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('incidencia_no_encontrada:' in sqlerrm) <> 1 then raise exception 'FAIL (047-m1): «%»', sqlerrm; end if;
  end;
  raise notice 'PASS (047-m1): la incidencia de otro obrador no existe para esta sesión';

  select count(*) into vynia_ve from public.incidencias_obrador where tenant_id <> tB;

  insert into auth.users (id) values (uB) on conflict do nothing;
  insert into public.perfiles (id, tenant_id, nombre, rol, user_id)
  values (pB, tB, 'Operadora B', 'operadora', uB) on conflict do nothing;
  perform set_config('app.tenant_id', '', true);
  perform set_config('app.perfil_id', '', true);
  perform set_config('app.canal', '', true);
  perform set_config('request.jwt.claim.sub', uB::text, true);

  set local role authenticated;
  select count(*) into n from public.incidencias_obrador where tenant_id <> tB;
  if n <> 0 then raise exception 'FAIL (047-m2): el obrador B ve % incidencia(s) de Vynia', n; end if;
  select count(*) into n from public.incidencias_obrador;
  if n <> 1 then raise exception 'FAIL (047-m2): el obrador B ve % incidencias propias (esperaba 1)', n; end if;
  raise notice 'PASS (047-m2): RLS: el obrador B ve solo la suya (Vynia tenía % filas)', vynia_ve;

  begin
    perform set_config('app.rpc', 'registrar_incidencia', true);
    insert into public.incidencias_obrador (tenant_id, fecha, descripcion, afecto_apertura, canal)
    values (tB, public.fn_hoy_local(), 'colada', false, 'web');
    raise exception 'FAIL (047-m3): un authenticated escribió falsificando app.rpc';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if sqlerrm not like '%permission denied%' then
      raise exception 'FAIL (047-m3): se paró por trigger, no por GRANT — «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (047-m3): sin GRANT de escritura, no escribe ni falsificando app.rpc (D6)';

  -- Y SÍ puede registrar por la RPC, con su JWT, como lo hace la web.
  perform public.registrar_incidencia('Incidencia vía RPC con JWT', true);
  select count(*) into n from public.incidencias_obrador;
  if n <> 2 then raise exception 'FAIL (047-m4): la RPC con JWT no escribió (hay % filas)', n; end if;
  raise notice 'PASS (047-m4): un authenticated registra por la RPC con su JWT (canal web)';
  reset role;
end $$;

-- (n) anon no puede ejecutar nada
do $$
begin
  perform pg_temp.chk(
    not has_function_privilege('anon', 'public.registrar_incidencia(text,boolean,date,time,public.canal_captura)', 'execute')
    and not has_function_privilege('anon', 'public.resolver_incidencia(uuid,time,public.canal_captura)', 'execute')
    and not has_function_privilege('anon', 'public.corregir_incidencia(uuid,text,time,boolean,text,public.canal_captura)', 'execute')
    and not has_function_privilege('anon', 'public.registrar_appcc(jsonb,date,text,public.canal_captura,time,text)', 'execute')
    and not has_function_privilege('anon', 'public.corregir_appcc(uuid,numeric,text,public.canal_captura,time,text)', 'execute')
    and has_function_privilege('authenticated', 'public.registrar_incidencia(text,boolean,date,time,public.canal_captura)', 'execute'),
    '(n1): anon no ejecuta ninguna RPC nueva; authenticated sí');
end $$;

rollback;
\echo '=== 046 + 047 OK ==='

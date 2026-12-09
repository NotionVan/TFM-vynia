-- ============================================================
-- Suite de descartar_linea_pendiente (migración 031)
--
-- Una línea pendiente de un cierre confirmado se descarta CON MOTIVO y sin tocar
-- el cierre (registro de compliance inmutable): se escribe en la tabla
-- append-only cierre_lineas_descartadas. Verifica:
--   1) el descarte funciona y guarda quién/cuándo/motivo/línea literal;
--   2) motivo obligatorio (vacío, solo espacios, null);
--   3) idempotencia (no duplica ni pisa el motivo original);
--   4) índice fuera de rango / cierre inexistente / cierre en borrador;
--   5) cierres_dia.lineas_pendientes NO cambia y el cierre sigue inmutable;
--   6) la tabla es append-only y solo se escribe vía la RPC (ni siquiera con
--      app.rpc falsificado ni con el rol authenticated);
--   7) informe_dia: la línea descartada deja de contar como hueco y aparece en
--      `lineas_descartadas` con su motivo; un día SIN descartes no cambia de
--      payload (ni de hash);
--   8) día con informe fijado: el snapshot no se toca, la vista viva difiere
--      (badge D14) y la RPC avisa en `informes_fijados`;
--   9) audit_log registra el descarte con rpc y motivo;
--  10) RLS entre dos obradores: el otro no ve, no descarta ni cuenta nada.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite descartar_linea_pendiente (031) ==='

begin;

select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- Ejecuta un SQL y exige que falle con un error que empiece por el código dado.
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

-- ---------- Fixtures: cierre confirmado con 3 pendientes + una producción ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  p_hog constant uuid := '00000000-0000-4000-8000-0000000d1101';
  p_bol constant uuid := '00000000-0000-4000-8000-0000000d1102';
  cierre constant uuid := '00000000-0000-4000-8000-0000000d1201';
  borrador constant uuid := '00000000-0000-4000-8000-0000000d1202';
begin
  insert into public.productos (id, tenant_id, nombre, slug) values
    (p_hog, t1, 'DL Hogazas', 'DL-HOGAZAS'),
    (p_bol, t1, 'DL Bollitos', 'DL-BOLLITOS');
  insert into public.cierres_dia (id, tenant_id, fecha, foto_path)
    values (cierre, t1, date '2026-05-20', 'fixtures/hoja-dl.jpg');
  insert into public.cierres_dia (id, tenant_id, fecha, foto_path)
    values (borrador, t1, date '2026-05-21', 'fixtures/hoja-dl-2.jpg');
  perform public.cerrar_dia_produccion(cierre,
    jsonb_build_array(
      jsonb_build_object('producto_id', p_hog, 'texto', 'Hogazas', 'cantidad', 6),
      jsonb_build_object('producto_id', null, 'texto', '<- Bollaol = 2'),
      jsonb_build_object('producto_id', null, 'texto', '<- chapabl = 5'),
      jsonb_build_object('producto_id', p_bol, 'texto', 'Bollitos', 'cantidad', 0)),
    'sistema');
end $$;

-- ---------- 0) Estado de partida ----------
do $$
declare r jsonb;
begin
  r := public.informe_dia(date '2026-05-20');
  perform pg_temp.chk(
    jsonb_array_length(r->'producciones_sin_registrar') = 3
    and (r->'resumen_huecos'->>'produccion_sin_registrar')::int = 3
    and not (r ? 'lineas_descartadas'),
    '(0): sin descartes → 3 pendientes contadas y el payload NO trae la sección lineas_descartadas');
  -- un día sin cierre tampoco la trae (el hash de todo día sin descartes no cambia)
  perform pg_temp.chk(
    not (public.fn_informe_payload(date '2026-01-01') ? 'lineas_descartadas'),
    '(0b): un día sin descartes conserva el payload anterior byte a byte (sin clave nueva)');
end $$;

-- Se fija el informe ANTES de descartar: el descarte llegará a un día ya fijado.
select public.fijar_informe(date '2026-05-20', 'sistema');

-- ---------- 1) Descartar ----------
do $$
declare r jsonb; fila record;
  cierre constant uuid := '00000000-0000-4000-8000-0000000d1201';
begin
  r := public.descartar_linea_pendiente(cierre, 0, '  Basura de lectura: no es un producto  ', 'sistema');
  perform pg_temp.chk(
    r->>'resultado' = 'descartada' and (r->>'indice')::int = 0
    and jsonb_array_length(r->'informes_fijados') = 1
    and (r->'informes_fijados'->0->>'version')::int = 1,
    '(1a): descarta y avisa de que el día ya tenía informe fijado (versión 1)');
  select * into fila from public.cierre_lineas_descartadas where cierre_id = cierre;
  perform pg_temp.chk(
    fila.indice = 0
    and fila.motivo = 'Basura de lectura: no es un producto'
    and fila.linea->>'texto_crudo' = '<- Bollaol = 2'
    and fila.linea->>'motivo' = 'producto_sin_match'
    and fila.descartada_por = '00000000-0000-4000-8000-000000000011'
    and fila.canal = 'sistema' and fila.descartada_en is not null,
    '(1b): guarda copia literal de la línea, motivo sin espacios sobrantes, autor, canal y momento');
end $$;

-- ---------- 2) Motivo obligatorio ----------
select pg_temp.falla($q$select public.descartar_linea_pendiente('00000000-0000-4000-8000-0000000d1201', 1, '', 'sistema')$q$,
  'motivo_obligatorio', '(2a): motivo vacío rechazado');
select pg_temp.falla($q$select public.descartar_linea_pendiente('00000000-0000-4000-8000-0000000d1201', 1, '   ', 'sistema')$q$,
  'motivo_obligatorio', '(2b): motivo de solo espacios rechazado');
select pg_temp.falla($q$select public.descartar_linea_pendiente('00000000-0000-4000-8000-0000000d1201', 1, null, 'sistema')$q$,
  'motivo_obligatorio', '(2c): motivo null rechazado');

-- ---------- 3) Idempotencia ----------
do $$
declare r jsonb;
begin
  r := public.descartar_linea_pendiente('00000000-0000-4000-8000-0000000d1201', 0, 'otro motivo distinto', 'sistema');
  perform pg_temp.chk(
    r->>'resultado' = 'ya_descartada'
    and r->>'motivo' = 'Basura de lectura: no es un producto'
    and (select count(*) from public.cierre_lineas_descartadas
          where cierre_id = '00000000-0000-4000-8000-0000000d1201') = 1,
    '(3): descartar dos veces la misma línea no duplica ni pisa el motivo original');
end $$;

-- ---------- 4) Casos límite ----------
select pg_temp.falla($q$select public.descartar_linea_pendiente('00000000-0000-4000-8000-0000000d1201', 3, 'x', 'sistema')$q$,
  'linea_no_encontrada', '(4a): índice fuera de rango (solo hay 3 pendientes: 0..2)');
select pg_temp.falla($q$select public.descartar_linea_pendiente('00000000-0000-4000-8000-0000000d1201', -1, 'x', 'sistema')$q$,
  'linea_no_encontrada', '(4b): índice negativo');
select pg_temp.falla($q$select public.descartar_linea_pendiente('00000000-0000-4000-8000-0000000d1201', null, 'x', 'sistema')$q$,
  'linea_no_encontrada', '(4c): índice null');
select pg_temp.falla($q$select public.descartar_linea_pendiente('00000000-0000-4000-8000-0000000d1202', 0, 'x', 'sistema')$q$,
  'cierre_no_confirmado', '(4d): un cierre en borrador no admite descartar líneas (para eso está descartar_cierre)');
select pg_temp.falla($q$select public.descartar_linea_pendiente('00000000-0000-4000-8000-0000000dffff', 0, 'x', 'sistema')$q$,
  'cierre_no_encontrado', '(4e): cierre inexistente');

-- ---------- 5) El cierre no se toca ----------
do $$
declare pend jsonb;
  cierre constant uuid := '00000000-0000-4000-8000-0000000d1201';
begin
  select lineas_pendientes into pend from public.cierres_dia where id = cierre;
  perform pg_temp.chk(
    jsonb_array_length(pend) = 3 and pend->0->>'texto_crudo' = '<- Bollaol = 2',
    '(5a): cierres_dia.lineas_pendientes sigue diciendo lo que dijo la hoja (3 líneas, la 0 intacta)');
end $$;
select pg_temp.falla($q$update public.cierres_dia set lineas_pendientes = '[]'::jsonb where id = '00000000-0000-4000-8000-0000000d1201'$q$,
  'inmutable', '(5b): el cierre confirmado sigue siendo inmutable (no se vacía el jsonb)');

-- ---------- 6) Append-only y solo por RPC ----------
select pg_temp.falla($q$update public.cierre_lineas_descartadas set motivo = 'reescrito'$q$,
  'append-only', '(6a): UPDATE sobre los descartes prohibido');
select pg_temp.falla($q$delete from public.cierre_lineas_descartadas$q$,
  'append-only', '(6b): DELETE sobre los descartes prohibido');
select pg_temp.falla($q$insert into public.cierre_lineas_descartadas (tenant_id, cierre_id, indice, linea, motivo, canal)
    values ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000d1201', 2, '{}'::jsonb, 'a mano', 'sistema')$q$,
  'inserción exclusiva', '(6c): INSERT directo (sin pasar por la RPC) rechazado');
select pg_temp.falla($q$select set_config('app.rpc', 'descartar_linea_pendiente', true);
    insert into public.cierre_lineas_descartadas (tenant_id, cierre_id, indice, linea, motivo, canal)
    values ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000d1201', 0, '{}'::jsonb, 'duplicado a mano', 'sistema')$q$,
  'duplicate key', '(6d): ni con app.rpc puesto se puede duplicar el descarte de una línea (unique cierre+índice)');
select set_config('app.rpc', '', true);

-- ---------- 7) Efecto en el informe ----------
do $$
declare r jsonb;
begin
  r := public.informe_dia(date '2026-05-20');
  perform pg_temp.chk(
    jsonb_array_length(r->'producciones_sin_registrar') = 2
    and not (r->'producciones_sin_registrar') @> '[{"texto_crudo":"<- Bollaol = 2"}]'
    and (r->'producciones_sin_registrar') @> '[{"texto_crudo":"<- chapabl = 5"}]'
    and (r->'resumen_huecos'->>'produccion_sin_registrar')::int = 2,
    '(7a): la línea descartada deja de contar como pendiente y como hueco; las otras dos siguen');
  perform pg_temp.chk(
    jsonb_array_length(r->'lineas_descartadas') = 1
    and r->'lineas_descartadas'->0->>'texto_crudo' = '<- Bollaol = 2'
    and r->'lineas_descartadas'->0->>'motivo_descarte' = 'Basura de lectura: no es un producto'
    and r->'lineas_descartadas'->0->>'descartada_por' is not null
    and r->'lineas_descartadas'->0->>'descartada_en' is not null,
    '(7b): el informe muestra la línea descartada con motivo, autor y momento (el inspector ve que se decidió)');
end $$;

-- ---------- 8) Día con informe fijado ----------
do $$
declare r jsonb; snap jsonb;
begin
  r := public.informe_dia(date '2026-05-20');
  perform pg_temp.chk(
    (r->'metadatos'->>'fijado')::boolean
    and (r->'metadatos'->>'difiere_del_fijado')::boolean,
    '(8a): la vista viva pasa a «difiere del fijado» (badge D14) tras descartar en un día ya fijado');
  select payload into snap from public.informes_generados
   where fecha = date '2026-05-20' and version = 1;
  perform pg_temp.chk(
    jsonb_array_length(snap->'producciones_sin_registrar') = 3 and not (snap ? 'lineas_descartadas'),
    '(8b): el snapshot v1 NO se toca: sigue contando las 3 líneas y sin sección de descartes');
  perform public.fijar_informe(date '2026-05-20', 'sistema');
  r := public.informe_dia(date '2026-05-20');
  perform pg_temp.chk(
    (r->'metadatos'->>'version_fijada')::int = 2
    and not (r->'metadatos'->>'difiere_del_fijado')::boolean
    and (select payload->'lineas_descartadas'->0->>'motivo_descarte'
           from public.informes_generados where fecha = date '2026-05-20' and version = 2)
        = 'Basura de lectura: no es un producto',
    '(8c): volver a fijar (v2) recoge el descarte con su motivo y el badge desaparece');
end $$;

-- ---------- 9) Audit ----------
do $$
begin
  perform pg_temp.chk(
    exists (select 1 from public.audit_log
             where tabla = 'cierre_lineas_descartadas' and operacion = 'INSERT'
               and rpc = 'descartar_linea_pendiente'
               and motivo = 'Basura de lectura: no es un producto'
               and canal = 'sistema'),
    '(9): audit_log registra el descarte con la RPC, el canal y el motivo');
end $$;

-- ---------- 10) Dos obradores + rol authenticated ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  t2 constant uuid := '00000000-0000-4000-8000-0000000d0002';
  u1 constant uuid := '00000000-0000-4000-8000-0000000dd001';
  u2 constant uuid := '00000000-0000-4000-8000-0000000dd002';
  pf1 constant uuid := '00000000-0000-4000-8000-0000000dd101';
  pf2 constant uuid := '00000000-0000-4000-8000-0000000dd102';
  cierre constant uuid := '00000000-0000-4000-8000-0000000d1201';
  n int; r jsonb;
begin
  insert into auth.users (id, email) values (u1, 'dl-1@test'), (u2, 'dl-2@test') on conflict do nothing;
  insert into public.tenants (id, nombre, slug) values (t2, 'DL Obrador 2', 'dl-obrador-2');
  insert into public.perfiles (id, tenant_id, user_id, nombre, rol, activo) values (pf1, t1, u1, 'DL Usuario 1', 'admin', true);
  perform set_config('app.tenant_id', t2::text, true);
  insert into public.perfiles (id, tenant_id, user_id, nombre, rol, activo) values (pf2, t2, u2, 'DL Usuario 2', 'admin', true);

  -- Se sueltan los GUC de fixture: a partir de aquí manda el JWT.
  perform set_config('app.tenant_id', '', true);
  perform set_config('app.perfil_id', '', true);
  perform set_config('app.canal', '', true);

  -- Usuario del OTRO obrador: no ve descartes, no puede descartar líneas del cierre ajeno.
  perform set_config('request.jwt.claim.sub', u2::text, true);
  set local role authenticated;
  select count(*) into n from public.cierre_lineas_descartadas;
  if n <> 0 then raise exception 'FAIL (10a): el obrador 2 ve % descarte(s) del obrador 1', n; end if;
  begin
    perform public.descartar_linea_pendiente(cierre, 1, 'intruso', 'web');
    raise exception 'FAIL (10b): el obrador 2 descartó una línea de otro obrador';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('cierre_no_encontrado' in sqlerrm) = 0 then
      raise exception 'FAIL (10b): error inesperado «%»', sqlerrm;
    end if;
  end;
  reset role;
  raise notice 'PASS (10a/10b): el otro obrador ve 0 descartes y no puede descartar líneas de un cierre ajeno';

  -- Usuario del obrador 1 (rol authenticated, canal web): ve lo suyo, descarta, y no escribe directo.
  perform set_config('request.jwt.claim.sub', u1::text, true);
  set local role authenticated;
  select count(*) into n from public.cierre_lineas_descartadas;
  if n <> 1 then raise exception 'FAIL (10c): el obrador 1 ve % descartes (esperaba 1)', n; end if;
  r := public.descartar_linea_pendiente(cierre, 1, 'Ya registrada como otra producción', 'web');
  if r->>'resultado' <> 'descartada' then raise exception 'FAIL (10d): descarte por web no aplicado: %', r; end if;
  begin
    insert into public.cierre_lineas_descartadas (tenant_id, cierre_id, indice, linea, motivo, canal)
      values (t1, cierre, 2, '{}'::jsonb, 'directo', 'web');
    raise exception 'FAIL (10e): authenticated insertó directo en la tabla de descartes';
  exception when insufficient_privilege then null;
            when others then if sqlerrm like 'FAIL %' then raise; end if;
  end;
  begin
    update public.cierre_lineas_descartadas set motivo = 'x';
    raise exception 'FAIL (10f): authenticated actualizó descartes';
  exception when insufficient_privilege then null;
            when others then if sqlerrm like 'FAIL %' then raise; end if;
  end;
  reset role;
  raise notice 'PASS (10c-f): el obrador 1 ve, descarta por RPC (canal web) y no puede escribir en la tabla directamente';

  -- Y en el informe del obrador 1 quedan 1 pendiente y 2 descartadas.
  perform set_config('request.jwt.claim.sub', u1::text, true);
  set local role authenticated;
  r := public.informe_dia(date '2026-05-20');
  reset role;
  perform pg_temp.chk(
    jsonb_array_length(r->'producciones_sin_registrar') = 1
    and jsonb_array_length(r->'lineas_descartadas') = 2
    and (r->'resumen_huecos'->>'produccion_sin_registrar')::int = 1,
    '(10g): el informe del obrador 1 cuenta 1 pendiente + 2 descartadas (vista con RLS)');

  -- El obrador 2 no ve nada de ese día en su informe.
  perform set_config('request.jwt.claim.sub', u2::text, true);
  set local role authenticated;
  r := public.informe_dia(date '2026-05-20');
  reset role;
  perform pg_temp.chk(
    jsonb_array_length(r->'producciones_sin_registrar') = 0 and not (r ? 'lineas_descartadas'),
    '(10h): el informe del obrador 2 no arrastra pendientes ni descartes del obrador 1');
end $$;

rollback;
\echo '=== Suite descartar_linea_pendiente: todos los tests PASS (fixtures revertidos) ==='

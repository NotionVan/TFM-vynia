-- ============================================================
-- Suite del ORDEN ÚNICO DE BLOQUEO — migración 035
-- (20261017140000_orden_unico_de_bloqueo.sql). Parte de UNA sesión.
--
-- Lo que de verdad prueba esta migración —el UPDATE perdido y el cruce de dos
-- RPC— no cabe aquí: una transacción se ve a sí misma, así que dentro de una
-- sola sesión todo pasa. Eso vive en `orden_bloqueo_concurrencia.sh`, que
-- lanza dos `psql` de verdad (y explica en su cabecera por qué es un .sh y no
-- un .sql: `dblink` no vale, lo tumbó el CI).
--
-- Aquí quedan las dos cosas que sí se miden en una sesión y que faltaban:
--   · el índice único de LOTES, probado por COMPORTAMIENTO. La 034 comprueba
--     que existe mirando `pg_indexes` (034-7c), que dice que el índice está,
--     no que funcione.
--   · quién puede declarar el canal 'sistema' y quién no llega ni a la puerta.
--     La 034 prueba el lado 'authenticated'; faltaban los dos extremos.
--
-- Fixtures con ROLLBACK final, mismo patrón que `correcciones.sql`.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite orden único de bloqueo (035) — parte de una sesión ==='

begin;

select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- Fábrica de albaranes de prueba: cada bloque pide el suyo.
create or replace function pg_temp.nuevo_albaran(prefijo text, n int default 2)
returns uuid language plpgsql as $$
declare
  t1  constant uuid := '00000000-0000-4000-8000-000000000001';
  ing uuid := extensions.gen_random_uuid();
  prv uuid := extensions.gen_random_uuid();
  rec uuid := extensions.gen_random_uuid();
  li  uuid;
  i   int;
begin
  insert into public.ingredientes (id, tenant_id, nombre) values (ing, t1, '035 ' || prefijo || ' ' || left(ing::text, 8));
  insert into public.proveedores  (id, tenant_id, nombre) values (prv, t1, '035 Molino ' || left(prv::text, 8));
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg, temperatura_estado)
    values (rec, t1, prv, public.fn_hoy_local(), true, 'pendiente');
  for i in 1..n loop
    li := extensions.gen_random_uuid();
    insert into public.recepcion_lineas (id, tenant_id, recepcion_id, descripcion_original,
                                         ingrediente_id, n_lote, caducidad, cantidad, unidad)
      values (li, t1, rec, upper(prefijo) || ' LINEA ' || i, ing,
              upper(prefijo) || '-' || i || '-' || left(li::text, 4),
              date '2027-03-01' + i, 10 * i, 'kg');
    insert into pg_temp.ctx values (prefijo || i, li) on conflict (clave) do update set val = excluded.val;
  end loop;
  insert into pg_temp.ctx values (prefijo, rec), (prefijo || '_ing', ing)
    on conflict (clave) do update set val = excluded.val;
  perform public.confirmar_recepcion(rec, 'sistema');
  return rec;
end $$;

create temp table ctx (clave text primary key, val uuid);
create or replace function pg_temp.id(k text) returns uuid language sql as
  $$ select val from pg_temp.ctx where clave = k $$;

-- ============================================================
-- 1 — El índice de LOTES, probado por comportamiento
-- Se intenta de verdad meter un segundo lote que corrija al mismo, saltándose
-- la RPC: que es justo el escenario del que protege el índice (otra vía de
-- escritura que mañana se abra, o un `for update` que alguien relaje).
-- ⚠ Este bloque pasa también SIN la 035: el índice es de la 034. Se queda
--   porque allí solo se comprobaba su existencia en `pg_indexes`.
-- ============================================================
select pg_temp.nuevo_albaran('idx', 2);
do $$
declare
  t1   constant uuid := '00000000-0000-4000-8000-000000000001';
  lote uuid;
  r    jsonb;
begin
  select id into lote from public.lotes where recepcion_linea_id = pg_temp.id('idx1');
  -- Primera corrección, por la vía legal: deja un lote nuevo con corrige_a = lote.
  r := public.corregir_linea_recepcion(pg_temp.id('idx1'),
        'el lote del envase era otro', null, 'IDX-CORREGIDO', null, null, null, 'sistema');
  perform pg_temp.chk((r->>'lote_nuevo') is not null,
    '(035-i1): la corrección engendra el lote nuevo (estado de partida)');

  perform set_config('app.motivo', 'intento de bifurcar un lote', true);
  perform set_config('app.rpc', 'corregir_recepcion_confirmada', true);
  begin
    insert into public.lotes (tenant_id, ingrediente_id, recepcion_linea_id, n_lote,
                              caducidad, estado, corrige_a, motivo_correccion)
      values (t1, pg_temp.id('idx_ing'), pg_temp.id('idx1'), 'IDX-SEGUNDO',
              date '2027-12-01', 'cerrado', lote, 'intento de bifurcar un lote');
    raise exception 'FAIL (035-i2): se pudo crear un SEGUNDO lote que corrige al mismo';
  exception when unique_violation then
    raise notice 'PASS (035-i2): la cadena de lotes no se puede bifurcar (índice único, probado y no solo listado)';
  when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    raise exception 'FAIL (035-i2): error inesperado «%»', sqlerrm;
  end;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);
end $$;

-- ============================================================
-- 2 — Quién puede declarar canal 'sistema', y quién no puede ni entrar
-- Faltaban los dos extremos: que el bot y las Edge Functions (service_role)
-- SIGUEN pudiendo —si no, se rompería la ingesta por Telegram— y que `anon` no
-- llega ni a la puerta, que es la defensa que separa el obrador de internet.
-- ============================================================
select pg_temp.nuevo_albaran('rol', 2);
do $$
declare r jsonb;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  r := public.corregir_linea_recepcion(pg_temp.id('rol1'),
        'corrige el bot con la service_role', null, 'ROL-SISTEMA', null, null, null, 'sistema');
  perform pg_temp.chk((r->>'linea_nueva') is not null,
    '(035-r1): service_role SÍ puede declarar canal «sistema» (el bot y las Edge Functions siguen pudiendo)');
  perform set_config('request.jwt.claim.role', '', true);
end $$;

do $$
declare puede boolean;
begin
  select has_function_privilege('anon',
    'public.corregir_linea_recepcion(uuid,text,uuid,text,date,numeric,text,public.canal_captura)', 'execute')
    into puede;
  perform pg_temp.chk(puede is false,
    '(035-r2): anon no tiene execute sobre la corrección (un JWT anónimo no llega ni a la puerta)');
  select bool_or(has_function_privilege('anon', 'public.' || f, 'execute')) into puede
    from unnest(array[
      'quitar_linea_recepcion(uuid,text,public.canal_captura)',
      'anular_recepcion(uuid,text,public.canal_captura)',
      'abrir_lote(uuid,date,public.canal_captura)',
      'agotar_lote(uuid,date,public.canal_captura)',
      'corregir_fechas_lote(uuid,date,date,text,public.canal_captura)',
      'confirmar_recepcion(uuid,public.canal_captura)',
      'fn_lock_lotes(uuid)']) as f;
  perform pg_temp.chk(puede is false,
    '(035-r3): ninguna de las RPC reescritas por la 035 se le ha abierto a anon por el camino');
end $$;

rollback;
\echo '=== Suite orden único de bloqueo (035): OK ==='

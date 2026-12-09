-- ============================================================
-- Suite del sync de pedidos — 014 (T42)
-- Aceptaciones (docs/sync-produccion.md §3.3, §5):
--   · Upsert idempotente por clave natural; doble ejecución = cero efectos.
--   · Cambios → actualizado con audit; sin cambios → cero escrituras.
--   · Desaparición → soft-delete; reaparición → reactivación (simétrico).
--   · Día con informe fijado: NADA se muta; discrepancia_post_cierre contada.
--   · Fila malformada → saltada y reportada, sin tumbar el run.
--   · reprocesar_pendientes resuelve solo por alias aprendido (score 1.0).
--   · corregir_pedido_ref exige motivo sobre día fijado.
--   · Grants: ingesta solo service_role; corrección para authenticated.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite sync de pedidos (014) ==='

begin;

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

do $$
declare
  t1   constant uuid := '00000000-0000-4000-8000-000000000001';
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
  d1 constant date := date '2026-07-01';
  d2 constant date := date '2026-07-02';
  r jsonb; r2 jsonb;
  prod uuid; pref uuid;
  batch jsonb;
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.tenant_id', t1::text, true);
  perform set_config('app.perfil_id', javi::text, true);

  insert into public.productos (tenant_id, nombre, slug)
  values (t1, 'Brownie Sync 014', 'brownie-sync-014') returning id into prod;

  -- ---------- (014a) primer run: inserta ----------
  batch := jsonb_build_array(
    jsonb_build_object('id_externo','pg-1','fecha',d1,'producto_crudo','Brownie','cantidad',3),
    jsonb_build_object('id_externo','pg-2','fecha',d1,'producto_crudo','Hogaza','cantidad',2),
    jsonb_build_object('id_externo','pg-3','fecha',d2,'producto_crudo','Chapata','cantidad',5));
  r := public.ejecutar_sync(t1, 'notion', d1, d2, batch, 'cron', 'test');
  perform pg_temp.chk(
    (r->'contadores'->>'insertados')::int = 3
    and (r->'contadores'->>'anulados')::int = 0
    and r->>'estado' = 'ok'
    and (select count(*) = 3 from public.pedidos_ref where tenant_id = t1 and anulado_en is null),
    '(014a): primer run inserta las 3 líneas');

  -- ---------- (014b) doble ejecución del MISMO batch = cero efectos ----------
  r := public.ejecutar_sync(t1, 'notion', d1, d2, batch, 'cron', 'test');
  perform pg_temp.chk(
    (r->'contadores'->>'insertados')::int = 0
    and (r->'contadores'->>'actualizados')::int = 0
    and (r->'contadores'->>'sin_cambio')::int = 3
    and (r->'contadores'->>'anulados')::int = 0,
    '(014b): doble ejecución del mismo batch = cero efectos (idempotencia §3.3)');

  -- ---------- (014c) cambio de cantidad → actualizado ----------
  batch := jsonb_set(batch, '{0,cantidad}', '4');
  r := public.ejecutar_sync(t1, 'notion', d1, d2, batch, 'manual_web', 'test');
  perform pg_temp.chk(
    (r->'contadores'->>'actualizados')::int = 1
    and (r->'contadores'->>'sin_cambio')::int = 2
    and (select cantidad = 4 from public.pedidos_ref
          where tenant_id = t1 and id_externo = 'pg-1'),
    '(014c): cambio en la fuente → actualizado (última escritura gana, auditada)');

  -- ---------- (014d) desaparición → soft-delete; reaparición → reactivación ----------
  r := public.ejecutar_sync(t1, 'notion', d1, d2,
        batch - 1, 'bot_cierre', 'test');  -- quita pg-2 (índice 1)
  perform pg_temp.chk(
    (r->'contadores'->>'anulados')::int = 1
    and (select anulado_en is not null from public.pedidos_ref
          where tenant_id = t1 and id_externo = 'pg-2'),
    '(014d): pedido desaparecido de la fuente → anulado (soft-delete §5.1)');

  r := public.ejecutar_sync(t1, 'notion', d1, d2, batch, 'cron', 'test');
  perform pg_temp.chk(
    (r->'contadores'->>'reactivados')::int = 1
    and (select anulado_en is null from public.pedidos_ref
          where tenant_id = t1 and id_externo = 'pg-2'),
    '(014e): reaparición en la fuente → reactivado (simétrico, sin bucles)');

  -- ---------- (014f) fila malformada: saltada y reportada, run parcial ----------
  r := public.ejecutar_sync(t1, 'notion', d1, d2,
        batch || jsonb_build_array(jsonb_build_object('id_externo','pg-malo','fecha','no-fecha','producto_crudo','X','cantidad',1)),
        'cron', 'test');
  perform pg_temp.chk(
    r->>'estado' = 'parcial'
    and (r->'contadores'->>'filas_invalidas')::int = 1
    and not exists (select 1 from public.pedidos_ref where id_externo = 'pg-malo'),
    '(014f): fila malformada saltada y reportada; el run no se tumba (§5.4)');

  -- ---------- (014g) día con informe FIJADO: nada se muta ----------
  perform set_config('app.rpc', 'fijar_informe', true);
  insert into public.informes_generados (tenant_id, fecha, version, payload, hash, fijado_por, canal)
  values (t1, d1, 1, '{}'::jsonb, 'h', javi, 'web');
  perform set_config('app.rpc', '', true);

  batch := jsonb_set(batch, '{0,cantidad}', '9');           -- cambio en día fijado d1
  batch := batch - 1;                                        -- y desaparición de pg-2 (d1)
  r := public.ejecutar_sync(t1, 'notion', d1, d2, batch, 'cron', 'test');
  perform pg_temp.chk(
    (r->'contadores'->>'discrepancias_post_cierre')::int = 2
    and (select cantidad = 4 from public.pedidos_ref where id_externo = 'pg-1')
    and (select anulado_en is null from public.pedidos_ref where id_externo = 'pg-2'),
    '(014g): día fijado intocable — cambios y anulaciones rechazados como discrepancia_post_cierre (§5.2)');

  -- ---------- (014h) reprocesar_pendientes: solo alias aprendido ----------
  perform public.confirmar_alias('producto', 'Brownie', prod, 'web');
  r := public.reprocesar_pendientes(t1, 'notion');
  perform pg_temp.chk(
    (r->>'resueltos')::int >= 1
    and (select producto_id = prod from public.pedidos_ref
          where tenant_id = t1 and id_externo = 'pg-1'),
    '(014h): reprocesar mapea por alias aprendido (score 1.0), nunca difuso');

  -- ---------- (014i) corregir_pedido_ref sobre día fijado exige motivo ----------
  select id into pref from public.pedidos_ref where tenant_id = t1 and id_externo = 'pg-1';
  begin
    perform public.corregir_pedido_ref(pref, null, 7, null, null, 'web');
    raise exception 'FAIL (014i): corrección sin motivo sobre día fijado no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('motivo_obligatorio:' in sqlerrm) <> 1 then
      raise exception 'FAIL (014i): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (014i): corregir la referencia de un día fijado exige motivo';

  r := public.corregir_pedido_ref(pref, null, 7, null, 'ajuste tras revisar el fijado', 'web');
  perform pg_temp.chk(
    (select cantidad = 7 from public.pedidos_ref where id = pref),
    '(014j): con motivo, la corrección manual aplica (decisión humana, §5.2)');
end $$;

-- ---------- (014k) grants ----------
do $$
begin
  perform pg_temp.chk(
    not has_function_privilege('authenticated',
      'public.ejecutar_sync(uuid,text,date,date,jsonb,text,text,jsonb)', 'execute')
    and has_function_privilege('service_role',
      'public.ejecutar_sync(uuid,text,date,date,jsonb,text,text,jsonb)', 'execute')
    and has_function_privilege('authenticated',
      'public.corregir_pedido_ref(uuid,uuid,int,boolean,text,public.canal_captura)', 'execute')
    and not has_function_privilege('anon',
      'public.corregir_pedido_ref(uuid,uuid,int,boolean,text,public.canal_captura)', 'execute'),
    '(014k): ingesta solo service_role; corrección manual para authenticated');
end $$;

-- ---------- (024) un fallo de la fuente deja fila ----------
-- Hasta la 024, un fallo de Notion devolvía 502 sin tocar sync_runs: el sync
-- podía morir y no quedaba ni una fila que lo dijera. Esto es lo que la
-- Edge Function llama en cada camino de fallo antes de responder.
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  r jsonb; fila record; antes bigint;
begin
  select count(*) into antes from public.sync_runs where tenant_id = t1;

  r := public.srv_registrar_fallo_sync(t1, 'cron', date '2026-07-03', date '2026-07-06',
         'api_key:test-024', 'fuente_credenciales', 'Notion rechazó el token (401)');
  perform pg_temp.chk(r->>'estado' = 'error' and (r->>'run_id') is not null,
    '(024a): la RPC devuelve run_id y estado=error');

  select * into fila from public.sync_runs where id = (r->>'run_id')::uuid;
  perform pg_temp.chk(
    fila.tenant_id = t1 and fila.disparo = 'cron' and fila.estado = 'error'
    and fila.fin is not null and fila.rango_desde = date '2026-07-03'
    and fila.errores->0->>'codigo' = 'fuente_credenciales'
    and fila.errores->0->>'mensaje' like 'Notion rechazó%',
    '(024b): la fila queda con estado=error, fin, rango y el motivo en errores');

  perform pg_temp.chk(
    (select count(*) from public.sync_runs where tenant_id = t1) = antes + 1,
    '(024c): exactamente una fila nueva');

  -- El audit la registra con canal sistema, como ejecutar_sync.
  perform pg_temp.chk(exists (
      select 1 from public.audit_log
       where tabla = 'sync_runs' and registro_id = (r->>'run_id')::uuid
         and canal = 'sistema' and rpc = 'srv_registrar_fallo_sync'),
    '(024d): la fila de fallo lleva su apunte de audit (canal sistema, rpc)');

  -- Validaciones: disparo y código no pueden ir vacíos o inventados.
  begin
    perform public.srv_registrar_fallo_sync(t1, 'a_mano', null, null, null, 'x', 'y');
    perform pg_temp.chk(false, '(024e): disparo inválido debe fallar');
  exception when others then
    perform pg_temp.chk(sqlerrm like 'disparo_invalido:%', '(024e): disparo inválido → disparo_invalido');
  end;
  begin
    perform public.srv_registrar_fallo_sync(t1, 'cron', null, null, null, '  ', 'y');
    perform pg_temp.chk(false, '(024f): código vacío debe fallar');
  exception when others then
    perform pg_temp.chk(sqlerrm like 'codigo_vacio:%', '(024f): código vacío → codigo_vacio');
  end;

  -- Grants: solo service_role, como el resto de srv_*.
  perform pg_temp.chk(
    not has_function_privilege('authenticated',
      'public.srv_registrar_fallo_sync(uuid,text,date,date,text,text,text)', 'execute')
    and not has_function_privilege('anon',
      'public.srv_registrar_fallo_sync(uuid,text,date,date,text,text,text)', 'execute')
    and has_function_privilege('service_role',
      'public.srv_registrar_fallo_sync(uuid,text,date,date,text,text,text)', 'execute'),
    '(024g): srv_registrar_fallo_sync es exclusiva de service_role');
end $$;

rollback;
\echo '=== Suite sync de pedidos: todos los tests PASS (fixtures revertidos) ==='

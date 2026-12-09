-- ============================================================
-- Suite de las RPCs de lotes — T25/T26 (etapa E2)
-- Criterios de aceptación del plan:
--   T25: abrir B con A abierto deja A=agotado y B=abierto con 2 entradas de
--        audit; agotar un agotado devuelve error tipado.
--   T26: lote ajeno a la vigencia avisa pero permite forzar; lote nunca
--        abierto falla; corrección conserva el histórico encadenado.
-- Fixtures dentro de una transacción con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite RPCs de lotes (T25/T26) ==='

begin;

-- Identidad de la petición: Javi (perfil del seed) vía GUCs de Edge Function.
select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;
-- Espera que fn() falle con un error cuyo mensaje empiece por el código dado.
create or replace function pg_temp.chk_error(sql text, codigo text, msg text) returns void language plpgsql as $$
begin
  begin
    execute sql;
    raise exception 'FAIL %: no falló (se esperaba %)', msg, codigo;
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position(codigo || ':' in sqlerrm) <> 1 then
      raise exception 'FAIL %: error inesperado «%» (se esperaba %)', msg, sqlerrm, codigo;
    end if;
  end;
  raise notice 'PASS %', msg;
end $$;

-- ---------- Fixtures ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  harina constant uuid := '00000000-0000-4000-8000-000000000701';
  sal    constant uuid := '00000000-0000-4000-8000-000000000702';
  rcp    constant uuid := '00000000-0000-4000-8000-000000000703';
  prov   constant uuid := '00000000-0000-4000-8000-000000000704';
  la constant uuid := '00000000-0000-4000-8000-000000000711';  -- abierto 01-jun
  lb constant uuid := '00000000-0000-4000-8000-000000000712';  -- cerrado
  lc constant uuid := '00000000-0000-4000-8000-000000000713';  -- cerrado (jamás se abre)
  ls constant uuid := '00000000-0000-4000-8000-000000000714';  -- sal, abierto
  producto constant uuid := '00000000-0000-4000-8000-000000000721';
  receta   constant uuid := '00000000-0000-4000-8000-000000000722';
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
begin
  insert into public.ingredientes (id, tenant_id, nombre) values
    (harina, t1, 'RPC harina'), (sal, t1, 'RPC sal');
  insert into public.proveedores (id, tenant_id, nombre) values (prov, t1, 'RPC prov');
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg)
    values (rcp, t1, prov, date '2026-06-01', true);
  insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, n_lote, caducidad, cantidad, unidad)
    values (t1, rcp, 'harina', harina, 'RPC-LOTE', date '2026-12-31', 1, 'ud'),
           (t1, rcp, 'sal', sal, 'RPC-LOTE-S', date '2026-12-31', 1, 'ud');
  perform set_config('app.rpc', 'confirmar_recepcion', true);
  update public.recepciones
     set estado = 'confirmada', confirmada_en = now(), confirmada_por = javi,
         canal_confirmacion = 'sistema'
   where id = rcp;
  insert into public.lotes (id, tenant_id, ingrediente_id, recepcion_linea_id, n_lote,
                            caducidad, estado, fecha_apertura)
  select v.id, t1, v.ing,
         (select rl.id from public.recepcion_lineas rl
           where rl.recepcion_id = rcp and rl.ingrediente_id = v.ing limit 1),
         v.n, date '2026-12-31', v.est::public.estado_lote, v.ap
  from (values
    (la, harina, 'RPC-A', 'abierto', date '2026-06-01'),
    (lb, harina, 'RPC-B', 'cerrado', null::date),
    (lc, harina, 'RPC-C', 'cerrado', null::date),
    (ls, sal,    'RPC-S', 'abierto', date '2026-06-01')
  ) v(id, ing, n, est, ap);
  perform set_config('app.rpc', '', true);

  -- Producto con receta validada que lleva harina pero NO sal (para el aviso de BOM)
  insert into public.productos (id, tenant_id, nombre, slug)
    values (producto, t1, 'RPC producto', 'RPC-PRODUCTO');
  insert into public.recetas (id, tenant_id, nombre, slug, tipo)
    values (receta, t1, 'RPC receta', 'RPC-RECETA', 'final');
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id, cantidad, unidad)
    values (t1, receta, harina, 1, 'kg');
  update public.recetas set validada_por = javi, validada_en = now() where id = receta;
  insert into public.producto_mapeos (tenant_id, producto_id, receta_id)
    values (t1, producto, receta);
end $$;

-- ---------- T25: abrir con relevo atómico ----------
do $$
declare
  r jsonb;
  n_audit int;
begin
  r := public.abrir_lote('00000000-0000-4000-8000-000000000712', date '2026-06-10', 'sistema');
  perform pg_temp.chk(
    (select estado = 'agotado' and fecha_agotamiento = date '2026-06-10'
       from public.lotes where id = '00000000-0000-4000-8000-000000000711')
    and (select estado = 'abierto' and fecha_apertura = date '2026-06-10'
       from public.lotes where id = '00000000-0000-4000-8000-000000000712')
    and r->'agotado'->>'n_lote' = 'RPC-A' and r->'abierto'->>'n_lote' = 'RPC-B',
    '(T25a): abrir B con A abierto deja A=agotado y B=abierto en la misma transacción');
  select count(*) into n_audit from public.audit_log
   where tabla = 'lotes' and rpc = 'abrir_lote'
     and registro_id in ('00000000-0000-4000-8000-000000000711',
                         '00000000-0000-4000-8000-000000000712');
  perform pg_temp.chk(n_audit = 2,
    '(T25b): el relevo deja 2 entradas de audit con rpc=abrir_lote y autor persona');
  perform pg_temp.chk(
    (select count(*) = 2 from public.audit_log
      where tabla = 'lotes' and rpc = 'abrir_lote'
        and autor_perfil_id = '00000000-0000-4000-8000-000000000011'),
    '(T25c): la autoría del relevo es el perfil que llamó, no NULL');
end $$;

-- ---------- T25: errores tipados ----------
select pg_temp.chk_error(
  $$select public.agotar_lote('00000000-0000-4000-8000-000000000711', date '2026-06-11', 'sistema')$$,
  'lote_ya_agotado', '(T25d): agotar un agotado devuelve error tipado');
select pg_temp.chk_error(
  $$select public.abrir_lote('00000000-0000-4000-8000-000000000712', date '2026-06-11', 'sistema')$$,
  'lote_ya_abierto', '(T25e): abrir un abierto devuelve error tipado');
select pg_temp.chk_error(
  $$select public.agotar_lote('00000000-0000-4000-8000-000000000712', date '2026-06-09', 'sistema')$$,
  'fecha_incoherente', '(T25f): agotamiento anterior a la apertura, rechazado');
select pg_temp.chk_error(
  $$select public.agotar_lote('00000000-0000-4000-8000-000000000713', date '2026-06-11', 'sistema')$$,
  'lote_no_abierto', '(T25g): agotar un lote nunca abierto, rechazado');

-- ---------- T25: corrección auditada de fechas ----------
select pg_temp.chk_error(
  $$select public.corregir_fechas_lote('00000000-0000-4000-8000-000000000712',
      date '2026-06-09', null, '', 'sistema')$$,
  'motivo_obligatorio', '(T25h): corrección sin motivo, rechazada');
-- 041: ya no vale «corregir a la 09» (pisaría a RPC-A, en uso hasta el 10); se corrige a una fecha libre.
do $$
begin
  perform public.corregir_fechas_lote('00000000-0000-4000-8000-000000000712',
    date '2026-06-11', null, 'la apertura real fue el día 11', 'sistema');
  perform pg_temp.chk(
    (select estado = 'abierto' and fecha_apertura = date '2026-06-11'
       from public.lotes where id = '00000000-0000-4000-8000-000000000712')
    and exists (select 1 from public.audit_log
      where tabla = 'lotes' and registro_id = '00000000-0000-4000-8000-000000000712'
        and rpc = 'corregir_registro' and motivo = 'la apertura real fue el día 11'),
    '(T25i): corrección de fecha con motivo trazado en audit, sin edición silenciosa');
end $$;

-- ---------- T26: asignar_lote_a_produccion ----------
select pg_temp.chk_error(
  $$select public.asignar_lote_a_produccion(
      '00000000-0000-4000-8000-000000000721', date '2026-06-10',
      '00000000-0000-4000-8000-000000000701', '00000000-0000-4000-8000-000000000714', 'sistema')$$,
  'lote_de_otro_ingrediente', '(T26a): lote de otro ingrediente, rechazado');
select pg_temp.chk_error(
  $$select public.asignar_lote_a_produccion(
      '00000000-0000-4000-8000-000000000721', date '2026-06-10',
      '00000000-0000-4000-8000-000000000701', '00000000-0000-4000-8000-000000000713', 'sistema')$$,
  'lote_nunca_abierto', '(T26b): lote nunca abierto, falla siempre');
select pg_temp.chk_error(
  $$select public.asignar_lote_a_produccion(
      '00000000-0000-4000-8000-000000000721', date '2026-06-05',
      '00000000-0000-4000-8000-000000000701', '00000000-0000-4000-8000-000000000712', 'sistema')$$,
  'lote_fuera_de_vigencia', '(T26c): fuera de vigencia sin forzar, rechazado con aviso');
do $$
declare r jsonb; r2 jsonb;
begin
  -- Forzar fuera de vigencia: se asigna con aviso (el motor lo anotará)
  r := public.asignar_lote_a_produccion(
    '00000000-0000-4000-8000-000000000721', date '2026-06-05',
    '00000000-0000-4000-8000-000000000701', '00000000-0000-4000-8000-000000000712',
    'sistema', true);
  perform pg_temp.chk(
    (r->'avisos') @> '[{"aviso":"fuera_de_vigencia"}]'
    and (select count(*) from public.produccion_lotes
          where producto_id = '00000000-0000-4000-8000-000000000721'
            and fecha = date '2026-06-05' and anulada_en is null) = 1,
    '(T26d): forzar asigna igualmente y devuelve el aviso');
  -- Sustitución sin motivo → error tipado; con motivo → anulación + fila nueva
  begin
    perform public.asignar_lote_a_produccion(
      '00000000-0000-4000-8000-000000000721', date '2026-06-05',
      '00000000-0000-4000-8000-000000000701', '00000000-0000-4000-8000-000000000711',
      'sistema', true);
    raise exception 'FAIL (T26e): sustituir sin motivo no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('motivo_obligatorio:' in sqlerrm) <> 1 then
      raise exception 'FAIL (T26e): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (T26e): sustituir una asignación activa sin motivo, rechazado';
  r2 := public.asignar_lote_a_produccion(
    '00000000-0000-4000-8000-000000000721', date '2026-06-05',
    '00000000-0000-4000-8000-000000000701', '00000000-0000-4000-8000-000000000711',
    'sistema', true, 'me equivoqué de lote');
  perform pg_temp.chk(
    (select count(*) from public.produccion_lotes
      where producto_id = '00000000-0000-4000-8000-000000000721'
        and fecha = date '2026-06-05' and anulada_en is null) = 1
    and (select motivo_anulacion = 'me equivoqué de lote'
           from public.produccion_lotes where id = (r2->>'anulada_anterior')::uuid)
    and (r2->>'anulada_anterior')::uuid = (r->>'asignacion_id')::uuid,
    '(T26f): la corrección anula la anterior (motivo trazado) y conserva el histórico encadenado');
  -- Aviso blando de BOM: la sal no está en la receta del producto
  r := public.asignar_lote_a_produccion(
    '00000000-0000-4000-8000-000000000721', date '2026-06-05',
    '00000000-0000-4000-8000-000000000702', '00000000-0000-4000-8000-000000000714',
    'sistema');
  perform pg_temp.chk(
    (r->'avisos') @> '[{"aviso":"ingrediente_fuera_de_bom"}]'
    and (r->>'asignacion_id') is not null,
    '(T26g): ingrediente fuera del BOM avisa pero no bloquea');
end $$;

-- ---------- Tenant cruzado: nada de otro obrador es alcanzable ----------
-- ⚠ ESTE BLOQUE CAMBIÓ CON LA MIGRACIÓN 037, y conviene saber por qué antes de
-- leerlo. Hasta la 037 este test hacía UNA cosa: fijaba `app.tenant_id` a un
-- obrador que no es el del perfil y comprobaba que `abrir_lote` devolvía
-- `lote_no_encontrado`. Con `perfiles.activo` subido a `fn_rpc_contexto`, ese
-- contexto incoherente (perfil del obrador A declarando ser del B) muere ANTES,
-- en el embudo, con `perfil_inactivo`. **La intención del test no se pierde:
-- se refuerza** — ahora se comprueban las DOS defensas por separado, que son
-- cosas distintas:
--   (1) el embudo rechaza un perfil que no es de ese obrador (037). Esto es lo
--       que de verdad importa: `current_tenant_id()` se puede alimentar del GUC
--       `app.tenant_id`, y las RPC validan cada fila contra ÉL, así que sin
--       atar el obrador declarado al perfil identificado el aislamiento
--       dependería de que nadie pudiera fijar ese GUC.
--   (2) la validación por fila de siempre (D22) sigue en pie: un perfil
--       COHERENTE de otro obrador tampoco alcanza un lote del obrador 1.
do $$
declare tB constant uuid := '00000000-0000-4000-8000-0000000000ff';
        pB constant uuid := '00000000-0000-4000-8000-0000000000fe';
begin
  -- (1) contexto incoherente: perfil del obrador 1 diciendo ser del B.
  perform set_config('app.tenant_id', tB::text, true);
  begin
    perform public.abrir_lote('00000000-0000-4000-8000-000000000713', date '2026-06-11', 'sistema');
    raise exception 'FAIL (tenant-1): abrir un lote declarando otro obrador no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('perfil_inactivo:' in sqlerrm) <> 1 then
      raise exception 'FAIL (tenant-1): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (tenant-1): el embudo rechaza un perfil que no es de el obrador declarado (037)';

  -- (2) contexto COHERENTE de otro obrador: ahora manda la validación por fila.
  insert into public.tenants (id, nombre, slug) values (tB, 'Obrador B rpcs_lotes', 'obrador-b-rpcs-lotes');
  insert into public.perfiles (id, tenant_id, nombre, rol) values (pB, tB, 'Operadora B', 'operadora');
  perform set_config('app.perfil_id', pB::text, true);
  begin
    perform public.abrir_lote('00000000-0000-4000-8000-000000000713', date '2026-06-11', 'sistema');
    raise exception 'FAIL (tenant-2): abrir un lote de otro obrador no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('lote_no_encontrado:' in sqlerrm) <> 1 then
      raise exception 'FAIL (tenant-2): error inesperado «%»', sqlerrm;
    end if;
  end;
  perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
  perform set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);
  raise notice 'PASS (tenant-2): las RPCs no alcanzan lotes de otro tenant (validacion explicita por fila, D22)';
end $$;

rollback;
\echo '=== Suite RPCs de lotes: todos los tests PASS (fixtures revertidos) ==='

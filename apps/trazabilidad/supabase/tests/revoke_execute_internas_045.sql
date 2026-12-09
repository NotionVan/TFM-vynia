-- ============================================================
-- Suite de la 045 (20261027120000_revoke_execute_internas_2.sql).
--
-- Dos direcciones, como en la 040:
--   1. lo que la 045 cierra: ninguna de sus 30 `fn_*` es ejecutable por anon ni por
--      authenticated (ni por public);
--   2. lo que NO debe cerrar: las que corren con los permisos de quien escribe
--      siguen ejecutables por authenticated. Si alguien metiera una de éstas en la
--      lista, la web seguiría «funcionando» hasta el primer INSERT directo de Elena.
-- El resto de la suite (recepciones, lotes, APPCC…) ejerce de verdad los caminos
-- que escriben como authenticated: si la 045 rompiera uno, cae allí.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite 045: EXECUTE de funciones internas ==='

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

do $$
declare
  cerradas constant text[] := array[
    'fn_alias_valida', 'fn_append_only', 'fn_audit', 'fn_aviso_entrega_solo',
    'fn_bom_dos_niveles', 'fn_cierre_manual_guardas', 'fn_cierres_inmutabilidad',
    'fn_elaboracion_lotes_insert', 'fn_insert_solo_rpc', 'fn_lotes_inmutabilidad',
    'fn_mapeos_endurecidos', 'fn_mapeos_tenant_coherente',
    'fn_pedidos_nombres_descartados_guarda', 'fn_pedidos_ref_canonica',
    'fn_recepcion_fotos_solo_borrador', 'fn_recepcion_lineas_inmutabilidad',
    'fn_recepciones_inmutabilidad', 'fn_receta_lineas_endurecidas',
    'fn_receta_retirada_desactiva_mapeos', 'fn_recetas_endurecidas',
    'fn_registro_confirmado_inmutable', 'fn_slug_inmutable', 'fn_slug_por_defecto',
    'fn_encolar_aviso_correccion', 'fn_informes_fijados_en', 'fn_linea_atada',
    'fn_lock_lotes', 'fn_lote_interno', 'fn_motivo_util', 'fn_validar_fechas_lote'];
  -- Solo las que tienen prueba directa de que authenticated las necesita: fn_rpc_activa la
  -- llama el trigger de recepcion_lineas, que la web escribe directamente; las otras tienen un
  -- `grant ... to authenticated` explícito en su migración. (fn_rpc_contexto NO va aquí: la 040
  -- se lo revocó a authenticated a propósito.)
  abiertas constant text[] := array[
    'fn_rpc_activa', 'fn_normalizar', 'fn_hoy_local', 'fn_dia_local', 'fn_perfil_actual'];
  cuales text;
  n integer;
  total integer;
begin
  select count(*) into total
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = any (cerradas);
  perform pg_temp.chk(total >= 30, format('045-1a: las 30 funciones de la lista existen (%s firmas)', total));

  select count(*) into n
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = any (cerradas)
     and (has_function_privilege('authenticated', p.oid, 'execute')
          or has_function_privilege('anon', p.oid, 'execute'));
  perform pg_temp.chk(n = 0, format('045-1b: ni anon ni authenticated ejecutan ninguna de las 30 (%s abiertas)', n));

  select count(*), string_agg(p.oid::regprocedure::text, ', ') into n, cuales
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = any (abiertas)
     and not has_function_privilege('authenticated', p.oid, 'execute');
  perform pg_temp.chk(n = 0, format('045-2a: las que corren como quien escribe siguen abiertas para authenticated (cerradas: %s)', coalesce(cuales, 'ninguna')));
end $$;

-- ============================================================
-- El ROLLBACK de la 041 (supabase/rollbacks/20261023130000_..._rollback.sql)
-- se ejecuta limpio sobre una base con la 041 aplicada y la deja como antes:
-- sin validador, sin fn_dia_local, y las cinco funciones tocadas con su cuerpo
-- anterior (ninguna llama ya al validador).
--
-- Todo dentro de una transacción con ROLLBACK final (el DDL de Postgres es
-- transaccional): ni el rollback ni sus efectos quedan en la base de la suite.
-- Cuando exista la 042 (restricción de exclusión que usa btree_gist), el
-- `drop extension` del rollback fallará a propósito: este test tendrá que
-- aplicar antes el rollback de la 042.
-- ============================================================
\set ON_ERROR_STOP on
\echo '=== Rollback de la 041 ==='

begin;

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

select pg_temp.chk(
  exists (select 1 from pg_proc where proname = 'fn_validar_fechas_lote')
  and exists (select 1 from pg_proc where proname = 'fn_dia_local')
  and exists (select 1 from pg_extension where extname = 'btree_gist'),
  '(rb-0): antes del rollback la 041 está aplicada (validador, fn_dia_local y btree_gist)');

\ir ../rollbacks/20261023130000_validaciones_fechas_lote_rollback.sql

select pg_temp.chk(
  not exists (select 1 from pg_proc where proname in ('fn_validar_fechas_lote', 'fn_dia_local'))
  and not exists (select 1 from pg_extension where extname = 'btree_gist'),
  '(rb-1): el rollback borra el validador, fn_dia_local y btree_gist');
select pg_temp.chk(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('abrir_lote', 'corregir_fechas_lote', 'corregir_linea_recepcion', 'corregir_cabecera_recepcion')
      and p.prosrc not like '%fn_validar_fechas_lote%') = 4,
  '(rb-2): las cuatro RPC dejan de llamar al validador');
select pg_temp.chk(
  (select prosrc from pg_proc where proname = 'fn_hoy_local') like '%Europe/Madrid%'
  and (select prosrc from pg_proc where proname = 'fn_hoy_local') not like '%fn_dia_local%',
  '(rb-3): fn_hoy_local vuelve a su cuerpo original');
select pg_temp.chk(
  (select count(*) from pg_proc p
    where p.proname in ('abrir_lote', 'corregir_fechas_lote', 'corregir_linea_recepcion', 'corregir_cabecera_recepcion')
      and has_function_privilege('authenticated', p.oid, 'EXECUTE')
      and has_function_privilege('service_role', p.oid, 'EXECUTE')
      and not has_function_privilege('anon', p.oid, 'EXECUTE')) = 4,
  '(rb-4): los permisos de las cuatro RPC no cambian');
select pg_temp.chk(
  not exists (select 1 from pg_proc where proname = 'fn_hoy_local'
               and obj_description(oid, 'pg_proc') like '%041%')
  and (select obj_description(oid, 'pg_proc') from pg_proc where proname = 'abrir_lote') like 'T25 (036)%',
  '(rb-5): los comentarios vuelven al texto anterior');

rollback;
\echo '=== Rollback de la 041: todos los tests PASS (revertido) ==='

-- ============================================================
-- 045 — Barrido del EXECUTE de funciones internas `fn_*` (segunda parte de la 039).
--
-- Origen: medido el 17-oct-2026 sobre una base con todas las migraciones, 43 de
-- las 48 funciones `fn_*` del esquema public tenían EXECUTE para `authenticated`:
-- Supabase concede por defecto toda función nueva a anon y authenticated, y los
-- `revoke` del repo solían olvidarse de ese rol. La 039 cerró las dos que pedía la
-- revisión (fn_motivo_util y fn_rol_jwt). Ésta cierra las que se pueden cerrar sin
-- romper nada. Una `fn_*` con EXECUTE para authenticated es un endpoint
-- `/rest/v1/rpc/fn_...` de PostgREST que nadie diseñó como tal.
--
-- QUÉ SE REVOCA Y QUÉ NO (análisis estático de las 44 migraciones, 27-oct-2026).
-- Se revoca a public, anon y authenticated (service_role y el owner no se tocan):
--   · las funciones de TRIGGER: PostgreSQL comprueba EXECUTE al crear el trigger,
--     no al dispararlo, así que dejan de ser endpoints sin dejar de funcionar;
--   · las que solo se llaman desde dentro de una SECURITY DEFINER (ahí corren
--     con los permisos del owner).
-- Se CONSERVAN las que se ejecutan con los permisos de quien escribe: las que
-- llama un trigger o una función SECURITY INVOKER (por ejemplo, fn_rpc_activa
-- desde el trigger de recepcion_lineas, que authenticated puede escribir
-- directamente) y las que aparecen en un DEFAULT, un CHECK o un índice. Ese lado
-- es conservador a propósito: ante la duda se conserva, porque un revoke de más
-- deja a Elena sin poder trabajar y uno de menos solo deja un endpoint inútil.
--
-- Ninguna `fn_*` aparece en políticas RLS, vistas, la web (`.rpc(...)`) ni las
-- Edge Functions (comprobado con grep el 27-oct).
--
-- Por nombre y sin firmas: el bloque recorre pg_proc, así que una sobrecarga o un
-- cambio de argumentos no deja ninguna fuera, y un nombre que ya no exista no
-- rompe la migración.
--
-- Sin tablas ni índices: solo privilegios. No necesita ventana.
-- ROLLBACK: `grant execute on function <f> to authenticated` de las que hiciera falta.
-- ============================================================

do $$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = any (array[
         -- funciones de trigger
         'fn_alias_valida', 'fn_append_only', 'fn_audit', 'fn_aviso_entrega_solo',
         'fn_bom_dos_niveles', 'fn_cierre_manual_guardas', 'fn_cierres_inmutabilidad',
         'fn_elaboracion_lotes_insert', 'fn_insert_solo_rpc', 'fn_lotes_inmutabilidad',
         'fn_mapeos_endurecidos', 'fn_mapeos_tenant_coherente',
         'fn_pedidos_nombres_descartados_guarda', 'fn_pedidos_ref_canonica',
         'fn_recepcion_fotos_solo_borrador', 'fn_recepcion_lineas_inmutabilidad',
         'fn_recepciones_inmutabilidad', 'fn_receta_lineas_endurecidas',
         'fn_receta_retirada_desactiva_mapeos', 'fn_recetas_endurecidas',
         'fn_registro_confirmado_inmutable', 'fn_slug_inmutable', 'fn_slug_por_defecto',
         -- solo se llaman desde dentro de una SECURITY DEFINER
         'fn_encolar_aviso_correccion', 'fn_informes_fijados_en', 'fn_linea_atada',
         'fn_lock_lotes', 'fn_lote_interno', 'fn_motivo_util', 'fn_validar_fechas_lote'
       ])
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
end $$;

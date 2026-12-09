-- ============================================================
-- Auditoría de rendimiento (backend) — 24-sep-2026
--
-- Dos cambios ADITIVOS, sin tocar semántica (mismos resultados, mismas
-- políticas):
--
-- A) RLS: las políticas que llaman a public.current_tenant_id() / auth.uid()
--    en `using`/`with check` se reescriben para envolver la función en un
--    subselect — `tenant_id = (select public.current_tenant_id())` — el
--    patrón recomendado por Postgres/Supabase para que el planificador trate
--    la llamada como un InitPlan (una vez por sentencia) en vez de
--    reevaluarla fila a fila. Con `alter policy` no hay ventana sin política.
--    Se tocan exactamente las políticas que enumera la auditoría: TODAS las
--    `aislamiento_tenant` (bucle 001 + las añadidas después), las tres de
--    `storage.objects` y `perfiles.perfil_propio`. `tenants.tenant_propio`
--    queda fuera de este cambio (no estaba en el encargo).
--
-- B) Índices en FKs de tablas que crecen sin fin: `pedidos_ref(producto_id)`,
--    `pedidos_ref(sync_run_id)`, `sync_runs(tenant_id)`, `receta_lineas(receta_id)`.
--    Ninguna tenía ya un índice que los cubriera como columna líder.
--
-- (El tercer cambio de la auditoría, `fn_informe_payload` calculando
-- trazabilidad_produccion una sola vez, va en la migración siguiente,
-- 20260924100100_informe_payload_una_sola_trazabilidad.sql.)
-- ============================================================

-- ---------- A) RLS: subselect para InitPlan ----------
do $$
declare t text;
begin
  foreach t in array array[
    -- bucle original (20260707090300_rls.sql)
    'perfiles','identidades_telegram','api_keys',
    'proveedores','ingredientes','alias','productos','producto_mapeos',
    'receta_pdfs','recetas','receta_lineas',
    'recepciones','recepcion_lineas','recepcion_fotos','lotes',
    'elaboraciones','elaboracion_lotes',
    'cierres_dia','producciones','produccion_lotes',
    'pedidos_ref','sync_runs','informes_generados','audit_log',
    -- añadidas en migraciones posteriores, mismo patrón `aislamiento_tenant`
    'fichas_tecnicas','registros_appcc','cierre_lineas_descartadas','pedidos_nombres_descartados']
  loop
    execute format($f$
      alter policy aislamiento_tenant on public.%I
        using (tenant_id = (select public.current_tenant_id()))
        with check (tenant_id = (select public.current_tenant_id()))$f$, t);
  end loop;
end $$;

alter policy perfil_propio on public.perfiles
  using (user_id = (select auth.uid()));

alter policy fotos_select_tenant on storage.objects
  using (
    bucket_id = 'fotos'
    and split_part(name, '/', 1) = (select public.current_tenant_id())::text
  );

alter policy fotos_insert_tenant on storage.objects
  with check (
    bucket_id = 'fotos'
    and split_part(name, '/', 1) = (select public.current_tenant_id())::text
  );

-- La política `historico_select_tenant` pertenece al módulo del histórico de otro sistema, que no
-- se publica en esta copia: en un proyecto nuevo no existe y el ALTER fallaba, parando todas las
-- migraciones siguientes. Se aplica solo si existe (en el obrador real sigue aplicándose igual).
do $$
begin
  if exists (select 1 from pg_policies
              where schemaname = 'storage' and tablename = 'objects'
                and policyname = 'historico_select_tenant') then
    alter policy historico_select_tenant on storage.objects
      using (
        bucket_id = 'historico'
        and split_part(name, '/', 1) = (select public.current_tenant_id())::text
      );
  end if;
end $$;

-- ---------- B) Índices en FKs de tablas que crecen ----------
create index if not exists pedidos_ref_producto_id_idx on public.pedidos_ref (producto_id);
create index if not exists pedidos_ref_sync_run_id_idx on public.pedidos_ref (sync_run_id);
create index if not exists sync_runs_tenant_id_idx     on public.sync_runs (tenant_id);
create index if not exists receta_lineas_receta_id_idx on public.receta_lineas (receta_id);

-- ============================================================
-- 001 (4/5) — RLS: aislamiento por tenant en TODAS las tablas
-- Fuente normativa: docs/esquema-001.md §9 (T04, APROBADO 2026-07-07)
-- ============================================================

do $$
declare t text;
begin
  foreach t in array array[
    'perfiles','identidades_telegram','api_keys',
    'proveedores','ingredientes','alias','productos','producto_mapeos',
    'receta_pdfs','recetas','receta_lineas',
    'recepciones','recepcion_lineas','recepcion_fotos','lotes',
    'elaboraciones','elaboracion_lotes',
    'cierres_dia','producciones','produccion_lotes',
    'pedidos_ref','sync_runs','informes_generados','audit_log']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format($f$
      create policy aislamiento_tenant on public.%I
        for all
        using (tenant_id = public.current_tenant_id())
        with check (tenant_id = public.current_tenant_id())$f$, t);
  end loop;
end $$;

alter table public.tenants enable row level security;
create policy tenant_propio on public.tenants
  for select using (id = public.current_tenant_id());

-- Bootstrap: un usuario recién logueado debe poder leer su propio perfil
create policy perfil_propio on public.perfiles
  for select using (user_id = auth.uid());

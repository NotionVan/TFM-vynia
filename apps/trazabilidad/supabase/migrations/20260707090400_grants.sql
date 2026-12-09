-- ============================================================
-- 001 (5/5) — GRANTS. CRITERIO CERRADO en §3.7 / D6 (docs/esquema-001.md):
-- el grant es la barrera real contra el spoofing del GUC app.rpc — no una
-- cortesía sobre el trigger. El §9 del doc deja el detalle a T10–T12; esta
-- migración lo materializa con el mínimo que el criterio exige:
--
--   authenticated: SELECT general bajo RLS; INSERT/UPDATE solo en borradores
--     (recepciones, recepcion_lineas, recepcion_fotos, cierres_dia) y catálogo
--     (clase D); NINGÚN privilegio de escritura sobre clases A/B/C nacidas
--     confirmadas ni sobre las tablas que solo escriben RPCs: quien fije
--     set_config('app.rpc', ...) a mano debe fallar por permisos, no solo por trigger.
--   audit_log: sin INSERT directo para clientes (escribe fn_audit, SECURITY DEFINER).
--   anon: nada.
--   service_role: acceso completo (operativa de plataforma; no lo usan bot ni sync — §7).
--   FORCE ROW LEVEL SECURITY: se decide en T10 tabla a tabla (abierto §12).
-- ============================================================

-- Punto de partida limpio: ningún privilegio implícito para clientes.
revoke all on all tables in schema public from anon, authenticated;

grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Lectura general bajo RLS (todas las tablas F1).
grant select on
  public.tenants, public.perfiles, public.identidades_telegram, public.api_keys,
  public.proveedores, public.ingredientes, public.alias, public.productos,
  public.producto_mapeos, public.receta_pdfs, public.recetas, public.receta_lineas,
  public.recepciones, public.recepcion_lineas, public.recepcion_fotos, public.lotes,
  public.elaboraciones, public.elaboracion_lotes, public.cierres_dia,
  public.producciones, public.produccion_lotes, public.pedidos_ref, public.sync_runs,
  public.informes_generados, public.audit_log
to authenticated;

-- Borradores: zona de trabajo editable (la frontera borrador/confirmado la imponen
-- los triggers de la 3/5; el DELETE de líneas/fotos solo es legal en borrador).
grant insert, update on public.recepciones, public.cierres_dia to authenticated;
grant insert, update, delete on public.recepcion_lineas, public.recepcion_fotos to authenticated;

-- Catálogo (clase D) con audit normal (§3.6).
grant insert, update on
  public.perfiles, public.identidades_telegram, public.api_keys,
  public.proveedores, public.ingredientes, public.productos, public.producto_mapeos
to authenticated;
-- alias: la única tabla de F1 con DELETE permitido (§3.6).
grant insert, update, delete on public.alias to authenticated;
-- recetas/receta_lineas: clase D hasta la validación (los triggers congelan después);
-- el DELETE de líneas solo es legal en borrador de receta (trigger).
grant insert, update on public.recetas to authenticated;
grant insert, update, delete on public.receta_lineas to authenticated;
-- receta_pdfs: clase E operativa (pipeline T36 bajo auth de FUND).
grant insert, update on public.receta_pdfs to authenticated;

-- Clases A/B/C nacidas confirmadas y tablas de escritura exclusiva por RPC
-- (lotes, elaboraciones, elaboracion_lotes, producciones, produccion_lotes,
--  informes_generados, pedidos_ref, sync_runs, audit_log, tenants):
-- SIN grants de escritura para authenticated — solo las RPCs SECURITY DEFINER
-- (propiedad del owner) atraviesan. Test de spoofing en la suite (T15).

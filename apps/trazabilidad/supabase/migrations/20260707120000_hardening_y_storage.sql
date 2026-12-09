-- ============================================================
-- 002 — Hardening pendiente de T12 + Storage de fotos (T13)
-- Fuente normativa: docs/esquema-001.md §2 (matriz: Storage es de FUND,
-- rutas {tenant_id}/…, sin DELETE ni overwrite), §3.7/D6 (grants como
-- barrera real) y §12 (límites de peso de fotos → T13).
--
-- A) Resuelve los advisors de seguridad de Supabase:
--    - 0011 function_search_path_mutable (20 funciones de la 001)
--    - 0028 anon_security_definer_function_executable (3 funciones)
--    - 0029 authenticated_...: solo fn_audit; current_tenant_id y
--      fn_perfil_actual DEBEN seguir ejecutables por authenticated
--      porque las políticas RLS de la 001 (aislamiento_tenant) se
--      evalúan con los privilegios de quien consulta.
-- B) Bucket privado `fotos` + RLS por prefijo de tenant en storage.objects.
-- ============================================================

-- ---------- A.1 — search_path fijado en TODAS las funciones propias ----------
-- Los cuerpos de la 001 ya cualifican cada referencia (public.*, extensions.*,
-- auth.*; lo demás es pg_catalog, siempre implícito), así que se fijan a ''
-- sin reescribir ningún cuerpo.
--
-- EXCEPCIÓN deliberada: fn_normalizar y fn_slug usan la forma de UN argumento
-- de unaccent(), que resuelve el DICCIONARIO 'unaccent' vía search_path en
-- tiempo de ejecución; con '' fallarían ("text search dictionary does not
-- exist"). Se fijan a `extensions` (donde vive el diccionario), que sigue
-- siendo un search_path inmutable a ojos del linter.

alter function public.current_tenant_id()                  set search_path = '';
alter function public.fn_perfil_actual()                   set search_path = '';
alter function public.fn_rpc_activa(text[])                set search_path = '';
alter function public.fn_audit()                           set search_path = '';
alter function public.fn_append_only()                     set search_path = '';
alter function public.fn_insert_solo_rpc()                 set search_path = '';
alter function public.fn_registro_confirmado_inmutable()   set search_path = '';
alter function public.fn_lotes_inmutabilidad()             set search_path = '';
alter function public.fn_recepciones_inmutabilidad()       set search_path = '';
alter function public.fn_recepcion_lineas_inmutabilidad()  set search_path = '';
alter function public.fn_recepcion_fotos_solo_borrador()   set search_path = '';
alter function public.fn_cierres_inmutabilidad()           set search_path = '';
alter function public.fn_bom_dos_niveles()                 set search_path = '';
alter function public.fn_recetas_endurecidas()             set search_path = '';
alter function public.fn_receta_lineas_endurecidas()       set search_path = '';
alter function public.fn_mapeos_endurecidos()              set search_path = '';
alter function public.fn_alias_valida()                    set search_path = '';
alter function public.fn_elaboracion_lotes_insert()        set search_path = '';
alter function public.fn_slug_por_defecto()                set search_path = '';
alter function public.fn_slug_inmutable()                  set search_path = '';
alter function public.fn_pedidos_ref_canonica()            set search_path = '';

alter function public.fn_normalizar(text)                  set search_path = extensions;
alter function public.fn_slug(text)                        set search_path = extensions;

-- ---------- A.2 — EXECUTE de las SECURITY DEFINER ----------
-- El default de Postgres concede EXECUTE a PUBLIC: para que la revocación a
-- anon sea real hay que revocar a PUBLIC y devolver el grant a quien toca.
--
-- current_tenant_id / fn_perfil_actual: las políticas RLS de la 001 las
-- evalúan con los privilegios del consultante → authenticated CONSERVA EXECUTE.
revoke execute on function public.current_tenant_id() from public, anon;
grant  execute on function public.current_tenant_id() to authenticated, service_role;

revoke execute on function public.fn_perfil_actual() from public, anon;
grant  execute on function public.fn_perfil_actual() to authenticated, service_role;

-- fn_audit: función de trigger — al dispararse NO se comprueba el EXECUTE del
-- invocador (solo se exige al crear el trigger), así que puede revocarse
-- también a authenticated sin romper el audit.
revoke execute on function public.fn_audit() from public, anon, authenticated;

-- ---------- B — Storage (T13): bucket privado `fotos` ----------
insert into storage.buckets (id, name, public)
values ('fotos', 'fotos', false)
on conflict do nothing;

-- Límite de peso y tipos permitidos (§12: límites de fotos → T13), solo si la
-- versión del schema storage ya trae las columnas.
do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'storage' and table_name = 'buckets'
       and column_name = 'file_size_limit') then
    update storage.buckets
       set file_size_limit    = 10485760,  -- 10 MB
           allowed_mime_types = array['image/jpeg','image/png','image/webp','application/pdf']
     where id = 'fotos';
  end if;
end $$;

-- RLS por prefijo de tenant (convención de ruta: {tenant_id}/...).
-- Solo SELECT e INSERT para authenticated: las fotos son evidencia de
-- compliance (clase B) — sin UPDATE (overwrite) ni DELETE, para nadie con JWT.
-- El service_role / Edge Functions saltan RLS: no necesitan política.
create policy fotos_select_tenant on storage.objects
  for select to authenticated
  using (
    bucket_id = 'fotos'
    and split_part(name, '/', 1) = public.current_tenant_id()::text
  );

create policy fotos_insert_tenant on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'fotos'
    and split_part(name, '/', 1) = public.current_tenant_id()::text
  );

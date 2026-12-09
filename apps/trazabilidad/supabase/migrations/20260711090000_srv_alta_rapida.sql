-- ============================================================
-- 015 — SRV ALTA RÁPIDA (feedback de Elena: crear ingredientes desde el bot)
--
-- Superficie EXCLUSIVA de las Edge Functions (service_role), convenciones de
-- la 009: el bot llama a la Edge Function `alta-rapida` con su api_key y la
-- función resuelve tenant + perfil (srv_resolver_api_key) antes de tocar BD.
-- Reutiliza public.alta_rapida (008/T28): mismas validaciones (nombre no
-- vacío, productos prohibidos por D11), mismo aprendizaje de alias, misma
-- reactivación por conflicto de nombre.
-- ============================================================

create or replace function public.srv_alta_rapida(
  p_tenant         uuid,
  p_perfil         uuid,
  p_tipo           public.tipo_entidad_alias,
  p_nombre         text,
  p_texto_original text default null,
  p_refrigerado    boolean default false,
  p_canal          public.canal_captura default 'bot')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.fn_srv_contexto(p_tenant, p_perfil, p_canal, 'srv_alta_rapida');
  return public.alta_rapida(p_tipo, p_nombre, p_texto_original, p_refrigerado, p_canal);
end $$;

revoke all on function
  public.srv_alta_rapida(uuid, uuid, public.tipo_entidad_alias, text, text, boolean, public.canal_captura)
  from public, anon, authenticated;
grant execute on function
  public.srv_alta_rapida(uuid, uuid, public.tipo_entidad_alias, text, text, boolean, public.canal_captura)
  to service_role;

comment on function public.srv_alta_rapida(uuid, uuid, public.tipo_entidad_alias, text, text, boolean, public.canal_captura) is
  'Alta rápida de ingrediente/proveedor para el bot (vía Edge Function alta-rapida). Solo service_role.';

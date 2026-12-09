-- ============================================================
-- 016 — CREAR RECETA MANUAL (feedback de Elena)
--
-- Alta de una receta en BORRADOR sin PDF: nombre + tipo (+ rendimiento).
-- Mismo circuito que crear_receta_desde_pdf (012): las líneas se editan en
-- la web (grant clase D) y validar_receta congela. Superficie WEB
-- (authenticated): tenant/perfil del JWT; slug con fn_slug, congelado (D11).
-- ============================================================

create or replace function public.crear_receta_manual(
  p_nombre      text,
  p_tipo        public.tipo_receta default 'final',
  p_rendimiento text default null,
  p_canal       public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  v_nombre text := trim(coalesce(p_nombre, ''));
  rid uuid;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  if v_nombre = '' then
    raise exception 'nombre_vacio: la receta necesita un nombre';
  end if;
  if exists (select 1 from public.recetas
              where tenant_id = t and nombre = v_nombre and corregida_por is null) then
    raise exception 'receta_duplicada: ya existe una receta vigente con ese nombre';
  end if;

  insert into public.recetas (tenant_id, nombre, slug, tipo, rendimiento)
  values (t, v_nombre, public.fn_slug(v_nombre), p_tipo,
          nullif(trim(coalesce(p_rendimiento, '')), ''))
  returning id into rid;

  return jsonb_build_object('receta_id', rid, 'nombre', v_nombre,
    'tipo', p_tipo, 'estado', 'borrador');
end $$;

revoke all on function
  public.crear_receta_manual(text, public.tipo_receta, text, public.canal_captura)
  from public, anon;
grant execute on function
  public.crear_receta_manual(text, public.tipo_receta, text, public.canal_captura)
  to authenticated, service_role;

comment on function public.crear_receta_manual(text, public.tipo_receta, text, public.canal_captura) is
  'Alta manual de receta en borrador (sin PDF); líneas y validación por el circuito de 012.';

-- ============================================================
-- 017 — NOMBRE/SLUG DE RECETA REUTILIZABLES TRAS DESCARTAR (bug Brookie)
--
-- descartar_receta_borrador desactiva (activa=false), pero los índices únicos
-- «vigentes» solo excluían corregida_por, así que el nombre y el slug quedaban
-- secuestrados por la receta descartada (caso real: Elena descarta el
-- borrador vacío «Brookie» y no puede volver a crearlo). Vigente = sin
-- corrección Y activa. La fila descartada se conserva (historial/audit).
-- ============================================================

drop index if exists public.recetas_nombre_vigente;
create unique index recetas_nombre_vigente
  on public.recetas (tenant_id, nombre) where corregida_por is null and activa;

drop index if exists public.recetas_slug_vigente;
create unique index recetas_slug_vigente
  on public.recetas (tenant_id, slug) where corregida_por is null and activa;

-- El pre-chequeo de crear_receta_manual (016), alineado con el índice.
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
              where tenant_id = t and nombre = v_nombre
                and corregida_por is null and activa) then
    raise exception 'receta_duplicada: ya existe una receta vigente con ese nombre';
  end if;

  insert into public.recetas (tenant_id, nombre, slug, tipo, rendimiento)
  values (t, v_nombre, public.fn_slug(v_nombre), p_tipo,
          nullif(trim(coalesce(p_rendimiento, '')), ''))
  returning id into rid;

  return jsonb_build_object('receta_id', rid, 'nombre', v_nombre,
    'tipo', p_tipo, 'estado', 'borrador');
end $$;

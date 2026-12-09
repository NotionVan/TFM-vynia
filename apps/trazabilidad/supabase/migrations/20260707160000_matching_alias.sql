-- ============================================================
-- 005 — SERVICIO UNIFICADO DE MATCHING + ALIAS (T18)
--
-- match_entidad(tipo, texto): unaccent + pg_trgm + alias aprendidos, por tipo
-- (ingrediente | proveedor | producto). Consumidores: recepción (T06/T27),
-- recetario (T37) y lotes/bot (T67) — un solo servicio, una sola tabla de alias.
--
-- Reglas (plan T18):
--   · Solo un ALIAS confirmado resuelve automático (score 1). El matching
--     difuso devuelve candidatos con score; NUNCA auto-resuelve ni auto-crea.
--   · Bajo el umbral → resultado 'nuevo' (payload para el alta rápida T28).
--   · SECURITY INVOKER: RLS del llamante; solo entidades activas.
-- ============================================================

create or replace function public.match_entidad(
  p_tipo  public.tipo_entidad_alias,
  p_texto text)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  norm text := public.fn_normalizar(p_texto);
  alias_hit record;
  candidatos jsonb;
  umbral constant real := 0.3;   -- bajo esto, un parecido no es un candidato
begin
  if coalesce(trim(norm), '') = '' then
    return jsonb_build_object('resultado', 'nuevo', 'candidatos', '[]'::jsonb);
  end if;

  -- 1) Alias aprendido: resolución automática (la única).
  select a.entidad_id,
         case a.tipo
           when 'ingrediente' then (select i.nombre from public.ingredientes i where i.id = a.entidad_id)
           when 'proveedor'   then (select pv.nombre from public.proveedores pv where pv.id = a.entidad_id)
           when 'producto'    then (select pr.nombre from public.productos pr where pr.id = a.entidad_id)
         end as nombre
    into alias_hit
    from public.alias a
   where a.tipo = p_tipo and a.texto_normalizado = norm;
  if found then
    return jsonb_build_object('resultado', 'alias',
      'entidad_id', alias_hit.entidad_id, 'nombre', alias_hit.nombre, 'score', 1.0);
  end if;

  -- 2) Candidatos difusos por similitud trigram sobre el nombre normalizado.
  --    El match exacto de nombre sale con score 1.0 como primer candidato,
  --    pero sigue siendo un candidato: confirmar es humano (T06).
  with universo as (
    select i.id, i.nombre from public.ingredientes i
     where p_tipo = 'ingrediente' and i.activo
    union all
    select pv.id, pv.nombre from public.proveedores pv
     where p_tipo = 'proveedor' and pv.activo
    union all
    select pr.id, pr.nombre from public.productos pr
     where p_tipo = 'producto' and pr.activo
  ),
  puntuados as (
    select u.id, u.nombre,
           greatest(
             extensions.similarity(public.fn_normalizar(u.nombre), norm),
             -- similitud de palabra: "harina" debe encontrar "Harina de arroz"
             extensions.word_similarity(norm, public.fn_normalizar(u.nombre))
           )::numeric(4,3) as score
      from universo u
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'entidad_id', p.id, 'nombre', p.nombre, 'score', p.score)
           order by p.score desc, p.nombre), '[]'::jsonb)
    into candidatos
    from (select * from puntuados where score >= umbral
           order by score desc, nombre limit 5) p;

  if candidatos = '[]'::jsonb then
    return jsonb_build_object('resultado', 'nuevo', 'candidatos', '[]'::jsonb,
      'texto_original', p_texto);
  end if;
  return jsonb_build_object('resultado', 'candidatos', 'candidatos', candidatos);
end $$;

-- ============================================================
-- confirmar_alias(tipo, texto, entidad): aprendizaje explícito.
-- Se llama cuando un humano confirma un match (recepción, recetario o bot):
-- la siguiente extracción con el mismo texto resuelve sola. Idempotente
-- (mismo texto+tipo re-confirmado actualiza la entidad).
-- ============================================================
create or replace function public.confirmar_alias(
  p_tipo       public.tipo_entidad_alias,
  p_texto      text,
  p_entidad_id uuid,
  p_canal      public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  existe boolean;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();
  if coalesce(trim(p_texto), '') = '' then
    raise exception 'texto_vacio: un alias necesita el texto original del documento';
  end if;

  -- Tenant explícito de la entidad referenciada (D22); el trigger fn_alias_valida
  -- vuelve a validar tipo↔tabla en BD.
  existe := case p_tipo
    when 'ingrediente' then exists (select 1 from public.ingredientes where id = p_entidad_id and tenant_id = t)
    when 'proveedor'   then exists (select 1 from public.proveedores  where id = p_entidad_id and tenant_id = t)
    when 'producto'    then exists (select 1 from public.productos    where id = p_entidad_id and tenant_id = t)
  end;
  if not existe then
    raise exception 'entidad_no_encontrada: ese % no existe en este obrador', p_tipo;
  end if;

  insert into public.alias (tenant_id, tipo, texto_original, entidad_id)
  values (t, p_tipo, p_texto, p_entidad_id)
  on conflict (tenant_id, tipo, texto_normalizado)
  do update set entidad_id = excluded.entidad_id, texto_original = excluded.texto_original;

  return public.match_entidad(p_tipo, p_texto);
end $$;

-- ---------- Grants ----------
revoke execute on function
  public.match_entidad(public.tipo_entidad_alias, text),
  public.confirmar_alias(public.tipo_entidad_alias, text, uuid, public.canal_captura)
from public, anon;
grant execute on function
  public.match_entidad(public.tipo_entidad_alias, text),
  public.confirmar_alias(public.tipo_entidad_alias, text, uuid, public.canal_captura)
to authenticated, service_role;

comment on function public.match_entidad(public.tipo_entidad_alias, text) is
  'T18: matching unificado (alias → automático; trgm → candidatos con score; bajo umbral → nuevo). Nunca auto-crea.';
comment on function public.confirmar_alias(public.tipo_entidad_alias, text, uuid, public.canal_captura) is
  'T18: aprende un alias confirmado por un humano; idempotente por (tenant, tipo, texto normalizado).';

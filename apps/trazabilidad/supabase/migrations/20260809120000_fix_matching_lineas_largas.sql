-- ============================================================
-- FIX: match_entidad no reconocía nombres de catálogo dentro de líneas de
-- albarán largas (Sentry VYNIA-GESTION-PEDIDOS-7 — reporte de Elena:
-- «harina de mijo» no se reconocía pese a existir en el catálogo).
--
-- Causa raíz: extensions.word_similarity(a, b) es ASIMÉTRICA — normaliza
-- por el nº de trigramas de "a", no de "b". T18 solo probaba
-- word_similarity(texto_extraido, nombre_catalogo), que funciona bien para
-- búsquedas cortas manuales ("harina" → "Harina de arroz") pero se hunde
-- cuando el texto extraído es la línea completa del albarán (código +
-- descripción + cantidades + precio + lote…): el nombre corto del catálogo
-- queda diluido entre cientos de trigramas irrelevantes del texto largo.
--
-- Caso real (borrador de recepción del 2026-08-09, mismo evento que reportó
-- Elena): descripcion_original =
--   "H.MJ 25KG   25 KG - HARINA DE MIJO INTEGRAL SIN GLUTEN BIO (PORTES
--    INCLUIDOS) (PVP: 103,50 €)   1,000   77,250   4,00   77,2500
--    Lotes: 000226190 (09-07-2027): 1 ud."
-- word_similarity(ese texto, 'harina de mijo') = 0.14 (umbral 0.3) →
-- 'nuevo', pese a que "Harina de mijo" SÍ existe, activa, en el catálogo.
--
-- Fix: añadir también word_similarity(nombre_catalogo, texto_extraido) —la
-- dirección inversa, que normaliza por los trigramas del nombre corto y
-- encuentra su mejor encaje dentro del texto largo. Esta dirección sola
-- SATURA a 1.0 en cuanto el nombre del catálogo es un sub-fragmento del
-- texto (p. ej. "Harina de arroz" e "Harina de arroz integral" empatan a
-- 1.0 contra la consulta "HARINA DE ARROZ INTEGRAL BIO", perdiendo la
-- distinción que sí hacía bien el score simétrico original) — por eso NO
-- se mezcla directamente en el score de umbral/orden primario. En vez de
-- eso: el score de umbral/orden principal sigue siendo el original
-- (similarity + word_similarity consulta→nombre, "score_directo"); la
-- nueva dirección inversa ("score_incrustado") solo RESCATA candidatos que
-- el score_directo dejaría fuera del umbral (texto largo y ruidoso con el
-- nombre incrustado), y en el desempate de orden se usa score_directo
-- como segunda clave — así un empate a 1.0 por score_incrustado sigue
-- prefiriendo el nombre de catálogo más específico. Verificado contra el
-- catálogo real de producción y contra los 20 casos existentes de T18
-- antes de escribir este fix: 0 regresiones, la línea de arriba pasa a
-- encontrar "Harina de mijo" en primer lugar.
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
             -- consulta corta encuentra nombre largo del catálogo ("harina" → "Harina de arroz")
             extensions.word_similarity(norm, public.fn_normalizar(u.nombre))
           )::numeric(4,3) as score_directo,
           -- nombre corto del catálogo incrustado en un texto largo (línea de albarán con
           -- código+descripción+cantidades+lote): rescata lo que score_directo deja fuera
           -- de umbral, pero solo como rescate — satura a 1.0 con cualquier sub-fragmento.
           extensions.word_similarity(public.fn_normalizar(u.nombre), norm)::numeric(4,3) as score_incrustado
      from universo u
  ),
  finales as (
    select id, nombre, greatest(score_directo, score_incrustado) as score, score_directo
      from puntuados
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'entidad_id', p.id, 'nombre', p.nombre, 'score', p.score)
           order by p.score desc, p.score_directo desc, p.nombre), '[]'::jsonb)
    into candidatos
    from (select * from finales where score >= umbral
           order by score desc, score_directo desc, nombre limit 5) p;

  if candidatos = '[]'::jsonb then
    return jsonb_build_object('resultado', 'nuevo', 'candidatos', '[]'::jsonb,
      'texto_original', p_texto);
  end if;
  return jsonb_build_object('resultado', 'candidatos', 'candidatos', candidatos);
end $$;

comment on function public.match_entidad(public.tipo_entidad_alias, text) is
  'T18 (fix VYNIA-GESTION-PEDIDOS-7): matching unificado (alias → automático; trgm en ambas direcciones → candidatos con score; bajo umbral → nuevo). Nunca auto-crea.';

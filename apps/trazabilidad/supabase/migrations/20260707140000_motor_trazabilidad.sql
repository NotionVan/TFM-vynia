-- ============================================================
-- 003 — MOTOR DE TRAZABILIDAD (E2: T21 lote_vigente, T22 bom_expandido,
-- T23 trazabilidad_produccion, T79 trazabilidad_lote).
--
-- Referencia normativa: docs/resolucion-trazabilidad.md (T03, APROBADO).
-- Contrato JSON: docs/contrato-motor-trazabilidad.md.
--
-- Principios implementados aquí (T03 §2):
--   · Solo lectura y determinista: todas las funciones son STABLE y no escriben.
--   · Vigencia por fechas (fecha_apertura/fecha_agotamiento), jamás por `estado`.
--   · Cero huecos silenciosos: catálogo cerrado de motivos (§5, motivos 1–6;
--     el 7, produccion_sin_registrar, lo emite informe_dia en T31).
--   · Override gana siempre; ambigüedad → candidatos, nunca heurística.
--   · SECURITY INVOKER: el RLS del llamante acota el tenant en toda lectura.
-- ============================================================

-- ---------- Cabeza de cadena de correcciones ----------
-- Toda entidad corregible (recetas, lotes, elaboraciones, producciones) enlaza
-- versión vieja → nueva vía corregida_por/corregido_por. El motor lee SIEMPRE
-- la cabeza (T03 §4.5, §6.5). Cota de 64 saltos: defensa contra un ciclo que
-- los triggers hacen teóricamente imposible.

create or replace function public.fn_receta_cabeza(p_receta_id uuid)
returns uuid language plpgsql stable set search_path = '' as $$
declare
  actual uuid := p_receta_id;
  siguiente uuid;
  saltos int := 0;
begin
  loop
    select corregida_por into siguiente from public.recetas where id = actual;
    if siguiente is null then return actual; end if;
    actual := siguiente;
    saltos := saltos + 1;
    if saltos > 64 then
      raise exception 'fn_receta_cabeza: cadena de correcciones demasiado larga (¿ciclo?) desde %', p_receta_id;
    end if;
  end loop;
end $$;

-- Familia completa de una receta (todas las versiones de la cadena), para
-- localizar elaboraciones registradas contra cualquier versión (T03 §6.1).
create or replace function public.fn_receta_familia(p_receta_id uuid)
returns setof uuid language sql stable set search_path = '' as $$
  with recursive atras(id) as (
    select public.fn_receta_cabeza(p_receta_id)
    union all
    select r.id from public.recetas r join atras a on r.corregida_por = a.id
  )
  select id from atras
$$;

create or replace function public.fn_lote_cabeza(p_lote_id uuid)
returns uuid language plpgsql stable set search_path = '' as $$
declare
  actual uuid := p_lote_id;
  siguiente uuid;
  saltos int := 0;
begin
  loop
    select corregido_por into siguiente from public.lotes where id = actual;
    if siguiente is null then return actual; end if;
    actual := siguiente;
    saltos := saltos + 1;
    if saltos > 64 then
      raise exception 'fn_lote_cabeza: cadena de correcciones demasiado larga (¿ciclo?) desde %', p_lote_id;
    end if;
  end loop;
end $$;

-- ---------- Representación JSON de un lote (hoja del árbol) ----------
create or replace function public.fn_lote_json(p_lote_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'tipo', 'lote',
    'lote_id', l.id,
    'n_lote', l.n_lote,
    'caducidad', l.caducidad,
    'fecha_apertura', l.fecha_apertura,
    'fecha_agotamiento', l.fecha_agotamiento,
    'ingrediente_id', l.ingrediente_id,
    'ingrediente', i.nombre)
  from public.lotes l
  join public.ingredientes i on i.id = l.ingrediente_id
  where l.id = p_lote_id
$$;

-- ============================================================
-- T21 — lote_vigente(ingrediente, fecha)
-- §4.1–§4.2: vigente ⟺ fecha_apertura ≤ D ∧ (agotamiento nulo ∨ ≥ D),
-- sobre filas vigentes tras correcciones (corregido_por IS NULL).
-- Nunca lee `estado`. Devuelve:
--   {"resultado":"lote","lote":{...}}
--   {"resultado":"sin_lote"}
--   {"resultado":"ambiguo","candidatos":[{...},...]}  (orden: apertura, id)
-- ============================================================
create or replace function public.lote_vigente(p_ingrediente_id uuid, p_fecha date)
returns jsonb language sql stable set search_path = '' as $$
  with vigentes as (
    select l.id
    from public.lotes l
    where l.ingrediente_id = p_ingrediente_id
      and l.corregido_por is null
      and l.fecha_apertura is not null
      and l.fecha_apertura <= p_fecha
      and (l.fecha_agotamiento is null or l.fecha_agotamiento >= p_fecha)
    order by l.fecha_apertura, l.id
  )
  select case (select count(*) from vigentes)
    when 0 then jsonb_build_object('resultado', 'sin_lote')
    when 1 then jsonb_build_object('resultado', 'lote',
                  'lote', public.fn_lote_json((select id from vigentes)))
    else jsonb_build_object('resultado', 'ambiguo',
           'candidatos', (select jsonb_agg(public.fn_lote_json(id)) from vigentes))
  end
$$;

-- ============================================================
-- T22 — bom_expandido(receta_id)
-- Lista plana nivel 1–2 de la CABEZA de cadena (§6.5). No resuelve nada:
-- la resolución (lotes, elaboraciones, validación) es del motor (T23).
-- Nivel 2 = líneas de las intermedias referenciadas; una intermedia dentro
-- de una intermedia es ilegal en BD y aquí saldría con linea_ilegal=true.
-- ============================================================
create or replace function public.bom_expandido(p_receta_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  with cabeza as (select public.fn_receta_cabeza(p_receta_id) as id),
  nivel1 as (
    select rl.id, rl.receta_id, rl.ingrediente_id, rl.subreceta_id,
           rl.cantidad, rl.unidad, 1 as nivel,
           null::uuid as intermedia_id
    from public.receta_lineas rl, cabeza
    where rl.receta_id = cabeza.id
  ),
  nivel2 as (
    select rl2.id, rl2.receta_id, rl2.ingrediente_id, rl2.subreceta_id,
           rl2.cantidad, rl2.unidad, 2 as nivel,
           n1.subreceta_id as intermedia_id
    from nivel1 n1
    join public.receta_lineas rl2
      on rl2.receta_id = public.fn_receta_cabeza(n1.subreceta_id)
    where n1.subreceta_id is not null
  ),
  todas as (select * from nivel1 union all select * from nivel2)
  select coalesce(jsonb_agg(jsonb_build_object(
      'linea_id', t.id,
      'nivel', t.nivel,
      'intermedia_id', t.intermedia_id,
      'ingrediente_id', t.ingrediente_id,
      'ingrediente', i.nombre,
      'subreceta_id', t.subreceta_id,
      'subreceta', r.nombre,
      'cantidad', t.cantidad,
      'unidad', t.unidad,
      'linea_ilegal', (t.nivel = 2 and t.subreceta_id is not null))
    order by t.nivel, t.id), '[]'::jsonb)
  from todas t
  left join public.ingredientes i on i.id = t.ingrediente_id
  left join public.recetas r on r.id = t.subreceta_id
$$;

-- ============================================================
-- T23 — trazabilidad_produccion(produccion_id)
-- El único motor (§9). Precedencia §4.3, receta congelada §4.6,
-- intermedias §6, motivos 1–6 de §5. Árbol JSON:
-- {
--   produccion: {id, producto, fecha, lote_interno, cantidad},
--   arbol: {tipo:'receta', receta_id, nombre, hijos:[...]}
--        | {tipo:'faltante', motivo:'sin_receta'|'receta_no_validada', ...},
--   huecos: [{motivo, ingrediente?|receta?, ...}, ...]   -- agregado plano
-- }
-- Hojas de `hijos`: fn_lote_json() extendido con `origen`
-- ('override'|'por_defecto'|'elaboracion') y anotaciones, o nodos faltantes
-- {tipo:'faltante', motivo, ...}. Nodos intermedios:
-- {tipo:'elaboracion', receta_id, nombre, fecha, lote_interno, hijos:[...]}.
-- ============================================================
create or replace function public.trazabilidad_produccion(p_produccion_id uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  prod record;
  receta_cabeza_id uuid;
  receta_rec record;
  linea record;
  hijos jsonb := '[]'::jsonb;
  huecos jsonb := '[]'::jsonb;
  nodo jsonb;
  arbol jsonb;
  cab jsonb;
begin
  -- Producción: versión vigente tras correcciones (cabeza de cadena).
  select p.*, pr.nombre as producto_nombre into prod
  from public.producciones p
  join public.productos pr on pr.id = p.producto_id
  where p.id = p_produccion_id;
  if not found then return null; end if;
  while prod.corregida_por is not null loop
    select p.*, pr.nombre as producto_nombre into prod
    from public.producciones p
    join public.productos pr on pr.id = p.producto_id
    where p.id = prod.corregida_por;
  end loop;

  cab := jsonb_build_object(
    'id', prod.id, 'producto_id', prod.producto_id, 'producto', prod.producto_nombre,
    'fecha', prod.fecha, 'lote_interno', prod.lote_interno, 'cantidad', prod.cantidad);

  -- Motivo 1: sin receta congelada (§4.6). Sin hijos, pero la producción APARECE.
  if prod.receta_id is null then
    arbol := jsonb_build_object('tipo', 'faltante', 'motivo', 'sin_receta');
    return jsonb_build_object('produccion', cab, 'arbol', arbol,
      'huecos', jsonb_build_array(jsonb_build_object('motivo', 'sin_receta')));
  end if;

  -- Motivo 2: la cabeza de la cadena de la receta congelada no está validada.
  receta_cabeza_id := public.fn_receta_cabeza(prod.receta_id);
  select * into receta_rec from public.recetas where id = receta_cabeza_id;
  if receta_rec.validada_en is null then
    arbol := jsonb_build_object('tipo', 'faltante', 'motivo', 'receta_no_validada',
      'receta_id', receta_cabeza_id, 'receta', receta_rec.nombre);
    return jsonb_build_object('produccion', cab, 'arbol', arbol,
      'huecos', jsonb_build_array(jsonb_build_object('motivo', 'receta_no_validada',
        'receta_id', receta_cabeza_id)));
  end if;

  -- Expansión de las líneas de la cabeza (nivel 1).
  for linea in
    select rl.* from public.receta_lineas rl
    where rl.receta_id = receta_cabeza_id
    order by rl.creado_en, rl.id
  loop
    if linea.ingrediente_id is not null then
      nodo := public.fn_resolver_ingrediente_directo(
        prod.producto_id, prod.fecha, linea.ingrediente_id, linea.cantidad, linea.unidad);
    elsif linea.subreceta_id is not null then
      nodo := public.fn_resolver_intermedia(
        linea.subreceta_id, prod.fecha, linea.cantidad, linea.unidad);
    else
      -- Motivo 6 (defensivo): el CHECK de receta_lineas lo hace imposible.
      nodo := jsonb_build_object('tipo', 'faltante', 'motivo', 'linea_sin_resolver',
        'linea_id', linea.id);
    end if;
    hijos := hijos || jsonb_build_array(nodo);
  end loop;

  -- Agregado plano de huecos (cardinalidad honesta, §5): recorre árbol de 2 niveles.
  select coalesce(jsonb_agg(h), '[]'::jsonb) into huecos
  from (
    select n as h from jsonb_array_elements(hijos) n
    where n->>'tipo' = 'faltante'
    union all
    select sub as h
    from jsonb_array_elements(hijos) n,
         jsonb_array_elements(coalesce(n->'hijos', '[]'::jsonb)) sub
    where n->>'tipo' = 'elaboracion' and sub->>'tipo' = 'faltante'
  ) q;

  arbol := jsonb_build_object('tipo', 'receta',
    'receta_id', receta_cabeza_id, 'receta', receta_rec.nombre, 'hijos', hijos);
  return jsonb_build_object('produccion', cab, 'arbol', arbol, 'huecos',
    (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'motivo', h->>'motivo',
        'ingrediente_id', h->>'ingrediente_id',
        'receta_id', h->>'receta_id',
        'candidatos', h->'candidatos'))), '[]'::jsonb)
     from jsonb_array_elements(huecos) h));
end $$;

-- Ingrediente directo: precedencia §4.3 (override → vigencia).
create or replace function public.fn_resolver_ingrediente_directo(
  p_producto_id uuid, p_fecha date, p_ingrediente_id uuid,
  p_cantidad numeric, p_unidad text)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  overrides uuid[];
  resol jsonb;
  nodo jsonb;
  ing_nombre text;
begin
  select nombre into ing_nombre from public.ingredientes where id = p_ingrediente_id;

  -- 1. Override activo (clave natural producto+fecha+ingrediente, decisión 6).
  select array_agg(pl.lote_id order by pl.asignado_en, pl.id) into overrides
  from public.produccion_lotes pl
  where pl.producto_id = p_producto_id and pl.fecha = p_fecha
    and pl.ingrediente_id = p_ingrediente_id and pl.anulada_en is null;

  if overrides is not null and array_length(overrides, 1) = 1 then
    nodo := public.fn_lote_json(public.fn_lote_cabeza(overrides[1]))
      || jsonb_build_object('origen', 'override');
    -- Anotación no bloqueante «fuera de vigencia» (§4.3 paso 1).
    if not exists (
      select 1 from public.lotes l
      where l.id = public.fn_lote_cabeza(overrides[1])
        and l.fecha_apertura is not null and l.fecha_apertura <= p_fecha
        and (l.fecha_agotamiento is null or l.fecha_agotamiento >= p_fecha)) then
      nodo := nodo || jsonb_build_object('fuera_de_vigencia', true);
    end if;
  elsif overrides is not null and array_length(overrides, 1) > 1 then
    -- Invariante rota (§4.5): defensa, nunca elección.
    nodo := jsonb_build_object('tipo', 'faltante', 'motivo', 'requiere_override',
      'ingrediente_id', p_ingrediente_id, 'ingrediente', ing_nombre,
      'candidatos', (select jsonb_agg(public.fn_lote_json(public.fn_lote_cabeza(o)))
                     from unnest(overrides) o));
  else
    -- 2. Sin override: vigencia (T21).
    resol := public.lote_vigente(p_ingrediente_id, p_fecha);
    if resol->>'resultado' = 'lote' then
      nodo := (resol->'lote') || jsonb_build_object('origen', 'por_defecto');
    elsif resol->>'resultado' = 'sin_lote' then
      nodo := jsonb_build_object('tipo', 'faltante', 'motivo', 'sin_lote',
        'ingrediente_id', p_ingrediente_id, 'ingrediente', ing_nombre);
    else
      nodo := jsonb_build_object('tipo', 'faltante', 'motivo', 'requiere_override',
        'ingrediente_id', p_ingrediente_id, 'ingrediente', ing_nombre,
        'candidatos', resol->'candidatos');
    end if;
  end if;
  return nodo || jsonb_strip_nulls(jsonb_build_object('cantidad', p_cantidad, 'unidad', p_unidad));
end $$;

-- Intermedia: elaboración aplicable (§6.1) + lotes congelados (§6.2) +
-- huecos heredados (§6.3). Nunca re-resuelve por vigencia.
create or replace function public.fn_resolver_intermedia(
  p_subreceta_id uuid, p_fecha date, p_cantidad numeric, p_unidad text)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  elab record;
  receta_nombre text;
  hijos jsonb;
begin
  select nombre into receta_nombre
  from public.recetas where id = public.fn_receta_cabeza(p_subreceta_id);

  -- Aplicable: la vigente (no corregida) más reciente con fecha ≤ D, buscando
  -- en TODA la familia de versiones de la receta (§6.1; unicidad por día D8).
  select e.* into elab
  from public.elaboraciones e
  where e.receta_id in (select public.fn_receta_familia(p_subreceta_id))
    and e.corregida_por is null
    and e.fecha <= p_fecha
  order by e.fecha desc
  limit 1;

  if not found then
    return jsonb_strip_nulls(jsonb_build_object('tipo', 'faltante', 'motivo', 'sin_elaboracion',
      'receta_id', public.fn_receta_cabeza(p_subreceta_id), 'receta', receta_nombre,
      'cantidad', p_cantidad, 'unidad', p_unidad));
  end if;

  -- Hojas: los elaboracion_lotes tal como se confirmaron. lote_id NULL = sin_lote heredado.
  select coalesce(jsonb_agg(
    case when el.lote_id is null then
      jsonb_build_object('tipo', 'faltante', 'motivo', 'sin_lote',
        'ingrediente_id', el.ingrediente_id, 'ingrediente', i.nombre, 'heredado', true)
    else
      public.fn_lote_json(public.fn_lote_cabeza(el.lote_id))
        || jsonb_build_object('origen', 'elaboracion')
    end order by el.creado_en, el.id), '[]'::jsonb) into hijos
  from public.elaboracion_lotes el
  join public.ingredientes i on i.id = el.ingrediente_id
  where el.elaboracion_id = elab.id;

  return jsonb_strip_nulls(jsonb_build_object('tipo', 'elaboracion',
    'receta_id', public.fn_receta_cabeza(p_subreceta_id), 'receta', receta_nombre,
    'elaboracion_id', elab.id, 'fecha', elab.fecha, 'lote_interno', elab.lote_interno,
    'cantidad', p_cantidad, 'unidad', p_unidad, 'hijos', hijos));
end $$;

-- ============================================================
-- T79 — trazabilidad_lote(texto): consulta inversa.
-- (a) nº de lote de proveedor (matching parcial, insensible a formato):
--     recepción de origen, ventana de vigencia, elaboraciones que lo
--     registraron y producciones que lo consumieron (override o por defecto).
-- (b) lote interno {SLUG}-{YYYYMMDD} (exacto, insensible a mayúsculas):
--     producción (árbol completo T23) o elaboración (sus lotes congelados).
-- Búsqueda sin resultados → {"resultados": []} — vacío honesto, nunca error.
-- ============================================================
create or replace function public.trazabilidad_lote(p_texto text)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  norm text := upper(regexp_replace(coalesce(p_texto, ''), '[^a-zA-Z0-9]', '', 'g'));
  resultados jsonb := '[]'::jsonb;
  l record;
  r jsonb;
begin
  if norm = '' then return jsonb_build_object('resultados', '[]'::jsonb); end if;

  -- (b) Lote interno: producciones vigentes.
  select coalesce(jsonb_agg(public.trazabilidad_produccion(p.id)
           order by p.fecha desc), '[]'::jsonb) into r
  from public.producciones p
  where p.corregida_por is null and upper(p.lote_interno) = upper(trim(p_texto));
  for l in select value from jsonb_array_elements(r) loop
    resultados := resultados || jsonb_build_array(
      jsonb_build_object('tipo', 'produccion', 'detalle', l.value));
  end loop;

  -- (b) Lote interno: elaboraciones vigentes.
  for l in
    select e.id, e.fecha, e.lote_interno, rc.nombre as receta
    from public.elaboraciones e
    join public.recetas rc on rc.id = e.receta_id
    where e.corregida_por is null and upper(e.lote_interno) = upper(trim(p_texto))
    order by e.fecha desc
  loop
    resultados := resultados || jsonb_build_array(jsonb_build_object(
      'tipo', 'elaboracion', 'detalle', jsonb_build_object(
        'elaboracion_id', l.id, 'receta', l.receta, 'fecha', l.fecha,
        'lote_interno', l.lote_interno,
        'lotes', (select coalesce(jsonb_agg(
            case when el.lote_id is null then
              jsonb_build_object('tipo','faltante','motivo','sin_lote',
                'ingrediente_id', el.ingrediente_id, 'ingrediente', i.nombre)
            else public.fn_lote_json(public.fn_lote_cabeza(el.lote_id)) end), '[]'::jsonb)
          from public.elaboracion_lotes el
          join public.ingredientes i on i.id = el.ingrediente_id
          where el.elaboracion_id = l.id))));
  end loop;

  -- (a) Lote de proveedor: matching parcial normalizado sobre filas vigentes.
  for l in
    select lo.*, i.nombre as ingrediente
    from public.lotes lo
    join public.ingredientes i on i.id = lo.ingrediente_id
    where lo.corregido_por is null
      and upper(regexp_replace(lo.n_lote, '[^a-zA-Z0-9]', '', 'g')) like '%' || norm || '%'
    order by lo.creado_en
  loop
    resultados := resultados || jsonb_build_array(jsonb_build_object(
      'tipo', 'lote_proveedor',
      'detalle', public.fn_lote_json(l.id) || jsonb_build_object(
        'recepcion', (select jsonb_build_object(
            'recepcion_id', rc.id, 'fecha', rc.fecha,
            'proveedor', pv.nombre)
          from public.recepcion_lineas rl
          join public.recepciones rc on rc.id = rl.recepcion_id
          left join public.proveedores pv on pv.id = rc.proveedor_id
          where rl.id = l.recepcion_linea_id),
        'elaboraciones', (select coalesce(jsonb_agg(jsonb_build_object(
            'elaboracion_id', e.id, 'receta', rcx.nombre, 'fecha', e.fecha,
            'lote_interno', e.lote_interno) order by e.fecha), '[]'::jsonb)
          from public.elaboracion_lotes el
          join public.elaboraciones e on e.id = el.elaboracion_id and e.corregida_por is null
          join public.recetas rcx on rcx.id = e.receta_id
          where el.lote_id = l.id),
        'producciones', public.fn_producciones_que_consumen(l.id))));
  end loop;

  return jsonb_build_object('resultados', resultados);
end $$;

-- Producciones que consumieron un lote de proveedor, con las MISMAS reglas del
-- motor recorridas al revés (Adenda 3): por override activo, o por defecto
-- (única vigencia el día D sin override), o vía elaboración intermedia.
-- Implementación honesta: re-ejecuta trazabilidad_produccion sobre las
-- producciones candidatas y comprueba si el lote aparece en el árbol —
-- una sola fuente de reglas, cero divergencia motor/inversa.
create or replace function public.fn_producciones_que_consumen(p_lote_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  with candidatas as (
    -- Acotación: producciones vigentes de días donde el lote pudo intervenir
    -- (dentro de su vigencia, con override que lo apunte, o posteriores a una
    -- elaboración que lo registró). El filtro fino lo hace el árbol.
    select distinct p.id
    from public.producciones p
    join public.lotes l on l.id = p_lote_id
    where p.corregida_por is null
      and (
        (l.fecha_apertura is not null and p.fecha >= l.fecha_apertura
         and (l.fecha_agotamiento is null or p.fecha <= l.fecha_agotamiento))
        or exists (select 1 from public.produccion_lotes pl
                   where pl.lote_id = p_lote_id and pl.anulada_en is null
                     and pl.producto_id = p.producto_id and pl.fecha = p.fecha)
        or exists (select 1 from public.elaboracion_lotes el
                   join public.elaboraciones e on e.id = el.elaboracion_id
                   where el.lote_id = p_lote_id and e.corregida_por is null
                     and e.fecha <= p.fecha))
  ),
  arboles as (
    select public.trazabilidad_produccion(id) as arbol from candidatas
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'produccion_id', a.arbol->'produccion'->>'id',
      'producto', a.arbol->'produccion'->>'producto',
      'fecha', a.arbol->'produccion'->>'fecha',
      'lote_interno', a.arbol->'produccion'->>'lote_interno',
      'via', hoja.via, 'origen', hoja.origen)
    order by a.arbol->'produccion'->>'fecha'), '[]'::jsonb)
  from arboles a
  cross join lateral (
    -- ¿Aparece el lote como hoja resuelta del árbol? (directo o vía intermedia)
    select case when n->>'tipo' = 'lote' then 'directo' else 'intermedia' end as via,
           coalesce(n->>'origen', sub->>'origen') as origen
    from jsonb_array_elements(coalesce(a.arbol->'arbol'->'hijos', '[]'::jsonb)) n
    left join lateral jsonb_array_elements(coalesce(n->'hijos', '[]'::jsonb)) sub on true
    where (n->>'tipo' = 'lote' and n->>'lote_id' = p_lote_id::text)
       or (sub->>'tipo' = 'lote' and sub->>'lote_id' = p_lote_id::text)
    limit 1
  ) hoja
$$;

-- ---------- Grants: lectura bajo RLS para clientes autenticados ----------
-- SECURITY INVOKER + STABLE: el motor no escribe y el RLS del llamante manda.
grant execute on function
  public.fn_receta_cabeza(uuid), public.fn_receta_familia(uuid),
  public.fn_lote_cabeza(uuid), public.fn_lote_json(uuid),
  public.lote_vigente(uuid, date), public.bom_expandido(uuid),
  public.trazabilidad_produccion(uuid),
  public.fn_resolver_ingrediente_directo(uuid, date, uuid, numeric, text),
  public.fn_resolver_intermedia(uuid, date, numeric, text),
  public.trazabilidad_lote(text), public.fn_producciones_que_consumen(uuid)
to authenticated, service_role;

comment on function public.lote_vigente(uuid, date) is
  'T21: vigencia histórica por fechas (T03 §4.1-4.2). Nunca lee estado.';
comment on function public.bom_expandido(uuid) is
  'T22: lista plana nivel 1-2 de la cabeza de cadena. No resuelve nada.';
comment on function public.trazabilidad_produccion(uuid) is
  'T23: el único motor (T03 §9). Árbol JSON; toda hoja es lote o faltante con motivo.';
comment on function public.trazabilidad_lote(text) is
  'T79: consulta inversa por lote de proveedor (parcial) o interno (exacto). Vacío honesto.';

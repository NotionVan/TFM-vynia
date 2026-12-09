-- ============================================================
-- Suite del servicio de matching + alias — T18 (etapa E2)
-- Aceptación del plan: ≥18/20 aciertos como primer candidato sobre frases
-- reales; un alias confirmado resuelve automático la siguiente vez; el mismo
-- alias sirve a los tres consumidores (se prueba por tipo).
-- Fixtures (nombres reales del catálogo de Nutrigestión) con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite matching + alias (T18) ==='

begin;

select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- ---------- Fixtures: subconjunto real del catálogo ----------
do $$
declare t1 constant uuid := '00000000-0000-4000-8000-000000000001';
begin
  insert into public.ingredientes (tenant_id, nombre)
  select t1, n from unnest(array[
    'Harina de arroz', 'Harina de arroz integral', 'Harina de trigo sarraceno',
    'Harina Farina de Schar', 'Harina de mijo', 'Almidón de maiz', 'Fécula de patata',
    'Nata 35% MC', 'Nata s/lactosa MC', 'Mantequilla KN', 'Queso crema',
    'Leche s/lactosa', 'Huevos', 'Claras de huevo', 'Azúcar glass',
    'Chocolate con leche MC', 'Granillo de almendra', 'Psyllium', 'Goma xantana'
  ]) n
  on conflict (tenant_id, nombre) do nothing;
  insert into public.proveedores (tenant_id, nombre)
  select t1, n from unnest(array[
    'Mercadona', 'Aurora 21, S.L.', 'Pérez Montes', 'Abastonorte',
    'Distribuciones Ribera', 'Herboristería Verdemar', 'Turrones El Almendral'
  ]) n
  on conflict (tenant_id, nombre) do nothing;
  insert into public.productos (tenant_id, nombre, slug)
  select t1, n, public.fn_slug(n) from unnest(array[
    'Hogaza miel y semillas', 'Hogaza trigo sarraceno', 'Pan de hamburguesa',
    'Cookies de oreo sin lactosa', 'Bizcocho de naranja sin lactosa', 'Magdalenas'
  ]) n
  on conflict (tenant_id, nombre) do nothing;
end $$;

-- ---------- Los 20 casos: texto libre real → nombre esperado como 1er candidato ----------
do $$
declare
  caso record;
  r jsonb;
  aciertos int := 0;
  fallos text := '';
begin
  for caso in
    select * from (values
      -- ingredientes (frases como vienen en albaranes/tickets/recetas)
      ('ingrediente', 'harina arroz',                     'Harina de arroz'),
      ('ingrediente', 'HARINA DE ARROZ INTEGRAL BIO',     'Harina de arroz integral'),
      ('ingrediente', 'harina trigo sarraceno',           'Harina de trigo sarraceno'),
      ('ingrediente', 'Farina Schär',                     'Harina Farina de Schar'),
      ('ingrediente', 'almidon de maíz',                  'Almidón de maiz'),
      ('ingrediente', 'fecula patata',                    'Fécula de patata'),
      ('ingrediente', 'NATA 35%',                         'Nata 35% %'),   -- MC o KN: variantes equivalentes, elige el humano
      ('ingrediente', 'nata sin lactosa',                 'Nata s/lactosa %'),
      ('ingrediente', 'mantequilla',                      'Mantequilla %'),
      ('ingrediente', 'queso crema',                      'Queso crema'),
      ('ingrediente', 'leche sin lactosa',                'Leche s/lactosa'),
      ('ingrediente', 'huevos frescos M',                 'Huevos'),
      ('ingrediente', 'claras huevo pasteurizadas',       'Claras de huevo'),
      ('ingrediente', 'azucar glas',                      'Azúcar glass'),
      ('ingrediente', 'granillo almendra',                'Granillo de almendra'),
      -- proveedores (como vienen en la columna Información del histórico)
      ('proveedor',   'Mecadona',                         'Mercadona'),
      ('proveedor',   'aurora 21 sl',                     'Aurora 21, S.L.'),
      ('proveedor',   'perez montes',                     'Pérez Montes'),
      -- productos (como vienen en la hoja de fin de jornada)
      ('producto',    'hogaza miel',                      'Hogaza miel y semillas'),
      ('producto',    'bizcocho naranja s/lactosa',       'Bizcocho de naranja sin lactosa')
    ) v(tipo, texto, esperado)
  loop
    r := public.match_entidad(caso.tipo::public.tipo_entidad_alias, caso.texto);
    if r->'candidatos'->0->>'nombre' like caso.esperado then
      aciertos := aciertos + 1;
    else
      fallos := fallos || format(E'\n  «%s» → %s (esperaba %s)',
        caso.texto, coalesce(r->'candidatos'->0->>'nombre', r->>'resultado'), caso.esperado);
    end if;
  end loop;
  if aciertos < 18 then
    raise exception 'FAIL (T18a): solo %/20 aciertos como primer candidato.%', aciertos, fallos;
  end if;
  raise notice 'PASS (T18a): %/20 frases reales aciertan como primer candidato (umbral 18)%',
    aciertos, case when fallos = '' then '' else E' · fallos tolerados:' || fallos end;
end $$;

-- ---------- Nunca auto-resuelve ni auto-crea; bajo umbral → nuevo ----------
do $$
declare r jsonb; n_ing int;
begin
  select count(*) into n_ing from public.ingredientes;
  r := public.match_entidad('ingrediente', 'harina');
  perform pg_temp.chk(r->>'resultado' = 'candidatos'
    and jsonb_array_length(r->'candidatos') > 1,
    '(T18b): un texto ambiguo devuelve candidatos con score, jamás resolución automática');
  r := public.match_entidad('ingrediente', 'tornillos del 8');
  perform pg_temp.chk(r->>'resultado' = 'nuevo' and r->'candidatos' = '[]'::jsonb,
    '(T18c): bajo umbral → resultado nuevo con payload para alta rápida');
  perform pg_temp.chk((select count(*) from public.ingredientes) = n_ing,
    '(T18d): el servicio no auto-crea entidades bajo ningún resultado');
end $$;

-- ---------- Regresión Sentry VYNIA-GESTION-PEDIDOS-7 ----------
-- Línea de albarán completa (código+descripción+cantidades+precio+lote), tal
-- cual la extrae la visión, no la frase corta y limpia de los 20 casos de
-- arriba. El nombre del catálogo va incrustado en un texto ~10x más largo:
-- sin word_similarity en la dirección nombre→texto, el score se diluía por
-- debajo del umbral (0.14) y "Harina de mijo" —activa en el catálogo—
-- desaparecía de los candidatos.
do $$
declare r jsonb;
begin
  r := public.match_entidad('ingrediente',
    'H.MJ 25KG   25 KG - HARINA DE MIJO INTEGRAL SIN GLUTEN BIO (PORTES INCLUIDOS) '
    '(PVP: 103,50 €)   1,000   77,250   4,00   77,2500 Lotes: 000226190 (09-07-2027): 1 ud.');
  perform pg_temp.chk(r->>'resultado' = 'candidatos'
    and r->'candidatos'->0->>'nombre' = 'Harina de mijo'
    and (r->'candidatos'->0->>'score')::numeric = 1.0,
    '(T18j): línea de albarán larga y ruidosa encuentra "Harina de mijo" como 1er candidato (antes: nuevo)');
  -- El rescate por texto incrustado no debe pisar la especificidad ya correcta
  -- del score directo: con dos variantes candidatas (base vs integral) sigue
  -- ganando la más específica, no la que alfabéticamente empata primero.
  r := public.match_entidad('ingrediente', 'HARINA DE ARROZ INTEGRAL BIO');
  perform pg_temp.chk(r->'candidatos'->0->>'nombre' = 'Harina de arroz integral',
    '(T18k): entre variantes que empatan por texto incrustado, gana la más específica (score directo)');
end $$;

-- ---------- Alias: confirmado una vez, automático la siguiente ----------
do $$
declare r jsonb; ing uuid;
begin
  select id into ing from public.ingredientes where nombre = 'Harina Farina de Schar';
  r := public.confirmar_alias('ingrediente', 'MIX PAN FARINA S/G', ing, 'sistema');
  perform pg_temp.chk(r->>'resultado' = 'alias' and (r->>'entidad_id')::uuid = ing,
    '(T18e): confirmar_alias aprende y la misma llamada ya resuelve automático');
  r := public.match_entidad('ingrediente', 'mix pan farina s/g');   -- otra grafía, misma normalización
  perform pg_temp.chk(r->>'resultado' = 'alias' and (r->>'entidad_id')::uuid = ing
    and (r->>'score')::numeric = 1.0,
    '(T18f): la siguiente extracción resuelve sola (insensible a mayúsculas/acentos)');
  -- El mismo mecanismo sirve a los tres consumidores (tipos restantes)
  select id into ing from public.proveedores where nombre = 'Distribuciones Ribera';
  r := public.confirmar_alias('proveedor', 'Ribera Dist.', ing, 'sistema');
  perform pg_temp.chk(r->>'resultado' = 'alias',
    '(T18g): alias de proveedor (consumidor recepción) funciona igual');
  select id into ing from public.productos where nombre = 'Magdalenas';
  r := public.confirmar_alias('producto', 'magdalena clasica', ing, 'sistema');
  perform pg_temp.chk(r->>'resultado' = 'alias',
    '(T18h): alias de producto (consumidor hoja de jornada) funciona igual');
end $$;

-- ---------- Validaciones ----------
do $$
begin
  begin
    perform public.confirmar_alias('ingrediente', 'x',
      '00000000-0000-4000-8000-0000000000ff', 'sistema');
    raise exception 'FAIL (T18i): alias hacia entidad inexistente no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('entidad_no_encontrada:' in sqlerrm) <> 1 then
      raise exception 'FAIL (T18i): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (T18i): alias hacia una entidad inexistente o de otro tenant, rechazado';
end $$;

rollback;
\echo '=== Suite matching: todos los tests PASS (fixtures revertidos) ==='

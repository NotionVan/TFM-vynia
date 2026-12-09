-- ============================================================
-- Suite del motor de trazabilidad — T24 (etapa E2)
-- Casos canónicos de docs/resolucion-trazabilidad.md §8 (1–7) +
-- aislamiento de tenant + garantía anti-hueco-silencioso + T79 inversa.
-- Ejecutar tras las migraciones y el seed:
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/motor.sql
-- Los fixtures se crean y se destruyen dentro de UNA transacción (ROLLBACK
-- final): la suite no deja rastro en la BD.
-- Nota de calendario: el caso 3 del doc usa el martes 09-jun con un único
-- lote de harina vigente; aquí la línea temporal de harina es compartida
-- (H101→H102→H103 con relevos el 09 y el 12) así que el caso 3 se ejecuta
-- el 10-jun — misma semántica (un vigente único + crema del 08-jun).
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite del motor de trazabilidad (T21/T22/T23/T79) ==='

begin;

select set_config('app.canal', 'sistema', true);

-- ---------- Fixtures ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';  -- Vynia (seed)
  tb constant uuid := '00000000-0000-4000-8000-0000000000b1';  -- tenant B (aislamiento)
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
  perfil_b constant uuid := '00000000-0000-4000-8000-0000000000b2';
  u_javi constant uuid := '00000000-0000-4000-8000-0000000000a1';
  u_b    constant uuid := '00000000-0000-4000-8000-0000000000a2';
  -- ingredientes
  harina constant uuid := '00000000-0000-4000-8000-000000000101';
  leche  constant uuid := '00000000-0000-4000-8000-000000000102';
  maicena constant uuid := '00000000-0000-4000-8000-000000000103';
  cacao  constant uuid := '00000000-0000-4000-8000-000000000104';
  manteq constant uuid := '00000000-0000-4000-8000-000000000105';
  harina_b constant uuid := '00000000-0000-4000-8000-0000000001b1';
  -- recepción única de fixtures (una por tenant)
  rcp1 constant uuid := '00000000-0000-4000-8000-000000000201';
  rcpb constant uuid := '00000000-0000-4000-8000-0000000002b1';
  prov constant uuid := '00000000-0000-4000-8000-000000000202';
  -- lotes
  h101 constant uuid := '00000000-0000-4000-8000-000000000301';
  h102 constant uuid := '00000000-0000-4000-8000-000000000302';
  h103 constant uuid := '00000000-0000-4000-8000-000000000303';
  l31  constant uuid := '00000000-0000-4000-8000-000000000304';
  l32  constant uuid := '00000000-0000-4000-8000-000000000305';
  m07  constant uuid := '00000000-0000-4000-8000-000000000306';
  c01  constant uuid := '00000000-0000-4000-8000-000000000307';  -- cerrado: jamás vigente
  c02  constant uuid := '00000000-0000-4000-8000-000000000308';
  mt04 constant uuid := '00000000-0000-4000-8000-000000000309';
  hb1  constant uuid := '00000000-0000-4000-8000-0000000003b1';
  -- recetas
  r_crema    constant uuid := '00000000-0000-4000-8000-000000000401';
  r_bollitos constant uuid := '00000000-0000-4000-8000-000000000402';
  r_chapatas constant uuid := '00000000-0000-4000-8000-000000000403';
  r_rellena  constant uuid := '00000000-0000-4000-8000-000000000404';
  r_hogazas  constant uuid := '00000000-0000-4000-8000-000000000405';
  r_brownies constant uuid := '00000000-0000-4000-8000-000000000406';
  r_tarta    constant uuid := '00000000-0000-4000-8000-000000000407';  -- NO validada
  -- productos
  p_bollitos constant uuid := '00000000-0000-4000-8000-000000000501';
  p_chapatas constant uuid := '00000000-0000-4000-8000-000000000502';
  p_rellena  constant uuid := '00000000-0000-4000-8000-000000000503';
  p_hogazas  constant uuid := '00000000-0000-4000-8000-000000000504';
  p_brownies constant uuid := '00000000-0000-4000-8000-000000000505';
  p_roscon   constant uuid := '00000000-0000-4000-8000-000000000506';
  p_tarta    constant uuid := '00000000-0000-4000-8000-000000000507';
  p_b        constant uuid := '00000000-0000-4000-8000-0000000005b1';
  -- elaboraciones
  e_crema_04 constant uuid := '00000000-0000-4000-8000-000000000601';
  e_crema_08 constant uuid := '00000000-0000-4000-8000-000000000602';
  linea_id uuid;
begin
  -- Tenant B + usuarios auth para el test de aislamiento
  insert into auth.users (id, email) values (u_javi, 'javi@test'), (u_b, 'b@test')
    on conflict do nothing;
  insert into public.tenants (id, nombre, slug) values (tb, 'Tenant B', 'tenant-b');
  update public.perfiles set user_id = u_javi where id = javi;
  insert into public.perfiles (id, tenant_id, nombre, rol, user_id)
    values (perfil_b, tb, 'Operadora B', 'admin', u_b);

  -- Catálogo
  insert into public.ingredientes (id, tenant_id, nombre) values
    (harina, t1, 'Harina panificable'), (leche, t1, 'Leche fixture'),
    (maicena, t1, 'Maicena'), (cacao, t1, 'Cacao fixture'),
    (manteq, t1, 'Mantequilla fixture'), (harina_b, tb, 'Harina tenant B');
  insert into public.proveedores (id, tenant_id, nombre) values (prov, t1, 'Molinos Test');
  insert into public.productos (id, tenant_id, nombre, slug) values
    (p_bollitos, t1, 'Bollitos fx', 'BOLLITOS-FX'), (p_chapatas, t1, 'Chapatas fx', 'CHAPATAS-FX'),
    (p_rellena, t1, 'Chapata rellena fx', 'CHAPATA-RELLENA-FX'),
    (p_hogazas, t1, 'Hogazas fx', 'HOGAZAS-FX'), (p_brownies, t1, 'Brownies fx', 'BROWNIES-FX'),
    (p_roscon, t1, 'Roscón fx', 'ROSCON-FX'), (p_tarta, t1, 'Tarta de queso fx', 'TARTA-QUESO-FX'),
    (p_b, tb, 'Producto B', 'PRODUCTO-B');

  -- Recepciones (nacen borrador; se confirman bajo la RPC canónica)
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg)
    values (rcp1, t1, prov, date '2026-06-01', true);
  insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, n_lote, caducidad, cantidad, unidad)
    select t1, rcp1, 'linea fixture', i, 'LOTE-FX', date '2026-12-31', 1, 'ud'
      from unnest(array[harina, leche, maicena, cacao, manteq]) i;
  insert into public.recepciones (id, tenant_id, fecha, check_etiquetado_sg)
    values (rcpb, tb, date '2026-06-01', true);
  update public.recepciones set proveedor_id = prov where false;  -- no-op
  insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, n_lote, caducidad, cantidad, unidad)
    values (tb, rcpb, 'linea B', harina_b, 'LOTE-FX-B', date '2026-12-31', 1, 'ud');

  perform set_config('app.rpc', 'confirmar_recepcion', true);
  update public.recepciones
     set estado = 'confirmada', confirmada_en = now(), confirmada_por = javi,
         canal_confirmacion = 'sistema'
   where id = rcp1;
  -- tenant B: recepción confirmada por su propio perfil (sin proveedor: basta para lotes... no, CHECK exige proveedor)
  insert into public.proveedores (id, tenant_id, nombre)
    values ('00000000-0000-4000-8000-0000000002b2', tb, 'Prov B');
  update public.recepciones
     set estado = 'confirmada', confirmada_en = now(), confirmada_por = perfil_b,
         proveedor_id = '00000000-0000-4000-8000-0000000002b2',
         canal_confirmacion = 'sistema'
   where id = rcpb;

  -- Lotes (bajo confirmar_recepcion). Línea temporal de harina:
  --   H101 [01-jun, 09-jun] · H102 [09-jun, 12-jun] · H103 [12-jun, ∞)
  insert into public.lotes (id, tenant_id, ingrediente_id, recepcion_linea_id, n_lote,
                            caducidad, estado, fecha_apertura, fecha_agotamiento)
  select v.id, t1, v.ing,
         (select rl.id from public.recepcion_lineas rl
           where rl.recepcion_id = rcp1 and rl.ingrediente_id = v.ing limit 1),
         v.n, date '2026-12-31', v.est::public.estado_lote, v.ap, v.ag
  from (values
    (h101, harina, 'H-101', 'agotado', date '2026-06-01', date '2026-06-09'),
    (h102, harina, 'H-102', 'agotado', date '2026-06-09', date '2026-06-12'),
    (h103, harina, 'H-103', 'abierto', date '2026-06-12', null),
    (l31,  leche,  'L-31',  'agotado', date '2026-06-05', date '2026-06-09'),
    (l32,  leche,  'L-32',  'abierto', date '2026-06-09', null),
    (m07,  maicena,'M-07',  'abierto', date '2026-06-01', null),
    (c01,  cacao,  'C-01',  'cerrado', null, null),
    (c02,  cacao,  'C-02',  'abierto', date '2026-06-12', null),
    (mt04, manteq, 'MT-04', 'abierto', date '2026-06-05', null)
  ) as v(id, ing, n, est, ap, ag);
  insert into public.lotes (id, tenant_id, ingrediente_id, recepcion_linea_id, n_lote,
                            caducidad, estado, fecha_apertura)
  values (hb1, tb, harina_b,
    (select rl.id from public.recepcion_lineas rl where rl.recepcion_id = rcpb limit 1),
    'HB-1', date '2026-12-31', 'abierto', date '2026-06-01');

  -- Recetas: se crean en borrador, se llenan las líneas y se validan después
  perform set_config('app.rpc', '', true);
  insert into public.recetas (id, tenant_id, nombre, slug, tipo) values
    (r_crema,    t1, 'Crema pastelera fx', 'CREMA-FX', 'intermedia'),
    (r_bollitos, t1, 'Bollitos fx', 'R-BOLLITOS-FX', 'final'),
    (r_chapatas, t1, 'Chapatas fx', 'R-CHAPATAS-FX', 'final'),
    (r_rellena,  t1, 'Chapata rellena fx', 'R-RELLENA-FX', 'final'),
    (r_hogazas,  t1, 'Hogazas fx', 'R-HOGAZAS-FX', 'final'),
    (r_brownies, t1, 'Brownies fx', 'R-BROWNIES-FX', 'final'),
    (r_tarta,    t1, 'Tarta de queso fx', 'R-TARTA-FX', 'final');
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id, cantidad, unidad) values
    (t1, r_crema, leche, 1, 'l'), (t1, r_crema, maicena, 100, 'g'),
    (t1, r_bollitos, harina, 500, 'g'),
    (t1, r_chapatas, harina, 700, 'g'),
    (t1, r_rellena, harina, 600, 'g'),
    (t1, r_hogazas, harina, 800, 'g'),
    (t1, r_brownies, cacao, 200, 'g'), (t1, r_brownies, manteq, 250, 'g'),
    (t1, r_tarta, leche, 1, 'l');
  insert into public.receta_lineas (tenant_id, receta_id, subreceta_id, cantidad, unidad)
    values (t1, r_rellena, r_crema, 300, 'g');
  update public.recetas set validada_por = javi, validada_en = now()
   where id in (r_crema, r_bollitos, r_chapatas, r_rellena, r_hogazas, r_brownies);

  -- Elaboraciones de crema: 04-jun y 08-jun (aplicable para D≥08 = la del 08)
  perform set_config('app.rpc', 'crear_elaboracion', true);
  insert into public.elaboraciones (id, tenant_id, receta_id, fecha, lote_interno,
                                    confirmada_por, canal) values
    (e_crema_04, t1, r_crema, date '2026-06-04', 'CREMA-FX-20260604', javi, 'sistema'),
    (e_crema_08, t1, r_crema, date '2026-06-08', 'CREMA-FX-20260608', javi, 'sistema');
  insert into public.elaboracion_lotes (tenant_id, elaboracion_id, ingrediente_id, lote_id) values
    (t1, e_crema_04, leche, l31), (t1, e_crema_04, maicena, m07),
    (t1, e_crema_08, leche, l31), (t1, e_crema_08, maicena, m07);

  -- Producciones (nacen del cierre; aquí bajo la RPC canónica)
  perform set_config('app.rpc', 'cerrar_dia_produccion', true);
  insert into public.producciones (tenant_id, producto_id, receta_id, fecha, lote_interno,
                                   cantidad, confirmada_por, canal) values
    (t1, p_bollitos, r_bollitos, date '2026-06-10', 'BOLLITOS-FX-20260610', 20, javi, 'sistema'),
    (t1, p_bollitos, r_bollitos, date '2026-06-09', 'BOLLITOS-FX-20260609', 20, javi, 'sistema'),
    (t1, p_chapatas, r_chapatas, date '2026-06-09', 'CHAPATAS-FX-20260609', 10, javi, 'sistema'),
    (t1, p_rellena,  r_rellena,  date '2026-06-10', 'CHAPATA-RELLENA-FX-20260610', 8, javi, 'sistema'),
    (t1, p_brownies, r_brownies, date '2026-06-11', 'BROWNIES-FX-20260611', 12, javi, 'sistema'),
    (t1, p_hogazas,  r_hogazas,  date '2026-06-12', 'HOGAZAS-FX-20260612', 6, javi, 'sistema'),
    (t1, p_bollitos, r_bollitos, date '2026-06-12', 'BOLLITOS-FX-20260612', 15, javi, 'sistema'),
    (t1, p_roscon,   null,       date '2026-06-13', 'ROSCON-FX-20260613', 4, javi, 'sistema'),
    (t1, p_tarta,    r_tarta,    date '2026-06-13', 'TARTA-QUESO-FX-20260613', 2, javi, 'sistema'),
    (t1, p_hogazas,  r_hogazas,  date '2026-06-14', 'HOGAZAS-FX-20260614', 6, javi, 'sistema'),
    (t1, p_bollitos, r_bollitos, date '2026-06-14', 'BOLLITOS-FX-20260614', 18, javi, 'sistema'),
    (tb, p_b, null, date '2026-06-10', 'PRODUCTO-B-20260610', 5, perfil_b, 'sistema');

  -- Overrides (caso 2: cobertura total del relevo del 09; caso 5: cobertura parcial del 12)
  perform set_config('app.rpc', 'asignar_lote_a_produccion', true);
  insert into public.produccion_lotes (tenant_id, producto_id, fecha, ingrediente_id,
                                       lote_id, asignado_por, canal) values
    (t1, p_bollitos, date '2026-06-09', harina, h101, javi, 'sistema'),
    (t1, p_chapatas, date '2026-06-09', harina, h102, javi, 'sistema'),
    (t1, p_hogazas,  date '2026-06-12', harina, h103, javi, 'sistema');

  -- Caso 7: cierre confirmado con línea pendiente (la tarta sin cantidad)
  perform set_config('app.rpc', '', true);
  insert into public.cierres_dia (tenant_id, fecha, foto_path) values
    (t1, date '2026-06-14', 'fixtures/hoja-20260614.jpg');
  perform set_config('app.rpc', 'cerrar_dia_produccion', true);
  update public.cierres_dia
     set estado = 'confirmado', confirmado_en = now(), confirmado_por = javi,
         canal_confirmacion = 'sistema',
         lineas_pendientes = '[{"texto_crudo":"T. queso","motivo":"cantidad_sin_resolver","candidatos":["Tarta de queso fx"]}]'
   where tenant_id = t1 and fecha = date '2026-06-14';
  perform set_config('app.rpc', '', true);
end $$;

-- ---------- Helpers de aserción ----------
create or replace function pg_temp.arbol(p_lote_interno text) returns jsonb language sql as $$
  select public.trazabilidad_produccion(p.id)
  from public.producciones p
  where p.lote_interno = p_lote_interno and p.corregida_por is null
$$;
create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- ---------- Caso 1 — un único lote vigente (+ reconstrucción histórica) ----------
do $$
declare a jsonb := pg_temp.arbol('BOLLITOS-FX-20260610');
begin
  perform pg_temp.chk(a->'arbol'->'hijos'->0->>'n_lote' = 'H-102'
    and a->'arbol'->'hijos'->0->>'origen' = 'por_defecto'
    and jsonb_array_length(a->'huecos') = 0,
    '(caso 1): 10-jun resuelve H-102 por defecto, 0 huecos');
  -- Reconstrucción: H-102 consta HOY agotado (12-jun) y el resultado es idéntico;
  -- lote_vigente jamás lee `estado` (T03 decisión 2).
  perform pg_temp.chk(public.lote_vigente(
      '00000000-0000-4000-8000-000000000101', date '2026-06-10')->'lote'->>'n_lote' = 'H-102',
    '(caso 1b): reconstrucción histórica — la vigencia del 10-jun ignora el estado actual');
end $$;

-- ---------- Caso 2 — override intradía con cobertura total ----------
do $$
declare a jsonb := pg_temp.arbol('BOLLITOS-FX-20260609');
        b jsonb := pg_temp.arbol('CHAPATAS-FX-20260609');
begin
  perform pg_temp.chk(a->'arbol'->'hijos'->0->>'n_lote' = 'H-101'
    and a->'arbol'->'hijos'->0->>'origen' = 'override'
    and b->'arbol'->'hijos'->0->>'n_lote' = 'H-102'
    and b->'arbol'->'hijos'->0->>'origen' = 'override'
    and jsonb_array_length(a->'huecos') = 0 and jsonb_array_length(b->'huecos') = 0,
    '(caso 2): el override gana en ambas producciones del día con relevo');
end $$;

-- ---------- Caso 3 — cadena con intermedia: lotes del día de la CREMA ----------
do $$
declare a jsonb := pg_temp.arbol('CHAPATA-RELLENA-FX-20260610');
        crema jsonb;
begin
  select h into crema from jsonb_array_elements(a->'arbol'->'hijos') h
   where h->>'tipo' = 'elaboracion';
  perform pg_temp.chk(crema->>'fecha' = '2026-06-08'
    and crema->>'lote_interno' = 'CREMA-FX-20260608',
    '(caso 3a): elaboración aplicable = la más reciente ≤ D (08-jun, no 04-jun)');
  perform pg_temp.chk(
    (select h->>'n_lote' from jsonb_array_elements(crema->'hijos') h
      where h->>'ingrediente' = 'Leche fixture') = 'L-31',
    '(caso 3b): la crema hereda L-31 del lunes, NO L-32 abierto el día de la producción');
  perform pg_temp.chk(
    (select h->>'n_lote' from jsonb_array_elements(a->'arbol'->'hijos') h
      where h->>'tipo' = 'lote') = 'H-102'
    and jsonb_array_length(a->'huecos') = 0,
    '(caso 3c): el ingrediente directo resuelve por vigencia y el árbol tiene 2 niveles sin huecos');
end $$;

-- ---------- Caso 4 — sin lote abierto: hueco explícito, el vecino resuelve ----------
do $$
declare a jsonb := pg_temp.arbol('BROWNIES-FX-20260611');
begin
  perform pg_temp.chk(
    (select h->>'motivo' from jsonb_array_elements(a->'arbol'->'hijos') h
      where h->>'ingrediente' = 'Cacao fixture') = 'sin_lote',
    '(caso 4a): cacao con lote cerrado + apertura posterior → sin_lote (recibir no es abrir)');
  perform pg_temp.chk(
    (select h->>'n_lote' from jsonb_array_elements(a->'arbol'->'hijos') h
      where h->>'ingrediente' = 'Mantequilla fixture') = 'MT-04'
    and jsonb_array_length(a->'huecos') = 1,
    '(caso 4b): la mantequilla resuelve con normalidad pese al hueco vecino — cardinalidad honesta');
end $$;

-- ---------- Caso 5 — relevo sin cobertura total: requiere_override con candidatos ----------
do $$
declare a jsonb := pg_temp.arbol('HOGAZAS-FX-20260612');
        b jsonb := pg_temp.arbol('BOLLITOS-FX-20260612');
        nodo jsonb;
begin
  perform pg_temp.chk(a->'arbol'->'hijos'->0->>'n_lote' = 'H-103'
    and a->'arbol'->'hijos'->0->>'origen' = 'override',
    '(caso 5a): hogazas con override → H-103');
  nodo := b->'arbol'->'hijos'->0;
  perform pg_temp.chk(nodo->>'motivo' = 'requiere_override'
    and jsonb_array_length(nodo->'candidatos') = 2
    and (nodo->'candidatos') @> '[{"n_lote":"H-102"}]' and (nodo->'candidatos') @> '[{"n_lote":"H-103"}]',
    '(caso 5b): bollitos sin override → requiere_override con AMBOS candidatos, jamás "el viejo por defecto"');
end $$;

-- ---------- Caso 6 — sin_receta / receta_no_validada ----------
do $$
declare a jsonb := pg_temp.arbol('ROSCON-FX-20260613');
        b jsonb := pg_temp.arbol('TARTA-QUESO-FX-20260613');
begin
  perform pg_temp.chk(a->'arbol'->>'motivo' = 'sin_receta'
    and a->'produccion'->>'lote_interno' = 'ROSCON-FX-20260613',
    '(caso 6a): producción sin receta congelada → nodo sin_receta, la producción APARECE');
  perform pg_temp.chk(b->'arbol'->>'motivo' = 'receta_no_validada'
    and (b->'arbol'->'hijos') is null,
    '(caso 6b): receta en borrador → receta_no_validada SIN expansión del BOM');
end $$;

-- ---------- Caso 7 — línea pendiente del cierre: el motor no inventa producciones ----------
do $$
begin
  perform pg_temp.chk(
    (select count(*) from public.producciones
      where fecha = date '2026-06-14' and corregida_por is null
        and tenant_id = '00000000-0000-4000-8000-000000000001') = 2
    and pg_temp.arbol('HOGAZAS-FX-20260614')->'arbol'->'hijos'->0->>'n_lote' = 'H-103'
    and (select cd.lineas_pendientes->0->>'texto_crudo' from public.cierres_dia cd
          where cd.fecha = date '2026-06-14') = 'T. queso',
    '(caso 7): las producciones computables resuelven; la línea pendiente vive en el cierre (informe_dia la mostrará, T31)');
end $$;

-- ---------- T79 — consulta inversa ----------
do $$
declare r jsonb; hit jsonb;
begin
  -- (a) lote de proveedor, matching insensible a formato ("h 102" → H-102)
  r := public.trazabilidad_lote('h 102');
  select x into hit from jsonb_array_elements(r->'resultados') x
   where x->>'tipo' = 'lote_proveedor' and x->'detalle'->>'n_lote' = 'H-102';
  perform pg_temp.chk(hit is not null
    and (hit->'detalle'->'producciones') @> '[{"lote_interno":"BOLLITOS-FX-20260610"}]'
    and (hit->'detalle'->'producciones') @> '[{"lote_interno":"CHAPATAS-FX-20260609","via":"directo","origen":"override"}]'
    and not (hit->'detalle'->'producciones') @> '[{"lote_interno":"BOLLITOS-FX-20260609"}]',
    '(T79a): lote proveedor → producciones que lo consumieron (por defecto y override), sin falsos positivos');
  -- (a2) la leche L-31 llega a la chapata rellena VÍA la crema del lunes
  r := public.trazabilidad_lote('L-31');
  select x into hit from jsonb_array_elements(r->'resultados') x
   where x->>'tipo' = 'lote_proveedor' and x->'detalle'->>'n_lote' = 'L-31';
  perform pg_temp.chk(
    (hit->'detalle'->'elaboraciones') @> '[{"lote_interno":"CREMA-FX-20260608"}]'
    and (hit->'detalle'->'producciones') @> '[{"lote_interno":"CHAPATA-RELLENA-FX-20260610","via":"intermedia"}]',
    '(T79b): el lote de la nata/leche del lunes aparece en la elaboración y en la producción que la consumió');
  -- (b) lote interno → árbol completo
  r := public.trazabilidad_lote('CHAPATA-RELLENA-FX-20260610');
  perform pg_temp.chk(
    (select count(*) from jsonb_array_elements(r->'resultados') x
      where x->>'tipo' = 'produccion') = 1,
    '(T79c): búsqueda por lote interno devuelve la producción con su cadena');
  -- vacío honesto
  perform pg_temp.chk(
    public.trazabilidad_lote('NO-EXISTE-999') = '{"resultados": []}'::jsonb,
    '(T79d): lote inexistente → vacío honesto, nunca error');
end $$;

-- ---------- Aislamiento de tenant (RLS atraviesa el motor: SECURITY INVOKER) ----------
do $$
declare prod_b uuid; r jsonb;
begin
  select id into prod_b from public.producciones where lote_interno = 'PRODUCTO-B-20260610';
  -- Como Javi (tenant Vynia): la producción del tenant B no existe para el motor
  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a1', true);
  set local role authenticated;
  r := public.trazabilidad_produccion(prod_b);
  perform pg_temp.chk(r is null,
    '(tenant): el motor no ve producciones de otro tenant (RLS, SECURITY INVOKER)');
  r := public.trazabilidad_lote('HB-1');
  perform pg_temp.chk(r = '{"resultados": []}'::jsonb,
    '(tenant): la inversa no ve lotes de otro tenant');
  -- Y como Javi las suyas SÍ (sanity del propio test)
  r := public.trazabilidad_lote('H-103');
  perform pg_temp.chk(jsonb_array_length(r->'resultados') >= 1,
    '(tenant): el mismo rol autenticado sí ve los lotes de su tenant');
  reset role;
end $$;

-- ---------- Anti-hueco-silencioso: toda línea del BOM produce nodo ----------
do $$
declare a jsonb;
begin
  -- Chapata rellena: 2 líneas de receta (harina + crema) → exactamente 2 hijos
  a := pg_temp.arbol('CHAPATA-RELLENA-FX-20260610');
  perform pg_temp.chk(jsonb_array_length(a->'arbol'->'hijos') = 2,
    '(anti-hueco a): nº de hijos = nº de líneas del BOM, nunca menos');
  -- Brownies: 2 líneas, una sin lote → 2 hijos igualmente (3 lotes + 2 huecos jamás se convierte en árbol de 3)
  a := pg_temp.arbol('BROWNIES-FX-20260611');
  perform pg_temp.chk(jsonb_array_length(a->'arbol'->'hijos') = 2
    and (select count(*) from jsonb_array_elements(a->'arbol'->'hijos') h
          where h->>'tipo' = 'faltante') = 1,
    '(anti-hueco b): el hueco es un nodo, no una omisión');
  -- bom_expandido: niveles correctos
  perform pg_temp.chk(
    (select count(*) filter (where l->>'nivel' = '1') = 2
        and count(*) filter (where l->>'nivel' = '2') = 2
     from jsonb_array_elements(public.bom_expandido(
       '00000000-0000-4000-8000-000000000404')) l),
    '(T22): bom_expandido devuelve nivel 1 (harina+crema) y nivel 2 (leche+maicena)');
end $$;

-- ---------- 022: el lote dice de dónde y de cuándo viene ----------
-- Reporte de Elena («falta la fecha de recepción al abrir un registro») y
-- hallazgo 04 de la auditoría del 7-sep. Lo que importa no es que el dato
-- exista en algún sitio: es que viaje en el ÁRBOL, que es lo que se congela en
-- el informe y acaba en el papel del inspector.
do $$
declare
  h103 constant uuid := '00000000-0000-4000-8000-000000000303';
  j jsonb; a jsonb; hoja jsonb; inv jsonb;
begin
  j := public.fn_lote_json(h103);
  perform pg_temp.chk(j->'recepcion'->>'fecha' = '2026-06-01',
    '(022a): fn_lote_json lleva la fecha de recepción del lote');
  perform pg_temp.chk(j->'recepcion'->>'proveedor' = 'Molinos Test',
    '(022b): fn_lote_json lleva el proveedor del lote');
  perform pg_temp.chk(j->'recepcion'->>'recepcion_id' is not null,
    '(022c): fn_lote_json enlaza con su recepción de origen');

  -- El camino que de verdad importa: la hoja de lote del árbol de producción.
  a := pg_temp.arbol('CHAPATA-RELLENA-FX-20260610');
  select h into hoja
    from jsonb_array_elements(a->'arbol'->'hijos') h
   where h->>'tipo' = 'lote' limit 1;
  perform pg_temp.chk(hoja->'recepcion'->>'fecha' = '2026-06-01'
                  and hoja->'recepcion'->>'proveedor' = 'Molinos Test',
    '(022d): el árbol del inspector dice de quién vino cada lote y cuándo entró');

  -- No regresión de T79: la inversa componía su propio bloque `recepcion` con
  -- `||`; ahora fn_lote_json ya lo trae. Los dos tienen que coincidir, si no
  -- el mismo lote se contaría de dos maneras según por dónde se mire.
  inv := (select r->'detalle'
            from jsonb_array_elements(public.trazabilidad_lote('H-103')->'resultados') r
           where r->>'tipo' = 'lote_proveedor' limit 1);
  perform pg_temp.chk(inv->'recepcion' = j->'recepcion',
    '(022e): la consulta inversa y el árbol cuentan la misma recepción');
end $$;

rollback;
\echo '=== Suite del motor: todos los tests PASS (fixtures revertidos) ==='

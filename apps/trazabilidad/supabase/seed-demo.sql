-- ============================================================
-- seed-demo.sql — datos FICTICIOS del obrador de demostración («Obrador Demo»)
--
-- Qué hace: deja el proyecto de Supabase de la demo pública en un estado conocido y completo:
-- un obrador con catálogo, recetas, recepciones confirmadas con sus lotes, dos cierres de día,
-- un informe fijado y borradores de extracción (un albarán y una hoja de jornada) listos para
-- revisar. Todo con fechas RELATIVAS a hoy, así que la demo siempre parece viva.
--
-- Cómo se usa (el procedimiento completo está en docs/despliegue-demo.md):
--   psql "$DEMO_DB_URL" -v ON_ERROR_STOP=1 -f supabase/seed-demo.sql
-- Es IDEMPOTENTE: cada ejecución borra los datos del obrador demo y los vuelve a crear. La
-- acción de GitHub «demo-reset» lo corre cada noche.
--
-- ⚠ NUNCA contra el obrador real. Falla cerrado: si la base tiene algún obrador que no sea
-- `demo`, aborta sin tocar nada. Para vaciar usa `session_replication_role = replica` (así
-- se saltan los triggers de inmutabilidad); en Supabase el rol `postgres` puede hacerlo.
--
-- El usuario de acceso NO se crea aquí: va por la API de Auth (scripts/demo/crear-usuario-demo.sh)
-- con una contraseña que no vive en el repositorio. Este seed solo lo enlaza por su correo.
-- Cero datos reales: nombres, CIF, lotes, teléfonos y correos son inventados.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== seed-demo: Obrador Demo ==='

begin;
set local client_min_messages = warning;  -- los TRUNCATE ... CASCADE avisan de cada tabla

-- ---------- 0) Guarda: solo en una base que sea de demo ----------
do $$
begin
  if exists (select 1 from public.tenants where slug <> 'demo') then
    raise exception 'seed-demo: esta base tiene obradores que no son «demo» (%). No se toca nada.',
      (select string_agg(slug, ', ') from public.tenants where slug <> 'demo');
  end if;
end $$;

-- ---------- 1) Vaciar los datos del obrador demo (conserva tenants y perfiles) ----------
set local session_replication_role = replica;
do $$
declare t text;
begin
  for t in
    select tablename from pg_tables
     where schemaname = 'public' and tablename not in ('tenants', 'perfiles')
  loop
    execute format('truncate table public.%I restart identity cascade', t);
  end loop;
end $$;
set local session_replication_role = origin;

-- ---------- 2) Obrador, perfiles y contexto de las escrituras ----------
do $$ begin perform set_config('app.canal', 'sistema', true); end $$;  -- fn_audit falla cerrado sin canal

insert into public.tenants (id, nombre, slug)
values ('de000000-0000-4000-8000-000000000001', 'Obrador Demo', 'demo')
on conflict (slug) do nothing;

do $$ begin perform set_config('app.tenant_id', (select id::text from public.tenants where slug = 'demo'), true); end $$;

-- Perfil administrador (el que usa quien entra en la demo) y una operadora sin usuario.
insert into public.perfiles (id, tenant_id, nombre, rol)
values ('de000000-0000-4000-8000-000000000011', (select id from public.tenants where slug = 'demo'), 'Demo (administración)', 'admin'),
       ('de000000-0000-4000-8000-000000000012', (select id from public.tenants where slug = 'demo'), 'Marta (operadora)', 'operadora')
on conflict (id) do nothing;

do $$
declare u uuid;
begin
  select id into u from auth.users where email = 'demo@obrador-demo.example';
  if u is null then
    raise notice 'seed-demo: no existe el usuario demo@obrador-demo.example en Auth. Los datos se cargan igual; crea el usuario con scripts/demo/crear-usuario-demo.sh y vuelve a ejecutar este seed para enlazarlo.';
  else
    update public.perfiles set user_id = u
     where id = 'de000000-0000-4000-8000-000000000011' and user_id is distinct from u;
  end if;
end $$;

do $$ begin perform set_config('app.perfil_id', 'de000000-0000-4000-8000-000000000011', true); end $$;

-- Sustituye los marcadores @D+N@ / @D-N@ de un JSON por d0 ± N días (fechas relativas a hoy).
create or replace function pg_temp.fechas(txt text, d0 date) returns text language plpgsql as $f$
declare m text[]; out_ text := txt;
begin
  for m in select regexp_matches(txt, '@D([+-]\d+)@', 'g') loop
    out_ := replace(out_, '@D' || m[1] || '@', (d0 + m[1]::int)::text);
  end loop;
  return out_;
end $f$;

-- ---------- 3) Todo lo demás, en un solo bloque (fechas relativas a hoy, Europe/Madrid) ----------
do $$
declare
  t      constant uuid := 'de000000-0000-4000-8000-000000000001';
  admin_ constant uuid := 'de000000-0000-4000-8000-000000000011';
  d0     constant date := (now() at time zone 'Europe/Madrid')::date;
  r      record;
  rid    uuid;
  rcp    uuid;
  rcp_id uuid;
  ing    uuid;
  prod   uuid;
  cid    uuid;
  eid    uuid;
  lote   uuid;
  ref    uuid;
begin
  -- Proveedores (inventados) -----------------------------------------------------------
  insert into public.proveedores (tenant_id, nombre) values
    (t, 'HARINERA ANDALUZA, S.L.'),
    (t, 'DISTRIBUCIONES SIN GLUTEN DEL SUR, S.L.'),
    (t, 'LÁCTEOS DE LA JANDA, S.COOP.AND.'),
    (t, 'MOLINOS DEL GUADALETE, S.A.'),
    (t, 'COMERCIAL BAHÍA SUR DISTRIBUCIÓN, S.L.'),
    (t, 'GRANJA LOS OLIVOS, S.C.');

  -- Ingredientes: nombre, refrigerado, alérgenos, composición ---------------------------
  insert into public.ingredientes (tenant_id, nombre, refrigerado, alergenos, composicion, nota_alergenos) values
    (t, 'Harina panificable sin gluten (mix pan)', false, '{}', 'Almidón de maíz, harina de arroz, harina de mijo, psyllium', null),
    (t, 'Almidón de maíz', false, '{}', 'Almidón de maíz', null),
    (t, 'Psyllium (cáscara en polvo)', false, '{}', 'Cáscara de Plantago ovata', null),
    (t, 'Harina de arroz blanco', false, '{}', 'Arroz', null),
    (t, 'Levadura seca de panadería sin gluten', false, '{}', 'Saccharomyces cerevisiae', null),
    (t, 'Harina de trigo sarraceno', false, '{}', 'Trigo sarraceno', 'Apta para celíacos: no es trigo'),
    (t, 'Cobertura de chocolate negro 70%', false, '{soja}', 'Pasta de cacao, azúcar, manteca de cacao, lecitina de soja', 'Puede contener trazas de leche'),
    (t, 'Azúcar glas', false, '{}', 'Azúcar, almidón de maíz', null),
    (t, 'Mantequilla sin lactosa', true, '{leche}', 'Grasa de leche, lactasa', 'Sin lactosa, pero contiene proteína de leche'),
    (t, 'Nata para montar 35% MG', true, '{leche}', 'Nata', null),
    (t, 'Queso crema', true, '{leche}', 'Leche, nata, sal, fermentos', null),
    (t, 'Huevos categoría A', false, '{huevos}', 'Huevo', null);

  -- Productos ---------------------------------------------------------------------------
  insert into public.productos (tenant_id, nombre, slug) values
    (t, 'Bollitos', 'BOLLITOS'),
    (t, 'Hogaza de trigo sarraceno', 'HOGAZA-SARRACENO'),
    (t, 'Chapatas', 'CHAPATAS'),
    (t, 'Brownie de chocolate', 'BROWNIE'),
    (t, 'Tarta de queso', 'TARTA-QUESO'),
    (t, 'Magdalenas', 'MAGDALENAS'),
    (t, 'Pan de molde', 'PAN-MOLDE'),
    (t, 'Cookies', 'COOKIES');

  -- Alias: textos tal cual salen en los albaranes → entidad del catálogo ------------------
  for r in
    select * from (values
      ('proveedor', 'HARINERA ANDALUZA, S.L.', 'HARINERA ANDALUZA, S.L.'),
      ('ingrediente', 'HARINA PANIFICABLE SIN GLUTEN MIX PAN', 'Harina panificable sin gluten (mix pan)'),
      ('ingrediente', 'ALMIDON DE MAIZ EXTRA', 'Almidón de maíz'),
      ('ingrediente', 'PSYLLIUM HUSK 99% BOTE 500G', 'Psyllium (cáscara en polvo)'),
      ('ingrediente', 'HARINA DE ARROZ BLANCO', 'Harina de arroz blanco'),
      ('ingrediente', 'COBERTURA CHOCOLATE NEGRO 70% GOTAS 5KG', 'Cobertura de chocolate negro 70%'),
      ('ingrediente', 'AZUCAR GLAS ANTIAPELMAZANTE', 'Azúcar glas'),
      ('ingrediente', 'LEVADURA SECA PANADERIA S/GLUTEN 500G', 'Levadura seca de panadería sin gluten'),
      ('ingrediente', 'MANTEQUILLA SIN LACTOSA BLOQUE 1KG', 'Mantequilla sin lactosa'),
      ('ingrediente', 'NATA PARA MONTAR 35% MG BRIK 1L', 'Nata para montar 35% MG'),
      ('ingrediente', 'QUESO CREMA CUBO 2KG', 'Queso crema'),
      ('ingrediente', 'HARINA TRIGO SARRACENO SACO 25KG', 'Harina de trigo sarraceno'),
      -- Nombres tal cual llegan del sistema de pedidos → producto del catálogo (los lee reprocesar_pendientes)
      ('producto', 'Bollitos', 'Bollitos'),
      ('producto', 'Hogaza de trigo sarraceno', 'Hogaza de trigo sarraceno'),
      ('producto', 'Chapatas', 'Chapatas'),
      ('producto', 'Magdalenas', 'Magdalenas'),
      ('producto', 'Brownie', 'Brownie de chocolate')
    ) as v(tipo, texto, nombre)
  loop
    if r.tipo = 'proveedor' then
      select id into rid from public.proveedores where tenant_id = t and nombre = r.nombre;
      perform public.confirmar_alias('proveedor', r.texto, rid, 'sistema');
    elsif r.tipo = 'producto' then
      select id into rid from public.productos where tenant_id = t and nombre = r.nombre;
      perform public.confirmar_alias('producto', r.texto, rid, 'sistema');
    else
      select id into rid from public.ingredientes where tenant_id = t and nombre = r.nombre;
      perform public.confirmar_alias('ingrediente', r.texto, rid, 'sistema');
    end if;
  end loop;

  -- Recetario (BOM de 2 niveles): una intermedia y cinco finales --------------------------
  insert into public.recetas (tenant_id, nombre, slug, tipo) values
    (t, 'Mezcla de panadería sin gluten', 'MEZCLA-PANADERIA', 'intermedia'),
    (t, 'Bollitos', 'R-BOLLITOS', 'final'),
    (t, 'Hogaza de trigo sarraceno', 'R-HOGAZA-SARRACENO', 'final'),
    (t, 'Chapatas', 'R-CHAPATAS', 'final'),
    (t, 'Brownie de chocolate', 'R-BROWNIE', 'final'),
    (t, 'Tarta de queso', 'R-TARTA-QUESO', 'final');

  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id, cantidad, unidad)
  select t, (select id from public.recetas where tenant_id = t and nombre = v.receta),
         (select id from public.ingredientes where tenant_id = t and nombre = v.ing), v.cant, v.uni
    from (values
      ('Mezcla de panadería sin gluten', 'Harina panificable sin gluten (mix pan)', 1000, 'g'),
      ('Mezcla de panadería sin gluten', 'Almidón de maíz', 200, 'g'),
      ('Mezcla de panadería sin gluten', 'Psyllium (cáscara en polvo)', 40, 'g'),
      ('Mezcla de panadería sin gluten', 'Levadura seca de panadería sin gluten', 20, 'g'),
      ('Hogaza de trigo sarraceno', 'Harina de trigo sarraceno', 600, 'g'),
      ('Hogaza de trigo sarraceno', 'Harina de arroz blanco', 200, 'g'),
      ('Brownie de chocolate', 'Cobertura de chocolate negro 70%', 300, 'g'),
      ('Brownie de chocolate', 'Mantequilla sin lactosa', 200, 'g'),
      ('Brownie de chocolate', 'Huevos categoría A', 4, 'ud'),
      ('Brownie de chocolate', 'Azúcar glas', 150, 'g'),
      ('Tarta de queso', 'Queso crema', 600, 'g'),
      ('Tarta de queso', 'Nata para montar 35% MG', 250, 'ml'),
      ('Tarta de queso', 'Huevos categoría A', 3, 'ud'),
      ('Tarta de queso', 'Almidón de maíz', 30, 'g')
    ) as v(receta, ing, cant, uni);
  insert into public.receta_lineas (tenant_id, receta_id, subreceta_id, cantidad, unidad)
  select t, (select id from public.recetas where tenant_id = t and nombre = v.receta),
         (select id from public.recetas where tenant_id = t and nombre = 'Mezcla de panadería sin gluten'), v.cant, 'g'
    from (values ('Bollitos', 800), ('Chapatas', 900)) as v(receta, cant);

  update public.recetas set validada_por = admin_, validada_en = now() where tenant_id = t;

  insert into public.producto_mapeos (tenant_id, producto_id, receta_id)
  select t, p.id, rc.id
    from public.productos p join public.recetas rc
      on rc.tenant_id = t and rc.tipo = 'final'
     and rc.nombre = p.nombre
   where p.tenant_id = t;

  -- Recepciones CONFIRMADAS (con sus lotes, por la RPC canónica) --------------------------
  -- (nº, proveedor, hace_n_días, temperatura, [ingrediente, lote, caducidad en días, cantidad, unidad]…)
  for r in
    select * from (values
      (1, 'HARINERA ANDALUZA, S.L.', 12, null,
        '[["Harina panificable sin gluten (mix pan)","L-2437",160,2,"saco 25 kg"],["Almidón de maíz","L-2381",280,10,"kg"],["Psyllium (cáscara en polvo)","24/188",330,4,"ud"],["Harina de arroz blanco","L-2402",150,15,"kg"]]'),
      (2, 'DISTRIBUCIONES SIN GLUTEN DEL SUR, S.L.', 11, null,
        '[["Cobertura de chocolate negro 70%","LT-26-0512",400,5,"kg"],["Azúcar glas","26/144",300,10,"kg"],["Levadura seca de panadería sin gluten","LT-26-0498",240,6,"ud"]]'),
      (3, 'LÁCTEOS DE LA JANDA, S.COOP.AND.', 10, '3,5 °C',
        '[["Mantequilla sin lactosa","L 26178",60,5,"kg"],["Nata para montar 35% MG","26180B",25,12,"l"],["Queso crema","L 26175",30,6,"kg"]]'),
      (4, 'GRANJA LOS OLIVOS, S.C.', 10, null,
        '[["Huevos categoría A","H-26-331",20,180,"ud"]]'),
      (5, 'MOLINOS DEL GUADALETE, S.A.', 9, null,
        '[["Harina de trigo sarraceno","L.260618",270,25,"kg"]]')
    ) as v(n, prov, dias, temp, lineas)
  loop
    insert into public.recepciones (tenant_id, proveedor_id, fecha, check_etiquetado_sg,
                                    temperatura_estado, temperatura_rango)
    values (t, (select id from public.proveedores where tenant_id = t and nombre = r.prov),
            d0 - r.dias, true,
            case when r.temp is null then 'no_aplica'::public.estado_temperatura else 'registrada' end, r.temp)
    returning id into rcp;
    insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original, ingrediente_id,
                                         n_lote, caducidad, cantidad, unidad)
    select t, rcp, l->>0, (select id from public.ingredientes where tenant_id = t and nombre = l->>0),
           l->>1, d0 + (l->>2)::int, (l->>3)::numeric, l->>4
      from jsonb_array_elements(r.lineas::jsonb) l;
    perform public.confirmar_recepcion(rcp, 'sistema');
  end loop;

  -- Lotes en uso: se abren días antes de producir (un lote abierto por ingrediente) --------
  for r in
    select * from (values
      ('Harina panificable sin gluten (mix pan)', 8), ('Almidón de maíz', 8), ('Psyllium (cáscara en polvo)', 8),
      ('Harina de arroz blanco', 8), ('Levadura seca de panadería sin gluten', 8), ('Harina de trigo sarraceno', 7),
      ('Cobertura de chocolate negro 70%', 7), ('Azúcar glas', 7), ('Mantequilla sin lactosa', 7),
      ('Nata para montar 35% MG', 6), ('Queso crema', 6), ('Huevos categoría A', 7)
    ) as v(ing, dias)
  loop
    select l.id into lote
      from public.lotes l join public.ingredientes i on i.id = l.ingrediente_id
     where l.tenant_id = t and i.nombre = r.ing;
    perform public.abrir_lote(lote, d0 - r.dias, 'sistema');
  end loop;

  -- Elaboraciones intermedias (mezcla de panadería) de los días 5 y 4 ------------------------
  for r in select * from (values (5), (4)) as v(dias) loop
    perform set_config('app.rpc', 'crear_elaboracion', true);
    insert into public.elaboraciones (tenant_id, receta_id, fecha, lote_interno, confirmada_por, canal)
    values (t, (select id from public.recetas where tenant_id = t and nombre = 'Mezcla de panadería sin gluten'),
            d0 - r.dias, 'MEZCLA-PANADERIA-' || to_char(d0 - r.dias, 'YYYYMMDD'), admin_, 'sistema')
    returning id into eid;
    insert into public.elaboracion_lotes (tenant_id, elaboracion_id, ingrediente_id, lote_id)
    select t, eid, i.id,
           (select l.id from public.lotes l
             where l.ingrediente_id = i.id and l.fecha_apertura <= d0 - r.dias
             order by l.fecha_apertura limit 1)
      from public.ingredientes i
     where i.tenant_id = t and i.nombre in ('Harina panificable sin gluten (mix pan)', 'Almidón de maíz',
                                            'Psyllium (cáscara en polvo)', 'Levadura seca de panadería sin gluten');
    perform set_config('app.rpc', '', true);
  end loop;

  -- Pedidos de contraste (referencia): lo que el sistema de pedidos contó para los días cerrados
  perform public.ejecutar_sync(t, 'demo', d0 - 4, d0 - 3, jsonb_build_array(
    jsonb_build_object('id_externo', 'demo-1', 'fecha', d0 - 4, 'producto_crudo', 'Bollitos', 'cantidad', 24),
    jsonb_build_object('id_externo', 'demo-2', 'fecha', d0 - 4, 'producto_crudo', 'Hogaza de trigo sarraceno', 'cantidad', 6),
    jsonb_build_object('id_externo', 'demo-3', 'fecha', d0 - 4, 'producto_crudo', 'Chapatas', 'cantidad', 12),
    jsonb_build_object('id_externo', 'demo-4', 'fecha', d0 - 3, 'producto_crudo', 'Bollitos', 'cantidad', 18),
    jsonb_build_object('id_externo', 'demo-5', 'fecha', d0 - 3, 'producto_crudo', 'Magdalenas', 'cantidad', 12),
    jsonb_build_object('id_externo', 'demo-6', 'fecha', d0 - 3, 'producto_crudo', 'Brownie', 'cantidad', 10)),
    'manual_web', 'seed-demo');
  -- Identifica los pedidos con los alias de producto aprendidos arriba (misma RPC que usa el sync).
  perform public.reprocesar_pendientes(t, 'demo');

  -- Cierres de día CONFIRMADOS (hace 4 y 3 días) y el del día siguiente sin cerrar ----------
  -- Día −4: solo productos con receta (informe limpio, queda FIJADO). Día −3: incluye Magdalenas,
  -- que no tienen receta asignada → el informe enseña el hueco «sin receta».
  insert into public.cierres_dia (tenant_id, fecha, foto_path)
  values (t, d0 - 4, t || '/hoja_jornada/demo-dia-menos-4.pdf') returning id into cid;
  perform public.cerrar_dia_produccion(cid, jsonb_build_array(
    jsonb_build_object('producto_id', (select id from public.productos where tenant_id = t and nombre = 'Bollitos'),
      'texto', 'Bollitos', 'cantidad', 28, 'cantidad_pedidos', 24, 'sobrante', 4),
    jsonb_build_object('producto_id', (select id from public.productos where tenant_id = t and nombre = 'Hogaza de trigo sarraceno'),
      'texto', 'Hogaza de trigo sarraceno', 'cantidad', 7, 'cantidad_pedidos', 6, 'sobrante', 1),
    jsonb_build_object('producto_id', (select id from public.productos where tenant_id = t and nombre = 'Chapatas'),
      'texto', 'Chapatas', 'cantidad', 14, 'cantidad_pedidos', 12, 'sobrante', 2),
    jsonb_build_object('producto_id', (select id from public.productos where tenant_id = t and nombre = 'Brownie de chocolate'),
      'texto', 'Brownie de chocolate', 'cantidad', 11, 'cantidad_pedidos', 8, 'sobrante', 3),
    jsonb_build_object('producto_id', (select id from public.productos where tenant_id = t and nombre = 'Tarta de queso'),
      'texto', 'Tarta de queso', 'cantidad', 3, 'cantidad_pedidos', 2, 'sobrante', 1)), 'sistema');

  insert into public.cierres_dia (tenant_id, fecha, foto_path)
  values (t, d0 - 3, t || '/hoja_jornada/demo-dia-menos-3.pdf') returning id into cid;
  perform public.cerrar_dia_produccion(cid, jsonb_build_array(
    jsonb_build_object('producto_id', (select id from public.productos where tenant_id = t and nombre = 'Bollitos'),
      'texto', 'Bollitos', 'cantidad', 20, 'cantidad_pedidos', 18, 'sobrante', 2),
    jsonb_build_object('producto_id', (select id from public.productos where tenant_id = t and nombre = 'Hogaza de trigo sarraceno'),
      'texto', 'Hogaza t. sarraceno', 'cantidad', 6, 'cantidad_pedidos', 5, 'sobrante', 1),
    jsonb_build_object('producto_id', (select id from public.productos where tenant_id = t and nombre = 'Brownie de chocolate'),
      'texto', 'Brownie', 'cantidad', 10, 'cantidad_pedidos', 10, 'sobrante', 0),
    jsonb_build_object('producto_id', (select id from public.productos where tenant_id = t and nombre = 'Magdalenas'),
      'texto', 'Magdalenas', 'cantidad', 16, 'cantidad_pedidos', 12, 'sobrante', 4)), 'sistema');

  -- Informe del día −4 FIJADO (snapshot inmutable con hash) ------------------------------
  perform public.fijar_informe(d0 - 4, 'sistema');

  -- APPCC: temperaturas y cloro de los últimos días ----------------------------------------
  for r in select generate_series(4, 1, -1) as dias loop
    perform public.registrar_appcc(
      jsonb_build_object('temperatura_nevera', 3.5 + (r.dias % 3) * 0.5,
                         'temperatura_arcon', -19 - (r.dias % 2),
                         'cloro_agua', 0.5 + (r.dias % 3) * 0.1),
      d0 - r.dias, null, 'sistema');
  end loop;

  -- Borradores de extracción ya «leídos» (precargados desde fixtures/demo; en la demo no hay IA) ----
  -- Se ven en Recepciones (cola de revisión) y en Cierres, listos para revisar y confirmar a mano.
  -- Albarán 1: ingredientes que no están en el catálogo → la cola enseña las líneas por resolver.
  select (public.srv_crear_borrador_recepcion(t, admin_, 'albaran',
            t || '/albaran/demo-borrador-1.pdf', 'sistema', 'demo-borrador-albaran-1'))->>'recepcion_id'
    into rcp_id;
  perform public.srv_guardar_extraccion(t, admin_, 'recepcion', rcp_id::uuid,
    jsonb_build_object('extraccion', pg_temp.fechas($j${"schema_version": "albaran.v0", "tipo_documento": "albaran", "ilegible": false, "motivo_ilegible": null, "cabecera": {"proveedor": {"valor": "COMERCIAL BAHÍA SUR DISTRIBUCIÓN, S.L.", "confianza": 1, "ilegible": false}, "fecha": {"valor": "@D-1@", "confianza": 1, "ilegible": false}, "numero_documento": {"valor": "A/26/03118", "confianza": 1, "ilegible": false}}, "lineas": [{"texto_original": "HARINA DE TEFF INTEGRAL ECO 1KG  Lot 25/311 · CAD: 20/10/2026  6 UDS", "producto_texto": {"valor": "HARINA DE TEFF INTEGRAL ECO 1KG", "confianza": 1, "ilegible": false}, "cantidad": {"valor": 6, "confianza": 1, "ilegible": false}, "unidad": {"valor": "ud", "confianza": 1, "ilegible": false}, "numero_lote": {"valor": "25/311", "confianza": 1, "ilegible": false}, "caducidad": {"valor": "@D+45@", "confianza": 1, "ilegible": false}}, {"texto_original": "CHOCOLATE BLANCO 34% S/GLUTEN TABLETA 1KG  L-8842 · CAD: 03/2027  3 UDS", "producto_texto": {"valor": "CHOCOLATE BLANCO 34% S/GLUTEN TABLETA 1KG", "confianza": 1, "ilegible": false}, "cantidad": {"valor": 3, "confianza": 1, "ilegible": false}, "unidad": {"valor": "ud", "confianza": 1, "ilegible": false}, "numero_lote": {"valor": "L-8842", "confianza": 1, "ilegible": false}, "caducidad": {"valor": "@D+300@", "confianza": 1, "ilegible": false}}, {"texto_original": "AZUCAR MORENO CAÑA INTEGRAL  L-8801 · CAD: 12/2027  5 KG", "producto_texto": {"valor": "AZUCAR MORENO CAÑA INTEGRAL", "confianza": 1, "ilegible": false}, "cantidad": {"valor": 5, "confianza": 1, "ilegible": false}, "unidad": {"valor": "kg", "confianza": 1, "ilegible": false}, "numero_lote": {"valor": "L-8801", "confianza": 1, "ilegible": false}, "caducidad": {"valor": "@D+400@", "confianza": 1, "ilegible": false}}], "campos_no_reconocidos": [{"texto": "Muelle de Ejemplo, Local 9 · 11000 Puerto Muestra (Cádiz) · CIF B-00567891 · Tel. 600 00 00 04", "zona": "cabecera"}, {"texto": "CLIENTE: OBRADOR DEMO · RUTA: DEM-02", "zona": "cabecera"}, {"texto": "Atendido por: MARIO · IVA incluido en tarifa", "zona": "pie"}, {"texto": "Reclamaciones en el momento de la entrega. Gracias por su confianza.", "zona": "pie"}]}$j$, d0)::jsonb,
                       'metadatos', jsonb_build_object('modelo', 'demo-precargado', 'prompt_version', 'demo',
                                                       'schema_version', 'albaran.v0', 'valida', true)), 'sistema');
  -- Albarán 2: refrigerados de lácteos; hecho hoy, con la temperatura pendiente de anotar.
  select (public.srv_crear_borrador_recepcion(t, admin_, 'albaran',
            t || '/albaran/demo-borrador-2.pdf', 'sistema', 'demo-borrador-albaran-2'))->>'recepcion_id'
    into rcp_id;
  perform public.srv_guardar_extraccion(t, admin_, 'recepcion', rcp_id::uuid,
    jsonb_build_object('extraccion', pg_temp.fechas($j${"schema_version": "albaran.v0", "tipo_documento": "albaran", "ilegible": false, "motivo_ilegible": null, "cabecera": {"proveedor": {"valor": "LÁCTEOS DE LA JANDA, S.COOP.AND.", "confianza": 1, "ilegible": false}, "fecha": {"valor": "@D-0@", "confianza": 1, "ilegible": false}, "numero_documento": {"valor": "26-0921", "confianza": 1, "ilegible": false}}, "lineas": [{"texto_original": "MANTEQUILLA 82% MG PLACA 2,5KG  4 UD  L 26182 06:05  02/10/2026", "producto_texto": {"valor": "MANTEQUILLA 82% MG PLACA 2,5KG", "confianza": 1, "ilegible": false}, "cantidad": {"valor": 4, "confianza": 1, "ilegible": false}, "unidad": {"valor": "ud", "confianza": 1, "ilegible": false}, "numero_lote": {"valor": "L 26182 06:05", "confianza": 1, "ilegible": false}, "caducidad": {"valor": "@D+40@", "confianza": 1, "ilegible": false}}, {"texto_original": "NATA UHT 35% MG 1L  2 CAJAS (12x1L)  26184A  30/11/2026", "producto_texto": {"valor": "NATA UHT 35% MG 1L", "confianza": 1, "ilegible": false}, "cantidad": {"valor": 2, "confianza": 1, "ilegible": false}, "unidad": {"valor": null, "confianza": 1, "ilegible": false}, "numero_lote": {"valor": "26184A", "confianza": 1, "ilegible": false}, "caducidad": {"valor": "@D+12@", "confianza": 1, "ilegible": false}}, {"texto_original": "QUESO MASCARPONE TARRINA 500G  6 UD  L 26181 09:14  12/08/2026", "producto_texto": {"valor": "QUESO MASCARPONE TARRINA 500G", "confianza": 1, "ilegible": false}, "cantidad": {"valor": 6, "confianza": 1, "ilegible": false}, "unidad": {"valor": "ud", "confianza": 1, "ilegible": false}, "numero_lote": {"valor": "L 26181 09:14", "confianza": 1, "ilegible": false}, "caducidad": {"valor": "@D+35@", "confianza": 1, "ilegible": false}}], "campos_no_reconocidos": [{"texto": "Ctra. de Ejemplo, km 1 · 11000 Villa Muestra (Cádiz) · CIF F-00345678", "zona": "cabecera"}, {"texto": "Cliente: Obrador Demo", "zona": "cabecera"}, {"texto": "Producto refrigerado — Transporte refrigerado — Tª vehículo a la entrega: 2,9 ºC", "zona": "pie"}, {"texto": "Conservar entre 0 y 6 ºC. Verificar temperatura en recepción.", "zona": "pie"}, {"texto": "Leche de vacas de pasto de La Janda. R.G.S.E.A.A. 15.007412/CA · Devoluciones: 24 h desde la entrega.", "zona": "pie"}]}$j$, d0)::jsonb,
                       'metadatos', jsonb_build_object('modelo', 'demo-precargado', 'prompt_version', 'demo',
                                                       'schema_version', 'albaran.v0', 'valida', true)), 'sistema');
  -- Hoja de fin de jornada de ayer, sin confirmar.
  select (public.srv_crear_borrador_cierre(t, admin_, t || '/hoja_jornada/demo-borrador-ayer.pdf',
            d0 - 1, 'sistema', 'demo-borrador-hoja-ayer'))->>'cierre_id'
    into cid;
  perform public.srv_guardar_extraccion(t, admin_, 'cierre', cid,
    jsonb_build_object('extraccion', pg_temp.fechas($j${"schema_version": "hoja-jornada.v0", "tipo_documento": "hoja_jornada", "ilegible": false, "motivo_ilegible": null, "cabecera": {"fecha": {"valor": "@D-1@", "confianza": 1, "ilegible": false}}, "lineas": [{"texto_original": "Bollitos    18    2", "producto_texto": {"valor": "Bollitos", "confianza": 1, "ilegible": false}, "pedidos": {"valor": 18, "confianza": 1, "ilegible": false}, "sobrante": {"valor": 2, "confianza": 1, "ilegible": false}}, {"texto_original": "Hogaza t. sarraceno    5    1", "producto_texto": {"valor": "Hogaza t. sarraceno", "confianza": 1, "ilegible": false}, "pedidos": {"valor": 5, "confianza": 1, "ilegible": false}, "sobrante": {"valor": 1, "confianza": 1, "ilegible": false}}, {"texto_original": "Brownie    10    0", "producto_texto": {"valor": "Brownie", "confianza": 1, "ilegible": false}, "pedidos": {"valor": 10, "confianza": 1, "ilegible": false}, "sobrante": {"valor": 0, "confianza": 1, "ilegible": false}}, {"texto_original": "Chapatas    [tachado: 12] 14    3", "producto_texto": {"valor": "Chapatas", "confianza": 1, "ilegible": false}, "pedidos": {"valor": 14, "confianza": 1, "ilegible": false}, "sobrante": {"valor": 3, "confianza": 1, "ilegible": false}}, {"texto_original": "Tarta queso    3    1", "producto_texto": {"valor": "Tarta queso", "confianza": 1, "ilegible": false}, "pedidos": {"valor": 3, "confianza": 1, "ilegible": false}, "sobrante": {"valor": 1, "confianza": 1, "ilegible": false}}, {"texto_original": "se me olvidaba!! Magdalenas 12 4", "producto_texto": {"valor": "Magdalenas", "confianza": 1, "ilegible": false}, "pedidos": {"valor": 12, "confianza": 1, "ilegible": false}, "sobrante": {"valor": 4, "confianza": 1, "ilegible": false}}], "campos_no_reconocidos": [{"texto": "Marta", "zona": "cabecera"}, {"texto": "guardar sobrantes en congelador 2", "zona": "pie"}]}$j$, d0)::jsonb,
                       'metadatos', jsonb_build_object('modelo', 'demo-precargado', 'prompt_version', 'demo',
                                                       'schema_version', 'hoja-jornada.v0', 'valida', true)), 'sistema');
end $$;

commit;
\echo '=== seed-demo: cargado ==='

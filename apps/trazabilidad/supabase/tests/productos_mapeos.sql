-- ============================================================
-- Suite de catálogo de productos + mapeo producto→receta — 020 (T44)
--
-- Origen: reporte de Elena del 7-sep. `producto_mapeos` llevaba vacía desde
-- el día uno porque nada sabía escribir en ella, así que TODA producción
-- nacía con `receta_id` NULL y el informe del día salía siempre con ramas
-- `sin_receta`. El caso que da nombre a la última sección es justo ese.
--
-- Aceptaciones:
--   · crear_producto: alta con slug derivado; rechaza vacío, nombre duplicado
--     (sin distinguir mayúsculas) y colisión de slug (D11: el slug queda
--     congelado y es la base del lote interno).
--   · asignar_receta_a_producto: asigna; idempotente; exige receta FINAL,
--     validada y vigente; al cambiar de receta deja exactamente un mapeo
--     activo y desactiva el anterior sin borrarlo.
--   · quitar_receta_de_producto: desactiva; idempotente.
--   · el trigger de endurecimiento sigue prohibiendo DELETE.
--   · REGRESIÓN: con mapeo activo, crear_produccion_manual congela receta_id.
--   · superficie: anon no ejecuta ninguna de las tres.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite productos + mapeos (020) ==='

begin;

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

do $$
declare
  t1   constant uuid := '00000000-0000-4000-8000-000000000001';
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
  r jsonb;
  pid uuid; pid2 uuid;
  rec_final uuid; rec_final2 uuid; rec_inter uuid; rec_borrador uuid;
  ing uuid;
  n integer; congelada uuid;
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.perfil_id', javi::text, true);
  perform set_config('app.tenant_id', t1::text, true);

  insert into public.ingredientes (tenant_id, nombre) values (t1, 'Harina Test 020')
    returning id into ing;

  -- Dos recetas finales validadas, una intermedia y una en borrador. Las
  -- líneas van ANTES de validar: las de una receta ya validada son inmutables
  -- (T03 §6.5), así que el fixture pasa por el mismo circuito que la web.
  insert into public.recetas (tenant_id, nombre, tipo) values (t1, 'Receta Final A 020', 'final')
    returning id into rec_final;
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id, cantidad, unidad)
    values (t1, rec_final, ing, 1, 'kg');
  perform public.validar_receta(rec_final, 'sistema');

  insert into public.recetas (tenant_id, nombre, tipo) values (t1, 'Receta Final B 020', 'final')
    returning id into rec_final2;
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id, cantidad, unidad)
    values (t1, rec_final2, ing, 2, 'kg');
  perform public.validar_receta(rec_final2, 'sistema');

  insert into public.recetas (tenant_id, nombre, tipo) values (t1, 'Receta Intermedia 020', 'intermedia')
    returning id into rec_inter;
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id, cantidad, unidad)
    values (t1, rec_inter, ing, 1, 'kg');
  perform public.validar_receta(rec_inter, 'sistema');

  -- Sin validar a propósito: debe rechazarse al asignarla.
  insert into public.recetas (tenant_id, nombre, tipo)
    values (t1, 'Receta Borrador 020', 'final') returning id into rec_borrador;

  -- ---------- crear_producto ----------
  r := public.crear_producto('Bollitos miel y semillas 020', 'web');
  pid := (r->>'producto_id')::uuid;
  perform pg_temp.chk(pid is not null, 'crear_producto devuelve el id');
  perform pg_temp.chk(r->>'slug' = 'BOLLITOS-MIEL-Y-SEMILLAS-020',
    'crear_producto deriva el slug del nombre');

  begin
    perform public.crear_producto('   ', 'web');
    perform pg_temp.chk(false, 'crear_producto debe rechazar el nombre vacío');
  exception when others then
    perform pg_temp.chk(sqlerrm like 'nombre_vacio:%', 'crear_producto rechaza nombre vacío');
  end;

  -- Duplicado por nombre, ignorando mayúsculas: dos fichas del mismo producto
  -- son indistinguibles para quien las usa.
  begin
    perform public.crear_producto('bollitos MIEL y semillas 020', 'web');
    perform pg_temp.chk(false, 'crear_producto debe rechazar el duplicado');
  exception when others then
    perform pg_temp.chk(sqlerrm like 'producto_duplicado:%', 'crear_producto rechaza nombre duplicado');
  end;

  -- Colisión de slug con nombre distinto: los lotes internos serían iguales.
  begin
    perform public.crear_producto('Bollitos miel y semillas, 020', 'web');
    perform pg_temp.chk(false, 'crear_producto debe rechazar la colisión de slug');
  exception when others then
    perform pg_temp.chk(sqlerrm like 'slug_duplicado:%', 'crear_producto rechaza colisión de slug');
  end;

  -- ---------- asignar_receta_a_producto: validaciones ----------
  begin
    perform public.asignar_receta_a_producto(pid, rec_inter, 'web');
    perform pg_temp.chk(false, 'debe rechazar una receta intermedia');
  exception when others then
    perform pg_temp.chk(sqlerrm like 'receta_no_final:%', 'rechaza receta intermedia');
  end;

  begin
    perform public.asignar_receta_a_producto(pid, rec_borrador, 'web');
    perform pg_temp.chk(false, 'debe rechazar una receta sin validar');
  exception when others then
    perform pg_temp.chk(sqlerrm like 'receta_sin_validar:%', 'rechaza receta sin validar');
  end;

  begin
    perform public.asignar_receta_a_producto(pid, gen_random_uuid(), 'web');
    perform pg_temp.chk(false, 'debe rechazar una receta inexistente');
  exception when others then
    perform pg_temp.chk(sqlerrm like 'receta_no_encontrada:%', 'rechaza receta inexistente');
  end;

  -- ---------- asignar_receta_a_producto: camino feliz ----------
  r := public.asignar_receta_a_producto(pid, rec_final, 'web');
  perform pg_temp.chk((r->>'mapeo_id') is not null, 'asignar devuelve el mapeo');
  select count(*) into n from public.producto_mapeos
   where producto_id = pid and activo;
  perform pg_temp.chk(n = 1, 'queda exactamente un mapeo activo');

  -- Idempotencia: repetir no duplica ni desactiva nada.
  r := public.asignar_receta_a_producto(pid, rec_final, 'web');
  perform pg_temp.chk((r->>'sin_cambios')::boolean, 'reasignar la misma receta es no-op');
  select count(*) into n from public.producto_mapeos where producto_id = pid and activo;
  perform pg_temp.chk(n = 1, 'la idempotencia no crea mapeos de más');

  -- Cambio de receta: el anterior se desactiva, NO se borra (T03 §4.6).
  r := public.asignar_receta_a_producto(pid, rec_final2, 'web');
  select count(*) into n from public.producto_mapeos where producto_id = pid and activo;
  perform pg_temp.chk(n = 1, 'tras cambiar de receta sigue habiendo un solo mapeo activo');
  select count(*) into n from public.producto_mapeos
   where producto_id = pid and receta_id = rec_final and not activo and desactivado_en is not null;
  perform pg_temp.chk(n = 1, 'el mapeo anterior queda desactivado, no borrado');
  perform pg_temp.chk((r->>'receta_anterior')::uuid = rec_final, 'informa de la receta que sustituye');

  -- Volver a la primera receta reactiva su fila en vez de acumular otra.
  perform public.asignar_receta_a_producto(pid, rec_final, 'web');
  select count(*) into n from public.producto_mapeos
   where producto_id = pid and receta_id = rec_final;
  perform pg_temp.chk(n = 1, 'volver a una receta anterior reactiva su fila, no crea otra');

  -- ---------- quitar_receta_de_producto ----------
  perform public.quitar_receta_de_producto(pid, 'web');
  select count(*) into n from public.producto_mapeos where producto_id = pid and activo;
  perform pg_temp.chk(n = 0, 'quitar deja el producto sin mapeo activo');
  r := public.quitar_receta_de_producto(pid, 'web');
  perform pg_temp.chk((r->>'sin_cambios')::boolean, 'quitar dos veces es no-op');

  -- ---------- el endurecimiento sigue en pie ----------
  perform public.asignar_receta_a_producto(pid, rec_final, 'web');
  begin
    delete from public.producto_mapeos where producto_id = pid;
    perform pg_temp.chk(false, 'el DELETE de mapeos debe seguir prohibido');
  exception when others then
    perform pg_temp.chk(sqlerrm like '%DELETE prohibido%', 'DELETE de producto_mapeos sigue prohibido');
  end;

  -- ---------- REGRESIÓN (el fallo de Elena) ----------
  -- Con mapeo activo, la producción tiene que nacer con la receta congelada.
  -- Antes de la 020 esto era NULL SIEMPRE, y el informe del día devolvía la
  -- rama como `sin_receta` sin que nadie pudiera arreglarlo desde la app.
  r := public.crear_produccion_manual(pid, public.fn_hoy_local(), 10, 'web', null, null);
  select receta_id into congelada from public.producciones
   where id = (r->>'produccion_id')::uuid;
  perform pg_temp.chk(congelada = rec_final,
    'crear_produccion_manual congela la receta del mapeo activo (regresión sin_receta)');

  -- Y un producto sin mapeo sigue pudiendo producirse: la producción existe y
  -- se ve en el informe como hueco (D10), nunca desaparece.
  r := public.crear_producto('Producto Sin Receta 020', 'web');
  pid2 := (r->>'producto_id')::uuid;
  r := public.crear_produccion_manual(pid2, public.fn_hoy_local(), 5, 'web', null, null);
  select receta_id into congelada from public.producciones
   where id = (r->>'produccion_id')::uuid;
  perform pg_temp.chk(congelada is null,
    'sin mapeo la producción existe con receta_id NULL (hueco visible, D10)');
end $$;

-- ---------- Superficie: anon no toca el catálogo ----------
do $$
declare n integer;
begin
  select count(*) into n
    from pg_proc p
    join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public'
     and p.proname in ('crear_producto', 'asignar_receta_a_producto', 'quitar_receta_de_producto')
     and has_function_privilege('anon', p.oid, 'execute');
  perform pg_temp.chk(n = 0, 'anon no puede ejecutar ninguna de las tres RPCs');

  select count(*) into n
    from pg_proc p
    join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public'
     and p.proname in ('crear_producto', 'asignar_receta_a_producto', 'quitar_receta_de_producto')
     and has_function_privilege('authenticated', p.oid, 'execute');
  perform pg_temp.chk(n = 3, 'authenticated (la web) puede ejecutar las tres');
end $$;

-- ============================================================
-- 021 — endurecimiento (auditoría de calidad y seguridad, 7-sep)
--
-- D22 (`docs/esquema-001.md:1458`) nombra `producto_mapeos.receta_id` entre las
-- FKs sensibles que EXIGEN un test de referencia cruzada. No existía: toda la
-- suite corría con un solo tenant. Aquí está, junto a las ramas que la 020
-- dejó sin cubrir.
-- ============================================================

do $$
declare
  t1   constant uuid := '00000000-0000-4000-8000-000000000001';
  tB   constant uuid := '00000000-0000-4000-8000-0000000000ff';
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
  ing uuid; rec_t1 uuid; rec_tB uuid; prod_t1 uuid; n integer; r jsonb;
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.perfil_id', javi::text, true);
  perform set_config('app.tenant_id', t1::text, true);

  insert into public.ingredientes (tenant_id, nombre) values (t1, 'Harina Test 021') returning id into ing;
  insert into public.recetas (tenant_id, nombre, tipo) values (t1, 'Receta T1 021', 'final') returning id into rec_t1;
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id, cantidad, unidad)
    values (t1, rec_t1, ing, 1, 'kg');
  perform public.validar_receta(rec_t1, 'sistema');
  r := public.crear_producto('Producto T1 021', 'web');
  prod_t1 := (r->>'producto_id')::uuid;

  -- Receta del OTRO obrador, validada y vigente: solo le falta ser del tenant.
  insert into public.tenants (id, nombre, slug)
    values (tB, 'Obrador Test 021', 'OBRADOR-TEST-021') on conflict (id) do nothing;
  insert into public.recetas (tenant_id, nombre, tipo, validada_en, validada_por)
    values (tB, 'Receta AJENA 021', 'final', now(), javi) returning id into rec_tB;

  -- ---------- D22: la FK cruzada ----------
  begin
    perform public.asignar_receta_a_producto(prod_t1, rec_tB, 'web');
    perform pg_temp.chk(false, 'asignar una receta de OTRO obrador debe fallar');
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    perform pg_temp.chk(sqlerrm like 'receta_no_encontrada:%',
      'D22: la RPC no alcanza recetas de otro obrador');
  end;

  -- Y el INSERT directo tampoco, que es por donde se colaba (021).
  begin
    insert into public.producto_mapeos (tenant_id, producto_id, receta_id)
    values (t1, prod_t1, rec_tB);
    perform pg_temp.chk(false, 'el INSERT directo con receta ajena debe fallar');
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    perform pg_temp.chk(sqlerrm like '%otro obrador%',
      'el trigger de coherencia corta el INSERT directo cruzado');
  end;

  -- ---------- Rama que la 020 no cubría: receta retirada ----------
  -- `fn_recetas_endurecidas` deja desactivar una receta validada, pero solo
  -- tocando `activa` y con `app.motivo` puesto. Ojo con el alcance real: un
  -- cliente PostgREST no puede fijar ese setting, asi que hoy esta ruta no
  -- esta abierta desde la web — el trigger de la 021 es defensa en
  -- profundidad para cuando exista una RPC que la abra.
  perform public.asignar_receta_a_producto(prod_t1, rec_t1, 'web');
  perform set_config('app.motivo', 'retirada de catalogo (test 021)', true);
  update public.recetas set activa = false where id = rec_t1;
  perform set_config('app.motivo', '', true);
  select count(*) into n from public.producto_mapeos where producto_id = prod_t1 and activo;
  perform pg_temp.chk(n = 0,
    'retirar una receta devuelve sus productos a «sin receta» en vez de congelarla en el cierre');

  begin
    perform public.asignar_receta_a_producto(prod_t1, rec_t1, 'web');
    perform pg_temp.chk(false, 'asignar una receta retirada debe fallar');
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    perform pg_temp.chk(sqlerrm like 'receta_no_vigente:%', 'rechaza receta retirada');
  end;

  -- ---------- quitar_receta_de_producto valida el producto ----------
  begin
    perform public.quitar_receta_de_producto(gen_random_uuid(), 'web');
    perform pg_temp.chk(false, 'quitar sobre un producto inexistente debe fallar');
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    perform pg_temp.chk(sqlerrm like 'producto_no_encontrado:%',
      'quitar valida el producto en vez de decir «guardado» sobre lo que no existe');
  end;
end $$;

-- ---------- La puerta lateral queda cerrada ----------
do $$
declare n integer;
begin
  select count(*) into n
    from information_schema.role_table_grants
   where table_schema = 'public' and table_name = 'producto_mapeos'
     and grantee = 'authenticated' and privilege_type in ('INSERT', 'UPDATE');
  perform pg_temp.chk(n = 0,
    'authenticated ya no escribe directo en producto_mapeos: el unico camino son las RPCs');

  select count(*) into n
    from information_schema.role_table_grants
   where table_schema = 'public' and table_name = 'producto_mapeos'
     and grantee = 'authenticated' and privilege_type = 'SELECT';
  perform pg_temp.chk(n = 1, 'pero SIGUE pudiendo leerlos: la web los pinta en Catalogo');
end $$;

rollback;
\echo '=== OK productos + mapeos (020) ==='

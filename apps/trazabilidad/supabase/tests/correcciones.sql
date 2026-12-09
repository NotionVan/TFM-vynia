-- ============================================================
-- Suite de alta rápida, temperatura y corrección con propagación —
-- T28/T63(BD)/T29 (etapa E2)
-- Aceptaciones del plan:
--   T28: alta + alias en una llamada; la misma cadena resuelve sola después.
--   T29: corregir el nº de lote de una recepción confirmada deja original y
--        corrección enlazadas, el lote erróneo marcado, y el informe de
--        impacto lista las producciones afectadas.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite correcciones (T28/T63/T29) ==='

begin;

select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- ---------- T28 — alta rápida + alias ----------
do $$
declare r jsonb; m jsonb;
begin
  r := public.alta_rapida('ingrediente', 'Levadura seca', 'LEVADURA SECA MAIZENA 3x11g', false, 'sistema');
  perform pg_temp.chk((r->>'alias_guardado')::boolean
    and exists (select 1 from public.ingredientes where nombre = 'Levadura seca'),
    '(T28a): alta de ingrediente + alias en una sola llamada');
  m := public.match_entidad('ingrediente', 'levadura seca maizena 3x11g');
  perform pg_temp.chk(m->>'resultado' = 'alias'
    and (m->>'entidad_id')::uuid = (r->>'entidad_id')::uuid,
    '(T28b): la misma cadena resuelve sola en la siguiente extracción');
  r := public.alta_rapida('proveedor', 'Harinera del Sur', null, null, 'sistema');
  perform pg_temp.chk(not (r->>'alias_guardado')::boolean
    and exists (select 1 from public.proveedores where nombre = 'Harinera del Sur'),
    '(T28c): alta de proveedor sin alias (texto = nombre curado)');
  begin
    perform public.alta_rapida('producto', 'Pan nuevo', null, null, 'sistema');
    raise exception 'FAIL (T28d): alta rápida de producto no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('tipo_no_soportado:' in sqlerrm) <> 1 then
      raise exception 'FAIL (T28d): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (T28d): los productos no se dan de alta por aquí (slug congelado, D11)';
end $$;

-- ---------- Fixtures para T63/T29 ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
  nata constant uuid := '00000000-0000-4000-8000-000000000a01';
  harina constant uuid := '00000000-0000-4000-8000-000000000a02';
  prov constant uuid := '00000000-0000-4000-8000-000000000a03';
  rcp  constant uuid := '00000000-0000-4000-8000-000000000a04';
  producto constant uuid := '00000000-0000-4000-8000-000000000a05';
  receta constant uuid := '00000000-0000-4000-8000-000000000a06';
begin
  insert into public.ingredientes (id, tenant_id, nombre, refrigerado) values
    (nata, t1, 'T29 nata', true), (harina, t1, 'T29 harina', false);
  insert into public.proveedores (id, tenant_id, nombre) values (prov, t1, 'T29 prov');
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha,
                                  check_etiquetado_sg, temperatura_estado)
    values (rcp, t1, prov, date '2026-06-01', true, 'pendiente');
  insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, n_lote, caducidad)
    values (t1, rcp, 'nata brick',  nata,   'NATA-OCR-MAL', date '2026-08-15'),
           (t1, rcp, 'harina saco', harina, 'HAR-77',       date '2026-12-31');
  perform public.confirmar_recepcion(rcp, 'sistema');
  -- El lote de harina se abre y una producción lo consume por defecto
  perform public.abrir_lote(
    (select id from public.lotes where n_lote = 'NATA-OCR-MAL'), date '2026-06-02', 'sistema');
  insert into public.productos (id, tenant_id, nombre, slug)
    values (producto, t1, 'T29 tarta', 'T29-TARTA');
  insert into public.recetas (id, tenant_id, nombre, slug, tipo)
    values (receta, t1, 'T29 receta', 'T29-RECETA', 'final');
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id, cantidad, unidad)
    values (t1, receta, nata, 1, 'l');
  update public.recetas set validada_por = javi, validada_en = now() where id = receta;
  insert into public.producto_mapeos (tenant_id, producto_id, receta_id)
    values (t1, producto, receta);
  perform public.crear_produccion_manual(producto, date '2026-06-03', 2, 'sistema');
  perform public.fijar_informe(date '2026-06-03', 'sistema');
end $$;

-- ---------- T63 — registrar temperatura pendiente ----------
do $$
declare r jsonb;
begin
  r := public.registrar_temperatura('00000000-0000-4000-8000-000000000a04', '≤4°', 'sistema');
  perform pg_temp.chk(
    (select temperatura_estado = 'registrada' and temperatura_rango = '≤4°'
       from public.recepciones where id = '00000000-0000-4000-8000-000000000a04'),
    '(T63a): pendiente → registrada con valor, vía la única puerta legal');
  begin
    perform public.registrar_temperatura('00000000-0000-4000-8000-000000000a04', '4-7°', 'sistema');
    raise exception 'FAIL (T63b): registrar dos veces no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('temperatura_no_pendiente:' in sqlerrm) <> 1 then
      raise exception 'FAIL (T63b): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (T63b): una temperatura ya registrada no se re-registra';
end $$;

-- ---------- T29 — corrección de línea con propagación ----------
do $$
declare
  r jsonb;
  linea_vieja uuid;
  lote_viejo uuid;
begin
  select rl.id into linea_vieja from public.recepcion_lineas rl
   where rl.n_lote = 'NATA-OCR-MAL' and rl.corregida_por is null;
  select l.id into lote_viejo from public.lotes l
   where l.n_lote = 'NATA-OCR-MAL' and l.corregido_por is null;

  begin
    perform public.corregir_linea_recepcion(linea_vieja, '', null, 'NATA-2026-B7');
    raise exception 'FAIL (T29a): corregir sin motivo no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('motivo_obligatorio:' in sqlerrm) <> 1 then
      raise exception 'FAIL (T29a): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (T29a): corrección sin motivo, rechazada';

  r := public.corregir_linea_recepcion(linea_vieja,
        'el OCR leyó mal el nº de lote', null, 'NATA-2026-B7', null, null, null, 'sistema');

  perform pg_temp.chk(
    (select corregida_por = (r->>'linea_nueva')::uuid and motivo_correccion is not null
       from public.recepcion_lineas where id = linea_vieja)
    and (select corrige_a = linea_vieja from public.recepcion_lineas
          where id = (r->>'linea_nueva')::uuid),
    '(T29b): línea original y corrección enlazadas en ambos sentidos, nada borrado');
  perform pg_temp.chk(
    (select corregido_por = (r->>'lote_nuevo')::uuid from public.lotes where id = lote_viejo)
    and (select n_lote = 'NATA-2026-B7' and estado = 'abierto'
           and fecha_apertura = date '2026-06-02' and corrige_a = lote_viejo
           from public.lotes where id = (r->>'lote_nuevo')::uuid),
    '(T29c): lote erróneo marcado; el nuevo hereda el ciclo de vida completo');
  perform pg_temp.chk(
    (r->'impacto'->'producciones_afectadas') @> '[{"lote_interno":"T29-TARTA-20260603"}]'
    and (r->'impacto'->'informes_fijados_afectados') @> '[{"fecha":"2026-06-03","version":1}]',
    '(T29d): el informe de impacto lista producciones e informes fijados afectados');
  -- El motor resuelve YA con la cabeza de cadena (el lote corregido)
  perform pg_temp.chk(
    (select public.trazabilidad_produccion(p.id)->'arbol'->'hijos'->0->>'n_lote' = 'NATA-2026-B7'
       from public.producciones p where p.lote_interno = 'T29-TARTA-20260603'
        and p.corregida_por is null),
    '(T29e): la vista viva resuelve con el lote corregido (cabeza de cadena)');
  -- Y el día fijado diverge de forma visible, sin tocar el snapshot
  perform pg_temp.chk(
    (public.informe_dia(date '2026-06-03')->'metadatos'->>'difiere_del_fijado')::boolean,
    '(T29f): el día fijado muestra badge de divergencia; el snapshot queda intacto');
  -- Doble corrección sobre la misma línea, rechazada
  begin
    perform public.corregir_linea_recepcion(linea_vieja, 'otra vez', null, 'X', null, null, null, 'sistema');
    raise exception 'FAIL (T29g): corregir una línea ya corregida no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('linea_corregida:' in sqlerrm) <> 1 then
      raise exception 'FAIL (T29g): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (T29g): una línea ya corregida no se re-corrige (se corrige la vigente)';
end $$;

-- ---------- T29 — corrección de cabecera ----------
do $$
declare r jsonb;
begin
  r := public.corregir_cabecera_recepcion('00000000-0000-4000-8000-000000000a04',
        'la fecha del albarán era el 31 de mayo', null, date '2026-05-31', null, null, 'sistema');
  perform pg_temp.chk(
    (select fecha = date '2026-05-31' from public.recepciones
      where id = '00000000-0000-4000-8000-000000000a04')
    and exists (select 1 from public.audit_log
      where tabla = 'recepciones' and rpc = 'corregir_recepcion_confirmada'
        and motivo = 'la fecha del albarán era el 31 de mayo'),
    '(T29h): cabecera corregida por lista cerrada de columnas, con motivo en audit');
end $$;

rollback;
\echo '=== Suite correcciones: todos los tests PASS (fixtures revertidos) ==='

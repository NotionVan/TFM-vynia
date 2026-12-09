-- ============================================================
-- Suite de cierre de día e informe — T41/T78(core)/T30/T31 (etapa E2)
-- Aceptaciones del plan:
--   T41: mismo (producto, fecha) → mismo id siempre.
--   T78: tras confirmar, el informe del día no tiene producciones ausentes.
--   T31: día de fixtures completo; día vacío devuelve estructura válida;
--        fijar + regenerar con un dato cambiado produce el badge de divergencia.
-- Cierra además el caso 7 de T03 §8 de punta a punta (línea pendiente →
-- produccion_sin_registrar en el informe → crear_produccion_manual la resuelve).
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite cierre + informe (T41/T78/T30/T31) ==='

begin;

select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- ---------- T41 ----------
do $$
begin
  perform pg_temp.chk(
    public.fn_lote_interno('BOLLITOS', date '2026-06-10') = 'BOLLITOS-20260610'
    and public.fn_lote_interno('CREMA-PASTELERA', date '2026-06-08') = 'CREMA-PASTELERA-20260608'
    and public.fn_lote_interno('BOLLITOS', date '2026-06-10')
        = public.fn_lote_interno('BOLLITOS', date '2026-06-10'),
    '(T41): generador determinista {SLUG}-{YYYYMMDD}');
end $$;

-- ---------- Fixtures ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
  harina constant uuid := '00000000-0000-4000-8000-000000000901';
  prov   constant uuid := '00000000-0000-4000-8000-000000000902';
  rcp    constant uuid := '00000000-0000-4000-8000-000000000903';
  lote   constant uuid := '00000000-0000-4000-8000-000000000904';
  p_hog  constant uuid := '00000000-0000-4000-8000-000000000911';
  p_bol  constant uuid := '00000000-0000-4000-8000-000000000912';
  p_tarta constant uuid := '00000000-0000-4000-8000-000000000913';
  receta constant uuid := '00000000-0000-4000-8000-000000000921';
  cierre constant uuid := '00000000-0000-4000-8000-000000000931';
begin
  insert into public.ingredientes (id, tenant_id, nombre) values (harina, t1, 'CI harina');
  insert into public.proveedores (id, tenant_id, nombre) values (prov, t1, 'CI prov');
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg)
    values (rcp, t1, prov, date '2026-06-14', true);
  insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, n_lote, caducidad)
    values (t1, rcp, 'harina', harina, 'CI-H1', date '2026-12-31');
  perform set_config('app.rpc', 'confirmar_recepcion', true);
  update public.recepciones
     set estado = 'confirmada', confirmada_en = now(), confirmada_por = javi,
         canal_confirmacion = 'sistema' where id = rcp;
  insert into public.lotes (id, tenant_id, ingrediente_id, recepcion_linea_id, n_lote,
                            caducidad, estado, fecha_apertura)
    values (lote, t1, harina,
      (select id from public.recepcion_lineas where recepcion_id = rcp),
      'CI-H1', date '2026-12-31', 'abierto', date '2026-06-01');
  perform set_config('app.rpc', '', true);

  insert into public.productos (id, tenant_id, nombre, slug) values
    (p_hog, t1, 'CI Hogazas', 'CI-HOGAZAS'),
    (p_bol, t1, 'CI Bollitos', 'CI-BOLLITOS'),
    (p_tarta, t1, 'CI Tarta', 'CI-TARTA');
  insert into public.recetas (id, tenant_id, nombre, slug, tipo)
    values (receta, t1, 'CI receta hogazas', 'CI-R-HOGAZAS', 'final');
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id, cantidad, unidad)
    values (t1, receta, harina, 1, 'kg');
  update public.recetas set validada_por = javi, validada_en = now() where id = receta;
  insert into public.producto_mapeos (tenant_id, producto_id, receta_id)
    values (t1, p_hog, receta);

  -- Override registrado "a mediodía", ANTES de que exista la producción.
  perform public.asignar_lote_a_produccion(p_hog, date '2026-06-14', harina, lote, 'sistema');

  insert into public.cierres_dia (id, tenant_id, fecha, foto_path)
    values (cierre, t1, date '2026-06-14', 'fixtures/hoja-ci.jpg');
end $$;

-- ---------- Cierre: computables + pendiente (caso 7) ----------
do $$
declare r jsonb;
begin
  r := public.cerrar_dia_produccion('00000000-0000-4000-8000-000000000931',
    '[{"producto_id":"00000000-0000-4000-8000-000000000911","texto":"Hogazas","cantidad":6,"cantidad_pedidos":4,"sobrante":2},
      {"producto_id":"00000000-0000-4000-8000-000000000912","texto":"Bollitos","cantidad":20},
      {"producto_id":null,"texto":"T. queso","candidatos":["CI Tarta"]},
      {"producto_id":"00000000-0000-4000-8000-000000000913","texto":"tarta 2","cantidad":0}]'::jsonb,
    'sistema');
  perform pg_temp.chk(
    jsonb_array_length(r->'producciones') = 2
    and jsonb_array_length(r->'pendientes') = 2
    and (r->'pendientes') @> '[{"motivo":"producto_sin_match"}]'
    and (r->'pendientes') @> '[{"motivo":"cantidad_sin_resolver"}]',
    '(T78a): 2 producciones computables + 2 líneas pendientes estampadas, nada descartado');
  perform pg_temp.chk(
    (select count(*) from public.producciones where fecha = date '2026-06-14'
       and cierre_id = '00000000-0000-4000-8000-000000000931') = 2
    and (select lote_interno = 'CI-HOGAZAS-20260614' and receta_id is not null
           from public.producciones where producto_id = '00000000-0000-4000-8000-000000000911'
            and fecha = date '2026-06-14')
    and (select receta_id is null from public.producciones
          where producto_id = '00000000-0000-4000-8000-000000000912' and fecha = date '2026-06-14'),
    '(T78b): lote interno {SLUG}-{YYYYMMDD}; receta congelada del mapeo activo; sin mapeo → NULL (sin_receta)');
  perform pg_temp.chk(
    (select pl.produccion_id = p.id
       from public.produccion_lotes pl
       join public.producciones p on p.producto_id = pl.producto_id and p.fecha = pl.fecha
      where pl.producto_id = '00000000-0000-4000-8000-000000000911'
        and pl.fecha = date '2026-06-14' and pl.anulada_en is null),
    '(T78c): el override registrado a mediodía queda enlazado a la producción del cierre');
  begin
    perform public.cerrar_dia_produccion('00000000-0000-4000-8000-000000000931', '[]'::jsonb, 'sistema');
    raise exception 'FAIL (T78d): re-cerrar un cierre confirmado no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('cierre_no_es_borrador:' in sqlerrm) <> 1 then
      raise exception 'FAIL (T78d): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (T78d): un cierre confirmado no se re-cierra';
end $$;

-- ---------- Informe del día ----------
do $$
declare r jsonb;
begin
  r := public.informe_dia(date '2026-06-14');
  perform pg_temp.chk(
    jsonb_array_length(r->'producciones') = 2
    and jsonb_array_length(r->'producciones_sin_registrar') = 2
    and (r->'producciones_sin_registrar') @> '[{"motivo":"produccion_sin_registrar","texto_crudo":"T. queso"}]',
    '(T31a): el informe muestra TODO lo horneado — computables + FALTA con motivo, jamás omisión');
  perform pg_temp.chk(
    jsonb_array_length(r->'recepciones') = 1
    and r->'recepciones'->0->>'check_etiquetado_sg' = 'true'
    and (r->'resumen_huecos'->'captura'->>'cierre_confirmado')::boolean
    and (r->'resumen_huecos'->>'produccion_sin_registrar')::int = 2,
    '(T31b): secciones de recepciones y resumen de huecos en dos familias');
  perform pg_temp.chk(
    (select (h->>'motivo') = 'sin_receta'
       from jsonb_array_elements(r->'resumen_huecos'->'motor') h limit 1),
    '(T31c): los huecos del motor (bollitos sin mapeo → sin_receta) entran en el resumen');
  -- Día vacío: estructura válida
  r := public.informe_dia(date '2020-01-01');
  perform pg_temp.chk(
    r->'producciones' = '[]'::jsonb and r->'recepciones' = '[]'::jsonb
    and (r->'metadatos'->>'fijado')::boolean = false,
    '(T31d): día vacío devuelve estructura válida, no error');
end $$;

-- ---------- Fijar + divergencia ----------
do $$
declare r jsonb; f jsonb;
begin
  f := public.fijar_informe(date '2026-06-14', 'sistema');
  perform pg_temp.chk((f->>'version')::int = 1
    and (select count(*) from public.informes_generados where fecha = date '2026-06-14') = 1,
    '(T31e): fijar_informe inserta snapshot v1 con hash');
  r := public.informe_dia(date '2026-06-14');
  perform pg_temp.chk((r->'metadatos'->>'difiere_del_fijado')::boolean = false,
    '(T31f): recién fijado, la vista viva coincide con el snapshot');
  -- Un dato cambia: la tarta pendiente se resuelve con crear_produccion_manual (caso 7)
  perform public.crear_produccion_manual('00000000-0000-4000-8000-000000000913',
    date '2026-06-14', 2, 'sistema');
  r := public.informe_dia(date '2026-06-14');
  perform pg_temp.chk((r->'metadatos'->>'difiere_del_fijado')::boolean = true
    and jsonb_array_length(r->'producciones') = 3,
    '(T31g): resolver la pendiente cambia la vista viva → badge de divergencia; el snapshot no se toca');
  f := public.fijar_informe(date '2026-06-14', 'sistema');
  perform pg_temp.chk((f->>'version')::int = 2
    and (select count(*) from public.informes_generados where fecha = date '2026-06-14') = 2,
    '(T31h): re-fijar crea versión 2 append-only; la v1 sigue intacta');
end $$;

-- ---------- T30: pendientes del dashboard ----------
do $$
declare r jsonb;
begin
  r := public.pendientes_dia(400);  -- umbral amplio para capturar el fixture
  perform pg_temp.chk(
    jsonb_array_length(r->'lotes_abiertos') >= 1
    and jsonb_array_length(r->'caducidades_proximas') >= 1
    and (r->'caducidades_proximas'->0) ? 'dias_restantes',
    '(T30a): lotes abiertos y caducidades próximas con días restantes');
  perform pg_temp.chk(
    r ? 'recepciones_borrador' and r ? 'temperaturas_pendientes'
    and r ? 'checks_sg_problema' and r ? 'ingredientes_sin_lote_abierto'
    and r ? 'cierres_borrador',
    '(T30b): todas las secciones del contrato presentes');
end $$;

rollback;
\echo '=== Suite cierre + informe: todos los tests PASS (fixtures revertidos) ==='

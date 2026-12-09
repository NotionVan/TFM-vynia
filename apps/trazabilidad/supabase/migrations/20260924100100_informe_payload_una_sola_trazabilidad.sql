-- ============================================================
-- Auditoría de rendimiento (backend) — 24-sep-2026
--
-- `fn_informe_payload` calculaba `public.trazabilidad_produccion(p.id)` DOS
-- veces por producción del día (una en `producciones`, otra en
-- `resumen_huecos.motor`) — la función recorre el BOM recursivo, no es
-- barata. Se calcula una vez, en una CTE `materialized` (trazabilidad_produccion
-- es `stable`: mismo resultado dentro de la misma sentencia), y las dos
-- secciones la reutilizan.
--
-- La salida jsonb es idéntica: mismas claves, mismo orden de arrays, mismos
-- valores — no cambia nada de `informe_dia` (su recálculo en días fijados
-- sigue siendo a propósito, para `difiere_del_fijado`).
--
-- Definición vigente reescrita: la de 20260921181500_descartar_linea_pendiente.sql
-- (031), que ya incluía `producciones_sin_registrar` filtrado y la sección
-- `lineas_descartadas`. Verificación en el PR: JSON y
-- fn_informe_hash(fn_informe_payload(...)) byte a byte idénticos antes/después
-- en Postgres 17 local (migraciones + seed + fixture con huecos y descartes +
-- suite de humo completa, 399/399 PASS).
-- ============================================================

create or replace function public.fn_informe_payload(p_fecha date)
returns jsonb language sql stable set search_path = '' as $$
  with prod as materialized (
    select p.id, p.lote_interno, public.trazabilidad_produccion(p.id) as trz
      from public.producciones p
     where p.fecha = p_fecha and p.corregida_por is null
       and p.tenant_id = public.current_tenant_id()
  )
  select jsonb_build_object(
    'fecha', p_fecha,
    'producciones', (
      select coalesce(jsonb_agg(prod.trz order by prod.lote_interno), '[]'::jsonb)
        from prod),
    'producciones_sin_registrar', (
      select coalesce(jsonb_agg(lp.linea || jsonb_build_object('motivo', 'produccion_sin_registrar')), '[]'::jsonb)
        from public.cierres_dia c,
             lateral (select value as linea, ord
                        from jsonb_array_elements(coalesce(c.lineas_pendientes, '[]'::jsonb)) with ordinality as e(value, ord)) lp
       where c.fecha = p_fecha and c.estado = 'confirmado'
         and c.tenant_id = public.current_tenant_id()
         and not exists (select 1 from public.cierre_lineas_descartadas d
                          where d.cierre_id = c.id and d.indice = lp.ord - 1)),
    'recepciones', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'recepcion_id', r.id, 'estado', r.estado,
          'proveedor', (select pv.nombre from public.proveedores pv where pv.id = r.proveedor_id),
          'check_etiquetado_sg', r.check_etiquetado_sg,
          'etiquetado_incidencia', r.etiquetado_incidencia,
          'temperatura_estado', r.temperatura_estado,
          'temperatura_rango', r.temperatura_rango,
          'lineas', (select coalesce(jsonb_agg(jsonb_build_object(
                       'descripcion', rl.descripcion_original,
                       'ingrediente', (select i.nombre from public.ingredientes i where i.id = rl.ingrediente_id),
                       'n_lote', rl.n_lote, 'caducidad', rl.caducidad,
                       'lote', (select public.fn_lote_json(l.id) from public.lotes l
                                 where l.recepcion_linea_id = rl.id and l.corregido_por is null))), '[]'::jsonb)
                       from public.recepcion_lineas rl
                      where rl.recepcion_id = r.id and rl.corregida_por is null
                        and rl.anulada_en is null))
          order by r.creado_en), '[]'::jsonb)
        from public.recepciones r
       where r.fecha = p_fecha and r.estado <> 'descartada'
         and r.tenant_id = public.current_tenant_id()),
    'aperturas_lote', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'momento_registro', a.creado_en,
          'accion', case when (a.datos_despues->>'estado') = 'abierto' then 'abierto' else 'agotado' end,
          'lote', public.fn_lote_json((a.datos_despues->>'id')::uuid),
          'autor', (select pf.nombre from public.perfiles pf where pf.id = a.autor_perfil_id),
          'canal', a.canal)
          order by a.creado_en), '[]'::jsonb)
        from public.audit_log a
       where a.tabla = 'lotes' and a.rpc in ('abrir_lote','agotar_lote')
         and a.tenant_id = public.current_tenant_id()
         and ((a.datos_despues->>'fecha_apertura')::date = p_fecha and (a.datos_despues->>'estado') = 'abierto'
              or (a.datos_despues->>'fecha_agotamiento')::date = p_fecha and (a.datos_despues->>'estado') = 'agotado')),
    'contraste_pedidos', (
      select c.contraste_pedidos from public.cierres_dia c
       where c.fecha = p_fecha and c.estado = 'confirmado'
         and c.tenant_id = public.current_tenant_id()),
    'resumen_huecos', jsonb_build_object(
      'motor', (
        select coalesce(jsonb_agg(h), '[]'::jsonb)
          from prod,
               lateral jsonb_array_elements(coalesce(prod.trz->'huecos', '[]'::jsonb)) h),
      'produccion_sin_registrar', (
        select count(*) from public.cierres_dia c,
               lateral jsonb_array_elements(coalesce(c.lineas_pendientes, '[]'::jsonb)) with ordinality as e(value, ord)
         where c.fecha = p_fecha and c.estado = 'confirmado'
           and c.tenant_id = public.current_tenant_id()
           and not exists (select 1 from public.cierre_lineas_descartadas d
                            where d.cierre_id = c.id and d.indice = e.ord - 1)),
      'captura', jsonb_build_object(
        'temperaturas_pendientes', (select count(*) from public.recepciones r
          where r.fecha = p_fecha and r.estado = 'confirmada' and r.temperatura_estado = 'pendiente'
            and r.tenant_id = public.current_tenant_id()),
        'recepciones_borrador', (select count(*) from public.recepciones r
          where r.fecha = p_fecha and r.estado = 'borrador'
            and r.tenant_id = public.current_tenant_id()),
        'cierre_confirmado', exists (select 1 from public.cierres_dia c
          where c.fecha = p_fecha and c.estado = 'confirmado'
            and c.tenant_id = public.current_tenant_id()))))
  || case when exists (select 1 from public.cierre_lineas_descartadas d
                         join public.cierres_dia c on c.id = d.cierre_id
                        where c.fecha = p_fecha and c.estado = 'confirmado'
                          and c.tenant_id = public.current_tenant_id()
                          and d.tenant_id = public.current_tenant_id())
       then jsonb_build_object('lineas_descartadas', (
         select jsonb_agg(d.linea || jsonb_build_object(
                  'motivo_descarte', d.motivo,
                  'descartada_en', d.descartada_en,
                  'descartada_por', (select pf.nombre from public.perfiles pf where pf.id = d.descartada_por),
                  'canal', d.canal)
                order by d.indice)
           from public.cierre_lineas_descartadas d
           join public.cierres_dia c on c.id = d.cierre_id
          where c.fecha = p_fecha and c.estado = 'confirmado'
            and c.tenant_id = public.current_tenant_id()
            and d.tenant_id = public.current_tenant_id()))
       else '{}'::jsonb end
$$;

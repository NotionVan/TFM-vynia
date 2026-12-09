-- ============================================================
-- 022 — fn_lote_json lleva de dónde y de cuándo viene el lote
--
-- Reporte de Elena: «falta la fecha de recepción al abrir un registro».
-- Auditoría del 7-sep, hallazgo 04: el reporte está vivo y en el sitio que
-- más duele. Buscando por nº de lote en Lotes, la consulta inversa (T79) SÍ
-- enseña «recibido el {fecha} de {proveedor}» — lo hace con la subconsulta de
-- `trazabilidad_lote` (motor, líneas 431-438). Pero el ÁRBOL de trazabilidad
-- —el que sale en Informes, en la búsqueda por día, y el que se congela en el
-- payload de `informes_generados` y acaba en el papel del inspector— se pinta
-- desde `fn_lote_json`, que devolvía ingrediente, nº de lote, caducidad y
-- ventana de apertura, y nada más.
--
-- Trazabilidad hacia atrás sin proveedor ni fecha de entrada es media
-- trazabilidad: el lote dice QUÉ se usó, pero no de quién vino ni cuándo
-- entró, que es justo lo que una inspección pregunta al tirar del hilo.
--
-- El dato estaba a un join de distancia: `lotes.recepcion_linea_id` es NOT
-- NULL (tablas.sql:223), así que todo lote tiene su línea de recepción y su
-- recepción. Se añade una clave `recepcion` con la MISMA forma que ya emite
-- `trazabilidad_lote`, para que las dos rutas hablen igual y el `||` de
-- aquella función siga produciendo exactamente el mismo objeto.
--
-- ⚠ CONSECUENCIA QUE HAY QUE SABER ANTES DE APLICARLA: `fn_informe_payload`
-- llama a `fn_lote_json`, y `informe_dia` marca `difiere_del_fijado`
-- comparando el hash del payload VIVO contra el hash guardado. Cambiar la
-- forma del payload cambia el hash, así que **todo día ya fijado pasará a
-- mostrar el aviso de divergencia** aunque ningún dato haya cambiado. Los
-- snapshots en sí no se tocan (`informes_generados` es append-only y conserva
-- su payload y su hash: lo que se imprime sigue siendo fiel a lo que se fijó).
-- Según la bitácora `informes_generados` está a 0, así que hoy el coste es
-- cero; si algún día resultara no estarlo, hay que re-fijar esos días para
-- que el badge vuelva a decir la verdad.
--
-- Tenant: `fn_lote_json` es SECURITY INVOKER y hasta ahora se apoyaba solo en
-- RLS. Bajo `service_role` (bypassrls) eso no basta — es la misma lección de
-- la 013. Las filas referidas se anclan al `tenant_id` DEL PROPIO LOTE, que no
-- depende de ningún GUC y es correcto bajo RLS y bajo service_role.
-- ============================================================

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
    'ingrediente', i.nombre,
    -- De dónde y de cuándo viene este lote. `fecha` y `proveedor` pueden ser
    -- NULL (la cabecera de una recepción admite ambos vacíos): se devuelven
    -- como null explícito, nunca se rellenan con un valor inventado.
    'recepcion', (
      select jsonb_build_object(
               'recepcion_id', rc.id,
               'fecha',        rc.fecha,
               'proveedor',    pv.nombre)
        from public.recepcion_lineas rl
        join public.recepciones rc
          on rc.id = rl.recepcion_id
         and rc.tenant_id = l.tenant_id
        left join public.proveedores pv
          on pv.id = rc.proveedor_id
         and pv.tenant_id = l.tenant_id
       where rl.id = l.recepcion_linea_id))
  from public.lotes l
  join public.ingredientes i on i.id = l.ingrediente_id
  where l.id = p_lote_id
$$;

comment on function public.fn_lote_json(uuid) is
  'Representación canónica de un lote de proveedor para el motor y el informe. '
  'Desde la 022 incluye `recepcion` {recepcion_id, fecha, proveedor}: el árbol '
  'que se le enseña al inspector dice de quién vino el lote y cuándo entró.';

-- ============================================================
-- 013 — INFORME DEL DÍA POR SERVICIO (superficie del bot, criterio de salida F1)
--
-- El bot (api_key, sin JWT) debe poder pedir el informe del día por Telegram.
-- informe_dia/fn_informe_payload son SECURITY INVOKER y hasta ahora se apoyaban
-- en RLS para aislar el tenant. Bajo service_role (bypassrls) eso NO basta: sin
-- filtro explícito de tenant habría fuga entre obradores (viola la restricción
-- multi-tenant, no negociable). Esta migración:
--   1) endurece fn_informe_payload e informe_dia con filtro EXPLÍCITO de tenant
--      en cada subconsulta (cinturón+tirantes: correcto bajo RLS y bajo GUC);
--   2) añade srv_informe_dia / srv_fijar_informe (service_role) que fijan el GUC
--      app.tenant_id y delegan — la Edge Function informe-dia las consume tras
--      resolver la api_key del bot.
-- Cambio ADITIVO y de comportamiento idéntico para la web (el filtro explícito
-- coincide con lo que ya imponía la RLS).
-- ============================================================

-- fn_informe_payload: idéntica a la 006 pero con `and X.tenant_id = current_tenant_id()`
-- explícito en cada subconsulta (la de aperturas_lote ya lo tenía).
create or replace function public.fn_informe_payload(p_fecha date)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'fecha', p_fecha,
    'producciones', (
      select coalesce(jsonb_agg(public.trazabilidad_produccion(p.id) order by p.lote_interno), '[]'::jsonb)
        from public.producciones p
       where p.fecha = p_fecha and p.corregida_por is null
         and p.tenant_id = public.current_tenant_id()),
    'producciones_sin_registrar', (
      select coalesce(jsonb_agg(lp.linea || jsonb_build_object('motivo', 'produccion_sin_registrar')), '[]'::jsonb)
        from public.cierres_dia c,
             lateral (select value as linea from jsonb_array_elements(coalesce(c.lineas_pendientes, '[]'::jsonb))) lp
       where c.fecha = p_fecha and c.estado = 'confirmado'
         and c.tenant_id = public.current_tenant_id()),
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
                      where rl.recepcion_id = r.id and rl.corregida_por is null))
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
          from public.producciones p,
               lateral jsonb_array_elements(coalesce(public.trazabilidad_produccion(p.id)->'huecos', '[]'::jsonb)) h
         where p.fecha = p_fecha and p.corregida_por is null
           and p.tenant_id = public.current_tenant_id()),
      'produccion_sin_registrar', (
        select count(*) from public.cierres_dia c,
               lateral jsonb_array_elements(coalesce(c.lineas_pendientes, '[]'::jsonb))
         where c.fecha = p_fecha and c.estado = 'confirmado'
           and c.tenant_id = public.current_tenant_id()),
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
$$;

-- informe_dia: filtro de tenant explícito también en el snapshot fijado.
create or replace function public.informe_dia(p_fecha date)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  payload jsonb := public.fn_informe_payload(p_fecha);
  ultimo record;
begin
  select version, hash, fijado_en into ultimo
    from public.informes_generados
   where fecha = p_fecha and tenant_id = public.current_tenant_id()
   order by version desc limit 1;
  return payload || jsonb_build_object('metadatos', jsonb_build_object(
    'generado_en', now(),
    'ultimo_sync', (select max(s.inicio) from public.sync_runs s
                     where s.tenant_id = public.current_tenant_id()),
    'fijado', ultimo.version is not null,
    'version_fijada', ultimo.version,
    'fijado_en', ultimo.fijado_en,
    'difiere_del_fijado', case when ultimo.hash is null then null
                               else public.fn_informe_hash(payload) <> ultimo.hash end));
end $$;

-- ============================================================
-- srv_informe_dia / srv_fijar_informe: superficie service_role para el bot.
-- Fijan el GUC app.tenant_id (y perfil/canal para fijar) y delegan en las
-- funciones canónicas, que ahora filtran por current_tenant_id() explícitamente.
-- ============================================================
create or replace function public.srv_informe_dia(p_tenant uuid, p_fecha date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.tenants where id = p_tenant) then
    raise exception 'tenant_invalido: ese obrador no existe';
  end if;
  perform set_config('app.tenant_id', p_tenant::text, true);
  return public.informe_dia(p_fecha);
end $$;

create or replace function public.srv_fijar_informe(
  p_tenant uuid, p_perfil uuid, p_fecha date, p_canal public.canal_captura default 'bot')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.perfiles
                  where id = p_perfil and tenant_id = p_tenant and activo) then
    raise exception 'perfil_invalido: ese perfil no existe o no pertenece a este obrador';
  end if;
  perform set_config('app.tenant_id', p_tenant::text, true);
  perform set_config('app.perfil_id', p_perfil::text, true);
  return public.fijar_informe(p_fecha, p_canal);
end $$;

-- ---------- Grants: srv_* exclusivas de service_role ----------
do $$
declare fn text;
begin
  foreach fn in array array[
    'srv_informe_dia(uuid,date)',
    'srv_fijar_informe(uuid,uuid,date,public.canal_captura)']
  loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', fn);
    execute format('grant execute on function public.%s to service_role', fn);
  end loop;
end $$;

-- ============================================================
-- 024 — Un fallo del sync deja rastro (auditoría 7-sep, hallazgo 1)
--
-- Hasta ahora, si la fuente fallaba (token de Notion caducado, propiedad
-- renombrada, un 429), la Edge Function `sync-pedidos` devolvía 502 ANTES de
-- llamar a `ejecutar_sync`, así que no se creaba ninguna fila en `sync_runs`.
-- Como era un `return` y no una excepción, `conSentry` tampoco lo capturaba.
-- `pg_net` es fuego y olvido, y la web nunca leía `sync_runs`. Resultado: el
-- sync podía morir un lunes y no enterarse nadie hasta que el contraste del
-- cierre llevara semanas cuadrando de menos. Medido el 7-sep: 59/59 días sin
-- un solo hueco — nunca ha pasado. Esta migración es para el día que pase.
--
-- Qué hace: una RPC de service_role que inserta la fila que faltaba, con
-- `estado = 'error'` (el enum ya lo tenía desde la 001) y el motivo en
-- `errores`. La Edge Function la llama en cada camino de fallo antes de
-- responder. Con eso, "último sync" en el Dashboard deja de mentir por
-- omisión: un fallo se ve como fila roja, y un cron que no dispara se ve como
-- días sin fila.
--
-- Sin cambios de esquema: `sync_runs.estado` admite 'error' y `errores` es
-- jsonb libre desde la 001. Solo escritura por RPC (service_role), como el
-- resto de la superficie srv_*.
-- ============================================================

create or replace function public.srv_registrar_fallo_sync(
  p_tenant  uuid,
  p_disparo text,
  p_desde   date,
  p_hasta   date,
  p_actor   text,
  p_codigo  text,
  p_mensaje text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare run_id uuid;
begin
  if not exists (select 1 from public.tenants where id = p_tenant) then
    raise exception 'tenant_invalido: ese obrador no existe';
  end if;
  if p_disparo not in ('cron','manual_web','bot_intradia','bot_cierre') then
    raise exception 'disparo_invalido: % (cron|manual_web|bot_intradia|bot_cierre)', p_disparo;
  end if;
  if coalesce(trim(p_codigo), '') = '' then
    raise exception 'codigo_vacio: el fallo necesita un código (fuente_credenciales, sync_no_configurado…)';
  end if;

  -- Mismo contexto de audit que ejecutar_sync: canal sistema, sin perfil.
  perform set_config('app.tenant_id', p_tenant::text, true);
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.rpc', 'srv_registrar_fallo_sync', true);

  insert into public.sync_runs (tenant_id, disparo, rango_desde, rango_hasta, actor, fin, estado, errores)
  values (p_tenant, p_disparo, p_desde, p_hasta, p_actor, now(), 'error',
          jsonb_build_array(jsonb_build_object(
            'codigo',  trim(p_codigo),
            'mensaje', left(coalesce(p_mensaje, ''), 2000))))
  returning id into run_id;

  return jsonb_build_object('run_id', run_id, 'estado', 'error');
end $$;

revoke execute on function public.srv_registrar_fallo_sync(uuid, text, date, date, text, text, text)
  from public, anon, authenticated;
grant execute on function public.srv_registrar_fallo_sync(uuid, text, date, date, text, text, text)
  to service_role;

comment on function public.srv_registrar_fallo_sync(uuid, text, date, date, text, text, text) is
  '024: deja en sync_runs la fila que un fallo de la fuente NO dejaba (estado=error + motivo). '
  'La llama sync-pedidos en cada camino de fallo antes de responder. Sin ella, un sync muerto era invisible.';

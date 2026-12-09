-- ============================================================
-- 011 — IDEMPOTENCIA DE BORRADORES DE INGESTA (evita duplicados por reenvío)
--
-- Síntoma real (8 jul 2026): una foto de albarán llegó DOS veces a
-- extraer-documento —reentrega del update de Telegram o reenvío del operador—
-- y srv_crear_borrador_recepcion insertó DOS borradores idénticos. La
-- deduplicación del bot vive en su repo (_seenUpdates) y no lo atrapó; la
-- barrera durable va aquí, donde todo reenvío acaba aterrizando: N llamadas
-- sin clave = N borradores.
--
-- Clave de idempotencia = file_unique_id de Telegram si el bot la manda, o el
-- hash del contenido de la foto (mismos bytes ⇒ misma clave). Se FIJA solo en
-- el INSERT y JAMÁS se actualiza: es transparente a los triggers de
-- inmutabilidad (se cancela en las restas to_jsonb(new) - to_jsonb(old) de las
-- transiciones confirmada/descartada) y no abre ninguna nueva vía de mutación.
--
-- Índice único PARCIAL (solo filas con clave) → un reenvío choca y la RPC
-- devuelve el borrador ya creado (idempotente) en vez de duplicar. ON CONFLICT
-- DO NOTHING no dispara el trigger AFTER INSERT de audit para el intento
-- deduplicado, así que no ensucia audit_log.
--
-- cierres_dia ya estaba a salvo por el índice único (tenant_id, fecha) where
-- estado <> 'descartado'; aquí solo convertimos el reenvío EXACTO en una
-- respuesta idempotente (antes devolvía cierre_ya_existe).
-- ============================================================

alter table public.recepciones add column if not exists idempotency_key text;
alter table public.cierres_dia  add column if not exists idempotency_key text;

create unique index if not exists recepciones_idempotency_uk
  on public.recepciones (tenant_id, idempotency_key)
  where idempotency_key is not null;
create unique index if not exists cierres_dia_idempotency_uk
  on public.cierres_dia (tenant_id, idempotency_key)
  where idempotency_key is not null;

-- El añadido de parámetro cambia la firma → hay que soltar y recrear (create or
-- replace dejaría vivo el overload viejo sin idempotencia). Tras recrear, se
-- REVOCA public/anon/authenticated y se concede service_role: una función
-- recién creada nace con EXECUTE para public, y esta superficie es exclusiva de
-- las Edge Functions.
drop function if exists public.srv_crear_borrador_recepcion(
  uuid, uuid, public.tipo_documento_recepcion, text, public.canal_captura);
drop function if exists public.srv_crear_borrador_cierre(
  uuid, uuid, text, date, public.canal_captura);

-- ============================================================
-- srv_crear_borrador_recepcion: + p_idempotency_key. Si ya hay un borrador (o
-- recepción ya resuelta) con esa clave en el tenant, lo DEVUELVE en vez de
-- crear otro. Sin clave (null) el comportamiento es el de siempre: inserta.
-- ============================================================
create or replace function public.srv_crear_borrador_recepcion(
  p_tenant          uuid,
  p_perfil          uuid,
  p_tipo            public.tipo_documento_recepcion,
  p_foto_path       text default null,
  p_canal           public.canal_captura default 'bot',
  p_idempotency_key text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare rid uuid; est public.estado_recepcion;
begin
  perform public.fn_srv_contexto(p_tenant, p_perfil, p_canal, 'srv_crear_borrador_recepcion');
  if p_tipo = 'albaran' and p_foto_path is null then
    raise exception 'foto_obligatoria: el flujo albarán es 1 foto = 1 documento';
  end if;
  insert into public.recepciones (tenant_id, tipo_documento, estado, foto_path,
                                  temperatura_estado, idempotency_key)
  values (p_tenant, p_tipo, 'borrador', p_foto_path, 'no_aplica', p_idempotency_key)
  on conflict (tenant_id, idempotency_key) where idempotency_key is not null
  do nothing
  returning id into rid;
  if rid is null and p_idempotency_key is not null then
    -- Reenvío: ya existía un borrador con esta clave. Devuélvelo (no dupliques).
    select id, estado into rid, est from public.recepciones
     where tenant_id = p_tenant and idempotency_key = p_idempotency_key;
    return jsonb_build_object('recepcion_id', rid, 'estado', est, 'idempotente', true);
  end if;
  return jsonb_build_object('recepcion_id', rid, 'estado', 'borrador');
end $$;

-- ============================================================
-- srv_crear_borrador_cierre: + p_idempotency_key. Orden de guardas:
--   1) misma clave ya vista  → idempotente, devuelve el cierre existente.
--   2) día ya cerrado (no descartado) → cierre_ya_existe (foto distinta, mismo día).
--   3) inserta (ON CONFLICT como red de seguridad ante carrera con misma clave).
-- ============================================================
create or replace function public.srv_crear_borrador_cierre(
  p_tenant          uuid,
  p_perfil          uuid,
  p_foto_path       text,
  p_fecha           date default null,
  p_canal           public.canal_captura default 'bot',
  p_idempotency_key text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare cid uuid; est public.estado_cierre; v_fecha date := coalesce(p_fecha, public.fn_hoy_local());
begin
  perform public.fn_srv_contexto(p_tenant, p_perfil, p_canal, 'srv_crear_borrador_cierre');
  if p_idempotency_key is not null then
    select id, estado into cid, est from public.cierres_dia
     where tenant_id = p_tenant and idempotency_key = p_idempotency_key;
    if found then
      return jsonb_build_object('cierre_id', cid, 'fecha', v_fecha, 'estado', est, 'idempotente', true);
    end if;
  end if;
  if exists (select 1 from public.cierres_dia c
              where c.tenant_id = p_tenant and c.fecha = v_fecha
                and c.estado <> 'descartado') then
    raise exception 'cierre_ya_existe: el día % ya tiene cierre; descártalo antes de repetir la foto', v_fecha;
  end if;
  insert into public.cierres_dia (tenant_id, fecha, estado, foto_path, idempotency_key)
  values (p_tenant, v_fecha, 'borrador', p_foto_path, p_idempotency_key)
  on conflict (tenant_id, idempotency_key) where idempotency_key is not null
  do nothing
  returning id into cid;
  if cid is null and p_idempotency_key is not null then
    select id, estado into cid, est from public.cierres_dia
     where tenant_id = p_tenant and idempotency_key = p_idempotency_key;
    return jsonb_build_object('cierre_id', cid, 'fecha', v_fecha, 'estado', est, 'idempotente', true);
  end if;
  return jsonb_build_object('cierre_id', cid, 'fecha', v_fecha);
end $$;

-- ---------- Grants: superficie exclusiva de service_role (nuevas firmas) ----------
do $$
declare fn text;
begin
  foreach fn in array array[
    'srv_crear_borrador_recepcion(uuid,uuid,public.tipo_documento_recepcion,text,public.canal_captura,text)',
    'srv_crear_borrador_cierre(uuid,uuid,text,date,public.canal_captura,text)']
  loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', fn);
    execute format('grant execute on function public.%s to service_role', fn);
  end loop;
end $$;

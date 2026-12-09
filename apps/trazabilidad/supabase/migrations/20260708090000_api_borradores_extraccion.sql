-- ============================================================
-- 009 — API DE BORRADORES PARA LA EXTRACCIÓN (E3: T34/T35 parcial, T77 base)
--
-- Superficie EXCLUSIVA de las Edge Functions (service_role): el bot nunca
-- llama esto directo — llama a la Edge Function con su api_key y la función
-- resuelve tenant y perfil antes de tocar la BD.
--
-- Convenciones idénticas a 004 (docs/esquema-001.md §3.7): SECURITY DEFINER,
-- GUCs por transacción, validación explícita de tenant en toda fila tocada,
-- errores tipados 'codigo: mensaje'. fn_audit falla cerrado sin app.canal.
-- Grants: EXECUTE solo a service_role (ni anon ni authenticated) — estas RPCs
-- reciben tenant/perfil como parámetros y confiarían en cualquier caller.
-- ============================================================

-- Contexto de servicio: fija los GUCs y valida que el perfil pertenece al tenant.
create or replace function public.fn_srv_contexto(
  p_tenant uuid, p_perfil uuid, p_canal public.canal_captura, p_rpc text)
returns void language plpgsql volatile set search_path = '' as $$
begin
  if not exists (select 1 from public.perfiles
                  where id = p_perfil and tenant_id = p_tenant and activo) then
    raise exception 'perfil_invalido: ese perfil no existe o no pertenece a este obrador';
  end if;
  perform set_config('app.tenant_id', p_tenant::text, true);
  perform set_config('app.perfil_id', p_perfil::text, true);
  perform set_config('app.canal',     p_canal::text,  true);
  perform set_config('app.rpc',       p_rpc,          true);
end $$;

-- ============================================================
-- srv_crear_borrador_recepcion: crea la recepción en borrador.
--   · albaran: con su única foto (P7).
--   · ticket_mercadona: contenedor multi-foto; las fotos entran por
--     srv_anadir_foto_mercadona.
-- ============================================================
create or replace function public.srv_crear_borrador_recepcion(
  p_tenant    uuid,
  p_perfil    uuid,
  p_tipo      public.tipo_documento_recepcion,
  p_foto_path text default null,
  p_canal     public.canal_captura default 'bot')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare rid uuid;
begin
  perform public.fn_srv_contexto(p_tenant, p_perfil, p_canal, 'srv_crear_borrador_recepcion');
  if p_tipo = 'albaran' and p_foto_path is null then
    raise exception 'foto_obligatoria: el flujo albarán es 1 foto = 1 documento';
  end if;
  insert into public.recepciones (tenant_id, tipo_documento, estado, foto_path,
                                  temperatura_estado)
  values (p_tenant, p_tipo, 'borrador', p_foto_path, 'no_aplica')
  returning id into rid;
  return jsonb_build_object('recepcion_id', rid, 'estado', 'borrador');
end $$;

-- ============================================================
-- srv_anadir_foto_mercadona: añade ticket o etiqueta al borrador (T65).
-- Máximo 1 ticket por borrador (D10/§10.4: un segundo ticket va a la cola web,
-- no a la fusión — aquí directamente se rechaza y la Edge lo deriva).
-- ============================================================
create or replace function public.srv_anadir_foto_mercadona(
  p_tenant       uuid,
  p_perfil       uuid,
  p_recepcion_id uuid,
  p_tipo         text,
  p_storage_path text,
  p_canal        public.canal_captura default 'bot')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare r record; fid uuid;
begin
  perform public.fn_srv_contexto(p_tenant, p_perfil, p_canal, 'srv_anadir_foto_mercadona');
  if p_tipo not in ('ticket','etiqueta') then
    raise exception 'tipo_foto_invalido: la foto es ticket o etiqueta';
  end if;
  select * into r from public.recepciones
   where id = p_recepcion_id and tenant_id = p_tenant;
  if not found then
    raise exception 'recepcion_no_encontrada: ese borrador no existe en este obrador';
  end if;
  if r.estado <> 'borrador' then
    raise exception 'recepcion_no_borrador: la recepción ya está %', r.estado;
  end if;
  if r.tipo_documento <> 'ticket_mercadona' then
    raise exception 'flujo_incorrecto: las fotos múltiples son exclusivas del flujo Mercadona';
  end if;
  if p_tipo = 'ticket' and exists (select 1 from public.recepcion_fotos
       where recepcion_id = p_recepcion_id and tipo = 'ticket') then
    raise exception 'ticket_duplicado: este borrador ya tiene ticket; el caso lo resuelve Javi en la web';
  end if;
  insert into public.recepcion_fotos (tenant_id, recepcion_id, tipo, storage_path)
  values (p_tenant, p_recepcion_id, p_tipo, p_storage_path)
  returning id into fid;
  return jsonb_build_object('foto_id', fid);
end $$;

-- ============================================================
-- srv_crear_borrador_cierre: crea el cierre de día en borrador con la foto
-- de la hoja de jornada (T77). La fecha por defecto es el día operativo
-- Europe/Madrid; si ya hay cierre no descartado para esa fecha → error tipado
-- (la Edge lo comunica; sustituir es descartar + crear, decisión humana).
-- ============================================================
create or replace function public.srv_crear_borrador_cierre(
  p_tenant    uuid,
  p_perfil    uuid,
  p_foto_path text,
  p_fecha     date default null,
  p_canal     public.canal_captura default 'bot')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare cid uuid; v_fecha date := coalesce(p_fecha, public.fn_hoy_local());
begin
  perform public.fn_srv_contexto(p_tenant, p_perfil, p_canal, 'srv_crear_borrador_cierre');
  if exists (select 1 from public.cierres_dia c
              where c.tenant_id = p_tenant and c.fecha = v_fecha
                and c.estado <> 'descartado') then
    raise exception 'cierre_ya_existe: el día % ya tiene cierre; descártalo antes de repetir la foto', v_fecha;
  end if;
  insert into public.cierres_dia (tenant_id, fecha, estado, foto_path)
  values (p_tenant, v_fecha, 'borrador', p_foto_path)
  returning id into cid;
  return jsonb_build_object('cierre_id', cid, 'fecha', v_fecha);
end $$;

-- ============================================================
-- srv_guardar_extraccion: persiste el sobre {extraccion, metadatos} (T06 §4.7)
-- en su objetivo. Para el albarán, además materializa las líneas en borrador
-- (regenerables: en borrador se borran y reinsertan con cada re-extracción;
-- las decisiones humanas llegan después, en la confirmación).
-- El JSON bruto se persiste SIEMPRE, valide o no (T06 §3.6): si la extracción
-- llegó inválida, la Edge la guarda con metadatos.valida = false y sin líneas.
-- ============================================================
create or replace function public.srv_guardar_extraccion(
  p_tenant   uuid,
  p_perfil   uuid,
  p_objetivo text,          -- 'recepcion' | 'recepcion_foto' | 'cierre'
  p_id       uuid,
  p_sobre    jsonb,
  p_canal    public.canal_captura default 'bot')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  r record;
  extr    jsonb := p_sobre->'extraccion';
  modelo  text  := p_sobre->'metadatos'->>'modelo';
  pversion text := p_sobre->'metadatos'->>'prompt_version';
  valida  boolean := coalesce((p_sobre->'metadatos'->>'valida')::boolean, true);
  linea   jsonb;
  n_lineas int := 0;
begin
  perform public.fn_srv_contexto(p_tenant, p_perfil, p_canal, 'srv_guardar_extraccion');
  if p_sobre->'metadatos' is null or extr is null then
    raise exception 'sobre_invalido: se espera {extraccion, metadatos} (T06 §4.7)';
  end if;

  if p_objetivo = 'recepcion' then
    select * into r from public.recepciones
     where id = p_id and tenant_id = p_tenant;
    if not found then
      raise exception 'recepcion_no_encontrada: ese borrador no existe en este obrador';
    end if;
    if r.estado <> 'borrador' then
      raise exception 'recepcion_no_borrador: la recepción ya está %', r.estado;
    end if;
    update public.recepciones
       set extraccion_bruta = p_sobre, modelo_version = modelo, prompt_version = pversion
     where id = p_id;
    -- Líneas en borrador: regeneradas desde la extracción válida y legible.
    delete from public.recepcion_lineas where recepcion_id = p_id and tenant_id = p_tenant;
    if valida and not coalesce((extr->>'ilegible')::boolean, false) then
      for linea in select * from jsonb_array_elements(coalesce(extr->'lineas', '[]'::jsonb))
      loop
        insert into public.recepcion_lineas
          (tenant_id, recepcion_id, descripcion_original,
           n_lote, caducidad, cantidad, unidad, confianza, extraido)
        values
          (p_tenant, p_id, linea->>'texto_original',
           linea->'numero_lote'->>'valor',
           (linea->'caducidad'->>'valor')::date,
           (linea->'cantidad'->>'valor')::numeric,
           linea->'unidad'->>'valor',
           jsonb_build_object(
             'producto_texto', linea->'producto_texto'->'confianza',
             'cantidad',       linea->'cantidad'->'confianza',
             'unidad',         linea->'unidad'->'confianza',
             'numero_lote',    linea->'numero_lote'->'confianza',
             'caducidad',      linea->'caducidad'->'confianza'),
           linea);
        n_lineas := n_lineas + 1;
      end loop;
    end if;
    return jsonb_build_object('objetivo', 'recepcion', 'id', p_id, 'lineas', n_lineas);

  elsif p_objetivo = 'recepcion_foto' then
    select f.*, rc.estado as estado_recepcion into r
      from public.recepcion_fotos f
      join public.recepciones rc on rc.id = f.recepcion_id
     where f.id = p_id and f.tenant_id = p_tenant;
    if not found then
      raise exception 'foto_no_encontrada: esa foto no existe en este obrador';
    end if;
    if r.estado_recepcion <> 'borrador' then
      raise exception 'recepcion_no_borrador: la recepción ya está %', r.estado_recepcion;
    end if;
    update public.recepcion_fotos
       set extraccion = p_sobre, modelo_version = modelo, prompt_version = pversion
     where id = p_id;
    return jsonb_build_object('objetivo', 'recepcion_foto', 'id', p_id);

  elsif p_objetivo = 'cierre' then
    select * into r from public.cierres_dia
     where id = p_id and tenant_id = p_tenant;
    if not found then
      raise exception 'cierre_no_encontrado: ese cierre no existe en este obrador';
    end if;
    if r.estado <> 'borrador' then
      raise exception 'cierre_no_borrador: el cierre ya está %', r.estado;
    end if;
    update public.cierres_dia
       set extraccion_bruta = p_sobre, modelo_version = modelo, prompt_version = pversion
     where id = p_id;
    return jsonb_build_object('objetivo', 'cierre', 'id', p_id);
  end if;

  raise exception 'objetivo_invalido: % (se espera recepcion, recepcion_foto o cierre)', p_objetivo;
end $$;

-- ============================================================
-- srv_resolver_api_key: valida el hash de la api_key del cliente (bot/sync) y
-- devuelve tenant + perfil del operador (via telegram_user_id si se aporta).
-- Convención T20: key_hash = sha256 hex de la clave en claro.
-- ============================================================
create or replace function public.srv_resolver_api_key(
  p_key_hash         text,
  p_telegram_user_id bigint default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare k record; perfil uuid;
begin
  select * into k from public.api_keys
   where key_hash = p_key_hash and revocada_en is null;
  if not found then
    raise exception 'api_key_invalida: la clave no existe o está revocada';
  end if;
  if p_telegram_user_id is not null then
    select i.perfil_id into perfil from public.identidades_telegram i
     where i.telegram_user_id = p_telegram_user_id
       and i.tenant_id = k.tenant_id and i.activa;
    if perfil is null then
      raise exception 'telegram_desconocido: ese usuario de Telegram no está dado de alta en el obrador';
    end if;
  end if;
  return jsonb_build_object('tenant_id', k.tenant_id, 'api_key_id', k.id,
                            'cliente', k.cliente, 'perfil_id', perfil);
end $$;

-- ---------- Grants: superficie exclusiva de service_role ----------
do $$
declare fn text;
begin
  foreach fn in array array[
    'fn_srv_contexto(uuid,uuid,public.canal_captura,text)',
    'srv_crear_borrador_recepcion(uuid,uuid,public.tipo_documento_recepcion,text,public.canal_captura)',
    'srv_anadir_foto_mercadona(uuid,uuid,uuid,text,text,public.canal_captura)',
    'srv_crear_borrador_cierre(uuid,uuid,text,date,public.canal_captura)',
    'srv_guardar_extraccion(uuid,uuid,text,uuid,jsonb,public.canal_captura)',
    'srv_resolver_api_key(text,bigint)']
  loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', fn);
    execute format('grant execute on function public.%s to service_role', fn);
  end loop;
end $$;

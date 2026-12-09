-- FEAT-100 · Preguntas de los agentes de Javi a Elena por el bot de Telegram.
--
-- ⚠️ NO APLICADA. Se aplica a mano en el proyecto Supabase de la app
-- (el de SUPABASE_URL; hoy solo guarda la auth) DESPUES de mergear y con el OK
-- de Javi. Tras aplicarla: list_migrations contra este fichero.
--
-- Una sola tabla:
--   tipo 'pregunta'  → lo que un agente propone preguntar. Nace en 'borrador':
--                      NADA sale a Elena hasta que Javi la aprueba con su
--                      propio token (aprobar_pregunta_elena).
--   tipo 'respuesta' → lo que Elena contesta con «Responder» a ese mensaje,
--                      que se envia al grupo «VynIA» (lo guarda el webhook;
--                      enlazada por pregunta_id; solo vale si la manda ella:
--                      from_id).
--
-- Cerrada por construccion: RLS activada SIN politicas (ni anon ni authenticated
-- ven nada) y permisos retirados; solo la service_role del servidor (que salta
-- la RLS) la toca. Nada de esto contiene datos de clientes.
-- Retencion: 90 dias (la purga corre dentro de crear_borrador_pregunta_elena).

create table if not exists public.preguntas_elena (
  id                  uuid primary key default gen_random_uuid(),
  tipo                text not null check (tipo in ('pregunta', 'respuesta')),
  pregunta_id         uuid references public.preguntas_elena (id) on delete restrict,
  agente              text,                       -- quien pregunta (solo en 'pregunta')
  texto               text not null check (char_length(texto) between 1 and 4000),
  estado              text check (estado in ('borrador', 'descartada', 'reservada', 'enviada', 'fallida')),  -- solo en 'pregunta'
  chat_id             bigint,
  from_id             bigint,                     -- quien escribe la respuesta (solo en 'respuesta')
  telegram_message_id bigint,                     -- de la pregunta enviada / de la respuesta recibida
  aprobada            timestamptz,                -- cuando Javi aprobo el texto exacto (solo en 'pregunta')
  enviada_en          timestamptz,                -- cuando SALIO a Telegram (solo en 'pregunta' enviada): de aqui cuenta la ventana de 24 h del aviso
  aclaracion_enviada  timestamptz,                -- ya se aviso a Elena de que contestara con «Responder» (I1)
  creada              timestamptz not null default now(),
  constraint pregunta_coherente check (
    (tipo = 'pregunta'  and pregunta_id is null     and agente is not null and estado is not null and from_id is null)
    or
    (tipo = 'respuesta' and pregunta_id is not null and agente is null     and estado is null and from_id is not null)
  )
);

-- Un mensaje de Telegram no se guarda dos veces (reintentos del webhook).
create unique index if not exists preguntas_elena_msg_uidx
  on public.preguntas_elena (chat_id, telegram_message_id, tipo)
  where telegram_message_id is not null;
create index if not exists preguntas_elena_creada_idx on public.preguntas_elena (tipo, creada desc);
create index if not exists preguntas_elena_pregunta_idx on public.preguntas_elena (pregunta_id);

alter table public.preguntas_elena enable row level security;
revoke all on public.preguntas_elena from anon, authenticated;

-- 1) Un agente deja un BORRADOR. No envia nada. Tope de borradores vivos para
--    que un agente descontrolado no llene la cola de Javi, y purga de 90 dias.
create or replace function public.crear_borrador_pregunta_elena(
  p_agente text, p_texto text, p_max_borradores int
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_vivos int;
  v_id    uuid;
begin
  perform pg_advisory_xact_lock(hashtext('preguntas_elena'));

  -- Una 'reservada' que lleva >10 min sin resolverse (el proceso murio entre
  -- reservar y enviar) pasa a 'fallida': ni cuenta cupo para siempre ni queda
  -- como si estuviera en curso.
  update public.preguntas_elena set estado = 'fallida'
   where tipo = 'pregunta' and estado = 'reservada' and aprobada < now() - interval '10 minutes';

  -- Purga a 90 dias (respuestas primero: la FK es restrict).
  delete from public.preguntas_elena
   where tipo = 'respuesta'
     and (creada < now() - interval '90 days'
          or pregunta_id in (select id from public.preguntas_elena
                              where tipo = 'pregunta' and creada < now() - interval '90 days'));
  delete from public.preguntas_elena
   where tipo = 'pregunta' and creada < now() - interval '90 days';

  select count(*) into v_vivos
    from public.preguntas_elena
   where tipo = 'pregunta' and estado = 'borrador' and creada > now() - interval '7 days';
  if v_vivos >= p_max_borradores then
    return jsonb_build_object('ok', false, 'motivo', 'borradores');
  end if;

  insert into public.preguntas_elena (tipo, agente, texto, estado)
  values ('pregunta', p_agente, p_texto, 'borrador')
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id,
    'texto_sha256', encode(sha256(convert_to(p_texto, 'UTF8')), 'hex'));
end;
$$;

-- 2) Javi aprueba EL TEXTO EXACTO que ha visto (p_sha256) → pasa a 'reservada',
--    con el limite de ritmo PERSISTENTE (sobrevive a cold starts y a varias
--    instancias; el lock serializa: dos aprobaciones simultaneas no se pasan
--    del tope). Las fallidas y los borradores no cuentan.
create or replace function public.aprobar_pregunta_elena(
  p_id uuid, p_sha256 text, p_max_hora int, p_max_dia int
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row  public.preguntas_elena;
  v_hora int;
  v_dia  int;
begin
  perform pg_advisory_xact_lock(hashtext('preguntas_elena'));

  update public.preguntas_elena set estado = 'fallida'
   where tipo = 'pregunta' and estado = 'reservada' and aprobada < now() - interval '10 minutes';

  select * into v_row from public.preguntas_elena where id = p_id and tipo = 'pregunta' for update;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'no_existe');
  end if;
  if v_row.estado <> 'borrador' then
    return jsonb_build_object('ok', false, 'motivo', 'no_es_borrador', 'estado', v_row.estado);
  end if;
  if encode(sha256(convert_to(v_row.texto, 'UTF8')), 'hex') <> lower(coalesce(p_sha256, '')) then
    return jsonb_build_object('ok', false, 'motivo', 'texto_distinto');
  end if;

  select count(*) filter (where aprobada > now() - interval '1 hour'),
         count(*) filter (where aprobada > now() - interval '1 day')
    into v_hora, v_dia
    from public.preguntas_elena
   where tipo = 'pregunta' and estado in ('reservada', 'enviada');

  if v_hora >= p_max_hora then
    return jsonb_build_object('ok', false, 'motivo', 'hora');
  end if;
  if v_dia >= p_max_dia then
    return jsonb_build_object('ok', false, 'motivo', 'dia');
  end if;

  update public.preguntas_elena set estado = 'reservada', aprobada = now() where id = p_id;
  return jsonb_build_object('ok', true, 'id', p_id, 'agente', v_row.agente, 'texto', v_row.texto);
end;
$$;

-- 3) Elena escribe al bot por privado teniendo una pregunta abierta en el
--    grupo (ENVIADA hace <24 h, sin respuesta): se le avisa UNA vez por
--    pregunta. p_chat_id es el del GRUPO donde viven las preguntas (no el chat
--    desde el que escribe). La ventana cuenta desde `enviada_en`, no desde
--    `creada`: un borrador aprobado tarde (creado ayer, enviado hace una hora)
--    sigue dentro. Reclamo atomico: solo el primer mensaje lo consigue.
create or replace function public.reclamar_aclaracion_elena(p_chat_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('preguntas_elena'));

  select p.id into v_id
    from public.preguntas_elena p
   where p.tipo = 'pregunta' and p.estado = 'enviada' and p.chat_id = p_chat_id
     and p.enviada_en > now() - interval '24 hours'
     and p.aclaracion_enviada is null
     and not exists (select 1 from public.preguntas_elena r where r.tipo = 'respuesta' and r.pregunta_id = p.id)
   order by p.enviada_en desc
   limit 1;
  if v_id is null then
    return jsonb_build_object('ok', false);
  end if;
  update public.preguntas_elena set aclaracion_enviada = now() where id = v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

revoke all on function public.crear_borrador_pregunta_elena(text, text, int) from public, anon, authenticated;
revoke all on function public.aprobar_pregunta_elena(uuid, text, int, int) from public, anon, authenticated;
revoke all on function public.reclamar_aclaracion_elena(bigint) from public, anon, authenticated;
grant execute on function public.crear_borrador_pregunta_elena(text, text, int) to service_role;
grant execute on function public.aprobar_pregunta_elena(uuid, text, int, int) to service_role;
grant execute on function public.reclamar_aclaracion_elena(bigint) to service_role;

-- ROLLBACK (manual; NO forma parte de la migracion). Descomentar y ejecutar
-- en el SQL Editor solo si hay que deshacerla. Borra tambien lo guardado.
--
-- begin;
-- drop function if exists public.reclamar_aclaracion_elena(bigint);
-- drop function if exists public.aprobar_pregunta_elena(uuid, text, int, int);
-- drop function if exists public.crear_borrador_pregunta_elena(text, text, int);
-- drop table if exists public.preguntas_elena;
-- commit;

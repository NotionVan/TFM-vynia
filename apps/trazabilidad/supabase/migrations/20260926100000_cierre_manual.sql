-- ============================================================
-- 033 — CIERRE DEL DÍA A MANO (sin foto de la hoja de jornada).
--
-- Origen: reporte de Elena (VYNIA-GESTION-PEDIDOS-17, 15-sep-2026):
-- «necesito que me deje crear manualmente cierres del día y no solo sea a
-- través de una foto de los pedidos». Hasta hoy el único camino para que un
-- día tuviera cierre era subir la foto de la hoja de fin de jornada: sin foto
-- (se perdió la hoja, no hubo hoja, se cierra un día atrasado) el día se
-- quedaba sin cerrar y el informe lo contaba como «sin cierre».
--
-- CRITERIO: un cierre a mano es EL MISMO cierre, con el mismo ciclo de vida
-- (borrador → confirmado/descartado) y la MISMA RPC de confirmación
-- (`cerrar_dia_produccion`). Solo cambia cómo nace el borrador: sin foto y sin
-- extracción, y las líneas las escribe la persona con «+ Añadir producto».
-- Nada del motor, del informe ni de la inmutabilidad cambia.
--
--   · `cierres_dia.foto_path` deja de ser NOT NULL. Cierre sin foto = cierre
--     creado a mano; no hace falta columna nueva para distinguirlo. Los cierres
--     que nacen de la foto (srv_crear_borrador_cierre, Edge Function
--     extraer-documento) siguen llevándola siempre.
--   · RPC nueva `crear_cierre_manual(p_fecha)`: crea el borrador. Guardas:
--     fecha obligatoria, nunca futura, y un solo cierre vivo por día (el mismo
--     índice único `cierres_dia_uno_por_fecha` de la 001; la RPC lo comprueba
--     antes para dar un error legible).
--   · La confirmación NO cambia: el contraste contra pedidos se calcula igual,
--     con las cantidades que teclea la persona (por eso la web NO rellena las
--     líneas con los pedidos de Notion: el contraste compararía los pedidos
--     consigo mismos y dejaría de detectar nada).
--
-- Migración ADITIVA en el sentido que importa: relaja una restricción y añade
-- una función. Ningún dato existente cambia y ningún payload de informe
-- cambia (fn_informe_payload no lee foto_path), así que ningún informe ya
-- fijado pasa a «difiere del fijado».
-- ============================================================

-- ---------- A — La foto de la hoja deja de ser obligatoria ----------
alter table public.cierres_dia alter column foto_path drop not null;

comment on column public.cierres_dia.foto_path is
  'Foto de la hoja de fin de jornada. NULL = cierre creado a mano (033, crear_cierre_manual): '
  'sin hoja ni extracción; las líneas las escribe la persona al confirmar.';

-- ---------- B — RPC: crear el borrador de un cierre a mano ----------
create or replace function public.crear_cierre_manual(
  p_fecha date,
  p_canal public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t      uuid;
  cid    uuid;
  previo record;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  if p_fecha is null then
    raise exception 'fecha_obligatoria: di de qué día es el cierre';
  end if;
  if p_fecha > public.fn_hoy_local() then
    raise exception 'fecha_futura: no se puede cerrar un día que aún no ha llegado (%)', to_char(p_fecha, 'DD-MM-YYYY');
  end if;

  select id, estado into previo from public.cierres_dia
   where tenant_id = t and fecha = p_fecha and estado <> 'descartado';
  if found then
    if previo.estado = 'borrador' then
      raise exception 'cierre_ya_existe: el día % ya tiene un cierre pendiente de revisar en la lista; ábrelo y añade ahí los productos', to_char(p_fecha, 'DD-MM-YYYY');
    end if;
    raise exception 'cierre_ya_existe: el día % ya está cerrado; lo que falte se da de alta como producción, no con otro cierre', to_char(p_fecha, 'DD-MM-YYYY');
  end if;

  perform set_config('app.rpc', 'crear_cierre_manual', true);
  begin
    insert into public.cierres_dia (tenant_id, fecha, estado, foto_path)
    values (t, p_fecha, 'borrador', null)
    returning id into cid;
  exception when unique_violation then
    -- Carrera con otro cierre del mismo día (doble clic, o la foto entrando
    -- por el bot a la vez): el índice único de la 001 manda.
    raise exception 'cierre_ya_existe: el día % acaba de recibir otro cierre; recarga la lista', to_char(p_fecha, 'DD-MM-YYYY');
  end;
  perform set_config('app.rpc', '', true);

  return jsonb_build_object('cierre_id', cid, 'fecha', p_fecha, 'estado', 'borrador', 'manual', true);
end $$;

comment on function public.crear_cierre_manual(date, public.canal_captura) is
  '033: crea el borrador de un cierre del día SIN foto (VYNIA-GESTION-PEDIDOS-17). '
  'Se confirma igual que cualquier cierre, con cerrar_dia_produccion. Un cierre vivo por día.';

-- ---------- Grants de la RPC ----------
revoke execute on function public.crear_cierre_manual(date, public.canal_captura) from public, anon;
grant execute on function public.crear_cierre_manual(date, public.canal_captura) to authenticated, service_role;

-- ---------- C — Guardas en la tabla, no solo en la RPC ----------
-- Revisión de calidad-seguridad del PR (26-sep-2026): `authenticated` tiene
-- INSERT/UPDATE directos sobre `cierres_dia` (001, grants: «los borradores son
-- zona de trabajo editable»). No se retira ese grant aquí —es un criterio de la
-- 001 y el bot es un cliente externo que no se ha revisado—, así que las reglas
-- que definen un cierre a mano se imponen en la tabla:
--   · un cierre SIN foto solo nace por crear_cierre_manual (con sus guardas:
--     fecha no futura, uno por día);
--   · la foto de un borrador, o su ausencia, no cambia después de nacer: ni se
--     le quita la foto a uno de foto (pasaría a verse como «a mano») ni se le
--     pone a uno a mano;
--   · la fecha de un borrador a mano no se mueve (se descarta y se crea otro);
--   · un cierre a mano no se confirma vacío ni con líneas pendientes: no hay
--     hoja detrás que respalde un día cerrado sin producción, ni texto de la
--     hoja que enseñar en una línea pendiente. Se comprueba aquí y no en
--     cerrar_dia_produccion para que valga para cualquier cliente (web o bot)
--     sin reescribir esa RPC: cerrar_dia_produccion inserta las producciones
--     ANTES de pasar el cierre a 'confirmado', así que en este punto ya existen.
-- Cierres confirmados/descartados: los sigue gobernando trg_inmut (001), con
-- sus mensajes de siempre.
create or replace function public.fn_cierre_manual_guardas()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.foto_path is null and not public.fn_rpc_activa(array['crear_cierre_manual']) then
      raise exception 'cierre_sin_foto: un cierre sin foto de la hoja solo se crea con «Cerrar un día a mano» (crear_cierre_manual)';
    end if;
    return new;
  end if;

  if old.estado <> 'borrador' then
    return new;   -- trg_inmut decide
  end if;
  if new.foto_path is distinct from old.foto_path then
    raise exception 'foto_inmutable: la foto de la hoja de un cierre no se cambia ni se quita; descarta el cierre y crea otro';
  end if;
  if old.foto_path is null and new.fecha is distinct from old.fecha then
    raise exception 'fecha_inmutable: la fecha de un cierre a mano no se cambia; descártalo y créalo con el día correcto';
  end if;
  if new.estado = 'confirmado' and new.foto_path is null then
    if new.lineas_pendientes is not null then
      raise exception 'lineas_incompletas: en un cierre a mano cada línea necesita producto y cantidad; complétalas o quítalas';
    end if;
    if not exists (select 1 from public.producciones p where p.cierre_id = new.id) then
      raise exception 'lineas_obligatorias: un cierre a mano necesita al menos un producto';
    end if;
  end if;
  return new;
end $$;

revoke execute on function public.fn_cierre_manual_guardas() from public, anon, authenticated;

drop trigger if exists trg_cierre_manual on public.cierres_dia;
create trigger trg_cierre_manual before insert or update on public.cierres_dia
  for each row execute function public.fn_cierre_manual_guardas();

-- ---------- D — La foto del bot contra un cierre a mano: error legible ----------
-- Antes de la 033 solo competía la foto consigo misma por un día; ahora hay dos
-- caminos. Si la foto pierde la carrera contra `cierres_dia_uno_por_fecha`, el
-- ON CONFLICT (que solo cubre idempotency_key) no la recoge y salía el error
-- crudo de Postgres. Idéntica a la de la 20260708150000 salvo el bloque
-- `exception when unique_violation`.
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
  begin
    insert into public.cierres_dia (tenant_id, fecha, estado, foto_path, idempotency_key)
    values (p_tenant, v_fecha, 'borrador', p_foto_path, p_idempotency_key)
    on conflict (tenant_id, idempotency_key) where idempotency_key is not null
    do nothing
    returning id into cid;
  exception when unique_violation then
    raise exception 'cierre_ya_existe: el día % acaba de recibir otro cierre (¿uno a mano?); descártalo antes de repetir la foto', v_fecha;
  end;
  if cid is null and p_idempotency_key is not null then
    select id, estado into cid, est from public.cierres_dia
     where tenant_id = p_tenant and idempotency_key = p_idempotency_key;
    return jsonb_build_object('cierre_id', cid, 'fecha', v_fecha, 'estado', est, 'idempotente', true);
  end if;
  return jsonb_build_object('cierre_id', cid, 'fecha', v_fecha);
end $$;
-- `create or replace` conserva los grants de la 20260708150000 (solo service_role).

-- ---------- Vuelta atrás ----------
-- No es trivial a propósito: volver a poner `foto_path not null` falla en cuanto
-- exista un cierre a mano. Para deshacer: drop del trigger trg_cierre_manual y de
-- crear_cierre_manual (la web cae sola a «falta una actualización»), y dejar la
-- columna como está.

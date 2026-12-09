-- ============================================================
-- 046 — Cloro del agua: HORA DE LA TOMA + EXAMEN ORGANOLÉPTICO.
--
-- Origen: petición de Elena en el grupo de Telegram VynIA (3-nov-2026 22:38),
-- recogida por /fallo como VYNIA-GESTION-PEDIDOS-22: «en el registro de
-- temperaturas y cloro, una casilla para la hora de la toma del agua y otra
-- para el examen organoléptico».
--
-- Qué es cada cosa (APPCC del agua de consumo): el cloro libre se mide en un
-- momento concreto del día (la hora importa: el cloro baja si el agua lleva
-- parada) y, junto a la medición, se anota si el agua es CONFORME a la vista,
-- olor y sabor (examen organoléptico) o no.
--
-- Dónde vive: en la propia fila del cloro de `registros_appcc` (tabla 029), no
-- en una tabla nueva. Es lo mismo que ya se registraba (la medición de cloro de
-- ese día), con dos datos más. Son columnas NULLABLES: las filas anteriores se
-- quedan como están (sin hora, sin examen) y NO se rellenan con nada inventado
-- (restricción #4). Solo valen para `cloro_agua`; una temperatura con hora o
-- examen es un error y la BD lo rechaza.
--
-- Qué NO cambia: sigue siendo append-only (clase A, restricción #2). Ni
-- UPDATE ni DELETE, el trigger de audit y el de solo-RPC siguen igual, y
-- corregir sigue siendo escribir una fila nueva con motivo. La hora y el examen
-- se pueden añadir a un cloro ya anotado corrigiéndolo (corregir_appcc copia
-- los datos de la versión anterior y deja ambas versiones en la tabla).
--
-- Examen no conforme: obliga a describirlo en `observaciones`. «No conforme»
-- sin explicación no le sirve a nadie en una inspección.
--
-- Cambios de firma (las dos RPC ganan parámetros con DEFAULT null, así que las
-- llamadas anteriores —tests, bot— siguen valiendo sin tocar):
--   registrar_appcc(jsonb, date, text, canal_captura, time, text)
--   corregir_appcc(uuid, numeric, text, canal_captura, time, text)
-- Las firmas viejas se BORRAN: dejarlas haría ambiguas las llamadas por nombre
-- de PostgREST.
--
-- ROLLBACK: supabase/rollbacks/20261104200000_appcc_hora_toma_y_organoleptico_rollback.sql
-- ============================================================

create type public.examen_organoleptico as enum ('conforme', 'no_conforme');

alter table public.registros_appcc
  add column hora_toma            time,
  add column examen_organoleptico public.examen_organoleptico;

alter table public.registros_appcc
  add constraint registros_appcc_extras_solo_cloro
  check (tipo = 'cloro_agua' or (hora_toma is null and examen_organoleptico is null));

comment on column public.registros_appcc.hora_toma is
  'Hora (Europe/Madrid, sin segundos de interés) a la que se tomó el agua para medir el cloro. Solo cloro_agua. NULL = no se anotó (nunca se inventa).';
comment on column public.registros_appcc.examen_organoleptico is
  'Examen organoléptico del agua (aspecto, olor, sabor): conforme / no_conforme. Solo cloro_agua. NULL = no se anotó.';

-- ---------- registrar_appcc ----------
drop function public.registrar_appcc(jsonb, date, text, public.canal_captura);

create function public.registrar_appcc(
  p_valores              jsonb,
  p_fecha                date default null,               -- null = hoy en el obrador
  p_observaciones        text default null,
  p_canal                public.canal_captura default 'web',
  p_hora_toma            time default null,               -- solo con cloro_agua
  p_examen_organoleptico text default null)               -- 'conforme' | 'no_conforme'
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil    uuid;
  t         uuid;
  f         date;
  clave     text;
  bruto     jsonb;
  tp        public.tipo_registro_appcc;
  v         numeric;
  escritos  jsonb := '[]'::jsonb;
  nuevo_id  uuid;
  examen    public.examen_organoleptico;
  obs       text := nullif(trim(coalesce(p_observaciones, '')), '');
  hay_cloro boolean := false;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();
  f := coalesce(p_fecha, public.fn_hoy_local());

  if f > public.fn_hoy_local() then
    raise exception 'fecha_futura: no se puede registrar un control de un día que todavía no ha llegado';
  end if;
  if p_valores is null or jsonb_typeof(p_valores) <> 'object' then
    raise exception 'valores_invalidos: se esperaba un objeto {control: número}';
  end if;

  -- Hora y examen: se validan ANTES de escribir nada.
  if p_examen_organoleptico is not null and trim(p_examen_organoleptico) <> '' then
    begin
      examen := trim(p_examen_organoleptico)::public.examen_organoleptico;
    exception when others then
      raise exception 'examen_desconocido: «%» no es un resultado válido (conforme o no_conforme)', p_examen_organoleptico;
    end;
  end if;
  if p_hora_toma is not null and f = public.fn_hoy_local()
     and p_hora_toma > (now() at time zone 'Europe/Madrid')::time then
    raise exception 'hora_futura: la hora de la toma todavía no ha llegado';
  end if;
  if examen = 'no_conforme' and obs is null then
    raise exception 'observaciones_obligatorias: si el examen organoléptico no es conforme, describe qué pasa en Observaciones';
  end if;

  for clave, bruto in select * from jsonb_each(p_valores) loop
    -- Hueco explícito: se salta, no se inventa.
    continue when bruto is null or jsonb_typeof(bruto) = 'null'
              or (jsonb_typeof(bruto) = 'string' and coalesce(trim(bruto #>> '{}'), '') = '');

    if jsonb_typeof(bruto) <> 'number' then
      raise exception 'valor_no_numerico: «%» no es un número (control %)', bruto #>> '{}', clave;
    end if;
    begin
      tp := clave::public.tipo_registro_appcc;
    exception when others then
      raise exception 'control_desconocido: «%» no es un control de este obrador', clave;
    end;
    v := (bruto #>> '{}')::numeric;

    if exists (
      select 1 from public.registros_appcc r
       where r.tenant_id = t and r.fecha = f and r.tipo = tp
         and not exists (select 1 from public.registros_appcc c where c.corrige_a = r.id)) then
      raise exception 'ya_registrado: ese control del % ya está anotado; para cambiarlo, corrígelo', f;
    end if;

    if tp = 'cloro_agua' then hay_cloro := true; end if;

    perform set_config('app.rpc', 'registrar_appcc', true);
    insert into public.registros_appcc
      (tenant_id, fecha, tipo, valor, observaciones, registrado_por, canal,
       hora_toma, examen_organoleptico)
    values (t, f, tp, v, obs, perfil, p_canal,
            case when tp = 'cloro_agua' then p_hora_toma end,
            case when tp = 'cloro_agua' then examen end)
    returning id into nuevo_id;
    perform set_config('app.rpc', '', true);

    escritos := escritos || jsonb_build_object('id', nuevo_id, 'tipo', tp, 'valor', v);
  end loop;

  if jsonb_array_length(escritos) = 0 then
    raise exception 'sin_valores: escribe al menos una medición';
  end if;
  -- La hora y el examen son del cloro: sin medición de cloro no tienen dónde
  -- colgar. Mejor avisar que tirarlos a la basura sin decir nada.
  if not hay_cloro and (p_hora_toma is not null or examen is not null) then
    raise exception 'extras_sin_cloro: la hora de la toma y el examen organoléptico van con la medición de cloro; escribe también el cloro';
  end if;

  return jsonb_build_object('fecha', f, 'registros', escritos);
end $$;

-- ---------- corregir_appcc ----------
drop function public.corregir_appcc(uuid, numeric, text, public.canal_captura);

create function public.corregir_appcc(
  p_registro_id          uuid,
  p_valor                numeric,
  p_motivo               text,
  p_canal                public.canal_captura default 'web',
  p_hora_toma            time default null,     -- null = conservar la de la versión anterior
  p_examen_organoleptico text default null)     -- null = conservar el de la versión anterior
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil   uuid;
  t        uuid;
  original record;
  nuevo_id uuid;
  hora     time;
  examen   public.examen_organoleptico;
  obs      text;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: di por qué se corrige (queda escrito en el registro)';
  end if;
  if p_valor is null then
    raise exception 'valor_obligatorio: la corrección necesita el valor bueno';
  end if;

  select * into original from public.registros_appcc
   where id = p_registro_id and tenant_id = t;
  if not found then
    raise exception 'registro_no_encontrado: ese control no existe en este obrador';
  end if;
  if exists (select 1 from public.registros_appcc c where c.corrige_a = original.id) then
    raise exception 'registro_corregido: ese apunte ya se corrigió; corrige la versión vigente';
  end if;

  hora   := coalesce(p_hora_toma, original.hora_toma);
  examen := original.examen_organoleptico;
  if p_examen_organoleptico is not null and trim(p_examen_organoleptico) <> '' then
    begin
      examen := trim(p_examen_organoleptico)::public.examen_organoleptico;
    exception when others then
      raise exception 'examen_desconocido: «%» no es un resultado válido (conforme o no_conforme)', p_examen_organoleptico;
    end;
  end if;
  if original.tipo <> 'cloro_agua' and (p_hora_toma is not null or (p_examen_organoleptico is not null and trim(p_examen_organoleptico) <> '')) then
    raise exception 'extras_sin_cloro: la hora de la toma y el examen organoléptico solo existen en el cloro del agua';
  end if;
  if p_hora_toma is not null and original.fecha = public.fn_hoy_local()
     and p_hora_toma > (now() at time zone 'Europe/Madrid')::time then
    raise exception 'hora_futura: la hora de la toma todavía no ha llegado';
  end if;
  obs := original.observaciones;
  if examen = 'no_conforme' and obs is null then
    -- El motivo de la corrección no sustituye a la descripción del problema.
    raise exception 'observaciones_obligatorias: un examen no conforme necesita describir qué pasa; el apunte original no tiene Observaciones';
  end if;

  perform set_config('app.motivo', trim(p_motivo), true);
  perform set_config('app.rpc', 'corregir_appcc', true);
  insert into public.registros_appcc
    (tenant_id, fecha, tipo, valor, observaciones, registrado_por, canal,
     corrige_a, motivo_correccion, hora_toma, examen_organoleptico)
  values (t, original.fecha, original.tipo, p_valor, original.observaciones, perfil, p_canal,
          original.id, trim(p_motivo), hora, examen)
  returning id into nuevo_id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object(
    'id', nuevo_id, 'corrige_a', original.id, 'fecha', original.fecha,
    'tipo', original.tipo, 'valor_anterior', original.valor, 'valor', p_valor,
    'hora_toma', hora, 'examen_organoleptico', examen);
end $$;

-- ---------- Quién puede llamar ----------
-- Mismo criterio que la 029: SECURITY DEFINER, fuera `public` y `anon`.
revoke execute on function
  public.registrar_appcc(jsonb, date, text, public.canal_captura, time, text),
  public.corregir_appcc(uuid, numeric, text, public.canal_captura, time, text)
from public, anon;
grant execute on function
  public.registrar_appcc(jsonb, date, text, public.canal_captura, time, text),
  public.corregir_appcc(uuid, numeric, text, public.canal_captura, time, text)
to authenticated, service_role;

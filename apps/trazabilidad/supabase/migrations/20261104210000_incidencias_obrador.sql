-- ============================================================
-- 047 — INCIDENCIAS DEL OBRADOR (registro APPCC de incidencias).
--
-- Origen: petición de Elena en el grupo de Telegram VynIA (3-nov-2026 22:45),
-- recogida por /fallo como VYNIA-GESTION-PEDIDOS-23: «una pestaña para registrar
-- las incidencias del obrador: fecha, descripción, hora de resolución y si
-- afectó a la apertura». Ejemplo real que dio: el 27-oct se fundió el fusible
-- del cuadro general, se arregló a las 18:00 y ese día no se pudo abrir.
--
-- Tabla NUEVA y puramente aditiva: ninguna tabla anterior la referencia ni el
-- motor de trazabilidad la lee. Reutiliza tal cual la plantilla de
-- `registros_appcc` (029): RLS por tenant, grants de solo lectura, audit_log,
-- append-only, escritura exclusiva de RPC.
--
-- Clase A — append-only (restricción #2): jamás UPDATE ni DELETE, ni con SQL
-- directo. Una incidencia mal anotada no se borra: se corrige con una fila NUEVA
-- que apunta a la anterior por `corrige_a`, con motivo obligatorio. Vigente = la
-- fila a la que nadie apunta. «Marcar como resuelta» es una corrección más (con
-- el motivo «Incidencia resuelta»): una incidencia abierta se anota sin hora de
-- resolución y se cierra después, y las dos versiones quedan en la tabla.
--
-- Qué se guarda de cada incidencia:
--   · fecha             día en que ocurrió (Europe/Madrid), no futuro;
--   · descripcion       qué pasó, obligatoria;
--   · hora_resolucion   hora a la que se resolvió; NULL = sigue sin resolver
--                       (nunca se inventa una hora);
--   · afecto_apertura   si ese día se pudo abrir o no por culpa de la incidencia;
--                       obligatorio (sí o no, sin «no sé» por omisión);
--   · quién la registró, cuándo (registrado_en) y por qué canal.
-- Varias incidencias el mismo día son normales; no hay unicidad por día.
--
-- ROLLBACK: supabase/rollbacks/20261104210000_incidencias_obrador_rollback.sql
-- ============================================================

create table public.incidencias_obrador (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id),
  fecha             date not null,
  descripcion       text not null,
  hora_resolucion   time,
  afecto_apertura   boolean not null,
  registrado_en     timestamptz not null default now(),
  registrado_por    uuid references public.perfiles(id),
  canal             public.canal_captura not null,
  corrige_a         uuid references public.incidencias_obrador(id),
  motivo_correccion text,
  check (coalesce(trim(descripcion), '') <> ''),
  check (length(descripcion) <= 2000),
  -- Corrección sin motivo: imposible en BD (mismo criterio que registros_appcc).
  check (corrige_a is null or coalesce(trim(motivo_correccion), '') <> ''),
  check (corrige_a is not null or motivo_correccion is null)
);

comment on table public.incidencias_obrador is
  'Incidencias del obrador (avería, corte de luz…) con hora de resolución y si afectaron a la apertura. Append-only: las correcciones son filas nuevas con corrige_a + motivo; la vigente es aquella a la que ninguna otra apunta.';

create index incidencias_obrador_dia
  on public.incidencias_obrador (tenant_id, fecha desc);

-- Una incidencia se corrige UNA vez por versión: la corrección de una corrección
-- encadena, nunca se ramifica (si no, «cuál es la vigente» sería ambiguo).
create unique index incidencias_obrador_una_correccion
  on public.incidencias_obrador (corrige_a) where corrige_a is not null;

-- ---------- RLS (restricción #1) ----------
alter table public.incidencias_obrador enable row level security;
create policy aislamiento_tenant on public.incidencias_obrador
  for all
  using (tenant_id = (select public.current_tenant_id()))
  with check (tenant_id = (select public.current_tenant_id()));

-- ---------- Grants ----------
-- El REVOKE va primero y no es decorativo: Supabase concede por defecto toda
-- tabla nueva de `public` a anon y authenticated (ver 029).
revoke all on public.incidencias_obrador from anon, authenticated;
grant all on public.incidencias_obrador to service_role;
-- Lectura bajo RLS; NI UN grant de escritura para authenticated (criterio D6).
grant select on public.incidencias_obrador to authenticated;

-- ---------- Triggers ----------
create trigger trg_audit after insert or update or delete on public.incidencias_obrador
  for each row execute function public.fn_audit();
create trigger trg_ao before update or delete on public.incidencias_obrador
  for each row execute function public.fn_append_only();
create trigger trg_solo_rpc before insert on public.incidencias_obrador
  for each row execute function public.fn_insert_solo_rpc('registrar_incidencia,corregir_incidencia,resolver_incidencia');

-- ============================================================
-- registrar_incidencia — alta de una incidencia.
-- ============================================================
create function public.registrar_incidencia(
  p_descripcion     text,
  p_afecto_apertura boolean,
  p_fecha           date default null,              -- null = hoy en el obrador
  p_hora_resolucion time default null,              -- null = todavía sin resolver
  p_canal           public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil   uuid;
  t        uuid;
  f        date;
  nuevo_id uuid;
  desc_    text := trim(coalesce(p_descripcion, ''));
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();
  f := coalesce(p_fecha, public.fn_hoy_local());

  if f > public.fn_hoy_local() then
    raise exception 'fecha_futura: no se puede registrar una incidencia de un día que todavía no ha llegado';
  end if;
  if desc_ = '' then
    raise exception 'descripcion_obligatoria: cuenta qué pasó';
  end if;
  if length(desc_) > 2000 then
    raise exception 'descripcion_larga: máximo 2000 caracteres';
  end if;
  if p_afecto_apertura is null then
    raise exception 'apertura_obligatoria: di si la incidencia afectó a la apertura (sí o no)';
  end if;
  if p_hora_resolucion is not null and f = public.fn_hoy_local()
     and p_hora_resolucion > (now() at time zone 'Europe/Madrid')::time then
    raise exception 'hora_futura: la hora de resolución todavía no ha llegado';
  end if;

  perform set_config('app.rpc', 'registrar_incidencia', true);
  insert into public.incidencias_obrador
    (tenant_id, fecha, descripcion, hora_resolucion, afecto_apertura, registrado_por, canal)
  values (t, f, desc_, p_hora_resolucion, p_afecto_apertura, perfil, p_canal)
  returning id into nuevo_id;
  perform set_config('app.rpc', '', true);

  return jsonb_build_object('id', nuevo_id, 'fecha', f);
end $$;

-- ============================================================
-- resolver_incidencia — poner la hora de resolución a una incidencia abierta.
-- No pisa nada: escribe la versión nueva enlazada a la abierta.
-- ============================================================
create function public.resolver_incidencia(
  p_incidencia_id   uuid,
  p_hora_resolucion time,
  p_canal           public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil   uuid;
  t        uuid;
  original record;
  nuevo_id uuid;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  if p_hora_resolucion is null then
    raise exception 'hora_obligatoria: di a qué hora se resolvió';
  end if;
  select * into original from public.incidencias_obrador
   where id = p_incidencia_id and tenant_id = t;
  if not found then
    raise exception 'incidencia_no_encontrada: esa incidencia no existe en este obrador';
  end if;
  if exists (select 1 from public.incidencias_obrador c where c.corrige_a = original.id) then
    raise exception 'incidencia_corregida: esa incidencia ya se corrigió; trabaja sobre la versión vigente';
  end if;
  if original.hora_resolucion is not null then
    raise exception 'ya_resuelta: esa incidencia ya tiene hora de resolución; si está mal, corrígela';
  end if;
  if original.fecha = public.fn_hoy_local()
     and p_hora_resolucion > (now() at time zone 'Europe/Madrid')::time then
    raise exception 'hora_futura: la hora de resolución todavía no ha llegado';
  end if;

  perform set_config('app.motivo', 'Incidencia resuelta', true);
  perform set_config('app.rpc', 'resolver_incidencia', true);
  insert into public.incidencias_obrador
    (tenant_id, fecha, descripcion, hora_resolucion, afecto_apertura, registrado_por, canal,
     corrige_a, motivo_correccion)
  values (t, original.fecha, original.descripcion, p_hora_resolucion, original.afecto_apertura,
          perfil, p_canal, original.id, 'Incidencia resuelta')
  returning id into nuevo_id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object('id', nuevo_id, 'corrige_a', original.id, 'hora_resolucion', p_hora_resolucion);
end $$;

-- ============================================================
-- corregir_incidencia — la única forma de cambiar lo ya anotado.
-- Recibe la versión completa buena (la pantalla la trae precargada) + motivo.
-- ============================================================
create function public.corregir_incidencia(
  p_incidencia_id   uuid,
  p_descripcion     text,
  p_hora_resolucion time,                            -- null = sin resolver
  p_afecto_apertura boolean,
  p_motivo          text,
  p_canal           public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil   uuid;
  t        uuid;
  original record;
  nuevo_id uuid;
  desc_    text := trim(coalesce(p_descripcion, ''));
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: di por qué se corrige (queda escrito en el registro)';
  end if;
  if desc_ = '' then
    raise exception 'descripcion_obligatoria: cuenta qué pasó';
  end if;
  if length(desc_) > 2000 then
    raise exception 'descripcion_larga: máximo 2000 caracteres';
  end if;
  if p_afecto_apertura is null then
    raise exception 'apertura_obligatoria: di si la incidencia afectó a la apertura (sí o no)';
  end if;

  select * into original from public.incidencias_obrador
   where id = p_incidencia_id and tenant_id = t;
  if not found then
    raise exception 'incidencia_no_encontrada: esa incidencia no existe en este obrador';
  end if;
  if exists (select 1 from public.incidencias_obrador c where c.corrige_a = original.id) then
    raise exception 'incidencia_corregida: esa incidencia ya se corrigió; corrige la versión vigente';
  end if;
  if p_hora_resolucion is not null and original.fecha = public.fn_hoy_local()
     and p_hora_resolucion > (now() at time zone 'Europe/Madrid')::time then
    raise exception 'hora_futura: la hora de resolución todavía no ha llegado';
  end if;

  perform set_config('app.motivo', trim(p_motivo), true);
  perform set_config('app.rpc', 'corregir_incidencia', true);
  insert into public.incidencias_obrador
    (tenant_id, fecha, descripcion, hora_resolucion, afecto_apertura, registrado_por, canal,
     corrige_a, motivo_correccion)
  values (t, original.fecha, desc_, p_hora_resolucion, p_afecto_apertura, perfil, p_canal,
          original.id, trim(p_motivo))
  returning id into nuevo_id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object('id', nuevo_id, 'corrige_a', original.id, 'fecha', original.fecha);
end $$;

-- ---------- Quién puede llamar ----------
revoke execute on function
  public.registrar_incidencia(text, boolean, date, time, public.canal_captura),
  public.resolver_incidencia(uuid, time, public.canal_captura),
  public.corregir_incidencia(uuid, text, time, boolean, text, public.canal_captura)
from public, anon;
grant execute on function
  public.registrar_incidencia(text, boolean, date, time, public.canal_captura),
  public.resolver_incidencia(uuid, time, public.canal_captura),
  public.corregir_incidencia(uuid, text, time, boolean, text, public.canal_captura)
to authenticated, service_role;

-- ============================================================
-- 029 — REGISTROS APPCC DIARIOS (temperaturas + cloro del agua).
--
-- Origen: petición de Elena (VYNIA-GESTION-PEDIDOS-W, issue 145550053),
-- literal: «añade en traza una pestaña en la que pueda incluir por día las
-- temperaturas de la nevera y el arcón y también pueda incluir el cloro del
-- agua. Algo sencillo».
--
-- Esta tabla estaba DISEÑADA desde el primer día y VETADA en la 001 a
-- propósito (D20, docs/esquema-001.md §10): «`registros_appcc` | F2 |
-- puramente aditiva: ninguna tabla F1 la referencia; reutiliza tal cual las
-- plantillas de RLS/audit/append-only de la 001». Esto es exactamente esa
-- adición: no toca ni una tabla de F1, ni el motor, ni el informe. El veto
-- era «fuera de la 001», no «nunca».
--
-- Forma tomada del spec (docs/spec-trazabilidad-vynia.md, línea 105):
-- tipo (temperatura arcón / vitrina / nevera / cloro), valor, fecha-hora,
-- autor. Se respeta la forma larga (una fila por medición) y no una tabla
-- ancha de 3 columnas: Vynia registra CUATRO controles, no tres (§«Registros
-- APPCC actuales»: arcón, vitrina, nevera + cloro), y así añadir un quinto
-- algún día no es una migración.
--
-- Clase A — append-only (restricción #2): jamás UPDATE ni DELETE. Una
-- medición mal tecleada no se pisa: se corrige con una fila NUEVA que apunta
-- a la anterior por `corrige_a`, con motivo obligatorio. Vigente = la fila a
-- la que nadie apunta. Escritura exclusiva de las dos RPCs de abajo.
-- ============================================================

create type public.tipo_registro_appcc as enum
  ('temperatura_nevera', 'temperatura_arcon', 'temperatura_vitrina', 'cloro_agua');

create table public.registros_appcc (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id),
  fecha             date not null,                 -- día del obrador (Europe/Madrid)
  tipo              public.tipo_registro_appcc not null,
  valor             numeric(6,2) not null,         -- °C para las temperaturas, ppm para el cloro
  observaciones     text,
  registrado_en     timestamptz not null default now(),
  registrado_por    uuid references public.perfiles(id),
  canal             public.canal_captura not null,
  corrige_a         uuid references public.registros_appcc(id),
  motivo_correccion text,
  -- Corrección sin motivo: imposible en BD (mismo criterio que recepcion_lineas).
  check (corrige_a is null or coalesce(trim(motivo_correccion), '') <> ''),
  check (corrige_a is not null or motivo_correccion is null),
  -- Cotas de CORDURA, no de conformidad: atrapan el dedazo (45 donde iba 4,5)
  -- y nada más. Un arcón a -8° o un cloro a 0 es justo lo que hay que poder
  -- registrar: la app anota lo que marca el termómetro, no lo que debería.
  check ((tipo = 'cloro_agua'  and valor >= 0   and valor <= 10)
      or (tipo <> 'cloro_agua' and valor >= -40 and valor <= 60))
);

comment on table public.registros_appcc is
  'Controles diarios del plan APPCC (temperaturas + cloro). Append-only: las '
  'correcciones son filas nuevas con corrige_a + motivo; la vigente es aquella '
  'a la que ninguna otra apunta. Ninguna tabla de trazabilidad la referencia.';

create index registros_appcc_dia
  on public.registros_appcc (tenant_id, fecha desc, tipo);

-- Un apunte se corrige UNA vez: la corrección de una corrección encadena,
-- nunca se ramifica. Sin esto, «cuál es el valor vigente» sería ambiguo.
create unique index registros_appcc_una_correccion
  on public.registros_appcc (corrige_a) where corrige_a is not null;

-- ---------- RLS (restricción #1) ----------
alter table public.registros_appcc enable row level security;
create policy aislamiento_tenant on public.registros_appcc
  for all
  using (tenant_id = public.current_tenant_id())
  with check (tenant_id = public.current_tenant_id());

-- ---------- Grants ----------
-- ⚠ El REVOKE va primero y no es decorativo: Supabase tiene un
-- `alter default privileges ... grant all on tables to anon, authenticated`
-- sobre el esquema public, así que toda tabla NUEVA nace con INSERT/UPDATE/
-- DELETE para cualquier sesión. El `revoke all` de la 001 (5/5) se ejecutó
-- una sola vez, sobre las tablas que existían entonces: no cubre a esta.
-- Sin esta línea, el grant deja de ser la barrera (D6) y cualquier sesión del
-- tenant podría escribir un control saltándose las RPCs — o pisar uno ya
-- anotado si algún día se relajara el trigger. Mismo criterio, y mismo
-- comentario, que `fichas_tecnicas` en la 019.
-- Lo cazó el assert (g2) de la suite: pasaba en local y falló en CI.
revoke all on public.registros_appcc from anon, authenticated;
grant all on public.registros_appcc to service_role;

-- Lectura bajo RLS; NI UN grant de escritura para authenticated: quien fije
-- set_config('app.rpc', …) a mano debe fallar por permisos, no solo por
-- trigger (criterio D6 de la 001 5/5).
grant select on public.registros_appcc to authenticated;

-- ---------- Triggers ----------
create trigger trg_audit after insert or update or delete on public.registros_appcc
  for each row execute function public.fn_audit();
create trigger trg_ao before update or delete on public.registros_appcc
  for each row execute function public.fn_append_only();
create trigger trg_solo_rpc before insert on public.registros_appcc
  for each row execute function public.fn_insert_solo_rpc('registrar_appcc,corregir_appcc');

-- ============================================================
-- registrar_appcc — los controles de UN día, en UNA llamada.
--
-- p_valores es un objeto {tipo: número}. Va así, y no una RPC por medición,
-- porque el gesto de Elena es uno solo: teclear lo del día y confirmar. Si
-- una medición falla, no se guarda ninguna a medias.
-- Los tipos ausentes o con null simplemente no se registran: un hueco es un
-- hueco (nunca un 0 inventado, restricción #4).
-- ============================================================
create or replace function public.registrar_appcc(
  p_valores       jsonb,
  p_fecha         date default null,               -- null = hoy en el obrador
  p_observaciones text default null,
  p_canal         public.canal_captura default 'web')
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

    perform set_config('app.rpc', 'registrar_appcc', true);
    insert into public.registros_appcc
      (tenant_id, fecha, tipo, valor, observaciones, registrado_por, canal)
    values (t, f, tp, v, nullif(trim(coalesce(p_observaciones, '')), ''), perfil, p_canal)
    returning id into nuevo_id;
    perform set_config('app.rpc', '', true);

    escritos := escritos || jsonb_build_object('id', nuevo_id, 'tipo', tp, 'valor', v);
  end loop;

  if jsonb_array_length(escritos) = 0 then
    raise exception 'sin_valores: escribe al menos una medición';
  end if;

  return jsonb_build_object('fecha', f, 'registros', escritos);
end $$;

-- ============================================================
-- corregir_appcc — la única forma de cambiar un valor ya anotado.
-- No pisa nada: escribe una fila nueva enlazada a la anterior, con motivo.
-- El apunte original queda en la tabla y en audit_log para siempre.
-- ============================================================
create or replace function public.corregir_appcc(
  p_registro_id uuid,
  p_valor       numeric,
  p_motivo      text,
  p_canal       public.canal_captura default 'web')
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

  perform set_config('app.motivo', trim(p_motivo), true);
  perform set_config('app.rpc', 'corregir_appcc', true);
  insert into public.registros_appcc
    (tenant_id, fecha, tipo, valor, observaciones, registrado_por, canal,
     corrige_a, motivo_correccion)
  values (t, original.fecha, original.tipo, p_valor, original.observaciones, perfil, p_canal,
          original.id, trim(p_motivo))
  returning id into nuevo_id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object(
    'id', nuevo_id, 'corrige_a', original.id, 'fecha', original.fecha,
    'tipo', original.tipo, 'valor_anterior', original.valor, 'valor', p_valor);
end $$;

-- ---------- Quién puede llamar a las RPCs ----------
-- Las dos son SECURITY DEFINER: `anon` no tiene por qué poder invocarlas. Sin
-- JWT fallarían con `sin_perfil` de todas formas, pero la barrera se pone donde
-- se pone en el resto del repo (019, 021), no se deja a que el error salte más
-- adentro. Va al final del fichero porque las funciones se crean arriba.
revoke execute on function
  public.registrar_appcc(jsonb, date, text, public.canal_captura),
  public.corregir_appcc(uuid, numeric, text, public.canal_captura)
from public, anon;
grant execute on function
  public.registrar_appcc(jsonb, date, text, public.canal_captura),
  public.corregir_appcc(uuid, numeric, text, public.canal_captura)
to authenticated, service_role;

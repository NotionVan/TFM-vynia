-- ============================================================
-- 019 — FICHAS TÉCNICAS → ALÉRGENOS DEL INGREDIENTE (R4)
--
-- Petición de Elena (9-ago-2026): «si yo le paso las fichas técnicas, me pone
-- directamente los alérgenos, no tengo que estar yo pendiente».
--
-- «No estar pendiente» = no teclearlo. NO = no revisarlo: una alergia mal
-- extraída de un PDF hace daño de verdad, así que la confirmación humana antes
-- de escribir sigue siendo obligatoria — la misma regla que rigió la carga del
-- catálogo. La Edge Function `extraer-ficha` deja una PROPUESTA en
-- `fichas_tecnicas`; solo `confirmar_alergenos_ficha` escribe en
-- `ingredientes`, y solo cuando una persona ha aprobado la lista.
--
-- La ficha de origen se conserva (storage_path + extracción + versiones de
-- modelo y prompt) para poder justificar ante una inspección de dónde salió
-- cada alérgeno.
-- ============================================================

create type public.estado_ficha_tecnica as enum ('subida', 'extraida', 'error', 'confirmada', 'descartada');

create table public.fichas_tecnicas (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id),
  ingrediente_id  uuid not null references public.ingredientes(id),
  storage_path    text not null,
  estado          public.estado_ficha_tecnica not null default 'subida',
  extraccion      jsonb,                    -- propuesta cruda (ficha-tecnica.v0)
  error_motivo    text,
  modelo_version  text,
  prompt_version  text,
  -- Rastro de la aprobación humana: qué se aceptó, quién y cuándo.
  confirmada_en   timestamptz,
  confirmada_por  uuid references public.perfiles(id),
  alergenos_confirmados public.alergeno_ue[],
  creado_en       timestamptz not null default now()
);

create index fichas_tecnicas_por_ingrediente
  on public.fichas_tecnicas (tenant_id, ingrediente_id, creado_en desc);

comment on table public.fichas_tecnicas is
  'R4: ficha técnica de proveedor + propuesta de alérgenos extraída. Justifica ante inspección de dónde salió cada alérgeno del ingrediente. La propuesta NO escribe en ingredientes: eso lo hace confirmar_alergenos_ficha tras aprobación humana.';

-- RLS + grants siguiendo el patrón de las tablas de trabajo (clase E):
-- lectura y alta bajo tenant; la escritura de alérgenos, solo por RPC.
alter table public.fichas_tecnicas enable row level security;
create policy aislamiento_tenant on public.fichas_tecnicas
  for all
  using (tenant_id = public.current_tenant_id())
  with check (tenant_id = public.current_tenant_id());

-- Punto de partida limpio, igual que la 001 (§3.7 / D6): una tabla nueva nace
-- con los privilegios por defecto de Supabase (ALL para anon y authenticated),
-- así que hay que revocarlos antes de conceder el mínimo. Sin esto, `anon`
-- tendría INSERT/DELETE sobre las fichas y el grant dejaría de ser la barrera
-- real contra el spoofing — que es justo lo que el criterio exige que sea.
revoke all on public.fichas_tecnicas from anon, authenticated;
grant all on public.fichas_tecnicas to service_role;
-- Sin DELETE: en F1 la única tabla que lo tiene es `alias`. Una ficha que no
-- valía se marca 'descartada' (descartar_ficha), no se borra: es la prueba de
-- dónde salieron unos alérgenos.
grant select, insert, update on public.fichas_tecnicas to authenticated;

-- Audit de la tabla (misma convención que el resto: fn_audit por trigger).
create trigger trg_audit_fichas_tecnicas
  after insert or update or delete on public.fichas_tecnicas
  for each row execute function public.fn_audit();

-- ------------------------------------------------------------
-- confirmar_alergenos_ficha — el ÚNICO camino de la propuesta al ingrediente.
--
-- Recibe la lista que la persona ha aprobado (no la que propuso el modelo):
-- si Elena quita uno, se guarda sin él. La nota recoge trazas y lo que no
-- encajó en el catálogo cerrado, que nunca se fuerza a un valor del enum.
-- ------------------------------------------------------------
create or replace function public.confirmar_alergenos_ficha(
  p_ficha_id  uuid,
  p_alergenos public.alergeno_ue[],
  p_nota      text default null,
  p_canal     public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  ing uuid;
  est public.estado_ficha_tecnica;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  select ingrediente_id, estado into ing, est
    from public.fichas_tecnicas
   where id = p_ficha_id and tenant_id = t;

  if ing is null then
    raise exception 'ficha_no_encontrada: esa ficha técnica no existe';
  end if;
  if est = 'descartada' then
    raise exception 'ficha_descartada: esa ficha se descartó; sube la ficha buena';
  end if;
  if p_alergenos is null then
    raise exception 'alergenos_nulos: pasa la lista aprobada (vacía si no hay ninguno)';
  end if;

  -- La lista aprobada manda, sin duplicados y en orden estable.
  update public.ingredientes
     set alergenos = (select coalesce(array_agg(distinct a order by a), '{}')
                        from unnest(p_alergenos) a),
         nota_alergenos = nullif(trim(coalesce(p_nota, '')), '')
   where id = ing and tenant_id = t;

  update public.fichas_tecnicas
     set estado = 'confirmada',
         confirmada_en = now(),
         confirmada_por = perfil,
         alergenos_confirmados = p_alergenos
   where id = p_ficha_id and tenant_id = t;

  return jsonb_build_object(
    'ficha_id', p_ficha_id,
    'ingrediente_id', ing,
    'alergenos', p_alergenos,
    'confirmada_por', perfil);
end $$;

revoke all on function
  public.confirmar_alergenos_ficha(uuid, public.alergeno_ue[], text, public.canal_captura)
  from public, anon;
grant execute on function
  public.confirmar_alergenos_ficha(uuid, public.alergeno_ue[], text, public.canal_captura)
  to authenticated, service_role;

comment on function public.confirmar_alergenos_ficha(uuid, public.alergeno_ue[], text, public.canal_captura) is
  'R4: escribe en ingredientes.alergenos la lista APROBADA POR UNA PERSONA a partir de una ficha técnica, y deja el rastro (quién, cuándo, qué) en fichas_tecnicas.';

-- ------------------------------------------------------------
-- descartar_ficha: la ficha no servía (documento equivocado, ilegible).
-- ------------------------------------------------------------
create or replace function public.descartar_ficha(
  p_ficha_id uuid,
  p_motivo   text default null,
  p_canal    public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  t uuid;
begin
  perform set_config('app.canal', p_canal::text, true);
  perform public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  update public.fichas_tecnicas
     set estado = 'descartada',
         error_motivo = nullif(trim(coalesce(p_motivo, '')), '')
   where id = p_ficha_id and tenant_id = t and estado <> 'confirmada';
  if not found then
    raise exception 'ficha_no_descartable: no existe, o ya se confirmó (lo confirmado no se borra)';
  end if;
  return jsonb_build_object('ficha_id', p_ficha_id, 'estado', 'descartada');
end $$;

revoke all on function public.descartar_ficha(uuid, text, public.canal_captura) from public, anon;
grant execute on function public.descartar_ficha(uuid, text, public.canal_captura)
  to authenticated, service_role;

-- ------------------------------------------------------------
-- Superficie de servicio para la Edge Function `extraer-ficha`
-- (mismo patrón que 013 para receta_pdfs: solo service_role).
-- ------------------------------------------------------------
create or replace function public.srv_crear_ficha_tecnica(
  p_tenant       uuid,
  p_perfil       uuid,
  p_ingrediente  uuid,
  p_storage_path text,
  p_canal        public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare fid uuid;
begin
  perform public.fn_srv_contexto(p_tenant, p_perfil, p_canal, 'srv_crear_ficha_tecnica');
  if coalesce(trim(p_storage_path), '') = '' then
    raise exception 'storage_obligatorio: falta la ruta de la ficha en Storage';
  end if;
  if not exists (select 1 from public.ingredientes
                  where id = p_ingrediente and tenant_id = p_tenant) then
    raise exception 'ingrediente_no_encontrado: ese ingrediente no existe en este obrador';
  end if;
  insert into public.fichas_tecnicas (tenant_id, ingrediente_id, storage_path, estado)
  values (p_tenant, p_ingrediente, p_storage_path, 'subida')
  returning id into fid;
  return jsonb_build_object('ficha_id', fid, 'estado', 'subida');
end $$;

create or replace function public.srv_guardar_extraccion_ficha(
  p_tenant   uuid,
  p_perfil   uuid,
  p_ficha_id uuid,
  p_sobre    jsonb,
  p_canal    public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  r record;
  extr     jsonb   := p_sobre->'extraccion';
  modelo   text    := p_sobre->'metadatos'->>'modelo';
  pversion text    := p_sobre->'metadatos'->>'prompt_version';
  valida   boolean := coalesce((p_sobre->'metadatos'->>'valida')::boolean, true);
  errmsg   text    := p_sobre->'metadatos'->>'error_validacion';
begin
  perform public.fn_srv_contexto(p_tenant, p_perfil, p_canal, 'srv_guardar_extraccion_ficha');
  if p_sobre->'metadatos' is null or extr is null then
    raise exception 'sobre_invalido: se espera {extraccion, metadatos} (T06 §4.7)';
  end if;
  select * into r from public.fichas_tecnicas where id = p_ficha_id and tenant_id = p_tenant;
  if not found then
    raise exception 'ficha_no_encontrada: esa ficha no existe en este obrador';
  end if;
  if r.estado = 'confirmada' then
    raise exception 'ficha_ya_confirmada: sus alérgenos ya se aprobaron; sube una ficha nueva';
  end if;
  -- El bruto se guarda SIEMPRE, válido o no (T06 §3.6).
  update public.fichas_tecnicas
     set extraccion = p_sobre,
         modelo_version = modelo,
         prompt_version = pversion,
         estado = (case when valida then 'extraida' else 'error' end)::public.estado_ficha_tecnica,
         error_motivo = case when valida then null else coalesce(errmsg, 'extraccion_invalida') end
   where id = p_ficha_id;
  return jsonb_build_object('ficha_id', p_ficha_id,
                            'estado', case when valida then 'extraida' else 'error' end);
end $$;

do $$
declare fn text;
begin
  foreach fn in array array[
    'srv_crear_ficha_tecnica(uuid,uuid,uuid,text,public.canal_captura)',
    'srv_guardar_extraccion_ficha(uuid,uuid,uuid,jsonb,public.canal_captura)']
  loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', fn);
    execute format('grant execute on function public.%s to service_role', fn);
  end loop;
end $$;

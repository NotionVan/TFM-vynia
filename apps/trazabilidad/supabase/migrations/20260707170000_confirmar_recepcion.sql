-- ============================================================
-- 006 — RPC confirmar_recepcion (T27, superficie única) + descartar_recepcion.
--
-- La ÚNICA vía de confirmación (bot, web y alta manual): transiciona el
-- borrador, crea 1 lote 'cerrado' por línea vigente y deja todo auditado en
-- una transacción. La validación de completitud (líneas resueltas, check SG,
-- temperatura registrada/pendiente con refrigerados) vive EN BD
-- (fn_recepciones_inmutabilidad) — la RPC no la duplica: la atraviesa.
-- El snapshot extraído-vs-confirmado ya vive en recepcion_lineas.extraido
-- (lo escribe el pipeline T34/T35); las columnas son lo confirmado.
-- ============================================================

create or replace function public.confirmar_recepcion(
  p_recepcion_id uuid,
  p_canal        public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  rcp record;
  lotes jsonb;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  select * into rcp from public.recepciones
   where id = p_recepcion_id and tenant_id = t;
  if not found then
    raise exception 'recepcion_no_encontrada: esa recepción no existe en este obrador';
  end if;
  if rcp.estado = 'confirmada' then
    raise exception 'recepcion_ya_confirmada: esta recepción ya se confirmó el %',
      (rcp.confirmada_en at time zone 'Europe/Madrid')::date;
  end if;
  if rcp.estado = 'descartada' then
    raise exception 'recepcion_descartada: esta recepción fue descartada; crea una nueva';
  end if;

  perform set_config('app.rpc', 'confirmar_recepcion', true);

  -- Transición (el trigger valida completitud, check SG y temperatura en BD).
  update public.recepciones
     set estado = 'confirmada',
         confirmada_en = now(),
         confirmada_por = perfil,
         canal_confirmacion = p_canal
   where id = rcp.id;

  -- 1 lote 'cerrado' por línea vigente (recibir no es abrir — T03 §4.1).
  with nuevos as (
    insert into public.lotes
      (tenant_id, ingrediente_id, recepcion_linea_id, n_lote, caducidad, estado)
    select t, l.ingrediente_id, l.id, l.n_lote, l.caducidad, 'cerrado'
      from public.recepcion_lineas l
     where l.recepcion_id = rcp.id and l.corregida_por is null
     returning id
  )
  select coalesce(jsonb_agg(public.fn_lote_json(id)), '[]'::jsonb)
    into lotes from nuevos;

  perform set_config('app.rpc', '', true);

  return jsonb_build_object(
    'recepcion_id', rcp.id,
    'lotes', lotes,
    'temperatura_pendiente', (select temperatura_estado = 'pendiente'
                                from public.recepciones where id = rcp.id));
end $$;

create or replace function public.descartar_recepcion(
  p_recepcion_id uuid,
  p_motivo       text,
  p_canal        public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  rcp record;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: descartar una recepción exige motivo';
  end if;

  select * into rcp from public.recepciones
   where id = p_recepcion_id and tenant_id = public.current_tenant_id();
  if not found then
    raise exception 'recepcion_no_encontrada: esa recepción no existe en este obrador';
  end if;
  if rcp.estado <> 'borrador' then
    raise exception 'recepcion_no_es_borrador: solo se descarta un borrador (estado actual: %)', rcp.estado;
  end if;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'descartar_recepcion', true);
  update public.recepciones
     set estado = 'descartada', descartada_en = now(), motivo_descarte = p_motivo
   where id = rcp.id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object('recepcion_id', rcp.id, 'estado', 'descartada');
end $$;

-- ---------- Grants ----------
revoke execute on function
  public.confirmar_recepcion(uuid, public.canal_captura),
  public.descartar_recepcion(uuid, text, public.canal_captura)
from public, anon;
grant execute on function
  public.confirmar_recepcion(uuid, public.canal_captura),
  public.descartar_recepcion(uuid, text, public.canal_captura)
to authenticated, service_role;

comment on function public.confirmar_recepcion(uuid, public.canal_captura) is
  'T27: superficie única de confirmación — transición + 1 lote cerrado por línea, transaccional y auditado.';
comment on function public.descartar_recepcion(uuid, text, public.canal_captura) is
  'T27: descarte de borrador con motivo obligatorio (jamás DELETE).';

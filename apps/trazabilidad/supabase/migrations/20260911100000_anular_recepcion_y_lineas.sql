-- ============================================================
-- 030 — ANULAR UN ALBARÁN DE PROVEEDOR Y QUITAR UNA DE SUS LÍNEAS.
--
-- Origen: dos reportes de Elena (VYNIA-GESTION-PEDIDOS-11 y -12). Hasta hoy,
-- una vez confirmado un albarán NO había forma de deshacerlo ni de quitarle un
-- producto: `descartar_recepcion` solo acepta borradores y `corregir_linea_
-- recepcion` (T29) sustituye una línea por otra, nunca la retira. Un albarán
-- duplicado, o una línea que en realidad no vino en la caja, se quedaban
-- dentro para siempre — con su lote colgando.
--
-- CRITERIO (restricción #2 del CLAUDE.md): nada se borra en confirmado. Se
-- marca. Concretamente:
--   · Quitar una línea CONFIRMADA = marcarla anulada (anulada_en/_por +
--     motivo). La fila se queda, y con ella su lote: el papel del inspector
--     puede reconstruirse igual.
--   · Anular un albarán CONFIRMADO = marcar todas sus líneas vigentes y pasar
--     la recepción a 'descartada' con motivo. No se añade un estado nuevo al
--     enum: 'descartada' ya significa «esto no cuenta» en todo el sistema
--     (informe_dia ya la excluye, confirmar_recepcion ya la rechaza) y
--     `confirmada_en is not null` distingue una anulación posterior de un
--     borrador tirado.
--   · En BORRADOR quitar una línea sí es un DELETE físico (el trigger de la
--     001 ya lo permitía: aún no hay registro de compliance), pero pasando por
--     RPC para que el audit guarde el motivo.
--
-- GUARDARRAÍL DURO: no se anula nada de lo que cuelgue algo. Si el lote de esa
-- línea se abrió alguna vez, o lo registró una elaboración, o lo declara un
-- override de producción, la RPC FALLA y nombra qué lo ata. Ese caso es una
-- corrección (T29), no una anulación: la cadena de trazabilidad de un día ya
-- producido no se deshace marcando una casilla.
-- Consecuencia: un lote anulado es siempre un lote nunca abierto, así que el
-- motor (lote_vigente exige fecha_apertura) no podía elegirlo jamás. Aun así
-- se blinda por tres sitios más: abrir_lote y corregir_fechas_lote se niegan a
-- darle fecha de apertura, y lote_vigente lo excluye explícitamente.
-- ============================================================

-- ---------- A — Marcado de anulación en las líneas ----------
alter table public.recepcion_lineas
  add column if not exists anulada_en      timestamptz,
  add column if not exists anulada_por     uuid references public.perfiles(id),
  add column if not exists motivo_anulacion text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'recepcion_lineas_anulacion_completa') then
    alter table public.recepcion_lineas
      add constraint recepcion_lineas_anulacion_completa
      check (anulada_en is null
             or (anulada_por is not null and coalesce(trim(motivo_anulacion), '') <> ''));
  end if;
end $$;

comment on column public.recepcion_lineas.anulada_en is
  'Línea retirada de un albarán ya confirmado (030). La fila NO se borra: deja de contar '
  'para el informe y su lote queda inutilizable, pero sigue siendo reconstruible.';

create index if not exists recepcion_lineas_vigentes
  on public.recepcion_lineas (recepcion_id) where corregida_por is null and anulada_en is null;

-- ---------- B — Triggers: la anulación es una transición legal más ----------

-- recepciones: TRES transiciones legales post-confirmación (antes dos).
create or replace function public.fn_recepciones_inmutabilidad()
returns trigger language plpgsql set search_path = '' as $$
declare
  n_incompletas    int;
  hay_refrigerados boolean;
begin
  if tg_op = 'DELETE' then
    raise exception 'recepciones: DELETE prohibido; usa descartar_recepcion() con motivo';
  end if;
  if tg_op = 'INSERT' then
    if new.estado <> 'borrador' then
      raise exception 'recepciones: toda recepción nace en borrador';
    end if;
    return new;
  end if;
  if old.estado in ('confirmada','descartada') then
    -- §3.4: lista cerrada de columnas por RPC.
    -- (1) Cierre de la temperatura pendiente: 'pendiente' → 'registrada', con valor.
    if public.fn_rpc_activa(array['registrar_temperatura']) then
      if (to_jsonb(new) - array['temperatura_estado','temperatura_rango'])
         <> (to_jsonb(old) - array['temperatura_estado','temperatura_rango'])
         or old.temperatura_estado <> 'pendiente'
         or new.temperatura_estado <> 'registrada'
         or new.temperatura_rango is null then
        raise exception 'recepciones: registrar_temperatura solo cierra pendiente → registrada (con valor)';
      end if;
      return new;
    end if;
    -- (2) Corrección de cabecera con motivo, vía la RPC de T29.
    if public.fn_rpc_activa(array['corregir_recepcion_confirmada']) then
      if (to_jsonb(new) - array['proveedor_id','fecha','check_etiquetado_sg','etiquetado_incidencia'])
         <> (to_jsonb(old) - array['proveedor_id','fecha','check_etiquetado_sg','etiquetado_incidencia']) then
        raise exception 'recepciones: en cabecera confirmada solo son corregibles proveedor, fecha y check SG';
      end if;
      if coalesce(current_setting('app.motivo', true), '') = '' then
        raise exception 'recepciones: corregir cabecera confirmada exige motivo';
      end if;
      return new;
    end if;
    -- (3) 030: anulación del albarán entero — confirmada → descartada, con motivo.
    if public.fn_rpc_activa(array['anular_recepcion']) then
      if (to_jsonb(new) - array['estado','descartada_en','motivo_descarte'])
         <> (to_jsonb(old) - array['estado','descartada_en','motivo_descarte'])
         or old.estado <> 'confirmada'
         or new.estado <> 'descartada'
         or new.descartada_en is null
         or coalesce(trim(new.motivo_descarte), '') = '' then
        raise exception 'recepciones: anular_recepcion solo lleva confirmada → anulada, con fecha y motivo';
      end if;
      return new;
    end if;
    raise exception 'recepciones: inmutable (estado %); correcciones vía corregir_recepcion_confirmada()', old.estado;
  end if;
  if new.estado is distinct from old.estado
     and not public.fn_rpc_activa(array['confirmar_recepcion','descartar_recepcion']) then
    raise exception 'recepciones: la transición de estado es exclusiva de las RPCs';
  end if;
  if new.estado = 'confirmada' then
    if not exists (select 1 from public.recepcion_lineas l
                    where l.recepcion_id = new.id and l.anulada_en is null) then
      raise exception 'recepciones: no se confirma sin líneas';
    end if;
    select count(*) into n_incompletas
      from public.recepcion_lineas l
     where l.recepcion_id = new.id and l.corregida_por is null and l.anulada_en is null
       and (l.ingrediente_id is null or l.n_lote is null or l.caducidad is null);
    if n_incompletas > 0 then
      raise exception 'recepciones: % línea(s) sin resolver (ingrediente, nº de lote y caducidad obligatorios)', n_incompletas;
    end if;
    select exists (
      select 1 from public.recepcion_lineas l
        join public.ingredientes i on i.id = l.ingrediente_id
       where l.recepcion_id = new.id and l.anulada_en is null and i.refrigerado) into hay_refrigerados;
    if hay_refrigerados and new.temperatura_estado not in ('registrada','pendiente') then
      raise exception 'recepciones: hay refrigerados — temperatura registrada o pendiente explícito';
    end if;
    if new.temperatura_estado = 'registrada' and new.temperatura_rango is null then
      raise exception 'recepciones: temperatura registrada sin valor';
    end if;
  end if;
  return new;
end $$;

-- recepcion_lineas: además de la corrección (T29), el marcado de anulación.
create or replace function public.fn_recepcion_lineas_inmutabilidad()
returns trigger language plpgsql set search_path = '' as $$
declare est public.estado_recepcion;
begin
  select estado into est from public.recepciones
   where id = coalesce(new.recepcion_id, old.recepcion_id);
  if tg_op = 'DELETE' then
    if est <> 'borrador' then
      raise exception 'recepcion_lineas: DELETE solo en borrador';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if est <> 'borrador' then
      if not public.fn_rpc_activa(array['corregir_recepcion_confirmada']) then
        raise exception 'recepcion_lineas: no se añaden líneas a una recepción %', est;
      end if;
      if new.corrige_a is null then
        raise exception 'recepcion_lineas: una línea sobre confirmada debe corregir a otra (corrige_a)';
      end if;
    end if;
    return new;
  end if;
  if est <> 'borrador' then
    -- 030: quitar una línea de un albarán confirmado = marcarla anulada.
    if public.fn_rpc_activa(array['quitar_linea_recepcion','anular_recepcion']) then
      if (to_jsonb(new) - array['anulada_en','anulada_por','motivo_anulacion'])
         <> (to_jsonb(old) - array['anulada_en','anulada_por','motivo_anulacion']) then
        raise exception 'recepcion_lineas: al quitar una línea solo puede marcarse su anulación';
      end if;
      if coalesce(current_setting('app.motivo', true), '') = '' then
        raise exception 'recepcion_lineas: quitar una línea confirmada exige motivo';
      end if;
      return new;
    end if;
    if not public.fn_rpc_activa(array['corregir_recepcion_confirmada','corregir_registro']) then
      raise exception 'recepcion_lineas: línea de recepción % inmutable', est;
    end if;
    if (to_jsonb(new) - array['corregida_por','motivo_correccion'])
       <> (to_jsonb(old) - array['corregida_por','motivo_correccion']) then
      raise exception 'recepcion_lineas: solo puede marcarse la corrección';
    end if;
  end if;
  return new;
end $$;

-- confirmar_recepcion: idéntica a la 006 salvo que no fabrica lote de una línea
-- quitada. Hoy es defensa (en borrador quitar una línea la borra), pero deja la
-- regla escrita donde se crean los lotes, no solo en el trigger que valida.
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

  update public.recepciones
     set estado = 'confirmada',
         confirmada_en = now(),
         confirmada_por = perfil,
         canal_confirmacion = p_canal
   where id = rcp.id;

  with nuevos as (
    insert into public.lotes
      (tenant_id, ingrediente_id, recepcion_linea_id, n_lote, caducidad, estado)
    select t, l.ingrediente_id, l.id, l.n_lote, l.caducidad, 'cerrado'
      from public.recepcion_lineas l
     where l.recepcion_id = rcp.id and l.corregida_por is null and l.anulada_en is null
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

-- ---------- C — Qué ata a una línea (informe de impacto y guardarraíl) ----------
-- Mira TODA la cadena de correcciones de la línea (una línea corregida en T29
-- dejó su lote viejo enlazado, y ese lote pudo consumirse antes).
create or replace function public.fn_ataduras_linea(p_linea_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  with recursive cadena as (
    select l.id, l.corrige_a from public.recepcion_lineas l where l.id = p_linea_id
    union all
    select l.id, l.corrige_a from public.recepcion_lineas l join cadena c on l.id = c.corrige_a
  ),
  lotes as (
    select lo.* from public.lotes lo where lo.recepcion_linea_id in (select id from cadena)
  )
  select jsonb_build_object(
    'lotes', (select coalesce(jsonb_agg(jsonb_build_object(
                'lote_id', l.id, 'n_lote', l.n_lote, 'estado', l.estado,
                'fecha_apertura', l.fecha_apertura) order by l.creado_en), '[]'::jsonb) from lotes l),
    'abiertos', (select coalesce(jsonb_agg(l.n_lote order by l.creado_en), '[]'::jsonb)
                   from lotes l where l.fecha_apertura is not null),
    'elaboraciones', (select coalesce(jsonb_agg(distinct jsonb_build_object(
                        'elaboracion_id', e.id, 'lote_interno', e.lote_interno, 'fecha', e.fecha)), '[]'::jsonb)
                        from public.elaboracion_lotes el
                        join lotes l on l.id = el.lote_id
                        join public.elaboraciones e on e.id = el.elaboracion_id),
    'producciones', (select coalesce(jsonb_agg(distinct jsonb_build_object(
                        'producto_id', pl.producto_id, 'fecha', pl.fecha)), '[]'::jsonb)
                        from public.produccion_lotes pl
                        join lotes l on l.id = pl.lote_id
                       where pl.anulada_en is null))
$$;

-- true ⟺ hay algo colgando: el lote se abrió, lo registró una elaboración o lo
-- declara un override de producción vivo.
create or replace function public.fn_linea_atada(p_linea_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select jsonb_array_length(a->'abiertos') > 0
      or jsonb_array_length(a->'elaboraciones') > 0
      or jsonb_array_length(a->'producciones') > 0
  from (select public.fn_ataduras_linea(p_linea_id) as a) s
$$;

-- Informes ya fijados que cubren una fecha (aviso, nunca bloqueo: el papel
-- fijado no cambia — es la vista viva la que divergirá).
create or replace function public.fn_informes_fijados_en(p_fecha date)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('fecha', ig.fecha, 'version', ig.version)
                            order by ig.version), '[]'::jsonb)
    from public.informes_generados ig
   where ig.fecha = p_fecha and ig.tenant_id = public.current_tenant_id()
$$;

-- ---------- D — RPC: quitar una línea de un albarán ----------
create or replace function public.quitar_linea_recepcion(
  p_linea_id uuid,
  p_motivo   text,
  p_canal    public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil   uuid;
  t        uuid;
  linea    record;
  rcp      record;
  ataduras jsonb;
  vigentes int;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: quitar un producto de un albarán exige decir por qué';
  end if;

  select * into linea from public.recepcion_lineas where id = p_linea_id and tenant_id = t;
  if not found then
    raise exception 'linea_no_encontrada: esa línea no existe en este obrador';
  end if;
  if linea.corregida_por is not null then
    raise exception 'linea_corregida: esa línea ya fue corregida; opera sobre la vigente';
  end if;
  if linea.anulada_en is not null then
    raise exception 'linea_ya_quitada: ese producto ya se quitó de este albarán el %',
      (linea.anulada_en at time zone 'Europe/Madrid')::date;
  end if;

  select * into rcp from public.recepciones where id = linea.recepcion_id and tenant_id = t;
  if rcp.estado = 'descartada' then
    raise exception 'recepcion_descartada: este albarán ya está anulado entero';
  end if;

  -- Borrador: aún no hay registro de compliance, así que la línea se borra de
  -- verdad (lo que el trigger de la 001 ya permitía). Pasa por aquí para que
  -- el audit guarde el motivo en vez de un DELETE mudo desde el cliente.
  if rcp.estado = 'borrador' then
    perform set_config('app.motivo', p_motivo, true);
    perform set_config('app.rpc', 'quitar_linea_recepcion', true);
    delete from public.recepcion_lineas where id = linea.id;
    perform set_config('app.rpc', '', true);
    perform set_config('app.motivo', '', true);
    return jsonb_build_object('linea_id', linea.id, 'recepcion_id', rcp.id,
                              'resultado', 'eliminada', 'impacto', '{}'::jsonb);
  end if;

  -- Confirmado: guardarraíl. Nada de lo que cuelgue algo se anula.
  ataduras := public.fn_ataduras_linea(linea.id);
  if public.fn_linea_atada(linea.id) then
    raise exception 'linea_con_rastro: no se puede quitar «%»: su lote ya se abrió o ya se usó en producción (%). Eso es una corrección, no una retirada: corrígela con motivo desde Informes.',
      linea.descripcion_original, ataduras::text;
  end if;

  select count(*) into vigentes
    from public.recepcion_lineas l
   where l.recepcion_id = rcp.id and l.corregida_por is null and l.anulada_en is null;
  if vigentes <= 1 then
    raise exception 'ultima_linea: es el único producto que le queda al albarán; si el albarán entero no vale, anúlalo';
  end if;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'quitar_linea_recepcion', true);
  update public.recepcion_lineas
     set anulada_en = now(), anulada_por = perfil, motivo_anulacion = p_motivo
   where id = linea.id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object(
    'linea_id', linea.id,
    'recepcion_id', rcp.id,
    'resultado', 'anulada',
    'impacto', ataduras || jsonb_build_object(
      'informes_fijados', public.fn_informes_fijados_en(rcp.fecha)));
end $$;

-- ---------- E — RPC: anular el albarán entero ----------
create or replace function public.anular_recepcion(
  p_recepcion_id uuid,
  p_motivo       text,
  p_canal        public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil   uuid;
  t        uuid;
  rcp      record;
  l        record;
  atadas   text[] := '{}';
  lotes    jsonb  := '[]'::jsonb;
  n        int    := 0;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: anular un albarán exige decir por qué';
  end if;

  select * into rcp from public.recepciones where id = p_recepcion_id and tenant_id = t;
  if not found then
    raise exception 'recepcion_no_encontrada: ese albarán no existe en este obrador';
  end if;
  if rcp.estado = 'descartada' then
    raise exception 'recepcion_ya_anulada: este albarán ya estaba anulado';
  end if;
  -- Borrador: es exactamente lo que hace descartar_recepcion desde julio.
  if rcp.estado = 'borrador' then
    return public.descartar_recepcion(p_recepcion_id, p_motivo, p_canal);
  end if;

  -- Guardarraíl, línea a línea: si algo cuelga de cualquiera de ellas, no se
  -- anula nada (ni siquiera las demás) — un albarán se anula entero o no se anula.
  for l in select * from public.recepcion_lineas
            where recepcion_id = rcp.id and corregida_por is null and anulada_en is null
            order by creado_en loop
    if public.fn_linea_atada(l.id) then
      atadas := atadas || l.descripcion_original;
    end if;
    lotes := lotes || (public.fn_ataduras_linea(l.id)->'lotes');
    n := n + 1;
  end loop;
  if array_length(atadas, 1) > 0 then
    raise exception 'albaran_con_rastro: no se puede anular este albarán: % ya se abrió o se usó en producción. Quita o corrige eso primero (una corrección con motivo desde Informes), o anula solo lo que aún no se ha tocado.',
      array_to_string(atadas, ', ');
  end if;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'anular_recepcion', true);
  update public.recepcion_lineas
     set anulada_en = now(), anulada_por = perfil, motivo_anulacion = p_motivo
   where recepcion_id = rcp.id and corregida_por is null and anulada_en is null;
  update public.recepciones
     set estado = 'descartada', descartada_en = now(), motivo_descarte = p_motivo
   where id = rcp.id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object(
    'recepcion_id', rcp.id,
    'estado', 'anulada',
    'lineas_anuladas', n,
    'lotes_inutilizados', lotes,
    'informes_fijados', public.fn_informes_fijados_en(rcp.fecha));
end $$;

-- ---------- F — Nadie le da vida a un lote de una línea anulada ----------
create or replace function public.fn_lote_anulado(p_lote_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.lotes lo
      join public.recepcion_lineas rl on rl.id = lo.recepcion_linea_id
     where lo.id = p_lote_id and rl.anulada_en is not null)
$$;

create or replace function public.abrir_lote(
  p_lote_id uuid,
  p_fecha   date default null,
  p_canal   public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  fecha  date := coalesce(p_fecha, public.fn_hoy_local());
  lote   record;
  anterior record;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);

  select * into lote from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id();
  if not found then
    raise exception 'lote_no_encontrado: ese lote no existe en este obrador';
  end if;
  if lote.corregido_por is not null then
    raise exception 'lote_corregido: este registro fue corregido; opera sobre la versión vigente';
  end if;
  -- 030: el producto se quitó del albarán (o el albarán entero se anuló).
  if public.fn_lote_anulado(lote.id) then
    raise exception 'lote_anulado: el lote % viene de un producto que se quitó del albarán; no se puede abrir', lote.n_lote;
  end if;
  if lote.estado = 'abierto' then
    raise exception 'lote_ya_abierto: el lote % ya está abierto desde el %', lote.n_lote, lote.fecha_apertura;
  end if;
  if lote.estado = 'agotado' then
    raise exception 'lote_ya_agotado: el lote % se agotó el %; reabrirlo es una corrección (corregir_fechas_lote)', lote.n_lote, lote.fecha_agotamiento;
  end if;
  if fecha > public.fn_hoy_local() then
    raise exception 'fecha_futura: no se puede abrir un lote con fecha futura (%)', fecha;
  end if;

  -- Relevo: agotar el abierto actual del ingrediente en la misma transacción.
  select * into anterior from public.lotes
   where tenant_id = public.current_tenant_id()
     and ingrediente_id = lote.ingrediente_id
     and estado = 'abierto' and corregido_por is null;
  perform set_config('app.rpc', 'abrir_lote', true);
  if anterior.id is not null then
    if anterior.fecha_apertura > fecha then
      raise exception 'fecha_incoherente: el lote % que quedaría agotado se abrió el %, posterior a la fecha de apertura pedida (%)',
        anterior.n_lote, anterior.fecha_apertura, fecha;
    end if;
    update public.lotes
       set estado = 'agotado', fecha_agotamiento = fecha
     where id = anterior.id;
  end if;
  update public.lotes
     set estado = 'abierto', fecha_apertura = fecha
   where id = lote.id;
  perform set_config('app.rpc', '', true);

  return jsonb_build_object(
    'abierto', public.fn_lote_json(lote.id) || jsonb_build_object('fecha_apertura', fecha),
    'agotado', case when anterior.id is null then null
                    else public.fn_lote_json(anterior.id) end);
end $$;

create or replace function public.corregir_fechas_lote(
  p_lote_id          uuid,
  p_fecha_apertura   date,
  p_fecha_agotamiento date,
  p_motivo           text,
  p_canal            public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  lote   record;
  nuevo_estado public.estado_lote;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: una corrección de fechas necesita motivo';
  end if;

  select * into lote from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id();
  if not found then
    raise exception 'lote_no_encontrado: ese lote no existe en este obrador';
  end if;
  if lote.corregido_por is not null then
    raise exception 'lote_corregido: este registro fue corregido; opera sobre la versión vigente';
  end if;
  -- 030: darle fecha de apertura a un lote anulado lo devolvería al motor.
  if p_fecha_apertura is not null and public.fn_lote_anulado(lote.id) then
    raise exception 'lote_anulado: el lote % viene de un producto que se quitó del albarán; no se le pueden poner fechas de uso', lote.n_lote;
  end if;
  if p_fecha_apertura is null and p_fecha_agotamiento is not null then
    raise exception 'fechas_incoherentes: no puede haber agotamiento sin apertura';
  end if;
  if p_fecha_agotamiento is not null and p_fecha_agotamiento < p_fecha_apertura then
    raise exception 'fechas_incoherentes: agotamiento (%) anterior a la apertura (%)',
      p_fecha_agotamiento, p_fecha_apertura;
  end if;

  nuevo_estado := case
    when p_fecha_apertura is null then 'cerrado'
    when p_fecha_agotamiento is null then 'abierto'
    else 'agotado' end;

  if nuevo_estado = 'abierto' and exists (
      select 1 from public.lotes l
      where l.tenant_id = lote.tenant_id and l.ingrediente_id = lote.ingrediente_id
        and l.estado = 'abierto' and l.corregido_por is null and l.id <> lote.id) then
    raise exception 'otro_lote_abierto: ya hay otro lote abierto de este ingrediente; agótalo o corrígelo primero';
  end if;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'corregir_registro', true);
  update public.lotes
     set estado = nuevo_estado,
         fecha_apertura = p_fecha_apertura,
         fecha_agotamiento = p_fecha_agotamiento
   where id = lote.id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return public.fn_lote_json(lote.id);
end $$;

-- T29: una línea ya quitada no se corrige (no hay nada que corregir).
create or replace function public.corregir_linea_recepcion(
  p_linea_id       uuid,
  p_motivo         text,
  p_ingrediente_id uuid default null,
  p_n_lote         text default null,
  p_caducidad      date default null,
  p_cantidad       numeric default null,
  p_unidad         text default null,
  p_canal          public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  vieja record;
  est public.estado_recepcion;
  lote_viejo record;
  linea_nueva uuid;
  lote_nuevo uuid;
  impacto jsonb;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: corregir una línea confirmada exige motivo';
  end if;

  select * into vieja from public.recepcion_lineas
   where id = p_linea_id and tenant_id = t;
  if not found then
    raise exception 'linea_no_encontrada: esa línea no existe en este obrador';
  end if;
  if vieja.corregida_por is not null then
    raise exception 'linea_corregida: esa línea ya fue corregida; opera sobre la vigente';
  end if;
  if vieja.anulada_en is not null then
    raise exception 'linea_quitada: ese producto se quitó del albarán; no hay nada que corregir';
  end if;
  select estado into est from public.recepciones where id = vieja.recepcion_id;
  if est <> 'confirmada' then
    raise exception 'recepcion_no_confirmada: las líneas en borrador se editan directamente';
  end if;
  if p_ingrediente_id is not null and not exists (
      select 1 from public.ingredientes where id = p_ingrediente_id and tenant_id = t) then
    raise exception 'ingrediente_no_encontrado: ese ingrediente no existe en este obrador';
  end if;

  select * into lote_viejo from public.lotes
   where recepcion_linea_id = vieja.id and corregido_por is null;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'corregir_recepcion_confirmada', true);

  -- 1) Línea nueva enlazada; la vieja queda marcada.
  insert into public.recepcion_lineas
    (tenant_id, recepcion_id, descripcion_original, ingrediente_id, n_lote,
     caducidad, cantidad, unidad, foto_etiqueta_path, confianza, extraido,
     corrige_a, motivo_correccion)
  values
    (t, vieja.recepcion_id, vieja.descripcion_original,
     coalesce(p_ingrediente_id, vieja.ingrediente_id),
     coalesce(p_n_lote, vieja.n_lote),
     coalesce(p_caducidad, vieja.caducidad),
     coalesce(p_cantidad, vieja.cantidad),
     coalesce(p_unidad, vieja.unidad),
     vieja.foto_etiqueta_path, vieja.confianza, vieja.extraido,
     vieja.id, p_motivo)
  returning id into linea_nueva;
  update public.recepcion_lineas
     set corregida_por = linea_nueva, motivo_correccion = p_motivo
   where id = vieja.id;

  -- 2) Lote nuevo enlazado al erróneo, heredando el ciclo de vida.
  if lote_viejo.id is not null then
    insert into public.lotes
      (tenant_id, ingrediente_id, recepcion_linea_id, n_lote, caducidad,
       estado, corrige_a, motivo_correccion)
    values
      (t, coalesce(p_ingrediente_id, lote_viejo.ingrediente_id), linea_nueva,
       coalesce(p_n_lote, lote_viejo.n_lote),
       coalesce(p_caducidad, lote_viejo.caducidad),
       'cerrado', lote_viejo.id, p_motivo)
    returning id into lote_nuevo;
    update public.lotes
       set corregido_por = lote_nuevo, motivo_correccion = p_motivo
     where id = lote_viejo.id;
    if lote_viejo.fecha_apertura is not null then
      update public.lotes
         set estado = lote_viejo.estado,
             fecha_apertura = lote_viejo.fecha_apertura,
             fecha_agotamiento = lote_viejo.fecha_agotamiento
       where id = lote_nuevo;
    end if;
  end if;

  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  impacto := jsonb_build_object(
    'elaboraciones_afectadas', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'elaboracion_id', e.id, 'receta', rc.nombre, 'fecha', e.fecha,
          'lote_interno', e.lote_interno)), '[]'::jsonb)
        from public.elaboracion_lotes el
        join public.elaboraciones e on e.id = el.elaboracion_id and e.corregida_por is null
        join public.recetas rc on rc.id = e.receta_id
       where el.lote_id = lote_viejo.id),
    'producciones_afectadas', case when lote_nuevo is null then '[]'::jsonb
      else public.fn_producciones_que_consumen(lote_nuevo) end,
    'informes_fijados_afectados', (
      select coalesce(jsonb_agg(distinct jsonb_build_object(
          'fecha', ig.fecha, 'version', ig.version)), '[]'::jsonb)
        from public.informes_generados ig
       where lote_viejo.id is not null
         and lote_viejo.fecha_apertura is not null
         and ig.fecha >= lote_viejo.fecha_apertura
         and ig.fecha <= coalesce(lote_viejo.fecha_agotamiento,
                                  (now() at time zone 'Europe/Madrid')::date)));

  return jsonb_build_object(
    'linea_original', vieja.id, 'linea_nueva', linea_nueva,
    'lote_original', lote_viejo.id, 'lote_nuevo', lote_nuevo,
    'impacto', impacto);
end $$;

-- ---------- G — El motor nunca ve un lote anulado ----------
-- Defensa en profundidad: por construcción un lote anulado nunca tuvo
-- fecha_apertura (la anulación lo exige), así que esta cláusula no cambia el
-- resultado de ningún día existente — pero si alguna vía futura le pusiera
-- fecha, el informe seguiría sin contarlo.
create or replace function public.lote_vigente(p_ingrediente_id uuid, p_fecha date)
returns jsonb language sql stable set search_path = '' as $$
  with vigentes as (
    select l.id
    from public.lotes l
    join public.recepcion_lineas rl on rl.id = l.recepcion_linea_id
    where l.ingrediente_id = p_ingrediente_id
      and l.corregido_por is null
      and rl.anulada_en is null
      and l.fecha_apertura is not null
      and l.fecha_apertura <= p_fecha
      and (l.fecha_agotamiento is null or l.fecha_agotamiento >= p_fecha)
    order by l.fecha_apertura, l.id
  )
  select case (select count(*) from vigentes)
    when 0 then jsonb_build_object('resultado', 'sin_lote')
    when 1 then jsonb_build_object('resultado', 'lote',
                  'lote', public.fn_lote_json((select id from vigentes)))
    else jsonb_build_object('resultado', 'ambiguo',
           'candidatos', (select jsonb_agg(public.fn_lote_json(id)) from vigentes))
  end
$$;

-- ---------- H — El informe no enseña lo que se quitó ----------
-- Idéntica a la de la 013 salvo `and rl.anulada_en is null` en las líneas de
-- recepción. El albarán anulado entero ya desaparecía solo: `estado <>
-- 'descartada'` es el filtro que lleva ahí desde la 007.
create or replace function public.fn_informe_payload(p_fecha date)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'fecha', p_fecha,
    'producciones', (
      select coalesce(jsonb_agg(public.trazabilidad_produccion(p.id) order by p.lote_interno), '[]'::jsonb)
        from public.producciones p
       where p.fecha = p_fecha and p.corregida_por is null
         and p.tenant_id = public.current_tenant_id()),
    'producciones_sin_registrar', (
      select coalesce(jsonb_agg(lp.linea || jsonb_build_object('motivo', 'produccion_sin_registrar')), '[]'::jsonb)
        from public.cierres_dia c,
             lateral (select value as linea from jsonb_array_elements(coalesce(c.lineas_pendientes, '[]'::jsonb))) lp
       where c.fecha = p_fecha and c.estado = 'confirmado'
         and c.tenant_id = public.current_tenant_id()),
    'recepciones', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'recepcion_id', r.id, 'estado', r.estado,
          'proveedor', (select pv.nombre from public.proveedores pv where pv.id = r.proveedor_id),
          'check_etiquetado_sg', r.check_etiquetado_sg,
          'etiquetado_incidencia', r.etiquetado_incidencia,
          'temperatura_estado', r.temperatura_estado,
          'temperatura_rango', r.temperatura_rango,
          'lineas', (select coalesce(jsonb_agg(jsonb_build_object(
                       'descripcion', rl.descripcion_original,
                       'ingrediente', (select i.nombre from public.ingredientes i where i.id = rl.ingrediente_id),
                       'n_lote', rl.n_lote, 'caducidad', rl.caducidad,
                       'lote', (select public.fn_lote_json(l.id) from public.lotes l
                                 where l.recepcion_linea_id = rl.id and l.corregido_por is null))), '[]'::jsonb)
                       from public.recepcion_lineas rl
                      where rl.recepcion_id = r.id and rl.corregida_por is null
                        and rl.anulada_en is null))
          order by r.creado_en), '[]'::jsonb)
        from public.recepciones r
       where r.fecha = p_fecha and r.estado <> 'descartada'
         and r.tenant_id = public.current_tenant_id()),
    'aperturas_lote', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'momento_registro', a.creado_en,
          'accion', case when (a.datos_despues->>'estado') = 'abierto' then 'abierto' else 'agotado' end,
          'lote', public.fn_lote_json((a.datos_despues->>'id')::uuid),
          'autor', (select pf.nombre from public.perfiles pf where pf.id = a.autor_perfil_id),
          'canal', a.canal)
          order by a.creado_en), '[]'::jsonb)
        from public.audit_log a
       where a.tabla = 'lotes' and a.rpc in ('abrir_lote','agotar_lote')
         and a.tenant_id = public.current_tenant_id()
         and ((a.datos_despues->>'fecha_apertura')::date = p_fecha and (a.datos_despues->>'estado') = 'abierto'
              or (a.datos_despues->>'fecha_agotamiento')::date = p_fecha and (a.datos_despues->>'estado') = 'agotado')),
    'contraste_pedidos', (
      select c.contraste_pedidos from public.cierres_dia c
       where c.fecha = p_fecha and c.estado = 'confirmado'
         and c.tenant_id = public.current_tenant_id()),
    'resumen_huecos', jsonb_build_object(
      'motor', (
        select coalesce(jsonb_agg(h), '[]'::jsonb)
          from public.producciones p,
               lateral jsonb_array_elements(coalesce(public.trazabilidad_produccion(p.id)->'huecos', '[]'::jsonb)) h
         where p.fecha = p_fecha and p.corregida_por is null
           and p.tenant_id = public.current_tenant_id()),
      'produccion_sin_registrar', (
        select count(*) from public.cierres_dia c,
               lateral jsonb_array_elements(coalesce(c.lineas_pendientes, '[]'::jsonb))
         where c.fecha = p_fecha and c.estado = 'confirmado'
           and c.tenant_id = public.current_tenant_id()),
      'captura', jsonb_build_object(
        'temperaturas_pendientes', (select count(*) from public.recepciones r
          where r.fecha = p_fecha and r.estado = 'confirmada' and r.temperatura_estado = 'pendiente'
            and r.tenant_id = public.current_tenant_id()),
        'recepciones_borrador', (select count(*) from public.recepciones r
          where r.fecha = p_fecha and r.estado = 'borrador'
            and r.tenant_id = public.current_tenant_id()),
        'cierre_confirmado', exists (select 1 from public.cierres_dia c
          where c.fecha = p_fecha and c.estado = 'confirmado'
            and c.tenant_id = public.current_tenant_id()))))
$$;

-- ---------- Grants ----------
revoke execute on function
  public.quitar_linea_recepcion(uuid, text, public.canal_captura),
  public.anular_recepcion(uuid, text, public.canal_captura),
  public.fn_ataduras_linea(uuid), public.fn_linea_atada(uuid),
  public.fn_informes_fijados_en(date), public.fn_lote_anulado(uuid)
from public, anon;
grant execute on function
  public.quitar_linea_recepcion(uuid, text, public.canal_captura),
  public.anular_recepcion(uuid, text, public.canal_captura),
  public.fn_ataduras_linea(uuid), public.fn_linea_atada(uuid),
  public.fn_informes_fijados_en(date), public.fn_lote_anulado(uuid)
to authenticated, service_role;

comment on function public.quitar_linea_recepcion(uuid, text, public.canal_captura) is
  '030: quita un producto de un albarán — DELETE en borrador, marcado de anulación si ya estaba confirmado. '
  'Falla si el lote de esa línea se abrió o se usó: eso es una corrección (T29).';
comment on function public.anular_recepcion(uuid, text, public.canal_captura) is
  '030: anula un albarán entero con motivo (borrador → descarte; confirmado → líneas anuladas + estado descartada). '
  'Nada se borra y nada se anula si cuelga algo de ello.';

-- ============================================================
-- 041 — Validaciones de fechas de lote: fecha futura, apertura anterior al
-- albarán y solape de lotes del mismo ingrediente.
--
-- Plan acordado (23-oct-2026, Javi → Rosi, a petición de Elena):
--   1. 041 (esta): las tres RPC que fijan fechas de uso de un lote dejan de
--      aceptar lo imposible.
--   2. Elena corrige a mano, con motivo, los dos solapes que ya existen.
--   3. 042: restricción de exclusión anti-solapes (EXCLUDE USING gist). NO está
--      aquí: con los dos solapes vivos no se puede crear.
--   4. 043: índice de nombre normalizado. NO está aquí.
--
-- QUÉ HACE
--   * `create extension btree_gist` (esquema `extensions`, como pgcrypto/
--     unaccent/pg_trgm). No se usa todavía: la necesita la 042 y se instala
--     aquí, aparte, para que la 042 sea solo un `alter table`. Verificado
--     contra producción (solo lectura, 23-oct-2026): `pg_available_extensions`
--     la lista y no está instalada.
--   * `fn_validar_fechas_lote` (interna): las tres comprobaciones en UN sitio.
--   * `abrir_lote`, `corregir_fechas_lote` y `corregir_linea_recepcion` la
--     llaman. El cuerpo de cada una es el vigente (036 / 038) más ese bloque.
--   * `fn_dia_local(instante)` (I2): el día de Madrid de un instante, pura y
--     probada en las fronteras de medianoche y de los dos cambios de hora;
--     `fn_hoy_local()` pasa a ser `fn_dia_local(now())`.
--   * `corregir_cabecera_recepcion` (B1): la fecha del albarán se valida con
--     las mismas reglas vistas desde el albarán (ni futura, ni posterior a la
--     apertura de un lote vigente suyo). Antes se podía mover un albarán a
--     después de abrir sus lotes, o a mañana, esquivando las otras tres RPC.

-- DESPUÉS DE LA REVISIÓN DE ROSI (23-oct-2026)
--   B1  fecha del albarán validada (arriba).
--   I1  un lote abierto y agotado el MISMO DÍA tiene intervalo vacío
--       (`daterange(d, d, '[)')`) y `&&` nunca lo ve. Se trata como solape si
--       otro lote lo cubre POR DENTRO (empieza antes y acaba después), en los
--       dos sentidos. Pegado al borde (el día en que otro empieza o acaba)
--       sigue siendo válido, igual que el relevo. ⚠ PARA LA 042: una restricción
--       `EXCLUDE USING gist (… daterange(apertura, agotamiento, '[)') WITH &&)`
--       tampoco ve esos lotes de un solo día (rango vacío no choca con nada).
--       La 042 tiene que cubrirlos aparte (p. ej. trigger o rango con
--       agotamiento + 1 día para los de un día) o seguirá habiendo un hueco.
--   I2  `fn_dia_local` + tests (arriba).
--   I3  vuelta atrás: `supabase/rollbacks/20261023130000_..._rollback.sql`,
--       con los cuerpos tal cual estaban (`pg_functiondef` de una base sin la
--       041), y `supabase/tests/rollback_041.sql` que lo ejecuta en CI.
--   Menores: el validador pasa de SECURITY DEFINER a INVOKER (no necesita
--       privilegios: lo llaman RPC definer; probado con rol `authenticated`);
--       mensajes sin «al hoy» y con fechas en DD-MM-YYYY; anulados probados en
--       corregir_fechas_lote; COMMENT de corregir_linea_recepcion actualizado.
--
-- LAS TRES REGLAS (códigos de error nuevos o ya existentes)
--   fecha_futura                 apertura o agotamiento > hoy (Europe/Madrid,
--                                 `fn_hoy_local()`). BLOQUEA, no avisa.
--                                 `abrir_lote` ya tenía el código; ahora lo
--                                 comparten las tres.
--   apertura_anterior_albaran    apertura < fecha del albarán del que viene el
--                                 lote: no se puede usar antes de recibirlo.
--                                 Los lotes sin albarán (elaboraciones) no se
--                                 comprueban.
--   lote_solapado                otro lote del mismo ingrediente estaría en uso
--                                 a la vez. Intervalo = [apertura, agotamiento),
--                                 semiabierto: un lote nuevo PUEDE empezar el
--                                 mismo día en que se agota el anterior. Un
--                                 lote abierto no tiene fin ([apertura, ∞)).
--                                 No cuentan: lotes `corregido_por` (versiones
--                                 viejas), anulados (`fn_lote_anulado`) ni
--                                 cerrados (sin apertura). El mensaje nombra el
--                                 lote rival y sus fechas, en ISO (la web las
--                                 pinta DD-MM-YYYY).
--
-- LO QUE NO ROMPE (medido contra producción, solo lectura, 23-oct-2026)
--   Hay exactamente DOS solapes en datos (lotes 07/2027 ↔ S1O107218 y L041638 ↔
--   L041245) y ninguna fecha futura ni apertura anterior al albarán entre los
--   247 lotes vigentes. Esta migración no toca datos ni añade restricciones: se
--   aplica sin problema con los dos solapes dentro. Las validaciones solo miran
--   el lote QUE SE ESTÁ CAMBIANDO, así que:
--     · corregir uno de los dos lotes solapados exige que su fecha nueva deje
--       de pisar al otro — que es justo la limpieza que viene después;
--     · `corregir_linea_recepcion` solo valida cuando la corrección CAMBIA DE
--       INGREDIENTE (el lote se muda a otra línea de tiempo y hereda su
--       intervalo). Una corrección que no lo cambia no mueve el lote, y
--       bloquearla por un solape previo impediría arreglar un typo en el nº de
--       lote de uno de esos dos.
--
-- LO QUE NO CIERRA (dicho, no olvidado)
--   Es una comprobación en la RPC, no una restricción: dos transacciones
--   concurrentes que lleguen a la vez pueden pasar las dos antes de que la otra
--   comitee. Eso lo cierra la 042 (exclusión a nivel de tabla). El invariante
--   «un solo abierto por ingrediente» (P1) sí lo tiene ya a nivel de índice.
--
-- Puramente ADITIVA: una extensión, dos funciones nuevas y cinco
-- `create or replace` (las tres RPC, la cabecera y fn_hoy_local). Sin tablas, columnas ni índices: no hay lock de
-- construcción de índice ni hace falta ventana. Las firmas no cambian, así que
-- los grants se conservan (se repiten abajo para que sea reproducible).
-- ============================================================

create extension if not exists btree_gist with schema extensions;

-- ---------- día local (I2): UNA función pura, probada en las fronteras ----------
-- `fn_hoy_local()` era `(now() at time zone 'Europe/Madrid')::date` escrito a
-- mano; ahora delega en `fn_dia_local(instante)`, que recibe el instante y por
-- eso se puede probar a 21:59/22:00 UTC (verano) y 22:59/23:00 UTC (invierno)
-- sin esperar a medianoche. Una regresión a `current_date` (que depende de la
-- zona de la SESIÓN, no de la de Madrid) rompe `validaciones_fechas_lote.sql`.
create or replace function public.fn_dia_local(p_instante timestamptz)
returns date language sql immutable set search_path = '' as $$
  select (p_instante at time zone 'Europe/Madrid')::date
$$;
revoke execute on function public.fn_dia_local(timestamptz) from public, anon;
grant execute on function public.fn_dia_local(timestamptz) to authenticated, service_role;
comment on function public.fn_dia_local(timestamptz) is
  '041: día natural de Europe/Madrid de un instante. Pura (immutable); fn_hoy_local() = fn_dia_local(now()).';

create or replace function public.fn_hoy_local()
returns date language sql stable set search_path = '' as $$
  select public.fn_dia_local(now())
$$;

-- ---------- validador común (interno: solo lo llaman las RPC) ----------
-- SECURITY INVOKER a propósito (revisión de Rosi): no necesita privilegios
-- propios. Lo llaman `abrir_lote`, `corregir_fechas_lote` y
-- `corregir_linea_recepcion`, que son SECURITY DEFINER, así que dentro de ellas
-- se ejecuta con los derechos de su dueño (como antes) y el EXECUTE de
-- `service_role` solo cierra la puerta a quien lo llame DIRECTAMENTE desde
-- PostgREST. Probado: ver `(041-9x)` en validaciones_fechas_lote.sql.
create or replace function public.fn_validar_fechas_lote(
  p_lote_id            uuid,           -- el lote que cambia (se excluye de la comparación)
  p_ingrediente_id     uuid,           -- ingrediente con el que va a quedar
  p_apertura           date,
  p_agotamiento        date,           -- null = sigue abierto
  p_recepcion_linea_id uuid,           -- la línea de la que cuelga (null: elaboración)
  p_ignorar_lote_id    uuid default null) -- el relevo, que acaba el día de la apertura
returns void language plpgsql stable set search_path = '' as $$
declare
  hoy date := public.fn_hoy_local();
  f_albaran date;
  rival record;
  tramo_rival text;
  tramo_pedido text;
begin
  if p_apertura is null then
    return;   -- un lote cerrado no ocupa ningún intervalo
  end if;

  if p_apertura > hoy then
    raise exception 'fecha_futura: no se puede abrir un lote con fecha futura (%)',
      to_char(p_apertura, 'DD-MM-YYYY');
  end if;
  if p_agotamiento is not null and p_agotamiento > hoy then
    raise exception 'fecha_futura: no se puede agotar un lote con fecha futura (%)',
      to_char(p_agotamiento, 'DD-MM-YYYY');
  end if;

  if p_recepcion_linea_id is not null then
    select r.fecha into f_albaran
      from public.recepcion_lineas rl
      join public.recepciones r on r.id = rl.recepcion_id
     where rl.id = p_recepcion_linea_id
       and r.tenant_id = public.current_tenant_id();
    if f_albaran is not null and p_apertura < f_albaran then
      raise exception 'apertura_anterior_albaran: el lote no puede abrirse el % porque el albarán es del % (no se puede usar antes de recibirlo)',
        to_char(p_apertura, 'DD-MM-YYYY'), to_char(f_albaran, 'DD-MM-YYYY');
    end if;
  end if;

  -- Hay solape si:
  --   (a) los intervalos [apertura, agotamiento) se pisan; o
  --   (b) I1 — un lote que se abre y se agota EL MISMO DÍA tiene el intervalo
  --       vacío (`daterange(d, d, '[)')`) y `&&` nunca lo ve. Pero ese día se
  --       usó: si otro lote lo cubre POR DENTRO (empieza antes y acaba después)
  --       son dos envases en uso a la vez. Vale en los dos sentidos: el lote
  --       pedido vacío dentro de otro, y otro lote vacío dentro del pedido.
  --       «Por dentro» es estricto: un lote de un solo día pegado al borde de
  --       otro (el relevo) sigue siendo válido, igual que en (a).
  select l.n_lote, l.fecha_apertura, l.fecha_agotamiento into rival
    from public.lotes l
   where l.tenant_id = public.current_tenant_id()
     and l.ingrediente_id = p_ingrediente_id
     and l.id <> p_lote_id
     and l.id is distinct from p_ignorar_lote_id
     and l.corregido_por is null
     and l.fecha_apertura is not null
     and not public.fn_lote_anulado(l.id)
     and (
       daterange(l.fecha_apertura, coalesce(l.fecha_agotamiento, 'infinity'::date), '[)')
         && daterange(p_apertura, coalesce(p_agotamiento, 'infinity'::date), '[)')
       or (p_agotamiento = p_apertura
           and l.fecha_apertura < p_apertura
           and coalesce(l.fecha_agotamiento, 'infinity'::date) > p_apertura)
       or (l.fecha_agotamiento = l.fecha_apertura
           and p_apertura < l.fecha_apertura
           and coalesce(p_agotamiento, 'infinity'::date) > l.fecha_apertura)
     )
   order by l.fecha_apertura, l.id
   limit 1;
  if found then
    -- Dos abiertos a la vez no es «un solape» para quien lo lee: es el
    -- invariante de siempre (un solo abierto por ingrediente), y el código
    -- `otro_lote_abierto` es el que la web y la suite de la 036 ya conocen.
    -- Pasa cuando otra sesión dejó abierto otro lote entre la lectura del
    -- relevo y esta comprobación.
    if rival.fecha_agotamiento is null and p_agotamiento is null then
      raise exception 'otro_lote_abierto: de este ingrediente ya está abierto el lote % (desde el %); agótalo o corrígelo primero y vuelve a intentarlo',
        coalesce(rival.n_lote, '?'), to_char(rival.fecha_apertura, 'DD-MM-YYYY');
    end if;
    -- Fechas en DD-MM-YYYY y sin «al hoy»: lo que lee Elena es una frase.
    tramo_rival := case
      when rival.fecha_agotamiento is null then
        'desde el ' || to_char(rival.fecha_apertura, 'DD-MM-YYYY') || ' y sigue abierto'
      when rival.fecha_agotamiento = rival.fecha_apertura then
        'el ' || to_char(rival.fecha_apertura, 'DD-MM-YYYY')
      else 'del ' || to_char(rival.fecha_apertura, 'DD-MM-YYYY')
           || ' al ' || to_char(rival.fecha_agotamiento, 'DD-MM-YYYY') end;
    tramo_pedido := case
      when p_agotamiento is null then
        'desde el ' || to_char(p_apertura, 'DD-MM-YYYY') || ' y sigue abierto'
      when p_agotamiento = p_apertura then
        'el ' || to_char(p_apertura, 'DD-MM-YYYY')
      else 'del ' || to_char(p_apertura, 'DD-MM-YYYY')
           || ' al ' || to_char(p_agotamiento, 'DD-MM-YYYY') end;
    raise exception 'lote_solapado: de este ingrediente el lote % estuvo en uso %; las fechas que has puesto (%) coinciden con las suyas',
      coalesce(rival.n_lote, '?'), tramo_rival, tramo_pedido;
  end if;
end $$;

revoke execute on function public.fn_validar_fechas_lote(uuid, uuid, date, date, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.fn_validar_fechas_lote(uuid, uuid, date, date, uuid, uuid)
  to service_role;

comment on function public.fn_validar_fechas_lote(uuid, uuid, date, date, uuid, uuid) is
  '041: fecha futura, apertura anterior al albarán y solape de intervalos [apertura, agotamiento) del mismo ingrediente (incluido el lote de un solo día dentro de otro). Interna e INVOKER: EXECUTE solo para service_role; la llaman abrir_lote, corregir_fechas_lote y corregir_linea_recepcion (SECURITY DEFINER).';

-- ---------- abrir_lote ----------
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
  linea_id uuid;
  restriccion text;
  n_rival text;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);

  -- (0) navegación, sin lock.
  select recepcion_linea_id into linea_id from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id();
  if not found then
    raise exception 'lote_no_encontrado: ese lote no existe en este obrador';
  end if;
  -- (2) la línea de la que cuelga (los lotes de elaboración no tienen).
  if linea_id is not null then
    perform 1 from public.recepcion_lineas where id = linea_id for share;
  end if;

  -- (3) el lote.
  select * into lote from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id()
     for update;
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
    raise exception 'fecha_futura: no se puede abrir un lote con fecha futura (%)',
      to_char(fecha, 'DD-MM-YYYY');
  end if;

  -- Relevo: agotar el abierto actual del ingrediente en la misma transacción.
  -- Segundo lote de la misma función, y el único sitio del repo donde se
  -- bloquean dos lotes sin `order by id`. No puede haber ciclo: para que una
  -- transacción tomara L1→L2 y otra L2→L1, L1 y L2 tendrían que estar los dos
  -- abiertos a la vez, y abrir un lote ya abierto se rechaza arriba con
  -- `lote_ya_abierto` antes de llegar aquí.
  -- ⚠ Este lock es snapshot-based: si otra transacción deja abierto otro lote
  -- del mismo ingrediente y comitea en medio, esta no lo relevará. Eso ya NO
  -- sale como `unique_violation` crudo — lo recoge el handler de abajo (036)—,
  -- pero sigue siendo un rechazo, no un arreglo: la apertura hay que repetirla.
  select * into anterior from public.lotes
   where tenant_id = public.current_tenant_id()
     and ingrediente_id = lote.ingrediente_id
     and estado = 'abierto' and corregido_por is null
   order by id
     for update;
  perform set_config('app.rpc', 'abrir_lote', true);
  if anterior.id is not null and anterior.fecha_apertura > fecha then
    raise exception 'fecha_incoherente: el lote % que quedaría agotado se abrió el %, posterior a la fecha de apertura pedida (%)',
      anterior.n_lote, anterior.fecha_apertura, fecha;
  end if;

  -- 041 — fecha futura, apertura anterior al albarán y solape con otro lote
  -- del mismo ingrediente. El relevo (`anterior`) se ignora: va a terminar el
  -- día `fecha`, y un lote nuevo puede empezar el mismo día en que acaba el
  -- anterior (los intervalos son [apertura, agotamiento)).
  perform public.fn_validar_fechas_lote(
    lote.id, lote.ingrediente_id, fecha, null, lote.recepcion_linea_id, anterior.id);

  if anterior.id is not null then
    update public.lotes
       set estado = 'agotado', fecha_agotamiento = fecha
     where id = anterior.id;
  end if;

  -- 036 — el UPDATE que puede chocar, con su choque traducido.
  -- El `begin … exception` abre una subtransacción: al abortarla, la consulta
  -- de abajo corre con un SNAPSHOT NUEVO (read committed), así que SÍ ve el
  -- lote rival que acaba de comitear la otra sesión y puede nombrarlo. Sin el
  -- bloque, el mensaje tendría que hablar de un lote que no se puede leer.
  begin
    update public.lotes
       set estado = 'abierto', fecha_apertura = fecha
     where id = lote.id;
  exception when unique_violation then
    get stacked diagnostics restriccion = constraint_name;
    -- Solo el índice del invariante P1. Cualquier otra unicidad se re-lanza:
    -- tragarse un `unique_violation` a ciegas disfrazaría un bug futuro.
    if restriccion is distinct from 'lotes_un_abierto_por_ingrediente' then
      raise;
    end if;
    select l.n_lote into n_rival from public.lotes l
     where l.tenant_id = lote.tenant_id
       and l.ingrediente_id = lote.ingrediente_id
       and l.estado = 'abierto' and l.corregido_por is null
     order by l.id limit 1;
    raise exception 'otro_lote_abierto: mientras guardabas quedó abierto otro lote de este ingrediente (%); vuelve a intentarlo y se agotará el que toque',
      coalesce(n_rival, '?');
  end;
  perform set_config('app.rpc', '', true);

  return jsonb_build_object(
    'abierto', public.fn_lote_json(lote.id) || jsonb_build_object('fecha_apertura', fecha),
    'agotado', case when anterior.id is null then null
                    else public.fn_lote_json(anterior.id) end);
end $$;

-- ---------- corregir_fechas_lote ----------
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
  linea_id uuid;
  nuevo_estado public.estado_lote;
  restriccion text;
  n_rival text;
  -- 038 — lo que hace falta para el aviso a Javi
  cambios jsonb := '[]'::jsonb;
  nombre_ing text;
begin
  -- El canal, ANTES de tocar nada (034/038).
  -- ⚠ Esto NO estaba, y era el agujero que la 034 cerró solo para la línea: la
  -- segunda revisión de Rosi sobre este PR lo señaló y se midió contra la base
  -- de producción antes de escribir el arreglo —no se dio por supuesto—:
  --   select has_function_privilege('authenticated', oid, 'EXECUTE') …
  --     corregir_cabecera_recepcion → true
  --     corregir_fechas_lote        → true
  --     corregir_linea_recepcion    → true
  -- O sea que las tres son endpoints `/rpc/` de PostgREST para cualquiera con
  -- sesión. `corregir_linea_recepcion` tenía el veto; estas dos aceptaban el
  -- `p_canal` que les llegara, así que Elena —desde la consola del navegador—
  -- podía registrar una corrección como `'bot'` o `'sistema'` y dejarla en
  -- `audit_log` SIN CARA HUMANA: indistinguible de una del bot de Telegram, con
  -- `api_key_id` a NULL como única pista. Y desde la 038 también mandaría el
  -- aviso a Javi con ese canal falso.
  -- Lista BLANCA, igual que en la línea: desde el navegador, solo 'web'. Medido
  -- que no rompe a nadie legítimo: `grep p_canal apps/web/src` → todos 'web', y
  -- `grep` de estas dos RPC en `supabase/functions`, `scripts` y `packages` → 0
  -- llamadas (y una Edge Function llama con `service_role`, cuyo `fn_rol_jwt()`
  -- no es 'authenticated', así que tampoco le afectaría).
  -- ⚠⚠ Y esto cierra 3 de las 6 RPC con este agujero, NO la clase entera: ver
  -- «EL VETO DE CANAL CIERRA 3 DE 6» en la cabecera de esta migración.
  if p_canal <> 'web' and public.fn_rol_jwt() = 'authenticated' then
    raise exception 'canal_no_permitido: una corrección hecha por una persona desde la web no puede registrarse con otro canal (%)', p_canal;
  end if;

  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: una corrección de fechas necesita motivo';
  end if;

  select recepcion_linea_id into linea_id from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id();
  if not found then
    raise exception 'lote_no_encontrado: ese lote no existe en este obrador';
  end if;
  if linea_id is not null then
    perform 1 from public.recepcion_lineas where id = linea_id for share;
  end if;

  select * into lote from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id()
     for update;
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

  -- Comprobación previa: el caso SIN carrera, con su consejo propio («ve a
  -- agotarlo»). La de abajo es la misma condición ganada por otra transacción.
  if nuevo_estado = 'abierto' and exists (
      select 1 from public.lotes l
      where l.tenant_id = lote.tenant_id and l.ingrediente_id = lote.ingrediente_id
        and l.estado = 'abierto' and l.corregido_por is null and l.id <> lote.id) then
    raise exception 'otro_lote_abierto: ya hay otro lote abierto de este ingrediente; agótalo o corrígelo primero';
  end if;

  -- 041 — fecha futura, apertura anterior al albarán y solape con otro lote del
  -- mismo ingrediente. Solo si el lote queda con fecha de apertura: dejarlo
  -- «cerrado» (apertura null) no ocupa ningún intervalo.
  if p_fecha_apertura is not null then
    perform public.fn_validar_fechas_lote(
      lote.id, lote.ingrediente_id, p_fecha_apertura, p_fecha_agotamiento,
      lote.recepcion_linea_id, null);
  end if;

  -- 038 — el antes/después.
  if p_fecha_apertura is distinct from lote.fecha_apertura then
    cambios := cambios || jsonb_build_object('campo', 'Fecha de apertura',
                 'antes', to_char(lote.fecha_apertura, 'DD-MM-YYYY'),
                 'despues', to_char(p_fecha_apertura, 'DD-MM-YYYY'));
  end if;
  if p_fecha_agotamiento is distinct from lote.fecha_agotamiento then
    cambios := cambios || jsonb_build_object('campo', 'Fecha de agotamiento',
                 'antes', to_char(lote.fecha_agotamiento, 'DD-MM-YYYY'),
                 'despues', to_char(p_fecha_agotamiento, 'DD-MM-YYYY'));
  end if;
  if nuevo_estado is distinct from lote.estado then
    cambios := cambios || jsonb_build_object('campo', 'Estado del lote',
                 'antes', lote.estado::text, 'despues', nuevo_estado::text);
  end if;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'corregir_registro', true);
  begin
    update public.lotes
       set estado = nuevo_estado,
           fecha_apertura = p_fecha_apertura,
           fecha_agotamiento = p_fecha_agotamiento
     where id = lote.id;
  exception when unique_violation then
    get stacked diagnostics restriccion = constraint_name;
    if restriccion is distinct from 'lotes_un_abierto_por_ingrediente' then
      raise;
    end if;
    select l.n_lote into n_rival from public.lotes l
     where l.tenant_id = lote.tenant_id
       and l.ingrediente_id = lote.ingrediente_id
       and l.estado = 'abierto' and l.corregido_por is null and l.id <> lote.id
     order by l.id limit 1;
    raise exception 'otro_lote_abierto: mientras guardabas quedó abierto otro lote de este ingrediente (%); vuelve a intentarlo',
      coalesce(n_rival, '?');
  end;
  -- 038 — el aviso, antes de limpiar `app.rpc` (lo exige `trg_solo_rpc`).
  select nombre into nombre_ing from public.ingredientes where id = lote.ingrediente_id;
  perform public.fn_encolar_aviso_correccion(
    'corregir_fechas_lote', 'fechas de lote', lote.id,
    format('lote %s de %s', coalesce(lote.n_lote, 'sin nº'), coalesce(nombre_ing, 'ingrediente sin nombre')),
    p_motivo, cambios, perfil, p_canal);

  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return public.fn_lote_json(lote.id);
end $$;

-- ---------- corregir_linea_recepcion ----------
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
  rcp_id uuid;
  est public.estado_recepcion;
  fecha_recepcion date;
  lote_viejo record;
  linea_nueva uuid;
  lote_nuevo uuid;
  impacto jsonb;
  hoy date := public.fn_hoy_local();   -- la función normativa, no un now() a mano
  nuevo_ingrediente uuid;
  nuevo_n_lote text;
  nueva_caducidad date;
  nueva_cantidad numeric;
  nueva_unidad text;
  -- 038 — lo que hace falta para el aviso a Javi
  cambios jsonb := '[]'::jsonb;
  nombre_prov text;
  ing_antes text;
  ing_despues text;
begin
  -- (4) El canal, antes de tocar nada.
  -- ⚠ La primera versión de esta migración vetaba solo 'sistema' y dejaba
  -- pasar 'bot', que es el OTRO valor del enum y el agujero de verdad: 'bot'
  -- es la otra identidad real de Elena, así que una corrección hecha a mano
  -- desde el navegador quedaba en `audit_log` indistinguible de una del bot de
  -- Telegram, con `api_key_id` a NULL como única pista. Lo cazó la revisión de
  -- `calidad-seguridad` y se reprodujo ejecutándolo: con
  -- `request.jwt.claims = {"role":"authenticated"}`, `'sistema'` se rechazaba y
  -- `'bot'` entraba, dejando `audit canal: bot`. Un cero probado contra un
  -- único caso de control no es un cero.
  -- Ahora la lista es blanca: desde el navegador, solo 'web'. Medido que no
  -- rompe a nadie legítimo: `grep p_canal apps/web/src` no devuelve ningún
  -- otro valor, y ninguna Edge Function llama a esta RPC.
  if p_canal <> 'web' and public.fn_rol_jwt() = 'authenticated' then
    raise exception 'canal_no_permitido: una corrección hecha por una persona desde la web no puede registrarse con otro canal (%)', p_canal;
  end if;

  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  -- (3) Perfil activo. El rol NO se exige: ver cabecera.
  if not exists (select 1 from public.perfiles
                  where id = perfil and tenant_id = t and activo) then
    raise exception 'perfil_inactivo: ese usuario no está activo en este obrador';
  end if;

  -- (5) El motivo tiene que decir algo.
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: corregir una línea confirmada exige motivo';
  end if;
  if not public.fn_motivo_util(p_motivo) then
    raise exception 'motivo_insuficiente: escribe qué estaba mal, con palabras (al menos 3 letras)';
  end if;

  -- (5) Caducidad dentro de lo creíble: lo que se quiere cazar es el año mal
  -- teclado, que es el error que originó la pantalla. No se compara con la
  -- fecha de la recepción a propósito: un proveedor puede entregar algo ya
  -- caducado y eso hay que poder registrarlo.
  if p_caducidad is not null
     and (p_caducidad < hoy - interval '10 years'
       or p_caducidad > hoy + interval '10 years') then
    -- En DD-MM-YYYY: todo lo que Elena ve en esa pantalla va por `fechaDMY`,
    -- y el `%` de un `date` saldría en ISO con el DateStyle del servidor.
    raise exception 'caducidad_fuera_de_rango: % no es una fecha de caducidad creíble; revisa el año',
      to_char(p_caducidad, 'DD-MM-YYYY');
  end if;

  -- ORDEN ÚNICO (035): recepción → línea → lote. La 034 leía la recepción SIN
  -- lock y DESPUÉS de la línea, mientras `anular_recepcion` la toma la primera:
  -- dos funciones que tocan las mismas filas en orden inverso.
  --
  -- (0) navegación, sin lock y sin decidir nada: solo de qué albarán es.
  select recepcion_id into rcp_id from public.recepcion_lineas
   where id = p_linea_id and tenant_id = t;
  if not found then
    raise exception 'linea_no_encontrada: esa línea no existe en este obrador';
  end if;

  -- (1) recepción, `for share`: corregir una línea NO modifica su albarán, pero
  -- no puede permitir que lo anulen a la vez. Sin este lock la carrera era real
  -- y en los dos sentidos: `fn_recepcion_lineas_inmutabilidad` (030) deja pasar
  -- un INSERT con `corrige_a` sobre CUALQUIER estado que no sea 'borrador',
  -- 'descartada' incluida, así que una corrección simultánea a una anulación
  -- dejaba una línea viva (con su lote) dentro de un albarán anulado; y al
  -- revés, el `update` de la anulación solo alcanza las filas que existían
  -- cuando empezó, así que la línea nueva se quedaba sin anular.
  -- `for share` (y no `for update`) deja correr en paralelo dos correcciones de
  -- líneas distintas del mismo albarán, que es trabajo legítimo.
  select estado, fecha into est, fecha_recepcion
    from public.recepciones where id = rcp_id and tenant_id = t
      for share;
  if not found then
    raise exception 'recepcion_no_encontrada: ese albarán no existe en este obrador';
  end if;
  if est = 'descartada' then
    raise exception 'recepcion_descartada: este albarán está anulado entero; no hay nada que corregir';
  end if;
  if est <> 'confirmada' then
    raise exception 'recepcion_no_confirmada: las líneas en borrador se editan directamente';
  end if;

  -- (2) línea, `for update`. Sin esto, dos correcciones simultáneas leen las
  -- dos `corregida_por is null` y la cadena se BIFURCA: dos cabezas vivas, y
  -- `fn_lote_cabeza` (que la recorre por `corregido_por`) elige una rama al
  -- azar. Con el lock, la segunda espera y al continuar ve `corregida_por`
  -- puesto → sale por `linea_corregida`.
  select * into vieja from public.recepcion_lineas
   where id = p_linea_id and tenant_id = t
     for update;
  if not found then
    raise exception 'linea_no_encontrada: esa línea no existe en este obrador';
  end if;
  if vieja.corregida_por is not null then
    raise exception 'linea_corregida: esa línea ya fue corregida; opera sobre la vigente';
  end if;
  -- Conservado de la 030: una línea ya quitada no se corrige.
  if vieja.anulada_en is not null then
    raise exception 'linea_quitada: ese producto se quitó del albarán; no hay nada que corregir';
  end if;
  if p_ingrediente_id is not null and not exists (
      select 1 from public.ingredientes where id = p_ingrediente_id and tenant_id = t) then
    raise exception 'ingrediente_no_encontrado: ese ingrediente no existe en este obrador';
  end if;

  -- (5) Una corrección que no corrige nada ensucia para siempre una tabla
  -- inmutable y mueve la cabeza de cadena sin motivo.
  nuevo_ingrediente := coalesce(p_ingrediente_id, vieja.ingrediente_id);
  nuevo_n_lote      := coalesce(p_n_lote,         vieja.n_lote);
  nueva_caducidad   := coalesce(p_caducidad,      vieja.caducidad);
  nueva_cantidad    := coalesce(p_cantidad,       vieja.cantidad);
  nueva_unidad      := coalesce(p_unidad,         vieja.unidad);
  if nuevo_ingrediente is not distinct from vieja.ingrediente_id
     and nuevo_n_lote    is not distinct from vieja.n_lote
     and nueva_caducidad is not distinct from vieja.caducidad
     and nueva_cantidad  is not distinct from vieja.cantidad
     and nueva_unidad    is not distinct from vieja.unidad then
    raise exception 'correccion_sin_cambios: no has cambiado nada; no se registra una corrección vacía';
  end if;

  -- Lock también del lote vigente: `corregir_lote_ciclo_vida` escribe sobre la
  -- misma fila, y una bifurcación en lotes rompe `fn_lote_cabeza` igual que en
  -- líneas. Sin fila, `lote_viejo.id` queda null y el bloque de abajo no corre.
  select * into lote_viejo from public.lotes
   where recepcion_linea_id = vieja.id and corregido_por is null
   order by id
     for update;

  -- 038 — el antes/después, calculado con los `nuevo_*` que ya existen arriba.
  -- 041 — si la corrección MUEVE el lote a otro ingrediente, hereda su
  -- intervalo de uso y puede pisar el de otro lote del ingrediente nuevo (o
  -- quedar con una fecha que ya no cuadra). Solo en ese caso: una corrección
  -- que no cambia de ingrediente no mueve el lote en la línea de tiempo, y
  -- bloquearla por un solape que ya existía impediría limpiar los datos viejos
  -- (un typo en el nº de lote de uno de los dos lotes solapados, por ejemplo).
  if lote_viejo.id is not null
     and lote_viejo.fecha_apertura is not null
     and nuevo_ingrediente is distinct from vieja.ingrediente_id then
    perform public.fn_validar_fechas_lote(
      lote_viejo.id, nuevo_ingrediente, lote_viejo.fecha_apertura,
      lote_viejo.fecha_agotamiento, vieja.id, null);
  end if;

  if nuevo_ingrediente is distinct from vieja.ingrediente_id then
    select nombre into ing_antes   from public.ingredientes where id = vieja.ingrediente_id;
    select nombre into ing_despues from public.ingredientes where id = nuevo_ingrediente;
    cambios := cambios || jsonb_build_object('campo', 'Ingrediente',
                 'antes', ing_antes, 'despues', ing_despues);
  end if;
  if nuevo_n_lote is distinct from vieja.n_lote then
    cambios := cambios || jsonb_build_object('campo', 'Nº de lote',
                 'antes', vieja.n_lote, 'despues', nuevo_n_lote);
  end if;
  if nueva_caducidad is distinct from vieja.caducidad then
    -- DD-MM-YYYY como todo lo que Elena ve de esta RPC (y como el mensaje de
    -- `caducidad_fuera_de_rango`): un `%` de `date` saldría en ISO.
    cambios := cambios || jsonb_build_object('campo', 'Caducidad',
                 'antes', to_char(vieja.caducidad, 'DD-MM-YYYY'),
                 'despues', to_char(nueva_caducidad, 'DD-MM-YYYY'));
  end if;
  if nueva_cantidad is distinct from vieja.cantidad then
    cambios := cambios || jsonb_build_object('campo', 'Cantidad',
                 'antes', vieja.cantidad::text, 'despues', nueva_cantidad::text);
  end if;
  if nueva_unidad is distinct from vieja.unidad then
    cambios := cambios || jsonb_build_object('campo', 'Unidad',
                 'antes', vieja.unidad, 'despues', nueva_unidad);
  end if;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'corregir_recepcion_confirmada', true);

  -- 1) Línea nueva enlazada; la vieja queda marcada.
  insert into public.recepcion_lineas
    (tenant_id, recepcion_id, descripcion_original, ingrediente_id, n_lote,
     caducidad, cantidad, unidad, foto_etiqueta_path, confianza, extraido,
     corrige_a, motivo_correccion)
  values
    (t, vieja.recepcion_id, vieja.descripcion_original,
     nuevo_ingrediente, nuevo_n_lote, nueva_caducidad, nueva_cantidad, nueva_unidad,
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
    -- (6) Los informes fijados: el rango de vigencia del lote MÁS el día de la
    -- recepción. Sin el segundo, un lote que nunca se abrió daba lista vacía —
    -- y el informe de ese día sí lista la recepción y sus líneas, o sea que sí
    -- queda desalineado con lo que ahora dice la BD.
    'informes_fijados_afectados', (
      select coalesce(jsonb_agg(distinct jsonb_build_object(
          'fecha', ig.fecha, 'version', ig.version)), '[]'::jsonb)
        from public.informes_generados ig
       where ig.tenant_id = t
         and (
           (lote_viejo.id is not null
            and lote_viejo.fecha_apertura is not null
            and ig.fecha >= lote_viejo.fecha_apertura
            and ig.fecha <= coalesce(lote_viejo.fecha_agotamiento, hoy))
           or (fecha_recepcion is not null and ig.fecha = fecha_recepcion))));

  -- (6) Y se guarda. Antes solo volvía en la respuesta HTTP: cerrar la pestaña
  -- borraba la única copia de qué informes dejaban de cuadrar.
  insert into public.correcciones_impacto
    (tenant_id, rpc, linea_original, linea_nueva, lote_original, lote_nuevo,
     motivo, impacto, autor_perfil_id, canal)
  values
    (t, 'corregir_recepcion_confirmada', vieja.id, linea_nueva, lote_viejo.id,
     lote_nuevo, p_motivo, impacto, perfil, p_canal);

  -- 038 — el aviso, en la MISMA transacción que la corrección y antes de
  -- limpiar `app.rpc` (lo exige `trg_solo_rpc` de `avisos_correccion`).
  select nombre into nombre_prov from public.proveedores p
    join public.recepciones r on r.proveedor_id = p.id
   where r.id = vieja.recepcion_id;
  perform public.fn_encolar_aviso_correccion(
    'corregir_linea_recepcion', 'línea de albarán', vieja.id,
    format('albarán de %s del %s, producto «%s»',
           coalesce(nombre_prov, 'proveedor sin nombre'),
           coalesce(to_char(fecha_recepcion, 'DD-MM-YYYY'), 'fecha sin dato'),
           coalesce(ing_antes,
                    (select nombre from public.ingredientes where id = vieja.ingrediente_id),
                    vieja.descripcion_original, 'producto sin nombre')),
    p_motivo,
    case when lote_nuevo is null then cambios
         else cambios || jsonb_build_object('campo', 'Lote afectado',
                'antes', lote_viejo.n_lote, 'despues', coalesce(nuevo_n_lote, lote_viejo.n_lote)) end,
    perfil, p_canal);

  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object(
    'linea_original', vieja.id, 'linea_nueva', linea_nueva,
    'lote_original', lote_viejo.id, 'lote_nuevo', lote_nuevo,
    'impacto', impacto);
end $$;


-- ---------- corregir_cabecera_recepcion (B1) ----------
create or replace function public.corregir_cabecera_recepcion(
  p_recepcion_id uuid,
  p_motivo       text,
  p_proveedor_id uuid default null,
  p_fecha        date default null,
  p_check_etiquetado_sg boolean default null,
  p_etiquetado_incidencia text default null,
  p_canal        public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid; t uuid; rcp record;
  -- 038 — lo que hace falta para el aviso a Javi
  n_proveedor uuid; n_fecha date; n_check boolean; n_incidencia text;
  prov_antes text; prov_despues text; cambios jsonb := '[]'::jsonb;
  lote_ant record;   -- 041
begin
  -- El canal, ANTES de tocar nada (034/038).
  -- ⚠ Esto NO estaba, y era el agujero que la 034 cerró solo para la línea: la
  -- segunda revisión de Rosi sobre este PR lo señaló y se midió contra la base
  -- de producción antes de escribir el arreglo —no se dio por supuesto—:
  --   select has_function_privilege('authenticated', oid, 'EXECUTE') …
  --     corregir_cabecera_recepcion → true
  --     corregir_fechas_lote        → true
  --     corregir_linea_recepcion    → true
  -- O sea que las tres son endpoints `/rpc/` de PostgREST para cualquiera con
  -- sesión. `corregir_linea_recepcion` tenía el veto; estas dos aceptaban el
  -- `p_canal` que les llegara, así que Elena —desde la consola del navegador—
  -- podía registrar una corrección como `'bot'` o `'sistema'` y dejarla en
  -- `audit_log` SIN CARA HUMANA: indistinguible de una del bot de Telegram, con
  -- `api_key_id` a NULL como única pista. Y desde la 038 también mandaría el
  -- aviso a Javi con ese canal falso.
  -- Lista BLANCA, igual que en la línea: desde el navegador, solo 'web'. Medido
  -- que no rompe a nadie legítimo: `grep p_canal apps/web/src` → todos 'web', y
  -- `grep` de estas dos RPC en `supabase/functions`, `scripts` y `packages` → 0
  -- llamadas (y una Edge Function llama con `service_role`, cuyo `fn_rol_jwt()`
  -- no es 'authenticated', así que tampoco le afectaría).
  -- ⚠⚠ Y esto cierra 3 de las 6 RPC con este agujero, NO la clase entera: ver
  -- «EL VETO DE CANAL CIERRA 3 DE 6» en la cabecera de esta migración.
  if p_canal <> 'web' and public.fn_rol_jwt() = 'authenticated' then
    raise exception 'canal_no_permitido: una corrección hecha por una persona desde la web no puede registrarse con otro canal (%)', p_canal;
  end if;

  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: corregir una cabecera confirmada exige motivo';
  end if;
  -- `for update`: PRIMER y único escalón del orden de bloqueo de la 035
  -- (recepción → línea → lote), así que no puede formar ciclo con nadie. Sin
  -- él, dos correcciones simultáneas de campos distintos se pierden y el aviso
  -- a Javi sale con un «antes» viejo (ver la cabecera de esta sección). El
  -- `where` va solo por columnas inmutables (`id`, `tenant_id`), así que la
  -- fila no se puede «escapar» del filtro al re-leerla, que es la trampa que
  -- la 035 dejó documentada para los `for update` con columnas mutables.
  select * into rcp from public.recepciones
   where id = p_recepcion_id and tenant_id = t
     for update;
  if not found then
    raise exception 'recepcion_no_encontrada: esa recepción no existe en este obrador';
  end if;
  -- Las comprobaciones de estado van DESPUÉS del lock, sobre la fila re-leída:
  -- es lo que hace que una corrección que llega segunda vea el estado bueno.
  if rcp.estado <> 'confirmada' then
    raise exception 'recepcion_no_confirmada: la cabecera en borrador se edita directamente';
  end if;
  if p_proveedor_id is not null and not exists (
      select 1 from public.proveedores where id = p_proveedor_id and tenant_id = t) then
    raise exception 'proveedor_no_encontrado: ese proveedor no existe en este obrador';
  end if;

  -- 038 — los valores nuevos se calculan ANTES del UPDATE (el `coalesce` de
  -- abajo los repetía en línea y no dejaba comparar antes/después).
  n_proveedor  := coalesce(p_proveedor_id, rcp.proveedor_id);
  n_fecha      := coalesce(p_fecha, rcp.fecha);
  n_check      := coalesce(p_check_etiquetado_sg, rcp.check_etiquetado_sg);
  n_incidencia := coalesce(p_etiquetado_incidencia, rcp.etiquetado_incidencia);

  -- 041 (B1) — la fecha del albarán también fija desde cuándo se puede usar lo
  -- que llegó en él. Solo si la fecha CAMBIA: corregir otro campo de un albarán
  -- que ya tuviera una fecha rara no puede quedar bloqueado por ella.
  --   · no puede ser futura (mismo `fecha_futura` y mismo `fn_hoy_local()` que
  --     los lotes);
  --   · no puede pasar a DESPUÉS de la apertura de un lote vigente de ese
  --     albarán (`apertura_anterior_albaran`, la misma regla vista desde el otro
  --     lado). Cuenta el lote vigente (`corregido_por is null`), con apertura, y
  --     no anulado; se nombra el que se abrió primero.
  -- Sin lock de los lotes: igual que el resto de la 041, la carrera entre dos
  -- transacciones la cierra la 042; aquí solo se evita lo imposible.
  if n_fecha is distinct from rcp.fecha then
    if n_fecha > public.fn_hoy_local() then
      raise exception 'fecha_futura: la fecha de un albarán no puede ser futura (%)',
        to_char(n_fecha, 'DD-MM-YYYY');
    end if;
    select l.n_lote, l.fecha_apertura into lote_ant
      from public.lotes l
      join public.recepcion_lineas rl on rl.id = l.recepcion_linea_id
     where rl.recepcion_id = rcp.id
       and rl.tenant_id = t
       and l.tenant_id = t
       and l.corregido_por is null
       and l.fecha_apertura is not null
       and l.fecha_apertura < n_fecha
       and not public.fn_lote_anulado(l.id)
     order by l.fecha_apertura, l.id
     limit 1;
    if found then
      raise exception 'apertura_anterior_albaran: el albarán no puede pasar al % porque el lote % de ese albarán se abrió el % (un lote no se puede usar antes de recibirlo)',
        to_char(n_fecha, 'DD-MM-YYYY'), coalesce(lote_ant.n_lote, '?'),
        to_char(lote_ant.fecha_apertura, 'DD-MM-YYYY');
    end if;
  end if;
  if n_proveedor is distinct from rcp.proveedor_id then
    select nombre into prov_antes   from public.proveedores where id = rcp.proveedor_id;
    select nombre into prov_despues from public.proveedores where id = n_proveedor;
    cambios := cambios || jsonb_build_object('campo', 'Proveedor',
                 'antes', prov_antes, 'despues', prov_despues);
  end if;
  if n_fecha is distinct from rcp.fecha then
    cambios := cambios || jsonb_build_object('campo', 'Fecha del albarán',
                 'antes', to_char(rcp.fecha, 'DD-MM-YYYY'), 'despues', to_char(n_fecha, 'DD-MM-YYYY'));
  end if;
  if n_check is distinct from rcp.check_etiquetado_sg then
    cambios := cambios || jsonb_build_object('campo', 'Etiquetado sin gluten comprobado',
                 'antes', coalesce(rcp.check_etiquetado_sg::text, 'sin dato'),
                 'despues', coalesce(n_check::text, 'sin dato'));
  end if;
  if n_incidencia is distinct from rcp.etiquetado_incidencia then
    cambios := cambios || jsonb_build_object('campo', 'Incidencia de etiquetado',
                 'antes', rcp.etiquetado_incidencia, 'despues', n_incidencia);
  end if;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'corregir_recepcion_confirmada', true);
  update public.recepciones
     set proveedor_id = n_proveedor,
         fecha = n_fecha,
         check_etiquetado_sg = n_check,
         etiquetado_incidencia = n_incidencia
   where id = rcp.id;

  -- 038 — el aviso, en la MISMA transacción. Va antes de limpiar `app.rpc`
  -- porque `trg_solo_rpc` de `avisos_correccion` exige que esté puesto.
  perform public.fn_encolar_aviso_correccion(
    'corregir_cabecera_recepcion', 'cabecera de albarán', rcp.id,
    format('albarán de %s del %s',
           coalesce(prov_antes, (select nombre from public.proveedores where id = rcp.proveedor_id), 'proveedor sin nombre'),
           to_char(rcp.fecha, 'DD-MM-YYYY')),
    p_motivo, cambios, perfil, p_canal);
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);
  return jsonb_build_object('recepcion_id', rcp.id, 'corregida', true);
end $$;

-- ---------- Grants y comentarios (las firmas no cambian; se repiten para que la migración sea reproducible) ----------
revoke execute on function public.abrir_lote(uuid, date, public.canal_captura) from public, anon;
grant execute on function public.abrir_lote(uuid, date, public.canal_captura) to authenticated, service_role;
revoke execute on function public.corregir_fechas_lote(uuid, date, date, text, public.canal_captura) from public, anon;
grant execute on function public.corregir_fechas_lote(uuid, date, date, text, public.canal_captura) to authenticated, service_role;
revoke execute on function public.corregir_linea_recepcion(uuid, text, uuid, text, date, numeric, text, public.canal_captura) from public, anon;
grant execute on function public.corregir_linea_recepcion(uuid, text, uuid, text, date, numeric, text, public.canal_captura) to authenticated, service_role;

revoke execute on function public.corregir_cabecera_recepcion(uuid, text, uuid, date, boolean, text, public.canal_captura) from public, anon;
grant execute on function public.corregir_cabecera_recepcion(uuid, text, uuid, date, boolean, text, public.canal_captura) to authenticated, service_role;

comment on function public.abrir_lote(uuid, date, public.canal_captura) is
  'T25 (041): abre un lote cerrado y releva el abierto del ingrediente. Valida fecha futura, apertura anterior al albarán y solape con otro lote del mismo ingrediente (fn_validar_fechas_lote); un lote nuevo puede empezar el día en que acaba el anterior.';
comment on function public.corregir_fechas_lote(uuid, date, date, text, public.canal_captura) is
  'T29 (041): corrige las fechas de uso de un lote con motivo. Valida fecha futura, apertura anterior al albarán y solape (fn_validar_fechas_lote).';
comment on function public.corregir_linea_recepcion(uuid, text, uuid, text, date, numeric, text, public.canal_captura) is
  'T29 (034 endurecida, 035 reordenada, 038 avisada, 041 validada): línea + lote corregidos por fila nueva enlazada (nada se borra), con el aviso a Javi en la misma transacción. Si la corrección cambia de ingrediente, el lote hereda su intervalo y se valida (fn_validar_fechas_lote).';
comment on function public.corregir_cabecera_recepcion(uuid, text, uuid, date, boolean, text, public.canal_captura) is
  'T29 (038 + 041): corrección auditada de la cabecera de un albarán confirmado, con el aviso a Javi en la misma transacción. 041: la fecha no puede ser futura ni pasar a después de la apertura de un lote vigente del albarán.';

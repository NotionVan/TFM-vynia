-- ============================================================
-- 036 — `abrir_lote`: el choque contra el índice único deja de llegar crudo.
--
-- Origen: revisión de Rosi sobre el PR #108 (riesgo bajo 1). La propia 035 lo
-- dejó escrito en su cuerpo (`20261017140000`, líneas ~790-800) y no lo
-- arregló: el `for update` del relevo es snapshot-based, así que si entre la
-- lectura y el UPDATE otra transacción deja ABIERTO otro lote del mismo
-- ingrediente, `abrir_lote` choca contra `lotes_un_abierto_por_ingrediente` con
-- un `unique_violation` CRUDO. Orden de Javi del 17-oct-2026, vía Don Aurelio.
--
-- Estado verificado antes de escribir (17-oct-2026, 15:3x Madrid, lectura de
-- solo lectura contra `xxxxxxxxxxxxxxxxxxxx`): la **034 y la 035 YA ESTÁN
-- APLICADAS en producción** (`schema_migrations` las registra como
-- `20261017131426` y `20261017131435` — la marca de cloud es la hora de
-- aplicación, no el nombre del fichero, como avisa el CLAUDE.md), y el efecto
-- está: `correcciones_impacto` existe, `fn_lock_lotes` existe y el cuerpo de
-- `abrir_lote` trae el `order by id … for update`. Esta migración se apoya en
-- las dos; no hay nada pendiente debajo.
--
-- Puramente ADITIVA: dos `create or replace` de función. Ni una tabla, ni una
-- columna, ni un índice — así que **no toma ningún lock de construcción de
-- índice y no necesita ventana fuera del horario del obrador**. El
-- `create or replace function` sí toma un `AccessExclusiveLock` sobre la fila
-- del catálogo (`pg_proc`), que bloquea a quien esté EJECUTANDO esa función
-- en ese instante: son milisegundos y el peor caso es que una apertura de lote
-- espere lo que tarda el replace.
--
-- CÓMO SE REPRODUCE (y por qué hacían falta dos sesiones, no un `raise`
-- fabricado): el camino real no es «dos personas abren lotes a la vez» —eso lo
-- corta `lote_ya_abierto` antes— sino el que la revisión señaló:
--   1. el ingrediente tiene A abierto y B cerrado;
--   2. alguien CORRIGE la línea de A (`corregir_linea_recepcion`): A queda
--      `corregido_por` y nace A' heredando el estado 'abierto';
--   3. mientras esa corrección está en vuelo, `abrir_lote(B)` pide
--      `for update` sobre A y SE QUEDA ESPERANDO;
--   4. al comitear la corrección, el EvalPlanQual de Postgres re-evalúa la
--      fila A contra el `where`: `corregido_por is null` ya es falso, así que
--      la fila **se descarta** y `anterior` queda NULL → no se agota a nadie;
--   5. el UPDATE final abre B y choca con A', que está abierto.
-- O sea: el lock hace esperar, y justo por esperar se pierde el relevo. Está
-- medido en `supabase/tests/otro_lote_abierto.sh`, no deducido.
--
-- QUÉ CAMBIA Y QUÉ NO:
--   · Sigue fallando CERRADO: la transacción se aborta igual y ni B queda
--     abierto ni A' tocado. Lo único que cambia es el mensaje. Esto NO es un
--     arreglo de la carrera (reintentar automáticamente dentro de la RPC sería
--     otra decisión, con su propio riesgo de abrir el lote equivocado); es que
--     el fallo se cuente en el idioma de Elena y en el catálogo de códigos.
--   · El código es `otro_lote_abierto`, que YA EXISTE en el catálogo
--     (`docs/contrato-rpcs-lotes.md`, lo levanta `corregir_fechas_lote` desde
--     la 008). No se inventa uno nuevo: es la misma condición — «este
--     ingrediente ya tiene otro lote abierto» — vista desde otra RPC.
--   · El mensaje de la carrera NO es el de la comprobación previa, a propósito.
--     La comprobación previa dice «agótalo o corrígelo primero» porque la
--     persona tiene que ir a hacer algo. En la carrera lo que toca es
--     REINTENTAR: el segundo intento ya ve A' como el abierto y lo agota bien.
--     Dos situaciones distintas, mismo código (que es lo que miran los
--     clientes) y consejo distinto (que es lo que lee Elena).
--
-- SOLO ese `unique_violation`, y no cualquiera: se compara el
-- `constraint_name` de `get stacked diagnostics` contra
-- `lotes_un_abierto_por_ingrediente`. Cualquier otra violación de unicidad de
-- la misma función (`lotes_una_correccion`, `lotes_pkey`…) se re-lanza tal
-- cual. Tragarse un `unique_violation` a ciegas convertiría un bug futuro en
-- un mensaje tranquilizador y equivocado.
--
-- SE INCLUYE TAMBIÉN `corregir_fechas_lote`, que NO estaba en el encargo, por
-- el mismo criterio con el que la 035 incluyó `agotar_lote`: es la otra —y
-- única— RPC que puede dejar un lote en 'abierto', su comprobación previa
-- (`otro_lote_abierto`) es igual de snapshot-based, y dejarla fuera sería
-- arreglar una puerta de dos. `agotar_lote` no entra: agotar SACA la fila del
-- índice parcial, nunca la mete.
-- ============================================================

-- ---------- abrir_lote (cuerpo de la 035 + el handler del final) ----------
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
    raise exception 'fecha_futura: no se puede abrir un lote con fecha futura (%)', fecha;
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
  if anterior.id is not null then
    if anterior.fecha_apertura > fecha then
      raise exception 'fecha_incoherente: el lote % que quedaría agotado se abrió el %, posterior a la fecha de apertura pedida (%)',
        anterior.n_lote, anterior.fecha_apertura, fecha;
    end if;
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

comment on function public.abrir_lote(uuid, date, public.canal_captura) is
  'T25 (036): abre un lote cerrado y releva el abierto del ingrediente en la misma transacción. Locks en el orden de la 035 (línea for share → lote for update → relevo for update) y el choque contra lotes_un_abierto_por_ingrediente traducido a otro_lote_abierto.';

-- ---------- corregir_fechas_lote (cuerpo de la 035 + el mismo handler) ----------
-- No estaba en el encargo; entra por el criterio de la 035 (ver cabecera).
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
begin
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
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return public.fn_lote_json(lote.id);
end $$;

comment on function public.corregir_fechas_lote(uuid, date, date, text, public.canal_captura) is
  'T29 (036): corrección auditada del ciclo de vida del lote. Mismo orden de locks que la 035 y el choque contra lotes_un_abierto_por_ingrediente traducido a otro_lote_abierto en vez de salir crudo.';

-- Grants: `create or replace` los conserva; se repiten para que la migración
-- sea reproducible contra una BD en la que alguien los hubiera tocado.
revoke execute on function public.abrir_lote(uuid, date, public.canal_captura) from public, anon;
grant execute on function public.abrir_lote(uuid, date, public.canal_captura) to authenticated, service_role;
revoke execute on function public.corregir_fechas_lote(uuid, date, date, text, public.canal_captura) from public, anon;
grant execute on function public.corregir_fechas_lote(uuid, date, date, text, public.canal_captura) to authenticated, service_role;

-- ============================================================
-- 038 — Cada corrección de un registro confirmado deja un AVISO para Javi.
--
-- Orden de Javi del 17-oct-2026, vía Don Aurelio: *«quiero un aviso por
-- Telegram de cada corrección (quién, qué, motivo, valor viejo y nuevo), por el
-- canal de avisos que ya existe»*. Viene de la decisión del mismo día de NO
-- exigir rol `admin` para corregir (Elena es `operadora` y el PR #106 le dio
-- la pantalla para arreglar sus propios errores de tecleo): el aviso es el
-- CONTRAPESO de esa decisión — no se le quita la capacidad, se hace visible el
-- uso.
--
-- Esta migración es la mitad de BD. La otra mitad son
-- `supabase/functions/avisar-correccion/` (el que habla con el panel) y el
-- disparo desde `apps/web/src/lib/rpcs.ts`. Contrato completo:
-- `docs/contrato-avisos-correccion.md`.
--
-- ⚠ NO SE ENVÍA NADA DESDE AQUÍ, y no es un descuido: una llamada HTTP dentro
-- de una transacción de compliance es exactamente lo que no se hace (metería
-- la latencia y los fallos de red del panel dentro del `commit` de una
-- corrección, y obligaría a guardar el token del panel EN LA BASE DE DATOS
-- para que `pg_net`/`http` lo usara). Lo que hay aquí es un OUTBOX
-- TRANSACCIONAL: la RPC encola el aviso en la MISMA transacción que la
-- corrección, así que
--   · si la corrección se revierte, el aviso desaparece con ella (no se avisa
--     de algo que no pasó), y
--   · si el envío falla, la fila se queda sin marcar y el siguiente envío la
--     recoge (no se pierde un aviso porque el móvil estuviera sin cobertura).
--
-- ---------- POR QUÉ UNA TABLA NUEVA Y NO `correcciones_impacto` (034) ----------
-- Se consideró reutilizarla y ampliarla a las otras dos RPC. Se descarta por
-- tres razones, en orden de peso:
--   1. La cola necesita estado MUTABLE (`enviado_en`, `intentos`,
--      `ultimo_error`) y `correcciones_impacto` es append-only por diseño
--      (`trg_ao`): meterle una columna que se actualiza rompería la propiedad
--      por la que existe.
--   2. Su carga es el INFORME DE IMPACTO (qué elaboraciones, producciones e
--      informes fijados quedan tocados), que es un cálculo propio y específico
--      de la propagación línea→lote. Las otras dos correcciones no lo tienen
--      calculado, así que «ampliarla» no era añadir una fila: era escribir dos
--      informes de impacto nuevos. Eso es otro trabajo.
--      ⚠ Y queda dicho: `correcciones_impacto` sigue cubriendo SOLO
--      `corregir_linea_recepcion`. No se amplía aquí.
--   3. La carga de la cola es prosa para que la lea una persona en el móvil,
--      no un informe para cruzar por SQL.
-- Efecto lateral que conviene saber: para `corregir_cabecera_recepcion` y
-- `corregir_fechas_lote`, esta tabla pasa a ser el único sitio con el
-- «antes → después» en formato legible (el dato duro sigue, como siempre, en
-- `audit_log.datos_antes/datos_despues`).
--
-- ---------- EL VETO DE CANAL CIERRA 3 DE 6, Y HAY QUE DECIRLO ----------
-- Esta migración añade el veto de canal de la 034 a `corregir_cabecera_recepcion`
-- y `corregir_fechas_lote`. La primera versión de ese comentario, dentro de las
-- funciones, hablaba de «las TRES correcciones» y lo apoyaba en un
-- `has_function_privilege` que midió bien… **un conjunto mal elegido**: las tres
-- que mide son las que toca esta migración, no las que tienen el agujero.
-- Lo cazó la revisión de `calidad-seguridad` y lo reprodujo EJECUTÁNDOLO sobre
-- una base con las 46 migraciones:
--   corregir_appcc(<id>, 6.0, 'colando canal BOT en appcc', 'bot') → PASA,
--   y deja `registros_appcc.canal = bot` y `audit_log.canal = bot`.
-- El censo real, medido contra producción:
--   corregir_linea_recepcion     authenticated=sí   veto=sí (034)
--   corregir_cabecera_recepcion  authenticated=sí   veto=sí (esta migración)
--   corregir_fechas_lote         authenticated=sí   veto=sí (esta migración)
--   corregir_appcc               authenticated=sí   veto=NO
--   corregir_pedido_ref          authenticated=sí   veto=NO
--   corregir_receta_validada     authenticated=sí   veto=NO
-- Por qué las tres últimas NO se arreglan aquí, y que quede como DECISIÓN y no
-- como olvido (que es justo el error que esta rama ya cometió una vez, en la
-- cabecera de la 039): sus cuerpos viven en migraciones **ya aplicadas en
-- producción**, así que cerrarlas exige una migración NUEVA que las re-declare
-- enteras, y el encargo de este PR acota explícitamente a no tocar lo aplicado.
-- Copiar tres cuerpos de producción sin revisarlos, para cerrar un agujero que
-- lleva abierto desde que nacieron, es cambiar un riesgo conocido por uno peor.
-- Queda tarea en Notion, y aquí queda escrito qué falta.
-- La lección, que es la de la 039 una vuelta más: **una lista de RPC vetadas es
-- un estado, no una propiedad**, igual que una lista de llamantes.
--
-- ---------- QUÉ AVISA Y QUÉ NO (y por qué) ----------
-- Dentro, las TRES que nombra el encargo:
--   · `corregir_cabecera_recepcion`  (recepción)
--   · `corregir_linea_recepcion`     (línea, y con ella el lote que cuelga)
--   · `corregir_fechas_lote`         (lote)
-- Fuera, enumeradas a propósito para que la decisión sea de Javi y no un
-- olvido mío — todas quedan a UNA llamada de `fn_encolar_aviso_correccion`:
--   · `quitar_linea_recepcion` y `anular_recepcion` (030) — son el candidato
--     MÁS FUERTE a entrar: invalidan materia prima de un albarán confirmado y
--     Javi querría saberlo. No entran porque no son correcciones (la cabecera
--     de la 030 es explícita en que retirar ≠ corregir) y el encargo dice
--     «recepción, línea y lote».
--   · `corregir_appcc` (029) y `corregir_receta_validada` (031) — sí son
--     correcciones de compliance, pero de otros registros.
--   · `asignar_lote_a_produccion` con `p_forzar`/`p_motivo` — es un override
--     manual del motor con motivo, no una corrección de un registro.
--   · `corregir_pedido_ref` (014) — el pedido de referencia viene del sync de
--     Notion; no es un registro de compliance del obrador.
--   · los seis `descartar_*` — operan sobre BORRADORES, donde no hay nada
--     confirmado que corregir. Estos sí quedan fuera sin discusión.
--
-- ---------- ADITIVA, Y SIN VENTANA ----------
-- Una tabla nueva (que nada existente referencia), tres funciones nuevas, un
-- trigger nuevo y `create or replace` de las tres RPC. **Los índices que crea
-- son sobre la tabla que acaba de nacer**, así que el `create index` sin
-- `concurrently` toma su `ShareLock` sobre una tabla vacía y no bloquea a
-- nadie: **no hace falta ventana fuera del horario del obrador**. (Un
-- `create index` sobre una tabla CON datos sí pararía las escrituras mientras
-- se construye; aquí no ocurre, y se dice porque es la pregunta correcta.)
-- Lo único que puede esperar milisegundos es una RPC que estuviera
-- ejecutándose justo cuando se reemplaza su cuerpo.
--
-- Estado verificado antes de escribir (17-oct-2026, 15:3x Madrid, lectura de
-- solo lectura contra `xxxxxxxxxxxxxxxxxxxx`): la 034 y la 035 están APLICADAS
-- en producción, y `correcciones_impacto` tiene 0 filas (desde que se aplicó la
-- 034 no se ha hecho ninguna corrección). Los cuerpos de las tres RPC se
-- re-derivan del estado vigente — la 035 para `corregir_linea_recepcion`, la
-- **036** para `corregir_fechas_lote` y la 008 para la cabecera —, que es la
-- lección que la 035 dejó escrita en su propia cabecera: el cuerpo se saca de
-- lo que hay AHORA, no de la versión con la que se empezó a escribir.
-- ============================================================

-- ---------- A — La cola ----------
create table public.avisos_correccion (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id),
  rpc             text not null,                      -- qué RPC lo generó
  entidad         text not null,                      -- 'recepcion' | 'linea' | 'lote'
  entidad_id      uuid,                               -- sin FK a propósito: apunta a tablas
                                                      -- distintas según `entidad`, y la fila
                                                      -- que señala NO debe poder bloquear
                                                      -- nunca una corrección futura
  referencia      text not null,                      -- legible: «albarán de X del 12/10/2026»
  motivo          text not null,
  cambios         jsonb not null default '[]'::jsonb,  -- [{campo, antes, despues}]
  autor_perfil_id uuid references public.perfiles(id),
  autor_nombre    text,                               -- copiado: el aviso tiene que seguir
                                                      -- siendo legible si el perfil se renombra
  canal           public.canal_captura not null,
  titulo          text not null,
  lineas          text[] not null,                    -- el mensaje, ya compuesto
  creado_en       timestamptz not null default now(),
  -- estado de ENTREGA (lo único mutable de esta tabla)
  enviado_en      timestamptz,
  intentos        integer not null default 0,
  ultimo_error    text,
  -- `reclamado_en`: RESERVA del aviso por un barrido en curso. Lo pide la
  -- revisión de Rosi sobre este PR: dos barridos simultáneos (dos pestañas, o
  -- dos correcciones seguidas) leían la MISMA cola y mandaban los mismos
  -- avisos dos veces — el `srv_marcar_*` solo cazaba el duplicado DESPUÉS de
  -- haberlo enviado. Un `for update skip locked` a secas no bastaba: la
  -- transacción de la RPC muere al devolver (PostgREST), así que el lock se
  -- suelta antes del envío. La reserva tiene que quedar ESCRITA.
  reclamado_en    timestamptz,
  check (canal = 'sistema' or autor_perfil_id is not null),  -- toda acción humana lleva persona (§7)
  check (array_length(lineas, 1) >= 1),
  check (intentos >= 0)
);

comment on table public.avisos_correccion is
  '038: outbox de avisos a Javi por cada corrección de un registro confirmado. El CONTENIDO es inmutable; solo se marca la entrega. La BD no envía nada: lo vacía la Edge Function avisar-correccion.';
comment on column public.avisos_correccion.enviado_en is
  'NULL = pendiente. Es una de las tres razones por las que esta tabla admite UPDATE (las otras: el contador de intentos y la reserva).';
comment on column public.avisos_correccion.reclamado_en is
  '038: cuándo se tocó este aviso por última vez (lo escribe la reserva y lo deja puesto un intento fallido). De aquí sale el backoff de srv_avisos_correccion_pendientes: 2 min x intentos, con techo de 1 h. Un barrido que muera a medias solo retrasa el aviso 2 minutos.';

create index avisos_correccion_pendientes
  on public.avisos_correccion (tenant_id, creado_en, id)
  where enviado_en is null;  -- la consulta de la Edge Function, y solo esa. El `id`
                             -- va dentro porque el ORDER BY lo lleva (ver abajo).
                             -- `intentos` y `reclamado_en` NO entran: son filtros
                             -- de baja selectividad sobre un conjunto que ya es
                             -- diminuto (los pendientes de un obrador), y meterlos
                             -- obligaría a reescribir el índice en cada intento.
create index avisos_correccion_tenant_fecha
  on public.avisos_correccion (tenant_id, creado_en desc);
-- Índice en la FK, por el criterio del bloque B de `20260924100000_perf_rls_indices.sql`
-- («índices en FKs de tablas que crecen sin fin»): sin él `get_advisors` lo saca como lint.
create index avisos_correccion_autor on public.avisos_correccion (autor_perfil_id);

-- ---------- RLS (restricción #1) ----------
alter table public.avisos_correccion enable row level security;
create policy aislamiento_tenant on public.avisos_correccion
  for all
  using (tenant_id = (select public.current_tenant_id()))
  with check (tenant_id = (select public.current_tenant_id()));

-- ---------- Grants ----------
-- ⚠ El REVOKE va primero y no es decorativo: Supabase tiene un
-- `alter default privileges ... grant all on tables to anon, authenticated`
-- sobre `public`, así que toda tabla NUEVA nace con INSERT/UPDATE/DELETE para
-- cualquier sesión del tenant. Mismo criterio y mismo comentario que
-- `correcciones_impacto` en la 034 y `registros_appcc` en la 029.
revoke all on public.avisos_correccion from anon, authenticated;
grant all on public.avisos_correccion to service_role;
-- Lectura bajo RLS, para que una pantalla futura pueda enseñar los pendientes;
-- ni un grant de escritura para `authenticated`: quien fije `app.rpc` a mano
-- debe fallar por PERMISOS, no solo por trigger (criterio D6 de la 034).
grant select on public.avisos_correccion to authenticated;

-- ---------- Triggers ----------
-- El contenido es inmutable; la entrega, no. `fn_append_only` prohibiría el
-- UPDATE entero, así que hace falta un guardián propio en vez de reutilizarlo.
create or replace function public.fn_aviso_entrega_solo()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'avisos_correccion: DELETE prohibido; es el rastro de qué se avisó y cuándo';
  end if;
  if row(new.tenant_id, new.rpc, new.entidad, new.entidad_id, new.referencia,
         new.motivo, new.cambios, new.autor_perfil_id, new.autor_nombre,
         new.canal, new.titulo, new.lineas, new.creado_en)
     is distinct from
     row(old.tenant_id, old.rpc, old.entidad, old.entidad_id, old.referencia,
         old.motivo, old.cambios, old.autor_perfil_id, old.autor_nombre,
         old.canal, old.titulo, old.lineas, old.creado_en) then
    raise exception 'avisos_correccion: el contenido de un aviso es inmutable; solo se puede marcar la entrega';
  end if;
  -- Dos RPC, no una, y con nombres distintos a propósito: así `audit_log.rpc`
  -- dice si el UPDATE fue una RESERVA (un barrido cogiendo el aviso) o una
  -- MARCA (el resultado del envío). Con un solo nombre, las dos cosas serían
  -- indistinguibles en el rastro.
  if not public.fn_rpc_activa(array['marcar_aviso_correccion','reclamar_aviso_correccion']) then
    raise exception 'avisos_correccion: la entrega solo se marca vía srv_marcar_aviso_correccion / srv_avisos_correccion_pendientes';
  end if;
  return new;
end $$;

comment on function public.fn_aviso_entrega_solo() is
  '038: en avisos_correccion solo pueden cambiar enviado_en/intentos/ultimo_error/reclamado_en, y solo desde srv_marcar_aviso_correccion o srv_avisos_correccion_pendientes. DELETE jamás.';

create trigger trg_audit after insert or update or delete on public.avisos_correccion
  for each row execute function public.fn_audit();
create trigger trg_entrega_solo before update or delete on public.avisos_correccion
  for each row execute function public.fn_aviso_entrega_solo();
-- INSERT exclusivo de las RPC de corrección. Los dos nombres son los que valen
-- `app.rpc`, `audit_log.rpc` y los triggers de inmutabilidad en cada una:
-- 'corregir_recepcion_confirmada' (cabecera y línea) y 'corregir_registro'
-- (fechas de lote). No son los nombres de las funciones a propósito — es el
-- mismo criterio con el que la 035 corrigió `correcciones_impacto.rpc`.
create trigger trg_solo_rpc before insert on public.avisos_correccion
  for each row execute function public.fn_insert_solo_rpc('corregir_recepcion_confirmada,corregir_registro');

-- ---------- B — Componer y encolar ----------
-- Un solo sitio donde se decide cómo se lee el aviso. Añadir otra RPC a la
-- lista de avisadas es UNA llamada a esta función.
create or replace function public.fn_encolar_aviso_correccion(
  p_rpc        text,
  p_entidad    text,
  p_entidad_id uuid,
  p_referencia text,
  p_motivo     text,
  p_cambios    jsonb,
  p_perfil     uuid,
  p_canal      public.canal_captura)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  t        uuid := public.current_tenant_id();
  obrador  text;
  autor    text;
  ls       text[];
  extra    text[];
  id_nuevo uuid;
begin
  select nombre into obrador from public.tenants  where id = t;
  select nombre into autor   from public.perfiles where id = p_perfil and tenant_id = t;

  -- Orden pensado para leerse de un vistazo en una notificación del móvil:
  -- qué, dónde, quién, por qué, y luego los valores. El panel escapa el HTML
  -- (`esc()` en `componerAviso`), así que un motivo con `<` o `&` no rompe el
  -- mensaje ni inyecta etiquetas — verificado leyendo su código, no supuesto.
  ls := array[
    format('Qué: %s', p_entidad),
    format('Dónde: %s', coalesce(nullif(trim(p_referencia), ''), '(sin referencia)')),
    format('Quién: %s (canal %s)', coalesce(autor, 'sistema'), p_canal),
    format('Motivo: %s', trim(p_motivo))];

  if p_cambios is null or jsonb_array_length(p_cambios) = 0 then
    -- Pasa de verdad: `corregir_cabecera_recepcion` no rechaza una corrección
    -- sin cambios (a diferencia de la de línea, que desde la 034 sí). Se avisa
    -- igual: alguien invocó una corrección y eso es lo que hay que contar.
    ls := ls || array['Cambios: ninguno (solo queda registrado el motivo)'];
  else
    select array_agg(format('%s: %s → %s',
             e->>'campo',
             coalesce(nullif(e->>'antes', ''), '(vacío)'),
             coalesce(nullif(e->>'despues', ''), '(vacío)')) order by ord)
      into extra
      from jsonb_array_elements(p_cambios) with ordinality as x(e, ord);
    ls := ls || coalesce(extra, array[]::text[]);
  end if;

  insert into public.avisos_correccion
    (tenant_id, rpc, entidad, entidad_id, referencia, motivo, cambios,
     autor_perfil_id, autor_nombre, canal, titulo, lineas)
  values
    (t, p_rpc, p_entidad, p_entidad_id,
     coalesce(nullif(trim(p_referencia), ''), '(sin referencia)'),
     trim(p_motivo), coalesce(p_cambios, '[]'::jsonb),
     p_perfil, autor, p_canal,
     format('Corrección en Trazabilidad — %s', coalesce(obrador, 'obrador')),
     ls)
  returning id into id_nuevo;
  return id_nuevo;
end $$;

comment on function public.fn_encolar_aviso_correccion(text, text, uuid, text, text, jsonb, uuid, public.canal_captura) is
  '038: compone el aviso (qué/dónde/quién/motivo/antes→después) y lo encola en avisos_correccion, dentro de la transacción de la corrección.';

-- Sin `grant … to authenticated`: solo se llama desde dentro de una SECURITY
-- DEFINER, que ejecuta como el owner. El grant solo publicaría un endpoint
-- `/rpc/fn_encolar_aviso_correccion` de más en PostgREST — y este sí escribe,
-- así que el revoke no es higiene: es la puerta. Mismo criterio que `fn_audit`.
revoke execute on function public.fn_encolar_aviso_correccion(text, text, uuid, text, text, jsonb, uuid, public.canal_captura) from public, anon, authenticated;
grant execute on function public.fn_encolar_aviso_correccion(text, text, uuid, text, text, jsonb, uuid, public.canal_captura) to service_role;

-- ---------- C — Lo que usa la Edge Function (service_role) ----------
-- ⚠ ESTA FUNCIÓN RESERVA, NO SOLO LEE — y por eso es `volatile` y no `stable`.
-- Lo pidió la revisión de Rosi sobre este PR: dos barridos simultáneos leían la
-- misma cola y mandaban los mismos avisos dos veces (el duplicado se cazaba en
-- `srv_marcar_*`, o sea DESPUÉS de que a Javi le hubiera sonado el móvil dos
-- veces). Aquí se cierra con el patrón canónico de outbox:
--
--   1. `for update skip locked` sobre los candidatos: dos barridos a la vez NO
--      esperan y NO se pisan, se reparten la cola. `skip locked` y no `nowait`
--      porque el segundo barrido tiene trabajo útil que hacer con el resto.
--   2. un `update` que escribe `reclamado_en = now()`. Esto es lo que hace que
--      la reserva SOBREVIVA al final de la transacción: el lock de (1) se
--      suelta en cuanto PostgREST devuelve, mucho antes del `fetch` al panel.
--
-- ---------- NADA SE ENTIERRA: BACKOFF, NO TOPE ----------
-- ⚠ La primera versión de este arreglo tenía un tope duro (`intentos < 5`) y
-- la revisión de `calidad-seguridad` lo tumbó con razón: **cambiaba un fallo
-- recuperable por uno que no lo era**. Un 4xx SISTÉMICO (token del panel
-- rotado → 401/403, o un 400 porque el panel cambie el contrato del cuerpo)
-- quema un intento de los 20 avisos de la tanda EN UNA SOLA PASADA, así que
-- cinco correcciones dejaban la cola entera por encima del tope — y de ahí no
-- salía: `DELETE` está prohibido por trigger, `srv_marcar_*` solo incrementa y
-- ninguna RPC baja el contador. Antes de este PR no había tope: un canal roto
-- causaba inanición (nada nuevo salía), pero **nada se perdía**; arreglado el
-- canal, la cola se vaciaba. Y el aviso es «el CONTRAPESO» de dejar que una
-- operadora corrija registros de compliance: perderlo es perder el contrapeso.
--
-- Así que el freno es una ESPERA que crece, no una puerta que se cierra:
--   · `reclamado_en` pasa a significar «cuándo se tocó por última vez» (lo
--     escribe la reserva y lo deja puesto el intento fallido);
--   · un aviso vuelve a ser candidato cuando pasa `5 min × intentos`, con un
--     suelo de 5 min (que es la reserva) y un techo de 1 hora.
--
-- ---------- POR QUÉ 5 MINUTOS Y NO 2, Y POR QUÉ ES UNA GARANTÍA ----------
-- La segunda revisión de Rosi: con la reserva en 2 min, un barrido LARGO podía
-- durar más que su propia reserva y entonces otro barrido re-reservaba un aviso
-- que el primero todavía tenía en la mano → **a Javi le suena el móvil dos veces
-- por la misma corrección**, que es justo lo que la reserva vino a evitar.
-- La aritmética, con los números del código (no inventados: `TOPE_POR_LLAMADA`
-- y `TIMEOUT_PANEL_MS` de `avisar-correccion/index.ts`):
--   20 avisos × 8 s de timeout por envío = 160 s > 120 s de reserva.
-- Y midiendo contra la plataforma, el problema era peor que eso: la
-- organización está en plan **free**, así que el límite de la Edge Function es
-- **150 s de wall clock** (y 150 s de «request idle timeout», que devuelve 504);
-- o sea que ese barrido de 160 s **no podía ni terminar**: el worker moría a
-- mitad dejando avisos reservados sin marcar.
-- Ahora la cadena de márgenes es esta, y cada eslabón es un número del código:
--   reserva 300 s  >  límite del worker 150 s  >  presupuesto del barrido 100 s
--   >  peor barrido esperable 10 × 8 s = 80 s
-- El eslabón que lo convierte en GARANTÍA y no en estimación es el segundo: un
-- barrido no puede seguir vivo más de 150 s porque la plataforma lo mata, así
-- que cuando otro puede re-reservar (300 s) el anterior está muerto con
-- certeza. Si algún día se pasa a plan de pago (400 s de wall clock), el que
-- sostiene el margen es el presupuesto de 100 s del propio barrido — por eso
-- está ahí y no solo en el tope de avisos.
-- El precio, dicho: un fallo aislado se reintenta 5 minutos después en vez de 2.
-- Resultado: un aviso con un 4xx permanente **no bloquea la ventana** (entre
-- reintento y reintento dejan pasar a los nuevos) y **no se pierde nunca**.
--
-- Y para que la insistencia no sea un silencio, la función cuenta los que ya
-- llevan `p_avisar_desde_intentos` fallos: eso sale en `insistentes` y la Edge
-- Function lo manda a Sentry. Es información, no un entierro.
--
-- `en_vuelo` son los que tiene reservados OTRO barrido —nunca los de esta
-- llamada, que ya van en `avisos`—: sin ese dato, un barrido que encuentra la
-- cola reservada por otro respondía `estado: 'nada_pendiente'` con 18 avisos
-- sin entregar en la tabla y sin que nada lo desmintiera (segundo hallazgo de
-- la misma revisión).
-- ⚠ Y una imprecisión suya, señalada por la revisión de la 2.ª vuelta: su `where`
-- es «no ha vencido su espera», así que mete en el mismo número dos cosas
-- distintas — los que otro barrido tiene de verdad en la mano y los que solo
-- están **esperando su reintento**. Al subir el suelo de 2 a 5 min, la ventana de
-- esa confusión se hace 2,5× más ancha. No cambia ninguna decisión (el estado
-- `reservados_en_vuelo` dice «hay cola que no puedo tocar ahora», que es cierto
-- en los dos casos) y separarlos pediría distinguir `intentos = 0` de
-- `intentos > 0` en el conteo. Dicho para que el número no se lea como más
-- preciso de lo que es.
create or replace function public.srv_avisos_correccion_pendientes(
  p_tenant                  uuid,
  p_limite                  integer default 10,
  p_avisar_desde_intentos   integer default 5)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  -- 10 por defecto y 25 de techo (antes 20 y 50): ver «POR QUÉ 5 MINUTOS» arriba
  -- — 25 × 8 s = 200 s ya no cabe en los 150 s del worker, así que pedir más que
  -- eso solo serviría para reservar avisos que este barrido no va a poder tocar.
  -- No es crítico que alguien pida 25 (el presupuesto del barrido para antes y
  -- los no procesados se quedan reservados, visibles en `en_vuelo`), pero el
  -- techo que invita a hacerlo mal no tiene por qué estar ahí.
  v_lim   integer  := least(greatest(coalesce(p_limite, 10), 1), 25);
  v_ruido integer  := least(greatest(coalesce(p_avisar_desde_intentos, 5), 1), 50);
  v_base  interval := interval '5 minutes';   -- suelo = la reserva (ver cabecera)
  v_techo interval := interval '1 hour';      -- techo del backoff
  v_av    jsonb;
  v_insis integer;
  v_vuelo integer;
  v_mios  uuid[];
begin
  -- `fn_audit` falla cerrado sin `app.canal`; reservar es operación de sistema.
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.rpc', 'reclamar_aviso_correccion', true);

  with candidatos as (
    select id
      from public.avisos_correccion
     where tenant_id = p_tenant
       and enviado_en is null
       -- Backoff: `intentos = 0` da el suelo (la reserva de 5 min), y cada
       -- fallo lo alarga. `greatest`/`least` acotan por los dos lados.
       -- Que el suelo y la reserva sean el MISMO número no es casualidad ni
       -- pereza: la espera mínima tiene que superar el peor barrido en los dos
       -- casos. Un aviso con 1 intento también puede estar «en la mano» de un
       -- barrido vivo (el contador sube al marcar, o sea DESPUÉS de entregar),
       -- así que separar los dos valores reabriría el duplicado por el lado del
       -- reintento.
       and (reclamado_en is null
            or reclamado_en < now() - least(greatest(v_base, v_base * intentos), v_techo))
     -- `, id` no es decoración: `creado_en` tiene `default now()`, y `now()`
     -- es CONSTANTE dentro de una transacción, así que dos avisos nacidos
     -- en la misma empatan y el orden quedaba al azar. Lo destapó un test
     -- de esta misma rama, no una relectura.
     order by creado_en, id
     limit v_lim
     for update skip locked
  ), reservados as (
    update public.avisos_correccion a
       set reclamado_en = now()
      from candidatos c
     where a.id = c.id
    returning a.id, a.titulo, a.lineas, a.creado_en, a.intentos
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'titulo', r.titulo, 'lineas', r.lineas,
           'creado_en', r.creado_en, 'intentos', r.intentos)
           order by r.creado_en, r.id), '[]'::jsonb),
         coalesce(array_agg(r.id), '{}'::uuid[])
    into v_av, v_mios
    from reservados r;

  -- Los que insisten en fallar (no se abandonan: se cuentan para que se vea).
  select count(*) into v_insis
    from public.avisos_correccion
   where tenant_id = p_tenant and enviado_en is null and intentos >= v_ruido;

  -- Los que están en manos de OTRO barrido ahora mismo. Si la cola «sale
  -- vacía» pero esto es > 0, no es que no haya nada: es que lo tiene otro.
  -- ⚠ `not (id = any(v_mios))` no es defensivo, es la definición: el conteo
  -- corre DESPUÉS del `update`, así que sin excluir lo que acabo de reservar
  -- yo, un barrido normal se contaba a sí mismo y la Edge Function registraba
  -- «pendientes: 5, en_vuelo: 6» — un número que invita a buscar un barrido
  -- ajeno que no existe. Con el array vacío la condición es `not false`, así
  -- que la llamada que no reserva nada sigue viendo a los demás.
  select count(*) into v_vuelo
    from public.avisos_correccion
   where tenant_id = p_tenant and enviado_en is null
     and reclamado_en is not null
     and reclamado_en >= now() - least(greatest(v_base, v_base * intentos), v_techo)
     and not (id = any(v_mios));

  perform set_config('app.rpc', '', true);
  return jsonb_build_object(
    'avisos', v_av,
    'insistentes', v_insis,
    'en_vuelo', v_vuelo,
    'avisar_desde_intentos', v_ruido);
end $$;

comment on function public.srv_avisos_correccion_pendientes(uuid, integer, integer) is
  '038: RESERVA y devuelve los avisos sin entregar de un obrador (los más viejos primero), con backoff por intentos — nada se abandona nunca. Devuelve además cuántos insisten en fallar y cuántos tiene OTRO barrido en vuelo (nunca los de esta llamada). Escribe reclamado_en: dos barridos a la vez se reparten la cola en vez de duplicar avisos. Solo service_role (la llama avisar-correccion).';

create or replace function public.srv_marcar_aviso_correccion(
  p_aviso_id uuid,
  p_tenant   uuid,
  p_ok       boolean,
  p_error    text default null)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare tocadas integer;
begin
  -- `app.canal`: `fn_audit` falla cerrado sin él. Marcar la entrega es una
  -- operación de sistema, nunca una acción humana → 'sistema' (autor NULL legal).
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.rpc', 'marcar_aviso_correccion', true);
  -- Tenant explícito aunque la Edge Function solo maneje ids que le dio
  -- `srv_avisos_correccion_pendientes`: convención D22 (toda fila tocada se
  -- valida por tenant a mano, porque el owner salta el RLS).
  update public.avisos_correccion
     set enviado_en   = case when p_ok then now() else enviado_en end,
         intentos     = intentos + 1,
         ultimo_error = case when p_ok then null else left(coalesce(p_error, 'sin detalle'), 500) end,
         -- ⚠ Un fallo NO libera la reserva: la SELLA con la hora del intento.
         -- `reclamado_en` significa «cuándo se tocó por última vez», y es de
         -- donde sale el backoff de `srv_avisos_correccion_pendientes`.
         -- Liberarla (como hacía la primera versión de este arreglo) obligaba a
         -- frenar con un tope duro de intentos, y ese tope enterraba el aviso
         -- para siempre. Con el backoff el reintento llega más tarde, pero
         -- llega.
         --
         -- Y se pone `now()` en vez de dejar la hora de la RESERVA, por dos
         -- motivos: (a) el backoff tiene que contar desde el intento, no desde
         -- que se cogió el aviso —si no, un barrido lento regalaría espera—, y
         -- (b) si alguien marca un fallo SIN haber reservado (hoy no pasa: la
         -- Edge Function siempre reserva primero), dejarlo en NULL dejaría el
         -- backoff sin punto de partida y el aviso se reintentaría en bucle.
         -- Lo segundo lo destapó un test, no una relectura.
         reclamado_en = case when p_ok then reclamado_en else now() end
   where id = p_aviso_id and tenant_id = p_tenant and enviado_en is null;
  get diagnostics tocadas = row_count;
  perform set_config('app.rpc', '', true);
  return tocadas = 1;
end $$;

comment on function public.srv_marcar_aviso_correccion(uuid, uuid, boolean, text) is
  '038: marca un aviso como entregado (o cuenta el intento fallido). Devuelve false si no era suyo o ya estaba entregado — que es la red contra el aviso duplicado.';

-- ⚠ La firma gana un tercer argumento, así que `create or replace` NO sustituye
-- a la de 2 argumentos: habría que borrarla. No hace falta, porque esta
-- migración todavía no se ha aplicado en producción (la versión de 2 argumentos
-- no existe en ninguna base real). Si algún día hay que replantear esto sobre
-- una base que ya la tenga, el `drop function ... (uuid, integer)` va primero.
revoke execute on function public.srv_avisos_correccion_pendientes(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.srv_avisos_correccion_pendientes(uuid, integer, integer) to service_role;
revoke execute on function public.srv_marcar_aviso_correccion(uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.srv_marcar_aviso_correccion(uuid, uuid, boolean, text) to service_role;

-- ============================================================
-- D — Las tres RPC, con el aviso encolado dentro de su transacción.
--
-- ⚠ CÓMO SE DERIVARON ESTOS TRES CUERPOS, porque la 035 pagó por no decirlo:
-- no se copiaron de memoria ni de una versión vieja. Se extrajeron del estado
-- VIGENTE de cada una —la **008** para la cabecera, la **035** para la línea y
-- la **036** (de esta misma rama, que corre antes) para las fechas de lote— y
-- se les añadió lo marcado `038`. Comprobado por diff antes de commitear: en
-- `corregir_linea_recepcion` y `corregir_fechas_lote` el delta es solo
-- AÑADIDOS (cero líneas quitadas o modificadas); en la cabecera hay cinco
-- líneas tocadas y son las que había que tocar — el `declare` de una línea se
-- abre para declarar las variables nuevas, y los cuatro `coalesce(p_x, x)` que
-- iban EN LÍNEA dentro del `update` pasan a variables calculadas justo antes,
-- porque en línea no hay forma de comparar el antes con el después.
--
-- ⚠ Y ESO, TAL CUAL, NO ERA INOCUO. La primera versión de esta cabecera decía
-- «el valor escrito es byte a byte el mismo: nada toca la fila en medio». Lo
-- cazó la revisión de Rosi sobre este PR y era falso en concurrencia: el
-- `coalesce(p_x, x)` EN LÍNEA leía la fila en el instante del UPDATE (en READ
-- COMMITTED, tras esperar el lock, Postgres RE-EVALÚA la fila con EvalPlanQual),
-- mientras que la variable precalculada congela lo que se leyó ANTES. Dos
-- correcciones simultáneas de campos distintos de la misma cabecera —una la
-- fecha, otra el proveedor— se pisaban: la segunda escribía el valor VIEJO del
-- campo que la primera acababa de cambiar, y además avisaba a Javi de un «antes»
-- que ya no era el vigente. O sea: pasar el `coalesce` a variable INTRODUCÍA una
-- pérdida de actualización que la versión en línea no tenía.
-- Se arregla con `for update` en la lectura de la recepción (ver abajo), que es
-- además el hueco que la 035 dejó abierto: arregló el UPDATE perdido en cinco
-- RPC y ésta no estaba entre ellas porque no la redeclaraba.
-- `for update` y no `for share`: esta función ESCRIBE la recepción.
--
-- Lo que NO cambia en ninguna de las tres: la firma, el JSON de vuelta, el orden
-- de los locks (035/036) ni el informe de impacto. Un cliente existente no se
-- enterará de esta migración salvo porque a Javi le suene el móvil.
--
-- ⚠ SALVO UN CAMBIO DE CONTRATO, dicho en voz alta porque es el único: la
-- cabecera y las fechas de lote ganan el error `canal_no_permitido` que la línea
-- ya tenía (034). Quien llame con `p_canal` distinto de `'web'` **desde una
-- sesión de navegador** ahora recibe ese error en vez de que le cuele. Medido
-- que no hay ningún llamante legítimo así (ver el comentario del veto, dentro de
-- cada función), pero un contrato que cambia se escribe, no se deduce.
--
-- Si encolar el aviso FALLA, la corrección se cae con él. Es deliberado y es
-- el precio del outbox transaccional: un `insert` en una tabla propia, sin red
-- de por medio, solo puede fallar por un bug nuestro o por la BD caída, y en
-- los dos casos abortar es mejor que escribir una corrección de compliance que
-- nadie va a ver. La degradación con gracia está donde sí hay red: en la Edge
-- Function, que nunca toca la corrección.
-- ============================================================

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

-- ---------- Grants y comentarios (se repiten: `create or replace` los
-- conserva, pero dejarlos escritos hace la migración reproducible) ----------
revoke execute on function
  public.corregir_cabecera_recepcion(uuid, text, uuid, date, boolean, text, public.canal_captura)
from public, anon;
grant execute on function
  public.corregir_cabecera_recepcion(uuid, text, uuid, date, boolean, text, public.canal_captura)
to authenticated, service_role;
revoke execute on function
  public.corregir_linea_recepcion(uuid, text, uuid, text, date, numeric, text, public.canal_captura)
from public, anon;
grant execute on function
  public.corregir_linea_recepcion(uuid, text, uuid, text, date, numeric, text, public.canal_captura)
to authenticated, service_role;
revoke execute on function
  public.corregir_fechas_lote(uuid, date, date, text, public.canal_captura)
from public, anon;
grant execute on function
  public.corregir_fechas_lote(uuid, date, date, text, public.canal_captura)
to authenticated, service_role;

comment on function public.corregir_cabecera_recepcion(uuid, text, uuid, date, boolean, text, public.canal_captura) is
  'T29 (038): corrección auditada de la cabecera de un albarán confirmado. Encola el aviso a Javi en la misma transacción.';
comment on function public.corregir_linea_recepcion(uuid, text, uuid, text, date, numeric, text, public.canal_captura) is
  'T29 (endurecida 034, reordenada 035, avisada 038): línea + lote corregidos por fila nueva enlazada (nada se borra), con el aviso a Javi encolado en la misma transacción.';
comment on function public.corregir_fechas_lote(uuid, date, date, text, public.canal_captura) is
  'T29 (036 + 038): corrección auditada del ciclo de vida del lote, con otro_lote_abierto tipado también en la carrera y el aviso a Javi encolado en la misma transacción.';

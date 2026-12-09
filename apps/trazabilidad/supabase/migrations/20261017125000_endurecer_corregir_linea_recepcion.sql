-- ============================================================
-- 034 — ENDURECER `corregir_linea_recepcion` (T29).
--
-- Origen: revisión de seguridad de Rosi sobre el PR #106 (merge e1d578f), que
-- expuso esta RPC en la pantalla de Lotes para que Elena pudiera arreglar una
-- caducidad mal teclada (Sentry VYNIA-GESTION-PEDIDOS-1S / issue 153891837).
-- El #106 se mergeó SIN la migración aditiva que la revisión pedía; esto es esa
-- migración. Orden de Javi del 17-oct-2026, vía Don Aurelio.
--
-- Puramente ADITIVA: `create or replace` de la función + una tabla nueva que
-- ninguna tabla existente referencia. No se toca ni una migración anterior, ni
-- el motor, ni el informe, ni el esquema de `recepcion_lineas`/`lotes`. Nada se
-- borra: restricción #2 (registros de compliance inmutables).
--
-- QUÉ SE MIDIÓ ANTES DE ESCRIBIR, porque dos de los siete puntos del encargo se
-- apoyaban en premisas que NO se sostienen (y decirlo es parte del trabajo):
--
--   (1) «rechazar líneas anuladas» → YA ESTABA HECHO. La versión vigente de la
--       función no es la de la 008 (`20260707190000_alta_temperatura_correccion`)
--       sino la de la **030** (`20260911100000_anular_recepcion_y_lineas`, línea
--       588), que ya corta con el código tipado `linea_quitada:`. Aquí solo se
--       conserva. Si la revisión miró la 008, miró una versión muerta.
--       (La primera versión de esta cabecera las llamaba «020» y «026»: dos
--       números equivocados, y una cita con el número mal manda a quien la siga
--       al fichero que no es. Cada migración se autodeclara en su cabecera.)
--
--   (3) «comprobar rol y perfil activo como las demás RPC de compliance» → NO
--       hay «las demás»: `grep` de `rol = 'admin'` / `rol in (` sobre las 40
--       migraciones da CERO. Ninguna RPC del repo comprueba el rol, y ninguna
--       comprueba `perfiles.activo`.
--       ⚠ Matiz que la primera versión de esta cabecera se dejó, y lo cazó la
--       revisión: «ninguna comprueba `activo`» vale para las RPC, NO para el
--       repo. Tres Edge Functions ya lo hacen (`extraer-documento:164`,
--       `extraer-receta:87`, `extraer-ficha:107`) y devuelven `sin_perfil`.
--       Consecuencia que esto deja abierta: hay DOS códigos para la misma
--       condición según por dónde entres (`sin_perfil` por la Edge Function,
--       `perfil_inactivo` por aquí). Refuerza la propuesta de abajo de subirlo
--       a `fn_rpc_contexto`, que unificaría los dos.
--       Lo que se hace aquí, en consecuencia:
--         · `perfiles.activo` SÍ se comprueba. Es una laguna real y no quita
--           permiso a nadie legítimo: un perfil desactivado no debe poder
--           escribir en un registro de compliance. Se hace DENTRO de esta
--           función y no en `fn_rpc_contexto` a propósito — ahí cambiaría de
--           golpe el comportamiento de las ~20 RPC y del bot, que es más ancho
--           que este encargo. Propuesta para Javi, no ejecutada: subirlo a
--           `fn_rpc_contexto` con su propia migración y su propia suite.
--         · el ROL **no** se exige. Elena es `operadora` (el enum es
--           'admin'|'operadora' y el default es 'operadora'): exigir 'admin'
--           aquí le quitaría la pantalla que el #106 acaba de darle para
--           arreglar sus propios errores de tecleo. Eso es una decisión de
--           producto de Javi, no un endurecimiento de seguridad, y no se toma
--           desde una rutina.
--
-- Lo que sí faltaba y se añade (2, 4, 5, 6):
--   (2) `for update` sobre la línea: dos correcciones simultáneas de la misma
--       línea podían leer las dos `corregida_por is null`, insertar las dos su
--       fila nueva y BIFURCAR la cadena — dos cabezas vivas, y «cuál es el
--       valor vigente» deja de tener respuesta. `fn_lote_cabeza` recorre por
--       `corregido_por`, así que una bifurcación en lotes la deja eligiendo
--       una rama al azar. El `for update` serializa la segunda transacción,
--       que al continuar ve `corregida_por` puesto y sale por `linea_corregida`.
--   (4) el canal — y ⚠ LO QUE ESTO **NO** CIERRA, que importa tanto como lo que
--       cierra: se arregla en ESTA RPC y solo en esta. Las otras ~20 siguen
--       aceptando el canal que les manden desde un JWT de `authenticated`,
--       incluidas RPC de compliance: la revisión lo reprodujo con
--       `quitar_linea_recepcion`, que anula una línea de un albarán confirmado
--       y aceptó `p_canal => 'sistema'` sin pestañear, dejando `audit_log` con
--       canal «sistema». Igual `abrir_lote`, `confirmar_recepcion`,
--       `registrar_appcc`, `fijar_informe`… Son 61 apariciones de `p_canal` en
--       24 migraciones y la única que valida es esta. **O sea que el canal
--       NO es de fiar todavía**, y quien lea esta cabecera no debe salir
--       pensando lo contrario.
--       Propuesta para Javi, no ejecutada aquí: meterlo en
--       `fn_rpc_contexto(p_canal)`, el embudo que ya llaman todas con el canal
--       en la mano. Al contrario que `perfiles.activo` (que ahí QUITARÍA
--       permiso a quien hoy lo tiene, y por eso no se toca), el canal solo
--       aprieta un valor que ningún cliente legítimo manda — medido. Es una
--       decisión distinta y merece su propia migración y su propia suite.
--       El detalle de por qué hacía falta:
--       (`p_canal: 'web'` en `apps/web/src/lib/rpcs.ts`), y nada lo validaba.
--       Con la clave publicable y un JWT propio se podía mandar `'sistema'` y
--       la corrección quedaba en `audit_log` como si la hubiera hecho el
--       sistema. No se puede dejar de aceptar el parámetro sin romper el
--       contrato del bot y de los tests, así que se valida por el ROL DE BD
--       del invocador: desde `authenticated` (toda petición del navegador),
--       'sistema' se rechaza. `service_role` (bot, Edge Functions) y los tests
--       (postgres) siguen pudiendo.
--   (5) tres validaciones de contenido:
--       · el motivo: `trim <> ''` dejaba pasar «.». Ahora exige 3 caracteres y
--         al menos una LETRA. El 3 no se inventa aquí: es el umbral que ya
--         eligió el producto en el #106 (`ListaLotes.tsx`, el `disabled` del
--         botón: `motivoCorreccion.trim().length < 3`). Poner 4 en la BD
--         habría creado el peor fallo posible — la UI habilita el botón,
--         Elena escribe «mal», pulsa, y la BD se lo rechaza después. Lo que
--         añade la BD sobre la UI es la LETRA, que es lo que de verdad caza
--         «.», «...», «----» y «1234».
--       · la caducidad: el tipo `date` ya valida el formato, así que lo que
--         queda por cazar es el error de TECLEO que originó la feature —
--         equivocarse en el año. Rango ±10 años sobre hoy. No se exige que sea
--         posterior a la recepción: un proveedor puede entregar algo ya
--         caducado y eso hay que poder registrarlo.
--       · corrección sin cambios: si ningún campo cambia, antes se insertaba
--         igualmente una fila nueva y se marcaba la vieja. En una tabla
--         inmutable eso es basura permanente que además mueve la cabeza de
--         cadena sin motivo. Ahora `correccion_sin_cambios`.
--   (6) el informe de impacto se GUARDA, no solo se devuelve. Antes vivía en
--       la respuesta HTTP: si Elena cerraba la pestaña, la lista de informes
--       fijados que dejaban de cuadrar se perdía y no quedaba en ninguna
--       parte. Tabla nueva `correcciones_impacto`, append-only, por tenant.
--       ⚠ Hasta dónde llega, dicho sin adornos: NADA la lee todavía
--       (`grep correcciones_impacto apps/web supabase/functions` → 0), así que
--       el dato queda a salvo para quien tenga SQL, no en una pantalla para
--       Elena. Persistirlo era lo que faltaba; la superficie que lo muestre es
--       trabajo aparte.
--       Y se le añade lo que le faltaba: el informe fijado del DÍA DE LA
--       RECEPCIÓN. El cálculo viejo solo mira el rango
--       [fecha_apertura, fecha_agotamiento] del lote, así que un lote que
--       nunca se abrió daba `informes_fijados_afectados: []` — y el informe de
--       ese día sí lista la recepción y sus líneas, o sea que sí queda
--       desalineado.
--
--   (7) «comprobar si trazabilidad_produccion y las asignaciones manuales
--       siguen a corregido_por, y documentarlo» → MEDIDO: sí lo siguen, en los
--       cinco puntos donde el motor resuelve un lote. No hay nada que arreglar
--       y por eso no se toca el motor:
--         · override único      → `fn_lote_json(fn_lote_cabeza(overrides[1]))`
--         · vigencia del override→ `where l.id = fn_lote_cabeza(overrides[1])`
--         · override ambiguo    → `fn_lote_cabeza(o)` por candidato
--         · elaboraciones       → `fn_lote_cabeza(el.lote_id)` (2 sitios)
--           (todos en 20260707140000_motor_trazabilidad.sql)
--         · sin override        → `lote_vigente` filtra `corregido_por is null`
--           (20260911100000, que además añadió `rl.anulada_en is null`)
--       `fn_lote_cabeza` recorre la cadena con tope de 64 saltos y revienta si
--       detecta ciclo.
--
-- DOS ARREGLOS QUE SALEN DE PASO Y NO ESTABAN EN EL ENCARGO (los encontró la
-- revisión leyendo el diff; se escriben aquí porque un arreglo que nadie anuncia
-- es un arreglo que nadie sabe que tiene):
--   · **Fuga cross-tenant en `informes_fijados_afectados`.** La versión 030
--     leía `public.informes_generados` SIN filtro de tenant, y esto es una
--     `security definer`: el owner salta el RLS, así que la lista podía incluir
--     informes de OTRO obrador. Verificado sobre el fichero de la 030: su
--     `from public.informes_generados ig` no tiene ninguna cláusula de tenant.
--     Aquí va `ig.tenant_id = t`.
--   · **Perfil activo de otro obrador.** El `and tenant_id = t` del chequeo de
--     perfil corta además un perfil activo que pertenece a otro obrador, algo
--     que `fn_rpc_contexto` nunca comprobó. El mensaje (`perfil_inactivo`) no
--     describe bien ese caso, pero lo bloquea. Las asignaciones manuales (`produccion_lotes`) guardan
--       el `lote_id` VIEJO para siempre — y es correcto: la fila es el registro
--       histórico de lo que se decidió aquel día, y la resolución a la cabeza
--       de cadena se hace en lectura. El test (T29e) ya cubría este camino.
--       ⚠ Lo que esto apoya, y es justo el valor del punto (2): el motor
--       depende de que la cadena sea LINEAL. Sin `for update` podía no serlo.
-- ============================================================

-- ---------- A — Dónde se guarda el impacto ----------
create table public.correcciones_impacto (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id),
  rpc                text not null,                -- qué corrección lo generó
  linea_original     uuid references public.recepcion_lineas(id),
  linea_nueva        uuid references public.recepcion_lineas(id),
  lote_original      uuid references public.lotes(id),
  lote_nuevo         uuid references public.lotes(id),
  motivo             text not null,
  impacto            jsonb not null,               -- el informe íntegro, tal cual se devolvió
  autor_perfil_id    uuid references public.perfiles(id),
  canal              public.canal_captura not null,
  creado_en          timestamptz not null default now(),
  check (canal = 'sistema' or autor_perfil_id is not null)  -- toda acción humana lleva persona (§7)
);

comment on table public.correcciones_impacto is
  'T29: informe de impacto de cada corrección de compliance, persistido. Antes solo viajaba en la respuesta HTTP y se perdía al cerrar la pestaña.';

create index correcciones_impacto_tenant_fecha
  on public.correcciones_impacto (tenant_id, creado_en desc);
create index correcciones_impacto_linea
  on public.correcciones_impacto (linea_original);
-- Las otras cuatro FK, por el mismo criterio del bloque B
-- de `20260924100000_perf_rls_indices.sql` («índices en FKs de tablas que
-- crecen sin fin»): sin ellos `get_advisors`
-- los saca como lint, y «qué correcciones tocaron este lote» es justo la
-- pregunta que se le hará a esta tabla.
create index correcciones_impacto_linea_nueva on public.correcciones_impacto (linea_nueva);
create index correcciones_impacto_lote on public.correcciones_impacto (lote_original);
create index correcciones_impacto_lote_nuevo on public.correcciones_impacto (lote_nuevo);
create index correcciones_impacto_autor on public.correcciones_impacto (autor_perfil_id);

-- ---------- RLS (restricción #1) ----------
alter table public.correcciones_impacto enable row level security;
create policy aislamiento_tenant on public.correcciones_impacto
  for all
  using (tenant_id = (select public.current_tenant_id()))
  with check (tenant_id = (select public.current_tenant_id()));

-- ---------- Grants ----------
-- ⚠ El REVOKE va primero y no es decorativo: Supabase tiene un
-- `alter default privileges ... grant all on tables to anon, authenticated`
-- sobre `public`, así que toda tabla NUEVA nace con INSERT/UPDATE/DELETE para
-- cualquier sesión del tenant. El `revoke all` de la 001 solo cubrió las tablas
-- que existían entonces. Mismo criterio y mismo comentario que `registros_appcc`
-- en la 029 y `fichas_tecnicas` en la 019.
revoke all on public.correcciones_impacto from anon, authenticated;
grant all on public.correcciones_impacto to service_role;
-- Lectura bajo RLS; ni un grant de escritura para `authenticated`: quien fije
-- `app.rpc` a mano debe fallar por PERMISOS, no solo por trigger (criterio D6).
grant select on public.correcciones_impacto to authenticated;

-- ---------- Triggers ----------
create trigger trg_audit after insert or update or delete on public.correcciones_impacto
  for each row execute function public.fn_audit();
create trigger trg_ao before update or delete on public.correcciones_impacto
  for each row execute function public.fn_append_only();
create trigger trg_solo_rpc before insert on public.correcciones_impacto
  for each row execute function public.fn_insert_solo_rpc('corregir_recepcion_confirmada');

-- ---------- A.2 — La cadena de correcciones, LINEAL por construcción ----------
-- Hallazgo de esta sesión, no pedido en el encargo pero de la misma familia que
-- el punto (2): `recetas` (**031**, `corregir_receta_validada`) y
-- `registros_appcc` (029) protegen su cadena de correcciones con un índice único
-- parcial sobre `corrige_a`, y `recepcion_lineas` y `lotes` NO lo tienen — justo
-- las dos tablas que el #106 acaba de exponer a la web.
-- Medido con precisión, porque la primera versión de esta cabecera decía «4
-- índices con corrige_a» y eso era cierto al pie de la letra y engañoso al
-- usarlo: son 4 definiciones que MENCIONAN `corrige_a`, pero dos
-- (`recetas_nombre_vigente`, `recetas_slug_vigente`) son índices sobre
-- `(tenant_id, nombre)`/`(tenant_id, slug)`. Guardas de cadena hay **2**, y la
-- de `recetas` es más laxa a propósito (`and validada_en is null and activa`:
-- permite reintentar tras descartar un borrador). Aquí va
-- `where corrige_a is not null` a secas, que es lo correcto para estas dos
-- tablas porque no tienen borrador intermedio — pero «las otras ya lo tenían
-- igual» no habría sido exacto.
--
-- El `for update` serializa, pero el índice hace la bifurcación IMPOSIBLE
-- aunque mañana alguien abra otra vía de escritura o relaje el lock. Es la
-- diferencia entre «ahora mismo no puede pasar» y «no puede pasar»: el motor
-- (`fn_lote_cabeza`) recorre la cadena asumiendo que es lineal y, si hubiera dos
-- hijos, elegiría una rama sin decirlo.
--
-- ⚠ ANTES DE APLICAR EN PRODUCCIÓN: si ya existiera una cadena bifurcada, el
-- `create unique index` falla — y es lo correcto, porque esa bifurcación habría
-- que resolverla a mano antes (nada se borra: restricción #2). El bloque de
-- abajo la busca primero y aborta con un mensaje que dice QUÉ filas revisar, en
-- vez de dejar al operador con un «duplicate key value» sin contexto.
do $$
declare bifurcadas text;
begin
  select string_agg(format('recepcion_lineas.corrige_a=%s (%s hijos)', corrige_a, n), '; ')
    into bifurcadas
    from (select corrige_a, count(*) n from public.recepcion_lineas
           where corrige_a is not null group by corrige_a having count(*) > 1) x;
  if bifurcadas is not null then
    raise exception 'cadena_bifurcada: hay correcciones de línea ramificadas; resuélvelas a mano antes de aplicar esta migración → %', bifurcadas;
  end if;
  select string_agg(format('lotes.corrige_a=%s (%s hijos)', corrige_a, n), '; ')
    into bifurcadas
    from (select corrige_a, count(*) n from public.lotes
           where corrige_a is not null group by corrige_a having count(*) > 1) x;
  if bifurcadas is not null then
    raise exception 'cadena_bifurcada: hay correcciones de lote ramificadas; resuélvelas a mano antes de aplicar esta migración → %', bifurcadas;
  end if;
end $$;

create unique index recepcion_lineas_una_correccion
  on public.recepcion_lineas (corrige_a) where corrige_a is not null;
create unique index lotes_una_correccion
  on public.lotes (corrige_a) where corrige_a is not null;

-- ---------- B — Motivo con contenido ----------
-- Separado en su propia función para que el umbral viva en UN sitio el día que
-- se quiera relajar o aplicar a las otras correcciones.
create or replace function public.fn_motivo_util(p_motivo text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(length(regexp_replace(trim(p_motivo), '\s+', ' ', 'g')), 0) >= 3
     and trim(p_motivo) ~ '[[:alpha:]]'
$$;

comment on function public.fn_motivo_util(text) is
  'T29: un motivo de corrección tiene que decir algo. «.» o «1234» no son motivos. Umbral: 3 caracteres (el mismo del botón de la UI) y al menos una letra.';

-- Sin `grant … to authenticated`: solo se llama desde dentro de una SECURITY
-- DEFINER, que ejecuta como el owner. El grant solo publicaría un endpoint
-- `/rpc/fn_motivo_util` de más en PostgREST. Mismo criterio que `fn_audit`.
revoke execute on function public.fn_motivo_util(text) from public, anon;
grant execute on function public.fn_motivo_util(text) to service_role;

-- ---------- C — El canal no lo decide quien llama ----------
-- `apps/web/src/lib/rpcs.ts` manda `p_canal: 'web'` en el CUERPO de la
-- petición, así que es texto del cliente. Con la clave publicable (que va en
-- el bundle, por diseño) y un JWT propio de usuario, se podía mandar
-- 'sistema' y la fila de `audit_log` quedaba con `canal = 'sistema'`: una
-- corrección hecha por una persona, registrada como si la hubiera hecho el
-- sistema. El `check (canal = 'sistema' or autor_perfil_id is not null)` de
-- `audit_log` no lo caza, porque `fn_rpc_contexto` siempre deja autor.
--
-- No se puede dejar de ACEPTAR el parámetro: lo pasan el bot, las Edge
-- Functions y las 23 suites. Así que se valida contra quién llama, y la señal
-- es el ROL DEL JWT, no `current_user`:
--   ⚠ dentro de una `security definer`, `current_user` es el OWNER de la
--   función (postgres), no el invocador — mirarlo ahí daría «postgres» para
--   TODAS las llamadas y la comprobación no detectaría nada. El claim `role`
--   lo firma Supabase con un secreto que el navegador no tiene, así que no es
--   falsificable desde el cliente. Misma familia de señal que `auth.uid()`,
--   que ya usan `current_tenant_id` y `fn_perfil_actual`.
-- Límite conocido: una llamada sin JWT (psql, los tests, un cron con conexión
-- directa) no se clasifica como navegador y puede declarar 'sistema'. Es
-- deliberado — ese es justamente el canal del bot y de los tests.
-- El `::jsonb` va guardado a propósito: PostgREST siempre pone JSON válido, así
-- que hoy no es alcanzable, pero esta es la PRIMERA sentencia de un camino de
-- escritura de compliance y un cast sin red ahí revienta con
-- `invalid input syntax for type json` en vez de denegar. Si los claims no son
-- un objeto, se devuelve '' y la comprobación de abajo trata la llamada como
-- «no es el navegador» — que es el lado seguro: un navegador SIEMPRE trae
-- claims válidos, así que un valor raro solo puede venir de otro camino.
create or replace function public.fn_rol_jwt()
returns text language plpgsql stable set search_path = '' as $$
declare crudo text; begin
  crudo := nullif(current_setting('request.jwt.claim.role', true), '');
  if crudo is not null then return crudo; end if;
  crudo := nullif(current_setting('request.jwt.claims', true), '');
  if crudo is null or crudo !~ '^\s*\{' then return ''; end if;
  begin
    return coalesce(crudo::jsonb ->> 'role', '');
  exception when others then return '';
  end;
end $$;

comment on function public.fn_rol_jwt() is
  'Rol del JWT de la petición (authenticated | service_role | anon | ""). En una SECURITY DEFINER, current_user es el owner y no sirve para saber quién llama.';

-- Sin `grant … to authenticated`, por lo mismo que `fn_motivo_util`.
revoke execute on function public.fn_rol_jwt() from public, anon;
grant execute on function public.fn_rol_jwt() to service_role;

-- ---------- D — La RPC endurecida ----------
-- Se conserva ÍNTEGRO el comportamiento que la pantalla del #106 ya usa: misma
-- firma (8 argumentos, mismos defaults), mismas claves en el JSON de vuelta
-- (`linea_original`, `linea_nueva`, `lote_original`, `lote_nuevo`, `impacto`
-- con sus tres listas). `ImpactoCorreccionLote` de `rpcs.ts` sigue casando sin
-- tocar una línea del cliente. Lo único que cambia para la web son RECHAZOS
-- nuevos, y los tres que puede provocar Elena llevan mensaje en su idioma.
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

  -- (2) Lock de la línea ANTES de comprobar su estado. Sin esto, dos
  -- correcciones simultáneas leen las dos `corregida_por is null` y la cadena
  -- se BIFURCA: dos cabezas vivas, y `fn_lote_cabeza` (que recorre por
  -- `corregido_por`) elige una rama al azar. Con el lock, la segunda espera y
  -- al continuar ve `corregida_por` puesto → sale por `linea_corregida`.
  select * into vieja from public.recepcion_lineas
   where id = p_linea_id and tenant_id = t
     for update;
  if not found then
    raise exception 'linea_no_encontrada: esa línea no existe en este obrador';
  end if;
  if vieja.corregida_por is not null then
    raise exception 'linea_corregida: esa línea ya fue corregida; opera sobre la vigente';
  end if;
  -- (1) Conservado de la 030: una línea ya quitada no se corrige.
  if vieja.anulada_en is not null then
    raise exception 'linea_quitada: ese producto se quitó del albarán; no hay nada que corregir';
  end if;
  select estado, fecha into est, fecha_recepcion
    from public.recepciones where id = vieja.recepcion_id;
  if est <> 'confirmada' then
    raise exception 'recepcion_no_confirmada: las líneas en borrador se editan directamente';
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
     for update;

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
    (t, 'corregir_linea_recepcion', vieja.id, linea_nueva, lote_viejo.id,
     lote_nuevo, p_motivo, impacto, perfil, p_canal);

  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object(
    'linea_original', vieja.id, 'linea_nueva', linea_nueva,
    'lote_original', lote_viejo.id, 'lote_nuevo', lote_nuevo,
    'impacto', impacto);
end $$;

-- ---------- Grants (idénticos a la 020; se repiten porque `create or
-- replace` conserva los privilegios, pero dejarlos escritos hace la migración
-- reproducible contra una BD en la que alguien los hubiera tocado) ----------
revoke execute on function
  public.corregir_linea_recepcion(uuid, text, uuid, text, date, numeric, text, public.canal_captura)
from public, anon;
grant execute on function
  public.corregir_linea_recepcion(uuid, text, uuid, text, date, numeric, text, public.canal_captura)
to authenticated, service_role;

comment on function public.corregir_linea_recepcion(uuid, text, uuid, text, date, numeric, text, public.canal_captura) is
  'T29 (endurecida 034): línea + lote corregidos por fila nueva enlazada (nada se borra), con lock de la línea para que la cadena no se bifurque, canal no falsificable desde el navegador, motivo y caducidad validados, corrección vacía rechazada, e informe de impacto devuelto Y persistido en correcciones_impacto.';

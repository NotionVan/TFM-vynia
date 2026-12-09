-- ============================================================
-- 040 — El veto de canal sube al embudo: UNA vez para las 36 RPC.
--
-- Encargo de Javi del 17-oct-2026, vía Don Aurelio
-- (GROK-20261017-1927-traza-111-veto-canal), a partir del hallazgo que la 3.ª
-- revisión de Rosi dejó por escrito sobre el PR #111.
--
-- EL AGUJERO, dicho sin adornos. La 034 puso el veto de canal dentro de
-- `corregir_linea_recepcion` y la 038 lo copió en otras dos. Son **3 de las 36**
-- RPC `security definer` que reciben `p_canal` y que `authenticated` puede
-- ejecutar: desde la consola del navegador, con la sesión de Elena, se podía
-- llamar a cualquiera de las otras **33** declarando `p_canal => 'bot'` o
-- `'sistema'`, y el apunte quedaba en `audit_log` firmado con un canal que no
-- era el real — indistinguible de uno hecho por Telegram. Entre esas 33, sin
-- veto hasta hoy: `registrar_appcc`, `confirmar_recepcion`, `anular_recepcion`,
-- `quitar_linea_recepcion`, `abrir_lote`, `agotar_lote`, `cerrar_dia_produccion`,
-- `fijar_informe`, `validar_receta`… o sea registros de compliance, que es
-- justo donde la restricción #2 del CLAUDE.md exige saber quién hizo qué.
-- Es OWASP A01 (control de acceso roto) con efecto en A09 (el registro miente
-- sobre su propio origen).
--
-- La 034 ya dejó esta migración propuesta y no hecha, en
-- `docs/contrato-rpcs-lotes.md`: «El sitio donde se cerrarían todas de golpe es
-- `fn_rpc_contexto(p_canal)` … queda propuesto y no hecho». Esta es esa.
--
-- POR QUÉ AQUÍ Y NO EN 33 SITIOS: `fn_rpc_contexto` ya recibe `p_canal` y hasta
-- hoy **no lo mira** (lo recibía solo por simetría de firma). Un único
-- `create or replace` cierra las 33 sin tocar el cuerpo de ninguna RPC, que es
-- lo que hace este cambio pequeño y revisable en lugar de un diff de 33
-- funciones donde cualquiera se cuela.
--
-- ---------- LO QUE SE MIDIÓ ANTES DE ESCRIBIRLO ----------
-- Dos recuentos independientes, no uno:
--   · **36 RPC** vigentes llaman a `fn_rpc_contexto`, y las 36 son
--     `security definer`. El PR #111 las contó en producción; aquí se
--     recontaron parseando los 46 ficheros de `migrations/` (definición
--     vigente = último `create or replace` por orden de fichero). Mismo número.
--   · **Las 36 llaman al embudo ANTES de cualquier escritura.** Comprobado por
--     dos caminos: posición relativa de la llamada frente a la primera
--     `insert`/`update`/`delete` del cuerpo (las dos más justas son
--     `descartar_ficha`, 149 vs 152, y `fijar_informe`, 399 vs 408), y lectura
--     de lo que se ejecuta entre el `begin` y la llamada: en 33 es solo
--     `perform set_config('app.canal', p_canal::text, true)` y en las 3 de la
--     038, su veto propio y ese mismo `set_config`. **Así que el veto corta
--     antes de que se escriba nada**, que es el requisito de verdad.
--     ⚠ El matiz, dicho porque existe: ese `set_config` CONSUME `p_canal`
--     antes del embudo. No es una escritura en ninguna tabla y es
--     transaction-local (`is_local = true`), así que la excepción del veto se
--     lo lleva con la transacción. No queda rastro.
--   · **Ninguna deriva el canal ni lo sustituye**: las 36 pasan su propio
--     `p_canal` verbatim al embudo (36/36), ninguna con un literal.
--   · **La web manda SIEMPRE 'web'.** 31 de las 36 son alcanzables desde
--     `apps/web`; las 31 con `p_canal: 'web'` literal en `lib/rpcs.ts`. Cero
--     sitios con otro valor, cero que dependan del default, y cero despacho
--     dinámico (`grep '\.rpc('` en `apps/web/src` → 0: todo pasa por
--     `escritura()`/`escrituraNueva()`, que no se exportan y se llaman siempre
--     con el nombre literal). **Por eso este veto no rompe a Elena.**
--   · **Ninguna Edge Function llama directamente a las 36.** Van a `srv_*`
--     (que entran por `fn_srv_contexto`, no por este embudo). Los dos únicos
--     caminos indirectos que llegan aquí con canal ≠ 'web' —`alta_rapida` vía
--     `srv_alta_rapida`, y `fijar_informe` vía `srv_fijar_informe`— corren con
--     la **service key**, así que `fn_rol_jwt()` no es 'authenticated' y el
--     veto no les muerde. El bot tampoco: habla con Edge Functions, nunca con
--     PostgREST (cero `/rest/v1/rpc` en su repo), así que su `x-trz-api-key`
--     no llega a Postgres como credencial.
--
-- ---------- DÓNDE VA EL VETO Y POR QUÉ PRIMERO ----------
-- Antes de `sin_perfil`. Dos motivos: (a) el canal es un dato de la petición
-- que no depende de quién seas — si viene mal, no hay nada que mirar; (b) es
-- el mismo orden que ya eligieron las 3 RPC de la 038 («el canal, antes de
-- tocar nada»). Efecto lateral bueno: quien no tenga perfil recibe
-- `canal_no_permitido` en vez de `sin_perfil`, o sea una respuesta que no dice
-- si existe un perfil o no.
--
-- ---------- EL MENSAJE EMPIEZA POR `canal_no_permitido:` Y ESO ES CONTRATO ----------
-- No es estética: `pg_temp.espera_error` de la suite exige que el mensaje
-- EMPIECE por el código (`position(codigo || ':' in sqlerrm) <> 1`), y la web
-- pasa tal cual lo que case `^[a-z_]+: ` (`mensajeUtil`). Si se cambia el
-- código, caen los 7 asserts de canal que ya existen.
-- ⚠ Las 3 RPC de la 038 conservan su veto interno, que va ANTES de llamar al
-- embudo, así que para ellas sigue ganando SU texto («una corrección hecha por
-- una persona desde la web…») y para las otras 33 sale el de aquí («una
-- operación…»). Mismo código, dos textos. **Se deja así a propósito**, por lo
-- mismo que la 037 conservó la comprobación redundante de `corregir_linea_recepcion`:
-- «no puede pasar» vale más que «ahora mismo no puede pasar». Lo que sí hay que
-- decir, porque si no queda escondido: los asserts `(034-5b)`, `(034-5b2)`,
-- `(038-12b)`…`(038-12e)` y `(038-13g)` **dejan de probar el veto interno** de
-- su RPC y pasan a probar este; seguirían verdes si alguien borrase las líneas
-- de dentro de las 3. Por eso la suite nueva ataca RPCs SIN veto propio: es lo
-- único que prueba que el veto está en el embudo.
--
-- ---------- EL REVOKE, Y POR QUÉ ESTA MIGRACIÓN NO SE PUEDE APLICAR SIN ÉL ----------
-- `fn_rpc_contexto` es **security INVOKER** (su cabecera de la 037 lo explica:
-- los 36 llamantes ya son definer) y la 037 le conservó
-- `grant execute … to authenticated`. Pero la **039 revocó el EXECUTE de
-- `fn_rol_jwt` a `authenticated`**. Combinación medida, reproducida ejecutándola
-- en un PostgreSQL 16.15 con este esquema:
--   · desde dentro de cualquiera de las 36 (definer) → `current_user` es el
--     owner, que conserva su EXECUTE → el veto funciona. ✅
--   · llamando a `/rpc/fn_rpc_contexto` DIRECTAMENTE con un JWT de
--     `authenticated` → **`ERROR: permission denied for function fn_rol_jwt`
--     (42501)**, no `canal_no_permitido`. Un control de seguridad contestando
--     con un error de privilegios de Postgres.
-- Así que esta migración **revoca el EXECUTE del embudo a `authenticated`**.
-- No es un cambio de contrato que rompa a nadie, está medido: cero llamantes
-- en `apps/web/src`, `supabase/functions`, `packages`, `scripts` y cero tests
-- que la invoquen directamente — las dos únicas menciones fuera de
-- `migrations/` y `tests/` son prosa en `docs/contrato-rpcs-lotes.md`. Y de
-- paso cierra un endpoint de PostgREST que nadie usa, que es el mismo criterio
-- de la 039. `service_role` lo conserva.
--
-- ---------- QUÉ **NO** HACE ESTA MIGRACIÓN, con su motivo ----------
-- 1. **No convierte el veto en fail-closed del todo.** Es
--    `p_canal <> 'web' and (fn_rol_jwt() = 'authenticated' or
--    current_setting('role') = 'authenticated')`. Con dos señales independientes
--    el fallo de una ya no apaga el veto, pero sigue siendo una lista negra de
--    «quién es navegador», no una lista blanca de «quién puede declarar bot».
--    La forma cerrada sería la lista blanca al revés («solo `service_role`
--    puede declarar canal ≠ web»), pero eso **tumbaría la suite entera**: los
--    tests fijan `request.jwt.claims` sin fijar el rol, así que `fn_rol_jwt()`
--    sale `''` y las ~40 llamadas legítimas con canal 'sistema' pasarían a
--    `canal_no_permitido`. Cambiar la semántica del veto es otra decisión, con
--    su propia migración y su propia suite. Queda escrito, no hecho.
-- 2. **`current_setting('role')` SÍ se suma** (revisión de Rosi, 17-oct), con
--    `or` y no sustituyendo a `fn_rol_jwt()`. Mirarlo SOLO a él dejaría de
--    morder en la suite (ahí sale `none`), pero sumado cierra el fallo en
--    abierto: si `fn_rol_jwt()` fallara, el rol de sesión sigue vetando.
-- 3. **No toca el cuerpo de ninguna de las 36.** Ni una.
-- 4. **No se aplica desde aquí**: ni `apply_migration`, ni `execute_sql` de
--    escritura, ni despliegues. La aplica Javi, y después `list_migrations`.
--
-- ⚠ DEPENDE DEL PR #111, y no es evitable: redeclara `fn_rpc_contexto`
-- partiendo del cuerpo que le dio la **037**, cuyo fichero vive en esa rama
-- (en producción SÍ está aplicada, pero en `main` el fichero no existe
-- todavía). Basada en `main`, esta migración partiría del cuerpo de la 001 y
-- **borraría la comprobación de perfil activo de la 037** al correr las
-- migraciones desde cero — exactamente el «aplicar la 036 ahora revertiría
-- trabajo» que avisa la cabecera del #111. Por eso esta rama sale de la del
-- #111 y no de `main`. Orden de aplicación: 038 → 039 → **040**.
--
-- Puramente ADITIVA: UN `create or replace` y UN `revoke`. Ni tabla, ni
-- columna, ni índice, **ni ventana fuera del horario del obrador**: el
-- `create or replace` toma un `AccessExclusiveLock` sobre su fila de `pg_proc`
-- durante milisegundos y lo único que puede esperar es una RPC que estuviera
-- ejecutándose en ese instante.
-- ============================================================

create or replace function public.fn_rpc_contexto(p_canal public.canal_captura)
returns uuid language plpgsql stable set search_path = '' as $$
declare perfil uuid; t uuid;
begin
  -- 040 — EL CANAL, ANTES DE TODO LO DEMÁS.
  -- Lista blanca del navegador: desde una sesión de persona, solo 'web'. El
  -- veto es sobre QUIÉN llama y no sobre el valor del enum — 'bot' y 'sistema'
  -- siguen siendo legítimos para el `service_role` (las Edge Functions) y para
  -- quien no traiga JWT (los crons y la suite). Eso es lo que lo hace una
  -- lista blanca y no una prohibición del canal.
  -- Dos señales, con `or`: el rol del JWT y el rol de la sesión de Postgres
  -- (`current_setting('role')`, que PostgREST fija con `set local role` y que se
  -- conserva dentro de una definer). Si una de las dos falla o deja de
  -- exponerse, la otra sigue vetando: el veto ya no depende de un único canal
  -- de información (revisión de Rosi, 17-oct: antes fallaba en abierto).
  if p_canal <> 'web'
     and (public.fn_rol_jwt() = 'authenticated'
          or current_setting('role', true) = 'authenticated') then
    raise exception 'canal_no_permitido: una operación hecha por una persona desde la web no puede registrarse con otro canal (%)', p_canal
      using detail = 'el canal declarado no coincide con el origen real de la petición; si falta el parámetro p_canal en una RPC cuyo default es «bot» (cerrar_dia_produccion, registrar_temperatura), pásalo explícitamente como «web»';
  end if;

  perfil := public.fn_perfil_actual();
  if perfil is null then
    raise exception 'sin_perfil: no se pudo identificar quién hace la operación (ni JWT ni app.perfil_id)';
  end if;
  t := public.current_tenant_id();
  if t is null then
    raise exception 'sin_tenant: no se pudo determinar el obrador de la petición';
  end if;
  -- 037 — el perfil tiene que estar ACTIVO y ser DE ESTE obrador. Sin cambios.
  if not exists (select 1 from public.perfiles
                  where id = perfil and tenant_id = t and activo) then
    raise exception 'perfil_inactivo: ese usuario no está activo en este obrador'
      using detail = case
        when exists (select 1 from public.perfiles where id = perfil and tenant_id is distinct from t)
          then format('el perfil %s pertenece a otro obrador, no a %s', perfil, t)
        when exists (select 1 from public.perfiles where id = perfil)
          then format('el perfil %s existe en este obrador pero está desactivado', perfil)
        else format('el perfil %s no existe', perfil) end;
  end if;
  return perfil;
end $$;

comment on function public.fn_rpc_contexto(public.canal_captura) is
  'Embudo de toda RPC canónica (040): veta el canal falso desde el navegador (canal_no_permitido), identifica al autor (sin_perfil), el obrador (sin_tenant) y exige que el perfil esté activo Y sea de ese obrador (perfil_inactivo).';

-- El revoke que hace falta para que el veto no conteste con un 42501 cuando
-- alguien llama al embudo directamente (ver la cabecera). Medido: cero
-- llamantes directos en todo el repo. `service_role` lo conserva.
revoke execute on function public.fn_rpc_contexto(public.canal_captura) from authenticated;
grant execute on function public.fn_rpc_contexto(public.canal_captura) to service_role;

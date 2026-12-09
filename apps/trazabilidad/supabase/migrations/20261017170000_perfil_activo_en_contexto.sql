-- ============================================================
-- 037 — `perfiles.activo` sube al embudo: `fn_rpc_contexto`.
--
-- Origen: la propuesta que la cabecera de la **034** dejó escrita y NO ejecutó
-- («Propuesta para Javi, no ejecutada: subirlo a `fn_rpc_contexto` con su
-- propia migración y su propia suite»). Javi la aprueba el 17-oct-2026, vía
-- Don Aurelio: *«El perfil activo pasa a fn_rpc_contexto para toda la app, en
-- migración propia»*. Esta es esa migración, y su suite es
-- `supabase/tests/perfil_activo_contexto.sql`.
--
-- Puramente ADITIVA: UN `create or replace` de función. Ni tabla, ni columna,
-- **ni índice** — así que no construye nada, no toma ningún lock de índice y
-- **no necesita ventana fuera del horario del obrador**. El `create or replace`
-- toma un `AccessExclusiveLock` sobre su fila de `pg_proc` durante
-- milisegundos: lo único que puede esperar es una RPC que estuviera
-- ejecutándose en ese mismo instante. La comprobación nueva resuelve por la
-- clave primaria de `perfiles` (3 filas en producción), así que no hace falta
-- índice alguno.
--
-- ⚠ ESTO QUITA PERMISO, y es su razón de ser. Medido antes de escribirlo
-- (17-oct-2026, 15:3x Madrid, lectura de solo lectura contra
-- `xxxxxxxxxxxxxxxxxxxx`): **3 perfiles en total y CERO con `activo = false`**
-- — Javi (admin, Vynia), Elena (operadora, Vynia) y Demo (admin, obrador de
-- demo). O sea: hoy no se le quita permiso a nadie que esté operando, y no hay
-- ningún perfil desactivado que esté escribiendo. Lo que cambia es el futuro:
-- el día que se desactive un perfil, deja de poder escribir en TODA la app, no
-- solo en la RPC que la 034 endureció.
--
-- QUÉ SE COMPRUEBA Y POR QUÉ LAS TRES COSAS JUNTAS:
--   · `activo` — un perfil desactivado no debe poder escribir en un registro
--     de compliance. Era una laguna real: `grep` sobre las 42 migraciones
--     anteriores a esta da UN solo sitio con la comprobación, el que la 034
--     metió dentro de `corregir_linea_recepcion`.
--   · `tenant_id = t` — el caso que la 034 cazó de paso y que
--     `fn_rpc_contexto` NUNCA miró: un perfil ACTIVO que pertenece a OTRO
--     obrador. `fn_perfil_actual()` resuelve el perfil por `auth.uid()` o por
--     el GUC `app.perfil_id`, y `current_tenant_id()` resuelve el obrador por
--     el GUC `app.tenant_id` o por el perfil: las dos vías pueden discrepar si
--     quien llama fija los GUC a mano (las Edge Functions los fijan, y los
--     tests también). Con esto, perfil y obrador tienen que casar.
--   · se conservan `sin_perfil` y `sin_tenant` intactos y en el mismo orden,
--     para no romper lo que ya los espera.
--
-- LOS DOS CÓDIGOS, Y POR QUÉ NO SE «UNIFICAN» A UNO:
-- La cabecera de la 034 dejó anotado que hay dos códigos «para la misma
-- condición»: `sin_perfil` (lo devuelven tres Edge Functions) y
-- `perfil_inactivo` (lo introdujo ella). Medido con el código delante, NO son
-- la misma condición en el embudo:
--   · `sin_perfil` = no se ha podido identificar a NADIE (ni `auth.uid()` ni
--     `app.perfil_id`). Es lo que `fn_rpc_contexto` ya levantaba y se queda.
--   · `perfil_inactivo` = sí se sabe quién es, pero no está activo en este
--     obrador. Es información distinta y un consejo distinto («pide que te
--     reactiven» frente a «vuelve a entrar»), y este repo no mete mensajes
--     engañosos para ahorrar un código.
-- Lo que SÍ se solapa es un caso concreto: «tiene perfil pero inactivo».
--   · Por una RPC (web o bot) → `perfil_inactivo`, a partir de ahora en TODAS.
--   · Por `extraer-documento` / `extraer-receta` / `extraer-ficha` →
--     `sin_perfil`, como hasta ahora. Esas funciones resuelven el perfil con
--     un solo `select … .eq('activo', true).single()`, así que desde su
--     posición «no hay fila» y «la fila está inactiva» son indistinguibles sin
--     una consulta más. Cambiarlo exige **redesplegar Edge Functions**, que no
--     entra en este PR (ni se despliega nada desde aquí).
-- ⚠ Consecuencia práctica, dicha para que nadie la descubra en caliente: con
--   un perfil desactivado, el bot de Telegram recibirá `sin_perfil` al subir
--   una foto (la Edge Function corta antes) y `perfil_inactivo` si la foto
--   llega a tocar una RPC. Es el mismo obstáculo contado de dos formas; no
--   deja pasar nada.
--
-- CONTRATO: `perfil_inactivo` pasa a ser alcanzable desde las **36** RPCs que
-- llaman a `fn_rpc_contexto` (contadas en producción, no estimadas: 36
-- funciones de `public` cuyo cuerpo la menciona, todas `security definer`).
-- Antes solo desde `corregir_linea_recepcion`. Ningún código existente cambia
-- de nombre ni de significado y ninguna firma se toca, así que **no hay
-- cliente que haya que modificar**: la web pasa los mensajes tipados tal cual
-- (`mensajeUtil` en `apps/web/src/lib/rpcs.ts` deja intacto todo lo que casa
-- `^[a-z_]+: `) y el bot los reenvía. Catálogo actualizado en
-- `docs/contrato-rpcs-lotes.md`.
--
-- SOBRE LA REDUNDANCIA QUE ESTO DEJA EN `corregir_linea_recepcion`: su
-- comprobación interna (034) pasa a ser inalcanzable — el embudo corta antes.
-- **Se deja a propósito**, por lo mismo que la 034 añadió el índice único
-- además del `for update`: «no puede pasar» vale más que «ahora mismo no
-- puede pasar», y esa RPC es la única expuesta hoy en una pantalla que escribe
-- en un registro de compliance. Lo que sí hay que decir, porque si no se queda
-- escondido: el test `(034-8a)` de `endurecer_corregir_linea.sql` **deja de
-- probar la comprobación interna** y pasa a probar la del embudo (seguiría
-- verde si alguien borrase las tres líneas de dentro de la RPC). La suite nueva
-- lo cubre por otro camino: comprueba `perfil_inactivo` en RPCs que NO tienen
-- comprobación propia, que es lo único que prueba de verdad que está en el
-- embudo.
-- ============================================================

create or replace function public.fn_rpc_contexto(p_canal public.canal_captura)
returns uuid language plpgsql stable set search_path = '' as $$
declare perfil uuid; t uuid;
begin
  perfil := public.fn_perfil_actual();
  if perfil is null then
    raise exception 'sin_perfil: no se pudo identificar quién hace la operación (ni JWT ni app.perfil_id)';
  end if;
  t := public.current_tenant_id();
  if t is null then
    raise exception 'sin_tenant: no se pudo determinar el obrador de la petición';
  end if;
  -- 037 — el perfil tiene que estar ACTIVO y ser DE ESTE obrador.
  -- No se marca `security definer`: los 36 llamantes ya lo son, así que aquí
  -- dentro se ejecuta como el owner y el RLS no aplica (por eso el
  -- `tenant_id = t` es imprescindible y no decorativo). Y si alguien llamara a
  -- esta función directa por PostgREST, la política `aislamiento_tenant` de
  -- `perfiles` le deja ver su propio obrador, así que la respuesta sería la
  -- misma. Medido, no supuesto.
  if not exists (select 1 from public.perfiles
                  where id = perfil and tenant_id = t and activo) then
    -- UN solo código, y el mensaje de la 034 sin tocar: «no está activo en este
    -- obrador» es literalmente cierto en los tres casos (desactivado, de otro
    -- obrador, o inexistente) y ninguno de los tres lo puede arreglar quien lo
    -- lee. Lo que SÍ cambia según el caso es el `detail`, que no sale en la
    -- pantalla de Elena pero sí en los logs y en Sentry: sin él, quien depure
    -- un `perfil_inactivo` no sabe cuál de los tres es.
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
  'Embudo de toda RPC canónica (037): identifica al autor (sin_perfil), el obrador (sin_tenant) y exige que el perfil esté activo Y sea de ese obrador (perfil_inactivo).';

-- Grants: `create or replace` los conserva; se repiten para que la migración
-- sea reproducible contra una BD en la que alguien los hubiera tocado. Se
-- mantiene el EXECUTE de `authenticated` que la función ya tenía: quitarlo
-- ahora sería un cambio de contrato que no pide nadie, y la función no muta.
grant execute on function public.fn_rpc_contexto(public.canal_captura) to authenticated, service_role;

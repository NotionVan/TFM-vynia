# Avisos de corrección a Javi (migración 038)

> Orden de Javi del 17-oct-2026, vía Don Aurelio: *«quiero un aviso por Telegram de cada corrección (quién, qué, motivo, valor viejo y nuevo), por el canal de avisos que ya existe»*.
>
> Es el **contrapeso** de la decisión del mismo día de NO exigir rol `admin` para corregir: Elena es `operadora` y el PR #106 le dio la pantalla para arreglar sus propios errores de tecleo, así que no se le quita la capacidad — se hace visible el uso.

## Las tres piezas

| Pieza | Qué hace |
|---|---|
| **BD** (migración 038) | Las RPC de corrección **encolan** el aviso en `avisos_correccion` dentro de SU MISMA transacción. La BD no envía nada. |
| **Edge Function `avisar-correccion`** | Vacía la cola mandando cada aviso al panel. Es la única pieza que habla por la red. |
| **Web** (`apps/web/src/lib/rpcs.ts`) | Dispara la función **fire-and-forget** tras una corrección con éxito. |

La función acepta **dos** credenciales y ninguna más: el **JWT de la sesión** (la web) y el **secreto de servicio** `x-avisos-cron-secret` (el cron, ver §«El cron»). Por la vía del JWT el obrador se resuelve **del JWT, nunca del cuerpo**; por la de servicio no se elige obrador en absoluto. Lo que **no** acepta es `x-trz-api-key`: la primera versión la copió de `extraer-documento` y la revisión del propio diff la quitó porque **el bot no corrige nada** (cero llamadas a `corregir_*` desde su repo) — era una vía de autenticación sin un solo llamante.

> ⚠ Esta línea decía «acepta **solo** el JWT de la sesión» y se quedó así cuarenta líneas por encima de la sección que describe la vía del cron. Lo cazó la revisión: en el fichero que **es** el contrato, la contradicción es del contrato, no de la prosa.

### Por qué un outbox y no una llamada HTTP desde la BD

Una llamada de red (`pg_net`/`http`) dentro de la transacción de una corrección metería la latencia y los fallos del panel dentro de su `commit`, y obligaría a guardar el token del panel **en la base de datos**. Con el outbox:

- si la corrección se revierte, **el aviso desaparece con ella** (no se avisa de algo que no pasó);
- si el envío falla, la fila se queda **sin marcar** y el siguiente barrido la recoge.

## El canal

`POST <PANEL_AVISOS_URL>` con `x-panel-token: <PANEL_AVISOS_TOKEN>` y cuerpo `{ titulo, lineas }` → el endpoint `/api/telegram/aviso` del panel (el panel de operaciones).

La URL tiene que ser **`https:`**. No es una defensa contra SSRF (la URL es un secreto que pone Javi, no viene de quien llama), sino contra el error de configuración que mandaría el `x-panel-token` en claro: un `http://` se trata como «sin configurar» y no se envía nada.

🔒 **El destino NO viaja en el cuerpo.** El panel manda siempre a `TELEGRAM_ALLOWED_CHAT_ID`, que es el chat privado de Javi. Esa es la razón de elegir este canal y no un `sendMessage` propio de Telegram: **esto no puede acabar escribiendo a nadie más**, ni por un bug ni por un token filtrado. Se descartó el grupo «Vynia — Alertas» del bot de pedidos por lo contrario: ahí está Elena, y el encargo dice solo a Javi.

El panel escapa el HTML (`esc()` en `componerAviso`), así que un motivo con `<` o `&` no rompe el mensaje ni inyecta etiquetas — **verificado leyendo su código**, no supuesto.

## Secretos (los da de alta Javi; no existen todavía)

| Secreto de Edge Functions | Valor | Si falta |
|---|---|---|
| `PANEL_AVISOS_URL` | la URL completa de `/api/telegram/aviso` del panel (`https:` obligatorio) | la función responde `200` con `estado: 'sin_configurar'` |
| `PANEL_AVISOS_TOKEN` | el mismo valor que `TELEGRAM_PUSH_TOKEN` del panel | idem |
| `AVISOS_CRON_SECRET` | `openssl rand -hex 32`, **y el mismo valor en Vault** como `avisos_cron_secret` | la vía de servicio no se abre: solo vale el JWT de sesión (ver «El cron») |

**Sin los dos primeros la función no rompe nada**: responde `200` con `estado: 'sin_configurar'`, deja los avisos en la cola y manda un mensaje a Sentry (un canal de avisos mudo es exactamente INC-005). **Sin el tercero** tampoco: la vía de servicio simplemente no existe y todo funciona como antes de que se añadiera.

## Qué avisa y qué no

**Dentro** (las tres que nombra el encargo):

| RPC | `entidad` | Campos que compara |
|---|---|---|
| `corregir_cabecera_recepcion` | `cabecera de albarán` | proveedor, fecha, etiquetado SG, incidencia |
| `corregir_linea_recepcion` | `línea de albarán` | ingrediente, nº de lote, caducidad, cantidad, unidad, lote afectado |
| `corregir_fechas_lote` | `fechas de lote` | fecha de apertura, fecha de agotamiento, estado |

**Fuera**, enumeradas a propósito para que la decisión sea de Javi y no un olvido. Todas quedan a **una llamada** de `fn_encolar_aviso_correccion`:

- `quitar_linea_recepcion` y `anular_recepcion` (030) — **el candidato más fuerte a entrar**: invalidan materia prima de un albarán confirmado. No entran porque no son correcciones (la 030 es explícita en que retirar ≠ corregir) y el encargo dice «recepción, línea y lote».
- `corregir_appcc` (029) y `corregir_receta_validada` (031) — sí son correcciones de compliance, pero de otros registros.
- `asignar_lote_a_produccion` con `p_forzar`/`p_motivo` — override manual del motor, no corrección de un registro.
- `corregir_pedido_ref` (014) — el pedido viene del sync de Notion; no es un registro de compliance del obrador.
- los seis `descartar_*` — operan sobre **borradores**. Sin discusión.

## Qué se lee en el móvil

```
⚠️ Corrección en Trazabilidad — Vynia
• Qué: línea de albarán
• Dónde: albarán de Molino del Sur del 12-10-2026, producto «Harina de arroz»
• Quién: Elena (canal web)
• Motivo: la caducidad estaba mal teclada, era 2026 no 2027
• Caducidad: 12-03-2027 → 12-03-2026
```

Fechas en **DD-MM-YYYY** (nadie lee un albarán en ISO). Un valor que antes no existía sale como `(vacío)`, nunca como `NULL`. Los campos que **no** cambiaron no aparecen. Si no cambió ninguno (`corregir_cabecera_recepcion` no rechaza una corrección vacía), sale `Cambios: ninguno (solo queda registrado el motivo)`: un silencio ahí sería peor.

## La tabla

`public.avisos_correccion` — RLS por obrador, `select` para `authenticated`, **ninguna escritura**; `service_role` todo.

- **El contenido es inmutable.** Solo `enviado_en`, `intentos`, `ultimo_error` y `reclamado_en` pueden cambiar, y solo desde `srv_marcar_aviso_correccion` o `srv_avisos_correccion_pendientes` (trigger `trg_entrega_solo`, que acepta los dos nombres de RPC y ningún otro). `DELETE` jamás.
- `enviado_en is null` = pendiente. `trg_audit` registra el alta, cada reserva y cada marcado — y con nombres de RPC distintos (`reclamar_aviso_correccion` / `marcar_aviso_correccion`), así que en `audit_log` se distingue quién cogió el aviso de quién lo entregó.
- `reclamado_en` = **reserva** de un barrido en curso, o la marca del último intento fallido. Vuelve a estar libre pasado el backoff: `2 min × intentos`, con suelo de 2 min (la reserva de siempre, cuando `intentos = 0`) y techo de 1 h. Es lo que impide que dos barridos simultáneos manden el mismo aviso dos veces: un `for update skip locked` a secas no bastaba, porque la transacción de la RPC muere al devolver (PostgREST) mucho antes del `fetch` al panel, así que la reserva tiene que quedar **escrita**.
- `authenticated` puede **leer** la tabla bajo RLS (para una pantalla futura de pendientes, igual que `correcciones_impacto` en la 034). ⚠ Eso incluye `ultimo_error`, que guarda el cuerpo de la respuesta del panel recortado a 200 caracteres: **no puede traer el token** porque el `AGENTS.md` del panel declara que «el token se sanea antes de devolver texto» en esa ruta — si eso cambiara, aquí se vería. Si Javi prefiere que la tabla no la vea nadie del obrador, es un `revoke select`.
- El `motivo` no tiene tope de longitud (tampoco lo tiene en las RPC). Uno enorme llega recortado por el panel, que corta a 3.500 caracteres y lo dice (`[recortado]`). No se pone un límite en la BD a propósito: sería un umbral que la UI no conoce, que es justo el error que la 034 evitó con el motivo de 3 caracteres.
- No es un registro de compliance: **el registro duro sigue siendo `audit_log`** (y `correcciones_impacto` para la corrección de línea). Esta tabla es una cola de entrega… con el efecto lateral útil de ser, para la cabecera y las fechas de lote, el único sitio con el «antes → después» en formato legible.

### Funciones

| Función | Rol | Qué hace |
|---|---|---|
| `fn_encolar_aviso_correccion(rpc, entidad, entidad_id, referencia, motivo, cambios, perfil, canal)` | `service_role` | compone el mensaje y lo encola. **Añadir otra RPC a la lista es una sola llamada a esta.** |
| `srv_avisos_correccion_pendientes(tenant, limite=20, avisar_desde_intentos=5)` | `service_role` | **RESERVA y devuelve** la cola, los más viejos primero (`order by creado_en, id`: `now()` es constante dentro de una transacción y sin el `id` el orden quedaba al azar). Tope duro 50. Es `volatile`: escribe `reclamado_en` con `for update skip locked`, así que dos barridos a la vez se reparten la cola en vez de duplicarla. **Backoff, no tope**: un aviso que falla vuelve a la cola pasados `2 min × intentos` (techo 1 h), así que nada se abandona. Devuelve `{avisos, insistentes, en_vuelo, avisar_desde_intentos}` (objeto, **no** un array). `en_vuelo` cuenta los reservados por **otro** barrido, nunca los que esta llamada acaba de reservar (van en `avisos`). |
| `srv_marcar_aviso_correccion(aviso_id, tenant, ok, error?)` | `service_role` | marca la entrega. Devuelve `false` si no era de ese obrador o ya estaba entregado — **ésa es la red contra el aviso duplicado**. |

## Degradación con gracia (el requisito, no un adorno)

La corrección **ya está escrita** cuando la función corre. Así que:

| Qué falla | Qué pasa |
|---|---|
| faltan los secretos | `200` con `estado: 'sin_configurar'`, cola intacta, aviso a Sentry |
| el panel no responde / responde mal / tarda (>8 s) | el aviso se queda **sin marcar**, con su `ultimo_error`, y va a Sentry |
| el panel devuelve **5xx**, da timeout o falla la red | además se **para el barrido** (`estado: 'canal_caido'`). Insistir con los otros 19 serían 19 timeouts de 8 s = más de dos minutos de función por corrección, con riesgo de agotar el tiempo de ejecución y que los últimos ni lleguen a marcar su intento. Un **4xx** no para: ese es el problema de un aviso concreto y los demás pueden salir |
| la función devuelve 500 | la web ni se entera: la llama fire-and-forget |
| el aviso sale pero no se puede marcar | aviso a Sentry diciendo que **puede duplicarse** (mejor duplicado que perdido) |
| el mismo aviso falla una y otra vez | **no se abandona nunca**: vuelve a la cola pasados `2 min × intentos` (techo 1 h). Así no bloquea la ventana del barrido (20 avisos con un 4xx permanente se la llevaban entera y ningún aviso nuevo salía) y tampoco se pierde. ⚠ La primera versión de este arreglo tenía un **tope duro** de 5 intentos, y la revisión de `calidad-seguridad` lo tumbó: cambiaba un fallo recuperable por uno irrecuperable (`DELETE` prohibido, `srv_marcar_*` solo incrementa, ninguna RPC baja el contador), y el aviso es el contrapeso de que una operadora pueda corregir compliance |
| un aviso lleva 5+ intentos | se cuenta en `insistentes` → aviso a Sentry una vez por instancia. Es información, no un entierro |
| un barrido muere a medias (runtime reciclado) | sus avisos vuelven a la cola a los 2 minutos (el suelo del backoff). La reserva **no** gasta intentos a propósito |
| un barrido encuentra la cola reservada por otro | responde `estado: 'reservados_en_vuelo'` con el número en `en_vuelo`, **no** `nada_pendiente`: decir «nada pendiente» con avisos sin entregar en la tabla era la misma clase de silencio que persigue este diseño |
| el panel contesta **401/403** (token rotado o mal) | cuenta como **canal caído**, igual que un 5xx: para el barrido. Si no, los 20 avisos de la tanda se comerían un intento en una sola pasada |
| `ultimo_error` | guarda **solo** `HTTP <status>`. El cuerpo de la respuesta del panel va al log y a Sentry, no a la BD: `authenticated` puede leer esa columna bajo RLS y no conviene que dependa de que otro repo sanee su texto |

Lo que **nunca** hace: dar un aviso por enviado sin haberlo enviado. La marca va después del `200` del panel.

Y lo que falla **cerrado**: si el `insert` del outbox fallara, la corrección se cae con él. Es deliberado — un `insert` en una tabla propia, sin red de por medio, solo falla por un bug nuestro o por la BD caída, y en los dos casos abortar es mejor que escribir una corrección de compliance que nadie va a ver.

## Las versiones de las migraciones no cuadran con sus ficheros (y qué hacer)

**Medido el 17-oct-2026 con `list_migrations` contra `xxxxxxxxxxxxxxxxxxxx`**, no recordado: producción tiene **44 migraciones** registradas y el repo tiene **46 ficheros**. Las que faltan son exactamente las de este PR (y la 040, del #113, que se apila sobre él):

| Fichero del repo | Estado en producción |
|---|---|
| `20261017180000_avisos_correccion.sql` (**038**) | **sin aplicar** |
| `20261017190000_revoke_execute_internas.sql` (**039**) | **sin aplicar** |
| `20261017200000_veto_canal_en_contexto.sql` (**040**, PR #113) | **sin aplicar** |

Y las cuatro anteriores están aplicadas **con una `version` distinta del nombre de su fichero**, porque se aplicaron por el MCP `apply_migration`, que registra **la hora de aplicación en UTC** como versión y el nombre del fichero solo en la columna `name`:

| Fichero (repo) | `version` en producción | `name` en producción |
|---|---|---|
| `20261017125000_endurecer_corregir_linea_recepcion.sql` (034) | `20261017131426` | `endurecer_corregir_linea_recepcion` |
| `20261017140000_orden_unico_de_bloqueo.sql` (035) | `20261017131435` | `orden_unico_de_bloqueo` |
| `20261017160000_abrir_lote_otro_lote_abierto.sql` (036) | `20261017142851` | `abrir_lote_otro_lote_abierto` |
| `20261017170000_perfil_activo_en_contexto.sql` (037) | `20261017142902` | `perfil_activo_en_contexto` |

**No es nuevo ni es un fallo de esas cuatro**: pasa con casi todas las de julio–septiembre (p. ej. `api_borradores_extraccion` está como `20260708082118` y su fichero es `20260708090000`). Es la consecuencia conocida de que aquí las migraciones se aplican a mano, que es lo que el CLAUDE.md ya dice y la razón por la que **`supabase db push` no se usa**: con estas versiones reintentaría todo.

### La 038 y la 039: con qué versión van a quedar

Si Javi las aplica (038, 039 y 040) como las demás, por `apply_migration`, **quedarán registradas con su hora de aplicación**, no con `20261017180000` / `20261017190000` / `20261017200000`. Eso no rompe nada —nadie depende de esas versiones hoy— pero sí mantiene la desalineación.

Para que queden con la versión de su nombre de fichero hay dos caminos, y los dos los decide Javi:
1. **Aplicar por `apply_migration` y después alinear** con `migration repair` (abajo).
2. **Aplicar con la CLI** (`supabase migration up --linked`), que sí usa la versión del fichero. Aquí no se recomienda: con el historial actual desalineado, la CLI puede querer reaplicar cosas.

### El comando para alinear las de 034–037 — ESCRITO, NO EJECUTADO

🔴 **Desde esta sesión no se ejecuta.** `migration repair` escribe en `supabase_migrations.schema_migrations` de **producción**, y eso es tocar producción: lo hace Javi si quiere, con el repo delante.

Lo que hace y lo que **no**: `migration repair` **solo edita el historial** — no ejecuta SQL de la migración, no toca ni una tabla de `public`, no revierte nada. Marcar «reverted» **no deshace** la migración: solo borra su fila. Por eso el orden importa: primero se da de alta la versión buena y después se quita la vieja, para que no haya ni un instante en que la migración no figure como aplicada.

```bash
# (desde la raíz del repo, con el proyecto enlazado: supabase link --project-ref xxxxxxxxxxxxxxxxxxxx)

# 1) Dar de alta la versión del NOMBRE DE FICHERO (la CLI acepta varias de golpe)
supabase migration repair --status applied \
  20261017125000 20261017140000 20261017160000 20261017170000

# 2) Quitar las filas con la hora de aplicación
supabase migration repair --status reverted \
  20261017131426 20261017131435 20261017142851 20261017142902

# 3) Comprobar que quedaron 44 y que las versiones son las de los ficheros
supabase migration list --linked
```

Y si además se quiere alinear la 038 y la 039 después de aplicarlas, lo mismo con el par de versiones que les salga (`<hora>` → el nombre del fichero):

```bash
supabase migration repair --status applied  20261017180000 20261017190000 20261017200000
supabase migration repair --status reverted <hora-038> <hora-039> <hora-040>
```

⚠ **Lo que NO se puede afirmar desde aquí**, y por eso se dice en vez de prometerlo: no se ha ejecutado, así que no está probado contra este proyecto. Si la CLI no aceptara varias versiones en la misma llamada en la versión instalada, es el mismo comando una vez por versión. Y el repaso de las ~20 desalineaciones de julio–septiembre **no entra**: son históricas, nadie depende de ellas, y tocar 20 filas del historial de producción por estética es más riesgo que beneficio.

## El cron (la vía de servicio)

La función la dispara **la web** tras cada corrección, y por eso vacía **toda** la cola del obrador y no solo el aviso recién creado: así el siguiente disparo recoge lo que se quedó atrás. Lo que eso **no** cubría: si una corrección es la última que se hace y su disparo falla, su aviso se quedaba pendiente hasta la siguiente. Quedaba en la tabla (nada se pierde) y en Sentry (nadie se queda sin saberlo), pero **no salía solo**. La segunda revisión de Rosi señaló que eso no tenía arreglo mientras la función aceptara solo JWT de sesión, porque un cron no puede tener sesión.

Así que ahora hay una **vía de servicio**: cabecera `x-avisos-cron-secret`, comparada **en tiempo constante** (por SHA-256, para que el tiempo no delate ni la longitud ni el prefijo) contra el secreto `AVISOS_CRON_SECRET` de la función.

**Qué puede hacer quien tenga ese secreto, dicho entero:** entregar los avisos que **ya están** en la cola y marcarlos. Nada más.
- **No acepta `tenant_id`** ni ningún otro parámetro: barre lo que haya pendiente (hasta 5 obradores por pasada). Si lo aceptara, el secreto pasaría a poder barrer la cola de *cualquier* obrador y adelantar al Telegram de Javi avisos de otro. Efecto lateral bueno: un obrador nuevo entra solo, sin tocar el cron.
- **No elige destino.** El destino lo fija el panel (`TELEGRAM_ALLOWED_CHAT_ID`), no esta función.
- **No puede crear un aviso**: eso solo pasa dentro de la transacción de una corrección.
- **No es el `service_role`**, a propósito: con el service_role se puede hacer cualquier cosa en la base; esto solo necesita poder barrer. Si el secreto se filtrara, lo peor que se consigue es que los avisos pendientes salgan antes de tiempo al móvil de Javi.

### ⚠ No está programado: lo hace Javi

Dar de alta el secreto y programar el cron es **tocar producción**, así que no se hace desde la sesión que escribe el código. Mientras `AVISOS_CRON_SECRET` no exista, la vía de servicio **no está abierta** (sin secreto configurado, `secretoValido` devuelve `false` y solo vale el JWT) y la función se comporta exactamente como antes.

**Lo que hace falta, en orden:**

1. **Generar el secreto** (lo genera Javi, no el agente):
   ```bash
   openssl rand -hex 32
   ```
2. **Dárselo a la función.** Mejor por el **Dashboard** (Edge Functions → Secrets): pegado en el
   formulario, el valor no queda en ningún sitio más. Si se hace por CLI, `supabase secrets set
   AVISOS_CRON_SECRET=...` **deja el secreto en el historial del shell** — para eso está
   `supabase secrets set --env-file <fichero>` y borrar el fichero después.
3. **Guardarlo en Vault** para que el cron lo lea sin dejarlo en claro en la tabla `cron.job`. Esto es la diferencia con el cron que ya existe (`sync-pedidos-diario`), que lleva su `x-trz-api-key` **escrita en el comando** — o sea legible por cualquiera que pueda leer `cron.job`.

   🔴 **Créalo desde la pantalla de Vault del Dashboard** (Project Settings → Vault → *Add new secret*): nombre `avisos_cron_secret`, valor el mismo que el de la función, y la descripción de abajo. **NO con `select vault.create_secret(...)` pegado en el SQL Editor** (3.ª revisión de Rosi, 17-oct-2026): el SQL Editor **guarda el historial de consultas**, así que el secreto quedaría en claro en la cuenta de Supabase para siempre — justo lo que este paso venía a evitar, y el mismo error que el paso 2 evita con `--env-file` en vez de la línea de comandos. Es el mismo criterio que ya rige en el cerebro: de un secreto se mide la longitud, no se escribe el valor donde quede registrado.

   Descripción que conviene poner, para que dentro de un año se sepa qué es:
   > Secreto de la vía de servicio de avisar-correccion (038). Mismo valor que el secreto AVISOS_CRON_SECRET de la Edge Function: si se rota uno, hay que rotar el otro.

   <details>
   <summary>Equivalente en SQL, solo como referencia de lo que hace el formulario — <b>no lo pegues</b></summary>

   ```sql
   -- ⚠ NO ejecutar en el SQL Editor: dejaría el secreto en el historial de consultas.
   select vault.create_secret('<el mismo valor>', 'avisos_cron_secret',
     'Secreto de la vía de servicio de avisar-correccion (038). Mismo valor que el secreto AVISOS_CRON_SECRET de la Edge Function: si se rota uno, hay que rotar el otro.');
   ```
   </details>

   Comprobar que quedó, **sin imprimir el valor** (lo único que se mira de un secreto es que está y cuánto mide):
   ```sql
   select name, length(decrypted_secret) as longitud, created_at
     from vault.decrypted_secrets where name = 'avisos_cron_secret';
   ```
   Con `openssl rand -hex 32` la longitud tiene que salir **64**. Si sale menos de 32, la función **no abre la vía de servicio** a propósito (ver «El mínimo de longitud», abajo) y el cron recibirá `401`.
4. **Programar el cron.** Cada 15 minutos: el disparo de la web ya cubre el caso normal, y esto es la red de seguridad — 15 minutos de retraso en un aviso de corrección no es nada al lado de que no salga.
   ```sql
   select cron.schedule(
     'avisar-correccion-barrido',
     '*/15 * * * *',
     $$
     select net.http_post(
       url := 'https://xxxxxxxxxxxxxxxxxxxx.supabase.co/functions/v1/avisar-correccion',
       headers := jsonb_build_object(
         'content-type', 'application/json',
         'x-avisos-cron-secret', (select decrypted_secret from vault.decrypted_secrets
                                   where name = 'avisos_cron_secret')),
       body := '{}'::jsonb,
       timeout_milliseconds := 120000);
     $$);
   ```

⚠ **Lo que hay que saber de esa cabecera, porque no es un detalle de implementación**: `pg_net` no hace la petición en el momento, la **encola**. El `jsonb` de `headers` —ya con el secreto descifrado dentro— pasa por la tabla **`net.http_request_queue`** hasta que el worker de `pg_net` la envía, y después de responder queda en `net._http_response` (ahí ya sin la cabecera: esa tabla guarda la RESPUESTA). O sea: durante ese instante el secreto está en una tabla de la base en claro, no solo en Vault. No es un agujero nuevo —quien puede leer `net.http_request_queue` es quien ya puede leer `vault.decrypted_secrets`, o sea `postgres`/`service_role`— y sigue siendo mejor que el cron de `sync-pedidos-diario`, que lo lleva escrito en `cron.job` **permanentemente**. Pero conviene decirlo en vez de que alguien lo descubra buscando por qué el secreto aparece en un `select` que no esperaba. Dos consecuencias prácticas:
- **El volcado diario copia esa tabla si entra en el `pg_dump`**: `scripts/backup/exportar.sh` vuelca **solo `--schema=public`** (el esquema `storage` queda fuera a propósito, lo dice su propio comentario), así que hoy `net` **no** entra — comprobado leyendo el script, no supuesto. Si algún día se amplía a todo el cluster, el secreto acabaría en el archivo del NAS.
- **Si se rota el secreto**, las peticiones que ya estén en la cola van con el viejo y responderán `401`. Se arregla solo en la pasada siguiente; no hay que hacer nada.

**Herramientas: las tres ya están instaladas** (medido el 17-oct-2026 con `list_extensions`, no supuesto): `pg_cron` 1.6.4, `pg_net` 0.20.3 y `supabase_vault` 0.3.1. No hay que instalar nada.

⚠ **Un requisito del despliegue que decide si esto funciona**: la función tiene que estar desplegada con **`verify_jwt = false`**. Si va con `verify_jwt` activo, la plataforma exige un JWT válido **antes** de llegar al handler, así que el cron —que manda su cabecera propia y ningún `Authorization`— recibiría un `401` que la función ni ve. No es un cambio de criterio para este caso: medido con `list_edge_functions`, **las seis funciones del proyecto ya están desplegadas así** (`verify_jwt: false`), porque todas hacen su propia comprobación de credencial. `avisar-correccion` también la hace: sin JWT válido ni secreto correcto responde `401` sin tocar la base.

### El mínimo de longitud del secreto (3.ª revisión de Rosi)

Un `AVISOS_CRON_SECRET` de **menos de 32 caracteres se trata como NO configurado**: la vía de servicio no se abre y la función se comporta como antes de darlo de alta (solo JWT de sesión). El mínimo vive en una constante, `MIN_LONGITUD_SECRETO` de `logica.ts`, y 32 no es un número inventado: es el suelo por debajo del cual lo que hay no puede ser el `openssl rand -hex 32` que pide el paso 1 (ese da 64).

El motivo, dicho exacto: comparar en tiempo constante protege de que **el tiempo** delate el contenido, no de un secreto que se pueda **adivinar**. Un `AVISOS_CRON_SECRET=test` puesto en un descuido abriría a cualquiera la vía que entrega avisos y marca la cola. Fail-closed a propósito.

Y **no es un silencio**: si el secreto está dado de alta pero es corto, la función manda a Sentry, una vez por instancia, un mensaje que lo dice con su longitud (nunca su valor) y con el comando para regenerarlo. Sin eso, Javi daría de alta el secreto, montaría el cron, y el cron devolvería `401` para siempre sin que nada explicara por qué — INC-005 otra vez por el otro lado.

### Valorado y NO cambiado: que el veto de canal mire también `current_setting('role')`

La 3.ª revisión de Rosi pide valorar si el veto de canal (`canal_no_permitido`, el que impide que una corrección hecha desde el navegador se firme como `bot` o `sistema`) debería mirar **`current_setting('role')`** además de `fn_rol_jwt()`. **Medido en un PostgreSQL 16.15 con el esquema de este repo**, no razonado de memoria:

| Qué | Dentro de una `security definer` llamada por PostgREST como `authenticated` |
|---|---|
| `current_user` | el **owner** de la función (`postgres`): por eso no sirve para saber quién llama, que es lo que dice el comentario de `fn_rol_jwt` |
| `session_user` | `authenticator` en producción (la conexión del pool), no el rol de la petición |
| `current_setting('role')` | **`authenticated`** — lo fija el `SET LOCAL ROLE` que hace PostgREST |
| `fn_rol_jwt()` | `authenticated` — del claim `role` del JWT ya verificado |

**El argumento a favor, que es real:** `request.jwt.claims` es un GUC no reservado y `set_config` lo puede ejecutar cualquiera (`has_function_privilege('authenticated', 'pg_catalog.set_config(text,text,boolean)', 'EXECUTE')` → **`t`**, medido). El `SET LOCAL ROLE` no se puede pisar así. O sea que `current_setting('role')` es la señal más difícil de falsificar de las dos.

**El argumento en contra, que es el que gana hoy:** para falsificar el claim hace falta ejecutar `set_config` **dentro de la misma transacción** de la RPC, y por PostgREST solo se pueden invocar funciones, no sentencias sueltas; ninguna RPC de este repo llama a `set_config` sobre `request.jwt.*`. O sea: **no es explotable hoy**, es defensa en profundidad.

Y hay un coste que no se ve hasta que se mide: **la suite entera fija `request.jwt.claims` con `set_config` y NO hace `SET ROLE`** (corre como `postgres`, donde `current_setting('role')` sale `none`). Si el veto pasara a mirar *solo* el GUC del rol, los asserts `(034-5*)`, `(038-12*)` y `(038-13*)` dejarían de morder sin que nada se pusiera rojo: pasarían porque el veto no se activaría nunca en los tests. **Un veto que deja de probarse es peor que un veto con una vía teórica.**

**Propuesta para cuando se toque** (no se hace aquí, porque cambiar el veto en las 3 RPC — o en el embudo — sin una suite que lo cubra por las dos señales es exactamente lo que esta tabla recomienda no hacer): sumar la señal en vez de sustituirla —

```sql
if p_canal <> 'web'
   and (public.fn_rol_jwt() = 'authenticated'
        or current_setting('role', true) = 'authenticated') then
```

Así el veto se activa si **cualquiera** de las dos dice «navegador», los tests actuales siguen mordiendo por la primera, y producción gana la segunda. Queda escrito como decisión pendiente y no como olvido.

### Cómo comprobar que funciona (y el silencio que hay que vigilar)

`pg_net` es asíncrono y **no mira el código de respuesta**: si los dos secretos no coinciden, la función devuelve `401` y el cron sigue corriendo en verde sin que nada lo diga. Por eso, tras programarlo, hay que mirarlo **una vez** a mano:

```sql
-- Qué contestó la función en los últimos disparos. Se espera 200.
select created, status_code, content::text
  from net._http_response
 order by created desc limit 5;
```

- `200` con `{"ok":true,...,"estado":"nada_pendiente"}` → funciona y no había nada que entregar.
- `401` → los secretos no coinciden (o falta el de la función). Es el único fallo que no grita solo.
- Nada en la tabla → mirar las ejecuciones del cron. ⚠ **`cron.job_run_details` NO tiene columna `jobname`** (está en `cron.job`), así que hay que ir por `jobid` — la primera versión de esta línea usaba `jobname` y fallaba con `column "jobname" does not exist`; lo cazó la revisión consultando el catálogo real de pg_cron 1.6.4 en producción:
  ```sql
  select start_time, status, return_message
    from cron.job_run_details
   where jobid = (select jobid from cron.job where jobname = 'avisar-correccion-barrido')
   order by start_time desc limit 5;
  ```
  Y un matiz del mismo bloque: las filas de `net._http_response` **caducan** (TTL de pg_net, 6 h por defecto), así que «nada en la tabla de respuestas» no es un diagnóstico cerrado — es también lo que se ve si se mira al día siguiente. Por eso se comprueba poco después de programarlo.

Vigilancia automática de ese `401` sería un cron que mire al cron, y **no está hecho**: queda dicho aquí para que sea una decisión y no un olvido. Lo que sí sigue funcionando sin él es todo lo demás: el aviso no se pierde (está en la tabla), el backoff no lo entierra, y `insistentes` lo cuenta en Sentry.

Si se monta, hay que documentarlo en del repositorio de operaciones, que es donde viven las rutinas programadas.

### Lo que la vía de servicio NO arregla

Una corrección hecha **fuera de la web** (psql, tests, canal `sistema`) encola igual; ahora el cron la recoge aunque nadie dispare el barrido desde la web.

Pero sigue sin haber **pantalla** que enseñe los pendientes: `grep avisos_correccion apps/web` solo devuelve el disparo.

Y la web solo llama a **una** de las tres RPC avisadas (`corregir_linea_recepcion`, vía `corregirCaducidadLote`). Las otras dos no tienen pantalla todavía — medido: `grep corregir_cabecera_recepcion\|corregir_fechas_lote apps/web/src` → cero. Encolan su aviso igualmente el día que la tengan, sin tocar nada más.

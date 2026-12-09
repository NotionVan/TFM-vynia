# Contrato de las RPCs de lotes (T25/T26)

| | |
|---|---|
| **Migración** | `supabase/migrations/20260707150000_rpcs_lotes.sql` |
| **Suite** | `supabase/tests/rpcs_lotes.sql` |
| **Seguridad** | `SECURITY DEFINER` (única vía que atraviesa los grants); tenant validado explícitamente en toda fila tocada o referenciada (D22); autoría por `fn_perfil_actual()` (JWT o GUC `app.perfil_id` de Edge Functions); `app.canal` lo fija la RPC desde su parámetro. |

**Errores tipados**: toda excepción empieza por `codigo_error:` seguido de un mensaje en español claro (orientado a Elena). Catálogo: `sin_perfil`, `sin_tenant`, `lote_no_encontrado`, `lote_corregido`, `lote_ya_abierto`, `lote_ya_agotado`, `lote_no_abierto`, `fecha_incoherente`, `fecha_futura`, `fechas_incoherentes`, `motivo_obligatorio`, `otro_lote_abierto`, `producto_no_encontrado`, `ingrediente_no_encontrado`, `lote_de_otro_ingrediente`, `lote_nunca_abierto`, `lote_fuera_de_vigencia`, `lote_anulado`, `perfil_inactivo`.

**`perfil_inactivo` (migración 037)**: `fn_rpc_contexto` —el embudo por el que pasan las **36** RPC canónicas— exige que el perfil identificado esté **activo** y sea **de ese obrador**. Antes solo lo comprobaba `corregir_linea_recepcion` (034), así que un perfil desactivado podía escribir por cualquier otra vía. Medido el 17-oct-2026 en producción antes de aplicarlo: 3 perfiles, **ninguno inactivo** → no se le quitó permiso a nadie que estuviera operando.

Los tres casos comparten código porque el mensaje («ese usuario no está activo en este obrador») es cierto en los tres y ninguno lo puede arreglar quien lo lee; lo que los distingue es el `detail` de la excepción, que no sale en pantalla pero sí en los logs y en Sentry: *de otro obrador* · *existe pero desactivado* · *no existe*.

⚠ **Cambio de contrato que conviene saber**: un contexto incoherente (perfil del obrador A declarando `app.tenant_id` del B) ahora muere en el embudo con `perfil_inactivo` y ya **no** llega a devolver `lote_no_encontrado`. No afecta a ningún cliente real —la web nunca fija `app.tenant_id` y el bot recibe el par perfil/obrador de `srv_resolver_api_key`, siempre coherente—, pero sí cambió el test «tenant cruzado» de `rpcs_lotes.sql`, que ahora comprueba las dos defensas por separado.

⚠ `sin_perfil` **no** se unifica con éste: significa que no se ha identificado a nadie. Las Edge Functions de extracción siguen devolviendo `sin_perfil` también para «tiene perfil pero inactivo», porque lo resuelven con un solo `select … .eq('activo', true)` y desde ahí los dos casos son indistinguibles; cambiarlo exige redesplegarlas. Ver `docs/contrato-edge-extraccion.md`.

**`lote_anulado` (migración 030)**: `abrir_lote` y `corregir_fechas_lote` se niegan a dar `fecha_apertura` a un lote cuya línea de recepción se quitó del albarán (o cuyo albarán se anuló entero). Un lote así nunca se abrió —la anulación lo exige—, así que el motor no podía elegirlo; esto es el cierre del círculo por si alguna vía futura intentara reabrirlo. Ver `docs/esquema-001.md` §3.4.

## `abrir_lote(lote_id, fecha?, canal?) → jsonb`

Abre un lote `cerrado`. Si el ingrediente tiene otro lote abierto, **lo agota en la misma transacción** con la misma fecha (P1: relevo atómico; el cliente lo anuncia antes, T67). `fecha` por defecto = hoy local Europe/Madrid; futura prohibida.

```jsonc
{"abierto": {LOTE}, "agotado": {LOTE} | null}
```

Rechazos: ya abierto / ya agotado (reabrir = corrección), fecha anterior a la apertura del lote que quedaría agotado, y **`otro_lote_abierto` (migración 036)**.

**`otro_lote_abierto` en `abrir_lote` (036)**: el `for update` del relevo es snapshot-based, así que si entre la lectura y el UPDATE otra transacción deja abierto otro lote del mismo ingrediente —el caso real es *corregir la línea del lote del relevo*, que crea un lote nuevo heredando el estado 'abierto'— esta apertura choca contra el índice `lotes_un_abierto_por_ingrediente`. Hasta la 036 eso llegaba como un `unique_violation` **crudo** («duplicate key value violates unique constraint…»); ahora sale con el código tipado y un mensaje que nombra el lote rival y dice qué hacer: **vuelve a intentarlo** (el segundo intento ya ve el lote nuevo y lo releva bien). Sigue fallando cerrado: no es un arreglo de la carrera, es que el fallo se cuente en el idioma de Elena. Solo se traduce ese índice; cualquier otro `unique_violation` se re-lanza tal cual. Reproducido con dos sesiones de verdad en `supabase/tests/otro_lote_abierto.sh`.

## `agotar_lote(lote_id, fecha?, canal?) → jsonb`

Agota un lote `abierto`. Devuelve `{LOTE}`. Agotar un agotado o un nunca-abierto → error tipado.

## `corregir_fechas_lote(lote_id, fecha_apertura, fecha_agotamiento, motivo, canal?) → jsonb`

Corrección auditada de las fechas de ciclo de vida (D7: por columna, motivo **obligatorio**, `app.motivo` queda en `audit_log`). El estado se deriva: `null/null → cerrado` (deshacer apertura errónea), `ap/null → abierto`, `ap/ag → agotado`. Si el resultado sería un segundo abierto del ingrediente → `otro_lote_abierto` (comprobación previa, con el consejo «agótalo o corrígelo primero»). Desde la **036** ese mismo código cubre además la carrera: si otra transacción gana el hueco entre la comprobación y el UPDATE, el choque contra el índice se traduce igual en vez de salir crudo, con el consejo de reintentar. Desde la **038**, además, encola el aviso a Javi (ver `docs/contrato-avisos-correccion.md`).

## `asignar_lote_a_produccion(producto_id, fecha, ingrediente_id, lote_id, canal?, forzar?, motivo?) → jsonb` (T26)

Override manual del motor (gana siempre, T03 §4.3), por **clave natural** `(producto, fecha, ingrediente)` — registrable a mediodía, antes de que exista la fila de `producciones`; si la producción vigente ya existe se enlaza `produccion_id`.

- **Duras**: el lote debe ser del ingrediente y haberse abierto alguna vez.
- **Blandas**: fuera de vigencia exige `forzar=true` y devuelve aviso (el informe lo anota, no lo esconde); ingrediente ausente del BOM de la receta congelada (o, si no hay producción aún, de la mapeada activa) → aviso `ingrediente_fuera_de_bom`, nunca bloqueo.
- **Corrección** = anulación (autor + motivo obligatorio) + fila nueva; a lo sumo un override activo por clave (índice único).

```jsonc
{"asignacion_id", "lote": {LOTE}, "produccion_id": uuid|null,
 "anulada_anterior": uuid|null, "avisos": [{"aviso", "detalle"}, ...]}
```

---

# Cierre de día e informe (migración `20260707180000_cierre_e_informe.sql`)

**Errores tipados adicionales:** `cierre_no_encontrado`, `cierre_no_es_borrador`, `lineas_invalidas`, `producto_duplicado`, `cantidad_invalida`, `recepcion_ya_confirmada`, `recepcion_descartada`, `recepcion_no_es_borrador`, `texto_vacio`, `entidad_no_encontrada`.

## `fn_lote_interno(slug, fecha) → text` (T41)
Determinista: `{SLUG}-{YYYYMMDD}` sobre el slug congelado y el día local.

## `cerrar_dia_produccion(cierre_id, lineas, canal?) → jsonb`
Confirma el cierre en una transacción: por cada línea con `producto_id` y `cantidad > 0` crea la producción (receta **congelada** del mapeo activo en ese instante — NULL si no hay, y el motor emitirá `sin_receta`), con lote interno T41, y enlaza los overrides registrados a mediodía por clave natural. Líneas sin producto o sin cantidad quedan estampadas en `lineas_pendientes` (`producto_sin_match` / `cantidad_sin_resolver`) — el cierre jamás las borra (una persona puede descartarlas después con motivo: `descartar_linea_pendiente`, 031). Calcula `contraste_pedidos` contra `pedidos_ref` (informativo, nunca bloqueante).

```jsonc
{"cierre_id","fecha","producciones":[{"produccion_id","producto","lote_interno","cantidad"}],
 "pendientes":[{"texto_crudo","motivo","producto_id"?,"candidatos"}], "contraste_pedidos":[...]}
```

## `crear_produccion_manual(producto_id, fecha, cantidad, canal?, pedidos?, sobrante?) → jsonb`
Resuelve una línea pendiente u olvidada (`origen='manual'`). Misma congelación de receta y enlace de overrides. Duplicado del día → `producto_duplicado` (P2).

## `descartar_cierre(cierre_id, motivo, canal?)` — motivo obligatorio, jamás DELETE.

## `descartar_linea_pendiente(cierre_id, indice, motivo, canal?) → jsonb` (031)
Descarta una línea pendiente de un cierre **confirmado** (`indice` = posición 0-based en `lineas_pendientes`). Motivo obligatorio. **No toca `cierres_dia`**: escribe una fila en `cierre_lineas_descartadas` (append-only; línea literal + motivo + autor + canal + momento; único por `(cierre_id, indice)`). Idempotente: repetirla devuelve `resultado: 'ya_descartada'` con el motivo original. Devuelve `informes_fijados` (versiones ya fijadas de ese día, como aviso). Efecto en `informe_dia`: la línea sale de `producciones_sin_registrar` y de `resumen_huecos.produccion_sin_registrar`, y aparece en `lineas_descartadas` (clave presente solo si hay descartes, para no alterar el hash de los días que no los tienen). Un informe ya fijado no cambia; la vista viva pasa a `difiere_del_fijado` hasta que se re-fije.

## `pendientes_dia(umbral_caducidad_dias = 7) → jsonb` (T30)
Una llamada para dashboard/lotes/recordatorio: `lotes_abiertos`, `caducidades_proximas` (incluye caducados sin cerrar, con `dias_restantes`), `recepciones_borrador`, `checks_sg_problema`, `temperaturas_pendientes`, `ingredientes_sin_lote_abierto` (con producción en 7 días), `cierres_borrador`. SECURITY INVOKER (RLS).

## `informe_dia(fecha) → jsonb` (T31, vista viva — fuente única web/bot/export)
Secciones: `producciones` (árbol completo del motor por producción), `producciones_sin_registrar` (motivo 7, desde `lineas_pendientes` del cierre confirmado), `recepciones` (líneas + lotes + temperatura + check SG), `aperturas_lote` (única sección que lee `audit_log`: hora/autor de *registro*, así rotulado), `contraste_pedidos`, `resumen_huecos` en dos familias cerradas (`motor` + `captura`), y `metadatos` (`fijado`, `version_fijada`, `difiere_del_fijado` — badge D14, el snapshot no se toca).

## `fijar_informe(fecha, canal?) → jsonb` (T31)
Snapshot del payload completo (sin metadatos volátiles) + sha256 en `informes_generados`, versión correlativa por (tenant, fecha), append-only absoluto. El hash del badge de divergencia usa la misma canonicalización.

---

# Alta rápida, temperatura y correcciones (migración `20260707190000_alta_temperatura_correccion.sql`)

**Errores tipados adicionales:** `nombre_vacio`, `tipo_no_soportado`, `rango_obligatorio`, `temperatura_no_pendiente`, `recepcion_no_confirmada`, `linea_no_encontrada`, `linea_corregida`, `proveedor_no_encontrado`.

## `alta_rapida(tipo, nombre, texto_original?, refrigerado?, canal?)` (T28)
Alta mínima de **proveedor o ingrediente** (productos no: slug congelado, D11) + alias del texto original en la misma llamada. Idempotente por nombre (reactiva si estaba inactivo).

## `registrar_temperatura(recepcion_id, rango, canal?)` (T63, pieza BD)
Única puerta de la transición `pendiente → registrada` (con valor), sobre recepción confirmada. El hueco de captura desaparece de la vista viva; en un día fijado queda como divergencia.

## `corregir_cabecera_recepcion(recepcion_id, motivo, proveedor?, fecha?, check_sg?, incidencia?, canal?)` (T29)
Corrección por lista cerrada de columnas de la cabecera confirmada, motivo obligatorio, diff en audit (sin cadena `corrige_a`: la historia vive en líneas y lotes).

Desde la **038** encola el aviso a Javi en la misma transacción (`docs/contrato-avisos-correccion.md`). ⚠ Esta RPC **no** rechaza una corrección que no cambia nada (a diferencia de la de línea, que desde la 034 sí): en ese caso el aviso sale diciendo «Cambios: ninguno».

## `corregir_linea_recepcion(linea_id, motivo, ingrediente?, n_lote?, caducidad?, cantidad?, unidad?, canal?)` (T29)
El caso "OCR erróneo detectado días después": línea nueva con `corrige_a` (la errónea queda marcada), lote nuevo enlazado que **hereda el ciclo de vida completo** (apertura/agotamiento/estado — la vigencia histórica no se pierde), y devuelve **informe de impacto** obligatorio. Desde la **038** encola además el aviso a Javi en la misma transacción (`docs/contrato-avisos-correccion.md`):

```jsonc
{"linea_original","linea_nueva","lote_original","lote_nuevo",
 "impacto": {"elaboraciones_afectadas":[...], "producciones_afectadas":[...],
             "informes_fijados_afectados":[{"fecha","version"}]}}
```

El motor resuelve desde ese instante con la cabeza de cadena (el lote corregido); los días fijados muestran el badge de divergencia sin tocar el snapshot.

### Endurecimiento de la 034 (17-oct-2026, revisión de Rosi sobre el PR #106)

La firma y el JSON de vuelta NO cambian: lo que cambia son los rechazos y que el
impacto además se guarda. Códigos tipados que puede devolver, todos con mensaje
escrito para Elena (`mensajeUtil` de `rpcs.ts` los muestra tal cual):

| código | cuándo |
|---|---|
| `motivo_obligatorio` | motivo vacío (ya estaba) |
| `motivo_insuficiente` | menos de 3 caracteres o sin una sola letra («.», «1234») |
| `caducidad_fuera_de_rango` | caducidad a más de ±10 años de hoy (año mal teclado) |
| `correccion_sin_cambios` | ningún campo cambia respecto a la línea vigente |
| `canal_no_permitido` | cualquier canal que no sea `'web'` con un JWT de `authenticated` (navegador) — **también `'bot'`**, que era el agujero de la primera versión |
| `perfil_inactivo` | el perfil que llama tiene `activo = false` |
| `linea_no_encontrada`, `linea_corregida`, `linea_quitada`, `recepcion_no_confirmada`, `ingrediente_no_encontrado` | ya estaban (026) |
| `recepcion_descartada` | **035** — el albarán está anulado entero. Sustituye, en ese caso concreto, al `linea_quitada` que devolvían antes `corregir_linea_recepcion` y `quitar_linea_recepcion` (medido contra las dos versiones) |
| `recepcion_no_encontrada` | **035** — `quitar_linea_recepcion` leía la recepción sin `if not found` y seguía adelante |

Garantías añadidas:

✅ **El canal está apretado en TODAS desde la 040** (`20261017200000_veto_canal_en_contexto.sql`).
Este párrafo decía hasta el 17-oct-2026 que *«el canal solo está apretado en ESTA
RPC; las otras ~20 siguen aceptando el que les manden desde un JWT de
`authenticated`»* —reproducido entonces con `quitar_linea_recepcion`, que anuló
una línea de un albarán confirmado declarando canal `'sistema'`— y proponía:
*«el sitio donde se cerrarían todas de golpe es `fn_rpc_contexto(p_canal)` …
queda propuesto y no hecho»*. **La 040 es esa migración.**

Lo que cambia, con las cifras re-medidas (las de la versión anterior estaban
caducadas: decía «~20 RPC» y «61 apariciones de `p_canal` en 24 migraciones», y
hoy son **36 RPC** y **261 apariciones en 30 migraciones**):

- El veto vive **una vez**, en el embudo, y cubre las **36** RPC que lo llaman
  —que son todas las canónicas, y las 36 lo llaman **antes de escribir nada**
  (comprobado una por una, por posición de la llamada frente a su primera
  escritura y leyendo lo que se ejecuta en medio).
- Desde una sesión de navegador (`authenticated`), `p_canal` distinto de
  `'web'` → `canal_no_permitido`. Es **lista blanca del navegador**, no
  prohibición del canal: `'bot'` y `'sistema'` siguen siendo legítimos para el
  `service_role` (las Edge Functions) y para quien no trae JWT (los crons y la
  suite). Probado por los dos lados en `supabase/tests/veto_canal_contexto.sql`.
- Las **3** RPC de corrección (034/038) conservan su veto interno, que va antes
  de llamar al embudo, así que para ellas sigue saliendo su texto. Mismo código,
  dos textos: se deja a propósito, igual que la 037 conservó la comprobación
  redundante de `corregir_linea_recepcion`.
- La 040 además **revoca el `execute` del embudo a `authenticated`**: nadie lo
  llamaba directamente y sin el revoke una llamada directa contestaba
  `permission denied for function fn_rol_jwt` (42501) en vez de un código
  tipado, porque el embudo es `security invoker` y la 039 le quitó a
  `authenticated` el `execute` de `fn_rol_jwt`.
- **Lo que sigue abierto, dicho y no tapado**: el veto es *fail-open*. Si algún
  día `fn_rol_jwt()` dejara de devolver `'authenticated'` para una sesión de
  navegador, el veto dejaría de proteger sin hacer ruido — y ahora eso afectaría
  a 36 RPC en vez de a 3. La forma cerrada («solo `service_role` puede declarar
  canal ≠ web») tumbaría la suite entera, que fija los claims sin fijar el rol.
  Queda escrito en la cabecera de la 040, con su medición.

- **La cadena de correcciones es LINEAL por construcción.** `select … for update`
  sobre la línea serializa dos correcciones simultáneas (la segunda sale por
  `linea_corregida`), y los índices únicos parciales
  `recepcion_lineas_una_correccion` / `lotes_una_correccion` lo hacen imposible
  incluso por otra vía de escritura. Importa porque `fn_lote_cabeza` recorre la
  cadena **asumiendo** que es lineal: con dos hijos elegiría una rama sin
  decirlo. Es la misma garantía que `recetas` (012) y `registros_appcc` (029) ya
  tenían y que a estas dos tablas les faltaba. (Guardas de cadena hay **dos**, no
  cuatro: de los cuatro índices del esquema que mencionan `corrige_a`, dos son
  los de nombre/slug vigente de `recetas`.)
- **El impacto se persiste** en `correcciones_impacto` (append-only, por tenant,
  con autor, canal y motivo), no solo se devuelve: antes vivía en la respuesta
  HTTP y cerrar la pestaña borraba la única copia de qué informes fijados
  dejaban de cuadrar. **Nada la lee todavía**: el dato queda a salvo para quien
  tenga SQL, no en una pantalla para Elena. Esa superficie es trabajo aparte.
- **Se arregló de paso una fuga cross-tenant** que tenía la versión 030: leía
  `informes_generados` sin filtro de tenant dentro de una `security definer`
  (que salta RLS), así que la lista podía incluir informes de otro obrador.
- **`informes_fijados_afectados` incluye el día de la recepción**, además del
  rango de vigencia del lote. Sin eso, un lote que nunca se abrió daba lista
  vacía aunque el snapshot de ese día liste la recepción y sus líneas.

**El ROL no se exige, y es una decisión de producto, no un olvido.** Elena es
`operadora` (medido en producción el 17-oct: `Javi`/`Demo` admin, `Elena`
operadora): exigir `admin` aquí le quitaría la pantalla que el #106 le acaba de
dar para arreglar sus propios errores de tecleo. Lo que sí se exige es que el
perfil esté **activo**.

**Qué sigue a `corregido_por` y qué no** (medido, no supuesto): el motor resuelve
siempre por la cabeza de cadena — `fn_resolver_ingrediente_directo` usa
`fn_lote_cabeza` en los tres caminos del override y `fn_resolver_intermedia` en
los dos de elaboraciones, y `lote_vigente` filtra `corregido_por is null`. Las
asignaciones manuales (`produccion_lotes`) guardan el `lote_id` **viejo** para
siempre, y es correcto: esa fila es el registro histórico de lo que se decidió
aquel día; la resolución a la cabeza se hace en lectura.

## Orden de bloqueo: recepción → línea → lote (migración 035)

**La regla, para quien escriba la siguiente RPC**: si una función toca varias de
estas tres tablas, toma sus locks **en este orden y nunca al revés**:

```
recepciones  →  recepcion_lineas  →  lotes
```

Para *saber* a qué recepción pertenece una línea, o a qué línea un lote, hace
falta leer antes la fila de abajo: esa lectura de **navegación** va sin lock y no
decide nada, solo da el id por el que se entra arriba. **Toda comprobación de
estado se hace sobre la lectura con lock.** Cuando se bloquean varios lotes a la
vez se hace en un único `select … order by id … for update` (`fn_lock_lotes`),
que es orden total.

| RPC | Qué bloquea |
|---|---|
| `confirmar_recepcion` | recepción `for update` |
| `anular_recepcion` | recepción `for update` → líneas vigentes `for update` → `fn_lock_lotes` por línea |
| `quitar_linea_recepcion` | recepción `for update` → línea `for update` → `fn_lock_lotes` |
| `corregir_linea_recepcion` | recepción `for share` → línea `for update` → lote vigente `for update` |
| `abrir_lote` | línea origen `for share` → lote objetivo `for update` → lote relevo `for update` |
| `agotar_lote` | línea origen `for share` → lote `for update` |
| `corregir_fechas_lote` | línea origen `for share` → lote `for update` |

`for share` en vez de `for update` cuando la función **no escribe** esa fila pero
necesita que nadie la cambie mientras decide (corregir una línea no modifica su
albarán, pero no puede permitir que lo anulen a la vez). Los dos modos se
excluyen entre sí, así que serializan igual; lo que `for share` no hace es
serializar dos correcciones de líneas distintas del mismo albarán, que es
trabajo legítimo en paralelo.

**Por qué no hay interbloqueo**: ninguna función pide un lock de un nivel
superior al que ya tiene. La única que bloquea dos filas del mismo nivel sin
`order by id` es `abrir_lote` (objetivo y relevo), y ahí no puede haber ciclo:
exigiría que los dos lotes estuvieran abiertos a la vez, y abrir un lote ya
abierto se rechaza con `lote_ya_abierto` antes de buscar relevo.

**Lo que esto arregla** (y que ningún trigger impedía — comprobado:
`fn_lotes_inmutabilidad` y `fn_recepcion_lineas_inmutabilidad` miran qué columnas
cambian y bajo qué RPC, no si la fila es la vigente):

- **UPDATE perdido.** Cinco RPC leían una fila sin lock, comprobaban su estado y
  después hacían `update … where id = <el que leyeron>`. Una corrección que
  confirmase en medio dejaba anulada la línea vieja y viva la nueva, o abierto el
  lote viejo y el vigente cerrado para siempre. Con `for update` la segunda
  transacción espera, re-lee la versión comprometida y sale por el error tipado
  que ya existía (`linea_corregida`, `lote_corregido`): ni códigos nuevos ni la
  misma regla escrita en dos sitios.
- **Línea viva en un albarán anulado.** `anular_recepcion` solo alcanza las filas
  de su snapshot, así que una línea recién nacida de una corrección simultánea se
  le escapaba; y al revés, la corrección leía `estado = 'confirmada'` sin lock y
  el trigger de inmutabilidad deja pasar un INSERT con `corrige_a` sobre
  `'descartada'`. Lo cierra el `for share` de la recepción.
- **Lote abierto colgando de una línea anulada.** `fn_lote_anulado` (en
  `abrir_lote`) y `fn_linea_atada` (en `quitar_linea_recepcion`) se preguntaban
  lo mismo desde los dos lados sin lock, y las dos podían contestar «no» a la
  vez.

Suites: `supabase/tests/orden_bloqueo_concurrencia.sh` (dos sesiones reales, dos
procesos `psql`; la segunda duerme con el lock ya tomado, así que el cruce es
determinista y no una carrera que se gana por azar) y
`supabase/tests/orden_bloqueo.sql` (lo que sí se mide en una sola sesión: el
índice único de lotes por comportamiento y quién puede declarar canal
'sistema'). Va en `.sh` y no en `.sql` porque `dblink` exige contraseña a un
no-superusuario y el `postgres` de Supabase no lo es: en local pasaba y el CI
lo tumbó.

## Validaciones de fechas de lote (migración 041, 23-oct-2026)

`abrir_lote`, `corregir_fechas_lote` y `corregir_linea_recepcion` (solo si la corrección cambia de ingrediente) llaman a `fn_validar_fechas_lote` (interna e INVOKER, EXECUTE solo `service_role`). `corregir_cabecera_recepcion` valida la fecha del albarán con las mismas reglas vistas desde el albarán. `fn_hoy_local()` = `fn_dia_local(now())` (día de Madrid). Errores tipados:

| Código | Cuándo |
|---|---|
| `fecha_futura` | apertura o agotamiento > hoy (`fn_hoy_local()`, Europe/Madrid), o fecha de albarán futura al corregir su cabecera. Bloquea. |
| `apertura_anterior_albaran` | apertura < fecha del albarán del que viene el lote (los de elaboración no se comprueban); o, al corregir la cabecera, nueva fecha del albarán > apertura de un lote vigente suyo. |
| `lote_solapado` | el intervalo `[apertura, agotamiento)` pisa el de otro lote vigente del mismo ingrediente. Un lote abierto no tiene fin. Un lote nuevo puede empezar el día en que acaba el anterior. Un lote abierto y agotado el mismo día pisa a otro que lo cubra por dentro (no si solo toca su borde). No cuentan anulados, versiones corregidas ni cerrados. |
| `otro_lote_abierto` | el rival está abierto y el nuevo también (el invariante de siempre; mismo código que en la 036). |

Es una comprobación en la RPC, no una restricción: la carrera entre dos transacciones concurrentes la cierra la 042 (exclusión `gist`, `btree_gist` ya instalada por la 041). Con los dos solapes que hay hoy en producción la 041 se aplica sin tocarlos; corregir uno de los dos exige fechas que dejen de pisar al otro.

Vuelta atrás de la 041: `supabase/rollbacks/20261023130000_validaciones_fechas_lote_rollback.sql` (ejecutar con `psql --single-transaction`); la suite `supabase/tests/rollback_041.sql` lo comprueba en CI. Mensajes de error con fechas en DD-MM-YYYY.

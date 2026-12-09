# Esquema 001 — matriz de propiedad y decisiones transversales

| | |
|---|---|
| **Producto** | Trazabilidad (multi-tenant; tenant fundador: Vynia) |
| **Tarea** | T04 (FUND) · Etapa E0 del Plan F1 |
| **Dependencias** | T01 (repo) · T03 (`directives/resolucion-trazabilidad.md`, **normativo**: nada de aquí lo contradice) |
| **Consumidores** | T10–T13 (DDL), T12 (inmutabilidad), T15 (suite RLS), T17 (fixtures), T20 (autoría API), T25–T29 (RPCs de dominio), T31 (informe), T41 (lote interno), T42/T78 (cierre de día) |
| **Fuentes** | `docs/spec-trazabilidad-vynia.md` (el plan de fase F1 y sus adendas no se incluyen en esta copia) |
| **Alineado con** | T03 (`docs/resolucion-trazabilidad.md`, normativo) · T06 (`docs/esquema-extraccion.md`, §10–§11) · T07 (`docs/sync-produccion.md` (no incluido en esta copia), §3.4/§7.1 — **T04 es la única fuente del DDL** de `pedidos_ref`/`sync_runs`) · T08 (`docs/contrato-notion-pedidos.md`) · T09 (maqueta del informe) |
| **Estado** | APROBADO por Javi el 2026-07-07 (revisión guiada de las decisiones D1–D32 y reglas 1–17)|
| **Fecha** | 2026-07-06 |

Este documento cierra todo lo que la crítica adversarial señaló sin dueño: quién posee cada tabla y cada operación, qué es inmutable y desde cuándo, dónde está la frontera borrador/confirmado, cómo se corrige sin editar en silencio, cómo se identifica un lote interno, quién firma lo que entra por el bot y qué significa "fijar un informe". T10–T13 escriben el DDL contra este documento; T12 y T15 lo convierten en triggers y tests. Si durante la implementación aparece una decisión de esquema no cubierta, se amplía este documento primero y se codifica después.

---

## 1. Alcance y principios

### 1.1 Qué cierra este documento

1. Matriz de propiedad de **todas** las tablas y operaciones de F1 (§2).
2. Clase de inmutabilidad de cada tabla, y de cada columna donde la tabla es mixta (§3).
3. Frontera borrador/confirmado: qué es editable, qué crea lotes y cuándo (§4).
4. Modelo único de corrección con histórico, autoría y propagación (§5).
5. Formato y unicidad del lote interno (§6).
6. Autoría real a través del bot (§7).
7. Política de informe: vista viva + snapshot inmutable (§8).
8. DDL propuesto completo de la 001 (§9) y veto a tablas F2/F3 (§10).

### 1.2 Principios no negociables

1. **Una operación, una implementación, un dueño.** Cada mutación de datos tiene exactamente una RPC canónica con un dominio propietario. Bot y web son consumidores de las mismas RPCs, nunca implementaciones paralelas.
2. **Todo el DDL de la 001 lo escribe FUND** (T10–T13). Los dominios son dueños de la *semántica* de sus tablas y de sus RPCs; aportan requisitos, no migraciones propias.
3. **BOT no posee tablas ni RPCs.** Su dominio son flujos y handlers de Telegram; todo dato que escribe pasa por una RPC de otro dominio, con autoría de persona real (§7).
4. **Tres capas de defensa, cada una con su trabajo**: RLS aísla tenants; los triggers imponen inmutabilidad; las RPCs `SECURITY DEFINER` son la única vía para las transiciones legales. Ninguna capa confía en las otras dos.
5. **Multi-tenant desde la primera fila.** `tenant_id NOT NULL` + política RLS en todas las tablas. Sin excepciones (la lista blanca de T15 nace vacía).
6. **Anti-sobre-ingeniería explícita.** Un obrador, decenas de filas al día. Por decisión: sin particionado, sin colas, sin vistas materializadas, sin FKs compuestas por tenant (las FKs son simples; el aislamiento lo garantizan RLS + RPCs bajo `current_tenant_id()` + la suite T15), sin versionado formal de BOM, sin soft-delete genérico. Cada una de estas ausencias es deliberada.
7. **T03 manda sobre el motor.** Este documento solo aporta el sustrato físico que las reglas de resolución exigen (fechas de vigencia, índice único parcial, unicidades, cadenas de corrección). Donde T03 y el plan divergían en un matiz, aquí se resuelve y se registra (§6, decisión D10).

---

## 2. Matriz de propiedad

### 2.1 Dominios

| Código | Dominio | Responsabilidad |
|---|---|---|
| **FUND** | Fundación | Núcleo multi-tenant, auth, audit, inmutabilidad, corrección genérica, catálogo compartido, Storage, CI |
| **RCP** | Recepción | Albaranes/tickets, extracción por visión, borradores, confirmación de recepciones |
| **LOT** | Lotes | Ciclo de vida de lotes de proveedor, matching/alias, overrides de asignación |
| **RCT** | Recetario | Recetas, BOM 2 niveles, pipeline PDF, elaboraciones intermedias |
| **SYNC** | Producción | Cierre de día (foto de la hoja), lote interno, pedidos de Notion como contraste, sync runs |
| **TRZ** | Trazabilidad | Motor de resolución, vistas de dashboard, informe por día y su fijado |
| **BOT** | Bot Telegram | Solo flujos/handlers. **No posee datos** |

### 2.2 Tablas de la 001

"Momento de confirmación" = instante a partir del cual aplican las reglas de inmutabilidad de §3. Las clases (A–E) se definen en §3.1.

| # | Tabla | Dueño | Clase | Momento de confirmación |
|---|---|---|---|---|
| 1 | `tenants` | FUND | D (admin) | — |
| 2 | `perfiles` | FUND | D (admin) | — |
| 3 | `identidades_telegram` | FUND | D (admin) | — |
| 4 | `api_keys` | FUND | D (admin; hash nunca reversible) | — |
| 5 | `proveedores` | FUND (catálogo; alta rápida vía RPC de RCP) | D | — |
| 6 | `ingredientes` | FUND (catálogo; Adenda 2) | D | — |
| 7 | `alias` | LOT (T18) | D (única tabla con DELETE permitido, ver §3.6) | — |
| 8 | `productos` | SYNC (nueva, justificación en §2.4) | D con `slug` congelado | — |
| 9 | `producto_mapeos` | SYNC (T44) | D por activación/desactivación | — |
| 10 | `receta_pdfs` | RCT (T36) | E operativa | — |
| 11 | `recetas` | RCT (T39) | D hasta la validación; **B tras validarse** (inmutable: corrección por versión nueva con `corrige_a`, T03 §6.5); `tipo` y `slug` congelados siempre | `validada_en` |
| 12 | `receta_lineas` | RCT | D hasta la validación de su receta; congeladas con ella (solo versión nueva) | con la receta |
| 13 | `recepciones` | RCP (T27/T35) | B; cabecera confirmada con lista cerrada de columnas corregibles vía RPC (§3.4) | transición `borrador → confirmada` vía `confirmar_recepcion` |
| 14 | `recepcion_lineas` | RCP | B | con su recepción |
| 15 | `recepcion_fotos` | RCP (T65; nueva, flujo multi-foto Mercadona — T06 §10) | B (libres en borrador, congeladas con su recepción) | con su recepción |
| 16 | `lotes` | LOT (T25) | **C por columna** (§3.3) | nacen confirmados (solo los crea `confirmar_recepcion`) |
| 17 | `elaboraciones` | RCT (T40) | B | nacen confirmadas (§4.4) |
| 18 | `elaboracion_lotes` | RCT | B (congelados con su elaboración, T03 §6.2; sin inserciones posteriores) | con su elaboración |
| 19 | `cierres_dia` | SYNC (T42/T78; nueva, justificación en §2.4) | B | transición `borrador → confirmado` vía `cerrar_dia_produccion` |
| 20 | `producciones` | SYNC (T42) | B (incluye `receta_id` congelada al confirmar el cierre, T03 §4.6) | nacen confirmadas (las crea `cerrar_dia_produccion` o alta manual RPC) |
| 21 | `produccion_lotes` | LOT (T26) | B por anulación (§5.2) | nacen confirmadas |
| 22 | `pedidos_ref` | SYNC (T43) | E operativa — **referencia, no compliance** (T07 §3.4): ingesta del sync + corrección manual web, siempre con audit normal | — |
| 23 | `sync_runs` | SYNC (T45) | E operativa | — |
| 24 | `informes_generados` | TRZ (T31) | **A append-only** | al insertar |
| 25 | `audit_log` | FUND (T12) | **A append-only** | al insertar |

Fuera del DDL de la 001 pero dentro de la matriz de propiedad: **buckets de Storage** (fotos de recepción, hojas de cierre, PDFs) son de FUND y se crean exclusivamente en T13 (rutas `{tenant_id}/…`, sin DELETE ni overwrite); las **vistas de dashboard** son de TRZ (T30, migración posterior).

### 2.3 Operaciones canónicas (RPCs y funciones)

Una sola implementación por operación. Quien necesite la operación, consume esta fila; implementar una variante propia es un bug de diseño.

| Operación | Dueño | Tarea | Consumidores | Notas |
|---|---|---|---|---|
| `current_tenant_id()` / contexto de sesión | FUND | T10 | todas las políticas RLS | JWT o GUC fijado por `autenticar_api` |
| `autenticar_api(api_key, telegram_user_id?)` | FUND | T20 | Edge Functions (bot, sync) | resuelve tenant + perfil + canal; desconocido → 403 (§7) |
| `match_entidad(tipo, texto)` | LOT | T18 | RCP, RCT, SYNC | único matching; una tabla `alias` por tipo |
| `alta_rapida_entidad(...)` | RCP | T28 | bot (T66), web (T49) | alta mínima + alias en una llamada |
| `confirmar_recepcion(recepcion_id, ...)` | RCP | T27 | bot (T63/T65), web (T49/T50) | **superficie única** de confirmación; crea los lotes |
| `descartar_recepcion(recepcion_id, motivo)` | RCP | T35 | bot, web | única salida alternativa del borrador |
| `abrir_lote(...)` / `agotar_lote(...)` | LOT | T25 | bot (T67), web (T51) | abrir agota el anterior en la misma transacción (P1) |
| `asignar_lote_a_produccion(...)` / anulación | LOT | T26 | bot (T68), web (T51) | escribe/anula overrides sobre la clave natural (T03 §4.4) |
| `corregir_registro(tabla, id, cambios, motivo)` | FUND | T12 | web (T51/T56/T57), bot (T64) | **fachada única** de corrección; estrategias por tabla (§5.3) |
| `corregir_recepcion_confirmada(...)` | FUND/RCP | T29 | web (T49) | estrategia con propagación e informe de impacto (§5.4); única vía de corrección de cabecera confirmada (§3.4) |
| `registrar_temperatura(recepcion_id, rango)` | RCP | T63 | bot (T63), web (T49) | cierra `temperatura_estado = 'pendiente'` tras la confirmación (única transición legal, §3.4); T70 la reclama hasta entonces |
| `bom_expandido(receta_id)` | RCT | T22 | motor TRZ (T23) | lista plana niveles 1–2; **no resuelve nada** |
| `validar_receta(...)` | RCT | T39 | web (T55) | congela la receta: desde `validada_en` es inmutable (§3.6) |
| `corregir_receta_validada(receta, motivo)` | RCT | T39/T55 | web (T55) | ✅ **031 (21-sep)**: abre un BORRADOR copia (`corrige_a` + motivo + líneas); la vieja se marca `corregida_por` al **validar** el borrador (`validar_receta`, mismo swap atómico + repunte de mapeos). Ver `docs/corregir-receta-validada.md`. Jamás edición in-place |
| `proponer_elaboracion(...)` / `crear_elaboracion(...)` | RCT | T40 | bot (T69), web (T56) | propuesta efímera y determinista; confirmar persiste todo (§4.4) |
| `generar_lote_interno(slug, fecha)` | SYNC | T41 | `cerrar_dia_produccion`, `crear_elaboracion` | formato de §6; determinista |
| `cerrar_dia_produccion(cierre_id)` | SYNC | T42/T78 | bot (T78), web (T57) | confirma el cierre, crea `producciones`, enlaza overrides pendientes |
| `crear_produccion_manual(...)` | SYNC | T42/T57 | web (T57) | alta manual excepcional, misma unicidad y lote interno |
| `reprocesar_pendientes()` | SYNC | T44 | web (T58) | mapeos nuevos, sin relectura de Notion |
| `ejecutar_sync(disparo)` | SYNC | T45 | cron, web, bot (T68 intradía, T78 cierre) | api_key propia del sync, **nunca service role**; valores de `disparo` en §9 (alineados con T07 §3.1/§7.1) |
| `corregir_pedido_ref(...)` | SYNC | T57 | web (T57) | edición manual de la referencia, audit normal; sin candados: el siguiente run puede sobrescribirla (última escritura gana, T07 §5.3) |
| `resolver_pedidos_por_nombre(texto, producto, motivo?)` | SYNC | **032 (21-sep)** | web (Informes) | aprende el alias `producto_crudo → producto` (tabla `alias`, T18) y resuelve TODOS los pedidos vigentes sin producto con ese texto normalizado; los siguientes los casa `reprocesar_pendientes`. Idempotente; motivo obligatorio si toca un día con informe fijado (y entonces no toca nada sin él) |
| `descartar_pedidos_por_nombre(texto, motivo, recordar)` | SYNC | **032 (21-sep)** | web (Informes) | anula en bloque los pedidos vigentes sin producto con ese texto y (si `recordar`) apunta el nombre en `pedidos_nombres_descartados`: el sync mete anulados los siguientes. Sin recordarlo, la anulación no sobrevive al run siguiente (§5.1: reaparición = reactivación) |
| `dejar_de_descartar_nombre(descarte_id)` | SYNC | **032 (21-sep)** | web (Informes) | retira el nombre (mira al futuro: no reactiva lo ya anulado) |
| `lote_vigente(ingrediente, fecha)` | TRZ | T21 | motor (T23) | T03 §4; solo fechas, nunca `estado` |
| `trazabilidad_produccion(produccion_id)` | TRZ | T23 | `informe_dia`, web, bot | **el único motor** de resolución de cadena |
| `informe_dia(fecha)` | TRZ | T31 | web (T60), bot (T71) | vista viva; contrato JSON único (§8) |
| `fijar_informe(fecha)` | TRZ | T31 | web (T60), bot | snapshot append-only en `informes_generados` (§8) |
| Vistas de pendientes/dashboard | TRZ | T30 | web (T51/T62), bot (T70) | ninguna pantalla hace queries propias de dominio ajeno |

### 2.4 Tablas nuevas respecto a la lista del plan: `productos` y `cierres_dia`

Dos adiciones que este documento introduce y cierra, ambas consecuencia directa de la Adenda 1:

- **`productos`**: el lote interno `{SLUG}-{YYYYMMDD}` y la unicidad `(tenant, producto, fecha)` (P2, T03 decisión 6) exigen una identidad estable de producto con un **slug congelado** — no basta con texto libre de la hoja o de Notion. `producto_mapeos` deja de ser catálogo y queda como lo que T44/T58 describen: la relación activable/desactivable producto → receta. El catálogo de productos se puebla **manualmente** (carga inicial en la sesión T72 y altas puntuales): en F1 no hay lectura de catálogo externo y nada crea productos internos automáticamente (T07 §6); `productos.notion_id` es solo una referencia informativa nullable.
- **`cierres_dia`**: el requisito transversal "borradores en BD confirmables ≥24h, nunca estado en memoria del bot" aplica a la foto de la hoja de fin de jornada igual que a los albaranes. La foto, la extracción, el contraste con pedidos y la confirmación única de T78 necesitan una fila persistente. Las `producciones` nacen al confirmarla, exactamente como los `lotes` nacen al confirmar una recepción.

### 2.5 Reglas de la matriz

1. Añadir una tabla o RPC a F1 exige añadir su fila aquí, con dueño y clase, **antes** de escribir la migración.
2. Ningún dominio escribe en tablas de otro salvo a través de la RPC canónica del dueño.
3. Las Edge Functions de cada dominio (T34, T36, T45, T77) implementan sus endpoints contra el esqueleto de auth de FUND (T20); FUND no implementa endpoints de dominio (objeción FUND-12, resuelta).

---

## 3. Inmutabilidad por tabla y por columna

### 3.1 Clases

| Clase | Nombre | Semántica |
|---|---|---|
| **A** | Append-only absoluto | Solo INSERT. UPDATE y DELETE bloqueados por trigger para todos, incluidas las RPCs |
| **B** | Inmutable tras confirmación | Editable en borrador (si lo hay); tras confirmar, congelado. Las correcciones **crean filas nuevas** (§5), jamás editan; solo las columnas de marcado de corrección/anulación mutan, y solo vía RPC |
| **C** | Inmutabilidad por columna | Columnas de identidad congeladas desde la creación; columnas de ciclo de vida mutables **solo** vía RPC canónica |
| **D** | Catálogo con audit | Edición libre por usuarios del tenant, con `audit_log` normal. No es compliance |
| **E** | Operativa de sistema | La escribe un proceso (sync, pipeline) bajo su RPC; no es compliance, sí queda auditada |

### 3.2 Clasificación por tabla

Resumen operativo (el detalle de las mixtas, en §3.3–§3.6):

- **A**: `audit_log`, `informes_generados`, `correcciones_impacto` (añadida por la
  034: append-only puro — el informe de impacto de cada corrección, con autor,
  canal y motivo; nada la referencia y nadie la edita nunca).
- **B**: `recepciones`, `recepcion_lineas`, `recepcion_fotos`, `elaboraciones`, `elaboracion_lotes`, `cierres_dia`, `producciones`, `produccion_lotes`; `recetas`/`receta_lineas` desde `validada_en` (versión nueva con `corrige_a`, §3.6).
- **C**: `lotes`; la cabecera de `recepciones` confirmada (lista cerrada de columnas corregibles, §3.4).
- **D**: `tenants`, `perfiles`, `identidades_telegram`, `api_keys`, `proveedores`, `ingredientes`, `alias`, `productos`, `producto_mapeos` (solo activar/desactivar — T03 §4.6), `recetas`/`receta_lineas` hasta la validación.
- **E**: `receta_pdfs`, `pedidos_ref` (referencia, no compliance: también corrección manual vía RPC — T07 §3.4), `sync_runs`.

### 3.3 `lotes`: detalle por columna (resuelve la contradicción FUND-7 vs LOT-1/2)

Un lote nace confirmado (solo lo crea `confirmar_recepcion` o la corrección T29) y **nunca se borra**.

| Columnas | Régimen |
|---|---|
| `id`, `tenant_id`, `ingrediente_id`, `recepcion_linea_id`, `n_lote`, `caducidad`, `creado_en` | **Congeladas desde la creación.** Cualquier UPDATE falla por trigger, venga de donde venga. Un nº de lote mal confirmado no se edita: se corrige vía T29 (lote nuevo enlazado, erróneo marcado — §5.3) |
| `estado`, `fecha_apertura`, `fecha_agotamiento` | Mutables **solo** bajo `abrir_lote` / `agotar_lote` / corrección auditada (GUC `app.rpc`, §3.7). CHECK de coherencia estado↔fechas en BD. El motor no lee `estado` jamás (T03 decisión 2): es UI/dashboard |
| `corregido_por`, `motivo_correccion` | Solo vía RPC de corrección, una única vez (`NULL → valor`) |

Invariante P1 en BD: índice único parcial `(tenant_id, ingrediente_id) WHERE estado = 'abierto' AND corregido_por IS NULL` — imposible tener dos lotes abiertos del mismo ingrediente aunque una RPC tuviera un bug.

### 3.4 `recepciones` y `recepcion_lineas`

- **En estado `borrador`**: todas las columnas de negocio son editables libremente (con audit normal); las líneas y las fotos del borrador (`recepcion_fotos`, flujo Mercadona) se crean, editan y borran. Es la zona de trabajo de la extracción, de la fusión ticket↔etiquetas (T06 §10) y de las correcciones previas a confirmar.
- **Transición de estado**: exclusiva de `confirmar_recepcion` / `descartar_recepcion`. El trigger valida además **en BD** (no solo en la RPC): recepción con líneas, cada línea con ingrediente + nº de lote + caducidad resueltos, `check_etiquetado_sg` respondido, y si hay ingredientes refrigerados, temperatura `registrada` (con valor) o `pendiente` explícito.
- **Tras `confirmada` o `descartada`**: la cabecera pasa a régimen de **inmutabilidad por columna** (como `lotes`, clase C). Las líneas solo admiten el marcado `corregida_por`/`motivo_correccion` bajo la RPC T29 (la inserción de líneas nuevas exige `corrige_a` apuntando a la corregida), y `recepcion_fotos` queda congelada con su recepción. Sobre la cabecera confirmada existen exactamente **dos transiciones legales**, ambas por lista cerrada de columnas y solo bajo su RPC (el trigger de §9 rechaza todo lo demás):
  1. **Cierre de la temperatura pendiente** — `registrar_temperatura` (T63): única transición `temperatura_estado 'pendiente' → 'registrada'` (con valor obligatorio). Ciclo de vida completo: la confirmación con refrigerados admite `pendiente` explícito; el hueco aparece en el informe como hueco de captura del día (§8.1) y T70 lo reclama a diario; cuando Elena registra el valor por bot o web, la RPC lo estampa con autor y canal y el hueco desaparece de la vista viva (en un informe ya fijado queda como divergencia visible, §5.5). `pendiente` no es un callejón sin salida: es un pendiente reclamado con una única puerta de cierre.
  2. **Corrección de cabecera** — `corregir_recepcion_confirmada` (T29): solo `proveedor_id`, `fecha`, `check_etiquetado_sg`, `etiquetado_incidencia`, con `motivo` obligatorio y diff en audit. No hay cadena `corrige_a` en la cabecera porque el dato de compliance con historia propia vive en líneas y lotes (que sí la tienen); la cabecera se corrige por columna, exactamente como las fechas de ciclo de vida de `lotes` (D7).
  3. **Anulación del albarán entero** — `anular_recepcion` (migración 030, reporte de Elena VYNIA-GESTION-PEDIDOS-11): `estado 'confirmada' → 'descartada'` con `descartada_en` y `motivo_descarte`, y nada más. No se añade un estado nuevo al enum: `'descartada'` ya significa «esto no cuenta» en todo el sistema (`informe_dia` la excluye desde la 007, `confirmar_recepcion` la rechaza), y `confirmada_en is not null` distingue una anulación posterior de un borrador tirado.

- **Línea añadida a mano a un borrador (21-sep-2026, sin migración)**: la web inserta la fila directamente con el rol `authenticated` —el grant `insert, update, delete` sobre `recepcion_lineas` de la 001 ya lo permite, RLS por `tenant_id` y trigger que solo admite líneas nuevas en `borrador`— con `extraido = {"origen":"manual"}` (las leídas por el modelo llevan su snapshot de extracción). Es la marca que distingue una línea puesta por una persona; el audit la recoge en `datos_despues` (canal `web`, autor). Confirmar exige lo mismo que a cualquier línea (ingrediente, nº de lote y caducidad). Suite: `supabase/tests/recepcion_lineas_manuales.sql`.
- **Retirada de una línea (030)**: `recepcion_lineas` gana tres columnas de marcado —`anulada_en`, `anulada_por`, `motivo_anulacion`, con check de completitud— y la RPC `quitar_linea_recepcion`. Es el caso «este producto venía en el albarán pero no llegó en la caja», distinto de la corrección T29 (que sustituye una línea por otra). En `borrador` la línea se borra de verdad, como siempre, pero pasando por la RPC para que el audit guarde el motivo. En `confirmada` se marca: la fila se queda, **su lote también** (nunca se borra nada), y ese lote queda inutilizable.
  - **Guardarraíl, no negociable**: no se anula nada de lo que cuelgue algo. Si el lote de esa línea tiene `fecha_apertura`, o lo registra una `elaboracion_lotes`, o lo declara un `produccion_lotes` vivo, tanto `quitar_linea_recepcion` como `anular_recepcion` fallan y nombran qué lo ata. Ese caso es una **corrección** (T29), no una retirada: la cadena de un día ya producido no se deshace marcando una casilla. `anular_recepcion` es además todo-o-nada: una sola línea atada aborta el albarán completo.
  - **Consecuencia**: un lote anulado es siempre un lote que nunca se abrió, así que `lote_vigente` (que exige `fecha_apertura`) no podía elegirlo. Aun así se blinda por tres sitios más: `abrir_lote` y `corregir_fechas_lote` se niegan a darle fecha de apertura (`lote_anulado:`), y `lote_vigente` lo excluye explícitamente. Las líneas anuladas desaparecen de `fn_informe_payload`; el albarán anulado entero ya desaparecía solo por el filtro `estado <> 'descartada'`.

### 3.5 Registros nacidos confirmados

`elaboraciones`, `elaboracion_lotes`, `producciones` y `produccion_lotes` no tienen fase de borrador en su propia tabla (el borrador vive aguas arriba: propuesta efímera del bot o `cierres_dia`). Desde el INSERT:

- INSERT solo bajo su RPC canónica (trigger `fn_insert_solo_rpc`).
- UPDATE solo puede tocar las columnas de marcado (`corregida_por`/`motivo_correccion`, o `anulada_*` en overrides, o el enlace `produccion_id` que el cierre estampa en los overrides registrados a mediodía — T03 decisión 6), y solo bajo RPC.
- DELETE prohibido siempre.
- **`elaboracion_lotes`, además, no admite inserciones posteriores**: sus filas solo pueden insertarse en la misma transacción que crea su elaboración (trigger de §9). Añadir un lote a una elaboración de ayer bajo `corregir_registro` alteraría una composición congelada (T03 §6.2 / decisión 9); la vía legal es siempre una elaboración nueva con `corrige_a`. Caso explícito de la suite T24.

### 3.6 Catálogo editable libre (con audit normal)

No son registros de compliance y se editan sin ceremonia, siempre con `audit_log`:

- `ingredientes.composicion`, `ingredientes.alergenos`, `ingredientes.nota_alergenos` (Adenda 2), `refrigerado`, `nombre` (las FKs son por id: renombrar no reescribe la historia), `activo`.
- `proveedores`, `productos` (salvo `slug`, congelado: hay lotes internos impresos con él).
- `producto_mapeos`: **solo activación/desactivación** — prohibidos el DELETE físico y el UPDATE de `producto_id`/`receta_id` (trigger en §9; requisito de T03 §4.6 y caso de la suite T24). Como la receta de cada producción se congela al confirmar el cierre (§4.3), un mapeo mal editado no puede alterar ningún árbol ya existente; la tabla queda protegida para que la auditoría cuente la historia completa.
- `alias`: **la única tabla de F1 donde se permite DELETE** — un alias contaminado se elimina y deja de resolver (T59), quedando el borrado en audit. Su `entidad_id` polimórfica se valida por trigger (existe, mismo tenant, tipo coherente — §9): el DDL no confía en que `match_entidad`/`alta_rapida` sean los únicos escritores.
- `recetas`/`receta_lineas`: edición libre hasta la validación. **Una receta validada es inmutable** (T03 §3 «Receta validada», §6.5): prohibidos la edición in-place, el borrado de líneas y el DELETE; la corrección es una **versión nueva enlazada con `corrige_a`** vía `corregir_receta_validada` (mismo `slug`, unicidades parciales sobre vigentes), y el motor expande la cabeza de la cadena. Editar el BOM actual por debajo del motor reescribiría los árboles de días pasados sin rastro utilizable. `tipo` y `slug` congelados siempre; desactivar (`activa`) sigue permitido con motivo.

### 3.7 Mecanismo técnico: tres capas

1. **Grants**: los roles de cliente no tienen UPDATE/DELETE directos sobre tablas de clase A/B/C (detalle final en T10–T12). Los INSERT directos quedan limitados a borradores y catálogo. **Los grants son barrera real, no cortesía**: como el GUC `app.rpc` es falsificable por cualquiera con capacidad SQL (`set_config('app.rpc', 'corregir_registro', true)` desde un SQL editor o una función comprometida), el trigger por sí solo no basta — la puerta que cierra el spoofing es que `authenticated` **no tiene** el privilegio de UPDATE sobre esas tablas, fije el GUC que fije; solo las RPCs `SECURITY DEFINER` (propiedad del owner) lo atraviesan. La suite T15 incluye un **test explícito de spoofing**: un cliente que fija `app.rpc` a mano e intenta mutar una tabla B/C debe fallar por grants.
2. **Triggers** (§9): imponen las reglas de esta sección aunque alguien opere con un rol privilegiado. Son la garantía que sobrevive a errores en la capa 1 y 3.
3. **RPCs `SECURITY DEFINER`**: cada RPC canónica fija `set_config('app.rpc', '<nombre>', true)` (local a su transacción) antes de mutar; los triggers solo abren la puerta si el nombre está en la lista permitida de esa tabla. Las RPCs validan tenant contra `current_tenant_id()` **para todas las filas que tocan o referencian** — no solo la insertada: por D22 las FKs no llevan tenant compuesto, así que un override que apunte a un lote, o un mapeo que apunte a una receta, debe verificarse contra el tenant de la fila referenciada (T15 exige un test de referencia cruzada por cada FK sensible). Estampan autoría (§7). Los nombres viajan como texto: la 001 puede crear los triggers antes de que existan las RPCs (que llegan en E2).

---

## 4. Frontera borrador/confirmado

### 4.1 Decisión: estado en la misma tabla, no tablas `*_borrador`

Borrador y confirmado conviven en `recepciones` (y `cierres_dia`) con una columna `estado`. Razones: cero copia de datos al confirmar (la confirmación es una transición, no una migración de filas), un solo esquema que mantener, y los triggers distinguen el régimen por `OLD.estado`. Una tabla `recepciones_borrador` separada duplicaría columnas y abriría la puerta a divergencias. Con el volumen de Vynia, la mezcla de borradores y confirmados en la misma tabla no tiene coste.

### 4.2 Ciclo de una recepción: qué crea lotes y cuándo

```
foto (Storage) ──► INSERT recepciones (borrador) + extracción IA ──► edición libre
                                                                        │
                        descartar_recepcion(motivo) ◄──────────────────┤
                                                                        ▼
                                              confirmar_recepcion (RPC única, transaccional):
                                                valida completitud (en BD, §3.4)
                                                estado → confirmada + autor + canal
                                                snapshot extraído-vs-confirmado (columna `extraido`)
                                                CREA 1 lote por línea, estado 'cerrado'
                                                audit de todo
```

- **Solo `confirmar_recepcion` crea lotes.** Un borrador jamás crea, reserva ni insinúa un lote. Recibir no es abrir (T03 §4.1): los lotes nacen `cerrado`, sin `fecha_apertura`.
- La segunda confirmación del mismo borrador falla (T27). El descarte exige motivo y también congela la fila.
- La corrección post-confirmación (T29) es la única vía que vuelve a crear lotes fuera de la confirmación, siempre enlazados por `corrige_a` (§5.3).

### 4.3 Ciclo del cierre de día (Adenda 1)

```
foto de la hoja ──► INSERT cierres_dia (borrador) + extracción IA + contraste pedidos_ref
(sin foto: crear_cierre_manual ──► INSERT cierres_dia (borrador, foto_path NULL); líneas tecleadas — 033)
                                                                        │
                                                                        ▼
                                        cerrar_dia_produccion (RPC única, transaccional):
                                          estado → confirmado + autor + canal
                                          por línea computable: INSERT producciones
                                            (cantidad = pedidos + sobrante, lote interno §6,
                                             receta_id CONGELADA del mapeo activo en ese momento — T03 §4.6;
                                             sin mapeo activo → receta_id NULL = caso sin_receta)
                                          línea NO computable (cantidad ilegible o producto sin match)
                                            → NO crea producción; queda en cierres_dia.lineas_pendientes
                                              (estampada por la propia confirmación), nunca inventada
                                          enlaza overrides de produccion_lotes registrados a mediodía
                                            (clave natural tenant+producto+fecha, T03 decisión 6)
```

Tres precisiones que cierran dudas recurrentes:

- **La confirmación no materializa asignaciones de lotes de ingredientes.** El motor de trazabilidad es de solo lectura (T03 §2.1) y resuelve por vigencia en tiempo de lectura; en `produccion_lotes` solo viven los **overrides explícitos** de T68/T51. Si el cierre escribiera asignaciones "por defecto", todo parecería override, se rompería la precedencia de T03 §4.3 y la reconstrucción histórica. (Alineado con T06 §11.6.)
- **Qué congela el cierre**: el `receta_id` de cada producción (resuelto contra la entrada activa de `producto_mapeos` en ese instante). El motor lee exclusivamente ese valor congelado y **nunca vuelve a consultar `producto_mapeos`** (T03 §4.6): cambiar un mapeo después solo afecta a cierres futuros. Si la receta congelada se corrige más tarde por versión nueva, el motor sigue la cadena `corrige_a` hasta la cabeza (T03 §6.5) — visible y auditado, nunca silencioso. El hueco `sin_receta` se cierra asignando la receta a esa producción vía corrección auditada, jamás retroactivamente por mapeo.
- **Frontera de líneas incompletas** (T03 §5 motivo 7; T06 §11.1/D11): una línea de la hoja con `pedidos` o `sobrante` ilegible o producto sin match **no puede existir como fila de `producciones`** (`cantidad NOT NULL CHECK > 0`) y **tampoco se descarta**: la confirmación la estampa en `cierres_dia.lineas_pendientes` (texto crudo + candidatos + qué falta), `informe_dia` la muestra con insignia FALTA y motivo tipado **`produccion_sin_registrar`** (§8.1), y T70 la reclama. Al resolverse (cantidad confirmada + match, vía corrección auditada / `crear_produccion_manual`), existe la producción y el hueco desaparece de la vista viva en la siguiente regeneración. Un producto realmente horneado jamás desaparece del informe. **Desde la 031** una persona puede además *descartar* una línea pendiente (basura de lectura, duplicada, ya registrada) con motivo obligatorio: no se borra ni se edita el cierre — la decisión vive en `cierre_lineas_descartadas` (append-only) y el informe la muestra en `lineas_descartadas` en vez de contarla como hueco.

Las discrepancias con los pedidos de Notion se muestran en el resumen y **nunca bloquean** (Adenda 1): el pedido es contraste, jamás dato de producción — el sync no completa cantidades (T07 §4.1). Un día con informe fijado rechaza mutaciones del sync (`discrepancia_post_cierre` en `sync_runs`, T42).

### 4.4 Elaboraciones: nacen confirmadas, sin borrador en BD

`proponer_elaboracion` (T40) calcula la propuesta (receta validada + lote abierto de cada ingrediente en la fecha) pero **no persiste nada**. Confirmar crea `elaboraciones` + `elaboracion_lotes` en una transacción, congelados desde ese instante (T03 §6.2). No hace falta borrador persistente porque no hay foto ni coste de extracción: si el mensaje de propuesta se confirma horas o un día después, la RPC recalcula la propuesta **para la fecha original** (que viaja en el callback) — la vigencia es histórica y determinista (T03 §4.1), así que el resultado es reproducible. Un ingrediente sin lote se confirma explícitamente sin lote (`lote_id NULL`): hueco heredado visible, jamás silencioso (T03 §6.3).

### 4.5 Vida de los borradores

- Confirmables **≥24h** (48h para Mercadona) desde el mismo mensaje del bot. En BD no hay TTL ni job de expiración: **un borrador nunca se autodescarta**; el recordatorio diario (T70) lo reclama hasta que un humano lo confirma o lo descarta con motivo.
- **El flujo Mercadona multi-foto aterriza así** (T06 §10): cada foto del borrador —el ticket y cada etiqueta, en cualquier orden— es una fila de **`recepcion_fotos`** con su `storage_path` y su **extracción propia por foto** (incluidas etiquetas aún huérfanas o ambiguas, que por definición no corresponden todavía a ninguna línea); el estado de la fusión determinista (`fusion-mercadona.v0`, con las decisiones manuales que sobreviven re-fusiones) vive en **`recepciones.fusion`** (jsonb). Cuando una etiqueta se materializa como línea, `recepcion_lineas.foto_etiqueta_path` la referencia. Una única confirmación final (T65).

---

## 5. Corrección con histórico y propagación

### 5.1 Patrón canónico: `corrige_a` + `corregida_por`

Para todo registro de compliance (clases B y C), corregir = **fila nueva**, nunca edición:

1. La fila nueva lleva `corrige_a → fila errónea`.
2. La RPC estampa en la errónea el puntero recíproco `corregida_por → fila nueva` en la misma transacción (única mutación permitida sobre un confirmado).
3. **Fila vigente** = la que tiene `corregida_por IS NULL` (la "cabeza de cadena" que el motor lee, T03 decisión 14). Las unicidades de negocio son índices parciales sobre filas vigentes, de modo que la corrección no colisiona con la original.
4. `motivo` obligatorio; autor = perfil real de quien corrige — **Elena o Javi, ambos** (decisión P4), cada uno con su propia autoría; snapshot completo del estado anterior en `audit_log` (`datos_antes`).
5. Nada se borra ni se oculta: original y corrección quedan enlazadas y visibles (timeline de T51, histórico de T56).

### 5.2 `produccion_lotes`: anulación en vez de cadena

Los overrides se corrigen por **anulación + fila nueva** (T26, T03 decisión 6): la fila anulada recibe `anulada_en` + `anulada_por` (perfil) + `motivo_anulacion`; si procede, se inserta una asignación nueva independiente. No hay cadena `corrige_a` porque un override puede simplemente dejar de existir (anulación sin reemplazo). El índice único parcial sobre filas no anuladas garantiza **a lo sumo un override activo** por (tenant, producto, fecha, ingrediente); si la invariante se rompiera, el motor lo trata como `requiere_override` con los conflictos como candidatos (T03 §4.5) — defensa, nunca elección.

### 5.3 `corregir_registro`: fachada única con estrategias por tabla

`corregir_registro(tabla, registro_id, cambios, motivo)` (FUND, T12) es la única puerta de entrada; despacha a la estrategia del dueño:

| Tabla | Estrategia |
|---|---|
| `recepcion_lineas` (confirmadas) | Delegación en `corregir_recepcion_confirmada` (T29): línea corregida con `corrige_a`, **lote recreado** enlazado al erróneo (`lotes.corrige_a`), lote erróneo marcado `corregido_por` — nunca borrado — e **informe de impacto** (§5.4) en la respuesta. **Retirar** una línea (el producto no llegó) no es corregirla: eso es `quitar_linea_recepcion` (030, §3.4), y solo cabe si de ella no cuelga nada |
| `recepciones` (cabecera confirmada) | Corrección por columna vía `corregir_recepcion_confirmada` — lista cerrada: `proveedor_id`, `fecha`, `check_etiquetado_sg`, `etiquetado_incidencia` — con motivo y diff en audit (§3.4). La temperatura `pendiente` se cierra solo vía `registrar_temperatura` |
| `lotes` (transiciones erróneas) | Corrección de `fecha_apertura`/`fecha_agotamiento` vía T25, con motivo, trazada en audit; las columnas de identidad jamás se editan (se corrige la línea de recepción, fila anterior) |
| `recetas` (validadas) | **Versión nueva** con `corrige_a` + líneas propias, vía `corregir_receta_validada` (T03 §6.5); mismo `slug`, unicidades parciales sobre vigentes (la RPC marca `corregida_por` en la vieja antes de insertar la nueva). Prohibido editar o borrar líneas in-place. El motor expande la cabeza de la cadena |
| `elaboraciones` | Elaboración nueva con `corrige_a` + sus `elaboracion_lotes` nuevos; la original marcada (T56). Cierra los huecos heredados (T03 §6.3). Jamás se añaden lotes a una elaboración ya confirmada (§3.5) |
| `producciones` | Fila nueva con `corrige_a` (cantidad/sobrante mal extraídos, receta asignada a una producción `sin_receta`, T57); mismo lote interno (el producto y la fecha no cambian; si cambian, es descarte + alta, no corrección) |
| `produccion_lotes` | Anulación + fila nueva (§5.2) |
| `pedidos_ref` | No es compliance: `corregir_pedido_ref` hace UPDATE normal con audit (última escritura gana frente al sync, T07 §5.3); no pasa por esta fachada |
| Catálogo (clase D) | UPDATE normal con audit; la fachada solo aporta el motivo cuando la tabla lo exige |

Correcciones sencillas desde el bot (T64) y complejas desde la web (T49/T51/T56/T57): mismas RPCs, distinta superficie.

### 5.4 Informe de impacto

Toda corrección sobre compliance devuelve (y deja en audit) su impacto:

```json
{
  "dias_afectados": ["2026-06-09", "2026-06-10"],
  "producciones": [{ "lote_interno": "BOLLITOS-20260609", "via": "vigencia" }],
  "elaboraciones": [{ "lote_interno": "CREMA-PASTELERA-20260608" }],
  "informes_fijados": [{ "fecha": "2026-06-09", "version": 2, "fijado_en": "..." }]
}
```

Cálculo (solo lectura, apoyado en el motor TRZ): para un lote corregido, toda producción cuya fecha caiga en su intervalo de vigencia `[fecha_apertura, fecha_agotamiento]` más las que lo referencien por override; toda elaboración que lo tenga en `elaboracion_lotes`, y transitivamente las producciones que consuman esa elaboración; y de esas fechas, qué informes están fijados.

### 5.5 Días fijados: anotación, nunca sustitución

Si el impacto alcanza un día con informe fijado, la corrección **procede igualmente** (el presente es corregible) pero el snapshot **no se toca ni se recalcula**: la anotación se materializa como el badge/diff de divergencia que `informe_dia` calcula al comparar la vista viva contra el último snapshot (T31, T03 decisión 14), más la entrada de audit y el impacto devuelto al autor. El pasado documentado es inmutable; la diferencia, visible. Si Javi decide que la versión corregida debe constar como fijada, fija de nuevo: versión N+1 append-only, ambas conservadas (§8).

---

## 6. Formato del lote interno

1. **Formato**: `{SLUG}-{YYYYMMDD}`. Ejemplos: `BOLLITOS-20260610`, `CREMA-PASTELERA-20260608`.
2. **Slug**: mayúsculas, sin acentos, `[A-Z0-9]` con `-` como separador (función `fn_slug`, §9). Se genera del nombre en el alta, es **único por tenant** y queda **congelado** (renombrar el producto no cambia el slug: hay etiquetas y papeles impresos con él). El último segmento es siempre la fecha, así que los guiones internos del slug no crean ambigüedad de parseo.
3. **Fecha**: día local **Europe/Madrid**, tipo `DATE`, según la definición canónica de T03 §7 (conversión `(ts AT TIME ZONE 'Europe/Madrid')::date`; la regla de madrugada 00:00–05:59 vive en los flujos de captura, no en la BD). Mismo (producto, fecha local) → mismo identificador, siempre (criterio de T41).
4. **Unicidad (P2)**: índice único parcial `(tenant_id, producto_id, fecha) WHERE corregida_por IS NULL` en `producciones`. El `lote_interno` queda funcionalmente determinado por esa clave.
   **Precisión sobre el plan**: T11 decía "unique tenant+**receta**+fecha" — redacción previa a la Adenda 1. La clave correcta usa **producto**, coherente con T03 (decisión 6: la clave natural del override es tenant+producto+fecha+ingrediente) y con el hecho de que una producción sin receta mapeada debe existir igualmente (caso `sin_receta` de T03 §8, caso 6). Este documento cierra la discrepancia a favor de `producto_id`.
5. **Elaboraciones**: mismo formato con el slug de la receta intermedia (`CREMA-PASTELERA-20260608`), unicidad parcial `(tenant_id, receta_id, fecha)` sobre filas vigentes (T03 §6.1 / decisión 8). Producciones y elaboraciones son ámbitos distintos: el identificador siempre aparece con su contexto en informes y etiquetas, y una eventual colisión de slugs entre un producto y una receta es legal (no comparten espacio de nombres).
6. **Índice único parcial P1** (un solo lote de proveedor abierto por ingrediente): definido en §3.3 y presente en el DDL. `abrir_lote` agota el anterior en la misma transacción (T25); el índice es la red si la RPC fallara.

---

## 7. Autoría vía bot

1. **`perfiles`** representa personas reales (Javi = `admin`, Elena = `operadora`), con vínculo opcional a `auth.users` (se rellena al invitar, T14).
2. **`identidades_telegram`** mapea `telegram_user_id → perfil` (requisito de T10/T20). Cuando el bot llama a la API, la Edge Function resuelve la identidad y **el autor del audit es la persona real, con `canal = 'bot'`** — nunca un usuario genérico "bot".
3. **`telegram_user_id` desconocido → 403.** Jamás se degrada la autoría (criterio de T20). Alguien nuevo en el grupo de Telegram no escribe nada hasta que Javi le crea perfil e identidad.
4. **`api_keys` por tenant y por cliente** (`bot`, `sync`): almacenadas solo hasheadas, revocables individualmente. El bot y el sync usan **su api_key, nunca la service role** (criterio de T45). La clave autentica al *cliente*; la identidad Telegram autentica a la *persona*.
5. Mecánica: `autenticar_api(api_key, telegram_user_id?)` (FUND, T20) valida el hash, resuelve tenant, perfil y canal, y fija los GUC de la transacción (`app.tenant_id`, `app.perfil_id`, `app.canal`, `app.api_key_id`). `current_tenant_id()` y `fn_audit()` leen de ahí. En la web, el JWT de Supabase Auth resuelve el perfil vía `auth.uid()`.
6. En `audit_log`, `autor_perfil_id` solo puede ser NULL con `canal = 'sistema'` (runs del sync, jobs) — CHECK en BD. Toda acción humana lleva persona.
7. **El canal tampoco se degrada** (mismo criterio que la autoría): `fn_audit` **falla cerrado**. Solo asume `canal = 'web'` cuando hay JWT (`auth.uid() IS NOT NULL`); si `app.canal` no está fijado y no hay JWT, la escritura falla con excepción en vez de registrar un canal falso. Una Edge Function del bot que olvide `autenticar_api` no produce jamás un apunte con `canal = 'web'`: produce un error visible que se arregla.

---

## 8. Política de informe: vista viva + snapshot inmutable

1. **Vista viva**: `informe_dia(fecha)` (TRZ, T31) se calcula siempre desde los datos vigentes (cabezas de cadena tras correcciones). Es la fuente única para web (T60), bot (T71) y el export futuro. Secciones: producciones con lote interno y árbol de trazabilidad completo (incluidas las líneas pendientes del cierre confirmado, con motivo `produccion_sin_registrar` — §4.3), recepciones del día (líneas, lotes, temperatura, check sin gluten), aperturas de lote, resumen de huecos y metadatos (hora del último sync).
   - **Huecos en dos familias cerradas** (contrato de T31; la maqueta T09 las rotula así): **(a) motivos del motor** — el catálogo cerrado de **7 motivos** de T03 §5: los seis que emite el motor (T23) más `produccion_sin_registrar`, que emite el propio `informe_dia` leyendo `cierres_dia.lineas_pendientes` del cierre confirmado; **(b) huecos de captura del día** — temperatura pendiente, recepción en borrador sin confirmar, cierre en borrador — lista igualmente cerrada, definida en el contrato de T31, fuera del catálogo del motor. No existen otros tipos; añadir uno exige tocar el documento correspondiente (T03 §5 o el contrato T31) y la suite a la vez.
   - **Sección «Aperturas de lote»**: las transiciones de lote son fechas de día local, no instantes (T03 §4.2); la hora y el autor que muestra esta sección se derivan del **`audit_log`** de `abrir_lote`/`agotar_lote` — **fuente declarada de esta sección en T31, la única del informe que lee audit** — e indican el momento del *registro*, no del acto físico, y así se rotula en el propio informe (T09). El emparejamiento abierto↔agotado sale del mismo apunte (abrir agota al anterior en la misma transacción, P1). Todo entra en el payload fijado. Si una corrección posterior cambia una fecha de transición, la vista viva muestra la fecha corregida junto al apunte de registro original; en un día fijado la diferencia aparece como divergencia (punto 4), nunca como reescritura.
2. **Fijar**: `fijar_informe(fecha)` inserta en `informes_generados` el **payload JSON completo del informe** (no referencias: el snapshot debe sobrevivir a cualquier corrección posterior) + hash + versión + autor + canal. La tabla es **append-only absoluto** (clase A): ni UPDATE ni DELETE, para nadie.
3. **Re-fijado = versión nueva**: `(tenant, fecha, version)` único; el vigente es el de mayor versión; ninguno se borra. El inspector puede ver qué se fijó y cuándo, siempre.
4. **Divergencia visible**: regenerar la vista viva de un día fijado compara contra el último snapshot y muestra badge/diff "difiere del informe fijado el X" (T31, T03 decisión 14). Nunca se recalcula ni sustituye el snapshot (§5.5).
5. **Protección frente al sync**: mutaciones del sync sobre un día fijado se rechazan y se registran como `discrepancia_post_cierre` en `sync_runs` (T42), datos intactos.

---

## 9. DDL propuesto de la 001

Notas previas: (a) la "001" se materializa en los ficheros de T10 (núcleo), T11 (negocio), T12 (inmutabilidad/audit) y T13 (Storage, fuera de este bloque); (b) los cuerpos de trigger son la especificación de T12 — su redacción final puede pulirse, su comportamiento no; (c) las RPCs llegan en E2: los triggers las referencian por nombre vía GUC, sin dependencia de creación.

```sql
-- ============================================================
-- 001 — Esquema F1 · Trazabilidad (multi-tenant, tenant fundador: Vynia)
-- Fuente normativa: docs/esquema-001.md (T04) + directives/resolucion-trazabilidad.md (T03)
-- ============================================================

-- ---------- Extensiones ----------
create extension if not exists pgcrypto  with schema extensions;
create extension if not exists unaccent  with schema extensions;
create extension if not exists pg_trgm   with schema extensions;

-- ---------- Tipos ----------
create type public.canal_captura as enum ('bot','web','sistema');
create type public.rol_perfil    as enum ('admin','operadora');

-- Los 14 alérgenos de declaración obligatoria (Anexo II, Regl. UE 1169/2011):
--  gluten (cereales con gluten) · crustaceos · huevos · pescado · cacahuetes ·
--  soja · leche (incl. lactosa) · frutos_de_cascara · apio · mostaza ·
--  sesamo (granos de sésamo) · sulfitos (SO2 y sulfitos >10 mg/kg) ·
--  altramuces · moluscos
create type public.alergeno_ue as enum (
  'gluten','crustaceos','huevos','pescado','cacahuetes','soja','leche',
  'frutos_de_cascara','apio','mostaza','sesamo','sulfitos','altramuces','moluscos');
comment on type public.alergeno_ue is
  'Catálogo cerrado: 14 alérgenos del Anexo II del Regl. (UE) 1169/2011. Ampliarlo = cambio legal, no de producto.';

create type public.estado_lote              as enum ('cerrado','abierto','agotado');
create type public.estado_recepcion         as enum ('borrador','confirmada','descartada');
create type public.tipo_documento_recepcion as enum ('albaran','ticket_mercadona');
create type public.estado_temperatura       as enum ('registrada','pendiente','no_aplica');
create type public.tipo_entidad_alias       as enum ('ingrediente','proveedor','producto');
create type public.tipo_receta              as enum ('final','intermedia');
create type public.estado_receta_pdf        as enum ('subido','extraido','error');
create type public.estado_cierre            as enum ('borrador','confirmado','descartado');
create type public.estado_sync_run          as enum ('ok','parcial','error');

-- ---------- Funciones auxiliares ----------
-- Tenant de la petición: GUC (Edge Functions autenticadas por api_key) o perfil del JWT.
create or replace function public.current_tenant_id()
returns uuid language plpgsql stable security definer set search_path = public as $$
declare t uuid;
begin
  t := nullif(current_setting('app.tenant_id', true), '')::uuid;
  if t is not null then return t; end if;
  select tenant_id into t from public.perfiles where user_id = auth.uid();
  return t;
end $$;

create or replace function public.fn_perfil_actual()
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(
    nullif(current_setting('app.perfil_id', true), '')::uuid,
    (select p.id from public.perfiles p where p.user_id = auth.uid()))
$$;

-- Normalización para matching/alias (wrapper IMMUTABLE consciente: diccionario unaccent fijo).
create or replace function public.fn_normalizar(t text)
returns text language sql immutable as $$
  select lower(extensions.unaccent(coalesce(t,'')))
$$;

-- Slug para lote interno: MAYÚSCULAS, sin acentos, [A-Z0-9] y guiones.
create or replace function public.fn_slug(nombre text)
returns text language sql immutable as $$
  select trim(both '-' from
         upper(regexp_replace(extensions.unaccent(coalesce(nombre,'')), '[^a-zA-Z0-9]+', '-', 'g')))
$$;

-- ¿Estamos dentro de una RPC canónica autorizada? (las RPCs hacen set_config('app.rpc', ..., true))
create or replace function public.fn_rpc_activa(permitidas text[])
returns boolean language sql stable as $$
  select coalesce(nullif(current_setting('app.rpc', true), ''), '') = any (permitidas)
$$;

-- ---------- Núcleo multi-tenant (T10) ----------
create table public.tenants (
  id        uuid primary key default gen_random_uuid(),
  nombre    text not null,
  slug      text not null unique,
  creado_en timestamptz not null default now()
);

create table public.perfiles (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  user_id   uuid unique references auth.users(id),
  nombre    text not null,
  rol       public.rol_perfil not null default 'operadora',
  activo    boolean not null default true,
  creado_en timestamptz not null default now()
);

create table public.identidades_telegram (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id),
  perfil_id        uuid not null references public.perfiles(id),
  telegram_user_id bigint not null unique,
  activa           boolean not null default true,
  creado_en        timestamptz not null default now()
);

create table public.api_keys (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id),
  cliente     text not null,                      -- 'bot' | 'sync'
  key_hash    text not null unique,               -- nunca la clave en claro
  creado_en   timestamptz not null default now(),
  revocada_en timestamptz
);

-- ---------- Catálogo (clase D) ----------
create table public.proveedores (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  nombre    text not null,
  activo    boolean not null default true,
  creado_en timestamptz not null default now(),
  unique (tenant_id, nombre)
);

create table public.ingredientes (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  nombre         text not null,
  refrigerado    boolean not null default false,
  -- Adenda 2: composición y alérgenos por ingrediente, editables con audit normal (datos F1)
  composicion    text,
  alergenos      public.alergeno_ue[] not null default '{}',
  nota_alergenos text,                 -- matices: trazas, "no apto para..."
  -- Sin columnas F3 (ficha técnica, certificado SG): llegan con la tabla `documentos`
  -- en la 002+, como cambio puramente aditivo (§10) — la 001 no reserva huecos especulativos.
  activo         boolean not null default true,
  creado_en      timestamptz not null default now(),
  unique (tenant_id, nombre)
);

create table public.alias (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id),
  tipo              public.tipo_entidad_alias not null,
  texto_original    text not null,
  texto_normalizado text generated always as (public.fn_normalizar(texto_original)) stored,
  entidad_id        uuid not null,               -- polimórfica por tipo; validada por trigger (fn_alias_valida)
  creado_en         timestamptz not null default now(),
  unique (tenant_id, tipo, texto_normalizado)
);

create table public.productos (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  nombre    text not null,
  slug      text not null,                        -- congelado: base del lote interno
  notion_id text,                                 -- referencia al catálogo Notion (nullable)
  activo    boolean not null default true,
  creado_en timestamptz not null default now(),
  unique (tenant_id, nombre),
  unique (tenant_id, slug)
);

-- ---------- Recetario (RCT) ----------
create table public.receta_pdfs (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  storage_path   text not null,
  estado         public.estado_receta_pdf not null default 'subido',
  extraccion     jsonb,
  error_motivo   text,
  modelo_version text,
  prompt_version text,
  creado_en      timestamptz not null default now()
);

create table public.recetas (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id),
  nombre            text not null,
  slug              text not null,                -- congelado: lote interno de elaboraciones
  tipo              public.tipo_receta not null,  -- congelado (BOM 2 niveles)
  pdf_id            uuid references public.receta_pdfs(id),
  validada_por      uuid references public.perfiles(id),
  validada_en       timestamptz,
  -- T03 §6.5: una receta validada es inmutable; se corrige por VERSIÓN NUEVA enlazada
  corrige_a         uuid references public.recetas(id),
  corregida_por     uuid references public.recetas(id),
  motivo_correccion text,
  activa            boolean not null default true,
  creado_en         timestamptz not null default now(),
  check (corrige_a is null or motivo_correccion is not null)
);
-- Unicidades sobre filas vigentes: las versiones de una misma receta comparten nombre y slug
create unique index recetas_nombre_vigente
  on public.recetas (tenant_id, nombre) where corregida_por is null;
create unique index recetas_slug_vigente
  on public.recetas (tenant_id, slug) where corregida_por is null;

create table public.receta_lineas (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  receta_id      uuid not null references public.recetas(id),
  ingrediente_id uuid references public.ingredientes(id),
  subreceta_id   uuid references public.recetas(id),
  cantidad       numeric,
  unidad         text,
  creado_en      timestamptz not null default now(),
  check (num_nonnulls(ingrediente_id, subreceta_id) = 1)   -- ingrediente XOR intermedia
);

create table public.producto_mapeos (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  producto_id    uuid not null references public.productos(id),
  receta_id      uuid not null references public.recetas(id),
  activo         boolean not null default true,
  creado_en      timestamptz not null default now(),
  desactivado_en timestamptz
);
create unique index producto_mapeos_activo_unico
  on public.producto_mapeos (tenant_id, producto_id) where activo;
comment on table public.producto_mapeos is
  'Solo activar/desactivar (T03 §4.6): DELETE y UPDATE de producto_id/receta_id prohibidos por trigger. '
  'El motor no lee esta tabla: cada producción congela su receta_id al confirmarse el cierre.';

-- ---------- Recepción (RCP) ----------
create table public.recepciones (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id),
  tipo_documento        public.tipo_documento_recepcion not null default 'albaran',
  estado                public.estado_recepcion not null default 'borrador',
  proveedor_id          uuid references public.proveedores(id),
  fecha                 date,
  foto_path             text,                     -- flujo albarán: 1 foto, 1 página (P7)
  extraccion_bruta      jsonb,                    -- flujo albarán: extracción de esa foto
  fusion                jsonb,                    -- flujo Mercadona: estado fusion-mercadona.v0 (T06 §10.5);
                                                  -- las fotos y sus extracciones viven en recepcion_fotos
  modelo_version        text,
  prompt_version        text,
  check_etiquetado_sg   boolean,                  -- obligatorio al confirmar
  etiquetado_incidencia text,
  temperatura_estado    public.estado_temperatura not null default 'no_aplica',
  temperatura_rango     text,                     -- rangos exactos: calibración en T63 (abierto §12)
  confirmada_en         timestamptz,
  confirmada_por        uuid references public.perfiles(id),
  canal_confirmacion    public.canal_captura,
  descartada_en         timestamptz,
  motivo_descarte       text,
  creado_en             timestamptz not null default now(),
  check (estado <> 'confirmada' or (
         confirmada_en is not null and confirmada_por is not null and
         proveedor_id  is not null and fecha is not null and
         check_etiquetado_sg is not null))
);

create table public.recepcion_lineas (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references public.tenants(id),
  recepcion_id         uuid not null references public.recepciones(id),
  descripcion_original text not null,             -- texto tal cual del documento
  ingrediente_id       uuid references public.ingredientes(id),  -- NOT NULL al confirmar (trigger)
  n_lote               text,
  caducidad            date,
  cantidad             numeric,
  unidad               text,
  foto_etiqueta_path   text,                      -- solo flujo Mercadona (multi-foto)
  confianza            jsonb,                     -- por campo, del extractor
  extraido             jsonb,                     -- snapshot extraído (columnas = confirmado)
  corrige_a            uuid references public.recepcion_lineas(id),
  corregida_por        uuid references public.recepcion_lineas(id),
  motivo_correccion    text,
  creado_en            timestamptz not null default now(),
  check (corrige_a is null or motivo_correccion is not null)  -- corrección sin motivo: imposible en BD
);

-- Fotos del borrador multi-foto Mercadona (T06 §10): una extracción independiente por foto,
-- incluidas etiquetas aún huérfanas o ambiguas (que no corresponden a ninguna línea todavía).
create table public.recepcion_fotos (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  recepcion_id   uuid not null references public.recepciones(id),
  tipo           text not null check (tipo in ('ticket','etiqueta')),
  storage_path   text not null,
  extraccion     jsonb,                           -- etiqueta-mercadona.v0 | ticket-mercadona.v0
  modelo_version text,
  prompt_version text,
  creado_en      timestamptz not null default now()
);

-- ---------- Lotes de proveedor (LOT) — clase C ----------
create table public.lotes (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id),
  ingrediente_id     uuid not null references public.ingredientes(id),
  recepcion_linea_id uuid not null references public.recepcion_lineas(id),
  n_lote             text not null,
  caducidad          date not null,
  estado             public.estado_lote not null default 'cerrado',  -- UI/dashboard; el motor NO lo lee (T03)
  fecha_apertura     date,
  fecha_agotamiento  date,
  corrige_a          uuid references public.lotes(id),
  corregido_por      uuid references public.lotes(id),
  motivo_correccion  text,
  creado_en          timestamptz not null default now(),
  check (
    (estado = 'cerrado' and fecha_apertura is null     and fecha_agotamiento is null) or
    (estado = 'abierto' and fecha_apertura is not null and fecha_agotamiento is null) or
    (estado = 'agotado' and fecha_apertura is not null and fecha_agotamiento is not null)),
  check (fecha_agotamiento is null or fecha_agotamiento >= fecha_apertura),
  check (corrige_a is null or motivo_correccion is not null)
);
-- P1: un solo lote abierto por ingrediente, garantizado en BD
create unique index lotes_un_abierto_por_ingrediente
  on public.lotes (tenant_id, ingrediente_id)
  where estado = 'abierto' and corregido_por is null;
create index lotes_vigencia
  on public.lotes (tenant_id, ingrediente_id, fecha_apertura, fecha_agotamiento);

-- ---------- Elaboraciones intermedias (RCT) ----------
create table public.elaboraciones (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id),
  receta_id         uuid not null references public.recetas(id),   -- tipo 'intermedia' (valida la RPC)
  fecha             date not null,                                  -- día local Europe/Madrid
  lote_interno      text not null,                                  -- {SLUG-RECETA}-{YYYYMMDD}
  confirmada_en     timestamptz not null default now(),
  confirmada_por    uuid not null references public.perfiles(id),
  canal             public.canal_captura not null,
  corrige_a         uuid references public.elaboraciones(id),
  corregida_por     uuid references public.elaboraciones(id),
  motivo_correccion text,
  creado_en         timestamptz not null default now(),
  check (corrige_a is null or motivo_correccion is not null)
);
-- T03 decisión 8: una elaboración por receta intermedia y día (sobre filas vigentes)
create unique index elaboraciones_una_por_receta_y_dia
  on public.elaboraciones (tenant_id, receta_id, fecha)
  where corregida_por is null;

create table public.elaboracion_lotes (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  elaboracion_id uuid not null references public.elaboraciones(id),
  ingrediente_id uuid not null references public.ingredientes(id),
  lote_id        uuid references public.lotes(id),   -- NULL = confirmada sin lote (hueco heredado, T03 §6.3)
  creado_en      timestamptz not null default now(),
  unique (tenant_id, elaboracion_id, ingrediente_id)
);

-- ---------- Cierre de día y producciones (SYNC) ----------
create table public.cierres_dia (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id),
  fecha              date not null,
  estado             public.estado_cierre not null default 'borrador',
  foto_path          text,                        -- la hoja de fin de jornada; NULL = cierre a mano (033, antes NOT NULL)
  extraccion_bruta   jsonb,
  modelo_version     text,
  prompt_version     text,
  contraste_pedidos  jsonb,                       -- discrepancias vs pedidos_ref (informativas, nunca bloqueantes)
  lineas_pendientes  jsonb,                       -- líneas no computables (cantidad/producto sin resolver), estampadas
                                                  -- por cerrar_dia_produccion EN la confirmación (§4.3); informe_dia
                                                  -- las lee para el motivo produccion_sin_registrar (T03 §5, motivo 7)
  confirmado_en      timestamptz,
  confirmado_por     uuid references public.perfiles(id),
  canal_confirmacion public.canal_captura,
  motivo_descarte    text,
  creado_en          timestamptz not null default now()
);
create unique index cierres_dia_uno_por_fecha
  on public.cierres_dia (tenant_id, fecha) where estado <> 'descartado';

create table public.producciones (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id),
  producto_id       uuid not null references public.productos(id),
  receta_id         uuid references public.recetas(id),     -- CONGELADA al confirmar el cierre (T03 §4.6);
                                                            -- NULL = sin mapeo activo en ese momento (sin_receta).
                                                            -- El motor lee SOLO esto; jamás producto_mapeos.
  fecha             date not null,                -- día local Europe/Madrid
  lote_interno      text not null,                -- {SLUG-PRODUCTO}-{YYYYMMDD}
  cantidad          integer not null check (cantidad > 0),
  cantidad_pedidos  integer check (cantidad_pedidos >= 0),  -- de la hoja (Adenda 1)
  sobrante          integer check (sobrante >= 0),          -- de la hoja; alimenta F2/F4 sin construirlas
  origen            text not null default 'cierre_dia' check (origen in ('cierre_dia','manual')),
  cierre_id         uuid references public.cierres_dia(id),
  confirmada_en     timestamptz not null default now(),
  confirmada_por    uuid not null references public.perfiles(id),
  canal             public.canal_captura not null,
  corrige_a         uuid references public.producciones(id),
  corregida_por     uuid references public.producciones(id),
  motivo_correccion text,
  creado_en         timestamptz not null default now(),
  check (cantidad_pedidos is null or sobrante is null
         or cantidad = cantidad_pedidos + sobrante),
  check (corrige_a is null or motivo_correccion is not null)
);
-- P2: nunca se repite producto el mismo día (sobre filas vigentes)
create unique index producciones_una_por_producto_y_dia
  on public.producciones (tenant_id, producto_id, fecha)
  where corregida_por is null;
create index producciones_por_fecha on public.producciones (tenant_id, fecha);

create table public.produccion_lotes (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id),
  -- clave natural (T03 decisión 6): registrable a mediodía, antes de que exista la producción
  producto_id      uuid not null references public.productos(id),
  fecha            date not null,
  ingrediente_id   uuid not null references public.ingredientes(id),
  lote_id          uuid not null references public.lotes(id),
  produccion_id    uuid references public.producciones(id),  -- lo enlaza cerrar_dia_produccion
  asignado_en      timestamptz not null default now(),
  asignado_por     uuid not null references public.perfiles(id),
  canal            public.canal_captura not null,
  anulada_en       timestamptz,
  anulada_por      uuid references public.perfiles(id),
  motivo_anulacion text,
  creado_en        timestamptz not null default now(),
  check (anulada_en is null
         or (anulada_por is not null and motivo_anulacion is not null))
);
-- A lo sumo un override activo por (producción futura, ingrediente)
create unique index produccion_lotes_activo_unico
  on public.produccion_lotes (tenant_id, producto_id, fecha, ingrediente_id)
  where anulada_en is null;

-- ---------- Sync de contraste (SYNC) ----------
-- Vocabulario y columnas alineados con T07 §3.1/§7.1 (T04 es la única fuente del DDL):
-- un valor de disparo por origen — cron matutino, botón web, bot T68 (lote intradía), bot T78 (cierre).
-- 'cron_tarde' no existe: el run vespertino se eliminó (T07 §1).
create table public.sync_runs (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id),
  disparo       text not null check (disparo in ('cron','manual_web','bot_intradia','bot_cierre')),
  rango_desde   date,                             -- ventana efectivamente leída (T07 §3.2)
  rango_hasta   date,
  actor         text,                             -- api_key usada / usuario que disparó
  inicio        timestamptz not null default now(),
  fin           timestamptz,
  estado        public.estado_sync_run,
  contadores    jsonb,          -- leidos, insertados, actualizados, sin_cambio, pendientes_mapeo,
                                -- anulados, discrepancias_post_cierre, filas_invalidas (T07 §7.1)
  errores       jsonb,
  discrepancias jsonb           -- incluye discrepancia_post_cierre sobre días fijados (T42)
);

-- Referencia, NO compliance (T07 §3.4): caché de pedidos para contraste informativo y botones T68.
-- Sin máquina de estados, sin flag de protección: anulación = soft-delete simétrico (anulado_en);
-- corrección manual web con audit normal; última escritura gana (T07 §5.1/§5.3).
-- La única protección estructural es la de los días con informe fijado (§8.5).
create table public.pedidos_ref (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  fuente         text not null default 'notion',  -- el puerto es core-agnóstico (T07 §2.1)
  id_externo     text not null,                   -- Notion: page_id de la línea (T08: una página = una línea)
  fecha          date not null,
  producto_crudo text not null,                   -- texto tal cual de la fuente, siempre conservado
  producto_id    uuid references public.productos(id),  -- NULL = pendiente de mapeo
  cantidad       integer not null,
  anulado_en     timestamptz,                     -- NULL = vigente; la reaparición en la fuente lo reactiva
  sync_run_id    uuid references public.sync_runs(id),  -- último run que la tocó
  creado_en      timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  unique (tenant_id, fuente, id_externo)          -- clave natural de upsert idempotente (T07 §3.3)
);
create index pedidos_ref_por_fecha on public.pedidos_ref (tenant_id, fecha);

-- ---------- Informes fijados (TRZ) — clase A ----------
create table public.informes_generados (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id),
  fecha      date not null,
  version    integer not null,                    -- correlativo por (tenant, fecha); lo asigna fijar_informe
  payload    jsonb not null,                      -- el informe COMPLETO (T31), autosuficiente
  hash       text not null,                       -- sha256 del payload canónico
  fijado_en  timestamptz not null default now(),
  fijado_por uuid not null references public.perfiles(id),
  canal      public.canal_captura not null,
  unique (tenant_id, fecha, version)
);

-- ---------- Audit (FUND) — clase A ----------
create table public.audit_log (
  id              bigint generated always as identity primary key,
  tenant_id       uuid not null,
  tabla           text not null,
  registro_id     uuid,
  operacion       text not null,                  -- INSERT | UPDATE | DELETE
  datos_antes     jsonb,
  datos_despues   jsonb,
  autor_perfil_id uuid,
  canal           public.canal_captura not null,
  api_key_id      uuid,
  rpc             text,
  motivo          text,
  creado_en       timestamptz not null default now(),
  check (canal = 'sistema' or autor_perfil_id is not null)  -- toda acción humana lleva persona (§7)
);
create index audit_log_por_registro on public.audit_log (tenant_id, tabla, registro_id);
create index audit_log_por_fecha    on public.audit_log (tenant_id, creado_en);

-- ============================================================
-- Triggers (T12): audit, append-only, inmutabilidad
-- ============================================================

-- Audit genérico. El canal FALLA CERRADO (§7.7): 'web' solo se asume con JWT presente;
-- sin app.canal y sin JWT, la escritura entera falla — el canal jamás se degrada en silencio.
create or replace function public.fn_audit()
returns trigger language plpgsql security definer set search_path = public as $$
declare canal_txt text;
begin
  canal_txt := nullif(current_setting('app.canal', true), '');
  if canal_txt is null then
    if auth.uid() is not null then
      canal_txt := 'web';              -- derivación positiva: hay sesión de Supabase Auth
    else
      raise exception 'fn_audit: canal no establecido y sin JWT — llama a autenticar_api() (se falla cerrado, nunca se registra un canal falso)';
    end if;
  end if;
  insert into public.audit_log
    (tenant_id, tabla, registro_id, operacion, datos_antes, datos_despues,
     autor_perfil_id, canal, api_key_id, rpc, motivo)
  values (
    coalesce((case when tg_op = 'DELETE' then old.tenant_id else new.tenant_id end),
             public.current_tenant_id()),
    tg_table_name,
    (case when tg_op = 'DELETE' then old.id else new.id end),
    tg_op,
    case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end,
    public.fn_perfil_actual(),
    canal_txt::public.canal_captura,
    nullif(current_setting('app.api_key_id', true), '')::uuid,
    nullif(current_setting('app.rpc', true), ''),
    nullif(current_setting('app.motivo', true), ''));
  return coalesce(new, old);
end $$;

-- Append-only absoluto (clase A)
create or replace function public.fn_append_only()
returns trigger language plpgsql as $$
begin
  raise exception '%: tabla de solo inserción (append-only)', tg_table_name;
end $$;

-- INSERT solo bajo RPC canónica (lista en tg_argv[0], separada por comas)
create or replace function public.fn_insert_solo_rpc()
returns trigger language plpgsql as $$
begin
  if not public.fn_rpc_activa(string_to_array(tg_argv[0], ',')) then
    raise exception '%: inserción exclusiva de las RPCs [%]', tg_table_name, tg_argv[0];
  end if;
  return new;
end $$;

-- Clase B genérica: confirmado inmutable salvo columnas de marcado, y solo bajo RPC
create or replace function public.fn_registro_confirmado_inmutable()
returns trigger language plpgsql as $$
declare
  mutables constant text[] := array[
    'corregida_por','motivo_correccion',
    'anulada_en','anulada_por','motivo_anulacion','produccion_id'];
begin
  if tg_op = 'DELETE' then
    raise exception '%: DELETE prohibido (registro de compliance)', tg_table_name;
  end if;
  if not public.fn_rpc_activa(string_to_array(tg_argv[0], ',')) then
    raise exception '%: registro confirmado; correcciones solo vía RPC [%]', tg_table_name, tg_argv[0];
  end if;
  if (to_jsonb(new) - mutables) <> (to_jsonb(old) - mutables) then
    raise exception '%: solo pueden marcarse las columnas de corrección/anulación/enlace', tg_table_name;
  end if;
  return new;
end $$;

-- lotes: clase C por columna
create or replace function public.fn_lotes_inmutabilidad()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'lotes: DELETE prohibido';
  end if;
  if new.tenant_id          is distinct from old.tenant_id
     or new.ingrediente_id     is distinct from old.ingrediente_id
     or new.recepcion_linea_id is distinct from old.recepcion_linea_id
     or new.n_lote             is distinct from old.n_lote
     or new.caducidad          is distinct from old.caducidad
     or new.corrige_a          is distinct from old.corrige_a
     or new.creado_en          is distinct from old.creado_en then
    raise exception 'lotes: columna de identidad inmutable; corrígela vía corregir_recepcion_confirmada()';
  end if;
  if (new.estado is distinct from old.estado
      or new.fecha_apertura    is distinct from old.fecha_apertura
      or new.fecha_agotamiento is distinct from old.fecha_agotamiento)
     and not public.fn_rpc_activa(array['abrir_lote','agotar_lote','corregir_registro','corregir_recepcion_confirmada']) then
    raise exception 'lotes: transición de ciclo de vida exclusiva de las RPCs';
  end if;
  if (new.corregido_por is distinct from old.corregido_por
      or new.motivo_correccion is distinct from old.motivo_correccion)
     and not public.fn_rpc_activa(array['corregir_registro','corregir_recepcion_confirmada']) then
    raise exception 'lotes: el marcado de corrección es exclusivo de las RPCs';
  end if;
  return new;
end $$;

-- recepciones: frontera borrador/confirmado + constraints de confirmación EN BD
create or replace function public.fn_recepciones_inmutabilidad()
returns trigger language plpgsql as $$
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
    -- §3.4: exactamente DOS transiciones legales post-confirmación, por lista cerrada de columnas.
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
    raise exception 'recepciones: inmutable (estado %); correcciones vía corregir_recepcion_confirmada()', old.estado;
  end if;
  if new.estado is distinct from old.estado
     and not public.fn_rpc_activa(array['confirmar_recepcion','descartar_recepcion']) then
    raise exception 'recepciones: la transición de estado es exclusiva de las RPCs';
  end if;
  if new.estado = 'confirmada' then
    if not exists (select 1 from public.recepcion_lineas l where l.recepcion_id = new.id) then
      raise exception 'recepciones: no se confirma sin líneas';
    end if;
    select count(*) into n_incompletas
      from public.recepcion_lineas l
     where l.recepcion_id = new.id and l.corregida_por is null
       and (l.ingrediente_id is null or l.n_lote is null or l.caducidad is null);
    if n_incompletas > 0 then
      raise exception 'recepciones: % línea(s) sin resolver (ingrediente, nº de lote y caducidad obligatorios)', n_incompletas;
    end if;
    select exists (
      select 1 from public.recepcion_lineas l
        join public.ingredientes i on i.id = l.ingrediente_id
       where l.recepcion_id = new.id and i.refrigerado) into hay_refrigerados;
    if hay_refrigerados and new.temperatura_estado not in ('registrada','pendiente') then
      raise exception 'recepciones: hay refrigerados — temperatura registrada o pendiente explícito';
    end if;
    if new.temperatura_estado = 'registrada' and new.temperatura_rango is null then
      raise exception 'recepciones: temperatura registrada sin valor';
    end if;
  end if;
  return new;
end $$;

-- recepcion_lineas: libres en borrador, congeladas después
create or replace function public.fn_recepcion_lineas_inmutabilidad()
returns trigger language plpgsql as $$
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

-- recepcion_fotos: libres en borrador, congeladas con su recepción (flujo multi-foto, T06 §10)
create or replace function public.fn_recepcion_fotos_solo_borrador()
returns trigger language plpgsql as $$
declare est public.estado_recepcion;
begin
  select estado into est from public.recepciones
   where id = coalesce(new.recepcion_id, old.recepcion_id);
  if est <> 'borrador' then
    raise exception 'recepcion_fotos: congeladas con su recepción (estado %)', est;
  end if;
  return coalesce(new, old);
end $$;

-- cierres_dia: misma frontera que recepciones
create or replace function public.fn_cierres_inmutabilidad()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'cierres_dia: DELETE prohibido; descarta con motivo';
  end if;
  if tg_op = 'INSERT' then
    if new.estado <> 'borrador' then
      raise exception 'cierres_dia: todo cierre nace en borrador';
    end if;
    return new;
  end if;
  if old.estado in ('confirmado','descartado') then
    raise exception 'cierres_dia: un cierre % es inmutable', old.estado;
  end if;
  if new.estado is distinct from old.estado
     and not public.fn_rpc_activa(array['cerrar_dia_produccion','descartar_cierre']) then
    raise exception 'cierres_dia: la transición de estado es exclusiva de las RPCs';
  end if;
  if new.estado = 'confirmado' and (new.confirmado_en is null or new.confirmado_por is null) then
    raise exception 'cierres_dia: confirmación sin autor';
  end if;
  return new;
end $$;

-- BOM: 2 niveles exactos, impuestos en BD (el motor no implementa recursión — T03 §6.4)
create or replace function public.fn_bom_dos_niveles()
returns trigger language plpgsql as $$
declare tipo_padre public.tipo_receta; tipo_sub public.tipo_receta;
begin
  if new.subreceta_id is not null then
    select tipo into tipo_padre from public.recetas where id = new.receta_id;
    if tipo_padre <> 'final' then
      raise exception 'receta_lineas: solo una receta final puede contener una intermedia (BOM de 2 niveles)';
    end if;
    select tipo into tipo_sub from public.recetas where id = new.subreceta_id;
    if tipo_sub <> 'intermedia' then
      raise exception 'receta_lineas: la subreceta debe ser de tipo intermedia';
    end if;
  end if;
  return new;
end $$;

-- recetas: tipo/slug congelados; VALIDADA = INMUTABLE (T03 §6.5) — corrección por versión nueva.
-- El motor expande el BOM de la cabeza de cadena: editar una validada in-place reescribiría
-- los árboles de todos los días pasados no fijados sin rastro utilizable.
create or replace function public.fn_recetas_endurecidas()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'recetas: DELETE prohibido; desactívala o corrígela por versión nueva';
  end if;
  if new.tipo is distinct from old.tipo then
    raise exception 'recetas: tipo inmutable (el BOM de 2 niveles depende de él)';
  end if;
  if new.slug is distinct from old.slug then
    raise exception 'recetas: slug inmutable (hay lotes internos emitidos con él)';
  end if;
  if old.validada_en is not null then
    -- desactivar/reactivar sigue siendo operación de catálogo, con motivo
    if (to_jsonb(new) - array['activa']) = (to_jsonb(old) - array['activa']) then
      if coalesce(current_setting('app.motivo', true), '') = '' then
        raise exception 'recetas: (des)activar una receta validada exige motivo';
      end if;
      return new;
    end if;
    -- cualquier otro cambio: solo el marcado de corrección, bajo la RPC canónica
    if not public.fn_rpc_activa(array['corregir_receta_validada']) then
      raise exception 'recetas: una receta validada es inmutable; versión nueva vía corregir_receta_validada()';
    end if;
    if (to_jsonb(new) - array['corregida_por','activa'])
       <> (to_jsonb(old) - array['corregida_por','activa']) then
      raise exception 'recetas: sobre una validada solo puede marcarse corregida_por';
    end if;
  end if;
  return new;
end $$;

-- receta_lineas: libres hasta la validación; después CONGELADAS — ni UPDATE, ni DELETE, ni INSERT.
-- Única excepción: la carga de líneas de una VERSIÓN NUEVA creada en esta misma transacción
-- por corregir_receta_validada (now() es constante por transacción).
create or replace function public.fn_receta_lineas_endurecidas()
returns trigger language plpgsql as $$
declare r record;
begin
  select validada_en, corregida_por, creado_en into r from public.recetas
   where id = coalesce(new.receta_id, old.receta_id);
  if r.validada_en is null then
    return coalesce(new, old);                    -- borrador de receta: edición libre con audit
  end if;
  if tg_op = 'INSERT'
     and public.fn_rpc_activa(array['corregir_receta_validada'])
     and r.corregida_por is null
     and r.creado_en = now() then
    return new;                                   -- líneas de la versión nueva, misma transacción
  end if;
  raise exception 'receta_lineas: las líneas de una receta validada son inmutables (T03 §6.5); corrección por versión nueva vía corregir_receta_validada()';
end $$;

-- producto_mapeos: solo activar/desactivar (T03 §4.6); el par producto↔receta jamás se edita
create or replace function public.fn_mapeos_endurecidos()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'producto_mapeos: DELETE prohibido; desactiva el mapeo';
  end if;
  if (to_jsonb(new) - array['activo','desactivado_en'])
     <> (to_jsonb(old) - array['activo','desactivado_en']) then
    raise exception 'producto_mapeos: solo puede activarse/desactivarse; para cambiar la receta, desactiva y crea otro mapeo';
  end if;
  return new;
end $$;

-- alias: la entidad polimórfica debe existir, en el mismo tenant y del tipo declarado
create or replace function public.fn_alias_valida()
returns trigger language plpgsql as $$
declare t uuid;
begin
  t := case new.tipo
         when 'ingrediente' then (select tenant_id from public.ingredientes where id = new.entidad_id)
         when 'proveedor'   then (select tenant_id from public.proveedores  where id = new.entidad_id)
         when 'producto'    then (select tenant_id from public.productos    where id = new.entidad_id)
       end;
  if t is null then
    raise exception 'alias: entidad_id no existe para el tipo %', new.tipo;
  end if;
  if t <> new.tenant_id then
    raise exception 'alias: la entidad referida pertenece a otro tenant';
  end if;
  return new;
end $$;

-- elaboracion_lotes: la composición de una elaboración se congela al confirmarla (T03 §6.2).
-- Solo se insertan filas en la MISMA transacción que crea la elaboración; añadir un lote a una
-- elaboración de ayer (aunque sea bajo corregir_registro) exige elaboración nueva con corrige_a.
create or replace function public.fn_elaboracion_lotes_insert()
returns trigger language plpgsql as $$
declare e record;
begin
  if not public.fn_rpc_activa(array['crear_elaboracion','corregir_registro']) then
    raise exception 'elaboracion_lotes: inserción exclusiva de las RPCs';
  end if;
  select corregida_por, creado_en into e from public.elaboraciones
   where id = new.elaboracion_id;
  if e.corregida_por is not null or e.creado_en <> now() then
    raise exception 'elaboracion_lotes: solo se insertan lotes de una elaboración creada en esta transacción; una confirmada se corrige creando otra (T03 §6.2)';
  end if;
  return new;
end $$;

-- slugs: por defecto en el alta, congelados después
create or replace function public.fn_slug_por_defecto()
returns trigger language plpgsql as $$
begin
  if new.slug is null or new.slug = '' then
    new.slug := public.fn_slug(new.nombre);
  end if;
  return new;
end $$;

create or replace function public.fn_slug_inmutable()
returns trigger language plpgsql as $$
begin
  if new.slug is distinct from old.slug then
    raise exception '%: slug inmutable (hay lotes internos emitidos con él)', tg_table_name;
  end if;
  return new;
end $$;

-- pedidos_ref: referencia, no compliance (T07 §3.4). Escriben el sync Y la corrección manual
-- de la web (corregir_pedido_ref), siempre con audit normal. Nunca DELETE físico: la anulación
-- es soft-delete simétrico vía anulado_en (T07 §5.1).
create or replace function public.fn_pedidos_ref_canonica()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'pedidos_ref: DELETE prohibido; anula con anulado_en';
  end if;
  if not public.fn_rpc_activa(array['ejecutar_sync','reprocesar_pendientes','corregir_pedido_ref',
                                    'resolver_pedidos_por_nombre','descartar_pedidos_por_nombre']) then  -- 032
    raise exception 'pedidos_ref: escritura exclusiva del sync o de corregir_pedido_ref()';
  end if;
  return new;
end $$;
```

*(continúa el mismo bloque: enganche de triggers, RLS y seed)*

```sql
-- ---------- Enganche de triggers ----------
-- Audit en todas las tablas de negocio (audit_log se excluye a sí misma)
do $$
declare t text;
begin
  foreach t in array array[
    'tenants','perfiles','identidades_telegram','api_keys',
    'proveedores','ingredientes','alias','productos','producto_mapeos',
    'receta_pdfs','recetas','receta_lineas',
    'recepciones','recepcion_lineas','recepcion_fotos','lotes',
    'elaboraciones','elaboracion_lotes',
    'cierres_dia','producciones','produccion_lotes',
    'pedidos_ref','sync_runs','informes_generados']
  loop
    execute format(
      'create trigger trg_audit after insert or update or delete on public.%I
         for each row execute function public.fn_audit()', t);
  end loop;
end $$;

-- Clase A
create trigger trg_ao before update or delete on public.audit_log
  for each row execute function public.fn_append_only();
create trigger trg_ao before update or delete on public.informes_generados
  for each row execute function public.fn_append_only();
create trigger trg_solo_rpc before insert on public.informes_generados
  for each row execute function public.fn_insert_solo_rpc('fijar_informe');

-- Recepción
create trigger trg_inmut before insert or update or delete on public.recepciones
  for each row execute function public.fn_recepciones_inmutabilidad();
create trigger trg_inmut before insert or update or delete on public.recepcion_lineas
  for each row execute function public.fn_recepcion_lineas_inmutabilidad();
create trigger trg_inmut before insert or update or delete on public.recepcion_fotos
  for each row execute function public.fn_recepcion_fotos_solo_borrador();

-- Lotes: creación solo desde la confirmación (o su corrección) + clase C
create trigger trg_solo_rpc before insert on public.lotes
  for each row execute function public.fn_insert_solo_rpc('confirmar_recepcion,corregir_recepcion_confirmada');
create trigger trg_inmut before update or delete on public.lotes
  for each row execute function public.fn_lotes_inmutabilidad();

-- Elaboraciones (nacen confirmadas)
create trigger trg_solo_rpc before insert on public.elaboraciones
  for each row execute function public.fn_insert_solo_rpc('crear_elaboracion,corregir_registro');
create trigger trg_inmut before update or delete on public.elaboraciones
  for each row execute function public.fn_registro_confirmado_inmutable('corregir_registro');
create trigger trg_insert before insert on public.elaboracion_lotes
  for each row execute function public.fn_elaboracion_lotes_insert();  -- solo en la transacción que crea la elaboración
create trigger trg_ao before update or delete on public.elaboracion_lotes
  for each row execute function public.fn_append_only();  -- se corrigen creando otra elaboración

-- Cierre de día y producciones
create trigger trg_inmut before insert or update or delete on public.cierres_dia
  for each row execute function public.fn_cierres_inmutabilidad();
create trigger trg_solo_rpc before insert on public.producciones
  for each row execute function public.fn_insert_solo_rpc('cerrar_dia_produccion,crear_produccion_manual,corregir_registro');
create trigger trg_inmut before update or delete on public.producciones
  for each row execute function public.fn_registro_confirmado_inmutable('corregir_registro');

-- Overrides
create trigger trg_solo_rpc before insert on public.produccion_lotes
  for each row execute function public.fn_insert_solo_rpc('asignar_lote_a_produccion');
create trigger trg_inmut before update or delete on public.produccion_lotes
  for each row execute function
    public.fn_registro_confirmado_inmutable('asignar_lote_a_produccion,cerrar_dia_produccion,corregir_registro');

-- Recetario
create trigger trg_bom before insert or update on public.receta_lineas
  for each row execute function public.fn_bom_dos_niveles();
create trigger trg_endurecida before insert or update or delete on public.receta_lineas
  for each row execute function public.fn_receta_lineas_endurecidas();
create trigger trg_endurecida before update or delete on public.recetas
  for each row execute function public.fn_recetas_endurecidas();
create trigger trg_slug_def before insert on public.recetas
  for each row execute function public.fn_slug_por_defecto();
create trigger trg_endurecido before update or delete on public.producto_mapeos
  for each row execute function public.fn_mapeos_endurecidos();

-- Productos y alias
create trigger trg_slug_def before insert on public.productos
  for each row execute function public.fn_slug_por_defecto();
create trigger trg_slug_inm before update on public.productos
  for each row execute function public.fn_slug_inmutable();
create trigger trg_valida before insert or update on public.alias
  for each row execute function public.fn_alias_valida();

-- Sync
create trigger trg_canonica before insert or update or delete on public.pedidos_ref
  for each row execute function public.fn_pedidos_ref_canonica();

-- ---------- RLS: aislamiento por tenant en TODAS las tablas ----------
do $$
declare t text;
begin
  foreach t in array array[
    'perfiles','identidades_telegram','api_keys',
    'proveedores','ingredientes','alias','productos','producto_mapeos',
    'receta_pdfs','recetas','receta_lineas',
    'recepciones','recepcion_lineas','recepcion_fotos','lotes',
    'elaboraciones','elaboracion_lotes',
    'cierres_dia','producciones','produccion_lotes',
    'pedidos_ref','sync_runs','informes_generados','audit_log']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format($f$
      create policy aislamiento_tenant on public.%I
        for all
        using (tenant_id = public.current_tenant_id())
        with check (tenant_id = public.current_tenant_id())$f$, t);
  end loop;
end $$;

alter table public.tenants enable row level security;
create policy tenant_propio on public.tenants
  for select using (id = public.current_tenant_id());

-- Bootstrap: un usuario recién logueado debe poder leer su propio perfil
create policy perfil_propio on public.perfiles
  for select using (user_id = auth.uid());

-- GRANTS (resumen; detalle final en T10–T12). CRITERIO CERRADO (§3.7): el grant es la
-- barrera real contra el spoofing del GUC app.rpc — no una cortesía sobre el trigger.
--   authenticated: SELECT general bajo RLS; INSERT/UPDATE solo en borradores
--     (recepciones, recepcion_lineas, recepcion_fotos, cierres_dia) y catálogo (clase D);
--     REVOCADO todo UPDATE/DELETE directo sobre clases A/B/C: quien fije
--     set_config('app.rpc', ...) a mano debe fallar por permisos, no solo por trigger.
--     Solo las RPCs SECURITY DEFINER (propiedad del owner) atraviesan.
--   audit_log: sin INSERT directo para clientes (escribe fn_audit, SECURITY DEFINER).
--   FORCE ROW LEVEL SECURITY: se decide en T10 tabla a tabla (las funciones
--     SECURITY DEFINER deben fijar app.tenant_id); la suite T15 verifica el resultado
--     e incluye el test de spoofing (cliente con app.rpc falsificado → error de permisos)
--     y tests de referencia cruzada de tenant por cada FK sensible (D22).

-- ---------- Seed mínimo (T10): tenant fundador ----------
insert into public.tenants (nombre, slug) values ('Vynia', 'vynia');
-- Perfiles de Javi y Elena, identidades Telegram y api_keys: seed de T10/T14 con datos reales.
```

---

## 10. Veto explícito a tablas F2/F3 en la 001

Las siguientes tablas del spec **no entran** en la 001, por decisión ya tomada en el plan (sección "Descartado de F1", objeción FUND-6) y ratificada aquí:

| Tabla vetada | Fase | Por qué es seguro añadirla en la 002+ |
|---|---|---|
| `registros_appcc` | F2 | Puramente aditiva: ninguna tabla F1 la referencia; reutiliza tal cual las plantillas de RLS/audit/append-only de la 001 |
| `congelaciones` | F2 | Aditiva: sus FKs apuntan *hacia* `producciones` (que ya existe con lote interno y `sobrante`), nunca al revés |
| `entregas` | F2 | Aditiva: la trazabilidad hacia delante cuelga de `producciones`; nada de F1 cambia para acogerla |
| `documentos` | F3 | Aditiva: la migración que la traiga añadirá también, en el mismo cambio, las columnas de enlace que hagan falta en `ingredientes` (nullable — cambio aditivo gratis). La 001 **no reserva huecos especulativos**: las columnas F3 que un borrador anterior dejaba en `ingredientes` (`ficha_tecnica_path`, `certificado_sg_path`, `certificado_sg_caducidad`) se eliminaron por el mismo criterio que veta esta tabla |
| `incidencias` | F3 | Aditiva: referencia registros existentes sin exigirles columnas nuevas |

La razón de fondo: su **semántica se diseña cuando se opere** (F2/F3), y añadir tablas nuevas (o columnas nullable) a un esquema con RLS e inmutabilidad plantillados es barato; lo caro (multi-tenant, audit, lote interno, `sobrante`) ya está en la 001. Diseñarlas hoy sería fijar decisiones sin conocimiento de uso. El mismo veto aplica a **campos de extracción** de features vetadas (`precio_unitario`, `tipo_caducidad`): fuera de los schemas v0 y de la 001 (T06 D9); el dato sobrevive en `texto_original` y en la foto.

---

## 11. Decisiones cerradas

1. **D1 — Propiedad**: todo el DDL de la 001 lo escribe FUND (T10–T13); cada tabla y RPC tiene un único dominio dueño según la matriz de §2. BOT no posee tablas ni RPCs.
2. **D2 — Una implementación por operación**: `confirmar_recepcion`, `abrir_lote`/`agotar_lote`, `asignar_lote_a_produccion`, `corregir_registro`, `corregir_recepcion_confirmada`, `crear_elaboracion`, `cerrar_dia_produccion`, `ejecutar_sync`, `informe_dia`, `fijar_informe`, `match_entidad`, `bom_expandido`, `trazabilidad_produccion`. Duplicar cualquiera es defecto de diseño.
3. **D3 — Frontera borrador/confirmado**: columna `estado` en la misma tabla (`recepciones`, `cierres_dia`); no existen tablas `*_borrador`. Borrador editable libre con audit; confirmado congelado.
4. **D4 — Solo `confirmar_recepcion` crea lotes** (un lote por línea, estado `cerrado`); la única otra vía es la corrección T29, siempre enlazada. Los borradores jamás crean lotes.
5. **D5 — Borradores confirmables ≥24h** (48h Mercadona), sin TTL ni autodescarte; rescate por el recordatorio diario (T70).
6. **D6 — Tres capas, con los grants como barrera real**: grants + triggers + RPCs `SECURITY DEFINER` con GUC `app.rpc` (nombres como texto; los triggers de la 001 no dependen de que las RPCs existan aún). Como `app.rpc` es falsificable por cualquier ejecutor SQL, `authenticated` no tiene UPDATE/DELETE sobre clases A/B/C: el spoofing del GUC muere en los permisos, y T15 lo verifica con test explícito (§3.7, §9 GRANTS).
7. **D7 — `lotes` con inmutabilidad por columna**: identidad (`n_lote`, `caducidad`, `recepcion_linea_id`, `ingrediente_id`) congelada desde la creación; `estado`/`fecha_apertura`/`fecha_agotamiento` solo vía RPC. Resuelve la contradicción FUND-7 vs LOT-1/2.
8. **D8 — `estado` de lote es UI**: CHECK de coherencia estado↔fechas en BD; el motor resuelve solo con fechas (T03 decisión 2).
9. **D9 — P1 en BD**: índice único parcial `(tenant, ingrediente) WHERE estado='abierto' AND corregido_por IS NULL`.
10. **D10 — Unicidad de producciones por `producto_id`**, no por receta: `(tenant, producto_id, fecha)` parcial sobre vigentes (P2). Cierra la discrepancia de redacción de T11 a favor de T03 (una producción sin receta mapeada debe existir y salir en el informe como `sin_receta`).
11. **D11 — Lote interno** `{SLUG}-{YYYYMMDD}`, día local Europe/Madrid, slug congelado en `productos`/`recetas`; elaboraciones con el mismo formato y unicidad `(tenant, receta, fecha)` sobre vigentes.
12. **D12 — Corrección canónica**: fila nueva con `corrige_a` + puntero recíproco `corregida_por` + motivo + autor real (Elena o Javi, P4) + snapshot en audit; fila vigente = `corregida_por IS NULL`; unicidades de negocio parciales sobre vigentes. `produccion_lotes` se corrige por anulación (`anulada_en`/`anulada_por` perfil/motivo).
13. **D13 — `corregir_registro` es fachada única** con estrategias por tabla (§5.3) y devuelve **informe de impacto** obligatorio.
14. **D14 — Días fijados**: la corrección procede, el snapshot no se toca; la "anotación" es el badge/diff de divergencia + audit. Re-fijar crea versión N+1 append-only.
15. **D15 — `informes_generados`**: append-only absoluto, payload JSON completo y autosuficiente + hash + versión por (tenant, fecha).
16. **D16 — Autoría**: `identidades_telegram → perfil`; telegram_user_id desconocido → 403 sin degradar; `api_keys` hasheadas por tenant y cliente; bot y sync **nunca** usan service role; en `audit_log`, autor NULL solo con `canal='sistema'` (CHECK).
17. **D17 — Catálogo editable libre con audit** (clase D): `ingredientes.composicion/alergenos/nota_alergenos/refrigerado`, `proveedores`, `alias` (única tabla con DELETE; `entidad_id` validada por trigger), `productos` (salvo slug); `producto_mapeos` solo por activación/desactivación (DELETE y edición del par prohibidos por trigger — T03 §4.6).
18. **D18 — Enum cerrado `alergeno_ue`** con los 14 del Anexo II del Regl. 1169/2011 (Adenda 2); `ingredientes.alergenos` es array del enum.
19. **D19 — Tablas nuevas justificadas**: `productos` (identidad estable + slug para el lote interno) y `cierres_dia` (borrador persistente de la foto de la hoja, Adenda 1). Ambas entran en la matriz con dueño SYNC.
20. **D20 — Veto F2/F3** (§10): `registros_appcc`, `congelaciones`, `entregas`, `documentos`, `incidencias` fuera de la 001; añadirlas en la 002+ es puramente aditivo. El mismo criterio elimina de `ingredientes` las columnas F3 de un borrador anterior (ficha técnica y certificado SG): sin huecos especulativos.
21. **D21 — `producciones` guarda `cantidad_pedidos` y `sobrante`** desde F1 (dato gratis de la hoja; alimenta congelación F2 y mermas F4 sin construirlas), con CHECK `cantidad = pedidos + sobrante` cuando ambos existen.
22. **D22 — FKs simples, sin FKs compuestas por tenant**: el aislamiento lo garantizan RLS + RPCs bajo `current_tenant_id()` + suite T15. Anti-sobre-ingeniería deliberada para un volumen de decenas de filas/día. Contrapartida obligatoria: cada RPC valida el tenant de **todas** las filas que referencia (no solo la insertada), y T15 incluye un test de referencia cruzada por cada FK sensible (`produccion_lotes.lote_id`, `elaboracion_lotes.lote_id`, `producto_mapeos.receta_id`, `alias.entidad_id`).
23. **D23 — Zona horaria**: todas las fechas de dominio son `DATE` local Europe/Madrid; conversión canónica y regla de madrugada según T03 §7 (viven en los flujos de captura, no en la BD).
24. **D24 — Recetas validadas inmutables** (T03 §3/§6.5): corrección solo por **versión nueva** con `corrige_a` vía `corregir_receta_validada`; prohibidos la edición in-place, el borrado de líneas y el DELETE. Unicidades de `nombre`/`slug` parciales sobre vigentes; el motor expande la cabeza de cadena y el BOM histórico es siempre reconstruible.
25. **D25 — La receta se congela en la producción** (T03 §4.6): `producciones.receta_id` se resuelve contra el mapeo activo al confirmar el cierre y el motor lee solo ese valor; `NULL` = `sin_receta`, que se cierra corrigiendo la producción, jamás retroactivamente por mapeo. La confirmación del cierre **no** materializa asignaciones de lotes por defecto (motor de solo lectura; solo overrides en `produccion_lotes`).
26. **D26 — `pedidos_ref` es referencia pura, alineada con T07** (que declara a T04 única fuente del DDL): clave natural `(tenant, fuente, id_externo)`, `producto_crudo`, soft-delete simétrico `anulado_en`; **sin** `estado`, **sin** `protegido`, **sin** cola de anulaciones. Escritura por el sync y por `corregir_pedido_ref` (web), audit normal, última escritura gana; única protección estructural: días con informe fijado.
27. **D27 — Vocabulario único de disparos del sync** (T07 §3.1/§7.1): `cron` | `manual_web` | `bot_intradia` | `bot_cierre` — `cron_tarde` eliminado con el run vespertino. `sync_runs` lleva `rango_desde`/`rango_hasta`/`actor` como columnas propias.
28. **D28 — Cabecera de recepción confirmada: dos transiciones legales por lista cerrada de columnas** (§3.4): cierre de temperatura `pendiente → registrada` vía `registrar_temperatura`, y corrección de `proveedor_id`/`fecha`/`check_etiquetado_sg`/`etiquetado_incidencia` vía `corregir_recepcion_confirmada` con motivo. `pendiente` tiene ciclo de vida completo y cerrable; nada más muta tras confirmar.
29. **D29 — Huecos del informe en dos familias cerradas** (§8.1): los 7 motivos del catálogo T03 §5 (el 7º, `produccion_sin_registrar`, lo emite `informe_dia` desde `cierres_dia.lineas_pendientes`) + huecos de captura del día (contrato de T31). La sección «Aperturas de lote» se deriva del `audit_log` (hora/autor de *registro*, rotulado así) y entra en el payload fijado.
30. **D30 — El motivo es obligatorio también en BD**: CHECKs `corrige_a → motivo_correccion` (lotes, líneas, elaboraciones, producciones, recetas) y `anulada_en → anulada_por + motivo_anulacion` (`produccion_lotes`). Un bug de RPC no puede producir una corrección sin motivo.
31. **D31 — `fn_audit` falla cerrado en el canal** (§7.7): `web` solo con JWT presente; sin `app.canal` y sin JWT, excepción. El canal jamás se degrada, igual que la autoría.
32. **D32 — Multi-foto Mercadona en BD** (T06 §10): `recepcion_fotos` (una extracción por foto, incluidas huérfanas/ambiguas) + `recepciones.fusion` (`fusion-mercadona.v0`, decisiones manuales que sobreviven re-fusiones). Congeladas con su recepción.

## 12. Abierto a propósito (calibraciones pendientes, con dueño y momento)

| Qué queda abierto | Se cierra en | Por qué esperar |
|---|---|---|
| Umbrales de score de `match_entidad` y nº de casos de prueba | T18, con el corpus T05 (⏸️ aplazado a deuda técnica: hasta que Javi entregue los documentos reales, se calibra con sintéticos y el corpus real pasa a requisito de cierre de E3) | Calibrar sin nombres reales es inventar |
| Rangos exactos de temperatura de recepción (botones ≤4°/4-7°/>7°) | T63 | La 001 guarda `temperatura_rango text`; el CHECK definitivo llega cuando el flujo del bot se pruebe con Elena |
| Umbral N de derivación Mercadona a la cola web (>12–15) | T65, tras medir con el corpus | P3 dice 6–10 típico; el corte fino es empírico |
| JSON Schema de extracción (albarán/ticket/etiqueta/hoja/fusión) | T06/T77 (cerrados en `docs/esquema-extraccion.md`) | La 001 solo reserva `jsonb` (`extraccion_bruta`, `extraccion`, `fusion`, `confianza`, `extraido`) |
| Payload del informe (incl. lista cerrada de huecos de captura del día y formato de la sección de aperturas desde audit) y canonicalización del hash | T31 | La 001 solo garantiza que el snapshot cabe entero y es append-only; §8.1 fija las dos familias y la fuente |
| `FORCE ROW LEVEL SECURITY` tabla a tabla y grants finos | T10–T12, verificado por T15 | El criterio ya está cerrado (D6: revocación total sobre A/B/C + test de spoofing); queda la mecánica exacta por tabla y su interacción con `SECURITY DEFINER` |
| Compresión y límites de peso de fotos en Storage | T13 | Convención de subida, no de esquema |
| Nombres curados y slugs definitivos del catálogo (colisiones a mano) | T72, sesión con Elena | Los datos están en sus etiquetas y en su cabeza |
| Retención/archivado de `audit_log` | Ninguna tarea F1 | Volumen minúsculo; se revisa si algún día duele, no antes |

## 13. Desviaciones detectadas entre documentos

Contradicciones encontradas al integrar las fuentes. Regla de precedencia aplicada: **gana `docs/resolucion-trazabilidad.md` (T03)**; este documento ya está alineado con el ganador — lo que queda pendiente es corregir la redacción del documento perdedor, no este esquema.

| # | Dónde | Desviación | Resolución aplicada aquí |
|---|---|---|---|
| 1 | `spec-trazabilidad-vynia.md`, flujo de bot 6 («Cierre de producción del día») | Dice que la confirmación crea las producciones «y asignación de lotes por defecto» — materializar los "por defecto" contradice el principio 1 de T03 §2 (motor de solo lectura; la resolución por defecto es en tiempo de lectura y en `produccion_lotes` solo viven overrides) | Gana T03. §4.3 y D25: el cierre congela `receta_id` y **no** escribe asignaciones por defecto. Pendiente: reescribir esa frase del spec |
| 2 | `plan-f1.md` (no incluido en esta copia), T11 | Nombra la tabla `receta_ingredientes` | Nombre canónico **`receta_lineas`** (el que usan T03 y este documento). Mismo objeto, un solo vocabulario |
| 3 | `plan-f1.md` (no incluido en esta copia), T11/T45 | No lista `productos`, `cierres_dia` ni `recepcion_fotos`, y T45 aún habla de «run matutino + vespertino» | Las tres tablas nuevas se justifican en §2.4 y D32 (exigidas por P2/T41, la Adenda 1 y el flujo Mercadona de T06). El vespertino lo eliminó T07 §1 (su papel lo cubre el disparo `bot_cierre` desde T78) → D27 |
| 4 | Maqueta T09 (`maqueta-informe-dia.html`) | Muestra horas exactas de apertura/agotamiento de lotes y «0 datos ausentes» en días con relevo intradía | Gana T03 §4.2/§4.4 (cobertura total; las transiciones son `DATE`). D29: la sección «Aperturas de lote» se deriva del `audit_log` rotulada como *hora de registro*; en días con relevo, toda producción afectada sale con override o como `requiere_override`. La maqueta debe corregirse en T09/T31 |
| 5 | `sync-produccion.md` (no incluido en esta copia) §7.1 (nota histórica) y `plan-f1.md` (no incluido en esta copia) T42 | Versiones previas exigían `estado`/`protegido` en `pedidos_ref` y cola de anulaciones visible para Elena | T07 ya lo eliminó (decisión razonada §5.1/§5.3) y declaró a T04 única fuente del DDL → D26: referencia pura, soft-delete `anulado_en`, sin cola. La mención del plan («cola de anulaciones» en T42/T57/T70) queda superada |

---

*Aprobación requerida (criterio de aceptación de T04): Javi debe aprobar este documento antes de escribir T10–T13. Con esta aprobación, las tres decisiones transversales (lote interno, frontera borrador/confirmado, política de informe) quedan cerradas y se borran como preguntas abiertas del resto de dominios. Cualquier cambio posterior al esquema se hace aquí primero y en la migración después.*
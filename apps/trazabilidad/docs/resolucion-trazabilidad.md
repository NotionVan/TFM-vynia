# Reglas de resolución de trazabilidad

| | |
|---|---|
| **Producto** | Trazabilidad (multi-tenant; tenant fundador: Vynia) |
| **Tarea** | T03 (TRZ) · Etapa E0 del Plan F1 |
| **Consumidores** | T21 (`lote_vigente`), T22 (`bom_expandido`), T23 (motor `trazabilidad_produccion`), T24 (suite de tests), T31 (`informe_dia`) |
| **Fuentes** | `docs/spec-trazabilidad-vynia.md` (el plan de fase F1 y sus adendas no se incluyen en esta copia) |
| **Estado** | APROBADO por Javi el 2026-07-07 (revisión guiada de las decisiones D1–D32 y reglas 1–17)|
| **Fecha** | 2026-07-06 |

Este documento es la **referencia normativa del motor de trazabilidad**. T21–T23 se implementan contra estas reglas; T24 las convierte en tests. Ninguna regla de resolución vive fuera de aquí. Si durante la implementación aparece un caso no cubierto, se amplía este documento primero y se codifica después.

---

## 1. Objeto y alcance

Dada una **producción** (producto final + fecha D + lote interno `{SLUG}-{YYYYMMDD}`), el motor debe responder: **¿qué lotes de proveedor entraron en ella?** El resultado es un árbol JSON de exactamente esta forma:

```
producción (producto, fecha D, lote interno)
└── receta final validada
    ├── ingrediente directo ──────────────► lote de proveedor  (hoja)
    └── elaboración intermedia (lote interno propio)
        └── ingrediente de la intermedia ─► lote de proveedor  (hoja)
```

Toda hoja del árbol es **o bien un lote de proveedor, o bien un nodo «dato faltante» con motivo tipado**. No existe una tercera opción.

**Fuera de alcance de este documento:** cómo se capturan los datos (bot, web, sync), el DDL (T04/T11), la trazabilidad hacia delante (F2) y la inversa (F2). Aquí solo se define cómo se **resuelve** con los datos que existan.

---

## 2. Principios no negociables

1. **El motor es de solo lectura y determinista.** Con los mismos datos confirmados, el mismo árbol, siempre. Nunca escribe, nunca corrige, nunca "arregla" datos al vuelo. (Corolario para los flujos de escritura: la confirmación del cierre crea `producciones`, pero **no materializa asignaciones de lote por defecto** — la resolución por defecto es siempre en tiempo de lectura, y en `produccion_lotes` solo viven overrides. Si el cierre escribiera los "por defecto", todo parecería override y la precedencia de §4.3 y la reconstrucción histórica quedarían destruidas.)
2. **Resolución histórica, no estado actual.** La pregunta es "¿qué lote estaba vigente el día D?", no "¿qué lote está abierto hoy?". Un lote agotado hace tres semanas se resuelve correctamente para una producción de hace un mes. Este principio obliga también a los datos que el motor lee: recetas validadas y mapeos no pueden mutar por debajo del motor (§4.6, §6.5).
3. **Cero huecos silenciosos.** Todo dato ausente o ambiguo produce un nodo faltante explícito con motivo. Omitir una rama, omitir un producto realmente horneado o inventar un lote es un bug de la máxima severidad (garantía anti-hueco-silencioso de T24).
4. **El override manual gana siempre.** Lo que Elena declaró por el bot ("los bollitos llevan el lote nuevo") prevalece sobre cualquier regla por defecto.
5. **Nada de heurísticas.** Ante ambigüedad, el motor no reparte, no estima, no elige "el más probable": marca el hueco y el informe lo muestra. Resolver la ambigüedad es trabajo humano (T68, T70).
6. **Multi-tenant siempre.** Toda consulta del motor está acotada por `tenant_id` vía RLS. Ningún ejemplo de este documento cruza tenants; T24 lo verifica explícitamente.

---

## 3. Definiciones

| Término | Definición exacta |
|---|---|
| **D** | Fecha de la producción que se resuelve. Tipo `DATE`, día local Europe/Madrid (§7). |
| **Lote (de proveedor)** | Fila de `lotes`: ingrediente, nº de lote del proveedor, caducidad, recepción origen, `fecha_apertura` (nullable), `fecha_agotamiento` (nullable). Estados: `cerrado` (recibido, sin abrir) → `abierto` → `agotado`. |
| **Lote vigente en D** | Ver §4. Es el concepto central del motor. |
| **Override** | Fila activa de `produccion_lotes`: asignación manual de un lote concreto a una producción concreta para un ingrediente concreto. Se corrige por anulación (`anulada_por`) + fila nueva, nunca por edición (T26). |
| **Elaboración** | Lote interno de una receta intermedia: fecha de elaboración + sus `elaboracion_lotes` (los lotes de ingredientes registrados al confirmarla). |
| **Elaboración aplicable** | Ver §6. La elaboración que una producción de fecha D consume de una intermedia. |
| **Nodo faltante** | Hoja o rama del árbol con `tipo: "faltante"` y un `motivo` del catálogo cerrado de §5. |
| **Receta validada** | Receta con `validada_por`/`validada_en` (T39). El motor solo expande recetas validadas. **Una receta validada es inmutable**: se corrige por versión nueva enlazada con `corrige_a` vía RPC canónica (requisito para T04/T12) — nunca edición in-place ni borrado de líneas. El motor expande la **cabeza de la cadena**, con el mismo modelo de correcciones de §4.5: el presente es corregible, los informes fijados muestran la divergencia como badge, y la cadena `corrige_a` permite reconstruir qué BOM regía en cualquier momento. |
| **Receta congelada** | El `receta_id` que la producción fijó al confirmarse el cierre (§4.6). Es lo único que el motor lee para saber qué receta expandir. |

---

## 4. Regla central: lote vigente en la fecha D

### 4.1 Definición formal

Para un ingrediente `I` de un tenant `t` y una fecha `D`:

```
vigentes(I, D) = { L ∈ lotes :
    L.tenant_id        = t
  ∧ L.ingrediente_id   = I
  ∧ L.fecha_apertura   IS NOT NULL
  ∧ L.fecha_apertura   ≤ D
  ∧ ( L.fecha_agotamiento IS NULL  ∨  L.fecha_agotamiento ≥ D ) }
```

Consecuencias que la implementación debe respetar al pie de la letra:

- **Un lote `cerrado` (recibido pero nunca abierto) no es vigente jamás**, aunque sea el único que exista del ingrediente. Recibir no es abrir.
- **Un lote agotado el propio día D es vigente en D** (`fecha_agotamiento = D` cumple `≥ D`): se usó parte de ese día.
- **Un lote abierto el propio día D es vigente en D** (`fecha_apertura = D` cumple `≤ D`).
- **La vigencia se calcula solo con `fecha_apertura` y `fecha_agotamiento`**, nunca con la columna `estado`. `estado` es una comodidad para UI y dashboard; el motor no la lee. Un lote hoy `agotado` fue vigente en cualquier D dentro de su intervalo `[fecha_apertura, fecha_agotamiento]` — esto es la **reconstrucción histórica**: el informe del 3 de junio generado el 20 de septiembre da exactamente el mismo resultado que si se hubiera generado el 3 de junio.

### 4.2 Cardinalidad de `vigentes(I, D)` y su significado

Gracias a la decisión P1 ("un solo lote abierto por ingrediente a la vez", garantizada por índice único parcial en T11 y por la RPC `abrir_lote` de T25 que agota el anterior en la misma transacción), los intervalos de vigencia de un ingrediente **solo pueden solaparse en un día exacto**: el día en que uno se agota y el siguiente se abre.

| `\|vigentes(I, D)\|` | Situación | Resolución |
|---|---|---|
| **0** | Ningún lote abierto ese día (nunca se abrió, se abrió después de D, o se agotó antes de D) | Nodo faltante `sin_lote` |
| **1** | Caso normal: un único lote cubría el día | Ese lote, por defecto |
| **≥ 2** | Convivencia intradía: en D se agotó un lote y se abrió otro (o hubo más de un relevo en el mismo día — legal aunque rarísimo) | **Ambiguo.** Se exige override (§4.4). Sin override → nodo faltante `requiere_override` con la lista completa de candidatos |

El motor **nunca** desambigua el caso `≥ 2` por su cuenta. No usa horas — a efectos del motor, las transiciones de lote son fechas de día local; si la captura registra además el instante del evento (autor, hora, canal) para la sección de aperturas del informe (T04/T31), ese instante **no es un criterio de desambiguación** y el motor no lo lee —, no usa FEFO, no reparte proporcionalmente. Candidatos + hueco visible, y punto.

### 4.3 Precedencia de resolución (algoritmo por ingrediente directo)

Para cada línea de ingrediente directo del BOM de la producción `P` (fecha D):

```
1. O := override activo de produccion_lotes para (P, ingrediente)
        (activo = no anulado; la BD garantiza a lo sumo uno — §4.5)
   Si O existe → RESUELTO con O.lote.
        Si O.lote ∉ vigentes(I, D) → se resuelve igualmente, con anotación
        no bloqueante «asignado fuera de vigencia» en el nodo
        (T26 permite forzar; el informe lo hace visible, no lo esconde).

2. Si no hay override:
   V := vigentes(I, D)
   |V| = 1 → RESUELTO con el único lote de V.
   |V| = 0 → NODO FALTANTE sin_lote.
   |V| ≥ 2 → NODO FALTANTE requiere_override, con candidatos = V.
```

El override gana **siempre**, incluso cuando `|V| = 1`: si Elena o Javi asignaron manualmente un lote a esa producción (por ejemplo al corregir un error de captura), esa asignación es la verdad declarada.

### 4.4 Semántica del caso intradía (convivencia de lotes)

Cuando en el día D conviven dos lotes de un ingrediente (A agotado en D, B abierto en D), **ambos fueron vigentes en D** y el motor no puede saber qué producciones llevan cada uno. La resolución de esta ambigüedad es responsabilidad del flujo de captura, no del motor:

- **El flujo T68 (bot) debe escribir cobertura total**: al detectar la convivencia, pregunta qué producciones del día llevan el lote nuevo y escribe en `produccion_lotes` una asignación explícita para **todas** las producciones del día que usan ese ingrediente — las marcadas → B, las no marcadas → A. Nunca deja la mitad implícita. **No existe el "por defecto" en un día con relevo**: toda representación del sistema (informe, maqueta, UI) que muestre una producción de un día con ≥ 2 vigentes debe mostrarla o con su override manual o como `requiere_override` — jamás como "lote abierto por defecto".
- **Identificación del override antes del cierre del día:** las producciones nacen al confirmar la foto de cierre (Adenda 1, T78), pero la convivencia se detecta a mediodía. Gracias a P2 ("nunca se repite producto el mismo día"), la tupla `(tenant, producto, fecha)` identifica unívocamente la producción futura: el override se registra contra esa clave natural (≡ lote interno `{SLUG}-{YYYYMMDD}`) y el cierre lo enlaza a la fila de `producciones` al crearla. Detalle de DDL en T04/T11; la semántica para el motor es la misma: en el momento de resolver, o hay override activo para (producción, ingrediente) o no lo hay.
- **Si la cobertura quedó incompleta** (Elena no terminó el flujo, o el cierre añadió un producto que no estaba entre los botones): las producciones sin override salen en el informe como `requiere_override` con ambos candidatos. El recordatorio diario (T70) las reclama con botones. El hueco es visible hasta que un humano lo cierra — jamás lo cierra el motor.
- **Más de dos lotes en el mismo día** (doble relevo): mismo tratamiento, con N candidatos. No merece diseño propio.

### 4.5 Correcciones y reconstrucción

- `produccion_lotes` se corrige por **anulación + fila nueva** (T26). La BD garantiza **a lo sumo un override activo** por (producción, ingrediente); si esa invariante se rompiera por cualquier vía, el motor devuelve `requiere_override` con los overrides en conflicto como candidatos — defensa, nunca elección.
- Las fechas de apertura/agotamiento solo mutan vía RPC auditada (T25, inmutabilidad por columna de T04/T12). El motor lee siempre los **valores confirmados vigentes tras correcciones** (la versión no anulada de cada registro, siguiendo la cadena `corrige_a` hasta su cabeza).
- Si una corrección posterior cambia el resultado de un día ya fijado, el informe fijado **no se recalcula**: `informe_dia` regenerado muestra el badge de divergencia contra el snapshot (T31). El pasado documentado es inmutable; el presente corregible; la diferencia, visible.
- Si las fechas se capturaron tarde o mal (p. ej. un agotamiento marcado dos días después de ocurrir), el motor resuelve **con lo que dicen los datos**. La calidad de los datos se arregla corrigiendo los datos, no haciendo al motor adivinar.

### 4.6 Resolución de la receta: congelada al confirmar el cierre

Qué receta expande el motor **no** se resuelve con "el mapeo activo hoy" — eso permitiría que activar/desactivar una entrada de `producto_mapeos` reescribiera en silencio los árboles de todos los días pasados no fijados, rompiendo el principio 2. La regla es:

- **Al confirmar el cierre del día (T78), cada línea se resuelve contra la entrada activa de `producto_mapeos` en ese momento, y la fila de `producciones` congela su `receta_id`** (detalle DDL en T04/T11). El motor lee exclusivamente ese valor congelado; **nunca vuelve a consultar `producto_mapeos`**.
- Si al confirmar no había mapeo activo, la producción nace **sin receta congelada** y el motor emite `sin_receta` (§5). El hueco se cierra **asignando la receta a esa producción** vía corrección auditada (T26/T70). Crear o cambiar el mapeo después arregla los cierres futuros — **jamás reescribe el pasado**.
- **La validación sí se evalúa en tiempo de lectura**: si la receta congelada aún no está validada → `receta_no_validada` sin expansión (§6.4). Al validarse la receta, el hueco desaparece en la siguiente regeneración; los informes ya fijados muestran la divergencia como badge (§4.5).
- Consecuencias para `producto_mapeos` (requisito para T04/T11 y caso explícito de la suite T24): sus filas solo se **activan y desactivan** — prohibidos el DELETE físico y el UPDATE de `producto_id`/`receta_id`. Como el motor no lee la tabla (solo la lee el cierre al congelar), un mapeo mal editado no puede alterar ningún árbol ya existente; aun así la tabla queda protegida para que la auditoría cuente la historia completa.

---

## 5. Nodos «dato faltante»: catálogo cerrado de motivos

Todo hueco es un nodo con `tipo: "faltante"`, un `motivo` de esta lista cerrada y el contexto mínimo para resolverlo (ingrediente/receta afectados, candidatos si los hay). El informe (T31/T60) los agrega en el resumen de huecos; T70 los convierte en pendientes accionables.

| # | `motivo` | Cuándo | Dónde aparece |
|---|---|---|---|
| 1 | `sin_receta` | La producción no tiene receta congelada: no había mapeo activo al confirmar el cierre (§4.6) | Nodo raíz de la producción, sin hijos |
| 2 | `receta_no_validada` | La receta congelada existe pero no está validada (T39) | Nodo raíz de la producción, **sin expansión** (§6.4) |
| 3 | `sin_lote` | Ingrediente directo con `vigentes(I, D) = ∅` y sin override; o ingrediente de una intermedia que se confirmó sin lote (§6.3) | Hoja, en lugar del lote |
| 4 | `requiere_override` | `\|vigentes(I, D)\| ≥ 2` sin override activo (o overrides en conflicto). Incluye `candidatos: [...]` | Hoja, en lugar del lote |
| 5 | `sin_elaboracion` | La receta final referencia una intermedia sin ninguna elaboración confirmada con fecha ≤ D | Nodo de la intermedia, sin hijos |
| 6 | `linea_sin_resolver` | Línea de una receta validada que no referencia ingrediente ni intermedia existentes (defensivo: T39/T55 lo hacen teóricamente imposible, pero el motor no confía en nadie) | En lugar de la línea |
| 7 | `produccion_sin_registrar` | Línea de la hoja de jornada confirmada en el cierre pero **sin producción computable** (cantidad ilegible/sin resolver o producto sin match): no existe fila en `producciones` — el DDL exige `cantidad > 0` (T04) | A nivel de producción en el informe del día. **No lo emite el motor** (no hay producción que expandir): lo emite `informe_dia` (T31) leyendo las líneas pendientes del `cierres_dia` confirmado |

Reglas del catálogo:

- **La lista es cerrada.** Añadir un motivo nuevo exige tocar este documento, el contrato JSON de T23 (el de T31 para el motivo 7) y la suite de T24 a la vez.
- **Frontera con el cierre (motivo 7):** el cierre del día (T78/T06 §11) puede confirmarse aunque alguna línea de la hoja tenga cantidad sin resolver o producto sin match. Esas líneas **no crean fila en `producciones`** y quedan como pendientes en el cierre confirmado; `informe_dia` las lee de ahí y las muestra con insignia FALTA y motivo `produccion_sin_registrar`, y T70 las reclama. Al resolverse (cantidad confirmada + match, vía corrección auditada) se crea la producción y el motor la resuelve con normalidad. Un producto realmente horneado **jamás desaparece del informe** por tener datos incompletos — ese sería exactamente el hueco silencioso que prohíbe el principio 3. (Alineación normativa para T06 §11.1: la línea incompleta no "se descarta", vive como pendiente del cierre.)
- **Los «huecos de captura» del día no pertenecen a este catálogo**: temperatura de refrigerados pendiente, recepción en borrador sin confirmar y similares no son nodos del árbol de trazabilidad; son estado de las secciones de captura del informe, y su lista — igualmente cerrada — se define en el contrato de `informe_dia` (T31/T04 §8.1), no aquí.
- **Un nodo faltante nunca detiene la resolución del resto del árbol**: los demás ingredientes de la misma producción se resuelven con normalidad (excepto motivos 1 y 2, que afectan a la producción entera porque sin BOM no hay nada que expandir).
- **Cardinalidad honesta**: una producción con 5 ingredientes y 2 sin lote produce un árbol con 3 lotes y 2 nodos `sin_lote` — nunca un árbol de 3 hojas.

---

## 6. Elaboraciones intermedias

### 6.1 Elaboración aplicable

Cuando el BOM de la receta final incluye una elaboración intermedia `RI`, la elaboración que consume una producción de fecha D es:

```
aplicable(RI, D) = la elaboración confirmada y no superada por corrección,
                   de la receta RI, con la fecha de elaboración MÁS RECIENTE
                   tal que fecha_elaboracion ≤ D
```

- Si no existe ninguna → nodo `sin_elaboracion`.
- La igualdad cuenta: una crema elaborada el mismo día D es la aplicable para las producciones de D (caso "crema de la mañana, chapata de la tarde").
- **Unicidad por día**: por coherencia con P2, se decide que **no puede haber dos elaboraciones de la misma receta intermedia el mismo día** — una tanda por intermedia y día; la 001 lo exige con una constraint de unicidad `(tenant, receta, fecha)`, **análoga** a la de `producciones` — que es por `(tenant, producto, fecha)`, ver T04 D10 — (requisito para T04/T11). Con esto, `aplicable(RI, D)` es siempre única o inexistente. Si se necesita una segunda tanda real algún día, es un cambio de negocio que reabre esta regla — no un edge case que el motor deba tolerar en silencio.
- **Sin ventana de validez en F1**: si la última crema es de hace doce días, se resuelve igualmente. El informe muestra la fecha de la elaboración y el lector humano (Elena, Javi, inspector) juzga. Añadir caducidades de intermedias es F2+; el motor no inventa reglas sanitarias.

### 6.2 Los lotes de una intermedia son los registrados al elaborarla

Los ingredientes de la elaboración aplicable se resuelven leyendo sus **`elaboracion_lotes` tal como quedaron al confirmarla** (T40/T69). El motor **nunca re-resuelve por vigencia** los ingredientes de una intermedia: la vigencia se aplicó en el momento de la captura (la propuesta del bot ofreció el lote abierto de cada ingrediente aquel día) y quedó congelada al confirmar. Corregir una elaboración es crear un registro nuevo enlazado con `corrige_a` (T56) — **nunca añadir ni alterar `elaboracion_lotes` de una elaboración ya confirmada** (invariante que T04/T24 deben proteger); el motor usa la cabeza de la cadena.

Esto significa que la fecha D de la producción es irrelevante para las hojas de la intermedia: la chapata del martes que lleva crema del lunes hereda los lotes del **lunes**, aunque el martes ya hubiera otro lote de leche abierto.

### 6.3 Huecos heredados

Si la elaboración se confirmó con algún ingrediente sin lote (T69 lo permite marcándolo), **toda producción que la consuma hereda esa hoja como `sin_lote`**. El hueco se congeló con la elaboración; se cierra corrigiendo la elaboración, no la producción.

### 6.4 Expansión fija de 2 niveles — sin recursión

La expansión es **exactamente**: producto → (ingredientes directos | intermedias) → ingredientes de la intermedia. Punto final.

- La BD impone que una receta intermedia no puede contener otra intermedia (trigger/CHECK de T11). El motor **no implementa recursión genérica ni detección de ciclos** (descartado explícitamente del plan, TRZ-5): confía en la restricción de BD y, defensivamente, si encontrara una referencia a intermedia en el nivel 2, la trata como `linea_sin_resolver`.
- Una **receta no validada no se expande**: la producción entera queda como nodo `receta_no_validada` sin hijos. Expandir un BOM sin validar produciría una trazabilidad con apariencia de verdad sobre datos posiblemente mal extraídos del PDF — peor que un hueco honesto. (Las elaboraciones ya rechazan recetas no validadas en T39/T40, así que este caso solo puede darse en la receta final.)

### 6.5 El BOM que el motor expande es reconstruible

El motor expande la cabeza de la cadena de la receta (§3, «Receta validada»). Como las recetas validadas son inmutables y solo se corrigen por versión nueva con `corrige_a` vía RPC canónica, corregir una receta cambia el resultado de los días pasados **no fijados** de forma visible y auditada (misma mecánica que §4.5: los informes fijados muestran el badge de divergencia), y siempre puede reconstruirse qué BOM regía en un momento dado siguiendo la cadena. Editar o borrar líneas de una receta validada in-place está prohibido: destruiría ramas de árboles históricos sin dejar rastro utilizable.

---

## 7. Día y zona horaria

1. **"Día" significa fecha local Europe/Madrid**, tipo `DATE`. Todas las fechas del dominio (`fecha` de producción, `fecha_apertura`, `fecha_agotamiento`, `fecha_elaboracion`, la fecha del lote interno `{SLUG}-{YYYYMMDD}`) son días locales, sin componente horario.
2. **Los timestamps se almacenan en UTC** (`timestamptz`: audit_log, created_at, momento de confirmación). Cuando haya que derivar un día de un timestamp, la conversión canónica es `(ts AT TIME ZONE 'Europe/Madrid')::date`. Nunca `::date` directo sobre UTC: un evento de las 23:30 hora española en invierno es 22:30 UTC (mismo día), pero uno de las 00:30 en verano es 22:30 UTC **del día anterior** — la conversión ingenua movería el día.
3. **Regla de madrugada para los flujos de captura**: si un flujo del bot que genera datos "de la jornada" (cierre del día T78, "abro lote" T67, cambio intradía T68) se ejecuta entre las **00:00 y las 05:59** hora local, la fecha propuesta por defecto es **el día anterior** (la jornada a la que ese acto pertenece casi con certeza en un obrador). La propuesta es siempre confirmable/corregible por la usuaria; **lo que manda es la fecha confirmada**, que es lo único que el motor lee. Esta regla vive en los flujos de captura: el motor no la conoce ni la necesita — consume `DATE` y nada más.
4. **DST**: los días de 23 y 25 horas de los cambios de hora no afectan a nada de lo anterior, porque el dominio trabaja con `DATE` local y la conversión del punto 2 es tz-aware. Prohibido cualquier atajo con offsets fijos (+1/+2).
5. **El generador de lote interno (T41) usa esta misma definición**: mismo (producto, fecha local) → mismo identificador, siempre; un timestamp UTC cercano a medianoche no cambia el día (criterio de aceptación de T41).

---

## 8. Los 7 casos canónicos

Estos casos son el contrato de aceptación de T03 y la base de los fixtures de T17 y la suite de T24. Notación: `Hoy` = fecha en que se ejecuta el motor (irrelevante para el resultado, salvo que se indique); todas las fechas son días locales.

### Caso 1 — Por defecto: un único lote vigente

| Entrada | Valor |
|---|---|
| Producción | Bollitos, miércoles 10-jun → lote interno `BOLLITOS-20260610` |
| Receta | «Bollitos», validada; línea directa: harina panificable |
| Lotes de harina | `H-102`: apertura lun 08-jun, sin agotar. (`H-101`: apertura 01-jun, agotamiento 08-jun) |
| Overrides | Ninguno |

| Salida esperada | |
|---|---|
| Harina panificable | **Lote `H-102`** (vigentes(harina, 10-jun) = {H-102}; H-101 quedó fuera: agotamiento 08-jun < 10-jun) |
| Huecos | 0 |

Variante de reconstrucción histórica: si `Hoy` = 20-sep y `H-102` ya consta agotado el 15-jun, el resultado es **idéntico** — la vigencia se evalúa contra el 10-jun, no contra el estado actual.

### Caso 2 — Override intradía

| Entrada | Valor |
|---|---|
| Producciones del martes 09-jun | Bollitos (`BOLLITOS-20260609`), Chapatas (`CHAPATAS-20260609`) |
| Lotes de harina | `A`: agotamiento **09-jun** · `B`: apertura **09-jun** → vigentes(harina, 09-jun) = {A, B} |
| Overrides (escritos por T68, cobertura total) | Bollitos → `A` · Chapatas → `B` |

| Salida esperada | |
|---|---|
| Bollitos / harina | **Lote `A`** (override; gana a cualquier regla por defecto) |
| Chapatas / harina | **Lote `B`** (override) |
| Huecos | 0 |

Nota de cobertura total: en un día con relevo, **ninguna** producción afectada sale "por defecto": o tiene override (como aquí, ambas) o sale como `requiere_override` (caso 5). No existe un tercer estado.

### Caso 3 — Cadena con intermedia (chapata del martes → crema del lunes)

| Entrada | Valor |
|---|---|
| Producción | Chapata rellena, martes 09-jun |
| Receta «Chapata rellena» (validada) | Harina panificable (directo) + **Crema pastelera** (intermedia) |
| Elaboraciones de crema | Lun 08-jun (confirmada) con `elaboracion_lotes`: leche `L-31`, maicena `M-07`. Otra anterior: jue 04-jun |
| Lotes de harina | `H-102`: apertura 08-jun, sin agotar |
| Lotes de leche el martes | `L-32` abierto el 09-jun (¡irrelevante!) |

| Salida esperada | |
|---|---|
| Harina (directo) | Lote `H-102` (vigente el 09-jun) |
| Crema pastelera | Elaboración del **lun 08-jun** (la más reciente ≤ 09-jun; la del 04-jun queda descartada por menos reciente) |
| ↳ Leche | **Lote `L-31`** — el registrado al elaborar, **no** `L-32` aunque estuviera abierto el martes (§6.2) |
| ↳ Maicena | **Lote `M-07`** |
| Huecos | 0 · Profundidad del árbol: exactamente 2 niveles |

### Caso 4 — Ingrediente sin lote abierto en D

| Entrada | Valor |
|---|---|
| Producción | Brownies, jueves 11-jun |
| Receta (validada) | Cacao + mantequilla |
| Lotes de cacao | Uno `cerrado` (recibido el 09-jun, **nunca abierto**); otro con apertura 12-jun (posterior a D) |
| Lotes de mantequilla | `MT-04`: apertura 05-jun, sin agotar |

| Salida esperada | |
|---|---|
| Cacao | **Nodo faltante `sin_lote`** (el cerrado no cuenta; el del 12-jun aún no existía como abierto) |
| Mantequilla | Lote `MT-04` — se resuelve con normalidad pese al hueco vecino |
| Resumen de huecos | 1 × `sin_lote` (cacao) — visible en informe y en el recordatorio T70 |

### Caso 5 — Dos lotes el mismo día sin override declarado

| Entrada | Valor |
|---|---|
| Producciones del viernes 12-jun | Hogazas, Bollitos |
| Lotes de harina | `A`: agotamiento 12-jun · `B`: apertura 12-jun → vigentes = {A, B} |
| Overrides | **Solo** Hogazas → `B` (Elena no completó el flujo para los bollitos) |

| Salida esperada | |
|---|---|
| Hogazas / harina | Lote `B` (override) |
| Bollitos / harina | **Nodo faltante `requiere_override`, `candidatos: [A, B]`** — el motor no asume que "lo no marcado lleva el viejo" si no hay fila que lo diga |
| Resumen de huecos | 1 × `requiere_override`, resoluble con un toque desde T70 |

### Caso 6 — Producción sin receta congelada / sin receta validada

| Entrada | Valor |
|---|---|
| Producción a | Roscón, sáb 13-jun; al confirmarse el cierre **no había mapeo activo** → producción sin receta congelada |
| Producción b | Tarta de queso, sáb 13-jun; el cierre congeló una receta **en borrador** (extraída del PDF, sin validar) |

| Salida esperada | |
|---|---|
| Roscón | Nodo raíz **`sin_receta`**, sin hijos. La producción **aparece** en el informe del día (con su lote interno) — desaparecerla sería un hueco silencioso. Crear hoy el mapeo del roscón **no** cambia este resultado (§4.6): el hueco se cierra asignando la receta a esta producción vía corrección auditada |
| Tarta de queso | Nodo raíz **`receta_no_validada`**, **sin expansión** del BOM en borrador (§6.4). Al validarse la receta, el hueco desaparece en la siguiente regeneración |
| Resumen de huecos | 1 × `sin_receta` + 1 × `receta_no_validada` |

### Caso 7 — Línea de la hoja confirmada sin producción computable

| Entrada | Valor |
|---|---|
| Cierre del domingo 14-jun | Confirmado por Elena con una línea pendiente: «T. queso» — sobrante ilegible, cantidad sin resolver |
| `producciones` del 14-jun | Hogazas y bollitos existen; **no hay fila** para la tarta de queso (el DDL exige `cantidad > 0`) |

| Salida esperada | |
|---|---|
| Motor (T23) | Resuelve hogazas y bollitos con normalidad. No interviene en la tarta: no hay producción que expandir |
| Informe del día (T31) | Muestra la tarta de queso con insignia FALTA y motivo **`produccion_sin_registrar`**, leída de las líneas pendientes del cierre confirmado — el producto horneado **no desaparece** del informe |
| Resolución | T70 la reclama; al confirmarse la cantidad (corrección auditada) se crea la producción y el árbol se resuelve como en los casos 1–6 |

---

## 9. Contrato con el motor (mapa a T21–T23 y T31)

| Pieza | Implementa | De este documento |
|---|---|---|
| `lote_vigente(ingrediente, fecha)` (T21) | §4.1–§4.2. Devuelve el lote, `sin_lote`, o `ambiguo` con los candidatos | Nunca lee `estado`; solo fechas |
| `bom_expandido(receta_id)` (T22) | Lista plana con nivel 1–2. **No resuelve nada**: la resolución es del motor | §6.4 (límite de niveles), §6.5 (cabeza de cadena) |
| `trazabilidad_produccion(produccion_id)` (T23) | §4.3 (precedencia), §4.6 (receta congelada), §5 motivos 1–6, §6 (intermedias), casos §8 | El único motor; nadie más resuelve cadenas |
| `informe_dia` (T31) | §5 motivo 7: lee las líneas pendientes del cierre confirmado y las muestra como FALTA | Jamás omite un producto horneado; los huecos de captura (temperatura, borradores) van en su propio contrato, fuera de este catálogo |
| Suite (T24) | Los 7 casos de §8 + aislamiento de tenant + anti-hueco-silencioso + inmutabilidad de mapeos/recetas/elaboraciones (§4.6, §6.2, §6.5) | Romper cualquier regla de §4–§6 debe hacer fallar al menos un test |

---

## 10. Decisiones que este documento cierra

1. **Definición formal de "vigente"**: `fecha_apertura ≤ D` y (`fecha_agotamiento` nula o `≥ D`). Un lote `cerrado` (nunca abierto) no es vigente jamás; un lote agotado o abierto el propio D sí lo es.
2. **La vigencia se calcula exclusivamente con fechas históricas** (`fecha_apertura`/`fecha_agotamiento`), nunca con la columna `estado`, que queda relegada a UI/dashboard. Esto garantiza la reconstrucción histórica exacta. Si la captura registra timestamps de evento para el informe, el motor no los usa.
3. **Cardinalidad y resolución**: 0 vigentes → `sin_lote`; 1 → lote por defecto; ≥ 2 → override obligatorio. El motor jamás desambigua por hora, FEFO, reparto ni ninguna otra heurística.
4. **El override de `produccion_lotes` gana siempre**, incluso sobre un único lote vigente y aunque el lote asignado esté fuera de vigencia (se resuelve con anotación visible «fuera de vigencia», no bloqueante).
5. **Convivencia intradía → cobertura total**: el flujo T68 escribe asignación explícita para todas las producciones del día afectadas (marcadas → lote nuevo, no marcadas → lote antiguo). Toda producción sin override en un día con ≥ 2 vigentes sale como `requiere_override` con los candidatos; el motor nunca reparte lo no declarado, y ninguna representación del sistema puede mostrar "por defecto" en esos días.
6. **Clave natural del override**: `(tenant, producto, fecha, ingrediente)` — unívoca gracias a P2 — de modo que puede registrarse a mediodía aunque la fila de `producciones` nazca con la foto de cierre; el cierre la enlaza. A lo sumo un override activo por (producción, ingrediente); las correcciones van por anulación + fila nueva.
7. **Elaboración aplicable** = la más reciente confirmada con `fecha_elaboracion ≤ D` (la igualdad cuenta: la crema del mismo día aplica). Sin ventana de validez/caducidad de intermedias en F1: el informe muestra la fecha y el humano juzga.
8. **Una elaboración por receta intermedia y día**: unicidad `(tenant, receta, fecha)` en la 001, análoga a la de `producciones` — que es por `(tenant, producto, fecha)`, T04 D10 — (requisito trasladado a T04/T11). Con ella, la elaboración aplicable es única o inexistente.
9. **Los lotes de una intermedia quedan congelados al confirmar la elaboración** (`elaboracion_lotes`): el motor nunca los re-resuelve por vigencia con la fecha de la producción, y una elaboración confirmada no admite añadir ni alterar filas — solo corrección por registro nuevo con `corrige_a`. Un ingrediente confirmado sin lote se hereda como `sin_lote` en toda producción que la consuma; se corrige corrigiendo la elaboración.
10. **Expansión fija de 2 niveles, sin recursión genérica ni detección de ciclos** (el límite lo impone la BD); una referencia ilegal en nivel 2 se trata defensivamente como `linea_sin_resolver`.
11. **Una receta no validada no se expande**: la producción queda como nodo único `receta_no_validada`. Trazabilidad aparente sobre un BOM sin validar es peor que un hueco honesto.
12. **Catálogo cerrado de 7 motivos de nodo faltante** (`sin_receta`, `receta_no_validada`, `sin_lote`, `requiere_override`, `sin_elaboracion`, `linea_sin_resolver`, `produccion_sin_registrar`); los seis primeros los emite el motor (T23), el séptimo el informe (T31) desde las líneas pendientes del cierre confirmado. Ampliarlo exige tocar a la vez este documento, el contrato de T23/T31 y la suite de T24. Un nodo faltante nunca detiene la resolución del resto del árbol. Los huecos de captura del día (temperatura pendiente, borradores) no pertenecen a este catálogo y se definen en el contrato de T31.
13. **Día = `DATE` local Europe/Madrid**; conversión canónica `(ts AT TIME ZONE 'Europe/Madrid')::date`; regla de madrugada (00:00–05:59 propone el día anterior, siempre confirmable) que vive en los flujos de captura — el motor solo consume la fecha confirmada. Prohibidos los offsets fijos.
14. **El motor es de solo lectura, determinista y sin confianza**: resuelve con los datos confirmados vigentes tras correcciones (cabeza de cadena `corrige_a`), nunca escribe ni rellena — y el cierre nunca escribe asignaciones "por defecto" en su nombre —, y los informes fijados no se recalculan: la divergencia posterior se muestra como badge (T31), no se oculta ni se sobreescribe.
15. **La receta de una producción se congela al confirmar el cierre** (§4.6): el motor nunca consulta `producto_mapeos`; cambiar un mapeo solo afecta a cierres futuros. `producto_mapeos` solo admite activar/desactivar (prohibidos DELETE y UPDATE de `producto_id`/`receta_id`; requisito para T04/T11 y caso de T24). El hueco `sin_receta` se cierra asignando la receta a la producción vía corrección auditada, jamás retroactivamente por mapeo.
16. **Las recetas validadas son inmutables** (§3, §6.5): corrección por versión nueva con `corrige_a` vía RPC canónica; prohibida la edición in-place y el borrado de líneas (requisito para T04/T12). El motor expande la cabeza de la cadena, con divergencia visible en informes fijados y BOM histórico siempre reconstruible.
17. **Frontera de líneas incompletas del cierre** (§5, caso 7): una línea de la hoja con cantidad sin resolver o producto sin match no crea producción (imposible por DDL) pero queda como pendiente en el cierre confirmado; el informe la muestra con motivo `produccion_sin_registrar` y T70 la reclama. Requisito de alineación para T06 §11.1: la línea incompleta no se descarta ni desaparece — vive en el cierre hasta resolverse.

---

*Aprobación requerida (criterio de aceptación de T03): Javi debe aprobar este documento antes de escribir el código de T21–T23. Cualquier cambio posterior a las reglas se hace aquí primero y se refleja en la suite de T24 en el mismo cambio.*
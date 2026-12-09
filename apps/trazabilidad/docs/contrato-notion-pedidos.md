# Contrato Notion (Vynia) — pedidos para contraste

> Auditoría T08 ejecutada el 2026-07-06 contra el workspace real de Vynia (52 registros verificados, solo lectura). Este contrato lo consume el adaptador `adapters/notion/` del puerto `ProductionSource`. Referenciado desde `docs/sync-produccion.md` (no incluido en esta copia).

Contrato de solo lectura. Los pedidos **no** crean producciones: son la referencia de contraste del día (la producción real entra por foto de la hoja de jornada). API Notion versión data sources (`data_source_id` ≠ `database_id`).

## Data sources

| BD | `data_source_id` (usar en queries) | `database_id` (parent) | Rol en el sync |
|---|---|---|---|
| Pedidos (cabecera) | `ffffffff-ffff-4fff-8fff-000000000004` | `ffffffff-ffff-4fff-8fff-000000000006` | Estado y fecha del pedido; agrupa líneas |
| Registros de pedido (líneas) | `ffffffff-ffff-4fff-8fff-000000000007` | `ffffffff-ffff-4fff-8fff-000000000008` | **Fuente principal**: producto × unidades × día |
| Productos (catálogo) | `ffffffff-ffff-4fff-8fff-000000000003` | `ffffffff-ffff-4fff-8fff-000000000005` | Resolución de nombre/categoría del producto |
| Pedidos de Tartas (edge case) | `ffffffff-ffff-4fff-8fff-000000000010` | `ffffffff-ffff-4fff-8fff-000000000009` | Encargos a medida, texto libre, sin catálogo |
| Clientes (referencia, no se consulta) | `ffffffff-ffff-4fff-8fff-000000000002` | `ffffffff-ffff-4fff-8fff-000000000001` | Solo destino de relaciones |

## Propiedades relevantes

Los nombres son **exactos**: `Unidades ` y `Fecha Entrega ` llevan **espacio final** (marcado con `␠`). Los ids se muestran tal y como los devuelve la API (URL-encoded).

### Pedidos (`ffffffff-ffff-4fff-8fff-000000000004`)

| Propiedad (nombre exacto) | id | Tipo | Nulabilidad observada (13 pedidos) |
|---|---|---|---|
| `Pedido` | `title` | title | Siempre relleno (`"Pedido <Nombre Cliente>"`) |
| `Estado` | `Dl%3Do` | status | Siempre relleno. Opciones: Sin empezar (To-do) · En preparación, Listo para recoger (In progress) · **Incidencia, No acude, Recogido (grupo Complete)** |
| `Fecha entrega` | `x%3C~%40` | date | Siempre rellena; **solo fecha, sin hora, `time_zone: null`** |
| `Nº Pedido` | `egnF` | unique_id (sin prefijo) | Siempre; secuencial (muestra: 2459–2476) |
| `Registros` | `%3AQ_V` | relation → líneas | 1–4 líneas por pedido; **ningún pedido sin líneas en la muestra** |
| `Clientes` | `X%7CS%5E` | relation → Clientes | Relleno en la muestra |
| `No acude` | `WlWa` | checkbox | Presente (false en muestra) |
| `Recogido` | `%5BCfP` | checkbox | Coherente con Estado=Recogido |

### Registros de pedido (`ffffffff-ffff-4fff-8fff-000000000007`)

| Propiedad (nombre exacto) | id | Tipo | Nulabilidad observada (24 líneas) |
|---|---|---|---|
| `Nombre` | `title` | title | **Siempre `" "` (un espacio): inutilizable, no usar nunca** |
| `Productos` | `C%5CfA` | relation → Productos | **Siempre exactamente 1 producto** (0 casos de vacío o >1) |
| `Unidades␠` | `Pvu%5E` | number | Siempre relleno; **enteros 1–10, sin nulls ni decimales** en la muestra (el schema permite ambos) |
| `Fecha Entrega␠` | `R%3Ecw` | rollup (show_original de `Fecha entrega` del pedido) | Siempre presente; array con 1 date **solo-fecha, `time_zone: null`** |
| `Pedidos` | `a%40JL` | relation → Pedidos | Siempre exactamente 1 pedido |
| `Fecha de creación` | `s%7CQk` | created_time | Automática (UTC) |

### Productos (`ffffffff-ffff-4fff-8fff-000000000003`)

| Propiedad (nombre exacto) | id | Tipo | Nulabilidad observada (10 productos) |
|---|---|---|---|
| `Nombre` | `title` | title | Siempre relleno |
| `Precio` | `p%7D%7CZ` | number (euro) | **Nullable** (2/10 sin precio) |
| `Categoría` | `%3FSec` | select | Opciones: `Pastelería`, `Panadería`; rellena en muestra |
| `% IVA` | `QDGM` | select | Nullable (1/10 vacío) |
| — activo/archivado | — | — | **No existe propiedad de estado**; el "archivado" es a nivel de página Notion (`is_archived`/`in_trash`) |

### Pedidos de Tartas (`ffffffff-ffff-4fff-8fff-000000000010`)

| Propiedad (nombre exacto) | id | Tipo | Observado (5 registros) |
|---|---|---|---|
| `Pedido de tarta` | `title` | title | Texto libre, a menudo casi vacío (`" "`, `"Tarta  "`) |
| `Notas` | `%5BF%7CU` | rich_text | **Aquí vive la descripción real** ("Tarta de bizcocho de vainilla… 6 personas…") |
| `Fecha de Entrega` | `TseY` | date | Rellena; solo fecha |
| `Estado del pedido` | `rKRx` | status | Valorando precio / Sin empezar / Pago parcial hecho / Presupuesto Confirmado / Entregado / Cancelado |
| `Precio` | `~deh` | number (euro) | Relleno en muestra |
| — relación a Productos | — | — | **No existe**; no mapeable de forma determinista al catálogo |

## Estrategia de consulta verificada: "pedidos del día D"

Se ejecutaron **ambas** estrategias contra D = `2026-07-06` (día con datos reales). Las dos funcionan y son mutuamente consistentes:

**Estrategia B (recomendada, consulta principal)** — filtrar líneas por el rollup `Fecha Entrega ` (sí es filtrable con `rollup.any.date`):

```json
POST /v1/data_sources/ffffffff-ffff-4fff-8fff-000000000007/query
{
  "filter": { "property": "Fecha Entrega ", "rollup": { "any": { "date": { "equals": "2026-07-06" } } } },
  "page_size": 100
}
```

Resultado verificado: **18 líneas**, `has_more: false`. Una sola query devuelve directamente la granularidad que necesita el contraste (producto × unidades), sin segundo salto.

**Estrategia A (complementaria)** — filtrar cabeceras por `Fecha entrega`:

```json
POST /v1/data_sources/ffffffff-ffff-4fff-8fff-000000000004/query
{
  "filter": { "property": "Fecha entrega", "date": { "equals": "2026-07-06" } },
  "page_size": 100
}
```

Resultado verificado: **10 pedidos**, `has_more: false`, cuyas relaciones `Registros` suman exactamente las mismas 18 líneas de la estrategia B (1+2+2+1+4+1+3+2+1+1 = 18). Usar A solo cuando se necesite el `Estado` de cabecera o para detectar pedidos sin líneas.

Notas operativas verificadas:

- El filtro `date.equals` con `"YYYY-MM-DD"` plano funciona porque el 100 % de las fechas son solo-fecha sin zona horaria. Interpretar siempre como fecha local del negocio (Europe/Madrid); **no convertir a UTC**.
- Ambas queries excluyen por defecto páginas archivadas/en papelera.
- Usar `filter_properties` con los ids de la tabla para reducir payload (verificado) y paginar con `next_cursor` si `has_more: true` (volúmenes actuales: ~10 pedidos/día, no se alcanzó paginación).

## DTO propuesto

```
OrderLineDTO (unidad de contraste; 1 por línea de "Registros de pedido")
├─ lineId        ← page.id de la línea
├─ orderId       ← properties["Pedidos"].relation[0].id            (cabecera Notion)
├─ orderNumber   ← cabecera: properties["Nº Pedido"].unique_id.number   (vía estrategia A o cache)
├─ orderStatus   ← cabecera: properties["Estado"].status.name           (opcional, vía A)
├─ productId     ← properties["Productos"].relation[0].id
├─ productName   ← catálogo: properties["Nombre"].title[0].plain_text   (resolver vía cache del catálogo)
├─ units         ← properties["Unidades "].number ?? 0                  (¡nombre con espacio final!)
├─ deliveryDate  ← properties["Fecha Entrega "].rollup.array[0].date.start  (string "YYYY-MM-DD", local)
└─ source        ← "pedidos" | "tartas"

CakeOrderDTO (edge case "Pedidos de Tartas" → se proyecta a OrderLineDTO con productId=null, units=1)
├─ pageId, deliveryDate ← "Fecha de Entrega".date.start
├─ description ← Notas.rich_text plain_text + title (texto libre)
└─ status ← "Estado del pedido".status.name  (excluir "Cancelado" y "Valorando precio")

Contraste del día D = groupBy(productId, sum(units)) sobre las OrderLineDTO de D.
```

## Edge cases catalogados y decisión propuesta

| # | Edge case | Observado | Decisión propuesta |
|---|---|---|---|
| 1 | Línea sin producto (`Productos: []`) | 0/24 | Descartar la línea del contraste + warning en log de sync |
| 2 | Línea con >1 producto en la relación | 0/24 (el propio Notion asume 1: el rollup `Precio Unidad` usa `sum` y rompería) | Tomar `relation[0]` + warning; nunca fallar |
| 3 | `Unidades ` null o 0 | 0/24 (todas 1–10) | Tratar como 0, excluir del contraste, warning |
| 4 | `Unidades ` con decimales | 0/24 | Aceptar tal cual (el schema lo permite); no redondear en datos |
| 5 | Pedido `No acude` / `Incidencia` | Opciones existen en schema (grupo Complete), no en muestra | **Sí cuenta para el contraste de producción: se produjo igual.** No filtrar por Estado |
| 6 | Pedido cancelado/borrado | Notion no tiene estado "Cancelado" en Pedidos; se borra la página | La query excluye `in_trash` por defecto → queda fuera automáticamente |
| 7 | Pedido sin líneas (`Registros: []`) | 0/13 | Invisible para la estrategia B (correcto: no aporta contraste); si se usa A, loguear como anomalía informativa |
| 8 | Línea huérfana (sin relación `Pedidos`) | 0/24 | Su rollup queda vacío → nunca matchea el filtro por día; pérdida aceptada (sin fecha no hay día) |
| 9 | Título de línea vacío (`" "`) | **24/24** | Nunca usar el title de la línea; el nombre se resuelve por el catálogo |
| 10 | Tartas fuera del catálogo | 5/5 (texto libre en `Notas`, sin relación a Productos) | Ingerir como línea con `productId: null`, `units: 1`, descripción libre; **no** intentar matching automático al catálogo (poco fiable); contraste manual. Volumen mínimo (última entrada 2026-02-11) |
| 11 | Fechas sin hora vs con hora | 100 % solo-fecha, `time_zone: null` | Contrato: fecha local Europe/Madrid; si algún día llega `start` con hora, truncar a fecha local antes de comparar |
| 12 | Duplicados | Mismo cliente con 2 pedidos en días consecutivos (Nº 2469 → 06/07 y Nº 2470 → 07/07): legítimo, no duplicado | Clave de idempotencia = `page.id` de Notion (alternativa humana: `Nº Pedido`); **nunca** dedupe por cliente+día |
| 13 | Producto genérico "Producto Pasteleria" (sin precio) | 1 en catálogo | Contrasta por unidades pero marcar `lowConfidence` |
| 14 | Producto archivado referenciado por línea histórica | Catálogo sin flag activo | Resolver nombres con retrieve-a-page por id (devuelve también archivadas); cachear el catálogo completo, no filtrar por archived al resolver |

## Verificado con 52 registros reales el 2026-07-06

- 24 líneas únicas de "Registros de pedido" (15 más recientes por `created_time` + 18 del día 2026-07-06, 9 solapadas): 100 % con 1 producto, unidades enteras 1–10, rollup de fecha presente y solo-fecha.
- 13 pedidos únicos (8 más recientes + 10 del día 2026-07-06, 5 solapados): estados Sin empezar ×3, Listo para recoger ×2, Recogido ×8; `Fecha entrega` rellena en el 100 %; ninguno sin líneas.
- Consistencia cruzada A↔B verificada: los 10 pedidos de D=2026-07-06 suman exactamente las 18 líneas que devuelve el filtro por rollup.
- 5 pedidos de tartas (nov 2025 – feb 2026): descripción en `Notas`, sin vínculo a catálogo.
- 10 productos del catálogo: title `Nombre`, `Precio` nullable (2/10), `Categoría` Pastelería/Panadería, sin propiedad activo/archivado.
- Solo lectura: no se modificó nada en Notion.

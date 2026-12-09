# Esquema JSON de extracción con visión — v0

> **Tarea:** T06 (RCP) · **Etapa:** E0 — Fundación y decisiones · **Dueño:** Javi
> **Estado:** v0 — borrador de diseño, **pendiente de calibración contra el corpus real de T05**
> **Dependencias:** T05 (parcial, corpus con ground truth) · Consumido por: T33 (elección de modelo), T34 (Edge Function de extracción), T65 (flujo Mercadona), T77 (hoja de fin de jornada)
> **Fecha:** 2026-07-06

---

## 1. Objeto y alcance

Este documento define el **contrato JSON entre el modelo de visión y el resto del sistema**: qué devuelve exactamente el modelo para cada tipo de documento fotografiado, con qué convenciones, y cómo se interpretan esos JSON aguas abajo (fusión Mercadona, matching contra catálogo, umbrales de revisión).

**Cubre:**

- Los 4 tipos de documento de F1: albarán, ticket Mercadona, etiqueta de producto Mercadona y hoja de fin de jornada.
- Un JSON Schema (draft 2020-12) versionado por tipo.
- La semántica de fusión ticket + etiquetas (borrador persistente multi-foto de T65).
- La semántica aguas abajo de la hoja de jornada (producción = pedidos + sobrante, matching vía T18).
- Convenciones transversales: fechas, números, unidades, confianza, umbrales, versionado.

**No cubre:**

- La extracción de PDFs de recetas (T36, schema propio) ni de fichas técnicas de composición/alérgenos (F3, Adenda 2). Ambas reutilizarán las convenciones de la sección 4 cuando se diseñen.
- El DDL de borradores y recepciones (T04/T11) ni las RPCs de confirmación (T27).
- El prompt en sí (T33/T34); aquí solo se fija su régimen de versionado.

**Regla de calibración:** todo umbral y toda decisión de formato marcada «a calibrar» se revisa cuando exista el corpus de T05 (8–12 albaranes, 2–3 tickets + etiquetas, 3–5 hojas de jornada). El criterio de aceptación de T06 es que **los ground truth de T05 validen contra estos schemas sin errores**. Hasta entonces, v0 es mutable sin ceremonia.

### Decisiones que este documento fija

| # | Decisión |
|---|----------|
| D1 | Cada campo extraído es un objeto `{valor, confianza, ilegible}` — la confianza y la ilegibilidad viven **por campo**, además del flag a nivel de documento. |
| D2 | **El modelo nunca inventa, nunca calcula y nunca normaliza contra catálogo.** Transcribe. Todo lo derivado (producción = pedidos + sobrante, matching, conversión de unidades) es código determinista posterior. |
| D3 | `ilegible: true` ⇒ `valor: null` y `confianza: 0` (el propio schema lo fuerza). Distinto de «ausente»: `ilegible: false` + `valor: null` significa «el documento no trae este dato». |
| D4 | Todo texto del documento que no encaje en ningún campo va a `campos_no_reconocidos` — nada se descarta en silencio. |
| D5 | La fusión ticket+etiquetas es **determinista y del servidor** (servicio del borrador), no del modelo. Los scores de similitud se calculan **en la BD** (pg_trgm, la misma implementación que `match_entidad`/T18 — D2 de T04: una implementación por operación). Cada foto se extrae con su schema independiente; la fusión se recalcula sobre el conjunto completo con cada foto nueva; las decisiones manuales tienen precedencia y sobreviven re-fusiones. |
| D6 | Umbrales v0: revisión general **0.80**, campos críticos (`numero_lote`, `caducidad`) **0.90**, fusión casada ≥ **0.50** con margen ≥ **0.15** sobre el segundo candidato. A calibrar en T05/T33. |
| D7 | Versionado: `schema_version` dentro del JSON (`albaran.v0`, …) y `prompt_version` en el sobre de metadatos que persiste la Edge Function. Independientes entre sí. |
| D8 | Un albarán = una foto = un documento (decisión P7). La multi-foto existe **solo** en el flujo Mercadona. |
| D9 | **Ningún campo de backlog entra en v0:** ni `precio_unitario` (escandallo — backlog, NO F1–F3) ni `tipo_caducidad` (registros APPCC — F2). El dato queda a salvo en `texto_original`/`campos_no_reconocidos` y en la foto; cuando entren en alcance se añaden con bump de versión (cambio aditivo barato, mismo argumento que el veto F2/F3 de T04 §10). |
| D10 | **El resumen Mercadona del bot tiene exactamente dos salidas:** «Confirmar» (si todo casó) o «Lo revisa Javi» (deriva a la cola web T48 con las fotos ya subidas). Descartes, promociones de etiqueta, elección entre candidatas ambiguas y ticket duplicado son **herramientas de la cola web de Javi**, nunca botones del bot. |
| D11 | Línea de hoja de jornada incompleta (`pedidos` o `sobrante` sin resolver): **nunca crea fila en `producciones`** (`cantidad` es `NOT NULL` en T04). Vive como línea pendiente del cierre (`cierres_dia`), se reclama vía T70 y el informe del día la muestra con el motivo tipado `produccion_sin_registrar` (§11.1). |

---

## 2. Los 4 tipos de documento

| `tipo_documento` | Qué es | Fotos | Aporta lote/caducidad | Flujo bot | Pipeline |
|---|---|---|---|---|---|
| `albaran` | Nota de entrega de proveedor. **Siempre una página** (P7). | 1 | Sí, en el propio documento | T63 (1 foto + 1 toque) | T34 |
| `ticket_mercadona` | Ticket de compra (factura simplificada). **No lleva lote.** | 1 por borrador | No — solo compra: productos y cantidades | T65 (borrador persistente 48 h) | T34 |
| `etiqueta_mercadona` | Etiqueta física de un producto comprado en Mercadona. | 1 por producto, 6–10 típicas (P3), en cualquier orden | Sí — es su única fuente | T65 | T34 |
| `hoja_jornada` | Hoja manuscrita de fin de jornada: por producto, nº según pedidos + sobrante (Adenda 1). | 1 | No aplica — es producción, no recepción | T78 (1 foto + 1 toque) | T77 |

El tipo de documento **lo declara el flujo del bot**, no lo adivina el modelo: la foto llega ya etiquetada con el tipo esperado (T34 recibe «fotos ya en Storage + tipo de flujo»). Si el modelo detecta que la foto no corresponde al tipo esperado (p. ej. llega un ticket al flujo de albarán), devuelve documento ilegible con `motivo_ilegible: "tipo_incorrecto"` — nunca extrae «lo que pueda» de un documento equivocado.

---

## 3. Principios de extracción (contrato con el prompt)

Estos principios son obligaciones del prompt de T33/T34 y las garantías que el resto del sistema puede asumir:

1. **Nunca inventar.** Un dato que no se lee con claridad se marca `ilegible: true`. Un dato que no está en el documento se devuelve `valor: null` con `ilegible: false`. Jamás se rellena por plausibilidad («los albaranes de este proveedor suelen…»).
2. **Transcribir, no interpretar.** `producto_texto` es el texto **crudo** tal como aparece impreso o manuscrito (abreviaturas incluidas). El matching contra catálogo es responsabilidad exclusiva del servicio unificado `match_entidad` (T18), aguas abajo. El modelo nunca devuelve IDs ni nombres normalizados de catálogo.
3. **No calcular.** El modelo no suma pedidos + sobrante, no convierte «4 × 500 g» en «2 kg», no deduce caducidades a partir de vida útil. Solo transcribe cifras visibles. Toda aritmética es código determinista posterior.
4. **Texto original por línea.** Cada línea lleva `texto_original` con la transcripción cruda de la línea completa. Es la red de seguridad para auditoría, para la cola de revisión web (foto vs extracción, T49) y para depurar el prompt. También es donde sobreviven los datos que v0 no extrae como campo (precios, distinción caducidad/consumo preferente — D9).
5. **Nada se pierde en silencio.** Texto legible que no encaja en el schema (portes, formas de pago, direcciones, totales) → `campos_no_reconocidos`. Sirve además de insumo para evolucionar el schema (v0 → v1).
6. **Salida estricta.** El modelo devuelve **únicamente** un JSON conforme al schema del tipo (todas las claves presentes, sin claves extra — `additionalProperties: false`). La Edge Function valida con Ajv (dialecto 2020-12); si no valida, un único reintento con el error como feedback; si vuelve a fallar, error tipado `extraccion_invalida`. El JSON bruto del modelo se persiste siempre, valide o no.
7. **Español.** Valores textuales tal cual el documento; enums y claves del schema en español.

---

## 4. Convenciones transversales

### 4.1 Fechas

- Formato único: **ISO 8601 `YYYY-MM-DD`**, sin hora ni zona horaria. Son fechas civiles del documento; el «día operativo» del negocio es Europe/Madrid (T03/T41), fuera de este contrato.
- El modelo convierte al vuelo los formatos del documento (`15/12/2026`, `15-12-26`, `15 DIC 26`). Años de 2 dígitos → `20YY`.
- Caducidad solo con mes/año («consumir pref. antes de fin de: 09/2026») → **último día del mes** (`2026-09-30`). No es invención: «fin de mes» es literalmente lo que declara la etiqueta.
- Fecha con día dudoso pero mes/año claros → se transcribe completa con `confianza` baja, no se trocea.

### 4.2 Números y decimales

- JSON `number` con **punto decimal** (el modelo convierte la coma española).
- Cantidades: máximo 3 decimales. Confianzas: 2 decimales.
- Sin negativos en ningún campo de este contrato (`minimum: 0` en el schema).

### 4.3 Unidades normalizadas

- `unidad.valor` ∈ **`kg` · `g` · `l` · `ml` · `ud`** (o `null`).
- El modelo mapea variantes obvias (`KG`, `Kgs`, `LITRO`, `UNID`, `x4` → `ud`…). Si la unidad del documento no mapea con claridad (p. ej. «caja», «saco»), devuelve `valor: null` con la información cruda a salvo en `texto_original` → el campo cae a revisión.
- **Sin conversiones**: «4 uds de 500 g» → `cantidad: 4`, `unidad: "ud"` (y el detalle del formato queda en `texto_original`). La cantidad expresa lo que factura la línea, tal cual.

### 4.4 Confianza y umbrales de revisión

- `confianza` ∈ [0, 1]: probabilidad estimada de que `valor` sea **exactamente** correcto. Su calibración real se mide en T33 contra el corpus.
- Un campo es **dudoso** si `ilegible: true` o si su confianza queda bajo umbral:

| Constante | v0 | Aplica a |
|---|---|---|
| `UMBRAL_REVISION_GENERAL` | **0.80** | Todos los campos extraídos |
| `UMBRAL_REVISION_CRITICO` | **0.90** | `numero_lote` y `caducidad` (los campos que el criterio de T33 exige al ≥90 %) |
| `UMBRAL_FUSION_CASADA` | **0.50** | Score mínimo etiqueta↔línea (sección 10) |
| `MARGEN_FUSION_AMBIGUA` | **0.15** | Distancia mínima al 2º candidato para casar en automático |

- Las cuatro constantes viven en **un único módulo de configuración** compartido por T34/T65/T77 y se recalibran con el corpus de T05. No se duplican en prompts ni en clientes.
- Consecuencias en el bot para el **flujo albarán** (definidas en T63/T64, aquí solo el disparador): 0 campos dudosos → resumen y 1 toque; 1 campo dudoso simple → corrección en chat; >1 dudoso → derivación a la cola web de Javi (T48). El **flujo Mercadona** sigue su propio contrato de dos salidas (§10.4, D10).
- Independientemente de la confianza, `confirmar_recepcion` (T27) **exige lote y caducidad resueltos** por línea: un `numero_lote` ilegible nunca bloquea la extracción, pero sí la confirmación hasta que alguien lo teclee o descarte la línea.

### 4.5 Ilegibilidad

- **Por campo:** `ilegible: true` ⇒ `valor: null` ∧ `confianza: 0` (forzado por el schema, D3).
- **Por documento:** `ilegible: true` a nivel raíz cuando la foto no da para una extracción utilizable. Entonces `lineas` va vacío y `motivo_ilegible` ∈ `borrosa` · `recortada` · `iluminacion` · `tipo_incorrecto` · `otro`. El bot responde pidiendo otra foto con instrucciones según el motivo (T34).
- Distinción clave (D3): `ilegible: false` + `valor: null` = **ausente** («este albarán no imprime nº de documento») — es información fiable, con confianza alta.

### 4.6 Versionado de schema y de prompt

- **`schema_version`** va **dentro** del JSON extraído: `albaran.v0`, `ticket-mercadona.v0`, `etiqueta-mercadona.v0`, `hoja-jornada.v0` (más `fusion-mercadona.v0` para el estado de fusión, que no es salida del modelo).
- Régimen: **v0 es mutable** hasta la calibración con el corpus (T05/T33). Tras la calibración se congela **v1**. Desde v1, cualquier cambio de estructura o semántica → bump entero (`v2`, …). Sin semver: el volumen no lo justifica.
- Los JSON persistidos **conservan su versión y no se migran**: los borradores viven ≤48 h y los documentos confirmados guardan su snapshot histórico tal cual (inmutabilidad).
- **`prompt_version`** (`prompt-albaran.v1`, …) versiona el prompt de cada tipo **independientemente** del schema: afinar redacción del prompt no toca el schema, y viceversa. Se persiste en el sobre de metadatos, no dentro del JSON del modelo.

### 4.7 Sobre de metadatos (lo añade la Edge Function, no el modelo)

T34/T77 persisten en el borrador el JSON del modelo envuelto así:

```json
{
  "extraccion": { "…documento conforme a su schema…": "…" },
  "metadatos": {
    "modelo": "<id del modelo elegido en T33>",
    "prompt_version": "prompt-albaran.v1",
    "schema_version": "albaran.v0",
    "timestamp": "2026-07-04T18:22:31+02:00",
    "duracion_ms": 8400,
    "intentos": 1
  }
}
```

### 4.8 Ubicación en el repo y validación

- Schemas: `packages/extraccion/schemas/*.v0.json` (ubicación definitiva sujeta a la estructura de T01). Prompts: `packages/extraccion/prompts/*.md`.
- Validador: **Ajv** en modo draft 2020-12, compartido por las Edge Functions (T34, T77) y por el script de tests que valida los ground truth de T05.
- Los `$id` usan el host convencional `https://schemas.trazabilidad.local/…` — solo son identificadores; nada se resuelve por red.

---

## 5. Definiciones comunes (`comunes.v0.json`)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://schemas.trazabilidad.local/extraccion/comunes.v0.json",
  "title": "Definiciones comunes de extracción (v0)",
  "$defs": {
    "confianza": {
      "type": "number",
      "minimum": 0,
      "maximum": 1,
      "description": "Probabilidad estimada de que el valor sea exactamente correcto. 2 decimales."
    },
    "campo_texto": {
      "type": "object",
      "properties": {
        "valor": { "type": ["string", "null"], "minLength": 1 },
        "confianza": { "$ref": "#/$defs/confianza" },
        "ilegible": { "type": "boolean" }
      },
      "required": ["valor", "confianza", "ilegible"],
      "additionalProperties": false,
      "allOf": [
        {
          "if": { "properties": { "ilegible": { "const": true } } },
          "then": {
            "properties": {
              "valor": { "type": "null" },
              "confianza": { "const": 0 }
            }
          }
        }
      ]
    },
    "campo_fecha": {
      "type": "object",
      "properties": {
        "valor": { "type": ["string", "null"], "pattern": "^\\d{4}-\\d{2}-\\d{2}$" },
        "confianza": { "$ref": "#/$defs/confianza" },
        "ilegible": { "type": "boolean" }
      },
      "required": ["valor", "confianza", "ilegible"],
      "additionalProperties": false,
      "allOf": [
        {
          "if": { "properties": { "ilegible": { "const": true } } },
          "then": {
            "properties": {
              "valor": { "type": "null" },
              "confianza": { "const": 0 }
            }
          }
        }
      ]
    },
    "campo_numero": {
      "type": "object",
      "properties": {
        "valor": { "type": ["number", "null"], "minimum": 0 },
        "confianza": { "$ref": "#/$defs/confianza" },
        "ilegible": { "type": "boolean" }
      },
      "required": ["valor", "confianza", "ilegible"],
      "additionalProperties": false,
      "allOf": [
        {
          "if": { "properties": { "ilegible": { "const": true } } },
          "then": {
            "properties": {
              "valor": { "type": "null" },
              "confianza": { "const": 0 }
            }
          }
        }
      ]
    },
    "campo_entero": {
      "type": "object",
      "properties": {
        "valor": { "type": ["integer", "null"], "minimum": 0 },
        "confianza": { "$ref": "#/$defs/confianza" },
        "ilegible": { "type": "boolean" }
      },
      "required": ["valor", "confianza", "ilegible"],
      "additionalProperties": false,
      "allOf": [
        {
          "if": { "properties": { "ilegible": { "const": true } } },
          "then": {
            "properties": {
              "valor": { "type": "null" },
              "confianza": { "const": 0 }
            }
          }
        }
      ]
    },
    "campo_unidad": {
      "type": "object",
      "properties": {
        "valor": { "enum": ["kg", "g", "l", "ml", "ud", null] },
        "confianza": { "$ref": "#/$defs/confianza" },
        "ilegible": { "type": "boolean" }
      },
      "required": ["valor", "confianza", "ilegible"],
      "additionalProperties": false,
      "allOf": [
        {
          "if": { "properties": { "ilegible": { "const": true } } },
          "then": {
            "properties": {
              "valor": { "type": "null" },
              "confianza": { "const": 0 }
            }
          }
        }
      ]
    },
    "motivo_ilegible": {
      "enum": ["borrosa", "recortada", "iluminacion", "tipo_incorrecto", "otro", null]
    },
    "campo_no_reconocido": {
      "type": "object",
      "properties": {
        "texto": { "type": "string", "minLength": 1 },
        "zona": { "enum": ["cabecera", "lineas", "pie", "desconocida"] }
      },
      "required": ["texto", "zona"],
      "additionalProperties": false
    },
    "campos_no_reconocidos": {
      "type": "array",
      "items": { "$ref": "#/$defs/campo_no_reconocido" }
    }
  }
}
```

---

## 6. Schema: albarán (`albaran.v0.json`)

Una foto = un albarán completo (P7). Cabecera con proveedor, fecha y nº de documento; N líneas con producto, cantidad, unidad, nº de lote y caducidad.

**El precio unitario no se extrae en v0** (D9): el escandallo está en backlog — el spec lo excluye explícitamente de F1–F3 — y extraerlo añadiría coste de tokens, un campo más al prompt/schema/tests y ruido de calibración para una feature vetada. El precio queda a salvo en `texto_original` y en la foto; cuando el escandallo entre en alcance, se añadirá al schema con bump de versión (cambio aditivo).

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://schemas.trazabilidad.local/extraccion/albaran.v0.json",
  "title": "Extracción de albarán de proveedor (una página, v0)",
  "type": "object",
  "properties": {
    "schema_version": { "const": "albaran.v0" },
    "tipo_documento": { "const": "albaran" },
    "ilegible": { "type": "boolean" },
    "motivo_ilegible": { "$ref": "comunes.v0.json#/$defs/motivo_ilegible" },
    "cabecera": {
      "type": "object",
      "properties": {
        "proveedor": { "$ref": "comunes.v0.json#/$defs/campo_texto" },
        "fecha": { "$ref": "comunes.v0.json#/$defs/campo_fecha" },
        "numero_documento": { "$ref": "comunes.v0.json#/$defs/campo_texto" }
      },
      "required": ["proveedor", "fecha", "numero_documento"],
      "additionalProperties": false
    },
    "lineas": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "texto_original": { "type": "string", "minLength": 1 },
          "producto_texto": { "$ref": "comunes.v0.json#/$defs/campo_texto" },
          "cantidad": { "$ref": "comunes.v0.json#/$defs/campo_numero" },
          "unidad": { "$ref": "comunes.v0.json#/$defs/campo_unidad" },
          "numero_lote": { "$ref": "comunes.v0.json#/$defs/campo_texto" },
          "caducidad": { "$ref": "comunes.v0.json#/$defs/campo_fecha" }
        },
        "required": [
          "texto_original", "producto_texto", "cantidad",
          "unidad", "numero_lote", "caducidad"
        ],
        "additionalProperties": false
      }
    },
    "campos_no_reconocidos": { "$ref": "comunes.v0.json#/$defs/campos_no_reconocidos" }
  },
  "required": [
    "schema_version", "tipo_documento", "ilegible", "motivo_ilegible",
    "cabecera", "lineas", "campos_no_reconocidos"
  ],
  "additionalProperties": false,
  "allOf": [
    {
      "if": { "properties": { "ilegible": { "const": true } } },
      "then": {
        "properties": {
          "motivo_ilegible": { "type": "string" },
          "lineas": { "maxItems": 0 }
        }
      }
    },
    {
      "if": { "properties": { "ilegible": { "const": false } } },
      "then": { "properties": { "motivo_ilegible": { "const": null } } }
    }
  ]
}
```

---

## 7. Schema: ticket Mercadona (`ticket-mercadona.v0.json`)

El ticket aporta **la compra** (qué productos y cuántos) y la identidad del documento (nº de factura simplificada + fecha). **No aporta lote ni caducidad**: eso llega por las etiquetas (sección 8) y se casa en la fusión (sección 10). El proveedor no se extrae: es constante `Mercadona` por construcción del flujo. Los precios no se extraen (D9, mismo criterio que en el albarán): quedan en `texto_original`.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://schemas.trazabilidad.local/extraccion/ticket-mercadona.v0.json",
  "title": "Extracción de ticket de Mercadona (v0)",
  "type": "object",
  "properties": {
    "schema_version": { "const": "ticket-mercadona.v0" },
    "tipo_documento": { "const": "ticket_mercadona" },
    "ilegible": { "type": "boolean" },
    "motivo_ilegible": { "$ref": "comunes.v0.json#/$defs/motivo_ilegible" },
    "cabecera": {
      "type": "object",
      "properties": {
        "fecha": { "$ref": "comunes.v0.json#/$defs/campo_fecha" },
        "numero_documento": {
          "$ref": "comunes.v0.json#/$defs/campo_texto",
          "description": "Nº de factura simplificada del ticket"
        }
      },
      "required": ["fecha", "numero_documento"],
      "additionalProperties": false
    },
    "lineas": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "texto_original": { "type": "string", "minLength": 1 },
          "producto_texto": { "$ref": "comunes.v0.json#/$defs/campo_texto" },
          "cantidad": { "$ref": "comunes.v0.json#/$defs/campo_numero" },
          "unidad": { "$ref": "comunes.v0.json#/$defs/campo_unidad" }
        },
        "required": ["texto_original", "producto_texto", "cantidad", "unidad"],
        "additionalProperties": false
      }
    },
    "campos_no_reconocidos": { "$ref": "comunes.v0.json#/$defs/campos_no_reconocidos" }
  },
  "required": [
    "schema_version", "tipo_documento", "ilegible", "motivo_ilegible",
    "cabecera", "lineas", "campos_no_reconocidos"
  ],
  "additionalProperties": false,
  "allOf": [
    {
      "if": { "properties": { "ilegible": { "const": true } } },
      "then": {
        "properties": {
          "motivo_ilegible": { "type": "string" },
          "lineas": { "maxItems": 0 }
        }
      }
    },
    {
      "if": { "properties": { "ilegible": { "const": false } } },
      "then": { "properties": { "motivo_ilegible": { "const": null } } }
    }
  ]
}
```

Notas de prompt: en los tickets de Mercadona la cantidad suele ir como prefijo de línea (`2 QUESO RALLADO…`) o como peso en líneas de báscula; papel térmico desvaído es el caso normal, no la excepción (riesgo nº 3 del plan). Totales, IVA y medio de pago → `campos_no_reconocidos` o directamente omitidos si son pie estándar de ticket (a calibrar con corpus: si el ruido de pie estándar satura, se instruye al prompt para ignorarlo explícitamente).

---

## 8. Schema: etiqueta de producto Mercadona (`etiqueta-mercadona.v0.json`)

Una etiqueta = **un producto** con su lote y caducidad. Es la única fuente de lote en compras Mercadona.

La distinción «fecha de caducidad» vs «consumir preferentemente» **no se extrae como campo en v0** (D9): ningún flujo F1 la consume, los registros APPCC son F2, y no existe columna en la 001 que la persista — sería un dato que solo sobreviviría enterrado en el snapshot de extracción sin llegar jamás al informe ni a la UI. Si el modelo transcribe la mención, va a `campos_no_reconocidos`; la foto la conserva siempre. Cuando F2 la necesite, se añade con bump aditivo (junto con su columna).

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://schemas.trazabilidad.local/extraccion/etiqueta-mercadona.v0.json",
  "title": "Extracción de etiqueta de producto Mercadona (v0)",
  "type": "object",
  "properties": {
    "schema_version": { "const": "etiqueta-mercadona.v0" },
    "tipo_documento": { "const": "etiqueta_mercadona" },
    "ilegible": { "type": "boolean" },
    "motivo_ilegible": { "$ref": "comunes.v0.json#/$defs/motivo_ilegible" },
    "producto_texto": {
      "$ref": "comunes.v0.json#/$defs/campo_texto",
      "description": "Denominación impresa en la etiqueta, texto crudo"
    },
    "numero_lote": { "$ref": "comunes.v0.json#/$defs/campo_texto" },
    "caducidad": { "$ref": "comunes.v0.json#/$defs/campo_fecha" },
    "cantidad": {
      "$ref": "comunes.v0.json#/$defs/campo_numero",
      "description": "Peso/volumen neto o unidades impresas en la etiqueta; null si no aparece"
    },
    "unidad": { "$ref": "comunes.v0.json#/$defs/campo_unidad" },
    "campos_no_reconocidos": { "$ref": "comunes.v0.json#/$defs/campos_no_reconocidos" }
  },
  "required": [
    "schema_version", "tipo_documento", "ilegible", "motivo_ilegible",
    "producto_texto", "numero_lote", "caducidad",
    "cantidad", "unidad", "campos_no_reconocidos"
  ],
  "additionalProperties": false,
  "allOf": [
    {
      "if": { "properties": { "ilegible": { "const": true } } },
      "then": { "properties": { "motivo_ilegible": { "type": "string" } } }
    },
    {
      "if": { "properties": { "ilegible": { "const": false } } },
      "then": { "properties": { "motivo_ilegible": { "const": null } } }
    }
  ]
}
```

La lista de ingredientes y alérgenos que también aparece en la etiqueta **no se extrae en F1** (la extracción de composición/alérgenos es F3, Adenda 2, desde fichas técnicas). Si el modelo la transcribiera espontáneamente iría a `campos_no_reconocidos`; el prompt instruirá ignorarla para no gastar tokens.

---

## 9. Schema: hoja de fin de jornada (`hoja-jornada.v0.json`)

La hoja manuscrita que Elena ya usa (Adenda 1): una fila por producto con **nº según pedidos** y **sobrante**. El modelo transcribe las dos cifras; **la producción (pedidos + sobrante) la calcula T77**, nunca el modelo (D2).

Semántica fina de las cifras, crítica en manuscrito:

- **`0` explícito escrito en la hoja** → `valor: 0`, legítimo (sobró cero).
- **Casilla vacía** → `valor: null`, `ilegible: false` (ausente). Qué significa un vacío (¿cero? ¿no contado?) **no lo decide la extracción**: lo resuelve Elena en la confirmación de T78. Pregunta a calibrar con el corpus — si en las hojas reales el vacío significa sistemáticamente 0, se documentará como convención de T78 (nunca del prompt).
- **Garabato/tachón ilegible** → `ilegible: true`. Nunca se convierte en 0: un cero inventado es exactamente el hueco silencioso que el plan prohíbe.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://schemas.trazabilidad.local/extraccion/hoja-jornada.v0.json",
  "title": "Extracción de hoja de fin de jornada (v0)",
  "type": "object",
  "properties": {
    "schema_version": { "const": "hoja-jornada.v0" },
    "tipo_documento": { "const": "hoja_jornada" },
    "ilegible": { "type": "boolean" },
    "motivo_ilegible": { "$ref": "comunes.v0.json#/$defs/motivo_ilegible" },
    "cabecera": {
      "type": "object",
      "properties": {
        "fecha": {
          "$ref": "comunes.v0.json#/$defs/campo_fecha",
          "description": "Fecha escrita en la hoja; null si no aparece (el bot propone la fecha del día en el resumen)"
        }
      },
      "required": ["fecha"],
      "additionalProperties": false
    },
    "lineas": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "texto_original": { "type": "string", "minLength": 1 },
          "producto_texto": { "$ref": "comunes.v0.json#/$defs/campo_texto" },
          "pedidos": { "$ref": "comunes.v0.json#/$defs/campo_entero" },
          "sobrante": { "$ref": "comunes.v0.json#/$defs/campo_entero" }
        },
        "required": ["texto_original", "producto_texto", "pedidos", "sobrante"],
        "additionalProperties": false
      }
    },
    "campos_no_reconocidos": { "$ref": "comunes.v0.json#/$defs/campos_no_reconocidos" }
  },
  "required": [
    "schema_version", "tipo_documento", "ilegible", "motivo_ilegible",
    "cabecera", "lineas", "campos_no_reconocidos"
  ],
  "additionalProperties": false,
  "allOf": [
    {
      "if": { "properties": { "ilegible": { "const": true } } },
      "then": {
        "properties": {
          "motivo_ilegible": { "type": "string" },
          "lineas": { "maxItems": 0 }
        }
      }
    },
    {
      "if": { "properties": { "ilegible": { "const": false } } },
      "then": { "properties": { "motivo_ilegible": { "const": null } } }
    }
  ]
}
```

Filas de total o notas al pie de la hoja → `campos_no_reconocidos`, nunca líneas de producto.

---

## 10. Semántica de fusión ticket + etiquetas Mercadona

### 10.1 Modelo mental

El borrador Mercadona (T65) es un contenedor persistente en BD (ventana de 48 h) que acumula **como máximo 1 ticket y N etiquetas** (6–10 típicas, P3), fotografiadas **en cualquier orden y momento**. Cada foto se extrae de forma independiente contra su schema (secciones 7 y 8) y **persiste su extracción propia por foto** — incluidas etiquetas que aún no corresponden a ninguna línea. El aterrizaje físico lo fija T04: una tabla de fotos del borrador (`recepcion_fotos`: tipo, `storage_path`, extracción por foto) y el estado de fusión en columna jsonb de la recepción-borrador. La **fusión** es un paso determinista del servicio del borrador — sin modelo, sin coste, repetible — que casa etiquetas con líneas del ticket.

### 10.2 Algoritmo (v0)

1. **Disparo:** con cada foto nueva (o decisión manual en la cola web) se recalcula la fusión sobre **el conjunto completo** del borrador. Si aún no hay ticket, no hay nada que casar: todas las etiquetas quedan `huerfana` (estado transitorio esperado, no error).
2. **Normalización de textos:** minúsculas, sin acentos (`unaccent`), espacios colapsados. Sin listas de stopwords en v0 (los nombres de Mercadona son cortos y densos; «sin gluten»/«sin lactosa» son distintivos y deben pesar).
3. **Score:** similitud de trigramas entre `producto_texto` de la etiqueta y `producto_texto` de cada línea del ticket, **calculada en la BD** vía una RPC fina sobre `similarity()` de pg_trgm — la misma extensión e implementación que usa `match_entidad` (T18). La Edge Function **no reimplementa el matching**: una sola implementación, una sola calibración con el corpus de T05 (D2 de T04: una implementación por operación).
4. **Asignación:** voraz por score descendente. Cada etiqueta casa con **una única línea**. Una línea puede recibir **varias etiquetas** (caso multipack: `cantidad: 2` en el ticket y dos etiquetas con lotes distintos — permitido pero raro).
5. **Umbrales:** una pareja casa en automático si `score ≥ UMBRAL_FUSION_CASADA` (0.50) **y** la ventaja sobre el segundo mejor candidato es `≥ MARGEN_FUSION_AMBIGUA` (0.15). Si hay score suficiente pero sin margen → estado `ambigua`, con los candidatos guardados para que la cola web (T48) permita a Javi elegir.
6. **Precedencia manual:** toda asignación o descarte hecho por una persona (en la cola web, §10.4) queda fijado (`origen: "manual"`) y **sobrevive a cualquier re-fusión** posterior. La fusión automática solo toca lo no decidido.
7. **Idempotencia:** mismo conjunto de fotos + mismas decisiones manuales ⇒ mismo resultado, siempre.

### 10.3 Estados

**Por línea de ticket:**

| Estado | Significado | En la confirmación |
|---|---|---|
| `casada` | Tiene ≥1 etiqueta asignada (lote + caducidad disponibles) | Genera lote(s) vía T27: uno por etiqueta; si 1 etiqueta cubre cantidad > 1, un solo lote para las N unidades (misma compra ⇒ mismo lote, supuesto v0) |
| `ambigua` | Candidatas sin margen suficiente | Bloquea la confirmación; se resuelve en la cola web (Javi elige candidata) |
| `sin_etiqueta` | Ninguna etiqueta la cubre aún | Bloquea la confirmación; se espera la foto que falta (48 h) o el caso pasa a la web (§10.4) |
| `descartada` | Marcada por Javi en la cola web como «no genera lote», motivo en **texto libre, opcional** | No genera lote; queda en el snapshot del borrador (auditable, el ticket completo sigue documentado) |

**Por etiqueta:**

| Estado | Significado | En la confirmación |
|---|---|---|
| `casada` | Asignada a una línea | Aporta lote y caducidad a esa línea |
| `ambigua` | Candidatas sin margen | Bloquea; se resuelve en la cola web |
| `huerfana` | Sin línea compatible (o aún sin ticket) | Bloquea; se resuelve en la cola web (§10.4) |

### 10.4 Contrato del bot y casos frontera

- **Contrato del bot (D10).** El resumen de Elena tiene **exactamente dos salidas**: **«Confirmar»** — solo se ofrece cuando toda línea está `casada` o `descartada` y no queda nada `ambigua` ni huérfano — y **«No cuadra → lo revisa Javi»**, que deriva el borrador a la cola web (T48) **con las fotos ya subidas** (nada se repite ni se pierde). Seguir enviando fotos dentro de la ventana de 48 h no es una decisión: es el flujo normal del borrador. Ninguna micro-decisión (descartes, promociones, elección entre candidatas, ticket duplicado) aparece como botón del bot — el límite del spec es «fotos en cualquier orden + una confirmación», y este contrato lo respeta literalmente.
- **Herramientas de la cola web (Javi).** Toda la resolución fina vive en la web, no en el chat: **descartar línea** que no genera lote (motivo en texto libre, opcional — típico: papel de horno); **asociar etiqueta manualmente** a una línea; **promocionar etiqueta huérfana a línea nueva** del borrador con `cantidad: 1` por defecto (caso: el ticket la agrupó o la abreviatura no casó — la etiqueta contiene todo lo necesario para un lote: producto + lote + caducidad); **resolver `ambigua`** eligiendo entre las candidatas guardadas; **sustituir o descartar** un segundo ticket. Toda decisión queda `origen: "manual"` y sobrevive re-fusiones (§10.2.6). Tras resolver, Javi confirma desde la web o el borrador vuelve a `confirmable` para el toque de Elena.
- **Etiqueta duplicada** (dos fotos del mismo envase): scores casi idénticos contra la misma línea; la segunda queda huérfana o ambigua → bloquea → se descarta en la web. No hay deduplicación automática en v0.
- **Ticket fotografiado dos veces:** el borrador admite un solo ticket; una segunda foto de ticket no se fusiona — el caso pasa a la cola web, donde Javi elige sustituir (re-extrae y re-fusiona) o descartar la nueva. Nunca dos tickets en un borrador.
- **Caducidad de la ventana (48 h):** el borrador no se borra jamás en silencio — pasa a visible en el recordatorio diario (T70) y en la cola web, conforme al requisito transversal de borradores persistentes.
- **> 12–15 productos:** derivación a la cola web con lo ya subido (T65), como vía excepcional, no habitual.

### 10.5 Estado de fusión persistido (`fusion-mercadona.v0`)

No es salida del modelo: lo computa y persiste el servicio del borrador (columna jsonb de la recepción-borrador, DDL en T04). `motivo_descarte` es texto libre (`string | null`), nunca un enum. Estructura:

```json
{
  "schema_version": "fusion-mercadona.v0",
  "lineas": [
    {
      "linea_idx": 0,
      "estado": "casada",
      "asignaciones": [
        { "etiqueta_id": "etq_01", "score": 0.83, "origen": "auto" }
      ],
      "motivo_descarte": null
    }
  ],
  "etiquetas_huerfanas": ["etq_07"],
  "etiquetas_ambiguas": [
    { "etiqueta_id": "etq_05", "candidatas": [ { "linea_idx": 2, "score": 0.58 }, { "linea_idx": 4, "score": 0.51 } ] }
  ],
  "confirmable": false,
  "motivos_no_confirmable": ["1 línea sin etiqueta ni descarte", "1 etiqueta ambigua"]
}
```

---

## 11. Hoja de jornada: semántica aguas abajo (T77/T78)

Qué hace el pipeline T77 con el JSON de la sección 9, en orden:

1. **Producción derivada:** por línea completa, `produccion = pedidos + sobrante`. Cálculo determinista en código. Si `pedidos` **o** `sobrante` es `null` o ilegible, la línea queda **incompleta** y jamás se inventa un 0. Frontera exacta (D11, alineada con T04, donde `producciones.cantidad` es `NOT NULL CHECK > 0`): una línea incompleta **nunca crea fila en `producciones`** — vive como **línea pendiente dentro del cierre** (`cierres_dia`), incluso si el cierre se confirma con ella pendiente. Desde ahí: (a) aparece como pendiente visible en el resumen de confirmación de T78; (b) se reclama en el recordatorio diario (T70) hasta resolverse; y (c) el informe del día **la lee del cierre confirmado** y la muestra con insignia FALTA bajo el motivo tipado `produccion_sin_registrar` — motivo que se añade al catálogo de huecos de T03 §5 en el mismo cambio coordinado (T03 + T23 + T24) que exige la regla del catálogo cerrado. Un producto realmente horneado sin cantidad computable nunca desaparece del informe: es un hueco tipado y visible, no una omisión silenciosa.
2. **Matching de producto:** `producto_texto` → `match_entidad('producto', texto)` del servicio unificado T18 (unaccent + trigramas + alias aprendidos). Con match sobre umbral → se propone el producto del catálogo (que ya trae su mapeo a receta vía T44). **Sin match sobre umbral → la línea queda `pendiente`**: se guarda con su texto crudo, entra en la cola de mapeo (T58/T44) y se reprocesa al mapear — nunca se auto-crea producto ni se adivina (aceptación literal de T77: «producto no reconocido → pendiente, nunca inventado»). Mientras está pendiente, aplica la misma frontera del punto 1: sin producción creada, con hueco tipado en el informe.
3. **Producto repetido en la hoja:** el negocio garantiza que nunca se repite producto el mismo día (P2) y la BD lo exige (unique (tenant, producto, fecha) en `producciones` — T04 D10). Dos líneas extraídas que resuelven al mismo producto = casi seguro un error de lectura o de matching → **conflicto que bloquea la confirmación** de esas líneas hasta que Elena corrija o fusione en el resumen.
4. **Contraste con pedidos de Notion:** el run del sync (T45) trae los pedidos del día como referencia. T78 marca en el resumen las discrepancias (`pedidos` extraído ≠ pedidos en Notion) como **avisos informativos, nunca bloqueantes** — la hoja es la fuente de verdad de la producción; Notion es contraste. Ante Elena solo aparece el dato de pedidos como referencia: la mecánica del sync (runs, conflictos, estados) no se le muestra jamás; si hay algo que resolver, vive en la web de Javi (T57/T07).
5. **Fecha:** si `cabecera.fecha` es `null`, el bot propone la fecha del día operativo (Europe/Madrid) en el propio resumen; Elena la puede cambiar antes de confirmar. Un día con **informe fijado** rechaza la escritura (protección de T42 aplicada a la vía de la foto).
6. **Confirmación (T78):** una única confirmación crea las `producciones` del día — cada una con su lote interno `{SLUG}-{YYYYMMDD}` (T41) y su `sobrante` persistido (alimenta congelación F2 y mermas F4 sin construirlas ahora). **La confirmación no materializa ninguna asignación de lotes de ingredientes:** el motor de trazabilidad (T23) es de solo lectura y resuelve el lote por defecto en tiempo de consulta; en `produccion_lotes` solo se persisten los overrides explícitos de T68. Escribir asignaciones «por defecto» en el cierre rompería la precedencia (todo parecería override) y la reconstrucción histórica de T03 — por eso está prohibido.

---

## 12. Ejemplos completos

Los tres ejemplos validan contra sus schemas v0 y sirven de referencia de estilo para los ground truth de T05.

### 12.1 Albarán

Caso realista: una línea perfecta, una con caducidad mes/año, y una con lote ilegible + caducidad dudosa (bajo el umbral crítico de 0.90 → dudosa; dos problemas ⇒ derivación a cola web según T64). Nótese que los precios impresos quedan en `texto_original` sin campo propio (D9).

```json
{
  "schema_version": "albaran.v0",
  "tipo_documento": "albaran",
  "ilegible": false,
  "motivo_ilegible": null,
  "cabecera": {
    "proveedor": { "valor": "Harinas del Sur, S.L.", "confianza": 0.97, "ilegible": false },
    "fecha": { "valor": "2026-07-03", "confianza": 0.95, "ilegible": false },
    "numero_documento": { "valor": "ALB-2026/1847", "confianza": 0.93, "ilegible": false }
  },
  "lineas": [
    {
      "texto_original": "HARINA PANIFICABLE S/GLUTEN 25KG  L: H26-0611  CAD: 15/12/2026  1,42",
      "producto_texto": { "valor": "HARINA PANIFICABLE S/GLUTEN", "confianza": 0.96, "ilegible": false },
      "cantidad": { "valor": 25, "confianza": 0.94, "ilegible": false },
      "unidad": { "valor": "kg", "confianza": 0.94, "ilegible": false },
      "numero_lote": { "valor": "H26-0611", "confianza": 0.92, "ilegible": false },
      "caducidad": { "valor": "2026-12-15", "confianza": 0.95, "ilegible": false }
    },
    {
      "texto_original": "LEVADURA SECA S/GLUTEN 500G x4  L: LV-2287  CONS.PREF: 09/2026",
      "producto_texto": { "valor": "LEVADURA SECA S/GLUTEN 500G", "confianza": 0.93, "ilegible": false },
      "cantidad": { "valor": 4, "confianza": 0.91, "ilegible": false },
      "unidad": { "valor": "ud", "confianza": 0.9, "ilegible": false },
      "numero_lote": { "valor": "LV-2287", "confianza": 0.94, "ilegible": false },
      "caducidad": { "valor": "2026-09-30", "confianza": 0.85, "ilegible": false }
    },
    {
      "texto_original": "ALMIDON MAIZ 5KG  L: [manchado]  CAD: 20/03/2027(?)",
      "producto_texto": { "valor": "ALMIDON MAIZ", "confianza": 0.95, "ilegible": false },
      "cantidad": { "valor": 5, "confianza": 0.93, "ilegible": false },
      "unidad": { "valor": "kg", "confianza": 0.93, "ilegible": false },
      "numero_lote": { "valor": null, "confianza": 0, "ilegible": true },
      "caducidad": { "valor": "2027-03-20", "confianza": 0.61, "ilegible": false }
    }
  ],
  "campos_no_reconocidos": [
    { "texto": "Portes: 12,50 EUR", "zona": "pie" },
    { "texto": "Firma y sello del receptor", "zona": "pie" }
  ]
}
```

Lectura aguas abajo: línea 2 → caducidad `2026-09-30` por convención mes/año (§4.1); línea 3 → `numero_lote` ilegible **bloquea la confirmación** de esa línea (T27) y `caducidad` con 0.61 < 0.90 es dudosa crítica ⇒ la recepción entera va a «Lo revisa Javi en la web».

### 12.2 Ticket Mercadona + 2 etiquetas, fusionados

**Foto 1 — ticket** (`tkt_01`):

```json
{
  "schema_version": "ticket-mercadona.v0",
  "tipo_documento": "ticket_mercadona",
  "ilegible": false,
  "motivo_ilegible": null,
  "cabecera": {
    "fecha": { "valor": "2026-07-04", "confianza": 0.96, "ilegible": false },
    "numero_documento": { "valor": "2308-011-748291", "confianza": 0.9, "ilegible": false }
  },
  "lineas": [
    {
      "texto_original": "2 QUESO RALLADO S/LACTOSA    3,30",
      "producto_texto": { "valor": "QUESO RALLADO S/LACTOSA", "confianza": 0.94, "ilegible": false },
      "cantidad": { "valor": 2, "confianza": 0.95, "ilegible": false },
      "unidad": { "valor": "ud", "confianza": 0.95, "ilegible": false }
    },
    {
      "texto_original": "1 NATA MONTAR 35% M.G.    2,05",
      "producto_texto": { "valor": "NATA MONTAR 35% M.G.", "confianza": 0.93, "ilegible": false },
      "cantidad": { "valor": 1, "confianza": 0.95, "ilegible": false },
      "unidad": { "valor": "ud", "confianza": 0.95, "ilegible": false }
    },
    {
      "texto_original": "1 PAPEL HORNO 38CM    1,60",
      "producto_texto": { "valor": "PAPEL HORNO 38CM", "confianza": 0.95, "ilegible": false },
      "cantidad": { "valor": 1, "confianza": 0.95, "ilegible": false },
      "unidad": { "valor": "ud", "confianza": 0.95, "ilegible": false }
    }
  ],
  "campos_no_reconocidos": [
    { "texto": "TOTAL 6,95 / TARJETA BANCARIA ****4412", "zona": "pie" }
  ]
}
```

**Foto 2 — etiqueta** (`etq_01`, enviada horas después):

```json
{
  "schema_version": "etiqueta-mercadona.v0",
  "tipo_documento": "etiqueta_mercadona",
  "ilegible": false,
  "motivo_ilegible": null,
  "producto_texto": { "valor": "Queso rallado sin lactosa Hacendado", "confianza": 0.95, "ilegible": false },
  "numero_lote": { "valor": "L-24187", "confianza": 0.93, "ilegible": false },
  "caducidad": { "valor": "2026-09-12", "confianza": 0.94, "ilegible": false },
  "cantidad": { "valor": 150, "confianza": 0.9, "ilegible": false },
  "unidad": { "valor": "g", "confianza": 0.9, "ilegible": false },
  "campos_no_reconocidos": [
    { "texto": "Fecha de caducidad:", "zona": "desconocida" }
  ]
}
```

**Foto 3 — etiqueta** (`etq_02`, al día siguiente, dentro de la ventana de 48 h):

```json
{
  "schema_version": "etiqueta-mercadona.v0",
  "tipo_documento": "etiqueta_mercadona",
  "ilegible": false,
  "motivo_ilegible": null,
  "producto_texto": { "valor": "Nata para montar 35% M.G. Hacendado", "confianza": 0.94, "ilegible": false },
  "numero_lote": { "valor": "L 26155 07:42", "confianza": 0.91, "ilegible": false },
  "caducidad": { "valor": "2026-08-01", "confianza": 0.95, "ilegible": false },
  "cantidad": { "valor": 200, "confianza": 0.88, "ilegible": false },
  "unidad": { "valor": "ml", "confianza": 0.88, "ilegible": false },
  "campos_no_reconocidos": []
}
```

**Estado de fusión resultante** (tras la foto 3, antes de la confirmación):

```json
{
  "schema_version": "fusion-mercadona.v0",
  "lineas": [
    {
      "linea_idx": 0,
      "estado": "casada",
      "asignaciones": [ { "etiqueta_id": "etq_01", "score": 0.81, "origen": "auto" } ],
      "motivo_descarte": null
    },
    {
      "linea_idx": 1,
      "estado": "casada",
      "asignaciones": [ { "etiqueta_id": "etq_02", "score": 0.76, "origen": "auto" } ],
      "motivo_descarte": null
    },
    {
      "linea_idx": 2,
      "estado": "sin_etiqueta",
      "asignaciones": [],
      "motivo_descarte": null
    }
  ],
  "etiquetas_huerfanas": [],
  "etiquetas_ambiguas": [],
  "confirmable": false,
  "motivos_no_confirmable": ["1 línea sin etiqueta ni descarte (PAPEL HORNO 38CM)"]
}
```

El borrador no es confirmable (línea sin etiqueta), así que el resumen del bot ofrece a Elena sus dos únicas salidas (D10): seguir enviando fotos o «Lo revisa Javi». El papel de horno nunca tendrá etiqueta → Elena toca «Lo revisa Javi». En la cola web (T48), con las fotos ya subidas, Javi descarta «PAPEL HORNO 38CM» (motivo libre: «no es ingrediente») → `confirmable: true` → **una confirmación** crea la recepción con 2 líneas casadas y sus 2 lotes (el queso: un lote `L-24187` que cubre las 2 unidades — misma compra, mismo lote).

### 12.3 Hoja de fin de jornada

Cuatro productos: dos limpios, uno con sobrante 0 explícito, uno con sobrante ilegible; el último producto no resolverá contra catálogo.

```json
{
  "schema_version": "hoja-jornada.v0",
  "tipo_documento": "hoja_jornada",
  "ilegible": false,
  "motivo_ilegible": null,
  "cabecera": {
    "fecha": { "valor": "2026-07-04", "confianza": 0.9, "ilegible": false }
  },
  "lineas": [
    {
      "texto_original": "Bollitos    12    3",
      "producto_texto": { "valor": "Bollitos", "confianza": 0.95, "ilegible": false },
      "pedidos": { "valor": 12, "confianza": 0.93, "ilegible": false },
      "sobrante": { "valor": 3, "confianza": 0.9, "ilegible": false }
    },
    {
      "texto_original": "Hogaza trigo sarrac.    6    1",
      "producto_texto": { "valor": "Hogaza trigo sarrac.", "confianza": 0.9, "ilegible": false },
      "pedidos": { "valor": 6, "confianza": 0.92, "ilegible": false },
      "sobrante": { "valor": 1, "confianza": 0.91, "ilegible": false }
    },
    {
      "texto_original": "Brownie    8    0",
      "producto_texto": { "valor": "Brownie", "confianza": 0.96, "ilegible": false },
      "pedidos": { "valor": 8, "confianza": 0.94, "ilegible": false },
      "sobrante": { "valor": 0, "confianza": 0.92, "ilegible": false }
    },
    {
      "texto_original": "T. queso    4    [tachón]",
      "producto_texto": { "valor": "T. queso", "confianza": 0.82, "ilegible": false },
      "pedidos": { "valor": 4, "confianza": 0.88, "ilegible": false },
      "sobrante": { "valor": null, "confianza": 0, "ilegible": true }
    }
  ],
  "campos_no_reconocidos": [
    { "texto": "Total: 30", "zona": "pie" }
  ]
}
```

Resultado del procesado T77 (derivación + matching T18) que verá Elena en el resumen de T78:

| Línea | Producto (match T18) | Producción | Estado |
|---|---|---|---|
| Bollitos | Bollitos (score 0.97) | 12 + 3 = **15** | Lista — contraste Notion: pedidos 12 ✓ |
| Hogaza trigo sarrac. | Hogaza de trigo sarraceno (score 0.88, alias aprendido) | 6 + 1 = **7** | Lista — contraste Notion: pedidos 5 ⚠️ discrepancia informativa, no bloqueante |
| Brownie | Brownie (score 0.99) | 8 + 0 = **8** | Lista (sobrante 0 legítimo) |
| T. queso | **Sin match sobre umbral** | — (sobrante ilegible) | **Pendiente** (D11): producto a cola de mapeo (T44/T58) y sobrante por resolver. **No crea producción**: queda como línea pendiente del cierre confirmado, se reclama vía T70 y el informe del día la muestra con motivo `produccion_sin_registrar` (§11.1) — nunca se inventa ni el producto ni un 0, y nunca desaparece del informe |

---

## 13. Evolución del esquema

### Pendiente de calibración con el corpus (T05 → cierra v0, congela v1)

- Distribución real de confianzas del modelo elegido (T33) → ajustar `UMBRAL_REVISION_GENERAL` y `UMBRAL_REVISION_CRITICO` a la calibración observada, no a la intuición.
- Formatos reales de fecha, lote y unidad en los albaranes de los proveedores de Vynia → afinar convenciones §4.1–4.3 y el prompt.
- Ruido de pie de ticket Mercadona: decidir si el prompt ignora el pie estándar o se mantiene en `campos_no_reconocidos`.
- Scores reales de fusión con nombres Mercadona reales (medidos con `similarity()` de pg_trgm, la implementación única) → ajustar `UMBRAL_FUSION_CASADA` y `MARGEN_FUSION_AMBIGUA`.
- Semántica de la casilla vacía en la hoja de jornada (¿vacío = 0 sistemático?) → convención de confirmación en T78.
- Motivos de ilegibilidad realmente frecuentes (papel térmico desvaído, harina, luz de obrador) → enum `motivo_ilegible` definitivo.

### Reglas de cambio

1. v0: cambios libres, sin migración (nada real persistido aún).
2. Tras T33: se congela **v1**. Todo cambio posterior de estructura o semántica → bump entero de la versión del tipo afectado (solo ese tipo).
3. Los JSON persistidos conservan su `schema_version` para siempre; no hay migraciones de documentos confirmados (inmutabilidad) y los borradores expiran solos.
4. El validador acepta únicamente la versión vigente para **nuevas** extracciones; las históricas se leen tal cual.

### Fuera de v0, explícitamente

- **`precio_unitario`** en albarán y ticket (D9): el escandallo está en backlog, NO en F1–F3. El dato sobrevive en `texto_original` y en la foto; entrará con bump aditivo cuando el escandallo entre en alcance.
- **`tipo_caducidad`** («caducidad» vs «consumo preferente») en la etiqueta Mercadona (D9): los registros APPCC son F2 y ninguna tabla de la 001 lo persiste. Legible en la foto y, si el modelo lo transcribe, en `campos_no_reconocidos`; entrará con bump aditivo junto a su columna cuando F2 lo requiera.
- Extracción de composición/alérgenos desde etiquetas o fichas técnicas (F3, Adenda 2 — reutilizará §4).
- Albaranes multipágina (P7: no existen).
- Detección automática del tipo de documento (lo declara el flujo).
- Deduplicación automática de etiquetas y OCR de códigos de barras/QR (volumen minúsculo; resolución humana en la cola web es más barata que su automatización).
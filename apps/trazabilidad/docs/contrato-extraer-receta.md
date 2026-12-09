# Contrato — Edge Function `extraer-receta` (T36) + API de PDFs de receta (010)

> **Estado:** implementada en repo (2026-07-08); **deploy y prueba real pendientes** de PDFs de receta reales + credencial de despliegue. Mismo patrón y convenciones que `extraer-documento` (`docs/contrato-edge-extraccion.md`).

## Qué hace

Extrae un **PDF de receta** en una **propuesta** (no crea `recetas` ni `receta_lineas`: eso es la validación humana, T50/T73). El cliente manda los bytes del PDF; la función lo sube a Storage, registra la fila `receta_pdfs` y persiste la extracción (estado `extraido` | `error`). El modelo **transcribe**: nombre, rendimiento y líneas (componente crudo + cantidad + unidad); **no** decide ingrediente vs sub-elaboración ni el tipo final/intermedia.

## Petición

```
POST /functions/v1/extraer-receta
x-trz-api-key: <clave del cliente, T20>
{
  "telegram_user_id": 123456,   // operador (obligatorio: auditoría)
  "pdf_base64": "<bytes del PDF en base64, sin prefijo data:>"
}
```

## Pipeline interno

1. `srv_resolver_api_key(hash, telegram_user_id)` → tenant + perfil.
2. Sube el PDF a `fotos/{tenant_id}/receta_pdf/{uuid}.pdf` (service_role).
3. `srv_crear_receta_pdf` → fila `receta_pdfs` estado `subido`.
4. Visión LLM con el PDF como **bloque `document`** + schema `receta-pdf.v0` embebido; Ajv 2020, un reintento con feedback.
5. `srv_guardar_extraccion_receta` → estado `extraido` (o `error` + `error_motivo`); el bruto se guarda **siempre**.

## Respuestas

- `200` → `{ ok:true, receta_pdf_id, storage_path, extraccion, metadatos, persistido }`.
- `422` → `{ ok:false, error:"extraccion_invalida: …", … }` (el PDF quedó en estado `error` con el bruto).
- `400` `sin_pdf` / `sin_operador` / `pdf_invalido` / `body_invalido` · `401` `sin_api_key` / `api_key_invalida` / `sin_perfil` · `500` `storage_fallida` / `registro_fallido` / `persistencia_fallida` · `502` `modelo_no_disponible`.

## Schema `receta-pdf.v0` (`packages/extraccion/schemas/`)

```
{ schema_version, tipo_documento:'receta_pdf', ilegible, motivo_ilegible,
  receta: { nombre: campo_texto, rendimiento: campo_texto },
  lineas: [ { texto_original, componente_texto: campo_texto, cantidad: campo_numero, unidad: campo_unidad } ],
  campos_no_reconocidos }
```

Reutiliza `comunes.v0` (T06 §4) y su candado de ilegibilidad (D3). Prompt: `prompt-receta-pdf.v1`.

## RPCs (migración 010, solo service_role)

| RPC | Hace | Errores tipados |
|---|---|---|
| `srv_crear_receta_pdf(tenant, perfil, storage_path, canal)` | Registra el PDF (estado `subido`) | `storage_obligatorio`, `perfil_invalido` |
| `srv_guardar_extraccion_receta(tenant, perfil, pdf_id, sobre, canal)` | Persiste extracción; `extraido`/`error` | `sobre_invalido`, `receta_pdf_no_encontrado`, `receta_pdf_ya_extraido` |

## Aguas abajo (fuera de T36)

La **validación** (T50/T73) es una pantalla/RPC futura: lee `receta_pdfs.extraccion`, resuelve cada `componente_texto` a ingrediente (o sub-receta) vía `match_entidad`, fija cantidades/unidades y el `tipo` (final/intermedia), y crea `recetas` + `receta_lineas`. Puede además **reconciliar** con las 39 recetas ya cargadas en borrador (sin líneas) enlazando el `pdf_id`.

## Despliegue / tests

```bash
supabase functions deploy extraer-receta --no-verify-jwt
```
Tests: `supabase/tests/recetas_pdf.sql` (7 asserts, en `run.sh`/CI). Regresión local: **122 PASS** (9 suites).

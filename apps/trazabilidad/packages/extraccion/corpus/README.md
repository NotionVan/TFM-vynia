# Corpus de calibración de la extracción (T05 → T33)

Ground-truth de documentos de ejemplo (sintéticos), para medir
el acierto de la extracción con visión (arnés `scripts/evaluar-extraccion.mjs`).

## Estructura

- `albaranes/*.gt.json` — un fichero por albarán. Formato de ground-truth (solo
  los valores correctos, sin `confianza`; eso es salida del modelo):

  ```json
  {
    "_meta": { "documento_id": "...", "tipo_documento": "albaran",
               "verificado_por": "...", "nota": "..." },
    "cabecera": { "proveedor": "...", "fecha": "YYYY-MM-DD", "numero_documento": "..." },
    "lineas": [ { "producto_texto": "...", "cantidad": 1, "unidad": "ud|null",
                  "numero_lote": "...", "caducidad": "YYYY-MM-DD|null" } ]
  }
  ```

## Cómo medir un modelo

1. Ejecuta la Edge Function `extraer-documento` sobre la **foto** de cada documento
   del corpus (con `EXTRACCION_MODELO` fijado al modelo a medir).
2. Guarda cada respuesta como `<dir>/<documento_id>.resp.json` (vale el sobre
   completo `{extraccion,...}` o la extracción a pelo).
3. `node scripts/evaluar-extraccion.mjs <dir>` → acierto por campo, con el
   veredicto del criterio T33 (≥90% en lote+caducidad). Sale con código ≠ 0 si no
   cumple (usable en CI).

## Cómo ampliar el corpus

Añade `albaranes/<id>.gt.json` con los valores **verificados contra la foto**
(no copiados a ciegas de un modelo). Objetivo del plan: 8–12 albaranes, 2–3
tickets+etiquetas Mercadona y 3–5 hojas de jornada. Las fotos reales viven fuera
del repo (bucket `fotos` / GDrive); aquí solo el ground-truth.

## Estado (2026-07-08)

2 albaranes sintéticos (Aurora 9 líneas, Mirador 5 líneas) — **14 líneas**,
verificados foto vs extracción. Pendiente: más albaranes, y hoja de jornada +
Mercadona cuando se recopilen (bloqueo externo P6 del plan).

<!-- prompt-albaran.v1 · schema albaran.v0 · T34 -->

Tipo de documento esperado: **albarán de proveedor** (nota de entrega, siempre una sola página).

Extrae, conforme al esquema `albaran.v0`:

- Cabecera: `proveedor` (nombre del emisor tal como está impreso), `fecha` del documento, `numero_documento` (nº de albarán).
- Una entrada en `lineas` por cada línea de mercancía: `producto_texto` (denominación cruda), `cantidad`, `unidad`, `numero_lote`, `caducidad`.

Indicaciones específicas:

- `numero_lote` y `caducidad` son los campos críticos: transcríbelos carácter a carácter. Un lote manchado o parcial es `ilegible: true`, nunca una reconstrucción.
- «4 uds de 500 g» → `cantidad: 4`, `unidad: "ud"` (el formato queda en `texto_original`).
- Los precios NO se extraen como campo: quedan solo en `texto_original`.
- Portes, formas de pago, direcciones, totales, firmas → `campos_no_reconocidos`.
- Distingue «consumir preferentemente» y «caducidad»: ambos van a `caducidad` (la fecha), sin campo de tipo en esta versión.

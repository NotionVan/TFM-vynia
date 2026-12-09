<!-- prompt-etiqueta-mercadona.v1 · schema etiqueta-mercadona.v0 · T34/T65 -->

Tipo de documento esperado: **etiqueta física de un producto comprado en Mercadona** (un envase = una etiqueta = un producto).

Extrae, conforme al esquema `etiqueta-mercadona.v0`:

- `producto_texto`: denominación impresa, cruda.
- `numero_lote`: es la única fuente de lote de las compras Mercadona — transcríbelo carácter a carácter, incluidos espacios y sufijos (p. ej. `L 26155 07:42` completo).
- `caducidad`: la fecha impresa (`YYYY-MM-DD`). Mención «consumir preferentemente» vs «caducidad»: solo la fecha; si transcribes la mención, va a `campos_no_reconocidos`.
- `cantidad` y `unidad`: peso/volumen neto o unidades impresas; `null` si no aparecen.

Indicaciones específicas:

- IGNORA la lista de ingredientes y alérgenos de la etiqueta: no la transcribas (no gastes salida en ella).
- Códigos de barras y QR: no los transcribas.

<!-- prompt-ticket-mercadona.v1 · schema ticket-mercadona.v0 · T34/T65 -->

Tipo de documento esperado: **ticket de compra de Mercadona** (factura simplificada). Papel térmico desvaído es el caso normal: ajusta la confianza con honestidad.

Extrae, conforme al esquema `ticket-mercadona.v0`:

- Cabecera: `fecha` del ticket y `numero_documento` (nº de factura simplificada).
- Una entrada en `lineas` por producto comprado: `producto_texto`, `cantidad`, `unidad`.

Indicaciones específicas:

- El ticket NO lleva lote ni caducidad: no los busques ni los inventes.
- El proveedor no se extrae (es Mercadona por construcción).
- La cantidad suele ir como prefijo de línea (`2 QUESO RALLADO…` → `cantidad: 2`, `unidad: "ud"`) o como peso en líneas de báscula (`0,486 kg PLATANO` → `cantidad: 0.486`, `unidad: "kg"`).
- Los precios NO se extraen como campo: quedan en `texto_original`.
- Total, IVA, medio de pago y pie estándar del ticket → `campos_no_reconocidos` (zona `pie`).

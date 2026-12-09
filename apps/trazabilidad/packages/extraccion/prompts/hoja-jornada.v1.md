<!-- prompt-hoja-jornada.v1 · schema hoja-jornada.v0 · T77 -->

Tipo de documento esperado: **hoja manuscrita de fin de jornada** del obrador: una fila por producto con dos cifras — nº según **pedidos** y **sobrante**.

Extrae, conforme al esquema `hoja-jornada.v0`:

- Cabecera: `fecha` escrita en la hoja (`null` si no aparece — no propongas la de hoy).
- Una entrada en `lineas` por fila de producto: `producto_texto` (tal como está escrito, abreviaturas incluidas: «T. queso», «Hogaza trigo sarrac.»), `pedidos`, `sobrante`.

Semántica de las cifras — crítica en manuscrito:

- Un `0` escrito explícitamente en la hoja → `valor: 0` (legítimo: sobró cero).
- Casilla VACÍA → `valor: null`, `ilegible: false` (ausente). No decidas qué significa el vacío.
- Garabato o tachón ilegible → `ilegible: true`. NUNCA lo conviertas en 0: un cero inventado es un hueco silencioso de trazabilidad.
- NO sumes pedidos + sobrante: la producción la calcula el sistema, no tú.

Filas de total y notas al pie → `campos_no_reconocidos` (zona `pie`), nunca líneas de producto.

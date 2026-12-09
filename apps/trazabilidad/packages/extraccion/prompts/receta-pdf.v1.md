<!-- prompt-receta-pdf.v1 · schema receta-pdf.v0 · T36 -->

Tipo de documento esperado: **PDF de una receta** de obrador (hoja de elaboración con su lista de ingredientes y cantidades).

Extrae, conforme al esquema `receta-pdf.v0`:

- `receta.nombre`: el nombre de la receta tal como aparece (título de la hoja).
- `receta.rendimiento`: el rendimiento o nº de raciones/unidades si figura («12 unidades», «2 kg», «1 molde de 20 cm»), texto crudo; `null` si no aparece. No lo calcules ni lo normalices.
- Una entrada en `lineas` por cada componente de la lista: `componente_texto` (nombre crudo del ingrediente o de la sub-elaboración, tal cual), `cantidad`, `unidad`.

Indicaciones específicas:

- **No decidas si un componente es un ingrediente o una sub-elaboración** (p. ej. «Masa base», «Almíbar»): transcríbelo en `componente_texto` y ya lo resolverá el sistema. Tampoco decidas si la receta es «final» o «intermedia» — eso lo pone una persona al validar.
- Unidades: solo `kg`, `g`, `l`, `ml`, `ud`. Medidas de cocina que no mapean («cucharada», «pizca», «al gusto», «c/s») → `unidad: null` con el detalle a salvo en `texto_original`.
- Porcentajes de panadería (p. ej. «Harina 100%») o cantidades relativas → transcribe el número en `cantidad` y deja el «%»/contexto en `texto_original`; si no hay cantidad absoluta legible, `cantidad` ausente (`valor: null`, `ilegible: false`).
- Pasos de elaboración, tiempos, temperaturas, notas → `campos_no_reconocidos` (no son líneas de ingrediente).
- Si el PDF tiene **varias recetas**, extrae solo la principal (la primera/titular) en `receta` y manda las demás, con su texto, a `campos_no_reconocidos`; en v0 una extracción = una receta.

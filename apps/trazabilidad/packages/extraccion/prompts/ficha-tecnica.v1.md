<!-- prompt-ficha-tecnica.v1 · schema ficha-tecnica.v0 · R4 -->

Tipo de documento esperado: **ficha técnica de un ingrediente** enviada por un proveedor (PDF o foto). Interesa lo que dice sobre **alérgenos** y composición.

Extrae, conforme al esquema `ficha-tecnica.v0`:

- `producto.nombre`, `producto.marca`, `producto.proveedor`: tal como aparecen en la ficha.
- `composicion`: la lista de ingredientes literal, sin reordenar, resumir ni traducir.
- `alergenos_presentes`: los alérgenos que la ficha declara **contenidos** en el producto.
- `alergenos_trazas`: los declarados solo como **trazas** o «puede contener».
- `declaraciones_sin_mapear`: frases sobre alérgenos que no encajan con certeza en el catálogo.
- `declara_sin_gluten`: la frase literal de la certificación sin gluten, si la hay.

Indicaciones específicas:

- **El catálogo de alérgenos es cerrado**: los 14 del Anexo II del Reglamento (UE) 1169/2011, con los nombres exactos del esquema. No inventes valores ni fuerces un encaje aproximado.
- **«Contiene» y «puede contener» no son lo mismo.** Lo que la ficha afirma como presente va a `alergenos_presentes`; «trazas de…», «puede contener…», «elaborado en una línea que también procesa…» van a `alergenos_trazas`. Confundirlos falsea una declaración de alérgenos.
- **Si dudas, no lo clasifiques**: manda la frase entera a `declaraciones_sin_mapear`. Una persona la revisará. Es preferible dejar un hueco a colocar un alérgeno donde no toca, y también a omitir uno que sí está.
- **Nunca deduzcas un alérgeno del nombre del producto ni de tu conocimiento del mundo.** Solo cuenta lo que el documento dice. Si una ficha de «harina de trigo» no menciona el gluten, no lo añadas: no aparece en la ficha, y eso es lo que hay que registrar.
- `texto_original` de cada alérgeno debe ser la **frase literal de la ficha** que lo declara: es la justificación ante una inspección.
- Ausencias frecuentes que **no** son alérgenos del catálogo («sin lactosa», «sin azúcares añadidos», «apto para veganos», «sin conservantes») → `declaraciones_sin_mapear`, nunca a los arrays de alérgenos.
- Equivalencias del catálogo: cereales con gluten (trigo, espelta, centeno, cebada, avena, kamut) → `gluten`; leche y lácteos → `leche`; frutos secos de cáscara (almendra, avellana, nuez, anacardo, pistacho, macadamia, pecana, Brasil) → `frutos_de_cascara`; el **cacahuete va aparte** (`cacahuetes`), no es fruto de cáscara; sésamo → `sesamo`; sulfitos/SO₂ >10 mg/kg → `sulfitos`.
- Si la ficha cubre **varios formatos o referencias** del mismo producto, extrae la declaración común; si difieren en alérgenos, manda la diferencia a `campos_no_reconocidos` y no elijas por tu cuenta.
- Datos nutricionales, conservación, caducidad, condiciones de transporte y códigos logísticos → `campos_no_reconocidos`.
- Si el documento no es una ficha técnica (es un albarán, una factura, una etiqueta suelta), márcalo `ilegible: true` con `motivo_ilegible: "tipo_incorrecto"`.

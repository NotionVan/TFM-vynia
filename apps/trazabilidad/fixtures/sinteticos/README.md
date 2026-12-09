# Corpus sintético de documentos — Trazabilidad (obrador de demo)

Corpus de documentos HTML sintéticos con su *ground truth* (`.gt.json`) para calibrar los prompts de extracción con visión (**T33**). Cada HTML simula un documento real del obrador (albarán de proveedor, ticket y etiquetas de Mercadona, hoja manuscrita de fin de jornada) y su `.gt.json` contiene la extracción de referencia conforme a los schemas de `docs/esquema-extraccion.md`.

## ⚠️ Carácter TEMPORAL (deuda técnica T05)

Este corpus **sustituye temporalmente al corpus de documentos reales** (T05, aplazado como deuda técnica). Sirve para desarrollar y calibrar los prompts hasta que lleguen fotos reales del obrador. **Los documentos reales lo sustituirán como requisito de cierre de E3.** No borrar este corpus hasta entonces; después, queda archivado o se elimina.

## Regla de oro del ground truth

Cada `.gt.json` representa la **extracción perfecta** del documento (confianza `1.0` en todos los campos, `ilegible: false`), **salvo en los documentos difíciles**, donde el ground truth refleja lo que un extractor honesto debería devolver: campos marcados `ilegible: true` con `valor: null` — nunca valores inventados (D2/D3 del esquema).

## Inventario

| Carpeta | Documento | HTML | GT | Schema |
|---|---|---|---|---|
| `albaranes/` | `albaran-01` … `albaran-08` | 8 | 8 | `albaran.v0` |
| `mercadona/` | `ticket-01`, `ticket-02` | 2 | 2 | `ticket-mercadona.v0` |
| `mercadona/` | `etiqueta-01a` … `etiqueta-01f` | 6 | 6 | `etiqueta-mercadona.v0` |
| `mercadona/` | `etiqueta-02a` … `etiqueta-02c` | 3 | 3 | `etiqueta-mercadona.v0` |
| `mercadona/` | `fusion-01`, `fusion-02` | — | 2 | `fusion-mercadona.v0` |
| `hojas-jornada/` | `hoja-01` … `hoja-03` | 3 | 3 | `hoja-jornada.v0` |
| **Total** | | **22** | **24** | |

Las **fusiones no tienen HTML**: `fusion-mercadona.v0` es el estado de fusión ticket+etiquetas que calcula el servidor de forma determinista (§10 y D5 del esquema), no una salida del modelo de visión. El validador las marca con AVISO «sin html emparejado» — es esperado.

Los sufijos de las etiquetas indican la compra a la que pertenecen: `etiqueta-01a…f` acompañan a `ticket-01` (y `fusion-01`); `etiqueta-02a…c`, a `ticket-02` (y `fusion-02`).

## Cómo ejecutar la validación

```bash
node scripts/validar-fixtures.mjs
```

(desde la raíz del repo). El script carga los schemas de `docs/esquema-extraccion.md`/`schemas/`, valida cada `.gt.json` contra su schema y comprueba el emparejamiento HTML↔GT. Resultado esperado: **24 OK · 0 fallos · 2 avisos** (los avisos de las fusiones descritos arriba).

## Limitaciones honestas

**Un HTML no es una foto real.** Este corpus no tiene:

- **Desenfoque** ni fotos movidas o mal encuadradas.
- **Arrugas, dobleces, manchas reales** ni papel térmico degradado.
- **Luz de obrador**: sombras, reflejos, contraluz, balance de blancos malo.
- **Perspectiva**: todo está plano y frontal; nada de fotos en ángulo.
- **Caligrafía real**: las hojas manuscritas usan fuentes cursivas del sistema, no la letra de Lucía.

Consecuencia: **la precisión medida contra este corpus es un techo, no una estimación** del rendimiento real. Un extractor que acierte aquí el 100% puede fallar mucho más con fotos reales. Los umbrales de confianza (D6) se calibran de verdad solo con el corpus real de T05. Los documentos «difíciles» simulan ilegibilidad de forma explícita (texto tapado, borrado o cortado en el HTML) para probar la honestidad del extractor (flag `ilegible`), no su robustez óptica.

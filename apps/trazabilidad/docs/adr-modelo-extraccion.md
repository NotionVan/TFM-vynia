# ADR — Elección y medición del modelo de visión (T33)

> **Estado:** vigente (2026-07-08). Decisión revisable cuando crezca el corpus.
> **Relacionado:** `docs/esquema-extraccion.md` (T06), `docs/contrato-edge-extraccion.md` (T34),
> `packages/extraccion/corpus/` (corpus), `scripts/evaluar-extraccion.mjs` (arnés).

## Contexto

La extracción de albaranes/tickets/etiquetas/hojas por visión LLM (T34) necesita
un modelo. El criterio de aceptación del plan (T33) es **≥90 % de acierto en los
dos campos críticos — `numero_lote` y `caducidad` —** sobre documentos reales; se
escala de modelo solo si no se llega (REC-3 del plan: un modelo, medido contra el
corpus, no un benchmark especulativo de tres).

## Decisión

- **Modelo por defecto: `claude-opus-4-8`** (variable `EXTRACCION_MODELO`, cambiable
  sin redeploy). Es el que desarrolla el prompt y el que está en producción hoy.
- **Candidato de ahorro: `claude-sonnet-5`** (≈⅓ del coste). Se promociona a
  producción **solo si mide ≥90 %** en lote/caducidad contra el corpus. Hasta esa
  medición, no se cambia: a este volumen (~40 documentos/mes) el ahorro es de
  céntimos y no justifica arriesgar precisión sin datos.
- **Descartado: `claude-haiku-4-5`** — no tiene visión de alta resolución, y los
  nº de lote pequeños / manuscritos la necesitan.
- **Salida:** JSON validado con **Ajv 2020** (no structured-output grammar), porque
  los schemas usan condicionales `if/then` (candado de ilegibilidad D3). Un único
  reintento con el error como feedback (T06 §3.6) — probado en producción: el
  albarán Mirador validó al 2º intento tras auto-corrección.

## Medición actual (baseline)

Primeros 2 albaranes de ejemplo, extraídos con `claude-opus-4-8` y
**verificados a mano foto vs extracción**:

| Documento | Formato | Líneas | Lote+caducidad correctos |
|---|---|---|---|
| Ingredientes Aurora `70010001` | multicolumna denso | 9 | 18/18 |
| Distribuciones Mirador `WS/OUT/10001` | tabla simple | 5 | 10/10 |
| **Total** | | **14** | **28/28 = 100 %** |

Detalles de comportamiento correcto observados: unidad "CAR" → `null` (no inventada);
`FCP 11/2026` (mes/año) → `2026-11-30` (convención fin de mes); auto-corrección del
reintento en el Mirador.

> **Honestidad metodológica:** el ground-truth se derivó de la salida de opus **ya
> verificada contra la foto**, así que el 100 % de opus es en parte por construcción.
> El valor del corpus no es "puntuar a opus", sino ser la **referencia humana** contra
> la que se miden (a) `claude-sonnet-5`, (b) futuros cambios de prompt/schema, y (c)
> regresiones. La señal real del baseline es que **en 2 formatos muy distintos no hubo
> ni un error de lote o caducidad que corregir**.

## Cómo re-medir

```bash
# fijar el modelo a evaluar y extraer cada foto del corpus →  <dir>/<id>.resp.json
node scripts/evaluar-extraccion.mjs <dir>     # veredicto ≥90 % (exit≠0 si no cumple)
```

## Pendiente para cerrar T33 en firme

- Ampliar el corpus (objetivo: 8–12 albaranes + Mercadona + hojas de jornada) —
  bloqueo externo P6 (recopilación de Javi/Elena).
- Medir `claude-sonnet-5` contra el corpus ampliado y, si cumple, cambiar
  `EXTRACCION_MODELO=claude-sonnet-5` (deja `opus-4-8` como fallback de desarrollo).

## Actualización 23-sep-2026 — latencia medida (banco `scripts/medir-extraccion.ts`)

Primer criterio de **latencia** en este ADR, medido y no estimado. Corpus: 8 albaranes + 3 hojas de
`fixtures/demo` renderizados a JPEG 2000 px, 2 repeticiones (el acierto con HTML renderizado es un techo).

| config | p50 s | válida al 1.er intento | lote | caducidad | $/foto |
|---|---|---|---|---|---|
| opus-4-8, prompt anterior | 22,0 | 8/20 | 50/52 | 52/52 | 0,099 |
| **opus-4-8 + `$defs` de comunes (vigente)** | **12,8** | **21/21** | 50/52 | 52/52 | 0,066 |
| sonnet-5 sin thinking + `$defs` | 11,4 | 20/20 | 49/52 | 51/52 | 0,030 |

- El 60 % de las lecturas con el prompt anterior repetía la llamada entera por no validar: las
  `$defs` referenciadas por el esquema no viajaban en el prompt. Arreglado en `_shared/prompt-extraccion.ts`.
- **sonnet-5 sigue descartado**: 1,4 s más rápido y falla un lote y una caducidad que opus acierta.
- **Modo rápido** (`speed: "fast"`, `EXTRACCION_RAPIDA=1`): la organización tiene cupo 0 (429). Hay
  que solicitar acceso; el código cae solo al modo normal.
- Informe completo de la evaluación: no incluido en este repositorio.

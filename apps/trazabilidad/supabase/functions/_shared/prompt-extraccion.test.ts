// deno test supabase/functions/_shared/prompt-extraccion.test.ts
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1'
import { componerPrompt } from './prompt-extraccion.ts'
import { PROMPTS, SCHEMAS } from './extraccion.gen.ts'

// Los cuatro (nombreSchema, tipoPrompt) que usan las Edge Functions reales:
// extraer-documento (albaran, hoja_jornada) y extraer-ficha/extraer-receta
// (ficha_tecnica, receta_pdf) — mismo mecanismo para los cuatro.
const CASOS: Array<[string, string]> = [
  ['albaran.v0', 'albaran'],
  ['hoja-jornada.v0', 'hoja_jornada'],
  ['ficha-tecnica.v0', 'ficha_tecnica'],
  ['receta-pdf.v0', 'receta_pdf'],
]

function promptManualSinDefs(nombreSchema: string, tipoPrompt: string): string {
  const schema = SCHEMAS[nombreSchema]
  return (
    PROMPTS._comun + '\n---\n\n' + PROMPTS[tipoPrompt] +
    '\n---\n\nEsquema JSON (draft 2020-12) al que debe ajustarse EXACTAMENTE tu salida:\n\n' +
    JSON.stringify(schema)
  )
}

for (const [nombreSchema, tipoPrompt] of CASOS) {
  Deno.test(`componerPrompt(${nombreSchema}, ${tipoPrompt}, conComunes=false) reproduce el prompt histórico exacto`, () => {
    assertEquals(componerPrompt(nombreSchema, tipoPrompt, false), promptManualSinDefs(nombreSchema, tipoPrompt))
  })

  Deno.test(`componerPrompt(${nombreSchema}, ${tipoPrompt}) por defecto = histórico + bloque de $defs`, () => {
    const conDefs = componerPrompt(nombreSchema, tipoPrompt)
    const sinDefs = componerPrompt(nombreSchema, tipoPrompt, false)
    assert(conDefs.startsWith(sinDefs), 'el prompt con $defs debe empezar exactamente igual que el histórico')
    assertEquals(
      conDefs,
      sinDefs +
        '\n\nDefiniciones referenciadas como `comunes.v0.json#/$defs/...` (mismo draft):\n\n' +
        JSON.stringify(SCHEMAS['comunes.v0']),
    )
    assertStringIncludes(conDefs, '"campo_texto"')
  })
}

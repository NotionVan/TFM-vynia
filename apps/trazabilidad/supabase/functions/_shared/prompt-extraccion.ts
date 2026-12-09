// Composición del prompt de extracción con visión, compartida por la Edge
// Function `extraer-documento` y el banco de medida `scripts/medir-extraccion.ts`
// (así lo que se mide es exactamente lo que corre en producción).
import { PROMPTS, SCHEMAS } from './extraccion.gen.ts'

/**
 * Prompt = bloque común + prompt del tipo + esquema JSON.
 *
 * `conComunes`: añade también las `$defs` de `comunes.v0.json`. Los esquemas por
 * tipo referencian `comunes.v0.json#/$defs/campo_texto` etc.; sin esas
 * definiciones el modelo tiene que deducir la forma `{valor, confianza,
 * ilegible}` de las reglas, y una desviación cuesta un reintento completo
 * (imagen incluida). Con `false` reproduce el prompt histórico (medición).
 */
export function componerPrompt(nombreSchema: string, tipoPrompt: string, conComunes = true): string {
  const schema = SCHEMAS[nombreSchema]
  let texto =
    PROMPTS._comun + '\n---\n\n' + PROMPTS[tipoPrompt] +
    '\n---\n\nEsquema JSON (draft 2020-12) al que debe ajustarse EXACTAMENTE tu salida:\n\n' +
    JSON.stringify(schema)
  if (conComunes) {
    texto +=
      '\n\nDefiniciones referenciadas como `comunes.v0.json#/$defs/...` (mismo draft):\n\n' +
      JSON.stringify(SCHEMAS['comunes.v0'])
  }
  return texto
}

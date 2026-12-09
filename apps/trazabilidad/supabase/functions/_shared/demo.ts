// ============================================================
// Modo demo de las Edge Functions de extracción con IA.
//
// En la demo pública NO hay clave de Anthropic (la demo no gasta nada y nadie puede quemar
// cupo ajeno subiendo fotos). Las tres funciones que llaman al modelo —extraer-documento,
// extraer-receta y extraer-ficha— responden con un aviso claro EN VEZ de intentar llamar y
// fallar con un 500: antes de crear ningún borrador y sin tocar Storage ni la base.
//
// Se activa si DEMO_MODE=true o si no hay ANTHROPIC_API_KEY (variable ausente o vacía). Con
// clave y sin DEMO_MODE, nada cambia: es el comportamiento de producción.
//
// Las funciones que NO usan IA (informe-dia, alta-rapida, avisar-correccion, sync-pedidos)
// no pasan por aquí.
// ============================================================

export const MENSAJE_DEMO =
  'En la demo la extracción con IA está desactivada. Los borradores de ejemplo ya vienen cargados: ábrelos en Recepciones y Cierres para revisarlos y confirmarlos a mano.'

type LeerEnv = (clave: string) => string | undefined

const leerEnvDeno: LeerEnv = (clave) => (globalThis as { Deno?: { env: { get(k: string): string | undefined } } }).Deno?.env.get(clave)

export function modoDemo(leer: LeerEnv = leerEnvDeno): boolean {
  if ((leer('DEMO_MODE') ?? '').trim().toLowerCase() === 'true') return true
  return (leer('ANTHROPIC_API_KEY') ?? '').trim() === ''
}

/**
 * Respuesta de «extracción desactivada». El código y el estado dependen de cómo lo lee cada
 * pantalla de la web:
 *   · extraer-documento (foto) → la web traduce el código del error: 503 + `demo_sin_ia: …`.
 *   · extraer-receta / extraer-ficha → la web lee `{ ok: false, error }` en un 200 y enseña
 *     ese texto tal cual.
 */
export function respuestaDemo(forma: 'codigo' | 'ok_false'): Response {
  const cuerpo = { ok: false, demo: true, error: forma === 'codigo' ? `demo_sin_ia: ${MENSAJE_DEMO}` : MENSAJE_DEMO }
  return new Response(JSON.stringify(cuerpo), {
    status: forma === 'codigo' ? 503 : 200,
    headers: { 'content-type': 'application/json' },
  })
}

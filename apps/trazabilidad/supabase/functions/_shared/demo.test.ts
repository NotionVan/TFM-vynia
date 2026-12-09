// deno test supabase/functions/_shared/demo.test.ts
import { assert, assertEquals } from 'jsr:@std/assert@1'
import { MENSAJE_DEMO, modoDemo, respuestaDemo } from './demo.ts'

const env = (vars: Record<string, string>) => (k: string) => vars[k]

Deno.test('con clave de Anthropic y sin DEMO_MODE NO es demo (producción intacta)', () => {
  assertEquals(modoDemo(env({ ANTHROPIC_API_KEY: 'sk-ant-xxx' })), false)
  assertEquals(modoDemo(env({ ANTHROPIC_API_KEY: 'sk-ant-xxx', DEMO_MODE: 'false' })), false)
})

Deno.test('sin clave (ausente, vacía o solo espacios) es demo', () => {
  assertEquals(modoDemo(env({})), true)
  assertEquals(modoDemo(env({ ANTHROPIC_API_KEY: '' })), true)
  assertEquals(modoDemo(env({ ANTHROPIC_API_KEY: '   ' })), true)
})

Deno.test('DEMO_MODE=true fuerza la demo aunque haya clave (sin distinguir mayúsculas)', () => {
  assertEquals(modoDemo(env({ ANTHROPIC_API_KEY: 'sk-ant-xxx', DEMO_MODE: 'true' })), true)
  assertEquals(modoDemo(env({ ANTHROPIC_API_KEY: 'sk-ant-xxx', DEMO_MODE: ' TRUE ' })), true)
})

Deno.test('extraer-documento: 503 con código demo_sin_ia (la web traduce el código)', async () => {
  const r = respuestaDemo('codigo')
  assertEquals(r.status, 503)
  const c = await r.json()
  assertEquals(c.demo, true)
  assert(c.error.startsWith('demo_sin_ia: '))
  assert(c.error.includes('extracción con IA está desactivada'))
})

Deno.test('extraer-receta / extraer-ficha: 200 con ok:false y el mensaje legible (la web enseña d.error)', async () => {
  const r = respuestaDemo('ok_false')
  assertEquals(r.status, 200)
  const c = await r.json()
  assertEquals(c.ok, false)
  assertEquals(c.error, MENSAJE_DEMO)
})

Deno.test('extraer-documento: la comprobación del modo demo va antes de la de credenciales (demo sin cabeceras → aviso, no 401)', async () => {
  const src = await Deno.readTextFile(new URL('../extraer-documento/index.ts', import.meta.url))
  const demo = src.indexOf('if (modoDemo()) return respuestaDemo(')
  const auth = src.indexOf("req.headers.get('Authorization')")
  assert(demo > 0, 'falta la comprobación del modo demo')
  assert(auth > 0, 'falta la lectura de Authorization')
  assert(demo < auth, 'modoDemo debe comprobarse antes de leer Authorization / x-trz-api-key')
  assert(src.indexOf("req.headers.get('x-trz-api-key')") > demo)
})

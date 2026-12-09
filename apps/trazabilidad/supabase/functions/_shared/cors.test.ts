// deno test supabase/functions/_shared/cors.test.ts
import { assert, assertEquals } from 'jsr:@std/assert@1'
import { conCors } from './cors.ts'

const inner = (req: Request) =>
  req.method === 'POST'
    ? new Response(JSON.stringify({ ok: true }), { status: 201, headers: { 'content-type': 'application/json' } })
    : new Response(JSON.stringify({ error: 'metodo_invalido: usa POST' }), { status: 405 })

Deno.test('el preflight OPTIONS se contesta 204 con las cabeceras y NO llega al handler', async () => {
  let llamado = false
  const h = conCors(() => { llamado = true; return new Response('x') })
  const r = await h(new Request('https://x/f', { method: 'OPTIONS' }))
  assertEquals(r.status, 204)
  assertEquals(llamado, false)
  assertEquals(r.headers.get('access-control-allow-origin'), '*')
  const permitidas = r.headers.get('access-control-allow-headers') ?? ''
  for (const c of ['authorization', 'apikey', 'content-type', 'x-client-info', 'x-trz-api-key']) assert(permitidas.includes(c), c)
  assert((r.headers.get('access-control-allow-methods') ?? '').includes('POST'))
})

Deno.test('una respuesta normal conserva estado, cuerpo y content-type y gana las cabeceras CORS', async () => {
  const r = await conCors(inner)(new Request('https://x/f', { method: 'POST' }))
  assertEquals(r.status, 201)
  assertEquals(r.headers.get('content-type'), 'application/json')
  assertEquals(r.headers.get('access-control-allow-origin'), '*')
  assertEquals(await r.json(), { ok: true })
})

Deno.test('un error del handler (405/4xx/5xx) también lleva CORS: si no, el navegador oculta el motivo', async () => {
  const r = await conCors(inner)(new Request('https://x/f', { method: 'GET' }))
  assertEquals(r.status, 405)
  assertEquals(r.headers.get('access-control-allow-origin'), '*')
  assertEquals((await r.json()).error, 'metodo_invalido: usa POST')
})

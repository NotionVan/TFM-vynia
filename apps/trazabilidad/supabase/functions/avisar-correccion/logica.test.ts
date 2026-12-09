// deno test supabase/functions/avisar-correccion/logica.test.ts
//
// Lo que la revisión de Rosi echó en falta: hasta aquí el CI solo le hacía
// `deno check` a esta función, o sea comprobaba que los tipos cuadran. Esto
// prueba las DECISIONES: qué para el barrido y qué no, qué cuenta como enviado,
// y que el canal mal configurado no se detecta por casualidad.
//
// Cada test de abajo se comprobó contra su ausencia (quitando el arreglo que
// vigila) antes de darlo por bueno; el resultado está en el comentario del PR.
import { assert, assertEquals, assertFalse } from 'jsr:@std/assert@1'
import { type Aviso, barrerCola, claveFallidos, type DepsBarrido, type Entrega, esFalloDelCanal, FINGERPRINT_FALLIDOS, leerCola, MIN_LONGITUD_SECRETO, repartoPresupuesto, secretoValido, tenantsPendientes, unaVezPorInstancia, urlPanelValida } from './logica.ts'

const aviso = (id: string): Aviso => ({ id, titulo: `t-${id}`, lineas: [`linea ${id}`], intentos: 0 })

/** Deps de mentira que registran lo que les pasó. Nada de red. */
function espia(
  entregas: Record<string, Entrega>,
  opciones: {
    marcadoFalso?: string[]
    errorAlMarcar?: string[]
    /** ms que «tarda» cada entrega, para probar el presupuesto sin esperar. */
    tardaMs?: number
  } = {},
) {
  const enviadosA: string[] = []
  const marcados: { id: string; ok: boolean }[] = []
  const sentry: string[] = []
  const logs: Record<string, unknown>[] = []
  // Reloj de mentira: avanza `tardaMs` por entrega. Nada de temporizadores de
  // verdad — un test del presupuesto que espere 100 s no se ejecuta nunca.
  let reloj = 0
  const deps: DepsBarrido = {
    ahora: () => reloj,
    entregar: (a) => {
      enviadosA.push(a.id)
      reloj += opciones.tardaMs ?? 0
      return Promise.resolve(entregas[a.id] ?? { detalle: null, canalCaido: false })
    },
    marcar: (a, ok) => {
      marcados.push({ id: a.id, ok })
      if (opciones.errorAlMarcar?.includes(a.id)) {
        return Promise.resolve({ marcado: null, error: 'la RPC no responde' })
      }
      return Promise.resolve({ marcado: !opciones.marcadoFalso?.includes(a.id), error: null })
    },
    avisarSentry: (m) => { sentry.push(m); return Promise.resolve() },
    log: (l) => { logs.push(l) },
  }
  return { deps, enviadosA, marcados, sentry, logs }
}

// ---------- urlPanelValida: el token no sale en claro ----------
Deno.test('urlPanelValida: solo https', () => {
  assert(urlPanelValida('https://panel.example/api/telegram/aviso'))
  assertFalse(urlPanelValida('http://panel.example/api/telegram/aviso'))
  assertFalse(urlPanelValida(undefined))
  assertFalse(urlPanelValida(''))
  assertFalse(urlPanelValida('no-es-una-url'))
  // Una errata que deja el esquema fuera tampoco pasa.
  assertFalse(urlPanelValida('panel.example/api/telegram/aviso'))
})

// ---------- leerCola: el contrato nuevo y el viejo ----------
Deno.test('leerCola: objeto con avisos, insistentes y en vuelo', () => {
  const c = leerCola({ avisos: [aviso('a')], insistentes: 3, en_vuelo: 2, avisar_desde_intentos: 5 })
  assertEquals(c.avisos.length, 1)
  assertEquals(c.insistentes, 3)
  assertEquals(c.en_vuelo, 2)
  assertEquals(c.avisar_desde_intentos, 5)
  assertFalse(c.forma_rara)
})

Deno.test('leerCola: tolera un array pelado sin marcarlo como forma rara', () => {
  const c = leerCola([aviso('a'), aviso('b')])
  assertEquals(c.avisos.length, 2)
  assertFalse(c.forma_rara)
})

// Lo que la revisión señaló: tragarse una forma desconocida como «cola vacía»
// en silencio haría que cada barrido dijera «nada pendiente» para siempre, con
// la cola llenándose y las filas ya reservadas. Así que la señala.
Deno.test('leerCola: una forma que no se reconoce se trata como vacía PERO lo dice', () => {
  for (const crudo of [null, {}, { avisos: 'no-es-un-array' }, { otra_clave: 1 }, 42, 'texto']) {
    const c = leerCola(crudo)
    assertEquals(c.avisos.length, 0, `${JSON.stringify(crudo)} debería dar cola vacía`)
    assert(c.forma_rara, `${JSON.stringify(crudo)} debería marcarse como forma rara`)
  }
})

// ---------- esFalloDelCanal: qué para el barrido y qué no ----------
Deno.test('esFalloDelCanal: 5xx y los 4xx que son del CANAL, no del aviso', () => {
  // 5xx: el panel o Telegram caídos.
  for (const s of [500, 502, 503, 504]) assert(esFalloDelCanal(s), `${s} es del canal`)
  // El hallazgo de la revisión: un token rotado o mal contesta 401/403, y eso
  // es sistémico — si no para el barrido, los 20 avisos de la tanda se comen un
  // intento en una sola pasada.
  for (const s of [401, 403, 407, 429]) assert(esFalloDelCanal(s), `${s} es del canal`)
  // Y lo que sí es de ESTE aviso: un cuerpo que el panel rechaza.
  for (const s of [400, 404, 409, 413, 422]) assertFalse(esFalloDelCanal(s), `${s} es del aviso`)
})

// ---------- barrerCola: lo que para y lo que no ----------
Deno.test('barrido feliz: los tres salen y los tres se marcan', async () => {
  const { deps, enviadosA, marcados } = espia({})
  const r = await barrerCola([aviso('a'), aviso('b'), aviso('c')], deps)
  assertEquals(r.enviados, 3)
  assertEquals(r.fallidos.length, 0)
  assertFalse(r.canalCaido)
  assertEquals(enviadosA, ['a', 'b', 'c'])
  assertEquals(marcados.map((m) => m.ok), [true, true, true])
})

Deno.test('canal caído: los que no se intentaron SALEN en sinIntentar (no se dan por ok)', async () => {
  // ⚠ Este test lo pidió la revisión y tenía razón: `sinIntentar` existe para que
  // «entregué 1 de 10» no se responda como `ok`, pero NINGÚN test lo comprobaba en
  // el camino de canal caído, que es el común —un 401 o un 5xx del panel aborta el
  // barrido con los demás sin tocar—. Comprobado mutando
  // `sinIntentar: cortadoPorTiempo ? … : 0`: la suite entera seguía en verde.
  const { deps } = espia({ b: { detalle: 'HTTP 503', canalCaido: true } })
  const r = await barrerCola([aviso('a'), aviso('b'), aviso('c'), aviso('d')], deps)
  assert(r.canalCaido)
  assertEquals(r.enviados, 1, 'solo el primero llegó a salir')
  assertEquals(r.sinIntentar, 2, 'c y d no se intentaron, y tiene que constar')
  assertFalse(r.cortadoPorTiempo, 'no fue el tiempo: fue el canal')
})

Deno.test('un 5xx PARA el barrido: el de después no se intenta', async () => {
  const { deps, enviadosA, marcados } = espia({
    b: { detalle: 'HTTP 502: Telegram no acepto', canalCaido: true },
  })
  const r = await barrerCola([aviso('a'), aviso('b'), aviso('c')], deps)
  assertEquals(enviadosA, ['a', 'b'])          // 'c' no se intenta
  assert(r.canalCaido)
  assertEquals(r.enviados, 1)
  assertEquals(r.fallidos.length, 1)
  // El fallido SÍ deja constancia del intento antes de parar.
  assertEquals(marcados.map((m) => `${m.id}:${m.ok}`), ['a:true', 'b:false'])
})

Deno.test('un timeout tambien para (red caida, no hay nada que ganar insistiendo)', async () => {
  const { deps, enviadosA } = espia({
    a: { detalle: 'TimeoutError: señal abortada', canalCaido: true },
  })
  const r = await barrerCola([aviso('a'), aviso('b')], deps)
  assertEquals(enviadosA, ['a'])
  assert(r.canalCaido)
})

Deno.test('un 4xx NO para: es el problema de ESE aviso y los demas salen', async () => {
  const { deps, enviadosA } = espia({
    b: { detalle: 'HTTP 400: cuerpo rechazado', canalCaido: false },
  })
  const r = await barrerCola([aviso('a'), aviso('b'), aviso('c')], deps)
  assertEquals(enviadosA, ['a', 'b', 'c'])     // los tres se intentan
  assertFalse(r.canalCaido)
  assertEquals(r.enviados, 2)
  assertEquals(r.fallidos, [{ id: 'b', detalle: 'HTTP 400: cuerpo rechazado' }])
})

// ---------- duplicados ----------
Deno.test('si otra instancia se adelanto, NO se cuenta como enviado por este barrido', async () => {
  const { deps, logs, sentry } = espia({}, { marcadoFalso: ['b'] })
  const r = await barrerCola([aviso('a'), aviso('b')], deps)
  assertEquals(r.enviados, 1)                  // solo 'a' es de este barrido
  assertEquals(r.yaMarcados, 1)
  assertEquals(r.fallidos.length, 0)           // no es un error
  assertEquals(logs.filter((l) => l.event === 'aviso.ya_marcado').length, 1)
  assertEquals(sentry.length, 0)               // ni ruido en Sentry
})

Deno.test('enviado pero sin poder marcar: se avisa en Sentry, porque se va a duplicar', async () => {
  const { deps, sentry } = espia({}, { errorAlMarcar: ['a'] })
  const r = await barrerCola([aviso('a')], deps)
  assertEquals(sentry.length, 1)
  assert(sentry[0].includes('no se pudo marcar'))
  assertEquals(r.enviados, 1)                  // salió de verdad: no se miente
})

// ---------- unaVezPorInstancia ----------
Deno.test('unaVezPorInstancia: la primera vez grita, las siguientes no', () => {
  const d = unaVezPorInstancia()
  assertFalse(d.yaDicho('sin_configurar:t1'))
  d.marcarDicho('sin_configurar:t1')
  assert(d.yaDicho('sin_configurar:t1'))
  // Otro obrador es otra clave: su aviso no se pierde por el del primero.
  assertFalse(d.yaDicho('sin_configurar:t2'))
})

// ---------- El PRESUPUESTO: la reserva de la cola tiene que durar más que el barrido ----------
// Segunda revisión de Rosi: la reserva eran 2 min y el peor barrido 20 × 8 s =
// 160 s, así que otro barrido podía re-reservar un aviso que el primero tenía en
// la mano → Javi avisado dos veces de la misma corrección. El tope de avisos
// acota el caso esperable; esto GARANTIZA el techo.
Deno.test('presupuesto: el barrido PARA y dice cuántos no intentó', async () => {
  const avisos = [aviso('a'), aviso('b'), aviso('c'), aviso('d')]
  // 8 s por entrega (el timeout real del panel) y 20 s de presupuesto: caben 3
  // (el reloj se mira ANTES de entregar, así que a 24 s ya no empieza la cuarta).
  const { deps, enviadosA, logs } = espia({}, { tardaMs: 8000 })
  const r = await barrerCola(avisos, { ...deps, presupuestoMs: 20_000 })
  assertEquals(enviadosA, ['a', 'b', 'c'])
  assertEquals(r.enviados, 3)
  assertEquals(r.sinIntentar, 1)
  assert(r.cortadoPorTiempo)
  // Y no en silencio: queda en el log con el motivo y cuántos se quedaron.
  const corte = logs.find((l) => l.event === 'aviso.presupuesto_agotado')
  assert(corte, 'el corte por presupuesto tiene que dejar rastro en el log')
  assertEquals(corte?.sin_intentar, 1)
})

Deno.test('presupuesto: el reloj se mira ANTES de entregar (no se empieza lo que no cabe)', async () => {
  // Una sola entrega que tarda MÁS que todo el presupuesto: tiene que salir (el
  // presupuesto no es un timeout, eso lo hace el AbortSignal del fetch), y la
  // siguiente ya no. Lo que esto fija es que el techo del barrido es
  // «presupuesto + UNA entrega», nunca «presupuesto + las que queden».
  const { deps, enviadosA } = espia({}, { tardaMs: 30_000 })
  const r = await barrerCola([aviso('a'), aviso('b'), aviso('c')], { ...deps, presupuestoMs: 10_000 })
  assertEquals(enviadosA, ['a'])
  assertEquals(r.sinIntentar, 2)
  assert(r.cortadoPorTiempo)
})

Deno.test('sin presupuesto se comporta igual que antes (nada se corta)', async () => {
  const { deps, enviadosA } = espia({}, { tardaMs: 999_999 })
  const r = await barrerCola([aviso('a'), aviso('b')], deps)
  assertEquals(enviadosA, ['a', 'b'])
  assertEquals(r.sinIntentar, 0)
  assertFalse(r.cortadoPorTiempo)
})

Deno.test('un barrido completo no se marca como cortado', async () => {
  const { deps } = espia({}, { tardaMs: 1000 })
  const r = await barrerCola([aviso('a'), aviso('b')], { ...deps, presupuestoMs: 100_000 })
  assertEquals(r.enviados, 2)
  assertEquals(r.sinIntentar, 0)
  assertFalse(r.cortadoPorTiempo)
})

// ---------- El mensaje a Sentry no puede decir «enviado» si no se envió ----------
Deno.test('no se pudo marcar Y tampoco se había enviado: el mensaje lo dice', async () => {
  const { deps, sentry } = espia(
    { a: { detalle: 'HTTP 400', canalCaido: false } },
    { errorAlMarcar: ['a'] },
  )
  const r = await barrerCola([aviso('a')], deps)
  assertEquals(r.enviados, 0)
  assertEquals(r.fallidos.length, 1)
  assertEquals(sentry.length, 1)
  // Antes salía «aviso enviado pero no se pudo marcar… (puede duplicarse)»:
  // mentira dos veces, porque no salió y no puede duplicarse.
  assertFalse(sentry[0].includes('aviso enviado'))
  assert(sentry[0].includes('NO enviado'))
  assert(sentry[0].includes('contador de intentos no avanza'))
})

Deno.test('enviado y sin poder marcar: ese SÍ dice «enviado» y avisa del duplicado', async () => {
  const { deps, sentry } = espia({}, { errorAlMarcar: ['a'] })
  await barrerCola([aviso('a')], deps)
  assertEquals(sentry.length, 1)
  assert(sentry[0].includes('aviso enviado'))
  assert(sentry[0].includes('puede duplicarse'))
})

// ---------- El aviso de fallidos: una issue, y que un fallo nuevo sí grite ----------
Deno.test('FINGERPRINT_FALLIDOS es fijo y no lleva el número de fallidos', () => {
  // Si llevara el número (o el mensaje), cada cantidad abriría una issue nueva en
  // Sentry con su propia alerta de «new issue». Eso era el ruido.
  assertEquals(FINGERPRINT_FALLIDOS, ['avisar-correccion', 'avisos-no-entregados'])
  assertFalse(FINGERPRINT_FALLIDOS.join('|').match(/\d/) !== null)
})

Deno.test('claveFallidos: el mismo fallo repetido NO vuelve a gritar', () => {
  const a = claveFallidos('t1', true, [{ detalle: 'HTTP 401' }])
  const b = claveFallidos('t1', true, [{ detalle: 'HTTP 401' }])
  assertEquals(a, b)
  // Y da igual el ORDEN y las repeticiones: lo que importa es el conjunto de causas.
  assertEquals(
    claveFallidos('t1', false, [{ detalle: 'HTTP 400' }, { detalle: 'HTTP 404' }, { detalle: 'HTTP 400' }]),
    claveFallidos('t1', false, [{ detalle: 'HTTP 404' }, { detalle: 'HTTP 400' }]),
  )
})

Deno.test('claveFallidos: un fallo NUEVO sí grita (causa, canal o obrador distintos)', () => {
  const base = claveFallidos('t1', true, [{ detalle: 'HTTP 401' }])
  assert(base !== claveFallidos('t1', true, [{ detalle: 'HTTP 503' }]), 'otra causa = otro aviso')
  assert(base !== claveFallidos('t1', false, [{ detalle: 'HTTP 401' }]), 'canal caído o no = otro aviso')
  assert(base !== claveFallidos('t2', true, [{ detalle: 'HTTP 401' }]), 'otro obrador = otro aviso')
  // Y una causa que se SUMA a la de antes también: 401 solo ≠ 401 + 500.
  assert(base !== claveFallidos('t1', true, [{ detalle: 'HTTP 401' }, { detalle: 'HTTP 500' }]))
})

Deno.test('claveFallidos + unaVezPorInstancia: el canal roto grita una vez, el fallo nuevo otra', () => {
  const dichos = unaVezPorInstancia()
  const grita = (fallidos: { detalle: string }[], caido: boolean) => {
    const k = claveFallidos('t1', caido, fallidos)
    if (dichos.yaDicho(k)) return false
    dichos.marcarDicho(k)
    return true
  }
  assert(grita([{ detalle: 'HTTP 401' }], true), 'la primera vez grita')
  assertFalse(grita([{ detalle: 'HTTP 401' }], true), 'el mismo canal roto, no')
  assertFalse(grita([{ detalle: 'HTTP 401' }, { detalle: 'HTTP 401' }], true), 'ni con el mismo fallo duplicado')
  assert(grita([{ detalle: 'HTTP 500' }], true), 'un fallo nuevo sí')
})

// ---------- La VÍA DE SERVICIO (cron): el secreto ----------
// ⚠ Los secretos de estos tests tienen 32+ caracteres a propósito: desde la
// 3.ª revisión uno más corto se trata como NO configurado (ver el test de la
// longitud mínima más abajo), así que un `'abc123'` como esperado haría que
// estos asserts pasaran por el motivo equivocado.
const SECRETO = 'a'.repeat(31) + '1'          // 32 justos: el mínimo que vale
const SECRETO_2 = 'b'.repeat(40)              // otro válido, para los contraejemplos

Deno.test('secretoValido: solo el secreto exacto', async () => {
  assert(await secretoValido(SECRETO, SECRETO))
  assertFalse(await secretoValido(SECRETO.slice(0, 31) + '2', SECRETO), 'un carácter distinto no vale')
  assertFalse(await secretoValido(SECRETO.slice(0, 31), SECRETO), 'un prefijo no vale')
  assertFalse(await secretoValido(SECRETO + 'x', SECRETO), 'con un carácter de más tampoco')
  assertFalse(await secretoValido(SECRETO.toUpperCase(), SECRETO), 'y distingue mayúsculas')
})

Deno.test('secretoValido: sin secreto configurado NADA vale (la vía ni existe)', async () => {
  // Es lo que hace que el PR se pueda mergear sin tocar producción: mientras
  // Javi no dé de alta `AVISOS_CRON_SECRET`, la vía de servicio no se abre.
  assertFalse(await secretoValido('lo-que-sea', undefined))
  assertFalse(await secretoValido('lo-que-sea', ''))
  // Y al revés: una petición sin la cabecera no «coincide» con el secreto.
  assertFalse(await secretoValido(null, SECRETO))
  assertFalse(await secretoValido(undefined, SECRETO))
  assertFalse(await secretoValido('', SECRETO))
  // Ni el caso tonto de los dos vacíos.
  assertFalse(await secretoValido('', ''))
})

Deno.test('secretoValido: un secreto CORTO configurado NO abre la vía', async () => {
  // 3.ª revisión de Rosi (17-oct-2026). Que la comparación sea en tiempo
  // constante no sirve de nada si el secreto se puede adivinar a la primera: un
  // `AVISOS_CRON_SECRET=test` puesto en un descuido abriría a cualquiera la vía
  // que entrega avisos y marca la cola. Un secreto por debajo del mínimo se
  // trata como NO configurado, o sea exactamente como antes de darlo de alta.
  assertEquals(MIN_LONGITUD_SECRETO, 32, 'el mínimo es el del openssl rand -hex 32 del procedimiento')
  for (const corto of ['x', 'test', '1234', 'secreto', 'a'.repeat(31)]) {
    assertFalse(
      await secretoValido(corto, corto),
      `"${corto}" (${corto.length} caracteres) NO puede abrir la vía ni acertando el valor`,
    )
  }
  // Y el de 32 justos sí: el corte está donde dice, no uno más allá.
  assert(await secretoValido('a'.repeat(32), 'a'.repeat(32)), '32 caracteres es el mínimo que vale')
  // El corte se mira sobre el ESPERADO: con un secreto bueno configurado, lo
  // que llegue corto sigue fallando por no coincidir, como siempre.
  assertFalse(await secretoValido('x', SECRETO))
})

Deno.test('secretoValido: da igual el tamaño de lo que llegue', async () => {
  assertFalse(await secretoValido('x'.repeat(10_000), SECRETO))
  assertFalse(await secretoValido('x', SECRETO))
  assertFalse(await secretoValido(SECRETO_2, SECRETO), 'otro secreto válido tampoco cuela')
  assert(await secretoValido('x'.repeat(10_000), 'x'.repeat(10_000)))
})

Deno.test('secretoValido: la comparación es en tiempo constante (contrato del fuente)', async () => {
  // ⚠ Este test es un CONTRATO sobre el código, no sobre el comportamiento, y
  // está así a propósito: la propiedad que importa —que el tiempo no dependa del
  // contenido— no se puede comprobar midiendo el reloj sin que el test sea
  // flaky, y los tests de comportamiento de arriba NO cazan un `===` (lo
  // comprobé mutándolo: con `===` seguían pasando, salvo el del secreto vacío).
  // Un test que no caza el bug que dice vigilar no vigila nada, así que se fija
  // lo que sí se puede fijar: que la comparación va por hash y con XOR
  // acumulado, y que no se cuela una comparación directa de las dos cadenas.
  const src = await Deno.readTextFile(new URL('./logica.ts', import.meta.url))
  const cuerpo = src.slice(src.indexOf('export async function secretoValido'))
    .split('\n}')[0]
  assert(cuerpo.includes("crypto.subtle.digest('SHA-256'"), 'compara los SHA-256, no las cadenas')
  assert(/dif \|= a\[i\] \^ b\[i\]/.test(cuerpo), 'acumula las diferencias con XOR en vez de salir al primer byte distinto')
  assertFalse(/return recibido === esperado/.test(cuerpo), 'nunca una comparación directa de los secretos')
  assertFalse(/recibido\.length === esperado\.length/.test(cuerpo), 'ni de sus longitudes')
})

// ---------- La VÍA DE SERVICIO (cron): qué obradores barre ----------
Deno.test('tenantsPendientes: deduplica y respeta el orden de llegada', () => {
  assertEquals(
    tenantsPendientes([{ tenant_id: 'a' }, { tenant_id: 'b' }, { tenant_id: 'a' }]),
    ['a', 'b'],
  )
})

Deno.test('tenantsPendientes: tope por pasada (lo que no entra, entra en la siguiente)', () => {
  const filas = ['a', 'b', 'c', 'd', 'e', 'f'].map((t) => ({ tenant_id: t }))
  assertEquals(tenantsPendientes(filas, 2), ['a', 'b'])
  assertEquals(tenantsPendientes(filas, 5).length, 5)
})

Deno.test('tenantsPendientes: defensivo con lo que devuelva la BD', () => {
  assertEquals(tenantsPendientes(null), [])
  assertEquals(tenantsPendientes(undefined), [])
  assertEquals(tenantsPendientes([]), [])
  assertEquals(tenantsPendientes({ tenant_id: 'a' }), [], 'un objeto pelado no es una lista')
  // Filas raras: ni revienta ni cuela un tenant vacío (que barrería «todo»).
  assertEquals(
    tenantsPendientes([{ tenant_id: null }, { tenant_id: '' }, {}, { tenant_id: 42 }, { tenant_id: 'a' }]),
    ['a'],
  )
})

// ---------- El presupuesto es de la PASADA, no de cada obrador ----------
Deno.test('repartoPresupuesto: cada obrador recibe lo que queda, no el total', () => {
  // Primer obrador: el presupuesto entero.
  assertEquals(repartoPresupuesto(0, 100_000, 8_000), { queda: 100_000, entra: true })
  // Tras 80 s, al siguiente le quedan 20.
  assertEquals(repartoPresupuesto(80_000, 100_000, 8_000), { queda: 20_000, entra: true })
})

Deno.test('repartoPresupuesto: si no da ni para un envío, NO se entra', () => {
  // Esto es lo que evita reservar avisos de un obrador para no entregarlos: el
  // barrido empieza reservando, así que entrar sin tiempo los deja bloqueados.
  assertFalse(repartoPresupuesto(95_000, 100_000, 8_000).entra, 'quedan 5 s, no cabe un envío de 8')
  assertFalse(repartoPresupuesto(100_000, 100_000, 8_000).entra, 'agotado justo')
  assertFalse(repartoPresupuesto(140_000, 100_000, 8_000).entra, 'pasado de largo')
  // En el límite exacto sí entra: 8 s para un envío de 8 s.
  assert(repartoPresupuesto(92_000, 100_000, 8_000).entra)
})

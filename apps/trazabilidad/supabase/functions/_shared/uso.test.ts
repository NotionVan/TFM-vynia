// deno test supabase/functions/_shared/uso.test.ts
import { assertEquals } from 'jsr:@std/assert@1'
import { normalizarUso, sumarUsos } from './uso.ts'

Deno.test('una llamada sin caché: entrada y salida, caché a cero', () => {
  const t = sumarUsos([{ input_tokens: 3200, output_tokens: 1800, cache_creation_input_tokens: null, cache_read_input_tokens: null }])
  assertEquals(t.llamadas, 1)
  assertEquals(t.entrada, 3200)
  assertEquals(t.salida, 1800)
  assertEquals(t.cache_lectura, 0)
  assertEquals(t.cache_escritura, 0)
  assertEquals(t.por_intento.length, 1)
})

Deno.test('con reintento: el total suma las dos llamadas y el desglose las conserva', () => {
  const t = sumarUsos([
    { input_tokens: 3000, output_tokens: 2000 },
    { input_tokens: 5100, output_tokens: 2100, cache_read_input_tokens: 40 },
  ])
  assertEquals(t.llamadas, 2)
  assertEquals(t.entrada, 8100)
  assertEquals(t.salida, 4100)
  assertEquals(t.cache_lectura, 40)
  assertEquals(t.por_intento[1].entrada, 5100)
})

Deno.test('valores raros (undefined, negativos, NaN, cadenas) cuentan como cero, no rompen', () => {
  assertEquals(normalizarUso(undefined), { entrada: 0, salida: 0, cache_escritura: 0, cache_lectura: 0 })
  assertEquals(normalizarUso(null), { entrada: 0, salida: 0, cache_escritura: 0, cache_lectura: 0 })
  assertEquals(
    normalizarUso({ input_tokens: -5, output_tokens: NaN, cache_read_input_tokens: '7' as unknown as number }),
    { entrada: 0, salida: 0, cache_escritura: 0, cache_lectura: 0 },
  )
})

Deno.test('sin llamadas: ceros y llamadas 0 (se distingue de una llamada gratis)', () => {
  const t = sumarUsos([])
  assertEquals(t.llamadas, 0)
  assertEquals(t.entrada, 0)
  assertEquals(t.por_intento, [])
})

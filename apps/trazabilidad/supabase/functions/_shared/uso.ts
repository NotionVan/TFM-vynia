// ============================================================
// Uso de tokens del modelo de visión (auditoría 21-sep-2026, demo Nutrigestión).
//
// Hasta ahora `respuesta.usage` se tiraba: el coste por foto era una estimación
// (≈0,07-0,16 $ con claude-opus-4-8, supuestos de tokens) y no un dato. Cada
// extracción persiste ahora cuántos tokens gastó, dentro de `metadatos.tokens`
// del sobre — que ya es un jsonb libre (`extraccion_bruta`, `extraccion`), así
// que no hace falta migración ni columna nueva.
//
// Se guardan TOKENS y no dólares a propósito: las tarifas cambian y los
// identificadores de modelo se retiran; el precio se calcula al leer, con la
// tarifa del momento y el `modelo` que viaja en el mismo sobre.
//
// Con reintento (T06 §3.6) hay dos llamadas al modelo: el total las suma y
// `por_intento` las desglosa, porque el coste de una foto que necesitó
// reintento es justo lo que se quiere medir aparte.
// ============================================================

// Forma mínima de `Message.usage` del SDK: solo lo que leemos. Los campos de
// caché llegan `null` (no ausentes) cuando el modelo no los usa.
export type UsoBruto = {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_creation_input_tokens?: number | null
  cache_read_input_tokens?: number | null
}

export type UsoIntento = {
  entrada: number
  salida: number
  cache_escritura: number
  cache_lectura: number
}

export type UsoTotal = UsoIntento & {
  llamadas: number
  por_intento: UsoIntento[]
}

const n = (v: number | null | undefined): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0

export function normalizarUso(u: UsoBruto | null | undefined): UsoIntento {
  return {
    entrada: n(u?.input_tokens),
    salida: n(u?.output_tokens),
    cache_escritura: n(u?.cache_creation_input_tokens),
    cache_lectura: n(u?.cache_read_input_tokens),
  }
}

// Suma los usos de todas las llamadas de una extracción. Sin llamadas (no
// debería pasar: el bucle corre al menos una vez) devuelve ceros y `llamadas: 0`.
export function sumarUsos(usos: (UsoBruto | null | undefined)[]): UsoTotal {
  const por_intento = usos.map(normalizarUso)
  const total = por_intento.reduce<UsoIntento>(
    (acc, u) => ({
      entrada: acc.entrada + u.entrada,
      salida: acc.salida + u.salida,
      cache_escritura: acc.cache_escritura + u.cache_escritura,
      cache_lectura: acc.cache_lectura + u.cache_lectura,
    }),
    { entrada: 0, salida: 0, cache_escritura: 0, cache_lectura: 0 },
  )
  return { ...total, llamadas: por_intento.length, por_intento }
}

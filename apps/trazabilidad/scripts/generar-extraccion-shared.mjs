#!/usr/bin/env node
// Genera supabase/functions/_shared/extraccion.gen.ts a partir de
// packages/extraccion/ (schemas + prompts + config). Una sola fuente de
// verdad (T06 §4.4/§4.8); el .gen.ts se comitea para que `supabase functions
// deploy` no dependa de rutas fuera de supabase/functions/.
// Uso: node scripts/generar-extraccion-shared.mjs
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..')
const base = join(raiz, 'packages/extraccion')

const config = JSON.parse(readFileSync(join(base, 'config.json'), 'utf8'))

const schemas = {}
for (const f of readdirSync(join(base, 'schemas')).sort()) {
  if (!f.endsWith('.json')) continue
  schemas[f.replace('.json', '')] = JSON.parse(readFileSync(join(base, 'schemas', f), 'utf8'))
}

// El bloque común se guarda UNA sola vez (clave `_comun`); el consumidor lo
// antepone al prompt específico del tipo (índice → PROMPTS._comun + separador +
// PROMPTS[tipo]). Evita duplicarlo 4× en el generado.
const prompts = { _comun: readFileSync(join(base, 'prompts/_comun.md'), 'utf8') }
for (const [tipo, version] of Object.entries(config.prompt_versions)) {
  const fichero = version.replace(/^prompt-/, '') + '.md' // prompt-albaran.v1 → albaran.v1.md
  prompts[tipo] = readFileSync(join(base, 'prompts', fichero), 'utf8')
}

const salida = `// GENERADO por scripts/generar-extraccion-shared.mjs — NO EDITAR A MANO.
// Fuente: packages/extraccion/ (schemas T06 v0, prompts v1, config de umbrales).
// PROMPTS._comun es el bloque común; el prompt final de un tipo es
// PROMPTS._comun + '\\n---\\n\\n' + PROMPTS[tipo] (lo compone la Edge Function).

export const CONFIG = ${JSON.stringify(config, null, 2)} as const

export const SCHEMAS: Record<string, unknown> = ${JSON.stringify(schemas, null, 2)}

export const PROMPTS: Record<string, string> = ${JSON.stringify(prompts, null, 2)}
`
const destino = join(raiz, 'supabase/functions/_shared/extraccion.gen.ts')
writeFileSync(destino, salida)
console.log('escrito', destino)

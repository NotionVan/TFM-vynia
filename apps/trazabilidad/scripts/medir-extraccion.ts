// Banco de medida de la extracción con visión: latencia, tokens, validez al primer
// intento y acierto por campo, para comparar configuraciones (modelo, prompt, modo
// rápido) ANTES de cambiar nada en producción. Reproduce el bucle de
// `supabase/functions/extraer-documento/index.ts` (mismo prompt, esquema, Ajv y
// reintento) llamando a la API de Anthropic directamente; no toca Supabase.
//
// Uso (cuesta dinero: ~0,05–0,30 $ por llamada):
//   ANTHROPIC_API_KEY=… deno run -A scripts/medir-extraccion.ts \
//     --imagenes <dir con <id>.jpg> --gt <dir(s) con <id>.gt.json, separados por coma> \
//     --configs actual,defs,rapido,sonnet --reps 2 --concurrencia 4 --salida <fichero.jsonl>
//   deno run -A scripts/medir-extraccion.ts --resumen <fichero.jsonl>
//
// Los fixtures HTML (fixtures/demo) se rasterizan antes a JPEG de 2000 px (lo que
// sube la web). Un HTML renderizado no es una foto: el acierto medido es un techo;
// la latencia sí es representativa (la domina la salida, no la imagen).
import Anthropic from 'npm:@anthropic-ai/sdk'
import { Ajv2020 } from 'npm:ajv/dist/2020.js'
import { CONFIG, SCHEMAS } from '../supabase/functions/_shared/extraccion.gen.ts'
import { componerPrompt } from '../supabase/functions/_shared/prompt-extraccion.ts'
import { parseArgs } from 'jsr:@std/cli/parse-args'
import { encodeBase64 } from 'jsr:@std/encoding/base64'

type Config = { nombre: string; modelo: string; conComunes: boolean; rapido: boolean; sinThinking: boolean }
const CONFIGS: Record<string, Config> = {
  actual: { nombre: 'actual', modelo: 'claude-opus-4-8', conComunes: false, rapido: false, sinThinking: false },
  defs: { nombre: 'defs', modelo: 'claude-opus-4-8', conComunes: true, rapido: false, sinThinking: false },
  rapido: { nombre: 'rapido', modelo: 'claude-opus-4-8', conComunes: true, rapido: true, sinThinking: false },
  sonnet: { nombre: 'sonnet', modelo: 'claude-sonnet-5', conComunes: true, rapido: false, sinThinking: true },
}

const ajv = new Ajv2020({ allErrors: true, strict: false })
ajv.addSchema(SCHEMAS['comunes.v0'] as object, 'comunes.v0.json')

function parsearJson(texto: string): unknown {
  const limpio = texto.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '')
  return JSON.parse(limpio)
}

const norm = (v: unknown) => (v == null ? null : String(v).trim().replace(/\s+/g, ' ').toLowerCase())
const igual = (a: unknown, b: unknown) => norm(a) === norm(b)
// deno-lint-ignore no-explicit-any
const val = (campo: any) => (campo && typeof campo === 'object' && 'valor' in campo ? campo.valor : campo ?? null)

// deno-lint-ignore no-explicit-any
function puntuar(tipo: string, gt: any, ext: any) {
  const campos = tipo === 'albaran'
    ? ['producto_texto', 'cantidad', 'unidad', 'numero_lote', 'caducidad']
    : ['producto_texto', 'pedidos', 'sobrante']
  const ok: Record<string, number> = {}
  const gtl = gt.lineas ?? []
  const exl = ext?.lineas ?? []
  for (const c of campos) ok[c] = 0
  for (let i = 0; i < gtl.length; i++) {
    for (const c of campos) if (igual(val(gtl[i][c]), val(exl[i]?.[c]))) ok[c]++
  }
  const cab = Object.keys(gt.cabecera ?? {})
  const cabOk = cab.filter((k) => igual(val(gt.cabecera[k]), val(ext?.cabecera?.[k]))).length
  return { lineas_gt: gtl.length, lineas_ext: exl.length, ok, cab_ok: cabOk, cab_total: cab.length }
}

async function extraer(cliente: Anthropic, cfg: Config, tipo: string, imagenB64: string) {
  const nombreSchema = tipo === 'albaran' ? 'albaran.v0' : 'hoja-jornada.v0'
  const validar = ajv.compile(SCHEMAS[nombreSchema] as object)
  const prompt = componerPrompt(nombreSchema, tipo, cfg.conComunes)
  const mensajes: Anthropic.MessageParam[] = [{
    role: 'user',
    content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: imagenB64 } },
      { type: 'text', text: prompt },
    ],
  }]
  const llamadas: Array<Record<string, unknown>> = []
  let valida = false
  let extraccion: unknown = null
  let error = ''
  const inicio = performance.now()
  let intentos = 0
  while (intentos <= CONFIG.REINTENTOS_VALIDACION && !valida) {
    intentos++
    const t0 = performance.now()
    // deno-lint-ignore no-explicit-any
    const params: any = { model: cfg.modelo, max_tokens: CONFIG.MAX_TOKENS_EXTRACCION, messages: mensajes }
    if (cfg.sinThinking) params.thinking = { type: 'disabled' }
    // deno-lint-ignore no-explicit-any
    let r: any
    if (cfg.rapido) {
      r = await cliente.beta.messages.create({ ...params, speed: 'fast', betas: ['fast-mode-2026-02-01'] })
    } else {
      r = await cliente.messages.create(params)
    }
    const ms = Math.round(performance.now() - t0)
    llamadas.push({ ms, entrada: r.usage.input_tokens, salida: r.usage.output_tokens, speed: r.usage.speed ?? null, stop: r.stop_reason })
    // deno-lint-ignore no-explicit-any
    const texto = r.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('')
    try {
      extraccion = parsearJson(texto)
      valida = validar(extraccion) as boolean
      error = valida ? '' : ajv.errorsText(validar.errors, { separator: ' · ' })
    } catch (e) {
      extraccion = null
      error = `no JSON: ${e instanceof Error ? e.message : e}`
    }
    if (!valida && intentos <= CONFIG.REINTENTOS_VALIDACION) {
      mensajes.push(
        { role: 'assistant', content: texto },
        { role: 'user', content: `Tu salida no valida contra el esquema: ${error}. Devuelve ÚNICAMENTE el JSON corregido, completo, sin ningún texto adicional.` },
      )
    }
  }
  return { ms_total: Math.round(performance.now() - inicio), intentos, valida, error, llamadas, extraccion }
}

async function medir(args: ReturnType<typeof parseArgs>) {
  const cliente = new Anthropic({ apiKey: Deno.env.get('ANTHROPIC_API_KEY')!, maxRetries: 2 })
  const dirImg = String(args.imagenes)
  const dirsGt = String(args.gt).split(',')
  const cfgs = String(args.configs ?? 'actual').split(',').map((n) => {
    if (!CONFIGS[n]) throw new Error(`config desconocida: ${n}`)
    return CONFIGS[n]
  })
  const reps = Number(args.reps ?? 1)
  const conc = Number(args.concurrencia ?? 3)
  const salida = String(args.salida)
  const docs: Array<{ id: string; tipo: string; gt: unknown; b64: string }> = []
  for (const e of [...Deno.readDirSync(dirImg)].filter((e) => e.name.endsWith('.jpg')).sort((a, b) => a.name.localeCompare(b.name))) {
    const id = e.name.replace(/\.jpg$/, '')
    const gtPath = dirsGt.map((d) => `${d}/${id}.gt.json`).find((p) => { try { Deno.statSync(p); return true } catch { return false } })
    if (!gtPath) { console.error(`sin ground truth: ${id}`); continue }
    const gt = JSON.parse(Deno.readTextFileSync(gtPath))
    docs.push({ id, tipo: gt.tipo_documento ?? (id.startsWith('hoja') ? 'hoja_jornada' : 'albaran'), gt, b64: encodeBase64(Deno.readFileSync(`${dirImg}/${e.name}`)) })
  }
  // Intercalado (doc × config × rep) para que la carga del momento no sesgue una config.
  const tareas = [] as Array<{ d: typeof docs[number]; c: Config; rep: number }>
  for (let rep = 1; rep <= reps; rep++) for (const d of docs) for (const c of cfgs) tareas.push({ d, c, rep })
  console.error(`${docs.length} documentos × ${cfgs.length} configs × ${reps} reps = ${tareas.length} extracciones`)
  let i = 0
  const f = await Deno.open(salida, { append: true, create: true })
  const enc = new TextEncoder()
  async function trabajador() {
    while (i < tareas.length) {
      const t = tareas[i++]
      try {
        const r = await extraer(cliente, t.c, t.d.tipo, t.d.b64)
        // Una extracción inválida puntúa igual (lo que haya parseado); si no hay nada, todo cuenta como fallo.
        const p = puntuar(t.d.tipo, t.d.gt, r.extraccion ?? {})
        const fila = { doc: t.d.id, tipo: t.d.tipo, config: t.c.nombre, rep: t.rep, ms_total: r.ms_total, intentos: r.intentos, valida: r.valida, error: r.error || undefined, llamadas: r.llamadas, puntos: p }
        await f.write(enc.encode(JSON.stringify(fila) + '\n'))
        console.error(`${t.d.id} ${t.c.nombre} r${t.rep}: ${(r.ms_total / 1000).toFixed(1)} s, ${r.intentos} int, valida=${r.valida}`)
      } catch (e) {
        const fila = { doc: t.d.id, tipo: t.d.tipo, config: t.c.nombre, rep: t.rep, fallo: e instanceof Error ? e.message : String(e) }
        await f.write(enc.encode(JSON.stringify(fila) + '\n'))
        console.error(`${t.d.id} ${t.c.nombre} r${t.rep}: FALLO ${fila.fallo}`)
      }
    }
  }
  await Promise.all(Array.from({ length: conc }, trabajador))
  f.close()
}

function percentil(xs: number[], p: number) {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : NaN
}

function resumen(fichero: string) {
  // deno-lint-ignore no-explicit-any
  const filas: any[] = Deno.readTextFileSync(fichero).trim().split('\n').map((l) => JSON.parse(l))
  const porCfg = new Map<string, typeof filas>()
  for (const r of filas) porCfg.set(r.config, [...(porCfg.get(r.config) ?? []), r])
  const out: string[] = ['| config | n | fallos | p50 s | p90 s | 1er intento | tok salida p50 | lote | caducidad | cantidad | unidad | producto | pedidos | sobrante |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|']
  for (const [cfg, rs] of porCfg) {
    const ok = rs.filter((r) => !r.fallo)
    const seg = ok.map((r) => r.ms_total / 1000)
    const primer = ok.filter((r) => r.intentos === 1 && r.valida).length
    const tok = ok.map((r) => r.llamadas.reduce((a: number, l: { salida: number }) => a + l.salida, 0))
    const acc = (campo: string) => {
      let bien = 0, total = 0
      for (const r of ok) {
        if (!r.puntos || !(campo in r.puntos.ok)) continue
        bien += r.puntos.ok[campo]; total += r.puntos.lineas_gt
      }
      return total ? `${bien}/${total}` : '—'
    }
    out.push(`| ${cfg} | ${rs.length} | ${rs.length - ok.length} | ${percentil(seg, 50).toFixed(1)} | ${percentil(seg, 90).toFixed(1)} | ${primer}/${ok.length} | ${percentil(tok, 50)} | ${acc('numero_lote')} | ${acc('caducidad')} | ${acc('cantidad')} | ${acc('unidad')} | ${acc('producto_texto')} | ${acc('pedidos')} | ${acc('sobrante')} |`)
  }
  console.log(out.join('\n'))
}

const args = parseArgs(Deno.args)
if (args.resumen) resumen(String(args.resumen))
else await medir(args)

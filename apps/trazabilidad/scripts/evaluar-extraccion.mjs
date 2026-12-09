#!/usr/bin/env node
// Arnés de evaluación de la extracción con visión (T33).
//
// Compara las salidas del modelo contra el corpus de ground-truth verificado
// (packages/extraccion/corpus). Mide el acierto por campo, con foco en los dos
// campos CRÍTICOS —numero_lote y caducidad— que el criterio de aceptación de
// T33 exige al ≥90%.
//
// Uso:
//   node scripts/evaluar-extraccion.mjs                 → valida el corpus e informa inventario
//   node scripts/evaluar-extraccion.mjs <dir_respuestas> → puntúa las respuestas encontradas
//
// Cada respuesta del modelo se busca como <dir_respuestas>/<documento_id>.resp.json
// y puede ser el sobre completo de la Edge Function ({extraccion,...}) o el
// objeto de extracción a pelo. Sale con código ≠ 0 si, habiendo respuestas, el
// acierto en campos críticos baja del 90%.
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..')
const corpusDir = join(raiz, 'packages/extraccion/corpus/albaranes')
const UMBRAL_CRITICO = 0.9

const norm = (v) => (v == null ? null : String(v).trim().replace(/\s+/g, ' ').toLowerCase())
const igual = (a, b) => norm(a) === norm(b)

function cargarExtraccion(obj) {
  // Acepta el sobre completo de la Edge Function o la extracción a pelo.
  return obj && obj.extraccion && obj.extraccion.lineas ? obj.extraccion : obj
}

function puntuar(gt, ext) {
  const gtl = gt.lineas
  const exl = ext.lineas ?? []
  const filas = []
  let lote_ok = 0
  let cad_ok = 0
  let prod_ok = 0
  const total = gtl.length
  // Emparejamiento por orden (los albaranes conservan el orden de línea).
  for (let i = 0; i < total; i++) {
    const g = gtl[i]
    const e = exl[i] ?? {}
    const gl = g.numero_lote
    const el = e.numero_lote?.valor ?? null
    const gc = g.caducidad
    const ec = e.caducidad?.valor ?? null
    const gp = g.producto_texto
    const ep = e.producto_texto?.valor ?? null
    const okL = igual(gl, el)
    const okC = igual(gc, ec)
    const okP = igual(gp, ep)
    if (okL) lote_ok++
    if (okC) cad_ok++
    if (okP) prod_ok++
    filas.push({ i, gp, okP, gl, el, okL, gc, ec, okC })
  }
  const cabOk =
    igual(gt.cabecera.numero_documento, ext.cabecera?.numero_documento?.valor) &&
    igual(gt.cabecera.fecha, ext.cabecera?.fecha?.valor)
  const criticos_ok = lote_ok + cad_ok
  const criticos_total = total * 2
  return { total, exl_total: exl.length, lote_ok, cad_ok, prod_ok, cabOk, criticos_ok, criticos_total, filas }
}

function main() {
  const dirResp = process.argv[2] ? resolve(process.cwd(), process.argv[2]) : null
  const gtFiles = readdirSync(corpusDir).filter((f) => f.endsWith('.gt.json')).sort()
  if (gtFiles.length === 0) {
    console.error('Corpus vacío: añade ground-truths en packages/extraccion/corpus/albaranes/*.gt.json')
    process.exit(1)
  }

  let critOkTotal = 0
  let critTotal = 0
  let evaluados = 0
  let lineasTotal = 0

  console.log(`\nCorpus: ${gtFiles.length} documento(s) de ground-truth\n`)
  for (const f of gtFiles) {
    const gt = JSON.parse(readFileSync(join(corpusDir, f), 'utf8'))
    const id = gt._meta.documento_id
    lineasTotal += gt.lineas.length
    if (!dirResp) {
      console.log(`  · ${id} — ${gt.lineas.length} líneas — ${gt._meta.nota}`)
      continue
    }
    const respPath = join(dirResp, `${id}.resp.json`)
    if (!existsSync(respPath)) {
      console.log(`  · ${id} — SIN respuesta (${id}.resp.json no encontrado)`)
      continue
    }
    const ext = cargarExtraccion(JSON.parse(readFileSync(respPath, 'utf8')))
    const r = puntuar(gt, ext)
    evaluados++
    critOkTotal += r.criticos_ok
    critTotal += r.criticos_total
    const pct = ((100 * r.criticos_ok) / r.criticos_total).toFixed(1)
    console.log(`  · ${id}`)
    console.log(`      líneas: ${r.exl_total}/${r.total}  ·  cabecera(nºdoc+fecha): ${r.cabOk ? 'OK' : 'FALLA'}`)
    console.log(`      producto: ${r.prod_ok}/${r.total}  ·  lote: ${r.lote_ok}/${r.total}  ·  caducidad: ${r.cad_ok}/${r.total}`)
    console.log(`      CRÍTICOS (lote+caducidad): ${r.criticos_ok}/${r.criticos_total}  =  ${pct}%`)
    for (const fila of r.filas) {
      if (fila.okL && fila.okC && fila.okP) continue
      const mal = []
      if (!fila.okP) mal.push(`producto «${fila.ep ?? '∅'}»≠«${fila.gp}»`)
      if (!fila.okL) mal.push(`lote «${fila.el ?? '∅'}»≠«${fila.gl}»`)
      if (!fila.okC) mal.push(`cad «${fila.ec ?? '∅'}»≠«${fila.gc}»`)
      console.log(`        ⚠ línea ${fila.i + 1}: ${mal.join(' · ')}`)
    }
  }

  if (!dirResp) {
    console.log(`\nTotal: ${lineasTotal} líneas de referencia. Ejecuta con un dir de respuestas para puntuar.`)
    console.log('Genera respuestas con la Edge Function (una por documento, <id>.resp.json) y vuelve a lanzar.\n')
    return
  }

  const pctGlobal = critTotal ? (100 * critOkTotal) / critTotal : 0
  console.log(`\n=== RESUMEN (${evaluados} documento(s) evaluados) ===`)
  console.log(`Campos críticos (lote+caducidad) acertados: ${critOkTotal}/${critTotal} = ${pctGlobal.toFixed(1)}%`)
  console.log(`Criterio T33: ≥90.0% → ${pctGlobal >= 90 ? 'CUMPLE ✅' : 'NO CUMPLE ❌'}\n`)
  if (evaluados > 0 && pctGlobal < 90) process.exit(2)
}

main()

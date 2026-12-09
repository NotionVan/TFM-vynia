// ============================================================
// Edge Function: informe-dia (T31 / criterio de salida F1)
//
// El bot pide el informe del día por Telegram. Usa su `x-trz-api-key` (T20);
// la función resuelve tenant + perfil, llama a srv_informe_dia (service_role,
// tenant-safe por la migración 013) y devuelve un resumen listo para Telegram.
// Opcionalmente FIJA el informe (snapshot inmutable) si `fijar: true`.
//
//   POST /functions/v1/informe-dia
//   x-trz-api-key: <clave del bot>
//   { telegram_user_id: number, fecha?: 'YYYY-MM-DD', fijar?: boolean }
//   (fecha por defecto: hoy en Europe/Madrid)
//
// Devuelve { ok, fecha, texto, informe }. `texto` va listo para enviar al chat.
// ============================================================

import { createClient } from 'npm:@supabase/supabase-js@2'
import { conSentry } from '../_shared/sentry.ts'

function jsonError(mensaje: string, status = 400): Response {
  return new Response(JSON.stringify({ ok: false, status, error: mensaje }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function sha256hex(texto: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto))
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Día operativo del obrador (Europe/Madrid), como YYYY-MM-DD.
function hoyMadrid(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Madrid' })
}

// deno-lint-ignore no-explicit-any
function formatearInforme(inf: any): string {
  const prods: any[] = inf.producciones ?? []
  const recs: any[] = inf.recepciones ?? []
  const recConf = recs.filter((r) => r.estado === 'confirmada').length
  const h = inf.resumen_huecos ?? {}
  const cap = h.captura ?? {}
  const meta = inf.metadatos ?? {}

  const L: string[] = []
  L.push(`📋 Informe del ${inf.fecha}`)
  L.push('')
  L.push(`🏭 Producciones: ${prods.length}`)
  for (const p of prods.slice(0, 25)) {
    const d = p.produccion ?? {}
    L.push(`  · ${d.lote_interno ?? ''} — ${d.producto ?? ''}${d.cantidad != null ? ` (${d.cantidad})` : ''}`)
  }
  const psr = h.produccion_sin_registrar ?? 0
  if (psr) L.push(`  ⚠ ${psr} línea(s) de la hoja sin producción computable`)
  L.push(`📦 Recepciones confirmadas: ${recConf}`)

  const huecos: string[] = []
  if (cap.temperaturas_pendientes) huecos.push(`${cap.temperaturas_pendientes} temperatura(s) pendiente(s)`)
  if (cap.recepciones_borrador) huecos.push(`${cap.recepciones_borrador} recepción(es) sin confirmar`)
  const motor = (h.motor ?? []).length
  if (motor) huecos.push(`${motor} rama(s) de trazabilidad incompletas`)
  if (!cap.cierre_confirmado) huecos.push('cierre del día sin confirmar')
  L.push(huecos.length ? `⚠ Huecos: ${huecos.join(', ')}` : '✅ Sin huecos')

  L.push('')
  L.push(meta.fijado ? `🔒 Fijado (v${meta.version_fijada})` : '📝 Sin fijar')
  return L.join('\n')
}

Deno.serve(conSentry('informe-dia', async (req) => {
  if (req.method !== 'POST') return jsonError('metodo_invalido: usa POST', 405)

  const apiKey = req.headers.get('x-trz-api-key')
  if (!apiKey) return jsonError('sin_api_key: falta la cabecera x-trz-api-key', 401)

  let body: { telegram_user_id?: number; fecha?: string; fijar?: boolean }
  try {
    body = await req.json()
  } catch {
    return jsonError('body_invalido: el body no es JSON')
  }
  if (body.telegram_user_id == null) {
    return jsonError('sin_operador: falta telegram_user_id (la auditoría exige saber quién opera)')
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // 1) api_key + operador → tenant + perfil
  const { data: ctx, error: errCtx } = await supabase.rpc('srv_resolver_api_key', {
    p_key_hash: await sha256hex(apiKey),
    p_telegram_user_id: body.telegram_user_id,
  })
  if (errCtx) return jsonError(errCtx.message, 401)
  if (!ctx.perfil_id) return jsonError('sin_perfil: no se pudo identificar al operador', 401)
  const canal = ctx.cliente === 'bot' ? 'bot' : 'sistema'

  const fecha = body.fecha ?? hoyMadrid()

  // 2) fijar el snapshot si se pide (append-only, inmutable)
  if (body.fijar === true) {
    const { error: errFijar } = await supabase.rpc('srv_fijar_informe', {
      p_tenant: ctx.tenant_id, p_perfil: ctx.perfil_id, p_fecha: fecha, p_canal: canal,
    })
    if (errFijar) return jsonError(`fijar_fallido: ${errFijar.message}`, 500)
  }

  // 3) informe del día (tenant-safe vía srv_informe_dia, migración 013)
  const { data: informe, error: errInf } = await supabase.rpc('srv_informe_dia', {
    p_tenant: ctx.tenant_id, p_fecha: fecha,
  })
  if (errInf) return jsonError(`informe_fallido: ${errInf.message}`, 500)

  return new Response(
    JSON.stringify({ ok: true, fecha, texto: formatearInforme(informe), informe }),
    { headers: { 'content-type': 'application/json' } },
  )
}))

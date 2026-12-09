// ============================================================
// Edge Function: sync-pedidos (T42/T45)
//
// Ejecuta el sync de pedidos de referencia: lee la fuente por el puerto
// ProductionSource (adaptador Notion, SOLO LECTURA) y persiste vía la RPC
// ejecutar_sync (migración 014: upsert idempotente, soft-delete simétrico,
// días con informe fijado intocables).
//
//   POST /functions/v1/sync-pedidos
//   x-trz-api-key: <api_key del cliente sync o bot (T20)>
//   { disparo?: 'cron'|'manual_web'|'bot_intradia'|'bot_cierre',
//     desde?: 'YYYY-MM-DD', hasta?: 'YYYY-MM-DD' }   // opcional: backfill manual (máx. 31 días)
//
// Ventana por defecto (§3.2): [hoy − 3 días, hoy] en Europe/Madrid.
// Si la fuente falla, el run NO escribe nada y devuelve el error tipado
// («contraste no disponible», jamás fingir coincidencia — §4.2).
//
// Secrets: NOTION_SYNC_TOKEN (integración Notion de solo lectura) +
// NOTION_DS_LINEAS / NOTION_DS_PRODUCTOS / NOTION_DS_TARTAS (data sources).
// ============================================================

import { createClient } from 'npm:@supabase/supabase-js@2'
import { NotionProductionSource } from './adapter/notion-production-source.ts'
import { ErrorFuenteProduccion } from './adapter/errores.ts'
import { avisar, conSentry } from '../_shared/sentry.ts'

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

function hoyMadrid(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Madrid' })
}

function diasAntes(fecha: string, n: number): string {
  const d = new Date(`${fecha}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() - n)
  return d.toISOString().slice(0, 10)
}

Deno.serve(conSentry('sync-pedidos', async (req) => {
  if (req.method !== 'POST') return jsonError('metodo_invalido: usa POST', 405)

  const apiKey = req.headers.get('x-trz-api-key')
  if (!apiKey) return jsonError('sin_api_key: falta la cabecera x-trz-api-key', 401)

  let body: { disparo?: string; desde?: string; hasta?: string }
  try {
    body = req.headers.get('content-length') === '0' ? {} : await req.json()
  } catch {
    body = {}
  }
  const disparo = body.disparo ?? 'manual_web'
  if (!['cron', 'manual_web', 'bot_intradia', 'bot_cierre'].includes(disparo)) {
    return jsonError('disparo_invalido: usa cron, manual_web, bot_intradia o bot_cierre')
  }
  // Ventana: [hoy-3, hoy] por defecto; rango explícito solo para backfill manual (§3.2).
  const hoy = hoyMadrid()
  const hasta = body.hasta ?? hoy
  const desde = body.desde ?? diasAntes(hasta, 3)

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // 1) api_key → tenant (sin telegram: el sync es un cliente de sistema, T20)
  const { data: ctx, error: errCtx } = await supabase.rpc('srv_resolver_api_key', {
    p_key_hash: await sha256hex(apiKey),
    p_telegram_user_id: null,
  })
  if (errCtx) return jsonError(errCtx.message, 401)

  // Fallo del sync que hay que dejar VISTO (024, auditoría 7-sep hallazgo 1):
  // hasta ahora estos caminos devolvían 502/503 sin fila en sync_runs y sin
  // llegar a Sentry, así que un sync muerto no lo veía nadie. Ahora: fila con
  // estado=error + motivo (la lee el Dashboard) y aviso en Sentry, y solo
  // después la respuesta. Si registrar la fila falla también, eso sí va a
  // Sentry como excepción — no se traga.
  async function fallo(codigo: string, mensaje: string, status: number): Promise<Response> {
    const { error: errReg } = await supabase.rpc('srv_registrar_fallo_sync', {
      p_tenant: ctx.tenant_id, p_disparo: disparo, p_desde: desde, p_hasta: hasta,
      p_actor: `api_key:${ctx.api_key_id}`, p_codigo: codigo, p_mensaje: mensaje,
    })
    await avisar('sync-pedidos', `sync de pedidos fallido: ${codigo}`, {
      mensaje, disparo, desde, hasta,
      ...(errReg ? { registro_fallido: errReg.message } : {}),
    })
    return jsonError(`${codigo}: ${mensaje}`, status)
  }

  // 2) leer la fuente por el puerto (adaptador Notion, solo lectura)
  const token = Deno.env.get('NOTION_SYNC_TOKEN')
  const dsLineas = Deno.env.get('NOTION_DS_LINEAS')
  const dsProductos = Deno.env.get('NOTION_DS_PRODUCTOS')
  if (!token || !dsLineas || !dsProductos) {
    return await fallo('sync_no_configurado', 'faltan NOTION_SYNC_TOKEN / NOTION_DS_LINEAS / NOTION_DS_PRODUCTOS', 503)
  }
  const dsTartas = Deno.env.get('NOTION_DS_TARTAS')
  const fuente = new NotionProductionSource({
    token,
    dsLineas,
    dsProductos,
    ...(dsTartas ? { dsTartas } : {}),
  })

  let lectura
  try {
    lectura = await fuente.leerPedidos({ desde, hasta })
  } catch (e) {
    if (e instanceof ErrorFuenteProduccion) {
      // Fallo estructural: cero escrituras en pedidos_ref; el contraste queda
      // «no disponible» (§4.2). Pero el FALLO sí se escribe (024).
      return await fallo(`fuente_${e.codigo}`, e.message, 502)
    }
    return await fallo('fuente_desconocido', e instanceof Error ? e.message : String(e), 502)
  }

  // 3) ingesta idempotente (RPC 014) + re-mapeo de pendientes por alias
  const { data: run, error: errSync } = await supabase.rpc('ejecutar_sync', {
    p_tenant: ctx.tenant_id,
    p_fuente: 'notion',
    p_desde: desde,
    p_hasta: hasta,
    p_pedidos: lectura.pedidos.map((p) => ({
      id_externo: p.idExterno,
      fecha: p.fecha,
      producto_crudo: p.productoCrudo,
      cantidad: p.cantidad,
    })),
    p_disparo: disparo,
    p_actor: `api_key:${ctx.api_key_id}`,
    p_filas_invalidas: lectura.filasInvalidas.map((f) => ({
      id_externo: f.idExterno ?? null,
      motivo: f.motivo,
    })),
  })
  if (errSync) return await fallo('sync_fallido', errSync.message, 500)

  // El re-mapeo es secundario: si falla, el sync SÍ ha ido bien (ejecutar_sync
  // ya cerró su fila como ok/parcial) y se responde ok — pero el error se ve,
  // en Sentry y en la respuesta. Antes se descartaba (auditoría, hallazgo 3).
  const { data: remapeo, error: errRemapeo } = await supabase.rpc('reprocesar_pendientes', {
    p_tenant: ctx.tenant_id,
    p_fuente: 'notion',
  })
  if (errRemapeo) {
    await avisar('sync-pedidos', 'reprocesar_pendientes falló tras un sync correcto', {
      error: errRemapeo.message, disparo, desde, hasta,
    })
  }

  return new Response(
    JSON.stringify({
      ok: true, desde, hasta, disparo, run, remapeo,
      ...(errRemapeo ? { remapeo_error: errRemapeo.message } : {}),
    }),
    { headers: { 'content-type': 'application/json' } },
  )
}))

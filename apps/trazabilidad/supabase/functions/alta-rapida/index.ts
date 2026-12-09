// ============================================================
// Edge Function: alta-rapida (feedback de Elena)
//
// El bot da de alta un ingrediente (o proveedor) desde Telegram. Usa su
// `x-trz-api-key`; la función resuelve tenant + perfil y llama a
// srv_alta_rapida (service_role, migración 015), que reutiliza alta_rapida
// (T28): valida el nombre, reactiva si ya existía y aprende alias.
//
//   POST /functions/v1/alta-rapida
//   x-trz-api-key: <clave del bot>
//   { telegram_user_id: number, tipo: 'ingrediente'|'proveedor',
//     nombre: string, texto_original?: string, refrigerado?: boolean }
//
// Devuelve { ok, tipo, entidad_id, nombre, alias_guardado, texto }.
// `texto` va listo para enviar al chat (recordatorio de alérgenos incluido).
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

Deno.serve(conSentry('alta-rapida', async (req) => {
  if (req.method !== 'POST') return jsonError('metodo_invalido: usa POST', 405)

  const apiKey = req.headers.get('x-trz-api-key')
  if (!apiKey) return jsonError('sin_api_key: falta la cabecera x-trz-api-key', 401)

  let body: {
    telegram_user_id?: number
    tipo?: string
    nombre?: string
    texto_original?: string
    refrigerado?: boolean
  }
  try {
    body = await req.json()
  } catch {
    return jsonError('body_invalido: el body no es JSON')
  }
  if (body.telegram_user_id == null) {
    return jsonError('sin_operador: falta telegram_user_id (la auditoría exige saber quién opera)')
  }
  if (body.tipo !== 'ingrediente' && body.tipo !== 'proveedor') {
    return jsonError("tipo_invalido: tipo debe ser 'ingrediente' o 'proveedor'")
  }
  if (!body.nombre?.trim()) {
    return jsonError('nombre_vacio: el alta necesita un nombre')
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

  // 2) alta (reutiliza alta_rapida: reactivación por nombre + alias)
  const { data, error } = await supabase.rpc('srv_alta_rapida', {
    p_tenant: ctx.tenant_id,
    p_perfil: ctx.perfil_id,
    p_tipo: body.tipo,
    p_nombre: body.nombre.trim(),
    p_texto_original: body.texto_original ?? null,
    p_refrigerado: body.refrigerado ?? false,
    p_canal: canal,
  })
  if (error) return jsonError(`alta_fallida: ${error.message}`, 500)

  const texto =
    body.tipo === 'ingrediente'
      ? `✅ Ingrediente «${data.nombre}» creado.\n⚠ Nace sin alérgenos declarados: complétalos en la web (Catálogo → Editar).`
      : `✅ Proveedor «${data.nombre}» creado.`

  return new Response(JSON.stringify({ ok: true, ...data, texto }), {
    headers: { 'content-type': 'application/json' },
  })
}))

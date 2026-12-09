// ============================================================
// Edge Function: extraer-ficha (R4)
//
// Lee la ficha técnica de un proveedor y deja una PROPUESTA de alérgenos para
// el ingrediente. NO escribe en `ingredientes`: eso solo lo hace la RPC
// `confirmar_alergenos_ficha` cuando una persona ha aprobado la lista.
//
// Petición de Elena: «si le paso las fichas técnicas, me pone directamente los
// alérgenos, no tengo que estar yo pendiente». No estar pendiente = no teclear;
// no significa no revisar. Una alergia mal extraída de un PDF hace daño real.
//
// DOBLE ENTRADA (igual que extraer-receta):
//   · BOT → cabecera `x-trz-api-key` + `telegram_user_id`.
//   · WEB → `Authorization: Bearer <jwt>` de la sesión Supabase.
//
//   POST /functions/v1/extraer-ficha
//   { ingrediente_id: string, archivo_base64: string,
//     tipo_archivo?: 'pdf' | 'imagen', telegram_user_id?: number }
// ============================================================

import Anthropic from 'npm:@anthropic-ai/sdk'
import { Ajv2020 } from 'npm:ajv/dist/2020.js'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { CONFIG, SCHEMAS } from '../_shared/extraccion.gen.ts'
import { conSentry } from '../_shared/sentry.ts'
import { conCors } from '../_shared/cors.ts'
import { modoDemo, respuestaDemo } from '../_shared/demo.ts'
import { sumarUsos, type UsoBruto } from '../_shared/uso.ts'
import { componerPrompt } from '../_shared/prompt-extraccion.ts'

const ajv = new Ajv2020({ allErrors: true, strict: false })
ajv.addSchema(SCHEMAS['comunes.v0'] as object, 'comunes.v0.json')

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

function parsearJson(texto: string): unknown {
  const limpio = texto.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '')
  return JSON.parse(limpio)
}

// Detecta si los bytes son un PDF («%PDF») o una imagen, y con qué media type.
// Se mira el contenido en vez de fiarse del cliente: la foto de Telegram y el
// PDF del proveedor entran por el mismo campo.
function tipoArchivo(bytes: Uint8Array): { pdf: boolean; mediaType: string } {
  const firma = [...bytes.slice(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join('')
  if (firma.startsWith('25504446')) return { pdf: true, mediaType: 'application/pdf' }
  if (firma.startsWith('89504e47')) return { pdf: false, mediaType: 'image/png' }
  if (firma.startsWith('ffd8ff')) return { pdf: false, mediaType: 'image/jpeg' }
  if (firma.startsWith('52494646')) return { pdf: false, mediaType: 'image/webp' }
  return { pdf: false, mediaType: 'image/jpeg' }
}

Deno.serve(conCors(conSentry('extraer-ficha', async (req) => {
  if (req.method !== 'POST') return jsonError('metodo_invalido: usa POST', 405)

  let body: { telegram_user_id?: number; ingrediente_id?: string; archivo_base64?: string }
  try {
    body = await req.json()
  } catch {
    return jsonError('body_invalido: el body no es JSON')
  }
  if (!body.ingrediente_id) {
    return jsonError('sin_ingrediente: falta ingrediente_id (la ficha es de un ingrediente concreto)')
  }
  if (!body.archivo_base64) {
    return jsonError('sin_archivo: falta archivo_base64 (bytes del PDF o de la foto en base64)')
  }

  // Demo pública: sin clave de IA, aviso claro antes de crear nada (ver _shared/demo.ts).
  if (modoDemo()) return respuestaDemo('ok_false')

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // 1) autenticación: bot (api_key) o web (JWT) → tenant + perfil + canal
  let tenantId: string
  let perfilId: string
  let canal: string
  const apiKey = req.headers.get('x-trz-api-key')
  const authHeader = req.headers.get('Authorization')
  if (apiKey) {
    if (body.telegram_user_id == null) {
      return jsonError('sin_operador: falta telegram_user_id (la auditoría exige saber quién opera)')
    }
    const { data: ctx, error: errCtx } = await supabase.rpc('srv_resolver_api_key', {
      p_key_hash: await sha256hex(apiKey),
      p_telegram_user_id: body.telegram_user_id,
    })
    if (errCtx) return jsonError(errCtx.message, 401)
    if (!ctx.perfil_id) return jsonError('sin_perfil: no se pudo identificar al operador', 401)
    tenantId = ctx.tenant_id
    perfilId = ctx.perfil_id
    canal = ctx.cliente === 'bot' ? 'bot' : 'sistema'
  } else if (authHeader?.startsWith('Bearer ')) {
    const anon = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!)
    const { data: userData, error: errUser } = await anon.auth.getUser(authHeader.slice(7))
    if (errUser || !userData?.user) return jsonError('sin_sesion: sesión no válida', 401)
    const { data: perfil } = await supabase
      .from('perfiles').select('id, tenant_id').eq('user_id', userData.user.id).eq('activo', true).single()
    if (!perfil) return jsonError('sin_perfil: el usuario no tiene perfil activo en ningún obrador', 401)
    tenantId = perfil.tenant_id as string
    perfilId = perfil.id as string
    canal = 'web'
  } else {
    return jsonError('sin_auth: aporta x-trz-api-key (bot) o Authorization Bearer (web)', 401)
  }

  // 2) decodificar y subir el archivo a Storage
  const b64 = body.archivo_base64
  let bytes: Uint8Array
  try {
    const bin = atob(b64)
    bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  } catch {
    return jsonError('archivo_invalido: archivo_base64 no es base64 válido')
  }
  const { pdf, mediaType } = tipoArchivo(bytes)
  const ext = pdf ? 'pdf' : mediaType.split('/')[1]
  const storagePath = `${tenantId}/ficha_tecnica/${crypto.randomUUID()}.${ext}`
  const { error: errUp } = await supabase.storage
    .from('fotos')
    .upload(storagePath, bytes, { contentType: mediaType, upsert: false })
  if (errUp) return jsonError(`storage_fallida: no se pudo guardar la ficha (${errUp.message})`, 500)

  // 3) registrar la fila fichas_tecnicas
  const { data: creado, error: errCrear } = await supabase.rpc('srv_crear_ficha_tecnica', {
    p_tenant: tenantId, p_perfil: perfilId, p_ingrediente: body.ingrediente_id,
    p_storage_path: storagePath, p_canal: canal,
  })
  if (errCrear) return jsonError(`registro_fallido: ${errCrear.message}`, 500)
  const fichaId = creado.ficha_id as string

  // 4) visión LLM + validación Ajv con un reintento
  const modelo = Deno.env.get('EXTRACCION_MODELO') ?? CONFIG.MODELO_POR_DEFECTO
  const anthropic = new Anthropic({ apiKey: Deno.env.get('ANTHROPIC_API_KEY')! })
  const nombreSchema = 'ficha-tecnica.v0'
  const schema = SCHEMAS[nombreSchema] as object
  const validar = ajv.compile(schema)
  const prompt = componerPrompt(nombreSchema, 'ficha_tecnica')

  const inicio = Date.now()
  let intentos = 0
  let extraccion: unknown = null
  let valida = false
  let ultimoError = ''
  const usos: UsoBruto[] = [] // tokens de cada llamada al modelo (coste medido, no estimado)
  const bloqueDoc: Anthropic.ContentBlockParam = pdf
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64 } }
    : {
        type: 'image',
        source: { type: 'base64', media_type: mediaType as 'image/jpeg', data: b64 },
      }
  const mensajes: Anthropic.MessageParam[] = [
    { role: 'user', content: [bloqueDoc, { type: 'text', text: prompt }] },
  ]

  while (intentos <= CONFIG.REINTENTOS_VALIDACION && !valida) {
    intentos += 1
    let respuesta: Anthropic.Message
    try {
      respuesta = await anthropic.messages.create({
        model: modelo,
        max_tokens: CONFIG.MAX_TOKENS_EXTRACCION,
        messages: mensajes,
      })
    } catch (e) {
      return jsonError(`modelo_no_disponible: fallo llamando al modelo (${e instanceof Error ? e.message : e})`, 502)
    }
    usos.push(respuesta.usage)
    const texto = respuesta.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('')
    try {
      extraccion = parsearJson(texto)
      valida = validar(extraccion) as boolean
      ultimoError = valida ? '' : ajv.errorsText(validar.errors, { separator: ' · ' })
    } catch (e) {
      extraccion = { salida_no_json: texto }
      ultimoError = `la salida no es JSON: ${e instanceof Error ? e.message : e}`
    }
    if (!valida && intentos <= CONFIG.REINTENTOS_VALIDACION) {
      mensajes.push(
        { role: 'assistant', content: texto },
        {
          role: 'user',
          content:
            `Tu salida no valida contra el esquema: ${ultimoError}. ` +
            'Devuelve ÚNICAMENTE el JSON corregido, completo, sin ningún texto adicional.',
        },
      )
    }
  }

  // 5) sobre de metadatos (T06 §4.7) — persistido SIEMPRE
  const sobre = {
    extraccion,
    metadatos: {
      modelo,
      prompt_version: CONFIG.prompt_versions.ficha_tecnica,
      schema_version: CONFIG.schema_versions.ficha_tecnica,
      timestamp: new Date().toISOString(),
      duracion_ms: Date.now() - inicio,
      intentos,
      tokens: sumarUsos(usos),
      valida,
      ...(valida ? {} : { error_validacion: ultimoError }),
    },
  }

  const { data: guardado, error: errGuardar } = await supabase.rpc('srv_guardar_extraccion_ficha', {
    p_tenant: tenantId, p_perfil: perfilId, p_ficha_id: fichaId, p_sobre: sobre, p_canal: canal,
  })
  if (errGuardar) return jsonError(`persistencia_fallida: ${errGuardar.message}`, 500)

  const cuerpo = { ficha_id: fichaId, storage_path: storagePath, ...sobre, persistido: guardado }
  if (!valida) {
    return new Response(
      JSON.stringify({ ok: false, status: 422, error: `extraccion_invalida: el modelo no produjo un JSON válido tras ${intentos} intento(s): ${ultimoError}`, ...cuerpo }),
      { status: 422, headers: { 'content-type': 'application/json' } },
    )
  }
  return new Response(JSON.stringify({ ok: true, ...cuerpo }), {
    headers: { 'content-type': 'application/json' },
  })
})))

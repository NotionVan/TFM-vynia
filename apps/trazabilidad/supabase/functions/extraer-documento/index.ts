// ============================================================
// Edge Function: extraer-documento (T34 + ingesta; base de T63/T65/T77/T78)
//
// UNA sola llamada por foto (regla dura de Elena: 1 foto + 1 confirmación).
// El cliente manda los BYTES de la foto; esta función —del lado servidor, con
// service_role— sube a Storage, crea el borrador y extrae. Ni el bot ni la web
// tocan Storage ni usan service_role.
//
// DOBLE ENTRADA (mismo patrón que extraer-receta y extraer-ficha):
//   · el BOT → cabecera `x-trz-api-key` (T20) + `telegram_user_id` en el body.
//     Es la ruta de siempre y tiene PRIORIDAD: si llegan las dos cabeceras se
//     usa la clave, así que el contrato del bot no ha cambiado.
//   · la WEB → cabecera `Authorization: Bearer <jwt>` de la sesión Supabase; se
//     verifica el JWT y se deriva tenant + perfil del usuario (canal 'web'), sin
//     `telegram_user_id`. Es lo que permite fotografiar un albarán desde la
//     propia pantalla de Recepciones (y la hoja desde Cierres), y que un obrador
//     que no es el de la clave del bot (p. ej. el de demo) reciba fotos.
//
// POST y body:
//   {
//     tipo_documento: 'albaran' | 'ticket_mercadona' | 'etiqueta_mercadona' | 'hoja_jornada',
//     telegram_user_id: number,       // SOLO flujo bot: operador (perfil via identidades_telegram)
//     imagen_base64:    string,       // bytes de la foto en base64 (sin prefijo data:)
//     media_type?:      'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf',
//     fecha?:           'YYYY-MM-DD',  // solo hoja_jornada: fecha del cierre (def: hoy Madrid)
//     recepcion_id?:    string,        // solo Mercadona: borrador ya abierto (2ª+ foto)
//     idempotency_key?: string         // file_unique_id de Telegram; si falta, hash de la foto
//   }
//   El tipo lo declara el flujo, nunca lo adivina el modelo (T06 §2).
//
// Idempotencia (migración 011): un reenvío de la misma foto (reentrega del
// update de Telegram o doble envío) NO crea un segundo borrador. La clave es el
// file_unique_id de Telegram o, en su defecto, el hash del contenido. Ante un
// reenvío se DEVUELVE el borrador existente con su extracción ya guardada, en el
// MISMO formato que un éxito normal (transparente para el bot) + `idempotente:true`.
//
// Devuelve { recepcion_id?|cierre_id?, foto_id?, storage_path, extraccion,
// metadatos, persistido }. La extracción JAMÁS confirma nada: deja borradores.
// `metadatos.tokens` lleva el uso real de tokens del modelo (ver _shared/uso.ts).
// ============================================================

import Anthropic from 'npm:@anthropic-ai/sdk'
import { Ajv2020 } from 'npm:ajv/dist/2020.js'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { CONFIG, PROMPTS, SCHEMAS } from '../_shared/extraccion.gen.ts'
import { avisar, conSentry } from '../_shared/sentry.ts'
import { componerPrompt } from '../_shared/prompt-extraccion.ts'
import { conCors } from '../_shared/cors.ts'
import { modoDemo, respuestaDemo } from '../_shared/demo.ts'
import { sumarUsos, type UsoBruto } from '../_shared/uso.ts'

type Tipo = 'albaran' | 'ticket_mercadona' | 'etiqueta_mercadona' | 'hoja_jornada'

const SCHEMA_POR_TIPO: Record<Tipo, string> = {
  albaran: 'albaran.v0',
  ticket_mercadona: 'ticket-mercadona.v0',
  etiqueta_mercadona: 'etiqueta-mercadona.v0',
  hoja_jornada: 'hoja-jornada.v0',
}

const EXT_POR_MEDIA: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
}

const ajv = new Ajv2020({ allErrors: true, strict: false })
ajv.addSchema(SCHEMAS['comunes.v0'] as object, 'comunes.v0.json')

function jsonError(codigo: string, mensaje: string, status = 400): Response {
  return new Response(JSON.stringify({ error: `${codigo}: ${mensaje}` }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function sha256hex(texto: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto))
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// Extrae el primer objeto JSON de la respuesta del modelo (tolera vallas ``` pese al prompt).
function parsearJson(texto: string): unknown {
  const limpio = texto.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '')
  return JSON.parse(limpio)
}

// Runtime de Supabase Edge: mantiene viva la función hasta que acaba la promesa.
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void }

Deno.serve(conCors(conSentry('extraer-documento', async (req) => {
  const inicioPeticion = Date.now()
  if (req.method !== 'POST') return jsonError('metodo_invalido', 'usa POST', 405)

  // Demo pública: sin clave de IA, aviso claro antes de comprobar credenciales y antes de crear
  // nada (ver _shared/demo.ts). Así la web de la demo ve el aviso y no un 401.
  if (modoDemo()) return respuestaDemo('codigo')

  const apiKey = req.headers.get('x-trz-api-key')
  const authHeader = req.headers.get('Authorization')
  if (!apiKey && !authHeader?.startsWith('Bearer ')) {
    return jsonError('sin_api_key', 'falta la cabecera x-trz-api-key (bot) o Authorization Bearer (web)', 401)
  }

  let body: {
    tipo_documento?: Tipo
    telegram_user_id?: number
    imagen_base64?: string
    media_type?: string
    fecha?: string
    recepcion_id?: string
    idempotency_key?: string
    // 'fondo' (solo web): responder al crear el borrador y leer en segundo plano
    modo?: 'fondo'
  }
  try {
    body = await req.json()
  } catch {
    return jsonError('body_invalido', 'el body no es JSON')
  }

  const tipo = body.tipo_documento
  if (!tipo || !(tipo in SCHEMA_POR_TIPO)) {
    return jsonError('tipo_invalido', 'tipo_documento debe ser albaran, ticket_mercadona, etiqueta_mercadona o hoja_jornada')
  }
  if (!body.imagen_base64) return jsonError('sin_imagen', 'falta imagen_base64 (los bytes de la foto)')
  // Solo el bot necesita decir quién es: la web ya lo dice con su sesión.
  if (apiKey && !body.telegram_user_id) {
    return jsonError('sin_operador', 'falta telegram_user_id para saber quién opera (auditoría)')
  }
  const mediaType = body.media_type ?? 'image/jpeg'
  const ext = EXT_POR_MEDIA[mediaType]
  if (!ext) return jsonError('media_type_invalido', `media_type no soportado: ${mediaType}`)

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // 1) autenticación: bot (api_key) o web (JWT) → tenant + perfil + canal.
  //    La clave manda sobre el JWT: si llegan las dos, es una llamada del bot.
  let tenantId: string
  let perfilId: string
  let canal: 'bot' | 'web' | 'sistema'
  if (apiKey) {
    const { data: ctx, error: errCtx } = await supabase.rpc('srv_resolver_api_key', {
      p_key_hash: await sha256hex(apiKey),
      p_telegram_user_id: body.telegram_user_id,
    })
    if (errCtx) return jsonError('api_key_invalida', errCtx.message.replace(/^api_key_invalida:\s*/, ''), 401)
    if (!ctx.perfil_id) return jsonError('sin_perfil', 'no se pudo resolver el perfil del operador', 401)
    tenantId = ctx.tenant_id
    perfilId = ctx.perfil_id
    canal = ctx.cliente === 'bot' ? 'bot' : 'sistema'
  } else {
    // Flujo web: verificar el JWT de la sesión y derivar el perfil del usuario.
    const anon = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!)
    const { data: userData, error: errUser } = await anon.auth.getUser(authHeader!.slice(7))
    if (errUser || !userData?.user) return jsonError('sin_sesion', 'sesión no válida', 401)
    const { data: perfil } = await supabase
      .from('perfiles').select('id, tenant_id').eq('user_id', userData.user.id).eq('activo', true).single()
    if (!perfil) return jsonError('sin_perfil', 'el usuario no tiene perfil activo en ningún obrador', 401)
    tenantId = perfil.tenant_id as string
    perfilId = perfil.id as string
    canal = 'web'
  }

  // 2) subir la foto al bucket privado `fotos` bajo el prefijo de tenant (RLS
  //    ve {tenant}/... — con service_role la escritura salta RLS pero respeta
  //    la convención de ruta para que la web del tenant pueda leerla).
  let bytes: Uint8Array
  try {
    bytes = base64ToBytes(body.imagen_base64)
  } catch {
    return jsonError('imagen_invalida', 'imagen_base64 no es base64 válido')
  }
  const storagePath = `${tenantId}/${tipo}/${crypto.randomUUID()}.${ext}`
  const { error: errUp } = await supabase.storage.from('fotos').upload(storagePath, bytes, {
    contentType: mediaType,
    upsert: false,
  })
  if (errUp) return jsonError('storage_fallida', `no se pudo subir la foto: ${errUp.message}`, 500)

  // Clave de idempotencia: file_unique_id de Telegram si el bot lo manda (estable
  // por foto); si no, el hash del contenido (mismos bytes ⇒ misma clave).
  //
  // Solo el BOT necesita el hash por defecto (reentrega del update de Telegram).
  // En la web repetir la misma foto es una acción deliberada —volver a subir el
  // mismo archivo tras confirmar o descartar el borrador anterior—, y con el hash
  // devolvería aquel borrador ya cerrado en vez de crear uno nuevo. La doble
  // pulsación la evita el propio botón (deshabilitado mientras sube).
  const idemKey =
    body.idempotency_key ?? (canal === 'web' ? crypto.randomUUID() : await sha256hex(body.imagen_base64))

  // 3) crear/localizar el borrador y fijar el objetivo de la extracción
  let objetivoTipo: 'recepcion' | 'recepcion_foto' | 'cierre'
  let objetivoId: string
  let idempotente = false // reenvío: el borrador ya existía con esta clave
  const salida: Record<string, unknown> = { storage_path: storagePath }
  try {
    if (tipo === 'albaran') {
      const { data, error } = await supabase.rpc('srv_crear_borrador_recepcion', {
        p_tenant: tenantId, p_perfil: perfilId,
        p_tipo: 'albaran', p_foto_path: storagePath, p_canal: canal, p_idempotency_key: idemKey,
      })
      if (error) throw error
      objetivoTipo = 'recepcion'; objetivoId = data.recepcion_id
      salida.recepcion_id = objetivoId
      idempotente = data.idempotente === true
    } else if (tipo === 'hoja_jornada') {
      const { data, error } = await supabase.rpc('srv_crear_borrador_cierre', {
        p_tenant: tenantId, p_perfil: perfilId,
        p_foto_path: storagePath, p_fecha: body.fecha ?? null, p_canal: canal, p_idempotency_key: idemKey,
      })
      if (error) throw error
      objetivoTipo = 'cierre'; objetivoId = data.cierre_id
      salida.cierre_id = objetivoId; salida.fecha = data.fecha
      idempotente = data.idempotente === true
    } else {
      // Mercadona (ticket/etiqueta): contenedor persistente multi-foto (T65).
      let recepcionId = body.recepcion_id
      if (!recepcionId) {
        const { data, error } = await supabase.rpc('srv_crear_borrador_recepcion', {
          p_tenant: tenantId, p_perfil: perfilId,
          p_tipo: 'ticket_mercadona', p_foto_path: null, p_canal: canal,
        })
        if (error) throw error
        recepcionId = data.recepcion_id
      }
      const fotoTipo = tipo === 'ticket_mercadona' ? 'ticket' : 'etiqueta'
      const { data: foto, error: errFoto } = await supabase.rpc('srv_anadir_foto_mercadona', {
        p_tenant: tenantId, p_perfil: perfilId,
        p_recepcion_id: recepcionId, p_tipo: fotoTipo,
        p_storage_path: storagePath, p_canal: canal,
      })
      if (errFoto) throw errFoto
      objetivoTipo = 'recepcion_foto'; objetivoId = foto.foto_id
      salida.recepcion_id = recepcionId; salida.foto_id = objetivoId
    }
  } catch (e) {
    // El error de una RPC de supabase-js NO es `instanceof Error` (es un objeto
    // {message, code, …}): con String(e) la web enseñaba «[object Object]» en
    // vez de, p. ej., «cierre_ya_existe: …» (visto el 23-sep-2026).
    const msg = e instanceof Error ? e.message : (e as { message?: string })?.message ?? String(e)
    return jsonError('borrador_fallido', msg, 400)
  }

  // Reenvío detectado: el borrador ya existía con esta clave. No re-subimos ni
  // re-extraemos; quitamos la copia recién subida (huérfana) y devolvemos el
  // borrador existente con su extracción, en el MISMO formato que un éxito normal
  // (transparente para el bot) + idempotente:true. Así N reenvíos = 1 borrador.
  if (idempotente) {
    await supabase.storage.from('fotos').remove([storagePath]).catch(() => {})
    if (objetivoTipo === 'recepcion') {
      const { data: r } = await supabase
        .from('recepciones').select('foto_path, extraccion_bruta').eq('id', objetivoId).single()
      const { count } = await supabase
        .from('recepcion_lineas').select('id', { count: 'exact', head: true }).eq('recepcion_id', objetivoId)
      const sobre = (r?.extraccion_bruta as Record<string, unknown>) ?? {}
      return new Response(JSON.stringify({
        recepcion_id: objetivoId, storage_path: r?.foto_path ?? null, ...sobre,
        persistido: { objetivo: 'recepcion', id: objetivoId, lineas: count ?? 0 }, idempotente: true,
      }), { headers: { 'content-type': 'application/json' } })
    }
    // cierre
    const { data: c } = await supabase
      .from('cierres_dia').select('foto_path, fecha, extraccion_bruta').eq('id', objetivoId).single()
    const sobre = (c?.extraccion_bruta as Record<string, unknown>) ?? {}
    return new Response(JSON.stringify({
      cierre_id: objetivoId, fecha: c?.fecha ?? null, storage_path: c?.foto_path ?? null, ...sobre,
      persistido: { objetivo: 'cierre', id: objetivoId }, idempotente: true,
    }), { headers: { 'content-type': 'application/json' } })
  }

  // 4) visión LLM + validación Ajv con un único reintento (T06 §3.6)
  const modelo = Deno.env.get('EXTRACCION_MODELO') ?? CONFIG.MODELO_POR_DEFECTO
  // Modo rápido (mismo modelo, más tokens/s, doble de precio): solo con el secret.
  const rapido = Deno.env.get('EXTRACCION_RAPIDA') === '1'
  const anthropic = new Anthropic({ apiKey: Deno.env.get('ANTHROPIC_API_KEY')! })
  const tipoDoc: Tipo = tipo // el estrechamiento no llega a las funciones anidadas
  const nombreSchema = SCHEMA_POR_TIPO[tipoDoc]
  const validar = ajv.compile(SCHEMAS[nombreSchema] as object)
  const prompt = componerPrompt(nombreSchema, tipo)

  // El PDF no es imagen para el bloque `image`; en v0 la extracción por visión
  // asume foto. (Los PDF de recetas/fichas son T36/F3, otro pipeline.)
  const fuente =
    mediaType === 'application/pdf'
      ? ({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: body.imagen_base64 } } as unknown as Anthropic.ContentBlockParam)
      : ({ type: 'image', source: { type: 'base64', media_type: mediaType as 'image/jpeg' | 'image/png' | 'image/webp', data: body.imagen_base64 } } as Anthropic.ContentBlockParam)

  // Una llamada al modelo. En modo rápido, si el modo rápido no está disponible
  // (429 de su cupo propio, beta caída) se repite en modo normal: la lectura
  // nunca falla por el modo rápido, solo va más lenta.
  async function llamarModelo(mensajes: Anthropic.MessageParam[]): Promise<{ r: Anthropic.Message; velocidad: string }> {
    const params = { model: modelo, max_tokens: CONFIG.MAX_TOKENS_EXTRACCION, messages: mensajes }
    if (rapido) {
      try {
        const r = await anthropic.beta.messages.create(
          { ...params, speed: 'fast', betas: ['fast-mode-2026-02-01'] } as Parameters<typeof anthropic.beta.messages.create>[0],
          { maxRetries: 0 },
        ) as unknown as Anthropic.Message & { usage: { speed?: string } }
        return { r, velocidad: r.usage.speed ?? 'fast' }
      } catch (e) {
        if (!(e instanceof Anthropic.APIError)) throw e
        // cae al modo normal
      }
    }
    return { r: await anthropic.messages.create(params), velocidad: 'standard' }
  }

  // Extrae y valida. Devuelve el sobre, o el error del modelo si no respondió.
  async function extraer(): Promise<{ sobre: Record<string, unknown>; valida: boolean; errorModelo?: string }> {
    const inicio = Date.now()
    let intentos = 0
    let extraccion: unknown = null
    let valida = false
    let ultimoError = ''
    const usos: UsoBruto[] = [] // tokens de cada llamada al modelo (coste medido, no estimado)
    const velocidades: string[] = []
    const mensajes: Anthropic.MessageParam[] = [
      { role: 'user', content: [fuente, { type: 'text', text: prompt }] },
    ]
    while (intentos <= CONFIG.REINTENTOS_VALIDACION && !valida) {
      intentos += 1
      let respuesta: Anthropic.Message
      try {
        const res = await llamarModelo(mensajes)
        respuesta = res.r
        velocidades.push(res.velocidad)
      } catch (e) {
        return { sobre: {}, valida: false, errorModelo: e instanceof Error ? e.message : String(e) }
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
    // 5) sobre de metadatos (T06 §4.7) — el bruto se persiste SIEMPRE, valide o no
    const sobre = {
      extraccion,
      metadatos: {
        modelo,
        prompt_version: CONFIG.prompt_versions[tipoDoc],
        schema_version: CONFIG.schema_versions[tipoDoc],
        timestamp: new Date().toISOString(),
        duracion_ms: Date.now() - inicio,
        duracion_total_ms: Date.now() - inicioPeticion,
        intentos,
        velocidad: velocidades,
        tokens: sumarUsos(usos),
        valida,
        ...(valida ? {} : { error_validacion: ultimoError }),
      },
    }
    return { sobre, valida }
  }

  const guardar = (sobre: Record<string, unknown>) =>
    supabase.rpc('srv_guardar_extraccion', {
      p_tenant: tenantId,
      p_perfil: perfilId,
      p_objetivo: objetivoTipo,
      p_id: objetivoId,
      p_sobre: sobre,
      p_canal: canal,
    })

  // Modo fondo (solo web, albarán y hoja de jornada): se responde en cuanto hay
  // borrador y la lectura sigue en segundo plano. La web abre el borrador con
  // «Leyendo…» y lo relee hasta que llega `extraccion_bruta`. Por eso aquí se
  // guarda SIEMPRE algo, también si el modelo no responde: un borrador sin
  // sobre se lee como «sigue leyendo». El bot sigue en síncrono.
  const modoFondo = canal === 'web' && body.modo === 'fondo' && objetivoTipo !== 'recepcion_foto'
  if (modoFondo) {
    const trabajo = (async () => {
      const res = await extraer()
      const sobre = res.errorModelo
        ? {
          extraccion: {},
          metadatos: {
            modelo, timestamp: new Date().toISOString(), duracion_total_ms: Date.now() - inicioPeticion,
            valida: false, error_validacion: `modelo_no_disponible: ${res.errorModelo}`,
          },
        }
        : res.sobre
      const { error } = await guardar(sobre)
      // `recepcion_no_borrador`: la persona confirmó o descartó antes de que
      // acabara la lectura. No es un fallo.
      if (error && !/no_borrador/.test(error.message)) {
        await avisar('extraer-documento', 'no se pudo guardar la lectura en segundo plano', { objetivoTipo, objetivoId, error: error.message })
      } else if (res.errorModelo) {
        await avisar('extraer-documento', 'el modelo de visión no respondió (modo fondo)', { objetivoTipo, objetivoId, error: res.errorModelo })
      }
    })().catch((e) => avisar('extraer-documento', 'fallo en la lectura en segundo plano', { objetivoTipo, objetivoId, error: String(e) }))
    EdgeRuntime.waitUntil(trabajo)
    return new Response(JSON.stringify({ ...salida, estado: 'leyendo' }), {
      status: 202, headers: { 'content-type': 'application/json' },
    })
  }

  const res = await extraer()
  if (res.errorModelo) {
    return jsonError('modelo_no_disponible', `fallo llamando al modelo de visión: ${res.errorModelo}`, 502)
  }
  const { sobre, valida } = res
  const { data: guardado, error: errGuardar } = await guardar(sobre)
  if (errGuardar) return jsonError('persistencia_fallida', errGuardar.message, 500)

  const cuerpo = { ...salida, ...sobre, persistido: guardado }
  if (!valida) {
    const intentos = (sobre.metadatos as { intentos: number }).intentos
    return new Response(
      JSON.stringify({ ...cuerpo, error: `extraccion_invalida: el modelo no produjo un JSON válido tras ${intentos} intento(s)` }),
      { status: 422, headers: { 'content-type': 'application/json' } },
    )
  }
  return new Response(JSON.stringify(cuerpo), { headers: { 'content-type': 'application/json' } })
})))

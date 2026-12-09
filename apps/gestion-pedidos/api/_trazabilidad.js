// ─── Cliente de la API de Trazabilidad Vynia (Edge Function Supabase) ───
//
// El bot de Telegram (obrador_alertas_bot) es CLIENTE de la nueva API de
// trazabilidad. NO reescribe nada del bot: solo añade esta "connection string"
// (una api_key estática + una llamada HTTP a la Edge Function de extracción).
//
// Contrato acordado (2026-07-08): el bot NO sube la foto a Storage — la Edge
// Function lo hace TODO del lado servidor. Una SOLA llamada con los bytes de la
// foto (base64). El bot NUNCA usa la service_role: solo su TRAZABILIDAD_API_KEY,
// que viaja en la cabecera `x-trz-api-key`.
//
// Auth: API key estática en la env var TRAZABILIDAD_API_KEY (Sensitive en Vercel,
// Production + Preview; requiere redeploy — las Sensitive no se aplican en
// caliente). Ver README / .env.example.
//
// Degradación graceful (patrón _sumup.js / _notify.js): si falta la key,
// `extraerDocumento` devuelve null y loguea `trz.skipped` — el consumidor omite
// el paso sin romper el flujo del bot. Prefijo `_` → no cuenta como función
// serverless.
//
// ─── Uso (cuando se cablee el flujo de foto del webhook, PASO POSTERIOR) ───
//
//   import { extraerDocumento } from "./_trazabilidad.js";
//
//   const buf = await tgFileToBuffer(best.file_id);          // Buffer de Telegram
//   const res = await extraerDocumento({
//     tipo_documento: "albaran",                              // lo declara el FLUJO, no el modelo
//     telegram_user_id: msg.from.id,                          // obligatorio (auditoría)
//     imagen_base64: buf.toString("base64"),                  // sin prefijo data:
//     media_type: "image/jpeg",                               // opcional (default jpeg)
//     recepcion_id: "<uuid>",                                 // opcional, según el flujo
//   });
//   if (res === null)      → API no configurada (sin key): omitir/avisar
//   if (res.ok)            → res.recepcion_id | res.cierre_id, res.storage_path,
//                            res.extraccion, res.metadatos, res.persistido
//   else                  → res.mensaje ya viene listo para enviar a Telegram
//                            (res.status, res.error para logging/diagnóstico)

const TRZ_FUNCTIONS_BASE = "https://xxxxxxxxxxxxxxxxxxxx.supabase.co/functions/v1";
const TRZ_URL = `${TRZ_FUNCTIONS_BASE}/extraer-documento`;
const TRZ_RECETA_URL = `${TRZ_FUNCTIONS_BASE}/extraer-receta`;
const TRZ_INFORME_URL = `${TRZ_FUNCTIONS_BASE}/informe-dia`;
const TRZ_ALTA_URL = `${TRZ_FUNCTIONS_BASE}/alta-rapida`;
const TRZ_SYNC_URL = `${TRZ_FUNCTIONS_BASE}/sync-pedidos`;

// La extracción con visión puede tardar 15–60 s. Timeout generoso holgado dentro
// del maxDuration=300 de la función webhook (vercel.json).
const TRZ_TIMEOUT_MS = 120000;

export const TIPOS_DOCUMENTO = ["albaran", "ticket_mercadona", "etiqueta_mercadona", "hoja_jornada"];

// FIX-95: «ese día ya tiene cierre» es un RESULTADO DE NEGOCIO, no una avería.
// La Edge Function lo devuelve como 400 `borrador_fallido: cierre_ya_existe: …`
// (lo lanza un `raise exception` de la BD, así que el código viaja en el MENSAJE,
// no en el código de error) — por eso se mira en los dos sitios.
// Texto ÚNICO para Elena: lo usan este módulo y `handleCierreDoc` del webhook,
// para que no haya dos redacciones del mismo caso divergiendo con el tiempo.
export const MSG_CIERRE_YA_EXISTE =
  "Ese día ya está cerrado. Si quieres repetir la foto, primero hay que descartar el cierre: avisa a Javi.";

export function esCierreYaExiste(codigo, mensaje) {
  return String(codigo || "").includes("cierre_ya_existe") || String(mensaje || "").includes("cierre_ya_existe");
}

// FIX-96: el mensaje dice QUÉ DÍA está cerrado. El error de la Edge Function ya
// trae la fecha («el día 2026-10-15 ya tiene cierre; …»), así que no hay que
// pedirla a nadie: basta con no tirarla. Importa porque desde FIX-95 este caso
// ya NO abre issue en Sentry (solo `console.warn` en `reportarRechazo`), así que
// si el OCR lee mal la fecha de la hoja —marzo por mayo, el error que originó la
// pantalla de correcciones— Elena ve «ese día ya está cerrado» sin saber de qué
// día habla nadie, y el aviso se queda mudo para todos.
// Global a propósito: si el primer candidato del mensaje no es una fecha real
// («(cierre 1234-56-78) el día 2026-10-15…»), se sigue buscando en vez de
// rendirse y perder la buena. Hoy el `raise exception` de la Edge Function
// trae una sola fecha, así que no ocurre; cuesta un carácter que siga sin
// ocurrir el día que alguien añada contexto al mensaje.
// ⚠ Esto solo funciona con `DateStyle = ISO` en el servidor de Supabase: el
// `%` de un `date` sale en otro formato con otro DateStyle, y entonces degrada
// al texto genérico — sin daño, pero mudo.
const RX_FECHA_ISO = /(\d{4})-(\d{2})-(\d{2})/g;

export function fechaDeCierreExistente(mensaje) {
  for (const [, a, mes, d] of String(mensaje || "").matchAll(RX_FECHA_ISO)) {
    const fecha = new Date(Date.UTC(+a, +mes - 1, +d));
    // Una fecha imposible («2026-02-31») la normaliza Date a otro día: no se
    // inventa una que la Edge Function no dijo.
    if (fecha.getUTCFullYear() === +a && fecha.getUTCMonth() === +mes - 1 && fecha.getUTCDate() === +d) {
      return `${d}/${mes}/${a}`;
    }
  }
  return null;
}

export function msgCierreYaExiste(mensaje) {
  const dia = fechaDeCierreExistente(mensaje);
  if (!dia) return MSG_CIERRE_YA_EXISTE;
  return `El día ${dia} ya está cerrado. Si quieres repetir la foto, primero hay que descartar ese cierre: avisa a Javi.`;
}

// Mensajes claros para Telegram según el código de error de la API.
function mensajeParaTelegram(codigo, mensaje, status) {
  // FIX-96: el CÓDIGO tipado manda sobre lo que diga el texto. Antes
  // `cierre_ya_existe` se miraba ANTES del switch, así que un 401
  // `telegram_desconocido` cuyo mensaje mencionara un cierre acababa diciéndole
  // a alguien que no está dado de alta que «ese día ya está cerrado» — el
  // consejo equivocado, y encima tapando el alta que sí hay que pedirle a Javi.
  switch (codigo) {
    case "telegram_desconocido":
      return "Tu usuario de Telegram no está dado de alta en trazabilidad. Avisa a Javi para que te añada.";
    case "extraccion_invalida":
      return "No he podido leer bien el documento. He guardado el borrador para que Javi lo revise a mano.";
    case "foto_no_encontrada":
      return "No encuentro la foto en el sistema. Vuelve a enviármela, por favor.";
    default:
      break;
  }
  if (esCierreYaExiste(codigo, mensaje)) return msgCierreYaExiste(mensaje);
  if (status === 401) return "La trazabilidad rechazó la credencial (api_key o perfil). Avisa a Javi.";
  if (status === 502) return "El modelo de extracción no está disponible ahora mismo. Inténtalo en un minuto.";
  return `No he podido procesar el documento (${mensaje || codigo || "error desconocido"}).`;
}

// Extrae { codigo, mensaje } de un cuerpo de error { error: "codigo: mensaje" }.
import { logError } from "./_notion.js";

// FIX-85: los rechazos de la Edge Function van a Sentry SALVO los que son
// resultados de negocio que el bot ya le cuenta al usuario — 422 (foto ilegible,
// borrador guardado para revision) y telegram_desconocido (usuario sin alta).
// Todo lo demas (401 por key mala, 404, 5xx...) es una averia de integracion.
// FIX-95: cierre_ya_existe se suma a la lista. Abria una issue de Sentry
// (VYNIA-GESTION-PEDIDOS-1W) cada vez que alguien repetia la foto de un dia ya
// cerrado, que es un uso normal del bot y no una averia: ruido en el triaje.
function reportarRechazo(fields) {
  // FIX-96: el silencio de `cierre_ya_existe` se acota al caso real —el 400 con
  // `borrador_fallido` que lanza la BD— en vez de a cualquier respuesta cuyo
  // texto contenga la cadena. Es poco probable que un 500 de infraestructura
  // arrastrara el texto del `raise`, pero decidir por coincidencia de texto que
  // algo NO va a Sentry, en el canal cuya razón de ser es que los silencios se
  // vean, es exactamente lo que no conviene dejar ancho.
  const esNegocio = fields.status === 422
    || fields.codigo === "telegram_desconocido"
    || (fields.status === 400 && fields.codigo === "borrador_fallido"
        && esCierreYaExiste(fields.codigo, fields.message))
    || fields.codigo === "cierre_ya_existe";
  if (esNegocio) {
    console.warn(JSON.stringify({ event: "trz.rejected", ...fields }));
    return;
  }
  const { message, ...rest } = fields;
  logError("trz.rejected", new Error(`${fields.codigo}: ${message || ""} (HTTP ${fields.status})`), rest);
}

function parseError(data) {
  const raw = String(data?.error || "").trim();
  const idx = raw.indexOf(":");
  if (idx === -1) return { codigo: raw || "error", mensaje: "" };
  return { codigo: raw.slice(0, idx).trim(), mensaje: raw.slice(idx + 1).trim() };
}

/**
 * Envía una foto de documento a la Edge Function de extracción de trazabilidad.
 *
 * @param {object} args
 * @param {"albaran"|"ticket_mercadona"|"etiqueta_mercadona"|"hoja_jornada"} args.tipo_documento
 *        Tipo de documento — lo DECLARA el flujo del bot, no lo adivina el modelo.
 * @param {number} args.telegram_user_id  Id numérico de quien envía la foto (obligatorio, auditoría).
 * @param {string} args.imagen_base64      Bytes de la foto en base64 (sin prefijo `data:`).
 * @param {string} [args.media_type="image/jpeg"]
 * @param {string} [args.fecha]            Opcional (se omite del body si undefined). Para `hoja_jornada`, sin fecha la función usa el día operativo (Europe/Madrid).
 * @param {string} [args.recepcion_id]     Opcional (se omite del body si undefined).
 * @param {string} [args.idempotency_key]  Opcional (se omite si undefined). = `file_unique_id` de Telegram; evita duplicar el borrador ante un reenvío.
 * @returns {Promise<null | object>}
 *   - `null` si falta TRAZABILIDAD_API_KEY (degradación graceful).
 *   - Éxito (200): `{ ok: true, recepcion_id?|cierre_id?, foto_id?, storage_path, extraccion, metadatos, persistido }`.
 *   - Error (400/401/404/422/500/502): `{ ok: false, status, error: "codigo: mensaje", codigo, mensaje }`
 *     donde `mensaje` ya es texto listo para Telegram. En 422 el borrador quedó
 *     guardado del lado servidor (deriva a revisión de Javi) y se incluye además
 *     el sobre `{ extraccion, metadatos, persistido }`.
 */
export async function extraerDocumento({
  tipo_documento,
  telegram_user_id,
  imagen_base64,
  media_type = "image/jpeg",
  fecha,
  recepcion_id,
  idempotency_key,
}) {
  const key = process.env.TRAZABILIDAD_API_KEY;
  if (!key) {
    logError("trz.skipped", new Error("TRAZABILIDAD_API_KEY no configurada"));
    return null;
  }

  const body = { tipo_documento, telegram_user_id, imagen_base64, media_type };
  if (fecha !== undefined) body.fecha = fecha;
  if (recepcion_id !== undefined) body.recepcion_id = recepcion_id;
  // idempotency_key (= file_unique_id de Telegram) evita que un reenvío del mismo
  // fichero duplique el borrador (albarán o cierre del día).
  if (idempotency_key !== undefined) body.idempotency_key = idempotency_key;

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TRZ_TIMEOUT_MS);
  let resp, data;
  try {
    resp = await fetch(TRZ_URL, {
      method: "POST",
      headers: { "x-trz-api-key": key, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    data = await resp.json().catch(() => ({}));
  } catch (err) {
    clearTimeout(t);
    const abortado = err?.name === "AbortError";
    logError("trz.error", abortado ? new Error("timeout") : err, { tipo_documento });
    return {
      ok: false,
      status: abortado ? 504 : 502,
      error: abortado ? "timeout: la extracción tardó demasiado" : `red: ${err?.message || "fallo de red"}`,
      codigo: abortado ? "timeout" : "red",
      mensaje: abortado
        ? "La extracción tardó demasiado. Inténtalo de nuevo, por favor."
        : "No he podido contactar con la trazabilidad. Inténtalo en un minuto.",
    };
  }
  clearTimeout(t);

  // Éxito: la Edge Function devuelve el sobre { extraccion, metadatos, persistido }
  // + identificadores del borrador creado/actualizado.
  if (resp.status === 200) {
    return { ok: true, ...data };
  }

  // 422: extracción inválida — el borrador QUEDÓ guardado (persistido) para que
  // Javi lo revise; devolvemos el sobre además del error.
  const { codigo, mensaje } = parseError(data);
  reportarRechazo({ status: resp.status, codigo, message: mensaje });
  return {
    ok: false,
    status: resp.status,
    error: data?.error || `${codigo}: ${mensaje}`,
    codigo,
    mensaje: mensajeParaTelegram(codigo, mensaje, resp.status),
    ...(resp.status === 422 ? { extraccion: data?.extraccion, metadatos: data?.metadatos, persistido: data?.persistido } : {}),
  };
}

/**
 * Envía el PDF de una receta a la Edge Function de extracción de recetas
 * (`extraer-receta`). Mismo patrón/cabeceras que `extraerDocumento`, distinto
 * endpoint y body. La función acepta al bot por `x-trz-api-key` (camino del bot)
 * y a la web por JWT; aquí vamos por el camino del bot.
 *
 * @param {object} args
 * @param {number} args.telegram_user_id  Id numérico de quien envía el PDF (obligatorio, auditoría).
 * @param {string} args.pdf_base64        Bytes del PDF en base64 (sin prefijo `data:`).
 * @returns {Promise<null | object>}
 *   - `null` si falta TRAZABILIDAD_API_KEY (degradación graceful).
 *   - Éxito (200): `{ ok: true, extraccion, ... }`.
 *   - Error (400/401/404/422/500/502): `{ ok: false, status, error, codigo, mensaje }`.
 */
export async function extraerReceta({ telegram_user_id, pdf_base64 }) {
  const key = process.env.TRAZABILIDAD_API_KEY;
  if (!key) {
    logError("trz.skipped", new Error("TRAZABILIDAD_API_KEY no configurada"), { fn: "extraer-receta" });
    return null;
  }

  const body = { telegram_user_id, pdf_base64 };

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TRZ_TIMEOUT_MS);
  let resp, data;
  try {
    resp = await fetch(TRZ_RECETA_URL, {
      method: "POST",
      headers: { "x-trz-api-key": key, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    data = await resp.json().catch(() => ({}));
  } catch (err) {
    clearTimeout(t);
    const abortado = err?.name === "AbortError";
    logError("trz.error", abortado ? new Error("timeout") : err, { fn: "extraer-receta" });
    return {
      ok: false,
      status: abortado ? 504 : 502,
      error: abortado ? "timeout: la extracción tardó demasiado" : `red: ${err?.message || "fallo de red"}`,
      codigo: abortado ? "timeout" : "red",
      mensaje: abortado
        ? "La extracción tardó demasiado. Inténtalo de nuevo, por favor."
        : "No he podido contactar con la trazabilidad. Inténtalo en un minuto.",
    };
  }
  clearTimeout(t);

  if (resp.status === 200) {
    return { ok: true, ...data };
  }

  const { codigo, mensaje } = parseError(data);
  reportarRechazo({ fn: "extraer-receta", status: resp.status, codigo, message: mensaje });
  return {
    ok: false,
    status: resp.status,
    error: data?.error || `${codigo}: ${mensaje}`,
    codigo,
    mensaje: mensajeParaTelegram(codigo, mensaje, resp.status),
    ...(resp.status === 422 ? { extraccion: data?.extraccion, metadatos: data?.metadatos, persistido: data?.persistido } : {}),
  };
}

/**
 * Pide el informe del día a la Edge Function `informe-dia`. Mismas cabeceras que
 * `extraerDocumento` (camino del bot, `x-trz-api-key`). El `texto` de la respuesta
 * ya viene formateado para Telegram (producciones con lote interno, recepciones,
 * huecos, estado fijado/sin fijar). Con `fijar:true` congela un snapshot inmutable.
 *
 * @param {object} args
 * @param {number} args.telegram_user_id  Id de quien pide el informe (obligatorio, auditoría).
 * @param {string} [args.fecha]           `YYYY-MM-DD`. Se omite del body si undefined → día operativo (Europe/Madrid).
 * @param {boolean} [args.fijar=false]    true → congela el informe (snapshot vN inmutable).
 * @returns {Promise<null | object>}
 *   - `null` si falta TRAZABILIDAD_API_KEY (degradación graceful).
 *   - Éxito (200): `{ ok: true, fecha, texto, informe }`.
 *   - Error: `{ ok: false, status, error, codigo, mensaje }`.
 */
export async function informeDia({ telegram_user_id, fecha, fijar = false }) {
  const key = process.env.TRAZABILIDAD_API_KEY;
  if (!key) {
    logError("trz.skipped", new Error("TRAZABILIDAD_API_KEY no configurada"), { fn: "informe-dia" });
    return null;
  }

  const body = { telegram_user_id, fijar: !!fijar };
  if (fecha !== undefined) body.fecha = fecha;

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TRZ_TIMEOUT_MS);
  let resp, data;
  try {
    resp = await fetch(TRZ_INFORME_URL, {
      method: "POST",
      headers: { "x-trz-api-key": key, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    data = await resp.json().catch(() => ({}));
  } catch (err) {
    clearTimeout(t);
    const abortado = err?.name === "AbortError";
    logError("trz.error", abortado ? new Error("timeout") : err, { fn: "informe-dia" });
    return {
      ok: false,
      status: abortado ? 504 : 502,
      error: abortado ? "timeout" : `red: ${err?.message || "fallo de red"}`,
      codigo: abortado ? "timeout" : "red",
      mensaje: "No pude sacar el informe, inténtalo de nuevo.",
    };
  }
  clearTimeout(t);

  if (resp.status === 200) {
    return { ok: true, ...data };
  }

  const { codigo, mensaje } = parseError(data);
  reportarRechazo({ fn: "informe-dia", status: resp.status, codigo, message: mensaje });
  return {
    ok: false,
    status: resp.status,
    error: data?.error || `${codigo}: ${mensaje}`,
    codigo,
    mensaje: codigo === "telegram_desconocido"
      ? mensajeParaTelegram(codigo, mensaje, resp.status)
      : "No pude sacar el informe, inténtalo de nuevo.",
  };
}

/**
 * Alta rápida de un ingrediente o proveedor en el catálogo de trazabilidad
 * (Edge Function `alta-rapida`). Mismas cabeceras que el resto (camino del bot,
 * `x-trz-api-key`). El alta la confirma el humano con un botón antes de llamar.
 *
 * @param {object} args
 * @param {number} args.telegram_user_id  Id de quien crea el alta (obligatorio, auditoría).
 * @param {"ingrediente"|"proveedor"} args.tipo
 * @param {string} args.nombre            Nombre del ingrediente/proveedor (ya sin el marcador ❄).
 * @param {boolean} [args.refrigerado=false]  Solo relevante para ingredientes.
 * @returns {Promise<null | object>}
 *   - `null` si falta TRAZABILIDAD_API_KEY (degradación graceful).
 *   - Éxito (200): `{ ok: true, texto, ... }` — `texto` ya viene listo para Telegram
 *     (incluye el recordatorio de completar alérgenos en la web).
 *   - Error: `{ ok: false, status, error, codigo, mensaje }` donde `mensaje` es la
 *     parte del error tras «codigo: », en español claro.
 */
export async function altaRapida({ telegram_user_id, tipo, nombre, refrigerado = false }) {
  const key = process.env.TRAZABILIDAD_API_KEY;
  if (!key) {
    logError("trz.skipped", new Error("TRAZABILIDAD_API_KEY no configurada"), { fn: "alta-rapida" });
    return null;
  }

  const body = { telegram_user_id, tipo, nombre, refrigerado: !!refrigerado };

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TRZ_TIMEOUT_MS);
  let resp, data;
  try {
    resp = await fetch(TRZ_ALTA_URL, {
      method: "POST",
      headers: { "x-trz-api-key": key, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    data = await resp.json().catch(() => ({}));
  } catch (err) {
    clearTimeout(t);
    const abortado = err?.name === "AbortError";
    logError("trz.error", abortado ? new Error("timeout") : err, { fn: "alta-rapida", tipo });
    return {
      ok: false,
      status: abortado ? 504 : 502,
      error: abortado ? "timeout" : `red: ${err?.message || "fallo de red"}`,
      codigo: abortado ? "timeout" : "red",
      mensaje: abortado
        ? "El alta tardó demasiado. Inténtalo de nuevo, por favor."
        : "No he podido contactar con la trazabilidad. Inténtalo en un minuto.",
    };
  }
  clearTimeout(t);

  if (resp.status === 200) {
    return { ok: true, ...data };
  }

  // ok:false → devolvemos SOLO la parte del mensaje tras «codigo: » (español
  // claro), salvo telegram_desconocido que tiene su aviso propio.
  const { codigo, mensaje } = parseError(data);
  reportarRechazo({ fn: "alta-rapida", tipo, status: resp.status, codigo, message: mensaje });
  return {
    ok: false,
    status: resp.status,
    error: data?.error || `${codigo}: ${mensaje}`,
    codigo,
    mensaje: codigo === "telegram_desconocido"
      ? mensajeParaTelegram(codigo, mensaje, resp.status)
      : (mensaje || `No pude crear el ${tipo}.`),
  };
}

/**
 * Dispara la sincronización de pedidos de la trazabilidad (Edge Function
 * `sync-pedidos`). Fire-and-forget: se llama tras confirmarse un cierre para que
 * la web recalcule; si falla, NO se molesta a la usuaria. Mismas cabeceras que
 * el resto (camino del bot, `x-trz-api-key`).
 *
 * @param {object} args
 * @param {string} args.disparo  Origen del disparo (ej. "bot_cierre").
 * @returns {Promise<boolean>}   true si respondió 200; false en cualquier otro caso (nunca lanza).
 */
export async function syncPedidos({ disparo }) {
  const key = process.env.TRAZABILIDAD_API_KEY;
  if (!key) {
    logError("trz.skipped", new Error("TRAZABILIDAD_API_KEY no configurada"), { fn: "sync-pedidos" });
    return false;
  }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TRZ_TIMEOUT_MS);
  try {
    const resp = await fetch(TRZ_SYNC_URL, {
      method: "POST",
      headers: { "x-trz-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({ disparo }),
      signal: ctrl.signal,
    });
    clearTimeout(t);
    if (!resp.ok) {
      logError("trz.sync_failed", new Error(`sync-pedidos respondio ${resp.status}`), { disparo, status: resp.status });
      return false;
    }
    console.log(JSON.stringify({ event: "trz.sync_ok", disparo }));
    return true;
  } catch (err) {
    clearTimeout(t);
    logError("trz.sync_error", err, { disparo });
    return false;
  }
}

import { delay, PROP_FECHA_CREACION, loadCatalog, logError, fetchWithOverloadRetry, OVERLOAD_STATUSES, normalizeTel } from "./_notion.js";
import { flushSentry, captureHumanReport, sentryIssueUrl, resolverIssue, marcarAvisoEnviado } from "./_sentry.js";
import {
  findOrCreateCliente, createPedidoPageRaw, createRegistrosBatch,
  cambiarEstadoDualWrite, marcarPagado, verificarRegistrosDiferido,
} from "./_pedidos-write.js";
import { verifyAuth, isValidCronSecret } from "./_auth.js";
import { notifyTelegram, esc } from "./_notify.js";
import { seenBefore } from "./_idempotency.js";
import { timingSafeEqualStr, tgCall, tgSend, tgFileToBuffer, transcribeVoice, TG_USERS, VYNIA_GROUP_ID, botUserId } from "./_telegram.js";
import { runAnalystAgent } from "./_bot-analyst.js";
import {
  madridToday, addDays, queryPedidosFecha, queryProduccionFecha, findPedidoByNum,
  resolveClienteExistente, queryClienteByTelefono, normalizeName,
  mencionaKilo, formatoNormalDe, tokensProducto,
  ventasProductosRango, querySurplusFecha, waLink, fmtEUR,
  queryClientesActividad,
  queryHorarioSemana, madridBdDayIndex,
  queryPedidosHistorico, queryClientesAltas,
  BOT_ORDER_MARKER,
  tablaDiasProximos, parseNombreDia, proximoDiaSemana,
  searchClientesByName,
} from "./_queries.js";
import { computeDormidos, fmtDormidosMsg, computeMetricasCEO, fmtMetricasMsg, fmtHorarioSemanaMsg, splitMananaTarde, CORTE_MANANA_TARDE_HHMM } from "./_briefs.js";
import { cajaSumUp, cajaSumUpRango } from "./_sumup.js";
import { diasEntre, proximoPaseTriaje } from "./_dates.js";
import { extraerDocumento, extraerReceta, informeDia, altaRapida, syncPedidos, esCierreYaExiste, msgCierreYaExiste } from "./_trazabilidad.js";
import { SHORT_ID_RE, construirAvisoResuelto } from "./_resuelto-trailer.js";
import {
  nuevoIdBorrador, candidatosCatalogo, cantidadValida, opcionesFecha, siguientePaso,
  limpiarRef, parcial, combinarLineas, textoPregunta, textoEdicion, textoCambiarProducto,
  tecladoPregunta, tecladoEdicion, tecladoCambiarProducto, tecladoFechas, tecladoDimelo,
  RX_BOTON_BORRADOR, aplicarBoton, aplicarTextoBorrador, esFechaISO,
} from "./_bot-borrador.js";
import { anotarEvento } from "./_bot-metricas.js";
import { registrarRespuesta, avisarSiHayPreguntaAbierta, getDb as getPreguntasDb } from "./_preguntas_elena.js";

// ─── Bot conversacional de Telegram (FEAT-56 + FEAT-58) ───
//
// Interfaz de consulta e introduccion de datos via el bot obrador_alertas_bot:
//   - Consultas (texto o nota de voz): pedidos / facturacion / produccion por fecha
//   - Crear pedidos: texto, voz o FOTO (captura de WhatsApp, vision Claude)
//   - Cambiar estado / marcar pagado: "marca el 2458 como recogido"
//   - Confirmaciones con botones inline ✅/❌ (callback_query) — tambien vale
//     responder "ok"/"no" al mensaje del bot (fallback)
//
// Flujo voz: getFile → download OGG → Groq Whisper (STT) → mismo pipeline que texto.
// Flujo crear: parse con Claude Haiku → resumen + linea "ref:" (pedido en base64url)
//   → boton ✅ (o reply "ok") → se decodifica la ref del mensaje del bot y se crea.
//   Cero estado en servidor (sobrevive cold starts, auditable en el propio chat).
//
// Seguridad:
//   - Header `x-telegram-bot-api-secret-token` == TELEGRAM_WEBHOOK_SECRET (timing-safe)
//   - Allow-list: grupo Vynia — Alertas o chats privados de usuarios autorizados.
//     Privados NO autorizados: aviso al grupo con el user_id (onboarding) + dedupe warm
//   - Ruta de setup (GET ?setup=1) con auth dual CRON_SECRET / JWT Supabase.
//     Registra allowed_updates ["message","callback_query"] + setMyCommands
//
// La relation Pedidos de los registros creados queda cubierta por el cron
// nocturno reconcile-orphans (INC-007).

const ALLOWED_GROUP_ID = VYNIA_GROUP_ID; // grupo «VynIA» (= "Vynia — Alertas")
// FIX-86: derivada de TG_USERS (fuente unica en _telegram.js). Elena ya esta
// registrada (verificado contra Trazabilidad), asi que el chat privado le
// funciona a los dos. Para dar de alta a alguien: TG_USERS, no aqui.
const ALLOWED_USER_IDS = Object.values(TG_USERS);
const REF_PREFIX = "ref:";

// FEAT-90: /fallo — quien puede reportar averias al sistema de observabilidad.
// Allow-list PROPIA (mas estricta que la del bot): solo Javi y Elena; a
// cualquier otro miembro del grupo se le ignora en silencio.
export const FALLO_REPORTERS = {
  [TG_USERS.JAVI]: "Javi",
  [TG_USERS.ELENA]: "Elena",
};
export const FALLO_USAGE =
  "Escribe /fallo seguido de lo que has visto. Ej.: /fallo las tarjetas salen sin nombre de producto";
// FEAT-99: el acuse ya no es una constante. Antes decia «Javi tiene el aviso y
// el sistema lo esta mirando» aunque Sentry no hubiera recibido nada. Ahora:
// si no se registro, NO promete; si se registro, dice cuando lo mira el triaje
// (helper puro `proximoPaseTriaje`, cron documentado en `_dates.js`).
export const FALLO_NO_REGISTRADO =
  "⚠️ No he podido registrar el aviso. Díselo a Javi directamente.";
export function falloAck(ahora = new Date()) {
  const { hora, manana } = proximoPaseTriaje(ahora);
  const cuando = manana ? `mañana a las ${hora}` : `a las ${hora}`;
  return `✅ Recibido. El sistema lo mira ${cuando} (hora de Madrid) y te aviso por aquí en cuanto lo haya visto. Si puedes, añade una captura en otro mensaje.`;
}

// Convierte un /fallo en una issue de Sentry (tag reporte.humano, fingerprint
// unico por message_id) y confirma en el chat. Devuelve true si el mensaje era
// un /fallo (procesado O ignorado) — el caller corta ahi. v1: solo el texto del
// comando; las fotos posteriores no se procesan. `send` inyectable para tests.
export async function handleFalloCommand(msg, chatId, send = tgSend) {
  const m = /^\/fallo(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec((msg.text || msg.caption || "").trim());
  if (!m) return false;
  const nombre = FALLO_REPORTERS[msg.from?.id];
  if (!nombre) return true; // no autorizado para reportar → silencio
  const texto = (m[1] || "").trim();
  if (!texto) {
    await send(chatId, FALLO_USAGE, msg.message_id);
    return true;
  }
  const capturado = await captureHumanReport({
    nombre, texto, chatId,
    messageId: msg.message_id,
    username: msg.from?.username || null,
  });
  // Flush ANTES de responder: Vercel puede congelar el proceso al responder y
  // dejar el evento sin salir (mismo patron que los catch de los crons).
  const enviado = await flushSentry();
  // FEAT-99: solo se promete si Sentry lo recibio (ambos devuelven true).
  const registrado = capturado === true && enviado === true;
  await send(chatId, registrado ? falloAck() : FALLO_NO_REGISTRADO, msg.message_id);
  return true;
}

// FEAT-91: /resuelto — cierra el bucle que /fallo dejaba abierto (Elena
// reporta, el bot dice "recibido" y nunca se entera de que se arreglo).
// SOLO Javi: es quien mergea y verifica el deploy en produccion, y el
// requisito duro es que el aviso NUNCA salga antes de que el fix este
// desplegado de verdad — restringiendo el disparo a quien comprueba el
// deploy, ese requisito se cumple por construccion (no hace falta que el
// codigo intente adivinar si algo esta "realmente" desplegado).
const RESUELTO_REPORTERS = { [TG_USERS.JAVI]: "Javi" };
// FIX-73: el sufijo de un short id de Sentry NO es numerico — Sentry lo
// numera en base36 (0-9 y luego A-Z), asi que a partir de la issue #10 el
// sufijo pasa a tener letras. Secuencia real de esta organizacion (verificada
// via API): …7, 8, 9, A, B, C, D… Exigir solo digitos (bug real, encontrado
// probando en produccion con VYNIA-GESTION-PEDIDOS-D) dejaba /resuelto roto
// para todas las issues a partir de la 10ª. El sufijo puede tener mas de un
// caracter segun crezca el proyecto (ej. "-1A" en base36 tras la Z), y el
// usuario puede escribirlo en minusculas desde el movil — se acepta
// cualquier caso aqui y se normaliza a mayusculas antes de usarlo (la API de
// Sentry espera el short id tal cual lo genera, en mayusculas).
// FEAT-96: `SHORT_ID_RE` vive en `_resuelto-trailer.js` (lo comparten este
// comando, el endpoint post-deploy y el script del CI); se importa arriba.
export const RESUELTO_USAGE =
  "Escribe /resuelto seguido del ID de Sentry (ej. VYNIA-GESTION-PEDIDOS-7) y la explicación de 2 líneas para el grupo, en lenguaje de Elena. Ej.: /resuelto VYNIA-GESTION-PEDIDOS-7 Ya está arreglado lo de la harina de mijo: el sistema no la encontraba porque estaba escrita distinto en el catálogo. Ya puedes registrar la entrada con normalidad.";
const RESUELTO_ID_INVALIDO =
  "Ese ID no parece de Sentry (algo como VYNIA-GESTION-PEDIDOS-7, el número corto que aparece en la issue).";
const RESUELTO_FALLO_ENVIO =
  "⚠️ No he podido enviar el aviso al grupo (Telegram falló). Reinténtalo o avísalo a mano — no des el fallo por comunicado.";

// Convierte "/resuelto <SHORT-ID> <explicacion>" en un aviso al grupo de
// Telegram Y, ademas (FEAT-93), en el cierre de la issue en Sentry — el
// mecanismo automatico de Sentry ("Fixes <SHORT-ID>" en el commit) no
// funciona en esta organizacion (verificado 13-ago-2026: la issue -A lo
// llevaba en el commit y siguio abierta 17h). El texto del aviso lo escribe
// SIEMPRE quien resuelve (Javi) — el bot es mensajero, no redactor: NUNCA
// genera el "que se ha hecho y por que" solo. `send`, `notify` y `resolve`
// inyectables para tests. Devuelve true si el mensaje era un /resuelto
// (procesado, con error de formato, o ignorado por no-autorizado) — el
// caller corta ahi, igual que handleFalloCommand.
//
// El cierre en Sentry es un AÑADIDO, no un requisito: si falla (token
// ausente, API caida, ID que no existe) el aviso al grupo se envia igual y
// la confirmacion a Javi dice la verdad — nunca "cerrada" si no se cerro.
// FIX-92: tras enviar, deja el marcador «aviso enviado» en la issue (`marcar`,
// inyectable) — es la clave de idempotencia del aviso automatico post-deploy;
// sin el, el siguiente push que arrastre el commit con trailer reenviaria.
export async function handleResueltoCommand(msg, chatId, send = tgSend, notify = notifyTelegram, resolve = resolverIssue, marcar = marcarAvisoEnviado) {
  const m = /^\/resuelto(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec((msg.text || msg.caption || "").trim());
  if (!m) return false;
  if (!RESUELTO_REPORTERS[msg.from?.id]) return true; // no autorizado → silencio total

  const rest = (m[1] || "").trim();
  const partes = /^(\S+)\s+([\s\S]+)$/.exec(rest);
  if (!partes) {
    await send(chatId, RESUELTO_USAGE, msg.message_id);
    return true;
  }
  const [, shortIdRaw, explicacion] = partes;
  if (!SHORT_ID_RE.test(shortIdRaw)) {
    await send(chatId, `${RESUELTO_ID_INVALIDO}\n\n${RESUELTO_USAGE}`, msg.message_id);
    return true;
  }
  const shortId = shortIdRaw.toUpperCase();

  // FEAT-96: la cadena la construye `_resuelto-trailer.js` para que el aviso
  // automatico post-deploy sea byte a byte el mismo que este (test cruzado).
  const aviso = construirAvisoResuelto(shortId, explicacion, { esc, sentryIssueUrl });
  const resultado = await notify(aviso);
  if (!resultado?.ok) {
    await send(chatId, RESUELTO_FALLO_ENVIO, msg.message_id);
    return true;
  }

  const marca = await marcar(shortId, "/resuelto");
  const cierre = await resolve(shortId);
  let confirmacion = cierre?.ok
    ? `✅ Aviso enviado al grupo (${shortId}). Issue cerrada en Sentry.`
    : `✅ Aviso enviado al grupo (${shortId}). ⚠️ No pude cerrar la issue en Sentry (${cierre?.reason || "motivo desconocido"}) — ciérrala a mano.`;
  if (marca?.ok && marca.yaEstaba) confirmacion += ` ℹ️ Ojo: esta issue ya tenía un aviso enviado antes (marcador en sus comentarios).`;
  else if (!marca?.ok) confirmacion += ` ⚠️ No pude dejar el marcador «aviso enviado» en la issue (${marca?.reason || "motivo desconocido"}): si el CI vuelve a leer el commit del fix, podría reenviar el aviso.`;
  await send(chatId, confirmacion, msg.message_id);
  return true;
}

// Memoria conversacional de corto plazo por chat (best-effort: vive en la
// instancia warm de la lambda; se pierde en cold start — suficiente para
// follow-ups tipo "Belen es el nombre" segundos despues de una pregunta).
const CONTEXT_TTL_MS = 10 * 60 * 1000;
const _chatContext = new Map(); // chatId → { user, bot, ts }
const _unauthNotified = new Set(); // user ids ya avisados al grupo (warm, best-effort)
const _unauthWindow = []; // timestamps de avisos recientes — cap 3/hora anti-spam

// Idempotencia (Fase 3 auditoria): dos capas warm (update_id + refHash) para
// que un reintento de Telegram o un doble-tap no dupliquen el pedido. La logica
// (seenBefore) vive en _idempotency.js — testeable de forma aislada.
const _seenUpdates = new Map();  // update_id → ts — corta reintregas de Telegram
const _createdRefs = new Map();  // refHash → ts — corta doble-tap en ✅ (mismo pedido)

function getChatContext(chatId) {
  const ctx = _chatContext.get(chatId);
  if (!ctx || Date.now() - ctx.ts > CONTEXT_TTL_MS) return null;
  return ctx;
}

function setChatContext(chatId, userText, botText) {
  _chatContext.set(chatId, {
    user: String(userText || "").slice(0, 300),
    bot: String(botText || "").slice(0, 300),
    ts: Date.now(),
    // FIX-63b: pedido PARCIAL pendiente (multi-turno) — se preserva entre
    // turnos hasta que se complete/limpie. Best-effort warm; el ref oculto en
    // el mensaje del bot es la copia robusta (sobrevive cold start via reply).
    pending: _chatContext.get(chatId)?.pending || null,
    vivos: _chatContext.get(chatId)?.vivos || null, // FEAT-98: todos los borradores a medias del chat
  });
  // Poda simple para no crecer sin limite
  if (_chatContext.size > 50) {
    const oldest = [..._chatContext.entries()].sort((a, b) => a[1].ts - b[1].ts)[0];
    if (oldest) _chatContext.delete(oldest[0]);
  }
}

// Guarda el pedido parcial pendiente del chat (FIX-63b). `pending` es el
// borrador de la ÚLTIMA pregunta que hizo el bot: es el único que puede
// recibir una respuesta SIN citar (en un chat, lo que se escribe sin citar
// contesta a lo último que se preguntó). FEAT-98: con los botones puede haber
// varios a medias a la vez (dos pantallazos seguidos); se apuntan en `vivos`
// solo para avisar en la pregunta de que hay otro más arriba — a esos se les
// contesta con sus botones o citando su mensaje. Best-effort warm.
function setPendingOrder(chatId, partial) {
  const prev = _chatContext.get(chatId) || { user: "", bot: "", ts: Date.now() };
  const ahora = Date.now();
  // Poda (revisión N4): fuera los que ya caducaron.
  const vivos = new Map([...(prev.vivos || [])].filter(([, p]) => ahora - p._ts <= CONTEXT_TTL_MS));
  if (partial) vivos.set(partial._d || "sin-id", { ...partial, _ts: ahora });
  // «La última pregunta» es la del mensaje MÁS RECIENTE, no la última que se
  // tocó (revisión H2): pulsar un botón de un pedido de más arriba edita SU
  // mensaje, que sigue estando arriba — no le quita el turno a la pregunta de
  // abajo. Los message_id de Telegram crecen dentro de un chat.
  const otro = prev.pending && partial && (prev.pending._d || "sin-id") !== (partial._d || "sin-id") ? prev.pending : null;
  const masViejo = otro && otro._m && partial._m && partial._m < otro._m && ahora - (otro._ts || 0) <= CONTEXT_TTL_MS;
  _chatContext.set(chatId, { ...prev, pending: masViejo ? otro : (partial ? { ...partial, _ts: ahora } : null), vivos, ts: ahora });
}
// La conversación pasó a otro pedido (revisión H1): lo escrito sin citar ya no
// va al que esperaba respuesta. Sigue en `vivos` (sus botones y citarlo valen).
function soltarPendiente(chatId) {
  const prev = _chatContext.get(chatId);
  if (prev?.pending) _chatContext.set(chatId, { ...prev, pending: null });
}
// Quita UN borrador (completo, descartado o consumido) sin tocar los demás:
// completar A con un botón ya no vacía el pendiente de B. Y si el que se
// cierra era el pendiente, NO se promueve otro más viejo (revisión N1: un
// pedido abandonado volvía a recibir lo que se escribía después y salía una
// tarjeta con productos de los dos).
function cerrarBorradorWarm(chatId, d) {
  const prev = _chatContext.get(chatId);
  if (!prev) return;
  const clave = d || "sin-id";
  const vivos = new Map(prev.vivos || []);
  vivos.delete(clave);
  const pending = prev.pending && (prev.pending._d || "sin-id") === clave ? null : prev.pending;
  _chatContext.set(chatId, { ...prev, pending, vivos });
}
function borradoresVivos(chatId) {
  const ctx = getChatContext(chatId);
  if (!ctx?.vivos) return [];
  const ahora = Date.now();
  return [...ctx.vivos.values()].filter((p) => ahora - p._ts <= CONTEXT_TTL_MS);
}
// ─── Flujo de trazabilidad: recepción de albaranes (FEAT-79) ───
// Flag one-shot por USUARIO (from.id) "esperando foto de albarán": lo activa el
// comando /albaran y lo consume la siguiente foto/documento de esa persona. Warm
// best-effort (mismo patrón que _chatContext): si hay cold start entre /albaran y
// la foto, la foto cae al parser de pedidos como siempre. TTL 10 min. El flag es
// por PERSONA (no por chat) porque en el grupo varias personas comparten chatId y
// el telegram_user_id de la Edge Function es el de quien envía la foto.
const AWAITING_ALBARAN_TTL_MS = 10 * 60 * 1000;
const _awaitingAlbaran = new Map(); // from.id → ts

function setAwaitingAlbaran(userId) {
  if (userId != null) _awaitingAlbaran.set(userId, Date.now());
}
function isAwaitingAlbaran(userId) {
  const ts = _awaitingAlbaran.get(userId);
  if (!ts) return false;
  if (Date.now() - ts > AWAITING_ALBARAN_TTL_MS) { _awaitingAlbaran.delete(userId); return false; }
  return true;
}
function clearAwaitingAlbaran(userId) { _awaitingAlbaran.delete(userId); }

// Tipos MIME que acepta la Edge Function de extracción. Enviar el albarán como
// DOCUMENTO (archivo sin comprimir) preserva los números de lote pequeños que
// Telegram destroza al recomprimir una `photo` a ~1280px — crítico para la
// precisión de la extracción con visión.
const ALBARAN_MIMES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

// Extrae el fichero de albarán del mensaje: documento (sin recompresión, ideal) o
// foto (recomprimida por Telegram, media_type jpeg). Devuelve { file_id,
// media_type }, { unsupported: true } (documento de tipo no soportado) o null si
// el mensaje no trae ni documento ni foto.
export function pickAlbaranFile(msg) {
  if (msg?.document) {
    const mt = msg.document.mime_type || "";
    if (ALBARAN_MIMES.includes(mt)) return { file_id: msg.document.file_id, file_unique_id: msg.document.file_unique_id, media_type: mt };
    return { unsupported: true };
  }
  if (Array.isArray(msg?.photo) && msg.photo.length > 0) {
    const best = msg.photo[msg.photo.length - 1];
    return { file_id: best.file_id, file_unique_id: best.file_unique_id, media_type: "image/jpeg" };
  }
  return null;
}

// La hoja de fin de jornada (/cierre, tipo_documento hoja_jornada) admite lo
// mismo que un albarán: foto o documento (imagen/PDF). Mismo picker.
export const pickCierreFile = pickAlbaranFile;

// ─── Flujo de trazabilidad: cierre del día / hoja de fin de jornada (FEAT-81) ───
const _awaitingCierre = new Map(); // from.id → ts

function setAwaitingCierre(userId) {
  if (userId != null) _awaitingCierre.set(userId, Date.now());
}
function isAwaitingCierre(userId) {
  const ts = _awaitingCierre.get(userId);
  if (!ts) return false;
  if (Date.now() - ts > AWAITING_ALBARAN_TTL_MS) { _awaitingCierre.delete(userId); return false; }
  return true;
}
function clearAwaitingCierre(userId) { _awaitingCierre.delete(userId); }

// ─── Flujo de trazabilidad: recetas en PDF (FEAT-80) ───
// Mismo patrón que albaranes: flag one-shot por usuario que activa /receta y
// consume el siguiente PDF (message.document, application/pdf) de esa persona.
const _awaitingReceta = new Map(); // from.id → ts

function setAwaitingReceta(userId) {
  if (userId != null) _awaitingReceta.set(userId, Date.now());
}
function isAwaitingReceta(userId) {
  const ts = _awaitingReceta.get(userId);
  if (!ts) return false;
  if (Date.now() - ts > AWAITING_ALBARAN_TTL_MS) { _awaitingReceta.delete(userId); return false; }
  return true;
}
function clearAwaitingReceta(userId) { _awaitingReceta.delete(userId); }

// La receta debe llegar como DOCUMENTO PDF (no como foto). Devuelve { file_id },
// { unsupported: true } (documento no-PDF), o null si no trae documento.
export function pickRecetaFile(msg) {
  if (msg?.document) {
    if (msg.document.mime_type === "application/pdf") return { file_id: msg.document.file_id };
    return { unsupported: true };
  }
  return null;
}

// ─── Enrutado de foto por CAPTION / mensaje citado (mejora #1) ───
// Bug real: Elena mandó una foto con el pie «Este es el cierre del día 10 de
// julio» y el bot respondió "No te he entendido". Si una foto/documento trae un
// pie de texto (o cita) que menciona el tipo de documento, la enrutamos a Traza
// SIN necesitar el comando previo. Devuelve "cierre" | "albaran" | null.
export function rutaTrazaPorCaption(texto) {
  const t = normalizeName(texto); // minúsculas + sin acentos (de _queries.js)
  if (!t) return null;
  // Cierre / hoja de fin de jornada (se comprueba primero: "cierre" es inequívoco)
  if (/\bcierre\b|\bjornada\b|fin de dia|fin del dia/.test(t)) return "cierre";
  // Albarán / recepción / pedido de proveedor
  if (/\balbaran\b|\brecepcion\b|pedido de proveedor|pedidos de proveedor/.test(t)) return "albaran";
  return null;
}

// Foto sin caption reconocible y que NO parece un pedido → se guarda su
// descriptor (warm, TTL 10 min) mientras la usuaria decide si es albarán o
// cierre con los botones. Best-effort: en cold start el callback pide reenviar.
const _pendingTrzPhoto = new Map(); // `${chatId}:${msgId}` → { file_id, file_unique_id, media_type, fromId, ts }

function setPendingTrzPhoto(chatId, msgId, file) {
  _pendingTrzPhoto.set(`${chatId}:${msgId}`, { ...file, ts: Date.now() });
  if (_pendingTrzPhoto.size > 50) {
    const oldest = [..._pendingTrzPhoto.entries()].sort((a, b) => a[1].ts - b[1].ts)[0];
    if (oldest) _pendingTrzPhoto.delete(oldest[0]);
  }
}
function getPendingTrzPhoto(chatId, msgId) {
  const k = `${chatId}:${msgId}`;
  const v = _pendingTrzPhoto.get(k);
  if (!v) return null;
  if (Date.now() - v.ts > AWAITING_ALBARAN_TTL_MS) { _pendingTrzPhoto.delete(k); return null; }
  _pendingTrzPhoto.delete(k); // one-shot
  return v;
}

// ─── Alta rápida de ingrediente/proveedor (mejora #2) ───
// Flag one-shot por usuario para capturar el NOMBRE cuando /ingrediente o
// /proveedor llegan sin texto. Mismo patrón warm que los flags de trazabilidad.
const _awaitingAlta = new Map(); // from.id → { tipo, ts }

function setAwaitingAlta(userId, tipo) {
  if (userId != null) _awaitingAlta.set(userId, { tipo, ts: Date.now() });
}
function getAwaitingAlta(userId) {
  const v = _awaitingAlta.get(userId);
  if (!v) return null;
  if (Date.now() - v.ts > AWAITING_ALBARAN_TTL_MS) { _awaitingAlta.delete(userId); return null; }
  return v;
}
function clearAwaitingAlta(userId) { _awaitingAlta.delete(userId); }

// ─── Nota manual del pedido (petición de Elena) ───
// El bot ya no autocompleta las notas con lo que dice el cliente. En la
// confirmación se ofrece «Añadir nota»; al pulsarlo se guarda el pedido (ref)
// aquí y el SIGUIENTE mensaje de esa persona se toma como la nota. Warm
// one-shot por usuario, mismo patrón que _awaitingAlta.
const _awaitingNota = new Map(); // from.id → { ref, ts }
function setAwaitingNota(userId, ref) { if (userId != null) _awaitingNota.set(userId, { ref, ts: Date.now() }); }
function getAwaitingNota(userId) {
  const v = _awaitingNota.get(userId);
  if (!v) return null;
  if (Date.now() - v.ts > AWAITING_ALBARAN_TTL_MS) { _awaitingNota.delete(userId); return null; }
  return v;
}
function clearAwaitingNota(userId) { _awaitingNota.delete(userId); }

// ─── «✍️ Otro (dímelo)» de un producto o una cantidad (FEAT-98) ───
// Tras pulsar ✍️ en una pregunta de producto/cantidad (o en «cambiar producto»
// del modo corregir), el SIGUIENTE texto o audio de esa persona EN ESE CHAT se
// aplica de forma determinista (matchCatalogo, sin IA) a la línea que se
// estaba preguntando. Warm one-shot por usuario, mismo patrón que la nota. Si
// hay cold start en medio, el mensaje del bot lleva el borrador parcial y
// responder con reply lo recupera por el merge de siempre (FIX-63b).
const _awaitingTextoBorrador = new Map(); // from.id → { chatId, ref, modo, msgId, ts }
function setAwaitingTextoBorrador(userId, v) { if (userId != null) _awaitingTextoBorrador.set(userId, { ...v, ts: Date.now() }); }
function getAwaitingTextoBorrador(userId) {
  const v = _awaitingTextoBorrador.get(userId);
  if (!v) return null;
  if (Date.now() - v.ts > AWAITING_ALBARAN_TTL_MS) { _awaitingTextoBorrador.delete(userId); return null; }
  return v;
}
function clearAwaitingTextoBorrador(userId) { _awaitingTextoBorrador.delete(userId); }
// Revisión R1: al descartar o crear un borrador se desarma cualquier «dímelo»
// que apunte a él — sea de quien sea (el ❌ lo puede pulsar otra persona).
// Sin esto, «✍️ Otro → ❌ → 3 bollitos» resucitaba el pedido descartado.
function desarmarTextoDeBorrador(d) {
  if (!d) return;
  for (const [uid, v] of _awaitingTextoBorrador) if (v?.ref?._d === d) _awaitingTextoBorrador.delete(uid);
}

// Quién actúa, para la medición: solo el rol, nunca el id ni el nombre.
function quienEs(from) {
  if (from?.id === TG_USERS.ELENA) return "elena";
  if (from?.id === TG_USERS.JAVI) return "javi";
  return "otro";
}

// Extrae { nombre, refrigerado } de un texto de alta. El marcador ❄ / "frio" /
// "frído" / "refrigerado" ⇒ refrigerado=true, y se quita del nombre.
export function parseAltaTexto(texto) {
  let s = String(texto || "").trim();
  let refrigerado = false;
  if (/❄|\bfr[ií]o\b|\brefrigerad[oa]\b|\bnevera\b|\bfrigo\b/i.test(s)) refrigerado = true;
  s = s
    .replace(/❄️?/g, " ")
    .replace(/\b(refrigerad[oa]|fr[ií]o|nevera|frigo)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { nombre: s, refrigerado };
}

const ESTADOS_VALIDOS = ["Sin empezar", "En preparación", "Listo para recoger", "Recogido", "No acude", "Incidencia"];

// ─── Utilidades ───
// Transporte Telegram + STT extraídos a _telegram.js (Fase 4). Aquí solo queda
// la config del bot (allow-list, comandos) y el controller.

function isChatAllowed(chat, from) {
  if (!chat) return false;
  if (chat.id === ALLOWED_GROUP_ID) return true;
  if (chat.type === "private" && ALLOWED_USER_IDS.includes(from?.id)) return true;
  return false;
}

// FIX-88 (hallazgo 5 de la auditoria del 7-sep): pertenecer al grupo autoriza
// a CONSULTAR, no a ESCRIBIR. Hasta ahora `isChatAllowed` devolvia true para
// el grupo sin mirar `from.id`: cualquiera añadido a "Vynia — Alertas" podia
// crear pedidos, cambiar estados, marcar pagado o subir albaranes. Con dos
// personas no era un agujero real, pero era el limite de autorizacion de
// verdad y no estaba escrito como tal. Ahora la escritura exige ser una
// persona de TG_USERS (la misma fuente unica de FIX-86); las consultas
// siguen abiertas a todo el grupo. Solo /fallo y /resuelto conservan sus
// allow-lists propias, mas estrictas.
export function puedeEscribir(from) {
  return ALLOWED_USER_IDS.includes(from?.id);
}
// Intents que acaban en una escritura (Notion o Trazabilidad). Las que solo
// muestran una confirmacion tambien cuentan: no tiene sentido enseñar un
// boton ✅ que luego se va a denegar.
export const WRITE_INTENTS = new Set([
  "crear_pedido", "cambiar_estado", "marcar_pagado",
  "esperar_albaran", "esperar_receta", "esperar_cierre",
  "alta_pedir_nombre", "alta_confirmar",
]);
export const WRITE_DENIED_MSG =
  "Desde el grupo solo puedo responder consultas. Crear o modificar pedidos, albaranes, cierres y altas está reservado a Javi y Elena.";
function esIntentDeEscritura(intent) {
  return WRITE_INTENTS.has(intent?.accion) || (intent?.accion === "consulta_informe" && !!intent.fijar);
}
function logWriteDenied(from, chatId, via) {
  console.log(JSON.stringify({
    event: "tg.write_denied", chatId, via,
    fromId: from?.id ?? null, nombre: [from?.first_name, from?.last_name].filter(Boolean).join(" ") || null,
  }));
}

// ─── Intent: texto libre (y opcionalmente imagen) → accion estructurada ───

// Bug real (2026-07-12, pedido de Raquel Almeida): pidiéndole al LLM que
// calculase él mismo la fecha de "el viernes" (17-jul), la calculó mal
// (sábado 18-jul). Fix determinista (FIX-66): en vez de pedirle aritmética de
// calendario, le damos una TABLA de los próximos días con su nombre — solo
// tiene que copiar la fila que toque — y además, en servidor, si dijo un día
// de la semana explícito ("dia_semana"), recalculamos la fecha con
// proximoDiaSemana y machacamos lo que haya puesto el modelo (nunca confiamos
// en que hizo bien la aritmética, con NINGÚN modelo).
function corregirFechaPorDiaSemana(intent, hoy) {
  const idx = parseNombreDia(intent?.dia_semana);
  if (idx === null) return intent;
  const corregida = proximoDiaSemana(hoy, idx);
  if (intent.fecha !== corregida) {
    console.warn(JSON.stringify({
      event: "tg.fecha_corregida", dia_semana: intent.dia_semana,
      fecha_llm: intent.fecha || null, fecha_corregida: corregida,
    }));
  }
  return { ...intent, fecha: corregida };
}

export async function classifyIntent(text, catalogNames, imageBase64, contextText) {
  const hoy = madridToday();
  const system = `Eres el asistente del obrador Vynia. Analiza el mensaje (y la imagen si la hay — suele ser una captura de WhatsApp con un pedido) y devuelve SOLO un JSON valido, sin markdown.
${contextText ? `Contexto de la conversacion (el mensaje actual puede ser una continuacion):\n${contextText}\n` : ""}
Hoy es ${hoy} (Europe/Madrid). Tabla de los proximos dias — usa esta EXACTA para "el viernes", "el lunes"... NO calcules tu el dia de la semana, copia la fecha de aqui:
${tablaDiasProximos(hoy)}
Acciones posibles:
- "consulta_pedidos": preguntan que pedidos hay (para una fecha)
- "consulta_facturacion": preguntan cuanto se FACTURA / VENDE / INGRESA / COBRA (la caja del negocio). Puede ser de UN DIA (usa fecha) o de un PERIODO/RANGO (usa desde+hasta): "esta semana", "el mes pasado", "en junio", "del 1 al 15", "este mes". [La facturacion del negocio = la caja del mostrador registrada en SumUp]
- "consulta_caja": preguntan explicitamente por la CAJA / TPV / SumUp / datafono / mostrario — lo cobrado en tienda. UN DIA (fecha) o PERIODO (desde+hasta). Equivale a consulta_facturacion (ambos = caja del mostrador en SumUp)
- "consulta_produccion": preguntan que hay que producir/hornear/preparar (para una fecha)
- "consulta_excedente": preguntan que sobra/queda disponible para vender hoy, o piden el texto para anunciar el excedente (ej: "¿que sobra hoy?", "dame el anuncio del excedente")
- "consulta_dormidos": preguntan por clientes que han dejado de venir/pedir, clientes perdidos o dormidos (ej: "¿que clientes hemos perdido?", "¿quien lleva tiempo sin pedir?")
- "consulta_horario": preguntan por el horario del obrador — de la semana, de un dia, a que hora se abre/cierra (ej: "¿que horario tenemos esta semana?", "¿a que hora abrimos el martes?", "¿el sabado abrimos?")
- "consulta_metricas": piden metricas/KPIs de negocio del mes — nuevos clientes, ticket medio, comparativas, recurrencia (ej: "dame las metricas del mes", "¿cuantos clientes nuevos llevamos?", "¿como va el mes vs el año pasado?")
- "crear_pedido": quieren registrar/apuntar un pedido nuevo (traen cliente y productos, o la imagen los contiene)
- "cambiar_estado": quieren cambiar el estado de un pedido existente (ej: "marca el 2458 como recogido"). Extrae numPedido y estado (uno de: ${ESTADOS_VALIDOS.join(", ")})
- "marcar_pagado": indican que un pedido esta pagado (ej: "el 2450 esta pagado"). Extrae numPedido
- "consulta_libre": CUALQUIER otra pregunta sobre datos del negocio — clientes ("¿cuantos pedidos tiene Rosa?"), ventas historicas ("¿cuantos bollos se vendieron el mes pasado?"), rangos, comparativas, detalle de un pedido concreto
- "ayuda": preguntan que sabe hacer el bot
- "otro": cualquier otra cosa que NO sea sobre datos del negocio
Formato: {"accion":"...","fecha":"YYYY-MM-DD o null","dia_semana":"nombre del dia en español o null","desde":"YYYY-MM-DD o null","hasta":"YYYY-MM-DD o null","cliente":"nombre o null","nombre_perfil":"nombre o null","telefono":"solo digitos o null","hora":"HH:MM o null","pagado":true/false,"notas":"string o null","numPedido":N o null,"estado":"... o null","kilo":true/false,"lineas":[{"nombre":"...","cantidad":N}]}
FORMATO 1 KG: el catalogo tiene hogazas normales y versiones de "1 kg" (el doble de precio). Si el cliente dice solo "una hogaza" / "hogaza rustica" / "hogaza de miel", usa SIEMPRE la version NORMAL (la que NO empieza por "1 kg"). Usa la de "1 kg" solo si lo pide EXPLICITAMENTE ("un kilo", "1 kg", "de kilo") y en ese caso marca "kilo":true. En cualquier otro caso "kilo":false.
Para consultas sin fecha explicita usa la fecha de hoy. Para crear_pedido sin fecha, usa null (se pedira).
NOTAS: deja "notas" SIEMPRE en null. NO copies como nota lo que dice el cliente (ni dedicatorias, ni "para las 5", ni alergias, ni nada) — la operadora añade las notas ella misma, a mano, en la confirmacion. La hora sí va en "hora" si la dan; todo lo demás que pudiera parecer nota se ignora.
"dia_semana": SOLO si el cliente menciono un dia de la semana ("el viernes", "para el sabado") pon aqui ese nombre en español (viernes, sabado...) ADEMAS de tu "fecha" — el sistema la recalcula y corrige solo, asi que no hace falta que la aritmetica sea perfecta. Deja "dia_semana" en null si dijo una fecha concreta, "mañana", "pasado mañana", "hoy", o no dijo nada de fechas.
CAPTURAS DE WHATSAPP: si la imagen es una captura de un chat, el TELEFONO del cliente suele estar en la CABECERA (arriba del todo, ej "+34 600 00 00 01"). Extraelo SIEMPRE en "telefono" (solo digitos, sin +34, ej "600000001"). El NOMBRE puede no aparecer en la captura — con el telefono basta para identificar al cliente; deja "cliente" en null si no ves un nombre claro. Si en la captura se ve un nombre de perfil o de contacto que NO es seguro que sea el del cliente (ej. "~ Mari" junto al numero), copialo tal cual en "nombre_perfil" y deja "cliente" en null; si no hay ninguno, "nombre_perfil" en null.
RANGOS: cuando la facturacion sea de un PERIODO, resuelve tu mismo desde+hasta (YYYY-MM-DD, ambos inclusive) — "esta semana" = lunes a hoy, "el mes pasado" = dia 1 a fin del mes anterior, "junio" = 2026-06-01 a 2026-06-30. Deja fecha en null si usas desde+hasta.
PRODUCTOS: en "lineas", pon en "nombre" la palabra o frase EXACTA que usa el cliente (tal cual la escribe o la dice), SIN traducirla tu al nombre del catalogo — el sistema hace ese emparejamiento despues (incluye una tabla de alias coloquiales: "mollete"→Chapata, etc). NUNCA fuerces el nombre del catalogo mas parecido si no estas seguro, y NUNCA confundas dos productos DISTINTOS del catalogo que suenan o se escriben parecido (ej: "Bollo Adolescente" y "Bollitos" son productos diferentes — si el cliente dice "bollo" no lo cambies por "bollito"/"Bollitos"). Ante la duda, copia literalmente lo que dijo el cliente.
Catalogo disponible (referencia, no la copies literal salvo que el cliente ya use ese nombre): ${catalogNames.join(" | ")}`;

  const content = [];
  if (imageBase64) {
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: imageBase64 } });
  }
  content.push({ type: "text", text: text || "Extrae el pedido de la imagen." });

  // VYNIA-GESTION-PEDIDOS-G: 529 (Claude sobrecargado) tumbaba la clasificación
  // sin reintentar y el usuario veía el Error crudo. Reintento corto ante
  // sobrecarga/indisponibilidad transitoria (429/500/503/529); si se agota,
  // degrada a un mensaje comprensible en vez de "Claude fallo: 529".
  const resp = await fetchWithOverloadRetry(() => fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 800,
      system,
      messages: [{ role: "user", content }],
    }),
  }));
  if (!resp.ok) {
    throw new Error(OVERLOAD_STATUSES.has(resp.status)
      ? "El servicio de IA está saturado ahora mismo. Prueba de nuevo en un minuto."
      : `Claude fallo: ${resp.status}`);
  }
  const data = await resp.json();
  const raw = (data.content?.[0]?.text || "").trim().replace(/^```(json)?|```$/g, "");
  return corregirFechaPorDiaSemana(parseIntentJSON(raw), hoy);
}

// El modelo (Haiku) a veces responde en PROSA ("Entiendo, apunto el pedido…") o
// envuelve el JSON en texto en vez de devolver JSON puro. Parseo robusto: intento
// directo → extraer el primer objeto {..} embebido → fallback a "otro". NUNCA
// propagar un JSON.parse crudo al usuario (bug real: "Unexpected token 'E'" que
// vio Elena, 2026-07-06).
export function parseIntentJSON(raw) {
  const s = String(raw || "").trim();
  let parsed = null;
  try { parsed = JSON.parse(s); } catch {
    // Rescate 1 (greedy): primera { hasta la ULTIMA } — cubre JSON con objetos
    // anidados. Rescate 2 (lazy): si la prosa DESPUES del JSON contiene llaves
    // ("...{fecha} si falta"), el greedy captura de mas — probar el primer
    // objeto plano. (Repaso adversarial del fix: regex greedy rompia ese caso.)
    for (const rx of [/\{[\s\S]*\}/, /\{[\s\S]*?\}/]) {
      const m = s.match(rx);
      if (m) { try { parsed = JSON.parse(m[0]); break; } catch {} }
    }
  }
  if (!parsed || typeof parsed !== "object" || !parsed.accion) {
    console.warn(JSON.stringify({ event: "tg.intent_parse_fail", raw: s.slice(0, 200) }));
    return { accion: "otro" };
  }
  return parsed;
}

// ─── Escrituras en Notion ───

async function crearPedidoNotion(ref, { fillPhone = false } = {}) {
  const { cliente, telefono, fecha, hora, pagado, notas, lineas } = ref;
  // Fase 3: find-or-create por telefono+nombre compartido (fin de duplicados);
  // fillPhone completa la ficha si existe sin telefono (autorizado con "okfill")
  const clienteRes = await findOrCreateCliente(cliente, telefono || null, { fillPhone });

  const fechaEntrega = hora ? `${fecha}T${hora}:00` : fecha;
  // Marca de origen SIEMPRE en Notas, PRIMERO (petición de Elena): el campo
  // queda "Nota creada por el bot[ · <lo que añadió Elena>]". notaUtil la quita
  // al mostrar, así que el usuario ve solo la nota real.
  const notasFinal = [BOT_ORDER_MARKER, notas ? String(notas).slice(0, 1800) : null]
    .filter(Boolean).join(" · ");
  const properties = {
    "Pedido": { title: [{ text: { content: `Pedido ${clienteRes.nombre}` } }] },
    "Fecha entrega": { date: { start: fechaEntrega } },
    [PROP_FECHA_CREACION]: { date: { start: madridToday() } },
    "Estado": { status: { name: "Sin empezar" } },
    "Pagado al reservar": { checkbox: !!pagado },
    "Clientes": { relation: [{ id: clienteRes.id }] },
    "Notas": { rich_text: [{ text: { content: notasFinal } }] },
  };
  const page = await createPedidoPageRaw(properties);

  // Delay anti-race (FIX-50) antes de crear los registros con relation al pedido
  await delay(800);

  // Camino UNICO con verify-and-repair + alerta FEAT-63 (antes el bot tenia una
  // copia SIN esas defensas — origen de INC-006/007 sin aviso). budgetMs menor
  // porque el webhook ya gasto tiempo en STT/intent/pagina.
  const batch = await createRegistrosBatch(
    page.id,
    lineas.map(l => ({ productoNombre: l.nombre, cantidad: l.cantidad })),
    { budgetMs: 45000 }
  );
  return {
    pedidoId: page.id,
    created: batch.created,
    failed: batch.failed,
    repairFailed: batch.repairFailed,
    regs: batch.regs,
    clienteExistente: !clienteRes.created,
    clienteNombre: clienteRes.nombre,
  };
}

// FEAT-89: verificación diferida DESPUÉS de avisar a Elena de que el pedido se
// creó (no degrada la UX — ella ya tiene su mensaje). Si Notion revirtió alguna
// relation (gap INC-007, caso #2550), se repara; si no se puede, se le avisa EN
// SU CHAT para que lo arregle en el momento, no cuando venga el cliente.
async function verificarYAvisar(chatId, ref, resultado) {
  try {
    const check = await verificarRegistrosDiferido(resultado.pedidoId, resultado.regs);
    if (!check.ok) {
      await tgSend(chatId,
        `⚠️ Ojo: el pedido de <b>${esc(ref.cliente || resultado.clienteNombre || "")}</b> se ha creado pero estos productos NO se han guardado bien: ${esc(check.missing.join(", "))}.\nRevísalo en la app y vuelve a añadirlos.`);
    }
  } catch { /* best-effort */ }
}

// ─── Refs de confirmacion (pedido codificado en el mensaje del bot) ───
//
// El pedido viaja codificado EN el mensaje (diseño cero-estado: al confirmar se
// decodifica y crea, sin estado en servidor). Antes iba VISIBLE como linea
// "ref:<base64>" (feo). Ahora va en un ENLACE OCULTO (<a href> con texto
// invisible): Telegram guarda la URL en message.entities, asi que se decodifica
// de ahi. Se mantiene decodeRefFromText como fallback para mensajes viejos.
const REF_URL = "https://pedidos.example.com/r/";

function encodeRef(ref) {
  return Buffer.from(JSON.stringify(ref), "utf8").toString("base64url");
}

// Enlace invisible que transporta el ref (U+2063 = separador invisible)
function refHiddenLink(ref) {
  return `<a href="${REF_URL}${encodeRef(ref)}">⁣</a>`;
}

function decodeRefFromText(text) {
  const line = (text || "").split("\n").find(l => l.trim().startsWith(REF_PREFIX));
  if (!line) return null;
  try {
    return JSON.parse(Buffer.from(line.trim().slice(REF_PREFIX.length), "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

// Decodifica el ref de un mensaje del bot: primero del enlace oculto (entities),
// luego del texto visible (fallback para mensajes anteriores a v2.33).
function decodeRefFromMessage(message) {
  for (const e of message?.entities || []) {
    if (e.type === "text_link" && typeof e.url === "string" && e.url.startsWith(REF_URL)) {
      try {
        return JSON.parse(Buffer.from(e.url.slice(REF_URL.length), "base64url").toString("utf8"));
      } catch { /* sigue al fallback */ }
    }
  }
  return decodeRefFromText(message?.text);
}

// FEAT-98 (revisión E5): un ref solo vale si el mensaje lo escribió el BOT.
// Antes, cualquiera del grupo podía publicar un mensaje con un enlace a
// pedidos.example.com/r/<base64> y, si Elena le contestaba «vale», se creaba ese
// pedido tal cual (preexistente desde FEAT-73). En un callback el mensaje es
// siempre del bot (los botones solo existen en sus mensajes); en un reply hay
// que comprobarlo. Sin token (tests) basta con `is_bot`.
function esMensajeDelBot(m) {
  if (!m?.from?.is_bot) return false;
  const id = botUserId();
  return id == null || m.from.id === id;
}
function refDeCita(msg) {
  return msg?.reply_to_message && esMensajeDelBot(msg.reply_to_message) ? decodeRefFromMessage(msg.reply_to_message) : null;
}

const RX_HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
// «9:30», «9.30», «9h30» → «09:30» (revisión R5: antes una hora sin el cero se
// tiraba en silencio). Lo que no sea una hora válida → null (sin hora).
function normalizarHora(h) {
  const m = /^(\d{1,2})[:.h](\d{2})$/i.exec(String(h || "").trim());
  if (!m) return null;
  const v = `${m[1].padStart(2, "0")}:${m[2]}`;
  return RX_HORA.test(v) ? v : null;
}

// «Ana» y «Ana García» son la misma clienta dicha de dos formas: solo se
// considera OTRA si ninguno de los dos nombres contiene las palabras del otro.
function mismoCliente(a, b) {
  const ta = normalizeName(a).split(/\s+/).filter(Boolean);
  const tb = normalizeName(b).split(/\s+/).filter(Boolean);
  return ta.every((x) => tb.includes(x)) || tb.every((x) => ta.includes(x));
}

// ─── Formateo ───


function buildCreatedMsg(ref, created, failed) {
  let reply = `✅ Pedido creado para <b>${esc(ref.cliente)}</b> (${ref.fecha}${ref.hora ? " " + ref.hora : ""}) — ${created} producto(s).`;
  if (failed.length) reply += `\n⚠️ No se pudieron añadir: ${esc(failed.join(", "))}. Revísalo en la app.`;
  // Puente WhatsApp: confirmacion prellenada para la clienta (Elena la envia desde SU WhatsApp)
  const resumen = ref.lineas.map(l => `${l.cantidad} ${l.nombre}`).join(", ");
  const link = waLink(ref.telefono, `¡Apuntado! Tu pedido de Vynia (${resumen}) estará listo el ${ref.fecha}${ref.hora ? ` a las ${ref.hora}` : ""}. ¡Gracias!`);
  if (link) reply += `\n<a href="${link}">Confirmar a ${esc(ref.cliente)} por WhatsApp 📲</a>`;
  return reply;
}

// FEAT-92 (petición de Elena vía /fallo, issue VYNIA-GESTION-PEDIDOS-A):
// separa el listado en 🌅 Mañana / 🌇 Tarde por CORTE_MANANA_TARDE_HHMM
// (criterio PROVISIONAL, ver comentario en _briefs.js). Los pedidos sin hora
// exacta van en su propio bloque, no se pierden.
export function fmtPedidosList(fecha, pedidos) {
  if (pedidos.length === 0) return `Sin pedidos para el ${fecha}.`;
  const { manana, tarde, sinHora } = splitMananaTarde(pedidos);
  const linea = p => `· ${p.numPedido ? `#${p.numPedido} ` : ""}${esc(p.cliente)}${p.hora ? ` — ${p.hora}` : ""} — ${p.estado}${p.importe ? ` — ${fmtEUR(p.importe)}` : ""}`;
  const lines = [`<b>Pedidos del ${fecha}</b> (${pedidos.length}) <i>— 🌅 mañana / 🌇 tarde, corte ${CORTE_MANANA_TARDE_HHMM} (provisional)</i>`];
  const MAX = 25;
  let shown = 0;
  const seccion = (titulo, arr) => {
    if (!arr.length) return;
    lines.push("", `<b>${titulo}</b> (${arr.length})`);
    for (const p of arr) {
      if (shown >= MAX) break;
      lines.push(linea(p));
      shown++;
    }
  };
  seccion("🌅 Mañana", manana);
  seccion("🌇 Tarde", tarde);
  seccion("Sin hora asignada", sinHora);
  if (pedidos.length > MAX) lines.push("", `… y ${pedidos.length - MAX} más`);
  return lines.join("\n");
}

const AYUDA = `<b>Que se hacer</b>
· "¿Qué pedidos hay mañana?" — lista de pedidos
· "¿Cuánto se factura hoy?" o "¿cuánto facturamos en junio / la semana pasada?" (o /facturacion, /caja) — caja del mostrador (SumUp), de un día o de un periodo
· "¿Qué hay que producir el viernes?" — unidades por producto
· "¿Qué sobra hoy?" — excedente con texto listo para tu difusión de WhatsApp
· <b>Consultas libres</b>: "¿cuántos pedidos tiene Rosa Fuertes?", "¿cuántos bollos se vendieron el mes pasado?", "¿qué lleva el pedido 2458?"
· Dictar o escribir un pedido nuevo — te pido confirmación antes de crearlo
· Reenviarme una <b>captura de WhatsApp</b> con un pedido — lo leo y te lo propongo
· Si no reconozco un producto, el cliente o me falta la fecha, te pregunto <b>con botones</b>: un toque (o dímelo por escrito o por audio, también vale)
· En la confirmación, <b>✏️ Corregir</b> cambia cantidades, productos o la fecha sin empezar de nuevo
· "Marca el 2458 como recogido" / "El 2450 está pagado" — cambios con confirmación
· "¿Qué clientes hemos perdido?" — radar de clientes dormidos con mensaje de reactivación
· "¿Qué horario tenemos esta semana?" — horario del obrador (BD Horario)
· "Dame las métricas del mes" (o /ceo) — facturación con comparativas, nuevos clientes, ticket medio, recurrencia
· Registrar un <b>albarán</b> de recepción: /albaran y me mandas la foto (mejor como archivo sin comprimir) — queda en la web para que Javi lo revise
· Subir una <b>receta</b>: /receta y me mandas el PDF — la revisas en la web (pestaña Recetas)
· Registrar el <b>cierre del día</b>: /cierre y me mandas la foto de la hoja de fin de jornada — la revisas en la web (pestaña Cierres)
· <b>Informe del día</b>: /informe (o /informe 2026-07-08 para otro día) — te lo doy formateado, con un botón para 🔒 Fijar el snapshot
· Dar de alta un <b>ingrediente</b>: /ingrediente Harina de teff ❄ (el ❄ = va refrigerado) — te pido confirmación
· Dar de alta un <b>proveedor</b>: /proveedor Molino del Sur — te pido confirmación
· También puedes mandarme una <b>foto con pie de texto</b> ("el cierre de hoy", "albarán de...") y la enruto sola
· Reportar una <b>avería</b>: /fallo las tarjetas salen sin nombre de producto — aviso a Javi y al sistema de averías
Comandos rápidos: /hoy /manana /produccion /facturacion /caja /sobra /dormidos /horario /ceo /albaran /receta /cierre /informe /ingrediente /proveedor /fallo
Puedes escribir, mandar nota de voz o foto.`;

// Teclado de confirmación del pedido. Incluye SIEMPRE el botón de nota manual
// (petición de Elena: el bot ya no autocompleta notas; ella las añade aquí).
// `guardarTel` añade el botón extra para completar la ficha del cliente sin
// teléfono. El texto del botón cambia según ya haya nota o no.
// FEAT-98: «✏️ Corregir» abre el modo corregir sobre este mismo mensaje
// (cantidades, producto, quitar línea, fecha) sin descartar el pedido.
function confirmKeyboard(ref, guardarTel = false) {
  const filaConfirmar = guardarTel
    ? [{ text: "✅ Confirmar", callback_data: "ok" }, { text: "📇 Confirmar + guardar tel", callback_data: "okfill" }]
    : [{ text: "✅ Confirmar", callback_data: "ok" }];
  return [
    filaConfirmar,
    [
      { text: ref.notas ? "🗒 Editar nota" : "📝 Añadir nota", callback_data: "nota" },
      { text: "✏️ Corregir", callback_data: "ed" },
    ],
    [{ text: "❌ Descartar", callback_data: "no" }],
  ];
}

const BIENVENIDA = `👋 <b>¡Hola! Soy el asistente del obrador Vynia.</b>
Háblame como a una persona — por texto, <b>nota de voz</b> o mandándome una <b>captura de WhatsApp</b> con un pedido.

Prueba con:
· "¿Qué pedidos hay mañana?"
· "Apunta pedido de María: 2 brownies para el sábado"
· "¿Qué sobra hoy?"

También tienes comandos rápidos en el menú (/) de aquí abajo. Escribe /ayuda cuando quieras ver todo lo que sé hacer.`;

// Comandos nativos de Telegram → intent directo, sin pasar por la IA
// (instantaneos y gratis). Registrados en Telegram via setMyCommands (setup).
const BOT_COMMANDS = [
  { command: "hoy", description: "Pedidos de hoy" },
  { command: "manana", description: "Pedidos de mañana" },
  { command: "produccion", description: "Qué hay que producir hoy" },
  { command: "facturacion", description: "Facturación (caja del mostrador) de hoy" },
  { command: "caja", description: "Caja del mostrador de hoy (SumUp)" },
  { command: "sobra", description: "Excedente disponible para vender" },
  { command: "dormidos", description: "Clientes que llevan tiempo sin pedir" },
  { command: "horario", description: "Horario de la semana" },
  { command: "ceo", description: "Métricas del mes (facturación, nuevos clientes...)" },
  { command: "albaran", description: "Registrar la foto de un albarán de recepción" },
  { command: "receta", description: "Subir el PDF de una receta para el recetario" },
  { command: "cierre", description: "Registrar la hoja de fin de jornada (producción del día)" },
  { command: "informe", description: "Ver el informe del día" },
  { command: "ingrediente", description: "Dar de alta un ingrediente nuevo" },
  { command: "proveedor", description: "Dar de alta un proveedor nuevo" },
  { command: "fallo", description: "Reportar una avería o algo que no funciona" },
  { command: "ayuda", description: "Qué sé hacer" },
];

export function commandToIntent(text) {
  const t = (text || "").trim();
  // /informe admite argumentos opcionales: "/informe", "/informe 2026-07-08",
  // "/informe fijar", "/informe fijar 2026-07-08" (orden libre).
  const inf = /^\/informe(?:@\w+)?(?:\s+(.*))?$/i.exec(t);
  if (inf) {
    let fijar = false, fecha = null;
    for (const p of (inf[1] || "").trim().split(/\s+/).filter(Boolean)) {
      if (/^fijar$/i.test(p)) fijar = true;
      else if (/^\d{4}-\d{2}-\d{2}$/.test(p)) fecha = p;
    }
    return { accion: "consulta_informe", fecha, fijar };
  }
  // /ingrediente y /proveedor admiten el nombre como argumento (con el marcador
  // ❄ opcional): "/ingrediente Harina de teff ❄". Sin texto → se pedirá el nombre.
  const alta = /^\/(ingrediente|proveedor)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(t);
  if (alta) {
    const tipo = alta[1].toLowerCase();
    const arg = (alta[2] || "").trim();
    if (!arg) return { accion: "alta_pedir_nombre", tipo };
    const { nombre, refrigerado } = parseAltaTexto(arg);
    if (!nombre) return { accion: "alta_pedir_nombre", tipo };
    return { accion: "alta_confirmar", tipo, nombre, refrigerado };
  }
  const m = /^\/([a-zA-Zñ_]+)(?:@\w+)?\s*$/.exec(t);
  if (!m) return null;
  const cmd = m[1].toLowerCase();
  const hoy = madridToday();
  const map = {
    start: { accion: "start" },
    ayuda: { accion: "ayuda" },
    help: { accion: "ayuda" },
    hoy: { accion: "consulta_pedidos", fecha: hoy },
    manana: { accion: "consulta_pedidos", fecha: addDays(hoy, 1) },
    mañana: { accion: "consulta_pedidos", fecha: addDays(hoy, 1) },
    produccion: { accion: "consulta_produccion", fecha: hoy },
    facturacion: { accion: "consulta_facturacion", fecha: hoy },
    caja: { accion: "consulta_caja", fecha: hoy },
    tpv: { accion: "consulta_caja", fecha: hoy },
    sobra: { accion: "consulta_excedente", fecha: hoy },
    dormidos: { accion: "consulta_dormidos" },
    horario: { accion: "consulta_horario" },
    ceo: { accion: "consulta_metricas" },
    metricas: { accion: "consulta_metricas" },
    albaran: { accion: "esperar_albaran" },
    receta: { accion: "esperar_receta" },
    cierre: { accion: "esperar_cierre" },
  };
  return map[cmd] || null;
}

// ─── Agente analista (FEAT-59) → extraído a _bot-analyst.js (Fase 4) ───

// ─── Handlers de acciones ───

// Alias coloquiales → nombre CANÓNICO del catálogo (FIX-71/72, reportes de
// Elena vía /fallo, VYNIA-GESTION-PEDIDOS-B/C, 17-ago-2026):
//   - "mollete" no existe en el catálogo — la clienta lo llama así, el
//     producto real es "Chapata".
//   - "bollo" (singular) y "bollito"/"Bollitos" (plural) son productos
//     DISTINTOS del catálogo ("Bollo Adolescente" vs "Bollitos"). El match
//     tolerante por stem singular/plural de abajo los confundía porque el
//     modelo (o el fuzzy-match) colapsaba "bollo" al plural más frecuente.
// Tabla explícita y fácil de ampliar: una línea por alias nuevo que aparezca.
// Clave = normalizeName(alias tal cual lo escribe el cliente, SINGULAR salvo
// que el plural sea un alias distinto que también haga falta declarar).
// Valor = nombre EXACTO (case real) de una entrada del catálogo.
const PRODUCT_ALIASES = {
  mollete: "Chapata",
  molletes: "Chapata",
  bollo: "Bollo Adolescente",
};

const stem = (s) => (s.endsWith("s") && s.length > 3 ? s.slice(0, -1) : s);

// Matching tolerante contra el catálogo (FIX-63a): el modelo suele devolver el
// nombre exacto, pero cuando copia el literal del cliente ("10 chapatas") el
// match exacto fallaba EN SILENCIO — el catálogo tiene "Chapata" (singular) y
// "Bollitos" (plural), así que se compara también sin acentos (normalizeName de
// FIX-52) y con stem singular/plural naive (quitar la 's' final de AMBOS lados).
// Orden: (1) alias explícito manda siempre — sin él, "bollo" acababa colapsado
// con "Bollitos" via stem/LLM aunque son productos distintos; (2) exacto; (3)
// singular/plural de la MISMA entrada del catálogo — si el stem coincidiera con
// más de un producto DISTINTO no se adivina, se devuelve null (mejor preguntar
// que crear el pedido con el producto equivocado); (4) subconjunto de palabras
// significativas (FIX-91, ver abajo). Devuelve el nombre CANÓNICO del catálogo
// o null.
export function matchCatalogo(nombre, catalog) {
  const q = normalizeName(nombre);
  if (!q) return null;
  const aliasTarget = PRODUCT_ALIASES[q];
  if (aliasTarget) {
    const hit = catalog.find((c) => normalizeName(c.nombre) === normalizeName(aliasTarget));
    if (hit) return hit.nombre;
  }
  const qStem = stem(q);
  let candidate = null;
  for (const c of catalog) {
    const cn = normalizeName(c.nombre);
    if (cn === q) return c.nombre;
    if (stem(cn) === qStem) {
      if (candidate && candidate !== c.nombre) return null; // ambiguo entre 2+ productos → no adivinar
      candidate = c.nombre;
    }
  }
  return candidate || matchPorPalabras(nombre, catalog);
}

// (4) Subconjunto de palabras significativas — VYNIA-GESTION-PEDIDOS-M
// (reporte de Elena vía /fallo: "no reconoce en el catálogo de productos la
// hogaza de miel y semillas").
//
// El catálogo real de Notion tiene "Hogaza Pan de miel y semillas" (con "Pan"
// en medio) y "1 kg Hogaza Miel y semillas". Nadie pide "una hogaza PAN de miel
// y semillas": la clienta dice "hogaza de miel y semillas". Las capas 2 y 3
// comparan el nombre ENTERO (exacto, o con la 's' final quitada), así que ese
// literal no casaba con ninguna de las dos y el bot pedía aclaración una y otra
// vez. Un alias más en PRODUCT_ALIASES habría tapado ese literal exacto y no
// "hogaza miel y semillas", "pan de miel y semillas", etc. — por eso la capa es
// genérica, sin nombres de producto en el código.
//
// Regla: casan los productos del catálogo cuyas palabras significativas
// CUBRAN todas las del cliente (comparando por stem, igual que la capa 3, para
// tolerar plurales). "de/y/con/la..." y el marcador de kilo no cuentan
// (tokensProducto de _queries.js, la misma que usa formatoNormalDe).
//   - un solo producto → ese
//   - varios que son el MISMO producto en formatos kilo/normal (colapsan al
//     mismo formatoNormalDe) → se resuelve por lo que dijo el cliente: la de
//     kilo solo si lo mencionó (regla de negocio de FIX-67), si no la normal
//   - varios productos DISTINTOS ("miel y semillas" casa la hogaza Y los
//     "Bollitos miel y semillas") → null: se pregunta, nunca se adivina
function matchPorPalabras(nombre, catalog) {
  const sig = tokensProducto(nombre).map(stem);
  if (!sig.length) return null;
  const candidatos = [];
  for (const c of catalog || []) {
    if (!c?.nombre) continue;
    const t = new Set(tokensProducto(c.nombre).map(stem));
    if (sig.every((x) => t.has(x))) candidatos.push(c.nombre);
  }
  if (!candidatos.length) return null;
  const normales = new Set(candidatos.map((n) => formatoNormalDe(n, catalog)));
  if (normales.size !== 1) return null; // productos distintos de verdad → preguntar
  if (mencionaKilo(nombre)) {
    const kilo = candidatos.find((n) => mencionaKilo(n));
    if (kilo) return kilo;
  }
  return [...normales][0];
}

// Normaliza las líneas del intent contra el catálogo. Cantidad: el modelo a
// veces la devuelve como string ("10") — coerción con parseInt en vez de
// descartarla en silencio (Number.isInteger("10") es false).
// FIX-67: `permitirKilo` sale del texto REAL del cliente (o del flag del modelo
// para las capturas). Si nadie dijo "kilo", un producto que el modelo resolvio
// al formato 1 kg se degrada a su equivalente normal — la hogaza de 11€ deja de
// colarse cuando la clienta pidio la de 5,50€.
// VYNIA-GESTION-PEDIDOS-J (reporte de Elena vía /fallo): una captura con DOS
// productos en formatos distintos ("una hogaza de trigo sarraceno" — artículo,
// sin dígito — y "7 bollitos" — cantidad numérica) creaba el pedido SOLO con
// el segundo; el primero desaparecía sin dejar rastro. Causa: cuando el modelo
// devuelve una cantidad no numérica (p.ej. la palabra "una" en vez de 1), el
// `continue` de abajo descartaba la línea ANTES de intentar el match de
// catálogo — no acababa ni en `ok` ni en `desconocidos`, así que no había
// ninguna forma de que el caller (handleCrearPedidoIntent) se enterase. Fix:
// esa línea también va a `desconocidos` — igual que un producto que no
// matchea el catálogo, se hace visible en vez de desaparecer en silencio.
// FEAT-98: además de `desconocidos` (los literales, como siempre), devuelve
// `pendientes` con lo necesario para preguntarlo con botones: lo que dijo la
// clienta (t), la cantidad si era válida (c) o tal cual si no (cr), y el
// producto si SÍ casó pero la cantidad no (m) — entonces solo se pregunta la
// cantidad, no el producto.
function resolverLineas(lineas, catalog, { permitirKilo = false } = {}) {
  const ok = [], desconocidos = [], pendientes = [];
  for (const l of lineas || []) {
    const nombreOriginal = String(l.nombre || "?");
    // Misma coerción de siempre ("10" → 10) más un tope (MAX_CANTIDAD): una
    // cantidad absurda se pregunta, no se crea.
    const cantidad = cantidadValida(l.cantidad);
    let canonico = matchCatalogo(nombreOriginal, catalog);
    if (canonico && !permitirKilo) canonico = formatoNormalDe(canonico, catalog);
    if (!cantidad) {
      desconocidos.push(nombreOriginal);
      pendientes.push({
        t: nombreOriginal.slice(0, 80), c: null,
        ...(l.cantidad != null && String(l.cantidad).trim() ? { cr: String(l.cantidad).slice(0, 20) } : {}),
        ...(canonico ? { m: canonico } : {}),
      });
      continue;
    }
    if (canonico) ok.push({ nombre: canonico, cantidad });
    else {
      desconocidos.push(nombreOriginal);
      pendientes.push({ t: nombreOriginal.slice(0, 80), c: cantidad });
    }
  }
  return { ok, desconocidos, pendientes };
}

// Resumen corto de lo YA extraído (eco en preguntas de seguimiento — FIX-63b:
// sin esto, la usuaria no sabe qué leyó el bot y el contexto warm no puede
// reconstruir el pedido en el siguiente turno).
function ecoParcial(p) {
  const parts = [];
  if (p.lineas?.length) parts.push(p.lineas.map(l => `${l.cantidad}x ${esc(l.nombre)}`).join(", "));
  if (p.cliente) parts.push(`cliente ${esc(p.cliente)}`);
  else if (p.telefono) parts.push(`tel ${esc(p.telefono)}`);
  return parts.length ? `He leído: <b>${parts.join(" — ")}</b>.\n` : "";
}

// Candidatos para «teléfono sin cliente» (FEAT-98): «Crear cliente <nombre de
// perfil>» si la captura lo trae y no coincide ya con una ficha, más hasta 3
// fichas de nombre parecido. Solo NOMBRES: el borrador viaja dentro del
// mensaje de Telegram y no debe llevar teléfonos de otros clientes. Elegir una
// ficha pone ese nombre; la tarjeta de confirmación hace la comprobación de
// siempre (VYNIA-GESTION-PEDIDOS-E: si el teléfono guardado es otro, avisa y
// se crea ficha nueva — no se mezcla a nadie en silencio).
async function candidatosCliente(nombrePerfil, buscar = searchClientesByName) {
  const nombre = String(nombrePerfil || "").trim().slice(0, 60);
  if (!nombre) return [];
  const encontrados = await Promise.resolve().then(() => buscar(nombre)).catch((e) => {
    logError("bot.candidatos_cliente_fallo", e);
    return [];
  }) || [];
  const exacto = encontrados.some((c) => normalizeName(c.nombre) === normalizeName(nombre));
  return [
    ...(exacto ? [] : [{ n: nombre, nuevo: 1 }]),
    ...encontrados.slice(0, 3).map((c) => ({ n: String(c.nombre).slice(0, 60) })),
  ];
}

// Pinta el siguiente paso del borrador: la pregunta que toque (con botones) o,
// si ya no falta nada, la tarjeta de confirmación. `reply(texto, teclado)`
// envía un mensaje nuevo (texto/voz/captura) o EDITA el mensaje del botón
// pulsado (callbacks): el borrador siempre viaja en el mensaje que se ve.
// `deps` inyectables para tests: anotar (medición), buscarClientes, horarioSemana.
export async function avanzarBorrador(reply, d, { setPending, anotar = anotarEvento, buscarClientes = searchClientesByName, horarioSemana = queryHorarioSemana, otrosAMedias = () => 0 } = {}) {
  const paso = siguientePaso(d);
  if (paso === "tarjeta") {
    if (setPending) setPending(null, d._d); // pedido completo → fuera de los pendientes (solo ESTE)
    desarmarTextoDeBorrador(d._d); // revisión R1: un «✍️ Otro» armado de este pedido ya no aplica
    if (d._p && d._d) anotar({ tipo: "tarjeta", d: d._d });
    await mostrarConfirmacionPedido(reply, limpiarRef(d));
    return;
  }
  const p = parcial(d, paso);
  if (paso === "cliente" && p.telefono && d._n && !p._ck) {
    const ck = await candidatosCliente(d._n, buscarClientes);
    if (ck.length) p._ck = ck;
  }
  let fechas = [];
  if (paso === "fecha") {
    const semana = await Promise.resolve().then(() => horarioSemana()).catch((e) => {
      logError("bot.horario_fallo", e); // sin horario se ofrecen los días seguidos, sin esconder ninguno
      return null;
    });
    fechas = opcionesFecha(madridToday(), semana);
  }
  // Sin nada que conservar (ni cliente, ni teléfono, ni líneas) no hay
  // borrador que arrastrar: se pregunta a pelo, como siempre.
  const salvable = !!(p.cliente || p.telefono || p.lineas.length || p._u?.length);
  // Con otro pedido a medias en el chat, se dice cómo se reparte lo escrito
  // sin citar (a la pregunta más reciente) — sin «arriba/abajo», que depende
  // de qué mensaje se editó.
  const otros = salvable ? otrosAMedias(p._d) : 0;
  const aviso = otros ? `\n<i>(Hay otro pedido a medias en el chat. Lo que escribas sin citar va a la pregunta más reciente; para otra, usa sus botones o respóndela citándola.)</i>` : "";
  const texto = `${salvable ? ecoParcial(p) : ""}${textoPregunta(p, paso)}${aviso}${salvable ? refHiddenLink(p) : ""}`;
  const enviado = await reply(texto, salvable ? tecladoPregunta(p, paso, { fechas }) : undefined);
  if (p._d) {
    anotar({
      tipo: "pregunta", d: p._d, motivo: paso,
      ...(paso === "producto" ? { desconocidos: p._u.filter((e) => !e.m).map((e) => e.t) } : {}),
      // Sin nada que arrastrar el borrador muere aquí: no es un «abandono»
      // (revisión, hallazgo 8), es un mensaje del que no se sacó nada.
      ...(salvable ? {} : { sin_borrador: true }),
    });
  }
  // `_m` = id del mensaje con botones (solo warm, NO viaja en el ref): si la
  // respuesta llega por texto, sus botones se retiran para que no quede una
  // segunda rama del mismo pedido viva.
  if (salvable && setPending) setPending({ ...p, _m: enviado?.result?.message_id ?? null });
}

export async function handleCrearPedidoIntent(reply, intent, catalog, setPending, textoUsuario = "", opts = {}) {
  const anotarBase = opts.anotar || anotarEvento;
  const anotar = (ev) => anotarBase({ ...ev, quien: opts.quien || null });
  // ¿Alguien dijo "kilo" de verdad? El texto del cliente manda; `intent.kilo` lo
  // aporta el modelo para las CAPTURAS (donde no hay texto propio). Se arrastra
  // entre turnos en el parcial para que "para el viernes" no degrade un pedido
  // de 1 kg pedido en el turno anterior.
  const kiloExplicito = mencionaKilo(textoUsuario) || !!intent.kilo;
  const { ok: nuevasOk, pendientes } = resolverLineas(intent.lineas, catalog, { permitirKilo: kiloExplicito });
  // FEAT-98: `_prev` = líneas ya resueltas de un parcial anterior (merge
  // multi-turno); antes una respuesta con productos pisaba la lista entera.
  // Cómo entra cada línea nueva:
  //   - si contesta una CANTIDAD pendiente de ese producto (`_u` con `m`), se
  //     AÑADE y la pendiente se da por contestada (revisión E2: «2» por texto
  //     a «¿Cuántas Chapata?» salía dos veces; R9: con otra línea del mismo
  //     producto, la pisaba) — igual que el botón;
  //   - si contesta «¿qué producto es?» (`_anadir`), se AÑADE, como el botón;
  //   - si no, sustituye a la del mismo producto (la última palabra manda).
  const porContestar = Array.isArray(intent._u) ? [...intent._u] : [];
  const agregadas = [], sustituyen = [];
  for (const l of nuevasOk) {
    const i = porContestar.findIndex((e) => e.m && normalizeName(e.m) === normalizeName(l.nombre));
    if (i >= 0) { porContestar.splice(i, 1); agregadas.push(l); }
    else if (intent._anadir) agregadas.push(l);
    else sustituyen.push(l);
  }
  const lineasOk = [...combinarLineas(intent._prev, sustituyen), ...agregadas];
  // VYNIA-GESTION-PEDIDOS-J: cualquier línea no resuelta bloquea la
  // confirmación automática, tenga o no ya algún producto bueno. Desde FEAT-98
  // cada una se pregunta con botones (candidatos del catálogo), sin perderla.
  const u = [
    ...porContestar,
    ...pendientes.map((e) => (e.m ? e : { ...e, k: candidatosCatalogo(e.t, catalog, { permitirKilo: kiloExplicito }) })),
  ];
  // Captura de WhatsApp: suele traer el TELÉFONO (cabecera del chat) pero no el
  // nombre. El teléfono es el id del cliente (FIX-59): si falta el nombre pero
  // hay teléfono, resolvemos el cliente existente por teléfono (lo que Elena
  // pedía: "cógelo por el número que ya está creado"). FIX-63: sin gate de
  // lineasOk — antes, si los productos no matcheaban, el lookup no corría y el
  // error culpaba al teléfono cuando el problema eran los productos.
  let cliente = intent.cliente || null;
  if (!intent.cliente && intent.telefono) {
    const porTel = await queryClienteByTelefono(intent.telefono).catch(() => null);
    if (porTel) cliente = porTel.nombre;
  }
  // «~ Mari» (así pinta WhatsApp un perfil sin guardar) → «Mari»
  const nombrePerfil = String(intent.nombre_perfil || intent._n || "").replace(/^[\s~]+/, "").trim().slice(0, 60) || null;
  // El pedido PARCIAL viaja en un ref oculto (_p:1) adjunto a la pregunta de
  // seguimiento (cero-estado, sobrevive cold start si responden con reply) y en
  // el warm context (para respuestas sin reply). El router lo fusiona con la
  // respuesta corta ("para el sábado" / "se llama María") en el siguiente turno.
  const d = {
    _p: 1, _d: intent._d || nuevoIdBorrador(), _o: intent._o || opts.origen || null,
    cliente, telefono: intent.telefono || null,
    // Fecha y hora del modelo: solo si tienen forma válida (revisión E6). Una
    // fecha imposible se trata como «sin fecha» y se pregunta con botones.
    fecha: esFechaISO(intent.fecha) ? intent.fecha : null,
    hora: normalizarHora(intent.hora),
    pagado: !!intent.pagado, notas: intent.notas || null, lineas: lineasOk,
    ...(u.length ? { _u: u } : {}),
    ...(nombrePerfil ? { _n: nombrePerfil } : {}),
    ...(Array.isArray(intent._ck) && intent._ck.length ? { _ck: intent._ck } : {}),
    ...(kiloExplicito ? { kilo: 1 } : {}), // el "kilo" del turno 1 sobrevive al turno 2
  };
  if (!intent._d) {
    anotar({ tipo: "inicio", d: d._d, origen: d._o, n_lineas: lineasOk.length + u.length, n_desconocidos: u.length });
  }
  await avanzarBorrador(reply, d, { setPending, anotar, buscarClientes: opts.buscarClientes, horarioSemana: opts.horarioSemana, otrosAMedias: opts.otrosAMedias });
}

// Merge multi-turno (FIX-63b): la respuesta corta ("para el sábado", "se llama
// María", "la hogaza rústica") se fusiona con el borrador parcial pendiente.
// FEAT-98: las líneas nuevas NO pisan las ya resueltas (van a `_prev` y se
// combinan en handleCrearPedidoIntent) y, si el bot estaba preguntando por un
// producto no reconocido, las líneas de la respuesta SUSTITUYEN a ese producto
// (solo a ese: si había otro sin resolver, se sigue preguntando, no se tira).
// `esRespuesta` = el mensaje contesta a la pregunta (texto o voz). Una CAPTURA
// que continúa el pedido (mismo teléfono o cliente) no es la respuesta a
// «¿qué producto es?»: sus líneas no sustituyen a la preguntada.
// `texto` = lo que escribió/dictó Elena: si contesta «¿qué producto es?»
// con UNA línea y sin ninguna cifra («la hogaza rústica»), la cantidad es la
// que se leyó en la captura, no la que se invente el modelo (suele poner 1).
// `repite` = las líneas del mensaje son las que el pedido YA tenía («los 7
// bollitos, pero para el viernes»): no contestan «¿qué producto es?», solo
// acompañan a otro dato — no sustituyen a la línea que se preguntaba.
export function fusionarConParcial(pending, intent, { esRespuesta = true, texto = "", repite = false } = {}) {
  let nuevas = Array.isArray(intent.lineas) ? intent.lineas : [];
  let u = Array.isArray(pending._u) ? pending._u : [];
  const q = esRespuesta && !repite ? pending._q : null;
  // «dos hogazas» también es decir la cantidad (revisión H4); «una/un» no se
  // cuenta: casi siempre es el artículo («la hogaza», «una hogaza de…»).
  const diceCantidad = /\d|\b(dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|docena|par)\b/i.test(String(texto));
  if (nuevas.length === 1 && q === "producto" && u[0]?.c && !diceCantidad) {
    nuevas = [{ ...nuevas[0], cantidad: u[0].c }];
  }
  if (nuevas.length && u.length && q === "producto") u = u.slice(1);
  return {
    accion: "crear_pedido",
    // «Marta» cuando el pedido ya decía «Marta Conde» es la misma clienta
    // dicha más corto: se queda el nombre COMPLETO (si no, la tarjeta buscaba
    // «Marta», no la encontraba y creaba una ficha nueva).
    cliente: (intent.cliente && pending.cliente && mismoCliente(intent.cliente, pending.cliente)
      ? [intent.cliente, pending.cliente].sort((a, b) => String(b).split(/\s+/).length - String(a).split(/\s+/).length)[0]
      : intent.cliente || pending.cliente || null),
    telefono: intent.telefono || pending.telefono || null,
    fecha: intent.fecha || pending.fecha || null,
    hora: intent.hora || pending.hora || null,
    pagado: !!(intent.pagado || pending.pagado),
    notas: intent.notas || pending.notas || null,
    lineas: nuevas,
    _prev: pending.lineas || [],
    ...(nuevas.length && q === "producto" ? { _anadir: 1 } : {}),
    kilo: !!(intent.kilo || pending.kilo), // FIX-67: no degradar un 1 kg ya pedido
    ...(u.length ? { _u: u } : {}),
    ...(pending._d ? { _d: pending._d } : {}),
    ...(pending._o ? { _o: pending._o } : {}),
    nombre_perfil: intent.nombre_perfil || pending._n || null,
    ...(pending._ck ? { _ck: pending._ck } : {}),
  };
}

// Muestra el resumen del pedido con los botones de confirmación. Reusada por el
// flujo inicial (handleCrearPedidoIntent) y por el re-show tras añadir una nota.
// Resuelve el cliente ANTES de confirmar para que el humano vea el caso
// (existente / nuevo / existente-sin-telefono) y decida con el botón.
export async function mostrarConfirmacionPedido(reply, ref) {
  let clienteInfo = "";
  let guardarTel = false;
  try {
    const existente = await resolveClienteExistente(ref.cliente, ref.telefono);
    const cleanTel = String(ref.telefono || "").replace(/\D/g, "");
    if (!existente) {
      clienteInfo = " <i>(cliente NUEVO)</i>";
    } else if (existente.telefonoConflicto) {
      // VYNIA-GESTION-PEDIDOS-E: mismo nombre, telefono DISTINTO al guardado —
      // podria ser otra persona. NO se reutiliza la ficha (findOrCreateCliente
      // crea una nueva); se avisa para que el humano lo note antes de confirmar
      // en vez de que el pedido quede a nombre de quien no es sin que nadie lo vea.
      clienteInfo = ` <i>(⚠️ ya existe "${esc(existente.nombre)}" con OTRO teléfono guardado: ${esc(existente.telefono)} — se creará una ficha NUEVA)</i>`;
    } else {
      ref.cliente = existente.nombre; // usar el nombre real de la ficha
      if (!existente.telefono && cleanTel.length >= 6) {
        clienteInfo = " <i>(cliente existente, SIN teléfono guardado)</i>";
        guardarTel = true;
      } else {
        clienteInfo = ` <i>(cliente existente${existente.matchedBy === "telefono" ? " · por teléfono" : ""})</i>`;
      }
    }
  } catch { /* no bloquear la confirmacion si la busqueda falla */ }
  const resumen = [
    `<b>Confirmar pedido</b>`,
    `Cliente: ${esc(ref.cliente)}${clienteInfo}${ref.telefono ? ` (${esc(ref.telefono)})` : ""}`,
    `Fecha: ${esc(ref.fecha)}${ref.hora ? " " + esc(ref.hora) : ""}${ref.pagado ? " · PAGADO" : ""}`,
    ...ref.lineas.map(l => `· ${l.cantidad}x ${esc(l.nombre)}`),
    ref.notas ? `Nota: ${esc(ref.notas)}` : `<i>¿Alguna nota? Pulsa 📝 Añadir nota, o confirma directamente.</i>`,
    refHiddenLink(ref),
  ].filter(Boolean).join("\n");
  await reply(resumen, confirmKeyboard(ref, guardarTel));
}

// Procesa una foto/documento de albarán: descarga los bytes con la utilidad
// existente y los manda a la Edge Function de trazabilidad (que sube a Storage y
// extrae del lado servidor — el bot solo manda bytes con su x-trz-api-key). Acusa
// recibo SIN botones: la confirmación fina la hace Javi en la cola de revisión web.
export async function handleAlbaranFoto(chatId, fromId, file, replyToId) {
  let buf;
  try {
    buf = await tgFileToBuffer(file.file_id);
  } catch {
    await tgSend(chatId, "No he podido descargar el archivo del albarán. Inténtalo de nuevo.", replyToId);
    return;
  }
  const res = await extraerDocumento({
    tipo_documento: "albaran",
    telegram_user_id: fromId,
    imagen_base64: buf.toString("base64"),
    media_type: file.media_type || "image/jpeg",
    idempotency_key: file.file_unique_id, // blinda contra reenvíos duplicados
  });
  console.log(JSON.stringify({
    event: "tg.albaran", fromId, media_type: file.media_type,
    ok: res?.ok ?? null, status: res?.status ?? null, codigo: res?.codigo ?? null,
  }));
  if (res === null) {
    await tgSend(chatId, "Hubo un problema al procesar el albarán, inténtalo de nuevo en un momento.", replyToId);
    return;
  }
  if (res.ok) {
    const n = res.extraccion?.lineas?.length;
    const lineasTxt = Number.isInteger(n) ? ` (${n} línea${n === 1 ? "" : "s"})` : "";
    await tgSend(chatId, `✅ Albarán recibido y leído${lineasTxt}. Lo revisa Javi en la web.`, replyToId);
    return;
  }
  // telegram_desconocido llega como 401 con codigo propio → comprobar ANTES del
  // bucket genérico de errores.
  if (res.codigo === "telegram_desconocido" || String(res.error || "").startsWith("telegram_desconocido")) {
    await tgSend(chatId, "Tu usuario no está dado de alta en el obrador, avisa a Javi.", replyToId);
    return;
  }
  if (res.status === 422) {
    await tgSend(chatId, "📷 Lo he guardado pero no lo pude leer con seguridad; lo revisa Javi.", replyToId);
    return;
  }
  await tgSend(chatId, "Hubo un problema al procesar el albarán, inténtalo de nuevo en un momento.", replyToId);
}

// Procesa el PDF de una receta: descarga los bytes y los manda a la Edge Function
// extraer-receta (camino del bot: x-trz-api-key). Acusa recibo SIN botones — la
// receta se revisa en la pestaña Recetas de la web.
export async function handleRecetaPdf(chatId, fromId, file, replyToId) {
  let buf;
  try {
    buf = await tgFileToBuffer(file.file_id);
  } catch {
    await tgSend(chatId, "No he podido descargar el PDF de la receta. Inténtalo de nuevo.", replyToId);
    return;
  }
  const res = await extraerReceta({ telegram_user_id: fromId, pdf_base64: buf.toString("base64") });
  console.log(JSON.stringify({
    event: "tg.receta", fromId,
    ok: res?.ok ?? null, status: res?.status ?? null, codigo: res?.codigo ?? null,
  }));
  if (res === null) {
    await tgSend(chatId, "No pude leer bien el PDF (¿está nítido y es una receta?). Puedes subirlo también desde la web.", replyToId);
    return;
  }
  // telegram_desconocido llega como 401 con codigo propio → comprobar ANTES del
  // bucket genérico de errores.
  if (res.codigo === "telegram_desconocido" || String(res.error || "").startsWith("telegram_desconocido")) {
    await tgSend(chatId, "Tu usuario no está dado de alta en el obrador, avisa a Javi.", replyToId);
    return;
  }
  if (res.ok) {
    const nombre = res.extraccion?.extraccion?.receta?.nombre?.valor;
    const nombreTxt = nombre ? ` (<b>${esc(String(nombre))}</b>)` : "";
    await tgSend(chatId, `✅ Receta recibida y leída${nombreTxt}. Revísala en la web (pestaña Recetas).`, replyToId);
    return;
  }
  // 422 o cualquier otro fallo → mensaje claro (mismo texto para todos, la receta
  // no crea borrador consultable como el albarán).
  await tgSend(chatId, "No pude leer bien el PDF (¿está nítido y es una receta?). Puedes subirlo también desde la web.", replyToId);
}

// Procesa la hoja de fin de jornada (producción del día): mismo transporte que
// el albarán, pero tipo_documento hoja_jornada. La Edge Function crea un cierre
// en borrador (día operativo Europe/Madrid) que Javi revisa/confirma en la web
// (pestaña Cierres) para generar las producciones del día.
export async function handleCierreDoc(chatId, fromId, file, replyToId) {
  let buf;
  try {
    buf = await tgFileToBuffer(file.file_id);
  } catch {
    await tgSend(chatId, "No he podido descargar la foto de la hoja de cierre. Inténtalo de nuevo.", replyToId);
    return;
  }
  const res = await extraerDocumento({
    tipo_documento: "hoja_jornada",
    telegram_user_id: fromId,
    imagen_base64: buf.toString("base64"),
    media_type: file.media_type || "image/jpeg",
    idempotency_key: file.file_unique_id,
  });
  console.log(JSON.stringify({
    event: "tg.cierre", fromId, media_type: file.media_type,
    ok: res?.ok ?? null, status: res?.status ?? null, codigo: res?.codigo ?? null,
  }));
  if (res === null) {
    await tgSend(chatId, "No pude leer bien la hoja (¿está nítida y completa?). Puedes revisarla también en la web.", replyToId);
    return;
  }
  // telegram_desconocido (401) ANTES del bucket genérico.
  if (res.codigo === "telegram_desconocido" || String(res.error || "").startsWith("telegram_desconocido")) {
    await tgSend(chatId, "Tu usuario no está dado de alta en el obrador, avisa a Javi.", replyToId);
    return;
  }
  if (res.ok) {
    // Reenvío del mismo fichero (idempotency_key) → la función lo detecta.
    if (res.idempotente) {
      await tgSend(chatId, "Ese día ya lo tenía registrado 👍", replyToId);
      return;
    }
    const n = res.extraccion?.extraccion?.lineas?.length;
    const nTxt = Number.isInteger(n) ? ` (${n} producto${n === 1 ? "" : "s"})` : "";
    const fechaTxt = res.fecha ? `del día ${esc(String(res.fecha))} ` : "";
    await tgSend(chatId, `✅ Hoja ${fechaTxt}recibida y leída${nTxt}. La revisa Javi en la web (Cierres).`, replyToId);
    // Mejora #3: tras un cierre nuevo, disparar la sincronización de pedidos de
    // la trazabilidad. Fire-and-forget: si falla, no se molesta a Elena.
    await syncPedidos({ disparo: "bot_cierre" }).catch(() => {});
    return;
  }
  // Ya existe un cierre para ese día (borrador_fallido: cierre_ya_existe: …).
  // FIX-95: el texto sale de _trazabilidad.js (fuente única) — antes había aquí
  // una redacción propia que mandaba a Elena a descartarlo en la web, que es la
  // pantalla de Javi. Si cambia el mensaje, cambia en un solo sitio.
  // FIX-96: y dice qué día, sacándolo del propio error.
  if (esCierreYaExiste(res.codigo, res.error)) {
    await tgSend(chatId, msgCierreYaExiste(res.error), replyToId);
    return;
  }
  // 422 o cualquier otro fallo.
  await tgSend(chatId, "No pude leer bien la hoja (¿está nítida y completa?). Puedes revisarla también en la web.", replyToId);
}

async function handleCambiarEstadoIntent(reply, intent) {
  const num = parseInt(intent.numPedido, 10);
  const estado = ESTADOS_VALIDOS.find(e => e.toLowerCase() === String(intent.estado || "").toLowerCase());
  if (!num || !estado) {
    await reply("Dime el <b>número de pedido</b> y el <b>estado</b> (Sin empezar, En preparación, Listo para recoger, Recogido, No acude, Incidencia).");
    return;
  }
  const pedido = await findPedidoByNum(num);
  if (!pedido) {
    await reply(`No encuentro el pedido #${num}.`);
    return;
  }
  await reply(
    `<b>Cambiar estado</b>\n#${num} ${esc(pedido.cliente)}\n${pedido.estado} → <b>${estado}</b>`,
    [[
      { text: "✅ Cambiar", callback_data: `est|${num}|${estado}` },
      { text: "❌ No", callback_data: "no" },
    ]]);
}

async function handleMarcarPagadoIntent(reply, intent) {
  const num = parseInt(intent.numPedido, 10);
  if (!num) {
    await reply("Dime el <b>número de pedido</b> (ej: \"el 2450 está pagado\").");
    return;
  }
  const pedido = await findPedidoByNum(num);
  if (!pedido) {
    await reply(`No encuentro el pedido #${num}.`);
    return;
  }
  if (pedido.pagado) {
    await reply(`El pedido #${num} (${esc(pedido.cliente)}) ya figura como pagado.`);
    return;
  }
  await reply(
    `<b>Marcar pagado</b>\n#${num} ${esc(pedido.cliente)}`,
    [[
      { text: "✅ Marcar pagado", callback_data: `pag|${num}|1` },
      { text: "❌ No", callback_data: "no" },
    ]]);
}

// Informe del día (Edge Function informe-dia): el `texto` ya viene formateado
// para Telegram. Con `fijar` congela el snapshot. Ofrece un botón "🔒 Fijar" bajo
// el informe (solo en consulta normal y si aún no está fijado).
export async function handleInformeIntent(reply, intent, fromId) {
  const res = await informeDia({ telegram_user_id: fromId, fecha: intent.fecha || undefined, fijar: !!intent.fijar });
  console.log(JSON.stringify({
    event: "tg.informe", fromId, fecha: intent.fecha || null, fijar: !!intent.fijar,
    ok: res?.ok ?? null, status: res?.status ?? null,
  }));
  if (!res || !res.ok) {
    await reply(res?.codigo === "telegram_desconocido"
      ? "Tu usuario no está dado de alta en el obrador, avisa a Javi."
      : "No pude sacar el informe, inténtalo de nuevo.");
    return;
  }
  const texto = res.texto || "(informe vacío)";
  const yaFijado = !!(res.informe?.fijado);
  const kb = (!intent.fijar && !yaFijado && res.fecha)
    ? [[{ text: "🔒 Fijar", callback_data: `fijar|${res.fecha}` }]]
    : undefined;
  await reply(texto, kb);
}

// Alta rápida (mejora #2): pide confirmación inline antes de crear. El alta
// codificado viaja en el enlace oculto del mensaje (mismo patrón cero-estado
// que los pedidos); al pulsar ✅ (callback "altaok") se decodifica y se crea.
export async function handleAltaConfirmar(reply, intent) {
  const tipo = intent.tipo === "proveedor" ? "proveedor" : "ingrediente";
  const nombre = String(intent.nombre || "").trim();
  if (!nombre) {
    await reply(`Dime el nombre del ${tipo} (ej: <code>/${tipo} Harina de teff</code>).`);
    return;
  }
  const refrigerado = tipo === "ingrediente" && !!intent.refrigerado;
  const payload = { _alta: 1, tipo, nombre, refrigerado };
  const detalle = tipo === "ingrediente" && refrigerado ? " (refrigerado ❄)" : "";
  await reply(
    `¿Crear ${tipo} <b>"${esc(nombre)}"</b>${detalle}?${refHiddenLink(payload)}`,
    [[
      { text: "✅ Crear", callback_data: "altaok" },
      { text: "❌ Cancelar", callback_data: "no" },
    ]],
  );
}

// Ejecuta el alta contra la Edge Function y responde. ok:true → el `texto` tal
// cual (incluye el recordatorio de alérgenos); ok:false → solo la parte tras
// «codigo: » (ya resuelta en el helper como `mensaje`).
async function ejecutarAlta(chatId, fromId, payload, replyToId) {
  const res = await altaRapida({
    telegram_user_id: fromId,
    tipo: payload.tipo,
    nombre: payload.nombre,
    refrigerado: !!payload.refrigerado,
  });
  console.log(JSON.stringify({
    event: "tg.alta", fromId, tipo: payload.tipo,
    ok: res?.ok ?? null, status: res?.status ?? null, codigo: res?.codigo ?? null,
  }));
  if (res === null) {
    await tgSend(chatId, `No pude dar de alta el ${payload.tipo} ahora mismo. Inténtalo en un momento o hazlo desde la web.`, replyToId);
    return;
  }
  if (res.ok) {
    await tgSend(chatId, res.texto || `✅ ${payload.tipo === "proveedor" ? "Proveedor" : "Ingrediente"} "${esc(payload.nombre)}" creado.`, replyToId);
    return;
  }
  await tgSend(chatId, esc(res.mensaje || `No pude crear el ${payload.tipo}.`), replyToId);
}

// ─── Borrador con botones (FEAT-98) ───

// Un ref que se puede crear tal cual: completo, no parcial, no un alta.
// El ref llega de un mensaje de Telegram: se valida su forma antes de escribir
// en Notion (líneas con nombre y cantidad entera 1..MAX_CANTIDAD).
function esPedidoConfirmable(ref) {
  return !!ref && !ref._p && !ref._alta && !!ref.cliente && esFechaISO(ref.fecha)
    && (ref.hora == null || RX_HORA.test(String(ref.hora)))
    && Array.isArray(ref.lineas) && ref.lineas.length > 0
    && ref.lineas.every((l) => typeof l?.nombre === "string" && l.nombre && cantidadValida(l.cantidad) === l.cantidad);
}

// Clave de idempotencia de la creación (capa 2 de _idempotency.js): el
// borrador si lo hay, el ref entero para mensajes anteriores a FEAT-98.
function claveCreacion(ref) {
  return ref?._d ? `d:${ref._d}` : encodeRef(ref);
}

// `reply` para callbacks: EDITA el mensaje del botón pulsado (el borrador y
// sus botones siempre están en el mensaje que se ve; los botones viejos
// desaparecen al editar, así no quedan dos ramas vivas del mismo pedido). Si
// la edición falla, manda un mensaje nuevo para que Elena no se quede
// colgada. Devuelve `{ result: { message_id } }` como tgSend.
// Revisión E7: «message is not modified» (doble toque que deja el mensaje
// igual) es un éxito, no un fallo — ni mensaje nuevo ni ruido en Sentry. Ante
// cualquier otro fallo, se retiran los botones del mensaje viejo ANTES de
// mandar el nuevo: nunca dos ramas vivas del mismo borrador.
const NO_MODIFICADO = "message is not modified";
function editorDe(chatId, msgId) {
  return async (texto, kb) => {
    const out = await tgCall("editMessageText", {
      chat_id: chatId, message_id: msgId, text: texto, parse_mode: "HTML",
      disable_web_page_preview: true, reply_markup: { inline_keyboard: kb || [] },
    }, { tolerar: [NO_MODIFICADO] });
    if (out?.ok || String(out?.description || "").includes(NO_MODIFICADO)) return { ok: true, result: { message_id: msgId } };
    await quitarBotones(chatId, msgId);
    return tgSend(chatId, texto, msgId, kb);
  };
}

// `.catch` de la creación: deja el evento «fallo» del borrador y relanza (el
// catch de siempre libera la clave de idempotencia y el handler avisa).
function medirFallo(ref, from) {
  return (e) => {
    if (ref?._d) anotarEvento({ tipo: "fallo", d: ref._d, quien: quienEs(from) });
    throw e;
  };
}

async function quitarBotones(chatId, msgId) {
  await Promise.resolve()
    .then(() => tgCall("editMessageReplyMarkup", { chat_id: chatId, message_id: msgId, reply_markup: { inline_keyboard: [] } }, { tolerar: [NO_MODIFICADO] }))
    .catch(() => {});
}

// Pinta la vista que devuelve aplicarBoton / aplicarTextoBorrador.
async function pintarVistaBorrador(r, { reply, chatId, from }) {
  const anotar = (ev) => anotarEvento({ ...ev, quien: quienEs(from) });
  const setPending = (p, dCerrado) => (p ? setPendingOrder(chatId, p) : cerrarBorradorWarm(chatId, dCerrado));
  const d = r.draft;
  if (r.vista === "avanzar") return avanzarBorrador(reply, d, { setPending, anotar, otrosAMedias: (id) => borradoresVivos(chatId).filter((p) => p._d !== id).length });
  if (r.vista === "edicion") return reply(`${textoEdicion(d)}${refHiddenLink(d)}`, tecladoEdicion(d));
  if (r.vista === "cambiar_producto") return reply(`${textoCambiarProducto(d)}${refHiddenLink(d)}`, tecladoCambiarProducto(d));
  if (r.vista === "fechas") {
    const semana = await queryHorarioSemana().catch((e) => {
      logError("bot.horario_fallo", e);
      return null;
    });
    return reply(`📅 ¿Para qué <b>fecha</b> es el pedido?${refHiddenLink(d)}`, tecladoFechas(opcionesFecha(madridToday(), semana), { volver: true }));
  }
  if (r.vista !== "pedir_texto") return undefined;
  // «✍️ Otro / dímelo». Cliente y fecha van por el merge de siempre (FIX-63b):
  // el modelo ya sabe sacar «se llama María» o «el martes» con la tabla de días.
  if (r.motivo === "cliente" || r.motivo === "fecha") {
    // Desde «✏️ Corregir» (pedido completo) la fecha escrita es una CORRECCIÓN,
    // no una respuesta: se marca para medirla como tal al fusionar.
    const p = r.motivo === "fecha"
      ? { ...parcial({ ...d, fecha: null }, "fecha"), _q: d._p ? "fecha" : "fecha_corregir" }
      : parcial(d, "cliente");
    const pide = r.motivo === "fecha"
      ? "✍️ Dime para qué <b>fecha</b> es (ej: \"el martes\", \"el 15 de octubre\")."
      : "✍️ Dime el <b>nombre</b> del cliente (escríbelo o mándame un audio).";
    const out = await reply(`${ecoParcial(p)}${pide}${refHiddenLink(p)}`, tecladoDimelo(p));
    const idMsg = out?.result?.message_id ?? null;
    setPending({ ...p, _m: idMsg });
    // Revisión H2b: lo siguiente que escriba ESTA persona va a ESTE pedido
    // aunque haya otra pregunta más reciente — como si citara el mensaje.
    setAwaitingTextoBorrador(from?.id, { chatId, ref: p, modo: r.motivo, msgId: idMsg });
    return undefined;
  }
  // Producto, cantidad o cambio de producto de una línea: el siguiente texto
  // de esta persona se aplica sin IA (aplicarTextoBorrador).
  const p = r.motivo === "linea" ? d : parcial(d, r.motivo);
  const l = r.motivo === "linea" ? d.lineas[d._ki] : null;
  const pide = r.motivo === "linea"
    ? `✍️ Dime por qué producto cambio <b>${l.cantidad}x ${esc(l.nombre)}</b> (escríbelo o mándame un audio).`
    : r.motivo === "cantidad"
      ? `✍️ Dime cuántas <b>${esc(d._u[0].m)}</b> (en cifra: 12).`
      : `✍️ Dime qué producto es <i>${esc(d._u[0].t)}</i> (escríbelo o mándame un audio).`;
  const out = await reply(`${pide}${refHiddenLink(p)}`, tecladoDimelo(p));
  const idMsg = out?.result?.message_id ?? null;
  setAwaitingTextoBorrador(from?.id, { chatId, ref: p, modo: r.motivo, msgId: idMsg });
  if (p._p) setPending({ ...p, _m: idMsg });
  return undefined;
}

async function handleBorradorCallback(cb, data) {
  const chat = cb.message.chat;
  const msgId = cb.message.message_id;
  const d = decodeRefFromMessage(cb.message);
  if (!d || d._alta || !Array.isArray(d.lineas)) {
    await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "No encuentro el pedido" });
    return;
  }
  clearAwaitingTextoBorrador(cb.from?.id); // pulsar un botón cancela un «dímelo» a medias…
  desarmarTextoDeBorrador(d._d);           // …y el de cualquiera sobre ESTE pedido (revisión R1)
  const catalog = data.startsWith("ep|") ? await loadCatalog() : [];
  const r = aplicarBoton(d, data, { catalog, hoy: madridToday() });
  if (r.error) {
    await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: r.error });
    return;
  }
  await tgCall("answerCallbackQuery", { callback_query_id: cb.id });
  if (r.efecto && d._d) anotarEvento({ ...r.efecto, d: d._d, quien: quienEs(cb.from) });
  await pintarVistaBorrador(r, { reply: editorDe(chat.id, msgId), chatId: chat.id, from: cb.from });
}

// ─── Callback queries (botones inline) ───

async function handleCallback(cb) {
  const chat = cb.message?.chat;
  const msgId = cb.message?.message_id;
  const data = cb.data || "";

  if (!isChatAllowed(chat, cb.from)) {
    await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "No autorizado" });
    return;
  }
  // FIX-88: todo boton salvo "no" ejecuta o encamina una escritura (ok/okfill,
  // altaok, nota, trz|*, est|*, pag|*, fijar|*). Quien pulsa tiene que ser
  // una persona de TG_USERS, no basta con estar en el grupo.
  if (data !== "no" && !puedeEscribir(cb.from)) {
    logWriteDenied(cb.from, chat?.id, `callback:${data.split("|")[0]}`);
    await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Solo Javi o Elena pueden confirmar esto", show_alert: true });
    return;
  }

  if (data === "no") {
    await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Descartado" });
    await tgCall("editMessageReplyMarkup", { chat_id: chat.id, message_id: msgId, reply_markup: { inline_keyboard: [] } });
    await tgSend(chat.id, "Descartado. No se ha hecho nada.", msgId);
    // FEAT-98: si era un pedido del bot, el desenlace queda medido.
    const refNo = decodeRefFromMessage(cb.message);
    if (refNo?._d) {
      anotarEvento({ tipo: "descartado", d: refNo._d, via: "boton", quien: quienEs(cb.from) });
      // Revisión E12: el borrador descartado deja de ser fusionable (si no, el
      // siguiente pedido que se dictara lo resucitaba con sus líneas).
      cerrarBorradorWarm(chat.id, refNo._d);
      desarmarTextoDeBorrador(refNo._d); // revisión R1
    }
    return;
  }

  // FEAT-98: botones del borrador (preguntas con opciones y modo corregir).
  if (RX_BOTON_BORRADOR.test(data)) {
    await handleBorradorCallback(cb, data);
    return;
  }

  if (data === "ok" || data === "okfill") {
    const ref = decodeRefFromMessage(cb.message);
    if (!esPedidoConfirmable(ref)) {
      await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "No encuentro los datos del pedido" });
      return;
    }
    // Idempotencia capa 2: doble-tap en ✅ (updates distintos, mismo pedido).
    // FEAT-98: la clave es el BORRADOR (`_d`) si lo hay — un mismo pedido puede
    // haberse visto en dos mensajes (p.ej. se contestó por texto a una pregunta
    // con botones) y no debe poder crearse dos veces.
    const refKey = claveCreacion(ref);
    if (seenBefore(_createdRefs, refKey)) {
      await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Ese pedido ya se creó" });
      await tgCall("editMessageReplyMarkup", { chat_id: chat.id, message_id: msgId, reply_markup: { inline_keyboard: [] } });
      return;
    }
    await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Creando pedido…" });
    await tgCall("editMessageReplyMarkup", { chat_id: chat.id, message_id: msgId, reply_markup: { inline_keyboard: [] } });
    // FIX P2 (review): si la creacion LANZA (5xx de Notion antes de crear nada),
    // liberar el refHash para que el reintento funcione — patron FIX-40. Sin
    // esto, un fallo transitorio bloquearia el reintento con un falso "ya creado".
    try {
      const resultado = await crearPedidoNotion(ref, { fillPhone: data === "okfill" }).catch(medirFallo(ref, cb.from));
      if (ref._d) {
        anotarEvento({ tipo: "creado", d: ref._d, n_lineas: ref.lineas.length, n_creadas: resultado.created, n_fallidas: resultado.failed?.length || 0, via: "boton", quien: quienEs(cb.from) });
        cerrarBorradorWarm(chat.id, ref._d);
        desarmarTextoDeBorrador(ref._d);
      }
      await tgSend(chat.id, buildCreatedMsg(ref, resultado.created, resultado.failed), msgId);
      await verificarYAvisar(chat.id, ref, resultado); // FEAT-89 (tras avisar, no degrada UX)
    } catch (e) {
      _createdRefs.delete(refKey);
      throw e;
    }
    return;
  }

  // Alta de ingrediente/proveedor confirmada (mejora #2)
  if (data === "altaok") {
    const payload = decodeRefFromMessage(cb.message);
    if (!payload || !payload._alta) {
      await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "No encuentro los datos del alta" });
      return;
    }
    await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Creando…" });
    await tgCall("editMessageReplyMarkup", { chat_id: chat.id, message_id: msgId, reply_markup: { inline_keyboard: [] } });
    await ejecutarAlta(chat.id, cb.from.id, payload, msgId);
    return;
  }

  // Añadir/editar nota manual del pedido (petición de Elena): guarda el pedido
  // y pide la nota; el siguiente mensaje de esta persona se toma como la nota.
  if (data === "nota") {
    const ref = decodeRefFromMessage(cb.message);
    if (!ref || ref._p || ref._alta) {
      await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "No encuentro el pedido" });
      return;
    }
    await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Escríbeme la nota" });
    await tgCall("editMessageReplyMarkup", { chat_id: chat.id, message_id: msgId, reply_markup: { inline_keyboard: [] } });
    setAwaitingNota(cb.from.id, ref);
    await tgSend(chat.id, "📝 Escríbeme la nota para el pedido (o escribe <i>no</i> para dejarlo sin nota).", msgId);
    return;
  }

  // Desambiguación de foto sin caption: albarán o cierre (mejora #1)
  const trz = /^trz\|(alb|cie)\|(\d+)$/.exec(data);
  if (trz) {
    await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Vale…" });
    await tgCall("editMessageReplyMarkup", { chat_id: chat.id, message_id: msgId, reply_markup: { inline_keyboard: [] } });
    const stored = getPendingTrzPhoto(chat.id, parseInt(trz[2], 10));
    if (!stored) {
      await tgSend(chat.id, "Se me ha traspapelado la foto. Reenvíamela con /albaran o /cierre, por favor.", msgId);
      return;
    }
    if (trz[1] === "cie") await handleCierreDoc(chat.id, stored.fromId, stored, msgId);
    else await handleAlbaranFoto(chat.id, stored.fromId, stored, msgId);
    return;
  }

  const est = /^est\|(\d+)\|(.+)$/.exec(data);
  if (est) {
    const num = parseInt(est[1], 10);
    const estado = ESTADOS_VALIDOS.find(e => e === est[2]);
    const pedido = estado ? await findPedidoByNum(num) : null;
    if (!pedido) {
      await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Pedido o estado no válido" });
      return;
    }
    await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Cambiando…" });
    await tgCall("editMessageReplyMarkup", { chat_id: chat.id, message_id: msgId, reply_markup: { inline_keyboard: [] } });
    await cambiarEstadoDualWrite(pedido.id, estado);
    let doneMsg = `✅ Pedido #${num} (${esc(pedido.cliente)}) → <b>${estado}</b>`;
    // Puente WhatsApp: al marcar Listo, link prellenado para avisar a la clienta
    if (estado === "Listo para recoger") {
      const link = waLink(pedido.telefono, "¡Hola! Tu pedido de Vynia ya está listo para que pases a recogerlo.");
      if (link) doneMsg += `\n<a href="${link}">Avisar a ${esc(pedido.cliente)} por WhatsApp 📲</a>`;
    }
    await tgSend(chat.id, doneMsg, msgId);
    return;
  }

  const pag = /^pag\|(\d+)\|([01])$/.exec(data);
  if (pag) {
    const num = parseInt(pag[1], 10);
    const pedido = await findPedidoByNum(num);
    if (!pedido) {
      await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Pedido no encontrado" });
      return;
    }
    await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Marcando…" });
    await tgCall("editMessageReplyMarkup", { chat_id: chat.id, message_id: msgId, reply_markup: { inline_keyboard: [] } });
    await marcarPagado(pedido.id, pag[2] === "1");
    await tgSend(chat.id, `✅ Pedido #${num} (${esc(pedido.cliente)}) marcado como <b>pagado</b>`, msgId);
    return;
  }

  const fij = /^fijar\|(\d{4}-\d{2}-\d{2})$/.exec(data);
  if (fij) {
    await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Fijando…" });
    await tgCall("editMessageReplyMarkup", { chat_id: chat.id, message_id: msgId, reply_markup: { inline_keyboard: [] } });
    const res = await informeDia({ telegram_user_id: cb.from.id, fecha: fij[1], fijar: true });
    if (!res || !res.ok) {
      await tgSend(chat.id, res?.codigo === "telegram_desconocido"
        ? "Tu usuario no está dado de alta en el obrador, avisa a Javi."
        : "No pude fijar el informe, inténtalo de nuevo.", msgId);
      return;
    }
    await tgSend(chat.id, res.texto || "🔒 Informe fijado.", msgId);
    return;
  }

  await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Acción desconocida" });
}

// ─── Handler principal ───

export default async function handler(req, res) {
  // Ruta de setup: registra el webhook en Telegram (auth dual, como los crons)
  if (req.method === "GET" && req.query.setup === "1") {
    const authHeader = req.headers?.authorization || "";
    if (!isValidCronSecret(authHeader)) {
      const auth = await verifyAuth(req);
      if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    }
    const out = await tgCall("setWebhook", {
      url: "https://pedidos.example.com/api/telegram-webhook",
      secret_token: process.env.TELEGRAM_WEBHOOK_SECRET,
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: true,
    }) || {};
    // Menu nativo de comandos (boton "/" en Telegram)
    const cmds = await tgCall("setMyCommands", { commands: BOT_COMMANDS }) || {};
    console.log(JSON.stringify({ event: "tg.setwebhook", ok: out.ok, description: out.description, commands_ok: cmds.ok }));
    return res.status(out.ok ? 200 : 500).json({ ...out, commands_ok: cmds.ok });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Verificacion del secret token de Telegram (timing-safe)
  const secret = req.headers?.["x-telegram-bot-api-secret-token"] || "";
  if (!timingSafeEqualStr(secret, process.env.TELEGRAM_WEBHOOK_SECRET || "")) {
    return res.status(401).json({ error: "Invalid secret token" });
  }

  // Siempre 200 a partir de aqui — Telegram reintenta ante non-200 y no
  // queremos tormentas de reintentos por errores internos.
  const msg = req.body?.message;
  const cb = req.body?.callback_query;

  // Idempotencia capa 1: reintrega del MISMO update por Telegram → 200 y fuera.
  if (seenBefore(_seenUpdates, req.body?.update_id)) {
    console.log(JSON.stringify({ event: "tg.duplicate_update", update_id: req.body?.update_id }));
    return res.status(200).json({ ok: true, duplicate: true });
  }

  try {
    // Botones inline
    if (cb) {
      await handleCallback(cb);
      return res.status(200).json({ ok: true });
    }

    if (!msg) return res.status(200).json({ ok: true, ignored: true });
    if (!isChatAllowed(msg.chat, msg.from)) {
      // Chat privado no autorizado: en vez de silencio total, avisar al grupo
      // con el user_id listo para copiar a TG_USERS (clave para el
      // onboarding de Elena: su primer mensaje no cae al vacio). Dedupe warm
      // por usuario para no spamear el grupo si insiste.
      const unauthRecent = _unauthWindow.filter(t => Date.now() - t < 3600000);
      if (msg.chat?.type === "private" && msg.from?.id && !_unauthNotified.has(msg.from.id) && unauthRecent.length < 3) {
        _unauthNotified.add(msg.from.id);
        _unauthWindow.length = 0; _unauthWindow.push(...unauthRecent, Date.now());
        const quien = esc([msg.from.first_name, msg.from.last_name].filter(Boolean).join(" ") || "¿?");
        const alias = msg.from.username ? ` (@${esc(msg.from.username)})` : "";
        await notifyTelegram(
          `👤 <b>Chat no autorizado con el bot</b>\n${quien}${alias} — user id: <code>${msg.from.id}</code>\nMensaje: "${esc((msg.text || msg.caption || "(voz/foto)").slice(0, 80))}"\n\nPara autorizarle: añadir el id a TG_USERS en api/_telegram.js + deploy.`,
        ).catch(() => {});
        await tgSend(msg.chat.id, "Soy el asistente privado del obrador Vynia. He avisado al equipo — si eres de la casa, te activarán en breve. 🥐");
      }
      return res.status(200).json({ ok: true, ignored: true });
    }
    const chatId = msg.chat.id;

    // FEAT-100) Respuesta («Responder») a una pregunta de la oficina de Javi
    // (se hacen en el grupo VynIA): si la da Elena se guarda; si cita otro
    // miembro se ignora en silencio; en ambos casos NO sigue al flujo de pedidos. Antes de todo lo demas, porque
    // lo que Elena contesta a una pregunta no es un pedido ni una consulta.
    // Un mensaje que no cita una de esas preguntas pasa de largo sin coste.
    if (msg.reply_to_message && await registrarRespuesta(msg, {
      db: getPreguntasDb(),
      botId: botUserId(),
      elenaId: TG_USERS.ELENA,
      grupoId: VYNIA_GROUP_ID,
      puede: puedeEscribir,
      transcribir: transcribeVoice,
      reaccionar: (cid, mid) => tgCall("setMessageReaction", { chat_id: cid, message_id: mid, reaction: [{ type: "emoji", emoji: "👍" }] }),
      send: tgSend,
    })) {
      return res.status(200).json({ ok: true, pregunta: true });
    }
    // Elena escribe al bot por privado con una pregunta abierta en el grupo
    // (<24 h desde el envio, sin contestar): se le avisa UNA vez por pregunta y ese mensaje no va al flujo
    // de pedidos (I1). Si esta en mitad de otro flujo (nota, alta, texto de un
    // borrador) no se interrumpe.
    if (!msg.reply_to_message && msg.from?.id === TG_USERS.ELENA && await avisarSiHayPreguntaAbierta(msg, {
      db: getPreguntasDb(),
      elenaId: TG_USERS.ELENA,
      grupoId: VYNIA_GROUP_ID,
      send: tgSend,
      enFlujo: () => !!(getAwaitingNota(msg.from.id) || getAwaitingAlta(msg.from.id) || getAwaitingTextoBorrador(msg.from.id)),
    })) {
      return res.status(200).json({ ok: true, pregunta_abierta: true });
    }

    // 0) Trazabilidad: si esta persona pidió /albaran, su siguiente foto/archivo
    // va al flujo de albaranes (no al parser de pedidos). One-shot. Ya estamos
    // dentro de la deduplicación de _seenUpdates (arriba), así que un reenvío del
    // mismo update no se procesa dos veces.
    if (isAwaitingAlbaran(msg.from?.id) && (msg.document || (Array.isArray(msg.photo) && msg.photo.length > 0))) {
      const albaranFile = pickAlbaranFile(msg);
      if (albaranFile?.unsupported) {
        // No consumimos el flag: dejamos que reintente con un tipo válido.
        await tgSend(chatId, "Ese tipo de archivo no lo puedo leer como albarán. Mándame una foto o un archivo JPG/PNG/PDF.", msg.message_id);
        return res.status(200).json({ ok: true });
      }
      clearAwaitingAlbaran(msg.from.id); // una foto = un albarán
      await handleAlbaranFoto(chatId, msg.from.id, albaranFile, msg.message_id);
      return res.status(200).json({ ok: true });
    }

    // 0b) Trazabilidad: si esta persona pidió /receta, su siguiente PDF va al
    // flujo de recetas. One-shot. Igual que albaranes, dentro de la dedup de
    // _seenUpdates (arriba).
    if (isAwaitingReceta(msg.from?.id) && msg.document) {
      const recetaFile = pickRecetaFile(msg);
      if (recetaFile?.unsupported) {
        // No consumimos el flag: dejamos que reintente con un PDF.
        await tgSend(chatId, "La receta tiene que ser un PDF. Mándame el archivo en formato PDF, por favor.", msg.message_id);
        return res.status(200).json({ ok: true });
      }
      clearAwaitingReceta(msg.from.id); // un PDF = una receta
      await handleRecetaPdf(chatId, msg.from.id, recetaFile, msg.message_id);
      return res.status(200).json({ ok: true });
    }

    // 0c) Trazabilidad: si esta persona pidió /cierre, su siguiente foto/archivo
    // (hoja de fin de jornada) va al flujo de cierre del día. One-shot, dentro de
    // la dedup de _seenUpdates (arriba).
    if (isAwaitingCierre(msg.from?.id) && (msg.document || (Array.isArray(msg.photo) && msg.photo.length > 0))) {
      const cierreFile = pickCierreFile(msg);
      if (cierreFile?.unsupported) {
        await tgSend(chatId, "Ese tipo de archivo no lo puedo leer como hoja de cierre. Mándame una foto o un archivo JPG/PNG/PDF.", msg.message_id);
        return res.status(200).json({ ok: true });
      }
      clearAwaitingCierre(msg.from.id); // una hoja = un cierre
      await handleCierreDoc(chatId, msg.from.id, cierreFile, msg.message_id);
      return res.status(200).json({ ok: true });
    }

    // 0d) Trazabilidad por CAPTION / mensaje citado: una foto o documento con un
    // pie de texto (o cita) que menciona el tipo de documento se enruta a Traza
    // sin comando previo (mejora #1 — bug real: pie "Este es el cierre del día
    // 10 de julio" → el bot no lo entendía). One-shot, dentro de la dedup arriba.
    const tieneAdjunto = msg.document || (Array.isArray(msg.photo) && msg.photo.length > 0);
    if (tieneAdjunto) {
      const capText = `${msg.caption || ""} ${msg.reply_to_message?.text || msg.reply_to_message?.caption || ""}`;
      const ruta = rutaTrazaPorCaption(capText);
      if (ruta && !puedeEscribir(msg.from)) { // FIX-88: albaran/cierre son escrituras en Trazabilidad
        logWriteDenied(msg.from, chatId, `caption:${ruta}`);
        await tgSend(chatId, WRITE_DENIED_MSG, msg.message_id);
        return res.status(200).json({ ok: true, denied: "write" });
      }
      if (ruta === "cierre") {
        const f = pickCierreFile(msg);
        if (f?.unsupported) {
          await tgSend(chatId, "Ese tipo de archivo no lo puedo leer como hoja de cierre. Mándame una foto o un archivo JPG/PNG/PDF.", msg.message_id);
        } else {
          await handleCierreDoc(chatId, msg.from?.id, f, msg.message_id);
        }
        return res.status(200).json({ ok: true });
      }
      if (ruta === "albaran") {
        const f = pickAlbaranFile(msg);
        if (f?.unsupported) {
          await tgSend(chatId, "Ese tipo de archivo no lo puedo leer como albarán. Mándame una foto o un archivo JPG/PNG/PDF.", msg.message_id);
        } else {
          await handleAlbaranFoto(chatId, msg.from?.id, f, msg.message_id);
        }
        return res.status(200).json({ ok: true });
      }
    }

    // 1) Obtener texto (voz → STT) e imagen (foto → base64 para vision)
    let text = (msg.text || msg.caption || "").trim();
    const voice = msg.voice || msg.audio;
    let imageBase64 = null;

    if (!text && voice) {
      if (voice.duration > 120) {
        await tgSend(chatId, "El audio supera los 2 minutos — mándalo más corto, por favor.", msg.message_id);
        return res.status(200).json({ ok: true });
      }
      text = await transcribeVoice(voice.file_id);
      if (!text) {
        await tgSend(chatId, "No he podido transcribir el audio. ¿Puedes repetirlo?", msg.message_id);
        return res.status(200).json({ ok: true });
      }
    }

    if (Array.isArray(msg.photo) && msg.photo.length > 0) {
      // Telegram manda varias resoluciones; la ultima es la mayor
      const best = msg.photo[msg.photo.length - 1];
      const buf = await tgFileToBuffer(best.file_id);
      if (buf.length > 4.5 * 1024 * 1024) {
        await tgSend(chatId, "La imagen es demasiado grande. Manda una captura normal, por favor.", msg.message_id);
        return res.status(200).json({ ok: true });
      }
      imageBase64 = buf.toString("base64");
    }

    if (!text && !imageBase64) return res.status(200).json({ ok: true, ignored: true });

    // 1a-bis) /fallo — reporte humano de avería → issue de Sentry (FEAT-90).
    // Interceptado antes de cualquier IA: allow-list propia, silencio al resto.
    if (await handleFalloCommand(msg, chatId)) {
      return res.status(200).json({ ok: true });
    }

    // 1a-ter) /resuelto — cierra el bucle: Javi confirma que el fix de un
    // /fallo ya está en producción y el bot avisa al grupo (FEAT-91).
    // Interceptado antes de cualquier IA: allow-list propia (solo Javi).
    if (await handleResueltoCommand(msg, chatId)) {
      return res.status(200).json({ ok: true });
    }

    // 1b) Captura del nombre para alta rápida (mejora #2): si esta persona lanzó
    // /ingrediente o /proveedor sin nombre, su siguiente texto es el nombre.
    const altaPend = getAwaitingAlta(msg.from?.id);
    if (altaPend && text && !text.startsWith("/")) {
      clearAwaitingAlta(msg.from.id);
      const { nombre, refrigerado } = parseAltaTexto(text);
      const replyAlta = async (t, kb) => { await tgSend(chatId, t, msg.message_id, kb); };
      await handleAltaConfirmar(replyAlta, { tipo: altaPend.tipo, nombre, refrigerado });
      return res.status(200).json({ ok: true });
    }

    // 1c) Captura de la nota manual del pedido (petición de Elena): si pulsó
    // «Añadir nota» en la confirmación, su siguiente texto es la nota. "no" (o
    // similar) deja el pedido sin nota. Re-muestra la confirmación con botones.
    const notaPend = getAwaitingNota(msg.from?.id);
    if (notaPend && text && !text.startsWith("/")) {
      clearAwaitingNota(msg.from.id);
      const limpio = text.trim();
      const sinNota = /^(no|nada|ninguna|sin nota|d[eé]jalo|dejalo)\.?$/i.test(limpio);
      const ref = { ...notaPend.ref, notas: sinNota ? null : limpio.slice(0, 1800) };
      const replyNota = async (t, kb) => { await tgSend(chatId, t, msg.message_id, kb); };
      await mostrarConfirmacionPedido(replyNota, ref);
      return res.status(200).json({ ok: true });
    }

    // 1d) FEAT-98: respuesta escrita (o dictada) tras pulsar «✍️ Otro» en un
    // producto, una cantidad o «cambiar producto»: se aplica SIN IA a la línea
    // que se estaba preguntando (matchCatalogo), conservando su cantidad.
    // Es de UN SOLO USO (revisión R4, 3.ª pasada): el siguiente mensaje de esa
    // persona en ese chat lo consume o lo desarma — también una captura o un
    // «ok». Y solo se toma como respuesta si lo parece: sin cita a otro
    // mensaje, sin ser un ok/no, sin «?», y en producto de 4 palabras o menos
    // (o que case con el catálogo); en cantidad, con una cifra. Si no, sigue
    // su camino normal («apunta 2 chapatas para Ana el sábado» es un pedido
    // nuevo, no el nombre de un producto).
    // Cliente y fecha (revisión H2b) no se aplican aquí sin IA: el mensaje
    // sigue su camino, pero ATADO a ese pedido como si citara su pregunta
    // (`refPorOtro`, lo usa el merge de más abajo).
    const textoPend = getAwaitingTextoBorrador(msg.from?.id);
    let consumeTexto = false;
    let refPorOtro = null;
    if (textoPend && textoPend.chatId === chatId) {
      const citaOtro = !!msg.reply_to_message && msg.reply_to_message.message_id !== textoPend.msgId;
      const esConfirmacion = /^(ok|sí|si|vale|confirmo|confirmar|dale|no|cancela|cancelar|anula)\.?$/i.test(text);
      const palabras = text.trim().split(/\s+/).filter(Boolean).length;
      const base = !!text && !imageBase64 && !text.startsWith("/") && !citaOtro && !esConfirmacion && !/[?¿]/.test(text) && puedeEscribir(msg.from);
      if (textoPend.modo === "cliente" || textoPend.modo === "fecha") {
        if (base && palabras <= 8) refPorOtro = textoPend.ref;
      } else {
        const pareceRespuesta = textoPend.modo === "cantidad"
          ? /\d/.test(text)
          : palabras <= 4 || !!matchCatalogo(text, await loadCatalog());
        consumeTexto = base && pareceRespuesta;
      }
      clearAwaitingTextoBorrador(msg.from.id); // un solo uso, se consuma o no
    }
    if (consumeTexto) {
      if (textoPend.msgId) await quitarBotones(chatId, textoPend.msgId);
      const catalogT = await loadCatalog();
      const r = aplicarTextoBorrador(textoPend.ref, textoPend.modo, text, catalogT, matchCatalogo);
      if (r.efecto && textoPend.ref._d) {
        anotarEvento({ ...r.efecto, via: voice ? "voz" : "texto", d: textoPend.ref._d, quien: quienEs(msg.from) });
      }
      if (r.aviso) await tgSend(chatId, r.aviso, msg.message_id);
      const replyT = (t, kb) => tgSend(chatId, t, msg.message_id, kb);
      await pintarVistaBorrador(r, { reply: replyT, chatId, from: msg.from });
      return res.status(200).json({ ok: true });
    }

    // 2) Confirmacion por reply (fallback de los botones)
    if (/^(ok|sí|si|vale|confirmo|confirmar|dale)\.?$/i.test(text) && msg.reply_to_message) {
      const ref = refDeCita(msg); // FEAT-98 (E5): solo refs de mensajes del bot
      if (esPedidoConfirmable(ref)) {  // refs PARCIALES (seguimiento) y de ALTA no son pedidos confirmables
        if (!puedeEscribir(msg.from)) { // FIX-88: el "ok" por reply es una confirmacion como el boton
          logWriteDenied(msg.from, chatId, "reply-ok");
          await tgSend(chatId, WRITE_DENIED_MSG, msg.message_id);
          return res.status(200).json({ ok: true, denied: "write" });
        }
        const refKey = claveCreacion(ref); // FEAT-98: por borrador si lo hay
        if (seenBefore(_createdRefs, refKey)) {
          await tgSend(chatId, "Ese pedido ya se había creado. ✅", msg.message_id);
          return res.status(200).json({ ok: true });
        }
        // FIX P2: liberar el refHash si la creacion falla (reintento posible)
        try {
          const resultado = await crearPedidoNotion(ref).catch(medirFallo(ref, msg.from));
          if (ref._d) {
            anotarEvento({ tipo: "creado", d: ref._d, n_lineas: ref.lineas.length, n_creadas: resultado.created, n_fallidas: resultado.failed?.length || 0, via: "texto", quien: quienEs(msg.from) });
            cerrarBorradorWarm(chatId, ref._d);
            desarmarTextoDeBorrador(ref._d);
          }
          // Revisión R7: sin depender de que Telegram mande `reply_markup` dentro
          // de `reply_to_message` (no está documentado); «not modified» se tolera.
          await quitarBotones(chatId, msg.reply_to_message.message_id);
          await tgSend(chatId, buildCreatedMsg(ref, resultado.created, resultado.failed), msg.message_id);
          await verificarYAvisar(chatId, ref, resultado); // FEAT-89
        } catch (e) {
          _createdRefs.delete(refKey);
          throw e;
        }
        return res.status(200).json({ ok: true });
      }
    }
    if (/^(no|cancela|cancelar|anula)\.?$/i.test(text) && refDeCita(msg)) {
      const refNo = refDeCita(msg);
      // Revisión R6: antes, a quien no puede escribir se le contestaba
      // «Pedido descartado» sin descartar nada. Ahora se le dice la verdad.
      if (!puedeEscribir(msg.from)) {
        logWriteDenied(msg.from, chatId, "reply-no");
        await tgSend(chatId, WRITE_DENIED_MSG, msg.message_id);
        return res.status(200).json({ ok: true, denied: "write" });
      }
      await quitarBotones(chatId, msg.reply_to_message.message_id);
      if (refNo?._d) {
        anotarEvento({ tipo: "descartado", d: refNo._d, via: voice ? "voz" : "texto", quien: quienEs(msg.from) });
        cerrarBorradorWarm(chatId, refNo._d);
        desarmarTextoDeBorrador(refNo._d); // revisión R1
      }
      await tgSend(chatId, "Pedido descartado. No se ha creado nada.", msg.message_id);
      return res.status(200).json({ ok: true });
    }

    // 3) Clasificar intencion (texto y/o imagen), con contexto conversacional
    // (reply al bot y/o ultimo intercambio warm de este chat)
    const ctxParts = [];
    if (msg.reply_to_message?.text && !refDeCita(msg)) {
      ctxParts.push(`Mensaje del bot al que responde el usuario: ${msg.reply_to_message.text.slice(0, 300)}`);
    }
    const warmCtx = getChatContext(chatId);
    if (warmCtx) {
      ctxParts.push(`Mensaje anterior del usuario: ${warmCtx.user}`);
      ctxParts.push(`Respuesta anterior del bot: ${warmCtx.bot}`);
    }
    const contextText = ctxParts.join("\n") || null;

    const catalog = await loadCatalog();
    // Comandos nativos (/hoy, /sobra...) → intent directo sin IA
    const cmdIntent = commandToIntent(text);
    let intent = cmdIntent || await classifyIntent(text.slice(0, 2000), catalog.map(c => c.nombre), imageBase64, contextText);

    // FIX-63b: fusionar la respuesta corta con un pedido PARCIAL pendiente.
    // "¿Para qué fecha?" → "para el sábado" NO reconstituye el pedido por sí
    // solo (con capturas, el warm context guardaba user vacío y todo lo
    // extraído se perdía — dead-end verificado en producción). El parcial viaja
    // en el ref oculto de la pregunta (robusto: reply) y en warm.pending
    // (respuestas sin reply). Merge conservador: solo si el mensaje nuevo NO es
    // una consulta con entidad propia y no trae sus propias líneas.
    // FEAT-98 (revisión E1/E3): quien no puede escribir no consume el borrador
    // de Elena (antes su charla le retiraba los botones y contaba como
    // respuesta), y un pedido NUEVO no se mezcla con el pendiente: una captura
    // que no cita la pregunta, o un cliente/teléfono distinto, es otro pedido
    // — el pendiente sigue vivo en su propio mensaje.
    if (!cmdIntent && puedeEscribir(msg.from)) {
      const replyRef = refDeCita(msg);
      const citada = !!(replyRef && replyRef._p);
      // «✍️ Otro» de cliente/fecha ata la respuesta a su pedido… salvo que lo
      // escrito sea claramente OTRO pedido: productos con otra clienta u otro
      // teléfono (revisión X3). Entonces decide la regla de pedido nuevo.
      const atada = refPorOtro && !(intent.lineas?.length && (
        (intent.cliente && refPorOtro.cliente && !mismoCliente(intent.cliente, refPorOtro.cliente)) ||
        (intent.telefono && refPorOtro.telefono && normalizeTel(intent.telefono) !== normalizeTel(refPorOtro.telefono))
      )) ? refPorOtro : null;
      const explicita = citada || !!atada; // citar la pregunta, o «✍️ Otro» de cliente/fecha
      // Sin cita, solo el borrador de la ÚLTIMA pregunta (ver setPendingOrder).
      const pending = citada ? replyRef : (atada || getChatContext(chatId)?.pending || null);
      const traeDatos = !!(intent.cliente || intent.telefono || intent.fecha || intent.hora || intent.lineas?.length || intent.nombre_perfil);
      // Revisiones R2/T4 y 3.ª pasada: ¿es el MISMO pedido o uno nuevo?
      //  - mismo teléfono, o mismo nombre sin teléfonos que choquen → el mismo
      //    (el teléfono es el id del cliente, FIX-59: un nombre que se solapa
      //    con OTRO número no basta);
      //  - una captura que no es de la misma clienta → pedido nuevo;
      //  - un mensaje con productos Y cliente/teléfono propios que no es de la
      //    misma clienta → pedido nuevo, aunque al pendiente le falte el
      //    cliente (antes «2 bollitos para Rosa» se metía en la captura sin
      //    nombre que había a medias, con su teléfono y sus chapatas);
      //  - sin productos, un cliente distinto es una corrección («perdona, es
      //    para Belén, el sábado»).
      const telDistinto = !!(pending && intent.telefono && pending.telefono && normalizeTel(intent.telefono) !== normalizeTel(pending.telefono));
      const mismoTel = !!(pending && intent.telefono && pending.telefono && !telDistinto);
      const mismoNombre = !!(pending && intent.cliente && pending.cliente && mismoCliente(intent.cliente, pending.cliente)) && !telDistinto;
      const mismaClienta = mismoTel || mismoNombre;
      const nuevaCaptura = !!imageBase64 && !explicita && !mismaClienta;
      // ¿Pedido NUEVO o respuesta/continuación? Solo es otro pedido si trae
      // productos Y choca con algo que el pendiente YA sabía: otro cliente,
      // otro teléfono u otra fecha (revisiones E1-texto, H1). Si no choca, es
      // la respuesta a lo que se preguntó (aunque añada productos: «Rosa, y
      // añade 2 chapatas»; o repita los que había: «es para Rosa, los tres
      // bollitos» cuando faltaba la clienta, revisión H3) y se fusiona sin pisar.
      const canon = (n) => {
        const c = matchCatalogo(String(n || ""), catalog);
        return c ? [normalizeName(c), normalizeName(formatoNormalDe(c, catalog))] : [normalizeName(n)];
      };
      const enPendiente = new Set([...(pending?.lineas || []).map((l) => normalizeName(l.nombre)), ...(pending?._u || []).map((e) => normalizeName(e.m || e.t))]);
      const repite = !!intent.lineas?.length && intent.lineas.every((l) => canon(l.nombre).some((n) => enPendiente.has(n)));
      // …y con la MISMA cantidad: entonces solo acompaña a otro dato («los 7
      // bollitos, pero para el viernes»). Con otra cantidad («2 bollitos») sí
      // puede ser la respuesta a «¿qué producto es?».
      const repiteExacto = repite && intent.lineas.every((l) => {
        const n = cantidadValida(l.cantidad);
        return (pending?.lineas || []).some((p) => canon(l.nombre).includes(normalizeName(p.nombre)) && p.cantidad === n);
      });
      const clienteChoca = !!(intent.cliente && pending?.cliente && !mismoCliente(intent.cliente, pending.cliente));
      const fechaChoca = !!(intent.fecha && pending?.fecha && intent.fecha !== pending.fecha);
      // Revisión X1/X2 (5.ª pasada): otra clienta u otro teléfono con productos
      // es SIEMPRE otro pedido, aunque repita el producto — tomarlo por una
      // corrección borraba el pedido de Ana sin que la tarjeta lo dijera. Para
      // cambiar la clienta de un pedido se cita su pregunta. `repite` solo
      // salva la fecha: «los tres bollitos, pero para el viernes».
      const nuevoPedido = !!pending && !explicita && !!intent.lineas?.length && (telDistinto || clienteChoca || (fechaChoca && !repite));
      // Revisión H1: si esto es OTRO pedido, el que esperaba respuesta deja de
      // ser «la última pregunta» (sus botones y citarlo siguen valiendo).
      if (!explicita && pending && (nuevoPedido || nuevaCaptura)) soltarPendiente(chatId);
      const mergeable = pending && !nuevaCaptura && !nuevoPedido && (
        explicita ||                                                         // respuesta explícita a la pregunta
        intent.accion === "crear_pedido" || (intent.accion === "otro" && traeDatos) || // continuación clara
        // "para el sábado" mal clasificado — pero no una PREGUNTA de verdad
        // («¿qué pedidos hay mañana?» con un pedido a medias se fusionaba).
        (intent.accion === "consulta_pedidos" && intent.fecha && text.length < 40 && !/[?¿]/.test(text))
      );
      if (mergeable && !(intent.lineas?.length && pending.lineas?.length && intent.accion !== "crear_pedido")) {
        intent = fusionarConParcial(pending, intent, { esRespuesta: !imageBase64, texto: text, repite: repiteExacto });
        // FEAT-98: se ha contestado por texto/voz a una pregunta que tenía
        // botones → se retiran (si no, quedaría viva una segunda rama del
        // mismo pedido) y la respuesta queda medida. R7: sin depender de que
        // Telegram mande `reply_markup` en la cita; «not modified» se tolera.
        const idPregunta = citada ? msg.reply_to_message.message_id : atada ? (textoPend?.msgId || null) : (pending._m || null);
        if (idPregunta) await quitarBotones(chatId, idPregunta);
        if (pending._d) {
          anotarEvento(pending._q === "fecha_corregir"
            ? { tipo: "correccion", d: pending._d, cambio: "fecha", via: voice ? "voz" : "texto", quien: quienEs(msg.from) }
            : { tipo: "respuesta", d: pending._d, motivo: pending._q || null, via: voice ? "voz" : "texto", quien: quienEs(msg.from) });
        }
        cerrarBorradorWarm(chatId, pending._d); // consumido — el handler re-guardará si aún falta algo
      }
    }

    const fecha = intent.fecha || madridToday();
    const reply = async (t, kb) => {
      const out = await tgSend(chatId, t, msg.message_id, kb);
      setChatContext(chatId, text || (imageBase64 ? "(captura de pedido)" : ""), t);
      return out; // FEAT-98: el id del mensaje con botones (para retirarlos si se contesta por texto)
    };
    console.log(JSON.stringify({
      event: "tg.message",
      chatId,
      voz: !!voice,
      foto: !!imageBase64,
      texto: text.slice(0, 200),
      accion: intent.accion,
      fecha: intent.fecha || null,
    }));

    // FIX-88: un unico punto para los intents que escriben (tabla WRITE_INTENTS
    // + `/informe fijar`). Las consultas de abajo no pasan por aqui.
    if (esIntentDeEscritura(intent) && !puedeEscribir(msg.from)) {
      logWriteDenied(msg.from, chatId, `intent:${intent.accion}`);
      await tgSend(chatId, WRITE_DENIED_MSG, msg.message_id);
      return res.status(200).json({ ok: true, denied: "write" });
    }

    // Mejora #1: foto sin caption reconocible que NO parece un pedido → preguntar
    // si es albarán o cierre. El flujo de captura→pedido (accion crear_pedido) se
    // preserva intacto: solo desambiguamos cuando el clasificador NO ve un pedido.
    // FIX-88: la pregunta solo tiene sentido para quien puede escribir.
    if (imageBase64 && !cmdIntent && intent.accion !== "crear_pedido" && puedeEscribir(msg.from)) {
      const best = msg.photo[msg.photo.length - 1];
      setPendingTrzPhoto(chatId, msg.message_id, {
        file_id: best.file_id, file_unique_id: best.file_unique_id,
        media_type: "image/jpeg", fromId: msg.from?.id,
      });
      await reply(
        "No sé si esta foto es un <b>albarán</b> o la <b>hoja de cierre</b> del día. ¿Qué es?",
        [[
          { text: "📦 Albarán", callback_data: `trz|alb|${msg.message_id}` },
          { text: "📋 Cierre del día", callback_data: `trz|cie|${msg.message_id}` },
        ], [
          { text: "✖ Nada, era otra cosa", callback_data: "no" },
        ]],
      );
      return res.status(200).json({ ok: true });
    }

    if (intent.accion === "consulta_pedidos") {
      const pedidos = await queryPedidosFecha(fecha);
      await reply(fmtPedidosList(fecha, pedidos));

    } else if (intent.accion === "consulta_facturacion" || intent.accion === "consulta_caja") {
      // "Facturación" / "caja" / "ventas" del negocio = la CAJA DEL MOSTRADOR
      // registrada en SumUp (decisión de negocio 2026-07-05: la facturación real
      // de Vynia es lo que pasa por SumUp, mayoría efectivo — no los encargos de
      // Notion). Soporta un DÍA (fecha) o un PERIODO (desde/hasta). Los encargos
      // de Notion se consultan aparte ("¿cuántos pedidos/encargos en junio?").
      const esRango = intent.desde && intent.hasta;
      const diasRango = esRango ? diasEntre(intent.desde, intent.hasta) : 0;
      // Cap de rango: 1 año de SumUp son ~24 páginas; más allá se acerca al
      // maxDuration del webhook y podría devolver un total parcial.
      const caja = (esRango && (!Number.isFinite(diasRango) || diasRango < 0 || diasRango > 366))
        ? "RANGO_INVALIDO"
        : esRango
          ? await cajaSumUpRango(intent.desde, intent.hasta)
          : await cajaSumUp(fecha);
      const etiqueta = esRango ? `${intent.desde} → ${intent.hasta}` : fecha;
      if (caja === "RANGO_INVALIDO") {
        await reply("Ese periodo es demasiado amplio (máx 1 año). Pídemelo por trimestres o meses.");
      } else if (!caja) {
        await reply("No puedo leer la caja de SumUp ahora mismo (sin conexión o pendiente de configurar la API key).");
      } else if (caja.count === 0) {
        await reply(`<b>Caja — ${etiqueta}</b>\nSin cobros registrados en SumUp.`);
      } else {
        const lines = [
          `<b>Caja — ${etiqueta}</b>`,
          `${caja.count} cobro(s) — total <b>${fmtEUR(caja.total)}</b>`,
          `<i>Caja del mostrador registrada en SumUp (efectivo + tarjeta).</i>`,
        ];
        if (caja.refunds > 0) lines.push(`<i>(${fmtEUR(caja.refunds)} en devoluciones, no descontadas)</i>`);
        await reply(lines.join("\n"));
      }

    } else if (intent.accion === "consulta_produccion") {
      const { productos, numPedidos } = await queryProduccionFecha(fecha);
      if (productos.length === 0) {
        await reply(`Sin producción para el ${fecha}.`);
      } else {
        const lines = [`<b>Producción del ${fecha}</b> (${numPedidos} pedidos)`];
        for (const p of productos) lines.push(`· ${p.nombre}: <b>${p.uds}</b>`);
        await reply(lines.join("\n"));
      }

    } else if (intent.accion === "consulta_excedente") {
      // Disponible = plan de produccion (BD Planificacion) - unidades pedidas.
      // Misma logica que "Disponible para venta" del tab Produccion.
      const [plan, prod] = await Promise.all([querySurplusFecha(fecha), queryProduccionFecha(fecha)]);
      if (Object.keys(plan).length === 0) {
        await reply(`No hay plan de producción cargado para el ${fecha} (tab Producción → "Planificar producción"). Sin plan no puedo calcular el excedente.`);
      } else {
        const pedidoPorProducto = {};
        for (const p of prod.productos) pedidoPorProducto[p.nombre] = p.uds;
        const disponibles = Object.entries(plan)
          .map(([nombre, uds]) => ({ nombre, disponible: uds - (pedidoPorProducto[nombre] || 0) }))
          .filter(p => p.disponible > 0)
          .sort((a, b) => b.disponible - a.disponible);
        if (disponibles.length === 0) {
          await reply(`Sin excedente para el ${fecha}: todo lo planificado está pedido. 🎉`);
        } else {
          // Encabezado segun la fecha consultada — el texto se pega tal cual en
          // la difusion de WhatsApp, no puede decir "Hoy" si es para otro dia
          const hoyISO = madridToday();
          const encabezado = fecha === hoyISO
            ? "🍞 ¡Hoy en Vynia nos queda disponible!"
            : fecha === addDays(hoyISO, 1)
              ? "🍞 ¡Mañana en Vynia tendremos disponible!"
              : `🍞 El ${fecha} en Vynia tendremos disponible:`;
          const anuncio = [
            encabezado,
            ...disponibles.map(p => `· ${p.disponible}x ${esc(p.nombre)}`),
            ``,
            `Todo sin gluten y recién hecho. Escríbenos y te lo guardamos 😊`,
          ].join("\n");
          await reply(
            `<b>Excedente del ${fecha}</b> — texto listo para copiar y pegar en tu Estado o lista de difusión de WhatsApp:\n\n<code>${anuncio}</code>\n\n(mantén pulsado el bloque para copiarlo)`,
          );
        }
      }

    } else if (intent.accion === "crear_pedido") {
      await handleCrearPedidoIntent(reply, intent, catalog, (p, dCerrado) => (p ? setPendingOrder(chatId, p) : cerrarBorradorWarm(chatId, dCerrado)), text, {
        origen: imageBase64 ? "captura" : voice ? "voz" : "texto",
        quien: quienEs(msg.from),
        otrosAMedias: (id) => borradoresVivos(chatId).filter((p) => p._d !== id).length,
      });

    } else if (intent.accion === "consulta_informe") {
      await handleInformeIntent(reply, intent, msg.from?.id);

    } else if (intent.accion === "esperar_albaran") {
      setAwaitingAlbaran(msg.from?.id);
      await reply("📦 Vale, mándame ahora la foto del albarán.\nPara que lea bien los números de lote, mándamelo lo más nítido posible — mejor como <b>archivo/documento</b> sin comprimir (si lo mandas como foto normal, Telegram le baja la calidad).");

    } else if (intent.accion === "esperar_receta") {
      setAwaitingReceta(msg.from?.id);
      await reply("📄 Mándame ahora el PDF de la receta (como archivo/documento).");

    } else if (intent.accion === "esperar_cierre") {
      setAwaitingCierre(msg.from?.id);
      await reply("📸 Mándame la foto de la hoja de fin de jornada (la de pedidos y sobrante por producto).");

    } else if (intent.accion === "alta_pedir_nombre") {
      setAwaitingAlta(msg.from?.id, intent.tipo);
      await reply(intent.tipo === "proveedor"
        ? "Dime el <b>nombre del proveedor</b> que quieres dar de alta."
        : "Dime el <b>nombre del ingrediente</b> (añade ❄ o \"refrigerado\" si va en frío).");

    } else if (intent.accion === "alta_confirmar") {
      await handleAltaConfirmar(reply, intent);

    } else if (intent.accion === "cambiar_estado") {
      await handleCambiarEstadoIntent(reply, intent);

    } else if (intent.accion === "marcar_pagado") {
      await handleMarcarPagadoIntent(reply, intent);

    } else if (intent.accion === "consulta_libre") {
      const question = contextText
        ? `Contexto de la conversacion:\n${contextText}\n\nPregunta actual: ${text.slice(0, 1000)}`
        : text.slice(0, 1000);
      const answer = await runAnalystAgent(question);
      await reply(answer);

    } else if (intent.accion === "consulta_metricas") {
      const hoy = madridToday();
      const [historico, altas, ventasMes] = await Promise.all([
        queryPedidosHistorico(400),
        queryClientesAltas(),
        ventasProductosRango(`${hoy.slice(0, 7)}-01`, hoy),
      ]);
      const metricas = computeMetricasCEO(historico, altas, hoy);
      await reply(fmtMetricasMsg(metricas, ventasMes.productos));

    } else if (intent.accion === "consulta_horario") {
      const semana = await queryHorarioSemana();
      await reply(fmtHorarioSemanaMsg(semana, madridBdDayIndex()));

    } else if (intent.accion === "consulta_dormidos") {
      const actividad = await queryClientesActividad(365);
      await reply(fmtDormidosMsg(computeDormidos(actividad, madridToday())));

    } else if (intent.accion === "start") {
      await reply(BIENVENIDA);
    } else if (intent.accion === "ayuda") {
      await reply(AYUDA);
    } else {
      await reply(`No te he entendido. ${AYUDA}`);
    }

    return res.status(200).json({ ok: true });
  } catch (error) {
    logError("tg.webhook_error", error);
    try {
      const errChat = msg?.chat?.id || cb?.message?.chat?.id;
      if (errChat) await tgSend(errChat, `⚠️ Error procesando tu mensaje: ${esc((error?.message || "desconocido").slice(0, 150))}`, msg?.message_id);
    } catch { /* no-op */ }
    await flushSentry();
    return res.status(200).json({ ok: false });
  }
}

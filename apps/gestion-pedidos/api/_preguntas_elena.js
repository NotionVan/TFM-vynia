import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { logError } from "./_notion.js";
import { esc } from "./_notify.js";
import { TG_USERS, VYNIA_GROUP_ID } from "./_telegram.js";

// ─── FEAT-100: los agentes de Javi preguntan a Elena por el bot de Telegram ───
//
// Canal de ALCANCE MINIMO. Un agente deja un BORRADOR (POST); Javi lo aprueba
// con SU token y el hash del texto exacto que vio; solo entonces sale a Elena.
// Lo que ella conteste con «Responder» se guarda sin tratarse como pedido.
// Todo vive en `preguntas_elena` (Supabase, RLS cerrada; ver
// supabase/migrations/20261023130000_*.sql).
//
// Lo que no se negocia (condiciones de Rosi, revision A01/A07 + I1-I4):
//   - dos tokens PROPIOS (agente / aprobacion), solo su HASH en env, comparacion
//     en tiempo constante; distintos entre si y distintos de cualquier otro
//     secreto de la app (un token reutilizado se rechaza);
//   - NADA se envia sin aprobacion: el POST solo crea un borrador (I2);
//   - destinatario cerrado: el grupo «VynIA» (VYNIA_GROUP_ID: Javi, Elena y el
//     bot, nadie mas), JAMAS de la peticion; antes de enviar se comprueba que
//     el grupo tiene exactamente 3 miembros, y despues que el mensaje cayo alli.
//     Solo cuenta como respuesta lo que escribe Elena citando la pregunta (I3);
//   - el texto de una pregunta no lleva telefonos ni correos (viaja a un grupo);
//   - ritmo limitado de forma PERSISTENTE (RPC con lock, no memoria warm);
//   - cada envio registrado (agente, id, message_id);
//   - el texto saliente lleva siempre la linea «oficina de Javi»;
//   - sin tokens ni textos de pregunta en logs.
// Prefijo `_` → no cuenta como funcion serverless.

export const LIMITE_HORA = 5;
export const LIMITE_DIA = 20;
export const TEXTO_MAX = 1000;
export const AGENTE_RE = /^[\p{L}\p{N} ._-]{1,40}$/u;
export const LIMITE_BORRADORES = 10;
export const CAMPOS_PERMITIDOS = ["agente", "texto"];
export const CAMPOS_ACCION = ["accion", "id", "texto_sha256"];
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SHA_RE = /^[0-9a-f]{64}$/i;
// Otros secretos de la app: ningun token del canal puede ser uno de ellos.
export const ENV_SECRETOS_AJENOS = ["CRON_SECRET", "RESUELTO_SECRET", "SUPABASE_SECRET_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "SENTRY_ISSUES_TOKEN", "NOTION_TOKEN", "ANTHROPIC_API_KEY", "TRAZABILIDAD_API_KEY", "SUMUP_API_KEY", "GROQ_API_KEY", "BLOB_READ_WRITE_TOKEN"];
// Cabecera fija de TODO mensaje saliente. El webhook la usa para reconocer que
// una respuesta contesta a una de estas preguntas (y no a un pedido).
export const CABECERA = "🗂 Pregunta de la oficina de Javi";
const CABECERA_CLAVE = "Pregunta de la oficina de Javi";

let _db = null;
export function getDb() {
  if (_db) return _db;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return null;
  _db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return _db;
}

export function sha256Hex(s) {
  return crypto.createHash("sha256").update(String(s), "utf8").digest("hex");
}

// Tokens en `Authorization: Bearer <token>`; en env solo su SHA-256 (hex):
//   PREGUNTAS_ELENA_TOKEN_SHA256      → rol "agente"    (crear borradores, leer)
//   PREGUNTAS_ELENA_APROBACION_SHA256 → rol "aprobador" (Javi: aprobar → enviar)
// Se comparan HASHES (longitud fija) en tiempo constante, contra los dos, sin
// salir antes. Falla cerrado: sin hash de agente valido, o con los dos hashes
// iguales (el agente se aprobaria solo), → 503. Sin hash de aprobacion los
// agentes siguen pudiendo dejar borradores, pero nada puede salir.
const HEX64 = /^[0-9a-f]{64}$/;
const norm = (h) => String(h || "").trim().toLowerCase();

// ¿El token recibido es, en realidad, otro secreto de la app? (menor de Rosi)
export function esSecretoAjeno(token, env = process.env) {
  const h = Buffer.from(sha256Hex(token), "hex");
  for (const k of ENV_SECRETOS_AJENOS) {
    const v = env[k];
    if (!v) continue;
    if (crypto.timingSafeEqual(h, Buffer.from(sha256Hex(v), "hex"))) return true;
  }
  return false;
}

// → { ok:true, rol } | { ok:false, status, error }
export function identificarToken(authHeader, { agenteHash, aprobacionHash } = {}, env = process.env) {
  const ha = norm(agenteHash);
  const hp = norm(aprobacionHash);
  if (!HEX64.test(ha)) return { ok: false, status: 503, error: "Canal no configurado" };
  if (hp && (!HEX64.test(hp) || hp === ha)) return { ok: false, status: 503, error: "Canal no configurado" };
  const m = /^Bearer\s+(\S+)$/i.exec(String(authHeader || ""));
  if (!m) return { ok: false, status: 401, error: "Token ausente o mal formado" };
  if (esSecretoAjeno(m[1], env)) return { ok: false, status: 401, error: "Token invalido" };
  const recibido = Buffer.from(sha256Hex(m[1]), "hex");
  const esAgente = crypto.timingSafeEqual(recibido, Buffer.from(ha, "hex"));
  const esAprobador = hp ? crypto.timingSafeEqual(recibido, Buffer.from(hp, "hex")) : false;
  if (esAprobador) return { ok: true, rol: "aprobador" };
  if (esAgente) return { ok: true, rol: "agente" };
  return { ok: false, status: 401, error: "Token invalido" };
}

// Compat: una sola comprobacion contra un hash.
export function verificarToken(authHeader, hashEnv) {
  const r = identificarToken(authHeader, { agenteHash: hashEnv });
  return r.ok ? { ok: true } : r;
}

// El destinatario NO se configura ni se recibe: es el grupo «VynIA» (decision
// de Javi, 23-oct-2026). Miembros esperados: Javi, Elena y el bot.
export const MIEMBROS_GRUPO = 3;
export function chatDestino() { return VYNIA_GROUP_ID; }
export const RX_DIGITOS = /\d{6,}/;
export const RX_CORREO = /[^\s@]+@[^\s@]+\.[^\s@]+/;
// Reservada que nunca se resolvio (proceso muerto entre reservar y enviar): el
// SQL la pasa a fallida pasados estos minutos (ver la migracion).
export const RESERVADA_CADUCA_MIN = 10;

export function validarPregunta(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Cuerpo JSON invalido" };
  const extra = Object.keys(body).filter((k) => !CAMPOS_PERMITIDOS.includes(k));
  if (extra.length) return { ok: false, error: `Campo no permitido: ${extra[0].slice(0, 30)} (el destinatario no se elige)` };
  const agente = typeof body.agente === "string" ? body.agente.trim() : "";
  if (!AGENTE_RE.test(agente)) return { ok: false, error: "agente: 1-40 caracteres (letras, numeros, espacio . _ -)" };
  const texto = typeof body.texto === "string" ? body.texto.trim() : "";
  if (!texto) return { ok: false, error: "texto vacio" };
  if (texto.length > TEXTO_MAX) return { ok: false, error: `texto: maximo ${TEXTO_MAX} caracteres` };
  // El texto va a un grupo: ni telefonos (6+ digitos seguidos) ni correos.
  if (RX_DIGITOS.test(texto)) return { ok: false, error: "texto: no puede llevar numeros largos (telefonos, DNI…): la pregunta sale a un grupo" };
  if (RX_CORREO.test(texto)) return { ok: false, error: "texto: no puede llevar correos electronicos: la pregunta sale a un grupo" };
  return { ok: true, agente, texto };
}

// Cuerpo de una accion sobre un borrador: { accion: "aprobar"|"descartar", id, texto_sha256 }
export function validarAccion(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Cuerpo JSON invalido" };
  const extra = Object.keys(body).filter((k) => !CAMPOS_ACCION.includes(k));
  if (extra.length) return { ok: false, error: `Campo no permitido: ${extra[0].slice(0, 30)}` };
  if (body.accion !== "aprobar" && body.accion !== "descartar") return { ok: false, error: "accion: aprobar o descartar" };
  if (typeof body.id !== "string" || !UUID_RE.test(body.id)) return { ok: false, error: "id invalido" };
  if (body.accion === "aprobar" && !(typeof body.texto_sha256 === "string" && SHA_RE.test(body.texto_sha256))) {
    return { ok: false, error: "texto_sha256: el hash del texto que se aprueba (lo devuelve el borrador)" };
  }
  return { ok: true, accion: body.accion, id: body.id, sha: body.accion === "aprobar" ? body.texto_sha256.toLowerCase() : null };
}

export function componerMensaje(texto) {
  return `${esc(CABECERA)}\n\n${esc(texto)}\n\n<i>Contéstame pulsando «Responder» sobre este mensaje. Esto no es un pedido.</i>`;
}

export function esMensajeDePregunta(citado) {
  return typeof citado?.text === "string" && citado.text.slice(0, 80).includes(CABECERA_CLAVE);
}

// POST (agente): deja un BORRADOR. No envia nada.
// `deps`: { db }
export async function crearBorrador({ agente, texto }, { db }) {
  const { data: res, error } = await db.rpc("crear_borrador_pregunta_elena", {
    p_agente: agente, p_texto: texto, p_max_borradores: LIMITE_BORRADORES,
  });
  if (error || !res) {
    logError("preguntas.borrador_failed", error || new Error("rpc sin respuesta"), { agente });
    return { status: 502, body: { ok: false, error: "No se pudo registrar el borrador" } };
  }
  if (!res.ok) {
    return { status: 429, retryAfter: 3600, body: { ok: false, error: `Demasiados borradores sin aprobar (maximo ${LIMITE_BORRADORES})` } };
  }
  return { status: 201, body: { ok: true, id: res.id, estado: "borrador", texto_sha256: res.texto_sha256, aviso: "Borrador: no se ha enviado nada. Javi lo aprueba con su token." } };
}

// POST accion=descartar (agente o aprobador). Solo borradores.
export async function descartarBorrador({ id }, { db }) {
  const { data, error } = await db.from("preguntas_elena").update({ estado: "descartada" })
    .eq("id", id).eq("tipo", "pregunta").eq("estado", "borrador").select("id");
  if (error) {
    logError("preguntas.descarte_failed", error, { id });
    return { status: 502, body: { ok: false, error: "No se pudo descartar" } };
  }
  if (!data || !data.length) return { status: 409, body: { ok: false, error: "No existe ese borrador (o ya no es un borrador)" } };
  return { status: 200, body: { ok: true, id, estado: "descartada" } };
}

// Marca una reservada como fallida; si ni eso se puede, a Sentry (la fila
// quedaria «reservada» hasta que el SQL la caduque).
async function marcarFallida(db, id, agente) {
  const { error } = await db.from("preguntas_elena").update({ estado: "fallida" }).eq("id", id);
  if (error) logError("preguntas.fallida_no_marcada", error, { id, agente });
}

// POST accion=aprobar (solo aprobador): reserva (con limite y comprobando el
// hash del texto) → comprueba el grupo → envia → comprueba donde cayo → registra.
// `deps`: { db, send(chatId, html) → respuesta cruda de la Bot API,
//           memberCount(chatId) → respuesta cruda de getChatMemberCount, chatId } — inyectables.
export async function aprobarYEnviar({ id, sha }, { db, send, memberCount, chatId }) {
  const { data: res, error } = await db.rpc("aprobar_pregunta_elena", {
    p_id: id, p_sha256: sha, p_max_hora: LIMITE_HORA, p_max_dia: LIMITE_DIA,
  });
  if (error || !res) {
    logError("preguntas.reserva_failed", error || new Error("rpc sin respuesta"), { id });
    return { status: 502, body: { ok: false, error: "No se pudo aprobar la pregunta" } };
  }
  if (!res.ok) {
    if (res.motivo === "hora" || res.motivo === "dia") {
      return { status: 429, retryAfter: res.motivo === "hora" ? 3600 : 86400, body: { ok: false, error: `Limite de preguntas alcanzado (${res.motivo === "hora" ? `${LIMITE_HORA} por hora` : `${LIMITE_DIA} al dia`})` } };
    }
    if (res.motivo === "texto_distinto") return { status: 409, body: { ok: false, error: "El texto del borrador no es el que se aprueba (hash distinto). No se envia." } };
    if (res.motivo === "no_existe") return { status: 404, body: { ok: false, error: "No existe esa pregunta" } };
    return { status: 409, body: { ok: false, error: "Esa pregunta ya no es un borrador", estado: res.estado || null } };
  }
  const { agente, texto } = res;

  // El grupo debe tener exactamente Javi, Elena y el bot. Si no (alguien mas
  // dentro, o no se puede comprobar), NO sale nada.
  let miembros = null;
  try { const m = await memberCount(chatId); miembros = m?.ok ? m.result : null; } catch (e) { logError("preguntas.miembros_error", e, { id, agente }); }
  if (miembros !== MIEMBROS_GRUPO) {
    await marcarFallida(db, id, agente);
    logError("preguntas.grupo_no_valido", new Error("El grupo no tiene exactamente 3 miembros (o no se pudo comprobar)"), { id, agente, miembros });
    return { status: 409, body: { ok: false, id, error: `No se envia: el grupo VynIA debe tener exactamente ${MIEMBROS_GRUPO} miembros (Javi, Elena y el bot) y ahora ${miembros === null ? "no se ha podido comprobar" : `tiene ${miembros}`}.` } };
  }

  let sent = null;
  try { sent = await send(chatId, componerMensaje(texto)); } catch (e) { logError("preguntas.send_error", e, { id, agente }); }
  // El grupo se migro a supergrupo: el id viejo ya no vale. No se reintenta con
  // el nuevo (habria que revisar a mano que sigue siendo el mismo grupo).
  if (sent && sent.ok === false && sent.parameters?.migrate_to_chat_id) {
    await marcarFallida(db, id, agente);
    logError("preguntas.grupo_migrado", new Error("Telegram indica que el grupo ha migrado a otro id"), { id, agente });
    return { status: 502, body: { ok: false, id, error: "El grupo VynIA ha cambiado de id (migrado a supergrupo). No se reintenta: hay que actualizar VYNIA_GROUP_ID a mano." } };
  }
  const messageId = sent?.result?.message_id;
  if (!sent?.ok || !messageId) {
    await marcarFallida(db, id, agente);
    logError("preguntas.send_failed", new Error("Telegram no confirmo el envio"), { id, agente });
    return { status: 502, body: { ok: false, error: "Telegram no confirmo el envio", id } };
  }
  // Donde cayo de verdad: el grupo, y como grupo (nunca un privado u otro chat).
  const destino = sent.result.chat;
  if (destino?.id !== chatId || !["group", "supergroup"].includes(destino?.type)) {
    await marcarFallida(db, id, agente);
    logError("preguntas.destino_inesperado", new Error("El mensaje no cayo en el grupo VynIA"), { id, agente, tipo: destino?.type || null });
    return { status: 502, body: { ok: false, id, error: "El mensaje no cayo en el grupo VynIA: no se registra. Revisalo a mano." } };
  }
  const { error: upErr } = await db.from("preguntas_elena")
    .update({ estado: "enviada", chat_id: chatId, telegram_message_id: messageId, enviada_en: new Date().toISOString() }).eq("id", id);
  if (upErr) {
    // El mensaje YA salio: no se miente con un error. Sin message_id guardado
    // las respuestas no se podran enlazar, y se dice.
    logError("preguntas.registro_failed", upErr, { id, agente });
    return { status: 201, body: { ok: true, id, telegram_message_id: messageId, aviso: "enviada pero sin registrar el message_id: las respuestas no se enlazaran" } };
  }
  return { status: 201, body: { ok: true, id, estado: "enviada", telegram_message_id: messageId } };
}

// GET: preguntas enviadas (o borradores pendientes, ?estado=borrador) con sus respuestas.
export async function listarPreguntas({ id, limite = 20, estado = "enviada" }, { db }) {
  const n = Math.min(Math.max(parseInt(limite, 10) || 20, 1), 100);
  const est = estado === "borrador" ? "borrador" : "enviada";
  let q = db.from("preguntas_elena").select("id, agente, texto, creada, enviada_en, estado")
    .eq("tipo", "pregunta").eq("estado", est).order(est === "enviada" ? "enviada_en" : "creada", { ascending: false }).limit(n);
  if (id) q = q.eq("id", id);
  const { data: preguntas, error } = await q;
  if (error) {
    logError("preguntas.list_failed", error, {});
    return { status: 502, body: { ok: false, error: "No se pudieron leer las preguntas" } };
  }
  if (est === "borrador") {
    return {
      status: 200,
      body: { ok: true, borradores: (preguntas || []).map((p) => ({ id: p.id, agente: p.agente, texto: p.texto, creada: p.creada, texto_sha256: sha256Hex(p.texto) })) },
    };
  }
  const ids = (preguntas || []).map((p) => p.id);
  let respuestas = [];
  if (ids.length) {
    const r = await db.from("preguntas_elena").select("pregunta_id, texto, creada")
      .eq("tipo", "respuesta").in("pregunta_id", ids).order("creada", { ascending: true });
    if (r.error) {
      logError("preguntas.list_failed", r.error, {});
      return { status: 502, body: { ok: false, error: "No se pudieron leer las respuestas" } };
    }
    respuestas = r.data || [];
  }
  return {
    status: 200,
    body: {
      ok: true,
      preguntas: (preguntas || []).map((p) => ({
        id: p.id, agente: p.agente, texto: p.texto, enviada: p.enviada_en || p.creada,
        respuestas: respuestas.filter((x) => x.pregunta_id === p.id).map((x) => ({ texto: x.texto, recibida: x.creada })),
      })),
    },
  };
}

// Webhook: ¿este mensaje contesta (Responder) a una de nuestras preguntas?
// Devuelve true si lo ha absorbido — el caller corta ahi y NO sigue al flujo de
// pedidos. Reconoce la pregunta por quien la escribio (el bot) y por su
// cabecera fija, sin tocar la BD si no es ninguna de las dos: un «ok» a una
// confirmacion de pedido pasa de largo sin coste. Si ES una pregunta nuestra y
// no se puede guardar, tambien se absorbe (nunca se reinterpreta como pedido)
// y se avisa a quien contesta.
// Las preguntas viven en el grupo «VynIA». Solo vale como respuesta lo que
// escribe Elena (from.id) en ese grupo citando la pregunta. Si cita la
// pregunta otro miembro (Javi), se absorbe EN SILENCIO: ni se guarda ni pasa a
// pedidos. Una cita desde otro chat (su privado) no es respuesta: sigue su
// camino normal.
// `deps`: { db, botId, elenaId, grupoId, puede(from), transcribir(fileId), reaccionar(chatId,msgId), send(chatId,text,replyTo) }
export async function registrarRespuesta(msg, deps) {
  const cita = msg?.reply_to_message;
  if (!cita?.message_id || !deps.botId || cita.from?.id !== deps.botId) return false;
  if (!esMensajeDePregunta(cita)) return false;
  const grupo = deps.grupoId ?? VYNIA_GROUP_ID;
  if (msg.chat?.id !== grupo) return false;
  const elena = deps.elenaId ?? TG_USERS.ELENA;
  if (msg.from?.id !== elena || !deps.puede(msg.from)) return true; // otro miembro: en silencio

  const chatId = msg.chat.id;
  const fallo = async (e, que) => {
    logError("preguntas.respuesta_failed", e, { que });
    try { await deps.send(chatId, "⚠️ No he podido guardar tu respuesta. Díselo a Javi directamente, por favor.", msg.message_id); } catch { /* ya esta en Sentry */ }
    return true;
  };
  if (!deps.db) return fallo(new Error("Supabase no configurado"), "sin-db");

  const { data: preg, error } = await deps.db.from("preguntas_elena").select("id")
    .eq("tipo", "pregunta").eq("estado", "enviada").eq("chat_id", chatId).eq("telegram_message_id", cita.message_id).maybeSingle();
  if (error) return fallo(error, "lookup");
  if (!preg) return fallo(new Error("pregunta no registrada"), "no-registrada");

  let texto = (msg.text || msg.caption || "").trim();
  const voz = msg.voice || msg.audio;
  if (!texto && voz) {
    try { texto = (await deps.transcribir(voz.file_id)) || ""; } catch (e) { logError("preguntas.stt_failed", e, {}); }
    texto = texto ? `[nota de voz] ${texto}` : "[nota de voz sin transcribir]";
  }
  if (!texto) texto = "[mensaje sin texto: foto o archivo]";
  texto = texto.slice(0, 4000);

  const { error: insErr } = await deps.db.from("preguntas_elena").insert({
    tipo: "respuesta", pregunta_id: preg.id, texto, chat_id: chatId, from_id: msg.from.id, telegram_message_id: msg.message_id,
  });
  // 23505 = el mismo mensaje reintentado por Telegram: ya estaba guardado.
  if (insErr && insErr.code !== "23505") return fallo(insErr, "insert");
  try { await deps.reaccionar(chatId, msg.message_id); } catch { /* acuse opcional */ }
  return true;
}

export const MSG_ACLARACION = "🗂 Tienes una pregunta sin contestar en VynIA (el grupo). Si lo que acabas de escribir era la respuesta, no he podido saber a cuál responde: ve al grupo, pulsa «Responder» sobre la pregunta y escríbela ahí. Si era otra cosa (un pedido, por ejemplo), mándalo otra vez y lo apunto.";

// I1 · Elena escribe al bot en su chat PRIVADO teniendo una pregunta abierta
// en el grupo (enviada hace <24 h, sin respuesta): su mensaje podria ser la
// respuesta. Se le avisa, por el privado, UNA vez por pregunta (reclamo
// atomico en BD) y ese primer mensaje NO sigue al flujo de pedidos; los
// siguientes si. Asi nunca se bloquea el flujo normal de pedidos mas de un
// mensaje. Solo texto o voz de Elena en su privado; fotos, archivos, comandos
// y todo lo que escriba en el grupo pasan de largo.
// `deps`: { db, elenaId, grupoId, send(chatId, text, replyTo), enFlujo() }
export async function avisarSiHayPreguntaAbierta(msg, deps) {
  const elena = deps.elenaId ?? TG_USERS.ELENA;
  if (!msg || msg.reply_to_message) return false;
  if (msg.from?.id !== elena || msg.chat?.id !== elena) return false;
  if (msg.photo || msg.document || msg.video || msg.sticker) return false;
  const texto = (msg.text || "").trim();
  if (texto.startsWith("/")) return false;
  if (!texto && !(msg.voice || msg.audio)) return false;
  if (!deps.db) return false; // sin BD no hay preguntas abiertas que mirar; no se bloquea nada
  if (deps.enFlujo?.()) return false; // esta contestando a otro flujo del bot (nota, alta…)
  try {
    // La pregunta abierta es la del GRUPO, no la del chat desde el que escribe.
    const { data, error } = await deps.db.rpc("reclamar_aclaracion_elena", { p_chat_id: deps.grupoId ?? VYNIA_GROUP_ID });
    if (error || !data?.ok) {
      if (error) logError("preguntas.aclaracion_failed", error, {});
      return false; // ante la duda, el flujo normal sigue
    }
    await deps.send(msg.chat.id, MSG_ACLARACION, msg.message_id);
    return true;
  } catch (e) {
    logError("preguntas.aclaracion_failed", e, {});
    return false;
  }
}

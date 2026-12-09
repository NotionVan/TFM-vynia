// ─── Transporte Telegram + STT (Fase 4 del plan de refactor) ───
//
// Capa de TRANSPORTE pura, extraída del monolito telegram-webhook.js (968 L):
// llamadas a la Bot API, envío con reintento plano (FIX-55), descarga de
// ficheros y transcripción de voz (Groq Whisper). SIN lógica de negocio ni
// conocimiento de intents/handlers — eso vive en el webhook (controller).
// Prefijo `_` → no cuenta como función serverless.

import crypto from "node:crypto";
import { logError } from "./_notion.js";

const TG_API = "https://api.telegram.org";

// FIX-86: FUENTE UNICA de los user ids de Telegram. Antes habia tres allow-lists
// que se contradecian (Javi aparecia con DOS ids distintos: 900000033 en
// ALLOWED_USER_IDS y RECORDATORIO_TG_USER, 900000011 en FALLO/RESUELTO) — hallazgo
// 4 de la auditoria del 7-sep. Verificado el 8-sep contra la tabla
// `identidades_telegram` de Trazabilidad (Supabase): Javi = 900000011,
// Elena = 900000022; el 900000033 no esta dado de alta en ningun sitio. Con
// ese id el recordatorio de las 07:00 pedia el informe como un usuario
// desconocido y su linea de huecos NUNCA pudo salir. Misma idea que REFACTOR-03
// con los nombres de propiedades de Notion: la contradiccion deja de ser
// posible por construccion. Cualquier allow-list se DERIVA de aqui.
export const TG_USERS = Object.freeze({
  JAVI: 900000011,
  ELENA: 900000022,
});

// Grupo de Telegram «VynIA» (= «Vynia — Alertas»): Javi, Elena y el bot, nadie
// mas. Fuente unica del id (Javi, 23-oct-2026, 13:59); el webhook y el canal de
// preguntas a Elena lo derivan de aqui.
export const VYNIA_GROUP_ID = -1009000000001;

// Comparación timing-safe de strings (secret token del webhook)
export function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
  } catch {
    return false;
  }
}

// `tolerar`: fragmentos de la `description` de un error de la Bot API que el
// llamante ESPERA y sabe manejar (FEAT-98: «message is not modified» al pulsar
// dos veces un botón que edita el mismo mensaje). Esos no van a Sentry y se
// devuelven como `{ ok: false, description }`; cualquier otro fallo, igual que
// siempre (logError + null).
export async function tgCall(method, body, { tolerar = [], conservarError = false } = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const resp = await fetch(`${TG_API}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const texto = await resp.text().catch(() => "");
    let j = null;
    try { j = JSON.parse(texto); } catch { /* no es JSON */ }
    const description = String(j?.description || "");
    const parameters = j?.parameters || null;
    if (description && tolerar.some((t) => description.includes(t))) return parameters ? { ok: false, description, parameters } : { ok: false, description };
    // FIX-85: un fallo de la Bot API llega a Sentry (antes solo al log de 1 dia).
    // M6: solo status y description; el cuerpo de la peticion/respuesta puede
    // llevar texto que se mando (nombres, preguntas) y no se registra.
    logError("tg.call_failed", new Error(`Bot API ${method} respondio ${resp.status}`), { method, status: resp.status, description: description.slice(0, 200) });
    // `conservarError`: el llamante necesita el motivo (p. ej. `parameters.migrate_to_chat_id`).
    return conservarError ? { ok: false, status: resp.status, description, parameters } : null;
  }
  return resp.json().catch(() => null);
}

// Id numérico del bot = la parte del token antes de «:». Sirve para saber si
// un mensaje citado lo escribió el bot (FEAT-98, revisión E5). Sin token → null.
export function botUserId() {
  const t = String(process.env.TELEGRAM_BOT_TOKEN || "");
  const m = /^(\d+):/.exec(t);
  return m ? Number(m[1]) : null;
}

const PARSEO = "can't parse entities";
const desescapar = (t) => t.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

export async function tgSend(chatId, text, replyToId, inlineKeyboard) {
  const body = { chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true };
  if (replyToId) body.reply_parameters = { message_id: replyToId, allow_sending_without_reply: true };
  if (inlineKeyboard) body.reply_markup = { inline_keyboard: inlineKeyboard };
  const out = await tgCall("sendMessage", body, { tolerar: [PARSEO] });
  // FIX-55 belt-and-braces: HTML roto → reintento en texto plano (mejor sin
  // formato que mensaje perdido). M5: solo si el error ES de parseo (antes se
  // reintentaba ante cualquier fallo, y un 403 o un 429 duplicaba la llamada),
  // y se deshacen las entidades (&lt; &amp;…) para que no salgan literales.
  if (out && out.ok === false && String(out.description || "").includes(PARSEO)) {
    logError("tg.parse_entities", new Error("Telegram rechazo el HTML del mensaje; se reenvia en texto plano"), { description: out.description.slice(0, 200) });
    const plain = { ...body, text: desescapar(text) };
    delete plain.parse_mode;
    return tgCall("sendMessage", plain);
  }
  return out;
}

export async function tgFileToBuffer(fileId) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const fileResp = await fetch(`${TG_API}/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`);
  if (!fileResp.ok) throw new Error(`getFile HTTP ${fileResp.status}`);
  const fileData = await fileResp.json().catch(() => ({ ok: false }));
  if (!fileData.ok) throw new Error("getFile fallo: " + JSON.stringify(fileData).slice(0, 200));
  const dl = await fetch(`${TG_API}/file/bot${token}/${fileData.result.file_path}`);
  if (!dl.ok) throw new Error(`descarga de fichero fallo: ${dl.status}`);
  return Buffer.from(await dl.arrayBuffer());
}

// ─── STT: nota de voz → texto (Groq Whisper) ───
export async function transcribeVoice(fileId) {
  const audioBuf = await tgFileToBuffer(fileId);
  const form = new FormData();
  form.append("file", new Blob([audioBuf]), "audio.ogg");
  form.append("model", "whisper-large-v3-turbo");
  form.append("language", "es");
  const groqResp = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
    body: form,
  });
  if (!groqResp.ok) throw new Error(`Groq STT fallo: ${groqResp.status} ${(await groqResp.text().catch(() => "")).slice(0, 200)}`);
  const out = await groqResp.json();
  return (out.text || "").trim();
}

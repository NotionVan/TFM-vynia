import { getDb, identificarToken, validarPregunta, validarAccion, crearBorrador, descartarBorrador, aprobarYEnviar, listarPreguntas, chatDestino, UUID_RE } from "./_preguntas_elena.js";
import { tgCall } from "./_telegram.js";
import { logError } from "./_notion.js";

// FEAT-100 · Canal de preguntas de los agentes de Javi a Elena por Telegram.
// Logica en `_preguntas_elena.js`; aqui solo el cableado HTTP.
//
//   POST /api/preguntas-elena {agente, texto}                 → 201 BORRADOR (no se envia nada)      [token de agente]
//   POST /api/preguntas-elena {accion:"aprobar", id, texto_sha256} → 201 envia a Elena              [token de aprobacion, solo Javi]
//   POST /api/preguntas-elena {accion:"descartar", id}        → 200                                  [agente o aprobacion]
//   GET  /api/preguntas-elena[?id=<uuid>&limite=20]           → preguntas enviadas con sus respuestas [cualquiera de los dos]
//   GET  /api/preguntas-elena?estado=borrador                 → borradores pendientes (con su hash)   [cualquiera de los dos]
//
// Auth: `Authorization: Bearer <token>` — dos tokens PROPIOS de este canal (solo
// sus SHA-256 viven en PREGUNTAS_ELENA_TOKEN_SHA256 y
// PREGUNTAS_ELENA_APROBACION_SHA256). Ni el CRON_SECRET ni un JWT de Supabase
// valen. El destinatario es siempre el grupo «VynIA» (VYNIA_GROUP_ID), nunca
// el body. Respuesta SIEMPRE JSON con la misma forma, tambien los errores.

// Envio crudo a la Bot API (sin el reintento en texto plano de tgSend): hace
// falta la respuesta entera (chat.id/type del mensaje enviado, y
// parameters.migrate_to_chat_id si el grupo cambio de id).
function enviarAlGrupo(chatId, html) {
  return tgCall("sendMessage", { chat_id: chatId, text: html, parse_mode: "HTML", disable_web_page_preview: true }, { conservarError: true });
}
function miembrosDelGrupo(chatId) {
  return tgCall("getChatMemberCount", { chat_id: chatId }, { conservarError: true });
}

function leerBody(req) {
  const b = req.body;
  if (b == null) return {};
  if (typeof b === "string") { try { return JSON.parse(b); } catch { return null; } }
  return b;
}

export default async function handler(req, res, deps = {}) {
  try {
    if (req.method !== "POST" && req.method !== "GET") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({ ok: false, error: "Method not allowed" });
    }
    const auth = identificarToken(req.headers?.authorization || req.headers?.Authorization, {
      agenteHash: process.env.PREGUNTAS_ELENA_TOKEN_SHA256,
      aprobacionHash: process.env.PREGUNTAS_ELENA_APROBACION_SHA256,
    });
    if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

    const db = deps.db || getDb();
    if (!db) return res.status(503).json({ ok: false, error: "Canal no configurado" });

    if (req.method === "GET") {
      const id = req.query?.id;
      if (id && !UUID_RE.test(String(id))) return res.status(400).json({ ok: false, error: "id invalido" });
      const out = await listarPreguntas({ id, limite: req.query?.limite, estado: req.query?.estado }, { db });
      return res.status(out.status).json(out.body);
    }

    const body = leerBody(req);
    if (body && typeof body === "object" && !Array.isArray(body) && "accion" in body) {
      const v = validarAccion(body);
      if (!v.ok) return res.status(400).json({ ok: false, error: v.error });
      if (v.accion === "descartar") {
        const out = await descartarBorrador({ id: v.id }, { db });
        return res.status(out.status).json(out.body);
      }
      // aprobar: solo con el token de aprobacion (el del agente NO vale)
      if (auth.rol !== "aprobador") return res.status(403).json({ ok: false, error: "Solo Javi aprueba: hace falta el token de aprobacion" });
      const out = await aprobarYEnviar({ id: v.id, sha: v.sha }, { db, send: deps.send || enviarAlGrupo, memberCount: deps.memberCount || miembrosDelGrupo, chatId: chatDestino() });
      if (out.retryAfter) res.setHeader("Retry-After", String(out.retryAfter));
      return res.status(out.status).json(out.body);
    }

    const v = validarPregunta(body);
    if (!v.ok) return res.status(400).json({ ok: false, error: v.error });
    const out = await crearBorrador(v, { db });
    if (out.retryAfter) res.setHeader("Retry-After", String(out.retryAfter));
    return res.status(out.status).json(out.body);
  } catch (e) {
    logError("preguntas.handler_failed", e, {});
    return res.status(500).json({ ok: false, error: "Error interno" });
  }
}

// ─── Alertas de fiabilidad via Telegram ───
//
// Canal de notificacion para eventos que antes morian en los logs (gap #1
// del INCIDENT-LOG: 4 de 6 incidentes se detectaron por auditoria manual,
// nunca por monitoreo). Primer consumidor: cron reconcile-orphans.
//
// Degradacion graceful: si faltan las env vars o Telegram falla, se loguea
// y se sigue — una alerta caida NUNCA debe romper el flujo que la emite.
//
// Env vars (Vercel, Sensitive):
//   TELEGRAM_BOT_TOKEN — token del bot (@BotFather)
//   TELEGRAM_CHAT_ID   — chat destino (puede ser un grupo para Javi+Elena)

import { logError } from "./_notion.js";

const TELEGRAM_TIMEOUT_MS = 5000;

// Escape para parse_mode HTML de Telegram (FIX-55). OBLIGATORIO en todo valor
// dinamico (nombres de cliente/producto, notas, transcripciones) interpolado
// en un mensaje: un "<" o "&" sin escapar hace que Telegram rechace el
// mensaje ENTERO con 400 — el brief/alerta se pierde en silencio.
export function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function sendOnce(token, chatId, text, useHtml) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TELEGRAM_TIMEOUT_MS);
  try {
    const body = { chat_id: chatId, text, disable_web_page_preview: true };
    if (useHtml) body.parse_mode = "HTML";
    const resp = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return resp;
  } finally {
    clearTimeout(timer);
  }
}

export async function notifyTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    // FIX-85: una env var vacia en produccion es exactamente INC-005 (canal mudo
    // sin que nadie lo sepa) — va a Sentry, no solo a los logs de 1 dia.
    logError("notify.skipped", new Error("TELEGRAM_BOT_TOKEN o TELEGRAM_CHAT_ID no configurados"));
    return { ok: false, skipped: true };
  }

  try {
    let resp = await sendOnce(token, chatId, text, true);
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      // Belt-and-braces: si el HTML esta roto (entidad sin escapar que se nos
      // haya escapado), reintentar SIN parse_mode — mejor mensaje plano que
      // mensaje perdido (leccion INC-005: el silencio es el peor fallo)
      if (resp.status === 400 && body.includes("can't parse entities")) {
        // Un retry plano significa que algun sink dejo HTML sin esc() — bug latente
        // de FIX-55 que hasta FIX-85 nadie veia.
        logError("notify.retry_plain", new Error("Telegram rechazo el HTML del mensaje"), { body: body.slice(0, 200) });
        resp = await sendOnce(token, chatId, text.replace(/<[^>]+>/g, ""), false);
        if (resp.ok) {
          console.log(JSON.stringify({ event: "notify.sent", chars: text.length, plain: true }));
          return { ok: true, plain: true };
        }
      }
      // FIX-85: el segundo canal — un fallo de envio al grupo es una issue de Sentry.
      logError("notify.failed", new Error(`Telegram respondio ${resp.status}`), {
        status: resp.status,
        body: body.slice(0, 300),
      });
      return { ok: false, status: resp.status };
    }
    console.log(JSON.stringify({ event: "notify.sent", chars: text.length }));
    return { ok: true };
  } catch (err) {
    logError("notify.error", err);
    return { ok: false, error: err?.message || String(err) };
  }
}

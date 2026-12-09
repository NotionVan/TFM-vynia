import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";

// Hard-coded allow-list: defense in depth on top of Supabase's
// signup-disabled + invite-only config. Only these emails can hit
// protected endpoints, even if they somehow obtain a valid JWT.
export const ALLOWED_EMAILS = [
  "admin@example.com",
  "usuario@example.com",
];
const ALLOWED_SET = new Set(ALLOWED_EMAILS.map((e) => e.toLowerCase().trim()));

// Module-level singleton — reused across warm function invocations.
// Initialized lazily so tests that don't set env vars don't fail at import time.
let _admin = null;
function getAdmin() {
  if (_admin) return _admin;
  const url = process.env.SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) return null;
  _admin = createClient(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return _admin;
}

export function isAllowedEmail(email) {
  return ALLOWED_SET.has(String(email || "").toLowerCase().trim());
}

export async function verifyAuth(req) {
  const admin = getAdmin();
  if (!admin) {
    return { ok: false, status: 500, error: "Auth not configured" };
  }
  const header =
    req.headers?.authorization || req.headers?.Authorization || "";
  const match = String(header).match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return {
      ok: false,
      status: 401,
      error: "Missing or malformed Authorization header",
    };
  }
  const token = match[1].trim();
  if (!token) {
    return { ok: false, status: 401, error: "Empty token" };
  }
  const { data, error } = await admin.auth.getUser(token);
  if (error) {
    // Un token rechazado y un Supabase que no responde NO son lo mismo, y
    // `supabase-js` no lanza en el segundo caso: devuelve el fallo de red en
    // `error` igual que un token caduco. Tratarlos igual (que es lo que se
    // hacia hasta el 7-sep) convierte un hipo del servicio en un `signOut()`
    // y deja a Elena pidiendo un magic link por email a las 6:00 en el
    // obrador. Los rechazos reales de credencial vienen con 401/403; un fallo
    // de red llega sin status util (AuthRetryableFetchError).
    const st = Number(error.status) || 0;
    if (st !== 401 && st !== 403) {
      return { ok: false, status: 503, error: "Auth service unavailable" };
    }
    return { ok: false, status: 401, error: "Invalid or expired token" };
  }
  if (!data?.user) {
    return { ok: false, status: 401, error: "Invalid or expired token" };
  }
  const email = String(data.user.email || "").toLowerCase().trim();
  if (!isAllowedEmail(email)) {
    return { ok: false, status: 403, error: "Email not allowed" };
  }
  return { ok: true, user: data.user, email };
}

// ─── Auth de crons (Fase 2 auditoria: antes copiada en 4 ficheros) ───

// Comparacion timing-safe de un `Authorization: Bearer <secreto>` contra el
// secreto esperado. Pre-check de longitud: sin el, timingSafeEqual lanza ante
// longitudes distintas (leccion INC-005). Un `expected` vacio o ausente
// rechaza SIEMPRE (una env var vacia en produccion es exactamente FIX-49).
// FEAT-96: extraida de `isValidCronSecret` para que el endpoint post-deploy
// compare contra SU secreto (`RESUELTO_SECRET`) con el mismo cuerpo — regla
// del fichero: importar, no copiar.
export function isValidBearer(authHeader, expected) {
  const PFX = "Bearer ";
  if (!authHeader || !authHeader.startsWith(PFX)) return false;
  const provided = authHeader.slice(PFX.length);
  const esperado = expected || "";
  if (!esperado || provided.length !== esperado.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(provided, "utf8"), Buffer.from(esperado, "utf8"));
  } catch {
    return false;
  }
}

// Comparacion timing-safe del CRON_SECRET (cron de Vercel).
export function isValidCronSecret(authHeader) {
  return isValidBearer(authHeader, process.env.CRON_SECRET);
}

// Auth dual estandar de los crons: Bearer CRON_SECRET (cron de Vercel) O JWT
// Supabase del allow-list (trigger manual). Regla NUNCA: no copiar esta
// logica en los handlers — importarla de aqui.
// verifyAuthFn inyectable solo para tests (el default es el real).
export async function verifyCronOrUser(req, verifyAuthFn = verifyAuth) {
  const authHeader = req.headers?.authorization || req.headers?.Authorization || "";
  if (isValidCronSecret(authHeader)) {
    return { ok: true, triggerType: "cron", triggeredBy: "vercel-cron" };
  }
  const result = await verifyAuthFn(req);
  if (!result.ok) {
    return { ok: false, status: result.status, error: result.error };
  }
  return { ok: true, triggerType: "manual", triggeredBy: result.email };
}

export function withAuth(handler) {
  return async (req, res) => {
    // `ms`: coste de verifyAuth (un round-trip a Supabase por cada request).
    // Se mide aqui y viaja en req.auth para que el handler lo emita en
    // Server-Timing — es el unico punto donde el dato existe. Aditivo: quien
    // no lo lea sigue viendo el mismo req.auth de siempre.
    const t0 = Date.now();
    const result = await verifyAuth(req);
    const ms = Date.now() - t0;
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    req.auth = { user: result.user, email: result.email, ms };
    return handler(req, res);
  };
}

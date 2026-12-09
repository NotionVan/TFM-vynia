// ─── Sentry (error tracking server-side) ───────────────────────────────
//
// Helper con prefijo `_` → NO cuenta como funcion serverless de Vercel.
//
// Filosofia (misma que `_notify.js` y `_sumup.js`): DEGRADACION GRACEFUL.
// Si falta el DSN, si el SDK peta o si Sentry esta caido, se loguea y se
// sigue. Un error tracker caido NUNCA puede romper el flujo emisor — seria
// absurdo perder un pedido por culpa de la herramienta que vigila que no se
// pierdan pedidos.
//
// TRACING DESACTIVADO a proposito: el auto-tracing de @sentry/node se apoya
// en OpenTelemetry, que exige que `Sentry.init()` corra ANTES de importar el
// resto de modulos (flag `--import` / fichero de instrumentacion). En las
// funciones serverless de Vercel no hay ese gancho, asi que un tracing "a
// medias" solo daria datos incompletos y ruido. Solo error tracking.

// El SDK se carga con `import()` DINAMICO, no estatico. Motivo medido:
// `@sentry/node` arrastra 695 modulos (529 suyos + 160 de @opentelemetry) y
// tarda 127-419 ms en cargarse — frente a 57 modulos y ~40 ms de los SDK de
// Notion y Supabase juntos. Y como TODAS las funciones importan `_notion.js`,
// que a su vez importa este fichero, las 13 lambdas pagaban ese arranque
// aunque no fueran a reportar ningun error. En Vercel (vCPU mas lento) eso
// escala x2-4 y era una parte grande de los 2400 ms de arranque en frio.
//
// Es coherente con la nota de arriba: si el tracing esta desactivado porque
// OpenTelemetry no encaja en serverless, tampoco tiene sentido cargarlo en
// cada arranque. `Sentry.init()` ya era perezoso desde SENTRY-01; ahora
// tambien lo es el import.
//
// CONTRAPARTIDA que hay que respetar: la captura pasa a ser asincrona, asi
// que `flushSentry` DEBE esperar a las capturas en vuelo antes de flushear.
// Sin eso, `/fallo` responderia "recibido" a Elena con el reporte todavia
// sin salir (el patron de fallo silencioso que este proyecto mas castiga).
// `@vercel/functions` SI se importa estatico, y es deliberado: son 11 ms
// frente a los 324 ms de `@sentry/node`, o sea el 3 % del coste que PERF-23
// vino a quitar. A cambio, `waitUntil` esta disponible en la PRIMERA captura
// de un proceso frio — que es justo cuando hace falta. Con la carga diferida,
// `_waitUntil` valia `null` en esa primera captura, no se registraba nada con
// la plataforma, y Vercel podia congelar el proceso con el import de Sentry a
// medio resolver: el error se perdia. Solo los 4 procesos desatendidos (crons
// y webhook) hacen `await flushSentry()`; los 8 endpoints interactivos
// dependen enteramente de esto (auditoria del 7-sep, hallazgo A1).
import { waitUntil } from "@vercel/functions";

let _sdk = null;        // modulo ya resuelto
let _sdkPromise = null; // carga en vuelo — una sola por proceso
const _pendientes = new Set(); // capturas sin terminar

async function cargarSdk() {
  if (_sdk) return _sdk;
  if (!_sdkPromise) {
    _sdkPromise = import("@sentry/node")
      .then((sentry) => {
        _sdk = sentry;
        return sentry;
      })
      .catch((err) => {
        console.error(JSON.stringify({ event: "sentry.sdk_load_failed", message: err?.message || String(err) }));
        return null;
      });
  }
  return _sdkPromise;
}

// Registra una captura en vuelo para que `flushSentry` la espere, y pide a
// Vercel que no congele el proceso mientras termina. Como el import es
// estatico, esto vale YA en la primera captura, incluida la de un proceso
// frio. Fuera de Vercel `waitUntil` lanza: el catch lo absorbe.
function registrarPendiente(p) {
  _pendientes.add(p);
  p.finally(() => _pendientes.delete(p)).catch(() => {});
  try { waitUntil(p); } catch { /* fuera de Vercel; nunca rompe por esto */ }
  return p;
}

// Clave PUBLICABLE (es un DSN, esta pensado para ser publico — el bundle del
// frontend ya lo lleva). Override por env var si algun dia se rota.
const DEFAULT_DSN =
  "https://examplePublicKey2@o0.ingest.de.sentry.io/0";

// No-op bajo test: la suite de Vitest ejercita de verdad los catch de los
// endpoints, y sin este guard cada `npm test` bombardearia Sentry con errores
// simulados. Se lee en runtime (no como const de modulo) para que los tests
// puedan ejercitar tambien la ruta activa.
function isDisabled() {
  return Boolean(process.env.VITEST) || process.env.NODE_ENV === "test";
}

let _inited = null; // null = sin intentar, true = listo, false = no disponible

async function ensureInit() {
  if (_inited !== null) return _inited;
  const dsn = process.env.SENTRY_DSN || DEFAULT_DSN;
  if (isDisabled() || !dsn) {
    _inited = false;
    return false;
  }
  // El guard de test corta ANTES de cargar el SDK: la suite no paga los 695
  // modulos ni bombardea Sentry.
  const Sentry = await cargarSdk();
  if (!Sentry) {
    _inited = false;
    return false;
  }
  try {
    Sentry.init({
      dsn,
      environment: process.env.VERCEL_ENV || "development",
      release: process.env.VERCEL_GIT_COMMIT_SHA || undefined,
      // Solo errores. Ver nota de tracing arriba.
      tracesSampleRate: 0,
      // El obrador maneja datos de clientes (nombres, telefonos): que Sentry
      // no recoja cabeceras/cookies/IP por su cuenta.
      sendDefaultPii: false,
      // En serverless interesa que el envio no se quede colgando.
      shutdownTimeout: 2000,
    });
    _inited = true;
  } catch (err) {
    console.error(JSON.stringify({ event: "sentry.init_failed", message: err?.message || String(err) }));
    _inited = false;
  }
  return _inited;
}

/**
 * Envia un error a Sentry. Firma alineada con `logError(event, err, fields)`
 * de `_notion.js` para poder engancharlos sin friccion.
 *
 * NUNCA lanza. Devuelve una promesa que resuelve a true si se entrego al SDK
 * y a false si se omitio. Los ~25 call sites de `logError` pueden seguir
 * llamandola sin `await` (fire-and-forget); quien necesite la garantia de
 * entrega usa `flushSentry()`, que espera a las capturas en vuelo.
 */
export function captureError(event, err, fields = {}) {
  return registrarPendiente((async () => {
    try {
      if (!(await ensureInit())) return false;
      const error = err instanceof Error ? err : new Error(err?.message || String(err));
      _sdk.captureException(error, {
        tags: { event },
        extra: fields,
      });
      return true;
    } catch (e) {
      console.error(JSON.stringify({ event: "sentry.capture_failed", message: e?.message || String(e) }));
      return false;
    }
  })());
}

/**
 * Reporte humano de averia (comando /fallo del bot, FEAT-90): convierte lo que
 * ha visto una persona en una issue de Sentry, con FINGERPRINT UNICO por
 * reporte — sin el, Sentry agruparia todos los /fallo en una sola issue y solo
 * el primero dispararia la alerta de new-issue. NUNCA lanza.
 */
export function captureHumanReport({ nombre, texto, chatId, messageId, username }) {
  return registrarPendiente((async () => {
  try {
    if (!(await ensureInit())) return false;
    _sdk.captureMessage(`Reporte de ${nombre}: ${texto}`, {
      level: "error",
      tags: { event: "reporte.humano", reporter: nombre },
      extra: { texto, chat_id: chatId, message_id: messageId, username },
      fingerprint: ["reporte-humano", String(messageId)],
    });
    return true;
  } catch (e) {
    console.error(JSON.stringify({ event: "sentry.capture_failed", message: e?.message || String(e) }));
    return false;
  }
  })());
}

/**
 * Fuerza el envio de lo pendiente. Obligatorio en serverless: Vercel puede
 * congelar el proceso en cuanto el handler responde y dejar el evento sin
 * salir. NUNCA lanza.
 */
export async function flushSentry(timeoutMs = 2000) {
  try {
    // Primero, esperar a las capturas que aun se estan resolviendo: con el
    // import dinamico, `_inited` puede seguir en null porque el SDK todavia
    // esta cargando. Sin este await, un `captureX(...)` seguido de
    // `await flushSentry()` saldria por el `return false` de abajo sin haber
    // enviado nada — exactamente lo que le pasaria al /fallo de Elena.
    // Con tope: `timeoutMs` es el presupuesto TOTAL del flush. Sin el, un
    // import atascado en un arranque frio degradado dejaria a Elena sin
    // respuesta en /fallo, y Telegram reintentando por su cuenta.
    if (_pendientes.size > 0) {
      await Promise.race([
        Promise.allSettled([..._pendientes]),
        new Promise((r) => setTimeout(r, timeoutMs)),
      ]);
    }
    if (_inited !== true || !_sdk) return false;
    return await _sdk.flush(timeoutMs);
  } catch (e) {
    console.error(JSON.stringify({ event: "sentry.flush_failed", message: e?.message || String(e) }));
    return false;
  }
}

// Solo para tests: permite reevaluar el estado de init.
export function _resetForTests() {
  _inited = null;
  _sdk = null;
  _sdkPromise = null;
  _pendientes.clear();
}

// Org de Sentry (example-org.sentry.io) — mismo slug que SENTRY-01. Solo
// construye el permalink de una issue a partir de su short id (ej.
// VYNIA-GESTION-PEDIDOS-7); no llama a la API de Sentry (FEAT-91, /resuelto).
const SENTRY_ORG_SLUG = "example-org";

export function sentryIssueUrl(shortId) {
  return `https://${SENTRY_ORG_SLUG}.sentry.io/issues/${encodeURIComponent(shortId)}`;
}

// ─── Cierre de issues via la API REST de Sentry (FEAT-93, /resuelto) ───
//
// El mecanismo automatico de Sentry (poner "Fixes <SHORT-ID>" en el commit)
// SI funciona en esta organizacion desde FEAT-94 (corregido 9-sep-2026; la
// nota del 13-ago decia lo contrario y era verdad ENTONCES, antes de FEAT-94).
// Verificado con `get_issue_activity` de la -M: `referenced_in_commit` a las
// 09:57:57Z (el merge) y `set_resolved_in_release` (2.65.4) a las 10:17:43Z,
// por `system`. O sea: Sentry cierra la issue sola al desplegar, antes o a la
// vez que corre el paso de aviso del CI.
//
// ⚠️ Por eso FEAT-96 ya NO usa `status === "resolved"` como senal de «ya
// avisado» (FIX-92): el primer dia el endpoint vio la -M resuelta por el
// commit tracking, respondio `skipped: ya-resuelta` y Elena no se entero.
// La senal de idempotencia es ahora un COMENTARIO en la issue con el marcador
// `MARCADOR_AVISO` (`leerComentarios` / `comentarIssue`, mas abajo): «el aviso
// ya se mando» es un hecho que solo escribe este endpoint, no un estado que
// Sentry cambia por su cuenta. Una issue resuelta por el commit tracking es
// el caso NORMAL, no la excepcion.
//
// Auth: token Bearer en `SENTRY_ISSUES_TOKEN` (env var Sensitive de Vercel,
// Production) con scope `event:write` (Settings → Auth Tokens de la org
// notionvan, https://example-org.sentry.io/settings/auth-tokens/).
//
// Endpoints REST (doc oficial de Sentry, verificados 2026-08-13):
//   1. GET  https://sentry.io/api/0/organizations/{org}/shortids/{short_id}/
//      https://docs.sentry.io/api/organizations/resolve-a-short-id/
//      → resuelve el short id (ej. VYNIA-GESTION-PEDIDOS-7) al id numerico
//      interno de la issue (`groupId`).
//   2. PUT  https://sentry.io/api/0/organizations/{org}/issues/{issue_id}/
//      https://docs.sentry.io/api/events/update-an-issue
//      body `{"status":"resolved"}` → marca la issue como resuelta.
//   3. GET/POST https://sentry.io/api/0/organizations/{org}/issues/{issue_id}/comments/
//      (`GroupNotesEndpoint` de Sentry; FIX-92). GET lista las notas de la
//      issue (`[{ id, type:"note", data:{ text }, dateCreated, user }]`),
//      POST `{"text": "..."}` crea una. Scopes: GET `event:read`, POST
//      `event:write` — el mismo `event:write` con el que el token ya cierra
//      issues. ⚠️ No verificado en vivo el 9-sep (el token vive Sensitive en
//      Vercel y no hay copia local): si el POST devolviera 403, el endpoint
//      responde `marcador.ok=false` y el CI lo pone en rojo pidiendo dejar el
//      marcador a mano — el aviso a Elena SI habra salido.
//
// DEGRADACION GRACEFUL (mismo patron que `_notify.js`/`captureError`): sin
// token, o si cualquiera de las dos llamadas falla, se loguea y se devuelve
// `{ ok:false, reason }` — NUNCA lanza. El aviso a Elena en el grupo de
// Telegram (independiente de esto) tiene que salir siempre, pase lo que pase
// aqui.
const SENTRY_API_BASE = "https://sentry.io/api/0";
const SENTRY_API_TIMEOUT_MS = 8000;

async function sentryApiFetch(path, opts = {}) {
  const token = process.env.SENTRY_ISSUES_TOKEN;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SENTRY_API_TIMEOUT_MS);
  try {
    return await fetch(`${SENTRY_API_BASE}${path}`, {
      ...opts,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(opts.headers || {}),
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function motivoDeRed(err) {
  return err?.name === "AbortError" ? "Sentry tardó demasiado en responder" : "error de red hablando con Sentry";
}

/**
 * Resuelve un short id (ej. "VYNIA-GESTION-PEDIDOS-7") a la issue de Sentry:
 * `{ ok:true, groupId, status }` donde `status` es el de la issue
 * ("unresolved" | "resolved" | "ignored" | null si la respuesta no lo trae).
 * NUNCA lanza — degrada con `{ ok:false, reason, status? }` (`status` HTTP
 * del lookup cuando lo hay, para que un 404 se distinga de un 5xx).
 * FEAT-96: extraida de `resolverIssue` — el endpoint post-deploy la usa para
 * NO reenviar el aviso si la issue ya esta cerrada (re-run del workflow).
 */
export async function buscarIssue(shortId) {
  const token = process.env.SENTRY_ISSUES_TOKEN;
  if (!token) {
    console.warn(JSON.stringify({ event: "sentry.resolve_skipped", reason: "SENTRY_ISSUES_TOKEN no configurado", shortId }));
    return { ok: false, reason: "falta configurar SENTRY_ISSUES_TOKEN" };
  }
  try {
    const lookupResp = await sentryApiFetch(
      `/organizations/${SENTRY_ORG_SLUG}/shortids/${encodeURIComponent(shortId)}/`,
      { method: "GET" },
    );
    if (!lookupResp.ok) {
      const body = await lookupResp.text().catch(() => "");
      console.error(JSON.stringify({ event: "sentry.resolve_lookup_failed", shortId, status: lookupResp.status, body: body.slice(0, 300) }));
      return {
        ok: false,
        status: lookupResp.status,
        reason: lookupResp.status === 404 ? "no encontré ese ID en Sentry" : `Sentry devolvió un error al buscar el ID (HTTP ${lookupResp.status})`,
      };
    }
    const data = await lookupResp.json();
    const groupId = data?.groupId || data?.group?.id;
    if (!groupId) {
      console.error(JSON.stringify({ event: "sentry.resolve_lookup_no_group_id", shortId }));
      return { ok: false, reason: "la respuesta de Sentry no traía el id de la issue" };
    }
    return { ok: true, groupId, status: typeof data?.group?.status === "string" ? data.group.status : null };
  } catch (err) {
    console.error(JSON.stringify({ event: "sentry.resolve_error", shortId, message: err?.message || String(err) }));
    return { ok: false, reason: motivoDeRed(err) };
  }
}

/**
 * Marca como resuelta en Sentry la issue con el short id dado (ej.
 * "VYNIA-GESTION-PEDIDOS-7"). NUNCA lanza — degrada con
 * `{ ok:false, reason }` describiendo por que no se pudo (para que el caller
 * pueda decirle la verdad a Javi, nunca "se cerró" si no se cerró).
 *
 * `opts.groupId` (FEAT-96, revision): si el caller ya resolvio el short id
 * con `buscarIssue`, lo pasa aqui y se va directo al PUT sin repetir el
 * lookup. Sin el, se busca como siempre (`/resuelto` manual no cambia).
 */
export async function resolverIssue(shortId, { groupId: groupIdDado } = {}) {
  let groupId = groupIdDado ? String(groupIdDado) : null;
  if (!groupId) {
    const issue = await buscarIssue(shortId);
    if (!issue.ok) return { ok: false, reason: issue.reason };
    groupId = issue.groupId;
  }
  try {
    const updateResp = await sentryApiFetch(
      `/organizations/${SENTRY_ORG_SLUG}/issues/${groupId}/`,
      { method: "PUT", body: JSON.stringify({ status: "resolved" }) },
    );
    if (!updateResp.ok) {
      const body = await updateResp.text().catch(() => "");
      console.error(JSON.stringify({ event: "sentry.resolve_update_failed", shortId, groupId, status: updateResp.status, body: body.slice(0, 300) }));
      return { ok: false, reason: `Sentry rechazó el cierre (HTTP ${updateResp.status})` };
    }

    console.log(JSON.stringify({ event: "sentry.resolved", shortId, groupId }));
    return { ok: true };
  } catch (err) {
    console.error(JSON.stringify({ event: "sentry.resolve_error", shortId, message: err?.message || String(err) }));
    return { ok: false, reason: motivoDeRed(err) };
  }
}

// ─── FIX-92: el marcador «aviso ya enviado» vive como comentario de la issue ───
//
// Texto fijo con el que empieza el comentario que deja `api/deploy/resuelto.js`
// tras mandar el aviso a Elena. Solo cuenta un comentario que EMPIEZA por el
// marcador: una mencion en mitad de una nota escrita por una persona no
// silencia nada. Quien puede escribir comentarios en la issue es quien puede
// escribir en el proyecto de Sentry (miembros de la org `example-org` y tokens
// con `event:write`): la misma gente que ya puede cerrar la issue a mano.
export const MARCADOR_AVISO = "[resuelto-auto] aviso enviado a Elena";

function textoDeComentario(c) {
  const t = c?.data?.text ?? c?.text;
  return typeof t === "string" ? t : "";
}

/** ¿Alguno de estos comentarios (forma de la API de Sentry) EMPIEZA por `marcador`? */
export function tieneMarcador(comentarios, marcador) {
  return (Array.isArray(comentarios) ? comentarios : []).some((c) => textoDeComentario(c).trimStart().startsWith(marcador));
}

/** ¿Alguno de estos comentarios lleva el marcador de «aviso de arreglado enviado»? */
export function tieneMarcadorAviso(comentarios) {
  return tieneMarcador(comentarios, MARCADOR_AVISO);
}

// FEAT-99: avisos de ESTADO («visto», «arreglo preparado»). Un marcador por
// fase, distinto de MARCADOR_AVISO: el «arreglado» final sigue su camino y no
// se pisa con estos (ni estos con el).
export const FASES_ESTADO = Object.freeze(["visto", "arreglo-listo"]);
export const marcadorEstado = (fase) => `[estado-auto] ${fase}`;

/**
 * Lee las notas de la issue `groupId`. `{ ok:true, comentarios }` o
 * `{ ok:false, reason }`. NUNCA lanza. Sin token → ok:false (sin estado no
 * hay idempotencia y el endpoint no envia). Devuelve la PRIMERA pagina de
 * `GroupNotesEndpoint` (las mas recientes primero): no es la lista completa,
 * pero el marcador es reciente por construccion y cae en ella.
 */
export async function leerComentarios(groupId) {
  if (!process.env.SENTRY_ISSUES_TOKEN) return { ok: false, reason: "falta configurar SENTRY_ISSUES_TOKEN" };
  try {
    const resp = await sentryApiFetch(`/organizations/${SENTRY_ORG_SLUG}/issues/${encodeURIComponent(String(groupId))}/comments/`, { method: "GET" });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      console.error(JSON.stringify({ event: "sentry.comments_read_failed", groupId, status: resp.status, body: body.slice(0, 300) }));
      return { ok: false, reason: `Sentry devolvió un error al leer los comentarios (HTTP ${resp.status})` };
    }
    const data = await resp.json();
    if (!Array.isArray(data)) return { ok: false, reason: "la respuesta de comentarios de Sentry no es una lista" };
    return { ok: true, comentarios: data };
  } catch (err) {
    console.error(JSON.stringify({ event: "sentry.comments_read_error", groupId, message: err?.message || String(err) }));
    return { ok: false, reason: motivoDeRed(err) };
  }
}

/** Deja una nota en la issue. `{ ok:true }` o `{ ok:false, reason }`. NUNCA lanza. */
export async function comentarIssue(groupId, texto) {
  if (!process.env.SENTRY_ISSUES_TOKEN) return { ok: false, reason: "falta configurar SENTRY_ISSUES_TOKEN" };
  try {
    const resp = await sentryApiFetch(`/organizations/${SENTRY_ORG_SLUG}/issues/${encodeURIComponent(String(groupId))}/comments/`, {
      method: "POST", body: JSON.stringify({ text: String(texto) }),
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      console.error(JSON.stringify({ event: "sentry.comment_failed", groupId, status: resp.status, body: body.slice(0, 300) }));
      return { ok: false, reason: `Sentry rechazó el comentario (HTTP ${resp.status})` };
    }
    return { ok: true };
  } catch (err) {
    console.error(JSON.stringify({ event: "sentry.comment_error", groupId, message: err?.message || String(err) }));
    return { ok: false, reason: motivoDeRed(err) };
  }
}

/**
 * Deja el marcador «aviso enviado» en la issue de `shortId`, desde el
 * `/resuelto` manual (FIX-92, revision 🟡 3): si el manual no marca, el
 * siguiente push que arrastre el commit con trailer reenviaria el aviso.
 * Antes de escribir lee: si ya habia marcador devuelve `yaEstaba: true` (no
 * duplica el comentario). `{ ok, yaEstaba?, reason? }`, NUNCA lanza.
 */
export async function marcarAvisoEnviado(shortId, origen = "/resuelto") {
  const issue = await buscarIssue(shortId);
  if (!issue.ok) return { ok: false, reason: issue.reason };
  const leidos = await leerComentarios(issue.groupId);
  if (leidos.ok && tieneMarcadorAviso(leidos.comentarios)) return { ok: true, yaEstaba: true };
  const r = await comentarIssue(issue.groupId, `${MARCADOR_AVISO} el ${new Date().toISOString()} (${shortId}, ${origen})`);
  return r.ok ? { ok: true, yaEstaba: false } : { ok: false, reason: r.reason };
}

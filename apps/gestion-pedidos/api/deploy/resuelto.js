import { isValidBearer } from "../_auth.js";
import { notifyTelegram, esc } from "../_notify.js";
import { buscarIssue, resolverIssue, sentryIssueUrl, leerComentarios, comentarIssue, tieneMarcadorAviso, MARCADOR_AVISO, tieneMarcador, marcadorEstado, FASES_ESTADO } from "../_sentry.js";
import { PROYECTO_SENTRY, esIdDelProyecto, FRASE_MAX, construirAvisoResuelto, construirAvisoEstado } from "../_resuelto-trailer.js";

// ─── FEAT-96: aviso automatico a Elena cuando un fix llega a produccion ───
//
// Hace EXACTAMENTE lo que hace el `/resuelto` manual (FEAT-91/93): manda al
// grupo «Vynia — Alertas» el aviso de que el fallo reportado con `/fallo` ya
// esta arreglado, y cierra la issue en Sentry. La diferencia es quien lo
// dispara: el job `deploy` del CI, DESPUES de verificar que produccion sirve
// el commit, leyendo la frase del trailer `Resuelto-Para-Elena:` del commit
// del fix (`.github/scripts/avisar-resueltos.mjs`). El texto lo sigue
// escribiendo una persona (o la sesion que hace el fix, y Javi lo lee al dar
// el OK de merge) — el bot sigue siendo mensajero, no redactor.
//
// Vive en `api/deploy/`, no en `api/cron/`: no es un cron de Vercel.
//
// Auth: `Authorization: Bearer <RESUELTO_SECRET>`, secreto DEDICADO (decision
// de Javi, 8-sep-2026). El `CRON_SECRET` NO vale aqui aunque sea correcto: el
// secreto que vive en GitHub Actions solo puede hacer esto — avisar y cerrar —
// y nada mas. Tampoco vale el JWT de Supabase: el gesto manual ya tiene su
// via (`/resuelto`).
//
// Idempotencia frente a re-runs del workflow (FIX-92, 9-sep-2026): la clave
// es «EL AVISO YA SE MANDO», no el estado de la issue. Tras un envio OK el
// endpoint deja un comentario en la issue que empieza por `MARCADOR_AVISO`
// (Sentry como estado compartido entre runs); ANTES de enviar lee los
// comentarios y, si encuentra el marcador, responde 200 con
// `skipped: "aviso-ya-enviado"` sin mandar nada. El `status` de la issue YA
// NO bloquea: desde FEAT-94 el commit tracking de Sentry la cierra solo al
// desplegar (`set_resolved_in_release`), antes o a la vez que corre este
// paso — el primer dia el endpoint vio la -M `resolved`, dijo `ya-resuelta`
// y Elena no se entero. Una issue resuelta por el commit tracking es el caso
// normal. Si Sentry no responde, el id no existe, o los comentarios no se
// pueden leer, NO se envia (falla cerrado): sin estado no hay garantia, y un
// aviso duplicado en el grupo es peor que un rojo en el CI.
//
// Orden: aviso → marcador → cierre. Si Telegram falla, 502 y sin marcador
// (un re-run vuelve a intentarlo). Si el aviso sale y el marcador NO se puede
// dejar (se reintenta una vez), 200 con `marcador.ok=false`: el script del CI
// falla el paso pidiendo dejar el comentario A MANO antes de relanzar, porque
// un re-run sin marcador reenviaria. El cierre en Sentry es best-effort: se
// reintenta una vez y, si la issue ya estaba `resolved` (commit tracking), un
// fallo del PUT no cuenta como fallo. El cierre recibe el `groupId` que ya
// devolvio `buscarIssue`, asi no repite el lookup del short id.
//
// Ventana entre leer y escribir el marcador: dos runs simultaneos sobre la
// misma issue mandarian dos avisos. En la practica no ocurre porque el job
// `deploy` de `ci.yml` y el workflow manual `avisar-resuelto.yml` comparten
// el `concurrency.group: deploy-produccion` sin `cancel-in-progress` (se
// serializan). Lo que NO cubre: un `/resuelto` manual de Javi en el mismo
// segundo — ese lo dispara una persona y no consulta el marcador.
//
// Acotado al proyecto: solo ids `VYNIA-GESTION-PEDIDOS-*` (400 si no). El
// secreto que vive en GitHub Actions no puede cerrar issues de otro proyecto
// de la organizacion.
//
// FEAT-99: cuerpo opcional `tipo: "estado"` = aviso de ESTADO («visto» /
// «arreglo-listo») que NO cierra la issue ni toca el marcador de «arreglado».
// Lo consume el workflow aviso-elena.yml del repo de operaciones. Sin `tipo` todo lo de
// arriba queda igual. Idempotencia por comentario `[estado-auto] <fase>`.
//
// Logs: `resuelto.auto` estructurado; NUNCA `logError` para 401/400/skipped
// (no son averias, y un escaneo con secreto malo no debe abrir issues).

// Solo un OBJETO plano vale como body: un array, un numero o un booleano
// (parseados o como string JSON) son 400 explicitos, no «shortId ausente».
function objetoPlano(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function leerBody(req) {
  const b = req.body;
  if (b == null) return {};
  if (typeof b === "string") {
    let parsed;
    try { parsed = JSON.parse(b); } catch { return null; }
    return objetoPlano(parsed) ? parsed : null;
  }
  return objetoPlano(b) ? b : null;
}

const REINTENTO_CIERRE_MS = 1500;
const esperarReal = (ms) => new Promise((r) => setTimeout(r, ms));

// `deps` solo para tests (notify/resolve/buscar inyectables). Vercel llama
// handler(req, res); la auth es siempre la real (`_auth.js`).
export default async function handler(req, res, deps = {}) {
  const notify = deps.notify || notifyTelegram;
  const resolve = deps.resolve || resolverIssue;
  const buscar = deps.buscar || buscarIssue;
  const leer = deps.leerComentarios || leerComentarios;
  const comentar = deps.comentar || comentarIssue;
  const esperar = deps.esperar || esperarReal;
  const log = (campos) => console.log(JSON.stringify({ event: "resuelto.auto", ...campos }));

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const authHeader = req.headers?.authorization || req.headers?.Authorization || "";
  const secret = process.env.RESUELTO_SECRET;
  if (!isValidBearer(authHeader, secret)) {
    // Sin detalle de por que (secreto ausente en env vs incorrecto): un 401
    // no debe decirle a un desconocido si el endpoint esta configurado.
    log({ fase: "auth", ok: false, configurado: Boolean(secret) });
    return res.status(401).json({ error: "Unauthorized" });
  }

  const body = leerBody(req);
  if (!body) return res.status(400).json({ error: "Body JSON inválido" });
  // FEAT-99: `tipo` presente (aunque sea null o vacio) pero distinto de
  // "estado" → 400 explicito: un despliegue desordenado tiene que fallar ruidoso.
  const esEstado = "tipo" in body;
  if (esEstado && body.tipo !== "estado") {
    log({ fase: "validacion", ok: false, campo: "tipo" });
    return res.status(400).json({ error: 'tipo desconocido; el único valor admitido es "estado"' });
  }
  if (esEstado && !FASES_ESTADO.includes(body.fase)) {
    log({ fase: "validacion", ok: false, campo: "fase" });
    return res.status(400).json({ error: `fase tiene que ser una de: ${FASES_ESTADO.join(", ")}` });
  }
  const shortIdRaw = typeof body.shortId === "string" ? body.shortId.trim() : "";
  if (!shortIdRaw || !esIdDelProyecto(shortIdRaw)) {
    log({ fase: "validacion", ok: false, campo: "shortId" });
    return res.status(400).json({ error: `shortId tiene que ser un short id de Sentry de este proyecto (ej. ${PROYECTO_SENTRY}-7)` });
  }
  const shortId = shortIdRaw.toUpperCase();
  const frase = typeof body.frase === "string" ? body.frase.trim() : "";
  if (!frase || frase.length > FRASE_MAX) {
    log({ fase: "validacion", ok: false, campo: "frase", shortId, chars: frase.length });
    return res.status(400).json({ error: `frase obligatoria, de 1 a ${FRASE_MAX} caracteres` });
  }

  const issue = await buscar(shortId);
  if (!issue?.ok) {
    const status = issue?.status === 404 ? 404 : 502;
    log({ fase: "sentry.lookup", ok: false, shortId, status, reason: issue?.reason });
    return res.status(status).json({ error: issue?.reason || "no pude consultar la issue en Sentry", shortId, enviado: false });
  }
  const comentarios = await leer(issue.groupId);
  if (!comentarios?.ok || !Array.isArray(comentarios.comentarios)) {
    // Sin poder leer el marcador no hay garantia de idempotencia: no enviar.
    log({ fase: "sentry.comments", ok: false, shortId, reason: comentarios?.reason });
    return res.status(502).json({ error: "no pude leer los comentarios de la issue en Sentry; no envío el aviso", shortId, enviado: false });
  }
  if (esEstado) {
    const fase = body.fase;
    const marcadorFase = marcadorEstado(fase);
    if (tieneMarcador(comentarios.comentarios, marcadorFase)) {
      log({ fase: "skipped", shortId, tipo: "estado", estado: fase, skipped: "estado-ya-enviado" });
      return res.status(200).json({ skipped: "estado-ya-enviado", shortId, fase, enviado: false });
    }
    const aviso = construirAvisoEstado(fase, shortId, frase, { esc, sentryIssueUrl });
    const envio = await notify(aviso);
    if (!envio?.ok) {
      log({ fase: "telegram", ok: false, tipo: "estado", estado: fase, shortId, status: envio?.status ?? null });
      return res.status(502).json({ error: "Telegram no aceptó el aviso", shortId, fase, enviado: false });
    }
    const textoMarcador = `${marcadorFase} el ${new Date().toISOString()} (${shortId}, api/deploy/resuelto)`;
    let marca = await comentar(issue.groupId, textoMarcador);
    if (!marca?.ok) {
      log({ fase: "sentry.comment", ok: false, tipo: "estado", shortId, reason: marca?.reason, reintento: true });
      await esperar(REINTENTO_CIERRE_MS);
      marca = await comentar(issue.groupId, textoMarcador);
    }
    const marcador = marca?.ok ? { ok: true } : { ok: false, reason: marca?.reason || "motivo desconocido" };
    log({ fase: "done", tipo: "estado", estado: fase, shortId, enviado: true, marcador });
    return res.status(200).json({ enviado: true, shortId, fase, marcador });
  }
  if (tieneMarcadorAviso(comentarios.comentarios)) {
    log({ fase: "skipped", shortId, skipped: "aviso-ya-enviado" });
    return res.status(200).json({ skipped: "aviso-ya-enviado", shortId, enviado: false });
  }

  const aviso = construirAvisoResuelto(shortId, frase, { esc, sentryIssueUrl });
  const envio = await notify(aviso);
  if (!envio?.ok) {
    // `notifyTelegram` ya ha pasado por logError (FIX-85): aqui solo el log.
    log({ fase: "telegram", ok: false, shortId, status: envio?.status ?? null });
    return res.status(502).json({ error: "Telegram no aceptó el aviso; la issue sigue abierta", shortId, enviado: false });
  }

  const textoMarcador = `${MARCADOR_AVISO} el ${new Date().toISOString()} (${shortId}, api/deploy/resuelto)`;
  let marca = await comentar(issue.groupId, textoMarcador);
  if (!marca?.ok) {
    log({ fase: "sentry.comment", ok: false, shortId, reason: marca?.reason, reintento: true });
    await esperar(REINTENTO_CIERRE_MS);
    marca = await comentar(issue.groupId, textoMarcador);
  }
  const marcador = marca?.ok ? { ok: true } : { ok: false, reason: marca?.reason || "motivo desconocido" };

  const yaResuelta = issue.status === "resolved";
  let cierre = await resolve(shortId, { groupId: issue.groupId });
  let reintentado = false;
  if (!cierre?.ok && !yaResuelta) {
    log({ fase: "sentry.resolve", ok: false, shortId, reason: cierre?.reason, reintento: true });
    await esperar(REINTENTO_CIERRE_MS);
    cierre = await resolve(shortId, { groupId: issue.groupId });
    reintentado = true;
  }
  const sentry = cierre?.ok
    ? { ok: true }
    : yaResuelta ? { ok: true, yaResuelta: true } : { ok: false, reason: cierre?.reason || "motivo desconocido" };
  log({ fase: "done", shortId, enviado: true, marcador, sentry, reintentado, yaResuelta });
  return res.status(200).json({ enviado: true, shortId, marcador, sentry });
}

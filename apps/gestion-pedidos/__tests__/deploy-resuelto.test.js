import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── FEAT-96: POST /api/deploy/resuelto — el /resuelto sin manos ───
//
// `_auth.js` NO se mockea: `isValidBearer` es el real (timing-safe, longitud,
// secreto vacio). Solo se inyectan `notify`, `resolve` y `buscar` por `deps`.
// Sentry espiado para probar que 401/400/skipped no abren issue.
const _captureError = vi.fn(() => Promise.resolve(false));
vi.mock("../api/_sentry.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, captureError: (...a) => _captureError(...a) };
});

const SECRET = "test-resuelto-secret-0123456789abcdef"; // gitleaks:allow
process.env.RESUELTO_SECRET = SECRET;
process.env.CRON_SECRET = "test-cron-secret-value-abc-123";

const { default: handler } = await import("../api/deploy/resuelto.js");
const { handleResueltoCommand } = await import("../api/telegram-webhook.js");

const X = "VYNIA-GESTION-PEDIDOS-X";
function mockRes() {
  return {
    statusCode: null, body: null, headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; return this; },
  };
}
function req({ method = "POST", auth = `Bearer ${SECRET}`, body = { shortId: X, frase: "Ya va." } } = {}) {
  return { method, headers: auth ? { authorization: auth } : {}, body };
}
// Harness con orden de llamadas registrado. `resolve` admite un array de
// respuestas (una por llamada) para probar el reintento; `esperar` se inyecta
// para no dormir 1,5 s en los tests (se registra cuanto habria esperado).
// FIX-92: `leerComentarios` y `comentar` tambien inyectables. Por defecto la
// issue no tiene comentarios (→ se envia) y el marcador se deja bien.
const MARCADOR = "[resuelto-auto] aviso enviado a Elena el 2026-09-09T10:20:00.000Z (VYNIA-GESTION-PEDIDOS-X, api/deploy/resuelto)";
const nota = (text) => ({ id: "1", type: "note", data: { text }, dateCreated: "2026-09-09T10:20:00Z" });
function deps({
  buscar = { ok: true, groupId: "1", status: "unresolved" }, notify = { ok: true }, resolve = { ok: true },
  leerComentarios = { ok: true, comentarios: [] }, comentar = { ok: true },
} = {}) {
  const orden = [];
  const respuestasResolve = Array.isArray(resolve) ? [...resolve] : null;
  const respuestasComentar = Array.isArray(comentar) ? [...comentar] : null;
  const esperas = [];
  return {
    orden, esperas,
    buscar: vi.fn(async (id) => { orden.push(["buscar", id]); return buscar; }),
    leerComentarios: vi.fn(async (g) => { orden.push(["leerComentarios", g]); return leerComentarios; }),
    comentar: vi.fn(async (g, t) => {
      orden.push(["comentar", g, t]);
      return respuestasComentar ? (respuestasComentar.length > 1 ? respuestasComentar.shift() : respuestasComentar[0]) : comentar;
    }),
    notify: vi.fn(async (t) => { orden.push(["notify", t]); return notify; }),
    resolve: vi.fn(async (id, opts) => {
      orden.push(["resolve", id, opts]);
      return respuestasResolve ? (respuestasResolve.length > 1 ? respuestasResolve.shift() : respuestasResolve[0]) : resolve;
    }),
    esperar: vi.fn(async (ms) => { esperas.push(ms); }),
  };
}
const run = (r, d) => { const res = mockRes(); return handler(r, res, d).then(() => res); };

let errSpy;
beforeEach(() => {
  _captureError.mockClear();
  vi.spyOn(console, "log").mockImplementation(() => {});
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("deploy/resuelto · metodo y auth (isValidBearer real)", () => {
  it("GET → 405 con Allow: POST, sin tocar Sentry ni Telegram", async () => {
    const d = deps();
    const res = await run(req({ method: "GET" }), d);
    expect(res.statusCode).toBe(405);
    expect(res.headers.Allow).toBe("POST");
    expect(d.orden).toEqual([]);
  });
  it("sin cabecera → 401 sin llamadas y sin logError/captureError", async () => {
    const d = deps();
    const res = await run(req({ auth: null }), d);
    expect(res.statusCode).toBe(401);
    expect(d.orden).toEqual([]);
    expect(_captureError).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();
  });
  it("secreto incorrecto de la MISMA longitud → 401", async () => {
    const d = deps();
    const res = await run(req({ auth: `Bearer ${"x".repeat(SECRET.length)}` }), d);
    expect(res.statusCode).toBe(401);
    expect(d.orden).toEqual([]);
  });
  it("CRON_SECRET correcto → 401: el secreto es dedicado", async () => {
    const d = deps();
    const res = await run(req({ auth: `Bearer ${process.env.CRON_SECRET}` }), d);
    expect(res.statusCode).toBe(401);
    expect(d.orden).toEqual([]);
  });
  it("cabecera sin `Bearer ` o vacia → 401", async () => {
    for (const auth of [SECRET, `Basic ${SECRET}`, "Bearer ", "Bearer"]) {
      const d = deps();
      const res = await run(req({ auth }), d);
      expect(res.statusCode).toBe(401);
      expect(d.orden).toEqual([]);
    }
  });
  it("con RESUELTO_SECRET vacio en env, NADA autentica (ni el vacio)", async () => {
    vi.stubEnv("RESUELTO_SECRET", "");
    try {
      for (const auth of ["Bearer ", `Bearer ${SECRET}`]) {
        const d = deps();
        const res = await run(req({ auth }), d);
        expect(res.statusCode).toBe(401);
        expect(d.orden).toEqual([]);
      }
    } finally { vi.unstubAllEnvs(); }
  });
  it("el 401 no revela nada del secreto ni de la configuracion en el body", async () => {
    const res = await run(req({ auth: "Bearer nope" }), deps());
    expect(JSON.stringify(res.body)).not.toMatch(/RESUELTO|configur|secret/i);
  });
});

describe("deploy/resuelto · validacion del body", () => {
  it.each([
    ["shortId ausente", { frase: "ya" }],
    ["shortId basura", { shortId: "FOO", frase: "ya" }],
    ["shortId de OTRO proyecto de la organizacion (la via automatica esta acotada a VYNIA-GESTION-PEDIDOS)", { shortId: "OTRO-PROYECTO-7", frase: "ya" }],
    ["shortId con el prefijo pegado a otra cosa", { shortId: "VYNIA-GESTION-PEDIDOSX-7", frase: "ya" }],
    ["shortId sin sufijo", { shortId: "VYNIA-GESTION-PEDIDOS-", frase: "ya" }],
    ["shortId no string", { shortId: 7, frase: "ya" }],
    ["frase ausente", { shortId: X }],
    ["frase vacia", { shortId: X, frase: "   " }],
    ["frase de 501", { shortId: X, frase: "a".repeat(501) }],
    ["frase no string", { shortId: X, frase: ["ya"] }],
  ])("%s → 400 sin llamadas", async (_n, body) => {
    const d = deps();
    const res = await run(req({ body }), d);
    expect(res.statusCode).toBe(400);
    expect(d.orden).toEqual([]);
    expect(_captureError).not.toHaveBeenCalled();
  });
  it.each([
    ["array vacio", []],
    ["array con el objeto dentro", [{ shortId: X, frase: "ya" }]],
    ["numero", 7],
    ["booleano", true],
    ["string JSON de un array", JSON.stringify([{ shortId: X, frase: "ya" }])],
    ["string JSON de un numero", "7"],
    ["string JSON de null", "null"],
  ])("req.body que no es un objeto plano (%s) → 400 explicito, sin llamadas", async (_n, body) => {
    const d = deps();
    const res = await run(req({ body }), d);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/JSON/);
    expect(d.orden).toEqual([]);
    expect(_captureError).not.toHaveBeenCalled();
  });
  it("body como string JSON (Vercel sin parsear) se acepta; JSON roto → 400", async () => {
    const d = deps();
    const ok = await run(req({ body: JSON.stringify({ shortId: X, frase: "ya" }) }), d);
    expect(ok.statusCode).toBe(200);
    const ko = await run(req({ body: "{no json" }), deps());
    expect(ko.statusCode).toBe(400);
  });
  it("frase de exactamente 500 se acepta", async () => {
    const res = await run(req({ body: { shortId: X, frase: "a".repeat(500) } }), deps());
    expect(res.statusCode).toBe(200);
  });
  it("shortId en minusculas se normaliza a mayusculas en la busqueda, el aviso y el cierre", async () => {
    const d = deps();
    const res = await run(req({ body: { shortId: "vynia-gestion-pedidos-d", frase: "ya" } }), d);
    expect(res.statusCode).toBe(200);
    expect(d.buscar).toHaveBeenCalledWith("VYNIA-GESTION-PEDIDOS-D");
    expect(d.resolve).toHaveBeenCalledWith("VYNIA-GESTION-PEDIDOS-D", { groupId: "1" });
    expect(d.notify.mock.calls[0][0]).toContain("issues/VYNIA-GESTION-PEDIDOS-D");
    expect(res.body.shortId).toBe("VYNIA-GESTION-PEDIDOS-D");
  });
});

describe("deploy/resuelto · idempotencia por marcador (FIX-92) y fallos de Sentry (falla cerrado)", () => {
  it("issue `resolved` SIN marcador → SI envia (hoy fallaba con skipped:ya-resuelta: el commit tracking la cierra antes del aviso)", async () => {
    const d = deps({ buscar: { ok: true, groupId: "1", status: "resolved" } });
    const res = await run(req(), d);
    expect(res.statusCode).toBe(200);
    expect(res.body.enviado).toBe(true);
    expect(res.body.skipped).toBeUndefined();
    expect(d.notify).toHaveBeenCalledTimes(1);
    expect(d.comentar).toHaveBeenCalledTimes(1);
  });
  it("sin marcador → envia y DEJA el marcador en la issue (texto fijo + ISO + id), en el orden notify → comentar → resolve", async () => {
    const d = deps();
    const res = await run(req(), d);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ enviado: true, shortId: X, marcador: { ok: true }, sentry: { ok: true } });
    expect(d.orden.map((o) => o[0])).toEqual(["buscar", "leerComentarios", "notify", "comentar", "resolve"]);
    const [, groupId, texto] = d.orden[3];
    expect(groupId).toBe("1");
    expect(texto).toMatch(/^\[resuelto-auto\] aviso enviado a Elena el \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \(VYNIA-GESTION-PEDIDOS-X, api\/deploy\/resuelto\)$/);
  });
  it("con marcador en los comentarios → 200 skipped:aviso-ya-enviado, notify/comentar/resolve NO llamados", async () => {
    const d = deps({ leerComentarios: { ok: true, comentarios: [nota("Nota de Javi"), nota(MARCADOR)] } });
    const res = await run(req(), d);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ skipped: "aviso-ya-enviado", shortId: X, enviado: false });
    expect(d.notify).not.toHaveBeenCalled();
    expect(d.comentar).not.toHaveBeenCalled();
    expect(d.resolve).not.toHaveBeenCalled();
    expect(_captureError).not.toHaveBeenCalled();
  });
  it("el marcador solo cuenta si el comentario EMPIEZA por el (una nota humana que lo cita a mitad no silencia el aviso); espacios iniciales se toleran", async () => {
    const d1 = deps({ leerComentarios: { ok: true, comentarios: [nota(`Ojo, el bot pone ${MARCADOR} cuando avisa`)] } });
    expect((await run(req(), d1)).body.enviado).toBe(true);
    const d2 = deps({ leerComentarios: { ok: true, comentarios: [nota(`  ${MARCADOR}`)] } });
    expect((await run(req(), d2)).body.skipped).toBe("aviso-ya-enviado");
    const d3 = deps({ leerComentarios: { ok: true, comentarios: [{ id: "9", type: "note", data: {} }, { text: MARCADOR }] } });
    expect((await run(req(), d3)).body.skipped).toBe("aviso-ya-enviado");
  });
  it("comentarios ilegibles (red / HTTP / sin lista) → 502 SIN enviar y sin marcador", async () => {
    for (const leerComentarios of [
      { ok: false, reason: "error de red hablando con Sentry" },
      { ok: false, reason: "Sentry devolvió un error al leer los comentarios (HTTP 500)" },
      { ok: true, comentarios: "no-es-lista" },
      null,
    ]) {
      const d = deps({ leerComentarios });
      const res = await run(req(), d);
      expect(res.statusCode).toBe(502);
      expect(res.body.enviado).toBe(false);
      expect(d.notify).not.toHaveBeenCalled();
      expect(d.comentar).not.toHaveBeenCalled();
    }
  });
  it("id que no existe en Sentry (404) → 404 sin enviar ni leer comentarios", async () => {
    const d = deps({ buscar: { ok: false, status: 404, reason: "no encontré ese ID en Sentry" } });
    const res = await run(req(), d);
    expect(res.statusCode).toBe(404);
    expect(res.body.enviado).toBe(false);
    expect(d.leerComentarios).not.toHaveBeenCalled();
    expect(d.notify).not.toHaveBeenCalled();
    expect(d.resolve).not.toHaveBeenCalled();
  });
  it("Sentry caido / sin token / red → 502 sin enviar", async () => {
    for (const buscar of [
      { ok: false, reason: "falta configurar SENTRY_ISSUES_TOKEN" },
      { ok: false, status: 500, reason: "Sentry devolvió un error al buscar el ID (HTTP 500)" },
      { ok: false, reason: "error de red hablando con Sentry" },
    ]) {
      const d = deps({ buscar });
      const res = await run(req(), d);
      expect(res.statusCode).toBe(502);
      expect(res.body.enviado).toBe(false);
      expect(d.notify).not.toHaveBeenCalled();
    }
  });
  it("el estado de la issue ya NO bloquea: `null`, `ignored` y `resolved` se avisan igual", async () => {
    for (const status of [null, "ignored", "resolved"]) {
      const d = deps({ buscar: { ok: true, groupId: "1", status } });
      const res = await run(req(), d);
      expect(res.statusCode).toBe(200);
      expect(res.body.enviado).toBe(true);
    }
  });
  it("aviso enviado pero el marcador falla dos veces → 200 con marcador.ok=false y su motivo (el CI lo pone en rojo: NO relanzar)", async () => {
    const d = deps({ comentar: [{ ok: false, reason: "Sentry rechazó el comentario (HTTP 403)" }, { ok: false, reason: "Sentry rechazó el comentario (HTTP 403)" }] });
    const res = await run(req(), d);
    expect(res.statusCode).toBe(200);
    expect(res.body.enviado).toBe(true);
    expect(res.body.marcador).toEqual({ ok: false, reason: "Sentry rechazó el comentario (HTTP 403)" });
    expect(d.comentar).toHaveBeenCalledTimes(2);
    expect(d.esperas).toEqual([1500]);
    expect(d.notify).toHaveBeenCalledTimes(1);
  });
  it("marcador falla una vez y va a la segunda → marcador.ok=true, un solo aviso", async () => {
    const d = deps({ comentar: [{ ok: false, reason: "x" }, { ok: true }] });
    const res = await run(req(), d);
    expect(res.body.marcador).toEqual({ ok: true });
    expect(d.notify).toHaveBeenCalledTimes(1);
  });
  it("issue ya `resolved` por el commit tracking y el PUT de cierre falla → sentry.ok=true (yaResuelta), sin reintento: el cierre es best-effort", async () => {
    const d = deps({ buscar: { ok: true, groupId: "1", status: "resolved" }, resolve: { ok: false, reason: "HTTP 500" } });
    const res = await run(req(), d);
    expect(res.body.sentry).toEqual({ ok: true, yaResuelta: true });
    expect(d.resolve).toHaveBeenCalledTimes(1);
    expect(d.esperas).toEqual([]);
  });
});

describe("deploy/resuelto · camino feliz y fallos de envio/cierre", () => {
  it("unresolved → notify con el texto identico al /resuelto manual, y DESPUES resolve; 200 {enviado, sentry.ok}", async () => {
    const d = deps();
    const frase = "Ya está arreglado lo de la harina & <b>no</b> se corta.";
    const res = await run(req({ body: { shortId: X, frase } }), d);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ enviado: true, shortId: X, marcador: { ok: true }, sentry: { ok: true } });
    expect(d.orden.map((o) => o[0])).toEqual(["buscar", "leerComentarios", "notify", "comentar", "resolve"]);
    // El mismo handler manual, con la misma frase, manda la misma cadena.
    const manual = [];
    await handleResueltoCommand({ text: `/resuelto ${X} ${frase}`, message_id: 1, from: { id: 900000011 } }, 1, async () => {}, async (t) => { manual.push(t); return { ok: true }; }, async () => ({ ok: true }));
    expect(d.notify.mock.calls[0][0]).toBe(manual[0]);
    expect(_captureError).not.toHaveBeenCalled();
  });
  it("notify {ok:false} → 502, resolve NO llamado (la issue se queda abierta para el re-run)", async () => {
    const d = deps({ notify: { ok: false, status: 400 } });
    const res = await run(req(), d);
    expect(res.statusCode).toBe(502);
    expect(res.body.enviado).toBe(false);
    expect(d.resolve).not.toHaveBeenCalled();
  });
  it("notify degradado (skipped: sin token de Telegram) tambien es 502", async () => {
    const d = deps({ notify: { ok: false, skipped: true } });
    const res = await run(req(), d);
    expect(res.statusCode).toBe(502);
    expect(d.resolve).not.toHaveBeenCalled();
  });
  it("resolve {ok:false} DOS veces → 200 con enviado:true y sentry.ok=false + reason del segundo intento (el aviso ya salio; no se miente)", async () => {
    const d = deps({ resolve: [{ ok: false, reason: "Sentry rechazó el cierre (HTTP 502)" }, { ok: false, reason: "Sentry rechazó el cierre (HTTP 403)" }] });
    const res = await run(req(), d);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ enviado: true, shortId: X, marcador: { ok: true }, sentry: { ok: false, reason: "Sentry rechazó el cierre (HTTP 403)" } });
    expect(d.resolve).toHaveBeenCalledTimes(2);
    expect(d.esperas).toEqual([1500]);
    // El aviso salio UNA vez: el reintento es solo del cierre.
    expect(d.notify).toHaveBeenCalledTimes(1);
  });
  it("reintento unico del cierre: primer resolve falla, el segundo va → 200 con sentry.ok=true tras esperar 1-2 s", async () => {
    const d = deps({ resolve: [{ ok: false, reason: "Sentry rechazó el cierre (HTTP 502)" }, { ok: true }] });
    const res = await run(req(), d);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ enviado: true, shortId: X, marcador: { ok: true }, sentry: { ok: true } });
    expect(d.orden.map((o) => o[0])).toEqual(["buscar", "leerComentarios", "notify", "comentar", "resolve", "resolve"]);
    expect(d.esperas).toHaveLength(1);
    expect(d.esperas[0]).toBeGreaterThanOrEqual(1000);
    expect(d.esperas[0]).toBeLessThanOrEqual(2000);
  });
  it("si el primer cierre va, no hay reintento ni espera", async () => {
    const d = deps();
    await run(req(), d);
    expect(d.resolve).toHaveBeenCalledTimes(1);
    expect(d.esperar).not.toHaveBeenCalled();
  });
  it("el cierre recibe el groupId que ya devolvio buscarIssue (no repite el lookup), tambien en el reintento", async () => {
    const d = deps({ buscar: { ok: true, groupId: "4242", status: "unresolved" }, resolve: [{ ok: false, reason: "x" }, { ok: true }] });
    await run(req(), d);
    expect(d.resolve.mock.calls).toEqual([[X, { groupId: "4242" }], [X, { groupId: "4242" }]]);
    expect(d.buscar).toHaveBeenCalledTimes(1);
  });
  it("sin `esperar` inyectado el endpoint duerme de verdad entre intentos (timers falsos)", async () => {
    vi.useFakeTimers();
    try {
      const d = deps({ resolve: [{ ok: false, reason: "x" }, { ok: true }] });
      delete d.esperar;
      const res = mockRes();
      const p = handler(req(), res, d);
      await vi.advanceTimersByTimeAsync(1400);
      expect(d.resolve).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(200);
      await p;
      expect(d.resolve).toHaveBeenCalledTimes(2);
      expect(res.body.sentry).toEqual({ ok: true });
    } finally { vi.useRealTimers(); }
  });
  it("cada respuesta con auth valida deja un log `resuelto.auto` estructurado sin el secreto", async () => {
    const logs = [];
    console.log.mockImplementation((s) => logs.push(String(s)));
    await run(req(), deps());
    const ev = logs.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((o) => o?.event === "resuelto.auto");
    expect(ev.length).toBeGreaterThan(0);
    expect(logs.join("\n")).not.toContain(SECRET);
  });
});

describe("deploy/resuelto · contratos", () => {
  it("el fichero existe en api/deploy/ (no es un cron de Vercel) y NO usa verifyCronOrUser ni isValidCronSecret ni verifyAuth", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const src = readFileSync(resolve(process.cwd(), "api/deploy/resuelto.js"), "utf8");
    expect(src).toMatch(/isValidBearer\(/);
    expect(src).toMatch(/esIdDelProyecto\(/);
    expect(src).not.toMatch(/verifyCronOrUser|isValidCronSecret|verifyAuth|withAuth/);
    expect(src).not.toMatch(/logError\(/);
    expect(src).toMatch(/process\.env\.RESUELTO_SECRET/);
  });
  it("vercel.json no registra este endpoint como cron", async () => {
    const { readFileSync } = await import("node:fs");
    const cfg = JSON.parse(readFileSync("deploy/vercel.example.json", "utf8"));
    expect(cfg.crons.some((c) => c.path.includes("deploy/resuelto"))).toBe(false);
  });
});

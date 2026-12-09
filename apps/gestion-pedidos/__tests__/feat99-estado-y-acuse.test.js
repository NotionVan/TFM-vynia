import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── FEAT-99: proximoPaseTriaje + aviso de estado en /api/deploy/resuelto ───

const _captureError = vi.fn(() => Promise.resolve(false));
vi.mock("../api/_sentry.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, captureError: (...a) => _captureError(...a) };
});

const SECRET = "test-resuelto-secret-0123456789abcdef"; // gitleaks:allow
process.env.RESUELTO_SECRET = SECRET;

const { default: handler } = await import("../api/deploy/resuelto.js");
const { proximoPaseTriaje, TRIAJE_CRON } = await import("../api/_dates.js");
const { construirAvisoEstado } = await import("../api/_resuelto-trailer.js");
const { esc } = await import("../api/_notify.js");
const { sentryIssueUrl } = await import("../api/_sentry.js");

describe("proximoPaseTriaje (cron 10 5-19 * * * UTC → hora de Madrid)", () => {
  const p = (iso) => proximoPaseTriaje(new Date(iso));
  it("el cron documentado es el que asume el helper", () => {
    expect(TRIAJE_CRON).toBe("10 5-19 * * *");
  });
  it("dentro de franja (verano): 14:55Z → 15:10Z = 17:10 Madrid, hoy", () => {
    expect(p("2026-10-01T14:55:00Z")).toMatchObject({ hora: "17:10", manana: false });
    expect(p("2026-10-01T14:55:00Z").fecha.toISOString()).toBe("2026-10-01T15:10:00.000Z");
  });
  it("entre pases: 14:09Z → 14:10Z (el mismo pase aun no ha pasado)", () => {
    expect(p("2026-10-01T14:09:59Z").fecha.toISOString()).toBe("2026-10-01T14:10:00.000Z");
  });
  it("justo en el pase: 14:10:00Z → el SIGUIENTE (estrictamente posterior)", () => {
    expect(p("2026-10-01T14:10:00Z").fecha.toISOString()).toBe("2026-10-01T15:10:00.000Z");
  });
  it("despues del ultimo pase: 19:30Z → mañana 05:10Z = 07:10 Madrid", () => {
    expect(p("2026-10-01T19:30:00Z")).toMatchObject({ hora: "07:10", manana: true });
    expect(p("2026-10-01T19:30:00Z").fecha.toISOString()).toBe("2026-10-02T05:10:00.000Z");
  });
  it("el ultimo pase de la franja existe: 19:09Z → 19:10Z = 21:10 Madrid", () => {
    expect(p("2026-10-01T19:09:00Z")).toMatchObject({ hora: "21:10", manana: false });
  });
  it("de madrugada antes del primero: 02:00Z → 05:10Z el MISMO dia (no es «mañana»)", () => {
    // 02:00Z = 04:00 Madrid (verano): el primer pase es hoy a las 07:10 Madrid
    expect(p("2026-10-01T02:00:00Z")).toMatchObject({ hora: "07:10", manana: false });
  });
  it("noche cruzando medianoche en Madrid: 22:30Z (00:30 del dia siguiente en Madrid) → 07:10 y 'mañana' respecto al dia Madrid", () => {
    // 2026-10-01T22:30Z = 2026-10-02 00:30 Madrid; pase = 2026-10-02T05:10Z = 07:10 Madrid del 2-oct → mismo dia Madrid
    expect(p("2026-10-01T22:30:00Z")).toMatchObject({ hora: "07:10", manana: false });
  });
  it("invierno (CET, +01:00): 2026-12-10T14:55Z → 15:10Z = 16:10 Madrid", () => {
    expect(p("2026-12-10T14:55:00Z")).toMatchObject({ hora: "16:10", manana: false });
  });
  it("invierno, tras el ultimo pase: 19:30Z → mañana 06:10 Madrid", () => {
    expect(p("2026-12-10T19:30:00Z")).toMatchObject({ hora: "06:10", manana: true });
  });
  it("cambio de hora (fin de DST 25-oct-2026): el pase del dia 26 sale ya en CET", () => {
    expect(p("2026-10-25T19:30:00Z")).toMatchObject({ hora: "06:10", manana: true });
  });
  it("sin argumento usa el reloj real y devuelve HH:MM", () => {
    expect(proximoPaseTriaje().hora).toMatch(/^\d{2}:\d{2}$/);
  });
});

const X = "VYNIA-GESTION-PEDIDOS-X";
function mockRes() {
  return {
    statusCode: null, body: null, headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; return this; },
  };
}
function req({ method = "POST", auth = `Bearer ${SECRET}`, body } = {}) {
  return { method, headers: auth ? { authorization: auth } : {}, body: body ?? { tipo: "estado", shortId: X, fase: "visto", frase: "Lo hemos visto." } };
}
const nota = (text) => ({ id: "1", type: "note", data: { text } });
function deps({ buscar = { ok: true, groupId: "1", status: "unresolved" }, notify = { ok: true }, comentarios = { ok: true, comentarios: [] }, comentar = { ok: true } } = {}) {
  const orden = [];
  return {
    orden,
    buscar: vi.fn(async (id) => { orden.push(["buscar", id]); return buscar; }),
    leerComentarios: vi.fn(async () => { orden.push(["leer"]); return comentarios; }),
    comentar: vi.fn(async (g, t) => { orden.push(["comentar", g, t]); return comentar; }),
    notify: vi.fn(async (t) => { orden.push(["notify", t]); return notify; }),
    resolve: vi.fn(async () => { orden.push(["resolve"]); return { ok: true }; }),
    esperar: vi.fn(async () => {}),
  };
}
const run = (r, d) => { const res = mockRes(); return handler(r, res, d).then(() => res); };

beforeEach(() => {
  _captureError.mockClear();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("deploy/resuelto · tipo: estado", () => {
  it("auth: sin cabecera / secreto malo → 401 sin llamadas", async () => {
    for (const auth of [null, `Bearer ${"x".repeat(SECRET.length)}`]) {
      const d = deps();
      const res = await run(req({ auth }), d);
      expect(res.statusCode).toBe(401);
      expect(d.orden).toEqual([]);
    }
  });
  it("GET → 405", async () => {
    const res = await run(req({ method: "GET" }), deps());
    expect(res.statusCode).toBe(405);
  });
  it.each([
    ["tipo desconocido", { tipo: "otro", shortId: X, fase: "visto", frase: "x" }],
    ["tipo null", { tipo: null, shortId: X, fase: "visto", frase: "x" }],
    ["tipo vacio", { tipo: "", shortId: X, fase: "visto", frase: "x" }],
    ["fase desconocida", { tipo: "estado", shortId: X, fase: "arreglado", frase: "x" }],
    ["fase ausente", { tipo: "estado", shortId: X, frase: "x" }],
    ["shortId de otro proyecto", { tipo: "estado", shortId: "OTRO-3", fase: "visto", frase: "x" }],
    ["frase vacia", { tipo: "estado", shortId: X, fase: "visto", frase: "  " }],
    ["frase de 501", { tipo: "estado", shortId: X, fase: "visto", frase: "a".repeat(501) }],
  ])("400 explicito sin tocar Sentry ni Telegram: %s", async (_n, body) => {
    const d = deps();
    const res = await run(req({ body }), d);
    expect(res.statusCode).toBe(400);
    expect(d.orden).toEqual([]);
  });
  it("frase de 500 exactos vale", async () => {
    const d = deps();
    const res = await run(req({ body: { tipo: "estado", shortId: X, fase: "visto", frase: "a".repeat(500) } }), d);
    expect(res.statusCode).toBe(200);
  });
  it("issue inexistente → 404 sin enviar", async () => {
    const d = deps({ buscar: { ok: false, status: 404, reason: "no existe" } });
    const res = await run(req(), d);
    expect(res.statusCode).toBe(404);
    expect(d.notify).not.toHaveBeenCalled();
  });
  it("comentarios ilegibles → 502 sin enviar", async () => {
    const d = deps({ comentarios: { ok: false, reason: "x" } });
    const res = await run(req(), d);
    expect(res.statusCode).toBe(502);
    expect(d.notify).not.toHaveBeenCalled();
  });
  it("visto: envia plantilla, marca [estado-auto] visto, NO resuelve, 200", async () => {
    const d = deps();
    const res = await run(req({ body: { tipo: "estado", shortId: X.toLowerCase(), fase: "visto", frase: "Lo hemos visto <b>" } }), d);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ enviado: true, shortId: X, fase: "visto", marcador: { ok: true } });
    expect(d.notify).toHaveBeenCalledWith(construirAvisoEstado("visto", X, "Lo hemos visto <b>", { esc, sentryIssueUrl }));
    expect(d.notify.mock.calls[0][0]).toContain("🔎 <b>Visto</b>\nLo hemos visto &lt;b&gt;");
    expect(d.resolve).not.toHaveBeenCalled();
    // primero enviar, luego marcar
    expect(d.orden.map((o) => o[0])).toEqual(["buscar", "leer", "notify", "comentar"]);
    expect(d.comentar.mock.calls[0][1]).toMatch(/^\[estado-auto\] visto /);
  });
  it("arreglo-listo: plantilla propia y marcador propio", async () => {
    const d = deps();
    const res = await run(req({ body: { tipo: "estado", shortId: X, fase: "arreglo-listo", frase: "Falta el OK de Javi." } }), d);
    expect(res.statusCode).toBe(200);
    expect(d.notify.mock.calls[0][0]).toContain("🛠 <b>Arreglo preparado</b>\nFalta el OK de Javi.");
    expect(d.comentar.mock.calls[0][1]).toMatch(/^\[estado-auto\] arreglo-listo /);
  });
  it("idempotencia: marcador de ESA fase → skipped, sin enviar ni marcar", async () => {
    const d = deps({ comentarios: { ok: true, comentarios: [nota("[estado-auto] visto el 2026-10-01T10:00:00Z (X)")] } });
    const res = await run(req(), d);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ skipped: "estado-ya-enviado", shortId: X, fase: "visto", enviado: false });
    expect(d.notify).not.toHaveBeenCalled();
    expect(d.comentar).not.toHaveBeenCalled();
  });
  it("el marcador de otra fase o el de «arreglado» NO bloquea", async () => {
    const d = deps({ comentarios: { ok: true, comentarios: [nota("[estado-auto] arreglo-listo el X"), nota("[resuelto-auto] aviso enviado a Elena el X")] } });
    const res = await run(req(), d);
    expect(res.body.enviado).toBe(true);
  });
  it("Telegram falla → 502 sin marcador (un reintento puede reenviar)", async () => {
    const d = deps({ notify: { ok: false, status: 500 } });
    const res = await run(req(), d);
    expect(res.statusCode).toBe(502);
    expect(d.comentar).not.toHaveBeenCalled();
  });
  it("marcador que no se puede dejar → 200 con marcador.ok=false tras un reintento", async () => {
    const d = deps({ comentar: { ok: false, reason: "403" } });
    const res = await run(req(), d);
    expect(res.statusCode).toBe(200);
    expect(res.body.marcador).toEqual({ ok: false, reason: "403" });
    expect(d.comentar).toHaveBeenCalledTimes(2);
  });
  it("construirAvisoEstado con fase desconocida lanza", () => {
    expect(() => construirAvisoEstado("x", X, "f", { esc, sentryIssueUrl })).toThrow();
  });
});

describe("deploy/resuelto · SIN tipo el flujo de FEAT-96 sigue igual", () => {
  it("cierra la issue y envia el «Arreglado» exacto", async () => {
    const d = deps();
    const res = await run(req({ body: { shortId: X, frase: "Ya va." } }), d);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ enviado: true, shortId: X, marcador: { ok: true }, sentry: { ok: true } });
    expect(d.notify.mock.calls[0][0]).toBe(`✅ <b>Arreglado</b>\nYa va.\n\n<a href="${sentryIssueUrl(X)}">Ref: ${X}</a>`);
    expect(d.resolve).toHaveBeenCalledTimes(1);
    expect(d.comentar.mock.calls[0][1]).toMatch(/^\[resuelto-auto\] aviso enviado a Elena/);
  });
  it("un marcador [estado-auto] NO impide el «Arreglado»", async () => {
    const d = deps({ comentarios: { ok: true, comentarios: [nota("[estado-auto] visto el X"), nota("[estado-auto] arreglo-listo el X")] } });
    const res = await run(req({ body: { shortId: X, frase: "Ya va." } }), d);
    expect(res.body.enviado).toBe(true);
  });
  it("el marcador de «arreglado» sigue dando skipped aviso-ya-enviado", async () => {
    const d = deps({ comentarios: { ok: true, comentarios: [nota("[resuelto-auto] aviso enviado a Elena el X")] } });
    const res = await run(req({ body: { shortId: X, frase: "Ya va." } }), d);
    expect(res.body).toEqual({ skipped: "aviso-ya-enviado", shortId: X, enviado: false });
  });
});

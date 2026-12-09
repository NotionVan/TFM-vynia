import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// ─── PERF-26: cron de warm-up de las tres lambdas del arranque ───
//
// `_auth.js` NO se mockea: `verifyCronOrUser` e `isValidCronSecret` son los
// reales (la logica timing-safe es lo que se prueba). Solo se inyecta
// `verifyAuth` por `deps`, que es el parametro que `verifyCronOrUser` ya
// expone para eso — asi el test no reimplementa el orden cron→JWT.
let _verifyAuth = vi.fn();

// Sentry espiado: la prueba de que un 401 del ping NO abre issue.
const _captureError = vi.fn(() => Promise.resolve(false));
vi.mock("../api/_sentry.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, captureError: (...a) => _captureError(...a) };
});

process.env.CRON_SECRET = "test-cron-secret-value-abc-123";
// Para que el withAuth REAL llegue al corte de "sin cabecera" (401) y no al de
// "auth no configurada" (500): el cliente admin se crea perezoso y sin red.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://test.supabase.co";
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || "test-secret-key";

const { default: handler, parseCold, WARM_ROUTES } = await import("../api/cron/warm.js");
const { withAuth } = await import("../api/_auth.js");

function mockRes() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; return this; },
  };
}
function mockReq({ method = "GET", auth } = {}) {
  return { method, headers: auth ? { authorization: auth } : {}, query: {} };
}
// Todas las invocaciones del handler pasan por aqui: fetch falso + verifyAuth inyectado.
const run = (req, res, fetch) => handler(req, res, { fetch, verifyAuth: (...a) => _verifyAuth(...a) });
const CRON = `Bearer ${process.env.CRON_SECRET}`;

// fetch falso: responde por ruta con {status, serverTiming} o lanza.
function fakeFetch(porRuta) {
  return vi.fn(async (url) => {
    const route = new URL(url).pathname;
    const spec = porRuta[route];
    if (spec instanceof Error) throw spec;
    return {
      status: spec.status,
      headers: { get: (k) => (k.toLowerCase() === "server-timing" ? spec.serverTiming ?? null : null) },
      text: async () => "",
    };
  });
}

beforeEach(() => {
  _verifyAuth = vi.fn();
  _captureError.mockClear();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("warm: auth", () => {
  it("sin Authorization → 401 y NO pinga nada", async () => {
    _verifyAuth.mockResolvedValue({ ok: false, status: 401, error: "Missing or malformed Authorization header" });
    const fetch = fakeFetch({});
    const res = mockRes();
    await run(mockReq(), res, fetch);
    expect(res.statusCode).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("CRON_SECRET incorrecto (misma longitud) → cae al JWT y falla 401 sin pingar", async () => {
    _verifyAuth.mockResolvedValue({ ok: false, status: 401, error: "Invalid or expired token" });
    const fetch = fakeFetch({});
    const res = mockRes();
    await run(mockReq({ auth: `Bearer ${"x".repeat(process.env.CRON_SECRET.length)}` }), res, fetch);
    expect(res.statusCode).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("JWT del allow-list (trigger manual) tambien vale", async () => {
    _verifyAuth.mockResolvedValue({ ok: true, email: "admin@example.com" });
    const fetch = fakeFetch({ "/api/pedidos": { status: 401 }, "/api/registros": { status: 401 }, "/api/horario": { status: 401 }, "/api/produccion": { status: 401 } });
    const res = mockRes();
    await run(mockReq({ auth: "Bearer jwt-de-supabase" }), res, fetch);
    expect(res.statusCode).toBe(200);
    expect(res.body.trigger).toBe("manual");
  });

  it("POST → 405 con Allow: GET (un cron no es un amplificador por POST)", async () => {
    const fetch = fakeFetch({});
    const res = mockRes();
    await run(mockReq({ method: "POST", auth: CRON }), res, fetch);
    expect(res.statusCode).toBe(405);
    expect(res.headers.Allow).toBe("GET");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("warm: pings", () => {
  it("con CRON_SECRET pinga las cuatro rutas del arranque, en paralelo, contra el dominio fijo", async () => {
    const fetch = fakeFetch({
      "/api/pedidos": { status: 401, serverTiming: null },
      "/api/registros": { status: 401 },
      "/api/horario": { status: 401 },
      "/api/produccion": { status: 401 },
    });
    const res = mockRes();
    await run(mockReq({ auth: CRON }), res, fetch);
    expect(res.statusCode).toBe(200);
    expect(_verifyAuth).not.toHaveBeenCalled();
    const urls = fetch.mock.calls.map((c) => c[0]).sort();
    expect(urls).toEqual(WARM_ROUTES.map((r) => `https://pedidos.example.com${r}`).sort());
    // Ninguna llamada arrastra la Authorization del cron hacia las rutas.
    for (const [, opts] of fetch.mock.calls) {
      expect(opts.method).toBe("GET");
      expect(Object.keys(opts.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
    }
    expect(res.body.event).toBe("warm.done");
    expect(res.body.trigger).toBe("cron");
    expect(res.body.rutas).toHaveLength(4);
    for (const r of res.body.rutas) {
      expect(r).toMatchObject({ ok: true, status: 401, cold: null });
      expect(typeof r.ms).toBe("number");
    }
    expect(res.body.fallos).toBe(0);
    expect(res.body.frios).toBe(0);
  });

  it("un fallo de red en una ruta no tumba el resto: las otras tres se reportan y el cron responde 200", async () => {
    const fetch = fakeFetch({
      "/api/pedidos": new Error("ECONNRESET"),
      "/api/registros": { status: 401 },
      "/api/horario": { status: 401 },
      "/api/produccion": { status: 401 },
    });
    const res = mockRes();
    await run(mockReq({ auth: CRON }), res, fetch);
    expect(res.statusCode).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(4);
    const byRoute = Object.fromEntries(res.body.rutas.map((r) => [r.route, r]));
    expect(byRoute["/api/pedidos"]).toMatchObject({ ok: false, status: null, error: "ECONNRESET" });
    expect(byRoute["/api/registros"]).toMatchObject({ ok: true, status: 401 });
    expect(byRoute["/api/horario"]).toMatchObject({ ok: true, status: 401 });
    expect(byRoute["/api/produccion"]).toMatchObject({ ok: true, status: 401 });
    expect(res.body.fallos).toBe(1);
    // Un ping fallido es informacion del log, no una issue de Sentry.
    expect(_captureError).not.toHaveBeenCalled();
  });

  it("lee `cold;desc=1` del Server-Timing cuando la ruta la emite, y cuenta los frios", async () => {
    const fetch = fakeFetch({
      "/api/pedidos": { status: 200, serverTiming: "total;dur=1234, auth;dur=180, notion;dur=900, cache;desc=miss, cold;desc=1" },
      "/api/registros": { status: 200, serverTiming: "total;dur=210, cache;desc=hit" },
      "/api/horario": { status: 401 },
      "/api/produccion": { status: 401 },
    });
    const res = mockRes();
    await run(mockReq({ auth: CRON }), res, fetch);
    const byRoute = Object.fromEntries(res.body.rutas.map((r) => [r.route, r]));
    expect(byRoute["/api/pedidos"].cold).toBe(true);
    expect(byRoute["/api/registros"].cold).toBe(false);
    expect(byRoute["/api/horario"].cold).toBe(null);
    expect(res.body.frios).toBe(1);
  });
});

describe("warm: solo cuenta como ok lo que levanto la lambda", () => {
  it("un 308 del edge (redirect: manual) NO es ok: suma en fallos con error `status 308`", async () => {
    const fetch = fakeFetch({
      "/api/pedidos": { status: 308 },
      "/api/registros": { status: 401 },
      "/api/horario": { status: 200 },
      "/api/produccion": { status: 401 },
    });
    const res = mockRes();
    await run(mockReq({ auth: CRON }), res, fetch);
    expect(res.statusCode).toBe(200);
    const byRoute = Object.fromEntries(res.body.rutas.map((r) => [r.route, r]));
    expect(byRoute["/api/pedidos"]).toMatchObject({ ok: false, status: 308, error: "status 308" });
    expect(byRoute["/api/registros"]).toMatchObject({ ok: true, status: 401 });
    expect(byRoute["/api/horario"]).toMatchObject({ ok: true, status: 200 });
    expect(res.body.fallos).toBe(1);
  });

  it("un 500 tampoco es ok", async () => {
    const fetch = fakeFetch({ "/api/pedidos": { status: 500 }, "/api/registros": { status: 401 }, "/api/horario": { status: 401 }, "/api/produccion": { status: 401 } });
    const res = mockRes();
    await run(mockReq({ auth: CRON }), res, fetch);
    expect(res.body.rutas.find((r) => r.route === "/api/pedidos")).toMatchObject({ ok: false, status: 500 });
    expect(res.body.fallos).toBe(1);
  });

  it("AbortError (timeout del ping) → ok:false con error `timeout`", async () => {
    const abort = new Error("aborted"); abort.name = "AbortError";
    const fetch = fakeFetch({ "/api/pedidos": abort, "/api/registros": { status: 401 }, "/api/horario": { status: 401 }, "/api/produccion": { status: 401 } });
    const res = mockRes();
    await run(mockReq({ auth: CRON }), res, fetch);
    expect(res.body.rutas.find((r) => r.route === "/api/pedidos")).toMatchObject({ ok: false, status: null, error: "timeout" });
    expect(res.body.fallos).toBe(1);
  });

  it("respuesta sin `headers` → cold: null, sin lanzar", async () => {
    const fetch = vi.fn(async () => ({ status: 401, text: async () => "" }));
    const res = mockRes();
    await run(mockReq({ auth: CRON }), res, fetch);
    expect(res.statusCode).toBe(200);
    for (const r of res.body.rutas) expect(r).toMatchObject({ ok: true, status: 401, cold: null });
    expect(res.body.frios).toBe(0);
  });
});

describe("warm: parseCold", () => {
  it("true solo cuando hay una metrica llamada `cold`; false si la cabecera existe sin ella; null si no hay cabecera", () => {
    expect(parseCold("cold;desc=1")).toBe(true);
    expect(parseCold("total;dur=12, cold;desc=1")).toBe(true);
    expect(parseCold("cold")).toBe(true);
    expect(parseCold("total;dur=12, cache;desc=hit")).toBe(false);
    // `desc=cold` en otra metrica no es la metrica `cold`.
    expect(parseCold("cache;desc=cold")).toBe(false);
    expect(parseCold(null)).toBe(null);
    expect(parseCold(undefined)).toBe(null);
    expect(parseCold("")).toBe(null);
  });
});

describe("warm: los 401 del ping no llegan a Sentry", () => {
  it("withAuth sin Authorization responde 401 sin logError ni captureError (el ping es silencioso para Sentry)", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const inner = vi.fn();
    const wrapped = withAuth(inner);
    const res = mockRes();
    await wrapped({ method: "GET", headers: { "user-agent": "vynia-warm/1" } }, res);
    expect(res.statusCode).toBe(401);
    expect(inner).not.toHaveBeenCalled();
    expect(_captureError).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("PERF-28: el ping a /api/produccion (handler REAL, sin query ni Authorization) responde 401 antes de tocar Notion", async () => {
    const { default: produccion } = await import("../api/produccion.js");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = mockRes();
    await produccion({ method: "GET", headers: { "user-agent": "vynia-warm/1" }, query: {} }, res);
    expect(res.statusCode).toBe(401);
    expect(_captureError).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("contrato: _auth.js no importa _sentry.js ni llama a logError — el 401 no tiene camino hacia Sentry", () => {
    const src = readFileSync(resolve(__dirname, "../api/_auth.js"), "utf8");
    expect(src).not.toMatch(/_sentry\.js/);
    expect(src).not.toMatch(/logError|captureError/);
  });
});

describe("warm: contrato de despliegue", () => {
  const cfg = JSON.parse(readFileSync(resolve(__dirname, "../deploy/vercel.example.json"), "utf8"));
  // El cron va en UTC: 03-20 UTC son 5-21 CEST / 4-21 CET. Con `3-19` la
  // tarde de invierno se quedaba en las 20:00 Madrid y el primer frio de las
  // 20:30 de noviembre se habria leido como averia del cron.
  it("vercel.json registra /api/cron/warm cada 5 min, 03-20 UTC, lunes a sabado (5-21 CEST / 4-21 CET, domingos fuera)", () => {
    const entry = cfg.crons.find((c) => c.path === "/api/cron/warm");
    expect(entry).toBeDefined();
    expect(entry.schedule).toBe("*/5 3-20 * * 1-6");
  });
  it("las rutas que calienta son exactamente las cuatro del arranque de la app (PERF-28: produccion, precargada en idle)", () => {
    expect(WARM_ROUTES).toEqual(["/api/pedidos", "/api/registros", "/api/horario", "/api/produccion"]);
  });
});

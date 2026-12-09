import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");

// El SDK real se mockea: los tests ejercitan NUESTRA logica (init lazy,
// degradacion graceful, enganche con logError), nunca la red de Sentry.
const mockInit = vi.fn();
const mockCapture = vi.fn();
const mockFlush = vi.fn(() => Promise.resolve(true));
vi.mock("@sentry/node", () => ({
  init: (...a) => mockInit(...a),
  captureException: (...a) => mockCapture(...a),
  flush: (...a) => mockFlush(...a),
}));

// Deja el modulo en estado "activo" (como en produccion) quitando el guard de
// test, y lo devuelve al estado original al terminar.
async function loadSentryActive() {
  delete process.env.VITEST;
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  const mod = await import("../api/_sentry.js");
  mod._resetForTests();
  return { mod, restore: () => { process.env.VITEST = "true"; process.env.NODE_ENV = prevNodeEnv; } };
}

describe("SENTRY-01 — helper server-side", () => {
  beforeEach(() => {
    mockInit.mockClear();
    mockCapture.mockClear();
    mockFlush.mockClear();
    mockInit.mockImplementation(() => {});
    mockCapture.mockImplementation(() => {});
    mockFlush.mockImplementation(() => Promise.resolve(true));
  });

  it("no envia nada bajo test (guard VITEST) — la suite no ensucia Sentry", async () => {
    const { captureError, _resetForTests } = await import("../api/_sentry.js");
    _resetForTests();
    // PERF-23: captureError es asincrona (import dinamico del SDK).
    await expect(captureError("test.event", new Error("boom"))).resolves.toBe(false);
    expect(mockInit).not.toHaveBeenCalled();
    expect(mockCapture).not.toHaveBeenCalled();
  });

  it("en produccion inicializa una sola vez y captura con tag de evento", async () => {
    const { mod, restore } = await loadSentryActive();
    try {
      await expect(mod.captureError("pedidos.create_failed", new Error("Notion 500"), { pedidoId: "abc" })).resolves.toBe(true);
      await expect(mod.captureError("otro.evento", new Error("otra"))).resolves.toBe(true);

      // Init lazy: una sola vez pese a dos capturas.
      expect(mockInit).toHaveBeenCalledTimes(1);
      expect(mockCapture).toHaveBeenCalledTimes(2);

      const [err, ctx] = mockCapture.mock.calls[0];
      expect(err).toBeInstanceOf(Error);
      expect(err.message).toBe("Notion 500");
      expect(ctx.tags.event).toBe("pedidos.create_failed");
      expect(ctx.extra.pedidoId).toBe("abc");
    } finally { restore(); }
  });

  it("config conservadora: sin tracing, sin PII", async () => {
    const { mod, restore } = await loadSentryActive();
    try {
      await mod.captureError("x", new Error("y"));
      const cfg = mockInit.mock.calls[0][0];
      expect(cfg.tracesSampleRate).toBe(0);
      expect(cfg.sendDefaultPii).toBe(false);
      expect(cfg.dsn).toContain("ingest.de.sentry.io");
    } finally { restore(); }
  });

  it("NUNCA lanza si el SDK peta al inicializar", async () => {
    mockInit.mockImplementation(() => { throw new Error("SDK roto"); });
    const { mod, restore } = await loadSentryActive();
    try {
      // "no lanza" ahora significa que la promesa no rechaza, no que la
      // llamada sincrona no tire: por eso resolves en vez de not.toThrow.
      await expect(mod.captureError("evento", new Error("real"))).resolves.toBe(false);
      await expect(mod.captureError("evento", new Error("real"))).resolves.toBe(false);
    } finally { restore(); }
  });

  it("NUNCA lanza si captureException peta", async () => {
    mockCapture.mockImplementation(() => { throw new Error("capture roto"); });
    const { mod, restore } = await loadSentryActive();
    try {
      await expect(mod.captureError("evento", new Error("real"))).resolves.toBe(false);
    } finally { restore(); }
  });

  it("acepta un no-Error sin romperse (los catch reales reciben de todo)", async () => {
    const { mod, restore } = await loadSentryActive();
    try {
      await expect(mod.captureError("evento", "un string pelado")).resolves.toBe(true);
      expect(mockCapture.mock.calls[0][0]).toBeInstanceOf(Error);
    } finally { restore(); }
  });

  it("flushSentry devuelve false sin init y no lanza si el flush peta", async () => {
    const { flushSentry, _resetForTests } = await import("../api/_sentry.js");
    _resetForTests();
    await expect(flushSentry()).resolves.toBe(false);

    const { mod, restore } = await loadSentryActive();
    try {
      await mod.captureError("x", new Error("y"));
      await expect(mod.flushSentry()).resolves.toBe(true);
      mockFlush.mockImplementation(() => { throw new Error("flush roto"); });
      await expect(mod.flushSentry()).resolves.toBe(false);
    } finally { restore(); }
  });
});

describe("SENTRY-01 — enganche en logError", () => {
  it("logError sigue logueando Y reporta a Sentry con el mismo contrato", async () => {
    vi.resetModules();
    const captureSpy = vi.fn();
    vi.doMock("../api/_sentry.js", () => ({
      captureError: captureSpy,
      flushSentry: vi.fn(() => Promise.resolve(true)),
    }));
    const { logError } = await import("../api/_notion.js");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const err = new Error("Notion cayo");
    logError("registros.repair_failed", err, { regId: "r1" });

    // El log estructurado de siempre no se toca (Vercel logs siguen igual).
    const logged = JSON.parse(spy.mock.calls[0][0]);
    expect(logged.event).toBe("registros.repair_failed");
    expect(logged.message).toBe("Notion cayo");
    expect(logged.regId).toBe("r1");

    // ...y ademas se reporta.
    expect(captureSpy).toHaveBeenCalledWith("registros.repair_failed", err, { regId: "r1" });

    spy.mockRestore();
    vi.doUnmock("../api/_sentry.js");
    vi.resetModules();
  });
});

describe("SENTRY-01 — contratos de cableado", () => {
  it("el CSP permite el ingest de Sentry (si no, el front no reporta nada)", () => {
    const vercelJson = JSON.parse(readFileSync(join(ROOT, "deploy/vercel.example.json"), "utf8"));
    const csp = vercelJson.headers
      .find((h) => h.source === "/(.*)")
      .headers.find((h) => h.key === "Content-Security-Policy").value;
    expect(csp).toContain("https://*.ingest.de.sentry.io");
    // Y no se rompe lo que ya habia.
    expect(csp).toContain("https://*.supabase.co");
    expect(csp).toContain("https://api.notion.com");
  });

  it("el frontend arranca Sentry y envuelve la app en un ErrorBoundary", () => {
    const main = readFileSync(join(ROOT, "main.jsx"), "utf8");
    expect(main).toMatch(/initSentry\(\)/);
    expect(main).toMatch(/Sentry\.ErrorBoundary/);
    // El init va antes del render, para cubrir la primera pintada.
    expect(main.indexOf("initSentry()")).toBeLessThan(main.indexOf("createRoot"));
  });

  it("el frontend NO activa session replay ni tracing (decision de peso de bundle)", () => {
    // Se busca configuracion activa, no menciones en comentarios.
    const front = readFileSync(join(ROOT, "src/lib/sentry.js"), "utf8")
      .split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    expect(front).not.toMatch(/replayIntegration|replaysSessionSampleRate/);
    expect(front).not.toMatch(/tracesSampleRate\s*:/);
    expect(front).not.toMatch(/browserTracingIntegration/);
  });

  it("los procesos desatendidos (webhook + crons) reportan y hacen flush", () => {
    const ficheros = [
      "api/telegram-webhook.js",
      "api/cron/telegram-brief.js",
      "api/cron/reconcile-orphans.js",
      "api/cron/backup-daily.js",
    ];
    for (const f of ficheros) {
      const src = readFileSync(join(ROOT, f), "utf8");
      expect(src, `${f} debe importar flushSentry`).toMatch(/import\s*\{[^}]*\bflushSentry\b[^}]*\}\s*from/);
      expect(src, `${f} debe hacer flush antes de responder`).toMatch(/await flushSentry\(\)/);
      // Los catch globales ya no loguean a pelo: pasan por logError (que reporta).
      expect(src, `${f} debe usar logError en su catch global`).toMatch(/logError\(/);
    }
  });
});

// ─── FEAT-93: resolverIssue — cierra la issue en Sentry via su API REST ───
//
// /resuelto (FEAT-91) hoy solo manda el aviso a Telegram; el mecanismo
// automatico de Sentry ("Fixes <SHORT-ID>" en el commit) no funciona en esta
// organizacion (verificado 13-ago-2026). `resolverIssue` cierra la issue
// llamando a la API REST: primero resuelve el short id al id numerico
// (GET .../shortids/{short_id}/) y luego marca resolved (PUT .../issues/{id}/).
// DEGRADACION GRACEFUL: nunca lanza, siempre devuelve { ok, reason? }.
describe("FEAT-93 — resolverIssue (API REST de Sentry)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("sin SENTRY_ISSUES_TOKEN → ok:false con motivo, sin llamar a fetch", async () => {
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { resolverIssue } = await import("../api/_sentry.js");

    const res = await resolverIssue("VYNIA-GESTION-PEDIDOS-7");

    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/SENTRY_ISSUES_TOKEN/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("camino feliz: resuelve el short id y marca resolved con los endpoints/headers correctos", async () => {
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "tok-123");
    const calls = [];
    vi.stubGlobal("fetch", vi.fn(async (url, opts) => {
      calls.push({ url, opts });
      if (calls.length === 1) {
        return { ok: true, json: async () => ({ groupId: "999", shortId: "VYNIA-GESTION-PEDIDOS-7" }) };
      }
      return { ok: true, json: async () => ({ status: "resolved" }) };
    }));
    const { resolverIssue } = await import("../api/_sentry.js");

    const res = await resolverIssue("VYNIA-GESTION-PEDIDOS-7");

    expect(res).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("https://sentry.io/api/0/organizations/example-org/shortids/VYNIA-GESTION-PEDIDOS-7/");
    expect(calls[0].opts.method).toBe("GET");
    expect(calls[0].opts.headers.Authorization).toBe("Bearer tok-123");
    expect(calls[1].url).toBe("https://sentry.io/api/0/organizations/example-org/issues/999/");
    expect(calls[1].opts.method).toBe("PUT");
    expect(JSON.parse(calls[1].opts.body)).toEqual({ status: "resolved" });
    expect(calls[1].opts.headers.Authorization).toBe("Bearer tok-123");
  });

  it("short id no encontrado (404) → ok:false, NO intenta el PUT de resolucion", async () => {
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "tok-123");
    const fetchMock = vi.fn(async () => ({ ok: false, status: 404, text: async () => "Not Found" }));
    vi.stubGlobal("fetch", fetchMock);
    const { resolverIssue } = await import("../api/_sentry.js");

    const res = await resolverIssue("VYNIA-GESTION-PEDIDOS-999");

    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/no encontr/i);
    expect(fetchMock).toHaveBeenCalledTimes(1); // no llega al segundo endpoint
  });

  it("el lookup funciona pero el cierre (PUT) falla → ok:false describiendo el fallo", async () => {
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "tok-123");
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      n += 1;
      if (n === 1) return { ok: true, json: async () => ({ groupId: "42" }) };
      return { ok: false, status: 403, text: async () => "Forbidden: missing scope" };
    }));
    const { resolverIssue } = await import("../api/_sentry.js");

    const res = await resolverIssue("VYNIA-GESTION-PEDIDOS-7");

    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/403/);
  });

  it("error de red (fetch lanza) → NUNCA lanza, degrada a ok:false", async () => {
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "tok-123");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    const { resolverIssue } = await import("../api/_sentry.js");

    await expect(resolverIssue("VYNIA-GESTION-PEDIDOS-7")).resolves.toEqual(
      expect.objectContaining({ ok: false }),
    );
  });

  it("FEAT-96 (revision): con `groupId` ya conocido va directo al PUT, sin repetir el lookup del short id", async () => {
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "tok-123");
    const calls = [];
    vi.stubGlobal("fetch", vi.fn(async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ status: "resolved" }) }; }));
    const { resolverIssue } = await import("../api/_sentry.js");

    const res = await resolverIssue("VYNIA-GESTION-PEDIDOS-7", { groupId: 4242 });

    expect(res).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://sentry.io/api/0/organizations/example-org/issues/4242/");
    expect(calls[0].opts.method).toBe("PUT");
  });

  it("FEAT-96 (revision): `groupId` vacio o ausente → se busca como siempre (dos llamadas)", async () => {
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "tok-123");
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      n += 1;
      return n === 1 ? { ok: true, json: async () => ({ groupId: "9" }) } : { ok: true, json: async () => ({}) };
    }));
    const { resolverIssue } = await import("../api/_sentry.js");
    expect(await resolverIssue("VYNIA-GESTION-PEDIDOS-7", { groupId: "" })).toEqual({ ok: true });
    expect(n).toBe(2);
    n = 0;
    expect(await resolverIssue("VYNIA-GESTION-PEDIDOS-7", {})).toEqual({ ok: true });
    expect(n).toBe(2);
  });

  it("respuesta de lookup sin groupId → ok:false sin intentar el PUT", async () => {
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "tok-123");
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ shortId: "X" }) }));
    vi.stubGlobal("fetch", fetchMock);
    const { resolverIssue } = await import("../api/_sentry.js");

    const res = await resolverIssue("VYNIA-GESTION-PEDIDOS-7");

    expect(res.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

// ─── FIX-92: el marcador «aviso enviado» como comentario de la issue ───
describe("FIX-92 — leerComentarios / comentarIssue / tieneMarcadorAviso", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("leerComentarios: GET .../organizations/example-org/issues/{id}/comments/ con el Bearer, devuelve la lista", async () => {
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "tok-123");
    const calls = [];
    vi.stubGlobal("fetch", vi.fn(async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => [{ id: "1", type: "note", data: { text: "hola" } }] }; }));
    const { leerComentarios } = await import("../api/_sentry.js");
    const r = await leerComentarios("999");
    expect(r).toEqual({ ok: true, comentarios: [{ id: "1", type: "note", data: { text: "hola" } }] });
    expect(calls[0].url).toBe("https://sentry.io/api/0/organizations/example-org/issues/999/comments/");
    expect(calls[0].opts.method).toBe("GET");
    expect(calls[0].opts.headers.Authorization).toBe("Bearer tok-123");
  });
  it("leerComentarios: sin token → ok:false sin fetch; HTTP no-ok → ok:false con el codigo; respuesta que no es lista → ok:false; red → ok:false sin lanzar", async () => {
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "");
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const { leerComentarios } = await import("../api/_sentry.js");
    expect((await leerComentarios("1")).ok).toBe(false);
    expect(f).not.toHaveBeenCalled();
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "tok");
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 403, text: async () => "forbidden" })));
    expect(await leerComentarios("1")).toMatchObject({ ok: false, reason: expect.stringContaining("HTTP 403") });
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ detail: "x" }) })));
    expect((await leerComentarios("1")).ok).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("boom"); }));
    expect(await leerComentarios("1")).toEqual({ ok: false, reason: "error de red hablando con Sentry" });
  });
  it("comentarIssue: POST con {text} al mismo endpoint; HTTP no-ok o red → ok:false sin lanzar; sin token → sin fetch", async () => {
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "tok-123");
    const calls = [];
    vi.stubGlobal("fetch", vi.fn(async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 201, json: async () => ({ id: "5" }) }; }));
    const { comentarIssue, MARCADOR_AVISO } = await import("../api/_sentry.js");
    expect(await comentarIssue("999", `${MARCADOR_AVISO} el X`)).toEqual({ ok: true });
    expect(calls[0].url).toBe("https://sentry.io/api/0/organizations/example-org/issues/999/comments/");
    expect(calls[0].opts.method).toBe("POST");
    expect(JSON.parse(calls[0].opts.body)).toEqual({ text: `${MARCADOR_AVISO} el X` });
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 403, text: async () => "scope" })));
    expect(await comentarIssue("999", "t")).toMatchObject({ ok: false, reason: expect.stringContaining("HTTP 403") });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("boom"); }));
    expect((await comentarIssue("999", "t")).ok).toBe(false);
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "");
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    expect((await comentarIssue("999", "t")).ok).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
  it("tieneMarcadorAviso: solo un comentario que EMPIEZA por el marcador (data.text o text); lista vacia, basura o no-lista → false", async () => {
    const { tieneMarcadorAviso, MARCADOR_AVISO } = await import("../api/_sentry.js");
    expect(tieneMarcadorAviso([{ data: { text: `${MARCADOR_AVISO} el 2026-09-09T10:00:00Z` } }])).toBe(true);
    expect(tieneMarcadorAviso([{ text: `  ${MARCADOR_AVISO}` }])).toBe(true);
    expect(tieneMarcadorAviso([{ data: { text: `Javi: el bot escribe ${MARCADOR_AVISO}` } }])).toBe(false);
    expect(tieneMarcadorAviso([{ data: { text: "[resuelto-auto]" } }])).toBe(false);
    expect(tieneMarcadorAviso([])).toBe(false);
    expect(tieneMarcadorAviso([null, {}, { data: null }, { data: { text: 5 } }])).toBe(false);
    expect(tieneMarcadorAviso("x")).toBe(false);
  });
});

describe("FIX-92 — marcarAvisoEnviado (el /resuelto manual)", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  const respuestas = (lista) => vi.fn(async (url, opts) => {
    if (url.includes("/shortids/")) return { ok: true, json: async () => ({ groupId: "77" }) };
    if (opts.method === "GET") return { ok: true, json: async () => lista };
    return { ok: true, status: 201, json: async () => ({}) };
  });
  it("sin marcador: lookup → GET comentarios → POST con el texto fijo, id y origen; yaEstaba:false", async () => {
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "tok");
    const f = respuestas([]); vi.stubGlobal("fetch", f);
    const { marcarAvisoEnviado, MARCADOR_AVISO } = await import("../api/_sentry.js");
    expect(await marcarAvisoEnviado("VYNIA-GESTION-PEDIDOS-7", "/resuelto")).toEqual({ ok: true, yaEstaba: false });
    const post = f.mock.calls.find(([, o]) => o.method === "POST");
    expect(post[0]).toBe("https://sentry.io/api/0/organizations/example-org/issues/77/comments/");
    expect(JSON.parse(post[1].body).text).toMatch(new RegExp(`^\\[resuelto-auto\\] aviso enviado a Elena el \\d{4}-.* \\(VYNIA-GESTION-PEDIDOS-7, /resuelto\\)$`));
    expect(JSON.parse(post[1].body).text.startsWith(MARCADOR_AVISO)).toBe(true);
  });
  it("con marcador ya puesto: yaEstaba:true y NO se hace el POST", async () => {
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "tok");
    const f = respuestas([{ data: { text: "[resuelto-auto] aviso enviado a Elena el X (Y, api/deploy/resuelto)" } }]); vi.stubGlobal("fetch", f);
    const { marcarAvisoEnviado } = await import("../api/_sentry.js");
    expect(await marcarAvisoEnviado("VYNIA-GESTION-PEDIDOS-7")).toEqual({ ok: true, yaEstaba: true });
    expect(f.mock.calls.some(([, o]) => o.method === "POST")).toBe(false);
  });
  it("lookup 404 o sin token → ok:false con motivo, sin lanzar", async () => {
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "tok");
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404, text: async () => "" })));
    const { marcarAvisoEnviado } = await import("../api/_sentry.js");
    expect(await marcarAvisoEnviado("VYNIA-GESTION-PEDIDOS-7")).toEqual({ ok: false, reason: "no encontré ese ID en Sentry" });
    vi.stubEnv("SENTRY_ISSUES_TOKEN", "");
    expect((await marcarAvisoEnviado("VYNIA-GESTION-PEDIDOS-7")).ok).toBe(false);
  });
});

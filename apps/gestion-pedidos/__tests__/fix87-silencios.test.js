// FIX-87 (hallazgos 8-12 de la auditoria del 7-sep): cinco silencios que se
// veian EXACTAMENTE igual que el estado normal.
//   8  reconcile-orphans reparaba hacia un pedido arbitrario y cantaba exito
//  10  closing devolvia sent:false 21 de 22 veces al dia — roto == sin nada que contar
//  11  caja SumUp null (key caducada) == count 0 (domingo)
//  12  la revalidacion SWR del cache tragaba el error de Notion
//   9  la verificacion diferida moria por maxDuration y registraba waitUntil con import dinamico
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// ─── mocks compartidos ───
const logError = vi.fn();
const dbQuery = vi.fn();
const pagesUpdate = vi.fn(async () => ({}));
const pagesRetrieve = vi.fn(async () => ({ properties: { Pedidos: { relation: [{ id: "ped-1" }] } } }));
vi.mock("../api/_notion.js", async (importOriginal) => {
  const orig = await importOriginal();
  return {
    ...orig,
    logError: (...a) => logError(...a),
    delay: async () => {},
    notion: { databases: { query: (...a) => dbQuery(...a) }, pages: { update: (...a) => pagesUpdate(...a), retrieve: (...a) => pagesRetrieve(...a) } },
  };
});
vi.mock("../api/_auth.js", () => ({ verifyCronOrUser: async () => ({ ok: true, triggerType: "cron", triggeredBy: "test" }), verifyAuth: async () => ({ ok: true }) }));
const notifyTelegram = vi.fn(async () => ({ ok: true }));
vi.mock("../api/_notify.js", async (importOriginal) => ({ ...(await importOriginal()), notifyTelegram: (...a) => notifyTelegram(...a) }));
vi.mock("../api/_sentry.js", () => ({ captureError: async () => {}, flushSentry: async () => true, captureHumanReport: async () => {}, sentryIssueUrl: () => "", resolverIssue: async () => ({ ok: false }) }));

const cajaSumUp = vi.fn();
vi.mock("../api/_sumup.js", () => ({ cajaSumUp: (...a) => cajaSumUp(...a), cajaSumUpRango: async () => null }));

const q = {
  madridToday: vi.fn(() => "2026-09-08"),
  madridNowHHMM: vi.fn(() => "14:10"),
  queryPedidosFecha: vi.fn(async () => []),
  queryHorarioHoy: vi.fn(async () => ({ abierto: true, cierre: "14:00", cierre2: null })),
  produccionPorBuckets: vi.fn(async () => ({ manana: [], tarde: [], sinClasificar: [] })),
};
vi.mock("../api/_queries.js", async (importOriginal) => {
  const orig = await importOriginal();
  return {
    ...orig,
    madridToday: (...a) => q.madridToday(...a),
    madridNowHHMM: (...a) => q.madridNowHHMM(...a),
    queryPedidosFecha: (...a) => q.queryPedidosFecha(...a),
    queryHorarioHoy: (...a) => q.queryHorarioHoy(...a),
    produccionPorBuckets: (...a) => q.produccionPorBuckets(...a),
  };
});
vi.mock("../api/_trazabilidad.js", async (importOriginal) => ({ ...(await importOriginal()), informeDia: async () => ({ ok: true, informe: {} }) }));

const { default: briefHandler } = await import("../api/cron/telegram-brief.js");
const { default: reconcileHandler } = await import("../api/cron/reconcile-orphans.js");
const { DB_PEDIDOS, DB_REGISTROS, PROP_NUM_PEDIDO } = await import("../api/_notion.js");

const leer = (f) => readFileSync(resolve(process.cwd(), f), "utf8");
const mkRes = () => ({ status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), setHeader: vi.fn() });
const runBrief = async (mode) => {
  const res = mkRes();
  await briefHandler({ method: "GET", query: { mode }, headers: {} }, res);
  return { res, msgs: notifyTelegram.mock.calls.map(c => c[0]) };
};
const pedido = (id, num) => ({ id, properties: { [PROP_NUM_PEDIDO]: { unique_id: { number: num } } } });
const registro = (id, nombre) => ({ id, created_time: new Date().toISOString(), properties: { "AUX Producto Texto": { formula: { string: nombre } } } });

beforeEach(() => {
  logError.mockClear(); notifyTelegram.mockClear(); dbQuery.mockReset(); pagesUpdate.mockClear(); pagesRetrieve.mockClear();
  cajaSumUp.mockReset();
  q.queryPedidosFecha.mockReset().mockResolvedValue([]);
  q.queryHorarioHoy.mockReset().mockResolvedValue({ abierto: true, cierre: "14:00", cierre2: null });
  q.madridNowHHMM.mockReset().mockReturnValue("14:10");
  q.produccionPorBuckets.mockReset().mockResolvedValue({ manana: [], tarde: [], sinClasificar: [] });
});

// ─── 8 · reconcile-orphans: dueño ambiguo → no se toca, se avisa ───
describe("FIX-87 · hallazgo 8: reconcile-orphans no repara hacia un pedido arbitrario", () => {
  const runReconcile = async (owners) => {
    dbQuery.mockImplementation(async ({ database_id }) => {
      if (database_id === DB_REGISTROS) return { results: [registro("reg-1", "Brownie")], has_more: false };
      if (database_id === DB_PEDIDOS) return { results: owners, has_more: false };
      throw new Error("db inesperada " + database_id);
    });
    const res = mkRes();
    await reconcileHandler({ method: "POST", headers: {} }, res);
    return { body: res.json.mock.calls[0][0], msg: notifyTelegram.mock.calls[0]?.[0] || "" };
  };

  it("dos pedidos reclaman el mismo registro → bucket `ambiguous` con ambos numeros, CERO pages.update, aviso en Telegram", async () => {
    const { body, msg } = await runReconcile([pedido("ped-1", 2550), pedido("ped-2", 2551)]);
    expect(pagesUpdate).not.toHaveBeenCalled();
    expect(body.ambiguous).toBe(1);
    expect(body.repaired).toBe(0);
    expect(body.details.ambiguous[0]).toMatchObject({ producto: "Brownie", numPedidos: [2550, 2551] });
    expect(msg).toContain("Ambiguos");
    expect(msg).toContain("#2550, #2551");
    expect(msg).not.toContain("Todo limpio");
  });

  it("un unico pedido → repara como antes (regresion)", async () => {
    const { body, msg } = await runReconcile([pedido("ped-1", 2550)]);
    expect(pagesUpdate).toHaveBeenCalledTimes(1);
    expect(pagesUpdate.mock.calls[0][0].properties.Pedidos.relation).toEqual([{ id: "ped-1" }]);
    expect(body).toMatchObject({ repaired: 1, ambiguous: 0 });
    expect(msg).toContain("Reparados: 1");
  });

  it("ningun pedido → `disconnected` como antes, sin tocar nada", async () => {
    const { body } = await runReconcile([]);
    expect(pagesUpdate).not.toHaveBeenCalled();
    expect(body).toMatchObject({ disconnected: 1, ambiguous: 0, repaired: 0 });
  });

  it("la query de dueños pide mas de un resultado (page_size 1 era lo que ocultaba la ambigüedad)", async () => {
    await runReconcile([pedido("ped-1", 1)]);
    const call = dbQuery.mock.calls.find(c => c[0].database_id === DB_PEDIDOS)[0];
    expect(call.page_size).toBeGreaterThan(1);
  });
});

// ─── 10 · closing: heartbeat en dias abiertos ───
describe("FIX-87 · hallazgo 10: closing da señal de vida aunque no haya pendientes", () => {
  it("en ventana de cierre y sin pendientes → mensaje 'Todo recogido' y sent:true", async () => {
    const { res, msgs } = await runBrief("closing");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("Todo recogido");
    expect(msgs[0]).toContain("14:10");
    expect(res.json.mock.calls[0][0]).toMatchObject({ sent: true, pendientes: 0, heartbeat: true });
  });

  it("en ventana con pendientes → la lista, como antes (regresion)", async () => {
    q.queryPedidosFecha.mockResolvedValue([{ cliente: "Ana", estado: "Listo para recoger", completado: false, telefono: "600000000", numPedido: 7 }]);
    const { msgs } = await runBrief("closing");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("sin recoger");
    expect(msgs[0]).not.toContain("Todo recogido");
  });

  it("fuera de la ventana → silencio: el heartbeat es UNO por dia, no 22", async () => {
    q.madridNowHHMM.mockReturnValue("11:00");
    const { res, msgs } = await runBrief("closing");
    expect(msgs).toHaveLength(0);
    expect(res.json.mock.calls[0][0].sent).toBe(false);
  });

  it("dia cerrado → silencio, mismo criterio que morning", async () => {
    q.queryHorarioHoy.mockResolvedValue({ abierto: false, cierre: "14:00", cierre2: null });
    const { msgs } = await runBrief("closing");
    expect(msgs).toHaveLength(0);
  });
});

// ─── 11 · morning: caja null ≠ caja 0 ───
describe("FIX-87 · hallazgo 11: la caja de SumUp ya no desaparece del brief sin decirlo", () => {
  it("cajaSumUp → null (sin key / SumUp caido) → linea 'no disponible'", async () => {
    cajaSumUp.mockResolvedValue(null);
    const { msgs } = await runBrief("morning");
    expect(msgs[0]).toContain("Caja SumUp");
    expect(msgs[0]).toContain("no disponible");
  });
  it("cajaSumUp → count 0 (dia cerrado) → 'sin cobros', no una averia", async () => {
    cajaSumUp.mockResolvedValue({ total: 0, count: 0, refunds: 0 });
    const { msgs } = await runBrief("morning");
    expect(msgs[0]).toContain("sin cobros");
    expect(msgs[0]).not.toContain("no disponible");
  });
  it("cajaSumUp → cobros → la linea de siempre con importe", async () => {
    cajaSumUp.mockResolvedValue({ total: 123.4, count: 9, refunds: 0 });
    const { msgs } = await runBrief("morning");
    expect(msgs[0]).toMatch(/Caja SumUp .*123\.40/);
    expect(msgs[0]).toContain("9 cobro(s)");
  });
});

// ─── 12 · cache: la revalidacion fallida deja rastro ───
describe("FIX-87 · hallazgo 12: un fallo de Notion en revalidacion SWR llega a logError (→ Sentry)", () => {
  it("sirve la entrada stale igual que antes, pero reporta el error con la key", async () => {
    const { cachedStatus, clearCached } = await import("../api/_notion.js");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const key = "fix87:" + Math.random();
    let n = 0;
    const fn = vi.fn(async () => { n++; if (n === 1) return { v: 1 }; throw new Error("Notion 502"); });
    expect(await cachedStatus(key, 60_000, fn)).toEqual({ data: { v: 1 }, status: "miss" });
    clearCached(key); // marca stale → la siguiente lectura revalida en background
    const r = await cachedStatus(key, 60_000, fn);
    expect(r).toEqual({ data: { v: 1 }, status: "stale" });
    await new Promise(r => setTimeout(r, 5));
    // logError es una llamada INTERNA de _notion.js (no pasa por el export
    // mockeado), asi que se comprueba su efecto real: el JSON estructurado.
    const linea = errSpy.mock.calls.map(c => String(c[0])).find(l => l.includes("cache.revalidate_failed"));
    expect(linea).toBeDefined();
    const json = JSON.parse(linea);
    expect(json).toMatchObject({ event: "cache.revalidate_failed", key, message: "Notion 502" });
    errSpy.mockRestore();
  });
  it("contrato: no queda ningun `.catch(() => {})` que trague la revalidacion", () => {
    const src = leer("api/_notion.js");
    expect(src).not.toMatch(/fn\(\)\.then\([^\n]*\)\.catch\(\(\) => \{\}\)/);
    expect(src).toMatch(/\.catch\(err => logError\("cache\.revalidate_failed", err, \{ key(, [^}]*)? \}\)\)/); // FIX-93 añade `ms`
  });
});

// ─── 9 · verificacion diferida: presupuesto + import estatico ───
describe("FIX-87 · hallazgo 9: la verificacion diferida ya no muere por maxDuration", () => {
  it("registros.js importa waitUntil de forma ESTATICA (mismo criterio que FIX-78 en _sentry.js)", () => {
    const src = leer("api/registros.js");
    expect(src).toMatch(/^import\s*\{\s*waitUntil\s*\}\s*from\s*["']@vercel\/functions["']/m);
    expect(src).not.toMatch(/import\(\s*["']@vercel\/functions["']\s*\)/);
    expect(src).toContain("waitUntil(deferred)");
  });
  it("vercel.json: api/registros.js tiene 120 s (55 de batch + 9,5 de verificacion no caben en 60) y va antes del wildcard", () => {
    const cfg = JSON.parse(leer("deploy/vercel.example.json"));
    expect(cfg.functions["api/registros.js"]).toEqual({ maxDuration: 120 });
    const keys = Object.keys(cfg.functions);
    expect(keys.indexOf("api/registros.js")).toBeLessThan(keys.indexOf("api/**/*.js"));
    expect(cfg.functions["api/**/*.js"]).toEqual({ maxDuration: 60 }); // el resto no se mueve
  });
});

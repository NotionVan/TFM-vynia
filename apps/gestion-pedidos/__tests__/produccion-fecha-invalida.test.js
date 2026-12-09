// FIX-100: una fecha mal formada en /api/produccion devolvía 500.
//
// Sentry VYNIA-GESTION-PEDIDOS-X: `RangeError: Invalid time value` en addDays
// (api/_dates.js, `toISOString` sobre un Date inválido), llamado desde nextDay al
// montar el filtro «Fecha entrega» de Notion. Ahora la entrada se valida antes
// y responde 400 sin tocar Notion. Se ejercita el handler REAL: solo `withAuth`
// y el cliente de Notion son de mentira.
import { describe, it, expect, vi, beforeEach } from "vitest";

const logError = vi.fn();
const dbQuery = vi.fn();

vi.mock("../api/_notion.js", async (importOriginal) => {
  const orig = await importOriginal();
  return {
    ...orig,
    logError: (...a) => logError(...a),
    clearCached: () => {},
    loadCatalog: async () => [],
    notion: {
      databases: { query: (...a) => dbQuery(...a) },
      pages: { update: vi.fn(), create: vi.fn() },
    },
  };
});
vi.mock("../api/_auth.js", () => ({ withAuth: (h) => h, verifyAuth: async () => ({ ok: true }) }));

const { default: produccion } = await import("../api/produccion.js");
const { esFechaValida } = await import("../api/_dates.js");

function res() {
  const r = { statusCode: null, body: null, headers: {} };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  return r;
}
const get = (query) => ({ method: "GET", query, headers: {} });

beforeEach(() => {
  logError.mockReset();
  dbQuery.mockReset();
  dbQuery.mockResolvedValue({ results: [], has_more: false, next_cursor: null });
});

describe("FIX-100 · esFechaValida", () => {
  it("acepta fechas reales en YYYY-MM-DD", () => {
    for (const s of ["2026-10-27", "2024-02-29", "2026-12-31"]) expect(esFechaValida(s)).toBe(true);
  });
  it("rechaza lo que no es una fecha de calendario", () => {
    for (const s of ["undefined", "", "2026-13-01", "2026-02-31", "2025-02-29", "2026-10-27T10:00", "27/10/2026", null, undefined, 20261027]) {
      expect(esFechaValida(s)).toBe(false);
    }
  });
});

describe("FIX-100 · GET /api/produccion con fecha inválida", () => {
  for (const fecha of ["undefined", "2026-13-01", "2026-02-31", "hoy"]) {
    it(`?fecha=${fecha} → 400 sin llamar a Notion ni a logError`, async () => {
      const r = res();
      await produccion(get({ fecha }), r);
      expect(r.statusCode).toBe(400);
      expect(dbQuery).not.toHaveBeenCalled();
      expect(logError).not.toHaveBeenCalled();
    });
  }

  it("?rango con fecha inválida → 400 (antes, addDays en handleRango)", async () => {
    const r = res();
    await produccion(get({ fecha: "undefined", rango: "3" }), r);
    expect(r.statusCode).toBe(400);
    expect(dbQuery).not.toHaveBeenCalled();
  });

  it("una fecha válida sigue llegando a Notion con el filtro del día", async () => {
    const r = res();
    await produccion(get({ fecha: "2026-10-27" }), r);
    expect(r.statusCode).toBe(200);
    const filtro = JSON.stringify(dbQuery.mock.calls[0][0].filter);
    expect(filtro).toContain('"on_or_after":"2026-10-27"');
    expect(filtro).toContain('"before":"2026-10-28"');
  });
});

describe("FIX-100 · POST surplus con fecha inválida", () => {
  it("→ 400 sin leer la planificación", async () => {
    const r = res();
    await produccion({ method: "POST", query: {}, body: { surplus: true, fecha: "2026-02-31", plan: {} } }, r);
    expect(r.statusCode).toBe(400);
    expect(dbQuery).not.toHaveBeenCalled();
  });
});

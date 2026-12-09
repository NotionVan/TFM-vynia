/**
 * VYNIA-GESTION-PEDIDOS-H (Sentry, /ceo): "APIResponseError: The filter
 * value does not match filter rollup" en `_ventasProductosRangoImpl`
 * (api/_queries.js), disparado desde `ceoBrief()` (cron mensual /ceo).
 *
 * Causa raíz (verificada contra el schema real de la BD Registros vía
 * Notion MCP): la propiedad "Fecha Entrega " es un rollup de la relación
 * "Pedidos" SIN aggregation explícita (function "show_original"), lo que
 * Notion trata como un rollup de tipo ARRAY a efectos de filtro — exige el
 * envoltorio `any`/`every`/`none`. El código filtraba con `rollup: { date:
 * {...} } }` directamente (forma válida solo para rollups con aggregation
 * de un único valor, p. ej. "sum"/"latest_date"), lo que Notion rechaza con
 * exactamente el mensaje de la issue.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const _query = vi.fn();
vi.mock("../api/_notion.js", async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    notion: { databases: { query: (...a) => _query(...a) } },
    // Sin catalogo real: evita que loadCatalog() dispare su propia llamada a
    // Notion (con auth real) — no afecta la aserción, que solo mira el filtro
    // con el que se consulta DB_REGISTROS.
    loadCatalog: async () => [],
  };
});

const { ventasProductosRango } = await import("../api/_queries.js");
const { DB_REGISTROS, PROP_FECHA_ENTREGA_ROLLUP } = await import("../api/_notion.js");

beforeEach(() => {
  vi.clearAllMocks();
  _query.mockImplementation(async () => ({ results: [], has_more: false }));
});

describe("ventasProductosRango — forma del filtro de rollup (VYNIA-GESTION-PEDIDOS-H)", () => {
  it("filtra la BD Registros con el rollup envuelto en `any` (no `rollup.date` directo)", async () => {
    await ventasProductosRango("2026-09-01", "2026-09-30");

    const registrosCalls = _query.mock.calls
      .map(([args]) => args)
      .filter(args => args.database_id === DB_REGISTROS);
    expect(registrosCalls.length).toBeGreaterThan(0);

    for (const args of registrosCalls) {
      for (const cond of args.filter.and) {
        expect(cond.property).toBe(PROP_FECHA_ENTREGA_ROLLUP);
        // La forma que Notion rechaza con "The filter value does not match
        // filter rollup": `rollup: { date: {...} }` sin envoltorio `any`.
        expect(cond.rollup.date).toBeUndefined();
        expect(cond.rollup.any).toBeDefined();
        expect(cond.rollup.any.date).toBeTypeOf("object");
      }
    }
  });

  it("el filtro `any.date` conserva los límites on_or_after/before del rango (+1 día en el `before`)", async () => {
    await ventasProductosRango("2026-09-05", "2026-09-05");

    const [args] = _query.mock.calls
      .map(([a]) => a)
      .filter(a => a.database_id === DB_REGISTROS);
    const [desdeCond, hastaCond] = args.filter.and;
    expect(desdeCond.rollup.any.date).toEqual({ on_or_after: "2026-09-05" });
    expect(hastaCond.rollup.any.date).toEqual({ before: "2026-09-06" });
  });
});

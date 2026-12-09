/**
 * FEAT-95 (Elena vía /fallo, VYNIA-GESTION-PEDIDOS-K, 2-sep-2026): "quisiera
 * que pudieras hacer el resumen diario pero diciendo la producción en por la
 * mañana y por la tarde". FEAT-92 (12-ago-2026) ya había separado el resumen
 * de PEDIDOS del día en mañana/tarde ("Recogidas") pero la sección "A
 * producir" (cantidades por producto) seguía agregando el día entero sin
 * repartir. Este cambio reutiliza el mismo criterio de corte/franja para
 * repartir también la producción.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { clasificaPedidosMananaTarde, CORTE_MANANA_TARDE_HHMM } from "../api/_briefs.js";

const here = dirname(fileURLToPath(import.meta.url));
const briefCronSrc = readFileSync(join(here, "..", "api", "cron", "telegram-brief.js"), "utf8");

const _query = vi.fn();
const catalog = [
  { id: "prod-brownie", nombre: "Brownie", precio: 3 },
  { id: "prod-chapata", nombre: "Chapata", precio: 1.5 },
];

vi.mock("../api/_notion.js", async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    notion: { ...real.notion, databases: { query: (...a) => _query(...a) } },
    loadCatalog: () => Promise.resolve(catalog),
  };
});

const { produccionPorBuckets } = await import("../api/_queries.js");

function registro(pedidoIds, productoId, unidades) {
  return {
    properties: {
      "AUX Producto Texto": { type: "formula", formula: { type: "string", string: "" } },
      "Nombre": { type: "title", title: [{ plain_text: " " }] },
      "Productos": { type: "relation", relation: [{ id: productoId }] },
      "Pedidos": { type: "relation", relation: pedidoIds.map(id => ({ id })) },
      "Unidades ": { type: "number", number: unidades },
    },
  };
}

beforeEach(() => vi.clearAllMocks());

describe("clasificaPedidosMananaTarde — comportamiento puro (mismo criterio que Recogidas)", () => {
  it("clasifica por hora exacta", () => {
    const pedidos = [{ id: "1", hora: "09:00" }, { id: "2", hora: "16:00" }];
    const { manana, tarde, sinClasificar } = clasificaPedidosMananaTarde(pedidos);
    expect(manana.map(p => p.id)).toEqual(["1"]);
    expect(tarde.map(p => p.id)).toEqual(["2"]);
    expect(sinClasificar).toEqual([]);
  });

  it("sin hora pero con franja en la nota entra por la franja (mediodía va con mañana)", () => {
    const pedidos = [
      { id: "1", hora: null, notas: "Por la tarde" },
      { id: "2", hora: null, notas: "A mediodía" },
      { id: "3", hora: null, notas: "Sin nueces" },
    ];
    const { manana, tarde, sinClasificar } = clasificaPedidosMananaTarde(pedidos);
    expect(tarde.map(p => p.id)).toEqual(["1"]);
    expect(manana.map(p => p.id)).toEqual(["2"]);
    expect(sinClasificar.map(p => p.id)).toEqual(["3"]);
  });

  it("sin hora ni franja detectable → sinClasificar, nunca se asigna a ciegas", () => {
    const pedidos = [{ id: "1", hora: null, notas: null }];
    const { manana, tarde, sinClasificar } = clasificaPedidosMananaTarde(pedidos);
    expect(manana).toEqual([]);
    expect(tarde).toEqual([]);
    expect(sinClasificar.map(p => p.id)).toEqual(["1"]);
  });
});

describe("produccionPorBuckets — reparto real de cantidades por producto (sin mocks de agregación)", () => {
  it("agrega unidades por producto dentro de cada bucket, un solo query de registros", async () => {
    _query.mockResolvedValue({
      results: [
        registro(["pM1"], "prod-brownie", 3),
        registro(["pM2"], "prod-brownie", 2),
        registro(["pT1"], "prod-chapata", 10),
        registro(["pT1"], "prod-brownie", 1),
      ],
      has_more: false,
    });
    const pedidos = [{ id: "pM1" }, { id: "pM2" }, { id: "pT1" }];
    const out = await produccionPorBuckets(pedidos, {
      manana: [{ id: "pM1" }, { id: "pM2" }],
      tarde: [{ id: "pT1" }],
    });
    expect(_query).toHaveBeenCalledTimes(1); // un único pase, no uno por bucket
    expect(out.manana).toEqual([{ nombre: "Brownie", uds: 5 }]);
    expect(out.tarde.sort((a, b) => b.uds - a.uds)).toEqual([
      { nombre: "Chapata", uds: 10 },
      { nombre: "Brownie", uds: 1 },
    ]);
  });

  it("un registro de un pedido NO incluido en ningún bucket no aparece en ninguno (no se filtra a ciegas)", async () => {
    _query.mockResolvedValue({
      results: [registro(["pX"], "prod-brownie", 7)],
      has_more: false,
    });
    const pedidos = [{ id: "pX" }, { id: "pM1" }];
    const out = await produccionPorBuckets(pedidos, { manana: [{ id: "pM1" }] });
    expect(out.manana).toEqual([]);
  });

  it("defensivo: sin pedidos, no consulta Notion y devuelve buckets vacíos", async () => {
    const out = await produccionPorBuckets([], { manana: [], tarde: [] });
    expect(_query).not.toHaveBeenCalled();
    expect(out).toEqual({ manana: [], tarde: [] });
  });
});

describe("telegram-brief morningBrief — 'A producir' repartido en 🌅 Mañana / 🌇 Tarde (contrato)", () => {
  it("usa clasificaPedidosMananaTarde + produccionPorBuckets (una sola consulta, criterio compartido con Recogidas)", () => {
    expect(briefCronSrc).toMatch(/import \{[^}]*clasificaPedidosMananaTarde[^}]*\} from "\.\.\/_briefs\.js"/);
    expect(briefCronSrc).toMatch(/clasificaPedidosMananaTarde\(activos\)/);
    expect(briefCronSrc).toMatch(/produccionPorBuckets\(activos,/);
  });

  it("la sección 'A producir' lleva las mismas cabeceras 🌅/🌇 y el aviso de criterio provisional que Recogidas", () => {
    expect(briefCronSrc).toMatch(/<b>A producir:<\/b> <i>\(🌅 mañana \/ 🌇 tarde/);
    expect(briefCronSrc).toMatch(/criterio provisional a validar/);
  });

  it("los pedidos sin hora ni franja no se pierden: van a un bloque 'Sin franja asignada' visible", () => {
    expect(briefCronSrc).toMatch(/Sin franja asignada/);
    expect(briefCronSrc).toMatch(/prodSinClasificar/);
  });

  it("comparte el mismo corte que Recogidas (constante única CORTE_MANANA_TARDE_HHMM)", () => {
    expect(CORTE_MANANA_TARDE_HHMM).toBe("14:00");
  });
});

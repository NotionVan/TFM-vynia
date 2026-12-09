// FIX-69 — espejo de FIX-68 para IMPORTES (incidente brief 7-ago-2026):
// las fórmulas de Notion dejaron de llegar por API → la fórmula "Importe " de
// Registros y su rollup "AUX Importe" en Pedidos llegan a 0/null, y los 5
// pedidos del día salieron a 0€ en el brief. Cascada: valor de fórmula/rollup
// si viene >0 → Σ(Unidades × Precio de catálogo).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { makeImporteResolver, PROP_UNIDADES, PROP_IMPORTE_REGISTRO, PROP_IMPORTE_ROLLUP } from "../api/_notion.js";

const CATALOG = [
  { id: "prod-brownie", nombre: "Brownie", precio: 5.5 },
  { id: "prod-chapata", nombre: "Chapata", precio: 2.9 },
];

const reg = ({ formula, unidades, productoId }) => ({
  properties: {
    [PROP_IMPORTE_REGISTRO]: { formula: { number: formula ?? null } },
    [PROP_UNIDADES]: { number: unidades ?? null },
    "AUX Producto Texto": { formula: { string: "" } },   // fórmula muerta (INC-008)
    "Nombre": { type: "title", title: [{ plain_text: " " }] }, // title inservible
    "Productos": { relation: productoId ? [{ id: productoId }] : [] },
  },
});

const pedidoPage = (rollup) => ({
  properties: { [PROP_IMPORTE_ROLLUP]: { rollup: { number: rollup } } },
});

describe("makeImporteResolver — cascada de importe de registro", () => {
  const { importeRegistro } = makeImporteResolver(CATALOG);

  it("usa la fórmula si viene con valor > 0", () => {
    expect(importeRegistro(reg({ formula: 11, unidades: 2, productoId: "prod-brownie" }))).toBe(11);
  });

  it("fórmula muerta (null) → Unidades × Precio de catálogo vía relation", () => {
    expect(importeRegistro(reg({ formula: null, unidades: 2, productoId: "prod-brownie" }))).toBe(11);
  });

  it("fórmula muerta (0) también dispara el fallback — el bug real: `?? / || 0` no cubría el 0", () => {
    expect(importeRegistro(reg({ formula: 0, unidades: 10, productoId: "prod-chapata" }))).toBeCloseTo(29);
  });

  it("sin unidades o sin producto resoluble devuelve 0 (el caller filtra)", () => {
    expect(importeRegistro(reg({ formula: null, unidades: 0, productoId: "prod-brownie" }))).toBe(0);
    expect(importeRegistro(reg({ formula: null, unidades: 3, productoId: "prod-desconocido" }))).toBe(0);
  });
});

describe("makeImporteResolver — cascada de importe de pedido", () => {
  const { importePedido } = makeImporteResolver(CATALOG);

  it("usa el rollup AUX Importe si viene > 0", () => {
    expect(importePedido(pedidoPage(30), [])).toBe(30);
  });

  it("rollup muerto (0/null) → Σ importes de los registros, redondeado a céntimos", () => {
    const registros = [
      reg({ formula: 0, unidades: 2, productoId: "prod-brownie" }),   // 11.00
      reg({ formula: null, unidades: 1, productoId: "prod-chapata" }), // 2.90
    ];
    expect(importePedido(pedidoPage(0), registros)).toBeCloseTo(13.9);
    expect(importePedido(pedidoPage(null), registros)).toBeCloseTo(13.9);
  });

  it("valida los importes reales del 7-ago (#2582: 1x Brownie a 5,50)", () => {
    const registros = [reg({ formula: 0, unidades: 1, productoId: "prod-brownie" })];
    expect(importePedido(pedidoPage(0), registros)).toBe(5.5);
  });
});

// ─── Contrato source-level: ningún lector vuelve a fiarse del rollup/fórmula a pelo ───
describe("contrato: lectores de importe pasan por el resolver / repararImportes", () => {
  const src = f => readFileSync(`api/${f}`, "utf8");

  it("_queries.js no lee la fórmula 'Importe ' directamente y repara los rollups", () => {
    const q = src("_queries.js");
    expect(q).not.toMatch(/PROP_IMPORTE_REGISTRO\]?\?\.\s*formula/);
    expect(q).toContain("makeImporteResolver");
    expect(q).toContain("repararImportes");
    // cada lectura del rollup debe ir seguida de reparación: mismo número de
    // lecturas del rollup que funciones que llaman a repararImportes no es
    // trivial de contar — como mínimo, nadie usa el literal "AUX Importe"
    expect(q).not.toContain('properties["AUX Importe"]');
  });

  it("pedidos.js solo acepta el rollup si es > 0 y calcula el resto con el resolver", () => {
    const p = src("pedidos.js");
    expect(p).toContain("makeImporteResolver");
    expect(p).toMatch(/_importeRollup > 0/);
    expect(p).not.toContain('["AUX Importe"]');
  });

  it("las funciones de _queries que devuelven importes llaman a repararImportes", () => {
    const q = src("_queries.js");
    // queryPedidosFecha, queryPedidosCliente, queryPedidosRango,
    // clientesActividad (dormidos) e histórico (CEO): 5 call sites + la definición
    const calls = q.match(/repararImportes\(/g) || [];
    expect(calls.length).toBeGreaterThanOrEqual(6);
  });
});

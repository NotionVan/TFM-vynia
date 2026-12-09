import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { makeProductNameResolver } from "../api/_notion.js";

// ─── FIX-68: nombre de producto sin depender de la fórmula de Notion ───
// Desde ago-2026 "AUX Producto Texto" llega vacía por API y los títulos de los
// registros son " " (histórico), así que las tarjetas mostraban "1x " sin
// producto y el detalle filtraba todas las líneas. La cascada del resolver:
// fórmula → título → relation Productos cruzada con el catálogo.

const catalog = [
  { id: "prod-hogaza", nombre: "Hogaza Pan de miel y semillas", precio: 5.5 },
  { id: "prod-cookie", nombre: "Cookie pistacho", precio: 1.7 },
];

function reg({ aux, title, rel } = {}) {
  return {
    properties: {
      "AUX Producto Texto": { type: "formula", formula: { type: "string", string: aux ?? "" } },
      "Nombre": { type: "title", title: [{ plain_text: title ?? " " }] },
      "Productos": { type: "relation", relation: (rel || []).map(id => ({ id })) },
    },
  };
}

describe("makeProductNameResolver (FIX-68)", () => {
  const resolve = makeProductNameResolver(catalog);

  it("la fórmula manda cuando viene poblada", () => {
    expect(resolve(reg({ aux: "Brownie", rel: ["prod-hogaza"] }))).toBe("Brownie");
  });

  it("cae al título cuando la fórmula viene vacía", () => {
    expect(resolve(reg({ title: "Tarta de queso" }))).toBe("Tarta de queso");
  });

  it("caso real ago-2026: fórmula vacía + título ' ' → resuelve por la relation y el catálogo", () => {
    expect(resolve(reg({ rel: ["prod-hogaza"] }))).toBe("Hogaza Pan de miel y semillas");
  });

  it("relation con producto fuera del catálogo → sigue al siguiente id relacionado", () => {
    expect(resolve(reg({ rel: ["prod-desconocido", "prod-cookie"] }))).toBe("Cookie pistacho");
  });

  it("sin ninguna fuente devuelve cadena vacía (el caller filtra la línea)", () => {
    expect(resolve(reg())).toBe("");
    expect(resolve(reg({ rel: ["prod-desconocido"] }))).toBe("");
  });

  it("contrato: ningún endpoint lee ya 'AUX Producto Texto' fuera del resolver", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    for (const f of ["pedidos.js", "registros.js", "produccion.js", "tracking.js", "_queries.js"]) {
      const src = readFileSync(join(here, "..", "api", f), "utf8");
      expect(src.includes("AUX Producto Texto"), `${f} lee la fórmula directamente`).toBe(false);
      expect(src.includes("makeProductNameResolver"), `${f} no usa el resolver`).toBe(true);
    }
  });
});

import { describe, it, expect } from "vitest";
import { sumImportes } from "../src/utils/stats.js";

describe("sumImportes", () => {
  it("suma importes positivos", () => {
    expect(sumImportes([{ importe: 10 }, { importe: 5.5 }, { importe: 2.5 }])).toBe(18);
  });

  it("devuelve 0 con lista vacía", () => {
    expect(sumImportes([])).toBe(0);
  });

  it("ignora importes no numéricos, cero, negativos y nulos", () => {
    expect(sumImportes([
      { importe: 10 },
      { importe: 0 },
      { importe: -5 },
      { importe: "8" },
      { importe: null },
      { importe: undefined },
      { importe: NaN },
      {},
    ])).toBe(10);
  });

  it("es defensivo ante entradas no-array", () => {
    expect(sumImportes(null)).toBe(0);
    expect(sumImportes(undefined)).toBe(0);
    expect(sumImportes("foo")).toBe(0);
  });

  it("es defensivo ante elementos null/undefined en la lista", () => {
    expect(sumImportes([null, { importe: 7 }, undefined])).toBe(7);
  });

  it("suma decimales con precisión razonable", () => {
    const total = sumImportes([{ importe: 10.4 }, { importe: 5.5 }, { importe: 8.5 }]);
    expect(total).toBeCloseTo(24.4, 5);
  });
});

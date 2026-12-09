import { describe, it, expect } from "vitest";
import { normalizeTel } from "../api/_notion.js";

// FIX-59: el teléfono es el IDENTIFICADOR del cliente, sin prefijo de país.
describe("normalizeTel — teléfono = id del cliente (sin prefijo de país)", () => {
  it("quita el prefijo 34 (11 dígitos → 9 nacionales)", () => {
    expect(normalizeTel("34600000002")).toBe("600000002");
  });

  it("quita separadores, +34 y espacios", () => {
    expect(normalizeTel("+34 600 00 00 02")).toBe("600000002");
    expect(normalizeTel("600 00 00 02")).toBe("600000002");
    expect(normalizeTel("(+34) 600-00-00-02")).toBe("600000002");
  });

  it("0034 (13 dígitos) también → 9 nacionales", () => {
    expect(normalizeTel("0034600000002")).toBe("600000002");
  });

  it("un número ya nacional (9 dígitos) se mantiene igual", () => {
    expect(normalizeTel("600000002")).toBe("600000002");
  });

  it("con y sin prefijo son EL MISMO id (fin de duplicados)", () => {
    expect(normalizeTel("34600000002")).toBe(normalizeTel("600000002"));
    expect(normalizeTel("+34600000002")).toBe(normalizeTel("600 000 002"));
    expect(normalizeTel("0034600000002")).toBe(normalizeTel("600000002"));
  });

  it("null / undefined / vacío → cadena vacía (no rompe)", () => {
    expect(normalizeTel(null)).toBe("");
    expect(normalizeTel(undefined)).toBe("");
    expect(normalizeTel("")).toBe("");
  });

  it("números cortos (<10 dígitos) se dejan tal cual", () => {
    expect(normalizeTel("12345")).toBe("12345");
    expect(normalizeTel("612345678")).toBe("612345678"); // 9 dígitos
  });
});

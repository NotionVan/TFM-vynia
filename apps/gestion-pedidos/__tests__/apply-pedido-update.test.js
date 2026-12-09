import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { applyPedidoUpdate } from "../src/utils/applyPedidoUpdate.js";

describe("applyPedidoUpdate — pure dual-slice patcher (P1-01, P1-02)", () => {
  const sample = () => ({
    pedidos: [
      { id: "a", estado: "Sin empezar", fecha: "2026-04-25" },
      { id: "b", estado: "En preparación", fecha: "2026-04-25" },
      { id: "c", estado: "Recogido", fecha: "2026-04-26" },
    ],
    selectedPedido: { id: "b", estado: "En preparación", fecha: "2026-04-25" },
  });

  it("updates the matching pedido in the list, leaves others untouched", () => {
    const s = sample();
    const out = applyPedidoUpdate(s.pedidos, s.selectedPedido, "b", { estado: "Listo para recoger" });
    expect(out.pedidos[0].estado).toBe("Sin empezar");
    expect(out.pedidos[1].estado).toBe("Listo para recoger");
    expect(out.pedidos[2].estado).toBe("Recogido");
  });

  it("updates selectedPedido when its id matches", () => {
    const s = sample();
    const out = applyPedidoUpdate(s.pedidos, s.selectedPedido, "b", { estado: "Listo para recoger" });
    expect(out.selectedPedido.estado).toBe("Listo para recoger");
    expect(out.selectedPedido.id).toBe("b");
  });

  it("leaves selectedPedido untouched when id does NOT match", () => {
    const s = sample();
    const out = applyPedidoUpdate(s.pedidos, s.selectedPedido, "a", { estado: "Recogido" });
    expect(out.selectedPedido.estado).toBe("En preparación"); // unchanged
    expect(out.selectedPedido).toBe(s.selectedPedido); // same reference
  });

  it("handles null selectedPedido without throwing", () => {
    const s = sample();
    const out = applyPedidoUpdate(s.pedidos, null, "a", { estado: "Recogido" });
    expect(out.selectedPedido).toBeNull();
    expect(out.pedidos[0].estado).toBe("Recogido");
  });

  it("supports multi-field patches", () => {
    const s = sample();
    const out = applyPedidoUpdate(s.pedidos, s.selectedPedido, "b", { fecha: "2026-05-01", hora: "" });
    expect(out.pedidos[1].fecha).toBe("2026-05-01");
    expect(out.pedidos[1].hora).toBe("");
    expect(out.selectedPedido.fecha).toBe("2026-05-01");
    expect(out.selectedPedido.hora).toBe("");
  });

  it("preserves non-patched fields", () => {
    const s = sample();
    const out = applyPedidoUpdate(s.pedidos, s.selectedPedido, "b", { estado: "Recogido" });
    expect(out.pedidos[1].fecha).toBe("2026-04-25"); // unchanged
    expect(out.selectedPedido.fecha).toBe("2026-04-25"); // unchanged
  });

  it("does NOT mutate the input arrays/objects", () => {
    const s = sample();
    const pedidosBefore = JSON.stringify(s.pedidos);
    const selectedBefore = JSON.stringify(s.selectedPedido);
    applyPedidoUpdate(s.pedidos, s.selectedPedido, "b", { estado: "Listo para recoger" });
    expect(JSON.stringify(s.pedidos)).toBe(pedidosBefore);
    expect(JSON.stringify(s.selectedPedido)).toBe(selectedBefore);
  });

  it("no-op when id is missing", () => {
    const s = sample();
    const out = applyPedidoUpdate(s.pedidos, s.selectedPedido, null, { estado: "X" });
    expect(out.pedidos).toBe(s.pedidos);
    expect(out.selectedPedido).toBe(s.selectedPedido);
  });

  it("no-op when fields are missing", () => {
    const s = sample();
    const out = applyPedidoUpdate(s.pedidos, s.selectedPedido, "b", null);
    expect(out.pedidos).toBe(s.pedidos);
    expect(out.selectedPedido).toBe(s.selectedPedido);
  });

  it("safe with non-array pedidos input (defensive)", () => {
    const out = applyPedidoUpdate(undefined, null, "a", { estado: "X" });
    expect(out.pedidos).toEqual([]);
    expect(out.selectedPedido).toBeNull();
  });

  it("REGRESSION (P1-01 rollback semantics): apply optimistic, then apply old values, both slices revert", () => {
    // Simulates the rollback after a failed Notion call.
    const initial = sample();

    // Optimistic update to "Listo para recoger"
    const optimistic = applyPedidoUpdate(
      initial.pedidos,
      initial.selectedPedido,
      "b",
      { estado: "Listo para recoger" },
    );
    expect(optimistic.pedidos[1].estado).toBe("Listo para recoger");
    expect(optimistic.selectedPedido.estado).toBe("Listo para recoger");

    // Rollback: re-apply the previous estado
    const rolledBack = applyPedidoUpdate(
      optimistic.pedidos,
      optimistic.selectedPedido,
      "b",
      { estado: "En preparación" },
    );
    // BOTH slices reverted
    expect(rolledBack.pedidos[1].estado).toBe("En preparación");
    expect(rolledBack.selectedPedido.estado).toBe("En preparación");
    // Other pedidos untouched throughout
    expect(rolledBack.pedidos[0].estado).toBe("Sin empezar");
    expect(rolledBack.pedidos[2].estado).toBe("Recogido");
  });

  it("REGRESSION (P1-02 fecha sync): selectedPedido fecha tracks pedidos[] fecha after update", () => {
    const initial = sample();
    const out = applyPedidoUpdate(
      initial.pedidos,
      initial.selectedPedido,
      "b",
      { fecha: "2026-05-15", hora: "" },
    );
    // Fix prevents the pre-2.18.4 bug where modal kept showing stale fecha.
    expect(out.selectedPedido.fecha).toBe("2026-05-15");
    expect(out.pedidos[1].fecha).toBe("2026-05-15");
  });
});

describe("usePedidos.js wiring (source-level assertions, P1-01/P1-02)", () => {
  const src = fs.readFileSync("src/hooks/usePedidos.js", "utf8");

  it("imports the new dual-slice setter primitive (setPedidoFields)", () => {
    expect(src).toMatch(/const setPedidoFields\s*=\s*useCallback/);
  });

  it("cambiarEstado uses setPedidoFields for both optimistic AND rollback (no orphan setPedidos)", () => {
    // Extract the cambiarEstado function block
    const start = src.indexOf("const cambiarEstado = async");
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("// ─── BULK ESTADO CHANGE ───", start);
    const fn = src.slice(start, end);
    // Optimistic and rollback both go through setPedidoFields
    const setPedidoFieldsCalls = (fn.match(/setPedidoFields\(/g) || []).length;
    expect(setPedidoFieldsCalls).toBeGreaterThanOrEqual(2); // at least optimistic + rollback (in live path)
    // The OLD pattern of `setPedidos(ps => ps.map(p => p.id === pedido.id ? { ...p, estado:` should be gone
    expect(fn).not.toMatch(/setPedidos\(ps => ps\.map\(p => p\.id === pedido\.id \? \{ \.\.\.p, estado:/);
  });

  it("cambiarFechaPedido uses setPedidoFields for both optimistic AND rollback", () => {
    const start = src.indexOf("const cambiarFechaPedido = async");
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("// ─── MODIFY NOTAS ───", start);
    const fn = src.slice(start, end);
    const setPedidoFieldsCalls = (fn.match(/setPedidoFields\(/g) || []).length;
    expect(setPedidoFieldsCalls).toBeGreaterThanOrEqual(2);
    // Old pattern gone
    expect(fn).not.toMatch(/setPedidos\(ps => ps\.map\(p => p\.id === pedido\.id \? \{ \.\.\.p, fecha:/);
  });

  it("confirmarCambioEstado no longer manually duplicates setSelectedPedido (handled by cambiarEstado)", () => {
    const start = src.indexOf("const confirmarCambioEstado");
    const end = src.indexOf("const cambiarEstado = async", start);
    const fn = src.slice(start, end);
    // The pre-2.18.4 redundant block should be removed
    expect(fn).not.toMatch(/setSelectedPedido\(prev => prev \? \{ \.\.\.prev, estado: nuevoEstado/);
  });
});

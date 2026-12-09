import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Tests de COMPORTAMIENTO del agente analista (Fase 4) ───
// Antes runAnalystTool vivía dentro del monolito telegram-webhook.js y solo se
// podía testear con regex sobre el fuente. Extraído a _bot-analyst.js, ahora se
// ejecuta de verdad con las queries mockeadas.

const q = {
  searchClientesByName: vi.fn(),
  queryPedidosCliente: vi.fn(),
  queryPedidosRango: vi.fn(),
  ventasProductosRango: vi.fn(),
  findPedidoByNum: vi.fn(),
  queryRegistrosDePedido: vi.fn(),
  madridToday: () => "2026-07-06",
};
vi.mock("../api/_queries.js", () => q);

const { runAnalystTool, ANALYST_TOOLS } = await import("../api/_bot-analyst.js");

beforeEach(() => vi.clearAllMocks());

describe("runAnalystTool — ejecución real con queries mockeadas", () => {
  it("buscar_cliente capea la query a 80 chars y delega", async () => {
    q.searchClientesByName.mockResolvedValueOnce([{ id: "c1", nombre: "Rosa" }]);
    const out = await runAnalystTool("buscar_cliente", { q: "R".repeat(200) });
    expect(out).toEqual([{ id: "c1", nombre: "Rosa" }]);
    expect(q.searchClientesByName.mock.calls[0][0].length).toBe(80);
  });

  it("CAP DE RANGO (PERF-15): >120 días → error recuperable, NO llama a la query", async () => {
    const out = await runAnalystTool("resumen_pedidos_rango", { desde: "2025-01-01", hasta: "2025-12-31" });
    expect(out.error).toMatch(/Rango demasiado amplio/);
    expect(q.queryPedidosRango).not.toHaveBeenCalled();
  });

  it("cap de rango: rango invertido (hasta < desde) también rechazado", async () => {
    const out = await runAnalystTool("ventas_productos_rango", { desde: "2026-07-01", hasta: "2026-06-01" });
    expect(out.error).toMatch(/Rango demasiado amplio o inválido/);
    expect(q.ventasProductosRango).not.toHaveBeenCalled();
  });

  it("rango VÁLIDO (un mes) → ejecuta la query y capea productos a 40", async () => {
    q.ventasProductosRango.mockResolvedValueOnce({
      productos: Array.from({ length: 60 }, (_, i) => ({ nombre: `P${i}`, unidades: i })),
      totalUnidades: 100,
    });
    const out = await runAnalystTool("ventas_productos_rango", { desde: "2026-06-01", hasta: "2026-06-30" });
    expect(q.ventasProductosRango).toHaveBeenCalledWith("2026-06-01", "2026-06-30");
    expect(out.productos.length).toBe(40); // cap defensivo del payload al modelo
  });

  it("detalle_pedido: pedido no encontrado → error suave (no throw)", async () => {
    q.findPedidoByNum.mockResolvedValueOnce(null);
    const out = await runAnalystTool("detalle_pedido", { numPedido: 9999 });
    expect(out).toEqual({ error: "Pedido no encontrado" });
  });

  it("detalle_pedido: elimina el id interno de Notion de la respuesta", async () => {
    q.findPedidoByNum.mockResolvedValueOnce({ id: "notion-id-secreto", numPedido: 42, cliente: "Ana" });
    q.queryRegistrosDePedido.mockResolvedValueOnce([{ nombre: "Brownie", unidades: 2 }]);
    const out = await runAnalystTool("detalle_pedido", { numPedido: 42 });
    expect(out.id).toBeUndefined();
    expect(out.productos).toEqual([{ nombre: "Brownie", unidades: 2 }]);
  });

  it("herramienta desconocida → error suave", async () => {
    const out = await runAnalystTool("borrar_todo", {});
    expect(out.error).toMatch(/desconocida/);
  });
});

describe("ANALYST_TOOLS — contrato de las descriptions", () => {
  it("las tools de importes aclaran que son ENCARGOS de Notion, no la caja SumUp", () => {
    const rango = ANALYST_TOOLS.find(t => t.name === "resumen_pedidos_rango");
    const ventas = ANALYST_TOOLS.find(t => t.name === "ventas_productos_rango");
    expect(rango.description).toMatch(/ENCARGOS.*NO la caja/);
    expect(ventas.description).toMatch(/ENCARGOS.*NO la caja/);
  });
});

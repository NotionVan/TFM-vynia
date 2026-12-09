import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";

// Mock _notion.js so we control databases.query (no real Notion).
let _query = vi.fn();
vi.mock("../api/_notion.js", () => ({
  logError: (event, err, fields) => {},
  notion: { databases: { query: (...args) => _query(...args) } },
  DB_PEDIDOS: "pedidos-id",
  DB_PRODUCTOS: "productos-id",
  DB_CLIENTES: "clientes-id",
  PROP_TELEFONO_CLIENTE: "Teléfono",
}));

// Mock _auth.js so withAuth becomes a passthrough wrapper for unit tests.
vi.mock("../api/_auth.js", () => ({
  withAuth: (handler) => handler,
}));

const { default: clientesHandler } = await import("../api/clientes.js");

function mockRes() {
  const res = {
    statusCode: null,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader: vi.fn(),
  };
  return res;
}

// Build a mock pedido row referencing the given cliente IDs
function pedidoRow(clienteIds = []) {
  return {
    id: "ped-" + Math.random(),
    properties: {
      Clientes: { type: "relation", relation: clienteIds.map((id) => ({ id })) },
    },
  };
}

// Build a mock cliente row
function clienteRow(id, nombre, telefono = "") {
  return {
    id,
    created_time: "2026-04-25T00:00:00.000Z",
    properties: {
      Nombre: { type: "title", title: [{ plain_text: nombre }] },
      "Teléfono": { type: "phone_number", phone_number: telefono || null },
    },
  };
}

describe("GET /api/clientes?orphans=true — detection only (P1-04)", () => {
  beforeEach(() => { _query = vi.fn(); });

  it("returns clientes whose IDs are NOT referenced by any pedido", async () => {
    // 1st call: pedidos query, references cli-A and cli-B only
    // 2nd call: clientes query, returns cli-A, cli-B, cli-C (orphan), cli-D (orphan)
    _query = vi.fn()
      .mockResolvedValueOnce({
        results: [
          pedidoRow(["cli-A"]),
          pedidoRow(["cli-B", "cli-A"]), // duplicates fine
        ],
        has_more: false,
      })
      .mockResolvedValueOnce({
        results: [
          clienteRow("cli-A", "Ana Ruiz"),
          clienteRow("cli-B", "Bea Lopez"),
          clienteRow("cli-C", "Carlos Sin Pedido", "612000111"),
          clienteRow("cli-D", "Diana Sin Pedido"),
        ],
        has_more: false,
      });

    const req = { method: "GET", query: { orphans: "true" } };
    const res = mockRes();
    await clientesHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.count).toBe(2);
    expect(res.body.total_clientes).toBe(4);
    expect(res.body.referenced_clientes).toBe(2);
    const orphanIds = res.body.orphans.map((o) => o.id).sort();
    expect(orphanIds).toEqual(["cli-C", "cli-D"]);
    // Surface name + telefono for human review
    const carlos = res.body.orphans.find((o) => o.id === "cli-C");
    expect(carlos.nombre).toBe("Carlos Sin Pedido");
    expect(carlos.telefono).toBe("612000111");
  });

  it("returns count=0 when every cliente is referenced", async () => {
    _query = vi.fn()
      .mockResolvedValueOnce({
        results: [pedidoRow(["cli-A"]), pedidoRow(["cli-B"])],
        has_more: false,
      })
      .mockResolvedValueOnce({
        results: [clienteRow("cli-A", "Ana"), clienteRow("cli-B", "Bea")],
        has_more: false,
      });

    const req = { method: "GET", query: { orphans: "true" } };
    const res = mockRes();
    await clientesHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.count).toBe(0);
    expect(res.body.orphans).toEqual([]);
  });

  it("paginates pedidos AND clientes (handles has_more)", async () => {
    _query = vi.fn()
      // pedidos page 1
      .mockResolvedValueOnce({ results: [pedidoRow(["cli-A"])], has_more: true, next_cursor: "ped-cur" })
      // pedidos page 2
      .mockResolvedValueOnce({ results: [pedidoRow(["cli-B"])], has_more: false })
      // clientes page 1
      .mockResolvedValueOnce({ results: [clienteRow("cli-A", "A")], has_more: true, next_cursor: "cli-cur" })
      // clientes page 2 (orphan!)
      .mockResolvedValueOnce({ results: [clienteRow("cli-Z", "Z huérfano")], has_more: false });

    const req = { method: "GET", query: { orphans: "true" } };
    const res = mockRes();
    await clientesHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(_query).toHaveBeenCalledTimes(4);
    expect(res.body.count).toBe(1);
    expect(res.body.orphans[0].id).toBe("cli-Z");
  });

  it("does NOT call any update/archive/delete on Notion (detection only)", async () => {
    _query = vi.fn()
      .mockResolvedValueOnce({ results: [], has_more: false })
      .mockResolvedValueOnce({
        results: [clienteRow("cli-orphan", "Solo")],
        has_more: false,
      });

    const req = { method: "GET", query: { orphans: "true" } };
    const res = mockRes();
    await clientesHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.count).toBe(1);
    // Only databases.query was called — no pages.update / pages.archive
    // (the mock only exposes databases.query, so any other access would throw)
  });

  it("returns 500 if Notion query fails", async () => {
    _query = vi.fn().mockRejectedValueOnce(new Error("Notion 503"));
    const req = { method: "GET", query: { orphans: "true" } };
    const res = mockRes();
    await clientesHandler(req, res);
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toMatch(/Notion 503/);
  });

  it("ignores cliente relations with falsy ids (defensive)", async () => {
    _query = vi.fn()
      .mockResolvedValueOnce({
        results: [
          { id: "ped-1", properties: { Clientes: { type: "relation", relation: [{ id: null }, { id: "cli-A" }, {}] } } },
        ],
        has_more: false,
      })
      .mockResolvedValueOnce({
        results: [clienteRow("cli-A", "Ana"), clienteRow("cli-B", "Bea")],
        has_more: false,
      });

    const req = { method: "GET", query: { orphans: "true" } };
    const res = mockRes();
    await clientesHandler(req, res);
    expect(res.body.count).toBe(1);
    expect(res.body.orphans[0].id).toBe("cli-B");
  });
});

describe("Source-level wiring (P1-04)", () => {
  it("api/clientes.js exports the orphans handler via ?orphans=true", () => {
    const src = fs.readFileSync("api/clientes.js", "utf8");
    expect(src).toMatch(/req\.query\.orphans === "true"/);
    expect(src).toMatch(/handleGetOrphans/);
  });

  it("src/api.js exposes notion.findOrphanClientes", () => {
    const src = fs.readFileSync("src/api.js", "utf8");
    expect(src).toMatch(/findOrphanClientes/);
    expect(src).toMatch(/\/clientes\?orphans=true/);
  });

  it("usePedidos.cleanupOrphanRegistros calls findOrphanClientes after registros cleanup", () => {
    const src = fs.readFileSync("src/hooks/usePedidos.js", "utf8");
    const start = src.indexOf("const cleanupOrphanRegistros");
    const end = src.indexOf("// ─── CHANGE DELIVERY DATE", start);
    const fn = src.slice(start, end);
    expect(fn).toMatch(/notion\.findOrphanClientes/);
  });

  it("usePedidos.cleanupOrphanRegistros does NOT delete clientes (detection only)", () => {
    const src = fs.readFileSync("src/hooks/usePedidos.js", "utf8");
    const start = src.indexOf("const cleanupOrphanRegistros");
    const end = src.indexOf("// ─── CHANGE DELIVERY DATE", start);
    const fn = src.slice(start, end);
    // No deleteCliente / archivar / pages.update against clientes
    expect(fn).not.toMatch(/deleteCliente/);
    expect(fn).not.toMatch(/archivarCliente/);
    // findOrphanClientes is read-only by name
  });
});

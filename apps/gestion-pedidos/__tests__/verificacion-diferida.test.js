// FEAT-89: verificación diferida de la relation Pedidos (gap INC-007, caso
// real pedido #2550 2026-07-21: el verify-and-repair inmediato dio OK y Notion
// revirtió la relation segundos después → pedido sin productos en silencio).
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "fs";
import path from "path";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  update: vi.fn(),
  notify: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../api/_notion.js", () => ({
  notion: {
    databases: { query: mocks.query },
    pages: { create: vi.fn(), update: mocks.update },
  },
  _rawClient: { pages: { create: vi.fn(), retrieve: vi.fn(), update: vi.fn() } },
  delay: vi.fn().mockResolvedValue(undefined), // sin esperas reales en tests
  loadCatalog: vi.fn().mockResolvedValue([]),
  deleteCachedPrefix: vi.fn(),
  withBudgetRetry: vi.fn(fn => fn()),
  logError: vi.fn(),
  normalizeTel: t => String(t || "").replace(/\D/g, "").slice(-9),
  PROP_UNIDADES: "Unidades ",
  PROP_TELEFONO_CLIENTE: "Teléfono",
  DB_REGISTROS: "db-registros",
  DB_CLIENTES: "db-clientes",
  DS_PEDIDOS: "ds-pedidos",
}));

vi.mock("../api/_notify.js", () => ({
  notifyTelegram: mocks.notify,
  esc: s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
}));

vi.mock("../api/_queries.js", () => ({
  resolveClienteExistente: vi.fn().mockResolvedValue(null),
}));

const { verificarRegistrosDiferido } = await import("../api/_pedidos-write.js");

const linked = ids => ({ results: ids.map(id => ({ id })) });

beforeEach(() => {
  mocks.query.mockReset();
  mocks.update.mockReset().mockResolvedValue({});
  mocks.notify.mockClear();
});

describe("verificarRegistrosDiferido (FEAT-89)", () => {
  it("todo vinculado → ok sin repair ni alerta", async () => {
    mocks.query.mockResolvedValue(linked(["r1", "r2"]));
    const res = await verificarRegistrosDiferido("ped-1", [
      { id: "r1", nombre: "Brownie" }, { id: "r2", nombre: "Chapata" },
    ]);
    expect(res).toEqual({ ok: true, missing: [], repaired: 0 });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("registro desvinculado → lo repara reescribiendo la relation y verifica", async () => {
    // 1ª query: falta r2; 2ª query (tras repair): ya está
    mocks.query
      .mockResolvedValueOnce(linked(["r1"]))
      .mockResolvedValueOnce(linked(["r1", "r2"]));
    const res = await verificarRegistrosDiferido("ped-1", [
      { id: "r1", nombre: "Brownie" }, { id: "r2", nombre: "Hogaza Pan de miel y semillas" },
    ]);
    expect(mocks.update).toHaveBeenCalledWith({
      page_id: "r2",
      properties: { Pedidos: { relation: [{ id: "ped-1" }] } },
    });
    expect(res.ok).toBe(true);
    expect(res.repaired).toBe(1);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("repair falla persistir → ok:false con nombres + alerta Telegram", async () => {
    mocks.query
      .mockResolvedValueOnce(linked([]))
      .mockResolvedValueOnce(linked([]));
    const res = await verificarRegistrosDiferido("ped-1", [
      { id: "r1", nombre: "Hogaza Pan de miel y semillas" },
    ]);
    expect(res.ok).toBe(false);
    expect(res.missing).toEqual(["Hogaza Pan de miel y semillas"]);
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    expect(mocks.notify.mock.calls[0][0]).toContain("Hogaza Pan de miel y semillas");
  });

  it("sin regs → ok inmediato sin query (no-op barato)", async () => {
    const res = await verificarRegistrosDiferido("ped-1", []);
    expect(res.ok).toBe(true);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("NUNCA lanza: si la query revienta, devuelve ok best-effort", async () => {
    mocks.query.mockRejectedValue(new Error("Notion 500"));
    const res = await verificarRegistrosDiferido("ped-1", [{ id: "r1", nombre: "Brownie" }]);
    expect(res.ok).toBe(true);
    expect(res.error).toBe("Notion 500");
  });
});

describe("cableado (contratos source-level)", () => {
  const read = f => fs.readFileSync(path.join(__dirname, "..", "api", f), "utf8");

  it("createRegistrosBatch devuelve regs [{id, nombre}]", () => {
    const src = read("_pedidos-write.js");
    expect(src).toMatch(/regs\.push\(\{ id: regId, nombre: batch\[j\]\.productoNombre \}\)/);
    expect(src).toMatch(/repairFailedNames, regs \}/);
  });

  it("webhook: verifica DESPUÉS de enviar buildCreatedMsg y avisa a Elena en su chat", () => {
    const src = read("telegram-webhook.js");
    expect(src).toContain("verificarRegistrosDiferido");
    // verificarYAvisar se llama tras tgSend(buildCreatedMsg) en ambos call sites
    expect(src.match(/verificarYAvisar\(/g).length).toBeGreaterThanOrEqual(3); // def + 2 call sites
    expect(src).toMatch(/NO se han guardado bien/);
  });

  it("registros.js: responde ANTES y verifica en background (waitUntil con fallback)", () => {
    const src = read("registros.js");
    const idxResp = src.indexOf("res.status(201).json(response)");
    const idxVerify = src.indexOf("verificarRegistrosDiferido(pedidoPageId, regs)");
    expect(idxResp).toBeGreaterThan(-1);
    expect(idxVerify).toBeGreaterThan(idxResp); // tras responder, no antes
    expect(src).toContain("@vercel/functions");
    expect(src).toContain("waitUntil(deferred)");
  });
});

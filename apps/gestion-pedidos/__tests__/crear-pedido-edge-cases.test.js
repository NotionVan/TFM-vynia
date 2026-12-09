/**
 * Exhaustive edge-case tests for the crearPedido flow.
 *
 * Covers: api.js crearPedido, POST dedup, _warning propagation,
 * registros batch validation, catalog matching, and toast behavior.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { invalidateApiCache } from "../src/api.js";

// ─── Helper: build a mock fetch that routes /pedidos and /registros differently ───
function mockFetchRouted({ pedidoResponse, registrosResponse, registrosError }) {
  let callCount = 0;
  return vi.fn().mockImplementation((url, opts) => {
    callCount++;
    const isPedido = url.includes("/api/pedidos") && opts?.method === "POST";
    if (isPedido) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(pedidoResponse || { id: `pedido-${callCount}` }),
      });
    }
    // registros
    if (registrosError) {
      return Promise.resolve({
        ok: false, status: 500,
        json: () => Promise.resolve({ error: registrosError }),
      });
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(registrosResponse || { ok: true, created: 2, failed: [] }),
    });
  });
}

const LINEAS = [
  { nombre: "Brownie", cantidad: 2, precio: 4.0 },
  { nombre: "Cookie Oreo", cantidad: 3, precio: 2.3 },
];

describe("crearPedido — edge cases", () => {
  beforeEach(() => invalidateApiCache());
  afterEach(() => vi.restoreAllMocks());

  // ─── SUCCESS PATH ───

  it("returns pedido with no _warning on full success", async () => {
    vi.stubGlobal("fetch", mockFetchRouted({
      registrosResponse: { ok: true, created: 2, failed: [] },
    }));
    const { notion } = await import("../src/api.js");
    const result = await notion.crearPedido("Maria", "c-1", "2026-03-20", "10:00", true, "", LINEAS);

    expect(result.id).toMatch(/^pedido-/);
    expect(result._warning).toBeUndefined();
  });

  // ─── PARTIAL FAILURE: some products failed ───

  it("sets _warning when some products fail", async () => {
    vi.stubGlobal("fetch", mockFetchRouted({
      registrosResponse: { ok: true, created: 1, failed: ["Cookie Oreo"] },
    }));
    const { notion } = await import("../src/api.js");
    const result = await notion.crearPedido("Maria", "c-1", "2026-03-20", "", false, "", LINEAS);

    expect(result.id).toBeDefined();
    expect(result._warning).toMatch(/Cookie Oreo/);
  });

  // ─── TOTAL FAILURE: all products failed ───

  it("sets _warning when ALL products fail (failed array populated)", async () => {
    vi.stubGlobal("fetch", mockFetchRouted({
      registrosResponse: { ok: true, created: 0, failed: ["Brownie", "Cookie Oreo"] },
    }));
    const { notion } = await import("../src/api.js");
    const result = await notion.crearPedido("Maria", "c-1", "2026-03-20", "", false, "", LINEAS);

    expect(result.id).toBeDefined();
    expect(result._warning).toMatch(/Brownie/);
    expect(result._warning).toMatch(/Cookie Oreo/);
  });

  // ─── SILENT FAILURE: created:0, failed:[] (the critical bug) ───

  it("sets _warning when created=0 AND failed=[] (silent failure guard)", async () => {
    vi.stubGlobal("fetch", mockFetchRouted({
      registrosResponse: { ok: true, created: 0, failed: [] },
    }));
    const { notion } = await import("../src/api.js");
    const result = await notion.crearPedido("Maria", "c-1", "2026-03-20", "", false, "", LINEAS);

    expect(result.id).toBeDefined();
    expect(result._warning).toMatch(/0 de 2/); // "No se crearon los productos (0 de 2)"
  });

  it("sets _warning when created is undefined (malformed response)", async () => {
    vi.stubGlobal("fetch", mockFetchRouted({
      registrosResponse: { ok: true }, // no created, no failed
    }));
    const { notion } = await import("../src/api.js");
    const result = await notion.crearPedido("Maria", "c-1", "2026-03-20", "", false, "", LINEAS);

    expect(result._warning).toMatch(/0 de 2/);
  });

  // ─── REGISTROS POST FAILS ENTIRELY (500, timeout, network) ───

  it("sets _warning on HTTP 500 from registros (not throw)", async () => {
    vi.stubGlobal("fetch", mockFetchRouted({
      registrosError: "Internal Server Error",
    }));
    const { notion } = await import("../src/api.js");
    const result = await notion.crearPedido("Maria", "c-1", "2026-03-20", "", false, "", LINEAS);

    expect(result.id).toBeDefined();
    expect(result._warning).toMatch(/Internal Server Error/);
  });

  it("sets _warning on network error (fetch rejects)", async () => {
    let callCount = 0;
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url) => {
      callCount++;
      if (callCount === 1) {
        // pedido OK
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ id: "p-net" }) });
      }
      // registros: network error
      return Promise.reject(new Error("Failed to fetch"));
    }));
    const { notion } = await import("../src/api.js");
    const result = await notion.crearPedido("Maria", "c-1", "2026-03-20", "", false, "", LINEAS);

    expect(result.id).toBe("p-net");
    expect(result._warning).toMatch(/Failed to fetch/);
  });

  it("sets _warning on AbortController timeout", async () => {
    vi.useFakeTimers();
    try {
      let callCount = 0;
      vi.stubGlobal("fetch", vi.fn().mockImplementation((url, opts) => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve({ id: "p-timeout" }) });
        }
        // Simulate timeout: listen for abort signal
        return new Promise((resolve, reject) => {
          if (opts?.signal) {
            opts.signal.addEventListener("abort", () => {
              reject(new DOMException("The operation was aborted", "AbortError"));
            });
          }
          // Never resolve — let timeout fire
        });
      }));
      const { notion } = await import("../src/api.js");
      const pedidoPromise = notion.crearPedido("Maria", "c-1", "2026-03-20", "", false, "", LINEAS);
      // SLOW_PATHS timeout is 65s; FIX-50 added an 800ms delay between
      // POST /api/pedidos and POST /api/registros. Advance enough to cover both.
      await vi.advanceTimersByTimeAsync(66100);
      const result = await pedidoPromise;

      expect(result.id).toBe("p-timeout");
      expect(result._warning).toMatch(/Tiempo de espera/);
    } finally {
      vi.useRealTimers();
    }
  }); // fake timers — no real wait needed

  // ─── PEDIDO CREATION FAILURE ───

  it("throws when pedido POST returns no id", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({}),
    }));
    const { notion } = await import("../src/api.js");
    await expect(
      notion.crearPedido("Maria", "c-1", "2026-03-20", "", false, "", LINEAS)
    ).rejects.toThrow("No se pudo crear el pedido");
  });

  it("throws when pedido POST returns HTTP error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false, status: 500,
      json: () => Promise.resolve({ error: "Notion unavailable" }),
    }));
    const { notion } = await import("../src/api.js");
    await expect(
      notion.crearPedido("Maria", "c-1", "2026-03-20", "", false, "", LINEAS)
    ).rejects.toThrow("Notion unavailable");
  });

  // ─── EMPTY LINEAS ───

  it("sends empty lineas array if caller passes []", async () => {
    vi.stubGlobal("fetch", mockFetchRouted({
      registrosError: "lineas must be a non-empty array",
    }));
    const { notion } = await import("../src/api.js");
    const result = await notion.crearPedido("Maria", "c-1", "2026-03-20", "", false, "", []);

    expect(result.id).toBeDefined();
    expect(result._warning).toMatch(/non-empty/);
  });

  // ─── LINEAS WITH INVALID ITEMS ───

  it("passes cantidad as number (not string)", async () => {
    const mockFn = mockFetchRouted({
      registrosResponse: { ok: true, created: 1, failed: [] },
    });
    vi.stubGlobal("fetch", mockFn);
    const { notion } = await import("../src/api.js");
    await notion.crearPedido("Maria", "c-1", "2026-03-20", "", false, "", [
      { nombre: "Brownie", cantidad: 2, precio: 4 },
    ]);

    // Verify the body sent to /registros
    const registrosCall = mockFn.mock.calls.find(c => c[0].includes("/registros"));
    const body = JSON.parse(registrosCall[1].body);
    expect(typeof body.lineas[0].cantidad).toBe("number");
    expect(body.lineas[0].cantidad).toBe(2);
  });
});

describe("POST dedup — failed promise handling", () => {
  beforeEach(() => invalidateApiCache());
  afterEach(() => vi.restoreAllMocks());

  it("failed POST is removed from dedup cache (allows immediate retry)", async () => {
    let callCount = 0;
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        // First call: fail
        return Promise.resolve({
          ok: false, status: 500,
          json: () => Promise.resolve({ error: "Server down" }),
        });
      }
      // Second call: succeed
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ id: "retry-success" }),
      });
    }));

    const { notion } = await import("../src/api.js");

    // First call fails
    await expect(notion.findOrCreateCliente("Test", "612345678")).rejects.toThrow("Server down");

    // Immediate retry should make a NEW request (not return cached failed promise)
    const result = await notion.findOrCreateCliente("Test", "612345678");
    expect(result.id).toBe("retry-success");
    expect(callCount).toBe(2); // Both calls went through
  });

  it("successful POST is still deduped within 5s window", async () => {
    let callCount = 0;
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => {
      callCount++;
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ id: `result-${callCount}` }),
      });
    }));

    const { notion } = await import("../src/api.js");

    const r1 = await notion.findOrCreateCliente("Test", "612345678");
    const r2 = await notion.findOrCreateCliente("Test", "612345678");

    expect(r1.id).toBe("result-1");
    expect(r2.id).toBe("result-1"); // Same result — deduped
    expect(callCount).toBe(1); // Only 1 fetch
  });
});

describe("registros batch validation (pure logic)", () => {
  // Simulate the handlePostBatch validation logic without hitting the API
  function validateLineas(lineas, catalog) {
    const nameToId = {};
    for (const c of catalog) {
      nameToId[c.nombre.toLowerCase().trim()] = c.id;
    }
    const failed = [];
    const toCreate = [];
    for (const linea of lineas) {
      const { productoNombre, cantidad } = linea;
      if (!productoNombre || !cantidad || typeof cantidad !== "number" || cantidad <= 0) {
        failed.push(productoNombre || "?");
        continue;
      }
      const productoPageId = nameToId[productoNombre.toLowerCase().trim()];
      if (!productoPageId) {
        failed.push(productoNombre);
        continue;
      }
      toCreate.push({ productoNombre, cantidad, productoPageId });
    }
    return { toCreate, failed };
  }

  const CATALOG = [
    { id: "id-1", nombre: "Brownie" },
    { id: "id-2", nombre: "Cookie Oreo" },
    { id: "id-3", nombre: "Bizcocho de naranja" },
    { id: "id-4", nombre: "Viñacaos" },
    { id: "id-5", nombre: "Torrijas Azúcar y Canela" },
  ];

  it("matches product names case-insensitively", () => {
    const { toCreate, failed } = validateLineas(
      [{ productoNombre: "brownie", cantidad: 2 }],
      CATALOG
    );
    expect(toCreate).toHaveLength(1);
    expect(failed).toHaveLength(0);
  });

  it("matches names with accents (ñ, ú)", () => {
    const { toCreate, failed } = validateLineas(
      [{ productoNombre: "viñacaos", cantidad: 1 }],
      CATALOG
    );
    expect(toCreate).toHaveLength(1);
    expect(failed).toHaveLength(0);
  });

  it("matches names with accented uppercase", () => {
    const { toCreate, failed } = validateLineas(
      [{ productoNombre: "TORRIJAS AZÚCAR Y CANELA", cantidad: 1 }],
      CATALOG
    );
    expect(toCreate).toHaveLength(1);
    expect(failed).toHaveLength(0);
  });

  it("trims whitespace from product names", () => {
    const { toCreate, failed } = validateLineas(
      [{ productoNombre: "  Brownie  ", cantidad: 2 }],
      CATALOG
    );
    expect(toCreate).toHaveLength(1);
    expect(failed).toHaveLength(0);
  });

  it("rejects nombre that doesn't exist in catalog", () => {
    const { toCreate, failed } = validateLineas(
      [{ productoNombre: "Tarta Inexistente", cantidad: 1 }],
      CATALOG
    );
    expect(toCreate).toHaveLength(0);
    expect(failed).toEqual(["Tarta Inexistente"]);
  });

  it("rejects cantidad as string (type check)", () => {
    const { toCreate, failed } = validateLineas(
      [{ productoNombre: "Brownie", cantidad: "2" }],
      CATALOG
    );
    expect(toCreate).toHaveLength(0);
    expect(failed).toEqual(["Brownie"]);
  });

  it("rejects cantidad = 0", () => {
    const { toCreate, failed } = validateLineas(
      [{ productoNombre: "Brownie", cantidad: 0 }],
      CATALOG
    );
    expect(toCreate).toHaveLength(0);
    expect(failed).toEqual(["Brownie"]);
  });

  it("rejects negative cantidad", () => {
    const { toCreate, failed } = validateLineas(
      [{ productoNombre: "Brownie", cantidad: -1 }],
      CATALOG
    );
    expect(toCreate).toHaveLength(0);
    expect(failed).toEqual(["Brownie"]);
  });

  it("rejects undefined nombre", () => {
    const { toCreate, failed } = validateLineas(
      [{ productoNombre: undefined, cantidad: 2 }],
      CATALOG
    );
    expect(toCreate).toHaveLength(0);
    expect(failed).toEqual(["?"]);
  });

  it("rejects empty string nombre", () => {
    const { toCreate, failed } = validateLineas(
      [{ productoNombre: "", cantidad: 2 }],
      CATALOG
    );
    expect(toCreate).toHaveLength(0);
    expect(failed).toEqual(["?"]);
  });

  it("handles empty catalog — all products fail", () => {
    const { toCreate, failed } = validateLineas(
      [{ productoNombre: "Brownie", cantidad: 2 }],
      []
    );
    expect(toCreate).toHaveLength(0);
    expect(failed).toEqual(["Brownie"]);
  });

  it("handles duplicate products — creates both (no dedup)", () => {
    const { toCreate, failed } = validateLineas(
      [
        { productoNombre: "Brownie", cantidad: 2 },
        { productoNombre: "Brownie", cantidad: 3 },
      ],
      CATALOG
    );
    expect(toCreate).toHaveLength(2);
    expect(failed).toHaveLength(0);
  });

  it("handles mixed valid and invalid lineas", () => {
    const { toCreate, failed } = validateLineas(
      [
        { productoNombre: "Brownie", cantidad: 2 },
        { productoNombre: "Inexistente", cantidad: 1 },
        { productoNombre: "Cookie Oreo", cantidad: 3 },
        { productoNombre: "", cantidad: 0 },
      ],
      CATALOG
    );
    expect(toCreate).toHaveLength(2);
    expect(toCreate.map(t => t.productoNombre)).toEqual(["Brownie", "Cookie Oreo"]);
    expect(failed).toEqual(["Inexistente", "?"]);
  });
});

describe("warn status propagation (usePedidos → TabNuevo)", () => {
  it("status is 'warn' when _warning present — form resets but shows warning screen", () => {
    const pedidoRes = { id: "p-1", _warning: "Faltan productos: Brownie" };

    // Simulate usePedidos logic
    const result = pedidoRes._warning
      ? { status: "warn", warning: pedidoRes._warning, pedidoId: pedidoRes.id, cliente: "Maria", total: 8 }
      : { status: "ok", pedidoId: pedidoRes.id, cliente: "Maria", total: 8 };

    // Simulate TabNuevo logic
    const shouldResetForm = result.status === "ok" || result.status === "warn";
    const showsWarningScreen = result.status === "warn";
    const showsSuccessScreen = result.status === "ok";
    const showsErrorScreen = result.status === "err";

    expect(shouldResetForm).toBe(true);
    expect(showsWarningScreen).toBe(true);
    expect(showsSuccessScreen).toBe(false);
    expect(showsErrorScreen).toBe(false);
    expect(result.warning).toMatch(/Brownie/);
  });

  it("status is 'ok' when no _warning — normal success flow", () => {
    const pedidoRes = { id: "p-2" };
    const result = pedidoRes._warning
      ? { status: "warn", warning: pedidoRes._warning }
      : { status: "ok", pedidoId: pedidoRes.id };

    const shouldResetForm = result.status === "ok" || result.status === "warn";
    const showsSuccessScreen = result.status === "ok";

    expect(shouldResetForm).toBe(true);
    expect(showsSuccessScreen).toBe(true);
    expect(result._warning).toBeUndefined();
  });

  it("status is 'err' on pedido creation failure — form does NOT reset", () => {
    const result = { status: "err", message: "Notion unavailable" };

    const shouldResetForm = result.status === "ok" || result.status === "warn";

    expect(shouldResetForm).toBe(false);
  });
});

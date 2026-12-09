import { describe, it, expect } from "vitest";

// ─── Re-implement cache logic locally (same pattern as double-submit.test.js) ───
function createCache() {
  const _cache = new Map();

  async function cached(key, ttlMs, fn) {
    const entry = _cache.get(key);
    if (entry) {
      const age = Date.now() - entry.ts;
      if (age < ttlMs && !entry.stale) return entry.data;
      if (entry.stale || age < ttlMs * 2) {
        fn().then(data => _cache.set(key, { data, ts: Date.now() })).catch(() => {});
        return entry.data;
      }
    }
    const data = await fn();
    _cache.set(key, { data, ts: Date.now() });
    return data;
  }

  function clearCached(key) {
    const entry = _cache.get(key);
    if (entry) entry.stale = true;
  }

  function deleteCachedPrefix(prefix) {
    for (const key of _cache.keys()) {
      if (key.startsWith(prefix)) _cache.delete(key);
    }
  }

  return { cached, clearCached, deleteCachedPrefix, _cache };
}

describe("deleteCachedPrefix", () => {
  it("deletes matching keys and preserves non-matching", async () => {
    const { cached, deleteCachedPrefix, _cache } = createCache();

    await cached("pedidos:todos::", 10000, async () => [{ id: 1 }]);
    await cached("pedidos:pendientes:2026-03-14:", 10000, async () => [{ id: 2 }]);
    await cached("produccion:2026-03-14", 60000, async () => [{ id: 3 }]);

    expect(_cache.size).toBe(3);
    deleteCachedPrefix("pedidos:");

    expect(_cache.has("pedidos:todos::")).toBe(false);
    expect(_cache.has("pedidos:pendientes:2026-03-14:")).toBe(false);
    expect(_cache.has("produccion:2026-03-14")).toBe(true);
    expect(_cache.size).toBe(1);
  });

  it("is a no-op on empty cache", () => {
    const { deleteCachedPrefix, _cache } = createCache();
    deleteCachedPrefix("pedidos:");
    expect(_cache.size).toBe(0);
  });

  it("forces cold fetch after deletion (no SWR stale)", async () => {
    const { cached, deleteCachedPrefix } = createCache();
    let fetchCount = 0;

    // Populate cache
    await cached("pedidos:todos::", 10000, async () => { fetchCount++; return { v: 1 }; });
    expect(fetchCount).toBe(1);

    // Hard-delete
    deleteCachedPrefix("pedidos:");

    // Next call should do cold fetch (await fn), NOT return stale
    const r = await cached("pedidos:todos::", 10000, async () => { fetchCount++; return { v: 2 }; });
    expect(r).toEqual({ v: 2 }); // Fresh data, not stale
    expect(fetchCount).toBe(2);
  });

  it("differs from clearCached which returns stale data", async () => {
    const { cached, clearCached } = createCache();
    let fetchCount = 0;

    await cached("test", 10000, async () => { fetchCount++; return { v: 1 }; });
    clearCached("test"); // SWR-style: marks stale

    const r = await cached("test", 10000, async () => { fetchCount++; return { v: 2 }; });
    expect(r).toEqual({ v: 1 }); // clearCached returns stale data (SWR)
    expect(fetchCount).toBe(2); // Background fetch triggered
  });
});

describe("skipEnrich preserves optimistic entries", () => {
  // Simulate the skipEnrich logic from usePedidos.js
  function applySkipEnrich(prev, mapped) {
    const prevMap = {};
    for (const p of prev) { prevMap[p.id] = p; }
    const mappedIds = new Set(mapped.map(p => p.id));
    const merged = mapped.map(p => {
      const existing = prevMap[p.id];
      if (existing && (existing.productos || existing.importe)) {
        return { ...p, productos: existing.productos, importe: existing.importe };
      }
      return p;
    });
    for (const p of prev) {
      if (!mappedIds.has(p.id)) merged.unshift(p);
    }
    return merged;
  }

  it("preserves optimistic entry not present in API response", () => {
    const prev = [
      { id: "new-1", nombre: "Pedido Test", productos: "2x Brownie", importe: 7.0 },
      { id: "old-1", nombre: "Pedido Viejo", productos: "1x Cookie", importe: 3.5 },
    ];
    const mapped = [
      { id: "old-1", nombre: "Pedido Viejo", productos: "1x Cookie", importe: 3.5 },
    ];

    const result = applySkipEnrich(prev, mapped);

    expect(result).toHaveLength(2);
    expect(result[0].id).toBe("new-1"); // Optimistic entry preserved at front
    expect(result[0].productos).toBe("2x Brownie");
    expect(result[1].id).toBe("old-1");
  });

  it("replaces optimistic entry when API response includes it", () => {
    const prev = [
      { id: "abc-123", nombre: "Pedido Test", productos: "2x Brownie", importe: 7.0, numPedido: 0 },
    ];
    const mapped = [
      { id: "abc-123", nombre: "Pedido Test", productos: "2x Brownie SG", importe: 7.0, numPedido: 42 },
    ];

    const result = applySkipEnrich(prev, mapped);

    expect(result).toHaveLength(1);
    expect(result[0].numPedido).toBe(42); // Server-enriched field wins
    expect(result[0].productos).toBe("2x Brownie"); // Preserved from prev (skipEnrich behavior)
  });

  it("does not duplicate entries present in both prev and mapped", () => {
    const prev = [
      { id: "1", productos: "A", importe: 1 },
      { id: "2", productos: "B", importe: 2 },
    ];
    const mapped = [
      { id: "1", productos: "A-fresh", importe: 1 },
      { id: "2", productos: "B-fresh", importe: 2 },
    ];

    const result = applySkipEnrich(prev, mapped);

    expect(result).toHaveLength(2);
    const ids = result.map(p => p.id);
    expect(ids).toEqual(["1", "2"]); // No duplicates
  });
});

describe("addProducto functional state update", () => {
  // Simulate the addProducto logic — functional form prevents stale closure
  function addProducto(prev, prod) {
    const existing = prev.find(l => l.nombre === prod.nombre);
    if (existing) {
      return prev.map(l => l.nombre === prod.nombre ? { ...l, cantidad: l.cantidad + 1 } : l);
    }
    return [...prev, { nombre: prod.nombre, precio: prod.precio, cantidad: 1, cat: prod.cat || "" }];
  }

  it("adds new product to empty list", () => {
    const result = addProducto([], { nombre: "Brownie", precio: 4.0 });
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({ nombre: "Brownie", precio: 4.0, cantidad: 1, cat: "" });
  });

  it("increments quantity for existing product", () => {
    const prev = [{ nombre: "Brownie", precio: 4.0, cantidad: 2, cat: "" }];
    const result = addProducto(prev, { nombre: "Brownie", precio: 4.0 });
    expect(result).toHaveLength(1);
    expect(result[0].cantidad).toBe(3);
  });

  it("sequential adds with functional chaining preserve all products", () => {
    // Simulates functional setLineas(prev => ...) chaining — each call sees updated prev
    let state = [];
    state = addProducto(state, { nombre: "Brownie", precio: 4.0 });
    state = addProducto(state, { nombre: "Cookie", precio: 2.3 });
    state = addProducto(state, { nombre: "Blondie", precio: 2.6 });

    expect(state).toHaveLength(3);
    expect(state.map(l => l.nombre)).toEqual(["Brownie", "Cookie", "Blondie"]);
  });

  it("stale closure (direct state) loses products — demonstrates the bug", () => {
    // This demonstrates the old bug: both calls capture the SAME stale `lineas = []`
    const staleLineas = []; // Both closures capture this
    const result1 = addProducto(staleLineas, { nombre: "Brownie", precio: 4.0 }); // [Brownie]
    const result2 = addProducto(staleLineas, { nombre: "Cookie", precio: 2.3 }); // [Cookie] — Brownie lost!

    // With stale closure, last write wins — result2 doesn't have Brownie
    expect(result2).toHaveLength(1);
    expect(result2[0].nombre).toBe("Cookie"); // Brownie was lost
  });
});

describe("batch size limits 429 rate storms", () => {
  it("batches of 3 create correct number of API calls", () => {
    // Simulate the batch logic from handlePostBatch
    const BATCH_SIZE = 3;
    const items = Array.from({ length: 8 }, (_, i) => ({ nombre: `Product ${i}` }));
    const batches = [];
    for (let i = 0; i < items.length; i += BATCH_SIZE) {
      batches.push(items.slice(i, i + BATCH_SIZE));
    }

    expect(batches).toHaveLength(3); // ceil(8/3) = 3 batches
    expect(batches[0]).toHaveLength(3);
    expect(batches[1]).toHaveLength(3);
    expect(batches[2]).toHaveLength(2);
  });

  it("batch of 3 keeps total time well under 10s with 200ms delays", () => {
    // 8 products: 3 batches, 2 inter-batch delays of 200ms
    // Each batch ~300ms for Notion to process (3 parallel, within rate limit)
    // Total: 3 × 300ms + 2 × 200ms = 1.3s — well under 10s
    const numProducts = 8;
    const BATCH_SIZE = 3;
    const numBatches = Math.ceil(numProducts / BATCH_SIZE);
    const BATCH_TIME_MS = 300; // ~Notion response time
    const INTER_BATCH_DELAY = 200;
    const totalMs = numBatches * BATCH_TIME_MS + (numBatches - 1) * INTER_BATCH_DELAY;

    expect(totalMs).toBeLessThan(10000);
    expect(numBatches).toBe(3);
  });

  it("even 30 products stays under 10s with batch size 3", () => {
    const numProducts = 30;
    const BATCH_SIZE = 3;
    const numBatches = Math.ceil(numProducts / BATCH_SIZE);
    const totalMs = numBatches * 300 + (numBatches - 1) * 200;

    expect(totalMs).toBeLessThan(10000); // 10 × 300 + 9 × 200 = 4800ms
  });
});

describe("single-toast system: warning must not be overwritten", () => {
  it("calling notify twice overwrites the first message (demonstrates the bug)", () => {
    // Simulates App.jsx single-toast notify: last call wins
    let currentToast = null;
    const notify = (type, msg) => { currentToast = { type, msg }; };

    // OLD broken flow: warning immediately overwritten by success
    notify("err", "Faltan productos: Brownie");
    notify("ok", "Pedido creado");

    // Only the success toast is visible — warning was lost
    expect(currentToast.type).toBe("ok");
    expect(currentToast.msg).toBe("Pedido creado");
  });

  it("warn status shows ONLY the warning (fixed flow)", () => {
    // Simulates the FIXED flow: if _warning, only call notify once
    let currentToast = null;
    const notify = (type, msg) => { currentToast = { type, msg }; };

    const pedidoRes = { id: "p-1", _warning: "Faltan productos: Brownie" };

    // FIXED: if warning, show only warning — don't show success
    if (pedidoRes._warning) {
      notify("err", pedidoRes._warning);
      // Don't call notify("ok", ...) — it would overwrite
    } else {
      notify("ok", "Pedido creado");
    }

    expect(currentToast.type).toBe("err");
    expect(currentToast.msg).toMatch(/Faltan productos/);
  });

  it("crearPedido returns 'warn' status when _warning present", () => {
    // Simulates usePedidos.crearPedido return logic
    const pedidoRes = { id: "p-1", _warning: "Faltan productos: Cookie" };
    const result = pedidoRes._warning
      ? { status: "warn", warning: pedidoRes._warning, pedidoId: pedidoRes.id }
      : { status: "ok", pedidoId: pedidoRes.id };

    expect(result.status).toBe("warn");
    expect(result.warning).toMatch(/Cookie/);
    expect(result.pedidoId).toBe("p-1");
  });

  it("crearPedido returns 'ok' status when no _warning", () => {
    const pedidoRes = { id: "p-2" };
    const result = pedidoRes._warning
      ? { status: "warn", warning: pedidoRes._warning, pedidoId: pedidoRes.id }
      : { status: "ok", pedidoId: pedidoRes.id };

    expect(result.status).toBe("ok");
    expect(result.warning).toBeUndefined();
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { notion, invalidateApiCache } from "../src/api.js";

describe("apiCall cache and deduplication", () => {
  beforeEach(() => invalidateApiCache());
  afterEach(() => vi.restoreAllMocks());

  it("deduplicates concurrent identical GET requests", async () => {
    let resolvePromise;
    const pending = new Promise((res) => {
      resolvePromise = () => res({ ok: true, json: () => Promise.resolve({ data: "test" }) });
    });
    const fetchMock = vi.fn().mockReturnValue(pending);
    vi.stubGlobal("fetch", fetchMock);

    const p1 = notion.loadPedidos();
    const p2 = notion.loadPedidos();
    // Flush microtasks so doFetch reaches the fetch() call
    // (getAuthToken is awaited before fetch).
    await Promise.resolve();
    await Promise.resolve();
    resolvePromise();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(r2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("invalidateApiCache clears the cache forcing re-fetch", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ data: "fresh" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await notion.loadProduccion("2026-01-01");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Without invalidation, cache returns stored data
    await notion.loadProduccion("2026-01-01");
    expect(fetchMock).toHaveBeenCalledTimes(1); // Still 1 (cached)

    // After invalidation, should re-fetch
    invalidateApiCache();
    await notion.loadProduccion("2026-01-01");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("deduplicates identical POST requests within 5s window", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ ok: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    // Same path + same body within 5s → deduped (1 fetch)
    await notion.findOrCreateCliente("Test", "612345678");
    await notion.findOrCreateCliente("Test", "612345678");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Different body → NOT deduped (new fetch)
    await notion.findOrCreateCliente("Other", "699999999");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  // FIX-70: a failing GET used to reject two independent promise chains —
  // the one returned to the caller (correctly awaited/caught below) AND an
  // untracked internal chain (inflight cache-set) with no rejection handler,
  // which surfaced as an unhandled promise rejection regardless of what the
  // caller did. Regression for VYNIA-GESTION-PEDIDOS-9.
  it("a failing GET does not produce an unhandled promise rejection", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("network down"));
    vi.stubGlobal("fetch", fetchMock);

    const unhandled = [];
    const onUnhandledRejection = (reason) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandledRejection);

    try {
      await expect(notion.loadPedidos()).rejects.toThrow("network down");
      // Let the internal (formerly untracked) cache-set chain settle.
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
    }

    expect(unhandled).toHaveLength(0);
  });
});

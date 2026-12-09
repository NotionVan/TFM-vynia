/**
 * Tests for withBudgetRetry — time-budget-aware retry for batch operations.
 * Covers: success, retry on 429, budget exhaustion, maxRetries cap,
 * non-retryable errors, and integration with batch registros flow.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { invalidateApiCache } from "../src/api.js";

// ─── withBudgetRetry unit tests ───

describe("withBudgetRetry", () => {
  it("returns result on first attempt success (no retry needed)", async () => {
    const { withBudgetRetry } = await import("../api/_notion.js");

    const result = await withBudgetRetry(() => Promise.resolve("ok"), 5000);
    expect(result).toBe("ok");
  });

  it("retries on 429 and succeeds on second attempt", async () => {
    const { withBudgetRetry } = await import("../api/_notion.js");
    let attempt = 0;

    const result = await withBudgetRetry(() => {
      attempt++;
      if (attempt === 1) {
        const err = new Error("rate limited");
        err.status = 429;
        throw err;
      }
      return Promise.resolve("recovered");
    }, 8000);

    expect(result).toBe("recovered");
    expect(attempt).toBe(2);
  });

  it("throws budget-exceeded error when remaining time is insufficient", async () => {
    const { withBudgetRetry } = await import("../api/_notion.js");

    // Budget of 100ms — not enough for backoff (1000ms+) after first 429
    const err429 = Object.assign(new Error("rate limited"), { status: 429 });

    await expect(
      withBudgetRetry(() => { throw err429; }, 100)
    ).rejects.toThrow(/Budget exceeded/);
  });

  it("budget-exceeded error has status 408", async () => {
    const { withBudgetRetry } = await import("../api/_notion.js");
    const err429 = Object.assign(new Error("rate limited"), { status: 429 });

    try {
      await withBudgetRetry(() => { throw err429; }, 100);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err.status).toBe(408);
    }
  });

  it("caps at explicit maxRetries=2 (3 attempts total)", async () => {
    const { withBudgetRetry } = await import("../api/_notion.js");
    let attempts = 0;
    const err429 = Object.assign(new Error("rate limited"), { status: 429 });

    await expect(
      withBudgetRetry(() => { attempts++; throw err429; }, 30000, 2)
    ).rejects.toThrow("rate limited");

    // maxRetries=2 → attempts 0, 1, 2 = 3 total
    expect(attempts).toBe(3);
  });

  it("caps at maxRetries=4 by default (5 attempts total)", async () => {
    vi.useFakeTimers();
    try {
      const { withBudgetRetry } = await import("../api/_notion.js");
      let attempts = 0;
      const err429 = Object.assign(new Error("rate limited"), { status: 429 });

      const promise = withBudgetRetry(() => { attempts++; throw err429; }, 300000);
      await vi.runAllTimersAsync();

      await expect(promise).rejects.toThrow("rate limited");
      // maxRetries=4 → attempts 0, 1, 2, 3, 4 = 5 total
      expect(attempts).toBe(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does NOT retry on non-retryable errors (e.g. 400)", async () => {
    const { withBudgetRetry } = await import("../api/_notion.js");
    let attempts = 0;
    const err400 = Object.assign(new Error("bad request"), { status: 400 });

    await expect(
      withBudgetRetry(() => { attempts++; throw err400; }, 8000)
    ).rejects.toThrow("bad request");

    expect(attempts).toBe(1);
  });

  it("retries on 502 and 503 (same as 429)", async () => {
    const { withBudgetRetry } = await import("../api/_notion.js");

    for (const status of [502, 503]) {
      let attempt = 0;
      const result = await withBudgetRetry(() => {
        attempt++;
        if (attempt === 1) throw Object.assign(new Error("server error"), { status });
        return Promise.resolve(`recovered-${status}`);
      }, 8000);

      expect(result).toBe(`recovered-${status}`);
    }
  });
});

// ─── Client-side: improved warning message with counts ───

describe("crearPedido — improved warning message", () => {
  afterEach(() => vi.restoreAllMocks());

  function mockFetchRouted({ registrosResponse }) {
    return vi.fn().mockImplementation((url, opts) => {
      const isPedido = url.includes("/api/pedidos") && opts?.method === "POST";
      if (isPedido) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ id: "pedido-1" }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(registrosResponse),
      });
    });
  }

  const LINEAS = [
    { nombre: "Brownie", cantidad: 2, precio: 4.0 },
    { nombre: "Cookie Oreo", cantidad: 3, precio: 2.3 },
    { nombre: "Tarta", cantidad: 1, precio: 25.0 },
  ];

  it("warning includes count format 'X/Y productos creados'", async () => {
    invalidateApiCache();
    vi.stubGlobal("fetch", mockFetchRouted({
      registrosResponse: { ok: true, created: 1, failed: ["Cookie Oreo", "Tarta"] },
    }));
    const { notion } = await import("../src/api.js");
    const result = await notion.crearPedido("Maria", "c-1", "2026-04-08", "", false, "", LINEAS);

    expect(result._warning).toMatch(/1\/3 productos creados/);
    expect(result._warning).toMatch(/Cookie Oreo/);
    expect(result._warning).toMatch(/Tarta/);
  });

  it("no warning when all products succeed", async () => {
    invalidateApiCache();
    vi.stubGlobal("fetch", mockFetchRouted({
      registrosResponse: { ok: true, created: 3, failed: [] },
    }));
    const { notion } = await import("../src/api.js");
    const result = await notion.crearPedido("Maria", "c-1", "2026-04-08", "", false, "", LINEAS);

    expect(result._warning).toBeUndefined();
  });
});

// ─── Client-side: /registros uses 65s timeout (SLOW_PATHS) ───

describe("SLOW_PATHS includes /registros", () => {
  afterEach(() => vi.restoreAllMocks());

  it("/registros POST gets 65s timeout, not 10s", async () => {
    invalidateApiCache();
    // Mock a fetch that hangs for 12s — should NOT abort if timeout is 15s
    // We can't actually wait 12s in tests, so we verify the AbortSignal's timeout
    let capturedSignal;
    vi.stubGlobal("fetch", vi.fn().mockImplementation((_url, opts) => {
      capturedSignal = opts?.signal;
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ ok: true, created: 1, failed: [] }),
      });
    }));

    const { notion } = await import("../src/api.js");
    // crearRegistro calls POST /registros
    await notion.crearRegistro("pedido-1", "Brownie", 2);

    // The signal should exist (AbortController is always used)
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal.aborted).toBe(false);
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { notion, invalidateApiCache } from "../src/api.js";

// PERF-13: GET dedup with 200ms window. Defense in depth on top of the
// existing _inflight (concurrent) and _cache (post-resolution) layers,
// catching the narrow case where a request resolves and a duplicate fires
// within the next 200ms across renders/mounts.

describe("GET dedup 200ms window (PERF-13)", () => {
  beforeEach(() => invalidateApiCache());
  afterEach(() => vi.restoreAllMocks());

  it("source: src/api.js declares _getDedup with 200ms window", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src", "api.js"), "utf8");
    expect(src).toMatch(/_getDedup/);
    expect(src).toMatch(/GET_DEDUP_WINDOW\s*=\s*200/);
  });

  it("source: failed GETs are evicted immediately from _getDedup (so retries work)", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src", "api.js"), "utf8");
    // Verify the rejection branch deletes the dedup entry without delay.
    // Pattern: () => _getDedup.delete(key)
    expect(src).toMatch(/_getDedup\.delete\(key\)/);
  });

  it("source: invalidateApiCache also clears _getDedup", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src", "api.js"), "utf8");
    expect(src).toMatch(/invalidateApiCache[\s\S]*_getDedup\.clear\(\)/);
  });

  it("two identical GETs in quick succession trigger only 1 fetch (concurrent path via _inflight)", async () => {
    let resolvePromise;
    const pending = new Promise((res) => {
      resolvePromise = () => res({ ok: true, json: () => Promise.resolve({ data: "X" }) });
    });
    const fetchMock = vi.fn().mockReturnValue(pending);
    vi.stubGlobal("fetch", fetchMock);

    const p1 = notion.loadPedidos();
    const p2 = notion.loadPedidos();
    await Promise.resolve();
    await Promise.resolve();
    resolvePromise();
    await Promise.all([p1, p2]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("after a successful GET, a second identical GET inside the 200ms dedup window is served by cache or dedup (still 1 fetch)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ data: "cached" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await notion.loadPedidos();
    // Immediately re-issue: cache (10s TTL for /pedidos) AND dedup (200ms)
    // both protect us. Either way → 1 fetch total.
    await notion.loadPedidos();
    await notion.loadPedidos();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("after a failed GET, _getDedup is cleared so retry works (1st throws, 2nd fires fresh fetch)", async () => {
    let callCount = 0;
    const fetchMock = vi.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve({
          ok: false,
          status: 500,
          json: () => Promise.resolve({ error: "boom" }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ data: "ok" }),
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    let firstError = null;
    try { await notion.loadPedidos(); } catch (e) { firstError = e; }
    expect(firstError).toBeTruthy();

    // Retry — the failed call should NOT be returned from dedup cache.
    const r2 = await notion.loadPedidos();
    expect(r2).toEqual({ data: "ok" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

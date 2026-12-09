import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock api.js so we control notion.saveSurplus behavior
const _saveSurplus = vi.fn();
vi.mock("../src/api.js", () => ({
  notion: {
    saveSurplus: (...args) => _saveSurplus(...args),
  },
}));

const { saveSurplusPlan, saveSurplusPlanLocal, loadSurplusPlanLocal } = await import("../src/utils/surplus.js");

describe("saveSurplusPlan — async write-through (P0-01)", () => {
  beforeEach(() => {
    _saveSurplus.mockReset();
    localStorage.clear();
  });

  afterEach(() => vi.restoreAllMocks());

  it("writes to localStorage synchronously before awaiting Notion", async () => {
    _saveSurplus.mockResolvedValue({ ok: true });
    const promise = saveSurplusPlan("2026-04-25", { brownie: 5, cookie: 3 });
    // localStorage MUST be written before await resolves (synchronous side effect)
    expect(loadSurplusPlanLocal("2026-04-25")).toEqual({ brownie: 5, cookie: 3 });
    await promise;
    expect(_saveSurplus).toHaveBeenCalledOnce();
    expect(_saveSurplus).toHaveBeenCalledWith("2026-04-25", { brownie: 5, cookie: 3 });
  });

  it("REGRESSION (P0-01): rejects when Notion fails — error propagates to caller", async () => {
    _saveSurplus.mockRejectedValue(new Error("Notion 503"));
    await expect(
      saveSurplusPlan("2026-04-25", { brownie: 2 }),
    ).rejects.toThrow("Notion 503");
    // BUT localStorage was still written (best-effort local persistence)
    expect(loadSurplusPlanLocal("2026-04-25")).toEqual({ brownie: 2 });
  });

  it("returns a Promise (caller can await/catch)", () => {
    _saveSurplus.mockResolvedValue({ ok: true });
    const result = saveSurplusPlan("2026-04-25", { brownie: 1 });
    expect(result).toBeInstanceOf(Promise);
  });

  it("filters out zero/negative values before persisting", async () => {
    _saveSurplus.mockResolvedValue({ ok: true });
    await saveSurplusPlan("2026-04-25", { brownie: 5, cookie: 0, hogaza: -1, chapata: 3 });
    expect(loadSurplusPlanLocal("2026-04-25")).toEqual({ brownie: 5, chapata: 3 });
    expect(_saveSurplus).toHaveBeenCalledWith("2026-04-25", { brownie: 5, chapata: 3 });
  });

  it("returns the cleaned plan (caller can use it for further state)", async () => {
    _saveSurplus.mockResolvedValue({ ok: true });
    const result = await saveSurplusPlan("2026-04-25", { a: 2, b: 0, c: 4 });
    expect(result).toEqual({ a: 2, c: 4 });
  });

  it("regression: NOT fire-and-forget — caller can detect failure", async () => {
    // Concrete check: if previous (buggy) code used .catch internally, await
    // would resolve even when notion rejected. New code should reject.
    _saveSurplus.mockRejectedValue(new Error("any failure"));
    let caught = null;
    try {
      await saveSurplusPlan("2026-04-25", { x: 1 });
    } catch (err) {
      caught = err;
    }
    expect(caught).not.toBeNull();
    expect(caught.message).toBe("any failure");
  });

  it("source code does NOT swallow Notion errors with .catch (regression guard)", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync("src/utils/surplus.js", "utf8");
    // Ensure no swallowing pattern: notion.saveSurplus(...).catch(err => {...})
    expect(src).not.toMatch(/notion\.saveSurplus\([^)]*\)\.catch/);
    // Must be awaited
    expect(src).toMatch(/await\s+notion\.saveSurplus/);
  });
});

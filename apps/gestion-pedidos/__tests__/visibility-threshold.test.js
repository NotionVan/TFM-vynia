import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// PERF-11: visibilitychange in App.jsx skips refresh if last fetch < 30s ago.
// Source-level assertions because the effect lives inside the React shell and
// is exercised by browser events; we don't have RTL setup for App.jsx.
describe("App.jsx visibilitychange threshold (PERF-11)", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "src", "App.jsx"), "utf8");

  it("declares VISIBILITY_REFRESH_THRESHOLD_MS = 30000", () => {
    expect(src).toMatch(/VISIBILITY_REFRESH_THRESHOLD_MS\s*=\s*30000/);
  });

  it("uses a useRef to track lastFetchTs", () => {
    expect(src).toMatch(/lastFetchTsRef\s*=\s*useRef\(0\)/);
  });

  it("the visibility handler reads the ref and short-circuits below threshold", () => {
    // Look for the early-return branch inside onVisible/setTimeout
    expect(src).toMatch(/Date\.now\(\)\s*-\s*lastFetchTsRef\.current\s*<\s*VISIBILITY_REFRESH_THRESHOLD_MS/);
  });

  it("the reload() updates lastFetchTsRef", () => {
    // We assigned current = Date.now() inside reload
    expect(src).toMatch(/lastFetchTsRef\.current\s*=\s*Date\.now\(\)/);
  });

  it("the 120s poll interval remains unchanged", () => {
    expect(src).toMatch(/setInterval\(\s*\(\)\s*=>\s*\{\s*if\s*\(\!document\.hidden\)\s*reload\(\)\;\s*\}\s*,\s*120000\)/);
  });
});

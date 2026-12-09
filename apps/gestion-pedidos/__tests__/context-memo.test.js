import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// PERF-08: uiCtx and pedCtx in App.jsx must be wrapped in useMemo so that
// VyniaContext / PedidosContext consumers don't re-render on every parent
// render due to a fresh object identity.
describe("App.jsx context memoization (PERF-08)", () => {
  const appPath = path.join(process.cwd(), "src", "App.jsx");
  const src = fs.readFileSync(appPath, "utf8");

  it("imports useMemo from react", () => {
    expect(src).toMatch(/from\s+"react"/);
    expect(src).toMatch(/\buseMemo\b/);
  });

  it("uiCtx is wrapped with useMemo", () => {
    expect(src).toMatch(/const\s+uiCtx\s*=\s*useMemo\(\s*\(\)\s*=>\s*\(\{/);
  });

  it("pedCtx is wrapped with useMemo", () => {
    expect(src).toMatch(/const\s+pedCtx\s*=\s*useMemo\(\s*\(\)\s*=>\s*\(\{/);
  });

  it("uiCtx useMemo has a non-empty dependency array", () => {
    // Match the closing of useMemo(() => ({ ... }), [ deps ]) for uiCtx
    const m = src.match(/const\s+uiCtx\s*=\s*useMemo\(\s*\(\)\s*=>\s*\(\{[\s\S]*?\}\)\s*,\s*\[([\s\S]*?)\]\s*\)/);
    expect(m).toBeTruthy();
    const deps = m[1].trim();
    expect(deps.length).toBeGreaterThan(0);
    // sanity: should reference at least apiMode and notify
    expect(deps).toMatch(/apiMode/);
    expect(deps).toMatch(/notify/);
  });

  it("pedCtx useMemo has a non-empty dependency array referencing ped.pedidos", () => {
    const m = src.match(/const\s+pedCtx\s*=\s*useMemo\(\s*\(\)\s*=>\s*\(\{[\s\S]*?\}\)\s*,\s*\[([\s\S]*?)\]\s*\)/);
    expect(m).toBeTruthy();
    const deps = m[1].trim();
    expect(deps.length).toBeGreaterThan(0);
    expect(deps).toMatch(/ped\.pedidos/);
  });
});

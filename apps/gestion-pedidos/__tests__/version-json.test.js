// @vitest-environment node
// (vite.config.js arrastra esbuild, que no arranca bajo jsdom)
import { describe, it, expect, vi, afterEach } from "vitest";

// ─── FEAT-96: version.json gana `sha` ───
// El plugin `version-json` de vite.config.js emite {version, sha} en build
// (generateBundle) y en dev (configureServer). `sha` = VERCEL_GIT_COMMIT_SHA
// o null; el job deploy del CI lo compara con github.sha.
const cfg = (await import("../vite.config.js")).default;
const plugin = cfg.plugins.flat(Infinity).find((p) => p?.name === "version-json");

afterEach(() => vi.unstubAllEnvs());

describe("version-json", () => {
  it("el plugin existe en la config", () => {
    expect(plugin).toBeDefined();
    expect(typeof plugin.generateBundle).toBe("function");
    expect(typeof plugin.configureServer).toBe("function");
  });
  it("generateBundle emite version.json con version y sha cuando VERCEL_GIT_COMMIT_SHA existe", () => {
    vi.stubEnv("npm_package_version", "9.9.9");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "abc123");
    const emitidos = [];
    plugin.generateBundle.call({ emitFile: (f) => emitidos.push(f) });
    expect(emitidos).toHaveLength(1);
    expect(emitidos[0]).toMatchObject({ type: "asset", fileName: "version.json" });
    expect(JSON.parse(emitidos[0].source)).toEqual({ version: "9.9.9", sha: "abc123" });
  });
  it("sin VERCEL_GIT_COMMIT_SHA → sha: null (build fuera de Vercel), y la version sigue", () => {
    vi.stubEnv("npm_package_version", "9.9.9");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
    const emitidos = [];
    plugin.generateBundle.call({ emitFile: (f) => emitidos.push(f) });
    expect(JSON.parse(emitidos[0].source)).toEqual({ version: "9.9.9", sha: null });
  });
  it("configureServer sirve /version.json con el mismo JSON", () => {
    vi.stubEnv("npm_package_version", "1.2.3");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "def456");
    let ruta, handler;
    plugin.configureServer({ middlewares: { use: (r, h) => { ruta = r; handler = h; } } });
    expect(ruta).toBe("/version.json");
    const res = { headers: {}, body: null, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
    handler({}, res);
    expect(res.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(res.body)).toEqual({ version: "1.2.3", sha: "def456" });
  });
});

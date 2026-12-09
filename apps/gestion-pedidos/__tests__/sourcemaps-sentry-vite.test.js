import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// FEAT-94: subida de source maps del frontend a Sentry + asociacion de
// commits al release, via @sentry/vite-plugin en vite.config.js. Contratos
// source-level (mismo patron que context-memo.test.js / visibility-threshold
// .test.js) porque ejercitar un `vite build` real por test seria demasiado
// lento para la suite y el comportamiento critico (nunca romper el build,
// nunca dejar .map servidos) ya se verifico manualmente contra el build real
// (ver CLAUDE.md changelog v2.57.0).
describe("vite.config.js — sentryVitePlugin (FEAT-94)", () => {
  const viteConfigPath = path.join(process.cwd(), "vite.config.js");
  const src = fs.readFileSync(viteConfigPath, "utf8");

  it("importa sentryVitePlugin de @sentry/vite-plugin", () => {
    expect(src).toMatch(/import\s*\{\s*sentryVitePlugin\s*\}\s*from\s*"@sentry\/vite-plugin"/);
  });

  it("@sentry/vite-plugin esta en devDependencies (no en dependencies del bundle)", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8"),
    );
    expect(pkg.devDependencies).toHaveProperty("@sentry/vite-plugin");
    expect(pkg.dependencies).not.toHaveProperty("@sentry/vite-plugin");
  });

  it("el plugin SOLO se monta si hay SENTRY_AUTH_TOKEN (no rompe el build sin token)", () => {
    expect(src).toMatch(/SENTRY_AUTH_TOKEN\s*\?\s*\[\s*\n?\s*sentryVitePlugin\(/);
  });

  it("build.sourcemap depende del token — sin token no se generan .map en absoluto", () => {
    expect(src).toMatch(/sourcemap:\s*Boolean\(SENTRY_AUTH_TOKEN\)/);
    // Regresion: que no vuelva a quedar hardcodeado a true (serviria .map
    // publicamente incluso sin subirlos a Sentry) ni a false (mataria la
    // feature entera).
    expect(src).not.toMatch(/sourcemap:\s*true,?\s*\n/);
    expect(src).not.toMatch(/sourcemap:\s*false,?\s*\n/);
  });

  it("errorHandler evita que un fallo de subida/API de Sentry rompa el build", () => {
    expect(src).toMatch(/errorHandler:\s*\(err\)\s*=>/);
  });

  it("borra los .map tras subirlos — nunca quedan servidos publicamente", () => {
    expect(src).toMatch(/filesToDeleteAfterUpload:\s*\[["']\.\/dist\/\*\*\/\*\.map["']\]/);
  });

  it("el authToken solo se usa en build-time (nunca via el `define` que llega al bundle del cliente)", () => {
    const defineBlock = src.match(/define:\s*\{[\s\S]*?\n\s*\},/)?.[0] || "";
    expect(defineBlock).not.toMatch(/SENTRY_AUTH_TOKEN/);
  });

  it("release.name del plugin usa LA MISMA cadena que __APP_VERSION__ del runtime frontend", () => {
    // Una sola fuente (APP_VERSION) alimenta tanto __APP_VERSION__ (que lee
    // src/lib/sentry.js en runtime) como release.name del plugin — evita que
    // diverjan y el release de build no case con el de los eventos.
    expect(src).toMatch(
      /const APP_VERSION = process\.env\.npm_package_version \|\| "0\.0\.0";/,
    );
    expect(src).toMatch(/__APP_VERSION__:\s*JSON\.stringify\(APP_VERSION\)/);
    expect(src).toMatch(/name:\s*APP_VERSION,/);
  });

  it("org y project apuntan al proyecto real de Sentry (notionvan / vynia-gestion-pedidos)", () => {
    expect(src).toMatch(/org:\s*process\.env\.SENTRY_ORG\s*\|\|\s*"example-org"/);
    expect(src).toMatch(/project:\s*process\.env\.SENTRY_PROJECT\s*\|\|\s*"vynia-gestion-pedidos"/);
  });

  it("asociacion de commits: manual via env vars de Vercel, con fallback a auto", () => {
    expect(src).toMatch(/VERCEL_GIT_REPO_OWNER/);
    expect(src).toMatch(/VERCEL_GIT_REPO_SLUG/);
    expect(src).toMatch(/VERCEL_GIT_COMMIT_SHA/);
    expect(src).toMatch(/VERCEL_GIT_PREVIOUS_SHA/);
    expect(src).toMatch(/auto:\s*true/);
    expect(src).toMatch(/setCommits:\s*setCommitsConfig\(\)/);
  });

  it("setCommitsConfig(): con las 3 env vars de Vercel devuelve repo/commit manual; sin ellas cae a auto", async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.VERCEL_GIT_REPO_OWNER = "org-demo";
      process.env.VERCEL_GIT_REPO_SLUG = "repo-app-pedidos";
      process.env.VERCEL_GIT_COMMIT_SHA = "deadbeef";
      delete process.env.VERCEL_GIT_PREVIOUS_SHA;

      // Extrae y evalua la funcion pura setCommitsConfig del fuente (sin
      // importar vite.config.js entero, que trae side effects de git log).
      const fnSrc = src.match(/function setCommitsConfig\(\)\s*\{[\s\S]*?\n\}/)?.[0];
      expect(fnSrc).toBeTruthy();
      // eslint-disable-next-line no-new-func
      const setCommitsConfig = new Function(`${fnSrc}; return setCommitsConfig;`)();

      expect(setCommitsConfig()).toEqual({ repo: "org-demo/repo-app-pedidos", commit: "deadbeef" });

      process.env.VERCEL_GIT_PREVIOUS_SHA = "cafebabe";
      expect(setCommitsConfig()).toEqual({
        repo: "org-demo/repo-app-pedidos",
        commit: "deadbeef",
        previousCommit: "cafebabe",
      });

      delete process.env.VERCEL_GIT_REPO_OWNER;
      expect(setCommitsConfig()).toEqual({ auto: true });
    } finally {
      process.env = prevEnv;
    }
  });
});

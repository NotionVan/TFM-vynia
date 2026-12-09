import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { execSync } from "child_process";
import { sentryVitePlugin } from "@sentry/vite-plugin";

function gitInfo() {
  try {
    const date = execSync("git log -1 --format=%cI", { encoding: "utf8" }).trim();
    const body = execSync("git log -1 --format=%B", { encoding: "utf8" }).trim();
    return { date, body };
  } catch { return { date: new Date().toISOString(), body: "" }; }
}
const git = gitInfo();

// MISMA cadena que usa el SDK en runtime (src/lib/sentry.js: __APP_VERSION__) —
// el release que crea este plugin en build-time tiene que ser el mismo objeto
// en Sentry que el que reportan los eventos del navegador, o no sirve de nada
// para desminificar stack traces ni para asociar commits. Ojo: el backend
// (api/_sentry.js) usa un release DISTINTO (VERCEL_GIT_COMMIT_SHA) a
// proposito — las funciones serverless no pasan por este build de Vite.
const APP_VERSION = process.env.npm_package_version || "0.0.0";

// Sentry: source maps + release + commits (SENTRY-01 doc pendiente / FEAT-94).
// Filosofia de degradacion graceful de _notify.js/_sentry.js: sin token, o si
// Sentry esta caido, el build NUNCA debe romperse por esto — es tooling de
// observabilidad, no una dependencia funcional de la app.
const SENTRY_AUTH_TOKEN = process.env.SENTRY_AUTH_TOKEN;

// Asociacion de commits al release (arregla que "Fixes <SHORT-ID>" no cierre
// issues — ver CLAUDE.md FEAT-93): se prefiere el modo MANUAL (repo/commit/
// previousCommit) usando las System Environment Variables que Vercel ya
// expone (VERCEL_GIT_REPO_OWNER/SLUG/COMMIT_SHA/PREVIOUS_SHA), en vez de
// `{ auto: true }`. Motivo: Vercel clona en superficial (comprobado incluso
// en el checkout de esta propia sesion, con `.git/shallow` presente) y
// `--auto` necesita que sentry-cli pueda resolver el remoto/HEAD localmente
// antes de delegar el rango de commits a la integracion de GitHub — con un
// checkout parcial eso es un punto de fallo extra que no hace falta: Vercel
// YA nos da el owner/repo/commit exactos por env var, así que se los pasamos
// directamente y Sentry resuelve el rango de commits vía su integración de
// GitHub (instalacion 483807, github.com/NotionVan) sin tocar git local en
// absoluto. `auto: true` queda como fallback para builds fuera de Vercel
// (dev local, otro CI) donde esas env vars no existen.
function setCommitsConfig() {
  const owner = process.env.VERCEL_GIT_REPO_OWNER;
  const slug = process.env.VERCEL_GIT_REPO_SLUG;
  const commit = process.env.VERCEL_GIT_COMMIT_SHA;
  if (owner && slug && commit) {
    return {
      repo: `${owner}/${slug}`,
      commit,
      ...(process.env.VERCEL_GIT_PREVIOUS_SHA ? { previousCommit: process.env.VERCEL_GIT_PREVIOUS_SHA } : {}),
    };
  }
  return { auto: true };
}

// `version.json`: lo que el job `deploy` del CI comprueba tras desplegar.
// FEAT-96 añade `sha` (el commit que Vercel ha construido, `VERCEL_GIT_COMMIT_SHA`;
// `null` en builds fuera de Vercel) para que la verificacion exija que
// produccion sirve ESTE commit y no solo esta version — dos ramas paralelas
// pueden bumpear al mismo numero. Se lee en tiempo de llamada, no de import.
export function versionJson() {
  return JSON.stringify({
    version: process.env.npm_package_version || "0.0.0",
    sha: process.env.VERCEL_GIT_COMMIT_SHA || null,
  });
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __APP_BUILD_DATE__: JSON.stringify(git.date),
    __APP_CHANGELOG__: JSON.stringify(git.body),
    __SUPABASE_URL__: JSON.stringify(process.env.SUPABASE_URL || ""),
    __SUPABASE_PUBLISHABLE_KEY__: JSON.stringify(process.env.SUPABASE_PUBLISHABLE_KEY || ""),
  },
  plugins: [
    react(),
    {
      name: "version-json",
      configureServer(server) {
        server.middlewares.use("/version.json", (_req, res) => {
          res.setHeader("Content-Type", "application/json");
          res.end(versionJson());
        });
      },
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "version.json",
          source: versionJson(),
        });
      },
    },
    // Solo se monta si hay token — sin el, ni se genera sourcemap (ver
    // build.sourcemap abajo) ni se intenta subir nada. Nunca rompe el build:
    // errorHandler absorbe fallos de red/API de Sentry durante el upload.
    ...(SENTRY_AUTH_TOKEN
      ? [
          sentryVitePlugin({
            org: process.env.SENTRY_ORG || "example-org",
            project: process.env.SENTRY_PROJECT || "vynia-gestion-pedidos",
            authToken: SENTRY_AUTH_TOKEN,
            telemetry: false,
            release: {
              name: APP_VERSION,
              setCommits: setCommitsConfig(),
            },
            sourcemaps: {
              // Los .map no pueden quedar servidos publicamente en produccion.
              filesToDeleteAfterUpload: ["./dist/**/*.map"],
            },
            errorHandler: (err) => {
              console.warn("[sentry-vite-plugin] upload de source maps fallo, build continua:", err?.message || err);
            },
          }),
        ]
      : []),
  ],
  build: {
    target: "es2020",
    sourcemap: Boolean(SENTRY_AUTH_TOKEN),
    rollupOptions: {
      output: {
        // PERF-29: el objeto {vendor:["react","react-dom"]} solo capturaba
        // el paquete "react" — Rollup resuelve esas rutas contra el entry
        // point real (react-dom/client), asi que "react-dom" (y su
        // dependencia "scheduler") nunca hacian match y acababan en el
        // chunk principal (index-*.js). Resultado: cada deploy invalidaba
        // react-dom aunque no hubiera cambiado, porque compartia hash con
        // el codigo de la app que SI cambia en cada commit. Con una funcion,
        // se manda a "vendor" cualquier modulo cuya ruta pase por
        // node_modules/react/, node_modules/react-dom/ o
        // node_modules/scheduler/ — el segmento de path exacto, no un
        // substring, para no arrastrar @sentry/react ni @number-flow/react
        // (que tambien contienen "react" en el nombre) al mismo chunk.
        manualChunks(id) {
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) {
            return "vendor";
          }
        },
      },
    },
  },
});

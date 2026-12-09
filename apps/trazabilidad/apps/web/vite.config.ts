import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { sentryVitePlugin } from '@sentry/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

// Identidad del build: commit corto (Vercel lo inyecta; en local se saca de git).
// Cambia en cada despliegue → es lo que el cliente compara para detectar versión nueva.
function commitCorto(): string {
  const env = process.env.VERCEL_GIT_COMMIT_SHA;
  if (env) return env.slice(0, 7);
  try {
    return execSync('git rev-parse --short=7 HEAD', {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
  } catch {
    return 'dev';
  }
}

const SELLO = {
  version: pkg.version,
  commit: commitCorto(),
  construido: new Date().toISOString(),
};

// Emite dist/version.json con el MISMO sello que se incrusta en el bundle,
// para que ambos coincidan dentro de un despliegue y difieran entre despliegues.
function manifiestoVersion(): Plugin {
  return {
    name: 'manifiesto-version',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify(SELLO),
      });
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    manifiestoVersion(),
    // Sube source maps a Sentry en el build de Vercel (SENTRY_AUTH_TOKEN en env).
    // Sin token (build local) el plugin no hace nada.
    sentryVitePlugin({
      org: 'example-org',
      project: 'vynia-trazabilidad',
      authToken: process.env.SENTRY_AUTH_TOKEN,
      disable: !process.env.SENTRY_AUTH_TOKEN,
      telemetry: false,
      release: { name: `trazabilidad-web@${SELLO.version}+${SELLO.commit}` },
      sourcemaps: { filesToDeleteAfterUpload: ['dist/**/*.map'] },
    }),
  ],
  build: {
    // Necesario para que Sentry muestre stacks legibles; los .map se borran
    // tras subirlos (no se sirven en producción).
    sourcemap: 'hidden',
  },
  define: {
    __SELLO_VERSION__: JSON.stringify(SELLO),
  },
});

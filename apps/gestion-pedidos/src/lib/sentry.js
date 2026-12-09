// ─── Sentry (error tracking client-side) ──────────────────────────────
//
// Solo captura de errores: SIN session replay y SIN tracing (`tracesSampleRate`
// sin definir). La app se usa a diario desde el movil en el obrador, muchas
// veces con cobertura mala: cada kB del bundle y cada request extra se paga en
// tiempo de carga real, asi que se instrumenta lo minimo que da valor.
//
// El DSN es una clave PUBLICABLE (esta pensada para ir en el bundle). Se deja
// hardcodeada a proposito, siguiendo la logica de `CATALOGO_FALLBACK`: una
// pieza movil menos (ninguna env var que se pueda quedar vacia en Vercel y
// dejar el tracking mudo sin que nadie se entere).

import * as Sentry from "@sentry/react";

export const SENTRY_DSN =
  "https://examplePublicKey2@o0.ingest.de.sentry.io/0";

export function initSentry() {
  // En dev (vite local) no se reporta: ensuciaria las issues de produccion.
  if (import.meta.env?.DEV) return false;
  try {
    Sentry.init({
      dsn: SENTRY_DSN,
      environment: "production",
      release: typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : undefined,
      // Sin PII: el obrador maneja nombres y telefonos de clientes reales.
      sendDefaultPii: false,
      ignoreErrors: [
        // Ruido tipico de navegador/extensiones, no son bugs de la app.
        "ResizeObserver loop limit exceeded",
        "ResizeObserver loop completed with undelivered notifications",
        "Non-Error promise rejection captured",
        // La red del movil en el obrador se cae a ratos: la app ya avisa al
        // usuario con su propio toast, no hace falta una issue por cada una.
        "Failed to fetch",
        "NetworkError when attempting to fetch resource",
        "Load failed",
      ],
    });
    return true;
  } catch {
    // Un error tracker que rompe el arranque de la app seria peor que no tenerlo.
    return false;
  }
}

export { Sentry };

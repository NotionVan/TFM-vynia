import * as Sentry from '@sentry/react';

// Sentry solo para errores: sin tracing ni replay (evita ~30 kB gzip extra
// y el consumo de cuota; lección de la app de gestión v2.52.0).
// El DSN es una clave publicable, no un secreto.
export function iniciarSentry(): void {
  Sentry.init({
    dsn: 'https://examplePublicKey1@o0.ingest.de.sentry.io/0',
    enabled: import.meta.env.PROD,
    release: `trazabilidad-web@${__SELLO_VERSION__.version}+${__SELLO_VERSION__.commit}`,
    environment: import.meta.env.PROD ? 'production' : 'development',
    sendDefaultPii: false,
  });
}

export { Sentry };

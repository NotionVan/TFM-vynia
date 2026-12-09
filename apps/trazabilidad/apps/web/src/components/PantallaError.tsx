// Pantalla de rescate del ErrorBoundary de Sentry: si la app revienta,
// Elena ve esto en vez de una pantalla en blanco. El error ya quedó
// reportado a Sentry cuando se pinta esta pantalla.
import { identidadDe, IDENTIDAD_NEUTRA, leerMarcaCache } from '../lib/marca';

export function PantallaError() {
  // Vive fuera de los providers (es el rescate del ErrorBoundary): lee el
  // último obrador recordado en el navegador y, si no hay, la marca neutra.
  const c = leerMarcaCache();
  const marca = c ? identidadDe(c.nombre, c.slug) : IDENTIDAD_NEUTRA;
  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '16px',
        padding: '24px',
        textAlign: 'center',
        fontFamily: 'var(--f-cuerpo)',
        background: 'var(--lienzo)',
        color: 'var(--tinta)',
      }}
    >
      <img src={marca.logo} alt={marca.nombre ?? 'Traza'} style={{ width: 96, height: 96 }} />
      <h1 style={{ fontFamily: 'var(--f-titulo)', fontSize: 28, margin: 0 }}>Algo ha fallado</h1>
      <p style={{ margin: 0, color: 'var(--texto-2)', maxWidth: 420 }}>
        Ha ocurrido un error inesperado. Ya hemos recibido el aviso. Pulsa el botón para
        recargar la aplicación; si vuelve a pasar, avisa a Javi.
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        style={{
          minHeight: 44,
          padding: '0 24px',
          borderRadius: 12,
          border: 'none',
          background: 'var(--marca)',
          color: '#fff',
          fontFamily: 'var(--f-titulo)',
          fontWeight: 700,
          fontSize: 15,
          cursor: 'pointer',
        }}
      >
        Recargar
      </button>
    </div>
  );
}

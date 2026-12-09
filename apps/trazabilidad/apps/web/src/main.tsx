import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PantallaError } from './components/PantallaError';
import { errorDeEntorno } from './lib/entorno';
import { iniciarSentry, Sentry } from './lib/sentry';
import { aplicarIdentidadInicial } from './lib/marca';
import '@fontsource-variable/inter';
import '@fontsource-variable/roboto-condensed';
import './styles/global.css';

iniciarSentry();
aplicarIdentidadInicial();

const root = document.getElementById('root');
if (!root) throw new Error('No se encontró el elemento #root');

// La app se carga con import() dinámico para poder comprobar el entorno ANTES:
// importar `App` arrastra `lib/supabase`, que sin variables lanza al cargarse y
// dejaría la página en blanco. Así se pinta un aviso que dice qué falta.
async function arrancar(destino: HTMLElement): Promise<void> {
  if (errorDeEntorno) {
    console.error(`[entorno] ${errorDeEntorno}`);
    destino.innerHTML =
      '<div style="max-width:520px;margin:15vh auto;padding:0 1.5rem;font-family:Inter,system-ui,sans-serif;color:#1B1C39">' +
      '<h1 style="font-size:1.25rem">Traza no está configurada</h1>' +
      '<p style="line-height:1.5"></p></div>';
    // textContent y no innerHTML: el mensaje no se interpreta como HTML.
    const p = destino.querySelector('p');
    if (p) p.textContent = errorDeEntorno;
    return;
  }
  const { App } = await import('./App');
  createRoot(destino).render(
    <StrictMode>
      <Sentry.ErrorBoundary fallback={<PantallaError />}>
        <App />
      </Sentry.ErrorBoundary>
    </StrictMode>,
  );
}

void arrancar(root);

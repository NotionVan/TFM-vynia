// Identidad del obrador que está usando la app (nombre, logo, favicon, título).
//
// Traza es un producto multi-tenant y hasta el 21-sep-2026 la marca «Vynia»
// estaba escrita en el código (`MARCA.tenant`, el <title>, el logo, el informe
// impreso). Ahora el nombre sale de `tenants.nombre` de quien ha entrado, y el
// logo de Vynia solo se usa si el obrador es Vynia; cualquier otro obrador ve
// el logo neutro de Traza.
//
// Antes de iniciar sesión (pantalla de login) la app NO sabe de qué obrador es
// quien llega, así que se recuerda el último que entró en este navegador (clave
// `traza:marca` en localStorage). Un navegador limpio ve «Traza» a secas. Es un
// adorno de arranque, no un dato: el nombre real se vuelve a leer de la BD en
// cuanto hay sesión, y la caché se descarta si es de OTRO usuario (ver
// `MarcaProvider`) para que un obrador nunca vea un instante la marca de otro.

import { aplicarTema } from './tema';

const CLAVE = 'traza:marca';

// El único obrador con logo propio y con acceso al histórico de Nutrigestión
// (export de la plataforma anterior de Vynia): el tenant fundador.
export const SLUG_VYNIA = 'vynia';

export type MarcaGuardada = { nombre: string; slug: string; user_id: string };

export function leerMarcaCache(): MarcaGuardada | null {
  try {
    const bruto = localStorage.getItem(CLAVE);
    if (!bruto) return null;
    const m = JSON.parse(bruto) as Partial<MarcaGuardada>;
    if (typeof m.nombre === 'string' && typeof m.slug === 'string' && typeof m.user_id === 'string') {
      return { nombre: m.nombre, slug: m.slug, user_id: m.user_id };
    }
  } catch {
    /* sin localStorage o JSON roto: como si no hubiera caché */
  }
  return null;
}

export function guardarMarcaCache(m: MarcaGuardada): void {
  try {
    localStorage.setItem(CLAVE, JSON.stringify(m));
  } catch {
    /* modo privado: no pasa nada */
  }
}

export type Identidad = {
  /** Nombre del obrador, o null si aún no se conoce. */
  nombre: string | null;
  slug: string | null;
  /** false mientras no se sabe de qué obrador es quien ha entrado. */
  resuelta: boolean;
  esVynia: boolean;
  /** «Traza · Vynia» o, sin obrador conocido, «Traza». */
  wordmark: string;
  logo: string;
  loader: string;
  /** El histórico de Nutrigestión solo existe para Vynia. */
  tieneHistorico: boolean;
  /** El bot de Telegram (grupo «Vynia — Alertas») es de Vynia; los demás capturan por la web. */
  tieneBot: boolean;
  /** El sync de pedidos contra Notion (adaptador `ProductionSource`) solo está montado para Vynia. */
  tieneSync: boolean;
};

export function identidadDe(nombre: string | null, slug: string | null): Identidad {
  const esVynia = slug === SLUG_VYNIA;
  return {
    nombre,
    slug,
    resuelta: nombre !== null,
    esVynia,
    wordmark: nombre ? `Traza · ${nombre}` : 'Traza',
    logo: esVynia ? '/logo-vynia.png' : '/traza-logo.svg',
    loader: esVynia ? '/loader-vynia.png' : '/traza-logo.svg',
    tieneHistorico: esVynia,
    tieneBot: esVynia,
    tieneSync: esVynia,
  };
}

export const IDENTIDAD_NEUTRA: Identidad = identidadDe(null, null);

function enlaceIcono(rel: string): HTMLLinkElement {
  let el = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!el) {
    el = document.createElement('link');
    el.rel = rel;
    document.head.appendChild(el);
  }
  return el;
}

// Título de la pestaña y favicon. El HTML nace neutro (index.html): nada de
// Vynia se ve hasta que se sabe que el obrador es Vynia.
export function aplicarIdentidad(id: Identidad): void {
  document.title = id.wordmark;
  aplicarTema(id.slug);
  const icono = enlaceIcono('icon');
  const apple = document.head.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
  if (id.esVynia) {
    icono.type = 'image/png';
    icono.href = '/favicon.png';
    enlaceIcono('apple-touch-icon').href = '/favicon.png';
  } else {
    icono.type = 'image/svg+xml';
    icono.href = '/traza-favicon.svg';
    apple?.remove();
  }
}

// Al arrancar, antes de pintar: si el navegador recuerda un obrador, la pestaña
// ya sale con su nombre y su icono (Elena ve «Traza · Vynia» desde el primer
// fotograma, como hasta ahora).
export function aplicarIdentidadInicial(): void {
  const c = leerMarcaCache();
  aplicarIdentidad(c ? identidadDe(c.nombre, c.slug) : IDENTIDAD_NEUTRA);
}

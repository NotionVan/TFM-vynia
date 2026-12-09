// Tema de color por obrador (docs/lenguaje-visual.md §3.1).
//
// Mapa EN CÓDIGO por `slug` — sin columna en `tenants` ni migración. Los
// valores de cada tema viven en styles/global.css (`:root[data-tema='…']`);
// aquí solo se decide cuál toca. Un obrador que no esté en el mapa ve la paleta
// NEUTRA (azul pizarra), nunca la de otro obrador.
export type Tema = 'vynia' | 'neutro';

const TEMA_POR_SLUG: Record<string, Tema> = {
  vynia: 'vynia',
};

// Color de la barra del navegador en móvil (<meta name="theme-color">): el
// lienzo de cada tema, para que la cabecera clara no quede bajo una franja verde.
const LIENZO: Record<Tema, string> = { vynia: '#EFE9E4', neutro: '#F2F1EE' };

export function temaDe(slug: string | null): Tema {
  return (slug && TEMA_POR_SLUG[slug]) || 'neutro';
}

export function aplicarTema(slug: string | null): void {
  const tema = temaDe(slug);
  document.documentElement.dataset.tema = tema;
  document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute('content', LIENZO[tema]);
}

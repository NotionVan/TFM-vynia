// Paleta de marca — fuente de verdad de color en la web.
//
// Desde el rediseño (docs/lenguaje-visual.md) los colores de MARCA ya no son
// hexadecimales fijos sino variables CSS (styles/global.css): cambian según el
// obrador que ha entrado (lib/tema.ts). Las pantallas siguen escribiendo
// `BRAND.primario` y no se enteran.
//
// ⚠️ Al ser `var(--…)` NO se les puede pegar un sufijo de transparencia
// (`${BRAND.primario}12` deja de ser un color válido). Para una versión suave
// usa `mezcla(BRAND.primario, 8)` o `BRAND.primarioSuave`.
export const BRAND = {
  primario: 'var(--marca)', // CTAs, acentos
  primarioHover: 'var(--marca-hover)',
  secundario: 'var(--tinta)', // texto fuerte
  accent: 'var(--tinte)', // fondos suaves, pestaña activa
  fondo: 'var(--lienzo)', // fondo de app
  muted: 'var(--linea)', // bordes
  primarioSuave: 'color-mix(in srgb, var(--marca) 8%, transparent)',
  // Se llamaba «gradiente» (verde→tinta). El lenguaje nuevo usa color plano;
  // se conserva la clave para no tocar quien la usa.
  gradiente: 'var(--marca)',
  superficie: 'var(--superficie)',
  texto2: 'var(--texto-2)',
  texto3: 'var(--texto-3)',
  lineaSuave: 'var(--linea-suave)',
} as const;

/** Color `c` al `pct` % sobre transparente (vale para hex y para var(--…)). */
export function mezcla(c: string, pct: number, sobre = 'transparent'): string {
  return `color-mix(in srgb, ${c} ${pct}%, ${sobre})`;
}

// Colores de estado / semánticos
export const ESTADO = {
  neutro: '#8B8B8B', // sin empezar / cerrado
  info: '#1565C0', // en proceso / info / frío
  atencion: '#E65100', // advertencia suave / pendiente
  exito: '#2E7D32', // éxito / abierto / fijado
  error: '#C62828', // error / falta / agotado
  incidencia: '#795548', // incidencia
  seguimiento: '#7B1FA2', // seguimiento / secundario
} as const;

export const FUENTE = {
  titulo: 'var(--f-titulo)',
  cuerpo: 'var(--f-cuerpo)',
} as const;

// Marca del producto (NotionVan). El nombre del obrador que lo usa NO vive aquí:
// sale de `tenants.nombre` (ver `lib/marca.ts` y `auth/MarcaProvider.tsx`). La
// paleta tampoco: la pone el tema del obrador (lib/tema.ts).
export const MARCA = {
  producto: 'Traza',
} as const;

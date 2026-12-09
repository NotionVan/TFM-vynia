// Nombres y orden de las pestañas — ÚNICA fuente de verdad.
//
// La barra (components/Layout.tsx), los títulos de cada pantalla y la Ayuda
// leen de aquí. Si Javi o Elena no quieren los nombres nuevos, basta con
// revertir el commit que cambió ESTE fichero (o editar `nombre` a mano): la
// Ayuda y los títulos se actualizan solos.
//
// Orden = orden en la barra. Escritorio enseña las 9 secciones como pestañas
// (sin «Más»); móvil sigue con las marcadas `movil` + «Más», sin cambios.
export type ClaveSeccion =
  | 'hoy'
  | 'recepciones'
  | 'cierres'
  | 'controles'
  | 'incidencias'
  | 'lotes'
  | 'informes'
  | 'recetas'
  | 'catalogo';

export type Seccion = {
  clave: ClaveSeccion;
  ruta: string;
  nombre: string;
  /** Título grande de la pantalla */
  titulo: string;
  movil: boolean;
};

export const SECCIONES: Seccion[] = [
  { clave: 'hoy', ruta: '/', nombre: 'Hoy', titulo: 'Hoy', movil: true },
  { clave: 'recepciones', ruta: '/recepciones', nombre: 'Entradas', titulo: 'Entradas', movil: true },
  { clave: 'cierres', ruta: '/cierres', nombre: 'Producción', titulo: 'Producción', movil: true },
  { clave: 'controles', ruta: '/controles', nombre: 'Temperaturas', titulo: 'Temperaturas y cloro', movil: false },
  { clave: 'incidencias', ruta: '/incidencias', nombre: 'Incidencias', titulo: 'Incidencias del obrador', movil: false },
  { clave: 'lotes', ruta: '/lotes', nombre: 'Lotes', titulo: 'Lotes', movil: false },
  { clave: 'informes', ruta: '/informes', nombre: 'Informe', titulo: 'Informe del día', movil: true },
  { clave: 'recetas', ruta: '/recetas', nombre: 'Recetas', titulo: 'Recetas', movil: false },
  { clave: 'catalogo', ruta: '/catalogo', nombre: 'Catálogo', titulo: 'Catálogo', movil: false },
];

const POR_CLAVE = Object.fromEntries(SECCIONES.map((s) => [s.clave, s])) as Record<ClaveSeccion, Seccion>;

/** Nombre de la pestaña, p. ej. N('cierres') → «Producción». Úsalo en textos de interfaz. */
export function N(clave: ClaveSeccion): string {
  return POR_CLAVE[clave].nombre;
}

export function seccion(clave: ClaveSeccion): Seccion {
  return POR_CLAVE[clave];
}

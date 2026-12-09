// Filtros del Catálogo (rediseño v2): parseo de la URL, predicados puros y
// recuentos. Sin JSX ni llamadas de red — se puede comprobar a mano con
// `node`/`tsx` (ver encargo). Catalogo.tsx importa de aquí en vez de tener
// esta lógica inline, y BarraFiltros.tsx (presentación) recibe ya los datos
// calculados por estas funciones.

export type FiltroProductos = 'todos' | 'sin-receta' | 'receta-retirada';
export type FiltroEstadoIngrediente = 'todos' | 'sin-alergenos' | 'refrigerados';

export type Alergeno = { clave: string; nombre: string };

// Los 14 alérgenos del enum alergeno_ue (D18), en orden del anexo II del RGPD.
// Vivían inline en Catalogo.tsx; se mueven aquí porque los predicados de
// filtro los necesitan y así hay un solo sitio que los enumera.
export const ALERGENOS: Alergeno[] = [
  { clave: 'gluten', nombre: 'gluten' },
  { clave: 'crustaceos', nombre: 'crustáceos' },
  { clave: 'huevos', nombre: 'huevos' },
  { clave: 'pescado', nombre: 'pescado' },
  { clave: 'cacahuetes', nombre: 'cacahuetes' },
  { clave: 'soja', nombre: 'soja' },
  { clave: 'leche', nombre: 'leche' },
  { clave: 'frutos_de_cascara', nombre: 'frutos de cáscara' },
  { clave: 'apio', nombre: 'apio' },
  { clave: 'mostaza', nombre: 'mostaza' },
  { clave: 'sesamo', nombre: 'sésamo' },
  { clave: 'sulfitos', nombre: 'sulfitos' },
  { clave: 'altramuces', nombre: 'altramuces' },
  { clave: 'moluscos', nombre: 'moluscos' },
];
export const NOMBRE_ALERGENO: Record<string, string> = Object.fromEntries(
  ALERGENOS.map((a) => [a.clave, a.nombre]),
);
const CLAVES_ALERGENO = new Set(ALERGENOS.map((a) => a.clave));

// ---------------------------------------------------------------------------
// Parseo de la URL: valores desconocidos se ignoran sin romper (caen a
// 'todos' / se descartan de la lista de alérgenos).
// ---------------------------------------------------------------------------

export function parseFiltroProductos(sp: URLSearchParams): FiltroProductos {
  const v = sp.get('productos');
  return v === 'sin-receta' || v === 'receta-retirada' ? v : 'todos';
}

export function parseFiltroEstadoIngrediente(sp: URLSearchParams): FiltroEstadoIngrediente {
  const v = sp.get('ingredientes');
  return v === 'sin-alergenos' || v === 'refrigerados' ? v : 'todos';
}

export function parseAlergenosSeleccionados(sp: URLSearchParams): string[] {
  const v = sp.get('alergeno');
  if (!v) return [];
  return v.split(',').filter((c) => CLAVES_ALERGENO.has(c));
}

// ---------------------------------------------------------------------------
// Serialización a la URL: cada helper parte de los searchParams actuales (así
// no se pisan los de las otras secciones) y devuelve un URLSearchParams
// nuevo listo para `setSearchParams(nuevo, { replace: true })`.
// ---------------------------------------------------------------------------

export function conFiltroProductos(actuales: URLSearchParams, filtro: FiltroProductos): URLSearchParams {
  const sp = new URLSearchParams(actuales);
  if (filtro === 'todos') sp.delete('productos');
  else sp.set('productos', filtro);
  return sp;
}

export function conFiltroEstadoIngrediente(
  actuales: URLSearchParams,
  filtro: FiltroEstadoIngrediente,
): URLSearchParams {
  const sp = new URLSearchParams(actuales);
  if (filtro === 'todos') sp.delete('ingredientes');
  else sp.set('ingredientes', filtro);
  return sp;
}

export function conAlergenosSeleccionados(actuales: URLSearchParams, seleccionados: string[]): URLSearchParams {
  const sp = new URLSearchParams(actuales);
  if (seleccionados.length === 0) sp.delete('alergeno');
  else sp.set('alergeno', seleccionados.join(','));
  return sp;
}

// ---------------------------------------------------------------------------
// Predicados puros
// ---------------------------------------------------------------------------

/** `tieneMapeo` y `recetaVigente` se calculan fuera (dependen de `recetas`,
 * que vive en el estado del componente) y se pasan ya resueltos. */
export function pasaFiltroProducto(
  filtro: FiltroProductos,
  tieneMapeo: boolean,
  recetaVigente: boolean,
): boolean {
  switch (filtro) {
    case 'sin-receta':
      return !tieneMapeo;
    case 'receta-retirada':
      return tieneMapeo && !recetaVigente;
    default:
      return true;
  }
}

export function pasaFiltroEstadoIngrediente(
  filtro: FiltroEstadoIngrediente,
  ingrediente: { alergenos: string[]; refrigerado: boolean },
): boolean {
  switch (filtro) {
    case 'sin-alergenos':
      return ingrediente.alergenos.length === 0;
    case 'refrigerados':
      return ingrediente.refrigerado;
    default:
      return true;
  }
}

/** OR: pasa si el ingrediente contiene cualquiera de los alérgenos seleccionados. */
export function pasaFiltroAlergenos(seleccionados: string[], ingrediente: { alergenos: string[] }): boolean {
  if (seleccionados.length === 0) return true;
  return ingrediente.alergenos.some((a) => seleccionados.includes(a));
}

// ---------------------------------------------------------------------------
// Recuentos: SIEMPRE sobre la población total de la sección (todos los
// productos / todos los ingredientes), nunca sobre lo ya filtrado por
// búsqueda u otro filtro — mismo criterio que ya usaban los avisos de salud
// («Hay N productos sin receta»), extendido aquí a los contadores de los
// chips para que no cambien de significado según lo que el usuario tenga
// activo (decisión propia: el encargo lo fija explícito para Productos; se
// aplica igual a Ingredientes por consistencia con ese mismo criterio).
// ---------------------------------------------------------------------------

export function contarAlergenos(ingredientes: { alergenos: string[] }[]): Record<string, number> {
  const cuenta: Record<string, number> = {};
  for (const a of ALERGENOS) cuenta[a.clave] = 0;
  for (const ing of ingredientes) {
    for (const a of ing.alergenos) {
      if (cuenta[a] !== undefined) cuenta[a] += 1;
    }
  }
  return cuenta;
}

/** Solo los alérgenos que aparecen en al menos un ingrediente, en el orden del enum. */
export function alergenosPresentes(
  ingredientes: { alergenos: string[] }[],
): { clave: string; nombre: string; n: number }[] {
  const cuenta = contarAlergenos(ingredientes);
  return ALERGENOS.filter((a) => (cuenta[a.clave] ?? 0) > 0).map((a) => ({
    clave: a.clave,
    nombre: a.nombre,
    n: cuenta[a.clave] ?? 0,
  }));
}

// Periodos del histórico de Controles (VYNIA-GESTION-PEDIDOS-21).
//
// Elena: «las temperaturas no solo aparezcan los últimos 90 días, necesito ver
// el año completo y poder pasarlo a PDF para dárselo a la inspectora».
//
// Todo en fechas ISO (YYYY-MM-DD) y aritmética sobre los componentes: nada de
// `new Date().setDate()` ni `toISOString()` sobre la hora local, que dan el día
// de UTC y desplazan el rango entre medianoche y las 2:00 (T03 §7). «Hoy» es el
// de Madrid.

export type ClavePeriodo = '90d' | '12m' | `anio-${number}`;
export type Periodo = { clave: ClavePeriodo; etiqueta: string; desde: string; hasta: string };

const ZONA = 'Europe/Madrid';

/** Día de hoy EN EL OBRADOR (Europe/Madrid), en ISO. */
export function hoyMadrid(ahora: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA }).format(ahora);
}

function aEpoca(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) / 86400000);
}
function deEpoca(dias: number): string {
  return new Date(dias * 86400000).toISOString().slice(0, 10);
}

/** `iso` menos `n` días, sin pasar por la hora local. */
export function restarDias(iso: string, n: number): string {
  return deEpoca(aEpoca(iso) - n);
}

/** `iso` menos un año natural (29-feb → 28-feb del año anterior). */
function restarUnAnio(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const ultimo = new Date(Date.UTC((y ?? 1970) - 1, m ?? 1, 0)).getUTCDate();
  const dia = Math.min(d ?? 1, ultimo);
  return `${(y ?? 1970) - 1}-${String(m).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}

/**
 * Los periodos que ofrece la pantalla: 90 días (lo de siempre), los últimos
 * 12 meses, el año en curso y el anterior. El año en curso acaba HOY, no el
 * 31-dic: no hay registros del futuro.
 */
export function periodosDisponibles(hoy: string): Periodo[] {
  const anio = Number(hoy.slice(0, 4));
  return [
    { clave: '90d', etiqueta: 'Últimos 90 días', desde: restarDias(hoy, 90), hasta: hoy },
    { clave: '12m', etiqueta: 'Últimos 12 meses', desde: restarUnAnio(hoy), hasta: hoy },
    { clave: `anio-${anio}`, etiqueta: `Año ${anio}`, desde: `${anio}-01-01`, hasta: hoy },
    { clave: `anio-${anio - 1}`, etiqueta: `Año ${anio - 1}`, desde: `${anio - 1}-01-01`, hasta: `${anio - 1}-12-31` },
  ];
}

export function periodoDeClave(clave: string, hoy: string): Periodo {
  const todos = periodosDisponibles(hoy);
  return todos.find((p) => p.clave === clave) ?? todos[0]!;
}

/** Filas máximas que se piden por página. */
export const PAGINA = 1000;

// Rótulo de la cabecera del impreso: sale del registro vivo, no de un informe fijado.
export const ROTULO_NO_OFICIAL = 'Vista de consulta generada del registro en vivo. No válida como registro oficial.';

/**
 * Lee TODAS las filas de un rango por páginas con cursor sobre `id` (keyset),
 * no por desplazamiento: si alguien registra algo mientras se pagina, el
 * desplazamiento repetiría o se saltaría filas; el cursor no. Un año de
 * controles pasa de 1000 filas, y una lectura sin paginar se quedaría en
 * silencio con las primeras mientras el informe afirma ser del año entero.
 *
 * Termina SOLO cuando una página viene vacía: el servidor puede cortar por
 * debajo de PAGINA (`max_rows` menor), y una página corta no significa "fin".
 * `pedir(despuesDe)` devuelve hasta PAGINA filas con `id > despuesDe`, por id.
 */
export async function leerTodas<T extends { id: string }>(
  pedir: (despuesDe: string | null) => Promise<T[]>,
): Promise<T[]> {
  const todas: T[] = [];
  let cursor: string | null = null;
  for (;;) {
    const lote: T[] = await pedir(cursor);
    if (lote.length === 0) return todas;
    todas.push(...lote);
    cursor = lote[lote.length - 1]!.id;
  }
}

/** Todas las fechas ISO de `desde` a `hasta` inclusive, de antigua a reciente. */
export function fechasDelPeriodo(desde: string, hasta: string): string[] {
  const out: string[] = [];
  for (let e = aEpoca(desde); e <= aEpoca(hasta); e++) out.push(deEpoca(e));
  return out;
}

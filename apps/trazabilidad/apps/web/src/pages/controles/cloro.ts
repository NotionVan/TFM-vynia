// Datos de la toma de agua del cloro (046): hora de la toma + examen
// organoléptico. Funciones puras, sin React ni Supabase, para poder probarlas
// con `node --test` (ver scripts/probar-cloro-incidencias.mjs).
//
// Petición de Elena (VYNIA-GESTION-PEDIDOS-22): «una casilla para la hora de
// la toma del agua y otra para el examen organoléptico».

export type Examen = 'conforme' | 'no_conforme';

export const EXAMENES: { valor: Examen; etiqueta: string }[] = [
  { valor: 'conforme', etiqueta: 'Conforme' },
  { valor: 'no_conforme', etiqueta: 'No conforme' },
];

/** `09:30:00` (lo que devuelve Postgres) → `09:30`. null/vacío → null. */
export function horaCorta(hora: string | null | undefined): string | null {
  if (!hora) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(hora);
  if (!m) return null;
  return `${m[1]!.padStart(2, '0')}:${m[2]}`;
}

export function etiquetaExamen(examen: string | null | undefined): string | null {
  if (examen === 'conforme') return 'conforme';
  if (examen === 'no_conforme') return 'NO conforme';
  return null;
}

/**
 * Texto de lo anotado junto al cloro, para la columna de observaciones y el
 * impreso: «toma a las 09:30 · examen organoléptico: conforme». Sin ninguno de
 * los dos datos devuelve null (un hueco es un hueco: no se escribe «—» como si
 * fuera un dato).
 */
export function textoToma(hora: string | null | undefined, examen: string | null | undefined): string | null {
  const partes: string[] = [];
  const h = horaCorta(hora);
  if (h) partes.push(`toma a las ${h}`);
  const e = etiquetaExamen(examen);
  if (e) partes.push(`examen organoléptico: ${e}`);
  return partes.length ? partes.join(' · ') : null;
}

/**
 * Validación del formulario ANTES de llamar a la RPC (la BD la repite: esto
 * solo ahorra un viaje y da el mensaje en cristiano).
 * Devuelve el mensaje de error o null si todo bien.
 */
export function errorDeToma(args: {
  hayCloro: boolean;
  hora: string;
  examen: string;
  observaciones: string;
}): string | null {
  const hayExtras = args.hora.trim() !== '' || args.examen !== '';
  if (hayExtras && !args.hayCloro) {
    return 'La hora de la toma y el examen organoléptico van con la medición de cloro: escribe también el cloro.';
  }
  if (args.hora.trim() !== '' && !/^\d{2}:\d{2}$/.test(args.hora.trim())) {
    return 'La hora de la toma no es válida. Escríbela así: 09:30.';
  }
  if (args.examen === 'no_conforme' && args.observaciones.trim() === '') {
    return 'Si el examen organoléptico no es conforme, cuenta qué pasa en Observaciones.';
  }
  return null;
}

// Fechas EN PANTALLA: siempre DD-MM-YYYY (petición de Javi, deuda n.º 21).
// Único sitio donde se formatea una fecha para enseñarla. Los valores que van
// a la BD o a un <input type="date"> siguen en ISO (YYYY-MM-DD): esto es solo
// presentación.
const ZONA = 'Europe/Madrid';

function partes(d: Date, conHora: boolean): string {
  const f = new Intl.DateTimeFormat('es-ES', {
    timeZone: ZONA,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    ...(conHora ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
  }).formatToParts(d);
  const v = (t: string) => f.find((p) => p.type === t)?.value ?? '';
  const fecha = `${v('day')}-${v('month')}-${v('year')}`;
  return conHora ? `${fecha} ${v('hour')}:${v('minute')}` : fecha;
}

/** '2026-09-21' o un timestamp ISO → '21-09-2026'. Vacío o ilegible → '—'. */
export function fechaDMY(valor: string | Date | null | undefined): string {
  if (!valor) return '—';
  if (typeof valor === 'string') {
    // Fecha pura: se reordena SIN pasar por Date (evita el salto de día por huso)
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor);
    if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  }
  const d = valor instanceof Date ? valor : new Date(valor);
  return Number.isNaN(d.getTime()) ? '—' : partes(d, false);
}

/** Timestamp → '21-09-2026 18:45' en hora de Madrid. */
export function fechaHoraDMY(valor: string | Date | null | undefined): string {
  if (!valor) return '—';
  const d = valor instanceof Date ? valor : new Date(valor);
  return Number.isNaN(d.getTime()) ? '—' : partes(d, true);
}

/** 'lunes, 21-09-2026' */
export function fechaLargaDMY(valor: string | Date): string {
  const d = valor instanceof Date ? valor : new Date(/^\d{4}-\d{2}-\d{2}$/.test(valor) ? `${valor}T12:00:00` : valor);
  if (Number.isNaN(d.getTime())) return '—';
  const dia = new Intl.DateTimeFormat('es-ES', { timeZone: ZONA, weekday: 'long' }).format(d);
  return `${dia}, ${partes(d, false)}`;
}

/**
 * 'DD-MM-YYYY' (lo que teclea Elena) → '2026-09-22' (ISO, lo que espera la
 * BD). Usado por components/ui/FechaInput.tsx al validar en el blur.
 * null si el formato no cuadra O la fecha no existe (31-02-2026, 31-04-2026…):
 * se calcula el último día real del mes con new Date(año, mes, 0) — es
 * aritmética de calendario (no un instante), así que no le afecta el huso.
 */
export function parsearDMY(texto: string): string | null {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(texto.trim());
  if (!m) return null;
  // noUncheckedIndexedAccess trata RegExpExecArray como string[] genérico
  // (no infiere que estos 3 grupos siempre están si `m` no es null), de ahí
  // el fallback — el regex garantiza que nunca se usa de verdad.
  const ddTxt = m[1] ?? '';
  const mmTxt = m[2] ?? '';
  const yyyyTxt = m[3] ?? '';
  const dd = Number(ddTxt);
  const mm = Number(mmTxt);
  const yyyy = Number(yyyyTxt);
  if (mm < 1 || mm > 12) return null;
  const diasEnMes = new Date(yyyy, mm, 0).getDate();
  if (dd < 1 || dd > diasEnMes) return null;
  return `${yyyyTxt}-${mmTxt}-${ddTxt}`;
}

/**
 * Una caducidad ANTERIOR a la fecha en que la mercancía entró en el obrador
 * es casi siempre una errata de mes o de año al teclear la etiqueta, no un
 * producto que llegó caducado. Petición de Elena (Sentry
 * VYNIA-GESTION-PEDIDOS-1J, 15-oct-2026): *«necesito que salga un aviso
 * cuando al hacer alguna entrada de ingredientes de proveedores, ponga una
 * fecha de caducidad anterior a la fecha de entrada»*.
 *
 * No es hipotético: el 16-oct-2026 había 4 lotes vivos así en la pantalla de
 * Lotes, y en dos el propio nº de lote delata el año bueno («07/2027» con
 * caducidad puesta en 2026). Uno de ellos estaba ABIERTO, o sea en uso con
 * una fecha de compliance falsa. (La consulta cruda daba 5; el quinto, la
 * miel «220726», tiene la línea anulada desde el 15-oct y la pantalla filtra
 * `anulada_en is null`, así que no se ve. Medir sin el filtro del consumidor
 * cuenta de más: la cifra buena es 4.)
 *
 * Compara solo fechas puras ISO (YYYY-MM-DD), que es como viajan `caducidad`
 * y `recepciones.fecha`: comparar las cadenas es exacto y no pasa por `Date`,
 * así que ningún huso puede correr un día. Cualquier valor ausente o con otro
 * formato devuelve `false` — sin fecha de entrada no hay nada que comparar
 * (128 de las 385 líneas de producción no la tienen), y un aviso inventado
 * sobre un dato que no existe se aprende a ignorar.
 */
const FECHA_ISO = /^\d{4}-\d{2}-\d{2}$/;

export function caducidadAntesDeEntrada(
  caducidad: string | null | undefined,
  fechaEntrada: string | null | undefined,
): boolean {
  if (!caducidad || !fechaEntrada) return false;
  if (!FECHA_ISO.test(caducidad) || !FECHA_ISO.test(fechaEntrada)) return false;
  return caducidad < fechaEntrada;
}

/**
 * El mismo juicio, ya escrito para que lo lea Elena: nombra el dato con el
 * que choca y le dice dónde mirar («el mes y el año» son sus palabras), sin
 * afirmar que esté mal — puede ser un producto fresco que de verdad llegó
 * pasado, y eso lo decide ella. `null` cuando no hay nada que avisar, para
 * que el caller pueda pintarlo o no sin repetir la condición.
 */
export function avisoCaducidadAntesDeEntrada(
  caducidad: string | null | undefined,
  fechaEntrada: string | null | undefined,
): string | null {
  if (!caducidadAntesDeEntrada(caducidad, fechaEntrada)) return null;
  return `Caduca antes de entrar en el obrador (entró el ${fechaDMY(fechaEntrada)}). Comprueba el mes y el año.`;
}

// El mismo rango que valida `caducidad_fuera_de_rango` en la BD (migración 034,
// `20261017125000_endurecer_corregir_linea_recepcion.sql`): ±10 años sobre hoy.
// Vive aquí para que la pantalla pueda avisar EN el campo en vez de dejar que el
// rechazo llegue después de pulsar — que es el fallo que la propia migración
// declara inaceptable. Si se cambia el rango en la BD, se cambia aquí.
export const LIMITE_CADUCIDAD = {
  get min(): string {
    const d = new Date();
    d.setFullYear(d.getFullYear() - 10);
    return d.toISOString().slice(0, 10);
  },
  get max(): string {
    const d = new Date();
    d.setFullYear(d.getFullYear() + 10);
    return d.toISOString().slice(0, 10);
  },
};

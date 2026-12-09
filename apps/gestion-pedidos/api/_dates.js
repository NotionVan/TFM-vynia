// ─── Helpers de fecha puros (sin dependencias) ───
//
// Fuente ÚNICA de addDays. Antes estaba triplicado: _queries.js (robusto),
// _sumup.js (`addDaysISO`, copia byte-a-byte) y produccion.js (aritmética en
// hora LOCAL → off-by-one en cualquier runtime detrás de UTC; funcionaba solo
// porque Vercel corre en UTC — justo el patrón que el proyecto prohíbe con
// `fmt.localISO`). Prefijo `_` → no cuenta como función serverless.

// Suma n días a una fecha YYYY-MM-DD y devuelve YYYY-MM-DD. Ancla a mediodía UTC
// para ser inmune al cambio de hora (DST) y a la zona horaria del runtime.
export function addDays(iso, n) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// true si `s` es una fecha de calendario real en YYYY-MM-DD. La regex sola no
// basta: `new Date("2026-02-31T12:00:00Z")` no falla, salta al 3 de marzo; por
// eso se compara la ida y vuelta. Sin esta puerta, una fecha mal formada en la
// query llegaba a addDays y salía como RangeError → 500 (Sentry
// VYNIA-GESTION-PEDIDOS-X, FIX-100).
export function esFechaValida(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// Nº de días entre dos fechas YYYY-MM-DD (hasta − desde). Ancla a mediodía UTC.
// Usado para capar rangos de consulta y evitar timeouts (full-scans dentro del
// webhook de 60s / el loop del agente analista).
export function diasEntre(desde, hasta) {
  const a = Date.parse(`${desde}T12:00:00Z`);
  const b = Date.parse(`${hasta}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
  return Math.round((b - a) / 86400000);
}

// ─── Resolución determinista de "día de la semana" ───
//
// Bug real (2026-07-12, pedido de Raquel Almeida): al pedirle al LLM que
// calcule ÉL MISMO la fecha absoluta de un día de la semana ("el viernes"),
// se equivocó en la aritmética (viernes 17-jul → sábado 18-jul). Igual que
// con addDays, la fuente única para esto es el CÓDIGO, no el modelo: estas
// funciones dan al prompt una tabla de hechos (grounding) para que el LLM
// solo tenga que COPIAR, y permiten corregir en servidor si aun así falla.

const DIAS_SEMANA = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];

function sinAcentos(s) {
  return String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

// Índice 0(domingo)-6(sábado) del día de semana en Europe/Madrid para una
// fecha YYYY-MM-DD. Ancla a mediodía UTC, igual que addDays (inmune a DST).
export function weekdayIndexMadrid(iso) {
  const nombre = new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", weekday: "long" })
    .format(new Date(`${iso}T12:00:00Z`));
  return DIAS_SEMANA.indexOf(sinAcentos(nombre));
}

// Nombre de día ("viernes", "Viernes", abreviatura "vie"...) → índice 0-6, o
// null si no matchea ninguno. Tolerante a acentos/mayúsculas.
export function parseNombreDia(texto) {
  if (!texto) return null;
  const t = sinAcentos(texto);
  if (!t) return null;
  const i = DIAS_SEMANA.findIndex((d) => d === t || (t.length >= 3 && d.startsWith(t.slice(0, 3))));
  return i === -1 ? null : i;
}

// Próxima fecha (YYYY-MM-DD, >= desde) cuyo día de semana sea `diaIdx`
// (0=domingo…6=sábado). Si `desde` YA es ese día, devuelve `desde` — "el
// viernes" dicho un viernes se entiende como hoy, no como dentro de 7 días.
export function proximoDiaSemana(desde, diaIdx) {
  const actual = weekdayIndexMadrid(desde);
  if (actual === -1 || diaIdx < 0 || diaIdx > 6) return desde;
  const delta = (diaIdx - actual + 7) % 7;
  return addDays(desde, delta);
}

// Tabla de los próximos `dias` (por defecto 8) con su día de semana, lista
// para inyectar en el prompt como HECHOS — el LLM copia en vez de calcular,
// que es la causa raíz del bug (aritmética de calendario en un LLM no es
// fiable al 100%, con cualquier modelo).
export function tablaDiasProximos(desde, dias = 8) {
  const filas = [];
  for (let i = 0; i < dias; i++) {
    const fecha = addDays(desde, i);
    const nombreDia = DIAS_SEMANA[weekdayIndexMadrid(fecha)];
    const etiqueta = i === 0 ? " (hoy)" : i === 1 ? " (mañana)" : i === 2 ? " (pasado mañana)" : "";
    filas.push(`${nombreDia}${etiqueta}: ${fecha}`);
  }
  return filas.join("\n");
}

// ─── FEAT-99: proximo pase del triaje automatico de Sentry ───
//
// La rutina cloud «Triaje Sentry (horario)» del cerebro de operaciones mira Sentry a HH:10
// UTC, de 05:10 a 19:10 UTC (cron `10 5-19 * * *`). Esa rutina NO vive en este
// repo: si su cron cambia, hay que cambiar estas dos constantes (y el test).
// Se usan para decirle a Elena, en el acuse de `/fallo`, cuando lo va a mirar
// el sistema — sin prometer nada que el cron no cumpla.
export const TRIAJE_CRON = "10 5-19 * * *";
export const TRIAJE_MINUTO_UTC = 10;
export const TRIAJE_HORA_UTC_PRIMERA = 5;
export const TRIAJE_HORA_UTC_ULTIMA = 19;

const FMT_MADRID_HM = new Intl.DateTimeFormat("es-ES", {
  timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const FMT_MADRID_DIA = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit",
});

/**
 * Siguiente pase ESTRICTAMENTE posterior a `ahora`. Puro y testeable.
 * Devuelve `{ fecha: Date, hora: "HH:MM" (Madrid), manana: boolean }`;
 * `manana` = el pase cae en un dia de calendario de Madrid distinto al de
 * `ahora` (cubre el cambio de hora: se compara el dia en Madrid, no UTC).
 */
export function proximoPaseTriaje(ahora = new Date()) {
  const t = ahora.getTime();
  let pase = null;
  for (let d = 0; d <= 1 && !pase; d += 1) {
    for (let h = TRIAJE_HORA_UTC_PRIMERA; h <= TRIAJE_HORA_UTC_ULTIMA; h += 1) {
      const c = Date.UTC(ahora.getUTCFullYear(), ahora.getUTCMonth(), ahora.getUTCDate() + d, h, TRIAJE_MINUTO_UTC, 0, 0);
      if (c > t) { pase = new Date(c); break; }
    }
  }
  return {
    fecha: pase,
    hora: FMT_MADRID_HM.format(pase),
    manana: FMT_MADRID_DIA.format(pase) !== FMT_MADRID_DIA.format(ahora),
  };
}

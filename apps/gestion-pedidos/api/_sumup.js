// ─── Lectura del TPV SumUp: "pulso de caja del día" (FEAT-74) ───
//
// Caso de uso ÚNICO y limpio: total BRUTO cobrado en el terminal SumUp de un día
// (dato complementario en el brief matinal y en el bot). NO intenta separar
// mostrador de encargo: la API de SumUp no expone ningún identificador de pedido
// en las transacciones, así que un encargo pagado con tarjeta aparece igual que
// una venta de mostrador. Por eso este número se etiqueta SIEMPRE como "bruto del
// terminal" y nunca se suma a la facturación de encargos de Notion (sería doble
// conteo). Ver INVESTIGACIONES_HECHAS/2026-03-06_sumup-api.md.
//
// Auth: API key estática (Settings → For Developers → Toolkit → API Keys) en la
// env var SUMUP_API_KEY, pasada como `Authorization: Bearer`. El merchant_code se
// resuelve solo desde /v0.1/me (cacheado en la instancia warm).
//
// Degradación graceful (patrón _notify.js): si falta la key o SumUp falla,
// devuelve null y el consumidor omite la línea — nunca rompe el brief ni el bot.
// Prefijo `_` → no cuenta como función serverless.

import { addDays } from "./_dates.js";
import { logError } from "./_notion.js";

const SUMUP_BASE = "https://api.sumup.com";

// Offset de Europe/Madrid (en minutos) EN un instante dado. "GMT+2"→120, "GMT+1"→60.
// Lógica única compartida por las dos variantes de abajo (antes duplicada).
function parseMadridOffset(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Madrid", timeZoneName: "shortOffset",
  }).formatToParts(date);
  const tzn = parts.find(p => p.type === "timeZoneName")?.value || "GMT+0";
  const m = /GMT([+-]?\d{1,2})(?::(\d{2}))?/.exec(tzn);
  if (!m) return 0;
  const h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  return h * 60 + (h < 0 ? -min : min);
}
// A mediodía de la fecha (evita la hora ambigua del DST). Exportada (usada en tests).
export const madridOffsetMin = (fechaISO) => parseMadridOffset(new Date(`${fechaISO}T12:00:00Z`));
// EN un instante concreto — necesario para los 2 días de cambio de hora, donde
// la medianoche y el mediodía difieren.
const madridOffsetAt = (ms) => parseMadridOffset(new Date(ms));

// Medianoche local de Madrid de una fecha, como instante UTC (ms). Resuelve el
// offset EN la propia medianoche (2 iteraciones convergen) — así acierta también
// los días de cambio de hora, donde medir el offset a mediodía fallaba 1h.
function madridMidnightUTC(fechaISO) {
  const naive = Date.parse(`${fechaISO}T00:00:00Z`); // medianoche local como si fuera UTC
  let utc = naive - madridOffsetAt(naive) * 60000;
  utc = naive - madridOffsetAt(utc) * 60000;         // refinar con el instante estimado
  return utc;
}

// Límites [inicio, fin) del día natural de Madrid como instantes UTC ISO.
// `end` = medianoche local del día SIGUIENTE (NO start+24h): un día de cambio de
// hora tiene 23h o 25h, y start+24h se saldría/quedaría corto.
export function madridDayRangeUTC(fechaISO) {
  return {
    start: new Date(madridMidnightUTC(fechaISO)).toISOString(),
    end: new Date(madridMidnightUTC(addDays(fechaISO, 1))).toISOString(),
  };
}

let _merchantCode = null;
// Sólo para tests: olvida el merchant_code cacheado en la instancia warm.
export function __resetSumupCache() { _merchantCode = null; }

async function sumupFetch(path, timeoutMs) {
  const key = process.env.SUMUP_API_KEY;
  if (!key) return { _noKey: true };
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(path.startsWith("http") ? path : `${SUMUP_BASE}${path}`, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error(`SumUp ${resp.status} en ${path.replace(/\?.*$/, "")}`);
    return resp.json();
  } finally {
    clearTimeout(t);
  }
}

async function getMerchantCode(timeoutMs) {
  if (_merchantCode) return _merchantCode;
  const me = await sumupFetch("/v0.1/me", timeoutMs);
  if (me?._noKey) return null;
  _merchantCode = me?.merchant_profile?.merchant_code || null;
  return _merchantCode;
}

// ─── Núcleo: agrega la caja entre dos instantes UTC [startMs, endMs) ───
//
// Devuelve { total, count, refunds, currency } (o lanza). Reutilizado por
// cajaSumUp (un día) y cajaSumUpRango (mes/semana). Los agregados se calculan
// SIEMPRE en código (regla del proyecto), nunca los infiere un modelo.
//   total   = suma de cobros PAYMENT (SUCCESSFUL o REFUNDED)
//   count   = nº de esos cobros
//   refunds = suma de REFUND + CHARGE_BACK (informativo; neto = total − refunds)
async function aggregateCaja(code, startMs, endMs, { timeoutMs, limitPerPage, capPages }) {
  const base = `/v2.1/merchants/${code}/transactions/history`;
  const startISO = new Date(startMs).toISOString();
  const endISO = new Date(endMs).toISOString();
  let url = `${base}?oldest_time=${encodeURIComponent(startISO)}&newest_time=${encodeURIComponent(endISO)}&limit=${limitPerPage}`;

  let total = 0, count = 0, refunds = 0, currency = "EUR", pages = 0;
  while (url && pages < capPages) {
    const data = await sumupFetch(url, timeoutMs);
    if (data?._noKey) return null;
    const items = data?.items || [];
    for (const t of items) {
      // Defensa: filtra por timestamp en código. El cursor de paginación de
      // SumUp (oldest_ref) NO reenvía oldest_time/newest_time, así que
      // garantizamos la ventana aquí aunque una página traiga de más.
      const ts = Date.parse(t.timestamp);
      if (Number.isFinite(ts) && (ts < startMs || ts >= endMs)) continue;
      if (t.currency) currency = t.currency;
      const amt = Number(t.amount) || 0;
      // Agregado por TYPE (modelo real de SumUp, verificado contra su OpenAPI):
      //  - PAYMENT: entró en caja. Cuenta si SUCCESSFUL o REFUNDED (un pago
      //    parcialmente devuelto conserva type PAYMENT y su amount es el ORIGINAL
      //    cobrado; la parte devuelta llega como item REFUND aparte, ver abajo).
      //  - REFUND: salió de caja → refunds.
      //  - CHARGE_BACK (contracargo por disputa): salida → refunds, NUNCA venta.
      //  Antes se agrupaba por status ("REFUNDED"→refund) lo que (a) sacaba el
      //  pago original ENTERO en devoluciones parciales y (b) sumaba los
      //  contracargos como ventas. (FIX-58, review adversarial)
      if (t.type === "REFUND" || t.type === "CHARGE_BACK") { refunds += amt; continue; }
      if (t.type && t.type !== "PAYMENT") continue; // otros tipos: no son caja
      if (t.status === "SUCCESSFUL" || t.status === "REFUNDED") { total += amt; count++; }
      // FAILED / PENDING / CANCELLED → ni entró ni salió, se ignora
    }
    // Paginación: OJO — el `href` del rel "next" de SumUp NO es una URL, es un
    // QUERY STRING PARCIAL (ej. "limit=100&merchant_code=..&oldest_ref=..&order=
    // ascending"), verificado contra la API real 2026-07-05. Hay que reconstruir
    // la ruta completa; concatenarlo a secas daba "api.sumup.comlimit=.." (roto).
    const nextHref = (data?.links || []).find(l => (l.rel || l.type) === "next")?.href;
    if (!nextHref) url = null;
    else if (/^https?:\/\//.test(nextHref)) url = nextHref;   // por si alguna vez es absoluto
    else if (nextHref.startsWith("/")) url = nextHref;        // path relativo
    else url = `${base}?${nextHref.replace(/^\?/, "")}`;       // query string parcial (caso real)
    pages++;
  }
  // No silenciar un truncado: que quede en los logs y no como total completo.
  // FIX-85: un total parcial devuelto como completo es un dato falso en el brief — a Sentry.
  if (url) logError("sumup.pagination_cap", new Error(`cap de ${pages} paginas alcanzado`), { startISO, endISO, pages });

  return {
    total: Math.round(total * 100) / 100,
    count,
    refunds: Math.round(refunds * 100) / 100,
    currency,
  };
}

// ─── Caja del mostrador de un DÍA ───
// Devuelve { fecha, total, count, refunds, currency } o null (sin key / error).
export async function cajaSumUp(fechaISO, { timeoutMs = 7000, limitPerPage = 100 } = {}) {
  if (!process.env.SUMUP_API_KEY) return null;
  try {
    const code = await getMerchantCode(timeoutMs);
    if (!code) return null;
    const { start, end } = madridDayRangeUTC(fechaISO);
    const r = await aggregateCaja(code, Date.parse(start), Date.parse(end), { timeoutMs, limitPerPage, capPages: 30 });
    return r && { fecha: fechaISO, ...r };
  } catch (e) {
    logError("sumup.error", e, { fecha: fechaISO });
    return null;
  }
}

// ─── Caja del mostrador de un RANGO (mes, semana, "del X al Y"), ambos inclusive ───
// Devuelve { desde, hasta, total, count, refunds, currency } o null. Timeout y
// cap de páginas más altos: un mes puede tener varios cientos de cobros.
export async function cajaSumUpRango(desdeISO, hastaISO, { timeoutMs = 9000, limitPerPage = 100 } = {}) {
  if (!process.env.SUMUP_API_KEY) return null;
  try {
    const code = await getMerchantCode(timeoutMs);
    if (!code) return null;
    const startMs = madridMidnightUTC(desdeISO);
    const endMs = madridMidnightUTC(addDays(hastaISO, 1)); // fin exclusivo = medianoche del día siguiente
    const r = await aggregateCaja(code, startMs, endMs, { timeoutMs, limitPerPage, capPages: 120 });
    return r && { desde: desdeISO, hasta: hastaISO, ...r };
  } catch (e) {
    logError("sumup.error", e, { desde: desdeISO, hasta: hastaISO });
    return null;
  }
}

// ─── Medición de los pedidos que Miga propone (FEAT-98, paso 1) ───
//
// Pregunta que tiene que poder responderse: «de N pantallazos esta semana,
// cuántos acabaron con Elena tecleando, y por qué». Hasta ahora no quedaba
// rastro: el pedido a medias vivía en el mensaje del bot y en la memoria warm
// de la lambda, y si Elena no contestaba desaparecía sin dejar huella.
//
// Cada paso de un borrador (id `_d`, ver _bot-borrador.js) deja UN evento
// pequeño en Vercel Blob:
//   inicio      el bot empieza a montar un pedido (origen captura|texto|voz)
//   pregunta    el bot pregunta algo (motivo producto|cantidad|cliente|productos|fecha)
//   respuesta   llega la respuesta (via boton|texto|voz)
//   tarjeta     el pedido queda completo, a falta de ✅
//   correccion  ✏️ Corregir: más, menos, quitar, producto, fecha
//   creado / descartado / fallo
// «Abandonado» no se escribe: es un borrador sin creado ni descartado cuyo
// último evento tiene más de X horas — lo calcula resumirBorradores.
//
// Por qué Blob y no una tabla (decisión de menor riesgo, 24-sep-2026): el
// store privado ya existe (`BLOB_READ_WRITE_TOKEN`, el de los backups) y no
// hace falta migración, ni credencial nueva, ni escribir en las BDs de Notion.
// Prefijo propio `bot-pedidos/` — el backup lista y poda solo `backups/`.
//
// Datos personales: allow-list de campos — ni nombre, ni teléfono, ni notas
// del cliente. Lo único libre es lo que la clienta pidió y el catálogo no
// reconoció (hasta 5 literales de 40 caracteres): es justo el «por qué» que
// hace falta para arreglar el catálogo o los alias. Es texto pasado por el
// modelo, así que puede colarse algo raro: los literales con 6 o más dígitos
// (un teléfono leído como producto) no se guardan. Un nombre suelto dentro de
// un literal no se puede filtrar — el store es privado y no tiene poda (ver
// CLAUDE.md, FEAT-98).
//
// Nunca rompe el flujo: sin token es un no-op (aviso una vez por instancia),
// y un fallo de escritura va a logError → Sentry (una medición rota que no
// avisa da calma falsa, lección FIX-85) pero jamás llega a Elena.

import { put } from "@vercel/blob";
import { waitUntil } from "@vercel/functions";
import { logError } from "./_notion.js";

export const PREFIJO_EVENTOS = "bot-pedidos/eventos/";
export const TIPOS_EVENTO = new Set(["inicio", "pregunta", "respuesta", "tarjeta", "correccion", "creado", "descartado", "fallo"]);
const TEXTO_CORTO = /^[a-z_]{1,24}$/;
const RX_ID = /^[a-f0-9]{6,16}$/;

function fechaMadrid(date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(date);
}

// Evento saneado por allow-list. Cualquier campo que no esté aquí —cliente,
// telefono, notas…— no se escribe aunque el llamante lo pase. null = no válido.
export function construirEvento(ev, now = new Date()) {
  if (!ev || !TIPOS_EVENTO.has(ev.tipo) || !RX_ID.test(String(ev.d || ""))) return null;
  const out = { v: 1, d: ev.d, tipo: ev.tipo, ts: now.toISOString() };
  for (const k of ["origen", "motivo", "via", "quien", "cambio"]) {
    if (typeof ev[k] === "string" && TEXTO_CORTO.test(ev[k])) out[k] = ev[k];
  }
  for (const k of ["n_lineas", "n_desconocidos", "n_creadas", "n_fallidas"]) {
    if (Number.isInteger(ev[k]) && ev[k] >= 0 && ev[k] < 1000) out[k] = ev[k];
  }
  if (ev.sin_borrador === true) out.sin_borrador = true;
  // Texto libre de la clienta pasado por el modelo: puede traer un teléfono mal
  // leído como producto, con o sin espacios («600 00 00 01»). Los que llevan 6
  // o más dígitos EN TOTAL no se guardan (ningún producto del catálogo pasa de 4).
  if (Array.isArray(ev.desconocidos)) {
    const lits = ev.desconocidos.map((t) => String(t))
      .filter((t) => t && (t.match(/\d/g) || []).length < 6)
      .map((t) => t.slice(0, 40)).slice(0, 5);
    if (lits.length) out.desconocidos = lits;
  }
  return out;
}

export function rutaEvento(e) {
  const ts = e.ts.replace(/[-:.]/g, "");
  const rnd = Math.random().toString(36).slice(2, 6);
  return `${PREFIJO_EVENTOS}${fechaMadrid(new Date(e.ts))}/${e.d}/${ts}-${e.tipo}-${rnd}.json`;
}

let _avisadoSinToken = false;

// Fire-and-forget: devuelve una promesa que NUNCA rechaza ({ok, reason}) y la
// registra en waitUntil para que Vercel no congele la función antes de subir.
// `putFn` inyectable para tests.
export function anotarEvento(ev, { putFn = put, now = new Date() } = {}) {
  const e = construirEvento(ev, now);
  if (!e) return Promise.resolve({ ok: false, reason: "invalido" });
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    if (!_avisadoSinToken) {
      _avisadoSinToken = true;
      console.warn(JSON.stringify({ event: "bot.metrica_sin_token" }));
    }
    return Promise.resolve({ ok: false, reason: "sin-token" });
  }
  const p = Promise.resolve()
    .then(() => putFn(rutaEvento(e), JSON.stringify(e), {
      access: "private", contentType: "application/json", addRandomSuffix: false,
    }))
    .then(() => ({ ok: true }), (err) => {
      logError("bot.metrica_fallo", err, { tipo: e.tipo });
      return { ok: false, reason: "put" };
    });
  try { waitUntil(p); } catch { /* fuera de Vercel */ }
  return p;
}

// ─── Lectura: de eventos sueltos al desenlace de cada borrador ───

// fallido = el ✅ se pulsó y Notion falló (sin creado después); sin_borrador =
// del primer mensaje no se sacó nada que arrastrar (ni cliente, ni teléfono,
// ni productos): no es un abandono de Elena.
export const DESENLACES = ["creado_a_la_primera", "creado_tras_preguntas", "creado_corregido", "descartado", "fallido", "abandonado", "sin_borrador", "en_curso"];

function cuenta(obj, k) { if (k) obj[k] = (obj[k] || 0) + 1; }

// Agrupa por borrador y clasifica. «Elena tecleó» = alguna respuesta por
// texto (la voz se cuenta aparte: no es teclear, pero tampoco es un toque).
// `origen` filtra (p.ej. "captura" para contar solo pantallazos).
export function resumirBorradores(eventos, { ahora = Date.now(), abandonoHoras = 24, origen = null } = {}) {
  const porBorrador = new Map();
  for (const e of eventos || []) {
    if (!e?.d || !TIPOS_EVENTO.has(e.tipo)) continue;
    if (!porBorrador.has(e.d)) porBorrador.set(e.d, []);
    porBorrador.get(e.d).push(e);
  }
  const res = {
    total: 0, desenlaces: Object.fromEntries(DESENLACES.map((k) => [k, 0])),
    con_tecleo: 0, con_voz: 0, solo_botones: 0, creados_con_fallos: 0,
    preguntas_por_motivo: {}, tecleo_por_motivo: {}, tecleo_por_quien: {}, abandonado_en: {},
    desconocidos: [], borradores: [],
  };
  const literales = new Map();
  for (const [d, evs] of porBorrador) {
    evs.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    const o = evs.find((e) => e.tipo === "inicio")?.origen || null;
    if (origen && o !== origen) continue;
    const preguntas = evs.filter((e) => e.tipo === "pregunta");
    const respuestas = evs.filter((e) => e.tipo === "respuesta");
    const correcciones = evs.filter((e) => e.tipo === "correccion").length;
    // Teclear = contestar O corregir escribiendo (la fecha de «✏️ Corregir» o
    // el producto de una línea pueden ir por texto).
    const tecleo = evs.filter((e) => (e.tipo === "respuesta" || e.tipo === "correccion") && e.via === "texto");
    const voz = evs.some((e) => (e.tipo === "respuesta" || e.tipo === "correccion") && e.via === "voz");
    const ultimo = evs[evs.length - 1];
    let desenlace;
    if (evs.some((e) => e.tipo === "creado")) {
      desenlace = correcciones ? "creado_corregido" : preguntas.length ? "creado_tras_preguntas" : "creado_a_la_primera";
    } else if (evs.some((e) => e.tipo === "descartado")) {
      desenlace = "descartado";
    } else if (ultimo.tipo === "fallo") {
      desenlace = "fallido";
    } else if (preguntas.length && preguntas.every((p) => p.sin_borrador)) {
      desenlace = "sin_borrador";
    } else {
      desenlace = ahora - Date.parse(ultimo.ts) > abandonoHoras * 3600e3 ? "abandonado" : "en_curso";
    }
    let abandonadoEn = null;
    if (desenlace === "abandonado") {
      const ultPregunta = [...preguntas].pop();
      const ultTarjeta = [...evs].reverse().find((e) => e.tipo === "tarjeta");
      abandonadoEn = ultTarjeta && (!ultPregunta || ultTarjeta.ts >= ultPregunta.ts) ? "tarjeta" : (ultPregunta?.motivo || "desconocido");
      cuenta(res.abandonado_en, abandonadoEn);
    }
    res.total++;
    res.desenlaces[desenlace]++;
    // Revisión (2.ª pasada): «creado» con líneas que Notion no guardó no es un
    // pedido bien hecho a la primera — se cuenta aparte para no maquillarlo.
    if (evs.some((e) => e.tipo === "creado" && e.n_fallidas > 0)) res.creados_con_fallos++;
    if (tecleo.length) res.con_tecleo++;
    if (voz) res.con_voz++;
    // «Le bastó un toque»: contestó, y todo lo contestó con botones.
    if (respuestas.length && !tecleo.length && !voz) res.solo_botones++;
    for (const m of new Set(preguntas.map((p) => p.motivo))) cuenta(res.preguntas_por_motivo, m);
    for (const m of new Set(tecleo.map((r) => r.motivo || (r.cambio ? `corregir_${r.cambio}` : "desconocido")))) cuenta(res.tecleo_por_motivo, m);
    for (const q of new Set(tecleo.map((r) => r.quien || "desconocido"))) cuenta(res.tecleo_por_quien, q);
    // Por borrador, no por pregunta: repreguntar el mismo producto no lo cuenta dos veces.
    for (const t of new Set(preguntas.flatMap((p) => p.desconocidos || []))) literales.set(t, (literales.get(t) || 0) + 1);
    res.borradores.push({ d, origen: o, desenlace, abandonadoEn, preguntas: preguntas.length, tecleo: tecleo.length, voz, correcciones, desde: evs[0].ts, hasta: ultimo.ts });
  }
  res.desconocidos = [...literales.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "es"))
    .slice(0, 10)
    .map(([t, n]) => ({ t, n }));
  return res;
}

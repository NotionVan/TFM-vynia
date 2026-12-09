// ─── Borrador de pedido del bot: botones en vez de preguntas (FEAT-98) ───
//
// Lógica PURA del pedido a medias que Miga construye a partir de una captura de
// WhatsApp, un texto o una nota de voz: qué falta, qué se le pregunta a Elena,
// qué botones lleva cada pregunta y qué le hace cada botón al borrador. Sin
// I/O: el webhook pone alrededor Telegram, Notion y la medición. Prefijo `_`
// → no cuenta como función serverless.
//
// Por qué existe: desde FIX-71/72 el bot PREGUNTA en vez de adivinar (bien),
// pero la respuesta había que TECLEARLA. Ahora cada duda llega con botones:
// candidatos del catálogo, días de apertura, clientes parecidos. Escribir o
// mandar un audio sigue valiendo como respuesta a cualquier pregunta.
//
// Estado: CERO en servidor, igual que desde FEAT-73. El borrador viaja en el
// enlace oculto del propio mensaje del bot (`refHiddenLink` del webhook) y cada
// botón lleva solo un código corto: `callback_data` admite 64 bytes, el
// borrador no cabe ahí. Al pulsar, Telegram devuelve el mensaje entero con sus
// entities y de ahí se decodifica el borrador → sobrevive a un cold start
// porque no depende de la memoria de la lambda. Los candidatos que se enseñan
// se guardan DENTRO del borrador, y el botón lleva su índice: si el catálogo
// cambiara entre que se pinta el botón y se pulsa, se aplica lo que Elena vio.
//
// Campos del borrador además de los del pedido (cliente, telefono, fecha,
// hora, pagado, notas, lineas):
//   _d   id del borrador — el hilo de la medición, de la captura al desenlace
//   _o   origen: "captura" | "texto" | "voz"
//   _p   1 = parcial (aún falta algo). Sin _p = completo, listo para confirmar
//   _q   qué se le está preguntando ahora (producto|cantidad|cliente|productos|fecha)
//   _u   líneas sin resolver: [{ t, c, cr?, m?, k }]
//          t  lo que pidió la clienta, tal cual
//          c  cantidad si era un número válido, si no null
//          cr la cantidad tal cual cuando no era un número ("una")
//          m  producto YA resuelto — entonces solo falta la cantidad
//          k  candidatos del catálogo que se le enseñan (índice = botón)
//   _n   nombre de perfil leído en la captura (para «Crear cliente»)
//   _ck  candidatos de cliente enseñados: [{ n, nuevo? }] (índice = botón)
//   _k/_ki  candidatos para cambiar el producto de la línea _ki (modo corregir)
//   kilo 1 = la clienta dijo kilo (FIX-67), se arrastra entre turnos
//
// Los números (cantidades, fechas) los pone el CÓDIGO: un botón lleva el
// número o la fecha literal y aquí se valida; el modelo no calcula nada.

import crypto from "node:crypto";
import { normalizeName, tokensProducto, mencionaKilo, formatoNormalDe, addDays } from "./_queries.js";
import { weekdayIndexMadrid } from "./_dates.js";
import { esc } from "./_notify.js";

export const MAX_CANTIDAD = 999;
export const N_CANDIDATOS = 3;
// Similitud mínima (trigramas) para ofrecer un producto que no comparte
// ninguna palabra con lo que pidió la clienta ("bollo" ↔ "Bollitos" da 0,53;
// dos nombres sin relación rondan 0,1-0,2; «brauni» ↔ «Brownie» da 0,27).
const UMBRAL_PARECIDO = 0.25;
const MAX_TEXTO = 80;

export function nuevoIdBorrador() {
  return crypto.randomBytes(5).toString("hex");
}

// Misma coerción que resolverLineas (el modelo a veces devuelve "10" como
// string) más un tope: una cantidad absurda no es una cantidad.
export function cantidadValida(c) {
  const n = Number.isInteger(c) ? c : parseInt(c, 10);
  return Number.isFinite(n) && n > 0 && n <= MAX_CANTIDAD ? n : null;
}

const RX_FECHA = /^\d{4}-\d{2}-\d{2}$/;
export function esFechaISO(s) {
  if (!RX_FECHA.test(String(s || ""))) return false;
  const t = Date.parse(`${s}T12:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}

// ─── Candidatos del catálogo para un producto que no casó ───

const stem = (s) => (s.endsWith("s") && s.length > 3 ? s.slice(0, -1) : s);

function trigramas(s) {
  const p = `  ${s} `;
  const out = new Set();
  for (let i = 0; i < p.length - 2; i++) out.add(p.slice(i, i + 3));
  return out;
}
function parecido(a, b) {
  const A = trigramas(a), B = trigramas(b);
  let comun = 0;
  for (const x of A) if (B.has(x)) comun++;
  return (2 * comun) / ((A.size + B.size) || 1);
}

// Los `n` productos del catálogo más parecidos a lo que dijo la clienta.
// Puntuación = fracción de sus palabras significativas que tiene el producto
// (misma definición de palabra que matchCatalogo y formatoNormalDe) + parecido
// por trigramas del nombre entero. Sin kilo explícito, las versiones de 1 kg
// se ofrecen como su formato normal (FIX-67) y no salen repetidas.
// Determinista: empate → orden alfabético.
export function candidatosCatalogo(nombre, catalog, { n = N_CANDIDATOS, permitirKilo = false, excluir = [] } = {}) {
  if (!normalizeName(nombre)) return [];
  const qTok = tokensProducto(nombre).map(stem);
  // El parecido por trigramas se mide sobre las palabras significativas: con
  // «de», «y», «con»… dentro, dos nombres largos sin relación se parecen.
  const q = tokensProducto(nombre).join(" ") || normalizeName(nombre);
  const fuera = new Set(excluir.map(normalizeName));
  const vistos = new Set();
  const puntuados = [];
  for (const c of catalog || []) {
    if (!c?.nombre) continue;
    const nom = permitirKilo ? c.nombre : formatoNormalDe(c.nombre, catalog);
    const key = normalizeName(nom);
    if (vistos.has(key) || fuera.has(key)) continue;
    vistos.add(key);
    const cTok = new Set(tokensProducto(nom).map(stem));
    const comunes = qTok.filter((t) => cTok.has(t)).length;
    const score = (qTok.length ? comunes / qTok.length : 0) + parecido(q, tokensProducto(nom).join(" ") || key);
    if (comunes > 0 || score >= UMBRAL_PARECIDO) puntuados.push({ nom, score });
  }
  return puntuados
    .sort((a, b) => b.score - a.score || a.nom.localeCompare(b.nom, "es"))
    .slice(0, n)
    .map((p) => p.nom);
}

// ─── Días para el botón de fecha ───

const DIA_CORTO = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

export function etiquetaFecha(fecha) {
  return `${DIA_CORTO[weekdayIndexMadrid(fecha)]} ${parseInt(fecha.slice(8), 10)}`;
}

// Hoy y Mañana siempre (con «cerrado» si el Horario lo dice: puede haber una
// entrega pactada), y después los próximos días ABIERTOS según la BD Horario.
// `semana` = queryHorarioSemana() (índice 0 = lunes). Sin horario (null, o un
// día que no está en la BD) el día no se descarta: mejor un botón de más que
// esconder el día que era.
export function opcionesFecha(hoy, semana, { n = 5, horizonte = 14 } = {}) {
  const out = [];
  for (let i = 0; i < horizonte && out.length < n; i++) {
    const fecha = addDays(hoy, i);
    const dia = Array.isArray(semana) ? semana[(weekdayIndexMadrid(fecha) + 6) % 7] : null;
    const cerrado = dia ? !dia.abierto : false;
    if (i >= 2 && cerrado) continue;
    const pref = i === 0 ? "Hoy · " : i === 1 ? "Mañana · " : "";
    out.push({ fecha, etiqueta: `${pref}${etiquetaFecha(fecha)}${cerrado ? " (cerrado)" : ""}` });
  }
  return out;
}

// ─── Qué falta ───

// Orden de las preguntas: primero lo que se leyó mal de la captura (es lo que
// más falla, ver los /fallo -B/-C/-F/-J/-M), después el cliente, después la
// fecha. Una pregunta cada vez; el texto sigue diciendo TODO lo que falta.
export function siguientePaso(d) {
  if (d._u?.length) return d._u[0].m ? "cantidad" : "producto";
  if (!d.cliente) return "cliente";
  if (!d.lineas?.length) return "productos";
  if (!d.fecha) return "fecha";
  return "tarjeta";
}

// El pedido tal cual, sin nada de la interfaz: lo que va en la tarjeta de
// confirmación y lo que llega a crearPedidoNotion.
export function limpiarRef(d) {
  return {
    cliente: d.cliente || null, telefono: d.telefono || null,
    fecha: d.fecha || null, hora: d.hora || null,
    pagado: !!d.pagado, notas: d.notas || null,
    lineas: (d.lineas || []).map((l) => ({ nombre: l.nombre, cantidad: l.cantidad })),
    ...(d._d ? { _d: d._d } : {}),
    ...(d._o ? { _o: d._o } : {}),
    ...(d.kilo ? { kilo: 1 } : {}),
  };
}

// Borrador parcial para una pregunta: el pedido + lo que hace falta para
// seguir preguntando (_u, _n, _ck), sin restos de otras vistas.
export function parcial(d, paso) {
  return {
    ...limpiarRef(d), _p: 1, _q: paso,
    ...(d._u?.length ? { _u: d._u } : {}),
    ...(d._n ? { _n: d._n } : {}),
    ...(d._ck?.length ? { _ck: d._ck } : {}),
  };
}

// Mezcla sin perder nada: las líneas nuevas SUSTITUYEN a las del mismo
// producto que ya estaban (la última palabra de Elena manda) y el resto se
// conserva. Dentro de las nuevas no se fusiona: dos líneas iguales de una
// misma captura se quedan como vinieron (comportamiento de siempre).
export function combinarLineas(previas, nuevas) {
  const tocadas = new Set((nuevas || []).map((l) => normalizeName(l.nombre)));
  return [...(previas || []).filter((l) => !tocadas.has(normalizeName(l.nombre))), ...(nuevas || [])];
}

// ─── Textos ───

// Por puntos de código, no por unidades UTF-16: cortar un emoji por la mitad
// deja un sustituto suelto y Telegram rechaza el mensaje entero.
function recorta(s, max = 40) {
  const t = Array.from(String(s || ""));
  return t.length > max ? `${t.slice(0, max - 1).join("")}…` : t.join("");
}

export function textoPregunta(d, paso) {
  const faltas = [];
  const sinProducto = (d._u || []).filter((e) => !e.m);
  const sinCantidad = (d._u || []).filter((e) => e.m);
  if (sinProducto.length) faltas.push(`no reconozco en el catálogo: <i>${esc(sinProducto.map((e) => e.t).join(", "))}</i>`);
  if (sinCantidad.length) faltas.push(`la <b>cantidad</b> de ${sinCantidad.map((e) => `<i>${esc(e.m)}</i>`).join(", ")}`);
  if (!d.cliente) faltas.push(d.telefono ? "no encuentro ningún cliente con ese teléfono — dime su <b>nombre</b>" : "el <b>cliente</b> (nombre o teléfono)");
  if (!d.lineas?.length && !d._u?.length) faltas.push("<b>productos con cantidad</b> del catálogo");
  const cabecera = faltas.length ? `Me falta: ${faltas.join(" y ")}.` : "";
  let pie = "";
  if (paso === "producto") {
    const e = d._u[0];
    const cual = sinProducto.length > 1 ? `Empecemos por <i>${esc(e.t)}</i>${e.c ? ` (${e.c})` : ""}. ` : "";
    pie = `${cual}${e.k?.length ? "¿Es alguno de estos? Si no, pulsa ✍️ Otro y dímelo." : "No se parece a nada del catálogo: pulsa ✍️ Otro y dímelo, o 🗑 si no va en el pedido."}`;
  } else if (paso === "cantidad") {
    const e = d._u[0];
    pie = `¿Cuántas <b>${esc(e.m)}</b>?${e.cr ? ` (leí «${esc(e.cr)}»)` : ""}`;
  } else if (paso === "cliente") {
    pie = d._ck?.length ? "Elige uno, o pulsa ✍️ Otro y dímelo." : "";
  } else if (paso === "fecha") {
    pie = "¿Para qué <b>fecha</b> es el pedido? Elige un día o dímelo (ej: \"para el sábado\").";
  }
  return [cabecera, pie].filter(Boolean).join("\n");
}

export function textoLineas(d) {
  return (d.lineas || []).map((l) => `· ${l.cantidad}x ${esc(l.nombre)}`).join("\n");
}

export function textoEdicion(d) {
  return [
    `✏️ <b>Corregir pedido</b>`,
    `Cliente: ${esc(d.cliente)}`,
    `Fecha: ${esc(d.fecha || "?")}${d.hora ? " " + esc(d.hora) : ""}`,
    textoLineas(d),
    `<i>➖/➕ cambian la cantidad · toca el producto para cambiarlo · 🗑 lo quita. Cuando acabes, ✅ Listo.</i>`,
  ].join("\n");
}

export function textoCambiarProducto(d) {
  const l = d.lineas[d._ki];
  return `🔁 ¿Por qué producto cambio <b>${l.cantidad}x ${esc(l.nombre)}</b>?${d._k?.length ? "" : " No encuentro nada parecido: pulsa ✍️ Otro y dímelo."}`;
}

// ─── Teclados (callback_data siempre ≤ 64 bytes: solo códigos e índices) ───

export const FILA_DESCARTAR = [{ text: "❌ Descartar pedido", callback_data: "no" }];

export function tecladoFechas(fechas, { volver = false } = {}) {
  const filas = [];
  for (let i = 0; i < fechas.length; i += 2) {
    filas.push(fechas.slice(i, i + 2).map((f) => ({ text: f.etiqueta, callback_data: `bf|${f.fecha}` })));
  }
  filas.push([{ text: "✍️ Otra fecha (dímela)", callback_data: "bfo" }]);
  filas.push(volver ? [{ text: "↩️ Volver", callback_data: "ed" }] : FILA_DESCARTAR);
  return filas;
}

export function tecladoPregunta(d, paso, { fechas = [] } = {}) {
  if (paso === "producto") {
    return [
      ...(d._u[0].k || []).map((nombre, i) => [{ text: recorta(nombre, 60), callback_data: `bp|${i}` }]),
      [{ text: "✍️ Otro (dímelo)", callback_data: "bpo" }, { text: "🗑 No lo añadas", callback_data: "bpx" }],
      FILA_DESCARTAR,
    ];
  }
  if (paso === "cantidad") {
    return [
      [1, 2, 3, 4, 5, 6].map((n) => ({ text: String(n), callback_data: `bq|${n}` })),
      [{ text: "✍️ Otra cantidad", callback_data: "bqo" }, { text: "🗑 No lo añadas", callback_data: "bpx" }],
      FILA_DESCARTAR,
    ];
  }
  if (paso === "cliente" && d._ck?.length) {
    return [
      ...d._ck.map((c, i) => [{ text: c.nuevo ? `➕ Crear cliente «${recorta(c.n, 30)}»` : `👤 ${recorta(c.n, 40)}`, callback_data: `bc|${i}` }]),
      [{ text: "✍️ Otro (dímelo)", callback_data: "bco" }],
      FILA_DESCARTAR,
    ];
  }
  if (paso === "fecha") return tecladoFechas(fechas);
  return [FILA_DESCARTAR];
}

export function tecladoEdicion(d) {
  return [
    ...(d.lineas || []).map((l, i) => [
      { text: "➖", callback_data: `e-|${i}` },
      { text: recorta(`${l.cantidad}x ${l.nombre}`, 32), callback_data: `ep|${i}` },
      { text: "➕", callback_data: `e+|${i}` },
      { text: "🗑", callback_data: `ex|${i}` },
    ]),
    [{ text: `📅 Cambiar fecha (${d.fecha ? etiquetaFecha(d.fecha) : "?"})`, callback_data: "ef" }],
    [{ text: "✅ Listo", callback_data: "eok" }],
  ];
}

export function tecladoCambiarProducto(d) {
  return [
    ...(d._k || []).map((nombre, j) => [{ text: recorta(nombre, 60), callback_data: `epc|${j}` }]),
    [{ text: "✍️ Otro (dímelo)", callback_data: "epo" }],
    [{ text: "↩️ Volver", callback_data: "ed" }],
  ];
}

// Teclado del mensaje «✍️ dímelo»: volver a los botones o descartar.
export function tecladoDimelo(d) {
  return [[{ text: "↩️ Volver", callback_data: d._p ? "bv" : "ed" }], ...(d._p ? [FILA_DESCARTAR] : [])];
}

// ─── Qué hace cada botón ───

// Todos los códigos de botón del borrador. Lo que no casa aquí no es de este
// flujo y sigue al resto de handleCallback (est|, pag|, trz|, fijar|…).
export const RX_BOTON_BORRADOR = /^(?:bp\|\d|bpo|bpx|bq\|\d{1,3}|bqo|bf\|\d{4}-\d{2}-\d{2}|bfo|bc\|\d|bco|bv|ed|ef|eok|e[-+x]\|\d{1,2}|ep\|\d{1,2}|epc\|\d|epo)$/;

// `bf` y `bfo` valen en los dos sitios: la pregunta de fecha y «📅 Cambiar fecha».
const DE_PREGUNTA = new Set(["bp", "bpo", "bpx", "bq", "bqo", "bc", "bco", "bv"]);
const DE_EDICION = new Set(["ed", "ef", "eok", "e-", "e+", "ex", "ep", "epc", "epo"]);
const CADUCADO = "Ese botón ya no vale: mira el último mensaje del pedido.";

// Quita del borrador los restos de la vista anterior (candidatos de cambio).
function sinVista(d) {
  const { _k, _ki, ...resto } = d;
  return resto;
}

// Estado nuevo tras pulsar un botón. Pura: devuelve
//   { error }                         → aviso breve en el botón, nada cambia
//   { draft, vista, efecto?, motivo? } → vista a pintar y evento a medir
// `hoy` (YYYY-MM-DD, Madrid) para no aceptar una fecha pasada de un botón viejo.
// vistas: "avanzar" (siguiente pregunta o tarjeta), "edicion",
// "cambiar_producto", "fechas", "pedir_texto" (motivo: producto|cantidad|
// cliente|fecha|linea).
export function aplicarBoton(d, data, { catalog = [], hoy = null } = {}) {
  if (!RX_BOTON_BORRADOR.test(data || "")) return { error: CADUCADO };
  const [cod, arg] = data.split("|");
  const i = arg != null ? parseInt(arg, 10) : null;
  if (DE_PREGUNTA.has(cod) && !d._p) return { error: CADUCADO };
  if (DE_EDICION.has(cod) && d._p) return { error: CADUCADO };
  const u = d._u || [];
  const lineas = d.lineas || [];
  const resp = (motivo, extra = {}) => ({ tipo: "respuesta", motivo, via: "boton", ...extra });
  const corr = (cambio) => ({ tipo: "correccion", cambio, via: "boton" });

  switch (cod) {
    case "bp": {
      const e = u[0];
      const nombre = e && !e.m ? e.k?.[i] : null;
      if (!nombre) return { error: CADUCADO };
      if (e.c) return { draft: { ...d, lineas: [...lineas, { nombre, cantidad: e.c }], _u: u.slice(1) }, vista: "avanzar", efecto: resp("producto") };
      return { draft: { ...d, _u: [{ ...e, m: nombre, k: [] }, ...u.slice(1)] }, vista: "avanzar", efecto: resp("producto") };
    }
    case "bpx": {
      if (!u.length) return { error: CADUCADO };
      return { draft: { ...d, _u: u.slice(1) }, vista: "avanzar", efecto: resp(u[0].m ? "cantidad" : "producto", { cambio: "quitar" }) };
    }
    case "bq": {
      const e = u[0];
      const n = cantidadValida(i);
      if (!e?.m || !n) return { error: CADUCADO };
      return { draft: { ...d, lineas: [...lineas, { nombre: e.m, cantidad: n }], _u: u.slice(1) }, vista: "avanzar", efecto: resp("cantidad") };
    }
    case "bc": {
      const c = d._ck?.[i];
      if (!c?.n) return { error: CADUCADO };
      const { _ck, ...resto } = d;
      return { draft: { ...resto, cliente: c.n }, vista: "avanzar", efecto: resp("cliente", c.nuevo ? { cambio: "cliente_nuevo" } : {}) };
    }
    case "bf": {
      if (!esFechaISO(arg)) return { error: CADUCADO };
      // «Hoy» pulsado al día siguiente sería ayer: no se crea un pedido en el pasado.
      if (hoy && arg < hoy) return { error: "Ese día ya pasó: elige otro." };
      return {
        draft: { ...sinVista(d), fecha: arg }, vista: "avanzar",
        efecto: d._p ? resp("fecha") : corr("fecha"),
      };
    }
    case "bpo":
      if (!u.length) return { error: CADUCADO };
      return { draft: d, vista: "pedir_texto", motivo: u[0].m ? "cantidad" : "producto" };
    case "bqo":
      if (!u[0]?.m) return { error: CADUCADO };
      return { draft: d, vista: "pedir_texto", motivo: "cantidad" };
    case "bco":
      return { draft: d, vista: "pedir_texto", motivo: "cliente" };
    case "bfo":
      return { draft: d, vista: "pedir_texto", motivo: "fecha" };
    case "bv":
      return { draft: d, vista: "avanzar" };
    case "ed":
      return { draft: sinVista(d), vista: "edicion" };
    case "eok":
      return { draft: sinVista(d), vista: "avanzar" };
    case "ef":
      return { draft: sinVista(d), vista: "fechas" };
    case "e+":
    case "e-":
    case "ex": {
      const l = lineas[i];
      if (!l) return { error: CADUCADO };
      if (cod === "e+") {
        if (l.cantidad >= MAX_CANTIDAD) return { error: `Máximo ${MAX_CANTIDAD}` };
        return { draft: { ...sinVista(d), lineas: lineas.map((x, j) => (j === i ? { ...x, cantidad: x.cantidad + 1 } : x)) }, vista: "edicion", efecto: corr("mas") };
      }
      if (cod === "e-") {
        if (l.cantidad <= 1) return { error: "Mínimo 1. Para quitarla, usa 🗑" };
        return { draft: { ...sinVista(d), lineas: lineas.map((x, j) => (j === i ? { ...x, cantidad: x.cantidad - 1 } : x)) }, vista: "edicion", efecto: corr("menos") };
      }
      if (lineas.length <= 1) return { error: "Es la única línea: si no quieres el pedido, usa ❌ Descartar" };
      return { draft: { ...sinVista(d), lineas: lineas.filter((_, j) => j !== i) }, vista: "edicion", efecto: corr("quitar") };
    }
    case "ep": {
      const l = lineas[i];
      if (!l) return { error: CADUCADO };
      const _k = candidatosCatalogo(l.nombre, catalog, { permitirKilo: !!d.kilo, excluir: [l.nombre] });
      return { draft: { ...d, _ki: i, _k }, vista: "cambiar_producto" };
    }
    case "epc": {
      const nombre = d._k?.[i];
      const l = lineas[d._ki];
      if (!nombre || !l) return { error: CADUCADO };
      return {
        draft: { ...sinVista(d), lineas: lineas.map((x, j) => (j === d._ki ? { ...x, nombre } : x)) },
        vista: "edicion", efecto: corr("producto"),
      };
    }
    case "epo":
      if (!lineas[d._ki]) return { error: CADUCADO };
      return { draft: d, vista: "pedir_texto", motivo: "linea" };
    default:
      return { error: CADUCADO };
  }
}

// ─── La respuesta escrita (o dictada) tras pulsar «✍️ Otro» ───

// Palabras de relleno al principio de la respuesta: «es la hogaza rústica»,
// «pon una chapata». Solo al principio: dentro del nombre no se toca nada.
const RX_RELLENO = /^(?:(?:es|son|era|eran|sera|será|seria|sería|pues|vale|ok|pon|ponle|ponme|mejor|el|la|los|las|un|una|unos|unas|de)\s+)+/i;

// Aplica el texto de Elena a lo que se le preguntó. `modo`:
//   producto → sustituye a la primera línea sin resolver (_u[0])
//   cantidad → pone la cantidad a _u[0] (que ya tiene producto)
//   linea    → cambia el producto de la línea _ki (modo corregir)
// `matchFn` = matchCatalogo del webhook (alias + exacto + plural + palabras):
// se inyecta para que este fichero no dependa del monolito.
// Si el texto trae un número al principio («2 hogazas rústicas») esa es la
// cantidad; si no, se conserva la que ya había. Si el producto sigue sin casar
// se vuelve a preguntar con los candidatos de lo que ha escrito ahora.
export function aplicarTextoBorrador(d, modo, texto, catalog, matchFn) {
  const limpio = String(texto || "").trim().slice(0, 120);
  const u = d._u || [];
  const lineas = d.lineas || [];
  if (modo === "cantidad") {
    const e = u[0];
    if (!e?.m) return { draft: d, vista: "avanzar" };
    const n = cantidadValida((limpio.match(/\d{1,4}/) || [])[0]);
    if (!n) return { draft: d, vista: "avanzar", aviso: "No he entendido la cantidad: pulsa un número o escríbelo en cifra." };
    return { draft: { ...d, lineas: [...lineas, { nombre: e.m, cantidad: n }], _u: u.slice(1) }, vista: "avanzar", efecto: { tipo: "respuesta", motivo: "cantidad" } };
  }
  // «2 chapatas» → 2; «1 kg de hogaza» NO es una cantidad de 1 (es el formato).
  const num = /^(\d{1,3})(?!\s*(?:kg|kilos?|kilogramos?)\b)\s*(?:x\s+)?(.*)$/i.exec(limpio);
  const cantidadDicha = num ? cantidadValida(num[1]) : null;
  const resto = (num ? num[2] : limpio).replace(RX_RELLENO, "").trim() || limpio;
  const permitirKilo = !!d.kilo || mencionaKilo(limpio);
  let m = resto ? matchFn(resto, catalog) : null;
  if (m && !permitirKilo) m = formatoNormalDe(m, catalog);

  if (modo === "linea") {
    const l = lineas[d._ki];
    if (!l) return { draft: sinVista(d), vista: "edicion" };
    if (m) {
      return {
        draft: { ...sinVista(d), lineas: lineas.map((x, j) => (j === d._ki ? { nombre: m, cantidad: cantidadDicha || x.cantidad } : x)) },
        vista: "edicion", efecto: { tipo: "correccion", cambio: "producto" },
      };
    }
    return { draft: { ...d, _k: candidatosCatalogo(resto, catalog, { permitirKilo, excluir: [l.nombre] }) }, vista: "cambiar_producto" };
  }

  const e = u[0];
  if (!e) return { draft: d, vista: "avanzar" };
  const c = cantidadDicha || e.c || null;
  const efecto = { tipo: "respuesta", motivo: "producto" };
  if (m) {
    if (c) return { draft: { ...d, lineas: [...lineas, { nombre: m, cantidad: c }], _u: u.slice(1) }, vista: "avanzar", efecto };
    return { draft: { ...d, _u: [{ ...e, m, k: [] }, ...u.slice(1)] }, vista: "avanzar", efecto };
  }
  const t = resto.slice(0, MAX_TEXTO);
  return {
    draft: { ...d, _u: [{ t, c, ...(e.cr && !cantidadDicha ? { cr: e.cr } : {}), k: candidatosCatalogo(t, catalog, { permitirKilo }) }, ...u.slice(1)] },
    vista: "avanzar", efecto,
  };
}

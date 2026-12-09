import { notion, cached, PROP_UNIDADES, PROP_TELEFONO_CLIENTE, PROP_TELEFONO_PEDIDO, PROP_FECHA_ENTREGA_ROLLUP, PROP_IMPORTE_ROLLUP, PROP_NUM_PEDIDO, DB_REGISTROS, DB_PEDIDOS, DB_CLIENTES, DB_HORARIO, DB_PLANIFICACION, extractTitle, normalizeTel, telefonosEnTexto, loadCatalog, makeProductNameResolver, makeImporteResolver } from "./_notion.js";

// TTL de las queries ANALÍTICAS (histórico, actividad, altas, ventas por rango):
// full-scans de miles de registros que alimentan /ceo, /dormidos y el analista.
// 30min de staleness es irrelevante para analítica y evita re-escanear en cada
// invocación (varias el mismo día compiten con el polling de la app por el
// rate-limit ~3req/s de Notion). SWR: devuelve datos viejos mientras revalida.
const ANALYTICS_TTL = 30 * 60000;
import { esc } from "./_notify.js";
import { addDays, tablaDiasProximos, parseNombreDia, proximoDiaSemana } from "./_dates.js";

// ─── Queries compartidas Telegram (webhook + cron telegram-brief) ───

export const fmtEUR = n => `${(Math.round(n * 100) / 100).toFixed(2)}€`;
// Helpers puros de lectura sobre Notion. Prefijo `_` → no cuenta como funcion.

export function madridToday() {
  // YYYY-MM-DD de hoy en Europe/Madrid (nunca UTC — regla del proyecto)
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());
}

export function madridNowHHMM() {
  return new Intl.DateTimeFormat("es-ES", {
    timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date());
}

export { addDays, tablaDiasProximos, parseNombreDia, proximoDiaSemana };  // re-export desde _dates.js (fuente única; lo usan webhook y brief vía _queries)

// Dia BD Horario para hoy en Madrid: 0=Lunes ... 6=Domingo
export function madridBdDayIndex() {
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Madrid", weekday: "short" }).format(new Date());
  return { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }[weekday];
}

// ─── Fallback de importes (espejo de FIX-68) ───
// Desde ago-2026 el rollup "AUX Importe" de Pedidos llega a 0/null por API
// (rollup sobre la fórmula "Importe " de Registros, que también está muerta).
// Fallback: Σ(Unidades × Precio de catálogo) sobre los registros del pedido,
// vía makeImporteResolver. Solo se consulta Registros para los pedidos cuyo
// rollup NO llegó >0 (lazy: si Notion revive las fórmulas, cero coste extra).

// Map pedidoId → importe calculado desde BD Registros (OR-chunks de 100)
export async function importesPorPedido(pedidoIds) {
  const out = new Map();
  if (!pedidoIds?.length) return out;
  const { importeRegistro } = makeImporteResolver(await loadCatalog());
  for (let i = 0; i < pedidoIds.length; i += 100) {
    const chunk = pedidoIds.slice(i, i + 100);
    const orCond = chunk.map(id => ({ property: "Pedidos", relation: { contains: id } }));
    let cursor;
    do {
      const resp = await notion.databases.query({
        database_id: DB_REGISTROS,
        filter: orCond.length === 1 ? orCond[0] : { or: orCond },
        start_cursor: cursor,
        page_size: 100,
      });
      for (const r of resp.results) {
        const imp = importeRegistro(r);
        if (!imp) continue;
        for (const rel of r.properties["Pedidos"]?.relation || []) {
          out.set(rel.id, Math.round(((out.get(rel.id) || 0) + imp) * 100) / 100);
        }
      }
      cursor = resp.has_more ? resp.next_cursor : undefined;
    } while (cursor);
  }
  return out;
}

// Repara in-place los `importe` a 0 de una lista de filas ya mapeadas
// (cada fila con { id, importe }). Devuelve la misma lista.
export async function repararImportes(rows) {
  const zero = (rows || []).filter(p => !(p.importe > 0) && p.id);
  if (!zero.length) return rows;
  const map = await importesPorPedido(zero.map(p => p.id));
  for (const p of zero) p.importe = map.get(p.id) ?? p.importe ?? 0;
  return rows;
}

export async function queryPedidosFecha(fecha) {
  const results = [];
  let cursor;
  do {
    const resp = await notion.databases.query({
      database_id: DB_PEDIDOS,
      filter: {
        and: [
          { property: "Fecha entrega", date: { on_or_after: fecha } },
          { property: "Fecha entrega", date: { before: addDays(fecha, 1) } },
        ],
      },
      start_cursor: cursor,
      page_size: 100,
    });
    results.push(...resp.results);
    cursor = resp.has_more ? resp.next_cursor : undefined;
  } while (cursor);
  return repararImportes(results.map(p => {
    const estado = p.properties["Estado"]?.status?.name || "Sin empezar";
    return {
      id: p.id,
      cliente: p.properties["AUX Nombre Cliente"]?.rollup?.array?.[0]?.title?.[0]?.plain_text || "¿?",
      estado,
      importe: p.properties[PROP_IMPORTE_ROLLUP]?.rollup?.number || 0,
      numPedido: p.properties[PROP_NUM_PEDIDO]?.unique_id?.number ?? null,
      telefono: p.properties[PROP_TELEFONO_PEDIDO]?.rollup?.array?.[0]?.phone_number || null,
      hora: (p.properties["Fecha entrega"]?.date?.start || "").includes("T")
        ? p.properties["Fecha entrega"].date.start.slice(11, 16) : null,
      noAcude: estado === "No acude",
      completado: ["Recogido", "No acude", "Incidencia"].includes(estado),
      notas: (p.properties["Notas"]?.rich_text || []).map(t => t.plain_text).join("").trim(),
    };
  }));
}

// Marcador automatico que el bot añade a las Notas de los pedidos que crea
// (FEAT-71). Constante compartida por el escritor (webhook) y notaUtil para que
// no diverjan: si cambia el texto, ambos lo hacen a la vez (evita un FIX-54-like).
// v2.50 (peticion de Elena): el campo Notas debe quedar como
// "Nota creada por el bot · <lo que anada Elena>" (marcador primero).
export const BOT_ORDER_MARKER = "Nota creada por el bot";

// Marcadores historicos: pedidos creados por versiones anteriores del bot los
// llevan; notaUtil debe seguir limpiandolos para que su nota se muestre bien
// (el ESCRITOR usa solo BOT_ORDER_MARKER; esta lista es solo para leer/limpiar).
const LEGACY_BOT_MARKERS = ["Creado via bot Telegram"];

// Nota "util" de un pedido: la nota escrita quitando el marcador automatico del
// bot (actual + historicos) — deja solo la instruccion real del cliente/Elena
// ("sin nueces", "para las 10"...). Devuelve "" si no queda nada.
export function notaUtil(notas) {
  let s = String(notas || "");
  for (const marker of [BOT_ORDER_MARKER, ...LEGACY_BOT_MARKERS]) {
    s = s.replace(new RegExp(marker, "gi"), "");       // quita el marcador esté donde esté
  }
  return s
    .replace(/·\s*·/g, "·")                       // dobles separadores que deja el marcador en medio
    .replace(/^[\s·]+|[\s·]+$/g, "")              // separadores/espacios sueltos al borde
    .replace(/\s{2,}/g, " ")
    .trim();
}

// Registros de producción crudos de un conjunto de pedidos, con el/los pedido(s)
// de origen de cada línea (para poder repartir por mañana/tarde sin volver a
// consultar Notion — FEAT-95). Un solo query paginado (OR-chunks de 100).
async function registrosProduccion(pedidos) {
  const resolveNombre = makeProductNameResolver(await loadCatalog());
  const regs = [];
  for (let i = 0; i < pedidos.length; i += 100) {
    const chunk = pedidos.slice(i, i + 100);
    let cursor;
    do {
      const resp = await notion.databases.query({
        database_id: DB_REGISTROS,
        filter: { or: chunk.map(p => ({ property: "Pedidos", relation: { contains: p.id } })) },
        start_cursor: cursor,
        page_size: 100,
      });
      for (const r of resp.results) {
        const nombre = resolveNombre(r);
        const uds = r.properties[PROP_UNIDADES]?.number || 0;
        if (!nombre || uds <= 0) continue;
        for (const rel of r.properties["Pedidos"]?.relation || []) {
          regs.push({ pedidoId: rel.id, nombre, uds });
        }
      }
      cursor = resp.has_more ? resp.next_cursor : undefined;
    } while (cursor);
  }
  return regs;
}

// Agrega registros crudos por nombre de producto, opcionalmente restringido a
// un subconjunto de pedidoIds (Set o array). Sin filtro, agrega todos.
function agregarProductos(regs, pedidoIds) {
  const idSet = pedidoIds ? new Set(pedidoIds) : null;
  const acc = {};
  for (const r of regs) {
    if (idSet && !idSet.has(r.pedidoId)) continue;
    acc[r.nombre] = (acc[r.nombre] || 0) + r.uds;
  }
  return Object.entries(acc).map(([nombre, uds]) => ({ nombre, uds })).sort((a, b) => b.uds - a.uds);
}

export async function queryProduccionFecha(fecha) {
  const pedidos = (await queryPedidosFecha(fecha)).filter(p => !p.noAcude);
  if (pedidos.length === 0) return { productos: [], numPedidos: 0 };
  const productos = agregarProductos(await registrosProduccion(pedidos));
  return { productos, numPedidos: pedidos.length };
}

// Producción agregada de un conjunto YA CONOCIDO de pedidos (evita re-consultar
// por fecha), repartida en los buckets de pedido IDs que indique el caller
// (FEAT-95 — mismo criterio de reparto mañana/tarde que Recogidas/FEAT-92, ver
// clasificaPedidosMananaTarde en _briefs.js). `buckets` es un objeto
// { clave: [pedidoId, ...] }; devuelve { clave: [{nombre, uds}, ...] }.
export async function produccionPorBuckets(pedidos, buckets) {
  const claves = Object.keys(buckets);
  const out = {};
  if (!pedidos.length) {
    for (const k of claves) out[k] = [];
    return out;
  }
  const regs = await registrosProduccion(pedidos);
  for (const k of claves) out[k] = agregarProductos(regs, buckets[k].map(p => p.id));
  return out;
}

// Horario de hoy desde BD Horario Negocio: { abierto, apertura, cierre, apertura2, cierre2 }
export async function queryHorarioHoy() {
  const dia = madridBdDayIndex();
  const resp = await notion.databases.query({
    database_id: DB_HORARIO,
    filter: { property: "Día", number: { equals: dia } },
    page_size: 1,
  });
  const page = resp.results[0];
  if (!page) return null;
  const rt = prop => (page.properties[prop]?.rich_text || []).map(t => t.plain_text).join("").trim() || null;
  return {
    dia,
    abierto: page.properties["Abierto"]?.checkbox || false,
    apertura: rt("Hora apertura"),
    cierre: rt("Hora cierre"),
    apertura2: rt("Hora apertura 2"),
    cierre2: rt("Hora cierre 2"),
  };
}

// Link wa.me con mensaje prellenado (misma normalizacion que utils/helpers.js
// del frontend: quitar separadores, prefijo 34 si no trae pais)
export function waLink(tel, text) {
  const clean = String(tel || "").replace(/[\s\-().]/g, "");
  if (!clean) return null;
  // Digitos puros al final (hardening: un telefono con basura no puede romper
  // el href del mensaje HTML de Telegram)
  const num = (clean.startsWith("+") ? clean.slice(1) : clean.startsWith("34") ? clean : `34${clean}`).replace(/\D/g, "");
  if (num.length < 9) return null;
  return text ? `https://wa.me/${num}?text=${encodeURIComponent(text)}` : `https://wa.me/${num}`;
}

// Plan de produccion (surplus) de una fecha desde BD Planificacion — mismo
// contrato que handleGetSurplus de produccion.js: { "Brownie": 10, ... }
export async function querySurplusFecha(fecha) {
  const results = [];
  let cursor;
  do {
    const resp = await notion.databases.query({
      database_id: DB_PLANIFICACION,
      filter: { property: "Fecha", date: { equals: fecha } },
      start_cursor: cursor,
      page_size: 100,
    });
    results.push(...resp.results);
    cursor = resp.has_more ? resp.next_cursor : undefined;
  } while (cursor);
  const plan = {};
  for (const page of results) {
    const nombre = extractTitle(page.properties["Nombre"]).trim();
    const unidades = page.properties["Unidades"]?.number || 0;
    if (nombre && unidades > 0) plan[nombre] = unidades;
  }
  return plan;
}

// ─── Queries analiticas (agente analista del bot, FEAT-59) ───

// Normalizacion accent/case-insensitive ("Belén" ≈ "belen")
export function normalizeName(s) {
  return String(s || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

// ─── Formato "1 kg" del catalogo (FIX-67) ───
//
// El catalogo tiene hogazas normales (5,50€) y de 1 kg (11€). Cuando el cliente
// pide "una hogaza" el modelo a veces resolvia a la de 1 kg: pedido al doble de
// precio y produccion equivocada. Regla de negocio (Elena, 2026-07-18): una
// hogaza SIN mencion explicita de kilo es SIEMPRE la normal. La correccion se
// hace en CODIGO (no solo en el prompt) — misma filosofia que FIX-66: nunca
// confiar en que el modelo elija bien, con ningun modelo.

// "1 kg", "1kg", "un kilo", "2 kilos", "kilogramo"
const RX_KILO = /(\d\s*kg|\bkg\b|\bkilos?\b|\bkilogramos?\b)/i;

export function mencionaKilo(texto) {
  return RX_KILO.test(String(texto || ""));
}

// Palabras vacias que no aportan a la identidad del producto
const STOP_PRODUCTO = new Set(["de", "del", "y", "e", "el", "la", "los", "las", "con", "en", "a", "al"]);

// Tokens significativos de un nombre de producto, sin el marcador de kilo.
// Exportada (FIX-91): matchCatalogo la usa para su capa de subconjunto de
// palabras — misma definicion de "palabra significativa" que formatoNormalDe,
// para que las dos no puedan divergir.
export function tokensProducto(nombre) {
  return normalizeName(nombre)
    .replace(/\d+\s*(kg|kilos?|kilogramos?)/gi, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(t => t && !STOP_PRODUCTO.has(t) && !/^\d+$/.test(t));
}

/**
 * Equivalente NO-kilo de un producto del catalogo en formato 1 kg.
 * Generico (sin nombres hardcodeados): quita el marcador de kilo y busca el
 * producto sin kilo que cubra TODAS sus palabras significativas; si hay varios,
 * el nombre mas corto (el mas basico). Si no encuentra equivalente, devuelve el
 * original — nunca inventa un producto distinto.
 *   "1 kg Hogaza rústica"        → "Hogaza rústica"
 *   "1 kg Hogaza Miel y semillas" → "Hogaza Pan de miel y semillas"
 */
export function formatoNormalDe(nombreCanonico, catalog) {
  if (!nombreCanonico || !mencionaKilo(nombreCanonico)) return nombreCanonico;
  const sig = tokensProducto(nombreCanonico);
  if (!sig.length) return nombreCanonico;
  let mejor = null;
  for (const c of catalog || []) {
    const n = c?.nombre;
    if (!n || mencionaKilo(n)) continue;                    // el candidato debe ser NO-kilo
    const t = new Set(tokensProducto(n));
    if (!sig.every(x => t.has(x))) continue;                // debe cubrir TODAS las palabras
    if (!mejor || n.length < mejor.length) mejor = n;       // el mas basico
  }
  return mejor || nombreCanonico;
}

// Variantes de busqueda para esquivar la sensibilidad a acentos de Notion
// `contains`: el nombre puede estar guardado con tilde ("Belén") y la query
// llegar sin ella ("belen") o viceversa. Se prueban fragmentos cortos sin
// vocales acentuables y se filtra client-side con normalizeName.
export function buildSearchVariants(q) {
  const raw = String(q || "").trim();
  const stripped = normalizeName(raw);
  const firstWord = stripped.split(/\s+/)[0] || "";
  const variants = [raw, stripped, firstWord, firstWord.slice(0, 4), firstWord.slice(0, 3)];
  return [...new Set(variants.filter(v => v && v.length >= 3))];
}

const MAX_TELEFONOS_BUSQUEDA = 3;

function fichaCliente(c) {
  return {
    id: c.id,
    nombre: extractTitle(c.properties[Object.keys(c.properties).find(k => c.properties[k].type === "title")]) || "¿?",
    telefono: c.properties[PROP_TELEFONO_CLIENTE]?.phone_number || null,
  };
}

async function searchClientesPorNombre(q) {
  const targetWords = normalizeName(q).split(/\s+/).filter(Boolean);
  const byId = new Map();
  for (const variant of buildSearchVariants(q)) {
    const resp = await notion.databases.query({
      database_id: DB_CLIENTES,
      filter: { property: "title", title: { contains: variant } },
      page_size: 100,
    });
    for (const c of resp.results) {
      if (byId.has(c.id)) continue;
      byId.set(c.id, fichaCliente(c));
    }
    if (byId.size >= 200) break; // cap defensivo
  }
  // Filtrado accent-insensitive: todas las palabras de la query en el nombre
  const matches = [...byId.values()].filter(c => {
    const nombre = normalizeName(c.nombre);
    return targetWords.every(w => nombre.includes(w));
  });
  // Ranking: empieza-por primero
  matches.sort((a, b) => {
    const qn = targetWords[0] || "";
    const aStarts = normalizeName(a.nombre).startsWith(qn) ? 0 : 1;
    const bStarts = normalizeName(b.nombre).startsWith(qn) ? 0 : 1;
    return aStarts - bStarts || a.nombre.localeCompare(b.nombre);
  });
  return matches;
}

// Busca por nombre o, si lo escrito es un telefono (1H), por telefono. Si varias
// fichas comparten telefono se devuelven TODAS. Una entrada incompleta (6-8
// digitos) se busca tambien por nombre (M3); un numero completo con resultados
// no hace falta cruzarlo con nombres.
export async function searchClientesByName(q) {
  const tels = telefonosEnTexto(q).slice(0, MAX_TELEFONOS_BUSQUEDA);
  const porTel = new Map();
  for (const t of tels) {
    for (const c of await queryClientesPorTelefono(t, { parcial: t.length < 9 })) porTel.set(c.id, c);
  }
  if (porTel.size && tels.every(t => t.length === 9)) return [...porTel.values()].slice(0, 10);
  const merged = new Map(porTel);
  if (!tels.length || tels.some(t => t.length < 9) || !porTel.size) {
    for (const c of await searchClientesPorNombre(q)) if (!merged.has(c.id)) merged.set(c.id, c);
  }
  return [...merged.values()].slice(0, 10);
}

// (normalizeTel — el teléfono es el id del cliente sin prefijo de país — vive
// ahora en _notion.js para que lo compartan queries, tracking y parse-order)

// Buscar cliente por telefono (identificador fuerte). Compara por el número
// NACIONAL (sin prefijo de país) → "34600000002" y "600000002" son el mismo
// cliente (antes se exigía igualdad de dígitos CON prefijo → duplicados).
// El `contains` con los 9 dígitos encuentra el guardado con o sin prefijo (los
// dígitos nacionales son substring de ambas representaciones). Devuelve
// { id, nombre, telefono } o null.
export async function queryClientesPorTelefono(tel, { parcial = false } = {}) {
  const nat = normalizeTel(tel);
  if (nat.length < 6) return [];
  const resp = await notion.databases.query({
    database_id: DB_CLIENTES,
    filter: { property: PROP_TELEFONO_CLIENTE, phone_number: { contains: nat } },
    page_size: 100,
  });
  return resp.results
    .filter(c => {
      const guardado = normalizeTel(c.properties[PROP_TELEFONO_CLIENTE]?.phone_number);
      return parcial ? guardado.includes(nat) : guardado === nat;
    })
    .map(fichaCliente);
}

// Primera ficha con ese telefono (identidad: find-or-create, bot). Si varias
// fichas lo comparten, quien necesite saberlo usa queryClientesPorTelefono.
export async function queryClienteByTelefono(tel) {
  return (await queryClientesPorTelefono(tel))[0] || null;
}

// Resolver read-only: ¿existe ya el cliente en Notion? Estrategia: primero por
// TELEFONO (identificador mas fiable — nombres tienen variantes/erratas), luego
// por NOMBRE (accent/case-insensitive, match exacto normalizado). Devuelve
// { id, nombre, telefono, matchedBy: "telefono"|"nombre" } o null. Compartido
// por la confirmacion del bot (preview) y findOrCreateCliente (autoritativo).
//
// VYNIA-GESTION-PEDIDOS-E: un match por NOMBRE con un telefono DISTINTO al
// guardado no es un match fiable — puede ser una persona real distinta con el
// mismo nombre (nombres comunes: "Maria Garcia", "Antonio Fernandez"...).
// Fusionar en silencio ataba el pedido a la ficha equivocada: el pedido salia
// a nombre de un cliente cuyo telefono en Notion NO era el de quien realmente
// pidio. Se marca `telefonoConflicto:true` en vez de decidir aqui — el caller
// (bot: avisa antes de confirmar; findOrCreateCliente: crea ficha nueva en vez
// de mezclar) es quien decide, nunca en silencio.
export async function resolveClienteExistente(nombre, telefono) {
  const porTel = await queryClienteByTelefono(telefono);
  if (porTel) return { ...porTel, matchedBy: "telefono" };
  const cands = await searchClientesByName(nombre);
  const t = normalizeName(nombre);
  const porNombre = cands.find(c => normalizeName(c.nombre) === t);
  if (!porNombre) return null;
  const natDado = normalizeTel(telefono);
  const natGuardado = normalizeTel(porNombre.telefono);
  if (natDado && natGuardado && natDado !== natGuardado) {
    return { ...porNombre, matchedBy: "nombre", telefonoConflicto: true };
  }
  return { ...porNombre, matchedBy: "nombre" };
}

export async function queryPedidosCliente(clienteId) {
  const results = [];
  let cursor;
  do {
    const resp = await notion.databases.query({
      database_id: DB_PEDIDOS,
      filter: { property: "Clientes", relation: { contains: clienteId } },
      start_cursor: cursor,
      page_size: 100,
    });
    results.push(...resp.results);
    cursor = resp.has_more ? resp.next_cursor : undefined;
  } while (cursor);
  const pedidos = await repararImportes(results.map(p => ({
    id: p.id,
    numPedido: p.properties[PROP_NUM_PEDIDO]?.unique_id?.number ?? null,
    fecha: p.properties["Fecha entrega"]?.date?.start?.slice(0, 10) || null,
    estado: p.properties["Estado"]?.status?.name || "Sin empezar",
    importe: p.properties[PROP_IMPORTE_ROLLUP]?.rollup?.number || 0,
  })));
  for (const p of pedidos) delete p.id;   // no exponer el id interno al analista
  pedidos.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
  // Desglose por año calculado en codigo (el modelo NO debe inferirlo de una
  // muestra parcial): conteo + importe por año, y rango de fechas real.
  const porAño = {};
  for (const p of pedidos) {
    const año = (p.fecha || "").slice(0, 4) || "sin fecha";
    if (!porAño[año]) porAño[año] = { pedidos: 0, importe: 0 };
    porAño[año].pedidos++;
    porAño[año].importe = Math.round((porAño[año].importe + p.importe) * 100) / 100;
  }
  const fechas = pedidos.map(p => p.fecha).filter(Boolean);
  return {
    total: pedidos.length,
    importeTotal: Math.round(pedidos.reduce((s, p) => s + p.importe, 0) * 100) / 100,
    porAño,
    primerPedido: fechas[fechas.length - 1] || null,
    ultimoPedido: fechas[0] || null,
    ultimos: pedidos.slice(0, 10),
  };
}

export async function queryPedidosRango(desde, hasta) {
  const results = [];
  let cursor;
  do {
    const resp = await notion.databases.query({
      database_id: DB_PEDIDOS,
      filter: {
        and: [
          { property: "Fecha entrega", date: { on_or_after: desde } },
          { property: "Fecha entrega", date: { before: addDays(hasta, 1) } },
        ],
      },
      start_cursor: cursor,
      page_size: 100,
    });
    results.push(...resp.results);
    cursor = resp.has_more ? resp.next_cursor : undefined;
  } while (cursor);
  const rows = await repararImportes(results.map(p => ({
    id: p.id,
    estado: p.properties["Estado"]?.status?.name || "Sin empezar",
    importe: p.properties[PROP_IMPORTE_ROLLUP]?.rollup?.number || 0,
  })));
  const porEstado = {};
  let importeTotal = 0;
  for (const p of rows) {
    porEstado[p.estado] = (porEstado[p.estado] || 0) + 1;
    if (p.estado !== "No acude") importeTotal += p.importe;
  }
  return { total: rows.length, importeTotal: Math.round(importeTotal * 100) / 100, porEstado };
}

// Ventas por producto en un rango: agrega directamente sobre BD Registros
// filtrando por el rollup "Fecha Entrega " (OJO: espacio trailing). Incluye
// todos los pedidos del rango salvo filtrado posterior (no distingue No acude).
export function ventasProductosRango(desde, hasta) {
  return cached(`ventas-prod:${desde}:${hasta}`, ANALYTICS_TTL, () => _ventasProductosRangoImpl(desde, hasta));
}
async function _ventasProductosRangoImpl(desde, hasta) {
  const catalog = await loadCatalog();
  const resolveNombre = makeProductNameResolver(catalog);
  const { importeRegistro } = makeImporteResolver(catalog);
  const acc = {};
  let cursor;
  do {
    const resp = await notion.databases.query({
      database_id: DB_REGISTROS,
      filter: {
        and: [
          { property: PROP_FECHA_ENTREGA_ROLLUP, rollup: { any: { date: { on_or_after: desde } } } },
          { property: PROP_FECHA_ENTREGA_ROLLUP, rollup: { any: { date: { before: addDays(hasta, 1) } } } },
        ],
      },
      start_cursor: cursor,
      page_size: 100,
    });
    for (const r of resp.results) {
      const nombre = resolveNombre(r);
      const uds = r.properties[PROP_UNIDADES]?.number || 0;
      const importe = importeRegistro(r); // fórmula → Unidades × Precio catálogo (espejo FIX-68)
      if (!nombre || uds <= 0) continue;
      if (!acc[nombre]) acc[nombre] = { nombre, unidades: 0, importe: 0 };
      acc[nombre].unidades += uds;
      acc[nombre].importe += importe;
    }
    cursor = resp.has_more ? resp.next_cursor : undefined;
  } while (cursor);
  const productos = Object.values(acc)
    .map(p => ({ ...p, importe: Math.round(p.importe * 100) / 100 }))
    .sort((a, b) => b.unidades - a.unidades);
  return {
    productos,
    totalUnidades: productos.reduce((s, p) => s + p.unidades, 0),
    totalImporte: Math.round(productos.reduce((s, p) => s + p.importe, 0) * 100) / 100,
  };
}

export async function queryRegistrosDePedido(pedidoId) {
  const resolveNombre = makeProductNameResolver(await loadCatalog());
  const productos = [];
  let cursor;
  do {
    const resp = await notion.databases.query({
      database_id: DB_REGISTROS,
      filter: { property: "Pedidos", relation: { contains: pedidoId } },
      start_cursor: cursor,
      page_size: 100,
    });
    for (const r of resp.results) {
      const nombre = resolveNombre(r);
      const uds = r.properties[PROP_UNIDADES]?.number || 0;
      if (nombre && uds > 0) productos.push({ nombre, unidades: uds });
    }
    cursor = resp.has_more ? resp.next_cursor : undefined;
  } while (cursor);
  return productos;
}

// ─── Radar de clientes dormidos (FEAT-67) ───

// Actividad de pedidos por cliente en los ultimos `dias` (por fecha de entrega,
// solo pasado). Devuelve [{ id, nombre, telefono, fechas[], importeTotal }]
export function queryClientesActividad(dias = 365) {
  return cached(`cli-actividad:${dias}`, ANALYTICS_TTL, () => _queryClientesActividadImpl(dias));
}
async function _queryClientesActividadImpl(dias) {
  const hoy = madridToday();
  const desde = addDays(hoy, -dias);
  const porCliente = new Map();
  const filas = [];   // { id, clienteId, importe } — para repararImportes al final
  let cursor;
  do {
    const resp = await notion.databases.query({
      database_id: DB_PEDIDOS,
      filter: {
        and: [
          { property: "Fecha entrega", date: { on_or_after: desde } },
          { property: "Fecha entrega", date: { before: addDays(hoy, 1) } },
        ],
      },
      start_cursor: cursor,
      page_size: 100,
    });
    for (const p of resp.results) {
      const clienteId = p.properties["Clientes"]?.relation?.[0]?.id;
      const fecha = p.properties["Fecha entrega"]?.date?.start?.slice(0, 10);
      if (!clienteId || !fecha) continue;
      if (!porCliente.has(clienteId)) {
        porCliente.set(clienteId, {
          id: clienteId,
          nombre: p.properties["AUX Nombre Cliente"]?.rollup?.array?.[0]?.title?.[0]?.plain_text || "¿?",
          telefono: p.properties[PROP_TELEFONO_PEDIDO]?.rollup?.array?.[0]?.phone_number || null,
          fechas: [],
          importeTotal: 0,
        });
      }
      porCliente.get(clienteId).fechas.push(fecha);
      filas.push({ id: p.id, clienteId, importe: p.properties[PROP_IMPORTE_ROLLUP]?.rollup?.number || 0 });
    }
    cursor = resp.has_more ? resp.next_cursor : undefined;
  } while (cursor);
  // Agregar importes DESPUÉS de reparar los rollups muertos (espejo FIX-68)
  await repararImportes(filas);
  for (const f of filas) porCliente.get(f.clienteId).importeTotal += f.importe;
  return [...porCliente.values()];
}

// (computeDormidos y fmtDormidosMsg → _briefs.js, Fase 4)

// ─── Metricas CEO (FEAT-69) ───

// Pedidos planos de los ultimos `dias` (por fecha de entrega, solo pasado):
// [{ fecha, clienteId, importe, estado }] — input de computeMetricasCEO
export function queryPedidosHistorico(dias = 400) {
  return cached(`hist-pedidos:${dias}`, ANALYTICS_TTL, () => _queryPedidosHistoricoImpl(dias));
}
async function _queryPedidosHistoricoImpl(dias) {
  const hoy = madridToday();
  const desde = addDays(hoy, -dias);
  const out = [];
  let cursor;
  do {
    const resp = await notion.databases.query({
      database_id: DB_PEDIDOS,
      filter: {
        and: [
          { property: "Fecha entrega", date: { on_or_after: desde } },
          { property: "Fecha entrega", date: { before: addDays(hoy, 1) } },
        ],
      },
      start_cursor: cursor,
      page_size: 100,
    });
    for (const p of resp.results) {
      const fecha = p.properties["Fecha entrega"]?.date?.start?.slice(0, 10);
      if (!fecha) continue;
      out.push({
        id: p.id,
        fecha,
        clienteId: p.properties["Clientes"]?.relation?.[0]?.id || null,
        importe: p.properties[PROP_IMPORTE_ROLLUP]?.rollup?.number || 0,
        estado: p.properties["Estado"]?.status?.name || "Sin empezar",
      });
    }
    cursor = resp.has_more ? resp.next_cursor : undefined;
  } while (cursor);
  await repararImportes(out);   // rollups muertos → Σ registros (espejo FIX-68)
  for (const p of out) delete p.id;
  return out;
}

// Fechas de alta de clientes (createdTime = primer registro en el sistema)
export function queryClientesAltas() {
  return cached(`cli-altas`, ANALYTICS_TTL, () => _queryClientesAltasImpl());
}
async function _queryClientesAltasImpl() {
  const out = [];
  let cursor;
  do {
    const resp = await notion.databases.query({
      database_id: DB_CLIENTES,
      start_cursor: cursor,
      page_size: 100,
    });
    for (const c of resp.results) {
      out.push({ id: c.id, alta: (c.created_time || "").slice(0, 10) });
    }
    cursor = resp.has_more ? resp.next_cursor : undefined;
  } while (cursor);
  return out;
}

// (computeMetricasCEO y fmtMetricasMsg → _briefs.js, Fase 4)

// Horario semanal completo desde BD Horario Negocio: array de 7 (indice = dia BD, 0=Lunes)
export async function queryHorarioSemana() {
  const resp = await notion.databases.query({ database_id: DB_HORARIO, page_size: 100 });
  const semana = Array.from({ length: 7 }, () => null);
  for (const page of resp.results) {
    const dia = page.properties["Día"]?.number;
    if (dia == null || dia < 0 || dia > 6) continue;
    const rt = prop => (page.properties[prop]?.rich_text || []).map(t => t.plain_text).join("").trim() || null;
    semana[dia] = {
      dia,
      abierto: page.properties["Abierto"]?.checkbox || false,
      apertura: rt("Hora apertura"),
      cierre: rt("Hora cierre"),
      apertura2: rt("Hora apertura 2"),
      cierre2: rt("Hora cierre 2"),
    };
  }
  return semana;
}

// (fmtHorarioSemanaMsg y DIAS_SEMANA → _briefs.js, Fase 4)

export async function findPedidoByNum(numPedido) {
  const resp = await notion.databases.query({
    database_id: DB_PEDIDOS,
    filter: { property: PROP_NUM_PEDIDO, unique_id: { equals: numPedido } },
    page_size: 1,
  });
  const p = resp.results[0];
  if (!p) return null;
  return {
    id: p.id,
    numPedido,
    cliente: p.properties["AUX Nombre Cliente"]?.rollup?.array?.[0]?.title?.[0]?.plain_text || "¿?",
    estado: p.properties["Estado"]?.status?.name || "Sin empezar",
    pagado: p.properties["Pagado al reservar"]?.checkbox || false,
    telefono: p.properties[PROP_TELEFONO_PEDIDO]?.rollup?.array?.[0]?.phone_number || null,
  };
}

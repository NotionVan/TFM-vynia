import { Client } from "@notionhq/client";
import { captureError } from "./_sentry.js";
// Estatico, como en _sentry.js (FIX-78): 11 ms y disponible en la primera
// invocacion de un proceso frio. Lo usa la revalidacion SWR de cachedStatus.
import { waitUntil } from "@vercel/functions";

const _client = new Client({ auth: process.env.NOTION_TOKEN });

// Raw client export — ONLY for batch operations that need withBudgetRetry
// (bypasses the Proxy auto-retry). Do NOT use for regular single calls.
export { _client as _rawClient };

// ─── Retry con backoff exponencial ───
// Base historica: 429 (rate limit), 502, 503. FIX-94 (VYNIA-GESTION-PEDIDOS-1A
// / -19 / -18) anade el 500 SOLO en lecturas; el porque esta en METODOS_LECTURA.
const RETRYABLE = new Set([429, 502, 503]);

// Metodos de LECTURA del SDK de Notion. Son idempotentes: repetirlos no crea ni
// cambia nada, asi que se pueden reintentar tambien ante un 500. Las escrituras
// (create/update) NO entran aqui a proposito: un 500 significa «falle
// procesando tu peticion», y la escritura PUEDE haberse aplicado — reintentarla
// duplicaria el registro. Es el fallo de INC-006/INC-007 y la leccion «una
// escritura que devuelve timeout puede haberse aplicado: verifica existencia
// antes de reintentar». Con 429/502/503 la peticion no llego a procesarse, por
// eso esos si se reintentan en todo tipo de metodo, como hasta ahora.
const METODOS_LECTURA = new Set(["query", "retrieve", "list"]);

export function esReintentable(status, esLectura = false) {
  if (RETRYABLE.has(status)) return true;
  // 500 = internal_server_error de Notion. Transitorio del lado de ellos.
  return esLectura && status === 500;
}

async function withRetry(fn, maxRetries = 3, { esLectura = false } = {}) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const retryable = esReintentable(err?.status, esLectura);
      if (attempt === maxRetries || !retryable) throw err;
      const wait = Math.min(1000 * 2 ** attempt, 8000) + Math.random() * 500;
      await new Promise(r => setTimeout(r, wait));
    }
  }
}

// Proxy: intercepta notion.*.method() y envuelve con retry automático
export const notion = new Proxy(_client, {
  get(target, ns) {
    const val = target[ns];
    if (!val || typeof val !== "object") return val;
    return new Proxy(val, {
      get(nsTarget, method) {
        if (typeof nsTarget[method] !== "function") return nsTarget[method];
        const esLectura = METODOS_LECTURA.has(String(method));
        return (...args) =>
          withRetry(() => nsTarget[method].call(nsTarget, ...args), 3, { esLectura });
      },
    });
  },
});

// ─── Retry with time budget (for batch operations under Vercel function deadline) ───
// Unlike withRetry, this checks remaining time before each retry attempt
// and aborts early instead of letting Vercel kill the handler mid-flight.
export async function withBudgetRetry(fn, deadlineMs, maxRetries = 4) {
  const start = Date.now();
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const retryable = err?.status === 429 || err?.status === 502 || err?.status === 503;
      if (attempt === maxRetries || !retryable) throw err;
      const wait = Math.min(1000 * 2 ** attempt, 8000) + Math.random() * 300;
      const remaining = deadlineMs - (Date.now() - start);
      if (remaining < wait + 500) {
        throw Object.assign(
          new Error(`Budget exceeded (${Date.now() - start}ms elapsed, need ${Math.round(wait + 500)}ms)`),
          { status: 408 }
        );
      }
      await new Promise(r => setTimeout(r, wait));
    }
  }
}

// ─── Cache server-side (persiste en instancias warm de Vercel) ───
// Supports stale-while-revalidate: after clearCached(), returns stale data
// instantly while refreshing in background. Max stale age = 2× TTL.
const _cache = new Map();

// Igual que `cached` pero informa de QUE camino se tomo (hit/stale/miss).
// Existe para el Server-Timing desglosado (Fase 0 de la auditoria UX): sin
// saber si una respuesta lenta fue cache-miss o no, las cifras de latencia no
// se pueden interpretar. `cached` delega aqui para que no haya dos copias de
// la logica SWR — la unica diferencia es que descarta el status.
export async function cachedStatus(key, ttlMs, fn) {
  const entry = _cache.get(key);
  if (entry) {
    const age = Date.now() - entry.ts;
    // Fresh: return immediately
    if (age < ttlMs && !entry.stale) return { data: entry.data, status: "hit" };
    // Stale (marked by clearCached or expired <2× TTL): return stale, revalidate in background
    if (entry.stale || age < ttlMs * 2) {
      // FIX-87: un fallo de Notion en revalidacion dejaba cero rastro. Se sigue
      // sirviendo la entrada stale, pero el fallo llega a Sentry via logError.
      // FIX-93 (VYNIA-GESTION-PEDIDOS-Y / -Z): la revalidacion corre DESPUES de
      // responder, y sin waitUntil Vercel congela el proceso con la peticion a
      // Notion en vuelo. Al descongelarlo (el siguiente request: el poll de
      // 120 s o el warm de cada 5 min) el timer de 60 s del SDK ya ha vencido
      // → RequestTimeoutError, o el socket TLS esta muerto → «socket
      // disconnected before secure TLS connection». Es el mismo motivo por el
      // que _sentry.js registra sus capturas con waitUntil. `ms` deja escrito
      // cuanto tardo el fallo: muy por encima de 60 000 = proceso congelado;
      // ≈ 60 000 = Notion lento de verdad. Fuera de una invocacion de Vercel
      // waitUntil no hace nada (y si lanzara, el catch lo absorbe).
      const t0 = Date.now();
      const revalidacion = fn()
        .then(data => _cache.set(key, { data, ts: Date.now() }))
        .catch(err => logError("cache.revalidate_failed", err, { key, ms: Date.now() - t0 }));
      try { waitUntil(revalidacion); } catch { /* fuera de Vercel */ }
      return { data: entry.data, status: "stale" };
    }
  }
  const data = await fn();
  _cache.set(key, { data, ts: Date.now() });
  return { data, status: "miss" };
}

export async function cached(key, ttlMs, fn) {
  const { data } = await cachedStatus(key, ttlMs, fn);
  return data;
}

// ─── Delay entre writes secuenciales ───
export const delay = (ms) => new Promise(r => setTimeout(r, ms));

// ─── Retry corto para fetch() a APIs externas ante sobrecarga transitoria
// (VYNIA-GESTION-PEDIDOS-G: Claude devolvió 529 "overloaded" y el bot lo
// propagaba como Error opaco sin reintentar). Distinto de withRetry/
// withBudgetRetry (para el SDK de Notion, que lanza errores con `.status`):
// aquí se retriea sobre el propio `Response` de `fetch`, sin consumir el
// body hasta que el caller decide que la respuesta es buena. Backoff corto
// (máx. ~1.3s de espera total con maxRetries=2) — cabe de sobra en el
// presupuesto de cualquier function serverless del proyecto (mínimo 60s).
export const OVERLOAD_STATUSES = new Set([429, 500, 503, 529]);
export async function fetchWithOverloadRetry(doFetch, maxRetries = 2) {
  let resp;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    resp = await doFetch();
    if (resp.ok || attempt === maxRetries || !OVERLOAD_STATUSES.has(resp.status)) return resp;
    await delay(Math.min(400 * 2 ** attempt, 3000) + Math.random() * 300);
  }
  return resp;
}

// ─── Notion property names with quirks (Fase 2 auditoria, FIX-54) ───
// Tildes y espacios trailing que YA han causado bugs en produccion.
// Regla NUNCA: no escribir estos nombres como literal fuera de este fichero.
export const PROP_UNIDADES = "Unidades ";                   // BD Registros — espacio trailing
export const PROP_TELEFONO_CLIENTE = "Teléfono";            // BD Clientes, phone_number — CON tilde (FIX-54)
export const PROP_TELEFONO_PEDIDO = "Teléfono";             // rollup en BD Pedidos — CON tilde (verificado contra la BD real 2026-07-04)
export const PROP_FECHA_ENTREGA_ROLLUP = "Fecha Entrega ";  // rollup BD Registros — espacio trailing
export const PROP_IMPORTE_REGISTRO = "Importe ";            // formula BD Registros — espacio trailing
export const PROP_IMPORTE_ROLLUP = "AUX Importe";           // rollup (sum) en BD Pedidos sobre la formula "Importe " de Registros
export const PROP_FECHA_CREACION = "Fecha Creación";        // BD Pedidos — CON tilde
export const PROP_NUM_PEDIDO = "Nº Pedido";                 // unique_id BD Pedidos

// El teléfono es el IDENTIFICADOR del cliente, SIN prefijo de país (FIX-59).
// España = 9 dígitos nacionales. Normaliza a esos 9 (últimos) para comparar/
// identificar: "+34 600 00 00 02", "0034600000002", "34600000002" y "600000002"
// son el MISMO cliente. Para wa.me se re-añade el 34 en `waLink`. Vive aquí
// (módulo base) para que lo usen queries, tracking y parse-order sin duplicar.
export function normalizeTel(tel) {
  const d = String(tel || "").replace(/\D/g, "");
  return d.length > 9 ? d.slice(-9) : d;
}

// ─── Que parece un telefono (una sola regla; 1H) ───
// Un texto es telefono si solo lleva digitos y separadores y, quitado el
// prefijo de pais (34 / 0034), tiene entre 6 y 9 digitos. Varios numeros
// juntos ("600000002, 612345678" o con "/" ";") son varios telefonos; mezclados
// con letras o sin separador explicito, no se tratan como telefono.
const RX_SOLO_TEL = /^[\d\s().+-]+$/;

function digitosNacionales(trozo) {
  const t = String(trozo || "").trim();
  if (!RX_SOLO_TEL.test(t)) return "";
  let d = t.replace(/\D/g, "");
  if (d.startsWith("0034")) d = d.slice(4);
  else if (d.length > 9 && d.startsWith("34")) d = d.slice(2);
  return d.length >= 6 && d.length <= 9 ? d : "";
}

// Numeros nacionales (normalizados, sin repetidos) que contiene el texto, o []
// si algun trozo no es un telefono.
export function telefonosEnTexto(texto) {
  const trozos = String(texto || "").split(/[,;/\n]/).map(t => t.trim()).filter(Boolean);
  if (!trozos.length) return [];
  const out = [];
  for (const t of trozos) {
    const d = digitosNacionales(t);
    if (!d) return [];
    if (!out.includes(d)) out.push(d);
  }
  return out;
}

export function esTelefono(texto) {
  return telefonosEnTexto(texto).length > 0;
}

// ─── Shared DB IDs ───
export const DB_PRODUCTOS = "ffffffff-ffff-4fff-8fff-000000000005";
export const DB_REGISTROS = "ffffffff-ffff-4fff-8fff-000000000008";
export const DB_PLANIFICACION = "ffffffff-ffff-4fff-8fff-000000000013";
export const DB_HORARIO = "ffffffff-ffff-4fff-8fff-000000000011";

export const DB_PEDIDOS = "ffffffff-ffff-4fff-8fff-000000000006";
export const DB_CLIENTES = "ffffffff-ffff-4fff-8fff-000000000001";
// Data source de Pedidos — SOLO para creacion via raw fetch con template
// (parent type data_source_id, distinto del database_id)
export const DS_PEDIDOS = "ffffffff-ffff-4fff-8fff-000000000004";

// ─── Cache invalidation (marks stale instead of deleting — SWR) ───
export function clearCached(key) {
  const entry = _cache.get(key);
  if (entry) entry.stale = true;
}

// ─── Hard-delete cache entries by prefix — use after writes (not SWR) ───
export function deleteCachedPrefix(prefix) {
  for (const key of _cache.keys()) {
    if (key.startsWith(prefix)) _cache.delete(key);
  }
}

// ─── Logging estructurado de errores (Fase 6 del plan de refactor) ───
// Un solo formato para TODOS los catch de los endpoints: JSON con campo `event`
// (filtrable en Vercel logs con "event:"), mensaje del error y campos extra.
// Antes convivían ~25 console.error planos ("Error creating registro: ...")
// invisibles al filtrar por event — justo en los write-paths con historial de
// incidentes, con retención de logs de 1 día en Vercel Pro.
// SENTRY-01: ademas del log, cada error se reporta a Sentry. Enganchar aqui
// (y no endpoint por endpoint) hace que los ~25 call sites de `logError` ya
// existentes queden cubiertos de golpe, sin tocar los write-paths.
export function logError(event, err, fields = {}) {
  // FIX-94: el status y el code del SDK de Notion viajan con el error pero no
  // se adjuntaban en ningun sitio, asi que en Sentry solo quedaba el texto. Las
  // issues -1A/-19/-18 («Cross-cell memcached access is not allowed») costaron
  // una investigacion entera para deducir que eran 500: el status hay que
  // leerlo, no inferirlo. Solo se añaden si existen y si el llamante no los
  // paso ya en `fields`.
  const extra = {};
  if (err?.status !== undefined && fields.status === undefined) extra.status = err.status;
  if (err?.code !== undefined && fields.code === undefined) extra.code = err.code;

  console.error(JSON.stringify({
    event,
    message: err?.message || String(err),
    ...extra,
    ...fields,
  }));
  // `captureError` es asincrona desde PERF-23 (import dinamico del SDK).
  // Promise.resolve la envuelve para que esto no reviente si algun test o
  // futuro refactor la deja devolviendo undefined: un TypeError aqui saldria
  // desde dentro del manejador de errores, que es el peor sitio posible.
  Promise.resolve(captureError(event, err, { ...extra, ...fields })).catch(() => {}); // nunca lanza
}

// ─── Server-Timing measurement ───
export async function withTiming(label, fn) {
  const start = Date.now();
  const data = await fn();
  return { data, ms: Date.now() - start };
}

// ─── Presupuesto de latencia por request (Fase 0 de la auditoria UX) ───
//
// `total;dur=` a secas no dice DONDE se va el tiempo: con 2 usuarias y ~150
// hits/dia el cuello no es el throughput sino la latencia hasta el primer byte
// util, y esa se reparte entre lambda fria, getUser() de Supabase y Notion.
// Sin este desglose no se puede decidir cual de las tres atacar — el plan de
// fases depende de estas cifras, asi que se emiten en produccion, no en local.
//
// `cold;desc=1` marca la PRIMERA invocacion de cada proceso de lambda: es la
// unica forma de medir la tasa de fríos real en horario de trabajo (los logs
// de Vercel no la exponen). Variable de modulo => una funcion serverless la
// pone a false tras su primer request y ya no vuelve hasta el siguiente frio.
let _procesoFrio = true;
export function marcarInvocacion() {
  const frio = _procesoFrio;
  _procesoFrio = false;
  return frio;
}

// Construye la cabecera. Solo numeros y hit/stale/miss/cold: nada de datos de
// clientes (la cabecera es visible para el navegador).
export function serverTiming({ total, auth, notion, cache, frio }) {
  const partes = [];
  if (Number.isFinite(auth)) partes.push(`auth;dur=${auth}`);
  if (Number.isFinite(notion)) partes.push(`notion;dur=${notion}`);
  if (cache) partes.push(`cache;desc=${cache}`);
  if (frio) partes.push("cold;desc=1");
  partes.push(`total;dur=${total}`);
  return partes.join(", ");
}

// ─── Notion property extractors (shared across API handlers) ───
export function extractTitle(prop) {
  if (!prop || prop.type !== "title") return "";
  return (prop.title || []).map((t) => t.plain_text).join("");
}

export function extractRichText(prop) {
  if (!prop || prop.type !== "rich_text") return "";
  return (prop.rich_text || []).map((t) => t.plain_text).join("");
}

export function extractDateStart(prop) {
  if (!prop || prop.type !== "date" || !prop.date) return "";
  return prop.date.start || "";
}

// ─── Resolución del nombre de producto de un registro (FIX-68) ───
// Cascada: fórmula "AUX Producto Texto" → título del registro → relation
// Productos cruzada con el catálogo. Desde ago-2026 la fórmula llega vacía por
// API y los títulos históricos son " ", así que en la práctica la relation es
// la única fuente fiable; las dos primeras se conservan por si Notion vuelve a
// servirlas y para registros sin relation.
export function makeProductNameResolver(catalog) {
  const byId = {};
  for (const c of catalog) byId[c.id] = c.nombre;
  return (reg) => {
    const aux = (reg.properties["AUX Producto Texto"]?.formula?.string || "").trim();
    if (aux) return aux;
    const title = extractTitle(reg.properties["Nombre"]).trim();
    if (title) return title;
    for (const rel of reg.properties["Productos"]?.relation || []) {
      if (byId[rel.id]) return byId[rel.id];
    }
    return "";
  };
}

// ─── Resolución del importe (espejo de FIX-68, INC ago-2026) ───
// Las fórmulas de Notion han dejado de llegar por API (misma familia que la
// fórmula "AUX Producto Texto"): la fórmula "Importe " de Registros y su rollup
// "AUX Importe" en Pedidos llegan a 0/null aunque en la UI de Notion se vean
// bien. El dato crudo (Unidades , relation Productos, Precio del catálogo)
// sigue intacto, así que la cascada es: valor de fórmula/rollup si viene >0 →
// Σ(Unidades × Precio de catálogo). El primer escalón se conserva por si
// Notion revive las fórmulas.
export function makeImporteResolver(catalog) {
  const resolveNombre = makeProductNameResolver(catalog);
  const priceByName = {};
  for (const c of catalog) priceByName[c.nombre.toLowerCase().trim()] = c.precio;

  // Importe de UNA línea de pedido (registro): fórmula → Unidades × Precio
  const importeRegistro = (reg) => {
    const f = reg.properties?.[PROP_IMPORTE_REGISTRO]?.formula?.number;
    if (typeof f === "number" && f > 0) return f;
    const uds = reg.properties?.[PROP_UNIDADES]?.number || 0;
    if (uds <= 0) return 0;
    const nombre = resolveNombre(reg);
    const precio = nombre ? (priceByName[nombre.toLowerCase().trim()] || 0) : 0;
    return uds * precio;
  };

  // Importe de un PEDIDO: rollup → Σ importes de sus registros
  const importePedido = (page, registros) => {
    const r = page.properties?.[PROP_IMPORTE_ROLLUP]?.rollup?.number;
    if (typeof r === "number" && r > 0) return r;
    const s = (registros || []).reduce((acc, reg) => acc + importeRegistro(reg), 0);
    return Math.round(s * 100) / 100;
  };

  return { importeRegistro, importePedido };
}

// ─── Shared catalog loader (cached 30min, used by registros.js + parse-order.js) ───
export async function loadCatalog() {
  return cached("productos", 1800000, async () => {
    const result = [];
    let cursor;
    do {
      const resp = await notion.databases.query({
        database_id: DB_PRODUCTOS,
        start_cursor: cursor,
        page_size: 100,
      });
      for (const page of resp.results) {
        const p = page.properties;
        const nombre = p["Nombre"]?.title?.[0]?.plain_text?.trim();
        const precio = p["Precio"]?.number;
        const cat = p["Categoría"]?.select?.name || "";
        if (nombre && precio != null) {
          result.push({ id: page.id, nombre, precio, cat });
        }
      }
      cursor = resp.has_more ? resp.next_cursor : undefined;
    } while (cursor);
    // FIX-85: el guard vive AQUI, dentro del fetch frio (una vez por cache-miss,
    // no por hit), y cubre a los 10 llamantes de golpe. Antes estaba en 3 de
    // ellos y faltaba justo en pedidos.js y _queries.js, donde INC-008/009 se
    // vieron de verdad. Un catalogo vacio repite ambos incidentes a la vez.
    if (result.length === 0) logError("catalogo.vacio", new Error("loadCatalog devolvio 0 productos"), { origen: "loadCatalog" });
    result.sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
    return result;
  });
}

import { supabase, getAuthToken } from "./lib/supabase.js";
import { borrarSnapshot } from "./utils/snapshotPedidos.js";

const API_BASE = "/api";

// ─── Request deduplication ───
const _inflight = new Map();
// POST dedup: hash(path+body) → {promise, ts}. Window 5s to prevent double-submit.
const _postDedup = new Map();
const POST_DEDUP_WINDOW = 5000;
// PERF-13: GET dedup with a tiny 200ms window. Catches the very common case
// of two simultaneous mounts (e.g., StrictMode double-render, two components
// each calling loadPedidos on mount, etc.) without holding stale promises
// long enough to mask real refresh intent. Failed promises are evicted
// immediately so retries are not blocked.
const _getDedup = new Map();
const GET_DEDUP_WINDOW = 200;

// ─── In-memory cache with SWR (GET only) ───
// PERF-09: TTL per endpoint, aligned with server-side cache TTLs in api/_notion.js
// so the client doesn't keep stale entries longer than the server itself does.
const _cache = new Map();
const CACHE_TTL_DEFAULT = 45000;
// Order matters: the first matching entry wins. Catalogo (`/registros?productos=true`)
// must come BEFORE the generic `/registros` rule.
const CACHE_TTL_RULES = [
  { match: (p) => p.startsWith("/registros?productos="), ttl: 300000 }, // catalogo
  { match: (p) => p.startsWith("/horario"),              ttl: 300000 }, // horario semanal
  { match: (p) => p.startsWith("/produccion"),           ttl: 60000 },  // produccion (incl. surplus + rango)
  { match: (p) => p.startsWith("/tracking"),             ttl: 15000 },  // tracking publico
  { match: (p) => p.startsWith("/pedidos"),              ttl: 10000 },  // listas + busquedas
];

export function ttlForPath(path) {
  for (const r of CACHE_TTL_RULES) {
    if (r.match(path)) return r.ttl;
  }
  return CACHE_TTL_DEFAULT;
}

function getCached(key) {
  const entry = _cache.get(key);
  if (!entry) return null;
  // key format: "GET:<path>" — strip prefix for TTL lookup
  const path = key.startsWith("GET:") ? key.slice(4) : key;
  const ttl = ttlForPath(path);
  const fresh = Date.now() - entry.ts <= ttl;
  return { data: entry.data, fresh };
}

export function invalidateApiCache() { _cache.clear(); _postDedup.clear(); _getDedup.clear(); }

export function invalidatePedidosCache() {
  for (const key of _cache.keys()) {
    if (key.startsWith("GET:/pedidos")) _cache.delete(key);
  }
}

const DEFAULT_TIMEOUT = 10000;
const SLOW_PATHS = ["/parse-order", "/registros"];

function doFetch(path, options = {}) {
  return (async () => {
    const timeout = SLOW_PATHS.some(p => path.startsWith(p)) ? 65000 : DEFAULT_TIMEOUT;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const token = await getAuthToken();
      const headers = {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      };
      const res = await fetch(`${API_BASE}${path}`, {
        ...options,
        headers,
        signal: controller.signal,
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({ error: "Unknown error" }));
        // Un 401 significa "tu credencial no vale": la unica salida es
        // re-loguear. Un servicio de auth caido YA NO llega aqui como 401 —
        // `api/_auth.js` lo devuelve como 503 desde el 7-sep, asi que no toca
        // la sesion y el error se propaga para que la UI avise y se reintente.
        //
        // La version anterior de esto intentaba distinguir los dos casos en el
        // CLIENTE, con un regex sobre el mensaje del servidor. No servia de
        // nada: `_auth.js` devolvia el mismo "Invalid or expired token" en los
        // dos casos, asi que el regex casaba siempre y el signOut se disparaba
        // igual. La discriminacion tiene que estar donde se conoce la causa.
        if (res.status === 401 && supabase) {
          borrarSnapshot(); // PERF-27: la silueta local muere con la sesion
          try { await supabase.auth.signOut(); } catch {}
        }
        throw new Error(errData.error || `API Error ${res.status}`);
      }
      return res.json();
    } catch (err) {
      if (err.name === "AbortError") {
        throw new Error(`Tiempo de espera agotado (${timeout / 1000}s)`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  })();
}

async function apiCall(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const key = method === "GET" ? `GET:${path}` : null;

  // Dedup: return existing in-flight promise for same GET
  if (key && _inflight.has(key)) return _inflight.get(key);

  // PERF-13: 200ms GET dedup window — catches duplicate requests that fire
  // just after a previous one resolved (cache miss → fast network → another
  // mount immediately calls the same endpoint). Failed promises are NOT
  // dedup'd (cleared on rejection so retries work).
  if (key) {
    const recent = _getDedup.get(key);
    if (recent && Date.now() - recent.ts < GET_DEDUP_WINDOW) return recent.promise;
  }

  // POST dedup: same path+body within 5s returns the original promise
  if (method === "POST" && options.body) {
    const postKey = `POST:${path}:${options.body}`;
    const existing = _postDedup.get(postKey);
    if (existing && Date.now() - existing.ts < POST_DEDUP_WINDOW) return existing.promise;
  }

  // Cache: return fresh data or stale data with background revalidation (SWR)
  if (key) {
    const cached = getCached(key);
    if (cached) {
      if (cached.fresh) return cached.data;
      // Stale: return immediately, revalidate in background
      const bgFetch = doFetch(path, options);
      bgFetch
        .then(data => _cache.set(key, { data, ts: Date.now() }))
        .catch(() => {}); // fire-and-forget
      return cached.data;
    }
  }

  const promise = doFetch(path, options);

  if (key) {
    _inflight.set(key, promise);
    // FIX-70: two-arg then — a rejection with no onRejected here would produce
    // a second, untracked promise chain that rejects unhandled (independently
    // of whatever the caller does with the `promise` returned below).
    promise
      .then(data => _cache.set(key, { data, ts: Date.now() }), () => {})
      .finally(() => _inflight.delete(key));
    // PERF-13: register in 200ms GET dedup window. Drop on failure so retries work.
    _getDedup.set(key, { promise, ts: Date.now() });
    promise.then(
      () => setTimeout(() => _getDedup.delete(key), GET_DEDUP_WINDOW),
      () => _getDedup.delete(key)
    );
  }

  // Store POST promise for dedup window — only keep successful ones
  if (method === "POST" && options.body) {
    const postKey = `POST:${path}:${options.body}`;
    _postDedup.set(postKey, { promise, ts: Date.now() });
    promise.then(
      () => setTimeout(() => _postDedup.delete(postKey), POST_DEDUP_WINDOW),
      () => _postDedup.delete(postKey) // Failed? Remove immediately so retry works
    );
  }

  return promise;
}

export const notion = {
  async loadAllPedidos() {
    return apiCall("/pedidos?filter=todos");
  },

  async loadPedidos() {
    return apiCall("/pedidos?filter=pendientes");
  },

  async loadPedidosByDate(fecha) {
    const params = fecha ? `?fecha=${fecha}` : "?filter=todos";
    return apiCall(`/pedidos${params}`);
  },

  async loadPedidosByCliente(clienteId) {
    return apiCall(`/pedidos?clienteId=${clienteId}&_t=${Date.now()}`);
  },

  async loadPedidoByNum(num) {
    return apiCall(`/pedidos?numPedido=${num}&_t=${Date.now()}`);
  },

  async cambiarEstado(pageId, nuevoEstado) {
    // Dual-write: update Estado + sync corresponding checkboxes
    const checkboxSync = {
      Recogido: { checkbox: nuevoEstado === "Recogido" },
      "No acude": { checkbox: nuevoEstado === "No acude" },
      Incidencia: { checkbox: nuevoEstado === "Incidencia" },
    };
    return apiCall(`/pedidos/${pageId}`, {
      method: "PATCH",
      body: JSON.stringify({
        properties: {
          Estado: { status: { name: nuevoEstado } },
          ...checkboxSync,
        },
      }),
    });
  },

  async updatePage(pageId, properties) {
    return apiCall(`/pedidos/${pageId}`, {
      method: "PATCH",
      body: JSON.stringify({ properties }),
    });
  },

  async archivarPedido(pageId) {
    return apiCall(`/pedidos/${pageId}`, {
      method: "PATCH",
      body: JSON.stringify({ archived: true }),
    });
  },

  async searchClientes(q) {
    return apiCall(`/clientes?q=${encodeURIComponent(q)}`);
  },

  async updateCliente(id, { nombre, telefono, email }) {
    return apiCall("/clientes", {
      method: "PATCH",
      body: JSON.stringify({ id, nombre, telefono, email }),
    });
  },

  async findOrCreateCliente(nombre, telefono) {
    return apiCall("/clientes", {
      method: "POST",
      body: JSON.stringify({ nombre, telefono }),
    });
  },

  async crearPedido(clienteNombre, clientePageId, fecha, hora, pagado, notas, lineas) {
    const fechaStr = hora ? `${fecha}T${hora}:00` : fecha;
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

    const properties = {
      Pedido: {
        title: [{ text: { content: `Pedido ${clienteNombre}` } }],
      },
      Clientes: {
        relation: [{ id: clientePageId }],
      },
      "Fecha entrega": {
        date: { start: fechaStr },
      },
      "Fecha Creación": {
        date: { start: today },
      },
      "Pagado al reservar": {
        checkbox: pagado,
      },
      Estado: {
        status: { name: "Sin empezar" },
      },
    };

    if (notas) {
      properties["Notas"] = {
        rich_text: [{ text: { content: notas } }],
      };
    }

    const pedidoRes = await apiCall("/pedidos", {
      method: "POST",
      body: JSON.stringify({ properties }),
    });

    if (!pedidoRes?.id) throw new Error("No se pudo crear el pedido");

    // FIX-50: Notion materializa la página del pedido asincrónicamente tras crearla
    // (template apply, índice de relations). Si el batch de registros corre antes,
    // pages.create acepta el payload pero descarta silenciosamente la relation Pedidos.
    // Mitigación temporal — la capa real es verify-and-repair en handlePostBatch.
    await new Promise(r => setTimeout(r, 800));

    // Create line items in a single batch request.
    // If registros fail, return the pedido anyway (it already exists in Notion)
    // so the optimistic UI can still inject it. Attach warning for the caller.
    try {
      const regResult = await apiCall("/registros", {
        method: "POST",
        body: JSON.stringify({
          pedidoPageId: pedidoRes.id,
          lineas: lineas.map(l => ({ productoNombre: l.nombre, cantidad: l.cantidad })),
        }),
      });
      if (regResult.failed?.length > 0) {
        pedidoRes._warning = `${regResult.created || 0}/${lineas.length} productos creados. Faltan: ${regResult.failed.join(", ")}`;
      } else if (lineas.length > 0 && (!regResult.created || regResult.created === 0)) {
        pedidoRes._warning = `No se crearon los productos (0 de ${lineas.length})`;
      }
      // FIX-50: registros creados pero con relation Pedidos no verificada en Notion.
      // Server-side ya construye un _warning detallado; lo concatenamos si coexiste
      // con otro warning (failed/created=0) para que el usuario vea ambos motivos.
      if (regResult.repairFailed > 0) {
        const repairMsg = regResult._warning || `${regResult.repairFailed} registro(s) creados sin vínculo verificado al pedido`;
        pedidoRes._warning = pedidoRes._warning ? `${pedidoRes._warning} · ${repairMsg}` : repairMsg;
      }
    } catch (regErr) {
      pedidoRes._warning = `No se pudieron añadir los productos: ${regErr.message}`;
    }

    return pedidoRes;
  },

  async crearRegistro(pedidoPageId, productoNombre, cantidad) {
    return apiCall("/registros", {
      method: "POST",
      body: JSON.stringify({ pedidoPageId, productoNombre, cantidad }),
    });
  },

  // PERF-29: mismo endpoint en modo batch que ya usa crearPedido — un solo
  // POST /api/registros con todas las lineas en vez de N secuenciales.
  // `lineas` llega con la forma { nombre, cantidad, precio? } (la que maneja
  // el modal de detalle); el backend solo necesita { productoNombre, cantidad }.
  async crearRegistrosBatch(pedidoPageId, lineas) {
    return apiCall("/registros", {
      method: "POST",
      body: JSON.stringify({
        pedidoPageId,
        lineas: lineas.map(l => ({ productoNombre: l.nombre, cantidad: l.cantidad })),
      }),
    });
  },

  async loadRegistros(pedidoId) {
    return apiCall(`/registros?pedidoId=${pedidoId}`);
  },

  async deleteRegistros(registroIds) {
    return apiCall("/registros", {
      method: "DELETE",
      body: JSON.stringify({ registroIds }),
    });
  },

  async findOrphanRegistros() {
    return apiCall(`/registros?orphans=true&_t=${Date.now()}`);
  },

  // Detection only — does NOT delete. Used by cleanupOrphanRegistros to
  // surface clientes without any pedido (left over from failed crearPedido).
  async findOrphanClientes() {
    return apiCall(`/clientes?orphans=true&_t=${Date.now()}`);
  },

  async loadProduccion(fecha) {
    return apiCall(`/produccion?fecha=${fecha}`);
  },

  async loadProduccionRango(fecha, rango = 7) {
    return apiCall(`/produccion?fecha=${fecha}&rango=${rango}`);
  },

  async loadSurplus(fecha) {
    return apiCall(`/produccion?surplus=true&fecha=${fecha}`);
  },

  async saveSurplus(fecha, plan) {
    return apiCall("/produccion", {
      method: "POST",
      body: JSON.stringify({ surplus: true, fecha, plan }),
    });
  },

  async loadProductos() {
    return apiCall("/registros?productos=true");
  },

  async loadHorario() {
    return apiCall("/horario");
  },

  async saveHorarioDia(dia, data) {
    return apiCall("/horario", {
      method: "PATCH",
      body: JSON.stringify({ dia, ...data }),
    });
  },

  async parseWhatsApp(text, senderName, senderPhone, imageBase64) {
    return apiCall("/parse-order", {
      method: "POST",
      body: JSON.stringify({ text, senderName, senderPhone, imageBase64 }),
    });
  },
};

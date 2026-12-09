// ─── PERF-27: ultimo estado conocido de la lista de pedidos, SIN datos de clientes ───
//
// Lo que Elena ve al abrir la app es un logo girando ~1,2-1,7 s (medido el
// 8-sep con la sesion de Javi, cuatro cargas, sin ningun arranque en frio):
// el 80 % es `/api/pedidos` esperando a Notion. Este modulo guarda en
// localStorage la ESTRUCTURA de la ultima lista que se pinto —ids, fecha,
// hora, estado, pagado, numero, productos e importe— para que la siguiente
// apertura pinte al instante la silueta real del dia (cuantas tarjetas, en que
// franja, en que estado, con que productos) mientras la red trae el resto.
//
// Decision de Javi (8-sep-2026): en el dispositivo NO se guarda ningun dato
// personal de clientes. Ni nombre, ni telefono, ni el titulo del pedido (que
// lleva el nombre), ni las notas (texto libre: puede llevar cualquier cosa),
// ni el id de la pagina de cliente. Por eso el snapshot se construye por
// ALLOW-LIST explicita (`CAMPOS_SNAPSHOT`), nunca copiando el objeto: un
// campo nuevo en el pedido no entra aqui salvo que alguien lo añada a la
// lista a proposito. El test de PERF-27 serializa el snapshot y busca los
// nombres, telefonos y notas de los pedidos de prueba: si aparecen, rojo.
//
// El snapshot es una HIPOTESIS, no un dato: las tarjetas que salen de aqui
// llevan `_snapshot: true`, pintan el cliente como placeholder y no admiten
// ninguna accion (estado, pagado, cancelar, fecha, notas, productos) hasta que
// `/api/pedidos` responde y `usePedidos` lo sustituye entero. Un pedido puede
// haber cambiado de estado, de fecha o haberse cancelado desde el bot o desde
// otro movil: actuar sobre la copia vieja seria actuar sobre un pedido
// equivocado. Se borra en signOut (y en el SIGNED_OUT de Supabase, que es el
// camino del 401).
//
// NUNCA lanza: Safari en privado puede tirar al tocar localStorage, y un
// snapshot corrupto solo significa «hoy no hay silueta».

export const SNAPSHOT_KEY = "vynia-pedidos-snapshot";
export const SNAPSHOT_VERSION = 1;
// Mas viejo que esto no se pinta aunque la fecha coincida: una silueta de
// primera hora de la mañana a ultima hora de la tarde engaña mas que ayuda.
export const SNAPSHOT_MAX_EDAD_MS = 12 * 60 * 60 * 1000;

// Lo UNICO que viaja al dispositivo. Ampliar esta lista es una decision de
// producto (regla del 8-sep), no un detalle de implementacion.
export const CAMPOS_SNAPSHOT = Object.freeze([
  "id", "fecha", "hora", "estado", "pagado", "numPedido", "productos", "importe",
]);

// Campos que existen en el pedido y que NO deben entrar jamas. Estan aqui como
// documentacion ejecutable: el test los busca en el JSON guardado.
export const CAMPOS_PROHIBIDOS = Object.freeze([
  "cliente", "nombre", "tel", "telefono", "notas", "clienteId", "pedidoTitulo",
]);

// `productos` es texto que sale de los NOMBRES de los registros de Notion
// (`api/_notion.js`, resolver en cascada). Hoy el titulo del registro es " "
// y el nombre se resuelve desde la relacion al catalogo (FIX-68), pero si
// alguien escribiera un `Nombre` a mano en un registro —«Tarta para Ana
// Ruiz»— ese texto humano llegaria aqui y acabaria en el dispositivo. Por eso
// al GUARDAR solo pasan las lineas «Nx <nombre>» cuyo nombre existe en el
// catalogo local; lo demas se descarta de la silueta (hallazgo 3 de la
// revision de PERF-27). Sin catalogo no se guarda ninguna linea: el filtro
// falla cerrado, nunca abierto.
export function filtrarProductosPorCatalogo(texto, nombresCatalogo) {
  if (typeof texto !== "string" || !texto) return "";
  if (!(nombresCatalogo instanceof Set) || nombresCatalogo.size === 0) return "";
  return texto.split(",").map((s) => s.trim()).filter((s) => {
    const m = s.match(/^(\d+)x\s+(.+)$/);
    return !!m && nombresCatalogo.has(m[2].trim().toLowerCase());
  }).join(", ");
}

export function nombresDeCatalogo(catalogo) {
  const out = new Set();
  for (const c of Array.isArray(catalogo) ? catalogo : []) {
    if (c && typeof c.nombre === "string" && c.nombre.trim()) out.add(c.nombre.trim().toLowerCase());
  }
  return out;
}

function aplanarProductos(v) {
  if (Array.isArray(v)) {
    // Array de registros (modal abierto): se aplana a "2x Cookie, 1x Brownie",
    // que es lo que la tarjeta pinta. Nunca se guardan los objetos enteros.
    return v.map((x) => (x && typeof x === "object" ? `${x.unidades ?? x.cantidad ?? 1}x ${x.nombre || ""}`.trim() : String(x))).join(", ");
  }
  return typeof v === "string" ? v : undefined;
}

// `nombresCatalogo` solo se pasa al GUARDAR (es cuando hay catalogo a mano);
// al LEER, `pick` vuelve a aplicar la allow-list de claves y nada mas.
function pick(pedido, nombresCatalogo) {
  const out = {};
  for (const k of CAMPOS_SNAPSHOT) {
    let v = pedido?.[k];
    if (v === undefined) continue;
    if (k === "productos") {
      v = aplanarProductos(v);
      if (v === undefined) continue;
      if (nombresCatalogo) v = filtrarProductosPorCatalogo(v, nombresCatalogo);
    }
    out[k] = v;
  }
  return out;
}

/** Construye el snapshot en memoria (sin tocar localStorage). Exportado para tests. */
export function construirSnapshot(pedidos, fecha, ahora = Date.now(), catalogo = undefined) {
  const lista = Array.isArray(pedidos) ? pedidos : [];
  const nombres = nombresDeCatalogo(catalogo);
  return {
    v: SNAPSHOT_VERSION,
    ts: ahora,
    fecha: fecha || "",
    pedidos: lista.filter((p) => p && p.id && !p._snapshot).map((p) => pick(p, nombres)),
  };
}

export function guardarSnapshot(pedidos, fecha, catalogo = undefined) {
  try {
    const snap = construirSnapshot(pedidos, fecha, Date.now(), catalogo);
    if (!snap.fecha) return false;
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snap));
    return true;
  } catch {
    return false;
  }
}

/**
 * Devuelve los pedidos del snapshot para `fecha`, ya en la forma que espera la
 * UI (con `_snapshot: true` y los campos de cliente vacios), o `null` si no
 * hay, no es de esa fecha, esta caducado o esta corrupto.
 */
export function leerSnapshot(fecha, ahora = Date.now()) {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const snap = JSON.parse(raw);
    if (!snap || snap.v !== SNAPSHOT_VERSION) return null;
    if (!fecha || snap.fecha !== fecha) return null;
    if (typeof snap.ts !== "number" || ahora - snap.ts > SNAPSHOT_MAX_EDAD_MS || snap.ts > ahora + 60000) return null;
    if (!Array.isArray(snap.pedidos)) return null;
    return snap.pedidos
      // Tipos minimos que la tarjeta da por hechos: un `estado` que no sea
      // texto o un `importe` que no sea numero (snapshot manipulado o de un
      // formato que ya no existe) rompen el render; mejor una tarjeta menos.
      .filter((p) => p && typeof p.id === "string" && typeof p.estado === "string" && typeof p.importe === "number")
      .map((p) => ({
        // Se vuelve a pasar por la allow-list al LEER: un snapshot manipulado
        // a mano en el navegador tampoco puede colar campos.
        ...pick(p),
        cliente: "", nombre: "", tel: "", notas: "", clienteId: null,
        _snapshot: true,
      }));
  } catch {
    return null;
  }
}

export function borrarSnapshot() {
  try { localStorage.removeItem(SNAPSHOT_KEY); } catch { /* nada que borrar */ }
}

import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks de dependencias (Fase 3: comportamiento real del helper unico) ───
const _pagesCreate = vi.fn();
const _pagesUpdate = vi.fn();
const _rawCreate = vi.fn();
const _rawRetrieve = vi.fn();
const _rawUpdate = vi.fn();
let _catalog = [];
vi.mock("../api/_notion.js", () => ({
  logError: (event, err, fields) => {},
  notion: { pages: { create: (...a) => _pagesCreate(...a), update: (...a) => _pagesUpdate(...a) } },
  _rawClient: {
    pages: {
      create: (...a) => _rawCreate(...a),
      retrieve: (...a) => _rawRetrieve(...a),
      update: (...a) => _rawUpdate(...a),
    },
  },
  delay: () => Promise.resolve(),
  loadCatalog: () => Promise.resolve(_catalog),
  deleteCachedPrefix: () => {},
  withBudgetRetry: (fn) => fn(),  // sin retry en tests
  PROP_UNIDADES: "Unidades ",
  PROP_TELEFONO_CLIENTE: "Teléfono",
  DB_REGISTROS: "registros-id",
  DB_CLIENTES: "clientes-id",
  DS_PEDIDOS: "ds-pedidos-id",
  normalizeTel: (t) => { const d = String(t ?? "").replace(/\D/g, ""); return d.length > 9 ? d.slice(-9) : d; },
}));

const _notify = vi.fn(() => Promise.resolve({ ok: true }));
vi.mock("../api/_notify.js", () => ({
  notifyTelegram: (...a) => _notify(...a),
  esc: (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
}));

// resolveClienteExistente mockeado (encapsula la busqueda telefono+nombre)
const _resolve = vi.fn();
vi.mock("../api/_queries.js", () => ({
  resolveClienteExistente: (...a) => _resolve(...a),
}));

const { findOrCreateCliente, createRegistrosBatch } = await import("../api/_pedidos-write.js");

beforeEach(() => {
  vi.clearAllMocks();
  _catalog = [
    { nombre: "Brownie", id: "prod-brownie" },
    { nombre: "Hogaza rústica", id: "prod-hogaza" },
  ];
});

describe("findOrCreateCliente — telefono+nombre, fin de duplicados (Fase 3)", () => {
  it("REUTILIZA la ficha resuelta (por telefono o nombre) sin crear duplicado", async () => {
    _resolve.mockResolvedValueOnce({ id: "c1", nombre: "Belén García", telefono: "612345678", matchedBy: "telefono" });
    const res = await findOrCreateCliente("belen garcia", "612345678");
    expect(res).toMatchObject({ id: "c1", created: false, nombre: "Belén García" });
    expect(_pagesCreate).not.toHaveBeenCalled();
    expect(_pagesUpdate).not.toHaveBeenCalled();
  });

  it("CREA si el resolver no encuentra a nadie", async () => {
    _resolve.mockResolvedValueOnce(null);
    _pagesCreate.mockResolvedValueOnce({ id: "c-new" });
    const res = await findOrCreateCliente("Cliente Nuevo", "666777888");
    expect(res).toEqual({ id: "c-new", created: true, nombre: "Cliente Nuevo" });
    const props = _pagesCreate.mock.calls[0][0].properties;
    expect(props["Teléfono"]).toEqual({ phone_number: "666777888" }); // propiedad con tilde
  });

  it("fillPhone: existe SIN telefono + traemos uno → COMPLETA la ficha (pages.update)", async () => {
    _resolve.mockResolvedValueOnce({ id: "c2", nombre: "Josele", telefono: null, matchedBy: "nombre" });
    _pagesUpdate.mockResolvedValueOnce({});
    const res = await findOrCreateCliente("Josele", "34600000002", { fillPhone: true });
    expect(res).toMatchObject({ id: "c2", created: false, phoneFilled: true });
    expect(_pagesUpdate).toHaveBeenCalledOnce();
    // FIX-59: se guarda el teléfono canónico (nacional, sin prefijo de país)
    expect(_pagesUpdate.mock.calls[0][0].properties["Teléfono"]).toEqual({ phone_number: "600000002" });
    expect(_pagesCreate).not.toHaveBeenCalled();
  });

  it("SIN fillPhone (default): existe sin telefono → reusa tal cual, NO toca la ficha", async () => {
    _resolve.mockResolvedValueOnce({ id: "c3", nombre: "Josele", telefono: null, matchedBy: "nombre" });
    const res = await findOrCreateCliente("Josele", "34600000002");
    expect(res).toMatchObject({ id: "c3", created: false });
    expect(res.phoneFilled).toBeUndefined();
    expect(_pagesUpdate).not.toHaveBeenCalled();
  });

  it("dropea telefono invalido (<6 digitos) al crear", async () => {
    _resolve.mockResolvedValueOnce(null);
    _pagesCreate.mockResolvedValueOnce({ id: "c4" });
    await findOrCreateCliente("X", "12");
    expect(_pagesCreate.mock.calls[0][0].properties["Teléfono"]).toBeUndefined();
  });
});

// VYNIA-GESTION-PEDIDOS-E: match por NOMBRE con telefono DISTINTO al guardado
// (posible persona real distinta con el mismo nombre) NUNCA se reusa — se crea
// una ficha nueva con el telefono real de este pedido en vez de atar el pedido
// a la persona equivocada.
describe("findOrCreateCliente — telefonoConflicto NUNCA fusiona (VYNIA-GESTION-PEDIDOS-E)", () => {
  it("resolve con telefonoConflicto:true → CREA ficha nueva, no reusa la existente", async () => {
    _resolve.mockResolvedValueOnce({ id: "c-otra-persona", nombre: "Maria Garcia", telefono: "611222333", matchedBy: "nombre", telefonoConflicto: true });
    _pagesCreate.mockResolvedValueOnce({ id: "c-nueva" });
    const res = await findOrCreateCliente("Maria Garcia", "699888777");
    expect(res).toMatchObject({ id: "c-nueva", created: true, nombre: "Maria Garcia", telefonoConflicto: true, conflictoConId: "c-otra-persona" });
    expect(_pagesCreate).toHaveBeenCalledOnce();
    const props = _pagesCreate.mock.calls[0][0].properties;
    expect(props["Teléfono"]).toEqual({ phone_number: "699888777" }); // el telefono REAL de este pedido, no el de la ficha ajena
    expect(_pagesUpdate).not.toHaveBeenCalled(); // nunca se toca la ficha del otro cliente
  });

  it("fillPhone no rescata un telefonoConflicto — sigue creando ficha nueva", async () => {
    _resolve.mockResolvedValueOnce({ id: "c-otra-persona", nombre: "Antonio Fernandez", telefono: "611222333", matchedBy: "nombre", telefonoConflicto: true });
    _pagesCreate.mockResolvedValueOnce({ id: "c-nueva2" });
    const res = await findOrCreateCliente("Antonio Fernandez", "699888777", { fillPhone: true });
    expect(res).toMatchObject({ id: "c-nueva2", created: true });
    expect(_pagesUpdate).not.toHaveBeenCalled();
  });
});

describe("createRegistrosBatch — verify-and-repair + alerta FEAT-63 (compartido app+bot)", () => {
  it("happy path: crea registros, verify OK, sin alerta", async () => {
    _rawCreate.mockResolvedValue({ id: "reg-1" });
    _rawRetrieve.mockResolvedValue({ properties: { Pedidos: { relation: [{ id: "ped-1" }] } } });
    const out = await createRegistrosBatch("ped-1", [{ productoNombre: "Brownie", cantidad: 2 }], { budgetMs: 55000 });
    expect(out.created).toBe(1);
    expect(out.failed).toEqual([]);
    expect(out.repairFailed).toBe(0);
    expect(_notify).not.toHaveBeenCalled();
  });

  it("relation vacia tras create → REPARA (update + re-verify OK)", async () => {
    _rawCreate.mockResolvedValue({ id: "reg-2" });
    _rawRetrieve
      .mockResolvedValueOnce({ properties: { Pedidos: { relation: [] } } })       // 1ª: vacia
      .mockResolvedValueOnce({ properties: { Pedidos: { relation: [{ id: "ped-1" }] } } }); // tras repair: OK
    const out = await createRegistrosBatch("ped-1", [{ productoNombre: "Brownie", cantidad: 1 }]);
    expect(out.created).toBe(1);
    expect(out.repaired).toBe(1);
    expect(out.repairFailed).toBe(0);
    expect(_rawUpdate).toHaveBeenCalledOnce(); // se forzo la relation
  });

  it("producto fuera de catalogo → failed + ALERTA Telegram FEAT-63", async () => {
    _rawCreate.mockResolvedValue({ id: "reg-3" });
    _rawRetrieve.mockResolvedValue({ properties: { Pedidos: { relation: [{ id: "ped-1" }] } } });
    const out = await createRegistrosBatch("ped-1", [
      { productoNombre: "Brownie", cantidad: 1 },
      { productoNombre: "Producto Inexistente", cantidad: 2 },
    ]);
    expect(out.created).toBe(1);
    expect(out.failed).toEqual(["Producto Inexistente"]);
    expect(_notify).toHaveBeenCalledOnce();
    expect(_notify.mock.calls[0][0]).toContain("Pedido con productos incompletos");
  });

  it("alertOnIncomplete:false NO alerta aunque falte producto", async () => {
    _rawCreate.mockResolvedValue({ id: "reg-4" });
    _rawRetrieve.mockResolvedValue({ properties: { Pedidos: { relation: [{ id: "ped-1" }] } } });
    await createRegistrosBatch("ped-1", [{ productoNombre: "Inexistente", cantidad: 1 }], { alertOnIncomplete: false });
    expect(_notify).not.toHaveBeenCalled();
  });
});

// ─── Ref oculto: roundtrip encode → decode desde entities (v2.33) ───
describe("ref oculto en enlace (decode desde entities)", () => {
  const REF_URL = "https://pedidos.example.com/r/";
  const encodeRef = ref => Buffer.from(JSON.stringify(ref), "utf8").toString("base64url");
  // replica de decodeRefFromMessage (funcion interna del webhook)
  const decodeRefFromMessage = (message) => {
    for (const e of message?.entities || []) {
      if (e.type === "text_link" && typeof e.url === "string" && e.url.startsWith(REF_URL)) {
        try { return JSON.parse(Buffer.from(e.url.slice(REF_URL.length), "base64url").toString("utf8")); } catch {}
      }
    }
    // fallback texto viejo "ref:<base64>"
    const line = (message?.text || "").split("\n").find(l => l.trim().startsWith("ref:"));
    if (!line) return null;
    try { return JSON.parse(Buffer.from(line.trim().slice(4), "base64url").toString("utf8")); } catch { return null; }
  };

  it("decodifica el ref del enlace oculto (entities)", () => {
    const ref = { cliente: "Josele", fecha: "2026-07-08", lineas: [{ nombre: "Brownie", cantidad: 2 }] };
    const message = { text: "Confirmar pedido\n· 2x Brownie", entities: [{ type: "text_link", url: REF_URL + encodeRef(ref) }] };
    expect(decodeRefFromMessage(message)).toEqual(ref);
  });

  it("fallback: mensaje viejo con ref: visible sigue funcionando", () => {
    const ref = { cliente: "Ana", fecha: "2026-07-09", lineas: [] };
    const message = { text: `Confirmar\nref:${encodeRef(ref)}` };
    expect(decodeRefFromMessage(message)).toEqual(ref);
  });

  it("null si no hay ni entity ni linea ref", () => {
    expect(decodeRefFromMessage({ text: "hola sin nada" })).toBeNull();
  });
});

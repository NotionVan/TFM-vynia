/**
 * FIX-93 · VYNIA-GESTION-PEDIDOS-16: borrar registros es idempotente.
 *
 * `DELETE /api/registros` archivaba con Promise.all: un id que YA estaba
 * archivado hacia que Notion respondiera 400 «Can't edit block that is
 * archived», la peticion entera acababa en 500 y los lotes siguientes (ids 11+)
 * ni se intentaban. Pedido por Elena el 20-sep; 2 eventos en produccion
 * (13 y 22-sep). Aqui el error es la clase REAL del SDK con el cuerpo que
 * devolvio Notion, no un objeto inventado.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { APIResponseError } from "@notionhq/client";

const _update = vi.fn();
const _retrieve = vi.fn();
const _logError = vi.fn();

vi.mock("../api/_notion.js", () => ({
  logError: (...a) => _logError(...a),
  _rawClient: { pages: {} },
  notion: {
    databases: { query: vi.fn() },
    pages: {
      update: (...a) => _update(...a),
      retrieve: (...a) => _retrieve(...a),
    },
  },
  loadCatalog: vi.fn(),
  deleteCachedPrefix: vi.fn(),
  withBudgetRetry: (fn) => fn(),
  delay: () => Promise.resolve(),
  cached: async (_k, _ttl, fn) => fn(),
  makeProductNameResolver: () => () => "",
  PROP_UNIDADES: "Unidades ",
  DB_REGISTROS: "registros-id",
  DB_PRODUCTOS: "productos-id",
}));
vi.mock("../api/_auth.js", () => ({ withAuth: (h) => h }));

const { default: handler } = await import("../api/registros.js");

function mockRes() {
  return {
    statusCode: null,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader() { return this; },
  };
}
const del = (registroIds) => ({ method: "DELETE", body: { registroIds }, headers: {}, query: {} });

// El error tal como lo construye el SDK a partir de la respuesta de Notion
// (buildRequestError → APIResponseError), con el texto literal de la -16.
function errorArchivado() {
  return new APIResponseError({
    code: "validation_error",
    status: 400,
    message: "Can't edit block that is archived. You must unarchive the block before editing.",
    headers: {},
    rawBodyText: "",
  });
}

beforeEach(() => {
  _update.mockReset();
  _retrieve.mockReset();
  _logError.mockReset();
});

describe("FIX-93 · DELETE /api/registros es idempotente (VYNIA-GESTION-PEDIDOS-16)", () => {
  it("camino normal: archiva todos, 200, y no consulta el estado de ninguna pagina", async () => {
    _update.mockResolvedValue({});
    const res = mockRes();
    await handler(del(["r1", "r2", "r3"]), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, archivados: 3, yaArchivados: 0 });
    expect(_update).toHaveBeenCalledTimes(3);
    expect(_update).toHaveBeenCalledWith({ page_id: "r1", archived: true });
    expect(_retrieve).not.toHaveBeenCalled();
    expect(_logError).not.toHaveBeenCalled();
  });

  it("el caso de la -16: un registro YA archivado cuenta como borrado → 200, sin Sentry", async () => {
    _update.mockImplementation(async ({ page_id }) => {
      if (page_id === "r2") throw errorArchivado();
      return {};
    });
    _retrieve.mockResolvedValue({ id: "r2", archived: true });
    const res = mockRes();
    await handler(del(["r1", "r2", "r3"]), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, archivados: 2, yaArchivados: 1 });
    expect(_retrieve).toHaveBeenCalledTimes(1);
    expect(_retrieve).toHaveBeenCalledWith({ page_id: "r2" });
    expect(_logError).not.toHaveBeenCalled();
  });

  it("borrar dos veces lo mismo (doble toque, reintento del cliente) da 200 las dos", async () => {
    const archivadas = new Set();
    _update.mockImplementation(async ({ page_id }) => {
      if (archivadas.has(page_id)) throw errorArchivado();
      archivadas.add(page_id);
      return {};
    });
    _retrieve.mockImplementation(async ({ page_id }) => ({ id: page_id, archived: archivadas.has(page_id) }));
    const r1 = mockRes();
    await handler(del(["a", "b"]), r1);
    const r2 = mockRes();
    await handler(del(["a", "b"]), r2);
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(r2.body).toEqual({ ok: true, archivados: 0, yaArchivados: 2 });
    expect(_logError).not.toHaveBeenCalled();
  });

  it("una pagina en la papelera (in_trash) tambien cuenta como ya borrada", async () => {
    _update.mockRejectedValue(errorArchivado());
    _retrieve.mockResolvedValue({ id: "r1", archived: false, in_trash: true });
    const res = mockRes();
    await handler(del(["r1"]), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.yaArchivados).toBe(1);
  });

  it("con mas de 10 ids, un archivado en el PRIMER lote ya no impide intentar el segundo", async () => {
    const ids = Array.from({ length: 13 }, (_, i) => `r${i}`);
    _update.mockImplementation(async ({ page_id }) => {
      if (page_id === "r3") throw errorArchivado();
      return {};
    });
    _retrieve.mockResolvedValue({ archived: true });
    const res = mockRes();
    await handler(del(ids), res);
    expect(res.statusCode).toBe(200);
    expect(_update).toHaveBeenCalledTimes(13);
    expect(_update.mock.calls.map((c) => c[0].page_id)).toEqual(ids);
    expect(res.body).toEqual({ ok: true, archivados: 12, yaArchivados: 1 });
  });

  it("NO se traga otros errores: un 400 sobre una pagina que NO esta archivada → 500 y a Sentry", async () => {
    const err400 = new APIResponseError({ code: "validation_error", status: 400, message: "body failed validation", headers: {}, rawBodyText: "" });
    _update.mockImplementation(async ({ page_id }) => {
      if (page_id === "r2") throw err400;
      return {};
    });
    _retrieve.mockResolvedValue({ id: "r2", archived: false, in_trash: false });
    const res = mockRes();
    await handler(del(["r1", "r2", "r3"]), res);
    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ error: "body failed validation", failed: ["r2"], archivados: 2, yaArchivados: 0 });
    expect(_logError).toHaveBeenCalledTimes(1);
    expect(_logError.mock.calls[0][0]).toBe("registros.delete_failed");
    expect(_logError.mock.calls[0][1]).toBe(err400);
    expect(_logError.mock.calls[0][2]).toMatchObject({ fallidos: 1, total: 3, ids: ["r2"] });
  });

  it("un error que no es 400 (404, 5xx, red) ni siquiera consulta el estado: 500 directo", async () => {
    const err404 = new APIResponseError({ code: "object_not_found", status: 404, message: "Could not find page", headers: {}, rawBodyText: "" });
    _update.mockRejectedValue(err404);
    const res = mockRes();
    await handler(del(["r1"]), res);
    expect(res.statusCode).toBe(500);
    expect(_retrieve).not.toHaveBeenCalled();
    expect(_logError).toHaveBeenCalledTimes(1);
  });

  it("si la comprobacion de estado falla, gana el error ORIGINAL (no se da por borrado a ciegas)", async () => {
    const original = errorArchivado();
    _update.mockRejectedValue(original);
    _retrieve.mockRejectedValue(new Error("Notion 502"));
    const res = mockRes();
    await handler(del(["r1"]), res);
    expect(res.statusCode).toBe(500);
    expect(res.body.failed).toEqual(["r1"]);
    expect(_logError.mock.calls[0][1]).toBe(original);
  });

  it("un fallo REAL en el primer lote tampoco impide intentar el segundo (antes se paraba)", async () => {
    const ids = Array.from({ length: 13 }, (_, i) => `r${i}`);
    const err404 = new APIResponseError({ code: "object_not_found", status: 404, message: "Could not find page", headers: {}, rawBodyText: "" });
    _update.mockImplementation(async ({ page_id }) => {
      if (page_id === "r2") throw err404;
      return {};
    });
    const res = mockRes();
    await handler(del(ids), res);
    expect(res.statusCode).toBe(500);
    expect(_update).toHaveBeenCalledTimes(13);
    expect(res.body).toMatchObject({ failed: ["r2"], archivados: 12, yaArchivados: 0 });
  });

  it("varios fallos en una peticion → UN solo evento en Sentry, con el recuento", async () => {
    const err404 = new APIResponseError({ code: "object_not_found", status: 404, message: "Could not find page", headers: {}, rawBodyText: "" });
    _update.mockImplementation(async ({ page_id }) => {
      if (page_id === "r1" || page_id === "r3") throw err404;
      return {};
    });
    const res = mockRes();
    await handler(del(["r1", "r2", "r3"]), res);
    expect(res.statusCode).toBe(500);
    expect(res.body.failed).toEqual(["r1", "r3"]);
    expect(_logError).toHaveBeenCalledTimes(1);
    expect(_logError.mock.calls[0][2]).toMatchObject({ fallidos: 2, total: 3, ids: ["r1", "r3"] });
  });

  it("nunca hay mas de 10 archivados en vuelo a la vez (lotes de 10, como antes)", async () => {
    let enVuelo = 0;
    let maximo = 0;
    _update.mockImplementation(async () => {
      enVuelo++;
      maximo = Math.max(maximo, enVuelo);
      await new Promise((r) => setTimeout(r, 1));
      enVuelo--;
      return {};
    });
    const res = mockRes();
    await handler(del(Array.from({ length: 25 }, (_, i) => `r${i}`)), res);
    expect(res.statusCode).toBe(200);
    expect(_update).toHaveBeenCalledTimes(25);
    expect(maximo).toBe(10);
  });

  it("sin registroIds sigue siendo 400", async () => {
    const res = mockRes();
    await handler(del([]), res);
    expect(res.statusCode).toBe(400);
    expect(_update).not.toHaveBeenCalled();
  });
});

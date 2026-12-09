/**
 * FIX-50: Verify-and-repair de la relation Pedidos en registros recién creados.
 *
 * Notion descarta silenciosamente la relation Pedidos cuando la página destino
 * no está aún materializada en el índice. handlePostBatch ahora hace retrieve
 * tras cada create y, si la relation está vacía, fuerza con pages.update.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

// ─── Module mocks (hoisted) ───
const _create = vi.fn();
const _retrieve = vi.fn();
const _update = vi.fn();
const _query = vi.fn();
const _loadCatalog = vi.fn();
const _deleteCachedPrefix = vi.fn();

vi.mock("../api/_notion.js", () => ({
  logError: (event, err, fields) => {},
  _rawClient: {
    pages: {
      create: (...args) => _create(...args),
      retrieve: (...args) => _retrieve(...args),
      update: (...args) => _update(...args),
    },
  },
  notion: { databases: { query: (...args) => _query(...args) } },
  loadCatalog: (...args) => _loadCatalog(...args),
  deleteCachedPrefix: (...args) => _deleteCachedPrefix(...args),
  // Passthrough: ejecuta la función inmediatamente, sin retry/budget overhead
  withBudgetRetry: (fn) => fn(),
  // No-op: evita esperar 300ms entre operaciones en cada test
  delay: () => Promise.resolve(),
  cached: async (_k, _ttl, fn) => fn(),
  PROP_UNIDADES: "Unidades ",
  DB_REGISTROS: "registros-id",
  DB_PRODUCTOS: "productos-id",
}));

// withAuth pasa el handler tal cual (sin Supabase en tests)
vi.mock("../api/_auth.js", () => ({
  withAuth: (h) => h,
}));

const { default: handler } = await import("../api/registros.js");

// ─── Helpers ───
function mockRes() {
  const res = {
    statusCode: null,
    body: null,
    headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; return this; },
  };
  return res;
}

function mockReq(body) {
  return {
    method: "POST",
    body,
    headers: {},
    query: {},
  };
}

const PEDIDO_ID = "pedido-page-id";
const CATALOG = [
  { id: "prod-hogaza", nombre: "Hogaza rústica", precio: 5.5 },
  { id: "prod-pan", nombre: "Pan de miel", precio: 5.5 },
  { id: "prod-bollito", nombre: "Bollito", precio: 1.5 },
];

function makeRetrieveResponse(regId, relationIds) {
  return {
    id: regId,
    properties: {
      Pedidos: { type: "relation", relation: relationIds.map(id => ({ id })) },
    },
  };
}

beforeEach(() => {
  _create.mockReset();
  _retrieve.mockReset();
  _update.mockReset();
  _query.mockReset();
  _loadCatalog.mockReset();
  _deleteCachedPrefix.mockReset();
  _loadCatalog.mockResolvedValue(CATALOG);
});

// ─── Tests de comportamiento del handler ───

describe("FIX-50: handlePostBatch verify-and-repair", () => {
  it("Happy path — relation OK al primer retrieve, sin repair", async () => {
    _create.mockResolvedValueOnce({ id: "reg-1" });
    _retrieve.mockResolvedValueOnce(makeRetrieveResponse("reg-1", [PEDIDO_ID]));

    const req = mockReq({
      pedidoPageId: PEDIDO_ID,
      lineas: [{ productoNombre: "Hogaza rústica", cantidad: 3 }],
    });
    const res = mockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({
      ok: true,
      created: 1,
      failed: [],
      repaired: 0,
      repairFailed: 0,
    });
    expect(res.body._warning).toBeUndefined();
    expect(_update).not.toHaveBeenCalled();
    expect(_create).toHaveBeenCalledTimes(1);
    expect(_retrieve).toHaveBeenCalledTimes(1);
  });

  it("Repair exitoso — primer retrieve vacío, update + segundo retrieve OK", async () => {
    _create.mockResolvedValueOnce({ id: "reg-1" });
    _retrieve
      .mockResolvedValueOnce(makeRetrieveResponse("reg-1", []))            // primer verify: vacío
      .mockResolvedValueOnce(makeRetrieveResponse("reg-1", [PEDIDO_ID])); // segundo verify: OK
    _update.mockResolvedValueOnce({ id: "reg-1" });

    const req = mockReq({
      pedidoPageId: PEDIDO_ID,
      lineas: [{ productoNombre: "Hogaza rústica", cantidad: 3 }],
    });
    const res = mockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({
      ok: true,
      created: 1,
      failed: [],
      repaired: 1,
      repairFailed: 0,
    });
    expect(res.body._warning).toBeUndefined();
    expect(_update).toHaveBeenCalledTimes(1);
    expect(_update).toHaveBeenCalledWith(expect.objectContaining({
      page_id: "reg-1",
      properties: { Pedidos: { relation: [{ id: PEDIDO_ID }] } },
    }));
  });

  it("Repair fallido — segundo retrieve sigue vacío, propaga _warning", async () => {
    _create.mockResolvedValueOnce({ id: "reg-1" });
    _retrieve
      .mockResolvedValueOnce(makeRetrieveResponse("reg-1", []))
      .mockResolvedValueOnce(makeRetrieveResponse("reg-1", [])); // sigue vacío
    _update.mockResolvedValueOnce({ id: "reg-1" });

    const req = mockReq({
      pedidoPageId: PEDIDO_ID,
      lineas: [{ productoNombre: "Hogaza rústica", cantidad: 3 }],
    });
    const res = mockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({
      ok: true,
      created: 1,
      repaired: 0,
      repairFailed: 1,
    });
    expect(res.body._warning).toMatch(/Hogaza rústica/);
    expect(res.body._warning).toMatch(/relation repair falló/);
  });

  it("Retrieve throws — registro cuenta como created, no como failed ni repairFailed", async () => {
    _create.mockResolvedValueOnce({ id: "reg-1" });
    _retrieve.mockRejectedValueOnce(new Error("Notion 502"));

    const req = mockReq({
      pedidoPageId: PEDIDO_ID,
      lineas: [{ productoNombre: "Hogaza rústica", cantidad: 3 }],
    });
    const res = mockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({
      ok: true,
      created: 1,
      failed: [],
      repaired: 0,
      repairFailed: 0,
    });
    expect(res.body._warning).toBeUndefined();
    expect(_update).not.toHaveBeenCalled();
  });

  it("Update throws durante repair — repairFailed=1", async () => {
    _create.mockResolvedValueOnce({ id: "reg-1" });
    _retrieve.mockResolvedValueOnce(makeRetrieveResponse("reg-1", []));
    _update.mockRejectedValueOnce(new Error("Notion 500 update"));

    const req = mockReq({
      pedidoPageId: PEDIDO_ID,
      lineas: [{ productoNombre: "Hogaza rústica", cantidad: 3 }],
    });
    const res = mockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({
      ok: true,
      created: 1,
      repairFailed: 1,
    });
    expect(res.body._warning).toMatch(/Hogaza rústica/);
  });

  it("3 líneas, 1 necesita repair — created:3, repaired:1, repairFailed:0", async () => {
    _create
      .mockResolvedValueOnce({ id: "reg-1" })
      .mockResolvedValueOnce({ id: "reg-2" })
      .mockResolvedValueOnce({ id: "reg-3" });
    // reg-1 OK, reg-2 vacío→repair OK, reg-3 OK
    _retrieve
      .mockResolvedValueOnce(makeRetrieveResponse("reg-1", [PEDIDO_ID]))
      .mockResolvedValueOnce(makeRetrieveResponse("reg-2", []))
      .mockResolvedValueOnce(makeRetrieveResponse("reg-2", [PEDIDO_ID])) // segundo retrieve tras update
      .mockResolvedValueOnce(makeRetrieveResponse("reg-3", [PEDIDO_ID]));
    _update.mockResolvedValueOnce({ id: "reg-2" });

    const req = mockReq({
      pedidoPageId: PEDIDO_ID,
      lineas: [
        { productoNombre: "Hogaza rústica", cantidad: 1 },
        { productoNombre: "Pan de miel", cantidad: 2 },
        { productoNombre: "Bollito", cantidad: 3 },
      ],
    });
    const res = mockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({
      ok: true,
      created: 3,
      failed: [],
      repaired: 1,
      repairFailed: 0,
    });
    expect(res.body._warning).toBeUndefined();
    expect(_update).toHaveBeenCalledTimes(1);
  });

  it("Log estructurado JSON con event/repaired/repairFailed", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    _create.mockResolvedValueOnce({ id: "reg-1" });
    _retrieve.mockResolvedValueOnce(makeRetrieveResponse("reg-1", [PEDIDO_ID]));

    const req = mockReq({
      pedidoPageId: PEDIDO_ID,
      lineas: [{ productoNombre: "Hogaza rústica", cantidad: 3 }],
    });
    await handler(req, mockRes());

    const jsonLog = logSpy.mock.calls
      .map(args => args[0])
      .find(s => typeof s === "string" && s.includes('"event":"registros.batch_complete"'));
    expect(jsonLog).toBeDefined();
    const parsed = JSON.parse(jsonLog);
    expect(parsed).toMatchObject({
      event: "registros.batch_complete",
      pedidoPageId: PEDIDO_ID,
      created: 1,
      repaired: 0,
      repairFailed: 0,
    });

    // Log legacy también presente (backward compat para grep en Vercel logs)
    const legacyLog = logSpy.mock.calls
      .map(args => args[0])
      .find(s => typeof s === "string" && s.startsWith("[registros batch] Done in"));
    expect(legacyLog).toBeDefined();

    logSpy.mockRestore();
  });
});

// ─── Tests source-level (assertions sobre el código, no comportamiento) ───

describe("FIX-50: source-level assertions", () => {
  const REGISTROS_SRC = fs.readFileSync(
    path.resolve("api/_pedidos-write.js"),  // Fase 3: la logica batch vive aqui, compartida por app y bot
    "utf8"
  );
  const API_SRC = fs.readFileSync(
    path.resolve("src/api.js"),
    "utf8"
  );

  it("createRegistrosBatch usa _rawClient.pages.retrieve y .update (verify-and-repair)", () => {
    const start = REGISTROS_SRC.indexOf("export async function createRegistrosBatch");
    expect(start).toBeGreaterThan(0);
    const body = REGISTROS_SRC.slice(start);
    expect(body).toMatch(/_rawClient\.pages\.retrieve/);
    expect(body).toMatch(/_rawClient\.pages\.update/);
  });

  it("src/api.js crearPedido tiene delay 800ms entre POST /api/pedidos y POST /api/registros", () => {
    const start = API_SRC.indexOf("async crearPedido(");
    expect(start).toBeGreaterThan(0);
    const end = API_SRC.indexOf("async crearRegistro(", start);
    const body = API_SRC.slice(start, end > 0 ? end : undefined);
    // Debe haber un setTimeout de 800ms entre el await del POST a /pedidos
    // y el apiCall a /registros
    expect(body).toMatch(/setTimeout\(\s*r\s*=>\s*r\(\)\s*,\s*800\s*\)|setTimeout\(r,\s*800\)/);
    // El delay debe estar antes del apiCall a /registros
    const delayIdx = body.search(/setTimeout\([^,]*,\s*800\s*\)/);
    const registrosIdx = body.indexOf('apiCall("/registros"');
    expect(delayIdx).toBeGreaterThan(0);
    expect(registrosIdx).toBeGreaterThan(delayIdx);
  });

  it("src/api.js crearPedido propaga regResult.repairFailed como _warning", () => {
    const start = API_SRC.indexOf("async crearPedido(");
    const end = API_SRC.indexOf("async crearRegistro(", start);
    const body = API_SRC.slice(start, end > 0 ? end : undefined);
    expect(body).toMatch(/regResult\.repairFailed/);
  });
});

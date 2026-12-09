import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ─── FIX-66 / FIX-66b: fecha determinista por día de semana + fallback a
// Sonnet cuando Haiku duda (confidence:"low"), en el parser de "pegar
// captura de WhatsApp" de la web (mismo bug de fondo que classifyIntent en
// el bot, pero aquí además había un segundo defecto: la fecha "de hoy" se
// calculaba con new Date() del runtime = UTC, no Europe/Madrid).

const n = vi.hoisted(() => ({
  loadCatalog: vi.fn(async () => [{ nombre: "Tarta de queso" }, { nombre: "Brownie" }]),
  query: vi.fn(async () => ({ results: [] })),
}));
vi.mock("../api/_notion.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, loadCatalog: n.loadCatalog, notion: { databases: { query: n.query } } };
});

const { handler } = await import("../api/parse-order.js");

function makeRes() {
  const res = { statusCode: null, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

function claudeResp(json) {
  return { ok: true, json: async () => ({ content: [{ text: JSON.stringify(json) }] }) };
}

const OLD_KEY = process.env.ANTHROPIC_API_KEY;
beforeEach(() => { process.env.ANTHROPIC_API_KEY = "k-test"; vi.clearAllMocks(); });
afterEach(() => { process.env.ANTHROPIC_API_KEY = OLD_KEY; vi.unstubAllGlobals(); });

describe("parse-order handler — corrección de fecha por día de semana", () => {
  it("fecha equivocada del LLM + dia_semana correcto → se corrige (una sola llamada, alta confianza)", async () => {
    const fetchMock = vi.fn(async () => claudeResp({
      cliente: "Raquel Almeida", telefono: null, fecha: "2026-07-18", dia_semana: "viernes",
      hora: null, pagado: false, notas: null,
      productos: [{ nombre: "Tarta de queso", cantidad: 1 }], no_encontrados: [],
    }));
    vi.stubGlobal("fetch", fetchMock);

    const req = { method: "POST", body: { text: "Raquel Almeida, tarta de queso, para el viernes" } };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.fecha).not.toBe("2026-07-18");
    expect(res.body.confidence).toBe("high");
    expect(fetchMock).toHaveBeenCalledTimes(1); // alta confianza → sin reintento
  });

  it("sin dia_semana no toca la fecha del LLM", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => claudeResp({
      cliente: "Ana", fecha: "2026-08-01", dia_semana: null,
      productos: [{ nombre: "Brownie", cantidad: 2 }], no_encontrados: [],
    })));
    const res = makeRes();
    await handler({ method: "POST", body: { text: "Ana quiere 2 brownies el 1 de agosto" } }, res);
    expect(res.body.fecha).toBe("2026-08-01");
  });
});

describe("parse-order handler — fallback automático a Sonnet en baja confianza", () => {
  it("Haiku confidence:low → reintenta con Sonnet y usa SU resultado", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(claudeResp({ // Haiku: no reconoce nada del catálogo
        cliente: "Ana", fecha: "2026-07-15", productos: [], no_encontrados: ["algo ilegible"],
      }))
      .mockResolvedValueOnce(claudeResp({ // Sonnet: lee bien la letra difícil
        cliente: "Ana", fecha: "2026-07-15", productos: [{ nombre: "Brownie", cantidad: 1 }], no_encontrados: [],
      }));
    vi.stubGlobal("fetch", fetchMock);

    const res = makeRes();
    await handler({ method: "POST", body: { text: "Ana algo ilegible para el 15" } }, res);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, segundaLlamada] = fetchMock.mock.calls;
    expect(JSON.parse(segundaLlamada[1].body).model).toBe("claude-sonnet-5");
    expect(res.body.confidence).toBe("high");
    expect(res.body.modeloUsado).toBe("claude-sonnet-5");
    expect(res.body.lineas).toEqual([{ nombre: "Brownie", cantidad: 1, matched: true }]);
  });

  it("confidence:medium NO dispara reintento (solo 'low')", async () => {
    const fetchMock = vi.fn(async () => claudeResp({
      cliente: "Ana", fecha: "2026-07-15",
      productos: [{ nombre: "Brownie", cantidad: 1 }], no_encontrados: ["cosa rara"],
    }));
    vi.stubGlobal("fetch", fetchMock);

    const res = makeRes();
    await handler({ method: "POST", body: { text: "Ana un brownie y una cosa rara" } }, res);

    expect(res.body.confidence).toBe("medium");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("si Sonnet también falla, se degrada con gracia al resultado de Haiku (nunca rompe la respuesta)", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(claudeResp({ cliente: "Ana", fecha: "2026-07-15", productos: [], no_encontrados: ["ilegible"] }))
      .mockResolvedValueOnce({ ok: false, status: 500, text: async () => "server error" });
    vi.stubGlobal("fetch", fetchMock);

    const res = makeRes();
    await handler({ method: "POST", body: { text: "Ana algo ilegible" } }, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.confidence).toBe("low");
    expect(res.body.modeloUsado).toBe("claude-haiku-4-5-20251001");
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

// 1H: reconocer al cliente por su telefono. Codigo REAL de _notion.js y
// _queries.js; solo se simula el cliente de Notion.
const _query = vi.fn();
vi.mock("../api/_notion.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, logError: () => {}, notion: { ...real.notion, databases: { query: (...a) => _query(...a) } } };
});
vi.mock("../api/_auth.js", () => ({ withAuth: (h) => h }));

const { esTelefono, telefonosEnTexto, normalizeTel } = await import("../api/_notion.js");
const { searchClientesByName, queryClienteByTelefono } = await import("../api/_queries.js");
const { default: handler } = await import("../api/clientes.js");
const { runAnalystTool } = await import("../api/_bot-analyst.js");

const ficha = (id, nombre, tel) => ({
  id,
  properties: {
    title: { type: "title", title: [{ plain_text: nombre }] },
    "Teléfono": { type: "phone_number", phone_number: tel },
  },
});
const res = () => ({ statusCode: null, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, setHeader() {} });
// Notion simulado: por telefono (contains sobre el guardado) o por titulo
function notionCon(fichas) {
  _query.mockImplementation(async (arg) => { const { filter } = arg || {};
    if (filter?.property === "Teléfono") {
      const n = filter.phone_number.contains;
      return { results: fichas.filter((f) => String(f.properties["Teléfono"].phone_number || "").includes(n)) };
    }
    if (filter?.property === "title") {
      const n = filter.title.contains.toLowerCase();
      return { results: fichas.filter((f) => f.properties.title.title[0].plain_text.toLowerCase().includes(n)) };
    }
    return { results: [] };
  });
}
beforeEach(() => _query.mockReset().mockResolvedValue({ results: [] }));

describe("esTelefono / telefonosEnTexto (una sola regla)", () => {
  it("formatos de telefono: separadores, +34, 0034, fijos", () => {
    for (const t of ["600000002", "600 00 00 02", "+34 600-00-00-02", "(+34) 600000002", "0034600000002", "956 12 34 56", "34600000002"])
      expect(esTelefono(t)).toBe(true);
  });
  it("nombres, cortos, largos y mezclas no", () => {
    for (const t of ["Rosa", "Ana 12", "12345", "", null, "rosa 600000002", "600000002612345678"])
      expect(esTelefono(t)).toBe(false);
  });
  it("varios numeros separados por , ; / se devuelven todos normalizados", () => {
    expect(telefonosEnTexto("600000002, +34 612 34 56 78")).toEqual(["600000002", "612345678"]);
    expect(telefonosEnTexto("600000002 / 600 00 00 02")).toEqual(["600000002"]);
    expect(telefonosEnTexto("600000002, Rosa")).toEqual([]);
  });
  it("normalizeTel sigue dando 9 digitos", () => expect(normalizeTel("0034600000002")).toBe("600000002"));
});

describe("searchClientesByName (camino del bot)", () => {
  it("encuentra por telefono en cualquier formato, incl. 0034 y fijos", async () => {
    notionCon([ficha("c1", "Rosa Fuertes", "600000002"), ficha("c2", "Casa Pepe", "956123456")]);
    for (const q of ["600 00 00 02", "+34 600000002", "0034600000002"]) {
      const r = await searchClientesByName(q);
      expect(r.map((c) => c.id)).toEqual(["c1"]);
    }
    expect((await searchClientesByName("956 12 34 56")).map((c) => c.id)).toEqual(["c2"]);
  });
  it("I2: si varias fichas comparten telefono, las devuelve todas", async () => {
    notionCon([ficha("c1", "Rosa Fuertes", "600000002"), ficha("c2", "Rosa F.", "600000002")]);
    expect((await searchClientesByName("600000002")).map((c) => c.id).sort()).toEqual(["c1", "c2"]);
  });
  it("buscar por nombre sigue igual", async () => {
    notionCon([ficha("c1", "Belén Chacón", "611000111")]);
    expect((await searchClientesByName("belen")).map((c) => c.id)).toEqual(["c1"]);
  });
  it("M3: una entrada de 6-8 digitos tambien se busca por nombre y por telefono parcial", async () => {
    notionCon([ficha("c1", "Panadería 123456", null), ficha("c2", "Rosa", "676123456")]);
    expect((await searchClientesByName("123456")).map((c) => c.id).sort()).toEqual(["c1", "c2"]);
  });
  it("un nombre que en realidad es un telefono (perfil de WhatsApp) encuentra la ficha", async () => {
    notionCon([ficha("c1", "Rosa Fuertes", "600000002")]);
    expect((await searchClientesByName("+34 600 00 00 02")).map((c) => c.id)).toEqual(["c1"]);
  });
  it("dos numeros juntos buscan ambos", async () => {
    notionCon([ficha("c1", "Rosa", "600000002"), ficha("c2", "Luis", "612345678")]);
    expect((await searchClientesByName("600000002, 612 34 56 78")).map((c) => c.id).sort()).toEqual(["c1", "c2"]);
  });
  it("queryClienteByTelefono (identidad) sigue siendo exacto: un parcial no casa", async () => {
    notionCon([ficha("c1", "Rosa", "676123456")]);
    expect(await queryClienteByTelefono("123456")).toBeNull();
    expect((await queryClienteByTelefono("+34 676123456")).id).toBe("c1");
  });
});

describe("GET /api/clientes?q= (web)", () => {
  const telFiltros = () => _query.mock.calls[0][0].filter.or.filter((f) => f.property === "Teléfono").map((f) => f.phone_number.contains);
  it("'600 00 00 02' y '+34 600000002' buscan 600000002", async () => {
    for (const q of ["600 00 00 02", "+34 600000002"]) {
      _query.mockClear();
      await handler({ method: "GET", query: { q } }, res());
      expect(telFiltros()).toEqual(["600000002"]);
    }
  });
  it("M2: dos numeros -> filtro para ambos", async () => {
    await handler({ method: "GET", query: { q: "600000002, 612 34 56 78" } }, res());
    expect(telFiltros()).toEqual(["600000002", "612345678"]);
  });
  it("un nombre se busca tal cual (sin cambio)", async () => {
    await handler({ method: "GET", query: { q: "Rosa" } }, res());
    expect(telFiltros()).toEqual(["Rosa"]);
  });
  it("M6: un fallo de Notion no devuelve error.message", async () => {
    _query.mockImplementationOnce(() => Promise.reject(new Error("secreto interno de Notion")));
    const r = res();
    await handler({ method: "GET", query: { q: "Rosa" } }, r);
    expect(r.statusCode).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain("secreto");
  });
});

describe("agente analista: buscar_cliente", () => {
  it("M1: la descripcion dice nombre o telefono", async () => {
    const { ANALYST_TOOLS } = await import("../api/_bot-analyst.js");
    expect(ANALYST_TOOLS.find((t) => t.name === "buscar_cliente").description).toMatch(/nombre o por telefono/);
  });
  it("I2: fichas con el mismo telefono -> aviso para que el bot lo diga", async () => {
    notionCon([ficha("c1", "Rosa Fuertes", "600000002"), ficha("c2", "Rosa F.", "600000002")]);
    const out = await runAnalystTool("buscar_cliente", { q: "600 00 00 02" });
    expect(out.clientes).toHaveLength(2);
    expect(out.aviso).toMatch(/comparten telefono/);
  });
  it("sin duplicados devuelve la lista como siempre", async () => {
    notionCon([ficha("c1", "Rosa Fuertes", "600000002")]);
    const out = await runAnalystTool("buscar_cliente", { q: "600000002" });
    expect(Array.isArray(out)).toBe(true);
  });
});

describe("fichas antiguas con espacios en el telefono", () => {
  it("la comparacion normaliza el guardado: '600 00 00 01' casa con 600000001 si Notion la devuelve", async () => {
    // Notion `contains` es literal: el filtro con 9 digitos no devuelve un guardado con
    // espacios (limite documentado, FIX-64 migro las fichas). Si la ficha llega, se reconoce.
    _query.mockResolvedValue({ results: [ficha("c9", "Pepa", "600 00 00 01")] });
    const r = await queryClienteByTelefono("600000001");
    expect(r?.id).toBe("c9");
  });
});

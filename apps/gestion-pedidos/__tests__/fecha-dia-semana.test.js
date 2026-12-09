import { describe, it, expect, vi, afterEach } from "vitest";

// ─── FIX-66: bug real (2026-07-12) ───
// Elena dictó un pedido de Raquel Almeida para "el viernes" (17-jul). El
// bot lo creó para el sábado 18-jul — el LLM calculó mal la aritmética de
// calendario. Reproducimos el escenario EXACTO: el mock del LLM devuelve
// deliberadamente la fecha equivocada (como pasó en producción) junto con
// "dia_semana":"viernes" — classifyIntent debe corregirla en servidor.

vi.mock("../api/_telegram.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, tgSend: vi.fn(async () => ({ ok: true })), tgFileToBuffer: vi.fn(async () => Buffer.from("X")) };
});

const { classifyIntent } = await import("../api/telegram-webhook.js");
const { madridToday } = await import("../api/_queries.js");
const { parseNombreDia, proximoDiaSemana } = await import("../api/_dates.js");

// Fecha esperada calculada con los MISMOS helpers deterministas (no hardcodeada,
// para que el test no caduque cuando "el viernes" cambie de fecha real).
const proximoViernes = () => proximoDiaSemana(madridToday(), parseNombreDia("viernes"));

afterEach(() => vi.unstubAllGlobals());

function mockClaudeResponde(json) {
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    json: async () => ({ content: [{ text: JSON.stringify(json) }] }),
  })));
}

describe("classifyIntent — corrección determinista de fecha por día de semana (FIX-66)", () => {
  it("el LLM se equivoca en la fecha de 'el viernes' → el código la corrige (caso real Raquel Almeida)", async () => {
    // El LLM (como pasó en producción) calculó sábado 18-jul en vez de viernes 17-jul,
    // pero SÍ reportó correctamente que el cliente dijo "viernes".
    mockClaudeResponde({
      accion: "crear_pedido", cliente: "Raquel Almeida", telefono: null,
      fecha: "2026-07-18", dia_semana: "viernes", hora: null, pagado: false,
      notas: null, lineas: [{ nombre: "Tarta de queso", cantidad: 1 }],
    });
    const intent = await classifyIntent("Pedido de Raquel Almeida, tarta de queso, recoge el viernes", ["Tarta de queso"], null, null);
    expect(intent.accion).toBe("crear_pedido");
    // La fecha final es la CORRECTA (calculada por el código), no la del LLM.
    expect(intent.fecha).not.toBe("2026-07-18");
    expect(intent.fecha).toBe(proximoViernes());
  });

  it("si el LLM acierta la fecha del día de semana, no cambia nada", async () => {
    const viernes = proximoViernes();
    mockClaudeResponde({
      accion: "crear_pedido", cliente: "Ana", fecha: viernes, dia_semana: "viernes",
      hora: null, pagado: false, notas: null, lineas: [],
    });
    const intent = await classifyIntent("para Ana el viernes", [], null, null);
    expect(intent.fecha).toBe(viernes);
  });

  it("sin dia_semana (fecha concreta, mañana, etc.) no toca la fecha del LLM", async () => {
    mockClaudeResponde({
      accion: "crear_pedido", cliente: "Ana", fecha: "2026-08-01", dia_semana: null,
      hora: null, pagado: false, notas: null, lineas: [],
    });
    const intent = await classifyIntent("para Ana el 1 de agosto", [], null, null);
    expect(intent.fecha).toBe("2026-08-01");
  });

  it("dia_semana con acento/mayúscula también corrige", async () => {
    mockClaudeResponde({
      accion: "crear_pedido", cliente: "Ana", fecha: "2099-01-01", dia_semana: "Miércoles",
      hora: null, pagado: false, notas: null, lineas: [],
    });
    const intent = await classifyIntent("para el miercoles", [], null, null);
    expect(intent.fecha).not.toBe("2099-01-01");
    expect(intent.fecha).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("otras acciones (consulta_pedidos) también se corrigen igual", async () => {
    mockClaudeResponde({ accion: "consulta_pedidos", fecha: "2020-01-01", dia_semana: "viernes" });
    const intent = await classifyIntent("que pedidos hay el viernes", [], null, null);
    expect(intent.fecha).not.toBe("2020-01-01");
  });
});

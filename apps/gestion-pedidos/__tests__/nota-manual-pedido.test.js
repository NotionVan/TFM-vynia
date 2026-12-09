import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// ─── FEAT-87: nota manual del pedido (petición de Elena) ───
// "Necesito que las notas no las ponga él xq me coge todo lo q me dice el
// cliente. Cuando me pregunte si confirmo el pedido, ahí me haga la pregunta
// de si quiero añadir alguna nota y yo le diré si o no y lo que quiero que
// ponga." → el LLM ya no autocompleta notas; la confirmación ofrece «Añadir
// nota» y el siguiente mensaje de la operadora se guarda como nota.

const q = vi.hoisted(() => ({
  queryClienteByTelefono: vi.fn(),
  resolveClienteExistente: vi.fn(async () => null), // cliente NUEVO por defecto
}));
vi.mock("../api/_queries.js", async (importOriginal) => {
  const real = await importOriginal();
  // FEAT-98: la pregunta de fecha lee la BD Horario y la de cliente busca
  // fichas parecidas — mockeadas para que ningún test salga a la red.
  return {
    ...real, queryClienteByTelefono: q.queryClienteByTelefono, resolveClienteExistente: q.resolveClienteExistente,
    queryHorarioSemana: async () => null, searchClientesByName: async () => [],
  };
});

const { handleCrearPedidoIntent, mostrarConfirmacionPedido } = await import("../api/telegram-webhook.js");

const CATALOG = [{ nombre: "Tarta de queso", precio: 1 }, { nombre: "Brownie", precio: 1 }];
const REF_URL = "https://pedidos.example.com/r/";
function decodeHiddenRef(text) {
  const m = new RegExp(`${REF_URL.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&")}([A-Za-z0-9_-]+)`).exec(text);
  return m ? JSON.parse(Buffer.from(m[1], "base64url").toString("utf8")) : null;
}
function harness() {
  const replies = [];
  return { reply: async (t, kb) => { replies.push({ t, kb }); }, setPending: () => {}, replies };
}
const flatten = (kb) => kb.flat().map(b => b.callback_data);

beforeEach(() => vi.clearAllMocks());

describe("confirmación de pedido — botón de nota manual", () => {
  it("pedido completo SIN nota → resumen ofrece «Añadir nota» y pregunta por la nota", async () => {
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: "2026-07-20",
      notas: null, lineas: [{ nombre: "Tarta de queso", cantidad: 1 }],
    }, CATALOG, h.setPending);
    const { t: msg, kb } = h.replies[0];
    expect(msg).toContain("Confirmar pedido");
    expect(msg).toContain("¿Alguna nota?");            // hace la pregunta que pidió Elena
    expect(flatten(kb)).toEqual(["ok", "nota", "ed", "no"]); // botón de nota presente (+ ✏️ Corregir, FEAT-98)
    // El ref oculto NO lleva notas (el LLM ya no las pone)
    expect(decodeHiddenRef(msg).notas).toBeNull();
  });

  it("re-show con nota ya puesta → el botón pasa a «Editar nota» y se ve la nota", async () => {
    const h = harness();
    await mostrarConfirmacionPedido(h.reply, {
      cliente: "Ana", telefono: null, fecha: "2026-07-20", hora: null, pagado: false,
      notas: "Sin lactosa, feliz cumple", lineas: [{ nombre: "Brownie", cantidad: 2 }],
    });
    const { t: msg, kb } = h.replies[0];
    expect(msg).toContain("Nota: Sin lactosa, feliz cumple");
    expect(msg).not.toContain("¿Alguna nota?");        // ya hay nota, no vuelve a preguntar
    const notaBtn = kb.flat().find(b => b.callback_data === "nota");
    expect(notaBtn.text).toContain("Editar");
    expect(decodeHiddenRef(msg).notas).toBe("Sin lactosa, feliz cumple");
  });

  it("caso cliente-sin-teléfono: conserva «guardar tel» Y añade el botón de nota", async () => {
    q.resolveClienteExistente.mockResolvedValueOnce({ id: "c1", nombre: "Marina", telefono: null, matchedBy: "nombre" });
    const h = harness();
    await mostrarConfirmacionPedido(h.reply, {
      cliente: "Marina", telefono: "600000001", fecha: "2026-07-20", hora: null, pagado: false,
      notas: null, lineas: [{ nombre: "Brownie", cantidad: 1 }],
    });
    expect(flatten(h.replies[0].kb)).toEqual(["ok", "okfill", "nota", "ed", "no"]); // + ✏️ Corregir (FEAT-98)
  });
});

describe("prompt de classifyIntent — instruye NO autocompletar notas", () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "api", "telegram-webhook.js"), "utf8");
  it("el system prompt ordena dejar notas en null y no copiar lo que dice el cliente", () => {
    expect(src).toMatch(/deja "notas" SIEMPRE en null/i);
    expect(src).toMatch(/la operadora añade las notas ella misma/i);
  });
  it("existe el flag warm de captura de nota y su callback", () => {
    expect(src).toContain("_awaitingNota");
    expect(src).toContain('data === "nota"');
    expect(src).toContain("getAwaitingNota");
  });
});

// ─── Marcador del campo Notas (petición de Elena): "Nota creada por el bot"
// PRIMERO, seguido de lo que ella añada ───
describe("marcador del campo Notas", () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "api", "telegram-webhook.js"), "utf8");
  it("el marcador nuevo es 'Nota creada por el bot'", async () => {
    const { BOT_ORDER_MARKER } = await import("../api/_queries.js");
    expect(BOT_ORDER_MARKER).toBe("Nota creada por el bot");
  });
  it("el campo se compone con el MARCADOR PRIMERO y luego la nota de Elena", () => {
    // El writer: [BOT_ORDER_MARKER, notas].join(" · ") → marcador primero
    expect(src).toMatch(/\[\s*BOT_ORDER_MARKER\s*,\s*notas/);
  });
  it("notaUtil limpia el marcador nuevo (deja solo la nota real de Elena)", async () => {
    const { notaUtil } = await import("../api/_queries.js");
    expect(notaUtil("Nota creada por el bot · Sin lactosa")).toBe("Sin lactosa");
    expect(notaUtil("Nota creada por el bot")).toBe(""); // solo marcador → nada útil
  });
  it("notaUtil SIGUE limpiando el marcador histórico (pedidos antiguos)", async () => {
    const { notaUtil } = await import("../api/_queries.js");
    expect(notaUtil("Sin nueces · Creado via bot Telegram")).toBe("Sin nueces");
    expect(notaUtil("Creado via bot Telegram")).toBe("");
  });
});

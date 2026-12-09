import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// ─── Comando /informe (F1, último eslabón) ───
// Consulta el informe del día (Edge Function informe-dia); el `texto` ya viene
// formateado para Telegram. Botón "🔒 Fijar" → repite con fijar:true (snapshot).

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "api", "telegram-webhook.js"), "utf8");

const trz = vi.hoisted(() => ({ informeDia: vi.fn(), extraerDocumento: vi.fn(), extraerReceta: vi.fn() }));
const tg = vi.hoisted(() => ({ tgSend: vi.fn(async () => ({ ok: true })) }));
vi.mock("../api/_trazabilidad.js", () => ({
  informeDia: trz.informeDia, extraerDocumento: trz.extraerDocumento, extraerReceta: trz.extraerReceta,
}));
vi.mock("../api/_telegram.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, tgSend: tg.tgSend };
});

const { handleInformeIntent, commandToIntent } = await import("../api/telegram-webhook.js");

function harness() {
  const replies = [];
  return { reply: async (t, kb) => { replies.push({ t, kb }); }, replies };
}

beforeEach(() => vi.clearAllMocks());

describe("commandToIntent — /informe con argumentos opcionales", () => {
  it("/informe → hoy (sin fecha, sin fijar)", () => {
    expect(commandToIntent("/informe")).toEqual({ accion: "consulta_informe", fecha: null, fijar: false });
  });
  it("/informe con fecha", () => {
    expect(commandToIntent("/informe 2026-07-08")).toEqual({ accion: "consulta_informe", fecha: "2026-07-08", fijar: false });
  });
  it("/informe fijar [fecha] (orden libre)", () => {
    expect(commandToIntent("/informe fijar")).toEqual({ accion: "consulta_informe", fecha: null, fijar: true });
    expect(commandToIntent("/informe fijar 2026-07-08")).toEqual({ accion: "consulta_informe", fecha: "2026-07-08", fijar: true });
    expect(commandToIntent("/informe 2026-07-08 fijar")).toEqual({ accion: "consulta_informe", fecha: "2026-07-08", fijar: true });
  });
  it("/informe@botname también matchea", () => {
    expect(commandToIntent("/informe@obrador_alertas_bot")?.accion).toBe("consulta_informe");
  });
  it("otros comandos siguen funcionando", () => {
    expect(commandToIntent("/hoy")?.accion).toBe("consulta_pedidos");
    expect(commandToIntent("no es comando")).toBeNull();
  });
});

describe("handleInformeIntent — envío del texto y botón Fijar", () => {
  it("ok → envía el texto tal cual + botón 🔒 Fijar con la fecha de la respuesta", async () => {
    trz.informeDia.mockResolvedValue({ ok: true, fecha: "2026-07-09", texto: "<b>Informe 09/07</b>\nProducciones…", informe: {} });
    const h = harness();
    await handleInformeIntent(h.reply, { accion: "consulta_informe", fecha: null, fijar: false }, 900000011);
    expect(trz.informeDia).toHaveBeenCalledWith({ telegram_user_id: 900000011, fecha: undefined, fijar: false });
    expect(h.replies[0].t).toMatch(/Informe 09\/07/);
    expect(h.replies[0].kb).toEqual([[{ text: "🔒 Fijar", callback_data: "fijar|2026-07-09" }]]);
  });

  it("consulta con fecha explícita la pasa al helper", async () => {
    trz.informeDia.mockResolvedValue({ ok: true, fecha: "2026-07-08", texto: "x", informe: {} });
    const h = harness();
    await handleInformeIntent(h.reply, { accion: "consulta_informe", fecha: "2026-07-08", fijar: false }, 1);
    expect(trz.informeDia).toHaveBeenCalledWith({ telegram_user_id: 1, fecha: "2026-07-08", fijar: false });
  });

  it("ya fijado → NO ofrece botón Fijar", async () => {
    trz.informeDia.mockResolvedValue({ ok: true, fecha: "2026-07-09", texto: "🔒 Fijado (v2)", informe: { fijado: true } });
    const h = harness();
    await handleInformeIntent(h.reply, { accion: "consulta_informe", fecha: null, fijar: false }, 1);
    expect(h.replies[0].kb).toBeUndefined();
  });

  it("intent.fijar:true → envía el texto sin botón (ya se fija)", async () => {
    trz.informeDia.mockResolvedValue({ ok: true, fecha: "2026-07-09", texto: "🔒 Fijado (v1)", informe: {} });
    const h = harness();
    await handleInformeIntent(h.reply, { accion: "consulta_informe", fecha: null, fijar: true }, 1);
    expect(trz.informeDia).toHaveBeenCalledWith({ telegram_user_id: 1, fecha: undefined, fijar: true });
    expect(h.replies[0].kb).toBeUndefined();
  });

  it("telegram_desconocido → aviso de alta", async () => {
    trz.informeDia.mockResolvedValue({ ok: false, status: 401, codigo: "telegram_desconocido", error: "telegram_desconocido: 9" });
    const h = harness();
    await handleInformeIntent(h.reply, { accion: "consulta_informe", fecha: null, fijar: false }, 9);
    expect(h.replies[0].t).toMatch(/no está dado de alta/);
  });

  it("error genérico → 'No pude sacar el informe'", async () => {
    trz.informeDia.mockResolvedValue({ ok: false, status: 502, codigo: "red", error: "red: caido" });
    const h = harness();
    await handleInformeIntent(h.reply, { accion: "consulta_informe", fecha: null, fijar: false }, 1);
    expect(h.replies[0].t).toMatch(/No pude sacar el informe/);
  });

  it("helper null (sin API key) → mensaje claro, no rompe", async () => {
    trz.informeDia.mockResolvedValue(null);
    const h = harness();
    await handleInformeIntent(h.reply, { accion: "consulta_informe", fecha: null, fijar: false }, 1);
    expect(h.replies[0].t).toMatch(/No pude sacar el informe/);
  });
});

describe("cableado en el webhook (contratos source-level)", () => {
  it("/informe en el menú y dispatch de consulta_informe", () => {
    expect(src).toMatch(/command: "informe"/);
    expect(src).toMatch(/intent\.accion === "consulta_informe"/);
    expect(src).toMatch(/handleInformeIntent\(reply, intent, msg\.from\?\.id\)/);
  });
  it("callback fijar re-llama informeDia con fijar:true y el cb.from.id", () => {
    expect(src).toMatch(/\/\^fijar\\\|\(\\d\{4\}-\\d\{2\}-\\d\{2\}\)\$\//);
    expect(src).toMatch(/informeDia\(\{ telegram_user_id: cb\.from\.id, fecha: fij\[1\], fijar: true \}\)/);
  });
});

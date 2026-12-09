import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// ─── Enganche del flujo de recetas al webhook (FEAT-80) ───
// /receta deja al usuario esperando un PDF; el siguiente document PDF de esa
// persona va a la Edge Function extraer-receta (helper _trazabilidad.js). Mismo
// patrón que /albaran. Tests de COMPORTAMIENTO + contratos source-level.

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "api", "telegram-webhook.js"), "utf8");

const trz = vi.hoisted(() => ({ extraerReceta: vi.fn(), extraerDocumento: vi.fn() }));
const tg = vi.hoisted(() => ({
  tgSend: vi.fn(async () => ({ ok: true })),
  tgFileToBuffer: vi.fn(async () => Buffer.from("%PDF-1.4 fake bytes")),
}));
vi.mock("../api/_trazabilidad.js", () => ({ extraerReceta: trz.extraerReceta, extraerDocumento: trz.extraerDocumento }));
vi.mock("../api/_telegram.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, tgSend: tg.tgSend, tgFileToBuffer: tg.tgFileToBuffer };
});

const { pickRecetaFile, handleRecetaPdf } = await import("../api/telegram-webhook.js");

beforeEach(() => vi.clearAllMocks());

describe("pickRecetaFile — solo PDF como documento", () => {
  it("documento PDF → { file_id }", () => {
    expect(pickRecetaFile({ document: { file_id: "f1", mime_type: "application/pdf" } })).toEqual({ file_id: "f1" });
  });
  it("documento no-PDF → { unsupported: true }", () => {
    expect(pickRecetaFile({ document: { file_id: "f1", mime_type: "image/jpeg" } })).toEqual({ unsupported: true });
  });
  it("foto (sin documento) → null (la receta no se manda como foto)", () => {
    expect(pickRecetaFile({ photo: [{ file_id: "p" }] })).toBeNull();
  });
  it("sin documento → null", () => {
    expect(pickRecetaFile({ text: "hola" })).toBeNull();
  });
});

describe("handleRecetaPdf — mapeo de respuestas", () => {
  const FILE = { file_id: "f1" };

  it("descarga bytes y llama extraerReceta con user_id y pdf_base64 sin prefijo data:", async () => {
    trz.extraerReceta.mockResolvedValue({ ok: true, extraccion: {} });
    await handleRecetaPdf(-1009000000001, 900000022, FILE, 7);
    expect(tg.tgFileToBuffer).toHaveBeenCalledWith("f1");
    const arg = trz.extraerReceta.mock.calls[0][0];
    expect(arg.telegram_user_id).toBe(900000022);
    expect(arg.pdf_base64).toBe(Buffer.from("%PDF-1.4 fake bytes").toString("base64"));
    expect(arg.pdf_base64.startsWith("data:")).toBe(false);
  });

  it("ok:true → acuse (pestaña Recetas)", async () => {
    trz.extraerReceta.mockResolvedValue({ ok: true, extraccion: {} });
    await handleRecetaPdf(1, 900000022, FILE, 7);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/Receta recibida y leída\. Revísala en la web \(pestaña Recetas\)/);
  });

  it("ok:true con nombre → lo incluye", async () => {
    trz.extraerReceta.mockResolvedValue({ ok: true, extraccion: { extraccion: { receta: { nombre: { valor: "Brownie sin gluten" } } } } });
    await handleRecetaPdf(1, 900000022, FILE, 7);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/Receta recibida y leída \(<b>Brownie sin gluten<\/b>\)/);
  });

  it("422 → mensaje claro de PDF ilegible", async () => {
    trz.extraerReceta.mockResolvedValue({ ok: false, status: 422, codigo: "extraccion_invalida", error: "extraccion_invalida: baja confianza" });
    await handleRecetaPdf(1, 900000022, FILE, 7);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/No pude leer bien el PDF.*Puedes subirlo también desde la web/);
  });

  it("telegram_desconocido (401) → aviso de alta ANTES del genérico", async () => {
    trz.extraerReceta.mockResolvedValue({ ok: false, status: 401, codigo: "telegram_desconocido", error: "telegram_desconocido: 999" });
    await handleRecetaPdf(1, 999, FILE, 7);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/no está dado de alta en el obrador/);
  });

  it("otros errores (502) → mensaje claro de PDF ilegible", async () => {
    trz.extraerReceta.mockResolvedValue({ ok: false, status: 502, codigo: "modelo", error: "modelo: caido" });
    await handleRecetaPdf(1, 900000022, FILE, 7);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/No pude leer bien el PDF/);
  });

  it("helper null (sin API key) → mensaje claro, no rompe", async () => {
    trz.extraerReceta.mockResolvedValue(null);
    await handleRecetaPdf(1, 900000022, FILE, 7);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/No pude leer bien el PDF/);
  });

  it("fallo al descargar → avisa sin llamar a la Edge Function", async () => {
    tg.tgFileToBuffer.mockRejectedValueOnce(new Error("getFile 404"));
    await handleRecetaPdf(1, 900000022, FILE, 7);
    expect(trz.extraerReceta).not.toHaveBeenCalled();
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/No he podido descargar el PDF/);
  });
});

describe("cableado en el webhook (contratos source-level)", () => {
  it("/receta está en el menú y mapea a esperar_receta", () => {
    expect(src).toMatch(/command: "receta"/);
    expect(src).toMatch(/receta: \{ accion: "esperar_receta" \}/);
  });
  it("la rama esperar_receta activa el flag y pide el PDF", () => {
    expect(src).toMatch(/intent\.accion === "esperar_receta"/);
    expect(src).toMatch(/setAwaitingReceta\(msg\.from\?\.id\)/);
    expect(src).toMatch(/Mándame ahora el PDF de la receta/);
  });
  it("la intercepción de PDF va tras la de albarán y consume el flag one-shot", () => {
    expect(src).toMatch(/isAwaitingReceta\(msg\.from\?\.id\) && msg\.document/);
    expect(src).toMatch(/clearAwaitingReceta\(msg\.from\.id\); \/\/ un PDF = una receta/);
    expect(src).toMatch(/handleRecetaPdf\(chatId, msg\.from\.id, recetaFile, msg\.message_id\)/);
  });
});

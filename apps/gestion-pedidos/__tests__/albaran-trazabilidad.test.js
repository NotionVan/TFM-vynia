import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// ─── Enganche del flujo de albaranes al webhook (FEAT-79) ───
// El bot captura una foto/documento de albarán tras /albaran y la manda a la
// Edge Function de trazabilidad (helper _trazabilidad.js). Sin botones: la
// confirmación fina es de la web. Tests de COMPORTAMIENTO (pickAlbaranFile +
// handleAlbaranFoto con transporte y helper mockeados) + contratos source-level.

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "api", "telegram-webhook.js"), "utf8");

const trz = vi.hoisted(() => ({ extraerDocumento: vi.fn() }));
const tg = vi.hoisted(() => ({
  tgSend: vi.fn(async () => ({ ok: true })),
  tgFileToBuffer: vi.fn(async () => Buffer.from("BYTES-DEL-ALBARAN")),
}));
vi.mock("../api/_trazabilidad.js", () => ({ extraerDocumento: trz.extraerDocumento }));
vi.mock("../api/_telegram.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, tgSend: tg.tgSend, tgFileToBuffer: tg.tgFileToBuffer };
});

const { pickAlbaranFile, handleAlbaranFoto } = await import("../api/telegram-webhook.js");

beforeEach(() => vi.clearAllMocks());

describe("pickAlbaranFile — foto vs documento", () => {
  it("foto: coge la de MAYOR resolución (última del array), media_type jpeg", () => {
    const msg = { photo: [{ file_id: "small" }, { file_id: "big" }] };
    expect(pickAlbaranFile(msg)).toEqual({ file_id: "big", media_type: "image/jpeg" });
  });
  it("documento soportado: usa su mime_type (sin recompresión)", () => {
    expect(pickAlbaranFile({ document: { file_id: "f", mime_type: "application/pdf" } }))
      .toEqual({ file_id: "f", media_type: "application/pdf" });
    expect(pickAlbaranFile({ document: { file_id: "f", mime_type: "image/png" } }).media_type).toBe("image/png");
  });
  it("documento de tipo no soportado → { unsupported: true }", () => {
    expect(pickAlbaranFile({ document: { file_id: "f", mime_type: "application/zip" } }))
      .toEqual({ unsupported: true });
  });
  it("sin foto ni documento → null", () => {
    expect(pickAlbaranFile({ text: "hola" })).toBeNull();
    expect(pickAlbaranFile({})).toBeNull();
  });
});

describe("handleAlbaranFoto — mapeo de respuestas del helper", () => {
  const FILE = { file_id: "big", media_type: "image/jpeg" };

  it("descarga bytes y llama extraerDocumento con tipo, user_id y base64 sin prefijo data:", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: true, recepcion_id: "r1", extraccion: { lineas: [1, 2, 3] } });
    await handleAlbaranFoto(-1009000000001, 900000011, FILE, 42);
    expect(tg.tgFileToBuffer).toHaveBeenCalledWith("big");
    const arg = trz.extraerDocumento.mock.calls[0][0];
    expect(arg.tipo_documento).toBe("albaran");
    expect(arg.telegram_user_id).toBe(900000011);
    expect(arg.media_type).toBe("image/jpeg");
    expect(arg.imagen_base64).toBe(Buffer.from("BYTES-DEL-ALBARAN").toString("base64"));
    expect(arg.imagen_base64.startsWith("data:")).toBe(false);
  });

  it("ok:true → acuse con nº de líneas", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: true, recepcion_id: "r1", extraccion: { lineas: [1, 2, 3] } });
    await handleAlbaranFoto(1, 900000011, FILE, 42);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/Albarán recibido y leído \(3 líneas\)/);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/revisa Javi en la web/);
  });

  it("ok:true sin líneas expuestas → omite el conteo", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: true, recepcion_id: "r1", extraccion: {} });
    await handleAlbaranFoto(1, 900000011, FILE, 42);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/Albarán recibido y leído\. Lo revisa Javi/);
    expect(tg.tgSend.mock.calls[0][1]).not.toMatch(/línea/);
  });

  it("una sola línea → singular", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: true, extraccion: { lineas: [1] } });
    await handleAlbaranFoto(1, 900000011, FILE, 42);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/\(1 línea\)/);
  });

  it("422 (extracción inválida, borrador guardado) → mensaje de revisión", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: false, status: 422, codigo: "extraccion_invalida", error: "extraccion_invalida: baja confianza" });
    await handleAlbaranFoto(1, 900000011, FILE, 42);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/no lo pude leer con seguridad; lo revisa Javi/);
  });

  it("telegram_desconocido (401) → aviso de alta ANTES del bucket genérico", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: false, status: 401, codigo: "telegram_desconocido", error: "telegram_desconocido: 999" });
    await handleAlbaranFoto(1, 999, FILE, 42);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/no está dado de alta en el obrador/);
  });

  it("otros errores (502/404) → mensaje de reintento", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: false, status: 502, codigo: "modelo", error: "modelo: caido" });
    await handleAlbaranFoto(1, 900000011, FILE, 42);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/Hubo un problema al procesar el albarán/);
  });

  it("helper null (sin API key configurada) → mensaje de reintento, no rompe", async () => {
    trz.extraerDocumento.mockResolvedValue(null);
    await handleAlbaranFoto(1, 900000011, FILE, 42);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/Hubo un problema al procesar el albarán/);
  });

  it("fallo al descargar el fichero → avisa sin llamar a la Edge Function", async () => {
    tg.tgFileToBuffer.mockRejectedValueOnce(new Error("getFile 404"));
    await handleAlbaranFoto(1, 900000011, FILE, 42);
    expect(trz.extraerDocumento).not.toHaveBeenCalled();
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/No he podido descargar el archivo/);
  });
});

describe("cableado en el webhook (contratos source-level)", () => {
  it("/albaran está en el menú de comandos y mapea a esperar_albaran", () => {
    expect(src).toMatch(/command: "albaran"/);
    expect(src).toMatch(/albaran: \{ accion: "esperar_albaran" \}/);
  });
  it("la rama esperar_albaran activa el flag por from.id", () => {
    expect(src).toMatch(/intent\.accion === "esperar_albaran"/);
    expect(src).toMatch(/setAwaitingAlbaran\(msg\.from\?\.id\)/);
  });
  it("la intercepción de foto va tras chatId y consume el flag (one-shot)", () => {
    expect(src).toMatch(/isAwaitingAlbaran\(msg\.from\?\.id\) && \(msg\.document \|\|/);
    expect(src).toMatch(/clearAwaitingAlbaran\(msg\.from\.id\); \/\/ una foto = un albarán/);
    expect(src).toMatch(/handleAlbaranFoto\(chatId, msg\.from\.id, albaranFile, msg\.message_id\)/);
  });
  it("documento no soportado NO consume el flag (deja reintentar)", () => {
    // el return de unsupported ocurre sin llamar a clearAwaitingAlbaran
    const idx = src.indexOf("albaranFile?.unsupported");
    const clearIdx = src.indexOf("clearAwaitingAlbaran(msg.from.id)");
    expect(idx).toBeGreaterThan(-1);
    expect(clearIdx).toBeGreaterThan(idx); // el clear del camino feliz viene DESPUÉS
  });
  it("el flag tiene TTL de 10 min y es por usuario (no por chat)", () => {
    expect(src).toMatch(/AWAITING_ALBARAN_TTL_MS = 10 \* 60 \* 1000/);
    expect(src).toMatch(/_awaitingAlbaran = new Map\(\)/);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// ─── Enganche del flujo de cierre del día al webhook (FEAT-81) ───
// /cierre deja al usuario esperando la hoja de fin de jornada; la siguiente
// foto/documento va a la Edge Function extraer-documento con tipo_documento
// hoja_jornada. Mismo patrón que /albaran + idempotency_key = file_unique_id.

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "api", "telegram-webhook.js"), "utf8");

const trz = vi.hoisted(() => ({ extraerDocumento: vi.fn(), extraerReceta: vi.fn(), syncPedidos: vi.fn(async () => true) }));
const tg = vi.hoisted(() => ({
  tgSend: vi.fn(async () => ({ ok: true })),
  tgFileToBuffer: vi.fn(async () => Buffer.from("HOJA-DE-CIERRE")),
}));
// FIX-95: el mock conserva los helpers REALES de cierre_ya_existe (importOriginal)
// para que el texto que ve Elena salga de produccion y no de una copia del test.
vi.mock("../api/_trazabilidad.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, extraerDocumento: trz.extraerDocumento, extraerReceta: trz.extraerReceta, syncPedidos: trz.syncPedidos };
});
vi.mock("../api/_telegram.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, tgSend: tg.tgSend, tgFileToBuffer: tg.tgFileToBuffer };
});

const { pickCierreFile, pickAlbaranFile, handleCierreDoc, handleAlbaranFoto } = await import("../api/telegram-webhook.js");
const { MSG_CIERRE_YA_EXISTE, msgCierreYaExiste } = await import("../api/_trazabilidad.js");

beforeEach(() => vi.clearAllMocks());

describe("pickCierreFile — foto o documento, con file_unique_id", () => {
  it("foto: mayor resolución + file_unique_id + media_type jpeg", () => {
    const msg = { photo: [{ file_id: "s", file_unique_id: "us" }, { file_id: "big", file_unique_id: "ubig" }] };
    expect(pickCierreFile(msg)).toEqual({ file_id: "big", file_unique_id: "ubig", media_type: "image/jpeg" });
  });
  it("documento PDF: su mime + file_unique_id", () => {
    expect(pickCierreFile({ document: { file_id: "f", file_unique_id: "uf", mime_type: "application/pdf" } }))
      .toEqual({ file_id: "f", file_unique_id: "uf", media_type: "application/pdf" });
  });
  it("documento no soportado → { unsupported: true }", () => {
    expect(pickCierreFile({ document: { file_id: "f", mime_type: "application/zip" } })).toEqual({ unsupported: true });
  });
  it("sin foto ni documento → null", () => {
    expect(pickCierreFile({ text: "hola" })).toBeNull();
  });
  it("es el mismo picker que albaranes (misma admisión)", () => {
    expect(pickCierreFile).toBe(pickAlbaranFile);
  });
});

describe("handleCierreDoc — mapeo de respuestas", () => {
  const FILE = { file_id: "big", file_unique_id: "u123", media_type: "image/jpeg" };

  it("llama a extraer-documento con tipo hoja_jornada, base64 sin data: e idempotency_key=file_unique_id", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: true, cierre_id: "c1", fecha: "2026-07-09", extraccion: { extraccion: { lineas: [] } } });
    await handleCierreDoc(-1009000000001, 900000011, FILE, 9);
    expect(tg.tgFileToBuffer).toHaveBeenCalledWith("big");
    const arg = trz.extraerDocumento.mock.calls[0][0];
    expect(arg.tipo_documento).toBe("hoja_jornada");
    expect(arg.telegram_user_id).toBe(900000011);
    expect(arg.media_type).toBe("image/jpeg");
    expect(arg.idempotency_key).toBe("u123");
    expect(arg.imagen_base64).toBe(Buffer.from("HOJA-DE-CIERRE").toString("base64"));
    expect(arg.imagen_base64.startsWith("data:")).toBe(false);
    expect(arg.fecha).toBeUndefined(); // NO se manda fecha: día operativo por defecto
  });

  it("ok:true → acuse con fecha y nº de productos (extraccion.extraccion.lineas)", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: true, cierre_id: "c1", fecha: "2026-07-09", extraccion: { extraccion: { lineas: [1, 2, 3, 4, 5] } } });
    await handleCierreDoc(1, 900000011, FILE, 9);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/Hoja del día 2026-07-09 recibida y leída \(5 productos\)/);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/La revisa Javi en la web \(Cierres\)/);
  });

  it("ok:true con 1 producto → singular", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: true, fecha: "2026-07-09", extraccion: { extraccion: { lineas: [1] } } });
    await handleCierreDoc(1, 900000011, FILE, 9);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/\(1 producto\)/);
  });

  it("ok:true idempotente → 'ya lo tenía registrado'", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: true, cierre_id: "c1", fecha: "2026-07-09", idempotente: true, extraccion: { extraccion: { lineas: [1, 2] } } });
    await handleCierreDoc(1, 900000011, FILE, 9);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/Ese día ya lo tenía registrado/);
  });

  // FIX-95: el texto cambio al de _trazabilidad.js (fuente unica). El anterior
  // mandaba a Elena a la pestana Cierres de la web, que es la pantalla de Javi.
  it("cierre_ya_existe → ese dia ya esta cerrado, avisa a Javi", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: false, status: 409, codigo: "borrador_fallido", error: "borrador_fallido: cierre_ya_existe: 2026-07-09" });
    await handleCierreDoc(1, 900000011, FILE, 9);
    // FIX-96: el texto sigue saliendo de _trazabilidad.js (fuente unica), pero
    // ahora lleva la fecha que trae el propio error.
    expect(tg.tgSend.mock.calls[0][1]).toBe(msgCierreYaExiste("borrador_fallido: cierre_ya_existe: 2026-07-09"));
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/El día 09\/07\/2026 ya está cerrado.*avisa a Javi/);
  });

  // El caso REAL de la -1W: HTTP 400 y el codigo dentro del MENSAJE, no en codigo.
  it("cierre_ya_existe con el 400 real de la -1W (codigo borrador_fallido)", async () => {
    trz.extraerDocumento.mockResolvedValue({
      ok: false, status: 400, codigo: "borrador_fallido",
      error: "borrador_fallido: cierre_ya_existe: el día 2026-10-15 ya tiene cierre; descártalo antes de repetir la foto",
    });
    await handleCierreDoc(1, 900000011, FILE, 9);
    // FIX-96: el dia, delante. Sin el, un error de OCR en la fecha de la hoja
    // deja el aviso mudo — y este caso ya no abre issue en Sentry (FIX-95).
    expect(tg.tgSend.mock.calls[0][1]).toContain("15/10/2026");
    expect(tg.tgSend.mock.calls[0][1]).not.toMatch(/borrador_fallido|cierre_ya_existe/);
  });

  it("telegram_desconocido (401) → aviso de alta ANTES del genérico", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: false, status: 401, codigo: "telegram_desconocido", error: "telegram_desconocido: 999" });
    await handleCierreDoc(1, 999, FILE, 9);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/no está dado de alta en el obrador/);
  });

  it("422 → mensaje de hoja ilegible", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: false, status: 422, codigo: "extraccion_invalida", error: "extraccion_invalida: baja confianza" });
    await handleCierreDoc(1, 900000011, FILE, 9);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/No pude leer bien la hoja/);
  });

  it("helper null (sin API key) → mensaje claro, no rompe", async () => {
    trz.extraerDocumento.mockResolvedValue(null);
    await handleCierreDoc(1, 900000011, FILE, 9);
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/No pude leer bien la hoja/);
  });

  it("fallo al descargar → avisa sin llamar a la Edge Function", async () => {
    tg.tgFileToBuffer.mockRejectedValueOnce(new Error("getFile 404"));
    await handleCierreDoc(1, 900000011, FILE, 9);
    expect(trz.extraerDocumento).not.toHaveBeenCalled();
    expect(tg.tgSend.mock.calls[0][1]).toMatch(/No he podido descargar la foto de la hoja/);
  });
});

describe("idempotency_key también en /albaran (file_unique_id)", () => {
  it("handleAlbaranFoto pasa idempotency_key = file_unique_id", async () => {
    trz.extraerDocumento.mockResolvedValue({ ok: true, recepcion_id: "r1", extraccion: { lineas: [1] } });
    await handleAlbaranFoto(1, 900000011, { file_id: "a", file_unique_id: "ua", media_type: "image/jpeg" }, 3);
    expect(trz.extraerDocumento.mock.calls[0][0].idempotency_key).toBe("ua");
  });
  it("pickAlbaranFile ahora expone file_unique_id de la foto", () => {
    const got = pickAlbaranFile({ photo: [{ file_id: "big", file_unique_id: "ubig" }] });
    expect(got.file_unique_id).toBe("ubig");
  });
});

describe("cableado en el webhook (contratos source-level)", () => {
  it("/cierre está en el menú y mapea a esperar_cierre", () => {
    expect(src).toMatch(/command: "cierre"/);
    expect(src).toMatch(/cierre: \{ accion: "esperar_cierre" \}/);
  });
  it("la rama esperar_cierre activa el flag y pide la foto", () => {
    expect(src).toMatch(/intent\.accion === "esperar_cierre"/);
    expect(src).toMatch(/setAwaitingCierre\(msg\.from\?\.id\)/);
    expect(src).toMatch(/hoja de fin de jornada/);
  });
  it("la intercepción de cierre consume el flag one-shot", () => {
    expect(src).toMatch(/isAwaitingCierre\(msg\.from\?\.id\) && \(msg\.document \|\|/);
    expect(src).toMatch(/clearAwaitingCierre\(msg\.from\.id\); \/\/ una hoja = un cierre/);
    expect(src).toMatch(/handleCierreDoc\(chatId, msg\.from\.id, cierreFile, msg\.message_id\)/);
  });
});

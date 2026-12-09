import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── FEAT-90: /fallo — reporte humano de avería → issue de Sentry ───
// Diseño en el SOP de triaje de Sentry ("Reportes humanos").

// Mock del helper de Sentry (el webhook lo importa; _notion.js también usa
// captureError — se preserva el resto del módulo real).
const s = vi.hoisted(() => ({
  captureHumanReport: vi.fn(() => true),
  flushSentry: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("../api/_sentry.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, captureHumanReport: s.captureHumanReport, flushSentry: s.flushSentry };
});

const { handleFalloCommand, FALLO_REPORTERS, FALLO_USAGE, FALLO_NO_REGISTRADO } =
  await import("../api/telegram-webhook.js");

function harness() {
  const sent = [];
  return { send: async (chatId, text, replyTo) => { sent.push({ chatId, text, replyTo }); }, sent };
}

beforeEach(() => vi.clearAllMocks());

describe("handleFalloCommand — allow-list y flujo", () => {
  const JAVI = 900000011;
  const ELENA = 900000022;

  it("los reporters autorizados son exactamente Javi y Elena", () => {
    expect(FALLO_REPORTERS[JAVI]).toBe("Javi");
    expect(FALLO_REPORTERS[ELENA]).toBe("Elena");
    expect(Object.keys(FALLO_REPORTERS)).toHaveLength(2);
  });

  it("autorizado con texto → captura + flush ANTES de responder + ack", async () => {
    const h = harness();
    const orden = [];
    s.captureHumanReport.mockImplementation(() => { orden.push("capture"); return true; });
    s.flushSentry.mockImplementation(async () => { orden.push("flush"); return true; });
    const msg = { text: "/fallo las tarjetas salen sin nombre de producto", message_id: 42, from: { id: ELENA, username: "elena_v" } };

    const handled = await handleFalloCommand(msg, -1009000000001, async (...a) => { orden.push("send"); return h.send(...a); });

    expect(handled).toBe(true);
    expect(s.captureHumanReport).toHaveBeenCalledWith({
      nombre: "Elena",
      texto: "las tarjetas salen sin nombre de producto",
      chatId: -1009000000001,
      messageId: 42,
      username: "elena_v",
    });
    expect(orden).toEqual(["capture", "flush", "send"]); // flush antes de responder (serverless)
    // FEAT-99: el acuse ya no es una constante; dice cuando lo mira el triaje.
    expect(h.sent[0].text).toMatch(/^✅ Recibido\. El sistema lo mira (mañana )?a las \d{2}:\d{2} \(hora de Madrid\)/);
    expect(h.sent[0].text).toContain("añade una captura");
  });

  // FEAT-99: regresion — el acuse prometia «Javi tiene el aviso…» aunque Sentry
  // no hubiera recibido nada. Con captura o flush en false, NUNCA promete.
  it.each([
    ["captura falla", false, true],
    ["flush falla", true, false],
    ["ambos fallan", false, false],
  ])("Sentry no registra (%s) → el acuse NO promete", async (_n, cap, flush) => {
    const h = harness();
    s.captureHumanReport.mockImplementation(() => cap);
    s.flushSentry.mockImplementation(async () => flush);
    await handleFalloCommand({ text: "/fallo algo", message_id: 50, from: { id: ELENA } }, 1, h.send);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].text).toBe(FALLO_NO_REGISTRADO);
    expect(h.sent[0].text).not.toMatch(/Recibido|lo mira|te aviso/);
    expect(h.sent[0].text).toContain("Díselo a Javi");
  });

  it("autorizado SIN texto → mensaje de uso, sin captura", async () => {
    const h = harness();
    const handled = await handleFalloCommand({ text: "/fallo", message_id: 7, from: { id: JAVI } }, 1, h.send);
    expect(handled).toBe(true);
    expect(s.captureHumanReport).not.toHaveBeenCalled();
    expect(h.sent[0].text).toBe(FALLO_USAGE);
    expect(FALLO_USAGE).toContain("/fallo las tarjetas salen sin nombre de producto");
  });

  it("NO autorizado → silencio total (true para cortar, ni captura ni respuesta)", async () => {
    const h = harness();
    const handled = await handleFalloCommand({ text: "/fallo algo va mal", message_id: 8, from: { id: 999999 } }, 1, h.send);
    expect(handled).toBe(true);
    expect(s.captureHumanReport).not.toHaveBeenCalled();
    expect(s.flushSentry).not.toHaveBeenCalled();
    expect(h.sent).toHaveLength(0);
  });

  it("mensaje que no es /fallo → false (sigue el flujo normal del bot)", async () => {
    const h = harness();
    expect(await handleFalloCommand({ text: "hola", message_id: 9, from: { id: JAVI } }, 1, h.send)).toBe(false);
    expect(await handleFalloCommand({ text: "el fallo de ayer", message_id: 10, from: { id: JAVI } }, 1, h.send)).toBe(false);
    expect(h.sent).toHaveLength(0);
  });

  it("acepta la forma /fallo@botname", async () => {
    const h = harness();
    await handleFalloCommand({ text: "/fallo@obrador_alertas_bot el PDF sale vacío", message_id: 11, from: { id: JAVI } }, 1, h.send);
    expect(s.captureHumanReport).toHaveBeenCalledWith(expect.objectContaining({ texto: "el PDF sale vacío", nombre: "Javi" }));
  });
});

// ─── captureHumanReport — contrato con el SDK (fingerprint único) ───

const mockInit = vi.hoisted(() => vi.fn());
const mockCaptureMessage = vi.hoisted(() => vi.fn());
vi.mock("@sentry/node", () => ({
  init: (...a) => mockInit(...a),
  captureException: vi.fn(),
  captureMessage: (...a) => mockCaptureMessage(...a),
  flush: vi.fn(() => Promise.resolve(true)),
}));

async function loadSentryActive() {
  delete process.env.VITEST;
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  const mod = (await vi.importActual("../api/_sentry.js"));
  mod._resetForTests();
  return { mod, restore: () => { process.env.VITEST = "true"; process.env.NODE_ENV = prevNodeEnv; } };
}

describe("captureHumanReport — payload de Sentry", () => {
  it("captureMessage con level error, tags, extra y FINGERPRINT ÚNICO por message_id", async () => {
    const { mod, restore } = await loadSentryActive();
    try {
      await expect(mod.captureHumanReport({ nombre: "Elena", texto: "tarjetas sin nombre", chatId: -1, messageId: 42, username: "t" })).resolves.toBe(true);
      await mod.captureHumanReport({ nombre: "Javi", texto: "otro fallo", chatId: -1, messageId: 43, username: null });

      const [msg1, ctx1] = mockCaptureMessage.mock.calls[0];
      expect(msg1).toBe("Reporte de Elena: tarjetas sin nombre");
      expect(ctx1.level).toBe("error");
      expect(ctx1.tags).toEqual({ event: "reporte.humano", reporter: "Elena" });
      expect(ctx1.extra).toEqual({ texto: "tarjetas sin nombre", chat_id: -1, message_id: 42, username: "t" });
      expect(ctx1.fingerprint).toEqual(["reporte-humano", "42"]);

      // CRÍTICO: fingerprints distintos por reporte — sin esto Sentry agruparía
      // todos los /fallo en una issue y solo el primero alertaría.
      const [, ctx2] = mockCaptureMessage.mock.calls[1];
      expect(ctx2.fingerprint).toEqual(["reporte-humano", "43"]);
      expect(ctx2.fingerprint).not.toEqual(ctx1.fingerprint);
    } finally { restore(); }
  });

  it("no envía nada bajo test (guard VITEST) y NUNCA lanza", async () => {
    const real = await vi.importActual("../api/_sentry.js");
    real._resetForTests();
    mockCaptureMessage.mockClear();
    await expect(real.captureHumanReport({ nombre: "X", texto: "y", chatId: 1, messageId: 1 })).resolves.toBe(false);
    expect(mockCaptureMessage).not.toHaveBeenCalled();
  });
});

// ─── Contratos de cableado ───
import { readFileSync } from "node:fs";
import { join } from "node:path";
const SRC = readFileSync(join(import.meta.dirname, "..", "api", "telegram-webhook.js"), "utf8");

describe("contratos — /fallo cableado en el webhook", () => {
  it("/fallo está en BOT_COMMANDS (menú de Telegram)", () => {
    expect(SRC).toMatch(/command:\s*"fallo"/);
  });
  it("el handler intercepta /fallo antes de clasificar con IA", () => {
    expect(SRC).toMatch(/await handleFalloCommand\(msg, chatId\)/);
  });
  it("la ayuda menciona /fallo", () => {
    expect(SRC.includes("/fallo")).toBe(true);
  });
});

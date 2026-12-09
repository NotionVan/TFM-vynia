// M5/M6 de la revision de Rosi (PR #21) + lo que necesita el canal de preguntas:
// tgCall solo registra status y description (nunca el cuerpo), conserva
// `parameters` cuando se le pide, y tgSend reintenta en texto plano SOLO ante un
// error de parseo de entidades, deshaciendo el escape HTML.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const logErrors = [];
vi.mock("../api/_notion.js", async (importOriginal) => ({
  ...(await importOriginal()),
  logError: (...a) => { logErrors.push(a); },
}));
const { tgCall, tgSend } = await import("../api/_telegram.js");

const resp = (status, json) => ({ ok: status < 400, status, text: async () => JSON.stringify(json), json: async () => json });
let fetchMock;
beforeEach(() => { process.env.TELEGRAM_BOT_TOKEN = "1:tok"; logErrors.length = 0; fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

describe("M6 · tgCall no registra el cuerpo", () => {
  it("un fallo logea solo method, status y description: el texto del mensaje no llega a Sentry", async () => {
    fetchMock.mockResolvedValueOnce(resp(400, { ok: false, description: "Bad Request: chat not found", echo: "TEXTO-PRIVADO-DE-LA-PREGUNTA" }));
    const out = await tgCall("sendMessage", { chat_id: 1, text: "TEXTO-PRIVADO-DE-LA-PREGUNTA" });
    expect(out).toBeNull();
    expect(logErrors).toHaveLength(1);
    expect(logErrors[0][2]).toEqual({ method: "sendMessage", status: 400, description: "Bad Request: chat not found" });
    expect(JSON.stringify(logErrors)).not.toContain("TEXTO-PRIVADO");
  });
  it("conservarError devuelve status, description y parameters (migrate_to_chat_id); sin la opcion sigue devolviendo null", async () => {
    const cuerpo = { ok: false, description: "Bad Request: group chat was upgraded to a supergroup chat", parameters: { migrate_to_chat_id: -1001 } };
    fetchMock.mockResolvedValueOnce(resp(400, cuerpo));
    expect(await tgCall("sendMessage", {}, { conservarError: true })).toEqual({ ok: false, status: 400, description: cuerpo.description, parameters: { migrate_to_chat_id: -1001 } });
    fetchMock.mockResolvedValueOnce(resp(400, cuerpo));
    expect(await tgCall("sendMessage", {})).toBeNull();
  });
  it("un error tolerado devuelve description y parameters sin ir a Sentry", async () => {
    fetchMock.mockResolvedValueOnce(resp(400, { ok: false, description: "Bad Request: message is not modified" }));
    const out = await tgCall("editMessageText", {}, { tolerar: ["message is not modified"] });
    expect(out).toMatchObject({ ok: false, description: expect.stringContaining("not modified") });
    expect(logErrors).toHaveLength(0);
  });
});

describe("M5 · tgSend reintenta en texto plano solo si el error es de parseo", () => {
  it("error de parseo → segundo envio SIN parse_mode, sin etiquetas y con las entidades deshechas (&lt; → <)", async () => {
    fetchMock
      .mockResolvedValueOnce(resp(400, { ok: false, description: "Bad Request: can't parse entities: Unsupported start tag" }))
      .mockResolvedValueOnce(resp(200, { ok: true, result: { message_id: 5 } }));
    const out = await tgSend(1, "<b>Pan &amp; Cia</b> 2 &lt; 3 &quot;ok&quot;");
    expect(out).toEqual({ ok: true, result: { message_id: 5 } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const segundo = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(segundo.parse_mode).toBeUndefined();
    expect(segundo.text).toBe('Pan & Cia 2 < 3 "ok"');
    expect(logErrors.some((l) => l[0] === "tg.parse_entities")).toBe(true);
  });
  it("cualquier otro fallo (403, 429, chat not found) NO se reintenta: una sola llamada, a Sentry, y devuelve null", async () => {
    for (const [status, description] of [[403, "Forbidden: bot was blocked by the user"], [429, "Too Many Requests: retry after 5"], [400, "Bad Request: chat not found"]]) {
      fetchMock.mockReset(); logErrors.length = 0;
      fetchMock.mockResolvedValueOnce(resp(status, { ok: false, description }));
      expect(await tgSend(1, "hola"), description).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(logErrors.some((l) => l[0] === "tg.call_failed")).toBe(true);
    }
  });
  it("un envio correcto es una sola llamada", async () => {
    fetchMock.mockResolvedValueOnce(resp(200, { ok: true, result: { message_id: 1 } }));
    await tgSend(1, "<b>hola</b>");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).parse_mode).toBe("HTML");
  });
});

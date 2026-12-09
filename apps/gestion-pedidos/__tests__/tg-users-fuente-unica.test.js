// FIX-86 (hallazgo 4 de la auditoria del 7-sep): las tres allow-lists del bot se
// contradecian — Javi tenia DOS ids. Verificado el 8-sep contra la tabla
// identidades_telegram de Trazabilidad: Javi = 900000011, Elena = 900000022;
// el 900000033 no estaba dado de alta en ningun sitio, y era el que el
// recordatorio de las 07:00 mandaba como telegram_user_id → telegram_desconocido
// → la linea de huecos NUNCA salio, y ese fallo era identico a "no hay huecos".
// Ahora hay UNA fuente (TG_USERS) de la que se deriva todo, y el fallo del
// informe se distingue del "sin huecos": visible en el mensaje y en Sentry.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const logError = vi.fn();
vi.mock("../api/_notion.js", async (importOriginal) => ({ ...(await importOriginal()), logError: (...a) => logError(...a) }));
vi.mock("../api/_auth.js", () => ({ verifyCronOrUser: async () => ({ ok: true, triggerType: "cron", triggeredBy: "test" }), verifyAuth: async () => ({ ok: true }) }));
const notifyTelegram = vi.fn(async () => ({ ok: true }));
vi.mock("../api/_notify.js", async (importOriginal) => ({ ...(await importOriginal()), notifyTelegram: (...a) => notifyTelegram(...a) }));
const informeDia = vi.fn();
vi.mock("../api/_trazabilidad.js", async (importOriginal) => ({ ...(await importOriginal()), informeDia: (...a) => informeDia(...a) }));
vi.mock("../api/_sentry.js", () => ({ captureError: async () => {}, flushSentry: async () => true, captureHumanReport: async () => {}, sentryIssueUrl: () => "", resolverIssue: async () => ({ ok: false }) }));

const { TG_USERS } = await import("../api/_telegram.js");
const { FALLO_REPORTERS } = await import("../api/telegram-webhook.js");
const { default: briefHandler } = await import("../api/cron/telegram-brief.js");

const leer = (f) => readFileSync(resolve(process.cwd(), f), "utf8");
const runRecordatorio = async () => {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), setHeader: vi.fn() };
  await briefHandler({ method: "GET", query: { mode: "recordatorio" }, headers: {} }, res);
  return { res, msg: notifyTelegram.mock.calls.at(-1)?.[0] || "" };
};

beforeEach(() => { logError.mockClear(); notifyTelegram.mockClear(); informeDia.mockReset(); });

describe("FIX-86 · TG_USERS es la fuente unica, y los ids son los verificados", () => {
  it("Javi = 900000011 y Elena = 900000022 (los de identidades_telegram), congelado", () => {
    expect(TG_USERS).toEqual({ JAVI: 900000011, ELENA: 900000022 });
    expect(Object.isFrozen(TG_USERS)).toBe(true);
  });
  it("FALLO_REPORTERS se deriva de TG_USERS: exactamente esos dos ids", () => {
    expect(Object.keys(FALLO_REPORTERS).map(Number).sort()).toEqual(Object.values(TG_USERS).sort());
  });
  it("el 900000033 desaparece del codigo: ni allow-list ni recordatorio lo usan", () => {
    const wh = leer("api/telegram-webhook.js"), brief = leer("api/cron/telegram-brief.js");
    expect(wh).toMatch(/ALLOWED_USER_IDS = Object\.values\(TG_USERS\)/);
    expect(wh).toMatch(/\[TG_USERS\.JAVI\]: "Javi"/);
    expect(wh).toMatch(/\[TG_USERS\.ELENA\]: "Elena"/);
    expect(brief).toMatch(/RECORDATORIO_TG_USER = TG_USERS\.JAVI/);
    // Solo puede quedar en comentarios que cuentan la historia, nunca como valor.
    for (const src of [wh, brief]) expect(src).not.toMatch(/^[^/\n]*\b900000033\b/m);
  });
});

describe("FIX-86 · recordatorio: 'no pude consultar el informe' ya no es el mismo silencio que 'sin huecos'", () => {
  it("pide el informe con el id de Javi verificado (antes: un id desconocido para Trazabilidad)", async () => {
    informeDia.mockResolvedValue({ ok: true, informe: { resumen_huecos: {} } });
    await runRecordatorio();
    expect(informeDia).toHaveBeenCalledWith(expect.objectContaining({ telegram_user_id: TG_USERS.JAVI }));
  });
  it("informeDia falla (telegram_desconocido, key, red…) → linea visible en el mensaje + Sentry", async () => {
    informeDia.mockResolvedValue({ ok: false, status: 401, error: "telegram_desconocido: no dado de alta", codigo: "telegram_desconocido" });
    const { res, msg } = await runRecordatorio();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(msg).toContain("No pude consultar el informe de ayer");
    expect(msg).toContain("telegram_desconocido");
    expect(logError.mock.calls.map((c) => c[0])).toContain("recordatorio.informe_failed");
  });
  it("informeDia lanza → mismo trato: el recordatorio sale igual, con el aviso y en Sentry", async () => {
    informeDia.mockRejectedValue(new Error("ECONNRESET"));
    const { msg } = await runRecordatorio();
    expect(msg).toContain("Buenos días");
    expect(msg).toContain("No pude consultar el informe de ayer");
    expect(logError).toHaveBeenCalledTimes(1);
  });
  it("informe OK con huecos → la linea de huecos, sin aviso de fallo ni Sentry", async () => {
    informeDia.mockResolvedValue({ ok: true, informe: { resumen_huecos: { captura: { temperaturas_pendientes: 2, cierre_confirmado: false } } } });
    const { msg } = await runRecordatorio();
    expect(msg).toContain("tiene 2 temperatura(s) pendiente(s) y el cierre sin confirmar");
    expect(msg).not.toContain("No pude consultar");
    expect(logError).not.toHaveBeenCalled();
  });
  it("informe OK sin huecos → solo el recordatorio base, sin avisos ni Sentry", async () => {
    informeDia.mockResolvedValue({ ok: true, informe: { resumen_huecos: { captura: { cierre_confirmado: true } } } });
    const { msg } = await runRecordatorio();
    expect(msg).not.toMatch(/⚠️/);
    expect(logError).not.toHaveBeenCalled();
  });
});

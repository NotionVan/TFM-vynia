// FIX-88 (hallazgo 5 de la auditoria del 7-sep): pertenecer al grupo autoriza
// a CONSULTAR, no a ESCRIBIR. `isChatAllowed` devolvia true para el grupo sin
// mirar `from.id`: cualquiera añadido a "Vynia — Alertas" podia crear pedidos,
// cambiar estados, marcar pagado o subir albaranes. Ahora la escritura exige
// ser una persona de TG_USERS; las consultas siguen abiertas al grupo.
//
// Se ejercita el HANDLER completo (default export) con Telegram, Notion y
// Trazabilidad mockeados: un usuario del grupo que no esta en TG_USERS.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const tgCall = vi.fn(async () => ({ ok: true, result: {} }));
const tgSend = vi.fn(async () => ({ ok: true }));
vi.mock("../api/_telegram.js", async (importOriginal) => ({
  ...(await importOriginal()),
  tgCall: (...a) => tgCall(...a),
  tgSend: (...a) => tgSend(...a),
  tgFileToBuffer: async () => Buffer.from("x"),
  transcribeVoice: async () => "",
}));
vi.mock("../api/_notion.js", async (importOriginal) => ({
  ...(await importOriginal()),
  loadCatalog: async () => [{ id: "p1", nombre: "Brownie", precio: 5.5 }],
  logError: () => {},
  delay: async () => {},
  notion: { databases: { query: async () => ({ results: [] }) }, pages: { update: async () => ({}), retrieve: async () => ({ properties: {} }) } },
}));
vi.mock("../api/_auth.js", () => ({ verifyAuth: async () => ({ ok: true }), isValidCronSecret: () => false, verifyCronOrUser: async () => ({ ok: true }) }));
vi.mock("../api/_notify.js", async (importOriginal) => ({ ...(await importOriginal()), notifyTelegram: async () => ({ ok: true }) }));
vi.mock("../api/_sentry.js", () => ({ captureError: async () => {}, flushSentry: async () => true, captureHumanReport: async () => {}, sentryIssueUrl: () => "", resolverIssue: async () => ({ ok: false }), marcarAvisoEnviado: async () => ({ ok: false, reason: "mock" }) }));
const queryPedidosFecha = vi.fn(async () => [{ cliente: "Ana", hora: "10:00", estado: "Sin empezar", importe: 5.5, numPedido: 1, completado: false }]);
vi.mock("../api/_queries.js", async (importOriginal) => ({
  ...(await importOriginal()),
  queryPedidosFecha: (...a) => queryPedidosFecha(...a),
  findPedidoByNum: async () => ({ id: "ped-1", properties: {} }),
}));
const crearPedidoMocks = { cambiarEstadoDualWrite: vi.fn(async () => {}), marcarPagado: vi.fn(async () => {}) };
vi.mock("../api/_pedidos-write.js", async (importOriginal) => ({ ...(await importOriginal()), ...crearPedidoMocks }));
const extraerDocumento = vi.fn(async () => ({ ok: true, extraccion: { lineas: [] } }));
vi.mock("../api/_trazabilidad.js", async (importOriginal) => ({ ...(await importOriginal()), extraerDocumento: (...a) => extraerDocumento(...a), informeDia: async () => ({ ok: true, texto: "informe", fijado: false, fecha: "2026-09-08" }) }));
vi.mock("../api/_sumup.js", () => ({ cajaSumUp: async () => null, cajaSumUpRango: async () => null }));

process.env.TELEGRAM_WEBHOOK_SECRET = "s3cret";

const { TG_USERS } = await import("../api/_telegram.js");
const { default: handler, puedeEscribir, WRITE_INTENTS, WRITE_DENIED_MSG } = await import("../api/telegram-webhook.js");

const GRUPO = -1009000000001;
const INTRUSO = { id: 4242, first_name: "Visitante" };  // en el grupo, NO en TG_USERS
const ELENA = { id: TG_USERS.ELENA, first_name: "Elena" };
let updateId = 1000;
const post = async (body) => {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), setHeader: vi.fn() };
  await handler({ method: "POST", headers: { "x-telegram-bot-api-secret-token": "s3cret" }, query: {}, body: { update_id: ++updateId, ...body } }, res);
  return res.json.mock.calls[0][0];
};
const mensaje = (from, extra) => ({ message: { message_id: updateId + 1, chat: { id: GRUPO, type: "supergroup" }, from, ...extra } });
const callback = (from, data) => ({ callback_query: { id: "cb" + updateId, from, data, message: { message_id: 77, chat: { id: GRUPO, type: "supergroup" } } } });
const textos = () => tgSend.mock.calls.map(c => c[1]);
const leer = (f) => readFileSync(resolve(process.cwd(), f), "utf8");

beforeEach(() => { tgCall.mockClear(); tgSend.mockClear(); extraerDocumento.mockClear(); queryPedidosFecha.mockClear(); });

describe("FIX-88 · puedeEscribir y la tabla de intents de escritura", () => {
  it("solo las personas de TG_USERS pueden escribir; un id cualquiera del grupo, no", () => {
    expect(puedeEscribir(ELENA)).toBe(true);
    expect(puedeEscribir({ id: TG_USERS.JAVI })).toBe(true);
    expect(puedeEscribir(INTRUSO)).toBe(false);
    expect(puedeEscribir(null)).toBe(false);
  });
  it("la tabla cubre todo lo que acaba en Notion o Trazabilidad (incluidas las confirmaciones)", () => {
    for (const a of ["crear_pedido", "cambiar_estado", "marcar_pagado", "esperar_albaran", "esperar_receta", "esperar_cierre", "alta_pedir_nombre", "alta_confirmar"]) {
      expect(WRITE_INTENTS.has(a)).toBe(true);
    }
    for (const a of ["consulta_pedidos", "consulta_produccion", "consulta_libre", "consulta_horario", "ayuda"]) {
      expect(WRITE_INTENTS.has(a)).toBe(false);
    }
  });
});

describe("FIX-88 · un miembro del grupo que NO esta en TG_USERS", () => {
  it("SI puede consultar: /hoy responde con la lista de pedidos", async () => {
    const out = await post(mensaje(INTRUSO, { text: "/hoy" }));
    expect(out.denied).toBeUndefined();
    expect(queryPedidosFecha).toHaveBeenCalled();
    expect(textos().join("\n")).toContain("Ana");
    expect(textos().join("\n")).not.toContain(WRITE_DENIED_MSG);
  });

  it("NO puede iniciar un albaran (/albaran): mensaje de denegacion, sin flag one-shot", async () => {
    const out = await post(mensaje(INTRUSO, { text: "/albaran" }));
    expect(out.denied).toBe("write");
    expect(textos()).toEqual([WRITE_DENIED_MSG]);
  });

  it("NO puede dar de alta un ingrediente (/ingrediente Harina): no se le enseña ni el boton de confirmar", async () => {
    const out = await post(mensaje(INTRUSO, { text: "/ingrediente Harina de teff" }));
    expect(out.denied).toBe("write");
    expect(tgSend.mock.calls.some(c => JSON.stringify(c[3] || "").includes("altaok"))).toBe(false);
  });

  it("NO puede fijar un informe (/informe fijar) aunque /informe a secas si", async () => {
    const den = await post(mensaje(INTRUSO, { text: "/informe fijar" }));
    expect(den.denied).toBe("write");
    tgSend.mockClear();
    const ok = await post(mensaje(INTRUSO, { text: "/informe" }));
    expect(ok.denied).toBeUndefined();
    expect(textos().join("\n")).toContain("informe");
  });

  it("NO puede mandar un albaran por caption: la foto no llega a Trazabilidad", async () => {
    const out = await post(mensaje(INTRUSO, { caption: "albarán de Harinas Paco", photo: [{ file_id: "f", file_unique_id: "u", width: 10, height: 10 }] }));
    expect(out.denied).toBe("write");
    expect(extraerDocumento).not.toHaveBeenCalled();
  });

  it("NO puede confirmar con el boton ✅: answerCallbackQuery avisa y nada se crea", async () => {
    await post(callback(INTRUSO, "ok"));
    const answer = tgCall.mock.calls.find(c => c[0] === "answerCallbackQuery")[1];
    expect(answer.text).toMatch(/Solo Javi o Elena/);
    expect(answer.show_alert).toBe(true);
    expect(crearPedidoMocks.cambiarEstadoDualWrite).not.toHaveBeenCalled();
  });

  it("NO puede cambiar un estado por boton (est|…): la escritura no se ejecuta", async () => {
    await post(callback(INTRUSO, "est|2458|Recogido"));
    expect(crearPedidoMocks.cambiarEstadoDualWrite).not.toHaveBeenCalled();
  });

  it("SI puede pulsar ❌ (\"no\"): descartar es inofensivo y no se le bloquea", async () => {
    await post(callback(INTRUSO, "no"));
    const answer = tgCall.mock.calls.find(c => c[0] === "answerCallbackQuery")[1];
    expect(answer.text).toBe("Descartado");
  });

  it("NO puede confirmar con 'ok' por reply a una confirmacion del bot", async () => {
    const ref = Buffer.from(JSON.stringify({ cliente: "Ana", lineas: [{ nombre: "Brownie", cantidad: 1 }], fecha: "2026-09-09" })).toString("base64url");
    // `from` del bot: desde FEAT-98 un ref solo vale si el mensaje citado es del bot (Telegram lo manda siempre en grupos)
    const reply_to_message = { text: "⁣", from: { id: 1, is_bot: true }, entities: [{ type: "text_link", offset: 0, length: 1, url: `https://pedidos.example.com/r/${ref}` }] };
    const out = await post(mensaje(INTRUSO, { text: "ok", reply_to_message }));
    expect(out.denied).toBe("write");
    expect(textos()).toEqual([WRITE_DENIED_MSG]);
  });
});

describe("FIX-88 · Elena (en TG_USERS) sigue pudiendo escribir desde el grupo", () => {
  it("/albaran activa el flag y pide la foto", async () => {
    const out = await post(mensaje(ELENA, { text: "/albaran" }));
    expect(out.denied).toBeUndefined();
    expect(textos().join("\n")).toMatch(/albar[aá]n/i);
    expect(textos().join("\n")).not.toContain(WRITE_DENIED_MSG);
  });
  it("el boton ✅ pasa la puerta (llega a la logica del pedido, no a la denegacion)", async () => {
    await post(callback(ELENA, "ok"));
    const answer = tgCall.mock.calls.find(c => c[0] === "answerCallbackQuery")[1];
    expect(answer.text).not.toMatch(/Solo Javi o Elena/);
  });
  it("cambiar estado por boton ejecuta el dual-write", async () => {
    await post(callback(ELENA, "est|2458|Recogido"));
    expect(crearPedidoMocks.cambiarEstadoDualWrite).toHaveBeenCalledWith("ped-1", "Recogido");
  });
});

describe("FIX-88 · contratos de cableado", () => {
  const src = leer("api/telegram-webhook.js");
  it("la puerta esta en los cuatro sitios: callback, reply-ok, caption y dispatch de intents", () => {
    expect(src).toMatch(/data !== "no" && !puedeEscribir\(cb\.from\)/);
    expect(src).toMatch(/if \(!puedeEscribir\(msg\.from\)\) \{ \/\/ FIX-88: el "ok" por reply/);
    expect(src).toMatch(/if \(ruta && !puedeEscribir\(msg\.from\)\)/);
    expect(src).toMatch(/esIntentDeEscritura\(intent\) && !puedeEscribir\(msg\.from\)/);
  });
  it("cada denegacion deja log estructurado (tg.write_denied) con quien y por donde", () => {
    expect(src).toMatch(/event: "tg\.write_denied"/);
    expect((src.match(/logWriteDenied\(/g) || []).length).toBeGreaterThanOrEqual(5); // definicion + 4 sitios
  });
  it("la escritura se deriva de TG_USERS (fuente unica de FIX-86), no de otra lista", () => {
    expect(src).toMatch(/return ALLOWED_USER_IDS\.includes\(from\?\.id\);/);
    expect(src).toMatch(/const ALLOWED_USER_IDS = Object\.values\(TG_USERS\)/);
  });
});

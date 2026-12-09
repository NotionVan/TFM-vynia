// FEAT-100: lo que Elena contesta (en el grupo VynIA, citando la pregunta) a una
// pregunta de la oficina se guarda y NO pasa por el flujo de pedidos; si cita la
// pregunta otro miembro se ignora en silencio; un mensaje normal suyo sigue
// creando pedido.
// Handler REAL del webhook con Telegram, Notion y Anthropic mockeados.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const BOT_ID = 7777;
process.env.TELEGRAM_BOT_TOKEN = `${BOT_ID}:AAF-test`;
process.env.TELEGRAM_WEBHOOK_SECRET = "s3cret";

const tgCall = vi.fn(async () => ({ ok: true, result: {} }));
let msgSeq = 800;
const tgSend = vi.fn(async () => ({ ok: true, result: { message_id: ++msgSeq } }));
let voz = "";
vi.mock("../api/_telegram.js", async (importOriginal) => ({
  ...(await importOriginal()),
  tgCall: (...a) => tgCall(...a),
  tgSend: (...a) => tgSend(...a),
  tgFileToBuffer: async () => Buffer.from("x"),
  transcribeVoice: async () => voz,
}));
vi.mock("../api/_notion.js", async (importOriginal) => ({
  ...(await importOriginal()),
  loadCatalog: async () => [{ id: "p1", nombre: "Brownie", precio: 5.5 }],
  logError: () => {}, delay: async () => {},
  notion: { databases: { query: async () => ({ results: [] }) }, pages: { update: async () => ({}), retrieve: async () => ({ properties: {} }) } },
}));
vi.mock("../api/_auth.js", () => ({ verifyAuth: async () => ({ ok: true }), isValidCronSecret: () => false, verifyCronOrUser: async () => ({ ok: true }) }));
vi.mock("../api/_notify.js", async (importOriginal) => ({ ...(await importOriginal()), notifyTelegram: async () => ({ ok: true }) }));
vi.mock("../api/_sentry.js", () => ({ captureError: async () => {}, flushSentry: async () => true, captureHumanReport: async () => {}, sentryIssueUrl: () => "", resolverIssue: async () => ({ ok: false }), marcarAvisoEnviado: async () => ({ ok: false }) }));
vi.mock("../api/_trazabilidad.js", async (importOriginal) => ({ ...(await importOriginal()), extraerDocumento: async () => ({ ok: true }) }));
vi.mock("../api/_sumup.js", () => ({ cajaSumUp: async () => null, cajaSumUpRango: async () => null }));
const queryPedidosFecha = vi.fn(async () => []);
vi.mock("../api/_queries.js", async (importOriginal) => ({
  ...(await importOriginal()),
  queryPedidosFecha: (...a) => queryPedidosFecha(...a),
  resolveClienteExistente: async () => ({ id: "c1", nombre: "Ana Ruiz", telefono: null, matchedBy: "nombre" }),
  queryClienteByTelefono: async () => null,
  searchClientesByName: async () => [],
  queryHorarioSemana: async () => Array.from({ length: 7 }, (_, i) => ({ dia: i, abierto: true })),
}));
const w = {
  findOrCreateCliente: vi.fn(async (nombre) => ({ id: "c1", nombre, created: false })),
  createPedidoPageRaw: vi.fn(async () => ({ id: "ped-1" })),
  createRegistrosBatch: vi.fn(async (_id, l) => ({ created: l.length, failed: [], repairFailed: 0, regs: [] })),
  verificarRegistrosDiferido: vi.fn(async () => ({ ok: true })),
};
vi.mock("../api/_pedidos-write.js", async (importOriginal) => ({ ...(await importOriginal()), ...w }));

// BD de preguntas en memoria (solo lo que usa registrarRespuesta)
const filas = [];
let fallarLookup = false, fallarInsert = null, fallarRpc = false;
const db = {
  rpc: async (name, a) => {
    if (name !== "reclamar_aclaracion_elena") throw new Error(`rpc inesperada ${name}`);
    if (fallarRpc) return { data: null, error: { message: "rpc caida" } };
    const p = filas.filter((r) => r.tipo === "pregunta" && r.estado === "enviada" && r.chat_id === a.p_chat_id
      && Date.now() - r.enviada_en < 24 * 3600e3 && !r.aclaracion_enviada && !filas.some((x) => x.tipo === "respuesta" && x.pregunta_id === r.id))
      .sort((x, y) => y.enviada_en - x.enviada_en)[0];
    if (!p) return { data: { ok: false }, error: null };
    p.aclaracion_enviada = Date.now();
    return { data: { ok: true, id: p.id }, error: null };
  },
  from: () => {
    const f = []; let modo = "select"; let payload;
    const b = {
      select() { return b; }, eq(c, v) { f.push((r) => r[c] === v); return b; },
      insert(p) { modo = "insert"; payload = p; return b; }, maybeSingle() { return b; },
      then(ok, ko) {
        let out;
        if (modo === "insert") { if (fallarInsert) out = { error: fallarInsert }; else { filas.push({ ...payload }); out = { error: null }; } }
        else if (fallarLookup) out = { data: null, error: { message: "db caida" } };
        else out = { data: filas.find((r) => f.every((g) => g(r))) || null, error: null };
        return Promise.resolve(out).then(ok, ko);
      },
    };
    return b;
  },
};
vi.mock("../api/_preguntas_elena.js", async (importOriginal) => ({ ...(await importOriginal()), getDb: () => db }));

const { TG_USERS } = await import("../api/_telegram.js");
const { default: handler } = await import("../api/telegram-webhook.js");

const { VYNIA_GROUP_ID } = await import("../api/_telegram.js");
const GRUPO = { id: VYNIA_GROUP_ID, type: "supergroup" };
const CHAT = TG_USERS.ELENA; // chat privado de Elena con el bot
const ELENA = { id: TG_USERS.ELENA, first_name: "Elena" };
const CABECERA_TXT = "🗂 Pregunta de la oficina de Javi\n\n¿A qué hora abrís el lunes?\n\nContéstame pulsando «Responder» sobre este mensaje. Esto no es un pedido.";
const PREGUNTA = { message_id: 4001, from: { id: BOT_ID, is_bot: true }, chat: GRUPO, text: CABECERA_TXT };
// La misma cabecera pero en el privado de Elena (no es donde se hacen las preguntas)
const PREGUNTA_PRIVADA = { ...PREGUNTA, chat: { id: CHAT, type: "private" } };
let updateId = 20000;
let intent = null;
const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ content: [{ type: "text", text: JSON.stringify(intent) }] }) }));
const post = async (message) => {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), setHeader: vi.fn() };
  await handler({ method: "POST", headers: { "x-telegram-bot-api-secret-token": "s3cret" }, query: {}, body: { update_id: ++updateId, message } }, res);
  return res.json.mock.calls[0]?.[0];
};
const msg = (extra) => ({ message_id: ++msgSeq, chat: { id: CHAT, type: "private" }, from: ELENA, ...extra }); // privado de Elena
const gmsg = (extra) => ({ message_id: ++msgSeq, chat: GRUPO, from: ELENA, ...extra }); // grupo VynIA
const JAVI = { id: TG_USERS.JAVI, first_name: "Javi" };

beforeEach(() => {
  filas.length = 0; fallarLookup = false; fallarInsert = null; fallarRpc = false; voz = "";
  filas.push({ id: "q1", tipo: "pregunta", estado: "enviada", chat_id: VYNIA_GROUP_ID, telegram_message_id: 4001, agente: "Rosi", texto: "¿A qué hora abrís el lunes?", creada: Date.now() - 3600e3, enviada_en: Date.now() - 3600e3 });
  tgCall.mockClear(); tgSend.mockClear(); queryPedidosFecha.mockClear(); for (const f of Object.values(w)) f.mockClear();
  fetchMock.mockClear(); vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("respuesta a una pregunta de la oficina", () => {
  it("se guarda enlazada a la pregunta, NO llama a la IA, ni crea pedido, ni contesta con texto", async () => {
    intent = { accion: "crear_pedido", cliente: "x", lineas: [{ nombre: "Brownie", cantidad: 2 }] }; // por si se colara al flujo
    const out = await post(gmsg({ text: "Abrimos a las 9, dile que 2 brownies para Ana", reply_to_message: PREGUNTA }));
    expect(out).toEqual({ ok: true, pregunta: true });
    expect(filas.at(-1)).toMatchObject({ tipo: "respuesta", pregunta_id: "q1", texto: "Abrimos a las 9, dile que 2 brownies para Ana", chat_id: VYNIA_GROUP_ID, from_id: TG_USERS.ELENA });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(w.findOrCreateCliente).not.toHaveBeenCalled();
    expect(w.createPedidoPageRaw).not.toHaveBeenCalled();
    expect(tgSend).not.toHaveBeenCalled();
    expect(tgCall).toHaveBeenCalledWith("setMessageReaction", expect.objectContaining({ chat_id: VYNIA_GROUP_ID, reaction: [{ type: "emoji", emoji: "👍" }] }));
  });
  it("una respuesta que empieza por «ok» tampoco se toma por confirmacion de pedido", async () => {
    const out = await post(gmsg({ text: "ok", reply_to_message: PREGUNTA }));
    expect(out.pregunta).toBe(true);
    expect(filas.at(-1).texto).toBe("ok");
    expect(w.createPedidoPageRaw).not.toHaveBeenCalled();
  });
  it("nota de voz: se transcribe y se guarda; foto sin texto: se anota como tal", async () => {
    voz = "Abrimos a las nueve";
    await post(gmsg({ voice: { file_id: "v", duration: 5 }, reply_to_message: PREGUNTA }));
    expect(filas.at(-1).texto).toBe("[nota de voz] Abrimos a las nueve");
    await post(gmsg({ photo: [{ file_id: "f", file_unique_id: "u", width: 1, height: 1 }], reply_to_message: PREGUNTA }));
    expect(filas.at(-1).texto).toMatch(/sin texto/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("si no se puede guardar, igualmente NO va al flujo de pedidos y se avisa a Elena", async () => {
    fallarInsert = { message: "boom" };
    const out = await post(gmsg({ text: "a las 9", reply_to_message: PREGUNTA }));
    expect(out.pregunta).toBe(true);
    expect(tgSend.mock.calls[0][1]).toMatch(/No he podido guardar tu respuesta/);
    expect(fetchMock).not.toHaveBeenCalled();
    fallarInsert = null; fallarLookup = true; tgSend.mockClear();
    expect((await post(gmsg({ text: "a las 9", reply_to_message: PREGUNTA }))).pregunta).toBe(true);
    expect(tgSend).toHaveBeenCalledTimes(1);
  });
  it("un reintento del mismo mensaje (23505) no duplica ni avisa de error", async () => {
    fallarInsert = { code: "23505", message: "duplicate key" };
    const out = await post(gmsg({ text: "a las 9", reply_to_message: PREGUNTA }));
    expect(out.pregunta).toBe(true);
    expect(tgSend).not.toHaveBeenCalled();
  });
  it("solo cuenta si cita un mensaje DEL BOT con la cabecera: el mismo texto citado de otro autor no se guarda", async () => {
    const falso = { ...PREGUNTA, from: { id: 31337, is_bot: false } };
    const out = await post(gmsg({ text: "/hoy", reply_to_message: falso }));
    expect(out.pregunta).toBeUndefined();
    expect(filas.filter((r) => r.tipo === "respuesta")).toHaveLength(0);
    expect(queryPedidosFecha).toHaveBeenCalled(); // siguio el flujo normal
  });
  it("quien no esta en TG_USERS no puede registrar respuestas: se ignora en silencio", async () => {
    const out = await post(gmsg({ text: "hola", from: { id: 4242, first_name: "Intruso" }, reply_to_message: PREGUNTA }));
    expect(out).toEqual({ ok: true, pregunta: true });
    expect(filas.filter((r) => r.tipo === "respuesta")).toHaveLength(0);
    expect(tgSend).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("el flujo normal de Elena no cambia", () => {
  it("responder a otro mensaje del bot (no una pregunta) sigue su camino: aqui, un comando", async () => {
    const out = await post(msg({ text: "/hoy", reply_to_message: { message_id: 3000, from: { id: BOT_ID, is_bot: true }, chat: { id: CHAT, type: "private" }, text: "Confirmar pedido\n2x Brownie" } }));
    expect(out.pregunta).toBeUndefined();
    expect(queryPedidosFecha).toHaveBeenCalled();
    expect(filas.filter((r) => r.tipo === "respuesta")).toHaveLength(0);
  });
  it("un mensaje normal suyo sigue creando pedido (resumen + boton de confirmar, y al confirmar se crea)", async () => {
    filas.length = 0; // sin pregunta abierta (con una abierta, ver «I1» mas abajo)
    intent = { accion: "crear_pedido", cliente: "Ana Ruiz", telefono: null, fecha: "2099-01-05", lineas: [{ nombre: "Brownie", cantidad: 2 }] };
    const out = await post(msg({ text: "apunta 2 brownies para Ana el lunes" }));
    expect(out.pregunta).toBeUndefined();
    expect(fetchMock).toHaveBeenCalled();
    const [, resumen, , kb] = tgSend.mock.calls.at(-1);
    expect(resumen).toContain("2x Brownie");
    expect(kb.flat().map((b) => b.callback_data)).toContain("ok");
    expect(filas.filter((r) => r.tipo === "respuesta")).toHaveLength(0);
    // confirmar con el boton (callback), como en produccion
    const m = /href="(https:\/\/pedidos\.example\.com\/r\/[^"]+)"/.exec(resumen);
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), setHeader: vi.fn() };
    await handler({ method: "POST", headers: { "x-telegram-bot-api-secret-token": "s3cret" }, query: {}, body: { update_id: ++updateId, callback_query: { id: "cb1", from: ELENA, data: "ok", message: { message_id: msgSeq, chat: { id: CHAT, type: "private" }, from: { id: BOT_ID, is_bot: true }, text: resumen.replace(/<[^>]+>/g, ""), entities: [{ type: "text_link", offset: 0, length: 1, url: m[1] }] } } } }, res);
    expect(w.createPedidoPageRaw).toHaveBeenCalledTimes(1);
  });
});

describe("I3 · solo Elena, en el grupo, citando la pregunta, cuenta como respuesta", () => {
  it("Elena cita la pregunta en el grupo: se guarda con su from_id", async () => {
    const out = await post(gmsg({ text: "a las 9", reply_to_message: PREGUNTA }));
    expect(out).toEqual({ ok: true, pregunta: true });
    expect(filas.at(-1)).toMatchObject({ tipo: "respuesta", pregunta_id: "q1", from_id: TG_USERS.ELENA, chat_id: VYNIA_GROUP_ID, texto: "a las 9" });
  });
  it("Javi (que esta en TG_USERS) cita la pregunta en el grupo: ni se guarda, ni crea pedido, ni contesta nada", async () => {
    intent = { accion: "crear_pedido", cliente: "x", lineas: [{ nombre: "Brownie", cantidad: 2 }] };
    const out = await post(gmsg({ text: "yo contesto: 2 brownies para Ana", from: JAVI, reply_to_message: PREGUNTA }));
    expect(out).toEqual({ ok: true, pregunta: true });
    expect(filas.filter((r) => r.tipo === "respuesta")).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(w.createPedidoPageRaw).not.toHaveBeenCalled();
    expect(tgSend).not.toHaveBeenCalled();
    expect(tgCall).not.toHaveBeenCalled();
  });
  it("Elena cita desde su PRIVADO un mensaje con la cabecera: no es el sitio de las preguntas, no se guarda y sigue su camino", async () => {
    const out = await post(msg({ text: "/hoy", reply_to_message: PREGUNTA_PRIVADA }));
    expect(out.pregunta).toBeUndefined();
    expect(filas.filter((r) => r.tipo === "respuesta")).toHaveLength(0);
    expect(queryPedidosFecha).toHaveBeenCalled();
  });
  it("un mensaje del grupo SIN cita mantiene el comportamiento de siempre (aqui, /hoy)", async () => {
    const out = await post(gmsg({ text: "/hoy" }));
    expect(out.pregunta).toBeUndefined();
    expect(out.pregunta_abierta).toBeUndefined();
    expect(queryPedidosFecha).toHaveBeenCalled();
    expect(filas[0].aclaracion_enviada).toBeUndefined();
  });
  it("citar OTRO mensaje del bot en el grupo (no una pregunta) sigue su camino", async () => {
    const out = await post(gmsg({ text: "/hoy", reply_to_message: { message_id: 3000, from: { id: BOT_ID, is_bot: true }, chat: GRUPO, text: "Confirmar pedido\n2x Brownie" } }));
    expect(out.pregunta).toBeUndefined();
    expect(queryPedidosFecha).toHaveBeenCalled();
  });
});

describe("I1 · Elena escribe al bot por privado teniendo una pregunta abierta en el grupo", () => {
  const sinCitar = (extra = {}) => post(msg({ text: "Abrimos a las 9", ...extra }));
  it("el primer mensaje se absorbe: UN aviso por su privado (no en el grupo), NO va a la IA ni crea pedido, ni se guarda como respuesta", async () => {
    const out = await sinCitar();
    expect(out).toEqual({ ok: true, pregunta_abierta: true });
    expect(tgSend).toHaveBeenCalledTimes(1);
    expect(tgSend.mock.calls[0][0]).toBe(CHAT);
    expect(tgSend.mock.calls[0][1]).toMatch(/VynIA/);
    expect(tgSend.mock.calls[0][1]).toMatch(/Responder/);
    expect(tgSend.mock.calls[0][1]).toMatch(/pedido/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(w.createPedidoPageRaw).not.toHaveBeenCalled();
    expect(filas.filter((r) => r.tipo === "respuesta")).toHaveLength(0);
  });
  it("la nota de voz tambien se absorbe", async () => {
    const out = await post(msg({ voice: { file_id: "v", duration: 4 } }));
    expect(out.pregunta_abierta).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("solo UNA vez por pregunta: el siguiente mensaje sigue su camino normal (un pedido se crea)", async () => {
    await sinCitar();
    tgSend.mockClear();
    intent = { accion: "crear_pedido", cliente: "Ana Ruiz", telefono: null, fecha: "2099-01-05", lineas: [{ nombre: "Brownie", cantidad: 2 }] };
    const out = await post(msg({ text: "apunta 2 brownies para Ana el lunes" }));
    expect(out.pregunta_abierta).toBeUndefined();
    expect(fetchMock).toHaveBeenCalled();
    expect(tgSend.mock.calls.at(-1)[1]).toContain("2x Brownie");
  });
  it("sin pregunta abierta (ninguna, contestada, de hace mas de 24 h o ya fallida) NO interviene: un pedido normal va directo", async () => {
    intent = { accion: "crear_pedido", cliente: "Ana Ruiz", telefono: null, fecha: "2099-01-05", lineas: [{ nombre: "Brownie", cantidad: 2 }] };
    const casos = {
      ninguna: () => { filas.length = 0; },
      contestada: () => { filas.push({ tipo: "respuesta", pregunta_id: "q1", chat_id: VYNIA_GROUP_ID, from_id: TG_USERS.ELENA, texto: "ya", telegram_message_id: 1 }); },
      antigua: () => { filas[0].enviada_en = Date.now() - 25 * 3600e3; },
      fallida: () => { filas[0].estado = "fallida"; },
    };
    for (const [nombre, prepara] of Object.entries(casos)) {
      filas.length = 0;
      filas.push({ id: "q1", tipo: "pregunta", estado: "enviada", chat_id: VYNIA_GROUP_ID, telegram_message_id: 4001, agente: "Rosi", texto: "p", creada: Date.now() - 3600e3, enviada_en: Date.now() - 3600e3 });
      prepara(); fetchMock.mockClear(); tgSend.mockClear();
      const out = await post(msg({ text: "apunta 2 brownies para Ana" }));
      expect(out.pregunta_abierta, nombre).toBeUndefined();
      expect(fetchMock, nombre).toHaveBeenCalled();
    }
  });
  it("una pregunta aprobada TARDE (creada hace 30 h, enviada hace 1 h) sigue dentro de la ventana: la ventana cuenta desde el envio", async () => {
    filas[0].creada = Date.now() - 30 * 3600e3; filas[0].enviada_en = Date.now() - 3600e3;
    expect((await sinCitar()).pregunta_abierta).toBe(true);
  });
  it("y una enviada hace mas de 24 h ya no avisa aunque se creara ayer a ultima hora", async () => {
    filas[0].creada = Date.now() - 2 * 3600e3; filas[0].enviada_en = Date.now() - 25 * 3600e3;
    expect((await sinCitar()).pregunta_abierta).toBeUndefined();
  });
  it("Elena escribiendo EN EL GRUPO sin citar no recibe el aviso (el aviso es del privado)", async () => {
    const out = await post(gmsg({ text: "Abrimos a las 9" }));
    expect(out.pregunta_abierta).toBeUndefined();
    expect(filas[0].aclaracion_enviada).toBeUndefined();
  });
  it("fotos, comandos y mensajes de otras personas pasan de largo (no gastan el aviso)", async () => {
    await post(msg({ photo: [{ file_id: "f", file_unique_id: "u", width: 1, height: 1 }] }));
    await post(msg({ text: "/hoy" }));
    const otro = await post(msg({ text: "hola", from: JAVI }));
    expect(otro.pregunta_abierta).toBeUndefined();
    expect(tgSend).not.toHaveBeenCalledWith(CHAT, expect.stringMatching(/VynIA/), expect.anything());
    expect(filas[0].aclaracion_enviada).toBeUndefined();
  });
  it("si la BD de preguntas falla, el flujo normal sigue (nunca se bloquea un pedido por esto)", async () => {
    fallarRpc = true;
    intent = { accion: "crear_pedido", cliente: "Ana Ruiz", telefono: null, fecha: "2099-01-05", lineas: [{ nombre: "Brownie", cantidad: 2 }] };
    const out = await post(msg({ text: "apunta 2 brownies para Ana" }));
    expect(out.pregunta_abierta).toBeUndefined();
    expect(fetchMock).toHaveBeenCalled();
  });
});

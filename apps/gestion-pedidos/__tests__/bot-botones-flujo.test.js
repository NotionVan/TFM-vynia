// ─── FEAT-98: el flujo de botones ENTERO, por el handler real ───
//
// Se ejercita el default export de api/telegram-webhook.js con Telegram,
// Notion, Anthropic y Blob mockeados: una captura de WhatsApp entra, el bot
// pregunta con botones, Elena pulsa, y el pedido se crea con lo que ella
// eligió. Cada callback se construye SOLO con el mensaje que el bot envió o
// editó (texto + enlace oculto), igual que lo devuelve Telegram — el borrador
// no depende de la memoria de la lambda (cold start).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const enviados = [];     // tgSend: { id, chat, texto, replyTo, kb }
const tgCall = vi.fn(async () => ({ ok: true, result: {} }));
let msgSeq = 500;
const tgSend = vi.fn(async (chat, texto, replyTo, kb) => {
  const id = ++msgSeq;
  enviados.push({ id, chat, texto, replyTo, kb });
  return { ok: true, result: { message_id: id } };
});
let vozTranscrita = "";
vi.mock("../api/_telegram.js", async (importOriginal) => ({
  ...(await importOriginal()),
  tgCall: (...a) => tgCall(...a),
  tgSend: (...a) => tgSend(...a),
  tgFileToBuffer: async () => Buffer.from("captura"),
  transcribeVoice: async () => vozTranscrita,
}));
const CATALOG = [
  { id: "p1", nombre: "Bollitos", precio: 1.5 },
  { id: "p2", nombre: "Bollo Adolescente", precio: 1.7 },
  { id: "p3", nombre: "Chapata", precio: 1.7 },
  { id: "p4", nombre: "Hogaza rústica", precio: 5.5 },
  { id: "p5", nombre: "Hogaza Pan de miel y semillas", precio: 6 },
  { id: "p6", nombre: "1 kg Hogaza rústica", precio: 11 },
];
vi.mock("../api/_notion.js", async (importOriginal) => ({
  ...(await importOriginal()),
  loadCatalog: async () => CATALOG,
  logError: () => {},
  delay: async () => {},
  notion: { databases: { query: async () => ({ results: [] }) }, pages: { update: async () => ({}), retrieve: async () => ({ properties: {} }) } },
}));
vi.mock("../api/_auth.js", () => ({ verifyAuth: async () => ({ ok: true }), isValidCronSecret: () => false, verifyCronOrUser: async () => ({ ok: true }) }));
vi.mock("../api/_notify.js", async (importOriginal) => ({ ...(await importOriginal()), notifyTelegram: async () => ({ ok: true }) }));
vi.mock("../api/_sentry.js", () => ({ captureError: async () => {}, flushSentry: async () => true, captureHumanReport: async () => {}, sentryIssueUrl: () => "", resolverIssue: async () => ({ ok: false }), marcarAvisoEnviado: async () => ({ ok: false }) }));
vi.mock("../api/_trazabilidad.js", async (importOriginal) => ({ ...(await importOriginal()), extraerDocumento: async () => ({ ok: true }) }));
vi.mock("../api/_sumup.js", () => ({ cajaSumUp: async () => null, cajaSumUpRango: async () => null }));
// Horario: lunes a viernes abierto, sábado y domingo cerrado (índice 0 = lunes)
const q = {
  queryClienteByTelefono: vi.fn(async () => null),
  resolveClienteExistente: vi.fn(async () => ({ id: "c1", nombre: "Marta Conde", telefono: null, matchedBy: "nombre" })),
  searchClientesByName: vi.fn(async () => []),
  queryHorarioSemana: vi.fn(async () => Array.from({ length: 7 }, (_, i) => ({ dia: i, abierto: i < 5 }))),
};
vi.mock("../api/_queries.js", async (importOriginal) => ({
  ...(await importOriginal()),
  queryClienteByTelefono: (...a) => q.queryClienteByTelefono(...a),
  resolveClienteExistente: (...a) => q.resolveClienteExistente(...a),
  searchClientesByName: (...a) => q.searchClientesByName(...a),
  queryHorarioSemana: (...a) => q.queryHorarioSemana(...a),
}));
const w = {
  findOrCreateCliente: vi.fn(async (nombre) => ({ id: "c1", nombre, created: false })),
  createPedidoPageRaw: vi.fn(async () => ({ id: "ped-1" })),
  createRegistrosBatch: vi.fn(async (_id, lineas) => ({ created: lineas.length, failed: [], repairFailed: 0, regs: [] })),
  verificarRegistrosDiferido: vi.fn(async () => ({ ok: true })),
};
vi.mock("../api/_pedidos-write.js", async (importOriginal) => ({ ...(await importOriginal()), ...w }));
const eventos = [];
vi.mock("../api/_bot-metricas.js", async (importOriginal) => ({
  ...(await importOriginal()),
  anotarEvento: (ev) => { eventos.push(ev); return Promise.resolve({ ok: true }); },
}));

process.env.TELEGRAM_WEBHOOK_SECRET = "s3cret";
const { TG_USERS } = await import("../api/_telegram.js");
const { default: handler } = await import("../api/telegram-webhook.js");

const GRUPO = -1009000000001;
const ELENA = { id: TG_USERS.ELENA, first_name: "Elena" };
const INTRUSO = { id: 4242, first_name: "Visitante" };
let updateId = 9000;
let intentSiguiente = null; // lo que "devuelve Claude" en la próxima clasificación
const fetchMock = vi.fn(async () => ({
  ok: true, status: 200,
  json: async () => ({ content: [{ type: "text", text: JSON.stringify(intentSiguiente) }] }),
}));

const post = async (body) => {
  // Cada update llega 1 s después del anterior, como en la vida real: con el
  // reloj congelado todos los borradores «empatan» y el orden se invierte.
  if (vi.isFakeTimers()) vi.setSystemTime(new Date(Date.now() + 1000));
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), setHeader: vi.fn() };
  await handler({ method: "POST", headers: { "x-telegram-bot-api-secret-token": "s3cret" }, query: {}, body: { update_id: ++updateId, ...body } }, res);
  return res.json.mock.calls[0]?.[0];
};
const captura = (from = ELENA) => ({ message: { message_id: ++msgSeq, chat: { id: GRUPO, type: "supergroup" }, from, photo: [{ file_id: "f", file_unique_id: "u", width: 800, height: 1600 }] } });
const texto = (t, extra = {}, from = ELENA) => ({ message: { message_id: ++msgSeq, chat: { id: GRUPO, type: "supergroup" }, from, text: t, ...extra } });
// Lo que Telegram devuelve en un callback: el mensaje del bot tal cual (texto sin
// HTML + el enlace oculto como entity) — nada más.
function comoMensajeTelegram({ id, texto: html, kb }) {
  const m = /href="(https:\/\/pedidos\.example\.com\/r\/[^"]+)"/.exec(html);
  return {
    message_id: id, chat: { id: GRUPO, type: "supergroup" }, from: { id: 7777, is_bot: true }, text: html.replace(/<[^>]+>/g, ""),
    entities: m ? [{ type: "text_link", offset: 0, length: 1, url: m[1] }] : [],
    ...(kb ? { reply_markup: { inline_keyboard: kb } } : {}),
  };
}
const pulsar = (pantalla, data, from = ELENA) => post({ callback_query: { id: `cb${updateId}`, from, data, message: comoMensajeTelegram(pantalla) } });
// La última pantalla que ve Elena: el último mensaje enviado o editado, en orden.
const pantallas = [];
const ultimaPantalla = () => pantallas.at(-1);
const botonDe = (pantalla, re) => pantalla.kb.flat().find((b) => re.test(b.text));
const codigos = (pantalla) => pantalla.kb.flat().map((b) => b.callback_data);
const tipos = () => eventos.map((e) => e.tipo + (e.motivo ? `:${e.motivo}` : "") + (e.via ? `@${e.via}` : ""));

// Cada test arranca 15 min después del anterior (mismo jueves): la memoria warm
// del chat (TTL 10 min) de un test no se cuela en el siguiente.
let reloj = Date.parse("2026-09-24T07:00:00Z");
// `modoEdicion` imita a la Bot API de verdad: «noModificado» devuelve el 400
// como lo devuelve el tgCall REAL — {ok:false, description} solo si el
// llamante pasó `tolerar` con ese texto; si no, null (y a Sentry).
let modoEdicion = "ok";
const orden = [];
const NO_MOD = "Bad Request: message is not modified: specified new message content and reply markup are exactly the same";
beforeEach(() => {
  enviados.length = 0; eventos.length = 0; pantallas.length = 0; orden.length = 0; modoEdicion = "ok";
  tgCall.mockReset();
  tgCall.mockImplementation(async (metodo, body, opts) => {
    orden.push(`${metodo}:${body?.message_id ?? ""}`);
    if (metodo === "editMessageText") {
      if (modoEdicion === "noModificado") return opts?.tolerar?.some((t) => NO_MOD.includes(t)) ? { ok: false, description: NO_MOD } : null;
      if (modoEdicion === "falla") return null;
      pantallas.push({ id: body.message_id, texto: body.text, kb: body.reply_markup.inline_keyboard });
    }
    return { ok: true, result: {} };
  });
  tgSend.mockClear();
  tgSend.mockImplementation(async (chat, t, replyTo, kb) => {
    const id = ++msgSeq;
    orden.push(`sendMessage:${id}`);
    enviados.push({ id, chat, texto: t, replyTo, kb });
    pantallas.push({ id, texto: t, kb: kb || [] });
    return { ok: true, result: { message_id: id } };
  });
  for (const f of Object.values(w)) f.mockClear();
  q.queryClienteByTelefono.mockReset().mockResolvedValue(null);
  q.searchClientesByName.mockReset().mockResolvedValue([]);
  q.resolveClienteExistente.mockReset().mockResolvedValue({ id: "c1", nombre: "Marta Conde", telefono: null, matchedBy: "nombre" });
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers({ toFake: ["Date"] });
  reloj += 15 * 60000;
  vi.setSystemTime(new Date(reloj)); // jueves 24 en Madrid, de 09:15 en adelante
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("caso -J por botones: captura con un producto reconocido y otro no", () => {
  it("pregunta con candidatos, un toque, y el pedido sale con LOS DOS productos", async () => {
    intentSiguiente = {
      accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26",
      lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }, { nombre: "bollitos", cantidad: 7 }],
    };
    await post(captura());
    const pregunta = ultimaPantalla();
    expect(pregunta.texto).toContain("no reconozco en el catálogo: <i>hogaza de trigo sarraceno</i>");
    expect(pregunta.texto).toContain("7x Bollitos");           // lo reconocido no se pierde
    const hogaza = botonDe(pregunta, /^Hogaza rústica$/);
    expect(hogaza).toBeTruthy();
    expect(codigos(pregunta)).toEqual(expect.arrayContaining(["bpo", "bpx", "no"]));

    await pulsar(pregunta, hogaza.callback_data);
    const tarjeta = ultimaPantalla();
    expect(tarjeta.id).toBe(pregunta.id);                        // se EDITA el mismo mensaje
    expect(tarjeta.texto).toContain("Confirmar pedido");
    expect(tarjeta.texto).toContain("7x Bollitos");
    expect(tarjeta.texto).toContain("1x Hogaza rústica");
    expect(codigos(tarjeta)).toEqual(["ok", "nota", "ed", "no"]);

    await pulsar(tarjeta, "ok");
    expect(w.createRegistrosBatch).toHaveBeenCalledTimes(1);
    expect(w.createRegistrosBatch.mock.calls[0][1]).toEqual([
      { productoNombre: "Bollitos", cantidad: 7 },
      { productoNombre: "Hogaza rústica", cantidad: 1 },
    ]);
    // Medición del desenlace, de principio a fin y del mismo borrador
    expect(tipos()).toEqual(["inicio", "pregunta:producto", "respuesta:producto@boton", "tarjeta", "creado@boton"]);
    expect(new Set(eventos.map((e) => e.d)).size).toBe(1);
    expect(eventos[0]).toMatchObject({ origen: "captura", n_desconocidos: 1, quien: "elena" });
    expect(eventos[1].desconocidos).toEqual(["hogaza de trigo sarraceno"]);
  });

  it("ningún evento de medición lleva el nombre ni el teléfono del cliente, ni aunque el modelo los meta en un «producto»", async () => {
    // El caso malo: el modelo lee la cabecera de la captura como si fuera una línea del pedido.
    q.queryClienteByTelefono.mockResolvedValue({ id: "c9", nombre: "Marta Conde", telefono: "600000001" });
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: "600000001", fecha: "2026-09-26", lineas: [{ nombre: "Marta +34 600 00 00 01", cantidad: 1 }, { nombre: "tarta unicornio", cantidad: 1 }] };
    await post(captura());
    // Los eventos pasan por el allow-list real (construirEvento) antes de escribirse.
    const { construirEvento } = await vi.importActual("../api/_bot-metricas.js");
    const escritos = eventos.map((e) => construirEvento(e)).filter(Boolean);
    expect(escritos.length).toBe(eventos.length);
    expect(JSON.stringify(escritos)).not.toMatch(/Marta|675/);
    expect(escritos.find((e) => e.tipo === "pregunta").desconocidos).toEqual(["tarta unicornio"]);
  });
});

describe("fecha con botones: Hoy · Mañana · días de apertura según Horario", () => {
  it("jueves: Hoy, Mañana, y salta sábado y domingo (cerrados) → lunes, martes, miércoles", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("apunta 2 chapatas para Ana"));
    const pregunta = ultimaPantalla();
    expect(pregunta.texto).toContain("¿Para qué <b>fecha</b>");
    const fechas = pregunta.kb.flat().filter((b) => b.callback_data.startsWith("bf|"));
    expect(fechas.map((b) => b.callback_data)).toEqual(["bf|2026-09-24", "bf|2026-09-25", "bf|2026-09-28", "bf|2026-09-29", "bf|2026-09-30"]);
    expect(fechas[0].text).toBe("Hoy · jue 24");
    expect(fechas[1].text).toBe("Mañana · vie 25");

    await pulsar(pregunta, "bf|2026-09-28");
    const tarjeta = ultimaPantalla();
    expect(tarjeta.texto).toContain("Confirmar pedido");
    expect(tarjeta.texto).toContain("Fecha: 2026-09-28");
    expect(tipos()).toEqual(["inicio", "pregunta:fecha", "respuesta:fecha@boton", "tarjeta"]);
  });

  it("la nota de voz sigue valiendo como respuesta, y los botones de la pregunta se retiran", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("apunta 2 chapatas para Ana"));
    const pregunta = ultimaPantalla();
    vozTranscrita = "para el lunes";
    intentSiguiente = { accion: "consulta_pedidos", fecha: "2026-09-28", dia_semana: "lunes", lineas: [] };
    await post({ message: { message_id: ++msgSeq, chat: { id: GRUPO, type: "supergroup" }, from: ELENA, voice: { file_id: "v", duration: 3 }, reply_to_message: comoMensajeTelegram(pregunta) } });
    const tarjeta = ultimaPantalla();
    expect(tarjeta.texto).toContain("Confirmar pedido");
    expect(tarjeta.texto).toContain("2x Chapata");
    expect(tarjeta.texto).toContain("2026-09-28");
    const retirada = tgCall.mock.calls.find((c) => c[0] === "editMessageReplyMarkup" && c[1].message_id === pregunta.id);
    expect(retirada?.[1].reply_markup.inline_keyboard).toEqual([]);
    expect(tipos()).toContain("respuesta:fecha@voz");
  });
});

describe("teléfono sin cliente: crear con el nombre de la captura o elegir uno parecido", () => {
  it("ofrece «Crear cliente «Mari»» y las fichas parecidas, sin meter teléfonos ajenos en el mensaje", async () => {
    q.searchClientesByName.mockResolvedValue([{ id: "c7", nombre: "Mari Carmen López", telefono: "611000999" }]);
    intentSiguiente = { accion: "crear_pedido", cliente: null, nombre_perfil: "Mari", telefono: "600111222", fecha: "2026-09-25", lineas: [{ nombre: "chapata", cantidad: 3 }] };
    await post(captura());
    const pregunta = ultimaPantalla();
    expect(pregunta.texto).toContain("no encuentro ningún cliente con ese teléfono");
    expect(pregunta.kb.flat().map((b) => b.text)).toEqual(expect.arrayContaining(["➕ Crear cliente «Mari»", "👤 Mari Carmen López", "✍️ Otro (dímelo)"]));
    expect(pregunta.texto).not.toContain("611000999");
    const ref = comoMensajeTelegram(pregunta).entities[0].url.split("/r/")[1];
    expect(Buffer.from(ref, "base64url").toString("utf8")).not.toContain("611000999");

    q.resolveClienteExistente.mockResolvedValue(null); // «Mari» no existe → cliente NUEVO
    await pulsar(pregunta, botonDe(pregunta, /Crear cliente/).callback_data);
    const tarjeta = ultimaPantalla();
    expect(tarjeta.texto).toContain("Cliente: Mari");
    expect(tarjeta.texto).toContain("cliente NUEVO");
  });

  it("sin nombre en la captura: se sigue pidiendo por escrito (no hay nada que ofrecer)", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: "600111222", fecha: "2026-09-25", lineas: [{ nombre: "chapata", cantidad: 3 }] };
    await post(captura());
    const pregunta = ultimaPantalla();
    expect(pregunta.texto).toContain("dime su <b>nombre</b>");
    expect(codigos(pregunta)).toEqual(["no"]);
    expect(q.searchClientesByName).not.toHaveBeenCalled();
  });
});

describe("✏️ Corregir en la tarjeta: −1 / +1 / cambiar producto / quitar / fecha, sin descartar", () => {
  async function tarjetaDeBollitos() {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "bollitos", cantidad: 7 }, { nombre: "chapata", cantidad: 2 }] };
    await post(captura());
    return ultimaPantalla();
  }
  it("+1, quitar una línea, cambiar el producto y crear con lo corregido", async () => {
    const tarjeta = await tarjetaDeBollitos();
    await pulsar(tarjeta, "ed");
    let p = ultimaPantalla();
    expect(p.texto).toContain("Corregir pedido");
    expect(codigos(p)).toEqual(["e-|0", "ep|0", "e+|0", "ex|0", "e-|1", "ep|1", "e+|1", "ex|1", "ef", "eok"]);

    await pulsar(p, "e+|0");
    p = ultimaPantalla();
    expect(p.texto).toContain("8x Bollitos");
    await pulsar(p, "ex|1");
    p = ultimaPantalla();
    expect(p.texto).not.toContain("Chapata");
    await pulsar(p, "ep|0");
    p = ultimaPantalla();
    const bollo = botonDe(p, /Bollo Adolescente/);
    await pulsar(p, bollo.callback_data);
    p = ultimaPantalla();
    expect(p.texto).toContain("8x Bollo Adolescente");
    await pulsar(p, "eok");
    p = ultimaPantalla();
    expect(p.texto).toContain("Confirmar pedido");
    await pulsar(p, "ok");
    expect(w.createRegistrosBatch.mock.calls[0][1]).toEqual([{ productoNombre: "Bollo Adolescente", cantidad: 8 }]);
    expect(tipos().filter((t) => t.startsWith("correccion"))).toEqual(["correccion@boton", "correccion@boton", "correccion@boton"]);
    expect(eventos.filter((e) => e.tipo === "correccion").map((e) => e.cambio)).toEqual(["mas", "quitar", "producto"]);
  });

  it("➖ en 1 avisa en el propio botón y no toca el mensaje", async () => {
    const tarjeta = await tarjetaDeBollitos();
    await pulsar(tarjeta, "ed");
    await pulsar(ultimaPantalla(), "e-|1"); // Chapata 2 → 1
    const p = ultimaPantalla();
    expect(p.texto).toContain("1x Chapata");
    const antes = pantallas.length;
    tgCall.mockClear();
    await pulsar(p, "e-|1");                 // 1 → no baja de 1
    expect(pantallas.length).toBe(antes);
    const answer = tgCall.mock.calls.find((c) => c[0] === "answerCallbackQuery")[1];
    expect(answer.text).toMatch(/Mínimo 1/);
  });

  it("cambiar la fecha desde corregir vuelve a la tarjeta con la fecha nueva", async () => {
    const tarjeta = await tarjetaDeBollitos();
    await pulsar(tarjeta, "ed");
    await pulsar(ultimaPantalla(), "ef");
    const fechas = ultimaPantalla();
    expect(codigos(fechas)).toContain("ed"); // «↩️ Volver»
    await pulsar(fechas, "bf|2026-09-29");
    expect(ultimaPantalla().texto).toContain("Fecha: 2026-09-29");
    expect(eventos.at(-1)).toMatchObject({ tipo: "correccion", cambio: "fecha" });
  });
});

describe("«✍️ Otro (dímelo)»: el texto de Elena se aplica sin IA", () => {
  it("pulsa ✍️, escribe «es la hogaza rústica» y sale la tarjeta — sin llamar a Claude", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 2 }, { nombre: "bollitos", cantidad: 7 }] };
    await post(captura());
    await pulsar(ultimaPantalla(), "bpo");
    const dimelo = ultimaPantalla();
    expect(dimelo.texto).toContain("Dime qué producto es");
    fetchMock.mockClear();
    await post(texto("es la hogaza rústica"));
    expect(fetchMock).not.toHaveBeenCalled();
    const tarjeta = ultimaPantalla();
    expect(tarjeta.texto).toContain("2x Hogaza rústica");   // la cantidad leída se conserva
    expect(tarjeta.texto).toContain("7x Bollitos");
    expect(tipos()).toContain("respuesta:producto@texto");  // esto SÍ cuenta como teclear
  });

  it("contestar por texto SIN pulsar ✍️ también vale: sustituye al producto preguntado y retira los botones", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }, { nombre: "bollitos", cantidad: 7 }] };
    await post(captura());
    const pregunta = ultimaPantalla();
    intentSiguiente = { accion: "crear_pedido", lineas: [{ nombre: "hogaza rústica", cantidad: 1 }] };
    await post(texto("la hogaza rústica", { reply_to_message: comoMensajeTelegram(pregunta) }));
    const tarjeta = ultimaPantalla();
    expect(tarjeta.texto).toContain("7x Bollitos");          // antes la respuesta PISABA la lista
    expect(tarjeta.texto).toContain("1x Hogaza rústica");
    expect(tarjeta.texto).not.toContain("trigo sarraceno");
    expect(tgCall.mock.calls.some((c) => c[0] === "editMessageReplyMarkup" && c[1].message_id === pregunta.id)).toBe(true);
  });
});

describe("guardas que no cambian", () => {
  it("desde el grupo, alguien fuera de TG_USERS no puede pulsar un botón del borrador (FIX-88)", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }] };
    await post(captura());
    const pregunta = ultimaPantalla();
    tgCall.mockClear();
    await pulsar(pregunta, "bp|0", INTRUSO);
    const answer = tgCall.mock.calls.find((c) => c[0] === "answerCallbackQuery")[1];
    expect(answer.text).toMatch(/Solo Javi o Elena/);
    expect(tgCall.mock.calls.some((c) => c[0] === "editMessageText")).toBe(false);
  });

  it("doble ✅ del mismo borrador desde DOS mensajes distintos → un solo pedido", async () => {
    const ref = { cliente: "Ana", telefono: null, fecha: "2026-09-26", hora: null, pagado: false, notas: null, lineas: [{ nombre: "Chapata", cantidad: 2 }], _d: "0123456789" };
    const url = (r) => `https://pedidos.example.com/r/${Buffer.from(JSON.stringify(r)).toString("base64url")}`;
    const m1 = { id: 801, texto: `<a href="${url(ref)}">⁣</a>`, kb: [[{ text: "✅", callback_data: "ok" }]] };
    const m2 = { id: 802, texto: `<a href="${url({ ...ref, lineas: [{ nombre: "Chapata", cantidad: 3 }] })}">⁣</a>`, kb: [[{ text: "✅", callback_data: "ok" }]] };
    await pulsar(m1, "ok");
    await pulsar(m2, "ok");
    expect(w.createPedidoPageRaw).toHaveBeenCalledTimes(1);
  });

  it("un ✅ sobre un borrador PARCIAL no crea nada (le falta la fecha)", async () => {
    const parcialRef = { _p: 1, _d: "0123456780", cliente: "Ana", fecha: null, lineas: [{ nombre: "Chapata", cantidad: 2 }] };
    const m = { id: 803, texto: `<a href="https://pedidos.example.com/r/${Buffer.from(JSON.stringify(parcialRef)).toString("base64url")}">⁣</a>`, kb: null };
    await pulsar(m, "ok");
    expect(w.createPedidoPageRaw).not.toHaveBeenCalled();
  });

  it("❌ Descartar en una pregunta deja el desenlace medido", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapata", cantidad: 2 }] };
    await post(texto("2 chapatas para Ana"));
    await pulsar(ultimaPantalla(), "no");
    expect(tipos().at(-1)).toBe("descartado@boton");
  });
});

// ─── Regresiones de la revisión de calidad-seguridad (24-sep-2026) ───
// Cada caso se reprodujo en rojo ANTES del arreglo (E1, E2, E3, E4, E5, E7, E12).
describe("revisión: lo que salía mal y ya no", () => {
  it("E1 · una SEGUNDA captura con una pregunta pendiente abre su propio pedido; no se mezcla con la primera", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }, { nombre: "bollitos", cantidad: 7 }] };
    await post(captura());
    const preguntaA = ultimaPantalla();
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: "600111222", fecha: "2026-09-25", lineas: [{ nombre: "chapatas", cantidad: 3 }] };
    await post(captura());
    const b = ultimaPantalla();
    expect(b.id).not.toBe(preguntaA.id);
    expect(b.texto).toContain("3x Chapata");
    expect(b.texto).not.toContain("Bollitos");
    expect(b.texto).not.toContain("Marta");
    // A sigue intacta: su pregunta conserva los botones (no se retiraron)
    expect(tgCall.mock.calls.some((c) => c[0] === "editMessageReplyMarkup" && c[1].message_id === preguntaA.id)).toBe(false);
    // y B es un borrador NUEVO en la medición, no una «respuesta» de A
    expect(eventos.filter((e) => e.tipo === "inicio")).toHaveLength(2);
    expect(eventos.some((e) => e.tipo === "respuesta")).toBe(false);
  });

  it("E2 · contestar «2» por texto a la pregunta de cantidad no duplica la línea", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "chapata", cantidad: "una" }] };
    await post(captura());
    const pregunta = ultimaPantalla();
    expect(pregunta.texto).toContain("¿Cuántas <b>Chapata</b>?");
    intentSiguiente = { accion: "crear_pedido", lineas: [{ nombre: "chapata", cantidad: 2 }] };
    await post(texto("2", { reply_to_message: comoMensajeTelegram(pregunta) }));
    const tarjeta = ultimaPantalla();
    expect(tarjeta.texto).toContain("Confirmar pedido");
    expect(tarjeta.texto.match(/Chapata/g)).toHaveLength(1);
    expect(tarjeta.texto).toContain("2x Chapata");
  });

  it("E3 · la charla de alguien fuera de TG_USERS no consume el borrador ni retira los botones de Elena", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Ana"));
    const pregunta = ultimaPantalla();
    intentSiguiente = { accion: "otro" };
    eventos.length = 0;
    await post(texto("jaja", {}, INTRUSO));
    expect(tgCall.mock.calls.some((c) => c[0] === "editMessageReplyMarkup" && c[1].message_id === pregunta.id)).toBe(false);
    expect(eventos).toEqual([]);
    // y la respuesta de Elena sigue encajando con su borrador
    intentSiguiente = { accion: "consulta_pedidos", fecha: "2026-09-28", lineas: [] };
    await post(texto("para el lunes"));
    expect(ultimaPantalla().texto).toContain("Confirmar pedido");
  });

  it("E3b · aunque lo que escriba alguien de fuera PAREZCA una respuesta («para el lunes»), no toca el borrador de Elena", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Ana"));
    const pregunta = ultimaPantalla();
    eventos.length = 0;
    intentSiguiente = { accion: "consulta_pedidos", fecha: "2026-09-28", lineas: [] };
    await post(texto("para el lunes", {}, INTRUSO));
    expect(tgCall.mock.calls.some((c) => c[0] === "editMessageReplyMarkup" && c[1].message_id === pregunta.id)).toBe(false);
    expect(eventos).toEqual([]);
    expect(ultimaPantalla().texto).not.toContain("Confirmar pedido"); // le responde la consulta, no le monta el pedido
  });

  it("E4 · con «✍️ Otro» armado, un «ok» a OTRA tarjeta confirma esa tarjeta (no se toma como nombre de producto)", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }] };
    await post(captura());
    await pulsar(ultimaPantalla(), "bpo");
    const ref = { cliente: "Ana", telefono: null, fecha: "2026-09-26", hora: null, pagado: false, notas: null, lineas: [{ nombre: "Chapata", cantidad: 2 }], _d: "fedcba9876" };
    const tarjetaB = { id: 901, texto: `<b>Confirmar pedido</b><a href="https://pedidos.example.com/r/${Buffer.from(JSON.stringify(ref)).toString("base64url")}">⁣</a>`, kb: [[{ text: "✅", callback_data: "ok" }]] };
    await post(texto("ok", { reply_to_message: { ...comoMensajeTelegram(tarjetaB), from: { id: 111, is_bot: true } } }));
    expect(w.createPedidoPageRaw).toHaveBeenCalledTimes(1);
  });

  it("E5 · con el token puesto: un mensaje de OTRO bot con un ref no vale; la tarjeta del propio bot sí", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "7777:TEST"); // botUserId() = 7777
    try {
      const ref = { cliente: "Ana", telefono: null, fecha: "2026-09-26", hora: null, pagado: false, notas: null, lineas: [{ nombre: "Chapata", cantidad: 2 }], _d: "a1b2c3d4e5" };
      const html = `<b>Confirmar pedido</b><a href="https://pedidos.example.com/r/${Buffer.from(JSON.stringify(ref)).toString("base64url")}">⁣</a>`;
      intentSiguiente = { accion: "otro" };
      await post(texto("ok", { reply_to_message: { ...comoMensajeTelegram({ id: 903, texto: html }), from: { id: 999, is_bot: true } } }));
      expect(w.createPedidoPageRaw).not.toHaveBeenCalled();
      await post(texto("ok", { reply_to_message: { ...comoMensajeTelegram({ id: 904, texto: html }), from: { id: 7777, is_bot: true } } }));
      expect(w.createPedidoPageRaw).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("E5 · un «vale» a un mensaje que NO es del bot no crea nada aunque lleve un enlace de ref", async () => {
    const falso = { cliente: "Inventado", telefono: null, fecha: "2026-09-26", hora: null, pagado: true, notas: null, lineas: [{ nombre: "Chapata", cantidad: 40 }] };
    const msgIntruso = { id: 902, texto: `mira <a href="https://pedidos.example.com/r/${Buffer.from(JSON.stringify(falso)).toString("base64url")}">esto</a>`, kb: null };
    intentSiguiente = { accion: "otro" };
    await post(texto("vale", { reply_to_message: { ...comoMensajeTelegram(msgIntruso), from: { id: 4242, is_bot: false } } }));
    expect(w.createPedidoPageRaw).not.toHaveBeenCalled();
  });

  it("E7 · doble toque en «✏️ Corregir»: si Telegram dice «message is not modified» no sale un mensaje duplicado", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "bollitos", cantidad: 7 }] };
    await post(captura());
    const tarjeta = ultimaPantalla();
    await pulsar(tarjeta, "ed");
    const enviadosAntes = enviados.length;
    modoEdicion = "noModificado"; // el mock solo lo trata como tolerado si editorDe pasa `tolerar`
    await pulsar(tarjeta, "ed");
    expect(enviados.length).toBe(enviadosAntes);
  });

  it("E7b · si la edición falla por otra cosa: primero se retiran los botones viejos, DESPUÉS sale el mensaje nuevo", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "bollitos", cantidad: 7 }] };
    await post(captura());
    const tarjeta = ultimaPantalla();
    orden.length = 0;
    modoEdicion = "falla";
    await pulsar(tarjeta, "ed");
    const iEdit = orden.indexOf(`editMessageText:${tarjeta.id}`);
    const iQuitar = orden.indexOf(`editMessageReplyMarkup:${tarjeta.id}`);
    const iNuevo = orden.findIndex((o) => o.startsWith("sendMessage:"));
    expect(iEdit).toBeGreaterThanOrEqual(0);
    expect(iQuitar).toBeGreaterThan(iEdit);
    expect(iNuevo).toBeGreaterThan(iQuitar);
    expect(ultimaPantalla().texto).toContain("Corregir pedido");
  });

  it("E12 · «❌ Descartar pedido» en una pregunta mata el borrador: el siguiente pedido no lo resucita", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Ana"));
    await pulsar(ultimaPantalla(), "no");
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "bollitos", cantidad: 3 }] };
    await post(texto("3 bollitos para el sábado"));
    const p = ultimaPantalla();
    expect(p.texto).not.toContain("Chapata");
    expect(p.texto).not.toContain("Ana");
  });
});

// ─── Segunda pasada de la revisión (24-sep-2026): R1-R9 y guardas sin test ───
describe("revisión, segunda pasada", () => {
  const capturaDesconocido = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }, { nombre: "bollitos", cantidad: 7 }] };

  it("R1 · ✍️ Otro → ❌ Descartar: el texto siguiente NO resucita el pedido descartado", async () => {
    intentSiguiente = capturaDesconocido;
    await post(captura());
    await pulsar(ultimaPantalla(), "bpo");
    const dimelo = ultimaPantalla();
    expect(codigos(dimelo)).toContain("no");
    await pulsar(dimelo, "no");
    const d = eventos[0].d;
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: null, fecha: null, lineas: [{ nombre: "bollitos", cantidad: 3 }] };
    await post(texto("3 bollitos"));
    const p = ultimaPantalla();
    expect(p.texto).not.toContain("Marta");
    expect(p.texto).not.toContain("Confirmar pedido");
    expect(eventos.filter((e) => e.d === d && e.tipo !== "descartado").map((e) => e.tipo)).not.toContain("creado");
    expect(eventos.filter((e) => e.d === d).at(-1).tipo).toBe("descartado");
  });

  it("R2/F11 · dos pantallazos de la MISMA clienta (mismo teléfono), el segundo sin citar → continúan el mismo pedido", async () => {
    q.queryClienteByTelefono.mockResolvedValue({ id: "c5", nombre: "Rosa Fuertes", telefono: "600111222" });
    q.resolveClienteExistente.mockResolvedValue({ id: "c5", nombre: "Rosa Fuertes", telefono: "600111222", matchedBy: "telefono" });
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: "600111222", fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(captura());
    expect(ultimaPantalla().texto).toContain("¿Para qué <b>fecha</b>");
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: "600111222", fecha: "2026-09-26", lineas: [] };
    await post(captura());
    const t = ultimaPantalla().texto;
    expect(t).toContain("Confirmar pedido");
    expect(t).toContain("Rosa Fuertes");
    expect(t).toContain("2x Chapata");
    expect(eventos.filter((e) => e.tipo === "inicio")).toHaveLength(1);
  });

  it("R2/F9 · corregir el cliente SIN citar y sin productos («perdona, es para Belén, el sábado») sigue el mismo pedido", async () => {
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Ana"));
    intentSiguiente = { accion: "crear_pedido", cliente: "Belén", telefono: null, fecha: "2026-09-26", lineas: [] };
    await post(texto("perdona, es para Belén, el sábado"));
    const t = ultimaPantalla().texto;
    expect(t).toContain("Confirmar pedido");
    expect(t).toContain("Cliente: Belén");
    expect(t).toContain("2x Chapata");
  });

  it("E1 por texto · con un pedido de Ana a medias, «3 bollitos para Rosa» es OTRO pedido (trae productos y otra clienta)", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Ana"));
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: "Rosa", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "bollitos", cantidad: 3 }] };
    await post(texto("3 bollitos para Rosa"));
    const t = ultimaPantalla().texto;
    expect(t).toContain("3x Bollitos");
    expect(t).not.toContain("Chapata");
    expect(eventos.filter((e) => e.tipo === "inicio")).toHaveLength(2);
  });

  it("R3 · con DOS pedidos a medias: la respuesta sin citar va a la ÚLTIMA pregunta (que avisa de la otra); citando, va a la que se cita", async () => {
    intentSiguiente = capturaDesconocido;
    await post(captura());
    const preguntaA = ultimaPantalla();
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: "600111222", fecha: "2026-09-25", lineas: [{ nombre: "chapatas", cantidad: 3 }] };
    await post(captura());
    const preguntaB = ultimaPantalla();
    expect(preguntaB.id).not.toBe(preguntaA.id);
    expect(preguntaB.texto).toMatch(/otro pedido a medias/); // la segunda pregunta avisa de que hay otra arriba
    // citando la pregunta de A, va a A (y B no se toca)
    intentSiguiente = { accion: "crear_pedido", lineas: [{ nombre: "hogaza rústica", cantidad: 1 }] };
    await post(texto("la hogaza rústica", { reply_to_message: comoMensajeTelegram(preguntaA) }));
    expect(ultimaPantalla().texto).toContain("1x Hogaza rústica");
    expect(ultimaPantalla().texto).toContain("7x Bollitos");
    expect(ultimaPantalla().texto).not.toContain("Chapata");
    // sin citar, va a la última pregunta hecha (B)
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "otro", cliente: "Marta", lineas: [] };
    await post(texto("se llama Marta"));
    expect(ultimaPantalla().texto).toContain("Cliente: Marta");
    expect(ultimaPantalla().texto).toContain("3x Chapata");
  });

  it("R3b · un pedido que ya llegó a la tarjeta deja de contar como «a medias»: la respuesta sin citar va al que queda", async () => {
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Ana"));
    await pulsar(ultimaPantalla(), "bf|2026-09-28");           // A completo por botón → tarjeta
    expect(ultimaPantalla().texto).toContain("Confirmar pedido");
    intentSiguiente = { accion: "crear_pedido", cliente: "Rosa", telefono: null, fecha: null, lineas: [{ nombre: "bollitos", cantidad: 3 }] };
    await post(texto("3 bollitos para Rosa"));                  // B pregunta la fecha
    intentSiguiente = { accion: "consulta_pedidos", fecha: "2026-09-28", lineas: [] };
    await post(texto("para el lunes"));                         // sin citar: solo B está a medias
    const t = ultimaPantalla().texto;
    expect(t).not.toMatch(/a medias/);
    expect(t).toContain("Confirmar pedido");
    expect(t).toContain("Cliente: Rosa");
    expect(t).toContain("3x Bollitos");
  });

  it("R4 · con ✍️ armado, una pregunta («¿qué pedidos hay mañana?») sigue su camino y no se toma como producto", async () => {
    intentSiguiente = capturaDesconocido;
    await post(captura());
    await pulsar(ultimaPantalla(), "bpo");
    intentSiguiente = { accion: "consulta_pedidos", fecha: "2026-09-25", lineas: [] };
    await post(texto("¿qué pedidos hay mañana?"));
    const t = ultimaPantalla().texto;
    expect(t).not.toContain("no reconozco");
    expect(t).toContain("2026-09-25");
  });

  it("E4a · con ✍️ armado, un texto que cita OTRO mensaje no se toma como producto", async () => {
    intentSiguiente = capturaDesconocido;
    await post(captura());
    await pulsar(ultimaPantalla(), "bpo");
    const humano = { message_id: 777, chat: { id: GRUPO, type: "supergroup" }, from: { id: 5555, is_bot: false }, text: "¿me guardas dos?" };
    intentSiguiente = { accion: "otro" };
    await post(texto("vale, luego lo miro", { reply_to_message: humano }));
    expect(pantallas.some((p) => p.texto.includes("vale, luego lo miro"))).toBe(false);
  });

  it("E4b · con ✍️ armado, un «ok» sin citar no se toma como producto", async () => {
    intentSiguiente = capturaDesconocido;
    await post(captura());
    await pulsar(ultimaPantalla(), "bpo");
    intentSiguiente = { accion: "otro" };
    await post(texto("ok"));
    expect(pantallas.some((p) => p.texto.includes("no reconozco en el catálogo: <i>ok</i>"))).toBe(false);
  });

  it("E3 · un «genial» de Javi (sin datos) tampoco consume el borrador de Elena", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Ana"));
    const pregunta = ultimaPantalla();
    eventos.length = 0;
    intentSiguiente = { accion: "otro" };
    await post(texto("genial", {}, { id: TG_USERS.JAVI, first_name: "Javi" }));
    expect(tgCall.mock.calls.some((c) => c[0] === "editMessageReplyMarkup" && c[1].message_id === pregunta.id)).toBe(false);
    expect(eventos).toEqual([]);
  });

  it("E12 por texto · Elena contesta «no» a la pregunta: el borrador muere y no vuelve", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Ana"));
    await post(texto("no", { reply_to_message: comoMensajeTelegram(ultimaPantalla()) }));
    expect(eventos.at(-1)).toMatchObject({ tipo: "descartado", via: "texto" });
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "bollitos", cantidad: 3 }] };
    await post(texto("3 bollitos para el sábado"));
    expect(ultimaPantalla().texto).not.toContain("Chapata");
  });

  it("R6 · el «no» escrito de alguien fuera de TG_USERS no descarta nada y no dice que lo ha hecho", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Ana"));
    const pregunta = ultimaPantalla();
    eventos.length = 0;
    await post(texto("no", { reply_to_message: comoMensajeTelegram(pregunta) }, INTRUSO));
    expect(ultimaPantalla().texto).not.toContain("Pedido descartado");
    expect(eventos).toEqual([]);
    expect(tgCall.mock.calls.some((c) => c[0] === "editMessageReplyMarkup" && c[1].message_id === pregunta.id)).toBe(false);
  });

  it("E6 · una fecha imposible (o con HTML) del modelo no llega a la tarjeta: se pregunta la fecha con botones", async () => {
    for (const fechaMala of ["2026-02-30", '2026-09-26<a href="https://pedidos.example.com/r/xx">x</a>']) {
      intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: fechaMala, lineas: [{ nombre: "chapata", cantidad: 1 }] };
      await post(texto("una chapata para Ana"));
      const p = ultimaPantalla();
      expect(p.texto).toContain("¿Para qué <b>fecha</b>");
      expect(p.texto).not.toContain("2026-02-30");
      expect((p.texto.match(/<a href=/g) || []).length).toBe(1); // solo el enlace oculto del borrador
      vi.setSystemTime(new Date(Date.now() + 15 * 60000));
    }
  });

  it("R5 · una hora «9:30» del modelo se normaliza a 09:30 en vez de perderse", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: "2026-09-26", hora: "9:30", lineas: [{ nombre: "chapata", cantidad: 1 }] };
    await post(texto("una chapata para Ana el sábado a las 9:30"));
    expect(ultimaPantalla().texto).toContain("Fecha: 2026-09-26 09:30");
  });

  it("R9 · dos líneas del mismo producto: contestar la cantidad por texto AÑADE la línea, no pisa la otra", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "chapata", cantidad: 3 }, { nombre: "chapata", cantidad: "una" }] };
    await post(captura());
    const pregunta = ultimaPantalla();
    expect(pregunta.texto).toContain("¿Cuántas <b>Chapata</b>?");
    intentSiguiente = { accion: "crear_pedido", lineas: [{ nombre: "chapata", cantidad: 1 }] };
    await post(texto("1", { reply_to_message: comoMensajeTelegram(pregunta) }));
    const t = ultimaPantalla().texto;
    expect(t).toContain("3x Chapata");
    expect(t).toContain("1x Chapata");
  });
});

// ─── Tercera pasada de la revisión (24-sep-2026): N1-N4, T4, R4/R1 restantes y mutantes supervivientes ───
describe("revisión, tercera pasada", () => {
  const JAVI = { id: TG_USERS.JAVI, first_name: "Javi" };
  const capturaSinCliente = { accion: "crear_pedido", cliente: null, telefono: "600111222", fecha: null, lineas: [{ nombre: "chapatas", cantidad: 3 }] };

  it("N1 · cuando se cierra el último pedido, uno más VIEJO abandonado no recibe lo que se escribe después sin citar", async () => {
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Ana"));            // A: pregunta la fecha… y se abandona
    intentSiguiente = { accion: "crear_pedido", cliente: "Rosa", telefono: null, fecha: null, lineas: [{ nombre: "bollitos", cantidad: 2 }] };
    await post(texto("2 bollitos para Rosa"));           // B: otro pedido, pregunta la fecha
    await pulsar(ultimaPantalla(), "bf|2026-09-28");      // B completo por botón
    await pulsar(ultimaPantalla(), "ok");                  // B creado
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: null, fecha: "2026-09-25", lineas: [{ nombre: "bollitos", cantidad: 3 }] };
    await post(texto("3 bollitos para mañana"));
    const t = ultimaPantalla().texto;
    expect(t).not.toContain("Ana");       // A no «resucita» por ser el que quedaba
    expect(t).not.toContain("Chapata");
    expect(t).toContain("3x Bollitos");
  });

  it("contestar «¿de quién es?» con nombre Y productos es la RESPUESTA (decisión documentada): se añaden, sin pisar ni perder el teléfono", async () => {
    intentSiguiente = capturaSinCliente;                 // A: 3 chapatas, tel 600111222, pregunta el cliente
    await post(captura());
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: "Rosa", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "bollitos", cantidad: 2 }] };
    await post(texto("Rosa, y añade 2 bollitos"));
    const t = ultimaPantalla().texto;
    expect(t).toContain("Cliente: Rosa");
    expect(t).toContain("600111222");
    expect(t).toContain("3x Chapata");
    expect(t).toContain("2x Bollitos");
    expect(eventos.filter((e) => e.tipo === "inicio")).toHaveLength(1);
  });

  it("cambiar la clienta se hace CITANDO la pregunta («es para Rosa»); sin citar y con productos, es otro pedido y el primero sigue ahí", async () => {
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Ana"));
    const preguntaAna = ultimaPantalla();
    intentSiguiente = { accion: "otro", cliente: "Rosa", fecha: "2026-09-26", lineas: [] };
    await post(texto("es para Rosa, el viernes", { reply_to_message: comoMensajeTelegram(preguntaAna) }));
    const t = ultimaPantalla().texto;
    expect(t).toContain("Confirmar pedido");
    expect(t).toContain("Cliente: Rosa");
    expect(t).toContain("2x Chapata");
    expect(eventos.filter((e) => e.tipo === "inicio")).toHaveLength(1);
  });

  it("…pero si choca con lo que el pedido ya sabía (otra fecha), es OTRO pedido y el primero sigue esperando", async () => {
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: null, fecha: "2026-09-25", lineas: [{ nombre: "bollitos", cantidad: 3 }] };
    await post(texto("apunta 3 bollitos para mañana"));
    const preguntaX = ultimaPantalla();
    intentSiguiente = { accion: "crear_pedido", cliente: "Rosa", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Rosa el viernes"));
    const t = ultimaPantalla().texto;
    expect(t).toContain("Cliente: Rosa");
    expect(t).toContain("2x Chapata");
    expect(t).not.toContain("Bollitos");
    expect(tgCall.mock.calls.some((c) => c[0] === "editMessageReplyMarkup" && c[1].message_id === preguntaX.id)).toBe(false);
  });

  it("un pedido completado con botones deja de estar pendiente: lo que se escribe después no crea otra tarjeta de él", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Ana"));
    await pulsar(ultimaPantalla(), "bf|2026-09-28");   // tarjeta por botón
    const tarjetas = pantallas.filter((p) => p.texto.includes("Confirmar pedido")).length;
    intentSiguiente = { accion: "consulta_pedidos", fecha: "2026-09-29", lineas: [] };
    await post(texto("para el martes"));
    expect(pantallas.filter((p) => p.texto.includes("Confirmar pedido")).length).toBe(tarjetas);
  });

  it("N3 · con dos pedidos a medias, «✍️ Otro (dímelo)» del cliente se respeta: «Belén» va a ESE pedido", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "bollitos", cantidad: 2 }] };
    await post(texto("2 bollitos para Ana"));                 // A pregunta fecha
    q.searchClientesByName.mockResolvedValue([{ id: "c7", nombre: "Mari Carmen López" }]);
    intentSiguiente = { ...capturaSinCliente, nombre_perfil: "Mari", fecha: "2026-09-26" };
    await post(captura());                                     // B pregunta cliente (con botones)
    await pulsar(ultimaPantalla(), "bco");                    // ✍️ Otro → «Dime el nombre del cliente»
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "otro", cliente: "Belén", lineas: [] };
    await post(texto("Belén"));
    const t = ultimaPantalla().texto;
    expect(t).toContain("Confirmar pedido");
    expect(t).toContain("Cliente: Belén");
    expect(t).toContain("3x Chapata");
    expect(t).not.toContain("Bollitos");
  });

  it("T4 · una captura de OTRO número con un nombre que se solapa no pisa el teléfono del pedido pendiente", async () => {
    q.queryClienteByTelefono.mockResolvedValue({ id: "c1", nombre: "Marta Conde", telefono: "600111222" });
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: "600111222", fecha: null, lineas: [{ nombre: "chapatas", cantidad: 3 }] };
    await post(captura());
    q.queryClienteByTelefono.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta", telefono: "600999000", fecha: "2026-09-26", lineas: [] };
    await post(captura());
    expect(pantallas.some((p) => p.texto.includes("Confirmar pedido") && p.texto.includes("600999000") && p.texto.includes("Chapata"))).toBe(false);
  });

  it("R4 · con ✍️ armado, un pedido nuevo dictado («apunta 2 chapatas para Ana el sábado») no se toma como producto", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }] };
    await post(captura());
    await pulsar(ultimaPantalla(), "bpo");
    fetchMock.mockClear();
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("apunta 2 chapatas para Ana el sábado"));
    expect(fetchMock).toHaveBeenCalled();                        // pasó por la clasificación normal
    expect(pantallas.some((p) => p.texto.includes("apunta 2 chapatas"))).toBe(false);
  });

  it("R4 · el «✍️ Otro» es de un solo uso: una captura nueva lo desarma y el «para el sábado» posterior no se toma como producto", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }] };
    await post(captura());
    await pulsar(ultimaPantalla(), "bpo");
    intentSiguiente = { accion: "crear_pedido", cliente: "Rosa", telefono: null, fecha: null, lineas: [{ nombre: "bollitos", cantidad: 2 }] };
    await post(captura());
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "consulta_pedidos", fecha: "2026-09-26", lineas: [] };
    await post(texto("para el sábado"));
    expect(pantallas.some((p) => p.texto.includes("<i>para el sábado</i>"))).toBe(false);
    expect(ultimaPantalla().texto).toContain("Cliente: Rosa");
  });

  it("R1 · Javi lleva el pedido a la tarjeta con botones: el «✍️ Otro» que Elena dejó armado se desarma", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }, { nombre: "bollitos", cantidad: 7 }] };
    await post(captura());
    const pregunta = ultimaPantalla();
    await pulsar(pregunta, "bpo");                                        // Elena arma «dímelo»
    const dimelo = ultimaPantalla();
    await pulsar(dimelo, "bv", { id: TG_USERS.JAVI, first_name: "Javi" }); // Javi vuelve a los botones
    await pulsar(ultimaPantalla(), "bp|0", { id: TG_USERS.JAVI, first_name: "Javi" }); // y elige → tarjeta
    expect(ultimaPantalla().texto).toContain("Confirmar pedido");
    const tarjetas = pantallas.filter((p) => p.texto.includes("Confirmar pedido")).length;
    intentSiguiente = { accion: "otro" };
    await post(texto("hogaza rústica"));                                  // el texto de Elena ya no toca ese pedido
    expect(pantallas.filter((p) => p.texto.includes("Confirmar pedido")).length).toBe(tarjetas);
  });

  it("R1 · si el pedido llega a la tarjeta por un mensaje de Javi (sin botones), el «✍️ Otro» de Elena se desarma", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }, { nombre: "bollitos", cantidad: 7 }] };
    await post(captura());
    const pregunta = ultimaPantalla();
    await pulsar(pregunta, "bpo");                                   // Elena arma «dímelo»
    intentSiguiente = { accion: "crear_pedido", lineas: [{ nombre: "hogaza rústica", cantidad: 1 }] };
    await post(texto("la hogaza rústica", { reply_to_message: comoMensajeTelegram(pregunta) }, JAVI)); // Javi contesta citando → tarjeta
    expect(ultimaPantalla().texto).toContain("Confirmar pedido");
    const tarjetas = pantallas.filter((p) => p.texto.includes("Confirmar pedido")).length;
    intentSiguiente = { accion: "otro" };
    await post(texto("bollo adolescente"));                           // Elena escribe después
    expect(pantallas.filter((p) => p.texto.includes("Confirmar pedido")).length).toBe(tarjetas);
  });

  it("R1 · cualquier botón que pulse OTRA persona sobre ese pedido desarma el «✍️ Otro» de Elena", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }] };
    await post(captura());
    await pulsar(ultimaPantalla(), "bpo");                            // Elena arma «dímelo»
    await pulsar(ultimaPantalla(), "bv", JAVI);                        // Javi vuelve a los botones
    fetchMock.mockClear();
    intentSiguiente = { accion: "otro" };
    await post(texto("hogaza rústica"));                               // ya no se aplica sin IA sobre el borrador viejo
    expect(fetchMock).toHaveBeenCalled();
    expect(pantallas.some((p) => p.texto.includes("Confirmar pedido"))).toBe(false);
  });

  it("R1 · el «no» ESCRITO también desarma el «✍️ Otro» de ese pedido", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }] };
    await post(captura());
    await pulsar(ultimaPantalla(), "bpo");                               // lo arma Elena…
    await post(texto("no", { reply_to_message: comoMensajeTelegram(ultimaPantalla()) }, JAVI)); // …y lo descarta Javi por escrito
    intentSiguiente = { accion: "otro" };
    const antes = pantallas.length;
    await post(texto("hogaza rústica"));
    expect(pantallas.slice(antes).some((p) => p.texto.includes("Confirmar pedido"))).toBe(false);
  });

  it("R1 · crear el pedido (✅ o «ok» escrito) desarma el «✍️ Otro» que quedara de ese pedido", async () => {
    for (const confirmar of ["boton", "texto"]) {
      intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "bollitos", cantidad: 7 }] };
      await post(captura());
      const tarjeta = ultimaPantalla();
      await pulsar(tarjeta, "ed");
      await pulsar(ultimaPantalla(), "ep|0");
      await pulsar(ultimaPantalla(), "epo");              // «dímelo» armado sobre la línea
      const dimelo = ultimaPantalla();
      // se confirma la tarjeta (su mensaje original) por el camino que toque
      const ref = comoMensajeTelegram(dimelo).entities[0].url.split("/r/")[1];
      const refTarjeta = JSON.parse(Buffer.from(ref, "base64url").toString("utf8"));
      delete refTarjeta._k; delete refTarjeta._ki;
      const tarjetaViva = { id: 950 + (confirmar === "boton" ? 1 : 2), texto: `<b>Confirmar pedido</b><a href="https://pedidos.example.com/r/${Buffer.from(JSON.stringify(refTarjeta)).toString("base64url")}">⁣</a>`, kb: [[{ text: "✅", callback_data: "ok" }]] };
      // confirma JAVI (el «dímelo» es de Elena: su propio mensaje ya lo gastaría)
      if (confirmar === "boton") await pulsar(tarjetaViva, "ok", JAVI);
      else await post(texto("ok", { reply_to_message: comoMensajeTelegram(tarjetaViva) }, JAVI));
      const antes = pantallas.length;
      intentSiguiente = { accion: "otro" };
      await post(texto("bollo adolescente"));
      expect(pantallas.slice(antes).some((p) => p.texto.includes("Corregir pedido"))).toBe(false);
      vi.setSystemTime(new Date(Date.now() + 15 * 60000));
    }
  });

  it("retirar botones al confirmar ESCRIBIENDO «ok»: la tarjeta citada se queda sin ✅", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "bollitos", cantidad: 7 }] };
    await post(captura());
    const tarjeta = ultimaPantalla();
    await post(texto("ok", { reply_to_message: comoMensajeTelegram(tarjeta) }));
    expect(w.createPedidoPageRaw).toHaveBeenCalledTimes(1);
    expect(tgCall.mock.calls.some((c) => c[0] === "editMessageReplyMarkup" && c[1].message_id === tarjeta.id)).toBe(true);
  });

  it("una CAPTURA que continúa el pedido no se toma como respuesta a «¿qué producto es?» (la línea preguntada no desaparece)", async () => {
    q.queryClienteByTelefono.mockResolvedValue({ id: "c1", nombre: "Marta Conde", telefono: "600111222" });
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: "600111222", fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 2 }] };
    await post(captura());
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: "600111222", fecha: null, lineas: [{ nombre: "chapatas", cantidad: 3 }] };
    await post(captura());                                   // 2.ª pantalla, mismo número
    const t = ultimaPantalla().texto;
    expect(t).toContain("hogaza de trigo sarraceno");        // se sigue preguntando
    expect(t).toContain("3x Chapata");
  });

  it("contestar «¿qué producto es?» escribiendo el nombre SIN cifra conserva la cantidad leída (no la que se invente el modelo)", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 3 }, { nombre: "bollitos", cantidad: 7 }] };
    await post(captura());
    const pregunta = ultimaPantalla();
    intentSiguiente = { accion: "crear_pedido", lineas: [{ nombre: "hogaza rústica", cantidad: 1 }] }; // el modelo pone 1
    await post(texto("la hogaza rústica", { reply_to_message: comoMensajeTelegram(pregunta) }));
    const t = ultimaPantalla().texto;
    expect(t).toContain("3x Hogaza rústica");
    expect(t).toContain("7x Bollitos");
  });

  it("contestar «¿qué producto es?» con otra línea del MISMO producto que ya estaba la añade (no la pisa)", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "bollitos", cantidad: 7 }, { nombre: "bolitos de mantequilla", cantidad: 2 }] };
    await post(captura());
    const pregunta = ultimaPantalla();
    expect(pregunta.texto).toContain("no reconozco en el catálogo");
    intentSiguiente = { accion: "crear_pedido", lineas: [{ nombre: "bollitos", cantidad: 2 }] };
    await post(texto("2 bollitos", { reply_to_message: comoMensajeTelegram(pregunta) }));
    const t = ultimaPantalla().texto;
    expect(t).toContain("7x Bollitos");
    expect(t).toContain("2x Bollitos");
  });
});

// ─── Cuarta pasada de la revisión (24-sep-2026) ───
describe("revisión, cuarta pasada", () => {
  const JAVI = { id: TG_USERS.JAVI, first_name: "Javi" };
  const tarjetasCon = (txt) => pantallas.filter((p) => p.texto.includes("Confirmar pedido") && p.texto.includes(txt));

  it("H1 · un pedido NUEVO dictado mientras otro espera respuesta: el viejo deja de recibir lo escrito sin citar", async () => {
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: null, fecha: "2026-09-25", lineas: [{ nombre: "bollitos", cantidad: 3 }] };
    await post(texto("apunta 3 bollitos para mañana"));                 // X pregunta el cliente
    intentSiguiente = { accion: "crear_pedido", cliente: "Rosa", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Rosa el viernes"));               // Y: pedido nuevo, completo → tarjeta
    await pulsar(ultimaPantalla(), "ok");
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza rústica", cantidad: 1 }] };
    await post(texto("apunta una hogaza rústica para el viernes"));     // Z: sin cliente
    intentSiguiente = { accion: "otro", cliente: "Luis", lineas: [] };
    await post(texto("Luis"));
    const t = ultimaPantalla().texto;
    expect(t).toContain("Cliente: Luis");
    expect(t).toContain("1x Hogaza rústica");
    expect(t).not.toContain("Bollitos");                               // X no se ha colado
  });

  it("H2 · un botón del pedido de ARRIBA no le roba la respuesta sin citar al de abajo (la última pregunta)", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: null, lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }] };
    await post(captura());                                              // A (arriba): producto
    const preguntaA = ultimaPantalla();
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: "600111222", fecha: "2026-09-26", lineas: [{ nombre: "chapatas", cantidad: 3 }] };
    await post(captura());                                              // B (abajo): cliente
    await pulsar(preguntaA, "bp|0");                                     // A se edita arriba y pasa a pedir la fecha
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "otro", cliente: "Belén", lineas: [] };
    await post(texto("Belén"));
    const t = ultimaPantalla().texto;
    expect(t).toContain("Cliente: Belén");
    expect(t).toContain("3x Chapata");                                  // fue a B
    expect(t).not.toContain("Hogaza");
  });

  it("H2b · «✍️ Otra fecha» en el pedido de ARRIBA ata la respuesta escrita a ESE pedido", async () => {
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Ana"));                           // A (arriba): fecha
    const preguntaA = ultimaPantalla();
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: "600111222", fecha: "2026-09-26", lineas: [{ nombre: "bollitos", cantidad: 3 }] };
    await post(captura());                                              // B (abajo): cliente
    await pulsar(preguntaA, "bfo");                                      // «✍️ Otra fecha» en A
    intentSiguiente = { accion: "consulta_pedidos", fecha: "2026-09-29", lineas: [] };
    await post(texto("el martes"));
    const t = ultimaPantalla().texto;
    expect(t).toContain("Cliente: Ana");
    expect(t).toContain("2026-09-29");
    expect(t).toContain("2x Chapata");
  });

  it("H3 · contestar «¿cliente?» repitiendo el producto NO parte el pedido (Q2a)", async () => {
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: null, fecha: "2026-09-25", lineas: [{ nombre: "bollitos", cantidad: 3 }] };
    await post(texto("apunta 3 bollitos para mañana"));
    intentSiguiente = { accion: "crear_pedido", cliente: "Rosa", telefono: null, fecha: null, lineas: [{ nombre: "bollitos", cantidad: 3 }] };
    await post(texto("es para Rosa, los tres bollitos"));
    const t = ultimaPantalla().texto;
    expect(t).toContain("Confirmar pedido");
    expect(t).toContain("Cliente: Rosa");
    expect(t).toContain("2026-09-25");
    expect(t.match(/Bollitos/g)).toHaveLength(1);
  });

  it("H3 · tras una captura con teléfono, «Belén, las 3 chapatas» conserva el teléfono (Q2d, FIX-59)", async () => {
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: "600111222", fecha: "2026-09-26", lineas: [{ nombre: "chapatas", cantidad: 3 }] };
    await post(captura());
    intentSiguiente = { accion: "crear_pedido", cliente: "Belén", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 3 }] };
    await post(texto("Belén, las 3 chapatas"));
    const tarjeta = ultimaPantalla();
    expect(tarjeta.texto).toContain("Cliente: Belén");
    expect(tarjeta.texto).toContain("600111222");
    await pulsar(tarjeta, "ok");
    expect(w.findOrCreateCliente).toHaveBeenCalledWith("Belén", "600111222", expect.anything());
  });

  it("H3b · una captura sin productos legibles (solo el teléfono) + «2 chapatas para Belén» es la RESPUESTA, no otro pedido", async () => {
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: "600111222", fecha: "2026-09-26", lineas: [] };
    await post(captura());
    expect(ultimaPantalla().texto).toContain("productos con cantidad");
    intentSiguiente = { accion: "crear_pedido", cliente: "Belén", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("2 chapatas para Belén"));
    const t = ultimaPantalla().texto;
    expect(t).toContain("Cliente: Belén");
    expect(t).toContain("600111222");
    expect(t).toContain("2x Chapata");
  });

  it("decir la clienta más corto («…es para Marta») no cambia «Marta Conde» por una ficha nueva «Marta»", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 3 }] };
    await post(captura());
    const pregunta = ultimaPantalla();
    q.resolveClienteExistente.mockImplementation(async (n) => (n === "Marta Conde" ? { id: "c1", nombre: "Marta Conde", telefono: null, matchedBy: "nombre" } : null));
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta", lineas: [{ nombre: "hogaza rústica", cantidad: 3 }] };
    await post(texto("hogaza rústica, es para Marta", { reply_to_message: comoMensajeTelegram(pregunta) }));
    const t = ultimaPantalla().texto;
    expect(t).toContain("Cliente: Marta Conde");
    expect(t).not.toContain("cliente NUEVO");
  });

  it("H4 · «dos hogazas rústicas» (cantidad en letra) manda sobre la de la captura", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 3 }] };
    await post(captura());
    const pregunta = ultimaPantalla();
    intentSiguiente = { accion: "crear_pedido", lineas: [{ nombre: "hogaza rústica", cantidad: 2 }] };
    await post(texto("dos hogazas rústicas", { reply_to_message: comoMensajeTelegram(pregunta) }));
    expect(ultimaPantalla().texto).toContain("2x Hogaza rústica");
  });
});

// ─── Quinta pasada (cierre) de la revisión (24-sep-2026) ───
describe("revisión, quinta pasada", () => {
  const pedidoAna = async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: null, lineas: [{ nombre: "chapatas", cantidad: 2 }] };
    await post(texto("apunta 2 chapatas para Ana"));
    return ultimaPantalla();
  };

  it("X1 · con Ana pendiente, «3 chapatas para Rosa el sábado» (MISMO producto) es otro pedido: el de Ana NO desaparece", async () => {
    q.resolveClienteExistente.mockResolvedValue(null);
    const A = await pedidoAna();
    intentSiguiente = { accion: "crear_pedido", cliente: "Rosa", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "chapata", cantidad: 3 }] };
    await post(texto("3 chapatas para Rosa el sábado"));
    const t = ultimaPantalla();
    expect(t.texto).toContain("Cliente: Rosa");
    expect(t.texto).toContain("3x Chapata");
    expect(t.id).not.toBe(A.id);
    expect(tgCall.mock.calls.some((c) => c[0] === "editMessageReplyMarkup" && c[1].message_id === A.id)).toBe(false);
    expect(new Set(eventos.filter((e) => e.tipo === "inicio").map((e) => e.d)).size).toBe(2);
  });

  it("X1b · …y después se puede terminar y crear el de Ana citando su pregunta", async () => {
    q.resolveClienteExistente.mockResolvedValue(null);
    const A = await pedidoAna();
    intentSiguiente = { accion: "crear_pedido", cliente: "Rosa", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "chapata", cantidad: 3 }] };
    await post(texto("3 chapatas para Rosa el sábado"));
    await post(texto("ok", { reply_to_message: comoMensajeTelegram(ultimaPantalla()) }));
    intentSiguiente = { accion: "consulta_pedidos", fecha: "2026-09-25", lineas: [] };
    await post(texto("el viernes", { reply_to_message: comoMensajeTelegram(A) }));
    const tA = ultimaPantalla();
    expect(tA.texto).toContain("Cliente: Ana");
    await post(texto("ok", { reply_to_message: comoMensajeTelegram(tA) }));
    expect(w.createPedidoPageRaw).toHaveBeenCalledTimes(2);
  });

  it("X2 · con una captura de Ana (teléfono) pendiente, «2 bollitos para Rosa el viernes» no se queda con el teléfono de Ana", async () => {
    q.resolveClienteExistente.mockResolvedValue(null);
    intentSiguiente = { accion: "crear_pedido", cliente: "Ana", telefono: "600111222", fecha: null, lineas: [{ nombre: "bollitos", cantidad: 3 }] };
    await post(captura());
    intentSiguiente = { accion: "crear_pedido", cliente: "Rosa", telefono: null, fecha: "2026-09-25", lineas: [{ nombre: "bollitos", cantidad: 2 }] };
    await post(texto("2 bollitos para Rosa el viernes"));
    const t = ultimaPantalla().texto;
    expect(t).toContain("Cliente: Rosa");
    expect(t).not.toContain("600111222");
    expect(t).toContain("2x Bollitos");
    expect(t).not.toContain("3x Bollitos");
  });

  it("cambiar SOLO la fecha repitiendo los productos («los 7 bollitos, pero para el viernes») corrige el mismo pedido", async () => {
    intentSiguiente = { accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }, { nombre: "bollitos", cantidad: 7 }] };
    await post(captura());                                   // pregunta el producto; ya tenía fecha 26
    intentSiguiente = { accion: "crear_pedido", cliente: null, telefono: null, fecha: "2026-09-25", lineas: [{ nombre: "bollitos", cantidad: 7 }] };
    await post(texto("los 7 bollitos, pero para el viernes"));
    const t = ultimaPantalla().texto;
    expect(t).toContain("7x Bollitos");
    expect(t).toContain("hogaza de trigo sarraceno");     // sigue siendo el mismo pedido, con su pregunta
    expect(eventos.filter((e) => e.tipo === "inicio")).toHaveLength(1);
  });

  it("X3 · tras «✍️ Otra fecha» en el de Ana, dictar OTRO pedido («apunta 3 bollitos para Rosa el sábado») no se mete en el de Ana", async () => {
    q.resolveClienteExistente.mockResolvedValue(null);
    const A = await pedidoAna();
    await pulsar(A, "bfo");
    intentSiguiente = { accion: "crear_pedido", cliente: "Rosa", telefono: null, fecha: "2026-09-26", lineas: [{ nombre: "bollitos", cantidad: 3 }] };
    await post(texto("apunta 3 bollitos para Rosa el sábado"));
    const t = ultimaPantalla().texto;
    expect(t).toContain("Cliente: Rosa");
    expect(t).toContain("3x Bollitos");
    expect(t).not.toContain("Chapata");
  });
});

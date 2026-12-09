// FEAT-100: el canal de preguntas a Elena — endpoint, tokens, borrador/aprobacion,
// destinatario, ritmo. Se ejercita el handler REAL con una BD en memoria (misma API
// que usa supabase-js, con las RPC replicando la logica del SQL) y un `send` espia:
// nunca sale un mensaje de verdad.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import crypto from "node:crypto";

const logErrors = [];
vi.mock("../api/_notion.js", async (importOriginal) => ({
  ...(await importOriginal()),
  logError: (...a) => { logErrors.push(a); },
}));

const { default: handler } = await import("../api/preguntas-elena.js");
const { TG_USERS, VYNIA_GROUP_ID } = await import("../api/_telegram.js");
const {
  sha256Hex, verificarToken, identificarToken, esSecretoAjeno, validarPregunta, validarAccion, componerMensaje, esMensajeDePregunta,
  LIMITE_HORA, LIMITE_DIA, LIMITE_BORRADORES, TEXTO_MAX, CABECERA,
} = await import("../api/_preguntas_elena.js");

const TOKEN = "tok-agente-Xk29fj3LqPz81";
const TOKEN_OK = "tok-aprobacion-Qw71zM8vB04sd"; // gitleaks:allow
const GRUPO = { id: VYNIA_GROUP_ID, type: "supergroup", title: "VynIA" };
const SQL = readFileSync(resolve(process.cwd(), "supabase/migrations/20261023130000_preguntas_elena.sql"), "utf8");
const shaTexto = (t) => crypto.createHash("sha256").update(t, "utf8").digest("hex");

// BD en memoria con la porcion de la API de supabase-js que usa el codigo.
function fakeDb({ errorRpc = null, errorUpdate = null } = {}) {
  const rows = [];
  let seq = 0;
  const q = () => {
    const filtros = [];
    const b = {
      _modo: "select", _payload: null, _order: null, _limit: null, _devolver: false,
      select() { b._devolver = true; return b; }, insert(p) { b._modo = "insert"; b._payload = p; return b; }, update(p) { b._modo = "update"; b._payload = p; return b; },
      eq(c, v) { filtros.push((r) => r[c] === v); return b; }, in(c, vs) { filtros.push((r) => vs.includes(r[c])); return b; },
      order(c, { ascending }) { b._order = [c, ascending]; return b; }, limit(n) { b._limit = n; return b; },
      maybeSingle() { b._single = true; return b; },
      then(ok, ko) {
        let out;
        const hit = rows.filter((r) => filtros.every((f) => f(r)));
        if (b._modo === "insert") { rows.push({ id: `ins-${++seq}`, creada: new Date().toISOString(), ...b._payload }); out = { data: null, error: null }; }
        else if (b._modo === "update") {
          if (errorUpdate) out = { data: null, error: errorUpdate };
          else { hit.forEach((r) => Object.assign(r, b._payload)); out = { data: hit.map((r) => ({ id: r.id })), error: null }; }
        } else {
          let d = [...hit];
          if (b._order) d.sort((x, y) => (x[b._order[0]] < y[b._order[0]] ? -1 : 1) * (b._order[1] ? 1 : -1));
          if (b._limit) d = d.slice(0, b._limit);
          out = b._single ? { data: d[0] || null, error: null } : { data: d, error: null };
        }
        return Promise.resolve(out).then(ok, ko);
      },
    };
    return b;
  };
  return {
    rows,
    from: () => q(),
    rpc: async (name, a) => {
      if (errorRpc) return { data: null, error: errorRpc };
      if (name === "crear_borrador_pregunta_elena") {
        const vivos = rows.filter((r) => r.tipo === "pregunta" && r.estado === "borrador");
        if (vivos.length >= a.p_max_borradores) return { data: { ok: false, motivo: "borradores" }, error: null };
        const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
        rows.push({ id, tipo: "pregunta", agente: a.p_agente, texto: a.p_texto, estado: "borrador", creada: new Date().toISOString() });
        return { data: { ok: true, id, texto_sha256: shaTexto(a.p_texto) }, error: null };
      }
      if (name === "aprobar_pregunta_elena") {
        const r = rows.find((x) => x.id === a.p_id && x.tipo === "pregunta");
        if (!r) return { data: { ok: false, motivo: "no_existe" }, error: null };
        if (r.estado !== "borrador") return { data: { ok: false, motivo: "no_es_borrador", estado: r.estado }, error: null };
        if (shaTexto(r.texto) !== String(a.p_sha256).toLowerCase()) return { data: { ok: false, motivo: "texto_distinto" }, error: null };
        const vivas = rows.filter((x) => x.tipo === "pregunta" && ["reservada", "enviada"].includes(x.estado));
        if (vivas.length >= a.p_max_hora) return { data: { ok: false, motivo: "hora" }, error: null };
        if (vivas.length >= a.p_max_dia) return { data: { ok: false, motivo: "dia" }, error: null };
        r.estado = "reservada"; r.aprobada = new Date().toISOString();
        return { data: { ok: true, id: r.id, agente: r.agente, texto: r.texto }, error: null };
      }
      throw new Error(`rpc inesperada ${name}`);
    },
  };
}

let sendSeq = 0;
const send = vi.fn(async () => ({ ok: true, result: { message_id: 4000 + ++sendSeq, chat: GRUPO } }));
const memberCount = vi.fn(async () => ({ ok: true, result: 3 })); // Javi, Elena y el bot
const mkRes = () => { const r = { headers: {}, status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), setHeader: (k, v) => { r.headers[k] = v; } }; return r; };
const llamar = async (req, deps) => { const res = mkRes(); await handler({ headers: {}, query: {}, ...req }, res, deps); return { code: res.status.mock.calls[0]?.[0], body: res.json.mock.calls[0]?.[0], res }; };
const post = (body, token = TOKEN, deps) => llamar({ method: "POST", headers: token === null ? {} : { authorization: `Bearer ${token}` }, body }, deps);
const borrador = async (db, texto = "¿Abrís el lunes?", agente = "Rosi") => (await post({ agente, texto }, TOKEN, { db, send, memberCount })).body;
const aprobar = (db, b, token = TOKEN_OK, extra = {}) => post({ accion: "aprobar", id: b.id, texto_sha256: b.texto_sha256, ...extra }, token, { db, send, memberCount });

beforeEach(() => {
  process.env.PREGUNTAS_ELENA_TOKEN_SHA256 = sha256Hex(TOKEN);
  process.env.PREGUNTAS_ELENA_APROBACION_SHA256 = sha256Hex(TOKEN_OK);
  delete process.env.TELEGRAM_CHAT_ID_ELENA;
  send.mockClear(); memberCount.mockClear(); logErrors.length = 0; sendSeq = 0;
});

describe("tokens propios", () => {
  const body = { agente: "Rosi", texto: "¿Subimos el precio?" };
  it("sin cabecera, con otro esquema, con un token cualquiera o vacio → 401 y NO se guarda nada", async () => {
    for (const tok of [null, "otro-token", "", TOKEN + "x", TOKEN.slice(1)]) {
      const db = fakeDb();
      const r = await post(body, tok, { db, send, memberCount });
      expect(r.code, `token=${tok}`).toBe(401);
      expect(r.body.ok).toBe(false);
      expect(db.rows).toHaveLength(0);
    }
    const r = await llamar({ method: "POST", headers: { authorization: `Basic ${TOKEN}` }, body }, { db: fakeDb(), send, memberCount });
    expect(r.code).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });
  it("el CRON_SECRET y un JWT de Supabase NO valen aunque sean correctos", async () => {
    process.env.CRON_SECRET = "cron-secreto-valido";
    expect((await post(body, "cron-secreto-valido", { db: fakeDb(), send, memberCount })).code).toBe(401);
    expect((await post(body, "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc", { db: fakeDb(), send, memberCount })).code).toBe(401);
    delete process.env.CRON_SECRET;
  });
  it("falla CERRADO si el hash de agente falta o esta mal formado (503, nunca abre)", async () => {
    for (const h of [undefined, "", "abc", "z".repeat(64), TOKEN]) {
      if (h === undefined) delete process.env.PREGUNTAS_ELENA_TOKEN_SHA256; else process.env.PREGUNTAS_ELENA_TOKEN_SHA256 = h;
      const r = await post(body, TOKEN, { db: fakeDb(), send, memberCount });
      expect(r.code, `hash=${h}`).toBe(503);
    }
    expect(send).not.toHaveBeenCalled();
  });
  it("hash de aprobacion mal formado o IGUAL al del agente → 503 (el agente se aprobaria solo)", async () => {
    for (const h of ["abc", sha256Hex(TOKEN)]) {
      process.env.PREGUNTAS_ELENA_APROBACION_SHA256 = h;
      expect((await post(body, TOKEN, { db: fakeDb(), send, memberCount })).code, h).toBe(503);
    }
  });
  it("la comparacion es de hashes en tiempo constante (timingSafeEqual, sin === sobre el token)", () => {
    const src = readFileSync(resolve(process.cwd(), "api/_preguntas_elena.js"), "utf8");
    expect(src).toMatch(/timingSafeEqual\(recibido/);
    expect(verificarToken(`Bearer ${TOKEN}`, sha256Hex(TOKEN)).ok).toBe(true);
    expect(verificarToken(`bearer ${TOKEN}`, sha256Hex(TOKEN).toUpperCase()).ok).toBe(true);
  });
  it("el GET tambien exige el token", async () => {
    const r = await llamar({ method: "GET", headers: {} }, { db: fakeDb() });
    expect(r.code).toBe(401);
  });
  it("otros metodos → 405 JSON", async () => {
    const r = await llamar({ method: "DELETE", headers: { authorization: `Bearer ${TOKEN}` } }, { db: fakeDb() });
    expect(r.code).toBe(405);
    expect(r.res.headers.Allow).toBe("GET, POST");
  });
  it("un token cuyo valor ES otro secreto de la app se rechaza, aunque su hash este configurado", async () => {
    for (const k of ["CRON_SECRET", "RESUELTO_SECRET", "SUPABASE_SECRET_KEY", "TELEGRAM_BOT_TOKEN", "TRAZABILIDAD_API_KEY"]) {
      const reutilizado = `valor-de-${k}-1234567890`;
      process.env[k] = reutilizado;
      process.env.PREGUNTAS_ELENA_TOKEN_SHA256 = sha256Hex(reutilizado); // alguien configuro el hash de OTRO secreto
      const r = await post(body, reutilizado, { db: fakeDb(), send, memberCount });
      expect(r.code, k).toBe(401);
      expect(esSecretoAjeno(reutilizado)).toBe(true);
      delete process.env[k];
    }
    expect(esSecretoAjeno(TOKEN)).toBe(false);
    expect(identificarToken(`Bearer ${TOKEN}`, { agenteHash: sha256Hex(TOKEN) }).rol).toBe("agente");
  });
});

describe("I2 · nada sale sin aprobacion", () => {
  it("el POST del agente solo crea un BORRADOR: no se llama a Telegram y se devuelve el hash del texto", async () => {
    const db = fakeDb();
    const r = await post({ agente: "Don Aurelio", texto: "¿Cierra el lunes?" }, TOKEN, { db, send, memberCount });
    expect(r.code).toBe(201);
    expect(r.body).toMatchObject({ ok: true, estado: "borrador", texto_sha256: shaTexto("¿Cierra el lunes?") });
    expect(send).not.toHaveBeenCalled();
    expect(db.rows[0]).toMatchObject({ tipo: "pregunta", estado: "borrador", agente: "Don Aurelio" });
    expect(db.rows[0].telegram_message_id).toBeUndefined();
  });
  it("el token del AGENTE no puede aprobar (403) y no sale nada", async () => {
    const db = fakeDb();
    const b = await borrador(db);
    const r = await aprobar(db, b, TOKEN);
    expect(r.code).toBe(403);
    expect(send).not.toHaveBeenCalled();
    expect(db.rows[0].estado).toBe("borrador");
  });
  it("sin hash de aprobacion en env nadie puede aprobar: el token del agente sigue sin valer", async () => {
    const db = fakeDb();
    const b = await borrador(db);
    delete process.env.PREGUNTAS_ELENA_APROBACION_SHA256;
    expect((await aprobar(db, b, TOKEN)).code).toBe(403);
    expect((await aprobar(db, b, TOKEN_OK)).code).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });
  it("con el token de aprobacion y el hash del texto visto: se envia a Elena y se registra el message_id", async () => {
    const db = fakeDb();
    const b = await borrador(db, "¿Abrís el lunes festivo?", "Don Aurelio");
    const r = await aprobar(db, b);
    expect(r.code).toBe(201);
    expect(r.body).toMatchObject({ ok: true, estado: "enviada", telegram_message_id: 4001 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(db.rows[0]).toMatchObject({ estado: "enviada", chat_id: VYNIA_GROUP_ID, telegram_message_id: 4001 });
    expect(db.rows[0].enviada_en).toBeTruthy();
  });
  it("si el texto cambio desde que Javi lo vio (hash distinto) → 409 y no se envia", async () => {
    const db = fakeDb();
    const b = await borrador(db);
    const r = await aprobar(db, b, TOKEN_OK, { texto_sha256: shaTexto("otro texto distinto") });
    expect(r.code).toBe(409);
    expect(send).not.toHaveBeenCalled();
    expect(db.rows[0].estado).toBe("borrador");
  });
  it("un borrador no se aprueba dos veces, ni uno inexistente, ni descartado", async () => {
    const db = fakeDb();
    const b = await borrador(db);
    expect((await aprobar(db, b)).code).toBe(201);
    expect((await aprobar(db, b)).code).toBe(409);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await aprobar(db, { id: "11111111-1111-4111-8111-111111111111", texto_sha256: "a".repeat(64) })).code).toBe(404);
    const c = await borrador(db, "otra");
    expect((await post({ accion: "descartar", id: c.id }, TOKEN, { db, send, memberCount })).code).toBe(200);
    expect((await aprobar(db, c)).code).toBe(409);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("acciones mal formadas → 400: sin hash, id raro, accion desconocida, campo extra (chat_id)", async () => {
    const db = fakeDb();
    const b = await borrador(db);
    for (const cuerpo of [
      { accion: "aprobar", id: b.id }, { accion: "aprobar", id: "no-uuid", texto_sha256: b.texto_sha256 },
      { accion: "enviar", id: b.id, texto_sha256: b.texto_sha256 }, { accion: "aprobar", id: b.id, texto_sha256: b.texto_sha256, chat_id: 1 },
    ]) expect((await post(cuerpo, TOKEN_OK, { db, send, memberCount })).code, JSON.stringify(cuerpo)).toBe(400);
    expect(send).not.toHaveBeenCalled();
    expect(validarAccion({ accion: "descartar", id: b.id }).ok).toBe(true);
  });
  it(`tope de ${LIMITE_BORRADORES} borradores sin aprobar → 429 (un agente descontrolado no llena la cola)`, async () => {
    const db = fakeDb();
    for (let i = 0; i < LIMITE_BORRADORES; i++) expect((await post({ agente: "Rosi", texto: `p${i}` }, TOKEN, { db, send, memberCount })).code).toBe(201);
    expect((await post({ agente: "Rosi", texto: "una mas" }, TOKEN, { db, send, memberCount })).code).toBe(429);
    expect(send).not.toHaveBeenCalled();
  });
  it("los borradores se listan (con su hash) para que Javi vea el texto exacto antes de aprobar", async () => {
    const db = fakeDb();
    const b = await borrador(db, "¿Subimos la hogaza?");
    const r = await llamar({ method: "GET", query: { estado: "borrador" }, headers: { authorization: `Bearer ${TOKEN_OK}` } }, { db });
    expect(r.code).toBe(200);
    expect(r.body.borradores).toEqual([expect.objectContaining({ id: b.id, texto: "¿Subimos la hogaza?", texto_sha256: b.texto_sha256 })]);
  });
});

describe("I3 · destinatario cerrado: el grupo VynIA", () => {
  it("el mensaje va SIEMPRE al grupo VynIA (VYNIA_GROUP_ID), sin variable de entorno", async () => {
    expect(VYNIA_GROUP_ID).toBe(-1009000000001);
    const db = fakeDb();
    await aprobar(db, await borrador(db));
    expect(send.mock.calls[0][0]).toBe(VYNIA_GROUP_ID);
    expect(memberCount.mock.calls[0][0]).toBe(VYNIA_GROUP_ID);
    process.env.TELEGRAM_CHAT_ID_ELENA = "900000022"; // aunque alguien la ponga, no existe: se ignora
    const db2 = fakeDb();
    await aprobar(db2, await borrador(db2));
    expect(send.mock.calls[1][0]).toBe(VYNIA_GROUP_ID);
    delete process.env.TELEGRAM_CHAT_ID_ELENA;
    const src = readFileSync(resolve(process.cwd(), "api/_preguntas_elena.js"), "utf8") + readFileSync(resolve(process.cwd(), "api/preguntas-elena.js"), "utf8");
    expect(src).not.toMatch(/process\.env\.TELEGRAM_CHAT_ID_ELENA/);
  });
  it("el grupo debe tener EXACTAMENTE 3 miembros: con otro numero (o sin poder comprobarlo) NO se envia, la fila queda fallida y va a Sentry sin el texto", async () => {
    for (const respuesta of [{ ok: true, result: 4 }, { ok: true, result: 2 }, { ok: false }, null]) {
      const db = fakeDb();
      const b = await borrador(db, "texto privado de la pregunta");
      send.mockClear();
      const r = await post({ accion: "aprobar", id: b.id, texto_sha256: b.texto_sha256 }, TOKEN_OK, { db, send, memberCount: async () => respuesta });
      expect(r.code, JSON.stringify(respuesta)).toBe(409);
      expect(send).not.toHaveBeenCalled();
      expect(db.rows[0].estado).toBe("fallida");
      expect(db.rows[0].telegram_message_id).toBeUndefined();
    }
    expect(logErrors.some((l) => l[0] === "preguntas.grupo_no_valido")).toBe(true);
    expect(JSON.stringify(logErrors)).not.toContain("texto privado de la pregunta");
  });
  it("si getChatMemberCount lanza, tampoco se envia", async () => {
    const db = fakeDb();
    const b = await borrador(db);
    const r = await post({ accion: "aprobar", id: b.id, texto_sha256: b.texto_sha256 }, TOKEN_OK, { db, send, memberCount: async () => { throw new Error("red"); } });
    expect(r.code).toBe(409);
    expect(send).not.toHaveBeenCalled();
  });
  it("si el envio vuelve con un chat PRIVADO, otro id o un tipo que no es grupo → fallida, 502, sin registrar message_id", async () => {
    const casos = [
      { id: TG_USERS.ELENA, type: "private" },
      { id: -1001, type: "supergroup" },
      { id: VYNIA_GROUP_ID, type: "private" },
      { id: VYNIA_GROUP_ID, type: "channel" },
      undefined,
    ];
    for (const chat of casos) {
      const db = fakeDb();
      const b = await borrador(db, "no debe quedar en logs");
      const raro = vi.fn(async () => ({ ok: true, result: { message_id: 9001, chat } }));
      const r = await post({ accion: "aprobar", id: b.id, texto_sha256: b.texto_sha256 }, TOKEN_OK, { db, send: raro, memberCount });
      expect(r.code, JSON.stringify(chat)).toBe(502);
      expect(db.rows[0].estado).toBe("fallida");
      expect(db.rows[0].telegram_message_id).toBeUndefined();
      expect(db.rows[0].chat_id).toBeUndefined();
    }
    expect(logErrors.some((l) => l[0] === "preguntas.destino_inesperado")).toBe(true);
    expect(JSON.stringify(logErrors)).not.toContain("no debe quedar en logs");
  });
  it("migrate_to_chat_id → fallida, UN solo intento (no se reintenta con el id nuevo) y aviso sin el texto", async () => {
    const db = fakeDb();
    const b = await borrador(db, "texto que no debe salir en el aviso");
    const migrado = vi.fn(async () => ({ ok: false, status: 400, description: "Bad Request: group chat was upgraded to a supergroup chat", parameters: { migrate_to_chat_id: -1009999999999 } }));
    const r = await post({ accion: "aprobar", id: b.id, texto_sha256: b.texto_sha256 }, TOKEN_OK, { db, send: migrado, memberCount });
    expect(r.code).toBe(502);
    expect(migrado).toHaveBeenCalledTimes(1);
    expect(db.rows[0].estado).toBe("fallida");
    expect(r.body.error).toMatch(/migrado|cambiado de id/);
    expect(logErrors.some((l) => l[0] === "preguntas.grupo_migrado")).toBe(true);
    expect(JSON.stringify([logErrors, r.body])).not.toContain("texto que no debe salir");
    expect(JSON.stringify(r.body)).not.toContain("1009999999999");
  });
  it("si ni siquiera se puede marcar la fila como fallida, va a Sentry (no se queda callada)", async () => {
    const db = fakeDb({ errorUpdate: { message: "update caido" } });
    const b = await borrador(db);
    const malo = vi.fn(async () => null);
    const r = await post({ accion: "aprobar", id: b.id, texto_sha256: b.texto_sha256 }, TOKEN_OK, { db, send: malo, memberCount });
    expect(r.code).toBe(502);
    expect(logErrors.some((l) => l[0] === "preguntas.fallida_no_marcada")).toBe(true);
  });
  it("un campo de destinatario en el body es un 400 y no se guarda nada", async () => {
    for (const campo of ["chat_id", "chatId", "to", "destinatario", "chat", "from_id"]) {
      const db = fakeDb();
      const r = await post({ agente: "Rosi", texto: "hola", [campo]: 12345 }, TOKEN, { db, send, memberCount });
      expect(r.code, campo).toBe(400);
      expect(db.rows).toHaveLength(0);
    }
    expect(send).not.toHaveBeenCalled();
  });
  it("el SQL guarda from_id en las respuestas y exige que exista", () => {
    expect(SQL).toMatch(/from_id\s+bigint/);
    expect(SQL).toMatch(/tipo = 'respuesta' and pregunta_id is not null and agente is null\s+and estado is null and from_id is not null/);
  });
});

describe("validacion y mensaje saliente", () => {
  it("texto vacio, demasiado largo, agente invalido o body que no es objeto → 400", async () => {
    const malos = [
      { agente: "Rosi", texto: "   " }, { agente: "Rosi", texto: "x".repeat(TEXTO_MAX + 1) },
      { agente: "", texto: "hola" }, { agente: "a".repeat(41), texto: "hola" }, { agente: "<b>", texto: "hola" }, { texto: "hola" }, { agente: "Rosi" },
      { agente: 5, texto: "hola" }, [], "texto",
    ];
    for (const b of malos) {
      const r = await post(b, TOKEN, { db: fakeDb(), send, memberCount });
      expect(r.code, JSON.stringify(b)).toBe(400);
    }
    expect((await post({ agente: "Rosi", texto: "x".repeat(TEXTO_MAX) }, TOKEN, { db: fakeDb(), send, memberCount })).code).toBe(201);
    expect(validarPregunta({ agente: "Don Aurelio", texto: "hola" }).ok).toBe(true);
  });
  it("el texto no puede llevar telefonos (6+ digitos seguidos) ni correos: 400 y no se guarda (la pregunta sale a un grupo)", async () => {
    const malos = ["Llama al 600000002", "su DNI 12345678Z", "mi tlf es 123456", "escribe a ana@ejemplo.com", "ana.ruiz@example.com dice", "ref 0034600000002"];
    for (const texto of malos) {
      const db = fakeDb();
      const r = await post({ agente: "Rosi", texto }, TOKEN, { db, send, memberCount });
      expect(r.code, texto).toBe(400);
      expect(r.body.ok).toBe(false);
      expect(db.rows).toHaveLength(0);
    }
    // 5 digitos o un "@" suelto no son telefono ni correo
    for (const texto of ["Pedido 12345 de la semana", "Nos vemos a las 10:30 @ obrador", "precio 5,50 € x 12"]) {
      expect((await post({ agente: "Rosi", texto }, TOKEN, { db: fakeDb(), send, memberCount })).code, texto).toBe(201);
    }
    expect(validarPregunta({ agente: "Rosi", texto: "1234567" }).ok).toBe(false);
  });
  it("body como string JSON se acepta; JSON roto → 400", async () => {
    expect((await post(JSON.stringify({ agente: "Rosi", texto: "hola" }), TOKEN, { db: fakeDb(), send, memberCount })).code).toBe(201);
    expect((await post("{no json", TOKEN, { db: fakeDb(), send, memberCount })).code).toBe(400);
  });
  it("el texto saliente lleva la linea de la oficina de Javi, escapa HTML y se reconoce como pregunta", async () => {
    const db = fakeDb();
    await aprobar(db, await borrador(db, "¿<b>Pan</b> & mas?"));
    const html = send.mock.calls[0][1];
    expect(html.startsWith(CABECERA)).toBe(true);
    expect(html).toContain("&lt;b&gt;Pan&lt;/b&gt; &amp; mas?");
    expect(html).not.toContain("<b>Pan");
    expect(esMensajeDePregunta({ text: html.replace(/<[^>]+>/g, "") })).toBe(true);
    expect(esMensajeDePregunta({ text: "Confirmar pedido" })).toBe(false);
    expect(componerMensaje("x")).toContain("Esto no es un pedido");
  });
});

describe("ritmo y registro", () => {
  it(`a la ${LIMITE_HORA + 1}ª aprobacion de la hora → 429 con Retry-After y sin enviar`, async () => {
    const db = fakeDb();
    const bs = [];
    for (let i = 0; i < LIMITE_HORA + 1; i++) bs.push(await borrador(db, `p${i}`));
    for (let i = 0; i < LIMITE_HORA; i++) expect((await aprobar(db, bs[i])).code).toBe(201);
    send.mockClear();
    const r = await aprobar(db, bs[LIMITE_HORA]);
    expect(r.code).toBe(429);
    expect(r.res.headers["Retry-After"]).toBe("3600");
    expect(send).not.toHaveBeenCalled();
  });
  it("el limite es el del SQL: se pide a la RPC con 5/hora y 20/dia", async () => {
    expect([LIMITE_HORA, LIMITE_DIA]).toEqual([5, 20]);
    const rpc = vi.fn(async () => ({ data: { ok: false, motivo: "dia" }, error: null }));
    const id = "11111111-1111-4111-8111-111111111111";
    const r = await post({ accion: "aprobar", id, texto_sha256: "a".repeat(64) }, TOKEN_OK, { db: { rpc, from: () => ({}) }, send });
    expect(rpc).toHaveBeenCalledWith("aprobar_pregunta_elena", { p_id: id, p_sha256: "a".repeat(64), p_max_hora: 5, p_max_dia: 20 });
    expect(r.code).toBe(429);
    expect(r.res.headers["Retry-After"]).toBe("86400");
  });
  it("el SQL serializa con lock, cuenta solo reservadas/enviadas, compara el hash y esta cerrado a anon/authenticated", () => {
    expect(SQL).toMatch(/pg_advisory_xact_lock/);
    expect(SQL).toMatch(/estado in \('reservada', 'enviada'\)/);
    expect(SQL).toMatch(/enable row level security/);
    expect(SQL).not.toMatch(/create policy/i);
    expect(SQL).toMatch(/revoke all on public\.preguntas_elena from anon, authenticated/);
    expect(SQL).toMatch(/p_sha256/);
    for (const fn of ["crear_borrador_pregunta_elena\\(text, text, int\\)", "aprobar_pregunta_elena\\(uuid, text, int, int\\)", "reclamar_aclaracion_elena\\(bigint\\)"]) {
      expect(SQL).toMatch(new RegExp(`revoke all on function public\\.${fn} from public, anon, authenticated`));
      expect(SQL).toMatch(new RegExp(`grant execute on function public\\.${fn} to service_role`));
    }
    expect((SQL.match(/security definer\nset search_path = ''/g) || []).length).toBe(3);
  });
  it("I-a · la ventana de 24 h del aviso cuenta desde el ENVIO (enviada_en), no desde la creacion", () => {
    expect(SQL).toMatch(/enviada_en\s+timestamptz/);
    const rpc = SQL.slice(SQL.indexOf("function public.reclamar_aclaracion_elena"), SQL.indexOf("revoke all on function public.crear_borrador"));
    expect(rpc).toMatch(/p\.enviada_en > now\(\) - interval '24 hours'/);
    expect(rpc).not.toMatch(/p\.creada/);
    expect(rpc).toMatch(/order by p\.enviada_en desc/);
  });
  it("la migracion se puede repetir (if not exists), trae su rollback comentado y caduca las reservadas", () => {
    expect(SQL).toMatch(/create table if not exists public\.preguntas_elena/);
    expect(SQL).toMatch(/create unique index if not exists preguntas_elena_msg_uidx/);
    expect(SQL).not.toMatch(/^create (unique )?index (?!if not exists)/m);
    expect(SQL).not.toMatch(/^create table (?!if not exists)/m);
    const rollback = SQL.slice(SQL.indexOf("-- ROLLBACK"));
    expect(rollback).toMatch(/-- drop table if exists public\.preguntas_elena;/);
    expect(rollback.split("\n").filter((l) => l.trim() && !l.startsWith("--"))).toEqual([]);
    expect((SQL.match(/estado = 'reservada' and aprobada < now\(\) - interval '10 minutes'/g) || []).length).toBe(2);
  });
  it("retencion: la purga a 90 dias esta en el SQL (respuestas antes que preguntas, por la FK)", () => {
    const purga = SQL.slice(SQL.indexOf("Purga a 90 dias"), SQL.indexOf("select count(*) into v_vivos"));
    expect(purga).toMatch(/interval '90 days'/);
    expect(purga.indexOf("tipo = 'respuesta'")).toBeLessThan(purga.indexOf("tipo = 'pregunta' and creada"));
  });
  it("si Telegram falla → 502, la reserva se marca fallida (no gasta cupo) y va a Sentry sin el texto", async () => {
    const db = fakeDb();
    const b = await borrador(db, "secreto de la pregunta");
    const malo = vi.fn(async () => null);
    const r = await post({ accion: "aprobar", id: b.id, texto_sha256: b.texto_sha256 }, TOKEN_OK, { db, send: malo, memberCount });
    expect(r.code).toBe(502);
    expect(db.rows[0].estado).toBe("fallida");
    expect(logErrors.some((l) => l[0] === "preguntas.send_failed")).toBe(true);
    expect(JSON.stringify(logErrors)).not.toContain("secreto de la pregunta");
    for (let i = 0; i < LIMITE_HORA; i++) expect((await aprobar(db, await borrador(db, `ok${i}`))).code).toBe(201);
  });
  it("si el envio sale pero no se puede guardar el message_id, no se miente con un error: 201 con aviso", async () => {
    const db = fakeDb();
    const b = await borrador(db);
    const rpcOk = db.rpc;
    const fallando = { ...db, from: () => ({ update: () => ({ eq: async () => ({ error: { message: "boom" } }) }) }), rpc: rpcOk };
    const r = await post({ accion: "aprobar", id: b.id, texto_sha256: b.texto_sha256 }, TOKEN_OK, { db: fallando, send, memberCount });
    expect(r.code).toBe(201);
    expect(r.body.aviso).toMatch(/sin registrar/);
  });
  it("RPC caida → 502 sin enviar; ni los tokens ni sus hashes aparecen en logs ni respuestas", async () => {
    const r = await post({ agente: "Rosi", texto: "hola" }, TOKEN, { db: fakeDb({ errorRpc: { message: "db caida" } }), send });
    expect(r.code).toBe(502);
    const id = "11111111-1111-4111-8111-111111111111";
    const r2 = await post({ accion: "aprobar", id, texto_sha256: "a".repeat(64) }, TOKEN_OK, { db: fakeDb({ errorRpc: { message: "db caida" } }), send });
    expect(r2.code).toBe(502);
    expect(send).not.toHaveBeenCalled();
    const todo = JSON.stringify([logErrors, r.body, r2.body]);
    for (const x of [TOKEN, TOKEN_OK, sha256Hex(TOKEN), sha256Hex(TOKEN_OK)]) expect(todo).not.toContain(x);
  });
});

describe("lectura (GET)", () => {
  it("devuelve las preguntas ENVIADAS con sus respuestas, sin ids de chat; los borradores no salen en la lista normal", async () => {
    const db = fakeDb();
    const a = await borrador(db, "¿A que hora abris?");
    await aprobar(db, a);
    await borrador(db, "otra sin aprobar");
    db.rows.push({ id: "r1", tipo: "respuesta", pregunta_id: a.id, texto: "A las 9", creada: new Date().toISOString() });
    const r = await llamar({ method: "GET", headers: { authorization: `Bearer ${TOKEN}` } }, { db });
    expect(r.code).toBe(200);
    expect(r.body.preguntas).toHaveLength(1);
    expect(r.body.preguntas[0].respuestas.map((x) => x.texto)).toEqual(["A las 9"]);
    expect(JSON.stringify(r.body)).not.toContain(String(VYNIA_GROUP_ID));
    expect(JSON.stringify(r.body)).not.toContain(String(TG_USERS.ELENA));
    expect(r.body.preguntas[0].enviada).toBeTruthy();
    const una = await llamar({ method: "GET", query: { id: a.id }, headers: { authorization: `Bearer ${TOKEN}` } }, { db });
    expect(una.body.preguntas).toHaveLength(1);
    expect((await llamar({ method: "GET", query: { id: "no-uuid" }, headers: { authorization: `Bearer ${TOKEN}` } }, { db })).code).toBe(400);
  });
});

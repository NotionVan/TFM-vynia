// FIX-85: la capa de integraciones salientes deja de ser invisible a Sentry.
// Los 4 modulos (_notify, _telegram, _sumup, _trazabilidad) sumaban 23
// console.error/warn y cero logError: si caia el canal de Telegram, el sistema
// de alertas enmudecia y nada lo reportaba (hallazgo 2 de la auditoria del
// 7-sep). Y el guard catalogo.vacio vivia en 3 de los 10 llamantes de
// loadCatalog — faltaba justo donde INC-008/009 se vieron (hallazgo 1).
//
// Tests de COMPORTAMIENTO: fetch stubeado y logError espiado (importOriginal
// para que el resto de _notion.js siga siendo real).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const logError = vi.fn();
vi.mock("../api/_notion.js", async (importOriginal) => {
  const orig = await importOriginal();
  return { ...orig, logError: (...a) => logError(...a) };
});

const { notifyTelegram } = await import("../api/_notify.js");
const { tgCall } = await import("../api/_telegram.js");
const { cajaSumUp } = await import("../api/_sumup.js");
const { extraerDocumento, syncPedidos, esCierreYaExiste, MSG_CIERRE_YA_EXISTE, msgCierreYaExiste, fechaDeCierreExistente } = await import("../api/_trazabilidad.js");

const eventos = () => logError.mock.calls.map((c) => c[0]);
const resp = (status, body = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  json: async () => body,
});

beforeEach(() => {
  logError.mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("FIX-85 · _notify.js: un fallo del canal de alertas es una issue de Sentry", () => {
  it("notify.failed: Telegram responde 500 → logError con el status", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "t");
    vi.stubEnv("TELEGRAM_CHAT_ID", "c");
    vi.stubGlobal("fetch", vi.fn(async () => resp(500, "Internal")));
    const out = await notifyTelegram("hola");
    expect(out.ok).toBe(false);
    expect(eventos()).toEqual(["notify.failed"]);
    expect(logError.mock.calls[0][2]).toMatchObject({ status: 500 });
  });

  it("notify.skipped: env vars ausentes → logError (es INC-005, no un log de 1 dia)", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    vi.stubEnv("TELEGRAM_CHAT_ID", "");
    const out = await notifyTelegram("hola");
    expect(out.skipped).toBe(true);
    expect(eventos()).toEqual(["notify.skipped"]);
  });

  it("notify.error: fetch lanza → logError con el Error original", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "t");
    vi.stubEnv("TELEGRAM_CHAT_ID", "c");
    const boom = new Error("ECONNRESET");
    vi.stubGlobal("fetch", vi.fn(async () => { throw boom; }));
    await notifyTelegram("hola");
    expect(eventos()).toEqual(["notify.error"]);
    expect(logError.mock.calls[0][1]).toBe(boom);
  });

  it("envio correcto → NO se llama a logError (cero ruido en el camino feliz)", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "t");
    vi.stubEnv("TELEGRAM_CHAT_ID", "c");
    vi.stubGlobal("fetch", vi.fn(async () => resp(200, { ok: true })));
    const out = await notifyTelegram("hola");
    expect(out.ok).toBe(true);
    expect(logError).not.toHaveBeenCalled();
  });
});

describe("FIX-85 · _telegram.js y _sumup.js", () => {
  it("tgCall: la Bot API responde no-ok → tg.call_failed con method y status", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "t");
    vi.stubGlobal("fetch", vi.fn(async () => resp(403, "forbidden")));
    const out = await tgCall("sendMessage", {});
    expect(out).toBeNull();
    expect(eventos()).toEqual(["tg.call_failed"]);
    expect(logError.mock.calls[0][2]).toMatchObject({ method: "sendMessage", status: 403 });
  });

  it("tgCall con `tolerar` (FEAT-98): el error ESPERADO vuelve como {ok:false, description} sin ir a Sentry", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "t");
    const desc = "Bad Request: message is not modified: specified new message content and reply markup are exactly the same";
    vi.stubGlobal("fetch", vi.fn(async () => resp(400, JSON.stringify({ ok: false, error_code: 400, description: desc }))));
    const out = await tgCall("editMessageText", {}, { tolerar: ["message is not modified"] });
    expect(out).toEqual({ ok: false, description: desc });
    expect(logError).not.toHaveBeenCalled();
  });

  it("tgCall con `tolerar`: un error NO esperado sigue yendo a Sentry y devuelve null (y sin tercer argumento, como siempre)", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "t");
    vi.stubGlobal("fetch", vi.fn(async () => resp(400, JSON.stringify({ ok: false, description: "Bad Request: message to edit not found" }))));
    expect(await tgCall("editMessageText", {}, { tolerar: ["message is not modified"] })).toBeNull();
    expect(await tgCall("editMessageText", {})).toBeNull();
    expect(eventos()).toEqual(["tg.call_failed", "tg.call_failed"]);
  });

  it("cajaSumUp: SumUp falla → sumup.error con la fecha, y sigue devolviendo null (degradacion intacta)", async () => {
    vi.stubEnv("SUMUP_API_KEY", "k");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("sumup down"); }));
    const out = await cajaSumUp("2026-09-08");
    expect(out).toBeNull();
    expect(eventos()).toEqual(["sumup.error"]);
    expect(logError.mock.calls[0][2]).toMatchObject({ fecha: "2026-09-08" });
  });
});

describe("FIX-85 · _trazabilidad.js: averias a Sentry, resultados de negocio solo al log", () => {
  const args = { tipo_documento: "albaran", telegram_user_id: 1, imagen_base64: "AAAA" };

  it("500 de la Edge Function → trz.rejected en Sentry", async () => {
    vi.stubEnv("TRAZABILIDAD_API_KEY", "k");
    vi.stubGlobal("fetch", vi.fn(async () => resp(500, { error: "interno: boom" })));
    const out = await extraerDocumento(args);
    expect(out.ok).toBe(false);
    expect(eventos()).toEqual(["trz.rejected"]);
    expect(logError.mock.calls[0][2]).toMatchObject({ status: 500, codigo: "interno" });
  });

  it("422 (foto ilegible, borrador guardado) → NO es averia: solo console.warn", async () => {
    vi.stubEnv("TRAZABILIDAD_API_KEY", "k");
    vi.stubGlobal("fetch", vi.fn(async () => resp(422, { error: "extraccion_invalida: borroso" })));
    const out = await extraerDocumento(args);
    expect(out.status).toBe(422);
    expect(logError).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("401 telegram_desconocido (usuario sin alta) → NO es averia", async () => {
    vi.stubEnv("TRAZABILIDAD_API_KEY", "k");
    vi.stubGlobal("fetch", vi.fn(async () => resp(401, { error: "telegram_desconocido: no dado de alta" })));
    await extraerDocumento(args);
    expect(logError).not.toHaveBeenCalled();
  });

  it("401 por OTRO motivo (key rotada) → SI es averia de integracion", async () => {
    vi.stubEnv("TRAZABILIDAD_API_KEY", "k");
    vi.stubGlobal("fetch", vi.fn(async () => resp(401, { error: "no_autorizado: api key invalida" })));
    await extraerDocumento(args);
    expect(eventos()).toEqual(["trz.rejected"]);
    expect(logError.mock.calls[0][2]).toMatchObject({ status: 401, codigo: "no_autorizado" });
  });

  it("sin TRAZABILIDAD_API_KEY → trz.skipped en Sentry y devuelve null", async () => {
    vi.stubEnv("TRAZABILIDAD_API_KEY", "");
    const out = await extraerDocumento(args);
    expect(out).toBeNull();
    expect(eventos()).toEqual(["trz.skipped"]);
  });

  // FIX-95 (VYNIA-GESTION-PEDIDOS-1W): repetir la foto de un dia YA CERRADO es un
  // uso normal del bot, no una averia. Abria una issue de Sentry por cada intento.
  // El 400 y los textos son los del evento real del 15-oct-2026 a las 18:00.
  it("cierre_ya_existe (400 real de la -1W) → NO es averia: solo console.warn", async () => {
    vi.stubEnv("TRAZABILIDAD_API_KEY", "k");
    vi.stubGlobal("fetch", vi.fn(async () => resp(400, {
      error: "borrador_fallido: cierre_ya_existe: el día 2026-10-15 ya tiene cierre; descártalo antes de repetir la foto",
    })));
    const out = await extraerDocumento({ ...args, tipo_documento: "hoja_jornada" });
    expect(out.ok).toBe(false);
    expect(out.status).toBe(400);
    expect(logError).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("cierre_ya_existe: el mensaje para Elena no lleva el codigo crudo", async () => {
    vi.stubEnv("TRAZABILIDAD_API_KEY", "k");
    vi.stubGlobal("fetch", vi.fn(async () => resp(400, {
      error: "borrador_fallido: cierre_ya_existe: el día 2026-10-15 ya tiene cierre; descártalo antes de repetir la foto",
    })));
    const out = await extraerDocumento({ ...args, tipo_documento: "hoja_jornada" });
    expect(out.mensaje).toBe(msgCierreYaExiste(out.error));
    expect(out.mensaje).toContain("15/10/2026");   // FIX-96
    expect(out.mensaje).not.toMatch(/borrador_fallido|cierre_ya_existe|HTTP/);
    // El codigo crudo sigue disponible para diagnostico, solo no se le ensena a nadie.
    expect(out.error).toContain("cierre_ya_existe");
  });

  it("un borrador_fallido que NO es cierre_ya_existe SI es averia", async () => {
    vi.stubEnv("TRAZABILIDAD_API_KEY", "k");
    vi.stubGlobal("fetch", vi.fn(async () => resp(400, { error: "borrador_fallido: columna inesperada" })));
    await extraerDocumento({ ...args, tipo_documento: "hoja_jornada" });
    expect(eventos()).toEqual(["trz.rejected"]);
  });

  it("esCierreYaExiste lo detecta en el codigo o en el mensaje, y no se pasa de listo", () => {
    expect(esCierreYaExiste("cierre_ya_existe", "")).toBe(true);
    expect(esCierreYaExiste("borrador_fallido", "cierre_ya_existe: el día 2026-10-15 ya tiene cierre")).toBe(true);
    expect(esCierreYaExiste("extraccion_invalida", "borroso")).toBe(false);
    expect(esCierreYaExiste(undefined, undefined)).toBe(false);
  });

  it("syncPedidos (fire-and-forget) con 500 → trz.sync_failed: antes su fallo no lo veia nadie", async () => {
    vi.stubEnv("TRAZABILIDAD_API_KEY", "k");
    vi.stubGlobal("fetch", vi.fn(async () => resp(500, {})));
    const out = await syncPedidos({ disparo: "bot_cierre" });
    expect(out).toBe(false);
    expect(eventos()).toEqual(["trz.sync_failed"]);
    expect(logError.mock.calls[0][2]).toMatchObject({ disparo: "bot_cierre", status: 500 });
  });
});

describe("FIX-85 · loadCatalog avisa en origen cuando devuelve vacio", () => {
  it("catalogo vacio → catalogo.vacio UNA vez por fetch frio; con productos → nada", async () => {
    const mod = await import("../api/_notion.js");
    // El Proxy `notion` resuelve el metodo en cada llamada, asi que espiar el
    // cliente crudo basta. No se usa el logError espiado del mock: loadCatalog
    // llama a su binding interno, asi que se observa la salida real (console.error).
    const query = vi.spyOn(mod._rawClient.databases, "query");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const avisos = () => errSpy.mock.calls.filter((c) => String(c[0]).includes("catalogo.vacio")).length;

    mod.deleteCachedPrefix("productos");
    query.mockResolvedValue({ results: [], has_more: false });
    expect(await mod.loadCatalog()).toEqual([]);
    expect(avisos()).toBe(1);

    // Cache hit: NO vuelve a avisar (una vez por fetch frio, no por hit).
    await mod.loadCatalog();
    expect(avisos()).toBe(1);
    expect(query).toHaveBeenCalledTimes(1);

    mod.deleteCachedPrefix("productos");
    query.mockResolvedValue({ results: [{ id: "p1", properties: { Nombre: { title: [{ plain_text: "Brownie" }] }, Precio: { number: 5.5 } } }], has_more: false });
    expect(await mod.loadCatalog()).toHaveLength(1);
    expect(avisos()).toBe(1);
    mod.deleteCachedPrefix("productos");
  });
});

describe("FIX-85 · contratos source-level", () => {
  const leer = (f) => readFileSync(resolve(process.cwd(), f), "utf8");
  for (const f of ["api/_notify.js", "api/_telegram.js", "api/_sumup.js", "api/_trazabilidad.js"]) {
    it(`${f} importa logError de ./_notion.js y no le queda ningun console.error`, () => {
      const src = leer(f);
      expect(src).toMatch(/import \{ logError \} from "\.\/_notion\.js";/);
      expect(src).not.toMatch(/console\.error\(/);
    });
  }
  it("_trazabilidad.js conserva la excepcion de negocio (422 / telegram_desconocido) fuera de Sentry", () => {
    const src = leer("api/_trazabilidad.js");
    expect(src).toContain("fields.status === 422");
    expect(src).toContain('fields.codigo === "telegram_desconocido"');
    // FIX-95: cierre_ya_existe se suma a la lista de resultados de negocio.
    expect(src).toContain("esCierreYaExiste(fields.codigo, fields.message)");
    // Los 4 rechazos pasan por el helper, ninguno llama a logError a pelo.
    expect(src.match(/reportarRechazo\(\{/g)).toHaveLength(4);
  });
  it("catalogo.vacio existe SOLO en _notion.js", () => {
    for (const f of ["api/produccion.js", "api/registros.js", "api/pedidos.js", "api/_queries.js", "api/tracking.js"]) {
      expect(leer(f)).not.toContain("catalogo.vacio");
    }
    expect(leer("api/_notion.js")).toContain('logError("catalogo.vacio"');
  });
});

// ============================================================
// FIX-96 — el aviso de día cerrado dice QUÉ DÍA, y el código tipado manda
// sobre el texto. Los dos defectos los encontró la revisión de Rosi sobre el
// PR #16 (que dejó FIX-95 a medias): el mensaje era una constante, así que un
// error de OCR en la fecha de la hoja dejaba el aviso mudo — y este caso ya no
// abre issue en Sentry (solo console.warn), así que nadie más se entera.
// ============================================================
describe("FIX-96: el día cerrado, con su fecha", () => {
  const args = { tipo_documento: "hoja_jornada", telegram_user_id: 1, imagen_base64: "AAAA" };

  it("un 400 de cierre_ya_existe con fecha → el mensaje la incluye, en formato de persona", async () => {
    vi.stubEnv("TRAZABILIDAD_API_KEY", "k");
    vi.stubGlobal("fetch", vi.fn(async () => resp(400, {
      error: "borrador_fallido: cierre_ya_existe: el día 2026-10-15 ya tiene cierre; descártalo antes de repetir la foto",
    })));
    const out = await extraerDocumento(args);
    expect(out.mensaje).toContain("15/10/2026");
    expect(out.mensaje).toMatch(/ya está cerrado/);
    expect(out.mensaje).not.toMatch(/2026-10-15/);           // ISO para la máquina, no para Elena
    expect(out.mensaje).not.toMatch(/borrador_fallido|cierre_ya_existe/);
  });

  it("sin fecha en el error, el texto genérico de siempre (no se inventa un día)", async () => {
    vi.stubEnv("TRAZABILIDAD_API_KEY", "k");
    vi.stubGlobal("fetch", vi.fn(async () => resp(409, { error: "cierre_ya_existe: ya hay cierre" })));
    const out = await extraerDocumento(args);
    expect(out.mensaje).toBe(MSG_CIERRE_YA_EXISTE);
  });

  it("telegram_desconocido con «cierre_ya_existe» en el texto → GANA el aviso de alta", async () => {
    vi.stubEnv("TRAZABILIDAD_API_KEY", "k");
    vi.stubGlobal("fetch", vi.fn(async () => resp(401, {
      error: "telegram_desconocido: no se pudo comprobar el cierre_ya_existe del día 2026-10-15",
    })));
    const out = await extraerDocumento(args);
    expect(out.mensaje).toMatch(/no está dado de alta/);
    expect(out.mensaje).not.toMatch(/ya está cerrado/);
    // Y sigue siendo resultado de negocio: ni una issue de Sentry.
    expect(logError).not.toHaveBeenCalled();
  });

  it("fechaDeCierreExistente: saca la fecha, y solo si es una fecha de verdad", () => {
    expect(fechaDeCierreExistente("el día 2026-10-15 ya tiene cierre")).toBe("15/10/2026");
    expect(fechaDeCierreExistente("el día 2026-01-01 ya tiene cierre")).toBe("01/01/2026");
    expect(fechaDeCierreExistente("ya hay cierre")).toBe(null);
    expect(fechaDeCierreExistente(null)).toBe(null);
    expect(fechaDeCierreExistente("el día 2026-02-31 ya tiene cierre")).toBe(null);  // no existe: no se inventa
    expect(fechaDeCierreExistente("el día 2026-13-01 ya tiene cierre")).toBe(null);
  });

  it("no se rinde con el primer candidato inválido del mensaje", () => {
    // Revisión de calidad-seguridad: con la regex no-global, un «1234-56-78»
    // delante hacía perder la fecha buena que venía detrás.
    expect(fechaDeCierreExistente("cierre_ya_existe: (cierre 1234-56-78) el día 2026-10-15 ya tiene cierre"))
      .toBe("15/10/2026");
    // Y la regex global no se deja el lastIndex puesto entre llamadas.
    expect(fechaDeCierreExistente("el día 2026-10-15 ya tiene cierre")).toBe("15/10/2026");
    expect(fechaDeCierreExistente("el día 2026-10-15 ya tiene cierre")).toBe("15/10/2026");
  });

  it("el silencio de Sentry se acota al 400 real, no a cualquier error que cite la cadena", async () => {
    vi.stubEnv("TRAZABILIDAD_API_KEY", "k");
    // Un 500 de infraestructura que arrastre el texto del `raise` SÍ es avería.
    vi.stubGlobal("fetch", vi.fn(async () => resp(500, {
      error: "fallo_interno: al ejecutar cierre_ya_existe: el día 2026-10-15 ya tiene cierre",
    })));
    await extraerDocumento({ ...args, tipo_documento: "hoja_jornada" });
    expect(eventos()).toEqual(["trz.rejected"]);
  });

  it("msgCierreYaExiste degrada al genérico cuando no hay fecha que poner", () => {
    expect(msgCierreYaExiste("cierre_ya_existe: el día 2026-03-02 ya tiene cierre")).toContain("02/03/2026");
    expect(msgCierreYaExiste("cierre_ya_existe")).toBe(MSG_CIERRE_YA_EXISTE);
    expect(msgCierreYaExiste(undefined)).toBe(MSG_CIERRE_YA_EXISTE);
  });

  it("contrato: el switch de códigos va ANTES de mirar el texto", () => {
    const src = readFileSync(resolve(process.cwd(), "api/_trazabilidad.js"), "utf8");
    const iSwitch = src.indexOf("switch (codigo)");
    const iCierre = src.indexOf("if (esCierreYaExiste(codigo, mensaje)) return msgCierreYaExiste(mensaje);");
    expect(iSwitch).toBeGreaterThan(0);
    expect(iCierre).toBeGreaterThan(iSwitch);
  });
});

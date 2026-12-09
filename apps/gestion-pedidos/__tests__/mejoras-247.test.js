import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// ─── v2.47.0: 3 mejoras del bot ───
// 1) Foto con pie de texto (o cita) → enrutar a Traza (albarán/cierre); foto sin
//    caption reconocible y sin flujo → desambiguación con botones.
// 2) /ingrediente y /proveedor: alta rápida en el catálogo de Traza.
// 3) Recordatorio diario 07:00 (T70) + sync-pedidos tras el cierre.

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "api", "telegram-webhook.js"), "utf8");
const briefSrc = readFileSync(join(here, "..", "api", "cron", "telegram-brief.js"), "utf8");
const vercelJson = JSON.parse(readFileSync(join(here, "..", "deploy", "vercel.example.json"), "utf8"));

// Mock del transporte para poder importar el webhook sin efectos de red.
vi.mock("../api/_telegram.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, tgSend: vi.fn(async () => ({ ok: true })), tgFileToBuffer: vi.fn(async () => Buffer.from("X")) };
});

const { rutaTrazaPorCaption, parseAltaTexto, commandToIntent, handleAltaConfirmar } =
  await import("../api/telegram-webhook.js");
const { detectaHuecosInforme } = await import("../api/cron/telegram-brief.js");
const { altaRapida, syncPedidos } = await import("../api/_trazabilidad.js");

const REF_URL = "https://pedidos.example.com/r/";
function decodeHiddenRef(text) {
  const m = new RegExp(`${REF_URL.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&")}([A-Za-z0-9_-]+)`).exec(text);
  if (!m) return null;
  return JSON.parse(Buffer.from(m[1], "base64url").toString("utf8"));
}

// ─── Mejora #1: enrutado por caption ───
describe("rutaTrazaPorCaption", () => {
  it("pie con 'cierre' → cierre (el bug real de Elena)", () => {
    expect(rutaTrazaPorCaption("Este es el cierre del día 10 de julio")).toBe("cierre");
  });
  it("'jornada' y 'fin de día' → cierre (con y sin tilde)", () => {
    expect(rutaTrazaPorCaption("hoja de la jornada")).toBe("cierre");
    expect(rutaTrazaPorCaption("fin de dia")).toBe("cierre");
    expect(rutaTrazaPorCaption("fin de día de hoy")).toBe("cierre");
  });
  it("'albarán'/'recepción'/'pedido de proveedor' → albaran (sin acentos)", () => {
    expect(rutaTrazaPorCaption("albarán de Mercadona")).toBe("albaran");
    expect(rutaTrazaPorCaption("recepcion de harina")).toBe("albaran");
    expect(rutaTrazaPorCaption("pedido de proveedor Molino")).toBe("albaran");
  });
  it("sin palabra clave o vacío → null", () => {
    expect(rutaTrazaPorCaption("una foto cualquiera")).toBeNull();
    expect(rutaTrazaPorCaption("")).toBeNull();
    expect(rutaTrazaPorCaption(null)).toBeNull();
  });
  it("'cierre' gana si aparecen ambos (inequívoco)", () => {
    expect(rutaTrazaPorCaption("cierre y albarán")).toBe("cierre");
  });
});

// ─── Mejora #2: parseo de alta ───
describe("parseAltaTexto", () => {
  it("marcador ❄ ⇒ refrigerado y se quita del nombre", () => {
    expect(parseAltaTexto("Harina de teff ❄")).toEqual({ nombre: "Harina de teff", refrigerado: true });
  });
  it("'refrigerado'/'frío'/'nevera' ⇒ refrigerado, nombre limpio", () => {
    expect(parseAltaTexto("Leche refrigerada")).toEqual({ nombre: "Leche", refrigerado: true });
    expect(parseAltaTexto("Nata frío")).toEqual({ nombre: "Nata", refrigerado: true });
  });
  it("sin marcador ⇒ no refrigerado, nombre intacto", () => {
    expect(parseAltaTexto("Harina de trigo")).toEqual({ nombre: "Harina de trigo", refrigerado: false });
  });
});

describe("commandToIntent — /ingrediente y /proveedor", () => {
  it("/ingrediente con nombre + ❄ → alta_confirmar refrigerado", () => {
    expect(commandToIntent("/ingrediente Harina de teff ❄")).toEqual({
      accion: "alta_confirmar", tipo: "ingrediente", nombre: "Harina de teff", refrigerado: true,
    });
  });
  it("/proveedor con nombre → alta_confirmar", () => {
    expect(commandToIntent("/proveedor Molino del Sur")).toEqual({
      accion: "alta_confirmar", tipo: "proveedor", nombre: "Molino del Sur", refrigerado: false,
    });
  });
  it("/ingrediente sin texto → alta_pedir_nombre", () => {
    expect(commandToIntent("/ingrediente")).toEqual({ accion: "alta_pedir_nombre", tipo: "ingrediente" });
  });
  it("acepta @botname", () => {
    expect(commandToIntent("/ingrediente@obrador_alertas_bot Sal")?.accion).toBe("alta_confirmar");
  });
  it("otros comandos siguen intactos", () => {
    expect(commandToIntent("/hoy")?.accion).toBe("consulta_pedidos");
    expect(commandToIntent("/informe fijar")?.accion).toBe("consulta_informe");
  });
});

describe("handleAltaConfirmar — confirmación inline + ref oculto", () => {
  it("ingrediente refrigerado: pregunta + botones altaok/no + payload _alta", async () => {
    const reply = vi.fn(async () => {});
    await handleAltaConfirmar(reply, { tipo: "ingrediente", nombre: "Harina de teff", refrigerado: true });
    const [text, kb] = reply.mock.calls[0];
    expect(text).toMatch(/¿Crear ingrediente <b>"Harina de teff"<\/b> \(refrigerado/);
    expect(kb[0][0].callback_data).toBe("altaok");
    expect(kb[0][1].callback_data).toBe("no");
    expect(decodeHiddenRef(text)).toEqual({ _alta: 1, tipo: "ingrediente", nombre: "Harina de teff", refrigerado: true });
  });
  it("proveedor nunca es refrigerado (aunque venga el flag)", async () => {
    const reply = vi.fn(async () => {});
    await handleAltaConfirmar(reply, { tipo: "proveedor", nombre: "Molino", refrigerado: true });
    const [text] = reply.mock.calls[0];
    expect(text).not.toMatch(/refrigerado/);
    expect(decodeHiddenRef(text).refrigerado).toBe(false);
  });
  it("nombre vacío → pide el nombre, sin botones", async () => {
    const reply = vi.fn(async () => {});
    await handleAltaConfirmar(reply, { tipo: "ingrediente", nombre: "   " });
    expect(reply.mock.calls[0][0]).toMatch(/Dime el nombre del ingrediente/);
    expect(reply.mock.calls[0][1]).toBeUndefined();
  });
});

describe("altaRapida (helper de _trazabilidad)", () => {
  const OLD = process.env.TRAZABILIDAD_API_KEY;
  beforeEach(() => { process.env.TRAZABILIDAD_API_KEY = "k-test"; });
  afterEach(() => { process.env.TRAZABILIDAD_API_KEY = OLD; vi.unstubAllGlobals(); });

  it("ok:true → devuelve el texto de la API + manda body correcto", async () => {
    const fetchMock = vi.fn(async () => ({ status: 200, ok: true, json: async () => ({ texto: "✅ creado. Completa alérgenos." }) }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await altaRapida({ telegram_user_id: 7, tipo: "ingrediente", nombre: "Sal", refrigerado: true });
    expect(res).toEqual({ ok: true, texto: "✅ creado. Completa alérgenos." });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toEqual({ telegram_user_id: 7, tipo: "ingrediente", nombre: "Sal", refrigerado: true });
    expect(fetchMock.mock.calls[0][1].headers["x-trz-api-key"]).toBe("k-test");
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/alta-rapida$/);
  });
  it("error → mensaje = parte tras 'codigo:'", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ status: 409, ok: false, json: async () => ({ error: "duplicado: ya existe un ingrediente con ese nombre" }) })));
    const res = await altaRapida({ telegram_user_id: 7, tipo: "ingrediente", nombre: "Sal" });
    expect(res.ok).toBe(false);
    expect(res.mensaje).toBe("ya existe un ingrediente con ese nombre");
  });
  it("telegram_desconocido → aviso de alta", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ status: 401, ok: false, json: async () => ({ error: "telegram_desconocido: 999" }) })));
    const res = await altaRapida({ telegram_user_id: 999, tipo: "proveedor", nombre: "X" });
    expect(res.mensaje).toMatch(/no está dado de alta/);
  });
  it("sin API key → null (degradación graceful)", async () => {
    delete process.env.TRAZABILIDAD_API_KEY;
    const res = await altaRapida({ telegram_user_id: 7, tipo: "ingrediente", nombre: "Sal" });
    expect(res).toBeNull();
  });
});

describe("syncPedidos (helper de _trazabilidad)", () => {
  const OLD = process.env.TRAZABILIDAD_API_KEY;
  beforeEach(() => { process.env.TRAZABILIDAD_API_KEY = "k-test"; });
  afterEach(() => { process.env.TRAZABILIDAD_API_KEY = OLD; vi.unstubAllGlobals(); });

  it("ok → true + body { disparo }", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await syncPedidos({ disparo: "bot_cierre" })).toBe(true);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ disparo: "bot_cierre" });
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/sync-pedidos$/);
  });
  it("respuesta no-ok → false (no lanza)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 500 })));
    expect(await syncPedidos({ disparo: "bot_cierre" })).toBe(false);
  });
  it("excepción de red → false (no lanza)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    expect(await syncPedidos({ disparo: "bot_cierre" })).toBe(false);
  });
  it("sin API key → false", async () => {
    delete process.env.TRAZABILIDAD_API_KEY;
    expect(await syncPedidos({ disparo: "bot_cierre" })).toBe(false);
  });
});

// ─── Mejora #3: detección de huecos del informe (esquema real de informe-dia) ───
describe("detectaHuecosInforme", () => {
  const informe = (rh) => ({ fecha: "2026-07-10", resumen_huecos: rh, metadatos: { fijado: false } });

  it("temperaturas pendientes (captura)", () => {
    expect(detectaHuecosInforme(informe({ captura: { temperaturas_pendientes: 2, recepciones_borrador: 0, cierre_confirmado: true } })))
      .toBe("2 temperatura(s) pendiente(s)");
  });
  it("recepciones en borrador (captura)", () => {
    expect(detectaHuecosInforme(informe({ captura: { temperaturas_pendientes: 0, recepciones_borrador: 3, cierre_confirmado: true } })))
      .toBe("3 recepción(es) sin confirmar");
  });
  it("cierre sin confirmar (captura.cierre_confirmado === false)", () => {
    expect(detectaHuecosInforme(informe({ captura: { temperaturas_pendientes: 0, recepciones_borrador: 0, cierre_confirmado: false } })))
      .toBe("el cierre sin confirmar");
  });
  it("producción sin registrar", () => {
    expect(detectaHuecosInforme(informe({ captura: { cierre_confirmado: true }, produccion_sin_registrar: 4 })))
      .toBe("4 línea(s) de producción sin registrar");
  });
  it("ramas del motor incompletas", () => {
    expect(detectaHuecosInforme(informe({ captura: { cierre_confirmado: true }, motor: ["rama1", "rama2"] })))
      .toBe("2 rama(s) de trazabilidad incompleta(s)");
  });
  it("varios huecos → frase enumerada con 'y' final", () => {
    expect(detectaHuecosInforme(informe({
      captura: { temperaturas_pendientes: 1, recepciones_borrador: 0, cierre_confirmado: false },
      motor: ["r"],
    }))).toBe("1 temperatura(s) pendiente(s), el cierre sin confirmar y 1 rama(s) de trazabilidad incompleta(s)");
  });
  it("todo en orden / sin resumen_huecos / null → null", () => {
    expect(detectaHuecosInforme(informe({ captura: { temperaturas_pendientes: 0, recepciones_borrador: 0, cierre_confirmado: true }, produccion_sin_registrar: 0, motor: [] }))).toBeNull();
    expect(detectaHuecosInforme({ fecha: "2026-07-10" })).toBeNull();
    expect(detectaHuecosInforme(null)).toBeNull();
  });
});

// ─── Cableado (contratos source-level) ───
describe("cableado en el webhook", () => {
  it("/ingrediente y /proveedor en el menú", () => {
    expect(src).toMatch(/command: "ingrediente"/);
    expect(src).toMatch(/command: "proveedor"/);
  });
  it("enrutado por caption usa rutaTrazaPorCaption antes de extraer texto", () => {
    expect(src).toMatch(/rutaTrazaPorCaption\(capText\)/);
    expect(src).toMatch(/ruta === "cierre"/);
    expect(src).toMatch(/ruta === "albaran"/);
  });
  it("desambiguación de foto sin caption con botones trz|alb / trz|cie", () => {
    expect(src).toMatch(/imageBase64 && !cmdIntent && intent\.accion !== "crear_pedido"/);
    expect(src).toMatch(/callback_data: `trz\|alb\|\$\{msg\.message_id\}`/);
    expect(src).toMatch(/callback_data: `trz\|cie\|\$\{msg\.message_id\}`/);
  });
  it("callback altaok ejecuta el alta; guard _alta en el reply-ok", () => {
    expect(src).toMatch(/data === "altaok"/);
    expect(src).toMatch(/!ref\._p && !ref\._alta/);
  });
  it("sync-pedidos se dispara tras un cierre con éxito (fire-and-forget)", () => {
    expect(src).toMatch(/syncPedidos\(\{ disparo: "bot_cierre" \}\)\.catch/);
  });
});

describe("cableado del recordatorio (mejora #3)", () => {
  it("brief tiene modo recordatorio y detectaHuecosInforme", () => {
    expect(briefSrc).toMatch(/mode === "recordatorio"/);
    expect(briefSrc).toMatch(/recordatorioBrief/);
    expect(briefSrc).toMatch(/foto de cada albarán que llegue/);
  });
  it("cron recordatorio a las 07:00 Madrid (0 5) en vercel.json", () => {
    const cron = vercelJson.crons.find(c => c.path.includes("mode=recordatorio"));
    expect(cron).toBeTruthy();
    expect(cron.schedule).toBe("0 5 * * *");
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ─── FEAT-98 paso 1: medir el desenlace de cada pedido que propone el bot ───
// La pregunta a responder: «de N pantallazos esta semana, cuántos acabaron con
// Elena tecleando y por qué». Se prueba (1) que el evento que se escribe no
// lleva datos del cliente aunque se los pasen, (2) que escribir nunca rompe el
// flujo, y (3) que la agregación responde la pregunta, abandono incluido.

const logError = vi.fn();
vi.mock("../api/_notion.js", async (importOriginal) => ({ ...(await importOriginal()), logError: (...a) => logError(...a) }));

const { construirEvento, rutaEvento, anotarEvento, resumirBorradores, PREFIJO_EVENTOS } = await import("../api/_bot-metricas.js");

const D = "abcdef0123";
const T0 = Date.parse("2026-09-24T09:00:00Z");
const ev = (d, tipo, min, extra = {}) => ({ v: 1, d, tipo, ts: new Date(T0 + min * 60000).toISOString(), ...extra });

describe("construirEvento — allow-list: nada del cliente sale al registro", () => {
  it("cliente, teléfono y notas se descartan aunque el llamante los pase", () => {
    const e = construirEvento({ tipo: "inicio", d: D, origen: "captura", cliente: "Maria Garcia", telefono: "600000001", notas: "alergia", n_lineas: 2 }, new Date(T0));
    const json = JSON.stringify(e);
    expect(json).not.toMatch(/Maria|600000001|alergia|cliente|telefono|notas/);
    expect(e).toEqual({ v: 1, d: D, tipo: "inicio", ts: "2026-09-24T09:00:00.000Z", origen: "captura", n_lineas: 2 });
  });
  it("tipo desconocido o id raro → no se escribe nada", () => {
    expect(construirEvento({ tipo: "hackeo", d: D })).toBeNull();
    expect(construirEvento({ tipo: "inicio", d: "../../x" })).toBeNull();
    expect(construirEvento({ tipo: "inicio" })).toBeNull();
  });
  it("valores de texto solo como códigos cortos; los desconocidos se recortan (5 × 40)", () => {
    const e = construirEvento({ tipo: "pregunta", d: D, motivo: "producto <script>", via: "boton", desconocidos: Array(8).fill("x".repeat(100)) });
    expect(e.motivo).toBeUndefined();
    expect(e.via).toBe("boton");
    expect(e.desconocidos).toHaveLength(5);
    expect(e.desconocidos[0]).toHaveLength(40);
  });
  it("un «producto no reconocido» que en realidad es un teléfono (6+ dígitos) no se guarda (revisión, hallazgo 9)", () => {
    const e = construirEvento({ tipo: "pregunta", d: D, motivo: "producto", desconocidos: ["para Marta 600 00 00 01", "llamar al 600000001", "hogaza de trigo sarraceno"] });
    expect(e.desconocidos).toEqual(["hogaza de trigo sarraceno"]);  // con espacios o sin ellos
    expect(JSON.stringify(e)).not.toMatch(/675|Marta/);
  });
  it("la ruta vive bajo su prefijo propio (el backup solo lista y poda backups/) y por día de Madrid", () => {
    const e = construirEvento({ tipo: "creado", d: D }, new Date("2026-09-24T22:30:00Z")); // 00:30 del 25 en Madrid
    const r = rutaEvento(e);
    expect(r.startsWith(PREFIJO_EVENTOS)).toBe(true);
    expect(r.startsWith("backups/")).toBe(false);
    expect(r).toContain(`/2026-09-25/${D}/`);
    expect(r).toMatch(/-creado-[a-z0-9]+\.json$/);
  });
});

describe("anotarEvento — nunca rompe el flujo", () => {
  const prev = process.env.BLOB_READ_WRITE_TOKEN;
  beforeEach(() => logError.mockClear());
  afterEach(() => { if (prev === undefined) delete process.env.BLOB_READ_WRITE_TOKEN; else process.env.BLOB_READ_WRITE_TOKEN = prev; });

  it("sin token es un no-op (tests, preview sin store): no intenta escribir", async () => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    const putFn = vi.fn();
    expect(await anotarEvento({ tipo: "inicio", d: D }, { putFn })).toEqual({ ok: false, reason: "sin-token" });
    expect(putFn).not.toHaveBeenCalled();
  });
  it("con token escribe un JSON privado, sin sufijo aleatorio del SDK", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test";
    const putFn = vi.fn(async () => ({}));
    expect(await anotarEvento({ tipo: "respuesta", d: D, motivo: "producto", via: "boton" }, { putFn })).toEqual({ ok: true });
    const [ruta, cuerpo, opts] = putFn.mock.calls[0];
    expect(ruta.startsWith(PREFIJO_EVENTOS)).toBe(true);
    expect(JSON.parse(cuerpo)).toMatchObject({ d: D, tipo: "respuesta", motivo: "producto", via: "boton" });
    expect(opts).toMatchObject({ access: "private", contentType: "application/json", addRandomSuffix: false });
  });
  it("si Blob falla, la promesa NO rechaza y el fallo llega a Sentry (logError), sin datos", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test";
    const putFn = vi.fn(async () => { throw new Error("blob caído"); });
    await expect(anotarEvento({ tipo: "creado", d: D }, { putFn })).resolves.toEqual({ ok: false, reason: "put" });
    expect(logError).toHaveBeenCalledWith("bot.metrica_fallo", expect.any(Error), { tipo: "creado" });
  });
  it("un evento inválido ni siquiera llega a Blob", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test";
    const putFn = vi.fn();
    expect((await anotarEvento({ tipo: "nope", d: D }, { putFn })).ok).toBe(false);
    expect(putFn).not.toHaveBeenCalled();
  });
});

describe("resumirBorradores — «de N pantallazos, cuántos con Elena tecleando y por qué»", () => {
  const AHORA = T0 + 3 * 24 * 3600e3; // tres días después
  const eventos = [
    // 1) captura perfecta: creada a la primera
    ev("a000000001", "inicio", 0, { origen: "captura" }), ev("a000000001", "tarjeta", 0), ev("a000000001", "creado", 1),
    // 2) captura con producto no reconocido, resuelto con un TOQUE
    ev("a000000002", "inicio", 10, { origen: "captura" }), ev("a000000002", "pregunta", 10, { motivo: "producto", desconocidos: ["hogaza de trigo sarraceno"] }),
    ev("a000000002", "respuesta", 11, { motivo: "producto", via: "boton" }), ev("a000000002", "tarjeta", 11), ev("a000000002", "creado", 12),
    // 3) captura: Elena TECLEÓ el nombre del cliente
    ev("a000000003", "inicio", 20, { origen: "captura" }), ev("a000000003", "pregunta", 20, { motivo: "cliente" }),
    ev("a000000003", "respuesta", 25, { motivo: "cliente", via: "texto" }), ev("a000000003", "pregunta", 25, { motivo: "fecha" }),
    ev("a000000003", "respuesta", 26, { motivo: "fecha", via: "boton" }), ev("a000000003", "tarjeta", 26), ev("a000000003", "creado", 27),
    // 4) captura corregida en la tarjeta
    ev("a000000004", "inicio", 30, { origen: "captura" }), ev("a000000004", "tarjeta", 30), ev("a000000004", "correccion", 31, { cambio: "mas" }), ev("a000000004", "creado", 32),
    // 5) captura abandonada en la pregunta de producto (nadie contestó)
    ev("a000000005", "inicio", 40, { origen: "captura" }), ev("a000000005", "pregunta", 40, { motivo: "producto", desconocidos: ["hogaza de trigo sarraceno"] }),
    // 6) captura descartada
    ev("a000000006", "inicio", 50, { origen: "captura" }), ev("a000000006", "tarjeta", 50), ev("a000000006", "descartado", 51),
    // 7) pedido DICTADO (voz), no captura: no entra en el recuento de pantallazos
    ev("a000000007", "inicio", 60, { origen: "voz" }), ev("a000000007", "pregunta", 60, { motivo: "fecha" }),
    ev("a000000007", "respuesta", 61, { motivo: "fecha", via: "voz" }), ev("a000000007", "tarjeta", 61), ev("a000000007", "creado", 62),
    // 8) captura abandonada en la tarjeta (se quedó sin confirmar)
    ev("a000000008", "inicio", 70, { origen: "captura" }), ev("a000000008", "tarjeta", 70),
  ];

  it("solo pantallazos: el desenlace de cada uno", () => {
    const r = resumirBorradores(eventos, { ahora: AHORA, origen: "captura" });
    expect(r.total).toBe(7);
    expect(r.desenlaces).toEqual({
      creado_a_la_primera: 1, creado_tras_preguntas: 2, creado_corregido: 1,
      descartado: 1, fallido: 0, abandonado: 2, sin_borrador: 0, en_curso: 0,
    });
  });
  it("cuántos acabaron con Elena tecleando, y por qué", () => {
    const r = resumirBorradores(eventos, { ahora: AHORA, origen: "captura" });
    expect(r.con_tecleo).toBe(1);
    expect(r.tecleo_por_motivo).toEqual({ cliente: 1 });
    expect(r.solo_botones).toBe(1);          // el 2): preguntó y bastó un toque
    expect(r.preguntas_por_motivo).toEqual({ producto: 2, cliente: 1, fecha: 1 });
  });
  it("dónde se abandonan y qué productos no reconoce (el «por qué» para el catálogo)", () => {
    const r = resumirBorradores(eventos, { ahora: AHORA, origen: "captura" });
    expect(r.abandonado_en).toEqual({ producto: 1, tarjeta: 1 });
    expect(r.desconocidos).toEqual([{ t: "hogaza de trigo sarraceno", n: 2 }]);
  });
  it("sin filtro de origen cuenta también lo dictado; la voz no cuenta como teclear", () => {
    const r = resumirBorradores(eventos, { ahora: AHORA });
    expect(r.total).toBe(8);
    expect(r.con_voz).toBe(1);
    expect(r.con_tecleo).toBe(1);
  });
  it("un borrador reciente sin desenlace está «en curso», no abandonado", () => {
    const r = resumirBorradores([ev("b000000001", "inicio", 0, { origen: "captura" }), ev("b000000001", "pregunta", 0, { motivo: "fecha" })], { ahora: T0 + 3600e3 });
    expect(r.desenlaces.en_curso).toBe(1);
    expect(r.desenlaces.abandonado).toBe(0);
  });
  it("un ✅ que falla en Notion es «fallido», no «abandonado en la tarjeta»", () => {
    const r = resumirBorradores([ev("d000000001", "inicio", 0, { origen: "captura" }), ev("d000000001", "tarjeta", 0), ev("d000000001", "fallo", 1)], { ahora: AHORA });
    expect(r.desenlaces.fallido).toBe(1);
    expect(r.desenlaces.abandonado).toBe(0);
  });
  it("un primer mensaje del que no se sacó nada es «sin_borrador», no un abandono de Elena", () => {
    const r = resumirBorradores([ev("e000000001", "inicio", 0, { origen: "captura" }), ev("e000000001", "pregunta", 0, { motivo: "cliente", sin_borrador: true })], { ahora: AHORA });
    expect(r.desenlaces.sin_borrador).toBe(1);
    expect(r.desenlaces.abandonado).toBe(0);
  });
  it("corregir escribiendo (fecha desde ✏️ Corregir) también es teclear, y se ve quién tecleó", () => {
    const r = resumirBorradores([
      ev("f000000001", "inicio", 0, { origen: "captura" }), ev("f000000001", "tarjeta", 0),
      ev("f000000001", "correccion", 1, { cambio: "fecha", via: "texto", quien: "elena" }), ev("f000000001", "creado", 2),
    ], { ahora: AHORA });
    expect(r.con_tecleo).toBe(1);
    expect(r.tecleo_por_motivo).toEqual({ corregir_fecha: 1 });
    expect(r.tecleo_por_quien).toEqual({ elena: 1 });
    expect(r.desenlaces.creado_corregido).toBe(1);
  });
  it("un «creado» con líneas que Notion no guardó se cuenta aparte (no maquilla el «a la primera»)", () => {
    const r = resumirBorradores([
      ev("g000000001", "inicio", 0, { origen: "captura" }), ev("g000000001", "tarjeta", 0),
      ev("g000000001", "creado", 1, { n_lineas: 2, n_creadas: 1, n_fallidas: 1 }),
      ev("g000000002", "inicio", 0, { origen: "captura" }), ev("g000000002", "tarjeta", 0),
      ev("g000000002", "creado", 1, { n_lineas: 1, n_creadas: 1, n_fallidas: 0 }),
    ], { ahora: AHORA });
    expect(r.creados_con_fallos).toBe(1);
  });
  it("el evento creado guarda cuántas líneas se crearon de verdad", () => {
    expect(construirEvento({ tipo: "creado", d: D, n_lineas: 3, n_creadas: 2, n_fallidas: 1 })).toMatchObject({ n_lineas: 3, n_creadas: 2, n_fallidas: 1 });
  });

  it("repreguntar el mismo producto no lo cuenta dos veces", () => {
    const r = resumirBorradores([
      ev("c000000001", "inicio", 0, { origen: "captura" }),
      ev("c000000001", "pregunta", 0, { motivo: "producto", desconocidos: ["brauni"] }),
      ev("c000000001", "pregunta", 1, { motivo: "producto", desconocidos: ["brauni"] }),
    ], { ahora: AHORA });
    expect(r.desconocidos).toEqual([{ t: "brauni", n: 1 }]);
  });
});

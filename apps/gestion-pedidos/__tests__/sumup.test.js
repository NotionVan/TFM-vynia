import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { cajaSumUp, cajaSumUpRango, madridOffsetMin, madridDayRangeUTC, __resetSumupCache } from "../api/_sumup.js";

const here = dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(join(here, "..", ...p), "utf8");

const okJson = (data) => ({ ok: true, status: 200, json: async () => data });
const ME = { merchant_profile: { merchant_code: "MABC123" } };

let _origKey;
beforeEach(() => {
  _origKey = process.env.SUMUP_API_KEY;
  __resetSumupCache();
});
afterEach(() => {
  if (_origKey === undefined) delete process.env.SUMUP_API_KEY;
  else process.env.SUMUP_API_KEY = _origKey;
  vi.restoreAllMocks();
});

// ─── TZ Madrid: límites del día como instantes UTC (verano +2 / invierno +1) ───
describe("madridOffsetMin / madridDayRangeUTC", () => {
  it("offset de verano (julio) = 120 min, invierno (enero) = 60 min", () => {
    expect(madridOffsetMin("2026-07-05")).toBe(120);
    expect(madridOffsetMin("2026-01-15")).toBe(60);
  });

  it("rango UTC de un día de verano: 00:00 Madrid = 22:00 UTC del día anterior", () => {
    const { start, end } = madridDayRangeUTC("2026-07-05");
    expect(start).toBe("2026-07-04T22:00:00.000Z");
    expect(end).toBe("2026-07-05T22:00:00.000Z");
  });

  it("rango UTC de un día de invierno: 00:00 Madrid = 23:00 UTC del día anterior", () => {
    const { start, end } = madridDayRangeUTC("2026-01-15");
    expect(start).toBe("2026-01-14T23:00:00.000Z");
    expect(end).toBe("2026-01-15T23:00:00.000Z");
  });

  it("día de SPRING-FORWARD (29-mar-2026): rango de 23h, offset medido a medianoche no a mediodía", () => {
    const { start, end } = madridDayRangeUTC("2026-03-29");
    expect(start).toBe("2026-03-28T23:00:00.000Z"); // 00:00 local aún en CET (+1)
    expect(end).toBe("2026-03-29T22:00:00.000Z");   // 00:00 local del 30 ya en CEST (+2)
  });

  it("día de FALL-BACK (25-oct-2026): rango de 25h", () => {
    const { start, end } = madridDayRangeUTC("2026-10-25");
    expect(start).toBe("2026-10-24T22:00:00.000Z"); // 00:00 local aún en CEST (+2)
    expect(end).toBe("2026-10-25T23:00:00.000Z");   // 00:00 local del 26 ya en CET (+1)
  });
});

// ─── cajaSumUp: agregados en código, degradación graceful ───
describe("cajaSumUp — suma en código, sólo SUCCESSFUL, separa refunds", () => {
  it("suma SUCCESSFUL (con y sin type), ignora FAILED/PENDING, separa REFUND", async () => {
    process.env.SUMUP_API_KEY = "test-key";
    global.fetch = vi.fn(async (url) => {
      const u = String(url);
      if (u.includes("/v0.1/me")) return okJson(ME);
      if (u.includes("/transactions/history")) return okJson({
        items: [
          { amount: 10, currency: "EUR", status: "SUCCESSFUL", type: "PAYMENT" },
          { amount: 5.5, currency: "EUR", status: "SUCCESSFUL" },          // sin type → cuenta
          { amount: 3, status: "FAILED" },                                 // ignorar
          { amount: 2, status: "PENDING" },                                // ignorar
          { amount: 9, status: "CANCELLED" },                              // ignorar
          { amount: 4, status: "SUCCESSFUL", type: "REFUND" },             // devolución
        ],
        links: [],
      });
      throw new Error(`URL inesperada: ${u}`);
    });
    const caja = await cajaSumUp("2026-07-05");
    expect(caja).toMatchObject({ fecha: "2026-07-05", total: 15.5, count: 2, refunds: 4, currency: "EUR" });
  });

  it("modelo por TYPE: PAYMENT (SUCCESSFUL/REFUNDED) cuenta como caja; REFUND y CHARGE_BACK van a refunds, no a total", async () => {
    process.env.SUMUP_API_KEY = "test-key";
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes("/v0.1/me")) return okJson(ME);
      return okJson({ items: [
        { amount: 10, status: "SUCCESSFUL", type: "PAYMENT", timestamp: "2026-07-05T09:00:00Z" }, // entra
        { amount: 8, status: "REFUNDED", type: "PAYMENT", timestamp: "2026-07-05T09:30:00Z" },     // entró (dev. parcial aparte)
        { amount: 3, status: "REFUNDED", type: "REFUND", timestamp: "2026-07-05T10:00:00Z" },      // salió
        { amount: 5, status: "SUCCESSFUL", type: "CHARGE_BACK", timestamp: "2026-07-05T11:00:00Z" },// contracargo → NO venta
        { amount: 2, status: "FAILED", type: "PAYMENT", timestamp: "2026-07-05T12:00:00Z" },        // no entró
      ], links: [] });
    });
    const caja = await cajaSumUp("2026-07-05");
    expect(caja.total).toBe(18);   // 10 + 8 (los dos PAYMENT válidos) — el CHARGE_BACK NO infla
    expect(caja.count).toBe(2);
    expect(caja.refunds).toBe(8);  // 3 (REFUND) + 5 (CHARGE_BACK)
  });

  it("resuelve merchant_code desde /v0.1/me y lo usa en la URL de history", async () => {
    process.env.SUMUP_API_KEY = "test-key";
    let historyUrl = null;
    global.fetch = vi.fn(async (url) => {
      const u = String(url);
      if (u.includes("/v0.1/me")) return okJson(ME);
      historyUrl = u;
      return okJson({ items: [], links: [] });
    });
    await cajaSumUp("2026-07-05");
    expect(historyUrl).toContain("/v2.1/merchants/MABC123/transactions/history");
    expect(historyUrl).toContain("oldest_time=");
    expect(historyUrl).toContain("newest_time=");
  });

  it("pagina siguiendo links rel=next hasta agotar", async () => {
    process.env.SUMUP_API_KEY = "test-key";
    let call = 0;
    global.fetch = vi.fn(async (url) => {
      const u = String(url);
      if (u.includes("/v0.1/me")) return okJson(ME);
      call++;
      if (call === 1) return okJson({
        items: [{ amount: 10, status: "SUCCESSFUL" }],
        links: [{ rel: "next", href: "https://api.sumup.com/v2.1/merchants/MABC123/transactions/history?page=2" }],
      });
      return okJson({ items: [{ amount: 20, status: "SUCCESSFUL" }], links: [] });
    });
    const caja = await cajaSumUp("2026-07-05");
    expect(caja.total).toBe(30);
    expect(caja.count).toBe(2);
    expect(call).toBe(2);
  });

  it("reconstruye la URL de next cuando el href es un QUERY STRING PARCIAL (bug real SumUp)", async () => {
    process.env.SUMUP_API_KEY = "test-key";
    const urls = [];
    let call = 0;
    global.fetch = vi.fn(async (url) => {
      const u = String(url); urls.push(u);
      if (u.includes("/v0.1/me")) return okJson(ME);
      call++;
      if (call === 1) return okJson({
        items: [{ amount: 10, status: "SUCCESSFUL", timestamp: "2026-07-05T09:00:00Z" }],
        // href tal cual lo da SumUp: query string, SIN path ni host ni "?"
        links: [{ rel: "next", href: "limit=100&merchant_code=MABC123&oldest_ref=abc&order=ascending" }],
      });
      return okJson({ items: [{ amount: 20, status: "SUCCESSFUL", timestamp: "2026-07-05T10:00:00Z" }], links: [] });
    });
    const caja = await cajaSumUp("2026-07-05");
    expect(caja.total).toBe(30);
    expect(caja.count).toBe(2);
    const page2 = urls.find(u => u.includes("oldest_ref=abc"));
    expect(page2).toContain("/v2.1/merchants/MABC123/transactions/history?");
    expect(page2).not.toContain("comlimit"); // no concatenado sin "?" (el bug)
  });

  it("filtra en código los items fuera del día (defensa si el cursor trae de más)", async () => {
    process.env.SUMUP_API_KEY = "test-key";
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes("/v0.1/me")) return okJson(ME);
      return okJson({ items: [
        { amount: 10, status: "SUCCESSFUL", timestamp: "2026-07-05T09:00:00Z" }, // dentro del día Madrid
        { amount: 99, status: "SUCCESSFUL", timestamp: "2026-07-01T09:00:00Z" }, // otro día → se descarta
      ], links: [] });
    });
    const caja = await cajaSumUp("2026-07-05");
    expect(caja.total).toBe(10);
    expect(caja.count).toBe(1);
  });

  it("sin SUMUP_API_KEY → null (no rompe, no llama a fetch)", async () => {
    delete process.env.SUMUP_API_KEY;
    global.fetch = vi.fn();
    expect(await cajaSumUp("2026-07-05")).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("error de SumUp (history !ok) → null (degradación graceful)", async () => {
    process.env.SUMUP_API_KEY = "test-key";
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes("/v0.1/me")) return okJson(ME);
      return { ok: false, status: 500, json: async () => ({}) };
    });
    expect(await cajaSumUp("2026-07-05")).toBeNull();
  });

  it("merchant sin merchant_code → null", async () => {
    process.env.SUMUP_API_KEY = "test-key";
    global.fetch = vi.fn(async () => okJson({ merchant_profile: {} }));
    expect(await cajaSumUp("2026-07-05")).toBeNull();
  });
});

// ─── cajaSumUpRango: la caja de un periodo (mes/semana) — FIX-60 ───
describe("cajaSumUpRango — suma la caja de todo el periodo", () => {
  it("agrega los cobros del rango completo y descarta los de fuera", async () => {
    process.env.SUMUP_API_KEY = "test-key";
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes("/v0.1/me")) return okJson(ME);
      return okJson({ items: [
        { amount: 100, status: "SUCCESSFUL", type: "PAYMENT", timestamp: "2026-06-05T09:00:00Z" }, // dentro
        { amount: 50, status: "SUCCESSFUL", type: "PAYMENT", timestamp: "2026-06-20T10:00:00Z" },  // dentro
        { amount: 999, status: "SUCCESSFUL", type: "PAYMENT", timestamp: "2026-05-30T10:00:00Z" }, // fuera (mayo)
      ], links: [] });
    });
    const caja = await cajaSumUpRango("2026-06-01", "2026-06-30");
    expect(caja).toMatchObject({ desde: "2026-06-01", hasta: "2026-06-30", total: 150, count: 2 });
  });

  it("el rango incluye el ÚLTIMO día completo (hasta inclusive)", async () => {
    process.env.SUMUP_API_KEY = "test-key";
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes("/v0.1/me")) return okJson(ME);
      return okJson({ items: [
        { amount: 40, status: "SUCCESSFUL", type: "PAYMENT", timestamp: "2026-06-30T20:00:00Z" }, // 30-jun 22:00 Madrid → dentro
      ], links: [] });
    });
    const caja = await cajaSumUpRango("2026-06-01", "2026-06-30");
    expect(caja.total).toBe(40);
    expect(caja.count).toBe(1);
  });

  it("sin SUMUP_API_KEY → null", async () => {
    delete process.env.SUMUP_API_KEY;
    global.fetch = vi.fn();
    expect(await cajaSumUpRango("2026-06-01", "2026-06-30")).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

// ─── Contratos: cableado en brief y bot ───
describe("integración TPV en brief matinal (contrato)", () => {
  const brief = read("api", "cron", "telegram-brief.js");
  it("importa cajaSumUp y muestra la caja de AYER (efectivo + tarjeta)", () => {
    expect(brief).toMatch(/import \{ cajaSumUp \} from "\.\.\/_sumup\.js"/);
    expect(brief).toMatch(/const ayer = addDays\(hoy, -1\)/);
    expect(brief).toMatch(/cajaSumUp\(ayer\)/);
    expect(brief).toMatch(/Caja SumUp/);
    expect(brief).toMatch(/efectivo \+ tarjeta/);
  });
});

describe("facturación/caja en el bot = caja del mostrador SumUp (contrato, FIX-60)", () => {
  const wh = read("api", "telegram-webhook.js");
  it("importa cajaSumUp y cajaSumUpRango", () => {
    expect(wh).toMatch(/import \{ cajaSumUp, cajaSumUpRango \} from "\.\/_sumup\.js"/);
  });
  it("facturacion y caja comparten handler y resuelven a la caja SumUp (día o rango)", () => {
    expect(wh).toMatch(/intent\.accion === "consulta_facturacion" \|\| intent\.accion === "consulta_caja"/);
    expect(wh).toMatch(/cajaSumUpRango\(intent\.desde, intent\.hasta\)/); // periodo
    expect(wh).toMatch(/cajaSumUp\(fecha\)/);                              // un día
    expect(wh).not.toMatch(/Facturación del \$\{fecha\}/);                 // ya NO cuenta encargos de Notion
  });
  it("comandos /caja, /tpv y /facturacion mapeados", () => {
    expect(wh).toMatch(/caja: \{ accion: "consulta_caja"/);
    expect(wh).toMatch(/tpv: \{ accion: "consulta_caja"/);
    expect(wh).toMatch(/facturacion: \{ accion: "consulta_facturacion"/);
    expect(wh).toMatch(/command: "caja"/);
  });
  it("el mensaje etiqueta el número como caja del mostrador (efectivo + tarjeta)", () => {
    expect(wh).toMatch(/Caja del mostrador registrada en SumUp/);
    expect(wh).toMatch(/efectivo \+ tarjeta/);
  });
});

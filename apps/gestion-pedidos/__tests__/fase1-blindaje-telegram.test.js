import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { esc, notifyTelegram } from "../api/_notify.js";
import { fmtDormidosMsg } from "../api/_briefs.js";

const here = dirname(fileURLToPath(import.meta.url));
const read = p => readFileSync(join(here, "..", ...p.split("/")), "utf8");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("FIX-55: esc() — escape HTML para Telegram (funcion real, no copia)", () => {
  it("escapa &, < y > — el resto queda intacto", () => {
    expect(esc("María <3 & José")).toBe("María &lt;3 &amp; José");
    expect(esc("Pan > brioche")).toBe("Pan &gt; brioche");
    expect(esc("Belén Chacón")).toBe("Belén Chacón");
  });

  it("defensivo con null/undefined/numeros", () => {
    expect(esc(null)).toBe("");
    expect(esc(undefined)).toBe("");
    expect(esc(42)).toBe("42");
  });
});

describe("FIX-55: cliente con HTML no rompe los mensajes (comportamiento)", () => {
  it("fmtDormidosMsg escapa el nombre — '<script>' no llega crudo al mensaje", () => {
    const msg = fmtDormidosMsg([{
      id: "x", nombre: "María <3", telefono: "612345678",
      pedidos: 5, importeTotal: 50, cadenciaDias: 10, diasSinPedir: 30, ultimoPedido: "2026-06-01",
    }]);
    expect(msg).toContain("María &lt;3");
    expect(msg).not.toContain("<b>María <3</b>");
  });
});

describe("FIX-55: notifyTelegram reintenta en texto plano ante 400 can't parse entities", () => {
  it("segundo intento sin parse_mode y con tags eliminados", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "tok");
    vi.stubEnv("TELEGRAM_CHAT_ID", "123");
    const calls = [];
    vi.stubGlobal("fetch", vi.fn(async (url, opts) => {
      calls.push(JSON.parse(opts.body));
      if (calls.length === 1) {
        return { ok: false, status: 400, text: async () => 'Bad Request: can\'t parse entities: ...' };
      }
      return { ok: true, text: async () => "", json: async () => ({ ok: true }) };
    }));

    const out = await notifyTelegram("<b>Hola</b> María <3");
    expect(out.ok).toBe(true);
    expect(out.plain).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0].parse_mode).toBe("HTML");
    expect(calls[1].parse_mode).toBeUndefined();
    expect(calls[1].text).not.toContain("<b>");
  });

  it("exito al primer intento: una sola llamada", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "tok");
    vi.stubEnv("TELEGRAM_CHAT_ID", "123");
    const fetchMock = vi.fn(async () => ({ ok: true, text: async () => "", json: async () => ({ ok: true }) }));
    vi.stubGlobal("fetch", fetchMock);
    const out = await notifyTelegram("<b>Todo bien</b>");
    expect(out.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("otro 400 (no de entities) NO reintenta y devuelve ok:false", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "tok");
    vi.stubEnv("TELEGRAM_CHAT_ID", "123");
    const fetchMock = vi.fn(async () => ({ ok: false, status: 400, text: async () => "Bad Request: chat not found" }));
    vi.stubGlobal("fetch", fetchMock);
    const out = await notifyTelegram("hola");
    expect(out.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("FIX-55/56: contratos en los ficheros", () => {
  it("todos los sinks dinamicos del webhook usan esc() — sin interpolacion cruda de cliente/nombre", () => {
    const src = read("api/telegram-webhook.js");
    expect(src).not.toMatch(/\$\{pedido\.cliente\}/);
    expect(src).not.toMatch(/\$\{ref\.cliente\}/);
    expect(src).not.toMatch(/\$\{p\.cliente\}/);
    expect(src).toMatch(/tgSend[\s\S]{0,600}retry|reintento/i);
  });

  it("briefs y alertas escapan nombres (brief, registros, reconcile)", () => {
    expect(read("api/cron/telegram-brief.js")).toMatch(/esc\(p\.cliente\)/);
    expect(read("api/_pedidos-write.js")).toMatch(/esc\(failed\.join/);
    expect(read("api/cron/reconcile-orphans.js")).toMatch(/esc\(r\.producto\)/);
  });

  it("cap anti-spam de no-autorizados: max 3/hora", () => {
    const src = read("api/telegram-webhook.js");
    expect(src).toMatch(/_unauthWindow/);
    expect(src).toMatch(/unauthRecent\.length < 3/);
    expect(src).toMatch(/3600000/);
  });

  it("telegram-brief con maxDuration 300 (margen para dormidos/ceo)", () => {
    const v = JSON.parse(read("deploy/vercel.example.json"));
    expect(v.functions["api/cron/telegram-brief.js"].maxDuration).toBe(300);
  });
});

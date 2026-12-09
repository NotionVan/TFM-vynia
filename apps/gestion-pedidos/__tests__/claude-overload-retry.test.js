import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

// ─── VYNIA-GESTION-PEDIDOS-G ───
// Claude devolvió 529 ("overloaded") clasificando la intención de un mensaje
// de Telegram; classifyIntent no reintentaba y lanzaba un Error opaco
// ("Claude fallo: 529") que Elena/Javi veían tal cual en el chat. Fix:
// fetchWithOverloadRetry (api/_notion.js) reintenta 429/500/503/529 con
// backoff corto antes de rendirse, y el mensaje final es comprensible.

vi.mock("../api/_telegram.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, tgSend: vi.fn(async () => ({ ok: true })), tgFileToBuffer: vi.fn(async () => Buffer.from("X")) };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// ─── fetchWithOverloadRetry — unit tests ───

describe("fetchWithOverloadRetry", () => {
  it("devuelve la respuesta sin reintentar si el primer intento es ok", async () => {
    const { fetchWithOverloadRetry } = await import("../api/_notion.js");
    let attempts = 0;
    const resp = await fetchWithOverloadRetry(() => {
      attempts++;
      return Promise.resolve({ ok: true, status: 200 });
    });
    expect(resp.ok).toBe(true);
    expect(attempts).toBe(1);
  });

  it("reintenta ante 529 y devuelve la respuesta ok del segundo intento", async () => {
    vi.useFakeTimers();
    const { fetchWithOverloadRetry } = await import("../api/_notion.js");
    let attempts = 0;
    const promise = fetchWithOverloadRetry(() => {
      attempts++;
      if (attempts === 1) return Promise.resolve({ ok: false, status: 529 });
      return Promise.resolve({ ok: true, status: 200 });
    });
    await vi.runAllTimersAsync();
    const resp = await promise;
    expect(resp.ok).toBe(true);
    expect(attempts).toBe(2);
  });

  it("reintenta 429/500/503 igual que 529", async () => {
    for (const status of [429, 500, 503]) {
      vi.useFakeTimers();
      const { fetchWithOverloadRetry } = await import("../api/_notion.js");
      let attempts = 0;
      const promise = fetchWithOverloadRetry(() => {
        attempts++;
        if (attempts === 1) return Promise.resolve({ ok: false, status });
        return Promise.resolve({ ok: true, status: 200 });
      });
      await vi.runAllTimersAsync();
      const resp = await promise;
      expect(resp.ok).toBe(true);
      expect(attempts).toBe(2);
      vi.useRealTimers();
    }
  });

  it("agota maxRetries y devuelve la última respuesta fallida (no lanza)", async () => {
    vi.useFakeTimers();
    const { fetchWithOverloadRetry } = await import("../api/_notion.js");
    let attempts = 0;
    const promise = fetchWithOverloadRetry(() => {
      attempts++;
      return Promise.resolve({ ok: false, status: 529 });
    }, 2);
    await vi.runAllTimersAsync();
    const resp = await promise;
    expect(resp.ok).toBe(false);
    expect(resp.status).toBe(529);
    // maxRetries=2 → 3 intentos totales (0, 1, 2)
    expect(attempts).toBe(3);
  });

  it("NO reintenta ante un status no retryable (ej. 400)", async () => {
    const { fetchWithOverloadRetry } = await import("../api/_notion.js");
    let attempts = 0;
    const resp = await fetchWithOverloadRetry(() => {
      attempts++;
      return Promise.resolve({ ok: false, status: 400 });
    });
    expect(resp.status).toBe(400);
    expect(attempts).toBe(1);
  });
});

// ─── classifyIntent (telegram-webhook.js) — integración ───

function mockClaudeSequence(responses) {
  let i = 0;
  vi.stubGlobal("fetch", vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)];
    i++;
    return r;
  }));
}

describe("classifyIntent — reintento ante sobrecarga de Claude (VYNIA-GESTION-PEDIDOS-G)", () => {
  it("529 en el primer intento, ok en el segundo → clasifica normalmente sin lanzar", async () => {
    vi.useFakeTimers();
    const { classifyIntent } = await import("../api/telegram-webhook.js");
    mockClaudeSequence([
      { ok: false, status: 529 },
      { ok: true, json: async () => ({ content: [{ text: JSON.stringify({ accion: "ayuda" }) }] }) },
    ]);
    const promise = classifyIntent("hola", [], null, null);
    await vi.runAllTimersAsync();
    const intent = await promise;
    expect(intent.accion).toBe("ayuda");
  });

  it("529 persistente tras agotar reintentos → mensaje comprensible, no 'Claude fallo: 529'", async () => {
    vi.useFakeTimers();
    const { classifyIntent } = await import("../api/telegram-webhook.js");
    mockClaudeSequence([{ ok: false, status: 529 }]);
    const promise = classifyIntent("hola", [], null, null);
    await vi.runAllTimersAsync();
    await expect(promise).rejects.toThrow(/saturado/i);
    await expect(promise).rejects.not.toThrow(/Claude fallo: 529/);
  });

  it("un status no retryable (ej. 401) sigue lanzando el mensaje técnico original sin reintentar", async () => {
    const { classifyIntent } = await import("../api/telegram-webhook.js");
    let attempts = 0;
    vi.stubGlobal("fetch", vi.fn(async () => { attempts++; return { ok: false, status: 401 }; }));
    await expect(classifyIntent("hola", [], null, null)).rejects.toThrow("Claude fallo: 401");
    expect(attempts).toBe(1);
  });
});

// ─── runAnalystAgent (_bot-analyst.js) — mismo patrón (Fase de repaso) ───

describe("runAnalystAgent — mismo fix de reintento (mismo patrón que classifyIntent)", () => {
  it("529 seguido de ok → responde con el texto del segundo intento", async () => {
    vi.useFakeTimers();
    const { runAnalystAgent } = await import("../api/_bot-analyst.js");
    mockClaudeSequence([
      { ok: false, status: 529 },
      { ok: true, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "Respuesta ok" }] }) },
    ]);
    const promise = runAnalystAgent("¿cuantos pedidos hay?");
    await vi.runAllTimersAsync();
    const respuesta = await promise;
    expect(respuesta).toBe("Respuesta ok");
  });

  it("529 persistente → mensaje comprensible, no 'Claude analista fallo: 529'", async () => {
    vi.useFakeTimers();
    const { runAnalystAgent } = await import("../api/_bot-analyst.js");
    mockClaudeSequence([{ ok: false, status: 529 }]);
    const promise = runAnalystAgent("¿cuantos pedidos hay?");
    await vi.runAllTimersAsync();
    await expect(promise).rejects.toThrow(/saturado/i);
  });
});

// ─── Contrato source-level: el fix está cableado donde toca ───

describe("contrato source-level del fix", () => {
  it("telegram-webhook.js usa fetchWithOverloadRetry en classifyIntent, no fetch directo", () => {
    const src = readFileSync(join(here, "..", "api", "telegram-webhook.js"), "utf8");
    expect(src).toMatch(/fetchWithOverloadRetry\(\(\) => fetch\("https:\/\/api\.anthropic\.com\/v1\/messages"/);
  });

  it("_bot-analyst.js usa fetchWithOverloadRetry en runAnalystAgent", () => {
    const src = readFileSync(join(here, "..", "api", "_bot-analyst.js"), "utf8");
    expect(src).toMatch(/fetchWithOverloadRetry\(\(\) => fetch\("https:\/\/api\.anthropic\.com\/v1\/messages"/);
  });

  it("parse-order.js (parser de la web) queda fuera de este fix — ya degrada con gracia (502, sin throw)", () => {
    const src = readFileSync(join(here, "..", "api", "parse-order.js"), "utf8");
    // No lanza un Error opaco: devuelve { ok:false, error } y el handler responde 502.
    expect(src).toMatch(/return \{ ok: false, error: `HTTP \$\{apiRes\.status\}`/);
  });
});

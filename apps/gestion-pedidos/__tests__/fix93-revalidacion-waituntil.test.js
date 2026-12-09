/**
 * FIX-93 · VYNIA-GESTION-PEDIDOS-Y (84 eventos) y -Z (7): la revalidacion SWR
 * de `cachedStatus` corre DESPUES de responder y no se registraba con
 * `waitUntil`, asi que Vercel congelaba el proceso con la peticion a Notion en
 * vuelo. Al descongelarlo, el timer de 60 s del SDK ya habia vencido
 * (RequestTimeoutError desde `processTimers`, sin transaccion en 45 de los 84
 * eventos) o el socket TLS estaba muerto (-Z). Aqui se comprueba que la
 * revalidacion se entrega a la plataforma, que la promesa entregada termina
 * cuando termina la revalidacion y nunca rechaza, y que fuera de Vercel sigue
 * funcionando igual.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const _waitUntil = vi.fn();
vi.mock("@vercel/functions", () => ({ waitUntil: (...a) => _waitUntil(...a) }));
// Sin esto, logError → captureError → registrarPendiente tambien llamaria a
// waitUntil y el recuento de llamadas mezclaria dos cosas distintas.
vi.mock("../api/_sentry.js", () => ({ captureError: async () => {}, flushSentry: async () => true }));

const { cachedStatus, clearCached } = await import("../api/_notion.js");

beforeEach(() => { _waitUntil.mockReset(); });

const nuevaKey = () => "fix93:" + Math.random();

describe("FIX-93 · la revalidacion SWR se registra con waitUntil", () => {
  it("miss y hit fresco no registran nada (no hay trabajo tras la respuesta)", async () => {
    const key = nuevaKey();
    const fn = vi.fn(async () => ({ v: 1 }));
    expect((await cachedStatus(key, 60_000, fn)).status).toBe("miss");
    expect((await cachedStatus(key, 60_000, fn)).status).toBe("hit");
    expect(_waitUntil).not.toHaveBeenCalled();
  });

  it("stale: sirve lo viejo al instante y entrega la revalidacion a waitUntil; esa promesa termina con el cache ya actualizado", async () => {
    const key = nuevaKey();
    let n = 0;
    let liberar;
    const fn = vi.fn(async () => {
      n++;
      if (n === 1) return { v: 1 };
      await new Promise((r) => { liberar = r; });
      return { v: 2 };
    });
    await cachedStatus(key, 60_000, fn);
    clearCached(key);

    const r = await cachedStatus(key, 60_000, fn);
    expect(r).toEqual({ data: { v: 1 }, status: "stale" });
    expect(_waitUntil).toHaveBeenCalledTimes(1);
    const entregada = _waitUntil.mock.calls[0][0];
    expect(typeof entregada?.then).toBe("function");

    // La promesa entregada NO ha terminado mientras Notion no responde: es la
    // revalidacion misma, no un envoltorio que resuelva antes.
    let terminada = false;
    entregada.then(() => { terminada = true; });
    await new Promise((r) => setTimeout(r, 5));
    expect(terminada).toBe(false);

    liberar();
    await entregada;
    expect(terminada).toBe(true);
    expect(await cachedStatus(key, 60_000, fn)).toEqual({ data: { v: 2 }, status: "hit" });
  });

  it("si la revalidacion falla, la promesa entregada RESUELVE (no rechaza) y el fallo sigue llegando a logError", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const key = nuevaKey();
    let n = 0;
    const fn = vi.fn(async () => { n++; if (n === 1) return { v: 1 }; throw new Error("Request to Notion API has timed out"); });
    await cachedStatus(key, 60_000, fn);
    clearCached(key);
    await cachedStatus(key, 60_000, fn);

    const entregada = _waitUntil.mock.calls[0][0];
    await expect(entregada).resolves.toBeUndefined();
    const linea = errSpy.mock.calls.map((c) => String(c[0])).find((l) => l.includes("cache.revalidate_failed"));
    expect(JSON.parse(linea)).toMatchObject({ event: "cache.revalidate_failed", key, message: "Request to Notion API has timed out" });
    // `ms` es lo que distingue, tras el deploy, un proceso congelado (minutos)
    // de un Notion lento de verdad (≈ 60 000): tiene que viajar con el evento.
    expect(typeof JSON.parse(linea).ms).toBe("number");
    expect(JSON.parse(linea).ms).toBeGreaterThanOrEqual(0);
    errSpy.mockRestore();
  });

  it("fuera de Vercel (waitUntil lanza) se sirve lo stale igual y la revalidacion se completa", async () => {
    _waitUntil.mockImplementation(() => { throw new Error("no request context"); });
    const key = nuevaKey();
    let n = 0;
    const fn = vi.fn(async () => ({ v: ++n }));
    await cachedStatus(key, 60_000, fn);
    clearCached(key);
    expect(await cachedStatus(key, 60_000, fn)).toEqual({ data: { v: 1 }, status: "stale" });
    await new Promise((r) => setTimeout(r, 5));
    expect(await cachedStatus(key, 60_000, fn)).toEqual({ data: { v: 2 }, status: "hit" });
  });
});

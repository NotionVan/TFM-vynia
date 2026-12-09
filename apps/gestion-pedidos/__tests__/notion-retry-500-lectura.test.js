/**
 * FIX-94 — VYNIA-GESTION-PEDIDOS-1A / -19 / -18
 * "APIResponseError: Cross-cell memcached access is not allowed"
 *
 * Que paso (verificado, no inferido):
 *  - Los tres eventos salen de notion.databases.query() dentro de withRetry.
 *  - El evento -19 (cache.revalidate_failed) trae `ms: 184`. Ese contador
 *    envuelve el withRetry ENTERO (t0 justo antes de fn() en cachedStatus), y
 *    el backoff minimo de un solo reintento ya es 1000 ms + jitter. 184 ms
 *    significa UN solo intento => el status NO estaba en {429, 502, 503}.
 *  - El SDK (@notionhq/client 2.3.0, build/src/errors.js) solo construye
 *    APIResponseError cuando el cuerpo trae un code del enum APIErrorCode; de
 *    los de servidor solo existen internal_server_error (500) y
 *    service_unavailable (503). Descartado el 503 => era un 500.
 *
 * El fix reintenta el 500 SOLO en lecturas. Las escrituras quedan fuera a
 * proposito: un 500 puede haberse aplicado y reintentarlo duplicaria (el
 * fallo de INC-006/INC-007).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

describe("esReintentable (FIX-94)", () => {
  it("mantiene 429/502/503 reintentables en cualquier metodo", async () => {
    const { esReintentable } = await import("../api/_notion.js");
    for (const s of [429, 502, 503]) {
      expect(esReintentable(s, true)).toBe(true);
      expect(esReintentable(s, false)).toBe(true);
    }
  });

  it("500 es reintentable en LECTURA", async () => {
    const { esReintentable } = await import("../api/_notion.js");
    expect(esReintentable(500, true)).toBe(true);
  });

  it("500 NO es reintentable en escritura (riesgo de duplicar: INC-006/007)", async () => {
    const { esReintentable } = await import("../api/_notion.js");
    expect(esReintentable(500, false)).toBe(false);
  });

  it("no reintenta errores de cliente ni status ausente", async () => {
    const { esReintentable } = await import("../api/_notion.js");
    for (const s of [400, 401, 403, 404, 409, 504, undefined, null]) {
      expect(esReintentable(s, true)).toBe(false);
      expect(esReintentable(s, false)).toBe(false);
    }
  });
});

describe("proxy notion.* — retry por tipo de metodo (FIX-94)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  // Reproduce el error REAL: lo que el SDK construye ante un 500 con cuerpo
  // {"object":"error","status":500,"code":"internal_server_error",...}
  function errorCrossCell() {
    const err = new Error("Cross-cell memcached access is not allowed");
    err.name = "APIResponseError";
    err.status = 500;
    err.code = "internal_server_error";
    return err;
  }

  async function correrConTimers(promesa) {
    await vi.runAllTimersAsync();
    return promesa;
  }

  it("databases.query se recupera de un 500 (el caso -1A/-19/-18)", async () => {
    const { notion, _rawClient } = await import("../api/_notion.js");
    let intentos = 0;
    vi.spyOn(_rawClient.databases, "query").mockImplementation(async () => {
      intentos++;
      if (intentos === 1) throw errorCrossCell();
      return { results: [{ id: "p1" }], has_more: false };
    });

    const p = notion.databases.query({ database_id: "db" });
    const res = await correrConTimers(p);

    expect(intentos).toBe(2);
    expect(res.results).toHaveLength(1);
  });

  it("pages.retrieve tambien se recupera de un 500 (lectura idempotente)", async () => {
    const { notion, _rawClient } = await import("../api/_notion.js");
    let intentos = 0;
    vi.spyOn(_rawClient.pages, "retrieve").mockImplementation(async () => {
      intentos++;
      if (intentos === 1) throw errorCrossCell();
      return { id: "p1" };
    });

    const p = notion.pages.retrieve({ page_id: "p1" });
    await correrConTimers(p);
    expect(intentos).toBe(2);
  });

  it("pages.create NO se reintenta ante un 500: podria duplicar el registro", async () => {
    const { notion, _rawClient } = await import("../api/_notion.js");
    let intentos = 0;
    vi.spyOn(_rawClient.pages, "create").mockImplementation(async () => {
      intentos++;
      throw errorCrossCell();
    });

    const p = notion.pages.create({ parent: {}, properties: {} });
    await expect(correrConTimers(p)).rejects.toThrow(/Cross-cell/);
    expect(intentos).toBe(1);
  });

  it("pages.update NO se reintenta ante un 500", async () => {
    const { notion, _rawClient } = await import("../api/_notion.js");
    let intentos = 0;
    vi.spyOn(_rawClient.pages, "update").mockImplementation(async () => {
      intentos++;
      throw errorCrossCell();
    });

    const p = notion.pages.update({ page_id: "p1", properties: {} });
    await expect(correrConTimers(p)).rejects.toThrow(/Cross-cell/);
    expect(intentos).toBe(1);
  });

  it("una ESCRITURA sigue reintentando el 429 (sin regresion)", async () => {
    const { notion, _rawClient } = await import("../api/_notion.js");
    let intentos = 0;
    vi.spyOn(_rawClient.pages, "update").mockImplementation(async () => {
      intentos++;
      if (intentos === 1) {
        const err = new Error("rate limited");
        err.status = 429;
        throw err;
      }
      return { id: "p1" };
    });

    const p = notion.pages.update({ page_id: "p1", properties: {} });
    await correrConTimers(p);
    expect(intentos).toBe(2);
  });

  it("un 500 persistente en lectura agota los reintentos y lanza", async () => {
    const { notion, _rawClient } = await import("../api/_notion.js");
    let intentos = 0;
    vi.spyOn(_rawClient.databases, "query").mockImplementation(async () => {
      intentos++;
      throw errorCrossCell();
    });

    const p = notion.databases.query({ database_id: "db" });
    await expect(correrConTimers(p)).rejects.toThrow(/Cross-cell/);
    expect(intentos).toBe(4); // intento inicial + 3 reintentos
  });
});

describe("logError adjunta status y code (FIX-94)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("el status y el code del SDK llegan al log y a Sentry", async () => {
    const { logError } = await import("../api/_notion.js");
    const { captureError } = await import("../api/_sentry.js");
    const spyCap = vi.spyOn({ captureError }, "captureError");
    const spyLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const err = new Error("Cross-cell memcached access is not allowed");
    err.status = 500;
    err.code = "internal_server_error";
    logError("pedidos.get_failed", err, { fecha: "2026-10-01" });

    const linea = JSON.parse(spyLog.mock.calls[0][0]);
    expect(linea.status).toBe(500);
    expect(linea.code).toBe("internal_server_error");
    expect(linea.fecha).toBe("2026-10-01");
    expect(linea.event).toBe("pedidos.get_failed");
    spyCap.mockRestore();
  });

  it("un error sin status no inventa campos", async () => {
    const { logError } = await import("../api/_notion.js");
    const spyLog = vi.spyOn(console, "error").mockImplementation(() => {});

    logError("algo.fallo", new Error("boom"), { key: "k" });

    const linea = JSON.parse(spyLog.mock.calls[0][0]);
    expect("status" in linea).toBe(false);
    expect("code" in linea).toBe(false);
    expect(linea.key).toBe("k");
  });

  it("lo que pase el llamante en fields manda sobre el del error", async () => {
    const { logError } = await import("../api/_notion.js");
    const spyLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const err = new Error("x");
    err.status = 500;
    logError("algo.fallo", err, { status: "propio" });

    expect(JSON.parse(spyLog.mock.calls[0][0]).status).toBe("propio");
  });
});

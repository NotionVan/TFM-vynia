import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

// `verifyAuth` se ejercita de verdad: se mockea solo el SDK de Supabase, no
// nuestro modulo. Asi los mensajes y los status salen del codigo real.
const mockGetUser = vi.hoisted(() => vi.fn());
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: (...a) => mockGetUser(...a) } })),
}));
process.env.SUPABASE_URL = "https://test.supabase.co";
process.env.SUPABASE_SECRET_KEY = "sb_secret_test_dummy";
const { verifyAuth } = await import("../api/_auth.js");

// ─── PERF-23/24: arranque en frio del backend + camino del arranque del front ───
//
// El cambio de fondo es que `@sentry/node` pasa de import ESTATICO a dinamico:
// son 695 modulos que pagaban las 13 lambdas en cada arranque en frio. La
// contrapartida es que la captura se vuelve asincrona, y eso pone en riesgo el
// unico sitio donde la entrega SI es critica: `/fallo` responde "recibido" a
// Elena y acto seguido flushea. Si el flush no espera al import en vuelo, el
// reporte se pierde en silencio — que es justo el modo de fallo que este
// proyecto mas castiga.

const src = (rel) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

// ─── 1. flushSentry espera a las capturas en vuelo ───

// El SDK se resuelve cuando el test lo decida: asi se reproduce el instante
// exacto del arranque en frio en el que el import aun no ha terminado. El mock
// se rehace en cada test (`resetModules` + `doMock`) porque la factory solo se
// evalua una vez por registro de modulos.
function montarSdkDiferido() {
  const orden = [];
  const captureMessage = vi.fn();
  let abrir;
  const puerta = new Promise((r) => { abrir = r; });
  vi.doMock("@sentry/node", async () => {
    await puerta;
    return {
      init: () => { orden.push("init"); },
      captureException: vi.fn(),
      captureMessage: (...a) => { orden.push("captureMessage"); return captureMessage(...a); },
      flush: async () => { orden.push("flush"); return true; },
    };
  });
  return { orden, captureMessage, abrir: () => abrir() };
}

async function conSentryActivo(fn) {
  const prevVitest = process.env.VITEST;
  const prevNodeEnv = process.env.NODE_ENV;
  delete process.env.VITEST;
  process.env.NODE_ENV = "production";
  const mod = await import("../api/_sentry.js");
  mod._resetForTests();
  try {
    return await fn(mod);
  } finally {
    process.env.VITEST = prevVitest ?? "true";
    process.env.NODE_ENV = prevNodeEnv;
    mod._resetForTests();
  }
}

beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.doUnmock("@sentry/node"); });

describe("flushSentry espera al import en vuelo (el /fallo de Elena)", () => {
  it("con el SDK aun cargando, la captura sale ANTES del flush", async () => {
    const sdk = montarSdkDiferido();
    await conSentryActivo(async (mod) => {
      // Se lanza la captura sin await, como hace el handler real, y se pide el
      // flush de inmediato: el SDK todavia no existe.
      const captura = mod.captureHumanReport({ nombre: "Elena", texto: "el PDF sale vacío", chatId: -1, messageId: 77 });
      const flush = mod.flushSentry();

      await Promise.resolve();
      expect(sdk.orden).toEqual([]); // nada ha salido todavia
      sdk.abrir();

      await expect(captura).resolves.toBe(true);
      await expect(flush).resolves.toBe(true);

      // Sin la espera, el flush habria devuelto false por `_inited === null` y
      // el reporte se habria quedado en el aire mientras el bot responde
      // "recibido".
      expect(sdk.orden).toEqual(["init", "captureMessage", "flush"]);
      expect(sdk.captureMessage).toHaveBeenCalledOnce();
    });
  });

  it("varias capturas en vuelo: el flush es lo ultimo que ocurre", async () => {
    const sdk = montarSdkDiferido();
    await conSentryActivo(async (mod) => {
      const a = mod.captureHumanReport({ nombre: "Javi", texto: "uno", chatId: -1, messageId: 1 });
      const b = mod.captureError("pedidos.roto", new Error("dos"));
      const flush = mod.flushSentry();
      sdk.abrir();
      await Promise.all([a, b, flush]);
      expect(sdk.captureMessage).toHaveBeenCalledOnce();
      expect(sdk.orden[sdk.orden.length - 1]).toBe("flush");
    });
  });

  it("sin capturas pendientes y sin init previo devuelve false, sin lanzar", async () => {
    const sdk = montarSdkDiferido();
    sdk.abrir();
    await conSentryActivo(async (mod) => {
      await expect(mod.flushSentry()).resolves.toBe(false);
    });
  });

  it("si el SDK no se puede cargar, capturar y flushear degradan sin lanzar", async () => {
    vi.doMock("@sentry/node", () => { throw new Error("modulo roto"); });
    await conSentryActivo(async (mod) => {
      await expect(mod.captureError("x", new Error("y"))).resolves.toBe(false);
      await expect(mod.flushSentry()).resolves.toBe(false);
    });
  });
});

// ─── 2. Contratos: que nadie devuelva el SDK al import estatico ───

describe("contrato — el SDK de Sentry se carga de forma perezosa", () => {
  const SENTRY = src("api/_sentry.js");

  it("NO hay import estatico de @sentry/node (costaba 200-700 ms en 13 lambdas)", () => {
    expect(SENTRY).not.toMatch(/^import\s+.*from\s+["']@sentry\/node["']/m);
    expect(SENTRY).toMatch(/import\(\s*["']@sentry\/node["']\s*\)/);
  });

  it("@vercel/functions SI es estatico: waitUntil tiene que existir en la PRIMERA captura", () => {
    // 11 ms frente a los 324 de Sentry. Con carga diferida, `waitUntil` valia
    // null justo en la captura de un proceso frio y el error se perdia — los 8
    // endpoints interactivos no hacen flushSentry (auditoría 7-sep, A1/G-2).
    expect(SENTRY).toMatch(/^import\s*\{\s*waitUntil\s*\}\s*from\s*["']@vercel\/functions["']/m);
    expect(SENTRY).not.toMatch(/import\(\s*["']@vercel\/functions["']\s*\)/);
    expect(SENTRY).toMatch(/try\s*\{\s*waitUntil\(p\);/);
  });

  it("flushSentry espera a las capturas pendientes antes de flushear", () => {
    const i = SENTRY.indexOf("export async function flushSentry");
    const cuerpo = SENTRY.slice(i, i + 900);
    expect(cuerpo).toMatch(/Promise\.allSettled\(\[\.\.\._pendientes\]\)/);
    // Con tope de tiempo: un import atascado no puede dejar a Elena sin
    // respuesta en /fallo (auditoría 7-sep, hallazgo G-3).
    expect(cuerpo).toMatch(/Promise\.race\(/);
    expect(cuerpo).toMatch(/setTimeout\(r, timeoutMs\)/);
    // El orden importa: esperar DESPUES del early-return no serviria de nada.
    expect(cuerpo.indexOf("_pendientes")).toBeLessThan(cuerpo.indexOf("_inited !== true"));
  });

  it("_resetForTests limpia tambien el modulo y la promesa cacheados", () => {
    const i = SENTRY.indexOf("export function _resetForTests");
    const cuerpo = SENTRY.slice(i, i + 300);
    for (const campo of ["_inited", "_sdk", "_sdkPromise", "_pendientes"]) {
      expect(cuerpo).toContain(campo);
    }
  });

  it("logError protege la llamada asincrona: no puede lanzar desde dentro del catch", () => {
    // Un `.catch()` directo sobre el retorno reventaria con TypeError si
    // alguien mockea captureError devolviendo undefined — y estaria lanzando
    // desde el manejador de errores.
    expect(src("api/_notion.js")).toMatch(/Promise\.resolve\(captureError\([^)]*\)\)\.catch\(/);
  });

  it("el handler de /fallo espera a la captura antes de responder", () => {
    expect(src("api/telegram-webhook.js")).toMatch(/await captureHumanReport\(/);
  });
});

// ─── 2b. La tasa de fríos no se puede inflar ───

describe("contrato — marcarInvocacion va antes de bifurcar por método/ruta", () => {
  it.each(["api/pedidos.js", "api/produccion.js"])("%s la marca en el handler, no dentro de una rama", (rel) => {
    const código = src(rel);
    const iHandler = código.indexOf("async function handler(");
    const iMarca = código.indexOf("marcarInvocacion()", iHandler);
    const iBifurca = código.indexOf('req.method ===', iHandler);
    expect(iHandler).toBeGreaterThan(-1);
    // `_procesoFrio` es de módulo y se consume UNA vez: si la primera petición
    // a una lambda fría entra por una rama que no la marca (un POST, un
    // `?rango=`), el siguiente GET —ya caliente— se reporta `cold;desc=1` y la
    // métrica con la que se valida PERF-23 sale inflada.
    expect(iMarca).toBeGreaterThan(-1);
    expect(iMarca).toBeLessThan(iBifurca);
  });

  it("no queda ninguna llamada suelta dentro de los sub-handlers", () => {
    for (const rel of ["api/pedidos.js", "api/produccion.js"]) {
      expect(src(rel).match(/marcarInvocacion\(\)/g)).toHaveLength(1);
    }
  });
});

// ─── 3. Prefetch de pedidos en el arranque ───

describe("contrato — la peticion de pedidos se adelanta al montaje de React", () => {
  const MAIN = src("main.jsx");

  it("sale antes de createRoot", () => {
    expect(MAIN.indexOf("loadPedidosByDate")).toBeLessThan(MAIN.indexOf("createRoot"));
  });

  it("pasa por getSession(), NO por el token crudo de localStorage", () => {
    // getSession refresca el token cuando le quedan <90 s. El token guardado de
    // la tarde anterior esta caducado por la mañana: el atajo daria 401 y el
    // 401 dispara signOut().
    expect(MAIN).toMatch(/supabase\.auth\.getSession\(\)/);
    expect(MAIN).not.toMatch(/localStorage\.getItem/);
  });

  it("solo pide datos si hay sesion, y nunca deja una promesa sin manejar", () => {
    const i = MAIN.indexOf("supabase.auth.getSession()");
    const bloque = MAIN.slice(i, MAIN.indexOf("createRoot"));
    expect(bloque).toMatch(/if\s*\(\s*data\?\.session\s*\)/);
    expect(bloque).toMatch(/loadPedidosByDate\(.*\)\.catch\(/); // FIX-70
    expect(bloque).toMatch(/\.catch\(\s*\(\)\s*=>\s*\{\s*\}\s*\)\s*;?\s*$/m);
  });
});

// ─── 4. Token rechazado (401) vs servicio de auth caído (503) ───
//
// La primera versión de esto intentaba distinguir los dos casos en el CLIENTE,
// con un regex sobre el mensaje del servidor, y NO funcionaba: `_auth.js`
// devolvía el mismo "Invalid or expired token" en ambos, así que el regex
// casaba siempre y el signOut se disparaba igual. Peor aún, el test que lo
// "blindaba" comprobaba cadenas que no existen en el código («Missing
// authorization header», «Invalid authorization header») y pasaba de milagro.
// Auditoría del 7-sep, hallazgo A2.
//
// Ahora la decisión vive en el servidor, y estos tests la ejercitan de verdad:
// se importan los mensajes del módulo real y se comprueba el STATUS, no una
// cadena escrita a mano.

describe("verifyAuth distingue el token malo del servicio caído", () => {
  it("supabase-js devuelve error de red (sin status) → 503, NO 401", async () => {
    // Esto es lo que hace supabase-js cuando no puede hablar con Supabase:
    // NO lanza, devuelve el fallo en `error`. Era indistinguible de un token
    // caduco, y por eso echaba a la usuaria.
    mockGetUser.mockResolvedValue({
      data: { user: null },
      error: Object.assign(new Error("fetch failed"), { name: "AuthRetryableFetchError" }),
    });
    const r = await verifyAuth({ headers: { authorization: "Bearer loquesea" } });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(503);
  });

  it("Supabase con un 5xx propio → 503", async () => {
    mockGetUser.mockResolvedValue({
      data: { user: null },
      error: Object.assign(new Error("upstream"), { status: 502 }),
    });
    expect((await verifyAuth({ headers: { authorization: "Bearer x" } })).status).toBe(503);
  });

  it("token de verdad rechazado (401 de Supabase) → 401", async () => {
    mockGetUser.mockResolvedValue({
      data: { user: null },
      error: Object.assign(new Error("invalid JWT"), { status: 401 }),
    });
    const r = await verifyAuth({ headers: { authorization: "Bearer caducado" } });
    expect(r.status).toBe(401);
  });

  it("sin error pero sin usuario → 401", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    expect((await verifyAuth({ headers: { authorization: "Bearer x" } })).status).toBe(401);
  });

  it("los 401 que emite _auth.js sin llamar a Supabase siguen siendo 401", async () => {
    // Sin cabecera y con cabecera vacía: no se inventan las cadenas, se
    // comprueba el status y que NO se consultó a Supabase.
    mockGetUser.mockClear();
    expect((await verifyAuth({ headers: {} })).status).toBe(401);
    expect((await verifyAuth({ headers: { authorization: "Bearer " } })).status).toBe(401);
    expect(mockGetUser).not.toHaveBeenCalled();
  });
});

describe("el cliente reacciona al status, no al texto", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.restoreAllMocks());

  async function pedirCon(status, error) {
    const signOut = vi.fn().mockResolvedValue(undefined);
    vi.doMock("../src/lib/supabase.js", () => ({
      supabase: { auth: { signOut } },
      getAuthToken: vi.fn().mockResolvedValue("un-token"),
    }));
    const { notion, invalidateApiCache } = await import("../src/api.js");
    invalidateApiCache();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false, status, json: () => Promise.resolve({ error }),
    }));
    await expect(notion.loadAllPedidos()).rejects.toThrow();
    return signOut;
  }

  it("401 → signOut, sea cual sea el texto del mensaje", async () => {
    expect(await pedirCon(401, "Invalid or expired token")).toHaveBeenCalledOnce();
    vi.resetModules();
    // Un 401 de plataforma, con un cuerpo que no es el nuestro, también echa:
    // quedarse dentro sin sesión válida y sin ofrecer login era peor.
    expect(await pedirCon(401, "Unknown error")).toHaveBeenCalledOnce();
  });

  it("503 (auth caída) → NO signOut: la sesión sobrevive al hipo", async () => {
    expect(await pedirCon(503, "Auth service unavailable")).not.toHaveBeenCalled();
  });

  it("el error se propaga en los dos casos, para que la UI avise", async () => {
    vi.doMock("../src/lib/supabase.js", () => ({
      supabase: { auth: { signOut: vi.fn() } },
      getAuthToken: vi.fn().mockResolvedValue("un-token"),
    }));
    const { notion, invalidateApiCache } = await import("../src/api.js");
    invalidateApiCache();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false, status: 503, json: () => Promise.resolve({ error: "Auth service unavailable" }),
    }));
    await expect(notion.loadAllPedidos()).rejects.toThrow("Auth service unavailable");
  });
});

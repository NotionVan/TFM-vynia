import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");

// ─── Fase 0 de la auditoría UX: instrumentación sin cambio de comportamiento ───
// El plan de fases se decide con estas cifras, así que lo que se mide tiene que
// ser fiable: si `cache;desc=` mintiera o `cold;desc=1` saliera en cada request,
// las conclusiones saldrían torcidas y se atacaría la capa equivocada.

// `vi.mock`/`vi.hoisted` van en el top level a proposito: vitest los eleva aqui
// de todas formas, y desde 4.1 avisa de que declararlos dentro de un `describe`
// (donde estaban) sera un ERROR en una version futura.
const track = vi.hoisted(() => vi.fn());
vi.mock("@vercel/analytics", () => ({ track: (...a) => track(...a) }));

const { cached, cachedStatus, serverTiming, marcarInvocacion } = await import("../api/_notion.js");

describe("cachedStatus — distingue hit / stale / miss", () => {
  it("primera llamada es miss y ejecuta el trabajo", async () => {
    const fn = vi.fn(async () => "datos");
    const r = await cachedStatus(`k-miss-${Math.random()}`, 10000, fn);
    expect(r.status).toBe("miss");
    expect(r.data).toBe("datos");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("segunda llamada dentro del TTL es hit y NO reejecuta", async () => {
    const key = `k-hit-${Math.random()}`;
    const fn = vi.fn(async () => "datos");
    await cachedStatus(key, 10000, fn);
    const r = await cachedStatus(key, 10000, fn);
    expect(r.status).toBe("hit");
    expect(r.data).toBe("datos");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("pasado el TTL (pero <2×) devuelve stale al instante y revalida detrás", async () => {
    const key = `k-stale-${Math.random()}`;
    let n = 0;
    const fn = vi.fn(async () => `v${++n}`);
    await cachedStatus(key, 1, fn);          // miss → v1
    await new Promise(r => setTimeout(r, 20)); // age > ttl, < 2×ttl... y también >2×
    const r = await cachedStatus(key, 15, fn);
    expect(r.status).toBe("stale");
    expect(r.data).toBe("v1");               // devuelve lo viejo SIN esperar
  });

  it("`cached` sigue devolviendo solo los datos — regresión de los ~25 call sites", async () => {
    const key = `k-compat-${Math.random()}`;
    const salida = await cached(key, 10000, async () => ({ a: 1 }));
    expect(salida).toEqual({ a: 1 });         // NO un envoltorio {data,status}
    expect(salida.status).toBeUndefined();
  });
});

describe("serverTiming — cabecera del presupuesto de latencia", () => {
  it("incluye cada tramo presente, con total siempre al final", () => {
    const h = serverTiming({ total: 900, auth: 110, notion: 700, cache: "miss", frio: true });
    expect(h).toBe("auth;dur=110, notion;dur=700, cache;desc=miss, cold;desc=1, total;dur=900");
  });

  it("omite los tramos ausentes en vez de emitir null o NaN", () => {
    const h = serverTiming({ total: 40, cache: "hit" });
    expect(h).toBe("cache;desc=hit, total;dur=40");
    expect(h).not.toMatch(/null|NaN|undefined/);
  });

  it("auth=0 se emite (0 ms es un dato, no un campo vacío)", () => {
    expect(serverTiming({ total: 10, auth: 0 })).toContain("auth;dur=0");
  });

  it("sin frío NO emite cold — si no, la tasa de fríos saldría del 100 %", () => {
    expect(serverTiming({ total: 10, frio: false })).not.toContain("cold");
  });
});

describe("marcarInvocacion — tasa de fríos", () => {
  it("solo la PRIMERA invocación del proceso es fría", () => {
    // La primera del proceso puede haberla consumido otro test del fichero:
    // lo que se comprueba es que a partir de una llamada, las siguientes son false.
    marcarInvocacion();
    expect(marcarInvocacion()).toBe(false);
    expect(marcarInvocacion()).toBe(false);
  });
});

describe("withAuth — expone el coste de la auth", () => {
  it("inyecta req.auth.ms sin alterar user ni email", async () => {
    vi.resetModules();
    vi.doMock("@supabase/supabase-js", () => ({
      createClient: () => ({
        auth: { getUser: async () => ({ data: { user: { email: "admin@example.com" } }, error: null }) },
      }),
    }));
    process.env.SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_SECRET_KEY = "sb_secret_x";
    const { withAuth } = await import("../api/_auth.js");

    let visto = null;
    const handler = withAuth(async (req) => { visto = req.auth; });
    await handler({ headers: { authorization: "Bearer tok" }, query: {} }, {
      status: () => ({ json: () => {} }),
    });

    expect(visto.email).toBe("admin@example.com");
    expect(visto.user).toBeTruthy();
    expect(typeof visto.ms).toBe("number");
    expect(visto.ms).toBeGreaterThanOrEqual(0);
    vi.doUnmock("@supabase/supabase-js");
  });
});

describe("contratos de cableado", () => {
  const pedidos = readFileSync(join(ROOT, "api", "pedidos.js"), "utf8");
  const produccion = readFileSync(join(ROOT, "api", "produccion.js"), "utf8");

  for (const [nombre, src] of [["pedidos", pedidos], ["produccion", produccion]]) {
    it(`${nombre}.js emite el desglose, no un total pelado`, () => {
      expect(src).toMatch(/serverTiming\(\{/);
      expect(src).toMatch(/auth:\s*req\.auth\?\.ms/);
      expect(src).toMatch(/notion:\s*notionMs/);
      expect(src).toMatch(/cache:\s*cacheStatus/);
      expect(src).toMatch(/marcarInvocacion\(\)/);
      // El `total;dur=` a secas era lo que había ANTES: no debe quedar rastro.
      expect(src).not.toMatch(/Server-Timing",\s*`total;dur=/);
    });
  }

  it("el frontend marca los cuatro hitos del arranque", () => {
    const marca = (f, hito) =>
      expect(readFileSync(join(ROOT, f), "utf8"), `${f} debe marcar "${hito}"`)
        .toMatch(new RegExp(`marcarPerf\\("${hito}"\\)`));
    marca("main.jsx", "script");
    marca("src/context/AuthContext.jsx", "sesion");
    marca("src/App.jsx", "app");
    marca("src/components/TabPedidos.jsx", "primeraTarjeta");
  });

});

describe("perf.js — waterfall del arranque", () => {
  beforeEach(() => { vi.resetModules(); track.mockClear(); });

  it("envía UN evento al pintar la primera tarjeta, con los tramos", async () => {
    const { marcarPerf } = await import("../src/lib/perf.js");
    marcarPerf("script");
    marcarPerf("sesion");
    marcarPerf("app");
    expect(track).not.toHaveBeenCalled();   // aún no hay tarjeta: nada que contar
    marcarPerf("primeraTarjeta");

    expect(track).toHaveBeenCalledTimes(1);
    const [evento, datos] = track.mock.calls[0];
    expect(evento).toBe("arranque");
    expect(datos).toHaveProperty("tPrimeraTarjeta");
    expect(datos).toHaveProperty("msSesion");
    expect(datos).toHaveProperty("msDatos");
  });

  it("solo manda números — nada identificable de clientes", async () => {
    const { marcarPerf } = await import("../src/lib/perf.js");
    for (const h of ["script", "sesion", "app", "primeraTarjeta"]) marcarPerf(h);
    const [, datos] = track.mock.calls[0];
    for (const [clave, valor] of Object.entries(datos)) {
      expect(["number", "boolean", "string"], `${clave} tiene tipo raro`).toContain(typeof valor);
      // los únicos strings permitidos son el estado de caché (hit/stale/miss)
      if (typeof valor === "string") expect(["hit", "stale", "miss", ""]).toContain(valor);
    }
  });

  it("es idempotente: repetir un hito no falsea el waterfall ni duplica el evento", async () => {
    const { marcarPerf } = await import("../src/lib/perf.js");
    for (const h of ["script", "sesion", "app", "primeraTarjeta"]) marcarPerf(h);
    const primera = track.mock.calls[0][1].tPrimeraTarjeta;
    marcarPerf("primeraTarjeta");
    marcarPerf("script");
    expect(track).toHaveBeenCalledTimes(1);
    expect(track.mock.calls[0][1].tPrimeraTarjeta).toBe(primera);
  });

  it("NUNCA lanza aunque Analytics falle — no puede tumbar el arranque", async () => {
    track.mockImplementation(() => { throw new Error("analytics caído"); });
    const { marcarPerf } = await import("../src/lib/perf.js");
    expect(() => {
      for (const h of ["script", "sesion", "app", "primeraTarjeta"]) marcarPerf(h);
    }).not.toThrow();
  });
});

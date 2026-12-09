import { describe, it, expect, vi } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const leer = (f) => readFileSync(join(ROOT, f), "utf8");
const pesa = (f) => statSync(join(ROOT, f)).size;

// ─── PERF-19: adelgazar el arranque ───
// El 83 % del peso del arranque eran dos logos de 8087 y 5316 px que se pintan
// a 56 y 60. Estos tests existen para que no vuelvan a colarse.

describe("los PNG no vuelven a engordar", () => {
  const LIMITE = 60 * 1024; // ninguno de estos logos tiene por qué pasar de 60 KB

  for (const f of [
    "public/logo-loader.png",          // se pinta a 56, 32 y 16
    "public/logo-vynia-redondo.png",   // se pinta a 60 y a 80
    "public/logovynia2_azul.png",      // /seguimiento, se pinta a 120
  ]) {
    it(`${f} pesa menos de 60 KB`, () => {
      expect(pesa(f), `${f} se ha vuelto a exportar sin redimensionar`).toBeLessThan(LIMITE);
    });
  }
});

describe("caché de los assets estáticos", () => {
  const v = JSON.parse(leer("deploy/vercel.example.json"));
  const fuentes = v.headers.map((h) => h.source);
  const idxPng = fuentes.findIndex((s) => s.includes("png"));

  it("los PNG y woff2 se cachean largo pero SIN immutable: su nombre no lleva hash", () => {
    // La primera version de esto pedia `immutable` a un año, igual que
    // /assets/. Pero /assets/ puede permitirselo porque Vite hashea el nombre
    // en cada build; estos ficheros tienen ruta FIJA (/logo-loader.png,
    // /fonts/roboto-condensed-var-latin.woff2...). Con `immutable` el
    // navegador no revalida ni al recargar, asi que el dia que se cambie un
    // logo quien lo tenga cacheado veria el viejo hasta un año, sin palanca
    // para invalidarlo — incluido el que ven los clientes en /seguimiento.
    // Auditoría 7-sep, hallazgo A4/G-5.
    const regla = v.headers[idxPng];
    expect(regla).toBeTruthy();
    const cc = regla.headers.find((h) => h.key === "Cache-Control");
    expect(cc.value).not.toContain("immutable");
    expect(cc.value).toMatch(/max-age=\d{5,}/);          // sigue siendo caché larga
    expect(cc.value).toContain("stale-while-revalidate"); // y se refresca sola
  });

  it("/assets/ SI conserva immutable, porque ahi el nombre lleva hash", () => {
    const assets = v.headers.find((h) => h.source.includes("/assets/"));
    expect(assets).toBeTruthy();
    expect(assets.headers.find((h) => h.key === "Cache-Control").value).toContain("immutable");
  });

  it("la regla va ANTES del catch-all, o no se aplicaría", () => {
    const idxCatchAll = fuentes.indexOf("/(.*)");
    expect(idxPng).toBeGreaterThan(-1);
    expect(idxPng).toBeLessThan(idxCatchAll);
  });
});

describe("la fuente se sirve desde nuestro origen", () => {
  it("la CSP permite font-src 'self'", () => {
    const v = JSON.parse(leer("deploy/vercel.example.json"));
    const csp = v.headers.find((h) => h.source === "/(.*)")
      .headers.find((h) => h.key === "Content-Security-Policy").value;
    expect(csp).toContain("font-src 'self'");
  });

  it("index.html ya no pide la fuente a Google — su propia CSP la bloqueaba", () => {
    const html = leer("index.html");
    expect(html).not.toContain("fonts.googleapis.com");
    expect(html).not.toContain("fonts.gstatic.com");
  });

  it("index.html precarga el woff2, para que no se vea el cambio de tipografía", () => {
    const html = leer("index.html");
    expect(html).toMatch(/rel="preload"[^>]*roboto-condensed[^>]*as="font"/);
    expect(html).toContain("crossorigin");
  });

  it("global.css declara la fuente variable con swap y el rango de pesos", () => {
    const css = leer("src/styles/global.css");
    expect(css).toContain("@font-face");
    expect(css).toContain("roboto-condensed-var-latin.woff2");
    expect(css).toContain("font-display: swap");
    // Variable: un solo fichero cubre 500/600/700/800, los cuatro que usa la app.
    expect(css).toMatch(/font-weight:\s*100 900/);
  });

  it("el fichero de la fuente existe y es un woff2 de verdad", () => {
    const buf = readFileSync(join(ROOT, "public/fonts/roboto-condensed-var-latin.woff2"));
    expect(buf.subarray(0, 4).toString("latin1")).toBe("wOF2");
    expect(buf.length).toBeLessThan(80 * 1024);
  });
});

describe("el catálogo deja de ser una tercera ola secuencial", () => {
  for (const [f, nombre] of [
    ["api/produccion.js", "produccion"],
    ["api/registros.js", "registros"],
  ]) {
    it(`${nombre} lanza loadCatalog en paralelo, no tras el bucle de registros`, () => {
      const src = leer(f);
      expect(src).toMatch(/const catalogo\w* = loadCatalog\(\);/);
      // La forma vieja bloqueaba hasta terminar los registros.
      expect(src).not.toMatch(/makeProductNameResolver\(await loadCatalog\(\)\)/);
    });

    it(`${nombre} ya NO duplica el guard de catálogo vacío (FIX-85: vive en loadCatalog)`, () => {
      expect(leer(f)).not.toContain('logError("catalogo.vacio"');
    });
  }

  it("el guard de catálogo vacío vive UNA vez, dentro de loadCatalog (FIX-85: cubre a los 10 llamantes)", () => {
    const src = leer("api/_notion.js");
    const fn = src.slice(src.indexOf("export async function loadCatalog"));
    expect(fn).toContain('logError("catalogo.vacio"');
    // Dentro del callback de cached(): avisa por fetch frío, no por hit de caché.
    expect(fn.indexOf('logError("catalogo.vacio"')).toBeLessThan(fn.indexOf("result.sort("));
  });

  it("el rechazo del catálogo no queda sin manejar si el handler sale antes", () => {
    // Sin esto, un `return` temprano dejaría una promesa rechazada suelta.
    expect(leer("api/produccion.js")).toMatch(/catalogo\w*P\.catch\(\(\) => \{\}\)/);
    expect(leer("api/registros.js")).toMatch(/catalogo\w*P\.catch\(\(\) => \{\}\)/);
  });
});

describe("comportamiento: el catálogo se solapa con los registros", () => {
  it("dos esperas de 100 ms en paralelo tardan ~100 ms, no ~200", async () => {
    const lento = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));
    const t0 = Date.now();
    // Misma forma que el código: lanzar antes, await después.
    const catalogoP = lento(100, ["Brownie"]);
    catalogoP.catch(() => {});
    await lento(100, "registros");
    const catalogo = await catalogoP;
    const total = Date.now() - t0;

    expect(catalogo).toEqual(["Brownie"]);
    expect(total, "el catálogo no se está solapando").toBeLessThan(180);
  });
});

describe("quick-wins de render", () => {
  it("el base64 del logo grande ya no viaja en el bundle", () => {
    expect(leer("src/constants/brand.js")).not.toContain("VYNIA_LOGO_MD");
    for (const f of ["src/components/TabPedidos.jsx", "src/components/LoginScreen.jsx"]) {
      expect(leer(f)).not.toContain("VYNIA_LOGO_MD");
    }
  });

  it("VYNIA_LOGO (el pequeño) SÍ se queda inline: es el primer pintado", () => {
    // Convertirlo en fichero añadiría una ida y vuelta de red en el spinner
    // del AuthGate, que es lo más temprano que se pinta.
    expect(leer("src/constants/brand.js")).toContain("VYNIA_LOGO");
    expect(leer("src/App.jsx")).toContain("VYNIA_LOGO");
  });

  it("las fechas de build se calculan una vez, fuera del render", () => {
    const app = leer("src/App.jsx");
    expect(app).toMatch(/^const FECHA_BUILD_CORTA = /m);
    expect(app).toMatch(/^const FECHA_BUILD_LARGA = /m);
    // Dentro del componente ya no se construye un Intl.DateTimeFormat por render.
    expect(app).not.toMatch(/\{new Date\(__APP_BUILD_DATE__\)\.toLocaleDateString/);
  });

  it("la fecha de impresión NO se congela: usa new Date() en cada render", () => {
    // Memoizarla con [] dejaría el listado impreso con la fecha del primer render.
    expect(leer("src/App.jsx")).toMatch(/\{new Date\(\)\.toLocaleDateString/);
  });

  it("el scroll solo vuelve arriba cuando cambia lo que se está mirando", () => {
    const src = leer("src/components/TabPedidos.jsx");
    expect(src).toMatch(/setRenderLimit\(30\); \}, \[filtro, filtroFecha, busqueda\]\)/);
    // La forma vieja dependía de la identidad del array: cualquier refresco de
    // fondo reiniciaba el scroll.
    expect(src).not.toMatch(/setRenderLimit\(30\); \}, \[pedidosMostrados\]\)/);
  });
});

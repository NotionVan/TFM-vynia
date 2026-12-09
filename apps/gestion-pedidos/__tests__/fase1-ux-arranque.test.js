import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const leer = (f) => readFileSync(join(ROOT, f), "utf8");

// ─── Fase 1 de la auditoría UX: la espera deja de bloquear la app ───
// El overlay global tapaba la pantalla entera en el arranque, al cambiar de
// fecha, al recargar y al guardar productos, y además esperaba a Producción
// aunque no se estuviera mirando.

// Top level a proposito (ver nota en instrumentacion-fase0.test.js): vitest
// eleva estas dos llamadas aunque se escriban dentro de un `describe`, y desde
// 4.1 avisa de que hacerlo sera un ERROR en una version futura.
const api = vi.hoisted(() => ({ loadPedidosByDate: vi.fn() }));
vi.mock("../src/api.js", () => ({
  notion: api,
  invalidateApiCache: vi.fn(),
  invalidatePedidosCache: vi.fn(),
}));

const useRetardo = (await import("../src/hooks/useRetardo.js")).default;

describe("useRetardo — nada de indicadores que parpadean", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("no muestra nada si la carga termina antes del umbral", () => {
    const { result, rerender } = renderHook(({ a }) => useRetardo(a, 150), {
      initialProps: { a: true },
    });
    expect(result.current).toBe(false);
    act(() => { vi.advanceTimersByTime(90); });   // respuesta rápida de caché
    rerender({ a: false });
    act(() => { vi.advanceTimersByTime(500); });
    expect(result.current).toBe(false);           // jamás llegó a verse
  });

  it("lo muestra cuando la espera es real", () => {
    const { result } = renderHook(() => useRetardo(true, 150));
    expect(result.current).toBe(false);
    act(() => { vi.advanceTimersByTime(160); });
    expect(result.current).toBe(true);
  });

  it("se apaga en cuanto termina la carga", () => {
    const { result, rerender } = renderHook(({ a }) => useRetardo(a, 150), {
      initialProps: { a: true },
    });
    act(() => { vi.advanceTimersByTime(200); });
    expect(result.current).toBe(true);
    rerender({ a: false });
    expect(result.current).toBe(false);
  });
});

describe("carga inicial — la lista ya no espera a Producción", () => {
  const app = leer("src/App.jsx");

  it("el efecto de arranque solo pide pedidos", () => {
    expect(app).toMatch(/useEffect\(\(\) => \{ ped\.loadPedidos\(\); \}, \[apiMode\]\)/);
    // La forma antigua pedía las dos cosas a la vez.
    expect(app).not.toMatch(/ped\.loadPedidos\(\);\s*prod\.loadProduccion\(\);/);
  });

  it("Producción se precarga en idle, no en el camino crítico", () => {
    expect(app).toMatch(/requestIdleCallback/);
    expect(app).toMatch(/prod\.loadProduccion\(\)/);
  });

  it("no se precarga si ya hay datos o hay una carga en vuelo", () => {
    expect(app).toMatch(/prod\.produccionData\.length > 0 \|\| prod\.produccionLoading\) return/);
  });
});

describe("overlay — solo cuando no hay nada que enseñar", () => {
  const app = leer("src/App.jsx");

  it("bloquea únicamente en la primera carga, sin pedidos previos", () => {
    expect(app).toMatch(/const primeraCarga = ped\.pedidosLoading && ped\.pedidos\.length === 0/);
    expect(app).toMatch(/\{primeraCarga && \(/);
  });

  it("con datos en pantalla usa la barra fina y con retardo", () => {
    expect(app).toMatch(/const recargando = useRetardo\(ped\.pedidosLoading && ped\.pedidos\.length > 0\)/);
    expect(app).toMatch(/\{recargando && \(/);
  });

  it("ya no existe el overlay global que dependía de Producción", () => {
    expect(app).not.toMatch(/const loading = ped\.pedidosLoading \|\| prod\.produccionLoading/);
  });

  it("el overlay que queda no desenfoca — pintar un fondo vacío no aporta", () => {
    const bloque = app.slice(app.indexOf("{primeraCarga && ("), app.indexOf("{recargando && ("));
    expect(bloque).not.toMatch(/backdropFilter/);
  });
});

describe("Producción no miente mientras carga", () => {
  const tab = leer("src/components/TabProduccion.jsx");

  it("cargando y sin datos muestra skeleton, no «no hay producción»", () => {
    expect(tab).toMatch(/produccionLoading && produccionData\.length === 0/);
    const i = tab.indexOf("produccionLoading && produccionData.length === 0");
    const j = tab.indexOf("No hay producci");
    expect(i).toBeGreaterThan(-1);
    expect(i).toBeLessThan(j); // el estado de carga se evalúa ANTES que el vacío
  });
});

describe("IntersectionObserver — deja de recrearse en cada render", () => {
  it("tiene array de dependencias acotado", () => {
    const src = leer("src/components/TabPedidos.jsx");
    expect(src).toMatch(/return \(\) => obs\.disconnect\(\);[\s\S]{0,400}?\}, \[pedidosMostrados\.length, renderLimit\]\)/);
  });
});

describe("toast — solo cuando la usuaria pide la recarga", () => {
  const montar = async () => {
    const usePedidos = (await import("../src/hooks/usePedidos.js")).default;
    const notify = vi.fn();
    const { result } = renderHook(() => usePedidos({ apiMode: "live", notify }));
    return { result, notify };
  };

  beforeEach(() => { vi.clearAllMocks(); api.loadPedidosByDate.mockResolvedValue([]); });

  it("la carga normal (arranque, cambio de fecha) NO lanza toast", async () => {
    const { result, notify } = await montar();
    await act(async () => { await result.current.loadPedidos("2026-09-07"); });
    expect(notify).not.toHaveBeenCalled();
  });

  it("con avisar:true sí lo lanza — es la recarga manual", async () => {
    api.loadPedidosByDate.mockResolvedValue([{ id: "1", titulo: "Pedido Ana" }]);
    const { result, notify } = await montar();
    await act(async () => { await result.current.loadPedidos("2026-09-07", { avisar: true }); });
    expect(notify).toHaveBeenCalledWith("ok", "1 pedido cargado");
  });

  it("los errores se avisan SIEMPRE, aunque no se haya pedido aviso", async () => {
    api.loadPedidosByDate.mockRejectedValue(new Error("Notion 500"));
    const { result, notify } = await montar();
    await act(async () => { await result.current.loadPedidos("2026-09-07"); });
    expect(notify).toHaveBeenCalledWith("err", expect.stringContaining("Error cargando"));
  });

  it("el botón «Recargar pedidos» sí pide el aviso", () => {
    expect(leer("src/App.jsx")).toMatch(/Recargar pedidos[\s\S]{0,160}avisar: true/);
  });
});

describe("AuthGate — un solo indicador de espera", () => {
  const app = leer("src/App.jsx");

  it("con sesión guardada pinta la silueta de la app en vez del logo girando", () => {
    expect(app).toMatch(/if \(haySesionGuardada\(\)\) return <AppSkeleton \/>/);
  });

  it("sin sesión guardada conserva el spinner — lo que viene es el login", () => {
    expect(app).toMatch(/animation: "logoSpin/);
  });

  it("leer localStorage no puede romper el arranque (Safari en privado lanza)", () => {
    const i = app.indexOf("function haySesionGuardada");
    const fn = app.slice(i, i + 600);
    expect(fn).toMatch(/try \{/);
    expect(fn).toMatch(/\} catch \{/);
  });

  it("solo comprueba la existencia de la clave, no autentica con ella", () => {
    const i = app.indexOf("function haySesionGuardada");
    const fn = app.slice(i, i + 600);
    expect(fn).toMatch(/startsWith\("sb-"\)/);
    expect(fn).toMatch(/return true/);
    // No debe leer, parsear ni fiarse del contenido del token.
    expect(fn).not.toMatch(/JSON\.parse|access_token/);
  });
});

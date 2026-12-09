// TEST-82 (hallazgo 7): las piezas pequeñas de la UI que no tenian NINGUN
// test — los dos dialogos de confirmacion por los que pasa toda escritura de
// estado/pago, el prompt de WhatsApp (abre una URL externa con el telefono
// del cliente), los dos contexts y los hooks useProduccion y useCatalog.
// Todo por comportamiento: render() real y renderHook con la API mockeada.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, renderHook, act } from "@testing-library/react";

const api = vi.hoisted(() => ({ loadProduccion: vi.fn(), loadProductos: vi.fn() }));
vi.mock("../src/api.js", () => ({ notion: api, invalidateApiCache: vi.fn(), invalidatePedidosCache: vi.fn() }));

const { default: ConfirmEstadoDialog } = await import("../src/components/ConfirmEstadoDialog.jsx");
const { default: ConfirmPagadoDialog } = await import("../src/components/ConfirmPagadoDialog.jsx");
const { default: WhatsAppPrompt } = await import("../src/components/WhatsAppPrompt.jsx");
const { VyniaProvider, useVynia } = await import("../src/context/VyniaContext.jsx");
const { PedidosProvider, usePedidosCtx } = await import("../src/context/PedidosContext.jsx");
const { default: useProduccion } = await import("../src/hooks/useProduccion.js");
const { default: useCatalog } = await import("../src/hooks/useCatalog.js");
const { CATALOGO_FALLBACK, PRICE_MAP: PRICE_MAP_INICIAL } = await import("../src/constants/catalogo.js");

afterEach(cleanup);
beforeEach(() => { api.loadProduccion.mockReset(); api.loadProductos.mockReset(); localStorage.clear(); });

const overlayDe = (container) => container.firstChild;

describe("ConfirmEstadoDialog", () => {
  const pending = { pedido: { id: "p1", cliente: "Ana Ruiz" }, nuevoEstado: "Recogido" };

  it("dice a quien y a que estado; Confirmar → onConfirm, Cancelar → onCancel", () => {
    const onConfirm = vi.fn(), onCancel = vi.fn();
    render(<ConfirmEstadoDialog pending={pending} bulkCount={0} onConfirm={onConfirm} onCancel={onCancel} />);
    expect(screen.getByText("¿Cambiar estado?")).toBeInTheDocument();
    expect(screen.getByText(/Ana Ruiz/)).toBeInTheDocument();
    expect(screen.getByText("Recogido")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("click en el fondo cancela; click dentro de la tarjeta NO", () => {
    const onCancel = vi.fn();
    const { container } = render(<ConfirmEstadoDialog pending={pending} bulkCount={0} onConfirm={vi.fn()} onCancel={onCancel} />);
    fireEvent.click(screen.getByText("¿Cambiar estado?"));
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(overlayDe(container));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("en bulk muestra el conteo de pedidos, no un cliente", () => {
    render(<ConfirmEstadoDialog pending={{ nuevoEstado: "Recogido", isBulk: true }} bulkCount={3} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText(/3 pedidos/)).toBeInTheDocument();
  });
});

describe("ConfirmPagadoDialog", () => {
  it("con el pedido sin pagar pregunta por marcar; con pagado, por desmarcar", () => {
    const onConfirm = vi.fn(), onCancel = vi.fn();
    const { container } = render(<ConfirmPagadoDialog pending={{ pedido: { cliente: "Luis Gil", pagado: false } }} onConfirm={onConfirm} onCancel={onCancel} />);
    expect(screen.getByText("¿Marcar como pagado?")).toBeInTheDocument();
    expect(screen.getByText("Pagado")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(overlayDe(container));
    expect(onCancel).toHaveBeenCalledTimes(1);
    cleanup();
    render(<ConfirmPagadoDialog pending={{ pedido: { cliente: "Luis Gil", pagado: true } }} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText("¿Desmarcar como pagado?")).toBeInTheDocument();
    expect(screen.getByText("No pagado")).toBeInTheDocument();
  });
});

describe("WhatsAppPrompt", () => {
  let open;
  beforeEach(() => { open = vi.spyOn(window, "open").mockImplementation(() => null); });

  it("'Sí, avisar' abre wa.me con el 34 delante y el mensaje codificado, y luego cierra", () => {
    const onClose = vi.fn();
    render(<WhatsAppPrompt prompt={{ tel: "612 34 56 78", nombre: "Ana Ruiz" }} onClose={onClose} />);
    expect(screen.getByText("Ana Ruiz")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sí, avisar" }));
    expect(open).toHaveBeenCalledTimes(1);
    const [url, target] = open.mock.calls[0];
    expect(url.startsWith("https://wa.me/34612345678?text=")).toBe(true);
    expect(decodeURIComponent(url.split("text=")[1])).toBe("¡Hola! Tu pedido de Vynia ya está listo para que pases a recogerlo.");
    expect(target).toBe("_blank");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("un telefono que ya lleva 34 no lo duplica", () => {
    render(<WhatsAppPrompt prompt={{ tel: "34612345678", nombre: "Ana" }} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Sí, avisar" }));
    expect(open.mock.calls[0][0]).toMatch(/^https:\/\/wa\.me\/34612345678\?/);
  });

  it("'No' cierra sin abrir nada", () => {
    const onClose = vi.fn();
    render(<WhatsAppPrompt prompt={{ tel: "612345678", nombre: "Ana" }} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    expect(open).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("Contexts: VyniaContext y PedidosContext", () => {
  const Sonda = ({ hook }) => { const v = hook(); return <span>{v.marca}</span>; };

  it("useVynia / usePedidosCtx devuelven el value del provider tal cual", () => {
    render(
      <VyniaProvider value={{ marca: "ui-ok" }}>
        <PedidosProvider value={{ marca: "ped-ok" }}>
          <Sonda hook={useVynia} /><Sonda hook={usePedidosCtx} />
        </PedidosProvider>
      </VyniaProvider>,
    );
    expect(screen.getByText("ui-ok")).toBeInTheDocument();
    expect(screen.getByText("ped-ok")).toBeInTheDocument();
  });

  it("fuera de su provider lanzan un error que nombra el provider (no un undefined silencioso)", () => {
    const silencio = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Sonda hook={useVynia} />)).toThrow(/useVynia must be used within VyniaProvider/);
    expect(() => render(<Sonda hook={usePedidosCtx} />)).toThrow(/usePedidosCtx must be used within PedidosProvider/);
    silencio.mockRestore();
  });
});

describe("useProduccion", () => {
  const montar = () => {
    const notify = vi.fn();
    const h = renderHook(() => useProduccion({ apiMode: "live", notify }));
    return { h, notify };
  };
  const datos = [
    { nombre: "Brownie", totalUnidades: 3, pedidos: [{ pedidoId: "p1", pagado: false }, { pedidoId: "p2", pagado: false }] },
    { nombre: "Chapata", totalUnidades: 2, pedidos: [{ pedidoId: "p1", pagado: false }] },
  ];

  it("loadProduccion carga data.productos y apaga el loading; un error avisa y tambien lo apaga", async () => {
    const { h, notify } = montar();
    api.loadProduccion.mockResolvedValueOnce({ productos: datos });
    await act(async () => { await h.result.current.loadProduccion("2026-09-08"); });
    expect(api.loadProduccion).toHaveBeenCalledWith("2026-09-08");
    expect(h.result.current.produccionData).toEqual(datos);
    expect(h.result.current.produccionLoading).toBe(false);
    api.loadProduccion.mockRejectedValueOnce(new Error("Notion 503"));
    await act(async () => { await h.result.current.loadProduccion("2026-09-08"); });
    expect(notify).toHaveBeenCalledWith("err", "Error cargando producción: Notion 503");
    expect(h.result.current.produccionLoading).toBe(false);
  });

  it("invalidateProduccion solo vacia si la fecha es la que se esta mirando (o no se pasa fecha)", async () => {
    const { h } = montar();
    api.loadProduccion.mockResolvedValue({ productos: datos });
    act(() => { h.result.current.setProduccionFecha("2026-09-08"); });
    await act(async () => { await h.result.current.loadProduccion(); });
    expect(h.result.current.produccionData).toHaveLength(2);
    act(() => { h.result.current.invalidateProduccion("2026-09-12T10:00:00"); });
    expect(h.result.current.produccionData).toHaveLength(2); // otra fecha: intacto
    act(() => { h.result.current.invalidateProduccion("2026-09-08T10:00:00"); });
    expect(h.result.current.produccionData).toEqual([]);     // la fecha visible: se vacia
    await act(async () => { await h.result.current.loadProduccion(); });
    act(() => { h.result.current.invalidateProduccion(); });
    expect(h.result.current.produccionData).toEqual([]);     // sin fecha: se vacia
  });

  it("updatePagado cambia solo ese pedido dentro de cada producto", async () => {
    const { h } = montar();
    api.loadProduccion.mockResolvedValueOnce({ productos: datos });
    await act(async () => { await h.result.current.loadProduccion("2026-09-08"); });
    act(() => { h.result.current.updatePagado("p1", true); });
    const [brownie, chapata] = h.result.current.produccionData;
    expect(brownie.pedidos.map(p => p.pagado)).toEqual([true, false]);
    expect(chapata.pedidos[0].pagado).toBe(true);
  });
});

describe("useCatalog (localStorage SWR + fetch de fondo)", () => {
  const fresco = [{ nombre: "Brownie", precio: 9.99, cat: "Pastelería" }];

  it("arranca con el fallback y, cuando llega el fetch, lo sustituye y lo guarda en localStorage", async () => {
    let resolver; api.loadProductos.mockReturnValueOnce(new Promise(r => { resolver = r; }));
    const h = renderHook(() => useCatalog("live"));
    expect(h.result.current).toBe(CATALOGO_FALLBACK);
    await act(async () => { resolver(fresco); });
    expect(h.result.current).toEqual(fresco);
    expect(JSON.parse(localStorage.getItem("vynia-catalogo")).data).toEqual(fresco);
  });

  it("con cache fresca (<2h) pinta el catalogo guardado ANTES de que resuelva el fetch", () => {
    localStorage.setItem("vynia-catalogo", JSON.stringify({ ts: Date.now() - 60_000, data: fresco }));
    api.loadProductos.mockReturnValueOnce(new Promise(() => {})); // nunca resuelve
    const h = renderHook(() => useCatalog("live"));
    expect(h.result.current).toEqual(fresco);
  });

  it("una cache caducada (>2h) o corrupta se ignora y se queda el fallback", () => {
    localStorage.setItem("vynia-catalogo", JSON.stringify({ ts: Date.now() - 3 * 3600_000, data: fresco }));
    api.loadProductos.mockReturnValue(new Promise(() => {}));
    expect(renderHook(() => useCatalog("live")).result.current).toBe(CATALOGO_FALLBACK);
    localStorage.setItem("vynia-catalogo", "{no es json");
    expect(renderHook(() => useCatalog("live")).result.current).toBe(CATALOGO_FALLBACK);
  });

  it("si el fetch falla o viene vacio, se queda el fallback sin lanzar", async () => {
    api.loadProductos.mockRejectedValueOnce(new Error("red"));
    const h = renderHook(() => useCatalog("live"));
    await act(async () => { await Promise.resolve(); });
    expect(h.result.current).toBe(CATALOGO_FALLBACK);
    api.loadProductos.mockResolvedValueOnce([]);
    const h2 = renderHook(() => useCatalog("live"));
    await act(async () => { await Promise.resolve(); });
    expect(h2.result.current).toBe(CATALOGO_FALLBACK);
    expect(localStorage.getItem("vynia-catalogo")).toBeNull();
  });

  it("en modo demo usa el fallback y NO llama a la API", () => {
    expect(renderHook(() => useCatalog("demo")).result.current).toBe(CATALOGO_FALLBACK);
    expect(api.loadProductos).not.toHaveBeenCalled();
    expect(Object.keys(PRICE_MAP_INICIAL).length).toBeGreaterThan(0);
  });
});

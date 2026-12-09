// TEST-83 (hallazgo 7, tanda 2): TabPedidos — la pantalla principal del
// obrador (913 lineas, sin ningun test hasta hoy). Se monta con los dos
// contexts reales (VyniaProvider + PedidosProvider) y un `value` de prueba,
// como hace App.jsx, y se comprueba que cada gesto de la usuaria llama al
// handler correcto con el argumento correcto — y que ninguna accion de
// escritura salta la confirmacion (todo pasa por requestEstadoChange /
// requestPagadoChange). La barra flotante de bulk y el popover del picker
// viven en App.jsx y quedan fuera.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act, within } from "@testing-library/react";

const api = vi.hoisted(() => ({ loadPedidoByNum: vi.fn(), searchClientes: vi.fn(), loadPedidosByCliente: vi.fn(), updateCliente: vi.fn() }));
const caches = vi.hoisted(() => ({ invalidateApiCache: vi.fn(), invalidatePedidosCache: vi.fn(), ttlForPath: vi.fn() }));
vi.mock("../src/api.js", () => ({ notion: api, ...caches }));
vi.mock("../src/lib/perf.js", () => ({ marcarPerf: vi.fn() }));

const { VyniaProvider } = await import("../src/context/VyniaContext.jsx");
const { PedidosProvider } = await import("../src/context/PedidosContext.jsx");
const { fmt } = await import("../src/utils/fmt.js");
const { default: TabPedidos } = await import("../src/components/TabPedidos.jsx");

const HOY = () => fmt.todayISO();
const pedidosBase = () => ([
  { id: "p1", nombre: "Pedido Ana Ruiz", cliente: "Ana Ruiz", tel: "612345678", fecha: `${HOY()}T10:30:00`, hora: "10:30", productos: "1x Brownie, 3x Chapata", importe: 8.5, estado: "Sin empezar", pagado: false, notas: "", numPedido: 2601 },
  { id: "p2", nombre: "Pedido Luis Gil", cliente: "Luis Gil", tel: "", fecha: HOY(), hora: "", productos: "1x Brownie", importe: 4, estado: "En preparación", pagado: true, notas: "", numPedido: 2602 },
  { id: "p3", nombre: "Pedido Eva Mora", cliente: "Eva Mora", tel: "699000111", fecha: HOY(), hora: "", productos: "2x Bollitos", importe: 3, estado: "Recogido", pagado: true, notas: "", numPedido: 2603 },
]);

let ui, ped, onSelectPedido;
function montar(pedOverrides = {}, uiOverrides = {}) {
  ui = {
    isDesktop: true, isTablet: false, headerH: 60, apiMode: "live",
    requestEstadoChange: vi.fn(), requestPagadoChange: vi.fn(), openPhoneMenu: vi.fn(),
    renderGlassCal: vi.fn(() => null), openGlassCal: vi.fn(), setGlassCalTarget: vi.fn(), glassCalTarget: null,
    notify: vi.fn(), mostrarDatos: false, setMostrarDatos: vi.fn(),
    ...uiOverrides,
  };
  ped = {
    pedidos: pedidosBase(), filtro: "pendientes", setFiltro: vi.fn(),
    filtroFecha: HOY(), setFiltroFecha: vi.fn(),
    statsTotal: 3, statsPendientes: 2, statsRecogidos: 1, statsPorPreparar: 1, statsListoRecoger: 0,
    bulkMode: false, setBulkMode: vi.fn(), bulkSelected: new Set(), setBulkSelected: vi.fn(),
    loadPedidos: vi.fn(), setEstadoPicker: vi.fn(),
    ...pedOverrides,
  };
  onSelectPedido = vi.fn();
  return render(
    <VyniaProvider value={ui}><PedidosProvider value={ped}><TabPedidos onSelectPedido={onSelectPedido} /></PedidosProvider></VyniaProvider>,
  );
}
const cards = (c) => c.querySelectorAll(".order-card");
const buscador = () => screen.getByPlaceholderText("Buscar cliente o #pedido...");
const avanzar = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const flush = () => act(async () => {});
// El title del picker lleva un escape \u00e1 dentro de un literal JSX, que JSX NO
// procesa: en el DOM queda "M\u00e1s opciones de estado" tal cual. Se localiza
// por regex para no fijar el bug en el test (esta reportado, es un FIX aparte).
const PICKER = /opciones de estado/;

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 8, 15, 12));
  Object.values(api).forEach(f => f.mockReset()); Object.values(caches).forEach(f => f.mockReset());
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("TabPedidos · filtros y fecha", () => {
  it("'pendientes' oculta los completados; 'recogidos' solo los Recogido; 'todos' pinta los tres; los pills solo llaman a setFiltro", () => {
    const { container, rerender } = montar();
    expect(cards(container)).toHaveLength(2);
    expect(screen.queryByText("Eva Mora")).toBeNull();
    fireEvent.click(screen.getByTitle("Filtrar: Recogidos"));
    expect(ped.setFiltro).toHaveBeenCalledWith("recogidos");
    expect(ped.loadPedidos).not.toHaveBeenCalled();
    cleanup();
    montar({ filtro: "recogidos" });
    expect(screen.getByText("Eva Mora")).toBeInTheDocument();
    expect(screen.queryByText("Ana Ruiz")).toBeNull();
    cleanup();
    const m = montar({ filtro: "todos" });
    expect(cards(m.container)).toHaveLength(3);
    void rerender;
  });

  it("Hoy/Mañana/Pasado cambian la fecha, recargan y cierran el calendario; el datepicker abre el calendario 'pedidos'", () => {
    montar();
    fireEvent.click(screen.getByTitle("Ver pedidos de mañana"));
    expect(ped.setFiltroFecha).toHaveBeenCalledWith(fmt.tomorrowISO());
    expect(ped.loadPedidos).toHaveBeenCalledWith(fmt.tomorrowISO());
    expect(ui.setGlassCalTarget).toHaveBeenCalledWith(null);
    fireEvent.click(screen.getByTitle("Seleccionar fecha"));
    expect(ui.openGlassCal).toHaveBeenCalledWith("pedidos", HOY());
    // el callback que TabPedidos le pasa al calendario fija fecha y recarga
    const [target, val, cb] = ui.renderGlassCal.mock.calls[0];
    expect(target).toBe("pedidos"); expect(val).toBe(HOY());
    cb("2026-09-20");
    expect(ped.setFiltroFecha).toHaveBeenLastCalledWith("2026-09-20");
    expect(ped.loadPedidos).toHaveBeenLastCalledWith("2026-09-20");
  });

  it("sin pedidos que mostrar: estado vacio", () => {
    montar({ pedidos: [] });
    expect(screen.getByText("No hay pedidos con este filtro")).toBeInTheDocument();
  });
});

describe("TabPedidos · busqueda", () => {
  it("un numero (#2049) busca por nº de pedido tras 400 ms, con el numero parseado, y la lista pasa a ser el resultado", async () => {
    api.loadPedidoByNum.mockResolvedValueOnce([{ id: "x", titulo: "Pedido Rosa", cliente: "Rosa Fuertes", fecha: "2026-05-01", estado: "Recogido", importe: 12, productos: "1x Tarta" }]);
    const { container } = montar();
    fireEvent.change(buscador(), { target: { value: "#2049" } });
    await avanzar(399);
    expect(api.loadPedidoByNum).not.toHaveBeenCalled();
    await avanzar(1);
    expect(api.loadPedidoByNum).toHaveBeenCalledWith(2049);
    await flush();
    expect(screen.getByText("Rosa Fuertes")).toBeInTheDocument();
    expect(cards(container)).toHaveLength(1);
    expect(screen.queryByText("Ana Ruiz")).toBeNull();
  });

  it("numero sin resultado → vacio; en modo demo y con menos de 2 caracteres no se llama a la API", async () => {
    api.loadPedidoByNum.mockResolvedValueOnce([]);
    montar();
    fireEvent.change(buscador(), { target: { value: "99" } });
    await avanzar(400);
    expect(screen.getByText("No hay pedidos con este filtro")).toBeInTheDocument();
    fireEvent.change(buscador(), { target: { value: "9" } });
    await avanzar(400);
    expect(api.loadPedidoByNum).toHaveBeenCalledTimes(1);
    cleanup();
    montar({}, { apiMode: "demo" });
    fireEvent.change(buscador(), { target: { value: "2049" } });
    await avanzar(400);
    expect(api.loadPedidoByNum).toHaveBeenCalledTimes(1);
  });

  it("texto → searchClientes (trimeado) tras 300 ms; el desplegable oculta los datos de contacto salvo con 'Ver datos'", async () => {
    api.searchClientes.mockResolvedValue([{ id: "c1", nombre: "Marina López", telefono: "600111222", email: "m@l.es" }]);
    montar();
    fireEvent.change(buscador(), { target: { value: "  Mari " } });
    await avanzar(300);
    expect(api.searchClientes).toHaveBeenCalledWith("Mari");
    await flush();
    expect(screen.getByText("Marina López")).toBeInTheDocument();
    expect(screen.getByText("Cliente")).toBeInTheDocument();
    expect(screen.queryByText(/600111222/)).toBeNull();
    cleanup();
    montar({}, { mostrarDatos: true });
    fireEvent.change(buscador(), { target: { value: "Mari" } });
    await avanzar(300);
    await flush();
    expect(screen.getByText("600111222 · m@l.es")).toBeInTheDocument();
  });

  it("abrir la ficha de un cliente carga sus pedidos y sustituye la lista; click en uno → onSelectPedido(…, true); Volver restaura", async () => {
    api.searchClientes.mockResolvedValue([{ id: "c1", nombre: "Marina López", telefono: "600111222" }]);
    api.loadPedidosByCliente.mockResolvedValue([{ id: "m1", titulo: "Pedido Marina López", fecha: "2026-06-01T09:00:00", estado: "Recogido", importe: 9, productos: "2x Brownie", numPedido: 2400 }]);
    const { container } = montar();
    fireEvent.change(buscador(), { target: { value: "Mari" } });
    await avanzar(300);
    await flush();
    fireEvent.click(screen.getByText("Marina López"));
    expect(api.loadPedidosByCliente).toHaveBeenCalledWith("c1");
    expect(buscador().value).toBe("Marina López");
    await flush();
    expect(cards(container)).toHaveLength(0);
    fireEvent.click(screen.getByText(/#2400/));
    expect(onSelectPedido).toHaveBeenCalledTimes(1);
    const [obj, fromFicha] = onSelectPedido.mock.calls[0];
    expect(fromFicha).toBe(true);
    // La ficha no arrastra los productos: el modal los carga al abrirse (useEffect de usePedidos)
    expect(obj).toMatchObject({ id: "m1", estado: "Recogido", numPedido: 2400, productos: [] });
    fireEvent.click(screen.getByRole("button", { name: /Volver/ }));
    expect(buscador().value).toBe("");
    expect(cards(container)).toHaveLength(2);
  });

  it("editar el cliente desde la ficha guarda con updateCliente(id, {nombre, telefono, email}), invalida la cache y avisa; en fallo avisa de error", async () => {
    api.searchClientes.mockResolvedValue([{ id: "c1", nombre: "Marina López", telefono: "600111222", email: "" }]);
    api.loadPedidosByCliente.mockResolvedValue([]);
    api.updateCliente.mockResolvedValueOnce({ ok: true });
    montar({}, { mostrarDatos: true });
    fireEvent.change(buscador(), { target: { value: "Mari" } });
    await avanzar(300);
    await flush();
    fireEvent.click(screen.getByText("Marina López"));
    await flush();
    expect(screen.getByText("No tiene pedidos")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Editar cliente"));
    fireEvent.change(screen.getByDisplayValue("600111222"), { target: { value: "600999888" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar cambios" }));
    await flush();
    expect(api.updateCliente).toHaveBeenCalledWith("c1", { nombre: "Marina López", telefono: "600999888", email: "" });
    expect(caches.invalidateApiCache).toHaveBeenCalled();
    expect(ui.notify).toHaveBeenCalledWith("ok", "Cliente actualizado");
    api.updateCliente.mockRejectedValueOnce(new Error("500"));
    fireEvent.click(screen.getByTitle("Editar cliente"));
    fireEvent.click(screen.getByRole("button", { name: "Guardar cambios" }));
    await flush();
    expect(ui.notify).toHaveBeenLastCalledWith("err", "Error al guardar cliente");
  });
});

describe("TabPedidos · datos sensibles y facturacion", () => {
  it("'Ver datos' pide el toggle con un updater; con mostrarDatos los telefonos e importes se ven y aparece la facturacion de los visibles", () => {
    montar();
    expect(screen.getByText("•••")).toBeInTheDocument();
    expect(screen.queryByText("Facturación del día")).toBeNull();
    fireEvent.click(screen.getByTitle("Ver datos"));
    const fn = ui.setMostrarDatos.mock.calls[0][0];
    expect(fn(false)).toBe(true);
    cleanup();
    montar({}, { mostrarDatos: true });
    expect(screen.getByText("612345678")).toBeInTheDocument();
    expect(screen.getByText("Facturación del día")).toBeInTheDocument();
    expect(screen.getByText("12.50€")).toBeInTheDocument(); // 8.5 + 4 (pendientes), sin el recogido
    expect(screen.getByTitle("Ocultar datos")).toBeInTheDocument();
  });

  it("el telefono de la tarjeta abre el menu de telefono", () => {
    montar({}, { mostrarDatos: true });
    fireEvent.click(screen.getByText("612345678"));
    expect(ui.openPhoneMenu).toHaveBeenCalledTimes(1);
    expect(ui.openPhoneMenu.mock.calls[0][0]).toBe("612345678");
  });
});

describe("TabPedidos · acciones de una tarjeta (todas piden, ninguna escribe)", () => {
  it("el boton pipeline pide el SIGUIENTE estado del pedido; un pedido completado no lo tiene", () => {
    montar({ filtro: "todos" });
    fireEvent.click(screen.getByTitle("→ En preparación"));
    expect(ui.requestEstadoChange).toHaveBeenCalledWith(expect.objectContaining({ id: "p1", estado: "Sin empezar" }), "En preparación");
    fireEvent.click(screen.getByTitle("→ Listo para recoger"));
    expect(ui.requestEstadoChange).toHaveBeenLastCalledWith(expect.objectContaining({ id: "p2" }), "Listo para recoger");
    expect(screen.queryByTitle("→ Recogido")).toBeNull(); // p3 esta Recogido: sin siguiente
    expect(screen.getAllByTitle(PICKER)).toHaveLength(3);
  });

  it("el picker ··· abre el selector con el pedido y su estado; el € pide el cambio de pago con el pedido completo", () => {
    montar();
    fireEvent.click(screen.getAllByTitle(PICKER)[0]);
    expect(ped.setEstadoPicker).toHaveBeenCalledWith({ pedidoId: "p1", currentEstado: "Sin empezar", x: 0, y: 4 });
    fireEvent.click(screen.getByTitle("Marcar como pagado"));
    expect(ui.requestPagadoChange).toHaveBeenCalledWith(expect.objectContaining({ id: "p1", pagado: false }));
    fireEvent.click(screen.getByTitle("Desmarcar como pagado"));
    expect(ui.requestPagadoChange).toHaveBeenLastCalledWith(expect.objectContaining({ id: "p2", pagado: true }));
  });

  it("click en la tarjeta abre el detalle con los productos ya parseados a array", () => {
    montar();
    fireEvent.click(screen.getByText("Ana Ruiz"));
    expect(onSelectPedido).toHaveBeenCalledTimes(1);
    const [obj, fromFicha] = onSelectPedido.mock.calls[0];
    expect(fromFicha).toBe(false);
    expect(obj).toMatchObject({ id: "p1", pedidoTitulo: "Pedido Ana Ruiz", telefono: "612345678", productos: [{ nombre: "Brownie", unidades: 1 }, { nombre: "Chapata", unidades: 3 }] });
  });
});

describe("TabPedidos · seleccion multiple", () => {
  it("'Seleccionar' activa el modo bulk con la seleccion vacia; 'Cancelar' lo apaga", () => {
    montar();
    fireEvent.click(screen.getByTitle("Seleccionar pedidos"));
    expect(ped.setBulkMode).toHaveBeenCalledWith(true);
    expect(ped.setBulkSelected).toHaveBeenCalledWith(new Set());
    cleanup();
    montar({ bulkMode: true });
    fireEvent.click(screen.getByTitle("Cancelar selección"));
    expect(ped.setBulkMode).toHaveBeenCalledWith(false);
  });

  it("en modo bulk la tarjeta togglea su id (updater), no abre el detalle, y sin botones de accion; la seleccionada lleva ✓", () => {
    const { container } = montar({ bulkMode: true, bulkSelected: new Set(["p2"]) });
    expect(screen.queryByTitle("→ En preparación")).toBeNull();
    expect(screen.queryByTitle("Marcar como pagado")).toBeNull();
    fireEvent.click(screen.getByText("Ana Ruiz"));
    expect(onSelectPedido).not.toHaveBeenCalled();
    const upd = ped.setBulkSelected.mock.calls[0][0];
    expect(upd(new Set())).toEqual(new Set(["p1"]));
    expect(upd(new Set(["p1"]))).toEqual(new Set());
    const [cardAna, cardLuis] = cards(container);
    expect(within(cardLuis).getByText("✓")).toBeInTheDocument();
    expect(within(cardAna).queryByText("✓")).toBeNull();
  });
});

describe("TabPedidos · renderizado progresivo", () => {
  it("con mas de 30 pedidos pinta 30 y un centinela; cuando el observer lo ve, pinta 30 mas", () => {
    let callback;
    vi.stubGlobal("IntersectionObserver", class { constructor(cb) { callback = cb; } observe() {} disconnect() {} unobserve() {} });
    const muchos = Array.from({ length: 35 }, (_, i) => ({ ...pedidosBase()[0], id: `q${i}`, cliente: `Cliente ${i}`, nombre: `Pedido ${i}`, numPedido: 3000 + i }));
    const { container } = montar({ pedidos: muchos, filtro: "todos" });
    expect(cards(container)).toHaveLength(30);
    expect(screen.getByText(/Mostrando 30 de 35 pedidos/)).toBeInTheDocument();
    act(() => { callback([{ isIntersecting: true }]); });
    expect(cards(container)).toHaveLength(35);
    expect(screen.queryByText(/Mostrando/)).toBeNull();
    vi.unstubAllGlobals();
  });
});

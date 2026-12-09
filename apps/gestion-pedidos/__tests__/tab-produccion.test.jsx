// TEST-83 (hallazgo 7, tanda 2): TabProduccion — la vista de produccion diaria
// y la planificacion de excedente (INC-004 fue aqui: el plan se guardaba en
// localStorage pero no en Notion, en silencio). Se monta con VyniaProvider y
// las props que le pasa App.jsx; `src/utils/surplus.js` va REAL (localStorage
// de jsdom) y solo se mockea `src/api.js`. La persistencia a Notion en cada
// click se prueba aparte (ver la nota del bloque de planificacion).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act, within } from "@testing-library/react";

vi.mock("@number-flow/react", () => ({ default: ({ value }) => <span data-testid="qty">{value}</span> }));
const api = vi.hoisted(() => ({ loadSurplus: vi.fn(), saveSurplus: vi.fn() }));
vi.mock("../src/api.js", () => ({ notion: api, invalidateApiCache: vi.fn(), invalidatePedidosCache: vi.fn(), ttlForPath: vi.fn() }));

const { VyniaProvider } = await import("../src/context/VyniaContext.jsx");
const { fmt } = await import("../src/utils/fmt.js");
const { SURPLUS_KEY } = await import("../src/utils/surplus.js");
const { default: TabProduccion } = await import("../src/components/TabProduccion.jsx");

const CAT = [
  { nombre: "Brownie", precio: 4, cat: "Pastelería" },
  { nombre: "Chapata", precio: 1.7, cat: "Panadería" },
  { nombre: "Bollitos", precio: 1.5, cat: "Panadería" },
  { nombre: "Brookie", precio: 3.5, cat: "Pastelería" },
];
const FECHA = "2026-09-15";
const ped = (over) => ({ pedidoId: "p1", pedidoTitulo: "Pedido Ana Ruiz", cliente: "Ana Ruiz", unidades: 2, fecha: `${FECHA}T10:00:00`, estado: "Sin empezar", pagado: false, notas: "", telefono: "612345678", ...over });
const DATOS = () => ([
  { nombre: "Brownie", totalUnidades: 5, pedidos: [ped(), ped({ pedidoId: "p2", cliente: "Luis Gil", unidades: 3, estado: "Recogido", pagado: true })] },
  { nombre: "Chapata", totalUnidades: 4, pedidos: [ped({ pedidoId: "p3", cliente: "Eva Mora", unidades: 4, estado: "Listo para recoger" })] },
]);

let ui, props;
async function montar(propOver = {}, uiOver = {}) {
  ui = { isDesktop: true, catalogo: CAT, notify: vi.fn(), requestPagadoChange: vi.fn(), renderGlassCal: vi.fn(() => null), openGlassCal: vi.fn(), setGlassCalTarget: vi.fn(), glassCalTarget: null, ...uiOver };
  props = { produccionData: DATOS(), produccionFecha: FECHA, setProduccionFecha: vi.fn(), loadProduccion: vi.fn(), produccionLoading: false, onSelectPedido: vi.fn(), ...propOver };
  let utils;
  await act(async () => { utils = render(<VyniaProvider value={ui}><TabProduccion {...props} /></VyniaProvider>); });
  return utils;
}
const flush = () => act(async () => {});

beforeEach(() => {
  vi.setSystemTime(new Date(2026, 8, 15, 12));
  localStorage.clear();
  api.loadSurplus.mockReset(); api.saveSurplus.mockReset();
  api.loadSurplus.mockResolvedValue({ plan: {} });
  api.saveSurplus.mockResolvedValue({ ok: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("TabProduccion · fecha y filtros", () => {
  it("los presets cambian la fecha y recargan; el datepicker abre el calendario 'produccion'", async () => {
    await montar();
    fireEvent.click(screen.getByTitle("Ver producción de mañana"));
    expect(props.setProduccionFecha).toHaveBeenCalledWith(fmt.tomorrowISO());
    expect(props.loadProduccion).toHaveBeenCalledWith(fmt.tomorrowISO());
    expect(ui.setGlassCalTarget).toHaveBeenCalledWith(null);
    fireEvent.click(screen.getByTitle("Seleccionar fecha"));
    expect(ui.openGlassCal).toHaveBeenCalledWith("produccion", FECHA);
    const [, , cb] = ui.renderGlassCal.mock.calls[0];
    cb("2026-09-20");
    expect(props.setProduccionFecha).toHaveBeenLastCalledWith("2026-09-20");
    expect(props.loadProduccion).toHaveBeenLastCalledWith("2026-09-20");
  });

  it("'Pendiente' (por defecto) descuenta lo Recogido y lo Listo para recoger; 'Todo el día' lo cuenta todo", async () => {
    await montar();
    // Brownie: 5 uds, 3 recogidas → 2 pendientes. Chapata: 4 uds, todas Listo → fuera del filtro
    expect(screen.getByText("1 producto")).toBeInTheDocument();
    expect(screen.getByText("2 uds pendientes")).toBeInTheDocument();
    expect(screen.getByText("3 recogidas")).toBeInTheDocument(); // solo cuenta los productos que siguen visibles
    expect(screen.queryByRole("button", { name: /Chapata/ })).toBeNull();
    fireEvent.click(screen.getByTitle("Ver toda la producción del día"));
    expect(screen.getByText("2 productos")).toBeInTheDocument();
    expect(screen.getByText("9 uds pendientes")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Chapata/ })).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Ver solo producción pendiente"));
    expect(screen.getByText("1 producto")).toBeInTheDocument();
  });
});

describe("TabProduccion · acordeon de productos", () => {
  it("abrir un producto lista sus pedidos; click en uno abre el detalle con id/estado normalizados y el telefono", async () => {
    await montar();
    fireEvent.click(screen.getByTitle("Ver pedidos de este producto"));
    expect(screen.getByText("Pedidos con Brownie:")).toBeInTheDocument();
    expect(screen.getByText("Ana Ruiz")).toBeInTheDocument();
    expect(screen.queryByText("Luis Gil")).toBeNull(); // recogido, filtrado
    fireEvent.click(screen.getByTitle("Ver detalle del pedido"));
    expect(props.onSelectPedido).toHaveBeenCalledTimes(1);
    expect(props.onSelectPedido.mock.calls[0][0]).toMatchObject({ id: "p1", pedidoId: "p1", estado: "Sin empezar", tel: "612345678", unidades: 2 });
    expect(screen.getByTitle("Contraer producto")).toBeInTheDocument();
  });

  it("el € de una fila pide el cambio de pago con {id, pagado} y NO abre el detalle", async () => {
    await montar();
    fireEvent.click(screen.getByTitle("Ver pedidos de este producto"));
    fireEvent.click(screen.getByTitle("Marcar como pagado"));
    expect(ui.requestPagadoChange).toHaveBeenCalledWith({ id: "p1", pagado: false });
    expect(props.onSelectPedido).not.toHaveBeenCalled();
  });

  it("Desplegar abre todos los productos y Contraer los cierra", async () => {
    await montar();
    fireEvent.click(screen.getByTitle("Ver toda la producción del día"));
    fireEvent.click(screen.getByTitle("Desplegar todos los productos"));
    expect(screen.getByText("Pedidos con Brownie:")).toBeInTheDocument();
    expect(screen.getByText("Pedidos con Chapata:")).toBeInTheDocument();
    expect(screen.getAllByTitle("Contraer producto")).toHaveLength(2);
    fireEvent.click(screen.getByTitle("Contraer todos los productos"));
    expect(screen.queryByText(/Pedidos con/)).toBeNull();
  });
});

describe("TabProduccion · skeleton y vacio", () => {
  it("cargando sin datos → skeleton, nunca el 'no hay produccion'; sin datos y sin carga → vacio con boton Cargar → loadProduccion() sin argumentos", async () => {
    await montar({ produccionData: [], produccionLoading: true });
    expect(screen.getByText("Cargando producción…")).toBeInTheDocument();
    expect(screen.queryByText("No hay producción para este día")).toBeNull();
    cleanup();
    await montar({ produccionData: [], produccionLoading: false });
    expect(screen.getByText("No hay producción para este día")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cargar" }));
    expect(props.loadProduccion).toHaveBeenCalledTimes(1);
    expect(props.loadProduccion.mock.calls[0]).toEqual([]);
  });
});

describe("TabProduccion · planificacion (surplus)", () => {
  const abrir = () => fireEvent.click(screen.getByTitle("Abrir planificacion"));
  // nombre → div(overflow) → div(flex izquierda) → fila completa (con los steppers)
  const filaPlan = (nombre) => screen.getByText(nombre).closest("div").parentElement.parentElement;

  // NOTA (TEST-83): aqui se prueba lo que la usuaria VE (busqueda, chips,
  // steppers, badges de excedente). La persistencia del plan (localStorage +
  // saveSurplus a Notion en cada click) se probo tambien y destapo un bug real
  // en `updateSurplus`: React 19 no ejecuta el updater de forma sincrona salvo
  // en el primer click, asi que `computed` queda null y NO se guarda. Esos
  // tests viven con su fix en `surplus-guardado-cada-click.test.jsx` (FIX-89).
  it("añadir un producto desde la busqueda lo mete en la vista con cantidad 1, vacia el input y deja de ofrecerlo", async () => {
    await montar();
    expect(screen.getByText("Planificar produccion")).toBeInTheDocument();
    abrir();
    expect(screen.getByText("Planificacion del dia")).toBeInTheDocument();
    const input = screen.getByPlaceholderText("Buscar producto para anadir...");
    fireEvent.change(input, { target: { value: "boll" } });
    fireEvent.click(screen.getByRole("button", { name: /Bollitos/ }));
    await flush();
    expect(input.value).toBe("");
    const fila = filaPlan("Bollitos");
    expect(within(fila).getByTestId("qty").textContent).toBe("1");
    // el producto ya planificado no vuelve a salir en la busqueda
    fireEvent.change(input, { target: { value: "boll" } });
    expect(screen.queryByRole("button", { name: /Bollitos/ })).toBeNull();
  });

  it("los steppers suben y bajan la cantidad; a 0 la fila desaparece; el excedente compara plan con pedidos", async () => {
    await montar();
    abrir();
    // Los chips de frecuentes esconden lo que ya esta en la vista (Brownie tiene pedidos): Brookie no esta
    expect(screen.queryByTitle("Anadir Brownie")).toBeNull();
    fireEvent.click(screen.getByTitle("Anadir Brookie"));
    await flush();
    // Brownie (5 uds en pedidos) esta en la vista con plan 0 → excedente -5; Brookie sin pedidos no lleva badge
    expect(screen.getByText("-5")).toBeInTheDocument();
    expect(screen.getByText("5 en pedidos")).toBeInTheDocument();
    const filaBrookie = () => filaPlan("Brookie");
    expect(within(filaBrookie()).getByTestId("qty").textContent).toBe("1");
    fireEvent.click(within(filaBrookie()).getByTitle("Aumentar cantidad"));
    await flush();
    expect(within(filaBrookie()).getByTestId("qty").textContent).toBe("2");
    fireEvent.click(within(filaBrookie()).getByTitle("Reducir cantidad"));
    fireEvent.click(within(filaBrookie()).getByTitle("Reducir cantidad"));
    await flush();
    expect(screen.queryByText("Brookie")).toBeNull();
    expect(screen.getByTitle("Anadir Brookie")).toBeInTheDocument();
  });

  it("al montar, el plan de localStorage se pinta al instante y luego manda el de Notion; con plan la cabecera dice 'Produccion planificada' y resume", async () => {
    localStorage.setItem(SURPLUS_KEY + FECHA, JSON.stringify({ brownie: 3 }));
    let resolver; api.loadSurplus.mockImplementationOnce(() => new Promise(r => { resolver = r; }));
    await montar();
    expect(screen.getByText("Produccion planificada")).toBeInTheDocument();
    expect(screen.getByText("Plan: 3")).toBeInTheDocument();
    expect(screen.getByText("Ped: 5")).toBeInTheDocument();
    await act(async () => { resolver({ plan: { brownie: 7 } }); });
    expect(screen.getByText("Plan: 7")).toBeInTheDocument();
    expect(screen.getByText("+2")).toBeInTheDocument();
    expect(api.loadSurplus).toHaveBeenCalledWith(FECHA);
  });

  it("al montar se borran los planes locales de hace mas de 7 dias y se respetan los recientes", async () => {
    localStorage.setItem(SURPLUS_KEY + "2026-09-01", JSON.stringify({ brownie: 1 }));
    localStorage.setItem(SURPLUS_KEY + "2026-09-14", JSON.stringify({ brownie: 1 }));
    await montar();
    expect(localStorage.getItem(SURPLUS_KEY + "2026-09-01")).toBeNull();
    expect(localStorage.getItem(SURPLUS_KEY + "2026-09-14")).not.toBeNull();
  });
});

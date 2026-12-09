// TEST-83 (hallazgo 7, tanda 2): TabNuevo — el formulario de crear pedido en
// dos pasos (963 lineas, sin ningun test). Aqui viven dos fixes con historial
// de incidente que hasta hoy solo se probaban por regex: FIX-35 (doble submit)
// y FIX-37 (addProducto funcional — perdida de productos al pulsar rapido).
// Se monta con VyniaProvider y `src/api.js` mockeado; los utils puros
// (computeDateSuggestions, isOpenDay) van reales.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act, within } from "@testing-library/react";

vi.mock("@number-flow/react", () => ({ default: ({ value }) => <span data-testid="qty">{value}</span> }));
const api = vi.hoisted(() => ({ searchClientes: vi.fn(), parseWhatsApp: vi.fn(), loadProduccionRango: vi.fn() }));
vi.mock("../src/api.js", () => ({ notion: api, invalidateApiCache: vi.fn(), invalidatePedidosCache: vi.fn(), ttlForPath: vi.fn() }));

const { VyniaProvider } = await import("../src/context/VyniaContext.jsx");
const { fmt } = await import("../src/utils/fmt.js");
const { default: TabNuevo } = await import("../src/components/TabNuevo.jsx");

const CAT = [
  { nombre: "Brownie", precio: 4, cat: "Pastelería" },
  { nombre: "Chapata", precio: 1.7, cat: "Panadería" },
  { nombre: "Bollitos", precio: 1.5, cat: "Panadería" },
];
let ui, props;
function montar(uiOver = {}, propOver = {}) {
  ui = { isDesktop: false, apiMode: "live", catalogo: CAT, notify: vi.fn(), horario: null, ...uiOver };
  props = { onCreatePedido: vi.fn(async () => ({ status: "ok", cliente: "Ana", total: 8, pedidoId: "nuevo-1" })), onViewOrder: vi.fn(), ...propOver };
  return render(<VyniaProvider value={ui}><TabNuevo {...props} /></VyniaProvider>);
}
const cliente = () => screen.getByPlaceholderText("Nombre del cliente");
const telefono = () => screen.getByPlaceholderText("Teléfono (opcional)");
const buscarProd = () => screen.getByPlaceholderText("Buscar producto...");
const pillBrownie = () => screen.getByRole("button", { name: "+ Brownie" });
const siguiente = () => screen.getByTitle("Siguiente paso: elegir fecha");
const crear = () => screen.getByTitle("Crear nuevo pedido en Notion");
const avanzar = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const flush = () => act(async () => {});
// Rellena el paso 1 con Ana + 2 Brownie
const rellenar = () => { fireEvent.change(cliente(), { target: { value: " Ana " } }); fireEvent.click(pillBrownie()); fireEvent.click(screen.getByTitle("Añadir una unidad")); };

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 8, 15, 12));
  Object.values(api).forEach(f => f.mockReset());
  api.loadProduccionRango.mockResolvedValue({ produccion: {} });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("TabNuevo · paso 1: cliente", () => {
  it("autocompleta tras 300 ms con el nombre trimeado; elegir uno rellena telefono y vincula el id", async () => {
    api.searchClientes.mockResolvedValue([{ id: "c1", nombre: "Ana Ruiz", telefono: "612345678" }]);
    montar();
    fireEvent.change(cliente(), { target: { value: " Ana " } });
    await avanzar(299);
    expect(api.searchClientes).not.toHaveBeenCalled();
    await avanzar(1);
    expect(api.searchClientes).toHaveBeenCalledWith("Ana");
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Ana Ruiz/ }));
    expect(cliente().value).toBe("Ana Ruiz");
    expect(telefono().value).toBe("612345678");
    expect(screen.getByText("Cliente vinculado")).toBeInTheDocument();
    // volver a escribir desvincula
    fireEvent.change(cliente(), { target: { value: "Ana R" } });
    expect(screen.queryByText("Cliente vinculado")).toBeNull();
  });

  it("no busca con menos de 2 caracteres ni en modo demo; un click fuera cierra las sugerencias", async () => {
    api.searchClientes.mockResolvedValue([{ id: "c1", nombre: "Ana Ruiz" }]);
    montar();
    fireEvent.change(cliente(), { target: { value: "A" } });
    await avanzar(300);
    expect(api.searchClientes).not.toHaveBeenCalled();
    fireEvent.change(cliente(), { target: { value: "An" } });
    await avanzar(300); await flush();
    expect(screen.getByRole("button", { name: /Ana Ruiz/ })).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("button", { name: /Ana Ruiz/ })).toBeNull();
    cleanup();
    montar({ apiMode: "demo" });
    fireEvent.change(cliente(), { target: { value: "Ana" } });
    await avanzar(300);
    expect(api.searchClientes).toHaveBeenCalledTimes(1);
  });
});

describe("TabNuevo · paso 1: productos (FIX-37)", () => {
  it("dos clicks seguidos en la misma pill dan UNA linea con 2 unidades (setLineas funcional), y el total se recalcula", () => {
    montar();
    expect(screen.getByText("Más pedidos:")).toBeInTheDocument();
    // Dos clicks en el MISMO lote de React (un solo act): el segundo se ejecuta
    // con la closure del primero. Solo un setLineas funcional los acumula.
    act(() => { fireEvent.click(pillBrownie()); fireEvent.click(pillBrownie()); });
    expect(screen.getAllByTestId("qty")).toHaveLength(1);
    expect(screen.getByTestId("qty")).toHaveTextContent("2");
    fireEvent.click(screen.getByTitle("Añadir una unidad"));
    expect(screen.getByTestId("qty")).toHaveTextContent("3");
    expect(screen.getByText("3 productos")).toBeInTheDocument();
    expect(screen.getAllByText("12.00€").length).toBeGreaterThan(0);
    expect(screen.queryByText("Más pedidos:")).toBeNull(); // las pills se esconden con lineas
  });

  it("la busqueda del catalogo añade con cantidad 1 y vacia el input; bajar a 0 elimina la linea; la papelera tambien", () => {
    montar();
    fireEvent.change(buscarProd(), { target: { value: "chap" } });
    fireEvent.click(screen.getByRole("button", { name: /Chapata/ }));
    expect(buscarProd().value).toBe("");
    expect(screen.getByTestId("qty")).toHaveTextContent("1");
    fireEvent.click(screen.getByTitle("Quitar una unidad"));
    expect(screen.queryAllByTestId("qty")).toHaveLength(0);
    fireEvent.click(pillBrownie());
    fireEvent.click(screen.getByTitle("Eliminar producto del pedido"));
    expect(screen.queryAllByTestId("qty")).toHaveLength(0);
  });

  it("'Siguiente' esta deshabilitado sin cliente o sin productos", () => {
    montar();
    expect(siguiente()).toBeDisabled();
    fireEvent.click(pillBrownie());
    expect(siguiente()).toBeDisabled();
    fireEvent.change(cliente(), { target: { value: "Ana" } });
    expect(siguiente()).toBeEnabled();
  });
});

describe("TabNuevo · paso 2: fecha", () => {
  it("al pasar pide la produccion de 7 dias y sugiere las fechas con productos en comun (computeDateSuggestions real)", async () => {
    const dia = fmt.tomorrowISO();
    api.loadProduccionRango.mockResolvedValueOnce({ produccion: { [dia]: [{ nombre: "Brownie", totalUnidades: 4 }] } });
    montar();
    rellenar();
    fireEvent.click(siguiente());
    expect(api.loadProduccionRango).toHaveBeenCalledWith(fmt.todayISO(), 7);
    expect(screen.getByText("Analizando produccion...")).toBeInTheDocument();
    await flush();
    const chip = screen.getByTitle(/^Seleccionar .*Brownie$/);
    expect(chip).toHaveTextContent("1 producto en comun");
    fireEvent.click(chip);
    expect(screen.getByRole("button", { name: /Volver a datos del pedido/ })).toBeInTheDocument();
    fireEvent.click(crear());
    await flush();
    expect(props.onCreatePedido.mock.calls[0][0].fecha).toBe(dia);
  });

  it("con el horario cerrado los presets se marcan 'Cerrado' y aparece el proximo dia abierto", async () => {
    const cerrado = {}; for (let i = 0; i < 7; i++) cerrado[i] = { abierto: false };
    cerrado[6] = { abierto: true, apertura: "09:00", cierre: "14:00" }; // solo domingo
    montar({ horario: cerrado });
    rellenar();
    fireEvent.click(siguiente());
    expect(screen.getByTitle("Fecha de entrega: hoy (cerrado)")).toBeInTheDocument();
    expect(screen.getAllByText("Cerrado")).toHaveLength(3);
    fireEvent.click(screen.getByTitle("Próximo día abierto"));
    expect(document.querySelector('input[type="date"]').value).toBe("2026-09-20"); // el domingo siguiente
    expect(ui.notify.mock.calls).toEqual([]);
    fireEvent.click(crear());
    await flush();
    expect(ui.notify.mock.calls).toEqual([]);
    expect(props.onCreatePedido).toHaveBeenCalledTimes(1);
    expect(props.onCreatePedido.mock.calls[0][0].fecha).toBe("2026-09-20");
  });
});

describe("TabNuevo · crear pedido", () => {
  it("manda exactamente {cliente, telefono, fecha, hora, pagado, notas, lineas, selectedClienteId}, con el cliente trimeado", async () => {
    api.searchClientes.mockResolvedValue([{ id: "c1", nombre: "Ana Ruiz", telefono: "612345678" }]);
    montar();
    fireEvent.change(cliente(), { target: { value: "Ana" } });
    await avanzar(300); await flush();
    fireEvent.click(screen.getByRole("button", { name: /Ana Ruiz/ }));
    fireEvent.click(pillBrownie());
    fireEvent.change(screen.getByPlaceholderText("Notas del pedido..."), { target: { value: "Sin nueces" } });
    fireEvent.click(screen.getByTitle("Marcar como pagado al reservar"));
    fireEvent.click(siguiente());
    fireEvent.click(screen.getByTitle("Fecha de entrega: mañana"));
    fireEvent.change(document.querySelector('input[type="time"]'), { target: { value: "10:30" } });
    fireEvent.click(crear());
    await flush();
    expect(props.onCreatePedido).toHaveBeenCalledTimes(1);
    expect(props.onCreatePedido.mock.calls[0][0]).toEqual({
      cliente: "Ana Ruiz", telefono: "612345678", fecha: fmt.tomorrowISO(), hora: "10:30", pagado: true, notas: "Sin nueces",
      lineas: [{ nombre: "Brownie", precio: 4, cantidad: 1, cat: "Pastelería" }], selectedClienteId: "c1",
    });
  });

  it("FIX-35: dos clicks antes de que resuelva → una sola creacion y 'Creando...'", async () => {
    let resolver; props = {}; montar({}, { onCreatePedido: vi.fn(() => new Promise(r => { resolver = r; })) });
    rellenar();
    fireEvent.click(siguiente());
    fireEvent.click(crear());
    fireEvent.click(crear());
    expect(props.onCreatePedido).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Creando..." })).toBeDisabled();
    await act(async () => { resolver({ status: "ok", cliente: "Ana", total: 8, pedidoId: "x" }); });
    expect(screen.getByText("Pedido creado")).toBeInTheDocument();
  });

  it("ok → pantalla de exito con cliente e importe; 'Crear otro' vuelve al paso 1 con el formulario vacio", async () => {
    montar();
    rellenar();
    fireEvent.click(siguiente());
    fireEvent.click(crear());
    await flush();
    expect(screen.getByText("Pedido creado")).toBeInTheDocument();
    expect(screen.getByText("Ana — 8.00€")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Crear otro" }));
    expect(screen.getByText("Nuevo Pedido")).toBeInTheDocument();
    expect(cliente().value).toBe("");
    expect(screen.queryAllByTestId("qty")).toHaveLength(0);
  });

  it("warn → 'Pedido creado con errores' con el aviso; 'Ver pedido' entrega el id y el resultado al padre", async () => {
    const res = { status: "warn", warning: "1/2 productos creados. Faltan: Chapata", cliente: "Ana", total: 8, pedidoId: "w1" };
    montar({}, { onCreatePedido: vi.fn(async () => res) });
    rellenar();
    fireEvent.click(siguiente());
    fireEvent.click(crear());
    await flush();
    expect(screen.getByText("Pedido creado con errores")).toBeInTheDocument();
    expect(screen.getByText("1/2 productos creados. Faltan: Chapata")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ver pedido" }));
    expect(props.onViewOrder).toHaveBeenCalledWith("w1", res);
  });

  it("err → 'No se pudo crear el pedido' con el motivo; 'Reintentar' conserva lo escrito", async () => {
    montar({}, { onCreatePedido: vi.fn(async () => ({ status: "err", message: "Notion 503" })) });
    rellenar();
    fireEvent.click(siguiente());
    fireEvent.click(crear());
    await flush();
    expect(screen.getByText("No se pudo crear el pedido")).toBeInTheDocument();
    expect(screen.getByText("Notion 503")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(screen.getByRole("button", { name: /Volver a datos del pedido/ })).toBeInTheDocument();
    expect(crear()).toBeEnabled(); // cliente y lineas siguen ahi
  });
});

describe("TabNuevo · pegar pedido (modal real + aplicarParseo)", () => {
  const abrirModal = () => fireEvent.click(screen.getByTitle("Pegar mensaje de WhatsApp"));
  const textarea = () => screen.getByPlaceholderText("O pega aqui el texto del mensaje...");

  it("Analizar llama a parseWhatsApp(texto, null, null, null) y Aplicar carga lineas con precio de catalogo, descarta las no reconocidas y vincula el cliente", async () => {
    api.parseWhatsApp.mockResolvedValueOnce({
      ok: true, confidence: "high", cliente: "Ana Ruiz", clienteId: "c1", clienteExiste: true, telefono: "612345678", fecha: "2026-09-18", hora: "11:00", pagado: true,
      lineas: [{ nombre: "Brownie", cantidad: 2, matched: true }, { nombre: "Mollete", cantidad: 1, matched: false }, { nombre: "Tarta secreta", cantidad: 1, matched: true }],
      warnings: [],
    });
    montar();
    abrirModal();
    fireEvent.change(textarea(), { target: { value: "  2 brownies para Ana el viernes " } });
    fireEvent.click(screen.getByRole("button", { name: "Analizar" }));
    expect(api.parseWhatsApp).toHaveBeenCalledWith("2 brownies para Ana el viernes", null, null, null);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Aplicar" }));
    expect(screen.queryByRole("button", { name: "Aplicar" })).toBeNull(); // modal cerrado
    expect(cliente().value).toBe("Ana Ruiz");
    expect(telefono().value).toBe("612345678");
    expect(screen.getByText("Cliente vinculado")).toBeInTheDocument();
    expect(api.searchClientes).not.toHaveBeenCalled(); // cliente existente → sin busqueda
    const qtys = screen.getAllByTestId("qty").map(e => e.textContent);
    expect(qtys).toEqual(["2", "1"]); // Brownie y Tarta secreta; Mollete fuera
    expect(screen.getByText("Tarta secreta")).toBeInTheDocument();
    fireEvent.click(siguiente());
    fireEvent.click(crear());
    await flush();
    const payload = props.onCreatePedido.mock.calls[0][0];
    expect(payload).toMatchObject({ fecha: "2026-09-18", hora: "11:00", pagado: true, selectedClienteId: "c1" });
    expect(payload.lineas).toEqual([
      { nombre: "Brownie", cantidad: 2, precio: 4, cat: "Pastelería" },
      { nombre: "Tarta secreta", cantidad: 1, precio: 0, cat: "" }, // reconocida por la IA pero fuera del catalogo local: entra a 0
    ]);
  });

  it("con menos de 5 caracteres el boton esta habilitado pero NO se llama a la IA; un resultado ok:false muestra el error; Dictar sin Web Speech avisa", async () => {
    api.parseWhatsApp.mockResolvedValueOnce({ ok: false, error: "No entendí el mensaje" });
    montar();
    abrirModal();
    fireEvent.change(textarea(), { target: { value: "hola" } });
    fireEvent.click(screen.getByRole("button", { name: "Analizar" }));
    expect(api.parseWhatsApp).not.toHaveBeenCalled();
    fireEvent.change(textarea(), { target: { value: "hola que tal" } });
    fireEvent.click(screen.getByRole("button", { name: "Analizar" }));
    await flush();
    expect(screen.getByText("No entendí el mensaje")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Dictar con microfono"));
    expect(screen.getByText("Tu navegador no soporta dictado por voz. Usa Chrome.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByPlaceholderText("O pega aqui el texto del mensaje...")).toBeNull();
  });
});

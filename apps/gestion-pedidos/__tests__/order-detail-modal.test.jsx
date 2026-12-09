// TEST-82 (hallazgo 7 de la auditoria del 7-sep): el modal de detalle es el
// componente que borro los productos del pedido #2049 (INC-003) y no tenia
// ni un test de comportamiento. `modificar-productos.test.js` prueba el
// helper puro; aqui se prueba lo que faltaba: que LO QUE LA USUARIA VE en el
// modal es exactamente lo que llega al handler de guardado, y que ninguna
// accion destructiva (estado, cancelar, descartar cambios) se ejecuta sin
// pasar por su confirmacion.
//
// Primer `render()` real de un componente en la suite. Sin App.jsx: el modal
// solo necesita `useVynia()`, y VyniaProvider es un wrapper de `value` puro.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { VyniaProvider } from "../src/context/VyniaContext.jsx";
import { ESTADO_TRANSITIONS, ESTADOS } from "../src/constants/estados.js";
import OrderDetailModal from "../src/components/OrderDetailModal.jsx";

// NumberFlow es un custom element con Web Animations: en jsdom revienta al
// montar (`this.el?.willUpdate is not a function`). Aqui solo importa el
// numero que pinta, no la animacion.
vi.mock("@number-flow/react", () => ({
  default: ({ value }) => <span data-testid="qty">{value}</span>,
}));

// Catalogo de la sesion (lo que TabNuevo/useCatalog inyectan por contexto).
// Nombres reales del catalogo para que PRICE_MAP (modo lectura) tenga precio.
const CAT = [
  { nombre: "Brownie", precio: 4.0, cat: "Pastelería" },
  { nombre: "Chapata", precio: 1.7, cat: "Panadería" },
  { nombre: "Bollitos", precio: 1.5, cat: "Panadería" },
];

const basePedido = () => ({
  id: "abc-2049",
  cliente: "Maribel Cantón",
  numPedido: 2049,
  estado: "Sin empezar",
  pagado: false,
  fecha: "2026-09-10T10:30:00",
  tel: "612345678",
  notas: "",
  productos: [
    { id: "r1", nombre: "Brownie", unidades: 1 },
    { id: "r2", nombre: "Chapata", unidades: 2 },
    { id: "r3", nombre: "Bollitos", unidades: 2 },
  ],
});

function montar(overrides = {}, ctxOverrides = {}) {
  const ctx = {
    isDesktop: true,
    catalogo: CAT,
    requestEstadoChange: vi.fn(),
    requestPagadoChange: vi.fn(),
    openPhoneMenu: vi.fn(),
    ...ctxOverrides,
  };
  const props = {
    pedido: basePedido(),
    pedidoFromFicha: false,
    onClose: vi.fn(),
    onSaveProducts: vi.fn(async () => true),
    onSaveNotas: vi.fn(async () => true),
    onChangeFecha: vi.fn(async () => true),
    onCancel: vi.fn(),
    ...overrides,
  };
  const utils = render(
    <VyniaProvider value={ctx}>
      <OrderDetailModal {...props} />
    </VyniaProvider>,
  );
  return { ...utils, ctx, props };
}

const btn = (name) => screen.getByRole("button", { name });
const entrarEnEdicion = () => fireEvent.click(btn(/Modificar pedido/));
// Fila de una linea en edicion: el contenedor del nombre sube dos niveles
// hasta la fila que tiene los botones -, + y papelera.
const filaEdicion = (nombre) => screen.getByText(nombre).parentElement.parentElement;
const botonesFila = (nombre) => within(filaEdicion(nombre)).getAllByRole("button");
const mas = (nombre) => botonesFila(nombre)[1];
const menos = (nombre) => botonesFila(nombre)[0];
const papelera = (nombre) => botonesFila(nombre)[2];

afterEach(cleanup);

describe("OrderDetailModal · modo lectura", () => {
  it("pinta cliente, numero de pedido, cada producto con su cantidad y el total", () => {
    montar();
    expect(screen.getByText("Maribel Cantón")).toBeInTheDocument();
    expect(screen.getByText("#2049")).toBeInTheDocument();
    expect(screen.getByText("×1")).toBeInTheDocument();
    expect(screen.getAllByText("×2")).toHaveLength(2);
    // 1×4.00 + 2×1.70 + 2×1.50 = 10.40 (precios de PRICE_MAP del catalogo real)
    expect(screen.getByText("10.40€")).toBeInTheDocument();
  });

  it("sin productos cargados muestra el skeleton, no un total a 0", () => {
    montar({ pedido: { ...basePedido(), productos: [] } });
    expect(screen.queryByText(/^Total$/)).toBeNull();
    expect(screen.queryByText(/×\d/)).toBeNull();
  });

  it("el telefono abre el menu de telefono con el numero", () => {
    const { ctx } = montar();
    fireEvent.click(screen.getByText("612345678"));
    expect(ctx.openPhoneMenu).toHaveBeenCalledTimes(1);
    expect(ctx.openPhoneMenu.mock.calls[0][0]).toBe("612345678");
  });

  it("cerrar sin cambios llama a onClose directamente, sin dialogo", () => {
    const { props } = montar();
    fireEvent.click(screen.getByTitle("Cerrar detalle"));
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("¿Descartar cambios?")).toBeNull();
  });
});

describe("OrderDetailModal · modificar productos (INC-003)", () => {
  it("entrar en edicion carga las lineas del pedido tal cual, sin 'cambios sin guardar'", () => {
    montar();
    entrarEnEdicion();
    expect(screen.getByText("Modificar productos")).toBeInTheDocument();
    for (const n of ["Brownie", "Chapata", "Bollitos"]) expect(screen.getByText(n)).toBeInTheDocument();
    expect(screen.queryByText(/Cambios sin guardar/)).toBeNull();
    // 1×4 + 2×1.7 + 2×1.5 = 10.40
    expect(screen.getByText("10.40€")).toBeInTheDocument();
  });

  it("caso minimo de INC-003: lo que llega a onSaveProducts es EXACTAMENTE lo que se ve", async () => {
    const { props } = montar();
    entrarEnEdicion();
    fireEvent.click(mas("Chapata"));       // 2 → 3
    fireEvent.click(papelera("Bollitos")); // fuera
    expect(screen.getByText(/Cambios sin guardar/)).toBeInTheDocument();
    // Total estimado: 1×4 + 3×1.7 = 9.10
    expect(screen.getByText("9.10€")).toBeInTheDocument();

    fireEvent.click(btn("Guardar cambios"));
    await vi.waitFor(() => expect(props.onSaveProducts).toHaveBeenCalledTimes(1));
    const [pedido, lineas] = props.onSaveProducts.mock.calls[0];
    expect(pedido.id).toBe("abc-2049");
    expect(lineas).toEqual([
      { nombre: "Brownie", cantidad: 1, precio: 4.0, cat: "Pastelería" },
      { nombre: "Chapata", cantidad: 3, precio: 1.7, cat: "Panadería" },
    ]);
    // Guardado OK → vuelve a modo lectura
    await screen.findByRole("button", { name: /Modificar pedido/ });
    expect(screen.queryByText("Modificar productos")).toBeNull();
  });

  it("si el guardado falla, sigue en edicion con las lineas intactas (no se pierde lo editado)", async () => {
    const { props } = montar({ onSaveProducts: vi.fn(async () => undefined) });
    entrarEnEdicion();
    fireEvent.click(mas("Chapata"));
    fireEvent.click(btn("Guardar cambios"));
    await vi.waitFor(() => expect(props.onSaveProducts).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Modificar productos")).toBeInTheDocument();
    // 1×4 + 3×1.7 + 2×1.5 = 12.10: la linea subida sigue ahi
    expect(screen.getByText("12.10€")).toBeInTheDocument();
  });

  it("bajar a 0 unidades elimina la linea", () => {
    montar();
    entrarEnEdicion();
    fireEvent.click(menos("Brownie"));
    expect(screen.queryByText("Brownie")).toBeNull();
  });

  it("la busqueda añade un producto del catalogo con cantidad 1 y vacia el input; repetirlo suma 1", () => {
    const { props } = montar({ pedido: { ...basePedido(), productos: [{ id: "r1", nombre: "Brownie", unidades: 1 }] } });
    entrarEnEdicion();
    const input = screen.getByPlaceholderText("Buscar producto...");
    fireEvent.change(input, { target: { value: "chap" } });
    fireEvent.click(screen.getByRole("button", { name: /Chapata/ }));
    expect(input.value).toBe("");
    expect(screen.getByText("Chapata")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "chap" } });
    fireEvent.click(screen.getByRole("button", { name: /Chapata/ }));
    fireEvent.click(btn("Guardar cambios"));
    return vi.waitFor(() => {
      const lineas = props.onSaveProducts.mock.calls[0][1];
      expect(lineas.find(l => l.nombre === "Chapata").cantidad).toBe(2);
    });
  });
});

describe("OrderDetailModal · descartar cambios", () => {
  const conCambios = (overrides) => {
    const m = montar(overrides);
    entrarEnEdicion();
    fireEvent.click(mas("Brownie"));
    return m;
  };

  it("la X con cambios pendientes pregunta antes de cerrar; 'Seguir editando' no cierra", () => {
    const { props } = conCambios();
    fireEvent.click(screen.getByTitle("Cerrar detalle"));
    expect(screen.getByText("¿Descartar cambios?")).toBeInTheDocument();
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.click(btn("Seguir editando"));
    expect(screen.queryByText("¿Descartar cambios?")).toBeNull();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.getByText("Modificar productos")).toBeInTheDocument();
  });

  it("'Descartar' cierra el modal y sale de edicion", () => {
    const { props } = conCambios();
    fireEvent.click(screen.getByTitle("Cerrar detalle"));
    fireEvent.click(btn("Descartar"));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("el click en el fondo y el 'Cancelar' del editor tambien pasan por la confirmacion", () => {
    const { props, container } = conCambios();
    fireEvent.click(container.firstChild); // overlay
    expect(screen.getByText("¿Descartar cambios?")).toBeInTheDocument();
    fireEvent.click(btn("Seguir editando"));
    fireEvent.click(btn("Cancelar"));
    expect(screen.getByText("¿Descartar cambios?")).toBeInTheDocument();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("'Cancelar' del editor SIN cambios sale de edicion sin preguntar y sin cerrar el modal", () => {
    const { props } = montar();
    entrarEnEdicion();
    fireEvent.click(btn("Cancelar"));
    expect(screen.queryByText("¿Descartar cambios?")).toBeNull();
    expect(screen.getByRole("button", { name: /Modificar pedido/ })).toBeInTheDocument();
    expect(props.onClose).not.toHaveBeenCalled();
  });
});

describe("OrderDetailModal · estado, pagado y cancelar pasan por confirmacion", () => {
  it("los botones de estado son las transiciones del estado actual y solo PIDEN el cambio", () => {
    const { ctx, props } = montar();
    const transiciones = ESTADO_TRANSITIONS["Sin empezar"];
    expect(transiciones).toContain("Recogido");
    fireEvent.click(screen.getByRole("button", { name: /Recogido/ }));
    expect(ctx.requestEstadoChange).toHaveBeenCalledWith(expect.objectContaining({ id: "abc-2049" }), "Recogido");
    // La primaria es la primera transicion, con su verbo de accion
    fireEvent.click(screen.getByRole("button", { name: /^Preparar/ }));
    expect(ctx.requestEstadoChange).toHaveBeenLastCalledWith(expect.anything(), transiciones[0]);
    expect(ESTADOS[transiciones[0]]).toBeDefined();
    expect(props.onSaveProducts).not.toHaveBeenCalled();
  });

  it("'Marcar como pagado' pide el cambio; con pagado:true el boton dice 'Pagado'", () => {
    const { ctx } = montar();
    fireEvent.click(screen.getByTitle("Marcar como pagado"));
    expect(ctx.requestPagadoChange).toHaveBeenCalledWith(expect.objectContaining({ id: "abc-2049" }));
    cleanup();
    montar({ pedido: { ...basePedido(), pagado: true } });
    expect(screen.getByTitle("Desmarcar como pagado")).toHaveTextContent("Pagado");
    expect(screen.getByText("PAGADO")).toBeInTheDocument();
  });

  it("cancelar el pedido es en dos pasos: 'No' no hace nada, 'Sí, cancelar' llama a onCancel", () => {
    const { props } = montar();
    fireEvent.click(btn("Cancelar pedido"));
    expect(props.onCancel).not.toHaveBeenCalled();
    expect(screen.getByText("¿Cancelar?")).toBeInTheDocument();
    fireEvent.click(btn("No"));
    expect(props.onCancel).not.toHaveBeenCalled();
    expect(screen.queryByText("¿Cancelar?")).toBeNull();
    fireEvent.click(btn("Cancelar pedido"));
    fireEvent.click(btn("Sí, cancelar"));
    expect(props.onCancel).toHaveBeenCalledWith(expect.objectContaining({ id: "abc-2049" }));
  });
});

describe("OrderDetailModal · notas y fecha", () => {
  it("añadir una nota: textarea → Guardar → onSaveNotas(pedido, texto) y se cierra el editor", async () => {
    const { props } = montar();
    fireEvent.click(btn(/Añadir notas/));
    const ta = screen.getByPlaceholderText("Escribe una nota...");
    fireEvent.change(ta, { target: { value: "Sin nueces" } });
    fireEvent.click(btn("Guardar"));
    await vi.waitFor(() => expect(props.onSaveNotas).toHaveBeenCalledWith(expect.objectContaining({ id: "abc-2049" }), "Sin nueces"));
    await vi.waitFor(() => expect(screen.queryByPlaceholderText("Escribe una nota...")).toBeNull());
  });

  it("con nota existente el boton dice 'Editar notas' y el bloque de la nota abre el editor precargado", () => {
    montar({ pedido: { ...basePedido(), notas: "Recoger por la tarde" } });
    expect(screen.getByRole("button", { name: /Editar notas/ })).toBeInTheDocument();
    fireEvent.click(screen.getByText("Recoger por la tarde"));
    expect(screen.getByPlaceholderText("Escribe una nota...").value).toBe("Recoger por la tarde");
  });

  it("cambiar fecha: el input arranca con la fecha del pedido y Guardar llama a onChangeFecha con la nueva", async () => {
    const { props, container } = montar();
    fireEvent.click(btn(/Cambiar fecha de entrega/));
    const input = container.querySelector('input[type="date"]');
    expect(input.value).toBe("2026-09-10");
    fireEvent.change(input, { target: { value: "2026-09-12" } });
    fireEvent.click(btn("Guardar"));
    await vi.waitFor(() => expect(props.onChangeFecha).toHaveBeenCalledWith(expect.objectContaining({ id: "abc-2049" }), "2026-09-12"));
    await vi.waitFor(() => expect(container.querySelector('input[type="date"]')).toBeNull());
  });
});

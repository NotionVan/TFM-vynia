// FIX-89 + TEST-84: el plan de produccion (excedente) tiene que llegar a Notion.
//
// El bug: `updateSurplus` capturaba el siguiente estado desde DENTRO del updater
// de `setSurplusPlan` (`computed = next`) confiando en que React lo ejecuta de
// forma sincrona. No es asi: React 19 solo calcula el updater al vuelo cuando el
// fiber no tiene trabajo pendiente, y con el efecto de carga del plan aqui eso no
// pasa NUNCA; `computed` quedaba null y no se escribia ni localStorage ni Notion
// (INC-004 otra vez). Destapado por TEST-83.
//
// El debounce: la escritura a Notion va por RAFAGA, no por click. El POST hace
// read-modify-write sin bloqueo -> dos solapados crean paginas duplicadas, y los
// lectores del plan se quedan con la ULTIMA pagina (no suman), asi que el plan se
// leia como un valor intermedio al azar. Ese numero alimenta /sobra.
//
// Integracion real: `src/utils/surplus.js` de verdad (localStorage de jsdom), solo
// `src/api.js` mockeado.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act, within } from "@testing-library/react";

vi.mock("@number-flow/react", () => ({ default: ({ value }) => <span data-testid="qty">{value}</span> }));
const api = vi.hoisted(() => ({ loadSurplus: vi.fn(), saveSurplus: vi.fn() }));
vi.mock("../src/api.js", () => ({ notion: api, invalidateApiCache: vi.fn(), invalidatePedidosCache: vi.fn(), ttlForPath: vi.fn() }));

const { VyniaProvider } = await import("../src/context/VyniaContext.jsx");
const { SURPLUS_KEY } = await import("../src/utils/surplus.js");
const { default: TabProduccion } = await import("../src/components/TabProduccion.jsx");

const CAT = [
  { nombre: "Brownie", precio: 4, cat: "Pastelería" },
  { nombre: "Bollitos", precio: 1.5, cat: "Panadería" },
  { nombre: "Brookie", precio: 3.5, cat: "Pastelería" },
];
const FECHA = "2026-09-15";
const OTRA_FECHA = "2026-09-16";
const DATOS = () => ([
  { nombre: "Brownie", totalUnidades: 5, pedidos: [{ pedidoId: "p1", pedidoTitulo: "Pedido Ana Ruiz", cliente: "Ana Ruiz", unidades: 5, fecha: `${FECHA}T10:00:00`, estado: "Sin empezar", pagado: false, notas: "", telefono: "612345678" }] },
]);

let ui, props, utils;
async function montar(fecha = FECHA) {
  ui = { isDesktop: true, catalogo: CAT, notify: vi.fn(), requestPagadoChange: vi.fn(), renderGlassCal: vi.fn(() => null), openGlassCal: vi.fn(), setGlassCalTarget: vi.fn(), glassCalTarget: null };
  props = { produccionData: DATOS(), produccionFecha: fecha, setProduccionFecha: vi.fn(), loadProduccion: vi.fn(), produccionLoading: false, onSelectPedido: vi.fn() };
  await act(async () => { utils = render(<VyniaProvider value={ui}><TabProduccion {...props} /></VyniaProvider>); });
  fireEvent.click(screen.getByTitle("Abrir planificacion"));
  return utils;
}
const flush = () => act(async () => {});
// Deja pasar la ventana del debounce (600 ms) y resuelve la escritura.
const pasarDebounce = () => act(async () => { await vi.advanceTimersByTimeAsync(700); });
// El nombre puede salir dos veces (acordeon de pedidos + fila del plan): la fila del plan es la que tiene steppers
// queryAll (no getAll): devuelve undefined en vez de lanzar cuando la fila ya no esta
const filaPlan = (nombre) => screen.queryAllByText(nombre)
  .map(el => el.closest("div").parentElement.parentElement)
  .find(row => within(row).queryByTitle("Aumentar cantidad"));
const local = (fecha = FECHA) => JSON.parse(localStorage.getItem(SURPLUS_KEY + fecha));
const subir = (nombre) => fireEvent.click(within(filaPlan(nombre)).getByTitle("Aumentar cantidad"));
const bajar = (nombre) => fireEvent.click(within(filaPlan(nombre)).getByTitle("Reducir cantidad"));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 8, 15, 12));
  localStorage.clear();
  api.loadSurplus.mockReset(); api.saveSurplus.mockReset();
  api.loadSurplus.mockResolvedValue({ plan: {} });
  api.saveSurplus.mockResolvedValue({ ok: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("FIX-89 · el plan de excedente llega a Notion", () => {
  it("añadir desde la busqueda: localStorage AL INSTANTE, Notion tras la ventana del debounce", async () => {
    await montar();
    fireEvent.change(screen.getByPlaceholderText("Buscar producto para anadir..."), { target: { value: "boll" } });
    fireEvent.click(screen.getByRole("button", { name: /Bollitos/ }));
    await flush();
    // La cache local no espera al debounce (es sincrona y sin red)
    expect(local()).toEqual({ bollitos: 1 });
    expect(api.saveSurplus).not.toHaveBeenCalled();
    await pasarDebounce();
    expect(api.saveSurplus).toHaveBeenCalledWith(FECHA, { bollitos: 1 });
  });

  it("el SEGUNDO click y los siguientes tambien guardan (el bug: solo el primero, y aqui ninguno)", async () => {
    await montar();
    fireEvent.click(screen.getByTitle("Anadir Brookie"));
    await pasarDebounce();
    expect(api.saveSurplus).toHaveBeenLastCalledWith(FECHA, { brookie: 1 });

    subir("Brookie");
    await pasarDebounce();
    expect(api.saveSurplus).toHaveBeenLastCalledWith(FECHA, { brookie: 2 });

    subir("Brownie");
    await pasarDebounce();
    expect(api.saveSurplus).toHaveBeenLastCalledWith(FECHA, { brookie: 2, brownie: 1 });
    expect(api.saveSurplus).toHaveBeenCalledTimes(3);
    expect(local()).toEqual({ brookie: 2, brownie: 1 });
  });

  it("una RAFAGA de clicks es UNA sola escritura con el valor final (esto es lo que evita las paginas duplicadas)", async () => {
    await montar();
    fireEvent.click(screen.getByTitle("Anadir Brookie"));
    await flush();
    for (let i = 0; i < 4; i++) { subir("Brookie"); await flush(); }
    expect(within(filaPlan("Brookie")).getByTestId("qty").textContent).toBe("5");
    expect(api.saveSurplus).not.toHaveBeenCalled();

    await pasarDebounce();
    expect(api.saveSurplus).toHaveBeenCalledTimes(1);
    expect(api.saveSurplus).toHaveBeenCalledWith(FECHA, { brookie: 5 });
  });

  it("a 0 la clave desaparece y localStorage se limpia", async () => {
    await montar();
    fireEvent.click(screen.getByTitle("Anadir Brookie"));
    await pasarDebounce();
    bajar("Brookie");
    await pasarDebounce();
    expect(api.saveSurplus).toHaveBeenLastCalledWith(FECHA, {});
    expect(localStorage.getItem(SURPLUS_KEY + FECHA)).toBeNull();
    expect(filaPlan("Brookie")).toBeUndefined();
  });

  it("si Notion falla, se avisa con notify('err') y el plan local se conserva (INC-004: nada de fallos mudos)", async () => {
    api.saveSurplus.mockRejectedValueOnce(new Error("503 Notion"));
    await montar();
    fireEvent.click(screen.getByTitle("Anadir Brookie"));
    await pasarDebounce();
    expect(ui.notify).toHaveBeenCalledWith("err", expect.stringMatching(/Error guardando planificación: 503 Notion/));
    expect(local()).toEqual({ brookie: 1 });
  });

  it("el plan que llega de Notion al montar es la base de la siguiente edicion (no lo pisa {} ni el local viejo)", async () => {
    localStorage.setItem(SURPLUS_KEY + FECHA, JSON.stringify({ brownie: 1 }));
    api.loadSurplus.mockResolvedValue({ plan: { brownie: 4 } });
    await montar();
    subir("Brownie");
    await pasarDebounce();
    expect(api.saveSurplus).toHaveBeenLastCalledWith(FECHA, { brownie: 5 });
  });
});

describe("FIX-89 · el pendiente no se pierde", () => {
  it("desmontar (cambiar de pestaña) antes de la ventana FLUSEA la edicion", async () => {
    const { unmount } = await montar();
    fireEvent.click(screen.getByTitle("Anadir Brookie"));
    await flush();
    expect(api.saveSurplus).not.toHaveBeenCalled();

    await act(async () => { unmount(); });
    expect(api.saveSurplus).toHaveBeenCalledWith(FECHA, { brookie: 1 });
  });

  it("cambiar de fecha flusea lo pendiente CON LA FECHA ANTIGUA (nunca escribe en el dia equivocado)", async () => {
    await montar();
    fireEvent.click(screen.getByTitle("Anadir Brookie"));
    await flush();
    expect(api.saveSurplus).not.toHaveBeenCalled();

    await act(async () => {
      utils.rerender(<VyniaProvider value={ui}><TabProduccion {...props} produccionFecha={OTRA_FECHA} /></VyniaProvider>);
    });
    expect(api.saveSurplus).toHaveBeenCalledWith(FECHA, { brookie: 1 });
    expect(api.saveSurplus).not.toHaveBeenCalledWith(OTRA_FECHA, expect.anything());
  });

  it("ocultar la pestaña del navegador flusea lo pendiente", async () => {
    await montar();
    fireEvent.click(screen.getByTitle("Anadir Brookie"));
    await flush();
    const spy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(api.saveSurplus).toHaveBeenCalledWith(FECHA, { brookie: 1 });
    spy.mockRestore();
  });

  it("NUNCA dos escrituras solapadas: la segunda no arranca hasta que resuelve la primera", async () => {
    let resolver1;
    api.saveSurplus
      .mockImplementationOnce(() => new Promise(r => { resolver1 = r; }))
      .mockResolvedValue({ ok: true });
    await montar();

    fireEvent.click(screen.getByTitle("Anadir Brookie"));
    await pasarDebounce();
    expect(api.saveSurplus).toHaveBeenCalledTimes(1);

    // Segunda rafaga mientras la primera escritura sigue en vuelo
    subir("Brookie");
    await pasarDebounce();
    expect(api.saveSurplus).toHaveBeenCalledTimes(1);

    await act(async () => { resolver1({ ok: true }); });
    expect(api.saveSurplus).toHaveBeenCalledTimes(2);
    expect(api.saveSurplus).toHaveBeenLastCalledWith(FECHA, { brookie: 2 });
  });

  it("contrato: updateSurplus ya no captura el estado desde dentro del updater", () => {
    const src = require("fs").readFileSync(require("path").resolve(__dirname, "../src/components/TabProduccion.jsx"), "utf8");
    expect(src).not.toMatch(/let computed = null/);
    expect(src).toMatch(/surplusPlanRef\.current = next/);
    expect(src).toMatch(/SURPLUS_SAVE_MS/);
  });
});

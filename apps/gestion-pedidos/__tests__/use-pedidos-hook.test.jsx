// TEST-82 (hallazgo 7): `usePedidos` es el corazon del backoffice (609 lineas,
// las seis escrituras con optimismo+rollback, INC-003) y hasta hoy solo se
// probaba por regex sobre el fuente o con REPLICAS del reducer. Aqui se
// ejecuta el hook REAL con `renderHook` y la API mockeada: cada caso mira el
// estado que la UI pintaria (pedidos[] Y selectedPedido) y lo que se le dijo
// a Notion, no el texto del fichero.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

// Top level a proposito (regla de vitest 4.1, ver SEC-09).
const api = vi.hoisted(() => ({
  loadPedidosByDate: vi.fn(),
  cambiarEstado: vi.fn(),
  updatePage: vi.fn(),
  archivarPedido: vi.fn(),
  loadRegistros: vi.fn(),
  deleteRegistros: vi.fn(),
  crearRegistro: vi.fn(),
  crearRegistrosBatch: vi.fn(),
  crearPedido: vi.fn(),
  findOrCreateCliente: vi.fn(),
}));
const caches = vi.hoisted(() => ({ invalidateApiCache: vi.fn(), invalidatePedidosCache: vi.fn() }));
vi.mock("../src/api.js", () => ({ notion: api, ...caches }));

const usePedidos = (await import("../src/hooks/usePedidos.js")).default;

const FECHA = "2026-09-08";
const respuestaApi = () => ([
  { id: "p1", titulo: "Pedido Ana Ruiz", cliente: "Ana Ruiz", fecha: `${FECHA}T10:30:00`, estado: "Sin empezar", pagado: false, notas: "", importe: 8.5, productos: "1x Brownie, 3x Chapata", telefono: "612345678", numPedido: 2601 },
  { id: "p2", titulo: "Pedido Luis Gil", cliente: "Luis Gil", fecha: `${FECHA}`, estado: "En preparación", pagado: true, notas: "Sin nueces", importe: 4, productos: "1x Brownie", telefono: "", numPedido: 2602 },
]);

let notify, onInvalidateProduccion, onUpdateProduccionPagado;
function montar() {
  notify = vi.fn(); onInvalidateProduccion = vi.fn(); onUpdateProduccionPagado = vi.fn();
  return renderHook(() => usePedidos({ apiMode: "live", notify, onInvalidateProduccion, onUpdateProduccionPagado }));
}
// Carga la lista y abre p2 en el modal, para que cada escritura se mire en los DOS slices.
async function montarCargado() {
  api.loadPedidosByDate.mockResolvedValueOnce(respuestaApi());
  const h = montar();
  await act(async () => { await h.result.current.loadPedidos(FECHA); });
  // productos con id → el efecto de carga de registros no dispara loadRegistros
  act(() => { h.result.current.setSelectedPedido({ ...h.result.current.pedidos[1], productos: [{ id: "r1", nombre: "Brownie", unidades: 1 }] }); });
  return h;
}
const porId = (h, id) => h.result.current.pedidos.find(p => p.id === id);
const flush = () => act(async () => { await Promise.resolve(); });

beforeEach(() => { Object.values(api).forEach(f => f.mockReset()); Object.values(caches).forEach(f => f.mockReset()); });

describe("usePedidos · loadPedidos", () => {
  it("mapea la respuesta: estado efectivo, hora desde la fecha con T, cliente sin 'Pedido ', telefono en tel", async () => {
    const h = await montarCargado();
    const [a, b] = h.result.current.pedidos;
    expect(a).toMatchObject({ id: "p1", cliente: "Ana Ruiz", hora: "10:30", tel: "612345678", estado: "Sin empezar", numPedido: 2601, importe: 8.5 });
    expect(b).toMatchObject({ id: "p2", hora: "", estado: "En preparación", pagado: true, notas: "Sin nueces" });
    expect(api.loadPedidosByDate).toHaveBeenCalledWith(FECHA);
    expect(notify).not.toHaveBeenCalled(); // sin `avisar`, sin toast
    expect(h.result.current.pedidosLoading).toBe(false);
  });

  it("un pedido legacy sin Estado se deriva de los checkboxes (effectiveEstado)", async () => {
    api.loadPedidosByDate.mockResolvedValueOnce([{ id: "x", titulo: "Pedido X", fecha: FECHA, estado: null, recogido: true }]);
    const h = montar();
    await act(async () => { await h.result.current.loadPedidos(FECHA); });
    expect(h.result.current.pedidos[0].estado).toBe("Recogido");
  });

  it("avisar:true muestra el toast de N pedidos cargados; un error avisa siempre", async () => {
    api.loadPedidosByDate.mockResolvedValueOnce(respuestaApi());
    const h = montar();
    await act(async () => { await h.result.current.loadPedidos(FECHA, { avisar: true }); });
    expect(notify).toHaveBeenCalledWith("ok", "2 pedidos cargados");
    api.loadPedidosByDate.mockRejectedValueOnce(new Error("Notion 503"));
    await act(async () => { await h.result.current.loadPedidos(FECHA); });
    expect(notify).toHaveBeenLastCalledWith("err", "Error cargando: Notion 503");
    expect(h.result.current.pedidosLoading).toBe(false);
  });

  it("skipEnrich conserva productos/importe previos, preserva una entrada optimista y devuelve la MISMA referencia si nada cambio", async () => {
    const h = await montarCargado();
    const antes = h.result.current.pedidos;
    // Entrada optimista que la API aun no devuelve
    act(() => { h.result.current.setSelectedPedido(null); });
    api.loadPedidosByDate.mockResolvedValueOnce(respuestaApi().map(p => ({ ...p, productos: "", importe: 0 })));
    await act(async () => { await h.result.current.loadPedidos(FECHA, { skipEnrich: true }); });
    expect(porId(h, "p1").productos).toBe("1x Brownie, 3x Chapata");
    expect(porId(h, "p1").importe).toBe(8.5);
    expect(h.result.current.pedidos).toBe(antes); // misma firma → misma referencia (FIX-76)

    // Un cambio real de estado en la revalidacion SI produce lista nueva
    api.loadPedidosByDate.mockResolvedValueOnce(respuestaApi().map(p => p.id === "p1" ? { ...p, estado: "Recogido" } : p));
    await act(async () => { await h.result.current.loadPedidos(FECHA, { skipEnrich: true }); });
    expect(h.result.current.pedidos).not.toBe(antes);
    expect(porId(h, "p1").estado).toBe("Recogido");
    expect(h.result.current.pedidosLoading).toBe(false);
  });

  it("skipEnrich no pierde una entrada optimista que la API aun no devuelve", async () => {
    const h = await montarCargado();
    api.findOrCreateCliente.mockResolvedValueOnce({ id: "c9" });
    api.crearPedido.mockResolvedValueOnce({ id: "nuevo" });
    api.loadPedidosByDate.mockResolvedValueOnce(respuestaApi()); // el refresco de fondo de crearPedido no trae "nuevo"
    await act(async () => { await h.result.current.crearPedido({ cliente: "Eva", telefono: "600000000", fecha: FECHA, hora: "", pagado: false, notas: "", lineas: [{ nombre: "Brownie", cantidad: 1, precio: 4 }] }); });
    await flush();
    expect(h.result.current.pedidos.map(p => p.id)).toEqual(["nuevo", "p1", "p2"]);
  });
});

describe("usePedidos · cambiarEstado (optimista + rollback en los dos slices)", () => {
  it("actualiza pedidos[] y selectedPedido al instante y confirma en Notion", async () => {
    const h = await montarCargado();
    api.cambiarEstado.mockResolvedValueOnce({});
    act(() => { h.result.current.requestEstadoChange(h.result.current.selectedPedido, "Recogido"); });
    expect(h.result.current.pendingEstadoChange).toMatchObject({ nuevoEstado: "Recogido" });
    await act(async () => { h.result.current.confirmarCambioEstado(); });
    expect(h.result.current.pendingEstadoChange).toBeNull();
    expect(porId(h, "p2").estado).toBe("Recogido");
    expect(h.result.current.selectedPedido.estado).toBe("Recogido");
    expect(api.cambiarEstado).toHaveBeenCalledWith("p2", "Recogido");
    expect(onInvalidateProduccion).toHaveBeenCalledWith(FECHA);
    expect(caches.invalidatePedidosCache).toHaveBeenCalled();
  });

  it("si Notion falla, los DOS slices vuelven al estado anterior (FIX-47) y se avisa", async () => {
    const h = await montarCargado();
    api.cambiarEstado.mockRejectedValueOnce(new Error("429"));
    await act(async () => { await h.result.current.cambiarEstado(h.result.current.selectedPedido, "Recogido"); });
    expect(porId(h, "p2").estado).toBe("En preparación");
    expect(h.result.current.selectedPedido.estado).toBe("En preparación");
    expect(notify).toHaveBeenLastCalledWith("err", "429");
  });

  it("'Listo para recoger' con telefono abre el prompt de WhatsApp; sin telefono, no", async () => {
    const h = await montarCargado();
    api.cambiarEstado.mockResolvedValue({});
    await act(async () => { await h.result.current.cambiarEstado(porId(h, "p1"), "Listo para recoger"); });
    expect(h.result.current.whatsappPrompt).toEqual({ tel: "612345678", nombre: "Ana Ruiz" });
    act(() => { h.result.current.setWhatsappPrompt(null); });
    await act(async () => { await h.result.current.cambiarEstado(porId(h, "p2"), "Listo para recoger"); });
    expect(h.result.current.whatsappPrompt).toBeNull();
  });

  it("bulk con fallo parcial: solo el fallido vuelve atras, se avisa, y el modo bulk se apaga", async () => {
    const h = await montarCargado();
    act(() => { h.result.current.setBulkMode(true); h.result.current.setBulkSelected(new Set(["p1", "p2"])); });
    api.cambiarEstado.mockImplementation(async (id) => { if (id === "p2") throw new Error("boom"); });
    await act(async () => { await h.result.current.cambiarEstadoBulk("Recogido"); });
    expect(porId(h, "p1").estado).toBe("Recogido");
    expect(porId(h, "p2").estado).toBe("En preparación");
    expect(notify).toHaveBeenCalledWith("err", "1 pedido fallaron");
    expect(h.result.current.bulkMode).toBe(false);
    expect(h.result.current.bulkSelected.size).toBe(0);
  });
});

describe("usePedidos · guardarModificacion (INC-003, con el helper real)", () => {
  const nuevas = [{ nombre: "Brownie", cantidad: 1, precio: 4 }, { nombre: "Chapata", cantidad: 3, precio: 1.7 }];

  it("borra los registros viejos ANTES de crear, crea TODAS las lineas en un solo batch, y refleja lo que devuelve Notion en los dos slices", async () => {
    const h = await montarCargado();
    const orden = [];
    api.deleteRegistros.mockImplementation(async (ids) => { orden.push(`delete:${ids.join(",")}`); });
    api.crearRegistrosBatch.mockImplementation(async (_, lineas) => {
      orden.push(`batch:${lineas.map(l => `${l.cantidad}x${l.nombre}`).join(",")}`);
      return { ok: true, created: lineas.length, failed: [] };
    });
    const fresh = [{ id: "n1", nombre: "Brownie", unidades: 1 }, { id: "n2", nombre: "Chapata", unidades: 3 }];
    api.loadRegistros.mockImplementation(async () => { orden.push("refetch"); return fresh; });

    let ok;
    await act(async () => { ok = await h.result.current.guardarModificacion(h.result.current.selectedPedido, nuevas); });
    expect(ok).toBe(true);
    expect(orden).toEqual(["delete:r1", "batch:1xBrownie,3xChapata", "refetch"]);
    expect(api.crearRegistrosBatch).toHaveBeenCalledTimes(1);
    expect(h.result.current.selectedPedido.productos).toEqual(fresh);
    expect(porId(h, "p2")).toMatchObject({ productos: "1x Brownie, 3x Chapata", importe: 9.1 });
    expect(notify).toHaveBeenLastCalledWith("ok", "Pedido modificado");
    expect(onInvalidateProduccion).toHaveBeenCalledWith(FECHA);
    expect(h.result.current.pedidosLoading).toBe(false);
  });

  it("si crear falla (rechazo de red del batch), se avisa y el estado local NO cambia (nada de fingir que se guardo)", async () => {
    const h = await montarCargado();
    api.deleteRegistros.mockResolvedValue({});
    api.crearRegistrosBatch.mockRejectedValueOnce(new Error("Notion 500"));
    let ok;
    await act(async () => { ok = await h.result.current.guardarModificacion(h.result.current.selectedPedido, nuevas); });
    expect(ok).toBeUndefined();
    expect(notify).toHaveBeenLastCalledWith("err", "Notion 500");
    expect(porId(h, "p2").productos).toBe("1x Brownie");
    expect(h.result.current.selectedPedido.productos).toEqual([{ id: "r1", nombre: "Brownie", unidades: 1 }]);
    expect(h.result.current.pedidosLoading).toBe(false);
  });

  it("si el batch reporta lineas fallidas, tambien se avisa y el estado local NO cambia (PERF-29: sigue siendo fatal)", async () => {
    const h = await montarCargado();
    api.deleteRegistros.mockResolvedValue({});
    api.crearRegistrosBatch.mockResolvedValueOnce({ ok: true, created: 1, failed: ["Chapata"] });
    let ok;
    await act(async () => { ok = await h.result.current.guardarModificacion(h.result.current.selectedPedido, nuevas); });
    expect(ok).toBeUndefined();
    expect(notify).toHaveBeenLastCalledWith("err", expect.stringContaining("Chapata"));
    expect(porId(h, "p2").productos).toBe("1x Brownie");
  });

  it("si el borrado de los viejos falla, se crea igual pero se avisa con 'warn'", async () => {
    const h = await montarCargado();
    api.deleteRegistros.mockRejectedValueOnce(new Error("no"));
    api.crearRegistrosBatch.mockResolvedValue({ ok: true, created: 2, failed: [] });
    api.loadRegistros.mockResolvedValue([{ id: "n1", nombre: "Brownie", unidades: 1 }]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => { await h.result.current.guardarModificacion(h.result.current.selectedPedido, nuevas); });
    expect(api.crearRegistrosBatch).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls.at(-1)[0]).toBe("warn");
    expect(notify.mock.calls.at(-1)[1]).toMatch(/limpieza/);
  });

  it("sin lineas: aviso y CERO llamadas a la API", async () => {
    const h = await montarCargado();
    await act(async () => { await h.result.current.guardarModificacion(h.result.current.selectedPedido, []); });
    expect(notify).toHaveBeenLastCalledWith("err", "Añade al menos un producto");
    for (const f of [api.deleteRegistros, api.crearRegistrosBatch, api.loadRegistros]) expect(f).not.toHaveBeenCalled();
  });
});

describe("usePedidos · pagado, fecha, notas, cancelar", () => {
  it("pagado: optimista en ambos slices + produccion, escribe 'Pagado al reservar'; en fallo revierte todo", async () => {
    const h = await montarCargado();
    api.updatePage.mockResolvedValueOnce({});
    act(() => { h.result.current.requestPagadoChange(h.result.current.selectedPedido); });
    expect(h.result.current.pendingPagadoChange).toBeTruthy();
    await act(async () => { await h.result.current.confirmarPagadoChange(); });
    expect(porId(h, "p2").pagado).toBe(false);
    expect(h.result.current.selectedPedido.pagado).toBe(false);
    expect(onUpdateProduccionPagado).toHaveBeenCalledWith("p2", false);
    expect(api.updatePage).toHaveBeenCalledWith("p2", { "Pagado al reservar": { checkbox: false } });

    api.updatePage.mockRejectedValueOnce(new Error("fallo"));
    act(() => { h.result.current.requestPagadoChange(h.result.current.selectedPedido); });
    await act(async () => { await h.result.current.confirmarPagadoChange(); });
    expect(porId(h, "p2").pagado).toBe(false);
    expect(h.result.current.selectedPedido.pagado).toBe(false);
    expect(onUpdateProduccionPagado).toHaveBeenLastCalledWith("p2", false);
    expect(notify).toHaveBeenLastCalledWith("err", "fallo");
  });

  it("fecha: optimista (hora vacia) en ambos slices, invalida produccion de las dos fechas; en fallo restaura fecha y hora", async () => {
    const h = await montarCargado();
    act(() => { h.result.current.setSelectedPedido(porId(h, "p1")); });
    api.updatePage.mockResolvedValueOnce({});
    let ok;
    await act(async () => { ok = await h.result.current.cambiarFechaPedido(h.result.current.selectedPedido, "2026-09-12"); });
    expect(ok).toBe(true);
    expect(porId(h, "p1")).toMatchObject({ fecha: "2026-09-12", hora: "" });
    expect(h.result.current.selectedPedido).toMatchObject({ fecha: "2026-09-12", hora: "" });
    expect(api.updatePage).toHaveBeenCalledWith("p1", { "Fecha entrega": { date: { start: "2026-09-12" } } });
    expect(onInvalidateProduccion).toHaveBeenCalledWith("2026-09-12");

    api.updatePage.mockRejectedValueOnce(new Error("fallo"));
    await act(async () => { await h.result.current.cambiarFechaPedido({ ...h.result.current.selectedPedido, fecha: `${FECHA}T10:30:00`, hora: "10:30" }, "2026-09-20"); });
    expect(porId(h, "p1")).toMatchObject({ fecha: `${FECHA}T10:30:00`, hora: "10:30" });
    expect(h.result.current.selectedPedido).toMatchObject({ fecha: `${FECHA}T10:30:00`, hora: "10:30" });
  });

  it("notas: recorta, escribe rich_text (vacio si se borra) y revierte en fallo", async () => {
    const h = await montarCargado();
    api.updatePage.mockResolvedValueOnce({});
    await act(async () => { await h.result.current.cambiarNotas(h.result.current.selectedPedido, "  Con nueces  "); });
    expect(porId(h, "p2").notas).toBe("Con nueces");
    expect(h.result.current.selectedPedido.notas).toBe("Con nueces");
    expect(api.updatePage).toHaveBeenCalledWith("p2", { Notas: { rich_text: [{ type: "text", text: { content: "Con nueces" } }] } });

    api.updatePage.mockResolvedValueOnce({});
    await act(async () => { await h.result.current.cambiarNotas(h.result.current.selectedPedido, "") ; });
    expect(api.updatePage).toHaveBeenLastCalledWith("p2", { Notas: { rich_text: [] } });
    expect(notify).toHaveBeenLastCalledWith("ok", "Notas eliminadas");

    api.updatePage.mockRejectedValueOnce(new Error("fallo"));
    await act(async () => { await h.result.current.cambiarNotas(h.result.current.selectedPedido, "otra"); });
    expect(porId(h, "p2").notas).toBe("");
    expect(h.result.current.selectedPedido.notas).toBe("");
  });

  it("cancelar: sale de la lista y cierra el modal al instante; si archivar falla, vuelve a la lista", async () => {
    const h = await montarCargado();
    api.archivarPedido.mockResolvedValueOnce({});
    await act(async () => { await h.result.current.cancelarPedido(h.result.current.selectedPedido); });
    expect(h.result.current.pedidos.map(p => p.id)).toEqual(["p1"]);
    expect(h.result.current.selectedPedido).toBeNull();
    expect(api.archivarPedido).toHaveBeenCalledWith("p2");

    api.archivarPedido.mockRejectedValueOnce(new Error("fallo"));
    await act(async () => { await h.result.current.cancelarPedido(porId(h, "p1")); });
    expect(h.result.current.pedidos.map(p => p.id)).toEqual(["p1"]);
    expect(notify).toHaveBeenLastCalledWith("err", "fallo");
  });
});

describe("usePedidos · crearPedido", () => {
  const datos = { cliente: "Eva", telefono: "600000000", fecha: FECHA, hora: "12:00", pagado: true, notas: "", lineas: [{ nombre: "Brownie", cantidad: 2, precio: 4 }] };

  it("inyecta el pedido optimista al principio con Estado 'Sin empezar' y devuelve status ok", async () => {
    const h = await montarCargado();
    api.findOrCreateCliente.mockResolvedValueOnce({ id: "c9" });
    api.crearPedido.mockResolvedValueOnce({ id: "nuevo" });
    api.loadPedidosByDate.mockResolvedValueOnce(respuestaApi());
    let res;
    await act(async () => { res = await h.result.current.crearPedido(datos); });
    expect(res).toMatchObject({ status: "ok", pedidoId: "nuevo", total: 8 });
    expect(h.result.current.pedidos[0]).toMatchObject({ id: "nuevo", cliente: "Eva", estado: "Sin empezar", fecha: `${FECHA}T12:00:00`, importe: 8, productos: "2x Brownie", clienteId: "c9" });
    expect(api.crearPedido).toHaveBeenCalledWith("Eva", "c9", FECHA, "12:00", true, "", datos.lineas);
    expect(notify).toHaveBeenCalledWith("ok", expect.stringMatching(/Pedido creado.*Eva/));
  });

  it("con _warning del servidor: status warn y SOLO el aviso de error (FIX-38, el toast es de un mensaje)", async () => {
    const h = await montarCargado();
    api.crearPedido.mockResolvedValueOnce({ id: "nuevo", _warning: "1/2 productos creados. Faltan: Chapata" });
    api.loadPedidosByDate.mockResolvedValueOnce(respuestaApi());
    let res;
    await act(async () => { res = await h.result.current.crearPedido({ ...datos, selectedClienteId: "c1" }); });
    expect(res.status).toBe("warn");
    expect(api.findOrCreateCliente).not.toHaveBeenCalled();
    const toasts = notify.mock.calls.map(c => c[0]);
    expect(toasts).toContain("err");
    expect(toasts).not.toContain("ok");
  });

  it("si Notion falla al crear: status err, nada se inyecta y se avisa", async () => {
    const h = await montarCargado();
    api.findOrCreateCliente.mockResolvedValueOnce({ id: "c9" });
    api.crearPedido.mockRejectedValueOnce(new Error("timeout"));
    let res;
    await act(async () => { res = await h.result.current.crearPedido(datos); });
    expect(res).toEqual({ status: "err", message: "timeout" });
    expect(h.result.current.pedidos).toHaveLength(2);
    expect(notify).toHaveBeenLastCalledWith("err", "Error: timeout");
  });
});

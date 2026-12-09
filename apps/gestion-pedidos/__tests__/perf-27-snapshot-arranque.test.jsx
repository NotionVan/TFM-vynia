// PERF-27 / TEST-87: silueta del ultimo estado conocido al arrancar, SIN datos
// de clientes en el dispositivo (decision de Javi, 8-sep-2026).
//
// Cuatro contratos, todos por comportamiento (hook real con `renderHook`,
// TabPedidos real con `render`, localStorage real de jsdom):
//   1. Lo que queda en localStorage no lleva nombre, telefono, notas ni id de
//      cliente — se serializa y se BUSCA, no se mira el fuente.
//   2. El snapshot se borra al cerrar sesion (signOut y SIGNED_OUT).
//   3. Mientras la lista es la silueta, ninguna escritura del hook llega a la
//      API, y los botones de la tarjeta estan deshabilitados.
//   4. Al llegar la red, la silueta se sustituye ENTERA: un pedido que ya no
//      existe no sobrevive, y uno cambiado se pinta con su estado nuevo.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, render, screen, fireEvent, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const api = vi.hoisted(() => ({
  loadPedidosByDate: vi.fn(), cambiarEstado: vi.fn(), updatePage: vi.fn(), archivarPedido: vi.fn(),
  loadRegistros: vi.fn(), deleteRegistros: vi.fn(), crearRegistro: vi.fn(), crearRegistrosBatch: vi.fn(), crearPedido: vi.fn(),
  findOrCreateCliente: vi.fn(), loadPedidoByNum: vi.fn(), searchClientes: vi.fn(), loadPedidosByCliente: vi.fn(), updateCliente: vi.fn(),
}));
const caches = vi.hoisted(() => ({ invalidateApiCache: vi.fn(), invalidatePedidosCache: vi.fn(), ttlForPath: vi.fn() }));
vi.mock("../src/api.js", () => ({ notion: api, ...caches }));
const perf = vi.hoisted(() => ({ marcarPerf: vi.fn() }));
vi.mock("../src/lib/perf.js", () => perf);

const { default: usePedidos } = await import("../src/hooks/usePedidos.js");
const snap = await import("../src/utils/snapshotPedidos.js");
const { fmt } = await import("../src/utils/fmt.js");
const { VyniaProvider } = await import("../src/context/VyniaContext.jsx");
const { PedidosProvider } = await import("../src/context/PedidosContext.jsx");
const { default: TabPedidos } = await import("../src/components/TabPedidos.jsx");

const HOY = () => fmt.todayISO();
// Datos de prueba con valores RECONOCIBLES: el test los busca en el JSON.
const NOMBRE = "Ana Ruiz Zzqx";
const TEL = "612345678";
const NOTA = "Alergia frutos secos, llamar antes";
const respuestaApi = () => ([
  { id: "p1", titulo: `Pedido ${NOMBRE}`, cliente: NOMBRE, clienteId: "cli-001", fecha: `${HOY()}T10:30:00`, estado: "Sin empezar", pagado: false, notas: NOTA, importe: 8.5, productos: "1x Brownie, 3x Chapata", telefono: TEL, numPedido: 2601 },
  { id: "p2", titulo: "Pedido Luis Gil Qqzx", cliente: "Luis Gil Qqzx", clienteId: "cli-002", fecha: HOY(), estado: "En preparación", pagado: true, notas: "", importe: 4, productos: "1x Brownie", telefono: "699000111", numPedido: 2602 },
]);

// Catalogo local: sin el, el snapshot no guarda NINGUNA linea de productos
// (hallazgo 3: el filtro falla cerrado). Nombres de los pedidos de prueba.
const CATALOGO = [{ nombre: "Brownie", precio: 3 }, { nombre: "Chapata", precio: 1.5 }, { nombre: "Tarta", precio: 20 }, { nombre: "Viejo", precio: 1 }];
let notify;
const montar = (apiMode = "live") => {
  notify = vi.fn();
  return renderHook(() => usePedidos({ apiMode, notify, onInvalidateProduccion: vi.fn(), onUpdateProduccionPagado: vi.fn(), catalogo: CATALOGO }));
};
const leerRaw = () => localStorage.getItem(snap.SNAPSHOT_KEY);

beforeEach(() => {
  localStorage.clear();
  Object.values(api).forEach(f => f.mockReset());
  Object.values(caches).forEach(f => f.mockReset());
  perf.marcarPerf.mockReset();
});
afterEach(cleanup);

// ─── 1. Nada personal en el dispositivo ───
describe("PERF-27 · el snapshot no contiene datos de clientes", () => {
  it("tras cargar de la red, localStorage guarda la estructura y NO el nombre, telefono, notas ni clienteId", async () => {
    api.loadPedidosByDate.mockResolvedValueOnce(respuestaApi());
    const h = montar();
    await act(async () => { await h.result.current.loadPedidos(HOY()); });

    const raw = leerRaw();
    expect(raw).toBeTruthy();
    // Valores: ni el nombre, ni el telefono, ni la nota, ni el id de cliente.
    for (const v of [NOMBRE, "Ana", "Ruiz", TEL, "699000111", NOTA, "Alergia", "cli-001", "cli-002", "Luis Gil"]) {
      expect(raw, `el snapshot contiene «${v}»`).not.toContain(v);
    }
    // Claves: ninguna de las prohibidas aparece como clave del JSON.
    const parsed = JSON.parse(raw);
    for (const p of parsed.pedidos) {
      for (const k of snap.CAMPOS_PROHIBIDOS) expect(p, `clave «${k}» en el snapshot`).not.toHaveProperty(k);
      for (const k of Object.keys(p)) expect(snap.CAMPOS_SNAPSHOT, `clave «${k}» fuera de la allow-list`).toContain(k);
    }
    // Y si guarda lo que la silueta necesita.
    expect(parsed).toMatchObject({ v: snap.SNAPSHOT_VERSION, fecha: HOY() });
    expect(parsed.pedidos).toEqual([
      { id: "p1", fecha: `${HOY()}T10:30:00`, hora: "10:30", estado: "Sin empezar", pagado: false, numPedido: 2601, productos: "1x Brownie, 3x Chapata", importe: 8.5 },
      { id: "p2", fecha: HOY(), hora: "", estado: "En preparación", pagado: true, numPedido: 2602, productos: "1x Brownie", importe: 4 },
    ]);
  });

  it("un cambio de estado optimista tras la carga actualiza el snapshot (sigue sin datos personales)", async () => {
    api.loadPedidosByDate.mockResolvedValueOnce(respuestaApi());
    api.cambiarEstado.mockResolvedValueOnce({});
    const h = montar();
    await act(async () => { await h.result.current.loadPedidos(HOY()); });
    await act(async () => { await h.result.current.cambiarEstado(h.result.current.pedidos[0], "En preparación"); });
    const parsed = JSON.parse(leerRaw());
    expect(parsed.pedidos.find(p => p.id === "p1").estado).toBe("En preparación");
    expect(leerRaw()).not.toContain(NOMBRE);
  });

  it("construirSnapshot no copia campos nuevos del pedido aunque existan (allow-list, no spread)", () => {
    const s = snap.construirSnapshot([{ id: "x", fecha: HOY(), estado: "Sin empezar", cliente: NOMBRE, tel: TEL, email: "ana@x.es", dni: "12345678Z" }], HOY());
    expect(JSON.stringify(s)).not.toMatch(/ana@x\.es|12345678Z|Ana/);
    expect(Object.keys(s.pedidos[0]).sort()).toEqual(["estado", "fecha", "id"]);
  });

  it("productos como array (modal abierto) se aplana a texto sin arrastrar objetos enteros", () => {
    const s = snap.construirSnapshot([{ id: "x", fecha: HOY(), productos: [{ id: "r1", nombre: "Brownie", unidades: 2, cliente: NOMBRE }] }], HOY(), Date.now(), CATALOGO);
    expect(s.pedidos[0].productos).toBe("2x Brownie");
    expect(JSON.stringify(s)).not.toContain(NOMBRE);
  });

  it("en modo demo no se guarda nada (los pedidos demo llevan nombres)", async () => {
    const h = montar("demo");
    await act(async () => { await h.result.current.loadPedidos(HOY()); });
    expect(h.result.current.pedidos.length).toBeGreaterThan(0);
    expect(leerRaw()).toBeNull();
  });
});

// ─── 2. Se borra al cerrar sesion ───
describe("PERF-27 · el snapshot se limpia al cerrar sesion", () => {
  it("borrarSnapshot elimina la clave y leerSnapshot devuelve null", () => {
    snap.guardarSnapshot([{ id: "p1", fecha: HOY(), estado: "Sin empezar" }], HOY());
    expect(leerRaw()).toBeTruthy();
    snap.borrarSnapshot();
    expect(leerRaw()).toBeNull();
    expect(snap.leerSnapshot(HOY())).toBeNull();
  });

  it("AuthContext.signOut borra el snapshot antes de llamar a Supabase, y SIGNED_OUT tambien lo borra", async () => {
    vi.resetModules();
    let onChange;
    const signOut = vi.fn(async () => { /* Supabase falla o tarda: da igual */ throw new Error("red caida"); });
    vi.doMock("../src/lib/supabase.js", () => ({
      supabase: {
        auth: {
          getSession: async () => ({ data: { session: { user: { email: "u4@example.com" } } } }),
          onAuthStateChange: (cb) => { onChange = cb; return { data: { subscription: { unsubscribe() {} } } }; },
          signOut,
        },
      },
    }));
    vi.doMock("../src/lib/perf.js", () => ({ marcarPerf: vi.fn() }));
    const { AuthProvider, useAuth } = await import("../src/context/AuthContext.jsx");
    const snap2 = await import("../src/utils/snapshotPedidos.js");

    snap2.guardarSnapshot([{ id: "p1", fecha: HOY(), estado: "Sin empezar" }], HOY());
    const h = renderHook(() => useAuth(), { wrapper: AuthProvider });
    await act(async () => {});
    await act(async () => { await h.result.current.signOut().catch(() => {}); });
    expect(signOut).toHaveBeenCalled();
    expect(localStorage.getItem(snap2.SNAPSHOT_KEY)).toBeNull();

    // El camino del 401 (api.js → supabase.auth.signOut) llega como evento.
    snap2.guardarSnapshot([{ id: "p1", fecha: HOY(), estado: "Sin empezar" }], HOY());
    act(() => { onChange("SIGNED_OUT", null); });
    expect(localStorage.getItem(snap2.SNAPSHOT_KEY)).toBeNull();
    // Un TOKEN_REFRESHED no toca nada.
    snap2.guardarSnapshot([{ id: "p1", fecha: HOY(), estado: "Sin empezar" }], HOY());
    act(() => { onChange("TOKEN_REFRESHED", { user: {} }); });
    expect(localStorage.getItem(snap2.SNAPSHOT_KEY)).not.toBeNull();
    vi.doUnmock("../src/lib/supabase.js");
  });
});

// ─── 3. Acciones bloqueadas hasta reconciliar ───
describe("PERF-27 · con la silueta en pantalla no se escribe nada", () => {
  const sembrar = () => snap.guardarSnapshot([
    { id: "p1", fecha: `${HOY()}T10:30:00`, hora: "10:30", estado: "Sin empezar", pagado: false, numPedido: 2601, productos: "1x Brownie", importe: 8.5 },
    { id: "p2", fecha: HOY(), hora: "", estado: "En preparación", pagado: true, numPedido: 2602, productos: "1x Brownie", importe: 4 },
  ], HOY(), CATALOGO);

  it("el hook arranca con la silueta (sin cliente, _snapshot) y reconciliado=false", () => {
    sembrar();
    api.loadPedidosByDate.mockReturnValue(new Promise(() => {})); // la red no llega
    const h = montar();
    expect(h.result.current.pedidos).toHaveLength(2);
    expect(h.result.current.reconciliado).toBe(false);
    for (const p of h.result.current.pedidos) {
      expect(p).toMatchObject({ _snapshot: true, cliente: "", tel: "", notas: "", clienteId: null });
      expect(p.estado).toBeTruthy();
    }
  });

  it("ninguna escritura del hook llega a la API mientras no haya reconciliado; se avisa a la usuaria", async () => {
    sembrar();
    api.loadPedidosByDate.mockReturnValue(new Promise(() => {}));
    const h = montar();
    const p1 = h.result.current.pedidos[0];
    await act(async () => {
      h.result.current.requestEstadoChange(p1, "En preparación");
      await h.result.current.cambiarEstado(p1, "En preparación");
      h.result.current.requestPagadoChange(p1);
      await h.result.current.cancelarPedido(p1);
      await h.result.current.cambiarFechaPedido(p1, "2026-09-09");
      await h.result.current.cambiarNotas(p1, "hola");
      await h.result.current.guardarModificacion(p1, [{ nombre: "Brownie", cantidad: 1, precio: 2 }]);
    });
    act(() => { h.result.current.setBulkSelected(new Set(["p1", "p2"])); });
    await act(async () => { await h.result.current.cambiarEstadoBulk("Recogido"); });

    expect(api.cambiarEstado).not.toHaveBeenCalled();
    expect(api.updatePage).not.toHaveBeenCalled();
    expect(api.archivarPedido).not.toHaveBeenCalled();
    expect(api.deleteRegistros).not.toHaveBeenCalled();
    expect(api.crearRegistro).not.toHaveBeenCalled();
    expect(api.crearRegistrosBatch).not.toHaveBeenCalled();
    expect(h.result.current.pendingEstadoChange).toBeNull();
    expect(h.result.current.pendingPagadoChange).toBeNull();
    // La silueta sigue intacta: ni optimismo ni borrado local.
    expect(h.result.current.pedidos).toHaveLength(2);
    expect(h.result.current.pedidos[0].estado).toBe("Sin empezar");
    expect(notify).toHaveBeenCalledWith("warn", expect.stringMatching(/cargando/i));
  });

  it("un pagado confirmado con el pedido de la silueta (dialogo abierto antes de reconciliar) tampoco escribe", async () => {
    sembrar();
    api.loadPedidosByDate.mockReturnValue(new Promise(() => {}));
    const h = montar();
    act(() => { h.result.current.setPendingPagadoChange({ pedido: h.result.current.pedidos[0] }); });
    await act(async () => { await h.result.current.confirmarPagadoChange(); });
    expect(api.updatePage).not.toHaveBeenCalled();
  });

  it("TabPedidos pinta las tarjetas de la silueta con placeholder de cliente y los botones deshabilitados; marca `snapshot`, no `primeraTarjeta`", () => {
    sembrar();
    const pedidos = snap.leerSnapshot(HOY());
    const ui = {
      isDesktop: true, isTablet: false, headerH: 60, apiMode: "live",
      requestEstadoChange: vi.fn(), requestPagadoChange: vi.fn(), openPhoneMenu: vi.fn(),
      renderGlassCal: vi.fn(() => null), openGlassCal: vi.fn(), setGlassCalTarget: vi.fn(), glassCalTarget: null,
      notify: vi.fn(), mostrarDatos: true, setMostrarDatos: vi.fn(),
    };
    const ped = {
      pedidos, reconciliado: false, filtro: "pendientes", setFiltro: vi.fn(), filtroFecha: HOY(), setFiltroFecha: vi.fn(),
      statsTotal: 2, statsPendientes: 2, statsRecogidos: 0, statsPorPreparar: 1, statsListoRecoger: 0,
      bulkMode: false, setBulkMode: vi.fn(), bulkSelected: new Set(), setBulkSelected: vi.fn(),
      loadPedidos: vi.fn(), setEstadoPicker: vi.fn(),
    };
    const onSelectPedido = vi.fn();
    const { container } = render(
      <VyniaProvider value={ui}><PedidosProvider value={ped}><TabPedidos onSelectPedido={onSelectPedido} /></PedidosProvider></VyniaProvider>,
    );
    const cards = container.querySelectorAll(".order-card");
    expect(cards).toHaveLength(2);
    expect(container.querySelectorAll(".snapshot-placeholder")).toHaveLength(2);
    // Lo que SI se ve: estado y productos.
    expect(screen.getAllByText("1x Brownie")).toHaveLength(2);
    // Todos los botones de accion de las tarjetas, deshabilitados; pulsarlos no llama a nada.
    const botones = [...cards].flatMap(c => [...c.querySelectorAll("button")]);
    expect(botones.length).toBeGreaterThan(0);
    for (const b of botones) { expect(b).toBeDisabled(); fireEvent.click(b); }
    expect(ui.requestEstadoChange).not.toHaveBeenCalled();
    expect(ui.requestPagadoChange).not.toHaveBeenCalled();
    expect(ped.setEstadoPicker).not.toHaveBeenCalled();
    // Abrir el detalle de una tarjeta de silueta no hace nada.
    fireEvent.click(cards[0].querySelector("span[aria-label='Cargando cliente']"));
    expect(onSelectPedido).not.toHaveBeenCalled();
    expect(perf.marcarPerf).toHaveBeenCalledWith("snapshot");
    expect(perf.marcarPerf).not.toHaveBeenCalledWith("primeraTarjeta");
  });
});

// ─── 4. La red sustituye la silueta entera ───
describe("PERF-27 · al llegar la red, la silueta se reemplaza", () => {
  it("un pedido cancelado desde otro sitio desaparece, uno cambiado se pinta nuevo, y las acciones vuelven a funcionar", async () => {
    snap.guardarSnapshot([
      { id: "p1", fecha: `${HOY()}T10:30:00`, hora: "10:30", estado: "Sin empezar", pagado: false, numPedido: 2601, productos: "1x Brownie", importe: 8.5 },
      { id: "p-borrado", fecha: HOY(), hora: "", estado: "Sin empezar", pagado: false, numPedido: 2600, productos: "1x Tarta", importe: 20 },
    ], HOY(), CATALOGO);
    // Desde el bot, p1 ya esta en preparacion y p-borrado se cancelo.
    api.loadPedidosByDate.mockResolvedValueOnce([{ ...respuestaApi()[0], estado: "En preparación" }, respuestaApi()[1]]);
    api.cambiarEstado.mockResolvedValueOnce({});
    const h = montar();
    expect(h.result.current.reconciliado).toBe(false);
    await act(async () => { await h.result.current.loadPedidos(HOY()); });

    expect(h.result.current.reconciliado).toBe(true);
    const ids = h.result.current.pedidos.map(p => p.id);
    expect(ids).toEqual(["p1", "p2"]);
    expect(ids).not.toContain("p-borrado");
    const p1 = h.result.current.pedidos[0];
    expect(p1).toMatchObject({ estado: "En preparación", cliente: NOMBRE, tel: TEL, notas: NOTA });
    expect(p1._snapshot).toBeUndefined();

    await act(async () => { await h.result.current.cambiarEstado(p1, "Listo para recoger"); });
    expect(api.cambiarEstado).toHaveBeenCalledWith("p1", "Listo para recoger");
  });

  it("la revalidacion silenciosa (skipEnrich) tampoco conserva entradas de silueta ni hereda sus productos", async () => {
    snap.guardarSnapshot([
      { id: "p1", fecha: HOY(), estado: "Sin empezar", productos: "9x Viejo", importe: 99 },
      { id: "p-borrado", fecha: HOY(), estado: "Sin empezar", productos: "1x Tarta", importe: 20 },
    ], HOY(), CATALOGO);
    api.loadPedidosByDate.mockResolvedValueOnce([{ id: "p1", titulo: `Pedido ${NOMBRE}`, cliente: NOMBRE, fecha: HOY(), estado: "Recogido", productos: "1x Brownie", importe: 3 }]);
    const h = montar();
    await act(async () => { await h.result.current.loadPedidos(HOY(), { skipEnrich: true }); });
    expect(h.result.current.reconciliado).toBe(true);
    expect(h.result.current.pedidos.map(p => p.id)).toEqual(["p1"]);
    expect(h.result.current.pedidos[0]).toMatchObject({ estado: "Recogido", productos: "1x Brownie", importe: 3, cliente: NOMBRE });
  });

  it("un snapshot de otra fecha, caducado o corrupto no se pinta", () => {
    snap.guardarSnapshot([{ id: "p1", fecha: "2026-01-01", estado: "Sin empezar" }], "2026-01-01");
    expect(snap.leerSnapshot(HOY())).toBeNull();
    localStorage.setItem(snap.SNAPSHOT_KEY, JSON.stringify({ v: snap.SNAPSHOT_VERSION, fecha: HOY(), ts: Date.now() - snap.SNAPSHOT_MAX_EDAD_MS - 1, pedidos: [{ id: "p1" }] }));
    expect(snap.leerSnapshot(HOY())).toBeNull();
    localStorage.setItem(snap.SNAPSHOT_KEY, "{no es json");
    expect(snap.leerSnapshot(HOY())).toBeNull();
    // Un snapshot manipulado a mano con campos de cliente los pierde al leerse.
    localStorage.setItem(snap.SNAPSHOT_KEY, JSON.stringify({ v: snap.SNAPSHOT_VERSION, fecha: HOY(), ts: Date.now(), pedidos: [{ id: "p1", cliente: NOMBRE, tel: TEL, estado: "Sin empezar", importe: 1 }] }));
    const leido = snap.leerSnapshot(HOY());
    expect(leido[0]).toMatchObject({ id: "p1", cliente: "", tel: "", _snapshot: true });
  });

  it("en un cambio de fecha, el snapshot se guarda con la fecha de la lista cargada, no con la del filtro", async () => {
    api.loadPedidosByDate.mockResolvedValueOnce(respuestaApi());
    const h = montar();
    await act(async () => { await h.result.current.loadPedidos(HOY()); });
    // La usuaria cambia el filtro a mañana; la red de mañana no ha llegado.
    api.loadPedidosByDate.mockReturnValue(new Promise(() => {}));
    act(() => { h.result.current.setFiltroFecha("2026-12-31"); });
    await act(async () => { h.result.current.loadPedidos("2026-12-31"); });
    expect(JSON.parse(leerRaw()).fecha).toBe(HOY());
  });
});

// ─── 5. Revision de calidad-seguridad sobre PERF-27 (8-sep-2026) ───
describe("PERF-27 · hallazgos de la revision", () => {
  const sembrar = () => snap.guardarSnapshot([
    { id: "p1", fecha: `${HOY()}T10:30:00`, hora: "10:30", estado: "Sin empezar", pagado: false, numPedido: 2601, productos: "1x Brownie", importe: 8.5 },
    { id: "p2", fecha: HOY(), hora: "", estado: "En preparación", pagado: true, numPedido: 2602, productos: "1x Brownie", importe: 4 },
  ], HOY(), CATALOGO);

  it("🔴 1: si /api/pedidos falla en el arranque con silueta, la silueta se retira, reconciliado sigue false y queda un error persistente (no «aun se estan cargando»)", async () => {
    sembrar();
    api.loadPedidosByDate.mockRejectedValueOnce(new Error("Failed to fetch"));
    const h = montar();
    expect(h.result.current.pedidos).toHaveLength(2);
    await act(async () => { await h.result.current.loadPedidos(HOY()); });
    expect(h.result.current.pedidos).toEqual([]);
    expect(h.result.current.reconciliado).toBe(false);
    expect(h.result.current.errorCarga).toMatch(/No se pudo cargar/);
    expect(notify).toHaveBeenCalledWith("err", expect.stringMatching(/Error cargando/));
    // Una recarga que sale bien limpia el error y trae la lista.
    api.loadPedidosByDate.mockResolvedValueOnce(respuestaApi());
    await act(async () => { await h.result.current.loadPedidos(HOY()); });
    expect(h.result.current.errorCarga).toBeNull();
    expect(h.result.current.reconciliado).toBe(true);
    expect(h.result.current.pedidos.map(p => p.id)).toEqual(["p1", "p2"]);
  });

  it("🔴 1: un fallo de red DESPUES de reconciliar no toca la lista ni deja error persistente (solo el toast)", async () => {
    api.loadPedidosByDate.mockResolvedValueOnce(respuestaApi());
    const h = montar();
    await act(async () => { await h.result.current.loadPedidos(HOY()); });
    api.loadPedidosByDate.mockRejectedValueOnce(new Error("timeout"));
    await act(async () => { await h.result.current.loadPedidos(HOY(), { skipEnrich: true }); });
    expect(h.result.current.pedidos).toHaveLength(2);
    expect(h.result.current.errorCarga).toBeNull();
    expect(h.result.current.reconciliado).toBe(true);
  });

  it("🔴 1: TabPedidos pinta el error con un boton Reintentar que llama a loadPedidos", () => {
    const ui = {
      isDesktop: true, isTablet: false, headerH: 60, apiMode: "live",
      requestEstadoChange: vi.fn(), requestPagadoChange: vi.fn(), openPhoneMenu: vi.fn(),
      renderGlassCal: vi.fn(() => null), openGlassCal: vi.fn(), setGlassCalTarget: vi.fn(), glassCalTarget: null,
      notify: vi.fn(), mostrarDatos: true, setMostrarDatos: vi.fn(),
    };
    const ped = {
      pedidos: [], reconciliado: false, errorCarga: "No se pudo cargar la lista de pedidos", filtro: "pendientes", setFiltro: vi.fn(), filtroFecha: HOY(), setFiltroFecha: vi.fn(),
      statsTotal: 0, statsPendientes: 0, statsRecogidos: 0, statsPorPreparar: 0, statsListoRecoger: 0,
      bulkMode: false, setBulkMode: vi.fn(), bulkSelected: new Set(), setBulkSelected: vi.fn(),
      loadPedidos: vi.fn(), setEstadoPicker: vi.fn(),
    };
    render(<VyniaProvider value={ui}><PedidosProvider value={ped}><TabPedidos onSelectPedido={vi.fn()} /></PedidosProvider></VyniaProvider>);
    expect(screen.getByRole("alert")).toHaveTextContent(/No se pudo cargar/);
    fireEvent.click(screen.getByText("Reintentar"));
    expect(ped.loadPedidos).toHaveBeenCalled();
  });

  it("🟡 2: un pedido REAL (creado o abierto desde ficha) se escribe aunque la lista de hoy no haya llegado; la silueta sigue bloqueada", async () => {
    sembrar();
    api.loadPedidosByDate.mockReturnValue(new Promise(() => {})); // hoy nunca llega
    api.cambiarEstado.mockResolvedValue({});
    const h = montar();
    expect(h.result.current.reconciliado).toBe(false);
    const real = { id: "real-1", fecha: HOY(), estado: "Sin empezar", cliente: "Luis", tel: "600", pagado: false };
    act(() => { h.result.current.setPendingEstadoChange({ pedido: real, nuevoEstado: "En preparación" }); });
    await act(async () => { h.result.current.confirmarCambioEstado(); });
    expect(api.cambiarEstado).toHaveBeenCalledWith("real-1", "En preparación");
    // Y sobre la silueta, el mismo camino se bloquea.
    api.cambiarEstado.mockClear();
    act(() => { h.result.current.setPendingEstadoChange({ pedido: h.result.current.pedidos[0], nuevoEstado: "En preparación" }); });
    await act(async () => { h.result.current.confirmarCambioEstado(); });
    expect(api.cambiarEstado).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("warn", expect.stringMatching(/cargando/i));
  });

  it("🟡 3: en `productos` solo entran lineas «Nx <nombre>» con nombre del catalogo; un nombre humano escrito en un registro no llega al dispositivo; sin catalogo no entra nada", () => {
    const texto = `2x Brownie, 1x Tarta para ${NOMBRE}, Encargo de ${NOMBRE}, 3x Chapata`;
    const s = snap.construirSnapshot([{ id: "x", fecha: HOY(), estado: "Sin empezar", importe: 1, productos: texto }], HOY(), Date.now(), CATALOGO);
    expect(s.pedidos[0].productos).toBe("2x Brownie, 3x Chapata");
    expect(JSON.stringify(s)).not.toContain(NOMBRE);
    expect(snap.filtrarProductosPorCatalogo(texto, new Set())).toBe("");
    expect(snap.filtrarProductosPorCatalogo(texto, undefined)).toBe("");
    // Insensible a mayusculas, como el PRICE_MAP del catalogo.
    expect(snap.filtrarProductosPorCatalogo("1x brownie", snap.nombresDeCatalogo(CATALOGO))).toBe("1x brownie");
    // Por el hook: la lista cargada de la red pasa por el mismo filtro.
    localStorage.clear();
  });

  it("🟡 3: por el hook, el snapshot guardado tras cargar de la red tampoco lleva un nombre humano colado en productos", async () => {
    api.loadPedidosByDate.mockResolvedValueOnce([{ ...respuestaApi()[0], productos: `1x Brownie, 1x Tarta para ${NOMBRE}` }]);
    const h = montar();
    await act(async () => { await h.result.current.loadPedidos(HOY()); });
    const parsed = JSON.parse(leerRaw());
    expect(parsed.pedidos[0].productos).toBe("1x Brownie");
    expect(leerRaw()).not.toContain(NOMBRE);
  });

  it("⚪ 5: leerSnapshot descarta entradas con estado no textual o importe no numerico", () => {
    localStorage.setItem(snap.SNAPSHOT_KEY, JSON.stringify({ v: snap.SNAPSHOT_VERSION, fecha: HOY(), ts: Date.now(), pedidos: [
      { id: "ok", estado: "Sin empezar", importe: 3 },
      { id: "estado-obj", estado: { x: 1 }, importe: 3 },
      { id: "importe-str", estado: "Sin empezar", importe: "3,00 €" },
      { id: "sin-importe", estado: "Sin empezar" },
    ] }));
    expect(snap.leerSnapshot(HOY()).map(p => p.id)).toEqual(["ok"]);
  });

  it("leerSnapshot: un `ts` en el futuro mas de 60 s o una `v` distinta no se pintan (dentro de 60 s si)", () => {
    const base = { fecha: HOY(), pedidos: [{ id: "p1", estado: "Sin empezar", importe: 1 }] };
    const ahora = Date.now();
    localStorage.setItem(snap.SNAPSHOT_KEY, JSON.stringify({ ...base, v: snap.SNAPSHOT_VERSION, ts: ahora + 61000 }));
    expect(snap.leerSnapshot(HOY(), ahora)).toBeNull();
    localStorage.setItem(snap.SNAPSHOT_KEY, JSON.stringify({ ...base, v: snap.SNAPSHOT_VERSION, ts: ahora + 30000 }));
    expect(snap.leerSnapshot(HOY(), ahora)).toHaveLength(1);
    localStorage.setItem(snap.SNAPSHOT_KEY, JSON.stringify({ ...base, v: snap.SNAPSHOT_VERSION + 1, ts: ahora }));
    expect(snap.leerSnapshot(HOY(), ahora)).toBeNull();
    localStorage.setItem(snap.SNAPSHOT_KEY, JSON.stringify({ ...base, v: "1", ts: ahora }));
    expect(snap.leerSnapshot(HOY(), ahora)).toBeNull();
  });

  it("crearPedido optimista: la entrada nueva va al snapshot SIN cliente, tel, notas ni clienteId", async () => {
    api.loadPedidosByDate.mockResolvedValue(respuestaApi());
    api.findOrCreateCliente.mockResolvedValueOnce({ id: "cli-nuevo-777" });
    api.crearPedido.mockResolvedValueOnce({ id: "ped-nuevo" });
    const h = montar();
    await act(async () => { await h.result.current.loadPedidos(HOY()); });
    // La revalidacion de fondo que lanza crearPedido no debe pisar la prueba: se queda colgada.
    api.loadPedidosByDate.mockReturnValue(new Promise(() => {}));
    const NUEVO = "Pepa Nueva Qzxw"; const TELN = "655111222"; const NOTAN = "Sin lactosa, urgente";
    await act(async () => {
      await h.result.current.crearPedido({ cliente: NUEVO, telefono: TELN, fecha: HOY(), hora: "18:00", pagado: false, notas: NOTAN, lineas: [{ nombre: "Brownie", cantidad: 2, precio: 3 }], selectedClienteId: null });
    });
    expect(h.result.current.pedidos[0]).toMatchObject({ id: "ped-nuevo", cliente: NUEVO, tel: TELN, notas: NOTAN, clienteId: "cli-nuevo-777" });
    const raw = leerRaw();
    const nuevo = JSON.parse(raw).pedidos.find(p => p.id === "ped-nuevo");
    expect(nuevo).toEqual({ id: "ped-nuevo", fecha: `${HOY()}T18:00:00`, hora: "18:00", estado: "Sin empezar", pagado: false, numPedido: 0, productos: "2x Brownie", importe: 6 });
    for (const v of [NUEVO, "Pepa", TELN, NOTAN, "lactosa", "cli-nuevo-777"]) expect(raw, `«${v}» en el snapshot`).not.toContain(v);
  });

  it("contrato App.jsx: onSelectPedido ignora una tarjeta _snapshot, y el picker de estado no fabrica un pedido vacio si el id ya no esta en la lista", () => {
    const src = readFileSync(resolve(__dirname, "../src/App.jsx"), "utf8");
    const onSelect = src.slice(src.indexOf("onSelectPedido={(pedido, fromFicha) => {"), src.indexOf("ped.setSelectedPedido(pedido);"));
    expect(onSelect).toMatch(/if \(pedido\?\._snapshot\) return;/);
    expect(src).not.toMatch(/\{ id: ped\.estadoPicker\.pedidoId, fecha: "", tel: "", cliente: "" \}/);
    expect(src).toMatch(/if \(!pedido\) \{ ped\.setEstadoPicker\(null\);/);
  });
});

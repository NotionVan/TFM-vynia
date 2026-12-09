import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { notion, invalidateApiCache, invalidatePedidosCache } from "../api.js";
import { ESTADOS, effectiveEstado } from "../constants/estados.js";
import { fmt } from "../utils/fmt.js";
import { parseProductsStr } from "../utils/helpers.js";
import { computePedidoStats, computeBulkTransitions } from "../utils/stats.js";
import { aplicarModificacionProductos } from "../utils/modificarProductos.js";
import { leerSnapshot, guardarSnapshot } from "../utils/snapshotPedidos.js";

// Firma del contenido de la lista para detectar si una revalidacion de fondo
// trae algo distinto. Incluye los campos que la usuaria ve y sobre los que
// actua; `productos` e `importe` quedan fuera a proposito porque el merge de
// skipEnrich los hereda del estado previo (no vienen en esa respuesta).
//
// La nota va ENTERA, no su longitud: comparar `notas.length` dejaba pasar una
// edicion que conservara el numero de caracteres ("Sin nueces" -> "Con
// nueces"), que es un cambio real y plausible desde Notion o desde el bot. Y
// se incluyen `cliente` y `tel` por el mismo motivo por el que esta `estado`:
// vienen en la respuesta de skipEnrich y se pintan en la tarjeta. En una lista
// de decenas de elementos, el coste es el mismo (auditoría 7-sep, A7/G-6).
export function firmaLista(pedidos) {
  let out = "";
  for (const p of pedidos) {
    out += `${p.id}|${p.estado}|${p.pagado ? 1 : 0}|${p.fecha}|${p.numPedido}|${p.cliente || ""}|${p.tel || ""}|${p.notas || ""};`;
  }
  return out;
}

export default function usePedidos({ apiMode, notify, onInvalidateProduccion, onUpdateProduccionPagado, catalogo }) {
  // ─── STATE ───
  // PERF-27: la lista arranca con la SILUETA del ultimo estado conocido de hoy
  // (estructura sin datos de cliente, ver utils/snapshotPedidos.js) para que
  // la pantalla no sea un logo girando mientras Notion responde. `reconciliado`
  // dice si lo que hay en `pedidos` viene de la red: mientras sea false, cada
  // escritura del hook se niega, porque actuar sobre la silueta seria actuar
  // sobre un pedido que puede haber cambiado desde otro sitio.
  const [pedidos, setPedidos] = useState(() => (apiMode === "demo" ? [] : (leerSnapshot(fmt.todayISO()) || [])));
  const [reconciliado, setReconciliado] = useState(() => apiMode === "demo" || pedidos.length === 0);
  // `loadPedidos` es un useCallback y su cierre no ve el `reconciliado` actual:
  // el catch lo lee por ref (hallazgo 1 de la revision de PERF-27).
  const reconciliadoRef = useRef(reconciliado);
  reconciliadoRef.current = reconciliado;
  // Error PERSISTENTE de la carga inicial: si `/api/pedidos` falla con la
  // silueta en pantalla, la silueta se retira (no se puede reconciliar) y la
  // usuaria ve por que no hay lista, en vez de un toast que se va a los 3 s y
  // una lista que parece cargando para siempre. Se limpia al cargar bien.
  const [errorCarga, setErrorCarga] = useState(null);
  const [pedidosLoading, setPedidosLoading] = useState(false);
  const [filtro, setFiltro] = useState("pendientes");
  const [filtroFecha, setFiltroFecha] = useState(fmt.todayISO());
  // Fecha a la que pertenece la lista cargada de la red (no `filtroFecha`, que
  // cambia ANTES de que llegue la respuesta). Es la clave con la que se guarda
  // el snapshot, para no archivar la lista de un dia bajo la fecha de otro.
  const fechaCargada = useRef(null);

  const [selectedPedido, setSelectedPedido] = useState(null);
  const [pedidoFromFicha, setPedidoFromFicha] = useState(false);

  // Bulk selection
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkSelected, setBulkSelected] = useState(new Set());
  const [bulkLoading, setBulkLoading] = useState(false);

  // Estado / pagado dialogs
  const [estadoPicker, setEstadoPicker] = useState(null);
  const [pendingEstadoChange, setPendingEstadoChange] = useState(null);
  const [pendingPagadoChange, setPendingPagadoChange] = useState(null);

  // Phone / WhatsApp
  const [phoneMenu, setPhoneMenu] = useState(null);
  const [whatsappPrompt, setWhatsappPrompt] = useState(null);

  // Refs
  const registrosCache = useRef({});
  const pendingViewPedidoId = useRef(null);

  // ─── INVALIDATION HELPERS ───
  const invalidateSearchCache = () => { invalidatePedidosCache(); };

  // ─── SNAPSHOT (PERF-27) ───
  // Se guarda cada vez que la lista cambia y ya es de verdad (reconciliada):
  // asi la silueta de la proxima apertura incluye el ultimo cambio de estado
  // optimista, no solo la ultima respuesta de la red. Solo campos de la
  // allow-list; `guardarSnapshot` no sabe copiar otra cosa.
  useEffect(() => {
    if (apiMode === "demo" || !reconciliado || !fechaCargada.current) return;
    guardarSnapshot(pedidos, fechaCargada.current, catalogo);
  }, [pedidos, reconciliado, apiMode, catalogo]);

  // Guardia unica de las escrituras. Devuelve true si hay que ABORTAR.
  //
  // Con `pedido` delante, lo que decide es SOLO si ese pedido es una entrada
  // de la silueta (`_snapshot`): un pedido real —abierto desde la ficha de un
  // cliente o recien creado con `crearPedido`— es escribible aunque la lista
  // de hoy aun no haya llegado, porque no es una copia vieja de nada.
  // `reconciliado` solo manda en la rama SIN pedido (bulk sobre la lista).
  // Hallazgo 2 de la revision de PERF-27: la version anterior bloqueaba los
  // pedidos reales hasta reconciliar.
  const bloqueadoPorSnapshot = (pedido) => {
    if (apiMode === "demo") return false;
    const bloquear = pedido ? !!pedido._snapshot : !reconciliado;
    if (!bloquear) return false;
    notify("warn", "Espera un momento: los pedidos aun se estan cargando");
    return true;
  };

  // ─── DUAL-SLICE OPTIMISTIC UPDATE ───
  // Apply a partial update to both `pedidos[]` and `selectedPedido` when ids
  // match. Used for optimistic writes AND rollbacks. See applyPedidoUpdate.js.
  const setPedidoFields = useCallback((id, fields) => {
    setPedidos(ps => ps.map(p => p.id === id ? { ...p, ...fields } : p));
    setSelectedPedido(prev => prev && prev.id === id ? { ...prev, ...fields } : prev);
  }, []);

  // ─── LOAD PEDIDOS ───
  // `avisar`: el toast «N pedidos cargados» solo tiene sentido cuando la
  // usuaria ha pedido explícitamente una recarga y necesita saber que pasó
  // algo. Al abrir la app o al cambiar de fecha, el resultado ya se ve en la
  // pantalla: el toast solo tapaba contenido y añadía ruido a cada carga. Los
  // errores se avisan SIEMPRE, con independencia de este flag.
  const loadPedidos = useCallback(async (fechaParam, { skipEnrich = false, avisar = false } = {}) => {
    const f = fechaParam !== undefined ? fechaParam : filtroFecha;
    if (apiMode === "demo") {
      const allDemo = [
        { id: "demo-1", nombre: "Pedido María García", cliente: "María García", tel: "600123456", fecha: fmt.todayISO(), hora: "10:30", productos: "2x Cookie pistacho, 1x Brownie", importe: 8.60, estado: "En preparación", pagado: true, notas: "" },
        { id: "demo-2", nombre: "Pedido Juan López", cliente: "Juan López", tel: "612345678", fecha: fmt.todayISO(), hora: "12:00", productos: "1x Hogaza Miel, 3x Viñacaos", importe: 18.50, estado: "Sin empezar", pagado: false, notas: "Sin nueces" },
        { id: "demo-3", nombre: "Pedido Ana Ruiz", cliente: "Ana Ruiz", tel: "654321000", fecha: fmt.tomorrowISO(), hora: "", productos: "1x Tarta de queso, 2x Barra de pan", importe: 32.00, estado: "Listo para recoger", pagado: true, notas: "Recoger por la tarde" },
        { id: "demo-4", nombre: "Pedido Carlos", cliente: "Carlos Martín", tel: "677888999", fecha: fmt.todayISO(), hora: "09:00", productos: "4x Magdalenas, 2x Bollitos", importe: 9.60, estado: "Recogido", pagado: true, notas: "" },
        { id: "demo-5", nombre: "Pedido Laura", cliente: "Laura Sánchez", tel: "611222333", fecha: fmt.dayAfterISO(), hora: "11:00", productos: "1x Bizcocho naranja, 1x Granola", importe: 8.80, estado: "Incidencia", pagado: false, notas: "Llamar antes" },
      ];
      setPedidos(f ? allDemo.filter(p => (p.fecha || "").startsWith(f)) : allDemo);
      return;
    }

    if (!skipEnrich) setPedidosLoading(true);
    try {
      const pedidosData = await notion.loadPedidosByDate(f);

      const mapped = (Array.isArray(pedidosData) ? pedidosData : []).map(p => {
        const raw = { estado: p.estado, recogido: !!p.recogido, noAcude: !!p.noAcude, incidencia: !!p.incidencia };
        return {
          id: p.id,
          nombre: p.titulo || "",
          fecha: p.fecha || "",
          estado: effectiveEstado(raw),
          pagado: !!p.pagado,
          notas: p.notas || "",
          importe: p.importe || 0,
          productos: p.productos || "",
          tel: p.telefono || "",
          numPedido: p.numPedido || 0,
          hora: p.fecha?.includes("T") ? p.fecha.split("T")[1]?.substring(0, 5) : "",
          cliente: p.cliente || (p.titulo || "").replace(/^Pedido\s+/i, ""),
          clienteId: p.clienteId || null,
        };
      });

      if (skipEnrich) {
        setPedidos(prev => {
          const prevMap = {};
          for (const p of prev) { prevMap[p.id] = p; }
          const mappedIds = new Set(mapped.map(p => p.id));
          const merged = mapped.map(p => {
            const existing = prevMap[p.id];
            // PERF-27: de una entrada de snapshot no se hereda nada — sus
            // productos/importe son la copia vieja, y esta respuesta trae los
            // buenos (o no trae ese pedido, y entonces desaparece).
            if (existing && !existing._snapshot && (existing.productos || existing.importe)) {
              return { ...p, productos: existing.productos, importe: existing.importe };
            }
            return p;
          });
          // Preserve optimistic entries not yet in API response. Las de
          // snapshot NO se conservan: un pedido cancelado desde el bot no
          // puede seguir en pantalla porque ayer estaba (PERF-27).
          for (const p of prev) {
            if (!mappedIds.has(p.id) && !p._snapshot) merged.unshift(p);
          }
          // PERF-24 (antes PERF-12): si la revalidacion silenciosa trae
          // exactamente lo mismo, devolver `prev` conserva la identidad
          // referencial y evita re-renders en cascada en toda la lista.
          //
          // La version anterior comparaba longitud + primer y ultimo id, y eso
          // tenia un falso negativo serio: cambiar el estado de un pedido que
          // no fuera ni el primero ni el ultimo no alteraba ninguna de las tres
          // cosas, asi que la respuesta buena se DESCARTABA. En la practica, un
          // pedido marcado como recogido desde otro dispositivo o desde el bot
          // no llegaba nunca a la pantalla hasta cambiar de fecha o recargar a
          // mano.
          //
          // Ahora se compara una firma del contenido que importa. Sigue siendo
          // una sola pasada O(n) sobre una lista de decenas de elementos, se
          // conserva la ganancia de PERF-12, y desaparece el falso negativo.
          // Solo aplica al camino skipEnrich (revalidacion de fondo); la carga
          // inicial, la recarga manual y el refresco post-escritura siguen
          // actualizando siempre.
          if (prev.length === merged.length && prev.length > 0 && !prev.some(p => p._snapshot) && firmaLista(prev) === firmaLista(merged)) {
            return prev;
          }
          return merged;
        });
        fechaCargada.current = f;
        setReconciliado(true);
        setErrorCarga(null);
        return;
      }

      fechaCargada.current = f;
      setPedidos(mapped);
      setReconciliado(true);
      setErrorCarga(null);
      if (avisar) {
        notify("ok", `${mapped.length} pedido${mapped.length !== 1 ? "s" : ""} cargado${mapped.length !== 1 ? "s" : ""}`);
      }
    } catch (err) {
      notify("err", "Error cargando: " + (err.message || "desconocido").substring(0, 100));
      if (!reconciliadoRef.current) {
        // La silueta prometia una lista que no va a llegar: se retira, y el
        // motivo se queda en pantalla hasta que una carga salga bien. Sin
        // esto, cada toque decia «aun se estan cargando» siendo falso.
        setPedidos(ps => ps.filter(p => !p._snapshot));
        setErrorCarga("No se pudo cargar la lista de pedidos");
      }
    } finally {
      setPedidosLoading(false);
    }
  }, [apiMode, filtroFecha, notify]);

  // ─── LOAD REGISTROS FOR SELECTED PEDIDO (with in-memory cache) ───
  useEffect(() => {
    if (!selectedPedido || apiMode === "demo") return;
    const hasIds = Array.isArray(selectedPedido.productos) && selectedPedido.productos.length > 0 && selectedPedido.productos[0]?.id;
    if (hasIds) return;
    const cached = registrosCache.current[selectedPedido.id];
    if (cached && Date.now() - cached.ts < 60000) {
      setSelectedPedido(prev => prev && prev.id === selectedPedido.id ? { ...prev, productos: cached.data } : prev);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const prods = await notion.loadRegistros(selectedPedido.id);
        if (!cancelled && Array.isArray(prods) && prods.length > 0) {
          registrosCache.current[selectedPedido.id] = { ts: Date.now(), data: prods };
          setSelectedPedido(prev => prev && prev.id === selectedPedido.id ? { ...prev, productos: prods } : prev);
        }
      } catch { /* ignore */ }
    })();
    return () => { cancelled = true; };
  }, [selectedPedido?.id, apiMode]);

  // ─── PENDING VIEW PEDIDO (race condition workaround) ───
  useEffect(() => {
    if (!pendingViewPedidoId.current) return;
    const found = pedidos.find(p => p.id === pendingViewPedidoId.current);
    if (found) {
      pendingViewPedidoId.current = null;
      setSelectedPedido({
        ...found,
        pedidoTitulo: found.nombre,
        tel: found.tel, telefono: found.tel,
        productos: typeof found.productos === "string"
          ? parseProductsStr(found.productos)
          : (Array.isArray(found.productos) ? found.productos : []),
      });
    }
  }, [pedidos]);

  // ─── CAMBIAR ESTADO ───
  const requestEstadoChange = (pedido, nuevoEstado, opts = {}) => {
    if (!opts.isBulk && bloqueadoPorSnapshot(pedido)) return;
    setPendingEstadoChange({ pedido, nuevoEstado, ...opts });
    if (!opts.keepPicker) setEstadoPicker(null);
  };

  const confirmarCambioEstado = () => {
    if (!pendingEstadoChange) return;
    const { pedido, nuevoEstado, isBulk } = pendingEstadoChange;
    setPendingEstadoChange(null);
    if (isBulk) {
      cambiarEstadoBulk(nuevoEstado);
    } else {
      cambiarEstado(pedido, nuevoEstado);
    }
  };

  const cambiarEstado = async (pedido, nuevoEstado) => {
    if (bloqueadoPorSnapshot(pedido)) return;
    if (apiMode === "demo") {
      setPedidoFields(pedido.id, { estado: nuevoEstado });
      notify("ok", ESTADOS[nuevoEstado]?.label || nuevoEstado);
      if (nuevoEstado === "Listo para recoger" && (pedido.telefono || pedido.tel)) {
        setWhatsappPrompt({ tel: pedido.telefono || pedido.tel, nombre: pedido.cliente || pedido.titulo || pedido.nombre });
      }
      return;
    }
    // Optimistic dual-slice update; rollback restores both on failure.
    const prevEstado = pedido.estado;
    setPedidoFields(pedido.id, { estado: nuevoEstado });
    notify("ok", `${ESTADOS[nuevoEstado]?.icon || ""} ${ESTADOS[nuevoEstado]?.label || nuevoEstado}`);
    if (nuevoEstado === "Listo para recoger" && (pedido.telefono || pedido.tel)) {
      setWhatsappPrompt({ tel: pedido.telefono || pedido.tel, nombre: pedido.cliente || pedido.titulo || pedido.nombre });
    }
    try {
      await notion.cambiarEstado(pedido.id, nuevoEstado);
      onInvalidateProduccion(pedido.fecha); invalidateSearchCache();
    } catch (err) {
      // Rollback both pedidos[] AND selectedPedido (P1-01)
      setPedidoFields(pedido.id, { estado: prevEstado });
      notify("err", err.message);
    }
  };

  // ─── BULK ESTADO CHANGE ───
  const cambiarEstadoBulk = async (nuevoEstado) => {
    if (bloqueadoPorSnapshot()) return;
    const selected = pedidos.filter(p => bulkSelected.has(p.id) && !p._snapshot);
    if (selected.length === 0) return;
    setBulkLoading(true);
    const prevEstados = new Map(selected.map(p => [p.id, p.estado]));
    setPedidos(ps => ps.map(p => bulkSelected.has(p.id) ? { ...p, estado: nuevoEstado } : p));

    let failCount = 0;
    if (apiMode !== "demo") {
      const results = await Promise.allSettled(
        selected.map(p => notion.cambiarEstado(p.id, nuevoEstado))
      );
      const failedIds = new Set();
      results.forEach((r, i) => { if (r.status === "rejected") failedIds.add(selected[i].id); });
      failCount = failedIds.size;
      if (failCount > 0) {
        setPedidos(ps => ps.map(p => failedIds.has(p.id) ? { ...p, estado: prevEstados.get(p.id) } : p));
        notify("err", `${failCount} pedido${failCount > 1 ? "s" : ""} fallaron`);
      }
      onInvalidateProduccion(); invalidateSearchCache();
    }

    if (failCount === 0) notify("ok", `${selected.length} pedidos → ${ESTADOS[nuevoEstado]?.label || nuevoEstado}`);
    setBulkMode(false);
    setBulkSelected(new Set());
    setBulkLoading(false);
  };

  // ─── CANCEL PEDIDO ───
  const cancelarPedido = async (pedido) => {
    if (bloqueadoPorSnapshot(pedido)) return;
    if (apiMode === "demo") {
      setPedidos(ps => ps.filter(p => p.id !== pedido.id));
      setSelectedPedido(null);
      notify("ok", "Pedido cancelado");
      return;
    }
    // Optimistic: remove from UI immediately
    setPedidos(ps => ps.filter(p => p.id !== pedido.id));
    setSelectedPedido(null);
    notify("ok", "Pedido cancelado");
    try {
      await notion.archivarPedido(pedido.id);
      onInvalidateProduccion(pedido.fecha); invalidateSearchCache();
    } catch (err) {
      // Rollback: re-add pedido
      setPedidos(ps => [pedido, ...ps]);
      notify("err", err.message);
    }
  };

  // ─── CLEANUP ORPHAN REGISTROS ───
  const cleanupOrphanRegistros = async () => {
    if (apiMode === "demo") { notify("err", "No disponible en modo demo"); return; }
    notify("ok", "Buscando registros huérfanos...");
    try {
      const { orphanIds = [], count = 0 } = await notion.findOrphanRegistros();
      if (count === 0) {
        notify("ok", "No hay registros huérfanos");
      } else {
        notify("ok", `${count} huérfanos encontrados. Archivando...`);
        for (let i = 0; i < orphanIds.length; i += 10) {
          await notion.deleteRegistros(orphanIds.slice(i, i + 10));
          notify("ok", `Archivando... ${Math.min(i + 10, count)}/${count}`);
        }
        invalidateApiCache();
        notify("ok", `Limpieza completada: ${count} registros archivados`);
      }
    } catch (err) {
      notify("err", "Error limpieza: " + (err.message || "").substring(0, 100));
    }

    // P1-04: detection-only pass for clientes without pedidos. NOT atomic with
    // the registros cleanup above — runs even if that one failed, because it's
    // independent and informational. We do NOT archive clientes here; surfacing
    // the count + log lets the user decide manually.
    try {
      const orphanRes = await notion.findOrphanClientes();
      const list = Array.isArray(orphanRes?.orphans) ? orphanRes.orphans : [];
      const orphanCount = orphanRes?.count ?? list.length;
      if (orphanCount === 0) {
        notify("ok", "Sin clientes huérfanos");
      } else {
        // Log full detail for inspection (no auto-delete).
        // eslint-disable-next-line no-console
        console.log("[orphan-clientes] detection only — manual review:", {
          count: orphanCount,
          total_clientes: orphanRes?.total_clientes,
          referenced_clientes: orphanRes?.referenced_clientes,
          orphans: list.slice(0, 50), // cap log payload
        });
        notify("warn", `${orphanCount} clientes huérfanos detectados (ver consola). No se han borrado.`);
      }
    } catch (err) {
      notify("err", "Error detectando clientes huérfanos: " + (err.message || "").substring(0, 100));
    }
  };

  // ─── CHANGE DELIVERY DATE ───
  const cambiarFechaPedido = async (pedido, newFecha) => {
    if (!newFecha) return;
    if (bloqueadoPorSnapshot(pedido)) return;
    if (apiMode === "demo") {
      setPedidoFields(pedido.id, { fecha: newFecha, hora: "" });
      notify("ok", "Fecha actualizada");
      return true;
    }
    // Optimistic dual-slice update (P1-02): keeps the open detail modal in
    // sync with the list. Pre-2.18.4 only the list was updated, so the modal
    // showed stale fecha until reopened.
    const prevFecha = pedido.fecha;
    const prevHora = pedido.hora;
    setPedidoFields(pedido.id, { fecha: newFecha, hora: "" });
    notify("ok", "Fecha actualizada");
    try {
      await notion.updatePage(pedido.id, { "Fecha entrega": { date: { start: newFecha } } });
      onInvalidateProduccion(pedido.fecha); onInvalidateProduccion(newFecha); invalidateSearchCache();
      return true;
    } catch (err) {
      // Rollback both slices
      setPedidoFields(pedido.id, { fecha: prevFecha, hora: prevHora });
      notify("err", err.message);
    }
  };

  // ─── MODIFY NOTAS ───
  const cambiarNotas = async (pedido, newNotas) => {
    if (bloqueadoPorSnapshot(pedido)) return;
    const trimmed = (newNotas || "").trim();
    if (apiMode === "demo") {
      setPedidos(ps => ps.map(p => p.id === pedido.id ? { ...p, notas: trimmed } : p));
      if (selectedPedido?.id === pedido.id) setSelectedPedido(prev => prev ? { ...prev, notas: trimmed } : prev);
      notify("ok", trimmed ? "Notas actualizadas" : "Notas eliminadas");
      return true;
    }
    // Optimistic: update UI immediately
    const prevNotas = pedido.notas;
    setPedidos(ps => ps.map(p => p.id === pedido.id ? { ...p, notas: trimmed } : p));
    if (selectedPedido?.id === pedido.id) setSelectedPedido(prev => prev ? { ...prev, notas: trimmed } : prev);
    notify("ok", trimmed ? "Notas actualizadas" : "Notas eliminadas");
    try {
      await notion.updatePage(pedido.id, {
        "Notas": { rich_text: trimmed ? [{ type: "text", text: { content: trimmed } }] : [] }
      });
      invalidateSearchCache();
      return true;
    } catch (err) {
      // Rollback on failure
      setPedidos(ps => ps.map(p => p.id === pedido.id ? { ...p, notas: prevNotas } : p));
      if (selectedPedido?.id === pedido.id) setSelectedPedido(prev => prev ? { ...prev, notas: prevNotas } : prev);
      notify("err", err.message);
    }
  };

  // ─── PAGADO ───
  const requestPagadoChange = (pedido) => {
    if (bloqueadoPorSnapshot(pedido)) return;
    setPendingPagadoChange({ pedido });
  };

  const confirmarPagadoChange = async () => {
    if (!pendingPagadoChange) return;
    const { pedido } = pendingPagadoChange;
    setPendingPagadoChange(null);
    if (bloqueadoPorSnapshot(pedido)) return;
    const newVal = !pedido.pagado;
    const updateLocal = () => {
      setPedidos(ps => ps.map(p => p.id === pedido.id ? { ...p, pagado: newVal } : p));
      if (selectedPedido?.id === pedido.id) setSelectedPedido(prev => prev ? { ...prev, pagado: newVal } : prev);
      onUpdateProduccionPagado(pedido.id, newVal);
    };
    if (apiMode === "demo") {
      updateLocal();
      notify("ok", newVal ? "Marcado como pagado" : "Desmarcado como pagado");
      return;
    }
    updateLocal();
    try {
      await notion.updatePage(pedido.id, {
        "Pagado al reservar": { checkbox: newVal }
      });
      invalidateSearchCache();
      notify("ok", newVal ? "Marcado como pagado" : "Desmarcado como pagado");
    } catch (err) {
      const rollback = () => {
        setPedidos(ps => ps.map(p => p.id === pedido.id ? { ...p, pagado: !newVal } : p));
        if (selectedPedido?.id === pedido.id) setSelectedPedido(prev => prev ? { ...prev, pagado: !newVal } : prev);
        onUpdateProduccionPagado(pedido.id, !newVal);
      };
      rollback();
      notify("err", err.message);
    }
  };

  // ─── MODIFY PRODUCTS ───
  const guardarModificacion = async (pedido, newLineas) => {
    if (bloqueadoPorSnapshot(pedido)) return;
    if (newLineas.length === 0) { notify("err", "Añade al menos un producto"); return; }
    const newImporte = newLineas.reduce((s, l) => s + l.cantidad * l.precio, 0);
    const newProdsStr = newLineas.map(l => `${l.cantidad}x ${l.nombre}`).join(", ");
    if (apiMode === "demo") {
      const newProds = newLineas.map(l => ({ nombre: l.nombre, unidades: l.cantidad }));
      setSelectedPedido(prev => prev ? { ...prev, productos: newProds } : prev);
      setPedidos(ps => ps.map(p => p.id === pedido.id ? { ...p, importe: newImporte, productos: newProdsStr } : p));
      notify("ok", "Pedido modificado");
      return true;
    }
    setPedidosLoading(true);
    try {
      // Delete-then-create order. See utils/modificarProductos.js for why.
      const { freshProds, deleteWarning, repairWarning } = await aplicarModificacionProductos({
        pedido,
        newLineas,
        notion,
      });

      delete registrosCache.current[pedido.id];
      if (freshProds.length > 0) {
        registrosCache.current[pedido.id] = { ts: Date.now(), data: freshProds };
      }
      setSelectedPedido(prev => prev ? { ...prev, productos: freshProds } : prev);
      setPedidos(ps => ps.map(p => p.id === pedido.id ? { ...p, importe: newImporte, productos: newProdsStr } : p));
      onInvalidateProduccion(pedido.fecha); invalidateSearchCache();
      if (repairWarning) notify("warn", `Pedido modificado, pero ${repairWarning}`);
      else notify(deleteWarning ? "warn" : "ok", deleteWarning ? "Pedido modificado, pero la limpieza de registros antiguos falló" : "Pedido modificado");
      return true;
    } catch (err) {
      notify("err", err.message);
    } finally {
      setPedidosLoading(false);
    }
  };

  // ─── PHONE MENU ───
  const openPhoneMenu = (tel, e) => {
    e.stopPropagation();
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    setPhoneMenu({ tel, x: rect.left + rect.width / 2, y: rect.bottom + 4 });
  };

  // ─── CREATE ORDER ───
  const crearPedido = async ({ cliente, telefono, fecha, hora, pagado, notas, lineas, selectedClienteId }) => {
    if (apiMode === "demo") {
      const total = lineas.reduce((s, l) => s + l.cantidad * l.precio, 0);
      const prodsStr = lineas.map(l => `${l.cantidad}x ${l.nombre}`).join(", ");
      const demoId = `demo-${Date.now()}`;
      setPedidos(ps => [{
        id: demoId, nombre: `Pedido ${cliente}`, cliente, tel: telefono,
        fecha: hora ? `${fecha}T${hora}:00` : fecha, hora,
        productos: prodsStr, importe: total, estado: "Sin empezar", pagado, notas,
      }, ...ps]);
      notify("ok", `✓ Pedido creado: ${cliente} — €${total.toFixed(2)}`);
      return { status: "ok", cliente, total, pedidoId: demoId };
    }

    setPedidosLoading(true);
    try {
      let clientePageId = selectedClienteId;
      if (!clientePageId) {
        const clienteRes = await notion.findOrCreateCliente(cliente, telefono);
        if (!clienteRes?.id) throw new Error("No se pudo crear/encontrar el cliente");
        clientePageId = clienteRes.id;
      }
      const pedidoRes = await notion.crearPedido(cliente, clientePageId, fecha, hora, pagado, notas, lineas);
      const total = lineas.reduce((s, l) => s + l.cantidad * l.precio, 0);
      const prodsStr = lineas.map(l => `${l.cantidad}x ${l.nombre}`).join(", ");
      const fechaFull = hora ? `${fecha}T${hora}:00` : fecha;

      // Optimistic UI: inject the new order into local state immediately
      setPedidos(ps => [{
        id: pedidoRes.id, nombre: `Pedido ${cliente}`, cliente, tel: telefono,
        fecha: fechaFull, hora: hora || "",
        productos: prodsStr, importe: total, estado: "Sin empezar",
        pagado, notas, numPedido: 0, clienteId: clientePageId,
      }, ...ps]);

      // Invalidate caches BEFORE background refresh (otherwise loadPedidos reads stale cache)
      invalidateSearchCache();
      onInvalidateProduccion(fecha);
      // Background refresh to get server-enriched data (numPedido, etc.)
      loadPedidos(undefined, { skipEnrich: true });

      // If products failed, show ONLY the warning (not the success toast — they overwrite each other)
      if (pedidoRes._warning) {
        notify("err", pedidoRes._warning);
        return { status: "warn", warning: pedidoRes._warning, cliente, total, pedidoId: pedidoRes.id, telefono, fecha, hora, pagado, notas, lineas };
      }
      notify("ok", `✓ Pedido creado en Notion: ${cliente} — €${total.toFixed(2)}`);
      return { status: "ok", cliente, total, pedidoId: pedidoRes.id, telefono, fecha, hora, pagado, notas, lineas };
    } catch (err) {
      notify("err", "Error: " + (err.message || "").substring(0, 100));
      return { status: "err", message: err.message || "Error desconocido" };
    } finally {
      setPedidosLoading(false);
    }
  };

  // ─── VIEW CREATED ORDER ───
  const verPedidoCreado = (pedidoId, resultData) => {
    const found = pedidos.find(p => p.id === pedidoId);
    if (found) {
      setSelectedPedido({
        ...found,
        pedidoTitulo: found.nombre,
        tel: found.tel, telefono: found.tel,
        productos: typeof found.productos === "string"
          ? parseProductsStr(found.productos)
          : (Array.isArray(found.productos) ? found.productos : []),
      });
    } else if (resultData) {
      const cr = resultData;
      const fechaFull = cr.hora ? `${cr.fecha}T${cr.hora}:00` : cr.fecha;
      setSelectedPedido({
        id: pedidoId,
        nombre: `Pedido ${cr.cliente}`,
        pedidoTitulo: `Pedido ${cr.cliente}`,
        cliente: cr.cliente,
        tel: cr.telefono || "", telefono: cr.telefono || "",
        fecha: fechaFull,
        hora: cr.hora || "",
        estado: "Sin empezar",
        pagado: !!cr.pagado,
        notas: cr.notas || "",
        productos: (cr.lineas || []).map(l => ({ nombre: l.nombre, unidades: l.cantidad })),
        importe: cr.total || 0,
        numPedido: 0,
      });
      pendingViewPedidoId.current = pedidoId;
    } else {
      pendingViewPedidoId.current = pedidoId;
    }
  };

  // ─── STATS (single-pass, memoized) ───
  const { statsTotal, statsPendientes, statsRecogidos, statsPorPreparar, statsListoRecoger } = useMemo(
    () => computePedidoStats(pedidos), [pedidos]
  );

  // ─── BULK TRANSITIONS ───
  const bulkTransitions = useMemo(
    () => computeBulkTransitions(pedidos, bulkSelected), [bulkSelected, pedidos]
  );

  return {
    // State
    pedidos, pedidosLoading, reconciliado, errorCarga,
    selectedPedido, setSelectedPedido,
    pedidoFromFicha, setPedidoFromFicha,
    filtro, setFiltro, filtroFecha, setFiltroFecha,
    bulkMode, setBulkMode, bulkSelected, setBulkSelected, bulkLoading,
    estadoPicker, setEstadoPicker,
    pendingEstadoChange, setPendingEstadoChange,
    pendingPagadoChange, setPendingPagadoChange,
    phoneMenu, setPhoneMenu,
    whatsappPrompt, setWhatsappPrompt,
    registrosCache,
    // Stats
    statsTotal, statsPendientes, statsRecogidos, statsPorPreparar, statsListoRecoger,
    bulkTransitions,
    // Handlers
    loadPedidos, cambiarEstado, cambiarEstadoBulk,
    requestEstadoChange, confirmarCambioEstado,
    requestPagadoChange, confirmarPagadoChange,
    cancelarPedido, cleanupOrphanRegistros,
    cambiarFechaPedido, cambiarNotas, guardarModificacion,
    openPhoneMenu, crearPedido, verPedidoCreado,
    invalidateSearchCache,
  };
}

import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from "react";
import { invalidateApiCache } from "./api.js";
import { VYNIA_LOGO } from "./constants/brand.js";
import { ESTADOS, ESTADO_TRANSITIONS } from "./constants/estados.js";
import I from "./components/Icons.jsx";
import useBreakpoint from "./hooks/useBreakpoint.js";
import useTooltip from "./hooks/useTooltip.js";
import useVersionCheck from "./hooks/useVersionCheck.js";
import useCatalog from "./hooks/useCatalog.js";
import useGlassCalendar from "./hooks/useGlassCalendar.jsx";
import usePedidos from "./hooks/usePedidos.js";
import useProduccion from "./hooks/useProduccion.js";
import ConfirmEstadoDialog from "./components/ConfirmEstadoDialog.jsx";
import ConfirmPagadoDialog from "./components/ConfirmPagadoDialog.jsx";
import WhatsAppPrompt from "./components/WhatsAppPrompt.jsx";
import PhoneMenuPopover from "./components/PhoneMenuPopover.jsx";
import HelpOverlay from "./components/HelpOverlay.jsx";
import HorarioEditor from "./components/HorarioEditor.jsx";
import { loadHorarioLocal, loadHorario as loadHorarioAsync } from "./utils/horario.js";
import { marcarPerf } from "./lib/perf.js";
import { MODO_DEMO } from "./lib/demo.js";
import useRetardo from "./hooks/useRetardo.js";
import AppSkeleton from "./components/AppSkeleton.jsx";
import TabPedidos from "./components/TabPedidos.jsx";
import { VyniaProvider } from "./context/VyniaContext.jsx";
import { PedidosProvider } from "./context/PedidosContext.jsx";
import { AuthProvider, useAuth } from "./context/AuthContext.jsx";
import LoginScreen from "./components/LoginScreen.jsx";

// PERF-29: TabNuevo, TabProduccion y OrderDetailModal arrastran
// @number-flow/react (y OrderDetailModal ademas TabNuevo, por el flujo de
// modificar productos) y la app siempre arranca en la pestaña "pedidos" — no
// tiene sentido pagar ese peso en el chunk principal para quien nunca abre
// las otras dos pestañas ni un detalle. `import()` (no la ruta del modulo a
// pelo) para que Vite lo separe en su propio chunk; las funciones `preload*`
// exponen ESA MISMA promesa de import para poder dispararla en ocio (mas
// abajo, junto a la precarga de produccion) sin duplicar el fetch: cuando
// React.lazy la vuelva a pedir, el modulo ya esta en cache y resuelve al
// instante — el Suspense de mas abajo no llega a mostrar su fallback.
const preloadTabNuevo = () => import("./components/TabNuevo.jsx");
const preloadTabProduccion = () => import("./components/TabProduccion.jsx");
const preloadOrderDetailModal = () => import("./components/OrderDetailModal.jsx");
const TabNuevo = lazy(preloadTabNuevo);
const TabProduccion = lazy(preloadTabProduccion);
const OrderDetailModal = lazy(preloadOrderDetailModal);

// Fallback de los Suspense de arriba: la MISMA barra fina que ya usa el
// componente para la recarga con datos en pantalla ("recargando" más abajo)
// — casi nunca llega a pintarse porque el chunk suele estar precargado, y si
// lo hace, es el mismo lenguaje visual que la app ya usa para "esto tarda un
// poco", no un spinner ni un parpadeo nuevos.
function BarraFinaCarga({ headerH }) {
  return (
    <div style={{
      position: "fixed", top: headerH, left: 0, width: "100%", height: 3,
      overflow: "hidden", zIndex: 140, pointerEvents: "none",
    }}>
      <div style={{
        width: "25%", height: "100%", background: "#4F6867",
        animation: "barraCarga 1.1s ease-in-out infinite",
      }} />
    </div>
  );
}

// `__APP_BUILD_DATE__` es una constante inyectada en build, asi que su fecha
// formateada tambien lo es. Construir un Intl.DateTimeFormat en cada render del
// header era trabajo repetido en el camino critico del arranque.
const FECHA_BUILD_CORTA = new Date(__APP_BUILD_DATE__).toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" });
const FECHA_BUILD_LARGA = new Date(__APP_BUILD_DATE__).toLocaleDateString("es-ES", { day: "numeric", month: "long", year: "numeric" });

// ═══════════════════════════════════════════════════════════
//  AUTH GATE — wraps the app and enforces login
// ═══════════════════════════════════════════════════════════
export default function VyniaApp() {
  // Demo pública (VITE_DEMO=true): sin login ni sesión; ver src/lib/demo.js.
  if (MODO_DEMO) return <VyniaAppInner />;
  return (
    <AuthProvider>
      <AuthGate />
    </AuthProvider>
  );
}

// ¿Hay una sesión guardada en este navegador? Supabase la persiste en
// localStorage bajo `sb-<ref>-auth-token`. Saberlo NO autentica nada —de eso se
// encarga el backend en cada request— pero permite acertar con lo que se pinta
// mientras `getSession()` resuelve: si la usuaria ya entró antes (el caso
// normal: Elena abre la app varias veces al día), lo que viene después es la
// app, así que se muestra su silueta en vez de un spinner. Si no hay nada
// guardado, lo que viene es el login y el spinner sigue siendo lo correcto.
function haySesionGuardada() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith("sb-") && k.endsWith("-auth-token")) return true;
    }
  } catch {
    // Safari en modo privado puede lanzar al tocar localStorage.
  }
  return false;
}

function AuthGate() {
  const { session, loading } = useAuth();
  if (loading) {
    if (haySesionGuardada()) return <AppSkeleton />;
    return (
      <div
        style={{
          minHeight: "100dvh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#EFE9E4",
        }}
      >
        <img
          src={VYNIA_LOGO}
          alt="Vynia"
          style={{
            width: 72,
            height: 72,
            objectFit: "contain",
            animation: "logoSpin 1.4s linear infinite",
          }}
        />
      </div>
    );
  }
  if (!session) return <LoginScreen />;
  return <VyniaAppInner />;
}

// ═══════════════════════════════════════════════════════════
//  MAIN APP COMPONENT
// ═══════════════════════════════════════════════════════════
function VyniaAppInner() {
  // Hito 3: React monta la app de verdad (ya hay sesion). Lo que venga despues
  // es render + la ida y vuelta a la API hasta la primera tarjeta.
  marcarPerf("app");

  // ─── RESPONSIVE ───
  const bp = useBreakpoint();
  const isDesktop = bp === "desktop";
  const isTablet = bp === "tablet";

  // ─── STATE ───
  const [tab, setTab] = useState("pedidos");   // pedidos | nuevo | produccion
  const [toast, setToast] = useState(null);     // { type: "ok"|"err", msg }
  const [apiMode, setApiMode] = useState(MODO_DEMO ? "demo" : "live"); // demo | live
  const [showChangelog, setShowChangelog] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [helpCat, setHelpCat] = useState(null); // categoria forzada al abrir ayuda desde el menu
  const [mostrarDatos, setMostrarDatos] = useState(false);
  const [showHorario, setShowHorario] = useState(false);
  const [horario, setHorario] = useState(null);
  const [horarioLastEdited, setHorarioLastEdited] = useState(null);

  // ─── REFS ───
  const toastTimer = useRef(null);
  const menuRef = useRef(null);
  const headerRef = useRef(null);
  const [headerH, setHeaderH] = useState(0);

  // ─── EXTRACTED HOOKS ───
  const tooltip = useTooltip();
  const { updateAvailable, setUpdateAvailable } = useVersionCheck();
  const catalogo = useCatalog(apiMode);
  const { glassCalTarget, setGlassCalTarget, openGlassCal, renderGlassCal } = useGlassCalendar();

  // ─── TOAST ───
  const notify = useCallback((type, msg) => {
    setToast({ type, msg });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3500);
  }, []);

  // ─── DATA HOOKS ───
  const prod = useProduccion({ apiMode, notify });
  const ped = usePedidos({
    apiMode, notify, catalogo,
    onInvalidateProduccion: prod.invalidateProduccion,
    onUpdateProduccionPagado: prod.updatePagado,
  });

  // ─── LOADING ───
  // El overlay a pantalla completa queda SOLO para la primera carga, cuando no
  // hay nada que enseñar. Con datos ya en pantalla (cambio de fecha, recarga,
  // guardar productos) tapar la app entera es peor que dejar ver las tarjetas
  // anteriores: la usuaria pierde el contexto y la app parece más lenta de lo
  // que es. En ese caso se usa una barra fina y las tarjetas siguen visibles.
  //
  // Producción ya no entra en la ecuación: la pestaña Pedidos no depende de
  // ella, así que su carga no debe bloquear nada.
  const primeraCarga = ped.pedidosLoading && ped.pedidos.length === 0;
  const recargando = useRetardo(ped.pedidosLoading && ped.pedidos.length > 0);

  // ─── INITIAL LOAD ───
  // Solo pedidos: es lo único que se ve al abrir. Producción la carga el nav al
  // entrar en su pestaña (más abajo), así la lista deja de esperar a una
  // petición cuyo resultado no se está mirando.
  useEffect(() => { ped.loadPedidos(); }, [apiMode]);

  // Producción, en cuanto el navegador esté ocioso y ya haya pedidos en
  // pantalla. Sacarla del arranque sin más haría que la primera entrada a su
  // pestaña fuese más lenta que antes —cambiar una espera de sitio no es
  // mejorarla—; precargándola aquí no se paga en el camino crítico y la
  // pestaña sigue estando lista cuando se abre.
  useEffect(() => {
    if (apiMode === "demo" || ped.pedidos.length === 0) return;
    if (prod.produccionData.length > 0 || prod.produccionLoading) return;
    const idle = window.requestIdleCallback || ((f) => setTimeout(f, 400));
    const cancel = window.cancelIdleCallback || clearTimeout;
    const id = idle(() => { prod.loadProduccion(); }, { timeout: 3000 });
    return () => cancel(id);
  }, [apiMode, ped.pedidos.length]);

  // PERF-29: precarga los chunks de TabNuevo/TabProduccion/OrderDetailModal
  // en el mismo hueco de ocio que la precarga de producción de arriba. A
  // diferencia de esa, no depende de que haya pedidos ni del modo demo: es
  // solo JS estático (import() del chunk), sin llamada a Notion de por
  // medio. Cuando la usuaria entra en "Nuevo"/"Producción" o abre un
  // detalle, el React.lazy de arriba pide el mismo import() y lo encuentra
  // ya resuelto — el Suspense no llega a mostrar su fallback.
  useEffect(() => {
    const idle = window.requestIdleCallback || ((f) => setTimeout(f, 400));
    const cancel = window.cancelIdleCallback || clearTimeout;
    const id = idle(() => {
      preloadTabNuevo();
      preloadTabProduccion();
      preloadOrderDetailModal();
    }, { timeout: 3000 });
    return () => cancel(id);
  }, []);

  // ─── HORARIO LOAD (localStorage instant + Notion async) ───
  useEffect(() => {
    const local = loadHorarioLocal();
    if (local?.horario) { setHorario(local.horario); setHorarioLastEdited(local.lastEdited || null); }
    if (apiMode !== "demo") {
      loadHorarioAsync().then(res => {
        if (res?.horario) { setHorario(res.horario); setHorarioLastEdited(res.lastEdited || null); }
      }).catch(() => {});
    }
  }, [apiMode]);

  // ─── Auto-refresh: reload on tab focus (debounced) + poll every 120s ───
  // PERF-11: visibilitychange skips the refresh if last fetch was <30s ago, to
  // avoid burning a Notion roundtrip every time the user briefly switches tabs.
  // The 120s polling is NOT throttled (it's the steady-state refresh cadence).
  const lastFetchTsRef = useRef(0);
  const VISIBILITY_REFRESH_THRESHOLD_MS = 30000;
  useEffect(() => {
    if (apiMode === "demo") return;
    const reload = () => {
      invalidateApiCache();
      ped.loadPedidos(undefined, { skipEnrich: true });
      if (tab === "produccion") prod.loadProduccion();
      lastFetchTsRef.current = Date.now();
    };
    let visDebounce = null;
    const onVisible = () => {
      if (!document.hidden) {
        clearTimeout(visDebounce);
        visDebounce = setTimeout(() => {
          if (Date.now() - lastFetchTsRef.current < VISIBILITY_REFRESH_THRESHOLD_MS) return;
          reload();
        }, 2000);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    const interval = setInterval(() => { if (!document.hidden) reload(); }, 120000);
    return () => { document.removeEventListener("visibilitychange", onVisible); clearInterval(interval); clearTimeout(visDebounce); };
  }, [apiMode, tab, ped.loadPedidos]);

  // ─── Close menu on click outside ───
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setShowMenu(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // ─── HEADER HEIGHT (for sticky filters on mobile) ───
  useEffect(() => {
    if (!headerRef.current) return;
    const measure = () => setHeaderH(headerRef.current.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(headerRef.current);
    return () => ro.disconnect();
  }, []);

  // ─── VIEW ORDER (wrapper adds setTab) ───
  const handleViewOrder = (pedidoId, resultData) => {
    setTab("pedidos");
    ped.verPedidoCreado(pedidoId, resultData);
  };

  // ═══════════════════════════════════════════════════════════
  //  CONTEXT VALUES
  // ═══════════════════════════════════════════════════════════
  const uiCtx = useMemo(() => ({
    // Layout
    isDesktop, isTablet, headerH,
    // Core
    apiMode, catalogo,
    // Handlers
    notify, requestEstadoChange: ped.requestEstadoChange,
    requestPagadoChange: ped.requestPagadoChange,
    openPhoneMenu: ped.openPhoneMenu,
    // Privacy toggle
    mostrarDatos, setMostrarDatos,
    // Glass calendar
    renderGlassCal, openGlassCal, setGlassCalTarget, glassCalTarget,
    // Horario
    horario,
  }), [
    isDesktop, isTablet, headerH,
    apiMode, catalogo,
    notify, ped.requestEstadoChange, ped.requestPagadoChange, ped.openPhoneMenu,
    mostrarDatos,
    renderGlassCal, openGlassCal, setGlassCalTarget, glassCalTarget,
    horario,
  ]);

  const pedCtx = useMemo(() => ({
    pedidos: ped.pedidos,
    reconciliado: ped.reconciliado,
    errorCarga: ped.errorCarga,
    filtro: ped.filtro, setFiltro: ped.setFiltro,
    filtroFecha: ped.filtroFecha, setFiltroFecha: ped.setFiltroFecha,
    statsTotal: ped.statsTotal, statsPendientes: ped.statsPendientes,
    statsRecogidos: ped.statsRecogidos, statsPorPreparar: ped.statsPorPreparar,
    statsListoRecoger: ped.statsListoRecoger,
    bulkMode: ped.bulkMode, setBulkMode: ped.setBulkMode,
    bulkSelected: ped.bulkSelected, setBulkSelected: ped.setBulkSelected,
    loadPedidos: ped.loadPedidos,
    setEstadoPicker: ped.setEstadoPicker,
  }), [
    ped.pedidos,
    ped.filtro, ped.setFiltro,
    ped.filtroFecha, ped.setFiltroFecha,
    ped.statsTotal, ped.statsPendientes, ped.statsRecogidos, ped.statsPorPreparar, ped.statsListoRecoger,
    ped.bulkMode, ped.setBulkMode, ped.bulkSelected, ped.setBulkSelected,
    ped.loadPedidos, ped.setEstadoPicker,
    ped.reconciliado, ped.errorCarga,
  ]);

  // ═══════════════════════════════════════════════════════════
  //  RENDER
  // ═══════════════════════════════════════════════════════════
  return (
    <VyniaProvider value={uiCtx}>
    <PedidosProvider value={pedCtx}>
    <div style={{
      minHeight: "100vh",
      background: "#EFE9E4",
      fontFamily: "'Roboto Condensed', 'Segoe UI', system-ui, sans-serif",
      color: "#1B1C39",
      position: "relative",
      paddingBottom: 90,
    }}>
      {/* ════ HEADER ════ */}
      <header ref={headerRef} style={{
        background: "linear-gradient(180deg, #E1F2FC 0%, #EFE9E4 100%)",
        padding: isDesktop ? "16px 48px 12px" : "16px 20px 12px",
        position: "sticky", top: 0, zIndex: 50,
        borderBottom: "1px solid #A2C2D0",
      }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: isDesktop ? 16 : 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{
              width: 60, height: 60,
              background: "#ffffff",
              borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center",
              overflow: "hidden",
              border: "1px solid #A2C2D0",
            }}>
              <img src="/logo-vynia-redondo.png" alt="Vynia" style={{ width: 60, height: 60, objectFit: "cover" }} />
            </div>
            <div style={{ position: "relative" }}>
              <h1 style={{
                fontFamily: "'Roboto Condensed', sans-serif", fontSize: 15, fontWeight: 600,
                margin: 0, color: "#4F6867", letterSpacing: "0.08em",
                textTransform: "uppercase",
              }}>Gestión de Pedidos de Vynia</h1>
              <span onClick={() => setShowChangelog(v => !v)} style={{
                fontFamily: "Inter, sans-serif", fontSize: 9, color: "#A2C2D0",
                letterSpacing: "0.03em", cursor: "pointer",
              }}>v{__APP_VERSION__} · {FECHA_BUILD_CORTA}</span>
              {showChangelog && (
                <div style={{
                  position: "absolute", top: "100%", left: 0, marginTop: 6,
                  background: "rgba(239,233,228,0.95)", backdropFilter: "blur(16px)", WebkitBackdropFilter: "blur(16px)",
                  borderRadius: 12, padding: "12px 16px", minWidth: 240, maxWidth: 320,
                  boxShadow: "0 8px 32px rgba(0,0,0,0.12), 0 1px 3px rgba(0,0,0,0.06)",
                  zIndex: 80, animation: "popoverIn 0.18s ease-out",
                  border: "1px solid rgba(162,194,208,0.3)",
                }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: "#1B1C39", marginBottom: 4 }}>
                    v{__APP_VERSION__} — {FECHA_BUILD_LARGA}
                  </div>
                  <div style={{ fontSize: 11, color: "#4F6867", whiteSpace: "pre-wrap", lineHeight: 1.5 }}>
                    {__APP_CHANGELOG__ || "Sin notas de cambio"}
                  </div>
                  <button onClick={(e) => { e.stopPropagation(); setShowChangelog(false); }} style={{
                    marginTop: 8, padding: "4px 12px", borderRadius: 8,
                    border: "1px solid #A2C2D0", background: "#fff", color: "#4F6867",
                    fontSize: 10, fontWeight: 600, cursor: "pointer",
                  }}>Cerrar</button>
                </div>
              )}
            </div>
          </div>

          {/* Stats dot-cards — desktop: inline in header row */}
          {isDesktop && (
            <div style={{
              display: "flex", gap: 8, flex: 1, justifyContent: "center", maxWidth: 460,
            }}>
              {[
                { label: "Total", value: ped.statsTotal, color: "#4F6867", filter: "todos" },
                { label: "Pendientes", value: ped.statsPendientes, color: "#1565C0", filter: "pendientes" },
                { label: "Recogidos", value: ped.statsRecogidos, color: "#2E7D32", filter: "recogidos" },
              ].map(s => {
                const active = ped.filtro === s.filter && tab === "pedidos";
                return (
                <button key={s.label} className="dot-card" title={`Filtrar por ${s.label.toLowerCase()}`} onClick={() => { setTab("pedidos"); ped.setFiltro(s.filter); }}
                  style={{
                    position: "relative", overflow: "hidden",
                    flex: 1, padding: "10px 8px", borderRadius: 14,
                    background: active ? "rgba(225,242,252,0.6)" : "rgba(239,233,228,0.45)",
                    backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)",
                    border: active ? `1.5px solid ${s.color}55` : "1px solid rgba(162,194,208,0.25)",
                    cursor: "pointer", textAlign: "center",
                    transition: "all 0.25s",
                    boxShadow: active ? `0 2px 12px ${s.color}18` : "none",
                  }}>
                  {/* Ray gradient */}
                  <span style={{
                    position: "absolute", inset: 0, borderRadius: "inherit",
                    background: `radial-gradient(circle at 50% 0%, ${s.color}${active ? "18" : "0A"} 0%, transparent 65%)`,
                    pointerEvents: "none",
                  }} />
                  {/* Corner lines */}
                  <span style={{ position: "absolute", top: 6, left: 6, width: 10, height: 1, background: `${s.color}30`, borderRadius: 1 }} />
                  <span style={{ position: "absolute", top: 6, left: 6, width: 1, height: 10, background: `${s.color}30`, borderRadius: 1 }} />
                  <span style={{ position: "absolute", bottom: 6, right: 6, width: 10, height: 1, background: `${s.color}30`, borderRadius: 1 }} />
                  <span style={{ position: "absolute", bottom: 6, right: 6, width: 1, height: 10, background: `${s.color}30`, borderRadius: 1 }} />
                  {/* Content */}
                  <div style={{ position: "relative", zIndex: 1 }}>
                    <div style={{
                      fontSize: 20, fontWeight: 800,
                      fontFamily: "'Roboto Condensed', sans-serif", color: s.color,
                      lineHeight: 1,
                    }}>{s.value}</div>
                    <div style={{
                      fontSize: 9, color: "#4F6867", marginTop: 3,
                      textTransform: "uppercase", letterSpacing: "0.06em", fontWeight: 600,
                    }}>{s.label}</div>
                  </div>
                </button>
              );
              })}
            </div>
          )}

          <div ref={menuRef} style={{ position: "relative" }}>
            <button title="Menú" onClick={() => setShowMenu(v => !v)} style={{
              width: 34, height: 34, borderRadius: 9, border: "1px solid #A2C2D0",
              background: showMenu ? "#E1F2FC" : "#fff", cursor: "pointer",
              display: "flex", alignItems: "center", justifyContent: "center", color: "#4F6867",
            }}>
              <I.Menu />
            </button>
            {showMenu && (
              <div style={{
                position: "absolute", top: "100%", right: 0, marginTop: 6,
                background: "rgba(255,255,255,0.95)", backdropFilter: "blur(16px)", WebkitBackdropFilter: "blur(16px)",
                borderRadius: 12, padding: 4, minWidth: 220,
                boxShadow: "0 8px 32px rgba(0,0,0,0.12), 0 1px 3px rgba(0,0,0,0.06)",
                border: "1px solid rgba(162,194,208,0.3)",
                zIndex: 80, animation: "popoverIn 0.18s ease-out",
              }}>
                {[
                  { icon: <I.Refresh s={16} />, label: "Recargar pedidos", action: () => { invalidateApiCache(); ped.loadPedidos(undefined, { avisar: true }); } },
                  { icon: <I.Printer s={16} />, label: "Imprimir", action: () => window.print() },
                  { icon: <I.Help s={16} />, label: "Manual de uso", action: () => { setShowHelp(true); } },
                  { icon: <I.Send s={16} />, label: "Bot de Telegram", action: () => { setHelpCat("bot"); setShowHelp(true); } },
                  { icon: <I.Clock s={16} />, label: "Horario del negocio", action: () => setShowHorario(true) },
                  { icon: <I.Broom s={16} />, label: "Limpiar registros", action: ped.cleanupOrphanRegistros },
                ].map((item, i) => (
                  <button key={i} onClick={() => { setShowMenu(false); item.action(); }} style={{
                    width: "100%", display: "flex", alignItems: "center", gap: 10,
                    padding: "10px 12px", border: "none", background: "transparent",
                    cursor: "pointer", borderRadius: 8, fontSize: 13, fontWeight: 500,
                    color: "#1B1C39", fontFamily: "'Roboto Condensed', sans-serif",
                    transition: "background 0.15s",
                  }} onMouseEnter={e => e.currentTarget.style.background = "#E1F2FC"}
                     onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
                    <span style={{ color: "#4F6867", display: "flex" }}>{item.icon}</span>
                    {item.label}
                  </button>
                ))}
                <div style={{ height: 1, background: "#A2C2D0", opacity: 0.3, margin: "4px 8px" }} />
                {!MODO_DEMO && <button onClick={() => { setShowMenu(false); setApiMode(m => m === "demo" ? "live" : "demo"); }} style={{
                  width: "100%", display: "flex", alignItems: "center", gap: 10,
                  padding: "10px 12px", border: "none", background: "transparent",
                  cursor: "pointer", borderRadius: 8, fontSize: 13, fontWeight: 500,
                  color: "#1B1C39", fontFamily: "'Roboto Condensed', sans-serif",
                  transition: "background 0.15s",
                }} onMouseEnter={e => e.currentTarget.style.background = "#E1F2FC"}
                   onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
                  <span style={{
                    display: "inline-flex", alignItems: "center", justifyContent: "center",
                    width: 16, height: 16, borderRadius: 8, fontSize: 10, fontWeight: 700,
                    background: apiMode === "live" ? "#4F6867" : "#A2C2D0",
                    color: "#fff",
                  }}>{apiMode === "live" ? "●" : "○"}</span>
                  <span style={{ letterSpacing: "0.04em", textTransform: "uppercase", fontSize: 11, fontWeight: 600 }}>
                    {apiMode === "live" ? "LIVE" : "DEMO"}
                  </span>
                </button>}
              </div>
            )}
          </div>
        </div>

        {/* Stats dot-cards — mobile/tablet only (desktop renders inline above) */}
        <div style={{
          display: isDesktop ? "none" : "flex", gap: 8, marginTop: 14, overflow: "auto",
          scrollbarWidth: "none", msOverflowStyle: "none",
        }}>
          {[
            { label: "Total", value: ped.statsTotal, color: "#4F6867", filter: "todos" },
            { label: "Pendientes", value: ped.statsPendientes, color: "#1565C0", filter: "pendientes" },
            { label: "Recogidos", value: ped.statsRecogidos, color: "#2E7D32", filter: "recogidos" },
          ].map(s => {
            const active = ped.filtro === s.filter && tab === "pedidos";
            return (
            <button key={s.label} className="dot-card" title={`Filtrar por ${s.label.toLowerCase()}`} onClick={() => { setTab("pedidos"); ped.setFiltro(s.filter); }}
              style={{
                position: "relative", overflow: "hidden",
                flex: 1, padding: "12px 8px", borderRadius: 14,
                background: active ? "rgba(225,242,252,0.6)" : "rgba(239,233,228,0.45)",
                backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)",
                border: active ? `1.5px solid ${s.color}55` : "1px solid rgba(162,194,208,0.25)",
                cursor: "pointer", textAlign: "center",
                transition: "all 0.25s",
                boxShadow: active ? `0 2px 12px ${s.color}18` : "none",
              }}>
              {/* Ray gradient */}
              <span style={{
                position: "absolute", inset: 0, borderRadius: "inherit",
                background: `radial-gradient(circle at 50% 0%, ${s.color}${active ? "18" : "0A"} 0%, transparent 65%)`,
                pointerEvents: "none",
              }} />
              {/* Corner lines */}
              <span style={{ position: "absolute", top: 6, left: 6, width: 12, height: 1, background: `${s.color}30`, borderRadius: 1 }} />
              <span style={{ position: "absolute", top: 6, left: 6, width: 1, height: 12, background: `${s.color}30`, borderRadius: 1 }} />
              <span style={{ position: "absolute", bottom: 6, right: 6, width: 12, height: 1, background: `${s.color}30`, borderRadius: 1 }} />
              <span style={{ position: "absolute", bottom: 6, right: 6, width: 1, height: 12, background: `${s.color}30`, borderRadius: 1 }} />
              {/* Content */}
              <div style={{ position: "relative", zIndex: 1 }}>
                <div style={{
                  fontSize: 22, fontWeight: 800,
                  fontFamily: "'Roboto Condensed', sans-serif", color: s.color,
                  lineHeight: 1,
                }}>{s.value}</div>
                <div style={{
                  fontSize: 10, color: "#4F6867", marginTop: 3,
                  textTransform: "uppercase", letterSpacing: "0.06em", fontWeight: 600,
                }}>{s.label}</div>
              </div>
            </button>
          );
          })}
        </div>
      </header>

      {/* ════ PRINT HEADER (visible only when printing) ════ */}
      <div id="print-header" style={{ display: "none" }}>
        <div style={{
          display: "flex", alignItems: "center", gap: 14,
          padding: "0 16px 16px", borderBottom: "2px solid #1B1C39",
          marginBottom: 16,
        }}>
          <img src={VYNIA_LOGO} alt="Vynia" style={{ width: 48, height: 48 }} />
          <div>
            <h1 style={{
              fontFamily: "'Roboto Condensed', sans-serif",
              fontSize: 20, fontWeight: 700, margin: 0, color: "#1B1C39",
            }}>
              Vynia — Listado de Pedidos
            </h1>
            <p style={{ fontSize: 12, color: "#4F6867", margin: "4px 0 0" }}>
              {new Date().toLocaleDateString("es-ES", { weekday: "long", year: "numeric", month: "long", day: "numeric" })}
              {" · Filtro: "}{ped.filtro.charAt(0).toUpperCase() + ped.filtro.slice(1)}
              {" · "}<span style={{ opacity: ped.reconciliado ? 1 : 0.45 }}>{ped.pedidos.length} pedido{ped.pedidos.length !== 1 ? "s" : ""}</span>
            </p>
          </div>
        </div>
      </div>

      {/* ════ TOAST ════ */}
      {toast && (
        <div style={{
          position: "fixed", top: 12, left: "50%", transform: "translateX(-50%)",
          padding: "10px 20px", borderRadius: 10, zIndex: 200,
          background: toast.type === "ok" ? "#3D5655" : toast.type === "warn" ? "#E65100" : "#C62828",
          color: "#fff", fontSize: 13, fontWeight: 600,
          boxShadow: "0 4px 20px rgba(0,0,0,0.2)",
          animation: "slideIn 0.3s ease",
          maxWidth: "90%",
        }}>
          {toast.msg}
        </div>
      )}

      {/* ════ LOADING ════ */}
      {/* Primera carga: no hay nada que enseñar todavía, el overlay es honesto.
          Se va el blur — desenfocar un fondo vacío solo cuesta pintado. */}
      {primeraCarga && (
        <div style={{
          position: "fixed", inset: 0, background: "rgba(253,251,247,0.92)",
          display: "flex", alignItems: "center", justifyContent: "center",
          zIndex: 150,
        }}>
          <img src="/logo-loader.png" alt="" style={{ width: 56, height: 56, borderRadius: "50%", animation: "logoSpin 2s linear infinite", }} />
        </div>
      )}

      {/* Recarga con datos en pantalla: barra fina, nada se bloquea y las
          tarjetas anteriores siguen ahí. Solo aparece si la espera pasa de
          150 ms (useRetardo), para que no parpadee en las cargas de caché. */}
      {recargando && (
        <div style={{
          position: "fixed", top: headerH, left: 0, width: "100%", height: 3,
          overflow: "hidden", zIndex: 140, pointerEvents: "none",
        }}>
          <div style={{
            width: "25%", height: "100%", background: "#4F6867",
            animation: "barraCarga 1.1s ease-in-out infinite",
          }} />
        </div>
      )}

      <main style={{ padding: isDesktop ? "0 48px" : "0 16px" }}>

        {tab === "pedidos" && (
          <TabPedidos
            onSelectPedido={(pedido, fromFicha) => {
              // PERF-27: una tarjeta de snapshot no tiene cliente ni notas —
              // abrir su modal enseñaria un pedido a medias y con acciones.
              if (pedido?._snapshot) return;
              ped.setSelectedPedido(pedido);
              if (fromFicha) ped.setPedidoFromFicha(true);
            }}
          />
        )}


        {/* PERF-29: TabNuevo/TabProduccion/OrderDetailModal son lazy — la
            precarga en ocio de arriba hace que este fallback casi nunca se
            vea; la barra fina reutiliza el estilo de "recargando" de arriba
            para que, si llega a aparecer, no sea un parpadeo distinto. */}
        {tab === "nuevo" && (
          <Suspense fallback={<BarraFinaCarga headerH={headerH} />}>
            <TabNuevo onCreatePedido={ped.crearPedido} onViewOrder={handleViewOrder} />
          </Suspense>
        )}

        {tab === "produccion" && (
          <Suspense fallback={<BarraFinaCarga headerH={headerH} />}>
            <TabProduccion
              produccionData={prod.produccionData}
              produccionFecha={prod.produccionFecha}
              setProduccionFecha={prod.setProduccionFecha}
              loadProduccion={prod.loadProduccion}
              produccionLoading={prod.produccionLoading}
              onSelectPedido={ped.setSelectedPedido}
            />
          </Suspense>
        )}

        {ped.selectedPedido && (
          <Suspense fallback={<BarraFinaCarga headerH={headerH} />}>
            <OrderDetailModal
              pedido={ped.selectedPedido}
              pedidoFromFicha={ped.pedidoFromFicha}
              onClose={() => { ped.setSelectedPedido(null); ped.setPedidoFromFicha(false); }}
              onSaveProducts={ped.guardarModificacion}
              onSaveNotas={ped.cambiarNotas}
              onChangeFecha={ped.cambiarFechaPedido}
              onCancel={ped.cancelarPedido}
            />
          </Suspense>
        )}

        {/* ══════════════════════════════════════════
            ESTADO PICKER POPOVER
        ══════════════════════════════════════════ */}
        {ped.estadoPicker && (
          <div style={{ position: "fixed", inset: 0, zIndex: 300 }} onClick={() => ped.setEstadoPicker(null)}>
            <div style={{
              position: "absolute",
              left: Math.min(Math.max(ped.estadoPicker.x - 100, 10), window.innerWidth - 220),
              top: Math.min(ped.estadoPicker.y, window.innerHeight - 250),
              background: "rgba(239,233,228,0.92)",
              backdropFilter: "blur(20px)", WebkitBackdropFilter: "blur(20px)",
              borderRadius: 16, padding: 4,
              boxShadow: "0 8px 32px rgba(0,0,0,0.15)",
              minWidth: 200,
              animation: "popoverIn 0.18s ease-out",
            }} onClick={e => e.stopPropagation()}>
              <div style={{
                background: "rgba(255,255,255,0.95)",
                borderRadius: 14, overflow: "hidden",
                border: "1px solid rgba(162,194,208,0.25)",
              }}>
                {(ESTADO_TRANSITIONS[ped.estadoPicker.currentEstado] || []).map((est, i, arr) => {
                  const cfg = ESTADOS[est];
                  return (
                    <button key={est} onClick={() => {
                      const pedido = ped.pedidos.find(p => p.id === ped.estadoPicker.pedidoId);
                      // El pedido ya no esta en la lista (lo quito una revalidacion
                      // mientras el picker estaba abierto): no se fabrica uno a
                      // medias con fecha y cliente vacios, se cierra y se avisa.
                      if (!pedido) { ped.setEstadoPicker(null); notify("warn", "Ese pedido ya no esta en la lista: recarga"); return; }
                      ped.requestEstadoChange(pedido, est);
                    }}
                      style={{
                        width: "100%", padding: "12px 14px",
                        border: "none",
                        borderBottom: i < arr.length - 1 ? "1px solid rgba(162,194,208,0.15)" : "none",
                        background: "transparent", cursor: "pointer",
                        textAlign: "left", fontSize: 13, fontWeight: 600,
                        color: cfg?.color || "#4F6867",
                        display: "flex", alignItems: "center", gap: 8,
                        transition: "background 0.15s",
                      }}
                      onMouseEnter={e => e.currentTarget.style.background = cfg?.bg || "#F0F0F0"}
                      onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
                      <span style={{
                        width: 8, height: 8, borderRadius: "50%",
                        background: cfg?.color || "#8B8B8B", display: "inline-block", flexShrink: 0,
                      }} />
                      {cfg?.label || est}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {ped.pendingEstadoChange && <ConfirmEstadoDialog pending={ped.pendingEstadoChange} bulkCount={ped.bulkSelected.size} onConfirm={ped.confirmarCambioEstado} onCancel={() => ped.setPendingEstadoChange(null)} />}

        {ped.pendingPagadoChange && <ConfirmPagadoDialog pending={ped.pendingPagadoChange} onConfirm={ped.confirmarPagadoChange} onCancel={() => ped.setPendingPagadoChange(null)} />}

        {ped.whatsappPrompt && <WhatsAppPrompt prompt={ped.whatsappPrompt} onClose={() => ped.setWhatsappPrompt(null)} />}

        {ped.phoneMenu && <PhoneMenuPopover phoneMenu={ped.phoneMenu} onClose={() => ped.setPhoneMenu(null)} />}

        {showHelp && <HelpOverlay initialCategory={helpCat || (tab === "produccion" ? "produccion" : tab === "nuevo" ? "nuevo" : "pedidos")} onClose={() => { setShowHelp(false); setHelpCat(null); }} />}

        {showHorario && (
          <HorarioEditor
            horario={horario}
            lastEdited={horarioLastEdited}
            onSave={(updated) => setHorario(updated)}
            onClose={() => setShowHorario(false)}
          />
        )}

      </main>

      {/* ════ BULK ACTION BAR ════ */}
      {ped.bulkMode && ped.bulkSelected.size > 0 && (
        <div style={{
          position: "fixed", bottom: 68, left: "50%", transform: "translateX(-50%)",
          width: "calc(100% - 96px)",
          background: "rgba(27,28,57,0.92)",
          backdropFilter: "blur(16px)", WebkitBackdropFilter: "blur(16px)",
          borderRadius: 16, padding: "12px 16px",
          boxShadow: "0 -4px 24px rgba(27,28,57,0.25), 0 2px 8px rgba(0,0,0,0.1)",
          zIndex: 59,
          animation: "bulkBarIn 0.2s ease-out",
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{
              fontSize: 13, fontWeight: 700, color: "#fff",
              fontFamily: "'Roboto Condensed', sans-serif",
              whiteSpace: "nowrap",
            }}>
              {ped.bulkSelected.size} seleccionado{ped.bulkSelected.size > 1 ? "s" : ""}
            </span>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", flex: 1 }}>
              {ped.bulkTransitions.map(est => {
                const cfg = ESTADOS[est];
                return (
                  <button key={est} disabled={ped.bulkLoading} onClick={() => ped.requestEstadoChange(null, est, { isBulk: true })}
                    style={{
                      padding: "8px 14px", borderRadius: 10,
                      border: "none",
                      background: cfg.color,
                      color: "#fff",
                      fontSize: 12, fontWeight: 700,
                      fontFamily: "'Roboto Condensed', sans-serif",
                      cursor: ped.bulkLoading ? "wait" : "pointer",
                      opacity: ped.bulkLoading ? 0.6 : 1,
                      transition: "all 0.15s",
                      whiteSpace: "nowrap",
                    }}>
                    {cfg.icon} {cfg.label}
                  </button>
                );
              })}
              {ped.bulkTransitions.length === 0 && (
                <span style={{ fontSize: 12, color: "rgba(255,255,255,0.5)", fontStyle: "italic" }}>
                  Sin transiciones comunes
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ════ UPDATE BANNER ════ */}
      {updateAvailable && (
        <div style={{
          position: "fixed", bottom: 64, left: "50%", transform: "translateX(-50%)",
          background: "#1B1C39", color: "#fff", borderRadius: 12,
          padding: "10px 20px", display: "flex", alignItems: "center", gap: 12,
          boxShadow: "0 8px 32px rgba(0,0,0,0.25)", zIndex: 200,
          animation: "popoverIn 0.25s ease-out", fontSize: 13, fontWeight: 500,
          fontFamily: "'Roboto Condensed', sans-serif",
        }}>
          Nueva versión disponible
          <button onClick={() => window.location.reload()} style={{
            padding: "6px 14px", borderRadius: 8, border: "none",
            background: "#4F6867", color: "#fff", fontSize: 12,
            fontWeight: 700, cursor: "pointer",
          }}>Actualizar</button>
          <button onClick={() => setUpdateAvailable(false)} style={{
            background: "none", border: "none", color: "#A2C2D0",
            fontSize: 16, cursor: "pointer", padding: "0 4px", lineHeight: 1,
          }}>✕</button>
        </div>
      )}

      {/* ════ BOTTOM NAV ════ */}
      <nav style={{
        position: "fixed", bottom: 0, left: 0,
        width: "100%",
        background: "rgba(255,255,255,0.95)",
        backdropFilter: "blur(12px)",
        borderTop: "1px solid #A2C2D0",
        display: "flex", padding: "8px 0 env(safe-area-inset-bottom, 8px)",
        zIndex: 60,
      }}>
        {[
          { key: "pedidos", icon: <I.ClipboardList s={22} />, label: "Pedidos", tip: "Ver lista de pedidos" },
          { key: "nuevo", icon: <I.Plus s={22} />, label: "Nuevo", tip: "Crear nuevo pedido" },
          { key: "produccion", icon: <I.ChefHat s={22} />, label: "Producción", tip: "Ver producción diaria" },
        ].map(t => (
          <button title={t.tip} key={t.key} onClick={() => { setTab(t.key); setGlassCalTarget(null); if (t.key !== "pedidos") { ped.setBulkMode(false); ped.setBulkSelected(new Set()); } if (t.key === "produccion" && prod.produccionData.length === 0) prod.loadProduccion(); }}
            style={{
              flex: 1, padding: "6px 0", border: "none",
              background: "transparent", cursor: "pointer",
              display: "flex", flexDirection: "column",
              alignItems: "center", gap: 2,
              color: tab === t.key ? "#4F6867" : "#A2C2D0",
              transition: "color 0.2s",
            }}>
            {t.key === "nuevo" ? (
              <div style={{
                width: 44, height: 44, borderRadius: 14,
                background: tab === "nuevo"
                  ? "linear-gradient(135deg, #4F6867, #1B1C39)"
                  : "#E1F2FC",
                display: "flex", alignItems: "center", justifyContent: "center",
                color: tab === "nuevo" ? "#fff" : "#4F6867",
                boxShadow: tab === "nuevo" ? "0 2px 10px rgba(166,119,38,0.3)" : "none",
                marginTop: -20,
                border: "3px solid #fff",
              }}>
                {t.icon}
              </div>
            ) : (
              <div style={{
                width: 36, height: 36, borderRadius: 10,
                background: tab === t.key ? "#E1F2FC" : "transparent",
                display: "flex", alignItems: "center", justifyContent: "center",
                color: tab === t.key ? "#4F6867" : "#A2C2D0",
                transition: "all 0.25s",
              }}>
                {t.icon}
              </div>
            )}
            <span style={{
              fontSize: 10, fontWeight: tab === t.key ? 700 : 500,
            }}>{t.label}</span>
            {tab === t.key && t.key !== "nuevo" && <span style={{
              width: 5, height: 5, borderRadius: "50%", background: "#4F6867",
              marginTop: 2, transition: "all 0.25s",
            }} />}
          </button>
        ))}
      </nav>

      {/* ════ TOOLTIP (desktop hover + mobile long-press) ════ */}
      {tooltip && (
        <div style={{
          position: "fixed",
          left: tooltip.x,
          top: tooltip.y,
          transform: tooltip.flip ? "translateX(-50%)" : "translate(-50%, -100%)",
          background: "#1B1C39",
          color: "#fff",
          fontSize: 11,
          fontWeight: 600,
          padding: "6px 12px",
          borderRadius: 8,
          zIndex: 9999,
          pointerEvents: "none",
          whiteSpace: "nowrap",
          boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
          animation: tooltip.flip ? "tooltipInFlip 0.15s ease" : "tooltipIn 0.15s ease",
        }}>
          <div style={{
            position: "absolute",
            [tooltip.flip ? "top" : "bottom"]: 0,
            left: "15%", width: "70%", height: 1.5,
            background: "linear-gradient(to right, transparent, #4F6867, #A2C2D0, transparent)",
            borderRadius: 1,
          }} />
          {tooltip.text}
        </div>
      )}
    </div>
    </PedidosProvider>
    </VyniaProvider>
  );
}

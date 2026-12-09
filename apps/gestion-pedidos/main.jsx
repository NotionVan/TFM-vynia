import React from "react";
import ReactDOM from "react-dom/client";
import { Analytics } from "@vercel/analytics/react";
import { initSentry, Sentry } from "./src/lib/sentry.js";
import { marcarPerf } from "./src/lib/perf.js";
import { supabase } from "./src/lib/supabase.js";
import { notion } from "./src/api.js";
import { fmt } from "./src/utils/fmt.js";
import "./src/styles/global.css";
import VyniaApp from "./src/App.jsx";

// Primer hito del waterfall de arranque: el bundle ya esta descargado y
// ejecutandose. Todo lo anterior (red + parse) lo da PerformanceNavigationTiming.
marcarPerf("script");

// Antes del render: asi tambien se capturan los errores de la primera pintada.
initSentry();

// Adelanta la peticion de pedidos: sin esto habia DOS puertas seriales
// encadenadas — VyniaAppInner no se monta hasta que getSession() resuelve, y
// solo entonces el useEffect de App.jsx pedia los pedidos. Aqui la peticion
// sale en cuanto hay sesion, solapada con el montaje de React y con el primer
// render.
//
// No hace falta cablear nada mas: `apiCall` deduplica los GET en vuelo por
// clave `GET:/pedidos?fecha=...`, y `usePedidos.loadPedidos` construye ese
// mismo path — asi que la llamada del hook se engancha sola a esta promesa.
// Cero cambios en hooks, contexts o componentes.
//
// Se pasa POR getSession() a proposito, en vez de leer el token crudo de
// localStorage: getSession refresca el token cuando le quedan menos de 90 s, y
// el patron real de uso (ultima sesion por la tarde, siguiente apertura a la
// mañana siguiente) significa que el token guardado suele estar caducado. Ir
// por el atajo daria un 401 justo en la apertura mas importante del dia, y un
// 401 dispara signOut().
//
// El .catch() es imprescindible: sin el, un fallo de red aqui seria una
// promesa rechazada sin manejar (FIX-70). El hook reintenta por su camino.
if (supabase) {
  supabase.auth.getSession()
    .then(({ data }) => {
      if (data?.session) {
        marcarPerf("prefetch");
        notion.loadPedidosByDate(fmt.todayISO()).catch(() => {});
      }
    })
    .catch(() => {});
}

// Pantalla de rescate si un error revienta el arbol de React. Sin esto, el
// usuario se queda mirando una pagina en blanco sin saber que hacer.
function ErrorFallback() {
  return (
    <div style={{
      minHeight: "100dvh",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      gap: 16,
      padding: 24,
      background: "#EFE9E4",
      fontFamily: "Inter, system-ui, sans-serif",
      textAlign: "center",
    }}>
      <div style={{ fontSize: 17, fontWeight: 700, color: "#1B1C39" }}>
        Algo ha fallado
      </div>
      <div style={{ fontSize: 14, color: "#4F6867", maxWidth: 320, lineHeight: 1.5 }}>
        Hemos recibido el aviso y lo estamos mirando. Vuelve a cargar la pagina
        para seguir trabajando.
      </div>
      <button
        onClick={() => window.location.reload()}
        style={{
          padding: "10px 22px",
          borderRadius: 10,
          border: "none",
          background: "#4F6867",
          color: "#fff",
          fontSize: 14,
          fontWeight: 600,
          cursor: "pointer",
        }}
      >
        Recargar
      </button>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <Sentry.ErrorBoundary fallback={<ErrorFallback />}>
      <VyniaApp />
    </Sentry.ErrorBoundary>
    <Analytics />
  </React.StrictMode>
);

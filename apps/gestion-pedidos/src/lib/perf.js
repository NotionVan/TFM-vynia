// ─── Waterfall real del arranque (Fase 0 de la auditoría UX) ───
//
// LA métrica de esta app es el «tiempo hasta la primera tarjeta»: lo que Elena
// pasa mirando el móvil antes de poder trabajar. `total;dur=` del backend no la
// captura (deja fuera script, sesión y render) y Lighthouse no la puede medir
// (no atraviesa el login). Así que se mide en el propio navegador de la usuaria
// y se parte en cuatro tramos, para saber cuál de ellos atacar:
//
//   script  — descarga + parse/exec del bundle
//   sesion  — getSession() de Supabase (incluye refresh del JWT si caducó)
//   app     — montaje de React hasta VyniaAppInner
//   datos   — ida y vuelta a /api/pedidos hasta pintar la primera tarjeta
//
// PERF-27 añade el hito `snapshot`: el instante en que se pinta la silueta del
// ultimo estado conocido (sin datos de cliente). No sustituye a
// `primeraTarjeta` —que sigue midiendo datos reales— pero dice cuanto tarda
// Elena en ver ALGO.
//
// Se envía UN evento por arranque a Vercel Analytics, que ya está instalado y
// sirviéndose desde el mismo origen: sin dependencia nueva, sin tocar la CSP y
// sin activar el tracing de Sentry (que el protocolo excluye como permanente).
//
// Solo viajan números y el desglose Server-Timing del backend. Nada de datos de
// clientes: este módulo no tiene acceso a ellos y no debe tenerlo.
//
// NUNCA lanza: una instrumentación que rompa el arranque sería peor que no
// medir nada. Todo va envuelto y falla en silencio.

import { track } from "@vercel/analytics";

const marcas = {};
let enviado = false;

const ahora = () => {
  try {
    return typeof performance !== "undefined" ? performance.now() : 0;
  } catch {
    return 0;
  }
};

/**
 * Registra un hito del arranque. Idempotente: solo cuenta la PRIMERA vez, para
 * que un re-render o un cambio de sesión no falsee el waterfall.
 */
export function marcarPerf(nombre) {
  try {
    if (marcas[nombre] != null) return;
    marcas[nombre] = ahora();
    // performance.mark deja el hito en el timeline de DevTools, para poder
    // cruzarlo con el resto del perfil cuando se mira en un móvil real.
    performance?.mark?.(`vynia:${nombre}`);
    if (nombre === "primeraTarjeta") enviarArranque();
  } catch {
    /* la instrumentación jamás rompe la app */
  }
}

// Server-Timing de /api/pedidos: es same-origin, así que el navegador expone el
// desglose (auth/notion/cache/cold) sin necesidad de Timing-Allow-Origin. Es lo
// que permite atribuir el tramo «datos» a Supabase, a Notion o a la lambda fría.
function timingBackend() {
  const salida = {};
  try {
    const entrada = performance
      .getEntriesByType("resource")
      .find((r) => r.name.includes("/api/pedidos"));
    if (!entrada) return salida;
    salida.apiMs = Math.round(entrada.duration);
    for (const st of entrada.serverTiming || []) {
      if (st.name === "auth") salida.authMs = Math.round(st.duration);
      else if (st.name === "notion") salida.notionMs = Math.round(st.duration);
      else if (st.name === "cache") salida.cache = st.description || "";
      else if (st.name === "cold") salida.frio = true;
    }
  } catch {
    /* sin desglose: el resto del evento sigue siendo útil */
  }
  return salida;
}

function enviarArranque() {
  if (enviado) return;
  enviado = true;
  try {
    const t = (n) => (marcas[n] != null ? Math.round(marcas[n]) : null);
    const tramo = (a, b) =>
      marcas[a] != null && marcas[b] != null ? Math.round(marcas[b] - marcas[a]) : null;

    const datos = {
      // Acumulados desde el inicio de la navegación.
      tScript: t("script"),
      tSesion: t("sesion"),
      tApp: t("app"),
      tPrimeraTarjeta: t("primeraTarjeta"),
      tSnapshot: t("snapshot"),
      // Tramos, que es lo que se ataca.
      msSesion: tramo("script", "sesion"),
      msApp: tramo("sesion", "app"),
      msDatos: tramo("app", "primeraTarjeta"),
      ...timingBackend(),
    };

    // Se expone para poder leer el waterfall a mano desde la consola durante
    // una sesión de medición, sin esperar al panel de Analytics.
    if (typeof window !== "undefined") window.__perfVynia = datos;

    const limpio = Object.fromEntries(
      Object.entries(datos).filter(([, v]) => v !== null && v !== undefined)
    );
    track("arranque", limpio);
  } catch {
    /* nunca rompe */
  }
}

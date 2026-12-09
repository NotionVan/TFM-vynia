// Esqueleto de la app: la silueta real (cabecera, filtros, tarjetas y nav) en
// gris, sin datos ni lógica.
//
// Para qué: mientras `getSession()` resuelve, la app mostraba un logo girando a
// pantalla completa. Un spinner no comunica nada salvo «espera», y además hacía
// que el LCP de la página fuera el propio logo: una métrica engañosa, porque el
// elemento más grande pintado no era contenido útil.
//
// Pintar la silueta en su lugar es más honesto y se percibe mucho más rápido:
// la usuaria ve dónde va a estar cada cosa y la transición al contenido real no
// mueve el layout. No monta nada de la app ni dispara peticiones — es HTML
// estático, así que no puede fallar ni adelantar trabajo que quizá sobre si la
// sesión resulta no ser válida.
export default function AppSkeleton() {
  const barra = (ancho, alto = 12, radio = 6) => ({
    width: ancho,
    height: alto,
    borderRadius: radio,
    background: "rgba(162,194,208,0.28)",
    animation: "skeletonPulse 1.4s ease-in-out infinite",
  });

  return (
    // `aria-hidden` sobre la silueta entera (son formas sin significado), pero
    // con un `role="status"` y un texto solo para lectores: si no, quien usa
    // uno no oye absolutamente nada durante toda la espera del arranque.
    <div style={{ minHeight: "100dvh", background: "#EFE9E4" }} role="status" aria-live="polite">
      <span style={{
        position: "absolute", width: 1, height: 1, padding: 0, margin: -1,
        overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap", border: 0,
      }}>
        Cargando Vynia…
      </span>
      <div aria-hidden="true">
      {/* Cabecera */}
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        padding: "14px 16px", background: "rgba(255,255,255,0.95)",
        borderBottom: "1px solid rgba(162,194,208,0.35)",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ ...barra(34, 34, "50%") }} />
          <div style={barra(96, 14)} />
        </div>
        <div style={barra(28, 28, 8)} />
      </div>

      <div style={{ padding: "16px" }}>
        {/* Fila de filtros */}
        <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          {[64, 52, 72, 48].map((w, i) => (
            <div key={i} style={barra(w, 30, 15)} />
          ))}
        </div>

        {/* Tarjetas */}
        {[0, 1, 2, 3].map(i => (
          <div key={i} style={{
            background: "#fff", borderRadius: 14, padding: 14, marginBottom: 12,
            border: "1px solid rgba(162,194,208,0.25)",
            // Escalonado: sugiere una lista que se está llenando, no un bloque inerte.
            animationDelay: `${i * 90}ms`,
          }}>
            <div style={{ ...barra("42%", 16), marginBottom: 12 }} />
            <div style={{ ...barra("68%", 12), marginBottom: 8 }} />
            <div style={barra("35%", 12)} />
          </div>
        ))}
      </div>

      {/* Barra inferior */}
      <div style={{
        position: "fixed", bottom: 0, left: 0, width: "100%",
        display: "flex", justifyContent: "space-around",
        padding: "10px 0 env(safe-area-inset-bottom, 10px)",
        background: "rgba(255,255,255,0.95)",
        borderTop: "1px solid #A2C2D0",
      }}>
        {[0, 1, 2].map(i => (
          <div key={i} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 5 }}>
            <div style={barra(22, 22, 6)} />
            <div style={barra(38, 8)} />
          </div>
        ))}
      </div>
      </div>
    </div>
  );
}

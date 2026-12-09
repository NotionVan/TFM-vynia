// Modo demo pública (TFM): la app arranca sin login y con los datos en memoria.
//
// Se activa SOLO al construir con `VITE_DEMO=true` (variable de Vite, publicable: no es un
// secreto, solo decide qué cliente se compila). Sin ella la app es la de siempre: login de
// Supabase y datos de Notion. Con ella:
//   · no hay AuthGate ni pantalla de login (no existe ninguna cuenta que proteger);
//   · `apiMode` nace en "demo": pedidos, clientes y producción salen de datos de ejemplo en
//     memoria y NADA llama a `/api/*` (en la demo no hay backend ni Notion detrás);
//   · el menú no ofrece pasar a LIVE (no habría a qué conectarse).
//
// `env` es inyectable para poder probar los dos casos sin reconstruir.
export function esModoDemo(env = import.meta.env) {
  return env?.VITE_DEMO === "true";
}

export const MODO_DEMO = esModoDemo();

import { verifyCronOrUser } from "../_auth.js";

// ─── PERF-26: warm-up de las tres lambdas del arranque ───
//
// Lo que Elena espera cuando abre la app por la mañana es, sobre todo, el
// ARRANQUE EN FRIO de tres funciones distintas de Vercel: `/api/pedidos`,
// `/api/registros` y `/api/horario`. Cada `api/*.js` es una lambda aparte y
// paga su propio frio (~1,0 s medido el 7-sep) aunque las tres importen los
// mismos modulos. Este cron las pinga cada 5 minutos en horario de obrador
// para que la instancia no muera entre uso y uso.
//
// Version minima, a proposito: el ping va SIN token de usuario. `withAuth`
// responde 401 antes de llegar al handler, pero para entonces el proceso ya
// ha arrancado y ha cargado sus imports — que es lo que cuesta (medido el
// 7-sep: 1,13 s en frio → 235 ms en caliente, ambos con 401). Lo que NO
// calienta este ping es la `_cache` de catalogo/horario de `_notion.js`:
// para eso haria falta que un cron pasara `withAuth`, y `withAuth` hoy solo
// admite JWT de Supabase. Ampliarlo es tocar la superficie de auth de toda
// la app, asi que se deja como siguiente paso, no como parte de esta tanda.
//
// Un 401 de estos NO llega a Sentry: `withAuth` responde sin `logError`, y
// `_auth.js` ni siquiera importa `_sentry.js`. Test en `__tests__/warm.test.js`.
//
// «Silencio = cron roto» aqui se lee al reves que en los crons nocturnos: no
// hay heartbeat de Telegram (12 mensajes/hora serian ruido), la medicion ES
// la respuesta de este endpoint en el log del cron. Si el warm-up deja de
// correr, el sintoma es el `cold;desc=1` del primer `Server-Timing` de la
// manana en `/api/pedidos`, que es la metrica que existia antes de PERF-26.

// Dominio fijo, no `req.headers.host`: un cron autenticado no debe poder
// convertirse en un proxy hacia otro host cambiando una cabecera.
const BASE_URL = "https://pedidos.example.com";
// PERF-28: `/api/produccion` es la cuarta lambda del arranque — App.jsx la
// precarga en idle en cuanto hay pedidos en pantalla, y el 8-sep salio `cold`
// con 4,8 s mientras las otras tres ya iban calientes.
export const WARM_ROUTES = ["/api/pedidos", "/api/registros", "/api/horario", "/api/produccion"];
const PING_TIMEOUT_MS = 15000;

// `Server-Timing` solo aparece cuando el handler llega a emitirla; en un 401
// `withAuth` corta antes, asi que en la version minima casi siempre sera
// null. Se parsea igual: el dia que el ping pase la auth, la medicion de frio
// sale gratis sin tocar este fichero.
export function parseCold(serverTiming) {
  if (serverTiming == null || serverTiming === "") return null;
  return /(^|,)\s*cold(;|,|$)/i.test(String(serverTiming));
}

async function ping(route, fetchFn) {
  const t0 = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);
  try {
    const resp = await fetchFn(`${BASE_URL}${route}`, {
      method: "GET",
      headers: { "User-Agent": "vynia-warm/1", Accept: "application/json" },
      signal: controller.signal,
      redirect: "manual",
    });
    // El cuerpo no interesa, pero se consume para no dejar el socket colgado.
    await resp.text().catch(() => {});
    // `ok` solo si la LAMBDA respondio: 401 de `withAuth` o un 2xx. Un 3xx
    // (`redirect: "manual"`) lo emite el edge sin levantar la funcion, y un
    // 5xx es una funcion caida: ninguno de los dos ha calentado nada.
    const status = resp.status;
    const ok = status === 401 || (status >= 200 && status < 300);
    return {
      route,
      ok,
      status,
      ms: Date.now() - t0,
      cold: parseCold(resp.headers?.get?.("server-timing") ?? null),
      ...(ok ? {} : { error: `status ${status}` }),
    };
  } catch (err) {
    return {
      route,
      ok: false,
      status: null,
      ms: Date.now() - t0,
      cold: null,
      error: err?.name === "AbortError" ? "timeout" : (err?.message || String(err)),
    };
  } finally {
    clearTimeout(timer);
  }
}

// `deps` solo para tests (fetch y verifyAuth inyectables). Vercel llama
// handler(req, res); `verifyCronOrUser` es siempre el real.
export default async function handler(req, res, deps = {}) {
  const fetchFn = deps.fetch || globalThis.fetch;
  const started = Date.now();

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Auth dual estandar de los crons (regla NUNCA del CLAUDE.md): Bearer
  // CRON_SECRET del cron de Vercel o JWT Supabase del allow-list.
  const auth = await verifyCronOrUser(req, deps.verifyAuth);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

  // En paralelo y con allSettled por contrato: un ping que falle no puede
  // impedir que los otros dos calienten su lambda. `ping` nunca lanza, pero
  // allSettled lo garantiza aunque alguien lo cambie.
  const settled = await Promise.allSettled(WARM_ROUTES.map((r) => ping(r, fetchFn)));
  const rutas = settled.map((s, i) =>
    s.status === "fulfilled"
      ? s.value
      : { route: WARM_ROUTES[i], ok: false, status: null, ms: null, cold: null, error: String(s.reason?.message || s.reason) },
  );

  const resumen = {
    event: "warm.done",
    trigger: auth.triggerType,
    duration_ms: Date.now() - started,
    frios: rutas.filter((r) => r.cold === true).length,
    fallos: rutas.filter((r) => !r.ok).length,
    rutas,
  };
  // Log estructurado, nunca `logError`: un ping fallido es informacion para el
  // log del cron, no una averia que deba abrir issue en Sentry.
  console.log(JSON.stringify(resumen));
  return res.status(200).json(resumen);
}

// ─── FEAT-96: el aviso a Elena nace en el commit del fix ───
//
// Modulo PURO y SIN IMPORTS, a proposito: lo consume el endpoint
// `api/deploy/resuelto.js` (lambda de Vercel) y tambien el script
// `.github/scripts/avisar-resueltos.mjs`, que corre en el job `deploy` del CI
// DESPUES de desplegar — y ese job no hace `npm ci`, asi que aqui no puede
// entrar ni una dependencia, ni siquiera `node:` (para que el fichero sea el
// mismo objeto en los tres sitios y no haya dos parsers que diverjan).
//
// Semantica (decision de Javi, 8-sep-2026): la frase para Elena se escribe
// como TRAILER en el bloque final del mensaje del commit que arregla el fallo,
// junto al `Fixes <SHORT-ID>` que ya se pone para Sentry:
//
//     Fixes VYNIA-GESTION-PEDIDOS-X
//     Resuelto-Para-Elena: Ya está arreglado lo de la harina: el sistema...
//
// - Sin id explicito, el trailer hereda TODOS los `Fixes` del mismo commit
//   (1 trailer + 2 Fixes → 2 avisos con la misma frase).
// - `Resuelto-Para-Elena: VYNIA-GESTION-PEDIDOS-X <frase>` fija el id. El id
//   explicito tiene que llevar el prefijo del proyecto (`PROYECTO_SENTRY`):
//   asi una frase que empiece por una palabra con guion —«Pre-orden
//   arreglada», «PRE-ORDEN arreglada»— nunca se confunde con un id.
// - Solo cuentan los ids de ESTE proyecto: un `Fixes OTRO-PROYECTO-3` en el
//   mismo bloque se ignora (revision de calidad-seguridad, 8-sep-2026: el
//   secreto del CI solo puede tocar issues de VYNIA-GESTION-PEDIDOS).
// - Trailer sin ningun id → «huerfano»: no se envia nada y el paso del CI
//   falla en rojo (mejor rojo que un aviso que nunca sale).
// - Solo cuenta lo que esta en el BLOQUE FINAL del mensaje (misma regla que
//   los trailers de git): una linea igual en mitad del cuerpo se ignora.
//   FIX-92 (9-sep-2026, primer uso real): el bloque final NO es «el ultimo
//   parrafo» sino «los ultimos parrafos consecutivos cuyas lineas son TODAS
//   de forma trailer». El commit 652b55e llevaba `Fixes` + trailer, una linea
//   en blanco y despues `Co-Authored-By:`/`Agent-Session:` — el patron real
//   de los agentes — y el parser solo miraba el ultimo parrafo, asi que el CI
//   dijo «Nada que avisar: 2 commits» y Elena no se entero.

// FIX-73: el sufijo de un short id de Sentry es base36 (0-9 y luego A-Z), no
// numerico — ver el comentario original en telegram-webhook.js. Vive aqui
// desde FEAT-96 porque lo usan el webhook, el endpoint y el script.
export const SHORT_ID_RE = /^[A-Za-z][\w-]*-[0-9A-Za-z]+$/;
// Prefijo del proyecto en Sentry. La via automatica (trailer → CI → endpoint)
// esta ACOTADA a el: `parseCommit` ignora ids de otros prefijos y el endpoint
// responde 400 si el id no lo lleva. El `/resuelto` manual sigue aceptando
// cualquier `SHORT_ID_RE` (lo dispara Javi, no un secreto de CI).
export const PROYECTO_SENTRY = "VYNIA-GESTION-PEDIDOS";
const PREFIJO = `${PROYECTO_SENTRY}-`;
// Forma estricta para el id EXPLICITO del trailer: prefijo del proyecto, en
// mayusculas, y sufijo base36 (FIX-73).
const EXPLICIT_ID_RE = new RegExp(`^${PREFIJO}[0-9A-Z]+$`);

/** ¿Es un short id de ESTE proyecto? (case-insensitive: se normaliza a mayusculas al usarlo) */
export function esIdDelProyecto(id) {
  const s = String(id ?? "").toUpperCase();
  return SHORT_ID_RE.test(s) && s.startsWith(PREFIJO);
}

export const TRAILER_KEY = "Resuelto-Para-Elena";
// Un aviso es «2 lineas en lenguaje de Elena»: 500 caracteres es holgado y
// sigue lejos del limite de Telegram (4096) una vez escapado y con el enlace.
export const FRASE_MAX = 500;

const FIXES_RE = /^Fixes:?\s+(.+?)\s*$/i;
const TRAILER_RE = new RegExp(`^${TRAILER_KEY}:\\s*(.*?)\\s*$`, "i");

// Una linea «de forma trailer»: `Clave: valor` (clave con letras, digitos y
// guiones, como los trailers de git), `Fixes X …`, o una continuacion con
// sangria (git permite partir un trailer largo en lineas que empiezan por
// espacio o tabulador).
const LINEA_TRAILER_RE = /^(?:[A-Za-z][\w-]*:(?:\s|$)|Fixes\s+\S)/i;
// Un parrafo es «de forma trailer» si su primera linea es un trailer y las
// demas son trailers o continuaciones con sangria. La sangria solo vale
// DETRAS de un trailer (regla de git): un bloque entero indentado —el ejemplo
// de un commit de documentacion— no es bloque final (revision FIX-92, 🟡 1).
function esParrafoTrailer(lineas) {
  return lineas.every((l, i) => LINEA_TRAILER_RE.test(l) || (i > 0 && /^[ \t]/.test(l)));
}

// Bloque final = los ultimos parrafos CONSECUTIVOS del mensaje (separados por
// linea en blanco) cuyas lineas son TODAS de forma trailer. Se camina desde el
// final hacia arriba y se para en el primer parrafo con prosa: asi una linea de
// prosa nunca dispara un aviso (intencion original) pero «trailers, linea en
// blanco, Co-Authored-By» cuenta entero (FIX-92). Un parrafo que mezcla prosa
// y trailers no es bloque final (ni siquiera el ultimo): el trailer va en su
// parrafo. El titulo (primer parrafo) nunca entra.
export function bloqueFinal(body) {
  const texto = String(body ?? "").replace(/\r\n?/g, "\n").trim();
  if (!texto) return [];
  const parrafos = texto.split(/\n[ \t]*\n/).map((p) => p.split("\n").filter((l) => l.trim()));
  const lineas = [];
  for (let i = parrafos.length - 1; i >= 1; i -= 1) {
    if (!esParrafoTrailer(parrafos[i])) break;
    lineas.unshift(...parrafos[i]);
  }
  return lineas.map((l) => l.trim()).filter(Boolean);
}

/**
 * Lee UN mensaje de commit y devuelve lo que trae en su bloque final:
 * `fixes` (ids, en mayusculas, sin duplicar) y `trailers`
 * (`{ id|null, frase }` por cada linea `Resuelto-Para-Elena:`).
 */
export function parseCommit(body) {
  const fixes = [];
  const trailers = [];
  for (const linea of bloqueFinal(body)) {
    const f = FIXES_RE.exec(linea);
    if (f) {
      for (const tok of f[1].split(/[\s,]+/)) {
        if (esIdDelProyecto(tok)) {
          const id = tok.toUpperCase();
          if (!fixes.includes(id)) fixes.push(id);
        }
      }
      continue;
    }
    const t = TRAILER_RE.exec(linea);
    if (t) {
      const valor = t[1];
      const m = /^(\S+)\s+([\s\S]+)$/.exec(valor);
      if (m && EXPLICIT_ID_RE.test(m[1])) trailers.push({ id: m[1], frase: m[2].trim() });
      else trailers.push({ id: null, frase: valor.trim() });
    }
  }
  return { fixes, trailers };
}

/**
 * De N mensajes de commit (los que entraron en un push) saca los avisos que
 * hay que mandar: `avisos` = `[{ shortId, frase }]` sin ids repetidos, y
 * `huerfanos` = trailers que no pueden convertirse en aviso
 * (`motivo: "sin-id" | "sin-frase" | "frase-larga" | "fuera-del-bloque"`),
 * para que el CI falle diciendo cual.
 *
 * Con el mismo id en dos commits GANA LA FRASE DEL COMMIT MAS RECIENTE: los
 * `bodies` llegan en el orden en que los da `git log` (de nuevo a viejo) y
 * aqui se queda el primero que aparece. Si alguien corrige la frase con un
 * segundo commit en el mismo push, es esa la que sale — no la que se corrigio.
 * El test de `__tests__/resuelto-trailer.test.js` esta atado a ese orden.
 */
export function extraerAvisos(bodies) {
  const avisos = [];
  const huerfanos = [];
  const vistos = new Set();
  for (const body of bodies || []) {
    const { fixes, trailers } = parseCommit(body);
    // FIX-92 (revision, 🟡 2): un trailer escrito FUERA del bloque final (en
    // un parrafo con prosa, o antes de un parrafo con prosa) no se envia, pero
    // tampoco se pierde en silencio — es exactamente la averia del primer uso.
    // Huerfano `fuera-del-bloque` → el CI se pone en rojo diciendo cual.
    if (trailers.length === 0) {
      for (const linea of String(body ?? "").replace(/\r\n?/g, "\n").split("\n")) {
        const t = TRAILER_RE.exec(linea.trim());
        if (t) huerfanos.push({ id: null, frase: t[1].trim(), motivo: "fuera-del-bloque" });
      }
    }
    for (const t of trailers) {
      const ids = t.id ? [t.id] : fixes;
      if (!t.frase) { huerfanos.push({ id: t.id, frase: t.frase, motivo: "sin-frase" }); continue; }
      if (t.frase.length > FRASE_MAX) { huerfanos.push({ id: t.id, frase: t.frase, motivo: "frase-larga" }); continue; }
      if (ids.length === 0) { huerfanos.push({ id: null, frase: t.frase, motivo: "sin-id" }); continue; }
      for (const shortId of ids) {
        if (vistos.has(shortId)) continue;
        vistos.add(shortId);
        avisos.push({ shortId, frase: t.frase });
      }
    }
  }
  return { avisos, huerfanos };
}

/**
 * El texto del aviso al grupo, el MISMO byte a byte que manda el `/resuelto`
 * manual (telegram-webhook.js, FEAT-91). `esc` y `sentryIssueUrl` llegan por
 * parametro para que este fichero siga sin imports; el test cruzado de
 * `__tests__/resuelto-trailer.test.js` comprueba que las dos vias producen la
 * misma cadena ejecutando el handler real.
 */
export function construirAvisoResuelto(shortId, frase, { esc, sentryIssueUrl }) {
  return `✅ <b>Arreglado</b>\n${esc(String(frase).trim())}\n\n<a href="${sentryIssueUrl(shortId)}">Ref: ${esc(shortId)}</a>`;
}

/**
 * FEAT-99: aviso de ESTADO a Elena (antes del «Arreglado» final). La frase la
 * escribe quien llama, en lenguaje de Elena; la plantilla solo pone el titulo
 * de la fase y la referencia: no inventa promesas. `fase` desconocida lanza
 * (el endpoint ya la valida con 400; aqui es defensa en profundidad).
 */
export const TITULOS_ESTADO = Object.freeze({
  "visto": "🔎 <b>Visto</b>",
  "arreglo-listo": "🛠 <b>Arreglo preparado</b>",
});
export function construirAvisoEstado(fase, shortId, frase, { esc, sentryIssueUrl }) {
  const titulo = TITULOS_ESTADO[fase];
  if (!titulo) throw new Error(`fase de estado desconocida: ${fase}`);
  return `${titulo}\n${esc(String(frase).trim())}\n\n<a href="${sentryIssueUrl(shortId)}">Ref: ${esc(shortId)}</a>`;
}

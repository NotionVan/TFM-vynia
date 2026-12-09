import { describe, it, expect } from "vitest";

// ─── FEAT-96: parser del trailer `Resuelto-Para-Elena:` ───
//
// Modulo puro y sin imports (lo ejecuta el CI sin `npm ci`). Aqui se prueba
// por comportamiento: mensajes de commit reales → avisos que saldrian.
import {
  SHORT_ID_RE, TRAILER_KEY, FRASE_MAX, PROYECTO_SENTRY, esIdDelProyecto, parseCommit, extraerAvisos, construirAvisoResuelto, bloqueFinal,
} from "../api/_resuelto-trailer.js";
import { esc } from "../api/_notify.js";
import { sentryIssueUrl } from "../api/_sentry.js";

const X = "VYNIA-GESTION-PEDIDOS-X";
const Y = "VYNIA-GESTION-PEDIDOS-Y";
const commit = (...bloques) => bloques.join("\n\n");

describe("FEAT-96 · parseCommit", () => {
  it("lee Fixes y trailer del bloque final", () => {
    const r = parseCommit(commit("FIX-99: arregla la harina", "Cuerpo largo.", `Fixes ${X}\n${TRAILER_KEY}: Ya está arreglado.`));
    expect(r).toEqual({ fixes: [X], trailers: [{ id: null, frase: "Ya está arreglado." }] });
  });
  it("acepta `Fixes:` con dos puntos, varios ids en una linea y en minusculas → mayusculas", () => {
    const r = parseCommit(commit("t", `Fixes: vynia-gestion-pedidos-x, ${Y}`));
    expect(r.fixes).toEqual([X, Y]);
  });
  it("CRLF no rompe el bloque final", () => {
    const r = parseCommit(`t\r\n\r\nFixes ${X}\r\n${TRAILER_KEY}: ok\r\n`);
    expect(r.fixes).toEqual([X]);
    expect(r.trailers[0].frase).toBe("ok");
  });
  it("vacio o null → nada, sin lanzar", () => {
    expect(parseCommit("")).toEqual({ fixes: [], trailers: [] });
    expect(parseCommit(null)).toEqual({ fixes: [], trailers: [] });
  });
});

// FIX-92 (9-sep-2026): el primer uso real de FEAT-96 no aviso a nadie porque el
// commit del fix llevaba los trailers, una LINEA EN BLANCO y despues el bloque
// `Co-Authored-By:`/`Agent-Session:` — y `bloqueFinal` solo miraba el ultimo
// parrafo. Este es el cuerpo LITERAL de 652b55e (v2.65.4), recortado por arriba.
const CUERPO_652B55E = [
  "FIX-91: la hogaza de miel y semillas ya se reconoce en el catálogo (v2.65.4)",
  "",
  "Reporte de Elena vía /fallo: \"no reconoce en el catálogo de productos la",
  "hogaza de miel y semillas\". Verificado contra la BD Productos REAL de Notion",
  "(9-sep): el producto se llama \"Hogaza Pan de miel y semillas\" (6 €) —con \"Pan\"",
  "en medio— y existe también \"1 kg Hogaza Miel y semillas\" (12 €).",
  "",
  "Suite entera: 100 ficheros, 1383 tests en verde. Build OK, npm audit 0.",
  "",
  "Fixes VYNIA-GESTION-PEDIDOS-M",
  "Resuelto-Para-Elena: Ya está arreglado lo de la hogaza de miel y semillas: ahora puedes pedírsela al bot como la dices normalmente (\"2 hogazas de miel y semillas\") y la reconoce, con su precio normal. Si quieres la de 1 kg, dilo y te la coge esa.",
  "",
  "Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>",
  "Agent-Session: https://example.com/session/demo0001",
  "",
].join("\n");

describe("FIX-92 · bloqueFinal tolera trailers + linea en blanco + Co-Authored-By", () => {
  it("el cuerpo literal de 652b55e → 1 fix (-M) y 1 trailer (hoy fallaba: {fixes:[],trailers:[]})", () => {
    const r = parseCommit(CUERPO_652B55E);
    expect(r.fixes).toEqual(["VYNIA-GESTION-PEDIDOS-M"]);
    expect(r.trailers).toHaveLength(1);
    expect(r.trailers[0].id).toBeNull();
    expect(r.trailers[0].frase).toMatch(/^Ya está arreglado lo de la hogaza/);
    expect(extraerAvisos([CUERPO_652B55E]).avisos).toHaveLength(1);
  });
  it("bloqueFinal devuelve los CUATRO trailers como un solo bloque (Fixes, trailer, Co-Authored-By, Agent-Session)", () => {
    expect(bloqueFinal(CUERPO_652B55E).map((l) => l.split(/[: ]/)[0])).toEqual(["Fixes", "Resuelto-Para-Elena", "Co-Authored-By", "Agent-Session"]);
  });
  it("prosa que contiene «Resuelto-Para-Elena:» a mitad de linea → ignorada (una linea de prosa no dispara un aviso)", () => {
    const r = parseCommit(commit("t", `Al final ${TRAILER_KEY}: esto es una frase del cuerpo`, "Co-Authored-By: x"));
    expect(r).toEqual({ fixes: [], trailers: [] });
  });
  it("trailers, blanco, PROSA, blanco, Co-Authored → SOLO el ultimo bloque: los trailers de arriba NO cuentan porque hay prosa entre medias — y NO se pierden en silencio: huerfano fuera-del-bloque (rojo)", () => {
    const body = commit("t", `Fixes ${X}\n${TRAILER_KEY}: arriba`, "Un parrafo de prosa.", "Co-Authored-By: x");
    expect(parseCommit(body)).toEqual({ fixes: [], trailers: [] });
    const { avisos, huerfanos } = extraerAvisos([body]);
    expect(avisos).toEqual([]);
    expect(huerfanos).toEqual([{ id: null, frase: "arriba", motivo: "fuera-del-bloque" }]);
  });
  it("revision 🟡 1: un bloque ENTERO indentado (el ejemplo de un commit de doc) no es bloque final: la sangria solo vale detras de un trailer del mismo parrafo", () => {
    const body = commit("Doc del trailer", "Ejemplo:", `    Fixes ${X}\n    ${TRAILER_KEY}: ejemplo indentado`, "Co-Authored-By: x");
    expect(parseCommit(body)).toEqual({ fixes: [], trailers: [] });
    expect(extraerAvisos([body]).avisos).toEqual([]);
  });
  it("un parrafo mixto (prosa + trailer) al final → 0 avisos pero huerfano fuera-del-bloque, para que el CI lo diga", () => {
    const { avisos, huerfanos } = extraerAvisos([commit("t", `Cuerpo.\nFixes ${X}\n${TRAILER_KEY}: pegado`)]);
    expect(avisos).toEqual([]);
    expect(huerfanos).toEqual([{ id: null, frase: "pegado", motivo: "fuera-del-bloque" }]);
  });
  it("una mencion de la clave a MITAD de linea no es huerfano (no empieza la linea): silencio legitimo", () => {
    expect(extraerAvisos([commit("t", `Al final ${TRAILER_KEY}: esto es prosa`, "Co-Authored-By: x")]).huerfanos).toEqual([]);
  });
  it("trailers, blanco, trailers → los dos parrafos cuentan (bloque final = parrafos consecutivos de forma trailer)", () => {
    const r = parseCommit(commit("t", "Cuerpo.", `Fixes ${X}`, `${TRAILER_KEY}: abajo\nCo-Authored-By: x`));
    expect(r).toEqual({ fixes: [X], trailers: [{ id: null, frase: "abajo" }] });
  });
  it("un parrafo que MEZCLA prosa y trailer no es bloque final, ni siendo el ultimo", () => {
    expect(parseCommit(commit("t", `Cuerpo.\nFixes ${X}\n${TRAILER_KEY}: pegado a la prosa`))).toEqual({ fixes: [], trailers: [] });
  });
  it("una continuacion con sangria (trailer partido, como permite git) no rompe el bloque", () => {
    const r = parseCommit(commit("t", "Cuerpo.", `Fixes ${X}\n${TRAILER_KEY}: primera linea\n  segunda linea con sangria\nCo-Authored-By: x`));
    expect(r.fixes).toEqual([X]);
    expect(r.trailers).toEqual([{ id: null, frase: "primera linea" }]);
  });
  it("el titulo nunca es bloque final: un mensaje de una sola linea con Fixes → nada", () => {
    expect(parseCommit(`Fixes ${X}`)).toEqual({ fixes: [], trailers: [] });
    expect(bloqueFinal(`Fixes ${X}`)).toEqual([]);
  });
  it("Fixes ARRIBA del trailer separado por linea en blanco (dos parrafos trailer) → el trailer hereda el id", () => {
    expect(extraerAvisos([commit("t", "Cuerpo.", `Fixes ${X}`, `${TRAILER_KEY}: hereda`)]).avisos).toEqual([{ shortId: X, frase: "hereda" }]);
  });
});

describe("FEAT-96 · extraerAvisos", () => {
  it("trailer + 1 Fixes → 1 aviso con ese id", () => {
    const { avisos, huerfanos } = extraerAvisos([commit("t", `Fixes ${X}\n${TRAILER_KEY}: Ya va la harina.`)]);
    expect(avisos).toEqual([{ shortId: X, frase: "Ya va la harina." }]);
    expect(huerfanos).toEqual([]);
  });
  it("id explicito en el trailer, sin Fixes → 1 aviso", () => {
    const { avisos, huerfanos } = extraerAvisos([commit("t", `${TRAILER_KEY}: ${X} Ya va la harina.`)]);
    expect(avisos).toEqual([{ shortId: X, frase: "Ya va la harina." }]);
    expect(huerfanos).toEqual([]);
  });
  it("id explicito manda sobre los Fixes del commit", () => {
    const { avisos } = extraerAvisos([commit("t", `Fixes ${Y}\n${TRAILER_KEY}: ${X} Solo la X.`)]);
    expect(avisos).toEqual([{ shortId: X, frase: "Solo la X." }]);
  });
  it("1 trailer + 2 Fixes → 2 avisos con la misma frase", () => {
    const { avisos } = extraerAvisos([commit("t", `Fixes ${X}\nFixes ${Y}\n${TRAILER_KEY}: Las dos cosas ya van.`)]);
    expect(avisos).toEqual([{ shortId: X, frase: "Las dos cosas ya van." }, { shortId: Y, frase: "Las dos cosas ya van." }]);
  });
  it("trailer sin ningun id → huerfano (sin-id), 0 avisos", () => {
    const { avisos, huerfanos } = extraerAvisos([commit("t", `${TRAILER_KEY}: Esto no sabe de que issue es.`)]);
    expect(avisos).toEqual([]);
    expect(huerfanos).toEqual([{ id: null, frase: "Esto no sabe de que issue es.", motivo: "sin-id" }]);
  });
  it("trailer con id pero sin frase → huerfano (sin-frase)", () => {
    const { avisos, huerfanos } = extraerAvisos([commit("t", `Fixes ${X}\n${TRAILER_KEY}:`)]);
    expect(avisos).toEqual([]);
    expect(huerfanos[0].motivo).toBe("sin-frase");
  });
  it("frase de mas de FRASE_MAX → huerfano (frase-larga)", () => {
    const { avisos, huerfanos } = extraerAvisos([commit("t", `Fixes ${X}\n${TRAILER_KEY}: ${"a".repeat(FRASE_MAX + 1)}`)]);
    expect(avisos).toEqual([]);
    expect(huerfanos[0].motivo).toBe("frase-larga");
    expect(extraerAvisos([commit("t", `Fixes ${X}\n${TRAILER_KEY}: ${"a".repeat(FRASE_MAX)}`)]).avisos).toHaveLength(1);
  });
  it("solo Fixes, sin trailer → 0 avisos y 0 huerfanos (un fix sin aviso es legitimo)", () => {
    expect(extraerAvisos([commit("t", `Fixes ${X}`)])).toEqual({ avisos: [], huerfanos: [] });
  });
  it("trailer en mitad del cuerpo (no en el bloque final) → 0 avisos; desde FIX-92 ya no es silencio sino huerfano fuera-del-bloque (rojo en el CI)", () => {
    const { avisos, huerfanos } = extraerAvisos([commit("t", `${TRAILER_KEY}: en mitad`, "Otro parrafo.", `Fixes ${X}`)]);
    expect(avisos).toEqual([]);
    expect(huerfanos).toEqual([{ id: null, frase: "en mitad", motivo: "fuera-del-bloque" }]);
  });
  it("Fixes en mitad del cuerpo tampoco cuenta: el trailer del bloque final queda huerfano", () => {
    const { avisos, huerfanos } = extraerAvisos([commit("t", `Fixes ${X}`, "Otro parrafo.", `${TRAILER_KEY}: frase`)]);
    expect(avisos).toEqual([]);
    expect(huerfanos[0].motivo).toBe("sin-id");
  });
  it("ids en minusculas → mayusculas (Fixes e id explicito)", () => {
    expect(extraerAvisos([commit("t", `Fixes vynia-gestion-pedidos-x\n${TRAILER_KEY}: ok`)]).avisos[0].shortId).toBe(X);
  });
  it("una frase que empieza por una palabra con guion NO se toma como id explicito", () => {
    const { avisos } = extraerAvisos([commit("t", `Fixes ${X}\n${TRAILER_KEY}: Pre-orden arreglada, ya puedes.`)]);
    expect(avisos).toEqual([{ shortId: X, frase: "Pre-orden arreglada, ya puedes." }]);
  });
  it("la frase viaja intacta: <b>, &, |, tildes, comillas y dos puntos", () => {
    const frase = `Ya está: el "menú" <b>no</b> se cortaba & ahora sí | va — ñ`;
    const { avisos } = extraerAvisos([commit("t", `Fixes ${X}\n${TRAILER_KEY}: ${frase}`)]);
    expect(avisos[0].frase).toBe(frase);
  });
  it("dos commits con el mismo id → 1 aviso, y GANA LA FRASE DEL COMMIT MAS RECIENTE (git log va de nuevo a viejo: el primer body es el ultimo commit)", () => {
    // Orden de `git log`: el commit mas reciente primero. Si alguien corrige
    // la frase con un segundo commit en el mismo push, sale la corregida.
    const masReciente = commit("b (segundo commit, corrige la frase)", `Fixes ${X}\n${TRAILER_KEY}: la frase corregida`);
    const masViejo = commit("a (primer commit)", `Fixes ${X}\n${TRAILER_KEY}: la frase que se corrigio`);
    const { avisos } = extraerAvisos([masReciente, masViejo]);
    expect(avisos).toEqual([{ shortId: X, frase: "la frase corregida" }]);
    // Y al reves, para que el test este atado al ORDEN y no a una frase concreta.
    expect(extraerAvisos([masViejo, masReciente]).avisos).toEqual([{ shortId: X, frase: "la frase que se corrigio" }]);
  });
  it("acotado al proyecto: un `Fixes OTRO-PROYECTO-3` en el bloque final se ignora (el trailer solo hereda los de VYNIA-GESTION-PEDIDOS)", () => {
    const { avisos, huerfanos } = extraerAvisos([commit("t", `Fixes OTRO-PROYECTO-3\nFixes ${X}\n${TRAILER_KEY}: ya va`)]);
    expect(avisos).toEqual([{ shortId: X, frase: "ya va" }]);
    expect(huerfanos).toEqual([]);
    // Solo el de otro proyecto → el trailer queda huerfano (no se cierra nada ajeno).
    const solo = extraerAvisos([commit("t", `Fixes OTRO-PROYECTO-3\n${TRAILER_KEY}: ya va`)]);
    expect(solo.avisos).toEqual([]);
    expect(solo.huerfanos[0].motivo).toBe("sin-id");
  });
  it("id explicito de otro proyecto NO es id: pasa a ser parte de la frase", () => {
    const { avisos } = extraerAvisos([commit("t", `Fixes ${X}\n${TRAILER_KEY}: OTRO-PROYECTO-3 ya va`)]);
    expect(avisos).toEqual([{ shortId: X, frase: "OTRO-PROYECTO-3 ya va" }]);
  });
  it("una frase que empieza por una palabra en MAYUSCULAS con guion («PRE-ORDEN arreglada») tampoco se toma como id explicito", () => {
    const { avisos } = extraerAvisos([commit("t", `Fixes ${X}\n${TRAILER_KEY}: PRE-ORDEN arreglada, ya puedes.`)]);
    expect(avisos).toEqual([{ shortId: X, frase: "PRE-ORDEN arreglada, ya puedes." }]);
  });
  it("el id explicito va en MAYUSCULAS (regla documentada): en minusculas no es id, es frase", () => {
    expect(extraerAvisos([commit("t", `${TRAILER_KEY}: ${PROYECTO_SENTRY}-1A ya va`)]).avisos).toEqual([{ shortId: `${PROYECTO_SENTRY}-1A`, frase: "ya va" }]);
    const r = extraerAvisos([commit("t", `Fixes ${X}\n${TRAILER_KEY}: vynia-gestion-pedidos-1a ya va`)]);
    expect(r.avisos).toEqual([{ shortId: X, frase: "vynia-gestion-pedidos-1a ya va" }]);
  });
  it("commits sin nada (merge, docs) se ignoran sin ruido; el trailer convive con Co-Authored-By", () => {
    const { avisos, huerfanos } = extraerAvisos([
      "Merge branch 'x'",
      commit("docs", "Co-Authored-By: Claude <noreply@anthropic.com>"),
      commit("fix", `Fixes ${Y}\n${TRAILER_KEY}: ya va\nCo-Authored-By: Claude <noreply@anthropic.com>`),
    ]);
    expect(avisos).toEqual([{ shortId: Y, frase: "ya va" }]);
    expect(huerfanos).toEqual([]);
  });
  it("la clave del trailer es case-insensitive (git trata los trailers asi)", () => {
    expect(extraerAvisos([commit("t", `Fixes ${X}\nresuelto-para-elena: ok`)]).avisos).toHaveLength(1);
  });
  it("entrada vacia o undefined → nada", () => {
    expect(extraerAvisos([])).toEqual({ avisos: [], huerfanos: [] });
    expect(extraerAvisos(undefined)).toEqual({ avisos: [], huerfanos: [] });
  });
});

describe("FEAT-96 · esIdDelProyecto (la via automatica esta acotada al proyecto)", () => {
  it("PROYECTO_SENTRY es el prefijo real de las issues de este repo", () => {
    expect(PROYECTO_SENTRY).toBe("VYNIA-GESTION-PEDIDOS");
  });
  it("acepta solo ids con ese prefijo (case-insensitive) y sufijo base36", () => {
    for (const ok of [`${PROYECTO_SENTRY}-7`, `${PROYECTO_SENTRY}-1A`, "vynia-gestion-pedidos-d"]) expect(esIdDelProyecto(ok)).toBe(true);
    for (const ko of ["OTRO-PROYECTO-7", "FOO", "VYNIA-GESTION-PEDIDOS-", "VYNIA-GESTION-PEDIDOS", "VYNIA-GESTION-PEDIDOSX-1", "", null, undefined]) expect(esIdDelProyecto(ko)).toBe(false);
  });
});

describe("FEAT-96 · SHORT_ID_RE sigue siendo el de FIX-73", () => {
  it("acepta sufijos base36 y rechaza basura", () => {
    for (const ok of ["VYNIA-GESTION-PEDIDOS-7", "VYNIA-GESTION-PEDIDOS-D", "VYNIA-GESTION-PEDIDOS-1A", "vynia-gestion-pedidos-d"]) expect(SHORT_ID_RE.test(ok)).toBe(true);
    for (const ko of ["VYNIAGESTIONPEDIDOSD", "VYNIA-GESTION-PEDIDOS-", "", "7-"]) expect(SHORT_ID_RE.test(ko)).toBe(false);
  });
});

// ─── El cruce: el aviso automatico es BYTE A BYTE el del /resuelto manual ───
const { handleResueltoCommand } = await import("../api/telegram-webhook.js");
const JAVI = 900000011;

describe("FEAT-96 · construirAvisoResuelto == lo que manda handleResueltoCommand", () => {
  it("el handler REAL con notify espia produce la misma cadena que construirAvisoResuelto", async () => {
    const frase = `Ya está arreglado lo de la harina de mijo: el sistema no la encontraba porque estaba escrita distinto en el catálogo & <b>no</b> se veía.\nYa puedes registrar la entrada.`;
    const enviados = [];
    const notify = async (t) => { enviados.push(t); return { ok: true }; };
    const send = async () => {};
    const resolve = async () => ({ ok: true });
    await handleResueltoCommand({ text: `/resuelto vynia-gestion-pedidos-d ${frase}`, message_id: 1, from: { id: JAVI } }, 1, send, notify, resolve);
    expect(enviados).toHaveLength(1);
    const auto = construirAvisoResuelto("VYNIA-GESTION-PEDIDOS-D", frase, { esc, sentryIssueUrl });
    expect(auto).toBe(enviados[0]);
    expect(Buffer.from(auto, "utf8").equals(Buffer.from(enviados[0], "utf8"))).toBe(true);
  });
  it("la cadena tiene la forma documentada en FEAT-91 (cabecera, frase escapada, Ref con permalink)", () => {
    const s = construirAvisoResuelto("VYNIA-GESTION-PEDIDOS-7", " a & b ", { esc, sentryIssueUrl });
    expect(s).toBe('✅ <b>Arreglado</b>\na &amp; b\n\n<a href="https://example-org.sentry.io/issues/VYNIA-GESTION-PEDIDOS-7">Ref: VYNIA-GESTION-PEDIDOS-7</a>');
  });
});

describe("FEAT-96 · contrato: el modulo no tiene imports (el CI lo ejecuta sin npm ci)", () => {
  it("ni `import`, ni `require`, ni `node:`", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const src = readFileSync(resolve(process.cwd(), "api/_resuelto-trailer.js"), "utf8");
    expect(src).not.toMatch(/^\s*import\s/m);
    expect(src).not.toMatch(/require\(/);
    expect(src).not.toMatch(/from\s+["']/);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── FEAT-91: /resuelto — cierra el bucle de /fallo con un aviso al grupo ───
// Elena reporta con /fallo, el bot dice "recibido" y hasta ahora ahí se
// quedaba: nunca se enteraba de que se arregló. /resuelto lo cierra: SOLO
// Javi (quien mergea y verifica el deploy) puede confirmarlo, y solo entonces
// el bot manda el aviso al grupo — así el requisito "nunca antes del deploy
// real" se cumple por construcción, sin que el código tenga que adivinar
// nada sobre el estado del deploy.

const { handleResueltoCommand, RESUELTO_USAGE } =
  await import("../api/telegram-webhook.js");

function harness() {
  const sent = [];
  return { send: async (chatId, text, replyTo) => { sent.push({ chatId, text, replyTo }); }, sent };
}

function notifyHarness(result = { ok: true }) {
  const calls = [];
  return { notify: async (text) => { calls.push(text); return result; }, calls };
}

function resolveHarness(result = { ok: true }) {
  const calls = [];
  return { resolve: async (shortId) => { calls.push(shortId); return result; }, calls };
}

beforeEach(() => vi.clearAllMocks());

const JAVI = 900000011;
const ELENA = 900000022; // reporter válido de /fallo, pero NO de /resuelto

describe("handleResueltoCommand — allow-list y flujo", () => {
  it("mensaje que no es /resuelto → false (sigue el flujo normal del bot)", async () => {
    const h = harness();
    const n = notifyHarness();
    expect(await handleResueltoCommand({ text: "hola", message_id: 1, from: { id: JAVI } }, 1, h.send, n.notify)).toBe(false);
    expect(await handleResueltoCommand({ text: "algo resuelto ya", message_id: 2, from: { id: JAVI } }, 1, h.send, n.notify)).toBe(false);
    expect(h.sent).toHaveLength(0);
    expect(n.calls).toHaveLength(0);
  });

  it("NO autorizado (incluida Elena, reporter de /fallo) → silencio total", async () => {
    const h = harness();
    const n = notifyHarness();
    const msg = { text: "/resuelto VYNIA-GESTION-PEDIDOS-7 arreglado, ya va", message_id: 3, from: { id: ELENA } };
    const handled = await handleResueltoCommand(msg, -1009000000001, h.send, n.notify);
    expect(handled).toBe(true);
    expect(h.sent).toHaveLength(0);
    expect(n.calls).toHaveLength(0);
  });

  it("Javi sin argumentos → mensaje de uso, sin aviso", async () => {
    const h = harness();
    const n = notifyHarness();
    const handled = await handleResueltoCommand({ text: "/resuelto", message_id: 4, from: { id: JAVI } }, 1, h.send, n.notify);
    expect(handled).toBe(true);
    expect(h.sent[0].text).toBe(RESUELTO_USAGE);
    expect(n.calls).toHaveLength(0);
  });

  it("Javi solo con el ID, sin explicación → mensaje de uso, sin aviso", async () => {
    const h = harness();
    const n = notifyHarness();
    const handled = await handleResueltoCommand({ text: "/resuelto VYNIA-GESTION-PEDIDOS-7", message_id: 5, from: { id: JAVI } }, 1, h.send, n.notify);
    expect(handled).toBe(true);
    expect(h.sent[0].text).toBe(RESUELTO_USAGE);
    expect(n.calls).toHaveLength(0);
  });

  it("Javi con un ID que no parece de Sentry → aviso de formato, sin enviar al grupo", async () => {
    const h = harness();
    const n = notifyHarness();
    const handled = await handleResueltoCommand(
      { text: "/resuelto la harina ya está arreglada de verdad", message_id: 6, from: { id: JAVI } },
      1, h.send, n.notify,
    );
    expect(handled).toBe(true);
    expect(h.sent[0].text).toContain("no parece de Sentry");
    expect(n.calls).toHaveLength(0);
  });

  it("Javi autorizado con ID válido + explicación → aviso al grupo (HTML, escapado) con link a Sentry, y ack", async () => {
    const h = harness();
    const n = notifyHarness();
    const r = resolveHarness({ ok: true });
    const explicacion = "Ya está arreglado lo de la harina de mijo: el sistema no la encontraba porque estaba escrita distinto en el catálogo.\nYa puedes registrar la entrada con normalidad.";
    const msg = { text: `/resuelto VYNIA-GESTION-PEDIDOS-7 ${explicacion}`, message_id: 7, from: { id: JAVI } };

    const marcas = [];
    const marcar = async (id, origen) => { marcas.push([id, origen]); return { ok: true, yaEstaba: false }; };
    const handled = await handleResueltoCommand(msg, 900000033, h.send, n.notify, r.resolve, marcar);

    expect(handled).toBe(true);
    expect(marcas).toEqual([["VYNIA-GESTION-PEDIDOS-7", "/resuelto"]]);
    expect(n.calls).toHaveLength(1);
    expect(n.calls[0]).toContain("VYNIA-GESTION-PEDIDOS-7");
    expect(n.calls[0]).toContain("https://example-org.sentry.io/issues/VYNIA-GESTION-PEDIDOS-7");
    expect(n.calls[0]).toContain(esc(explicacion));
    expect(n.calls[0]).toMatch(/^✅ <b>Arreglado<\/b>/);
    // El texto lo aporta quien resuelve: el aviso reproduce la explicación
    // TAL CUAL (no hay redacción genérica autogenerada de por medio).
    expect(h.sent[0].text).toBe("✅ Aviso enviado al grupo (VYNIA-GESTION-PEDIDOS-7). Issue cerrada en Sentry.");
    expect(h.sent[0].chatId).toBe(900000033);
    expect(h.sent[0].replyTo).toBe(7);
  });

  it("escapa HTML en la explicación (evita romper parse_mode o inyectar markup)", async () => {
    const h = harness();
    const n = notifyHarness();
    const r = resolveHarness();
    const msg = { text: "/resuelto VYNIA-GESTION-PEDIDOS-7 el filtro <script> & cosas raras", message_id: 8, from: { id: JAVI } };
    await handleResueltoCommand(msg, 1, h.send, n.notify, r.resolve);
    expect(n.calls[0]).not.toContain("<script>");
    expect(n.calls[0]).toContain("&lt;script&gt;");
    expect(n.calls[0]).toContain("&amp;");
  });

  it("acepta la forma /resuelto@botname", async () => {
    const h = harness();
    const n = notifyHarness();
    const r = resolveHarness();
    const msg = { text: "/resuelto@obrador_alertas_bot VYNIA-GESTION-PEDIDOS-7 arreglado, ya puedes usarlo", message_id: 9, from: { id: JAVI } };
    const handled = await handleResueltoCommand(msg, 1, h.send, n.notify, r.resolve);
    expect(handled).toBe(true);
    expect(n.calls).toHaveLength(1);
  });

  it("si notifyTelegram falla (o está degradado), avisa a Javi en vez de dar el aviso por hecho — y NO intenta cerrar la issue", async () => {
    const h = harness();
    const n = notifyHarness({ ok: false, status: 400 });
    const r = resolveHarness();
    const msg = { text: "/resuelto VYNIA-GESTION-PEDIDOS-7 ya está arreglado, dos líneas de texto", message_id: 10, from: { id: JAVI } };
    const handled = await handleResueltoCommand(msg, 1, h.send, n.notify, r.resolve);
    expect(handled).toBe(true);
    expect(n.calls).toHaveLength(1); // se intentó
    expect(h.sent[0].text).toMatch(/No he podido enviar el aviso al grupo/);
    expect(h.sent[0].text).not.toMatch(/enviado/);
    expect(r.calls).toHaveLength(0); // sin aviso al grupo, no tiene sentido cerrar la issue
  });

  it("usa siempre notifyTelegram (el grupo fijo), no un reply al chat donde se tecleó /resuelto", async () => {
    // Regresión: si Javi teclea desde un chat privado, el aviso tiene que
    // salir igualmente al grupo — nunca solo a su chat privado.
    const h = harness();
    const n = notifyHarness();
    const r = resolveHarness();
    const msg = { text: "/resuelto VYNIA-GESTION-PEDIDOS-7 arreglado, ya puedes usarlo con normalidad", message_id: 11, from: { id: JAVI } };
    await handleResueltoCommand(msg, /* chat privado de Javi */ 900000033, h.send, n.notify, r.resolve);
    expect(n.calls).toHaveLength(1); // notify() no recibe chatId — siempre va al grupo fijo de _notify.js
  });

  it("FEAT-93: el aviso enviado dispara el cierre en Sentry con el short id correcto", async () => {
    const h = harness();
    const n = notifyHarness();
    const r = resolveHarness({ ok: true });
    const msg = { text: "/resuelto VYNIA-GESTION-PEDIDOS-9 arreglado el bug de la caché", message_id: 12, from: { id: JAVI } };
    await handleResueltoCommand(msg, 1, h.send, n.notify, r.resolve);
    expect(r.calls).toEqual(["VYNIA-GESTION-PEDIDOS-9"]);
  });

  it("FEAT-93: si el cierre en Sentry falla, el aviso al grupo se envía IGUAL y la confirmación lo dice sin mentir", async () => {
    const h = harness();
    const n = notifyHarness();
    const r = resolveHarness({ ok: false, reason: "falta configurar SENTRY_ISSUES_TOKEN" });
    const msg = { text: "/resuelto VYNIA-GESTION-PEDIDOS-9 arreglado el bug de la caché", message_id: 13, from: { id: JAVI } };
    const handled = await handleResueltoCommand(msg, 1, h.send, n.notify, r.resolve);
    expect(handled).toBe(true);
    expect(n.calls).toHaveLength(1); // el aviso al grupo SÍ salió
    expect(h.sent[0].text).toContain("Aviso enviado al grupo (VYNIA-GESTION-PEDIDOS-9)");
    expect(h.sent[0].text).toContain("⚠️ No pude cerrar la issue en Sentry");
    expect(h.sent[0].text).toContain("falta configurar SENTRY_ISSUES_TOKEN");
    expect(h.sent[0].text).toContain("ciérrala a mano");
    expect(h.sent[0].text).not.toMatch(/Issue cerrada en Sentry/);
  });

  // FIX-73: Sentry numera los short ids en base36 (0-9 luego A-Z), no en
  // decimal — a partir de la 10ª issue el sufijo tiene letras (…7,8,9,A,B,C,D
  // en esta organización, verificado vía API). El bug real: Javi escribió
  // /resuelto VYNIA-GESTION-PEDIDOS-D y el bot respondió "no parece de
  // Sentry" porque la regex exigía dígitos. Un test que solo prueba "-7" es
  // exactamente el que dejó pasar esto — aquí se prueban sufijos con letra.
  it("FIX-73: ID con sufijo en letra (base36 tras el 9, ej. VYNIA-GESTION-PEDIDOS-D) se acepta", async () => {
    const h = harness();
    const n = notifyHarness();
    const r = resolveHarness({ ok: true });
    const msg = { text: "/resuelto VYNIA-GESTION-PEDIDOS-D arreglado el fallo del ID de Sentry", message_id: 14, from: { id: JAVI } };
    const handled = await handleResueltoCommand(msg, 1, h.send, n.notify, r.resolve);
    expect(handled).toBe(true);
    expect(n.calls).toHaveLength(1);
    expect(n.calls[0]).toContain("https://example-org.sentry.io/issues/VYNIA-GESTION-PEDIDOS-D");
    expect(r.calls).toEqual(["VYNIA-GESTION-PEDIDOS-D"]);
    expect(h.sent[0].text).toContain("Aviso enviado al grupo (VYNIA-GESTION-PEDIDOS-D)");
  });

  it("FIX-73: ID con sufijo de otra letra base36 (ej. -A) también se acepta", async () => {
    const h = harness();
    const n = notifyHarness();
    const r = resolveHarness({ ok: true });
    const msg = { text: "/resuelto VYNIA-GESTION-PEDIDOS-A arreglado, ya funciona", message_id: 15, from: { id: JAVI } };
    const handled = await handleResueltoCommand(msg, 1, h.send, n.notify, r.resolve);
    expect(handled).toBe(true);
    expect(r.calls).toEqual(["VYNIA-GESTION-PEDIDOS-A"]);
  });

  it("FIX-73: sufijo de dos caracteres en base36 (ej. -1A, tras pasar la Z) se acepta", async () => {
    const h = harness();
    const n = notifyHarness();
    const r = resolveHarness({ ok: true });
    const msg = { text: "/resuelto VYNIA-GESTION-PEDIDOS-1A arreglado, ya funciona con normalidad", message_id: 16, from: { id: JAVI } };
    const handled = await handleResueltoCommand(msg, 1, h.send, n.notify, r.resolve);
    expect(handled).toBe(true);
    expect(r.calls).toEqual(["VYNIA-GESTION-PEDIDOS-1A"]);
  });

  it("FIX-73: ID en minúsculas (móvil) se normaliza a MAYÚSCULAS antes de usarlo en el link, el cierre de Sentry y la confirmación", async () => {
    const h = harness();
    const n = notifyHarness();
    const r = resolveHarness({ ok: true });
    const msg = { text: "/resuelto vynia-gestion-pedidos-d arreglado desde el móvil en minúsculas", message_id: 17, from: { id: JAVI } };
    const handled = await handleResueltoCommand(msg, 1, h.send, n.notify, r.resolve);
    expect(handled).toBe(true);
    expect(n.calls[0]).toContain("https://example-org.sentry.io/issues/VYNIA-GESTION-PEDIDOS-D");
    expect(n.calls[0]).not.toContain("vynia-gestion-pedidos-d");
    expect(r.calls).toEqual(["VYNIA-GESTION-PEDIDOS-D"]); // la API de Sentry espera el short id tal cual lo genera (mayúsculas)
    expect(h.sent[0].text).toContain("Aviso enviado al grupo (VYNIA-GESTION-PEDIDOS-D)");
  });

  it("FIX-73: sigue rechazando basura evidente sin guión o sin sufijo, aunque contenga letras", async () => {
    const h = harness();
    const n = notifyHarness();
    const r = resolveHarness();
    const casos = [
      "/resuelto VYNIAGESTIONPEDIDOSD arreglado ya, sin guión no vale",
      "/resuelto VYNIA-GESTION-PEDIDOS- arreglado ya, guión sin sufijo no vale",
    ];
    for (const text of casos) {
      const handled = await handleResueltoCommand({ text, message_id: 18, from: { id: JAVI } }, 1, h.send, n.notify, r.resolve);
      expect(handled).toBe(true);
    }
    expect(n.calls).toHaveLength(0);
    expect(r.calls).toHaveLength(0);
    expect(h.sent.every((s) => s.text.includes("no parece de Sentry"))).toBe(true);
  });
});

// Import local del mismo esc() que usa el webhook, para comparar contra el
// aviso construido sin duplicar la lógica de escape en el test.
import { esc } from "../api/_notify.js";

// ─── Contratos de cableado ───
import { readFileSync } from "node:fs";
import { join } from "node:path";
const SRC = readFileSync(join(import.meta.dirname, "..", "api", "telegram-webhook.js"), "utf8");

describe("contratos — /resuelto cableado en el webhook", () => {
  it("el handler intercepta /resuelto antes de clasificar con IA", () => {
    expect(SRC).toMatch(/await handleResueltoCommand\(msg, chatId\)/);
  });
  it("la interceptación de /resuelto vive después de la de /fallo (mismo bloque pre-IA)", () => {
    const iFallo = SRC.indexOf("await handleFalloCommand(msg, chatId)");
    const iResuelto = SRC.indexOf("await handleResueltoCommand(msg, chatId)");
    expect(iFallo).toBeGreaterThan(-1);
    expect(iResuelto).toBeGreaterThan(iFallo);
  });
  it("la allow-list de /resuelto es SOLO Javi (más estricta que la de /fallo)", () => {
    // FIX-86: derivada de TG_USERS (fuente unica), ya no un literal
    expect(SRC).toMatch(/RESUELTO_REPORTERS\s*=\s*\{\s*\[TG_USERS\.JAVI\]:\s*"Javi"\s*\}/);
  });
});

// ─── sentryIssueUrl — helper del permalink de Sentry ───
import { sentryIssueUrl } from "../api/_sentry.js";

describe("sentryIssueUrl", () => {
  it("construye el permalink de la org example-org a partir del short id", () => {
    expect(sentryIssueUrl("VYNIA-GESTION-PEDIDOS-7")).toBe(
      "https://example-org.sentry.io/issues/VYNIA-GESTION-PEDIDOS-7",
    );
  });
});

// ─── FIX-92: el /resuelto manual deja el marcador «aviso enviado» ───
describe("handleResueltoCommand — marcador «aviso enviado» (FIX-92)", () => {
  const msg = { text: "/resuelto VYNIA-GESTION-PEDIDOS-7 Ya va.", message_id: 9, from: { id: JAVI } };
  it("tras notify OK llama a marcar(shortId, '/resuelto') y luego a resolve; con marcador nuevo la confirmacion no cambia", async () => {
    const h = harness(); const n = notifyHarness(); const r = resolveHarness({ ok: true });
    const orden = [];
    const marcar = async (id, origen) => { orden.push(["marcar", id, origen]); return { ok: true, yaEstaba: false }; };
    const resolve = async (id) => { orden.push(["resolve", id]); return r.resolve(id); };
    await handleResueltoCommand(msg, 1, h.send, n.notify, resolve, marcar);
    expect(orden).toEqual([["marcar", "VYNIA-GESTION-PEDIDOS-7", "/resuelto"], ["resolve", "VYNIA-GESTION-PEDIDOS-7"]]);
    expect(h.sent[0].text).toBe("✅ Aviso enviado al grupo (VYNIA-GESTION-PEDIDOS-7). Issue cerrada en Sentry.");
  });
  it("si notify falla NO se marca (no hay aviso que marcar)", async () => {
    const h = harness(); const n = notifyHarness({ ok: false }); const r = resolveHarness();
    const marcar = vi.fn(async () => ({ ok: true }));
    await handleResueltoCommand(msg, 1, h.send, n.notify, r.resolve, marcar);
    expect(marcar).not.toHaveBeenCalled();
    expect(r.calls).toEqual([]);
  });
  it("ya habia marcador → la confirmacion avisa de que ya se habia avisado antes (el aviso sale igual: es de una persona)", async () => {
    const h = harness(); const n = notifyHarness(); const r = resolveHarness({ ok: true });
    await handleResueltoCommand(msg, 1, h.send, n.notify, r.resolve, async () => ({ ok: true, yaEstaba: true }));
    expect(n.calls).toHaveLength(1);
    expect(h.sent[0].text).toMatch(/Issue cerrada en Sentry\. ℹ️ Ojo: esta issue ya tenía un aviso enviado antes/);
  });
  it("el marcador no se puede dejar → la confirmacion lo dice con el motivo y avisa del riesgo de reenvio por el CI", async () => {
    const h = harness(); const n = notifyHarness(); const r = resolveHarness({ ok: true });
    await handleResueltoCommand(msg, 1, h.send, n.notify, r.resolve, async () => ({ ok: false, reason: "Sentry rechazó el comentario (HTTP 403)" }));
    expect(h.sent[0].text).toMatch(/⚠️ No pude dejar el marcador «aviso enviado» en la issue \(Sentry rechazó el comentario \(HTTP 403\)\): si el CI vuelve a leer/);
  });
  it("sin `marcar` inyectado y sin SENTRY_ISSUES_TOKEN, el real degrada sin lanzar y la confirmacion lo cuenta", async () => {
    const h = harness(); const n = notifyHarness(); const r = resolveHarness({ ok: true });
    await handleResueltoCommand(msg, 1, h.send, n.notify, r.resolve);
    expect(n.calls).toHaveLength(1);
    expect(h.sent[0].text).toMatch(/No pude dejar el marcador/);
  });
});

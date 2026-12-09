import { verifyCronOrUser } from "../_auth.js";
import { notifyTelegram, esc } from "../_notify.js";
import { logError } from "../_notion.js";
import { flushSentry } from "../_sentry.js";
import {
  madridToday, madridNowHHMM, addDays, queryPedidosFecha, produccionPorBuckets, queryHorarioHoy, waLink,
  queryClientesActividad, fmtEUR,
  queryPedidosHistorico, queryClientesAltas, ventasProductosRango,
  notaUtil,
} from "../_queries.js";
import { computeDormidos, fmtDormidosMsg, computeMetricasCEO, fmtMetricasMsg, detectaFranjaEntrega, splitMananaTarde, clasificaPedidosMananaTarde, CORTE_MANANA_TARDE_HHMM } from "../_briefs.js";
import { cajaSumUp } from "../_sumup.js";
import { TG_USERS } from "../_telegram.js";
import { informeDia } from "../_trazabilidad.js";

// ─── Briefs de Telegram (FEAT-57): un cron, dos modos via query param ───
//
// ?mode=morning — resumen matinal (cron "0 5 * * *" = 07:00 Madrid verano /
//   06:00 invierno): pedidos de hoy, produccion agregada y facturacion prevista.
//   Se envia SIEMPRE (heartbeat — el silencio es indistinguible de un cron roto).
//
// ?mode=closing — aviso de pedidos sin recoger A LA HORA DE CIERRE REAL del
//   negocio (BD Horario Negocio, incluye segundo tramo de horario partido).
//   El cron corre cada 30 min por la tarde ("*/30 15-20 * * *" UTC) y solo
//   dispara en el slot que contiene la hora de cierre de hoy: stateless, un
//   aviso por dia, se adapta solo si Elena cambia el horario en la app.
//   Si el dia esta cerrado o no hay pendientes, silencio.

const toMin = hhmm => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || "");
  return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null;
};


// El cierre "efectivo" del dia es el del ultimo tramo (cierre2 si existe).
// Dispara si el cierre cae en (now-30min, now] — un unico slot del cron lo contiene.
export function shouldFireClosing(horario, nowHHMM, windowMin = 30) {
  if (!horario || !horario.abierto) return false;
  const cierre = toMin(horario.cierre2) ?? toMin(horario.cierre);
  const now = toMin(nowHHMM);
  if (cierre == null || now == null) return false;
  return now - cierre >= 0 && now - cierre < windowMin;
}

async function morningBrief() {
  const hoy = madridToday();
  const [pedidos, horario] = await Promise.all([queryPedidosFecha(hoy), queryHorarioHoy()]);
  const activos = pedidos.filter(p => !p.noAcude);
  const total = activos.reduce((s, p) => s + (p.importe || 0), 0);

  // Dia cerrado segun BD Horario (ej. sabados/domingos): silencio — salvo que
  // haya pedidos con entrega hoy (inconsistencia que conviene avisar).
  if (horario && !horario.abierto) {
    if (activos.length === 0) {
      return { sent: false, reason: "dia cerrado sin pedidos" };
    }
    const lines = [
      `<b>⚠️ Hoy ${hoy} figura CERRADO pero hay ${activos.length} pedido(s) con entrega hoy</b>`,
      ...activos.slice(0, 15).map(p => `· ${p.numPedido ? `#${p.numPedido} ` : ""}${esc(p.cliente)}${p.hora ? ` — ${p.hora}` : ""}${p.telefono ? ` — ${p.telefono}` : ""}`),
      "",
      "Revisa si es error de fecha o hay que abrir/avisar a los clientes.",
    ];
    await notifyTelegram(lines.join("\n"));
    return { sent: true, warning: "cerrado con pedidos", pedidos: activos.length };
  }

  const lines = [`<b>Buenos días — resumen del ${hoy}</b>`];
  lines.push(`Pedidos: <b>${activos.length}</b> · Encargos previstos: <b>${fmtEUR(total)}</b>`);

  // Pulso de caja: cierre de la caja SumUp de AYER (a esta hora hoy aún no vendió).
  // Es lo registrado en SumUp (efectivo + tarjeta del mostrador) — NO se suma a la
  // facturación de encargos (sería doble conteo). Verificado con datos reales
  // 2026-07-05: Elena registra las ventas de mostrador en SumUp (mayoría CASH).
  // Degradación graceful: sin key o si SumUp falla, cajaSumUp devuelve null.
  const ayer = addDays(hoy, -1);
  const caja = await cajaSumUp(ayer);
  // FIX-87 (hallazgo 11): tres casos distinguibles. Antes `null` (sin API key,
  // SumUp caido) y `count 0` (dia cerrado) eran el mismo silencio; una key
  // caducada se veia igual que un domingo. La averia ya llega a Sentry
  // (FIX-85, sumup.error/skipped) — esto la hace visible donde Elena mira.
  if (caja === null) {
    lines.push(`⚠️ Caja SumUp ${ayer}: no disponible (sin API key o SumUp falló — ver Sentry)`);
  } else if (!caja.count) {
    lines.push(`📟 Caja SumUp ${ayer}: sin cobros`);
  } else {
    lines.push(`📟 Caja SumUp ${ayer}: <b>${fmtEUR(caja.total)}</b> · ${caja.count} cobro(s) <i>(efectivo + tarjeta del mostrador)</i>`);
  }

  if (activos.length > 0) {
    // FEAT-95 (Elena vía /fallo, VYNIA-GESTION-PEDIDOS-K): "A producir" repartido
    // en 🌅 Mañana / 🌇 Tarde con el MISMO criterio (hora + franja de nota) que
    // ya separaba Recogidas (FEAT-92) — reutiliza clasificaPedidosMananaTarde
    // para no duplicar la clasificación, y un único query de registros
    // (produccionPorBuckets) para no triplicar las llamadas a Notion.
    const { manana: pedManana, tarde: pedTarde, sinClasificar: pedSinClasificar } = clasificaPedidosMananaTarde(activos);
    const { manana: prodManana, tarde: prodTarde, sinClasificar: prodSinClasificar } = await produccionPorBuckets(activos, {
      manana: pedManana, tarde: pedTarde, sinClasificar: pedSinClasificar,
    });
    if (prodManana.length || prodTarde.length || prodSinClasificar.length) {
      lines.push("", `<b>A producir:</b> <i>(🌅 mañana / 🌇 tarde — corte ${CORTE_MANANA_TARDE_HHMM}, criterio provisional a validar)</i>`);
      if (prodManana.length) {
        lines.push("<b>🌅 Mañana</b>");
        for (const p of prodManana) lines.push(`· ${p.nombre}: <b>${p.uds}</b>`);
      }
      if (prodTarde.length) {
        lines.push("<b>🌇 Tarde</b>");
        for (const p of prodTarde) lines.push(`· ${p.nombre}: <b>${p.uds}</b>`);
      }
      if (prodSinClasificar.length) {
        lines.push("<b>Sin franja asignada</b> <i>(sin hora ni nota — revisar en la app)</i>");
        for (const p of prodSinClasificar) lines.push(`· ${p.nombre}: <b>${p.uds}</b>`);
      }
    }
    // Recogidas con hora + link wa.me prellenado: Elena avisa a cada cliente
    // con dos taps desde SU WhatsApp (FEAT-64 — sin API de pago, toque personal).
    // FEAT-77: los pedidos SIN hora pero con franja escrita en la nota ("por la
    // mañana"/"por la tarde"/"a mediodía") tambien entran, para que esa info no
    // quede enterrada en la seccion de notas.
    // FEAT-92: separadas en dos bloques 🌅 Mañana / 🌇 Tarde (splitMananaTarde,
    // corte CORTE_MANANA_TARDE_HHMM — criterio PROVISIONAL, ver comentario ahi).
    const lineaHora = p => {
      const link = waLink(p.telefono, `¡Buenos días! Tu pedido de Vynia estará listo hoy a las ${p.hora}. ¡Te esperamos!`);
      return `· ${p.hora} — ${esc(p.cliente)}${link ? ` — <a href="${link}">avisar 📲</a>` : ""}`;
    };
    const lineaFranja = ({ p, franja }) => {
      const cuando = franja === "mediodía" ? "a mediodía" : `por la ${franja}`;
      const link = waLink(p.telefono, `¡Buenos días! Tu pedido de Vynia estará listo hoy ${cuando}. ¡Te esperamos!`);
      return `· ${cuando} — ${esc(p.cliente)}${link ? ` — <a href="${link}">avisar 📲</a>` : ""}`;
    };
    const { manana: manHora, tarde: tarHora } = splitMananaTarde(activos.filter(p => p.hora));
    const conFranja = activos
      .filter(p => !p.hora)
      .map(p => ({ p, franja: detectaFranjaEntrega(notaUtil(p.notas)) }))
      .filter(x => x.franja);
    const manFranja = conFranja.filter(x => x.franja !== "tarde")
      .sort((a, b) => (a.franja === "mediodía" ? 1 : 0) - (b.franja === "mediodía" ? 1 : 0));
    const tarFranja = conFranja.filter(x => x.franja === "tarde");
    if (manHora.length || manFranja.length || tarHora.length || tarFranja.length) {
      lines.push("", `<b>Recogidas:</b> <i>(🌅 mañana / 🌇 tarde — corte ${CORTE_MANANA_TARDE_HHMM}, criterio provisional a validar)</i>`);
      if (manHora.length || manFranja.length) {
        lines.push("<b>🌅 Mañana</b>");
        for (const p of manHora.slice(0, 15)) lines.push(lineaHora(p));
        for (const x of manFranja.slice(0, 15)) lines.push(lineaFranja(x));
      }
      if (tarHora.length || tarFranja.length) {
        lines.push("<b>🌇 Tarde</b>");
        for (const p of tarHora.slice(0, 15)) lines.push(lineaHora(p));
        for (const x of tarFranja.slice(0, 15)) lines.push(lineaFranja(x));
      }
    }

    // Notas escritas en los pedidos de hoy (instrucciones especiales: "sin
    // nueces", "para las 10"...). Se referencia el pedido (nº + cliente) y se
    // omite el marcador automatico "Creado via bot Telegram" (notaUtil).
    const conNota = activos.map(p => ({ p, nota: notaUtil(p.notas) })).filter(x => x.nota);
    if (conNota.length) {
      lines.push("", "<b>📝 Notas de pedidos:</b>");
      for (const { p, nota } of conNota.slice(0, 20)) {
        lines.push(`· ${p.numPedido ? `#${p.numPedido} ` : ""}${esc(p.cliente)}: ${esc(nota)}`);
      }
    }
  } else {
    lines.push("Sin pedidos para hoy.");
  }

  // Anomalias: pedidos de hoy/mañana con importe 0 (probable pedido roto —
  // sin productos o relation perdida). Deteccion diurna del patron INC-006/007.
  const mañana = await queryPedidosFecha(addDays(hoy, 1));
  const rotos = [
    ...activos.filter(p => !p.importe).map(p => ({ ...p, dia: "hoy" })),
    ...mañana.filter(p => !p.noAcude && !p.importe).map(p => ({ ...p, dia: "mañana" })),
  ];
  if (rotos.length) {
    lines.push("", `<b>⚠️ Pedidos a 0€ (posible fallo — revisar en la app):</b>`);
    for (const p of rotos.slice(0, 10)) lines.push(`· ${p.numPedido ? `#${p.numPedido} ` : ""}${esc(p.cliente)} (${p.dia})`);
  }

  await notifyTelegram(lines.join("\n"));
  return { sent: true, pedidos: activos.length, total, rotos: rotos.length };
}

async function closingBrief() {
  const horario = await queryHorarioHoy();
  const now = madridNowHHMM();
  if (!shouldFireClosing(horario, now)) {
    return { sent: false, reason: "fuera de ventana de cierre", now, horario: horario ? { abierto: horario.abierto, cierre: horario.cierre2 || horario.cierre } : null };
  }
  const pendientes = (await queryPedidosFecha(madridToday())).filter(p => !p.completado);
  if (pendientes.length === 0) {
    // FIX-87 (hallazgo 10): heartbeat. La ventana [cierre, cierre+30) cae en
    // exactamente UN slot del */30, asi que en cada dia abierto sale un mensaje
    // y solo uno: la lista de pendientes o este "todo recogido". Antes ~21 de
    // 22 ejecuciones diarias devolvian sent:false y el cron roto era
    // indistinguible del cron sin nada que contar (leccion INC-005).
    await notifyTelegram(`<b>Cierre ${now}</b> ✅ Todo recogido, sin pendientes.`);
    return { sent: true, pendientes: 0, heartbeat: true };
  }
  const lines = [`<b>Cierre — ${pendientes.length} pedido(s) sin recoger hoy</b>`];
  for (const p of pendientes.slice(0, 20)) {
    const link = waLink(p.telefono, `Hola${p.cliente !== "¿?" ? ` ${p.cliente.split(" ")[0]}` : ""}, te recordamos que tu pedido de Vynia sigue pendiente de recoger. ¿Pasarás a por él?`);
    lines.push(`· ${p.numPedido ? `#${p.numPedido} ` : ""}${esc(p.cliente)} — ${p.estado}${link ? ` — <a href="${link}">avisar 📲</a>` : p.telefono ? ` — ${p.telefono}` : ""}`);
  }
  lines.push("", "Avísalos por WhatsApp o márcalos en la app si ya están resueltos.");
  await notifyTelegram(lines.join("\n"));
  return { sent: true, pendientes: pendientes.length };
}

// Radar de clientes dormidos (FEAT-67): quincenal (dias 1 y 15). Detecta
// recurrentes que llevan >2x su cadencia habitual sin pedir y manda la lista
// con wa.me de reactivacion prellenado. Heartbeat: se envia tambien si no hay
// nadie dormido (la ausencia del mensaje = cron roto, leccion INC-005).
async function dormidosBrief() {
  const actividad = await queryClientesActividad(365);
  const dormidos = computeDormidos(actividad, madridToday());
  await notifyTelegram(fmtDormidosMsg(dormidos));
  return { sent: true, clientesAnalizados: actividad.length, dormidos: dormidos.length };
}

// Informe CEO mensual (FEAT-69): dia 1, metricas del MES RECIEN CERRADO.
// Truco: anclamos computeMetricasCEO al ultimo dia del mes anterior, asi
// "actual" = mes completo cerrado y las comparativas (anterior, YoY) cuadran.
async function ceoBrief() {
  const ultimoDiaMesCerrado = addDays(`${madridToday().slice(0, 7)}-01`, -1);
  const mesCerrado = ultimoDiaMesCerrado.slice(0, 7);
  const [historico, altas, ventas] = await Promise.all([
    queryPedidosHistorico(400),
    queryClientesAltas(),
    ventasProductosRango(`${mesCerrado}-01`, ultimoDiaMesCerrado),
  ]);
  const metricas = computeMetricasCEO(historico, altas, ultimoDiaMesCerrado);
  await notifyTelegram(`🗓 <b>Cierre de mes</b>\n\n${fmtMetricasMsg(metricas, ventas.productos)}`);
  return { sent: true, mes: mesCerrado, facturacion: metricas.actual.facturacion };
}

// Usuario dado de alta en trazabilidad para pedir el informe de ayer (Javi).
// FIX-86: sale de TG_USERS. Hasta hoy era 900000033, un id que NO esta dado de
// alta en Trazabilidad → `telegram_desconocido` → el catch de abajo se lo
// tragaba y la linea de huecos nunca salio (indistinguible de "no habia huecos").
const RECORDATORIO_TG_USER = TG_USERS.JAVI;

// Huecos del informe de ayer, según el esquema real de la Edge Function
// informe-dia (confirmado 2026-07-11): los huecos viven en
// `informe.resumen_huecos` — `captura` (temperaturas_pendientes,
// recepciones_borrador, cierre_confirmado) + produccion_sin_registrar + `motor`
// (ramas de trazabilidad incompletas). Devuelve un resumen corto legible o null.
export function detectaHuecosInforme(informe) {
  const rh = informe?.resumen_huecos;
  if (!rh || typeof rh !== "object") return null;
  const partes = [];
  const cap = rh.captura || {};
  const temps = Number(cap.temperaturas_pendientes) || 0;
  if (temps > 0) partes.push(`${temps} temperatura(s) pendiente(s)`);
  const borradores = Number(cap.recepciones_borrador) || 0;
  if (borradores > 0) partes.push(`${borradores} recepción(es) sin confirmar`);
  if (cap.cierre_confirmado === false) partes.push("el cierre sin confirmar");
  const sinRegistrar = Number(rh.produccion_sin_registrar) || 0;
  if (sinRegistrar > 0) partes.push(`${sinRegistrar} línea(s) de producción sin registrar`);
  const motor = Array.isArray(rh.motor) ? rh.motor.length : 0;
  if (motor > 0) partes.push(`${motor} rama(s) de trazabilidad incompleta(s)`);
  if (!partes.length) return null;
  return partes.length === 1 ? partes[0] : `${partes.slice(0, -1).join(", ")} y ${partes[partes.length - 1]}`;
}

// Recordatorio matinal (T70): nudge a Elena para que fotografíe cada albarán
// que llegue y la hoja de cierre al terminar la jornada. Si el informe de AYER
// tiene huecos (temperaturas o cierre sin confirmar), añade una línea con ello.
async function recordatorioBrief() {
  const lines = [
    "Buenos días 🌅 Recuerda: foto de cada albarán que llegue (/albaran) y al terminar, la hoja de fin de jornada (/cierre).",
  ];
  const ayer = addDays(madridToday(), -1);
  let huecos = null;
  let informeFallo = null; // FIX-86: "no pude consultarlo" ≠ "no hay huecos"
  try {
    const inf = await informeDia({ telegram_user_id: RECORDATORIO_TG_USER, fecha: ayer });
    if (inf && inf.ok) huecos = detectaHuecosInforme(inf.informe);
    else informeFallo = inf ? (inf.error || `HTTP ${inf.status}`) : "sin TRAZABILIDAD_API_KEY";
  } catch (err) { informeFallo = err?.message || String(err); } // el informe es opcional: no bloquear el recordatorio
  if (huecos) {
    lines.push("", `⚠️ El informe de ayer (${ayer}) tiene ${huecos}. Complétalo en la web o revísalo con /informe ${ayer}.`);
  } else if (informeFallo) {
    // Visible para el humano Y para Sentry: antes este caso era el mismo
    // silencio que "ayer no habia huecos", y asi estuvo desde el 11-jul.
    logError("recordatorio.informe_failed", new Error(informeFallo), { ayer, telegram_user_id: RECORDATORIO_TG_USER });
    lines.push("", `⚠️ No pude consultar el informe de ayer (${ayer}): ${esc(informeFallo.slice(0, 120))}. Revísalo con /informe ${ayer}.`);
  }
  await notifyTelegram(lines.join("\n"));
  return { sent: true, ayer, huecos: huecos || null, informeFallo };
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Auth dual: CRON_SECRET (cron Vercel) O JWT Supabase del allow-list (manual)
  const auth = await verifyCronOrUser(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

  const mode = req.query.mode;
  try {
    let result;
    if (mode === "morning") result = await morningBrief();
    else if (mode === "closing") result = await closingBrief();
    else if (mode === "dormidos") result = await dormidosBrief();
    else if (mode === "ceo") result = await ceoBrief();
    else if (mode === "recordatorio") result = await recordatorioBrief();
    else return res.status(400).json({ error: "mode debe ser morning, closing, dormidos, ceo o recordatorio" });

    console.log(JSON.stringify({ event: "telegram_brief.done", mode, ...result }));
    return res.status(200).json({ success: true, mode, ...result });
  } catch (error) {
    logError("telegram_brief.error", error, { mode });
    await notifyTelegram(`<b>Vynia — brief ${mode} FALLO</b>\n❌ ${(error?.message || "").slice(0, 200)}`).catch(() => {});
    await flushSentry();
    return res.status(500).json({ error: error?.message || String(error) });
  }
}

// ─── Lógica de negocio pura + formato de mensajes de briefs/bot (Fase 4, resto) ───
//
// Extraído de _queries.js aplicando su regla de corte: "si no llama a
// databases.query, no vive aquí". Funciones PURAS (computeDormidos,
// computeMetricasCEO) y de FORMATO HTML de Telegram (fmt*Msg) — testeables sin
// mocks de Notion. Las queries que las alimentan (queryClientesActividad,
// queryPedidosHistorico, queryHorarioSemana...) siguen en _queries.js.
// Prefijo `_` → no cuenta como función serverless.

import { esc } from "./_notify.js";
import { waLink, notaUtil } from "./_queries.js";
import { addDays } from "./_dates.js";

// Funcion PURA (FEAT-77): detecta la franja de entrega escrita en la nota de un
// pedido ("por la mañana", "por la tarde", "a mediodía"...). Elena la apunta a
// mano cuando el pedido no tiene hora exacta; el brief matinal la sube a la
// seccion de Recogidas en vez de dejarla enterrada en la lista de notas.
// Conservadora a proposito: exige el articulo ("la mañana"/"la tarde") para no
// confundir "lo recoge mañana" (= el dia siguiente) con la franja horaria.
// Devuelve "mañana" | "mediodía" | "tarde" | null.
export function detectaFranjaEntrega(nota) {
  if (!nota) return null;
  const t = String(nota).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (/\bmediodia\b/.test(t)) return "mediodía";
  if (/\b(?:por|a|de|durante|en)\s+la\s+manana\b/.test(t) || /\ba\s+primera\s+hora\b/.test(t)) return "mañana";
  if (/\b(?:por|a|de|durante|en)\s+la\s+tarde\b/.test(t) || /\ba\s+ultima\s+hora\b/.test(t)) return "tarde";
  return null;
}

// Hora de corte mañana/tarde para separar el resumen de pedidos del día
// (FEAT-92 — petición de Elena vía /fallo el 12-ago-2026, issue Sentry
// VYNIA-GESTION-PEDIDOS-A: "separar en el resumen de los pedidos del día los
// que son por la mañana y los que son por la tarde"). Elena/Javi NO
// confirmaron ningún criterio: 14:00 es una PROPUESTA razonable (mediodía
// típico del horario del obrador), NO una decisión cerrada — a validar con
// el negocio. Constante única y fácil de cambiar, reutilizada por el bot
// (fmtPedidosList) y por el brief matinal (sección Recogidas).
export const CORTE_MANANA_TARDE_HHMM = "14:00";

// Reparte una lista de pedidos (cada uno con campo `hora` "HH:MM" o null) en
// mañana/tarde según CORTE_MANANA_TARDE_HHMM. Los que no tienen hora exacta
// se devuelven aparte en `sinHora` — el caller decide si mostrarlos tal cual
// o intentar inferir la franja desde la nota (detectaFranjaEntrega).
export function splitMananaTarde(pedidos, cutoffHHMM = CORTE_MANANA_TARDE_HHMM) {
  const manana = [], tarde = [], sinHora = [];
  for (const p of pedidos || []) {
    if (!p.hora) { sinHora.push(p); continue; }
    (p.hora < cutoffHHMM ? manana : tarde).push(p);
  }
  manana.sort((a, b) => a.hora.localeCompare(b.hora));
  tarde.sort((a, b) => a.hora.localeCompare(b.hora));
  return { manana, tarde, sinHora };
}

// Clasifica una lista de pedidos en mañana/tarde combinando hora exacta
// (splitMananaTarde) con la franja detectada en la nota cuando no hay hora
// (detectaFranjaEntrega) — MISMO criterio que usa el bloque "Recogidas" del
// brief matinal (FEAT-92). Los que no tienen ni hora ni franja detectable
// quedan en `sinClasificar` (nunca se asignan a ciegas — visible > silencioso).
//
// FEAT-95 (Elena vía /fallo, VYNIA-GESTION-PEDIDOS-K, 2-sep-2026): reutilizado
// para repartir también la PRODUCCIÓN agregada (cantidades por producto) en
// mañana/tarde, no solo el recuento/lista de pedidos.
export function clasificaPedidosMananaTarde(pedidos, cutoffHHMM = CORTE_MANANA_TARDE_HHMM) {
  const { manana: manHora, tarde: tarHora, sinHora } = splitMananaTarde(pedidos, cutoffHHMM);
  const conFranja = sinHora
    .map(p => ({ p, franja: detectaFranjaEntrega(notaUtil(p.notas)) }))
    .filter(x => x.franja);
  const manana = [...manHora, ...conFranja.filter(x => x.franja !== "tarde").map(x => x.p)];
  const tarde = [...tarHora, ...conFranja.filter(x => x.franja === "tarde").map(x => x.p)];
  const sinClasificar = sinHora.filter(p => !detectaFranjaEntrega(notaUtil(p.notas)));
  return { manana, tarde, sinClasificar };
}

// Funcion PURA: detecta clientes recurrentes que llevan demasiado sin pedir.
// Cadencia = MEDIANA de dias entre pedidos consecutivos (robusta a outliers).
// Dormido si diasSinPedir > max(2*cadencia, 21) — el suelo de 21 dias evita
// falsas alarmas con clientes semanales que simplemente se saltan una semana.
// Filtros anti-ruido: ≥3 pedidos, cadencia ≤60d (solo recurrentes de verdad),
// ≤180d sin pedir (mas alla se considera perdido, no se repite en cada radar).
export function computeDormidos(clientes, hoyISO, opts = {}) {
  const minPedidos = opts.minPedidos ?? 3;
  const maxCadenciaDias = opts.maxCadenciaDias ?? 60;
  const maxDiasSinPedir = opts.maxDiasSinPedir ?? 180;
  const hoyMs = Date.parse(`${hoyISO}T12:00:00Z`);
  const DAY = 86400000;
  const out = [];
  for (const c of clientes || []) {
    const fechas = [...new Set(c.fechas || [])].sort();
    if (fechas.length < minPedidos) continue;
    const gaps = [];
    for (let i = 1; i < fechas.length; i++) {
      gaps.push((Date.parse(fechas[i]) - Date.parse(fechas[i - 1])) / DAY);
    }
    gaps.sort((a, b) => a - b);
    const mid = Math.floor(gaps.length / 2);
    const cadencia = gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
    if (cadencia <= 0 || cadencia > maxCadenciaDias) continue;
    const diasSinPedir = Math.floor((hoyMs - Date.parse(`${fechas[fechas.length - 1]}T12:00:00Z`)) / DAY);
    const umbral = Math.max(2 * cadencia, 21);
    if (diasSinPedir > umbral && diasSinPedir <= maxDiasSinPedir) {
      out.push({
        id: c.id, nombre: c.nombre, telefono: c.telefono,
        pedidos: fechas.length,
        importeTotal: Math.round((c.importeTotal || 0) * 100) / 100,
        cadenciaDias: Math.round(cadencia),
        diasSinPedir,
        ultimoPedido: fechas[fechas.length - 1],
      });
    }
  }
  return out.sort((a, b) => b.importeTotal - a.importeTotal).slice(0, 12);
}

// Mensaje HTML del radar de dormidos (compartido por webhook y cron brief).
// Cada cliente con link wa.me de reactivacion prellenado — Elena pulsa y envia.
export function fmtDormidosMsg(dormidos) {
  if (!dormidos || dormidos.length === 0) {
    return "😴 <b>Radar de clientes dormidos</b>\n✅ Nadie dormido: todos tus recurrentes siguen viniendo. 🎉";
  }
  const lines = [`😴 <b>Radar de clientes dormidos</b> (${dormidos.length})`];
  for (const c of dormidos) {
    const nombrePila = (c.nombre || "").split(" ")[0];
    const link = waLink(c.telefono, `¡Hola ${nombrePila}! Te echamos de menos por Vynia 🥐 Esta semana tenemos recién hecho lo que te gusta. ¿Te guardamos algo?`);
    lines.push(`· <b>${esc(c.nombre)}</b> — sin pedir ${c.diasSinPedir} días (venía cada ~${c.cadenciaDias}) · ${c.pedidos} pedidos, ${c.importeTotal.toFixed(2)}€${link ? ` — <a href="${link}">escribirle 📲</a>` : ""}`);
  }
  lines.push("", "Un mensaje a tiempo recupera un cliente — el enlace lleva el texto ya escrito.");
  return lines.join("\n");
}

// ─── Metricas CEO (FEAT-69) ───

// Funcion PURA: metricas de negocio del mes en curso con comparativas.
// Todos los agregados en codigo — el modelo solo redacta, nunca calcula.
export function computeMetricasCEO(pedidos, altas, hoyISO) {
  const mes = hoyISO.slice(0, 7);                    // YYYY-MM actual
  const diaDelMes = parseInt(hoyISO.slice(8, 10), 10);
  const mesAnterior = addDays(`${mes}-01`, -1).slice(0, 7);
  const mesYoY = `${parseInt(mes.slice(0, 4), 10) - 1}${mes.slice(4)}`;

  const resumenMes = (m, hastaDia = 31) => {
    const del = pedidos.filter(p => p.fecha.slice(0, 7) === m && parseInt(p.fecha.slice(8, 10), 10) <= hastaDia);
    const validos = del.filter(p => p.estado !== "No acude");
    const fact = validos.reduce((s, p) => s + p.importe, 0);
    const noAcude = del.filter(p => p.estado === "No acude").length;
    const incidencias = del.filter(p => p.estado === "Incidencia").length;
    return {
      pedidos: del.length,
      facturacion: Math.round(fact * 100) / 100,
      ticketMedio: validos.length ? Math.round((fact / validos.length) * 100) / 100 : 0,
      clientesUnicos: new Set(del.map(p => p.clienteId).filter(Boolean)).size,
      noAcudePct: del.length ? Math.round((noAcude / del.length) * 1000) / 10 : 0,
      incidenciasPct: del.length ? Math.round((incidencias / del.length) * 1000) / 10 : 0,
    };
  };

  const nuevosEnMes = m => altas.filter(a => a.alta.slice(0, 7) === m).length;

  // Recurrencia: % de clientes activos en los ultimos 90d con ≥2 pedidos en ese periodo
  const desde90 = addDays(hoyISO, -90);
  const porCliente90 = new Map();
  for (const p of pedidos) {
    if (p.fecha >= desde90 && p.clienteId) {
      porCliente90.set(p.clienteId, (porCliente90.get(p.clienteId) || 0) + 1);
    }
  }
  const activos90 = porCliente90.size;
  const repiten90 = [...porCliente90.values()].filter(n => n >= 2).length;

  return {
    mes,
    diaDelMes,
    actual: resumenMes(mes),
    anteriorMismaAltura: resumenMes(mesAnterior, diaDelMes),
    anteriorCompleto: resumenMes(mesAnterior),
    mismoMesAñoPasado: resumenMes(mesYoY),
    nuevosClientes: nuevosEnMes(mes),
    nuevosClientesMesAnterior: nuevosEnMes(mesAnterior),
    recurrencia90d: activos90 ? Math.round((repiten90 / activos90) * 1000) / 10 : 0,
    clientesActivos90d: activos90,
  };
}

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const nombreMes = m => `${MESES[parseInt(m.slice(5, 7), 10) - 1]} ${m.slice(0, 4)}`;
const pct = (ahora, antes) => {
  if (!antes) return null;
  const d = Math.round(((ahora - antes) / antes) * 1000) / 10;
  return `${d >= 0 ? "+" : ""}${d}%`;
};

export function fmtMetricasMsg(k, topProductos = []) {
  const eur = n => `${n.toFixed(2)}€`;
  const vsAltura = pct(k.actual.facturacion, k.anteriorMismaAltura.facturacion);
  const vsYoY = pct(k.actual.facturacion, k.mismoMesAñoPasado.facturacion);
  const lines = [
    `📊 <b>Métricas — ${nombreMes(k.mes)}</b> (a día ${k.diaDelMes})`,
    ``,
    `<b>Facturación:</b> ${eur(k.actual.facturacion)}${vsAltura ? ` (${vsAltura} vs mes anterior a misma altura)` : ""}`,
    k.mismoMesAñoPasado.pedidos > 0 ? `· Mismo mes del año pasado (completo): ${eur(k.mismoMesAñoPasado.facturacion)}${vsYoY ? ` (${vsYoY})` : ""}` : null,
    `· Mes anterior completo: ${eur(k.anteriorCompleto.facturacion)} (${k.anteriorCompleto.pedidos} pedidos)`,
    ``,
    `<b>Pedidos:</b> ${k.actual.pedidos} · Ticket medio: ${eur(k.actual.ticketMedio)}${pct(k.actual.ticketMedio, k.anteriorCompleto.ticketMedio) ? ` (${pct(k.actual.ticketMedio, k.anteriorCompleto.ticketMedio)} vs mes anterior)` : ""}`,
    `<b>Clientes:</b> ${k.actual.clientesUnicos} activos este mes · <b>${k.nuevosClientes} nuevos</b> (mes anterior: ${k.nuevosClientesMesAnterior})`,
    `<b>Recurrencia 90d:</b> ${k.recurrencia90d}% de ${k.clientesActivos90d} clientes repiten`,
    `<b>No acude:</b> ${k.actual.noAcudePct}% · Incidencias: ${k.actual.incidenciasPct}%`,
  ].filter(Boolean);
  if (topProductos.length) {
    lines.push("", "<b>Top productos del mes:</b>");
    for (const p of topProductos.slice(0, 5)) lines.push(`· ${esc(p.nombre)}: ${p.unidades} uds (${p.importe.toFixed(2)}€)`);
  }
  lines.push("", "<i>Métricas de encargos (Notion). La caja del mostrador (efectivo+tarjeta) se consulta aparte con /caja o /facturacion.</i>");
  return lines.join("\n");
}

export const DIAS_SEMANA = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];

// Mensaje HTML del horario semanal, marcando el dia actual
export function fmtHorarioSemanaMsg(semana, hoyBdIndex) {
  const lines = ["🕐 <b>Horario de la semana</b>"];
  for (let d = 0; d < 7; d++) {
    const h = semana[d];
    const nombre = hoyBdIndex === d ? `<b>${DIAS_SEMANA[d]} (hoy)</b>` : DIAS_SEMANA[d];
    if (!h || !h.abierto) {
      lines.push(`· ${nombre}: cerrado`);
      continue;
    }
    const tramo1 = h.apertura && h.cierre ? `${h.apertura}–${h.cierre}` : "abierto";
    const tramo2 = h.apertura2 && h.cierre2 ? ` y ${h.apertura2}–${h.cierre2}` : "";
    lines.push(`· ${nombre}: ${tramo1}${tramo2}`);
  }
  return lines.join("\n");
}

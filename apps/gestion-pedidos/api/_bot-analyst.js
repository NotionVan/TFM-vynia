// ─── Agente analista del bot (FEAT-59) — extraído del monolito (Fase 4) ───
//
// Consultas libres con tool-use loop: Claude decide que herramientas de
// solo-lectura ejecutar (cliente, rango, ventas por producto, detalle) y
// redacta la respuesta con los agregados YA calculados en codigo (nunca suma
// el modelo). Vivía dentro de telegram-webhook.js (968 L, 8 responsabilidades);
// ahora es un módulo cohesivo testeable. Prefijo `_` → no serverless.

import {
  madridToday, searchClientesByName, queryPedidosCliente, queryPedidosRango,
  ventasProductosRango, findPedidoByNum, queryRegistrosDePedido,
} from "./_queries.js";
import { diasEntre } from "./_dates.js";
import { fetchWithOverloadRetry, OVERLOAD_STATUSES, normalizeTel } from "./_notion.js";

export const ANALYST_TOOLS = [
  {
    name: "buscar_cliente",
    description: "Busca clientes por nombre o por telefono (contains, case-insensitive; el telefono vale con espacios o prefijo +34). Devuelve id, nombre y telefono de hasta 10 coincidencias. Si varias fichas comparten telefono, la respuesta trae un `aviso`: dilo al usuario y no elijas una por tu cuenta.",
    input_schema: { type: "object", properties: { q: { type: "string", description: "Nombre o telefono a buscar" } }, required: ["q"] },
  },
  {
    name: "pedidos_de_cliente",
    description: "Todos los pedidos de un cliente (por id de buscar_cliente): total, importe acumulado, desglose por año (porAño: pedidos+importe, ya calculado — usalo tal cual), rango real de fechas (primerPedido/ultimoPedido) y los 10 mas recientes.",
    input_schema: { type: "object", properties: { clienteId: { type: "string" } }, required: ["clienteId"] },
  },
  {
    name: "resumen_pedidos_rango",
    description: "Resumen de pedidos con fecha de entrega en un rango [desde, hasta] (ambos inclusive, YYYY-MM-DD): total, importe total (excluye No acude) y conteo por estado. IMPORTANTE: los importes son de ENCARGOS de Notion, NO la caja del mostrador (SumUp).",
    input_schema: { type: "object", properties: { desde: { type: "string" }, hasta: { type: "string" } }, required: ["desde", "hasta"] },
  },
  {
    name: "ventas_productos_rango",
    description: "Unidades e importe vendidos POR PRODUCTO en un rango de fechas de entrega [desde, hasta] (YYYY-MM-DD). Devuelve lista ordenada por unidades + totales. Incluye pedidos de todos los estados. IMPORTANTE: importes de ENCARGOS de Notion, NO la caja del mostrador (SumUp).",
    input_schema: { type: "object", properties: { desde: { type: "string" }, hasta: { type: "string" } }, required: ["desde", "hasta"] },
  },
  {
    name: "detalle_pedido",
    description: "Detalle de un pedido por su numero: cliente, estado, pagado y lista de productos con unidades.",
    input_schema: { type: "object", properties: { numPedido: { type: "number" } }, required: ["numPedido"] },
  },
];

export async function runAnalystTool(name, input) {
  if (name === "buscar_cliente") {
    const clientes = await searchClientesByName(String(input.q || "").slice(0, 80));
    // Varias fichas con el mismo telefono: el modelo debe decirlo, no elegir una.
    const porTel = new Map();
    for (const c of clientes) {
      const t = normalizeTel(c?.telefono);
      if (t) porTel.set(t, [...(porTel.get(t) || []), c.nombre]);
    }
    const repetidos = [...porTel.values()].filter(n => n.length > 1);
    if (!repetidos.length) return clientes;
    return {
      clientes,
      aviso: "Varias fichas comparten telefono: " + repetidos.map(n => n.join(" / ")).join("; ") + ". Dile al usuario que hay fichas duplicadas y pregunta de cual habla.",
    };
  }
  if (name === "pedidos_de_cliente") return queryPedidosCliente(String(input.clienteId));
  // Cap de rango para las tools que escanean Registros/Pedidos — evita que
  // "¿qué se vendió en 2025?" pagine un año dentro del loop del analista (5 iter)
  // y del webhook (60s) → timeout + reintento que repite el scan.
  if (name === "resumen_pedidos_rango" || name === "ventas_productos_rango") {
    const dias = diasEntre(String(input.desde), String(input.hasta));
    if (!Number.isFinite(dias) || dias < 0 || dias > 120) {
      return { error: "Rango demasiado amplio o inválido (máx ~120 días). Pídelo por meses o trimestres." };
    }
  }
  if (name === "resumen_pedidos_rango") return queryPedidosRango(String(input.desde), String(input.hasta));
  if (name === "ventas_productos_rango") {
    const out = await ventasProductosRango(String(input.desde), String(input.hasta));
    // Cap defensivo del payload que vuelve al modelo
    return { ...out, productos: out.productos.slice(0, 40) };
  }
  if (name === "detalle_pedido") {
    const pedido = await findPedidoByNum(parseInt(input.numPedido, 10));
    if (!pedido) return { error: "Pedido no encontrado" };
    const productos = await queryRegistrosDePedido(pedido.id);
    return { ...pedido, id: undefined, productos };
  }
  return { error: `Herramienta desconocida: ${name}` };
}

export async function runAnalystAgent(question) {
  const hoy = madridToday();
  const system = `Eres el analista de datos del obrador Vynia (pedidos de pasteleria sin gluten).
Hoy es ${hoy} (Europe/Madrid). Resuelve tu mismo las fechas relativas ("el mes pasado", "esta semana", "junio") a rangos YYYY-MM-DD antes de llamar a las herramientas.
Usa las herramientas para obtener datos reales — NUNCA inventes cifras ni las recalcules a mano: los totales ya vienen calculados.
Los importes de las herramientas son de ENCARGOS (Notion). La caja del mostrador (SumUp) NO esta aqui — si preguntan por la caja/TPV, indica que se consulta con /caja.
Responde en español, conciso y con formato HTML simple de Telegram (<b>negrita</b>, lineas con ·). Maximo ~15 lineas. Si la pregunta es ambigua, responde con tu mejor interpretacion indicandola.`;

  const messages = [{ role: "user", content: question }];
  for (let iter = 0; iter < 5; iter++) {
    // VYNIA-GESTION-PEDIDOS-G: mismo patrón que classifyIntent — reintento
    // corto ante sobrecarga/indisponibilidad transitoria antes de lanzar.
    const resp = await fetchWithOverloadRetry(() => fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": process.env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "claude-haiku-4-5-20251001",
        max_tokens: 1000,
        system,
        tools: ANALYST_TOOLS,
        messages,
      }),
    }));
    if (!resp.ok) {
      throw new Error(OVERLOAD_STATUSES.has(resp.status)
        ? "El servicio de IA está saturado ahora mismo. Prueba de nuevo en un minuto."
        : `Claude analista fallo: ${resp.status}`);
    }
    const data = await resp.json();

    if (data.stop_reason !== "tool_use") {
      return (data.content || []).filter(b => b.type === "text").map(b => b.text).join("\n").trim()
        || "No he podido responder a eso.";
    }

    messages.push({ role: "assistant", content: data.content });
    const toolResults = [];
    for (const block of data.content) {
      if (block.type !== "tool_use") continue;
      let result;
      try {
        result = await runAnalystTool(block.name, block.input || {});
      } catch (err) {
        result = { error: (err?.message || String(err)).slice(0, 200) };
      }
      console.log(JSON.stringify({ event: "tg.analyst_tool", tool: block.name, input: block.input }));
      toolResults.push({
        type: "tool_result",
        tool_use_id: block.id,
        content: JSON.stringify(result).slice(0, 12000),
      });
    }
    messages.push({ role: "user", content: toolResults });
  }
  return "La consulta es demasiado compleja para resolverla ahora mismo — prueba a acotarla (fechas concretas, un cliente...).";
}

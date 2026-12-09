import { notion, DB_PEDIDOS, DB_REGISTROS, PROP_NUM_PEDIDO, delay, logError } from "../_notion.js";
import { flushSentry } from "../_sentry.js";
import { verifyCronOrUser } from "../_auth.js";
import { notifyTelegram, esc } from "../_notify.js";

// ─── INC-007: barrido nocturno que reconcilia registros huérfanos ───
//
// El verify-and-repair de FIX-50 (handlePostBatch) verifica la relation
// `Pedidos` ~300-600ms tras crear el registro. Pero Notion puede REVERTIR la
// materialización de la relación inversa segundos después, fuera de esa
// ventana (consistencia eventual). Resultado: el pedido sigue apuntando al
// registro (lado `Registros`) pero el registro pierde su lado `Pedidos` →
// figura como huérfano y los rollups del pedido dan 0 (#2379, 2026-06-20).
//
// Este cron actúa horas después, cuando Notion ya consolidó. Para cada
// huérfano (Pedidos vacío) busca si ALGÚN pedido lo apunta vía `Registros`;
// si lo encuentra, reescribe la relación inversa. Huérfanos que nadie apunta
// (INC-006 puro, totalmente desconectados) NO se tocan — requieren decisión
// humana — solo se reportan.

// Solo barremos huérfanos recientes — los antiguos ya están triados a mano y
// volver a tocarlos cada noche es ruido. Ventana generosa para cubrir fines de
// semana sin ejecución.
const LOOKBACK_HOURS = 72;

function productNameOf(reg) {
  return (
    reg.properties?.["AUX Producto Texto"]?.formula?.string ||
    (reg.properties?.["Nombre"]?.title || []).map((t) => t.plain_text).join("") ||
    "?"
  ).trim();
}

// Todos los registros con Pedidos vacío creados dentro de la ventana.
async function findRecentOrphans(sinceMs) {
  const orphans = [];
  let cursor;
  do {
    const resp = await notion.databases.query({
      database_id: DB_REGISTROS,
      filter: { property: "Pedidos", relation: { is_empty: true } },
      sorts: [{ timestamp: "created_time", direction: "descending" }],
      start_cursor: cursor,
      page_size: 100,
    });
    let reachedOld = false;
    for (const r of resp.results) {
      if (Date.parse(r.created_time) < sinceMs) {
        reachedOld = true;
        break;
      }
      orphans.push(r);
    }
    cursor = !reachedOld && resp.has_more ? resp.next_cursor : undefined;
  } while (cursor);
  return orphans;
}

// ¿Qué pedidos apuntan a este registro vía `Registros`? Si es EXACTAMENTE
// uno, es el dueño y la reparación es segura (reconstruimos el lado inverso
// que Notion revirtió). Si son dos o más (el escenario de duplicados de
// INC-006/#2550) NO se repara: elegir uno al azar y cantar "✅ Reparado" es
// peor que fallar a gritos (FIX-87, hallazgo 8). page_size 5 basta para
// detectar la ambigüedad; no hace falta paginar.
async function findOwningPedidos(registroId) {
  const resp = await notion.databases.query({
    database_id: DB_PEDIDOS,
    filter: { property: "Registros", relation: { contains: registroId } },
    page_size: 5,
  });
  return resp.results || [];
}

export default async function handler(req, res) {
  const started = Date.now();

  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Auth dual: Bearer CRON_SECRET (cron Vercel) O JWT Supabase del allow-list
  const auth = await verifyCronOrUser(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
  const { triggerType, triggeredBy } = auth;

  const sinceMs = started - LOOKBACK_HOURS * 60 * 60 * 1000;
  console.log(JSON.stringify({
    event: "reconcile.start",
    trigger_type: triggerType,
    triggered_by: triggeredBy,
    lookback_hours: LOOKBACK_HOURS,
  }));

  try {
    const orphans = await findRecentOrphans(sinceMs);

    const repaired = [];
    const disconnected = [];
    const repairFailed = [];
    const ambiguous = [];

    for (const reg of orphans) {
      const nombre = productNameOf(reg);
      const owners = await findOwningPedidos(reg.id);

      if (owners.length === 0) {
        // Nadie lo apunta — desconectado total (INC-006), no automatizable.
        disconnected.push({ id: reg.id, producto: nombre });
        continue;
      }
      if (owners.length > 1) {
        // Dos o más pedidos lo reclaman — decidir a mano, nunca a ciegas.
        ambiguous.push({
          id: reg.id,
          producto: nombre,
          numPedidos: owners.map(o => o.properties?.[PROP_NUM_PEDIDO]?.unique_id?.number ?? null),
        });
        continue;
      }
      const owner = owners[0];

      const numPedido = owner.properties?.[PROP_NUM_PEDIDO]?.unique_id?.number ?? null;
      try {
        await notion.pages.update({
          page_id: reg.id,
          properties: { Pedidos: { relation: [{ id: owner.id }] } },
        });
        // Verificar que persistió esta vez.
        await delay(400);
        const check = await notion.pages.retrieve({ page_id: reg.id });
        const ok = (check.properties?.Pedidos?.relation || []).length > 0;
        if (ok) {
          repaired.push({ id: reg.id, producto: nombre, numPedido });
        } else {
          repairFailed.push({ id: reg.id, producto: nombre, numPedido });
        }
      } catch (err) {
        repairFailed.push({
          id: reg.id,
          producto: nombre,
          numPedido,
          error: err?.message || String(err),
        });
      }
    }

    const durationMs = Date.now() - started;
    const result = {
      success: true,
      scanned: orphans.length,
      repaired: repaired.length,
      disconnected: disconnected.length,
      repairFailed: repairFailed.length,
      ambiguous: ambiguous.length,
      details: { repaired, disconnected, repairFailed, ambiguous },
      duration_ms: durationMs,
    };
    console.log(JSON.stringify({ event: "reconcile.done", ...result, details: undefined }));
    if (repaired.length) console.log(JSON.stringify({ event: "reconcile.repaired", items: repaired }));
    if (disconnected.length) console.log(JSON.stringify({ event: "reconcile.disconnected", items: disconnected }));
    if (repairFailed.length) console.log(JSON.stringify({ event: "reconcile.repair_failed", items: repairFailed }));
    if (ambiguous.length) console.log(JSON.stringify({ event: "reconcile.ambiguous", items: ambiguous }));

    // Alerta Telegram. Heartbeat diario incluso en noches limpias — el
    // silencio es indistinguible de un cron roto (leccion de INC-005: el
    // backup fallo noches enteras sin que nadie lo supiera).
    const lines = ["<b>Vynia — reconciliacion nocturna</b>"];
    if (repaired.length || disconnected.length || repairFailed.length || ambiguous.length) {
      if (repaired.length) {
        lines.push(`✅ Reparados: ${repaired.length}`);
        for (const r of repaired.slice(0, 10)) lines.push(`  · ${esc(r.producto)}${r.numPedido ? ` → pedido #${r.numPedido}` : ""}`);
      }
      if (repairFailed.length) {
        lines.push(`❌ Reparacion fallida: ${repairFailed.length}`);
        for (const r of repairFailed.slice(0, 10)) lines.push(`  · ${esc(r.producto)}${r.numPedido ? ` (pedido #${r.numPedido})` : ""}`);
      }
      if (disconnected.length) {
        lines.push(`⚠️ Desconectados (revisar a mano en Notion): ${disconnected.length}`);
        for (const r of disconnected.slice(0, 10)) lines.push(`  · ${esc(r.producto)}`);
      }
      if (ambiguous.length) {
        lines.push(`⚠️ Ambiguos (2+ pedidos apuntan al mismo registro — decidir a mano): ${ambiguous.length}`);
        for (const r of ambiguous.slice(0, 10)) lines.push(`  · ${esc(r.producto)} → pedidos ${r.numPedidos.map(n => n ? `#${n}` : "?").join(", ")}`);
      }
    } else {
      lines.push("✅ Todo limpio: 0 huérfanos en las últimas 72h");
    }
    await notifyTelegram(lines.join("\n"));

    return res.status(200).json(result);
  } catch (error) {
    logError("reconcile.error", error);
    await notifyTelegram(`<b>Vynia — reconciliacion nocturna FALLO</b>\n❌ ${(error?.message || String(error)).slice(0, 300)}`);
    await flushSentry();
    return res.status(500).json({ error: error?.message || String(error) });
  }
}

import { notion, cached, cachedStatus, withTiming, marcarInvocacion, serverTiming, PROP_UNIDADES, PROP_TELEFONO_PEDIDO, PROP_NUM_PEDIDO, DB_REGISTROS, DB_PEDIDOS, DS_PEDIDOS, loadCatalog, extractTitle, extractRichText, extractDateStart, deleteCachedPrefix, logError, makeProductNameResolver, makeImporteResolver, PROP_IMPORTE_ROLLUP } from "./_notion.js";
import { withAuth } from "./_auth.js";

// Data source ID for API 2025-09-03 (required for template support)

async function handler(req, res) {
  // PRIMERA linea del handler, antes de cualquier bifurcacion: `_procesoFrio`
  // es una variable de modulo y solo se consume una vez. Si se marcaba dentro
  // de handleGet, un POST que llegara primero a una lambda fria dejaba la
  // bandera sin consumir, y el SIGUIENTE GET —ya en caliente— se reportaba
  // como `cold;desc=1`. Eso inflaba justo la metrica con la que se verifica
  // PERF-23 (auditoría 7-sep, hallazgo A3).
  const frio = marcarInvocacion();
  if (req.method === "GET") {
    return handleGet(req, res, frio);
  }
  if (req.method === "POST") {
    return handlePost(req, res);
  }
  return res.status(405).json({ error: "Method not allowed" });
}

function nextDay(dateStr) {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + 1);
  return d.toISOString().split("T")[0];
}

async function handleGet(req, res, frio) {
  // PERF-29: el catalogo no depende de la query de pedidos de mas abajo — se
  // lanza aqui, al principio del handler, en vez de esperar a que la query de
  // pedidos termine (linea 132 en la version anterior). Mismo patron que
  // PERF-21 en produccion.js: el .catch() de aqui solo absorbe el rechazo
  // para que no quede sin manejar si el cache-hit de pedidos devuelve antes
  // de llegar al `await catalogoP` de mas abajo; ESE await sigue lanzando con
  // normalidad si loadCatalog() falla.
  const catalogoP = loadCatalog();
  catalogoP.catch(() => {});

  let cacheStatus = null;
  let notionMs = null;
  try {
    const { data: pedidos, ms } = await withTiming("total", async () => {
    const filter = req.query.filter || "todos";
    const fecha = req.query.fecha; // YYYY-MM-DD — filter by delivery date
    const clienteId = req.query.clienteId; // filter by client relation
    const numPedido = req.query.numPedido ? parseInt(req.query.numPedido, 10) : null;
    const cacheKey = `pedidos:${filter}:${fecha || ""}:${clienteId || ""}:${numPedido || ""}`;

    const resultado = await cachedStatus(cacheKey, 10000, async () => {
      const tNotion = Date.now();
      try {
      const conditions = [];

      // Order number filter: exact match via unique_id
      if (numPedido) {
        conditions.push({ property: PROP_NUM_PEDIDO, unique_id: { equals: numPedido } });
      }

      // Client filter: pedidos for a specific client
      if (clienteId) {
        conditions.push({ property: "Clientes", relation: { contains: clienteId } });
      }

      // Date filter: if fecha is provided, filter to that specific day
      if (fecha) {
        conditions.push({ property: "Fecha entrega", date: { on_or_after: fecha } });
        conditions.push({ property: "Fecha entrega", date: { before: nextDay(fecha) } });
      }

      // Status filter (skip when searching by number — find regardless of state)
      if (!numPedido && filter === "pendientes") {
        conditions.push({ property: "Recogido", checkbox: { equals: false } });
        conditions.push({ property: "No acude", checkbox: { equals: false } });
        conditions.push({ property: "Incidencia", checkbox: { equals: false } });
      } else if (!numPedido && filter === "recogidos") {
        conditions.push({ property: "Recogido", checkbox: { equals: true } });
      }

      let notionFilter = undefined;
      if (conditions.length === 1) {
        notionFilter = conditions[0];
      } else if (conditions.length > 1) {
        notionFilter = { and: conditions };
      }

      const sorts = [{ property: "Fecha entrega", direction: "ascending" }];

      let allResults = [];
      let cursor = undefined;
      do {
        const response = await notion.databases.query({
          database_id: DB_PEDIDOS,
          ...(notionFilter && { filter: notionFilter }),
          sorts,
          start_cursor: cursor,
          page_size: 100,
        });
        allResults = allResults.concat(response.results);
        cursor = response.has_more ? response.next_cursor : undefined;
      } while (cursor);

      // Build pedido list (client name from rollup — no extra API calls)
      const pedidoList = allResults.map((page) => {
        const p = page.properties;
        const clientRelation = p["Clientes"]?.relation || [];
        const clientId = clientRelation.length > 0 ? clientRelation[0].id : null;
        const telRollup = p[PROP_TELEFONO_PEDIDO]?.rollup?.array || [];
        const telefono = telRollup.length > 0 ? (telRollup[0].phone_number || "") : "";
        const clienteRollup = p["AUX Nombre Cliente"]?.rollup?.array || [];
        const cliente = clienteRollup.length > 0
          ? (clienteRollup[0].title || []).map(t => t.plain_text).join("")
          : "";
        return {
          id: page.id,
          titulo: extractTitle(p["Pedido"]),
          fecha: extractDateStart(p["Fecha entrega"]),
          recogido: p["Recogido"]?.checkbox || false,
          noAcude: p["No acude"]?.checkbox || false,
          pagado: p["Pagado al reservar"]?.checkbox || false,
          incidencia: p["Incidencia"]?.checkbox || false,
          estado: p["Estado"]?.status?.name || null,
          notas: extractRichText(p["Notas"]),
          numPedido: p[PROP_NUM_PEDIDO]?.unique_id?.number || 0,
          clienteId: clientId,
          telefono,
          cliente,
          // Rollup nativo de Notion — fuente PRIMARIA del importe (Fase 5:
          // antes solo se calculaba con el catálogo, que da 0 si un producto
          // se renombra; bot/briefs ya leían este rollup → doble fuente)
          _importeRollup: p[PROP_IMPORTE_ROLLUP]?.rollup?.number ?? null,
        };
      });

      // ── Bulk fetch registros + catalog in parallel ──
      if (pedidoList.length === 0) return pedidoList;

      const pedidoIds = pedidoList.map(p => p.id);
      const OR_BATCH = 100;

      // Parallel: fetch registros + catalog simultaneously
      const [allRegistros, catalog] = await Promise.all([
        (async () => {
          let regs = [];
          for (let i = 0; i < pedidoIds.length; i += OR_BATCH) {
            const chunk = pedidoIds.slice(i, i + OR_BATCH);
            const orCond = chunk.map(id => ({
              property: "Pedidos",
              relation: { contains: id },
            }));
            let cursor;
            do {
              const regRes = await notion.databases.query({
                database_id: DB_REGISTROS,
                filter: orCond.length === 1 ? orCond[0] : { or: orCond },
                start_cursor: cursor,
                page_size: 100,
              });
              regs = regs.concat(regRes.results);
              cursor = regRes.has_more ? regRes.next_cursor : undefined;
            } while (cursor);
          }
          return regs;
        })(),
        catalogoP,
      ]);

      // Group registros by pedido; el importe por línea sale de
      // makeImporteResolver (fórmula "Importe " → Unidades × Precio catálogo,
      // espejo de FIX-68: las fórmulas llegan muertas por API desde ago-2026)
      const resolveNombre = makeProductNameResolver(catalog);
      const { importeRegistro } = makeImporteResolver(catalog);
      const pedidoProducts = {};
      const importeCalc = {};
      for (const reg of allRegistros) {
        const regPedidoIds = (reg.properties["Pedidos"]?.relation || []).map(r => r.id);
        const nombre = resolveNombre(reg);
        const unidades = reg.properties[PROP_UNIDADES]?.number || 0;
        if (!nombre || unidades === 0) continue;
        const impReg = importeRegistro(reg);
        for (const pid of regPedidoIds) {
          if (!pedidoProducts[pid]) pedidoProducts[pid] = [];
          pedidoProducts[pid].push({ nombre, unidades });
          importeCalc[pid] = (importeCalc[pid] || 0) + impReg;
        }
      }

      // Attach productos string + importe to each pedido.
      // Importe: rollup "AUX Importe" solo si llega >0; si no, el cálculo desde
      // registros (espejo FIX-68 — desde ago-2026 el rollup llega a 0/null por
      // API aunque en la UI de Notion se vea bien; el fallback `??` de la Fase 5
      // no cubría el 0, y los 5 pedidos del 7-ago salieron a 0€ en el brief).
      for (const ped of pedidoList) {
        const prods = pedidoProducts[ped.id] || [];
        ped.productos = prods.map(p => `${p.unidades}x ${p.nombre}`).join(", ");
        ped.importe = ped._importeRollup > 0
          ? ped._importeRollup
          : Math.round((importeCalc[ped.id] || 0) * 100) / 100;
        delete ped._importeRollup;
      }

      return pedidoList;
      } finally { notionMs = Date.now() - tNotion; }
    });
    cacheStatus = resultado.status;
    return resultado.data;
    }); // withTiming

    res.setHeader("Server-Timing", serverTiming({
      total: ms, auth: req.auth?.ms, notion: notionMs, cache: cacheStatus, frio,
    }));
    return res.status(200).json(pedidos);
  } catch (error) {
    logError("pedidos.get_failed", error);
    return res.status(500).json({ error: error.message });
  }
}

async function handlePost(req, res) {
  try {
    const { properties } = req.body;
    if (!properties) {
      return res.status(400).json({ error: "Missing properties" });
    }

    // Raw fetch with Notion-Version 2025-09-03 to support template parameter
    // (SDK v2 doesn't support it — only used here, rest of app stays on SDK v2)
    const resp = await fetch("https://api.notion.com/v1/pages", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${process.env.NOTION_TOKEN}`,
        "Content-Type": "application/json",
        "Notion-Version": "2025-09-03",
      },
      body: JSON.stringify({
        parent: { type: "data_source_id", data_source_id: DS_PEDIDOS },
        properties,
        template: { type: "default" },
      }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.message || `Notion API error ${resp.status}`);
    }
    const page = await resp.json();
    deleteCachedPrefix("pedidos:");

    return res.status(201).json({ id: page.id });
  } catch (error) {
    logError("pedidos.create_failed", error);
    return res.status(500).json({ error: error.message });
  }
}

export default withAuth(handler);

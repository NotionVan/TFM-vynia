import { notion, cached, cachedStatus, clearCached, withTiming, marcarInvocacion, serverTiming, PROP_UNIDADES, PROP_TELEFONO_PEDIDO, PROP_NUM_PEDIDO, DB_REGISTROS, DB_PEDIDOS, DB_PLANIFICACION, extractTitle, extractRichText, extractDateStart, logError, loadCatalog, makeProductNameResolver } from "./_notion.js";
import { addDays, esFechaValida } from "./_dates.js";
import { withAuth } from "./_auth.js";


async function handler(req, res) {
  // Antes de bifurcar: ver la nota de api/pedidos.js. Si la primera peticion a
  // una lambda fria era `?rango=` (lo que hace TabNuevo al pasar al paso 2),
  // `?surplus=true` o un POST, la bandera no se consumia y el siguiente GET
  // salia marcado como frio sin serlo.
  const frio = marcarInvocacion();
  if (req.method === "GET") {
    const { fecha, rango, surplus } = req.query;
    if (!fecha) return res.status(400).json({ error: "Missing fecha parameter" });
    // FIX-100: una fecha mal formada era un RangeError dentro de addDays → 500.
    if (!esFechaValida(fecha)) return res.status(400).json({ error: "Invalid fecha parameter (YYYY-MM-DD)" });
    if (surplus === "true") return handleGetSurplus(req, res, fecha);
    if (rango) return handleRango(req, res, fecha, parseInt(rango, 10));
    // Fall through to main produccion GET below
  } else if (req.method === "POST") {
    return handlePostSurplus(req, res);
  } else {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { fecha } = req.query;

  // PERF-29: el catalogo no depende de la query de pedidos de mas abajo —
  // antes se lanzaba tras ella (PERF-21 solo lo adelanto para solapar con la
  // ola de registros, la ola 2; esto lo adelanta tambien sobre la ola 1, la
  // query de pedidos del dia). El .catch() de aqui solo absorbe el rechazo
  // por si el cache-hit de produccion devuelve antes de llegar al `await
  // catalogoP` de mas abajo; ESE await sigue lanzando con normalidad si
  // loadCatalog() falla.
  const catalogoP = loadCatalog();
  catalogoP.catch(() => {});

  let cacheStatus = null;
  let notionMs = null;
  try {
    const { data: productos, ms } = await withTiming("total", async () => {
    const resultado = await cachedStatus(`produccion:${fecha}`, 60000, async () => {
    const tNotion = Date.now();
    try {
    // 1. Get pedidos for the given date (paginated — handles >100 pedidos)
    let pedidos = [];
    let pedidosCursor = undefined;
    do {
      const pedidosRes = await notion.databases.query({
        database_id: DB_PEDIDOS,
        filter: {
          and: [
            { property: "Fecha entrega", date: { on_or_after: fecha } },
            { property: "Fecha entrega", date: { before: nextDay(fecha) } },
            { property: "No acude", checkbox: { equals: false } },
          ],
        },
        start_cursor: pedidosCursor,
        page_size: 100,
      });
      pedidos = pedidos.concat(pedidosRes.results);
      pedidosCursor = pedidosRes.has_more ? pedidosRes.next_cursor : undefined;
    } while (pedidosCursor);
    if (pedidos.length === 0) {
      return [];
    }

    // Build pedido info map (client name from rollup — no extra API calls)
    const pedidoMap = {};

    for (const page of pedidos) {
      const p = page.properties;
      const clientRelation = p["Clientes"]?.relation || [];
      const clientId = clientRelation.length > 0 ? clientRelation[0].id : null;
      const telRollup = p[PROP_TELEFONO_PEDIDO]?.rollup?.array || [];
      const telefono = telRollup.length > 0 ? (telRollup[0].phone_number || "") : "";
      const clienteRollup = p["AUX Nombre Cliente"]?.rollup?.array || [];
      const cliente = clienteRollup.length > 0
        ? (clienteRollup[0].title || []).map(t => t.plain_text).join("")
        : "";

      pedidoMap[page.id] = {
        pedidoId: page.id,
        pedidoTitulo: extractTitle(p["Pedido"]),
        fecha: extractDateStart(p["Fecha entrega"]),
        recogido: p["Recogido"]?.checkbox || false,
        noAcude: p["No acude"]?.checkbox || false,
        pagado: p["Pagado al reservar"]?.checkbox || false,
        incidencia: p["Incidencia"]?.checkbox || false,
        estado: p["Estado"]?.status?.name || null,
        notas: extractRichText(p["Notas"]),
        numPedido: p[PROP_NUM_PEDIDO]?.unique_id?.number || 0,
        clienteId: clientId,
        cliente,
        telefono,
      };
    }

    // 2. Single OR query for ALL registros (same pattern as tracking.js)
    // catalogoP ya viene en marcha desde el principio del handler (PERF-29).
    const pedidoIds = Object.keys(pedidoMap);
    const OR_BATCH = 100; // Notion compound filter limit
    let allRegistros = [];

    for (let i = 0; i < pedidoIds.length; i += OR_BATCH) {
      const chunk = pedidoIds.slice(i, i + OR_BATCH);
      const orConditions = chunk.map(id => ({
        property: "Pedidos",
        relation: { contains: id },
      }));

      let cursor;
      do {
        const regRes = await notion.databases.query({
          database_id: DB_REGISTROS,
          filter: orConditions.length === 1 ? orConditions[0] : { or: orConditions },
          start_cursor: cursor,
          page_size: 100,
        });
        allRegistros = allRegistros.concat(regRes.results);
        cursor = regRes.has_more ? regRes.next_cursor : undefined;
      } while (cursor);
    }

    // 3. Build aggregation from bulk registros
    const productosAgg = {};
    const pedidoProductos = {};
    for (const pid of pedidoIds) pedidoProductos[pid] = [];

    const catalogo = await catalogoP;
    // Sin catalogo, el tercer escalon de makeProductNameResolver muere y los
    // nombres de producto vuelven a salir en blanco: es literalmente INC-008,
    // que hoy degradaba en silencio.
    const resolveNombre = makeProductNameResolver(catalogo);
    for (const reg of allRegistros) {
      const regPedidoIds = (reg.properties["Pedidos"]?.relation || []).map(r => r.id);
      const nombre = resolveNombre(reg);
      const unidades = reg.properties[PROP_UNIDADES]?.number || 0;
      if (!nombre || unidades === 0) continue;

      for (const pid of regPedidoIds) {
        if (!pedidoMap[pid]) continue;
        pedidoProductos[pid].push({ nombre, unidades });

        if (!productosAgg[nombre]) {
          productosAgg[nombre] = { nombre, totalUnidades: 0, pedidos: [] };
        }
        productosAgg[nombre].totalUnidades += unidades;
        productosAgg[nombre].pedidos.push({
          ...pedidoMap[pid],
          unidades,
        });
      }
    }

    // Attach full product list to each pedido entry in productosAgg
    for (const prod of Object.values(productosAgg)) {
      for (const ped of prod.pedidos) {
        ped.productos = pedidoProductos[ped.pedidoId] || [];
      }
    }

    // Sort by name
    return Object.values(productosAgg).sort((a, b) =>
      a.nombre.localeCompare(b.nombre, "es")
    );
    } finally { notionMs = Date.now() - tNotion; }
    }); // end cachedStatus
    cacheStatus = resultado.status;
    return resultado.data;
    }); // withTiming

    res.setHeader("Server-Timing", serverTiming({
      total: ms, auth: req.auth?.ms, notion: notionMs, cache: cacheStatus, frio,
    }));
    return res.status(200).json({ productos });
  } catch (error) {
    logError("produccion.get_failed", error);
    return res.status(500).json({ error: error.message });
  }
}

function nextDay(dateStr) {
  return addDays(dateStr, 1);
}


async function handleRango(req, res, fecha, dias) {
  dias = Math.max(1, Math.min(dias, 14));
  const endDate = addDays(fecha, dias);

  try {
    const result = await cached(`produccion-rango:${fecha}:${dias}`, 60000, async () => {
      // 1. Fetch all pedidos in the date range
      let pedidos = [];
      let cursor;
      do {
        const r = await notion.databases.query({
          database_id: DB_PEDIDOS,
          filter: {
            and: [
              { property: "Fecha entrega", date: { on_or_after: fecha } },
              { property: "Fecha entrega", date: { before: endDate } },
              { property: "No acude", checkbox: { equals: false } },
            ],
          },
          start_cursor: cursor,
          page_size: 100,
        });
        pedidos = pedidos.concat(r.results);
        cursor = r.has_more ? r.next_cursor : undefined;
      } while (cursor);

      if (pedidos.length === 0) return {};

      // 2. Map pedido ID → delivery date (YYYY-MM-DD)
      const pedidoDateMap = {};
      for (const page of pedidos) {
        const ds = extractDateStart(page.properties["Fecha entrega"]);
        pedidoDateMap[page.id] = ds ? ds.split("T")[0] : "";
      }

      // 3. Bulk fetch registros (OR in chunks of 100)
      const pedidoIds = Object.keys(pedidoDateMap);
      const OR_BATCH = 100;
      // Catalogo en paralelo con la ola de registros (no depende de ella).
      const catalogoRangoP = loadCatalog();
      catalogoRangoP.catch(() => {});

      let allRegistros = [];

      for (let i = 0; i < pedidoIds.length; i += OR_BATCH) {
        const chunk = pedidoIds.slice(i, i + OR_BATCH);
        const orCond = chunk.map(id => ({
          property: "Pedidos",
          relation: { contains: id },
        }));
        let regCursor;
        do {
          const rr = await notion.databases.query({
            database_id: DB_REGISTROS,
            filter: orCond.length === 1 ? orCond[0] : { or: orCond },
            start_cursor: regCursor,
            page_size: 100,
          });
          allRegistros = allRegistros.concat(rr.results);
          regCursor = rr.has_more ? rr.next_cursor : undefined;
        } while (regCursor);
      }

      // 4. Aggregate: date → product → totalUnidades
      const byDate = {};
      const catalogo = await catalogoRangoP;
      const resolveNombre = makeProductNameResolver(catalogo);
      for (const reg of allRegistros) {
        const regPedidoIds = (reg.properties["Pedidos"]?.relation || []).map(r => r.id);
        const nombre = resolveNombre(reg);
        const unidades = reg.properties[PROP_UNIDADES]?.number || 0;
        if (!nombre || unidades === 0) continue;

        for (const pid of regPedidoIds) {
          const d = pedidoDateMap[pid];
          if (!d) continue;
          if (!byDate[d]) byDate[d] = {};
          if (!byDate[d][nombre]) byDate[d][nombre] = 0;
          byDate[d][nombre] += unidades;
        }
      }

      // 5. Convert to response format: { date: [{ nombre, totalUnidades }] }
      const produccion = {};
      for (const [date, prods] of Object.entries(byDate)) {
        produccion[date] = Object.entries(prods)
          .map(([nombre, totalUnidades]) => ({ nombre, totalUnidades }))
          .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
      }
      return produccion;
    });

    return res.status(200).json({ produccion: result });
  } catch (error) {
    logError("produccion.rango_failed", error);
    return res.status(500).json({ error: error.message });
  }
}

// ─── Surplus: planificacion de produccion persistida en Notion ───

async function handleGetSurplus(req, res, fecha) {
  try {
    const plan = await cached(`surplus:${fecha}`, 15000, async () => {
      const results = [];
      let cursor;
      do {
        const resp = await notion.databases.query({
          database_id: DB_PLANIFICACION,
          filter: { property: "Fecha", date: { equals: fecha } },
          start_cursor: cursor,
          page_size: 100,
        });
        results.push(...resp.results);
        cursor = resp.has_more ? resp.next_cursor : undefined;
      } while (cursor);

      const plan = {};
      for (const page of results) {
        const nombre = extractTitle(page.properties["Nombre"]).trim();
        const unidades = page.properties["Unidades"]?.number || 0;
        if (nombre && unidades > 0) plan[nombre] = unidades;
      }
      return plan;
    });

    return res.status(200).json({ plan });
  } catch (error) {
    logError("produccion.surplus_get_failed", error);
    return res.status(500).json({ error: error.message });
  }
}

async function handlePostSurplus(req, res) {
  const { surplus, fecha, plan } = req.body;
  if (!surplus || !fecha || !plan || typeof plan !== "object") {
    return res.status(400).json({ error: "Missing surplus, fecha, or plan" });
  }
  if (!esFechaValida(fecha)) {
    return res.status(400).json({ error: "Invalid fecha (YYYY-MM-DD)" });
  }

  try {
    // 1. Load existing entries for this date
    const existing = [];
    let cursor;
    do {
      const resp = await notion.databases.query({
        database_id: DB_PLANIFICACION,
        filter: { property: "Fecha", date: { equals: fecha } },
        start_cursor: cursor,
        page_size: 100,
      });
      existing.push(...resp.results);
      cursor = resp.has_more ? resp.next_cursor : undefined;
    } while (cursor);

    // Build map: nombre → [{ pageId, unidades }] — una LISTA, no un unico valor.
    // FIX-90: con `Map.set(nombre, …)` la segunda pagina de un mismo nombre pisaba a la
    // primera, y la pisada NO entraba en `toArchive`. Es decir: los duplicados que crea
    // este mismo endpoint (read-modify-write sin bloqueo) eran invisibles para su propio
    // limpiador, y por eso nunca se auto-limpiaron (INC-010, censo en el INCIDENT-LOG).
    const existingMap = new Map();
    for (const page of existing) {
      const nombre = extractTitle(page.properties["Nombre"]).trim();
      const entry = { pageId: page.id, unidades: page.properties["Unidades"]?.number || 0 };
      const prev = existingMap.get(nombre);
      if (prev) prev.push(entry);
      else existingMap.set(nombre, [entry]);
    }

    // 2. Determine operations
    const toUpdate = [];
    const toCreate = [];
    const toArchive = [];
    const duplicados = [];

    for (const [rawName, unidades] of Object.entries(plan)) {
      const nombre = rawName.trim();
      if (unidades <= 0) continue;
      const paginas = existingMap.get(nombre);
      if (paginas && paginas.length) {
        const [superviviente, ...sobrantes] = paginas;
        if (superviviente.unidades !== unidades) toUpdate.push({ pageId: superviviente.pageId, unidades });
        // Duplicados del mismo producto+fecha: sobra todo menos uno. Cual sobreviva da
        // igual — el valor bueno es el del plan que acaba de llegar, y se escribe encima.
        for (const s of sobrantes) toArchive.push(s.pageId);
        if (sobrantes.length) duplicados.push({ nombre, sobrantes: sobrantes.length });
        existingMap.delete(nombre);
      } else {
        toCreate.push({ nombre, unidades });
      }
    }
    // Lo que el plan ya no incluye se archiva ENTERO (antes solo una pagina por nombre).
    for (const [, paginas] of existingMap) for (const p of paginas) toArchive.push(p.pageId);

    // Un duplicado significa que hubo dos escrituras solapadas pese al debounce del
    // cliente (FIX-89). Se limpia solo, pero no en silencio: si esto suena a menudo, el
    // debounce no basta y hace falta un lock de verdad.
    if (duplicados.length) {
      logError("surplus.duplicados_limpiados", new Error("Paginas duplicadas en BD Planificacion"), {
        fecha,
        duplicados: JSON.stringify(duplicados),
      });
    }

    // 3. Execute in parallel batches of 10
    const ops = [];

    for (let i = 0; i < toUpdate.length; i += 10) {
      ops.push(Promise.allSettled(toUpdate.slice(i, i + 10).map(item =>
        notion.pages.update({ page_id: item.pageId, properties: { Unidades: { number: item.unidades } } })
      )));
    }
    for (let i = 0; i < toCreate.length; i += 10) {
      ops.push(Promise.allSettled(toCreate.slice(i, i + 10).map(item =>
        notion.pages.create({
          parent: { database_id: DB_PLANIFICACION },
          properties: {
            Nombre: { title: [{ text: { content: item.nombre } }] },
            Fecha: { date: { start: fecha } },
            Unidades: { number: item.unidades },
          },
        })
      )));
    }
    for (let i = 0; i < toArchive.length; i += 10) {
      ops.push(Promise.allSettled(toArchive.slice(i, i + 10).map(id =>
        notion.pages.update({ page_id: id, archived: true })
      )));
    }

    await Promise.all(ops);
    clearCached(`surplus:${fecha}`);

    return res.status(200).json({
      ok: true,
      updated: toUpdate.length,
      created: toCreate.length,
      archived: toArchive.length,
      deduped: duplicados.reduce((n, d) => n + d.sobrantes, 0),
    });
  } catch (error) {
    logError("produccion.surplus_save_failed", error);
    return res.status(500).json({ error: error.message });
  }
}

export default withAuth(handler);

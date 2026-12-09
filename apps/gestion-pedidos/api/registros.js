import { notion, delay, PROP_UNIDADES, DB_PRODUCTOS, DB_REGISTROS, loadCatalog, logError, makeProductNameResolver } from "./_notion.js";
import { withAuth } from "./_auth.js";
import { createRegistrosBatch, verificarRegistrosDiferido } from "./_pedidos-write.js";
// Estatico (no `await import()`): mismo criterio que FIX-78 en _sentry.js —
// 11 ms de carga y waitUntil existe desde la primera invocacion (FIX-87).
import { waitUntil } from "@vercel/functions";

async function handler(req, res) {
  if (req.method === "GET") {
    if (req.query.productos === "true") return handleGetProductos(req, res);
    if (req.query.orphans === "true") return handleGetOrphans(req, res);
    return handleGet(req, res);
  }
  if (req.method === "DELETE") {
    return handleDelete(req, res);
  }
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { pedidoPageId, lineas, productoNombre, cantidad } = req.body;

  // Batch mode: { pedidoPageId, lineas: [{ productoNombre, cantidad }] }
  if (lineas) {
    return handlePostBatch(req, res, pedidoPageId, lineas);
  }

  // Single mode (legacy): { pedidoPageId, productoNombre, cantidad }
  if (!pedidoPageId || !productoNombre || !cantidad) {
    return res.status(400).json({ error: "Missing required fields" });
  }

  if (typeof cantidad !== "number" || cantidad <= 0 || !Number.isInteger(cantidad)) {
    return res.status(400).json({ error: "cantidad must be a positive integer" });
  }

  try {
    // Search for product by name
    const productSearch = await notion.databases.query({
      database_id: DB_PRODUCTOS,
      filter: {
        property: "title",
        title: { equals: productoNombre },
      },
    });

    if (productSearch.results.length === 0) {
      return res.status(400).json({ error: `Producto no encontrado: ${productoNombre}` });
    }
    const productoPageId = productSearch.results[0].id;

    // Create line item in Registros
    // PROP_UNIDADES = "Unidades " (trailing space — defined in _notion.js)
    const properties = {
      title: {
        title: [{ text: { content: productoNombre } }],
      },
      [PROP_UNIDADES]: {
        number: cantidad,
      },
      Pedidos: {
        relation: [{ id: pedidoPageId }],
      },
    };

    properties["Productos"] = {
      relation: [{ id: productoPageId }],
    };

    await notion.pages.create({
      parent: { database_id: DB_REGISTROS },
      properties,
    });

    return res.status(201).json({ ok: true });
  } catch (error) {
    logError("registros.create_failed", error);
    return res.status(500).json({ error: error.message });
  }
}

async function handleDelete(req, res) {
  const { registroIds } = req.body;
  if (!Array.isArray(registroIds) || registroIds.length === 0) {
    return res.status(400).json({ error: "Missing registroIds array" });
  }

  // FIX-93 (VYNIA-GESTION-PEDIDOS-16): borrar es IDEMPOTENTE. Antes, un id que
  // ya estaba archivado hacia que Notion respondiera 400 «Can't edit block that
  // is archived», el Promise.all rechazaba y la peticion entera acababa en 500:
  // al modificar productos Elena veia «la limpieza de registros antiguos
  // falló» aunque el borrado ya estuviera hecho, y con mas de 10 lineas los
  // lotes siguientes ni se intentaban (esas lineas viejas quedaban vivas).
  // Ahora cada id se resuelve por separado (allSettled), un id que YA esta
  // archivado cuenta como borrado (se comprueba el estado real de la pagina, no
  // el texto del error), y cualquier otro fallo sigue siendo un 500 con rastro.
  const archivados = [];
  const yaArchivados = [];
  const fallidos = [];
  for (let i = 0; i < registroIds.length; i += 10) {
    const lote = registroIds.slice(i, i + 10);
    const resultados = await Promise.allSettled(lote.map(archivarRegistro));
    resultados.forEach((r, j) => {
      if (r.status === "rejected") fallidos.push({ id: lote[j], error: r.reason });
      else if (r.value === "ya_archivado") yaArchivados.push(lote[j]);
      else archivados.push(lote[j]);
    });
    if (i + 10 < registroIds.length) await delay(200);
  }

  if (fallidos.length > 0) {
    const primero = fallidos[0].error;
    logError("registros.delete_failed", primero, {
      fallidos: fallidos.length,
      total: registroIds.length,
      ids: fallidos.map(f => f.id).slice(0, 10),
    });
    return res.status(500).json({
      error: primero?.message || String(primero),
      failed: fallidos.map(f => f.id),
      archivados: archivados.length,
      yaArchivados: yaArchivados.length,
    });
  }
  return res.status(200).json({ ok: true, archivados: archivados.length, yaArchivados: yaArchivados.length });
}

// Archiva un registro. Devuelve "archivado" | "ya_archivado"; lanza en
// cualquier otro caso. Solo un 400 se contrasta contra el estado real de la
// pagina: si Notion dice que esta archivada (o en la papelera), el objetivo de
// la peticion ya se cumple. Si la comprobacion falla, gana el error original.
async function archivarRegistro(id) {
  try {
    await notion.pages.update({ page_id: id, archived: true });
    return "archivado";
  } catch (err) {
    if (err?.status === 400 && (await estaArchivado(id))) return "ya_archivado";
    throw err;
  }
}

async function estaArchivado(id) {
  try {
    const page = await notion.pages.retrieve({ page_id: id });
    return page?.archived === true || page?.in_trash === true;
  } catch {
    return false;
  }
}

async function handleGet(req, res) {
  const { pedidoId } = req.query;
  if (!pedidoId) {
    return res.status(400).json({ error: "Missing pedidoId" });
  }

  try {
    // Catalogo en paralelo con la query de registros: no depende de ella.
    const catalogoP = loadCatalog();
    catalogoP.catch(() => {});

    let allResults = [];
    let cursor = undefined;
    do {
      const response = await notion.databases.query({
        database_id: DB_REGISTROS,
        filter: { property: "Pedidos", relation: { contains: pedidoId } },
        start_cursor: cursor,
        page_size: 100,
      });
      allResults = allResults.concat(response.results);
      cursor = response.has_more ? response.next_cursor : undefined;
    } while (cursor);

    const catalogo = await catalogoP;
    const resolveNombre = makeProductNameResolver(catalogo);
    const productos = allResults.map(reg => {
      const nombre = resolveNombre(reg);
      const unidades = reg.properties[PROP_UNIDADES]?.number || 0;
      return { id: reg.id, nombre, unidades };
    }).filter(p => p.nombre && p.unidades > 0);

    return res.status(200).json(productos);
  } catch (error) {
    logError("registros.get_failed", error);
    return res.status(500).json({ error: error.message });
  }
}

async function handleGetOrphans(req, res) {
  try {
    const orphanIds = [];
    let cursor;
    do {
      const resp = await notion.databases.query({
        database_id: DB_REGISTROS,
        filter: { property: "Pedidos", relation: { is_empty: true } },
        start_cursor: cursor,
        page_size: 100,
      });
      for (const page of resp.results) orphanIds.push(page.id);
      cursor = resp.has_more ? resp.next_cursor : undefined;
    } while (cursor);
    return res.status(200).json({ orphanIds, count: orphanIds.length });
  } catch (error) {
    logError("registros.orphans_failed", error);
    return res.status(500).json({ error: error.message });
  }
}

async function handleGetProductos(_req, res) {
  try {
    const productos = await loadCatalog();
    res.status(200).json(productos);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// Wrapper HTTP fino sobre createRegistrosBatch de _pedidos-write.js (Fase 3:
// la logica con verify-and-repair + alerta vive en un solo sitio, compartida
// con el bot). 55s = margen ante el maxDuration 60s de Vercel Pro.
async function handlePostBatch(_req, res, pedidoPageId, lineas) {
  if (!pedidoPageId) {
    return res.status(400).json({ error: "Missing pedidoPageId" });
  }
  if (!Array.isArray(lineas) || lineas.length === 0) {
    return res.status(400).json({ error: "lineas must be a non-empty array" });
  }
  console.log(`[registros batch] Starting: ${lineas.length} lineas for pedido ${pedidoPageId}`);
  try {
    const { created, failed, repaired, repairFailed, regs, _warning } =
      await createRegistrosBatch(pedidoPageId, lineas, { budgetMs: 55000 });
    const response = { ok: true, created, failed, repaired, repairFailed };
    if (_warning) response._warning = _warning;
    res.status(201).json(response);
    // FEAT-89: verificación diferida en BACKGROUND (tras responder — no añade
    // latencia al usuario). Cubre la ventana de INC-007 en la que Notion
    // revierte la relation segundos después del verify-and-repair inmediato.
    // waitUntil (Fluid Compute) mantiene viva la funcion; fuera de Vercel
    // (tests/local) lanza y cae a fire-and-forget. maxDuration de este
    // fichero = 120 s en vercel.json (FIX-87): 55 s de batch + 9,5 s de
    // verificacion no caben en los 60 del wildcard y Vercel la mataba.
    const deferred = verificarRegistrosDiferido(pedidoPageId, regs).catch(() => {});
    try {
      waitUntil(deferred);
    } catch { /* fire-and-forget */ }
    return;
  } catch (error) {
    logError("registros.batch_fatal", error);
    return res.status(500).json({ error: error.message });
  }
}

export default withAuth(handler);

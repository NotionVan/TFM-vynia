import { notion, DB_PEDIDOS, DB_CLIENTES, PROP_TELEFONO_CLIENTE, normalizeTel, telefonosEnTexto, logError } from "./_notion.js";
import { withAuth } from "./_auth.js";
import { findOrCreateCliente } from "./_pedidos-write.js";


async function handler(req, res) {
  if (req.method === "GET") {
    if (req.query.orphans === "true") return handleGetOrphans(req, res);
    return handleSearch(req, res);
  }
  if (req.method === "PATCH") {
    return handleUpdate(req, res);
  }
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { nombre, telefono } = req.body;

  if (!nombre) {
    return res.status(400).json({ error: "Missing nombre" });
  }
  // Validacion de telefono preservada (el helper lo dropea silenciosamente si
  // es invalido; aqui el frontend espera un 400 explicito)
  if (telefono && telefono.replace(/\D/g, "").length < 6) {
    return res.status(400).json({ error: "Teléfono inválido (mínimo 6 dígitos)" });
  }

  try {
    // Fase 3: find-or-create UNICO y accent-insensitive (antes: contains +
    // exact match case-insensitive pero accent-SENSITIVE → "Belen" no matcheaba
    // "Belén" y creaba duplicados. Ahora reutiliza searchClientesByName)
    const { id, created } = await findOrCreateCliente(nombre, telefono || null);
    return res.status(created ? 201 : 200).json({ id, created });
  } catch (error) {
    logError("clientes.find_create_failed", error);
    return res.status(500).json({ error: error.message });
  }
}

async function handleSearch(req, res) {
  const { q } = req.query;
  if (!q || q.trim().length < 2) {
    return res.status(200).json([]);
  }

  try {
    const term = q.trim();
    // 1H: el telefono es el id del cliente. Si lo escrito parece uno o varios
    // telefonos ("600 00 00 02", "+34 600000002", "600000002, 612345678") se busca
    // por el numero nacional normalizado, que es como se guarda; el literal con
    // espacios no casaba. Nombre y correo se siguen buscando con lo escrito.
    const tels = telefonosEnTexto(term).slice(0, 3);
    const filtrosTel = (tels.length ? tels : [term]).map((t) => ({
      property: PROP_TELEFONO_CLIENTE, phone_number: { contains: t },
    }));
    const search = await notion.databases.query({
      database_id: DB_CLIENTES,
      filter: {
        or: [
          { property: "title", title: { contains: term } },
          ...filtrosTel,
          { property: "Correo electrónico", email: { contains: term } },
        ],
      },
      page_size: 10,
    });

    const clientes = search.results.map((page) => {
      const titleProp = Object.values(page.properties).find(p => p.type === "title");
      const nombre = titleProp ? (titleProp.title || []).map(t => t.plain_text).join("") : "";
      const tel = page.properties[PROP_TELEFONO_CLIENTE]?.phone_number || "";
      const email = page.properties["Correo electrónico"]?.email || "";
      return { id: page.id, nombre, telefono: tel, email };
    });

    return res.status(200).json(clientes);
  } catch (error) {
    logError("clientes.search_failed", error);
    return res.status(500).json({ error: "Error interno al procesar la petición" });
  }
}

// Detection-only (P1-04, audit post-#2049): list clientes with NO pedidos
// referencing them. crearPedido (createCliente → createPedido) is non-atomic;
// if the pedido step fails after the cliente step succeeds, the cliente is
// left dangling. This endpoint helps spot accumulation. We do NOT delete —
// caller decides.
async function handleGetOrphans(req, res) {
  try {
    // 1. Build set of cliente IDs referenced by ANY pedido (paginated)
    const referencedIds = new Set();
    let cursor;
    do {
      const r = await notion.databases.query({
        database_id: DB_PEDIDOS,
        start_cursor: cursor,
        page_size: 100,
      });
      for (const p of r.results) {
        const rel = p.properties["Clientes"]?.relation || [];
        for (const ref of rel) {
          if (ref?.id) referencedIds.add(ref.id);
        }
      }
      cursor = r.has_more ? r.next_cursor : undefined;
    } while (cursor);

    // 2. Walk every cliente and collect those NOT in the referenced set
    const orphans = [];
    let totalClientes = 0;
    cursor = undefined;
    do {
      const r = await notion.databases.query({
        database_id: DB_CLIENTES,
        start_cursor: cursor,
        page_size: 100,
      });
      for (const c of r.results) {
        totalClientes++;
        if (referencedIds.has(c.id)) continue;
        const titleProp = Object.values(c.properties).find((p) => p.type === "title");
        const nombre = titleProp ? (titleProp.title || []).map((t) => t.plain_text).join("") : "";
        const telefono = c.properties[PROP_TELEFONO_CLIENTE]?.phone_number || "";
        orphans.push({ id: c.id, nombre, telefono, created: c.created_time });
      }
      cursor = r.has_more ? r.next_cursor : undefined;
    } while (cursor);

    return res.status(200).json({
      count: orphans.length,
      total_clientes: totalClientes,
      referenced_clientes: referencedIds.size,
      orphans,
    });
  } catch (error) {
    logError("clientes.orphans_failed", error);
    return res.status(500).json({ error: error.message });
  }
}

async function handleUpdate(req, res) {
  const { id, nombre, telefono, email } = req.body;
  if (!id) {
    return res.status(400).json({ error: "Missing id" });
  }

  try {
    const properties = {};

    if (nombre !== undefined) {
      properties.title = {
        title: [{ text: { content: nombre.trim() } }],
      };
    }
    if (telefono !== undefined) {
      // FIX-64: guardar SIEMPRE el teléfono canónico (nacional, sin prefijo ni
      // separadores). Este write crudo era el vector que reintroducía teléfonos
      // con espacios ("600 00 00 01") invisibles para queryClienteByTelefono
      // (el `contains` de Notion es substring literal)
      properties[PROP_TELEFONO_CLIENTE] = {
        phone_number: normalizeTel(telefono) || null,
      };
    }
    if (email !== undefined) {
      properties["Correo electrónico"] = {
        email: email || null,
      };
    }

    await notion.pages.update({ page_id: id, properties });

    return res.status(200).json({ ok: true });
  } catch (error) {
    logError("clientes.update_failed", error);
    return res.status(500).json({ error: error.message });
  }
}

export default withAuth(handler);

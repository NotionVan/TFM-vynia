import { notion, cached, clearCached, DB_HORARIO, extractTitle, extractRichText, logError } from "./_notion.js";
import { withAuth } from "./_auth.js";

async function handler(req, res) {
  if (req.method === "GET") return handleGet(req, res);
  if (req.method === "PATCH") return handlePatch(req, res);
  return res.status(405).json({ error: "Method not allowed" });
}

async function handleGet(req, res) {
  try {
    const data = await cached("horario", 300000, async () => {
      const results = [];
      let cursor;
      do {
        const resp = await notion.databases.query({
          database_id: DB_HORARIO,
          start_cursor: cursor,
          page_size: 100,
        });
        results.push(...resp.results);
        cursor = resp.has_more ? resp.next_cursor : undefined;
      } while (cursor);

      const horario = {};
      let lastEdited = "";

      for (const page of results) {
        const p = page.properties;
        const dia = p["Día"]?.number;
        if (dia == null || dia < 0 || dia > 6) continue;

        horario[dia] = {
          abierto: p["Abierto"]?.checkbox || false,
          apertura: extractRichText(p["Hora apertura"]),
          cierre: extractRichText(p["Hora cierre"]),
          apertura2: extractRichText(p["Hora apertura 2"]) || null,
          cierre2: extractRichText(p["Hora cierre 2"]) || null,
          pageId: page.id,
        };

        const edited = page.last_edited_time || "";
        if (edited > lastEdited) lastEdited = edited;
      }

      return { horario, lastEdited };
    });

    return res.status(200).json(data);
  } catch (error) {
    logError("horario.get_failed", error);
    return res.status(500).json({ error: error.message });
  }
}

async function handlePatch(req, res) {
  const { dia, abierto, apertura, cierre, apertura2, cierre2 } = req.body;
  if (dia == null || dia < 0 || dia > 6) {
    return res.status(400).json({ error: "Missing or invalid dia (0-6)" });
  }

  try {
    // Find the page for this day
    const current = await cached("horario", 300000, async () => {
      const results = [];
      let cursor;
      do {
        const resp = await notion.databases.query({
          database_id: DB_HORARIO,
          start_cursor: cursor,
          page_size: 100,
        });
        results.push(...resp.results);
        cursor = resp.has_more ? resp.next_cursor : undefined;
      } while (cursor);

      const horario = {};
      let lastEdited = "";
      for (const page of results) {
        const p = page.properties;
        const d = p["Día"]?.number;
        if (d == null) continue;
        horario[d] = {
          abierto: p["Abierto"]?.checkbox || false,
          apertura: extractRichText(p["Hora apertura"]),
          cierre: extractRichText(p["Hora cierre"]),
          apertura2: extractRichText(p["Hora apertura 2"]) || null,
          cierre2: extractRichText(p["Hora cierre 2"]) || null,
          pageId: page.id,
        };
        const edited = page.last_edited_time || "";
        if (edited > lastEdited) lastEdited = edited;
      }
      return { horario, lastEdited };
    });

    const entry = current.horario[dia];

    if (!entry || !entry.pageId) {
      // Upsert: create page for this day if it doesn't exist
      const DIAS_NOMBRES = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
      await notion.pages.create({
        parent: { database_id: DB_HORARIO },
        properties: {
          "Nombre": { title: [{ text: { content: DIAS_NOMBRES[dia] } }] },
          "Día": { number: dia },
          "Abierto": { checkbox: abierto !== undefined ? abierto : true },
          ...(apertura !== undefined && { "Hora apertura": { rich_text: [{ text: { content: apertura } }] } }),
          ...(cierre !== undefined && { "Hora cierre": { rich_text: [{ text: { content: cierre } }] } }),
          ...(apertura2 !== undefined && { "Hora apertura 2": { rich_text: [{ text: { content: apertura2 || "" } }] } }),
          ...(cierre2 !== undefined && { "Hora cierre 2": { rich_text: [{ text: { content: cierre2 || "" } }] } }),
        },
      });
    } else {
      // Update existing page
      const properties = {};
      if (abierto !== undefined) {
        properties["Abierto"] = { checkbox: abierto };
      }
      if (apertura !== undefined) {
        properties["Hora apertura"] = { rich_text: [{ text: { content: apertura } }] };
      }
      if (cierre !== undefined) {
        properties["Hora cierre"] = { rich_text: [{ text: { content: cierre } }] };
      }
      if (apertura2 !== undefined) {
        properties["Hora apertura 2"] = { rich_text: [{ text: { content: apertura2 || "" } }] };
      }
      if (cierre2 !== undefined) {
        properties["Hora cierre 2"] = { rich_text: [{ text: { content: cierre2 || "" } }] };
      }
      await notion.pages.update({ page_id: entry.pageId, properties });
    }
    clearCached("horario");

    return res.status(200).json({ ok: true });
  } catch (error) {
    logError("horario.update_failed", error);
    return res.status(500).json({ error: error.message });
  }
}

export default withAuth(handler);

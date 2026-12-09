import { loadCatalog, notion, DB_CLIENTES, PROP_TELEFONO_CLIENTE, normalizeTel, logError } from "./_notion.js";
import { withAuth } from "./_auth.js";
import { madridToday, tablaDiasProximos, parseNombreDia, proximoDiaSemana } from "./_queries.js";

const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages";
const MODEL_HAIKU = "claude-haiku-4-5-20251001";
// FIX-66b: fallback cuando Haiku duda (confidence:"low") — reintenta UNA vez
// con un modelo más capaz antes de devolver un resultado pobre a Elena.
// claude-sonnet-5 (no 4.6): más nuevo, mejor calidad y más barato en precio
// de lanzamiento que el propio 4.6 — no hay motivo para pedir el antiguo.
const MODEL_SONNET = "claude-sonnet-5";

function buildSystemPrompt(productNames, todayISO) {
  return `Eres un parser de pedidos para Vynia, una pastelería sin gluten. Dado un mensaje de WhatsApp (texto o captura de pantalla), extrae la información del pedido.

Si recibes una imagen, es una captura de pantalla de una conversación de WhatsApp. Lee el texto de la conversación y extrae el pedido.

Catálogo de productos (usa EXACTAMENTE estos nombres cuando haya match):
${productNames.join("\n")}

Tabla de los próximos días (Europe/Madrid) — usa esta EXACTA para "el viernes", "el lunes"... NO calcules tú el día de la semana, copia la fecha de aquí:
${tablaDiasProximos(todayISO)}

Responde SOLO con JSON válido, sin markdown ni explicaciones:
{
  "cliente": "nombre del cliente si se menciona, o null",
  "telefono": "teléfono si se menciona (solo dígitos), o null",
  "fecha": "YYYY-MM-DD o null si no se puede determinar",
  "dia_semana": "nombre del día en español (viernes, sabado...) SOLO si el cliente lo mencionó explícitamente, o null",
  "hora": "HH:MM o null",
  "pagado": false,
  "notas": "cualquier indicación especial, alergias, dedicatorias, etc. o null",
  "productos": [
    { "nombre": "nombre EXACTO del catálogo", "cantidad": 1 }
  ],
  "no_encontrados": ["productos mencionados que no están en el catálogo"]
}

Reglas:
- Matchea nombres de productos de forma flexible ("brownie" → "Brownie", "cookies chocolate" → "Cookies de chocolate y avellanas", "croissant" → el croissant más probable)
- Si el cliente dice "mañana", "pasado mañana", "hoy" o una fecha concreta, calcula "fecha" con la tabla de arriba y deja "dia_semana" en null
- Si el cliente dice un DÍA DE LA SEMANA ("el viernes", "para el sábado"), pon ese nombre en "dia_semana" ADEMÁS de tu mejor "fecha" — el sistema recalcula y corrige la fecha automáticamente a partir de "dia_semana", así que no hace falta que la aritmética sea perfecta
- Si no se menciona cantidad, asume 1
- Si hay conversación larga con negociación, extrae solo el pedido final/confirmado
- NO inventes productos que no están en el catálogo — ponlos en no_encontrados
- Si se menciona un nombre de persona como remitente o firma, úsalo como cliente
- En capturas de pantalla, el nombre del contacto de WhatsApp suele ser el cliente
- El teléfono es CLAVE para identificar al cliente. Extrae el número en formato XXXXXXXXX (9 dígitos, sin código de país +34, sin espacios ni guiones). Si ves un número como +34 612 345 678, devuelve "612345678"
- En capturas de WhatsApp, el número suele aparecer en la cabecera del chat o en el perfil del contacto`;
}

// Llama a Anthropic con el modelo dado y devuelve el JSON parseado (o un
// error tipado). Parametrizado en `model` para poder reintentar con Sonnet
// sin duplicar la llamada HTTP ni el parseo.
async function extraerConModelo(model, apiKey, systemPrompt, content) {
  const apiRes = await fetch(ANTHROPIC_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: 1024,
      messages: [{ role: "user", content }],
      system: systemPrompt,
    }),
  });

  if (!apiRes.ok) {
    const errBody = await apiRes.text().catch(() => "");
    return { ok: false, error: `HTTP ${apiRes.status}`, body: String(errBody).slice(0, 300) };
  }

  const apiData = await apiRes.json();
  const rawContent = apiData.content?.[0]?.text || "";
  try {
    const jsonStr = rawContent.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
    return { ok: true, parsed: JSON.parse(jsonStr) };
  } catch {
    return { ok: false, error: "respuesta no-JSON del modelo", raw: String(rawContent).slice(0, 300) };
  }
}

// Post-proceso: valida los productos del LLM contra el catálogo real y
// calcula la confianza. Puro — reusado para el intento de Haiku y el de
// Sonnet, así ambos se juzgan con la misma vara.
function evaluarContraCatalogo(parsed, catalogo) {
  const catalogSet = new Map(catalogo.map(p => [p.nombre.toLowerCase(), p.nombre]));
  const lineas = [];
  const warnings = [];

  for (const prod of (parsed.productos || [])) {
    const exactMatch = catalogSet.get(prod.nombre?.toLowerCase());
    if (exactMatch) {
      lineas.push({ nombre: exactMatch, cantidad: Math.max(1, Math.round(prod.cantidad || 1)), matched: true });
    } else {
      warnings.push(`No se encontró "${prod.nombre}" en el catálogo`);
    }
  }
  for (const nf of (parsed.no_encontrados || [])) {
    if (!warnings.some(w => w.includes(nf))) warnings.push(`No se encontró "${nf}" en el catálogo`);
  }

  const totalMentioned = (parsed.productos?.length || 0) + (parsed.no_encontrados?.length || 0);
  let confidence = "high";
  if (totalMentioned === 0) confidence = "low";
  else if (lineas.length === 0) confidence = "low";
  else if (lineas.length < totalMentioned) confidence = "medium";

  return { lineas, warnings, confidence };
}

// FIX-66: mismo principio que en el bot (classifyIntent) — el código, no el
// LLM, decide la fecha final cuando el cliente mencionó un día de la semana.
function corregirFechaPorDiaSemana(parsed, todayISO) {
  const idx = parseNombreDia(parsed?.dia_semana);
  if (idx === null) return parsed;
  const corregida = proximoDiaSemana(todayISO, idx);
  if (parsed.fecha !== corregida) {
    logError("parse_order.fecha_corregida", new Error("dia_semana no coincidía con fecha del LLM"), {
      nonBlocking: true, dia_semana: parsed.dia_semana, fecha_llm: parsed.fecha || null, fecha_corregida: corregida,
    });
  }
  return { ...parsed, fecha: corregida };
}

export async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { text, imageBase64, senderName, senderPhone } = req.body;
  const hasText = text && typeof text === "string" && text.trim().length >= 5;
  const hasImage = imageBase64 && typeof imageBase64 === "string" && imageBase64.startsWith("data:image/");
  if (!hasText && !hasImage) {
    return res.status(400).json({ error: "text (min 5 chars) or imageBase64 is required" });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "ANTHROPIC_API_KEY not configured" });
  }

  try {
    // Load product catalog (cached 5min)
    const catalogo = await loadCatalog();
    const productNames = catalogo.map(p => p.nombre);

    // Fecha de hoy en Europe/Madrid (FIX-66: antes se calculaba con new Date()
    // del runtime, que en Vercel corre en UTC — mismo patrón prohibido que
    // fmt.localISO. madridToday() es la fuente única del proyecto).
    const todayISO = madridToday();
    const systemPrompt = buildSystemPrompt(productNames, todayISO);

    // Build content array (text, image, or both)
    const content = [];
    if (hasImage) {
      const commaIdx = imageBase64.indexOf(",");
      const meta = imageBase64.slice(0, commaIdx);
      const data = imageBase64.slice(commaIdx + 1);
      const media_type = (meta.match(/data:(.*?);/) || [])[1] || "image/jpeg";
      content.push({ type: "image", source: { type: "base64", media_type, data } });
    }
    let userMessage = hasText ? text.trim() : "Analiza esta captura de WhatsApp y extrae el pedido.";
    if (senderName) userMessage += `\n\n[Remitente del mensaje: ${senderName}]`;
    if (senderPhone) userMessage += `\n[Teléfono del remitente: ${senderPhone}]`;
    content.push({ type: "text", text: userMessage });

    // Intento 1: Haiku (rápido y barato — el caso normal).
    const intentoHaiku = await extraerConModelo(MODEL_HAIKU, apiKey, systemPrompt, content);
    if (!intentoHaiku.ok) {
      logError("parse_order.anthropic_failed", new Error(intentoHaiku.error), { body: intentoHaiku.body, raw: intentoHaiku.raw });
      return res.status(502).json({ error: intentoHaiku.error === "respuesta no-JSON del modelo" ? "La IA no devolvió un formato válido" : "Error al conectar con IA" });
    }

    let parsed = intentoHaiku.parsed;
    let { lineas, warnings, confidence } = evaluarContraCatalogo(parsed, catalogo);
    let modeloUsado = MODEL_HAIKU;

    // FIX-66b: baja confianza (pocos/ningún producto reconocido) → reintento
    // automático con Sonnet, UNA vez. Si Sonnet también falla o no mejora la
    // llamada, nos quedamos con lo de Haiku (nunca rompemos la respuesta por
    // esto — es una mejora de calidad, no una dependencia dura).
    if (confidence === "low") {
      const intentoSonnet = await extraerConModelo(MODEL_SONNET, apiKey, systemPrompt, content);
      if (intentoSonnet.ok) {
        const evalSonnet = evaluarContraCatalogo(intentoSonnet.parsed, catalogo);
        parsed = intentoSonnet.parsed;
        lineas = evalSonnet.lineas;
        warnings = evalSonnet.warnings;
        confidence = evalSonnet.confidence;
        modeloUsado = MODEL_SONNET;
      } else {
        logError("parse_order.sonnet_fallback_failed", new Error(intentoSonnet.error), { nonBlocking: true, body: intentoSonnet.body, raw: intentoSonnet.raw });
      }
    }

    // FIX-66: fecha determinista si el cliente mencionó un día de la semana.
    parsed = corregirFechaPorDiaSemana(parsed, todayISO);

    // Teléfono normalizado (nacional sin prefijo de país, FIX-59) — misma regla
    // que el resto del sistema, cubre 34/0034/+34 (antes solo 34 via slice(2))
    let cleanTel = normalizeTel(parsed.telefono || senderPhone);
    if (cleanTel.length < 6) cleanTel = "";

    // Lookup client by phone in Notion
    let clienteId = null;
    let clienteNombre = parsed.cliente || senderName || null;
    let clienteExiste = false;

    if (cleanTel) {
      try {
        const search = await notion.databases.query({
          database_id: DB_CLIENTES,
          filter: { property: PROP_TELEFONO_CLIENTE, phone_number: { contains: cleanTel } },
          page_size: 5,
        });
        if (search.results.length > 0) {
          // Pick best match: prefer exact phone match
          let best = search.results[0];
          for (const r of search.results) {
            const rTel = (r.properties[PROP_TELEFONO_CLIENTE]?.phone_number || "").replace(/\D/g, "");
            if (rTel === cleanTel || rTel.endsWith(cleanTel)) { best = r; break; }
          }
          clienteId = best.id;
          const titleProp = Object.values(best.properties).find(p => p.type === "title");
          clienteNombre = titleProp ? (titleProp.title || []).map(t => t.plain_text).join("") : clienteNombre;
          clienteExiste = true;
        }
      } catch (err) {
        logError("parse_order.client_lookup_failed", err, { nonBlocking: true });
      }
    }

    return res.status(200).json({
      ok: true,
      confidence,
      modeloUsado,
      cliente: clienteNombre,
      telefono: cleanTel || null,
      clienteId,
      clienteExiste,
      fecha: parsed.fecha || null,
      hora: parsed.hora || null,
      pagado: parsed.pagado || false,
      notas: parsed.notas || null,
      lineas,
      warnings,
    });
  } catch (error) {
    logError("parse_order.failed", error);
    return res.status(500).json({ error: error.message });
  }
}

export default withAuth(handler);

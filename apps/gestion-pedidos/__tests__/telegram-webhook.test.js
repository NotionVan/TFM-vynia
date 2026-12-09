import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { normalizeName, buildSearchVariants } from "../api/_queries.js";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "api", "telegram-webhook.js"), "utf8");
const queriesSrc = readFileSync(join(here, "..", "api", "_queries.js"), "utf8");
const pedidosWriteSrc = readFileSync(join(here, "..", "api", "_pedidos-write.js"), "utf8");
// Fase 4: transporte/STT y agente analista extraídos del monolito a módulos propios
const telegramSrc = readFileSync(join(here, "..", "api", "_telegram.js"), "utf8");
const analystSrc = readFileSync(join(here, "..", "api", "_bot-analyst.js"), "utf8");

describe("busqueda de clientes accent-insensitive (bug Belén Chacón)", () => {
  it("normalizeName quita acentos, mayusculas y espacios extremos", () => {
    expect(normalizeName("Belén Chacón")).toBe("belen chacon");
    expect(normalizeName("  MARÍA José Güell ")).toBe("maria jose guell");
    expect(normalizeName(null)).toBe("");
  });

  it("buildSearchVariants genera variantes cortas sin duplicados (min 3 chars)", () => {
    const v = buildSearchVariants("belen chacon");
    expect(v).toContain("belen chacon");
    expect(v).toContain("belen");
    expect(v).toContain("bele");
    expect(v).toContain("bel");
    expect(new Set(v).size).toBe(v.length);
  });

  it("variantes de query con tilde incluyen la version sin tilde (y viceversa via prefijos)", () => {
    expect(buildSearchVariants("Belén")).toContain("belen");
    // "belen" no puede generar "belén", pero el prefijo "bel" matchea ambas en Notion
    expect(buildSearchVariants("belen")).toContain("bel");
  });

  it("searchClientesByName filtra por TODAS las palabras normalizadas y capea resultados", () => {
    expect(queriesSrc).toMatch(/targetWords\.every\(w => nombre\.includes\(w\)\)/);
    // el nombre devuelve todos los candidatos ordenados y el tope de 10 se aplica
    // al unir telefono + nombre en searchClientesByName
    expect(queriesSrc).toMatch(/async function searchClientesPorNombre[\s\S]*?return matches;/);
    expect(queriesSrc).toMatch(/return \[\.\.\.merged\.values\(\)\]\.slice\(0, 10\)/);
    expect(queriesSrc).toMatch(/byId\.size >= 200/);
  });
});

describe("memoria conversacional de corto plazo", () => {
  it("existe contexto warm por chat con TTL y poda", () => {
    expect(src).toMatch(/CONTEXT_TTL_MS = 10 \* 60 \* 1000/);
    expect(src).toMatch(/_chatContext/);
    expect(src).toMatch(/_chatContext\.size > 50/);
  });

  it("el contexto se inyecta en classifyIntent y en el agente analista", () => {
    expect(src).toMatch(/classifyIntent\(text\.slice\(0, 2000\), catalog\.map\(c => c\.nombre\), imageBase64, contextText\)/);
    expect(src).toMatch(/Contexto de la conversacion:\\n\$\{contextText\}/);
  });

  it("cada respuesta del bot actualiza el contexto (helper reply)", () => {
    // FIX-63: en fotos sin caption se guarda "(captura de pedido)" en vez de vacío
    expect(src).toMatch(/setChatContext\(chatId, text \|\| \(imageBase64 \? "\(captura de pedido\)" : ""\), t\)/);
  });
});

describe("telegram-webhook — contratos de seguridad", () => {
  it("verifica el secret token de Telegram con comparacion timing-safe", () => {
    expect(src).toMatch(/x-telegram-bot-api-secret-token/);
    expect(src).toMatch(/timingSafeEqual/);
    expect(src).toMatch(/TELEGRAM_WEBHOOK_SECRET/);
  });

  it("tiene allow-list de grupo y usuarios (grupo Vynia — Alertas)", () => {
    // el id del grupo VynIA vive en _telegram.js (VYNIA_GROUP_ID) y el webhook lo deriva de ahi
    expect(src).toMatch(/ALLOWED_GROUP_ID = VYNIA_GROUP_ID/);
    expect(telegramSrc).toMatch(/VYNIA_GROUP_ID = -1009000000001/);
    expect(src).toMatch(/ALLOWED_USER_IDS = Object\.values\(TG_USERS\)/); // FIX-86: derivada, no literal
    expect(src).not.toMatch(/900000033/); // el id que no estaba dado de alta en ningun sitio
    expect(src).toMatch(/isChatAllowed/);
  });

  it("los callback_query tambien pasan por la allow-list", () => {
    expect(src).toMatch(/isChatAllowed\(chat, cb\.from\)/);
  });

  it("la ruta de setup usa auth dual y registra callback_query en allowed_updates", () => {
    expect(src).toMatch(/setup === "1"/);
    expect(src).toMatch(/CRON_SECRET/);
    expect(src).toMatch(/verifyAuth\(req\)/);
    expect(src).toMatch(/"callback_query"/);
  });

  it("devuelve 200 en errores internos (evita tormenta de reintentos de Telegram)", () => {
    expect(src).toMatch(/res\.status\(200\)\.json\(\{ ok: false \}\)/);
  });

  it("la creacion de pedido requiere confirmacion (boton inline + fallback reply OK)", () => {
    expect(src).toMatch(/decodeRefFromText/);
    expect(src).toMatch(/reply_to_message/);
    expect(src).toMatch(/callback_data: "ok"/);
    expect(src).toMatch(/callback_data: "no"/);
  });

  it("cambio de estado usa dual-write compartido (Fase 3: _pedidos-write) y confirma con boton", () => {
    expect(src).toMatch(/cambiarEstadoDualWrite/);
    expect(pedidosWriteSrc).toMatch(/"Recogido": \{ checkbox: nuevoEstado === "Recogido" \}/);
    expect(pedidosWriteSrc).toMatch(/"No acude": \{ checkbox: nuevoEstado === "No acude" \}/);
    expect(pedidosWriteSrc).toMatch(/"Incidencia": \{ checkbox: nuevoEstado === "Incidencia" \}/);
    expect(src).toMatch(/est\|\$\{num\}\|\$\{estado\}/);
  });

  it("soporta fotos (vision) con limite de tamaño", () => {
    expect(src).toMatch(/msg\.photo/);
    expect(src).toMatch(/imageBase64/);
    expect(src).toMatch(/4\.5 \* 1024 \* 1024/);
    expect(src).toMatch(/type: "image", source: \{ type: "base64"/);
  });

  it("respeta reglas del proyecto: PROP_UNIDADES (helper), delay anti-race 800ms, fechas Europe/Madrid", () => {
    expect(pedidosWriteSrc).toMatch(/PROP_UNIDADES/);       // el batch vive en _pedidos-write.js
    expect(pedidosWriteSrc).not.toMatch(/"Unidades "/);
    expect(src).toMatch(/delay\(800\)/);                    // anti-race sigue en el webhook antes del batch
    expect(queriesSrc).toMatch(/Europe\/Madrid/);
  });

  it("usa Groq Whisper para STT con limite de duracion de audio", () => {
    expect(telegramSrc).toMatch(/api\.groq\.com\/openai\/v1\/audio\/transcriptions/);
    expect(telegramSrc).toMatch(/whisper-large-v3-turbo/);
    expect(src).toMatch(/voice\.duration > 120/); // el límite se aplica en el controller
  });

  it("invalida cache de pedidos tras escrituras (crear, estado, pagado) — en el helper compartido", () => {
    const count = (pedidosWriteSrc.match(/deleteCachedPrefix\("pedidos:"\)/g) || []).length;
    expect(count).toBeGreaterThanOrEqual(3); // createRegistrosBatch + cambiarEstadoDualWrite + marcarPagado
  });
});

describe("telegram-webhook — agente analista (consulta_libre)", () => {
  it("define las 5 herramientas de solo-lectura", () => {
    for (const t of ["buscar_cliente", "pedidos_de_cliente", "resumen_pedidos_rango", "ventas_productos_rango", "detalle_pedido"]) {
      expect(analystSrc).toContain(`name: "${t}"`);
    }
  });

  it("el loop de tool-use esta acotado (max 5 iteraciones) y con caps de payload", () => {
    expect(analystSrc).toMatch(/iter < 5/);
    expect(analystSrc).toMatch(/\.slice\(0, 12000\)/);
    expect(analystSrc).toMatch(/productos\.slice\(0, 40\)/);
  });

  it("consulta_libre se enruta al agente y los errores de tool no rompen el loop", () => {
    expect(src).toMatch(/accion === "consulta_libre"/);
    expect(src).toMatch(/runAnalystAgent/); // importado de _bot-analyst.js
    expect(analystSrc).toMatch(/result = \{ error:/);
  });

  it("el system prompt prohibe inventar cifras y fija la fecha de Madrid", () => {
    expect(analystSrc).toMatch(/NUNCA inventes cifras/);
    expect(analystSrc).toMatch(/runAnalystAgent[\s\S]*madridToday\(\)/);
  });

  it("las queries analiticas usan las constantes trampa de _notion (espacios trailing centralizados)", () => {
    expect(queriesSrc).toMatch(/PROP_FECHA_ENTREGA_ROLLUP/);
    // FIX-69: la fórmula "Importe " ya no se lee a pelo — el importe de registro
    // pasa por makeImporteResolver (cascada fórmula → Unidades × Precio catálogo)
    expect(queriesSrc).toMatch(/makeImporteResolver/);
    expect(queriesSrc).toMatch(/PROP_IMPORTE_ROLLUP/);
    expect(queriesSrc).not.toMatch(/property: "Fecha Entrega "/);
  });

  it("pedidos_de_cliente devuelve desglose por año calculado en codigo (no inferido)", () => {
    expect(queriesSrc).toMatch(/porAño\[año\]\.pedidos\+\+/);
    expect(queriesSrc).toMatch(/primerPedido/);
    expect(queriesSrc).toMatch(/ultimoPedido/);
    expect(analystSrc).toMatch(/desglose por año \(porAño/);
  });
});

describe("telegram-webhook — codificacion de refs", () => {
  const REF_PREFIX = "ref:";
  const encodeRef = ref => Buffer.from(JSON.stringify(ref), "utf8").toString("base64url");
  const decodeRefFromText = text => {
    const line = (text || "").split("\n").find(l => l.trim().startsWith(REF_PREFIX));
    if (!line) return null;
    try {
      return JSON.parse(Buffer.from(line.trim().slice(REF_PREFIX.length), "base64url").toString("utf8"));
    } catch { return null; }
  };

  it("roundtrip encode → decode preserva el pedido", () => {
    const ref = { cliente: "María García", fecha: "2026-07-05", hora: "10:30", pagado: true, lineas: [{ nombre: "Brownie", cantidad: 2 }] };
    const text = `Confirmar pedido\n· 2x Brownie\n\nref:${encodeRef(ref)}`;
    expect(decodeRefFromText(text)).toEqual(ref);
  });

  it("devuelve null si no hay linea ref o esta corrupta", () => {
    expect(decodeRefFromText("hola sin ref")).toBeNull();
    expect(decodeRefFromText("ref:%%%corrupto%%%")).toBeNull();
    expect(decodeRefFromText(null)).toBeNull();
  });

  it("soporta acentos y caracteres especiales (utf8)", () => {
    const ref = { cliente: "Ñoño Pérez-Güell", notas: "sin azúcar ✓", lineas: [] };
    expect(decodeRefFromText(`x\nref:${encodeRef(ref)}`)).toEqual(ref);
  });
});

describe("FIX-54: propiedad Teléfono de BD Clientes lleva tilde", () => {
  it("findOrCreateCliente (Fase 3: en _pedidos-write) escribe via PROP_TELEFONO_CLIENTE, no literal", () => {
    expect(pedidosWriteSrc).toMatch(/props\[PROP_TELEFONO_CLIENTE\] = \{ phone_number: nat \}/); // FIX-59: teléfono canónico (nat)
    expect(pedidosWriteSrc).not.toMatch(/props\["Tel[eé]fono"\]/);
    expect(src).not.toMatch(/async function findOrCreateCliente/); // ya no hay copia local en el webhook
  });

  it("searchClientesByName lee via PROP_TELEFONO_CLIENTE (sin dual-read: nombre verificado contra la BD)", () => {
    expect(queriesSrc).toMatch(/c\.properties\[PROP_TELEFONO_CLIENTE\]\?\.phone_number/);
    expect(queriesSrc).not.toMatch(/\|\| c\.properties\["Telefono"\]/);
  });
});

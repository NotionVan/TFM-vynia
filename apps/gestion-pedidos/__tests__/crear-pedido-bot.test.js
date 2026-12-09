import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Tests de COMPORTAMIENTO de handleCrearPedidoIntent (FIX-62/63) ───
// Reproducen el escenario REAL del screenshot (2026-07-06): captura de WhatsApp
// con "+34 600 00 00 01" en la cabecera y "10 chapatas y 5 bollitos", sin
// nombre de cliente y sin fecha. Antes del fix el flujo moría dos veces.

const q = vi.hoisted(() => ({
  queryClienteByTelefono: vi.fn(),
  resolveClienteExistente: vi.fn(),
}));
vi.mock("../api/_queries.js", async (importOriginal) => {
  const real = await importOriginal();
  // FEAT-98: la pregunta de fecha lee la BD Horario y la de cliente busca
  // fichas parecidas — mockeadas para que ningún test salga a la red.
  return {
    ...real, queryClienteByTelefono: q.queryClienteByTelefono, resolveClienteExistente: q.resolveClienteExistente,
    queryHorarioSemana: async () => null, searchClientesByName: async () => [],
  };
});

const { handleCrearPedidoIntent, matchCatalogo } = await import("../api/telegram-webhook.js");

const CATALOG = [
  { nombre: "Chapata", precio: 1.7 },
  { nombre: "Bollitos", precio: 1.5 },
  { nombre: "Bollo Adolescente", precio: 1.7 },
  { nombre: "Hogaza rústica", precio: 4.5 },
];

function harness() {
  const replies = [];
  const pendings = [];
  return {
    reply: async (t, kb) => { replies.push({ t, kb }); },
    setPending: (p) => { pendings.push(p); },
    replies, pendings,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("matchCatalogo — matching tolerante (FIX-63a)", () => {
  it("exacto, case-insensitive y con acentos", () => {
    expect(matchCatalogo("chapata", CATALOG)).toBe("Chapata");
    expect(matchCatalogo("hogaza rustica", CATALOG)).toBe("Hogaza rústica");
  });
  it("plural del cliente → singular del catálogo (chapatas → Chapata)", () => {
    expect(matchCatalogo("chapatas", CATALOG)).toBe("Chapata");
  });
  it("singular del cliente → plural del catálogo (bollito → Bollitos)", () => {
    expect(matchCatalogo("bollito", CATALOG)).toBe("Bollitos");
  });
  it("desconocido → null", () => {
    expect(matchCatalogo("tarta unicornio", CATALOG)).toBeNull();
  });
});

// FIX-71/72 (reportes de Elena vía /fallo, VYNIA-GESTION-PEDIDOS-B/C,
// 17-ago-2026): alias coloquiales explícitos + no colapsar productos distintos.
describe("matchCatalogo — alias coloquiales y anti-colisión (FIX-71/72)", () => {
  it('"mollete" (palabra literal de Elena) → Chapata', () => {
    expect(matchCatalogo("mollete", CATALOG)).toBe("Chapata");
  });
  it('"molletes" (plural) → Chapata', () => {
    expect(matchCatalogo("molletes", CATALOG)).toBe("Chapata");
  });
  it('MOLLETE en mayúsculas / con espacios → Chapata (case + normalizeName)', () => {
    expect(matchCatalogo("  MOLLETE  ", CATALOG)).toBe("Chapata");
  });
  it('"bollo" (palabra literal de Elena) → Bollo Adolescente, NUNCA Bollitos', () => {
    expect(matchCatalogo("bollo", CATALOG)).toBe("Bollo Adolescente");
  });
  it('"bollito" sigue resolviendo a Bollitos (regresión — no lo rompe el alias de "bollo")', () => {
    expect(matchCatalogo("bollito", CATALOG)).toBe("Bollitos");
  });
  it('"bollitos" (plural exacto de catálogo) sigue siendo Bollitos', () => {
    expect(matchCatalogo("bollitos", CATALOG)).toBe("Bollitos");
  });
});

// VYNIA-GESTION-PEDIDOS-M (reporte de Elena vía /fallo, 2026-09-07): "no
// reconoce en el catálogo de productos la hogaza de miel y semillas". El
// catálogo REAL de Notion (leído 2026-09-09) tiene "Hogaza Pan de miel y
// semillas" (6 €) y "1 kg Hogaza Miel y semillas" (12 €) — nadie dice "hogaza
// PAN de miel y semillas", así que el literal de la clienta no casaba ni con el
// exacto ni con el stem y el bot pedía aclaración siempre. El catálogo real
// tiene ADEMÁS "Bollitos miel y semillas", que es el que hace de este caso una
// prueba de verdad: la capa nueva no puede limitarse a "casa lo que se parezca".
const CATALOG_MIEL = [
  { nombre: "Hogaza Pan de miel y semillas", precio: 6 },
  { nombre: "1 kg Hogaza Miel y semillas", precio: 12 },
  { nombre: "Hogaza rústica", precio: 6 },
  { nombre: "1 kg Hogaza rústica", precio: 12 },
  { nombre: "Bollitos miel y semillas", precio: 1.5 },
  { nombre: "Pan de molde con semillas 1/2", precio: 6.5 },
  { nombre: "Chapata", precio: 1.7 },
];

describe("matchCatalogo — palabras del cliente vs nombre del catálogo (VYNIA-GESTION-PEDIDOS-M)", () => {
  it('"hogaza de miel y semillas" (literal de Elena) → Hogaza Pan de miel y semillas', () => {
    expect(matchCatalogo("hogaza de miel y semillas", CATALOG_MIEL)).toBe("Hogaza Pan de miel y semillas");
  });
  it('"hogaza miel y semillas" (sin el "de") → el mismo producto', () => {
    expect(matchCatalogo("hogaza miel y semillas", CATALOG_MIEL)).toBe("Hogaza Pan de miel y semillas");
  });
  it("mayúsculas y acentos no importan", () => {
    expect(matchCatalogo("  Hogaza de Miel y Semillas ", CATALOG_MIEL)).toBe("Hogaza Pan de miel y semillas");
  });
  it('"pan de miel y semillas" (como está escrito en el catálogo, sin "hogaza") → el mismo producto', () => {
    expect(matchCatalogo("pan de miel y semillas", CATALOG_MIEL)).toBe("Hogaza Pan de miel y semillas");
  });
  it("sin mencionar kilo elige la NORMAL, no la de 1 kg (regla de negocio de FIX-67)", () => {
    expect(matchCatalogo("hogaza de miel y semillas", CATALOG_MIEL)).not.toMatch(/kg/i);
  });
  it('si la clienta SÍ dice kilo → la de 1 kg', () => {
    expect(matchCatalogo("hogaza de miel y semillas de 1 kg", CATALOG_MIEL)).toBe("1 kg Hogaza Miel y semillas");
  });
  it('"bollitos de miel y semillas" → los Bollitos, nunca la hogaza', () => {
    expect(matchCatalogo("bollitos de miel y semillas", CATALOG_MIEL)).toBe("Bollitos miel y semillas");
  });
  it('"miel y semillas" a secas es ambiguo (hogaza vs bollitos) → null, se pregunta', () => {
    expect(matchCatalogo("miel y semillas", CATALOG_MIEL)).toBeNull();
  });
  it('"hogaza" a secas es ambiguo (rústica vs miel) → null, se pregunta', () => {
    expect(matchCatalogo("hogaza", CATALOG_MIEL)).toBeNull();
  });
  it('"pan" a secas no adivina ningún pan concreto → null', () => {
    expect(matchCatalogo("pan", CATALOG_MIEL)).toBeNull();
  });
  it("un producto que no existe sigue sin existir → null", () => {
    expect(matchCatalogo("hogaza de trigo sarraceno", CATALOG_MIEL)).toBeNull();
  });
  it("cada nombre del catálogo se resuelve a sí mismo (sin regresiones)", () => {
    for (const p of CATALOG_MIEL) expect(matchCatalogo(p.nombre, CATALOG_MIEL)).toBe(p.nombre);
  });
});

describe("handleCrearPedidoIntent — la hogaza de miel y semillas (VYNIA-GESTION-PEDIDOS-M)", () => {
  it("confirma el pedido con el producto del catálogo en vez de pedir aclaración", async () => {
    q.resolveClienteExistente.mockResolvedValueOnce({ id: "c1", nombre: "Marina", telefono: null, matchedBy: "nombre" });
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: "Marina", telefono: null, fecha: "2026-09-12",
      lineas: [{ nombre: "hogaza de miel y semillas", cantidad: 2 }],
    }, CATALOG_MIEL, h.setPending, "2 hogazas de miel y semillas para el sábado");
    const msg = h.replies[0].t;
    expect(msg).toContain("Confirmar pedido");
    expect(msg).toContain("2x Hogaza Pan de miel y semillas");
    expect(msg).not.toContain("no reconozco en el catálogo");
    expect(msg).not.toMatch(/1 kg/i); // la de 6 €, no la de 12 €
  });

  it("pedido mixto: la hogaza de miel ya no bloquea al resto del pedido", async () => {
    q.resolveClienteExistente.mockResolvedValueOnce({ id: "c1", nombre: "Luis", telefono: null, matchedBy: "nombre" });
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: "Luis", telefono: null, fecha: "2026-09-12",
      lineas: [{ nombre: "hogaza de miel y semillas", cantidad: 1 }, { nombre: "chapatas", cantidad: 4 }],
    }, CATALOG_MIEL, h.setPending, "una hogaza de miel y semillas y 4 chapatas");
    const msg = h.replies[0].t;
    expect(msg).toContain("1x Hogaza Pan de miel y semillas");
    expect(msg).toContain("4x Chapata");
    expect(msg).not.toContain("no reconozco en el catálogo");
  });

  it('si la clienta dice el kilo, el pedido sale con la de 1 kg', async () => {
    q.resolveClienteExistente.mockResolvedValueOnce({ id: "c1", nombre: "Rosa", telefono: null, matchedBy: "nombre" });
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: "Rosa", telefono: null, fecha: "2026-09-12",
      lineas: [{ nombre: "hogaza de miel y semillas de 1 kg", cantidad: 1 }],
    }, CATALOG_MIEL, h.setPending, "una hogaza de miel y semillas de 1 kg");
    expect(h.replies[0].t).toContain("1x 1 kg Hogaza Miel y semillas");
  });

  it('"miel y semillas" a secas sigue preguntando (hogaza o bollitos), no adivina', async () => {
    q.resolveClienteExistente.mockReset(); // no llega a resolver cliente: se corta antes
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: "2026-09-12",
      lineas: [{ nombre: "miel y semillas", cantidad: 1 }],
    }, CATALOG_MIEL, h.setPending, "1 de miel y semillas");
    expect(h.replies[0].t).toContain("no reconozco en el catálogo");
    expect(q.resolveClienteExistente).not.toHaveBeenCalled();
  });
});

describe("handleCrearPedidoIntent — escenario del screenshot", () => {
  const INTENT_FOTO = {
    accion: "crear_pedido", cliente: null, telefono: "600000001", fecha: null,
    lineas: [{ nombre: "chapatas", cantidad: 10 }, { nombre: "bollitos", cantidad: "5" }],
  };

  it("captura sin nombre: resuelve cliente por teléfono, pregunta la FECHA con ECO y ref parcial", async () => {
    q.queryClienteByTelefono.mockResolvedValueOnce({ id: "c1", nombre: "Marina Cabrera", telefono: "600000001" });
    const h = harness();
    await handleCrearPedidoIntent(h.reply, { ...INTENT_FOTO }, CATALOG, h.setPending);

    expect(h.replies.length).toBe(1);
    const msg = h.replies[0].t;
    expect(msg).toContain("10x Chapata");        // plural matcheado a canónico
    expect(msg).toContain("5x Bollitos");        // cantidad "5" (string) coercionada
    expect(msg).toContain("Marina Cabrera");     // cliente resuelto por teléfono
    expect(msg).toContain("fecha");              // pregunta lo que falta
    expect(msg).toContain("pedidos.example.com/r/"); // ref PARCIAL oculto para el merge
    // pending guardado con el estado extraído
    expect(h.pendings.length).toBe(1);
    expect(h.pendings[0]).toMatchObject({ _p: 1, cliente: "Marina Cabrera", telefono: "600000001" });
    expect(h.pendings[0].lineas).toEqual([{ nombre: "Chapata", cantidad: 10 }, { nombre: "Bollitos", cantidad: 5 }]);
  });

  it("teléfono sin match: pide el NOMBRE sin culpar a los productos, conserva lo extraído", async () => {
    q.queryClienteByTelefono.mockResolvedValueOnce(null);
    const h = harness();
    await handleCrearPedidoIntent(h.reply, { ...INTENT_FOTO }, CATALOG, h.setPending);
    const msg = h.replies[0].t;
    expect(msg).toContain("no encuentro ningún cliente");
    expect(msg).toContain("nombre");
    expect(msg).toContain("10x Chapata");         // eco: lo extraído no se pierde
    expect(h.pendings[0]).toMatchObject({ _p: 1, telefono: "600000001" });
  });

  it("productos desconocidos: los NOMBRA (antes se descartaban en silencio y el error culpaba al teléfono)", async () => {
    q.queryClienteByTelefono.mockResolvedValueOnce({ id: "c1", nombre: "Marina" });
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: null, telefono: "600000001", fecha: "2026-07-08",
      lineas: [{ nombre: "tarta unicornio", cantidad: 2 }],
    }, CATALOG, h.setPending);
    const msg = h.replies[0].t;
    expect(msg).toContain("no reconozco en el catálogo");
    expect(msg).toContain("tarta unicornio");
    expect(msg).not.toContain("no encuentro ningún cliente"); // el cliente SÍ se resolvió
  });

  it("pedido COMPLETO → resumen de confirmación con botones y limpia el pending", async () => {
    q.queryClienteByTelefono.mockResolvedValueOnce({ id: "c1", nombre: "Marina Cabrera", telefono: "600000001" });
    q.resolveClienteExistente.mockResolvedValueOnce({ id: "c1", nombre: "Marina Cabrera", telefono: "600000001", matchedBy: "telefono" });
    const h = harness();
    await handleCrearPedidoIntent(h.reply, { ...INTENT_FOTO, fecha: "2026-07-08" }, CATALOG, h.setPending);
    const { t: msg, kb } = h.replies[0];
    expect(msg).toContain("Confirmar pedido");
    expect(msg).toContain("Marina Cabrera");
    expect(msg).toContain("2026-07-08");
    expect(kb).toBeTruthy();                       // botones ✅/❌
    expect(h.pendings).toEqual([null]);            // pending limpiado
  });
});

// FIX-71/72 end-to-end: el pedido se crea con el producto CORRECTO cuando el
// cliente usa una palabra coloquial ("mollete") o cuando confunde dos productos
// distintos ("bollo" vs "bollito") en el texto ya extraído por el modelo.
describe("handleCrearPedidoIntent — alias coloquiales y productos distintos (FIX-71/72)", () => {
  it('captura con "mollete" (Elena, VYNIA-GESTION-PEDIDOS-B) → confirma con Chapata', async () => {
    q.resolveClienteExistente.mockResolvedValueOnce({ id: "c1", nombre: "Pepe", telefono: null, matchedBy: "nombre" });
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: "Pepe", telefono: null, fecha: "2026-08-20",
      lineas: [{ nombre: "mollete", cantidad: 3 }],
    }, CATALOG, h.setPending);
    const msg = h.replies[0].t;
    expect(msg).toContain("Confirmar pedido");
    expect(msg).toContain("3x Chapata");
    expect(msg).not.toContain("mollete");
  });

  it('texto con "bollo" (Elena, VYNIA-GESTION-PEDIDOS-C) → confirma con Bollo Adolescente, no con Bollitos', async () => {
    q.resolveClienteExistente.mockResolvedValueOnce({ id: "c1", nombre: "Ana", telefono: null, matchedBy: "nombre" });
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: "Ana", telefono: null, fecha: "2026-08-20",
      lineas: [{ nombre: "bollo", cantidad: 2 }],
    }, CATALOG, h.setPending);
    const msg = h.replies[0].t;
    expect(msg).toContain("Confirmar pedido");
    expect(msg).toContain("2x Bollo Adolescente");
    expect(msg).not.toMatch(/\bBollitos\b/);
  });

  it('pedido mixto "2 molletes y 3 bollos" → Chapata + Bollo Adolescente, ninguno se pierde ni se confunde', async () => {
    q.resolveClienteExistente.mockResolvedValueOnce({ id: "c1", nombre: "Luis", telefono: null, matchedBy: "nombre" });
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: "Luis", telefono: null, fecha: "2026-08-20",
      lineas: [{ nombre: "molletes", cantidad: 2 }, { nombre: "bollo", cantidad: 3 }],
    }, CATALOG, h.setPending);
    const msg = h.replies[0].t;
    expect(msg).toContain("2x Chapata");
    expect(msg).toContain("3x Bollo Adolescente");
  });

  it('producto realmente ambiguo/desconocido → pide aclaración en vez de adivinar', async () => {
    q.resolveClienteExistente.mockResolvedValueOnce(null);
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: "Rosa", telefono: null, fecha: "2026-08-20",
      lineas: [{ nombre: "cruasan de mantequilla", cantidad: 4 }],
    }, CATALOG, h.setPending);
    const msg = h.replies[0].t;
    expect(msg).toContain("no reconozco en el catálogo");
    expect(msg).toContain("cruasan de mantequilla");
  });
});

// VYNIA-GESTION-PEDIDOS-J (reporte de Elena vía /fallo, 2026-09-01): una
// captura de WhatsApp con DOS productos — "una hogaza de trigo sarraceno" y
// "7 bollitos" — creaba el pedido SOLO con los bollitos; la hogaza
// desaparecía sin ningún aviso. Dos causas posibles descubiertas en el
// código, ambas silenciosas: (1) un producto que no matchea el catálogo se
// descartaba sin más cuando YA había alguna línea buena (el gate solo
// preguntaba si TODAS las líneas fallaban); (2) una cantidad no numérica
// (el modelo devolviendo la palabra "una" en vez de 1, típico de un artículo
// singular) hacía `continue` en resolverLineas ANTES de intentar el match de
// catálogo — ni "ok" ni "desconocidos", invisible del todo. Ambas se
// verifican aquí por comportamiento, sin mockear resolverLineas (no está
// exportada a propósito — el contrato es el mensaje que ve Elena).
describe("handleCrearPedidoIntent — ninguna línea se pierde en silencio (VYNIA-GESTION-PEDIDOS-J)", () => {
  it('producto que no está en el catálogo ("hogaza de trigo sarraceno") + producto válido → NO confirma solo, avisa y conserva el válido', async () => {
    q.resolveClienteExistente.mockReset();
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-05",
      lineas: [{ nombre: "hogaza de trigo sarraceno", cantidad: 1 }, { nombre: "bollitos", cantidad: 7 }],
    }, CATALOG, h.setPending);
    const msg = h.replies[0].t;
    expect(msg).not.toContain("Confirmar pedido");     // no se crea el pedido incompleto sin más
    expect(msg).toContain("no reconozco en el catálogo");
    expect(msg).toContain("hogaza de trigo sarraceno"); // el producto perdido, ahora NOMBRADO
    expect(msg).toContain("7x Bollitos");                // eco: lo que sí se reconoció no se pierde
    expect(h.pendings[0].lineas).toEqual([{ nombre: "Bollitos", cantidad: 7 }]);
  });

  it('cantidad no numérica ("una" en vez de 1) + producto con cantidad numérica → la línea de cantidad rota se avisa, no desaparece', async () => {
    q.resolveClienteExistente.mockReset();
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-05",
      lineas: [{ nombre: "hogaza rústica", cantidad: "una" }, { nombre: "bollitos", cantidad: 7 }],
    }, CATALOG, h.setPending);
    const { t: msg, kb } = h.replies[0];
    expect(msg).not.toContain("Confirmar pedido");
    // FEAT-98: el producto SÍ existe — lo que falta es la cantidad, y ahora se
    // dice así (antes: «no reconozco en el catálogo: hogaza rústica», engañoso)
    // y se pregunta con botones 1-6. Lo que no cambia: la línea no desaparece.
    expect(msg).toContain("la <b>cantidad</b> de <i>Hogaza rústica</i>");
    expect(msg).toContain("leí «una»");
    expect(msg).toContain("7x Bollitos");
    expect(kb.flat().map(b => b.callback_data)).toContain("bq|1");
    expect(h.pendings[0].lineas).toEqual([{ nombre: "Bollitos", cantidad: 7 }]);
    expect(h.pendings[0]._u).toEqual([{ t: "hogaza rústica", c: null, cr: "una", m: "Hogaza rústica" }]);
  });

  it("pedido con TODAS las líneas válidas sigue confirmando directo (sin regresión)", async () => {
    q.resolveClienteExistente.mockReset();
    q.resolveClienteExistente.mockResolvedValueOnce({ id: "c1", nombre: "Marta Conde", telefono: null, matchedBy: "nombre" });
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: "Marta Conde", telefono: null, fecha: "2026-09-05",
      lineas: [{ nombre: "hogaza rústica", cantidad: 1 }, { nombre: "bollitos", cantidad: 7 }],
    }, CATALOG, h.setPending);
    const msg = h.replies[0].t;
    expect(msg).toContain("Confirmar pedido");
    expect(msg).toContain("1x Hogaza rústica");
    expect(msg).toContain("7x Bollitos");
  });
});

// VYNIA-GESTION-PEDIDOS-E (reporte de Elena vía /fallo, 2026-08-23): un
// pedido salió a nombre de un cliente que no coincide con el teléfono. Causa:
// resolveClienteExistente matcheaba por NOMBRE y reusaba la ficha SIN mirar si
// el teléfono guardado era el mismo — dos personas reales con el mismo nombre
// colapsaban en la ficha equivocada. Ahora la confirmación del bot avisa ANTES
// de crear el pedido, y findOrCreateCliente crea una ficha nueva en vez de
// fusionar (test de comportamiento en pedidos-write.test.js).
describe("mostrarConfirmacionPedido — aviso de teléfono en conflicto (VYNIA-GESTION-PEDIDOS-E)", () => {
  it("nombre coincide pero el teléfono guardado es DISTINTO → avisa y NO da por sentado que es la misma persona", async () => {
    // mockReset (no solo clear): un mockResolvedValueOnce no consumido en un
    // test anterior (resolveClienteExistente solo se llama si el flujo llega
    // a mostrarConfirmacionPedido) queda en cola para la siguiente llamada real.
    q.resolveClienteExistente.mockReset();
    q.resolveClienteExistente.mockResolvedValueOnce({
      id: "c-otra-persona", nombre: "Maria Garcia", telefono: "611222333", matchedBy: "nombre", telefonoConflicto: true,
    });
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: "Maria Garcia", telefono: "699888777", fecha: "2026-08-25",
      lineas: [{ nombre: "chapata", cantidad: 1 }],
    }, CATALOG, h.setPending);
    const msg = h.replies[0].t;
    expect(msg).toContain("Confirmar pedido");
    expect(msg).toContain("⚠️");
    expect(msg).toContain("611222333");     // el teléfono YA guardado de la ficha con ese nombre
    expect(msg).toContain("699888777");     // el teléfono REAL de este pedido
    expect(msg).toContain("ficha NUEVA");
  });

  it("nombre coincide y el teléfono SÍ coincide → sin aviso, flujo normal", async () => {
    q.resolveClienteExistente.mockReset();
    q.resolveClienteExistente.mockResolvedValueOnce({
      id: "c1", nombre: "Pepe Ruiz", telefono: "611222333", matchedBy: "nombre",
    });
    const h = harness();
    await handleCrearPedidoIntent(h.reply, {
      accion: "crear_pedido", cliente: "Pepe Ruiz", telefono: "611222333", fecha: "2026-08-25",
      lineas: [{ nombre: "chapata", cantidad: 1 }],
    }, CATALOG, h.setPending);
    const msg = h.replies[0].t;
    expect(msg).not.toContain("⚠️");
    expect(msg).toContain("cliente existente");
  });
});

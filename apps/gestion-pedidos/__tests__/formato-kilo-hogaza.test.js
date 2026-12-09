import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

// ─── FIX-67: "hogaza" sin decir kilo es SIEMPRE la normal, nunca la de 1 kg ───
//
// Petición de Elena (2026-07-18): el bot creaba pedidos con "1 kg Hogaza
// rústica" (11€) cuando la clienta había pedido "una hogaza rústica" (5,50€).
// La corrección es DETERMINISTA en código (no solo prompt) — filosofía FIX-66.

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

const { mencionaKilo, formatoNormalDe } = await import("../api/_queries.js");
const { handleCrearPedidoIntent } = await import("../api/telegram-webhook.js");

// Catálogo real (extracto de constants/catalogo.js)
const CATALOG = [
  { nombre: "Hogaza rústica", precio: 5.5 },
  { nombre: "Hogaza Pan de miel y semillas", precio: 5.5 },
  { nombre: "1 kg Hogaza rústica", precio: 11 },
  { nombre: "1 kg Hogaza Miel y semillas", precio: 11 },
  { nombre: "Chapata", precio: 1.7 },
];

function harness() {
  const replies = [], pendings = [];
  return {
    reply: async (t, kb) => { replies.push({ t, kb }); },
    setPending: (p) => { pendings.push(p); },
    replies, pendings,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("mencionaKilo — ¿el cliente pidió kilo de verdad?", () => {
  it("detecta las formas reales de pedir kilo", () => {
    expect(mencionaKilo("1 kg de hogaza")).toBe(true);
    expect(mencionaKilo("1kg hogaza rústica")).toBe(true);
    expect(mencionaKilo("un kilo de hogaza")).toBe(true);
    expect(mencionaKilo("2 kilos de pan")).toBe(true);
    expect(mencionaKilo("medio kilogramo")).toBe(true);
    expect(mencionaKilo("quiero una hogaza de KG")).toBe(true);
  });
  it("NO dispara con un pedido normal", () => {
    expect(mencionaKilo("una hogaza rústica")).toBe(false);
    expect(mencionaKilo("2 hogazas de miel y semillas para el viernes")).toBe(false);
    expect(mencionaKilo("")).toBe(false);
    expect(mencionaKilo(null)).toBe(false);
    expect(mencionaKilo(undefined)).toBe(false);
  });
});

describe("formatoNormalDe — equivalente normal del producto de 1 kg", () => {
  it("1 kg Hogaza rústica → Hogaza rústica", () => {
    expect(formatoNormalDe("1 kg Hogaza rústica", CATALOG)).toBe("Hogaza rústica");
  });
  it("1 kg Hogaza Miel y semillas → Hogaza Pan de miel y semillas (nombres NO simétricos)", () => {
    expect(formatoNormalDe("1 kg Hogaza Miel y semillas", CATALOG)).toBe("Hogaza Pan de miel y semillas");
  });
  it("un producto que ya es normal se queda igual", () => {
    expect(formatoNormalDe("Hogaza rústica", CATALOG)).toBe("Hogaza rústica");
    expect(formatoNormalDe("Chapata", CATALOG)).toBe("Chapata");
  });
  it("sin equivalente en el catálogo devuelve el original (no inventa producto)", () => {
    expect(formatoNormalDe("1 kg Hogaza rústica", [{ nombre: "Chapata" }])).toBe("1 kg Hogaza rústica");
    expect(formatoNormalDe("1 kg Hogaza rústica", [])).toBe("1 kg Hogaza rústica");
  });
  it("defensivo con null/vacío", () => {
    expect(formatoNormalDe(null, CATALOG)).toBeNull();
    expect(formatoNormalDe("", CATALOG)).toBe("");
  });
  it("NUNCA elige otra variedad: rústica no se convierte en miel", () => {
    expect(formatoNormalDe("1 kg Hogaza rústica", CATALOG)).not.toContain("miel");
  });
});

describe("handleCrearPedidoIntent — la hogaza cara deja de colarse", () => {
  const base = { accion: "crear_pedido", cliente: "Ana", fecha: "2026-07-24" };
  beforeEach(() => q.resolveClienteExistente.mockResolvedValue({ nombre: "Ana", telefono: "600111222" }));

  it("cliente pide 'una hogaza rústica' y el modelo propone la de 1 kg → se corrige a la normal", async () => {
    const h = harness();
    await handleCrearPedidoIntent(
      h.reply,
      { ...base, lineas: [{ nombre: "1 kg Hogaza rústica", cantidad: 1 }] },
      CATALOG, h.setPending,
      "apunta pedido de Ana, una hogaza rústica para el viernes",
    );
    const msg = h.replies.at(-1).t;
    expect(msg).toContain("1x Hogaza rústica");
    expect(msg).not.toContain("1 kg Hogaza");
  });

  it("hogaza de miel: se corrige a la normal aunque el nombre no sea simétrico", async () => {
    const h = harness();
    await handleCrearPedidoIntent(
      h.reply,
      { ...base, lineas: [{ nombre: "1 kg Hogaza Miel y semillas", cantidad: 2 }] },
      CATALOG, h.setPending,
      "2 hogazas de miel y semillas",
    );
    expect(h.replies.at(-1).t).toContain("2x Hogaza Pan de miel y semillas");
  });

  it("si el cliente SÍ dice kilo, se respeta la de 1 kg", async () => {
    const h = harness();
    await handleCrearPedidoIntent(
      h.reply,
      { ...base, lineas: [{ nombre: "1 kg Hogaza rústica", cantidad: 1 }] },
      CATALOG, h.setPending,
      "ponme 1 kg de hogaza rústica",
    );
    expect(h.replies.at(-1).t).toContain("1x 1 kg Hogaza rústica");
  });

  it("captura sin texto: el flag 'kilo' del modelo respeta la de 1 kg", async () => {
    const h = harness();
    await handleCrearPedidoIntent(
      h.reply,
      { ...base, kilo: true, lineas: [{ nombre: "1 kg Hogaza rústica", cantidad: 1 }] },
      CATALOG, h.setPending, "",
    );
    expect(h.replies.at(-1).t).toContain("1x 1 kg Hogaza rústica");
  });

  it("captura sin texto y sin flag: se degrada a la normal (el caso de Elena)", async () => {
    const h = harness();
    await handleCrearPedidoIntent(
      h.reply,
      { ...base, lineas: [{ nombre: "1 kg Hogaza rústica", cantidad: 1 }] },
      CATALOG, h.setPending, "",
    );
    expect(h.replies.at(-1).t).toContain("1x Hogaza rústica");
    expect(h.replies.at(-1).t).not.toContain("1 kg");
  });

  it("multi-turno: el 'kilo' del turno 1 se guarda en el parcial para no degradarse después", async () => {
    const h = harness();
    // Turno 1: pide kilo pero falta la fecha → parcial pendiente
    await handleCrearPedidoIntent(
      h.reply,
      { accion: "crear_pedido", cliente: "Ana", fecha: null, lineas: [{ nombre: "1 kg Hogaza rústica", cantidad: 1 }] },
      CATALOG, h.setPending,
      "1 kg de hogaza rústica para Ana",
    );
    const partial = h.pendings.at(-1);
    expect(partial.kilo).toBe(1);
    expect(partial.lineas[0].nombre).toBe("1 kg Hogaza rústica");

    // Turno 2: "para el viernes" (sin mencionar kilo) — el flag del parcial manda
    const h2 = harness();
    await handleCrearPedidoIntent(
      h2.reply,
      { accion: "crear_pedido", cliente: "Ana", fecha: "2026-07-24", kilo: !!partial.kilo, lineas: partial.lineas },
      CATALOG, h2.setPending,
      "para el viernes",
    );
    expect(h2.replies.at(-1).t).toContain("1x 1 kg Hogaza rústica");
  });

  it("productos sin variante de kilo no se tocan", async () => {
    const h = harness();
    await handleCrearPedidoIntent(
      h.reply,
      { ...base, lineas: [{ nombre: "Chapata", cantidad: 3 }] },
      CATALOG, h.setPending, "3 chapatas",
    );
    expect(h.replies.at(-1).t).toContain("3x Chapata");
  });
});

describe("contratos source-level del cableado", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "api/telegram-webhook.js"), "utf8");

  it("el prompt instruye usar la hogaza NORMAL salvo mención explícita de kilo", () => {
    expect(src).toMatch(/FORMATO 1 KG/);
    expect(src).toMatch(/"kilo":true\/false/);
  });
  it("resolverLineas aplica formatoNormalDe cuando no se permite kilo", () => {
    expect(src).toMatch(/if \(canonico && !permitirKilo\) canonico = formatoNormalDe\(canonico, catalog\)/);
  });
  it("el handler recibe el texto real del cliente desde el router", () => {
    // FEAT-98 añade un 6.º argumento (origen/quien para la medición): el texto sigue siendo el 5.º
    // y el 4.º (setPending) cierra solo ESE borrador cuando se completa (revisión R3)
    expect(src).toMatch(/handleCrearPedidoIntent\(reply, intent, catalog, \(p, dCerrado\) => \(p \? setPendingOrder\(chatId, p\) : cerrarBorradorWarm\(chatId, dCerrado\)\), text[,)]/);
  });
  it("el merge multi-turno propaga el flag kilo", () => {
    expect(src).toMatch(/kilo: !!\(intent\.kilo \|\| pending\.kilo\)/);
  });
});

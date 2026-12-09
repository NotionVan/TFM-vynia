/**
 * VYNIA-GESTION-PEDIDOS-E (reporte de Elena vía /fallo, 2026-08-23):
 * "se ha creado un pedido a nombre de un cliente que no coincide con el
 * número de teléfono". Causa raíz: `resolveClienteExistente` matcheaba por
 * NOMBRE (exacto, accent/case-insensitive) y `findOrCreateCliente` reusaba
 * esa ficha SIN comprobar si el teléfono guardado coincidía con el de este
 * pedido — dos personas reales con el mismo nombre ("Maria Garcia", nombres
 * comunes) colapsaban en la ficha equivocada, y el pedido quedaba a nombre
 * de un cliente cuyo teléfono en Notion NO era el de quien realmente pidió.
 *
 * Fix: `resolveClienteExistente` marca `telefonoConflicto:true` cuando el
 * nombre matchea pero el teléfono guardado es DISTINTO al del pedido, en vez
 * de fusionar en silencio.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const _query = vi.fn();
vi.mock("../api/_notion.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, notion: { ...real.notion, databases: { query: (...a) => _query(...a) } } };
});

const { resolveClienteExistente } = await import("../api/_queries.js");

function clientePage(id, nombre, telefono) {
  return {
    id,
    properties: {
      title: { type: "title", title: [{ plain_text: nombre }] },
      "Teléfono": { type: "phone_number", phone_number: telefono },
    },
  };
}

// Simula Notion: la query por "title" (searchClientesByName, una llamada por
// variante) devuelve `porNombre`; la query por teléfono (queryClienteByTelefono)
// devuelve `porTelefono`. Independiente del número de variantes que pruebe
// buildSearchVariants.
function mockNotion({ porTelefono = null, porNombre = null } = {}) {
  _query.mockImplementation(async ({ filter }) => {
    if (filter?.property === "title") return { results: porNombre ? [porNombre] : [] };
    return { results: porTelefono ? [porTelefono] : [] };
  });
}

beforeEach(() => vi.clearAllMocks());

describe("resolveClienteExistente — conflicto de teléfono (VYNIA-GESTION-PEDIDOS-E)", () => {
  it("match por NOMBRE con teléfono guardado DISTINTO → telefonoConflicto:true", async () => {
    mockNotion({ porNombre: clientePage("c1", "Maria Garcia", "611222333") });
    const res = await resolveClienteExistente("Maria Garcia", "699888777");
    expect(res).toMatchObject({ id: "c1", nombre: "Maria Garcia", matchedBy: "nombre", telefonoConflicto: true });
  });

  it("match por NOMBRE con el MISMO teléfono → sin conflicto", async () => {
    mockNotion({ porNombre: clientePage("c1", "Pepe Ruiz", "611222333") });
    const res = await resolveClienteExistente("Pepe Ruiz", "611222333");
    expect(res).toMatchObject({ id: "c1", matchedBy: "nombre" });
    expect(res.telefonoConflicto).toBeUndefined();
  });

  it("match por NOMBRE sin teléfono en el pedido → sin conflicto (nada que comparar)", async () => {
    mockNotion({ porNombre: clientePage("c1", "Rosa", "611222333") });
    const res = await resolveClienteExistente("Rosa", null);
    expect(res).toMatchObject({ id: "c1", matchedBy: "nombre" });
    expect(res.telefonoConflicto).toBeUndefined();
  });

  it("match por NOMBRE con la ficha SIN teléfono guardado → sin conflicto (caso ya cubierto por fillPhone)", async () => {
    mockNotion({ porNombre: clientePage("c1", "Luis", null) });
    const res = await resolveClienteExistente("Luis", "699888777");
    expect(res).toMatchObject({ id: "c1", matchedBy: "nombre" });
    expect(res.telefonoConflicto).toBeUndefined();
  });

  it("match por TELEFONO manda siempre primero — nunca lleva el flag de conflicto", async () => {
    mockNotion({ porTelefono: clientePage("c1", "Ana", "611222333") });
    const res = await resolveClienteExistente("Nombre Distinto Escrito Mal", "611222333");
    expect(res).toMatchObject({ id: "c1", matchedBy: "telefono" });
    expect(res.telefonoConflicto).toBeUndefined();
  });

  it("sin match ninguno → null", async () => {
    mockNotion({});
    const res = await resolveClienteExistente("Nadie", "600000000");
    expect(res).toBeNull();
  });
});

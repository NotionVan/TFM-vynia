// FIX-90: el POST de la planificacion se limpia sus propios duplicados.
//
// El endpoint hace read-modify-write SIN bloqueo, asi que dos escrituras solapadas
// crean dos paginas para el mismo producto+fecha, y los dos lectores del plan se
// quedan con la ULTIMA (no suman) -> el excedente que el bot ofrece copiar al Estado
// de WhatsApp era un valor intermedio al azar (INC-010, censo en el INCIDENT-LOG:
// 75 paginas para 32 casillas, el 72% duplicadas).
//
// El bug de fondo era que su propio limpiador NO los veia: `existingMap` se construia
// con `Map.set(nombre, …)`, la segunda pagina pisaba a la primera y la pisada nunca
// entraba en `toArchive`. Por eso 43 duplicados sobrevivieron cinco meses.
//
// Aqui se ejercita el handler REAL con Notion mockeado: solo `withAuth` y el cliente
// de Notion son de mentira.
import { describe, it, expect, vi, beforeEach } from "vitest";

const logError = vi.fn();
const dbQuery = vi.fn();
const pagesUpdate = vi.fn(async () => ({}));
const pagesCreate = vi.fn(async () => ({ id: "nueva" }));

vi.mock("../api/_notion.js", async (importOriginal) => {
  const orig = await importOriginal();
  return {
    ...orig,
    logError: (...a) => logError(...a),
    clearCached: () => {},
    notion: {
      databases: { query: (...a) => dbQuery(...a) },
      pages: { update: (...a) => pagesUpdate(...a), create: (...a) => pagesCreate(...a) },
    },
  };
});
vi.mock("../api/_auth.js", () => ({ withAuth: (h) => h, verifyAuth: async () => ({ ok: true }) }));

const { default: produccion } = await import("../api/produccion.js");

// Una pagina de BD Planificacion tal cual la devuelve Notion
const pag = (id, nombre, unidades) => ({
  id,
  properties: {
    // `type: "title"` no es decorativo: `extractTitle` devuelve "" sin el
    Nombre: { type: "title", title: [{ plain_text: nombre }] },
    Unidades: { number: unidades },
  },
});

// Devuelve las paginas dadas en UNA sola pagina de resultados
const conPaginas = (...paginas) => {
  dbQuery.mockResolvedValue({ results: paginas, has_more: false, next_cursor: null });
};

function req(plan, fecha = "2026-09-30") {
  return { method: "POST", query: {}, body: { surplus: true, fecha, plan } };
}
function res() {
  const r = { statusCode: null, body: null, headers: {} };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  return r;
}
const archivadas = () =>
  pagesUpdate.mock.calls.filter(([a]) => a.archived === true).map(([a]) => a.page_id);
const actualizadas = () =>
  pagesUpdate.mock.calls.filter(([a]) => a.archived !== true).map(([a]) => ({
    id: a.page_id,
    unidades: a.properties?.Unidades?.number,
  }));

beforeEach(() => {
  logError.mockClear();
  dbQuery.mockReset();
  pagesUpdate.mockClear();
  pagesCreate.mockClear();
});

describe("FIX-90 · el POST limpia los duplicados que el propio endpoint crea", () => {
  it("con 3 paginas del mismo producto deja UNA con el valor del plan y archiva las otras 2", async () => {
    conPaginas(pag("p1", "bollitos", 2), pag("p2", "bollitos", 21), pag("p3", "bollitos", 3));
    const r = res();

    await produccion(req({ bollitos: 7 }), r);

    expect(r.statusCode).toBe(200);
    expect(r.body.deduped).toBe(2);
    // La superviviente queda con el valor que acaba de llegar, no con ninguno de los viejos
    expect(actualizadas()).toEqual([{ id: "p1", unidades: 7 }]);
    expect(archivadas().sort()).toEqual(["p2", "p3"]);
    expect(pagesCreate).not.toHaveBeenCalled();
  });

  it("el caso real del 11-abr: 4 paginas de la misma casilla se quedan en una", async () => {
    conPaginas(
      pag("a", "hogaza pan de miel y semillas", 5),
      pag("b", "hogaza pan de miel y semillas", 2),
      pag("c", "hogaza pan de miel y semillas", 8),
      pag("d", "hogaza pan de miel y semillas", 1),
    );
    const r = res();

    await produccion(req({ "hogaza pan de miel y semillas": 8 }), r);

    expect(archivadas()).toHaveLength(3);
    expect(r.body.deduped).toBe(3);
    // 8 ya era el valor de la superviviente… que es "a" (5): se actualiza igualmente
    expect(actualizadas()).toEqual([{ id: "a", unidades: 8 }]);
  });

  it("un producto que YA no esta en el plan se archiva ENTERO, no solo una de sus paginas", async () => {
    // Este era el otro lado del mismo bug: `toArchive` recibia un pageId por nombre
    conPaginas(pag("x1", "chapata", 2), pag("x2", "chapata", 22), pag("y1", "brownie", 3));
    const r = res();

    await produccion(req({ brownie: 3 }), r);

    expect(archivadas().sort()).toEqual(["x1", "x2"]);
    expect(r.body.archived).toBe(2);
    expect(r.body.deduped).toBe(0); // brownie no estaba duplicado
  });

  it("sin duplicados se comporta igual que antes: update, create y archive normales", async () => {
    conPaginas(pag("p1", "brownie", 3), pag("p2", "chapata", 5));
    const r = res();

    await produccion(req({ brownie: 4, bollitos: 2 }), r);

    expect(actualizadas()).toEqual([{ id: "p1", unidades: 4 }]);
    expect(archivadas()).toEqual(["p2"]);
    expect(pagesCreate).toHaveBeenCalledTimes(1);
    expect(pagesCreate.mock.calls[0][0].properties.Nombre.title[0].text.content).toBe("bollitos");
    expect(r.body).toMatchObject({ ok: true, updated: 1, created: 1, archived: 1, deduped: 0 });
  });

  it("si la superviviente ya tiene el valor correcto no se reescribe, pero los sobrantes SI se archivan", async () => {
    conPaginas(pag("p1", "brownie", 4), pag("p2", "brownie", 9));
    const r = res();

    await produccion(req({ brownie: 4 }), r);

    expect(actualizadas()).toEqual([]);
    expect(archivadas()).toEqual(["p2"]);
    expect(r.body).toMatchObject({ updated: 0, deduped: 1 });
  });

  it("un duplicado NO pasa en silencio: se reporta a Sentry con la fecha y el producto", async () => {
    conPaginas(pag("p1", "bollitos", 2), pag("p2", "bollitos", 21));
    await produccion(req({ bollitos: 5 }, "2026-09-30"), res());

    expect(logError).toHaveBeenCalledTimes(1);
    const [evento, err, campos] = logError.mock.calls[0];
    expect(evento).toBe("surplus.duplicados_limpiados");
    expect(err).toBeInstanceOf(Error);
    expect(campos.fecha).toBe("2026-09-30");
    expect(campos.duplicados).toContain("bollitos");
  });

  it("sin duplicados no reporta nada (no seria una alarma, seria ruido)", async () => {
    conPaginas(pag("p1", "brownie", 3));
    await produccion(req({ brownie: 5 }), res());
    expect(logError).not.toHaveBeenCalled();
  });

  it("plan vacio archiva TODAS las paginas de la fecha, duplicados incluidos", async () => {
    // Es como limpia la UI: bajar todo a 0 deja el plan en {}
    conPaginas(pag("p1", "bollitos", 2), pag("p2", "bollitos", 21), pag("p3", "brownie", 1));
    const r = res();

    await produccion(req({}), r);

    expect(archivadas().sort()).toEqual(["p1", "p2", "p3"]);
    expect(r.body.archived).toBe(3);
  });

  it("un producto a 0 en el plan se trata como ausente: se archivan todas sus paginas", async () => {
    conPaginas(pag("p1", "bollitos", 2), pag("p2", "bollitos", 21));
    const r = res();

    await produccion(req({ bollitos: 0 }), r);

    expect(archivadas().sort()).toEqual(["p1", "p2"]);
    expect(pagesCreate).not.toHaveBeenCalled();
  });

  it("nombres con espacios sobrantes cuentan como el mismo producto", async () => {
    conPaginas(pag("p1", " brownie ", 3), pag("p2", "brownie", 9));
    const r = res();

    await produccion(req({ "  brownie  ": 6 }), r);

    expect(archivadas()).toEqual(["p2"]);
    expect(actualizadas()).toEqual([{ id: "p1", unidades: 6 }]);
    expect(pagesCreate).not.toHaveBeenCalled();
  });

  it("paginacion: los duplicados repartidos en dos paginas de resultados tambien se ven", async () => {
    dbQuery
      .mockResolvedValueOnce({ results: [pag("p1", "bollitos", 2)], has_more: true, next_cursor: "c1" })
      .mockResolvedValueOnce({ results: [pag("p2", "bollitos", 21)], has_more: false, next_cursor: null });
    const r = res();

    await produccion(req({ bollitos: 4 }), r);

    expect(dbQuery).toHaveBeenCalledTimes(2);
    expect(archivadas()).toEqual(["p2"]);
    expect(r.body.deduped).toBe(1);
  });

  it("rechaza un body sin plan sin tocar Notion", async () => {
    const r = res();
    await produccion({ method: "POST", query: {}, body: { surplus: true, fecha: "2026-09-30" } }, r);
    expect(r.statusCode).toBe(400);
    expect(dbQuery).not.toHaveBeenCalled();
  });
});

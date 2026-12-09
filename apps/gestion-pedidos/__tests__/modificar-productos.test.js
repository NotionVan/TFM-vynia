import { describe, it, expect, vi } from "vitest";
import { aplicarModificacionProductos } from "../src/utils/modificarProductos.js";

// Build a notion mock that records the order of calls so we can assert
// "delete BEFORE create" — the regression bug fix from #2049.
// PERF-29: crearRegistro (N llamadas secuenciales) se sustituyó por
// crearRegistrosBatch (1 llamada con todas las lineas) — mismo endpoint
// batch que ya usaba crearPedido.
function makeNotion({ initialRegistros = [], freshRegistros = [], deleteThrows = false, batchFailed = [], batchExtra = {} } = {}) {
  const calls = [];
  // After any crearRegistrosBatch call, loadRegistros returns freshRegistros (refetch).
  // Before, it returns initialRegistros (the load-for-IDs case).
  let createCount = 0;
  return {
    calls,
    loadRegistros: vi.fn().mockImplementation(async () => {
      const phase = createCount > 0 ? "refetch" : "initial";
      calls.push({ op: "loadRegistros", phase, at: calls.length });
      return phase === "refetch" ? freshRegistros : initialRegistros;
    }),
    deleteRegistros: vi.fn().mockImplementation(async (ids) => {
      calls.push({ op: "deleteRegistros", ids: [...ids], at: calls.length });
      if (deleteThrows) throw new Error("delete failed");
    }),
    crearRegistrosBatch: vi.fn().mockImplementation(async (pid, lineas) => {
      createCount++;
      calls.push({
        op: "crearRegistrosBatch",
        pid,
        lineas: lineas.map((l) => ({ nombre: l.nombre, cantidad: l.cantidad })),
        at: calls.length,
      });
      return { ok: true, created: lineas.length - batchFailed.length, failed: batchFailed, ...batchExtra };
    }),
  };
}

describe("aplicarModificacionProductos — delete-then-create order", () => {
  it("MINIMUM CASE (Elena #2049): pedido with existing IDs in state → delete OLD then create NEW (batch)", async () => {
    // Pedido state already has loaded registros with IDs.
    const pedido = {
      id: "ped-2049",
      productos: [
        { id: "old-rec-1", nombre: "Brownie", unidades: 2 },
        { id: "old-rec-2", nombre: "Cookie", unidades: 1 },
      ],
    };
    const newLineas = [
      { nombre: "Hogaza rústica", cantidad: 1, precio: 5 },
      { nombre: "Bollitos", cantidad: 2, precio: 3 },
    ];
    const notion = makeNotion({
      freshRegistros: [
        { id: "new-rec-1", nombre: "Hogaza rústica", unidades: 1 },
        { id: "new-rec-2", nombre: "Bollitos", unidades: 2 },
      ],
    });

    const result = await aplicarModificacionProductos({ pedido, newLineas, notion });

    // 1. delete called FIRST with the two old IDs
    const ops = notion.calls.map((c) => c.op);
    expect(ops[0]).toBe("deleteRegistros");
    expect(notion.calls[0].ids).toEqual(["old-rec-1", "old-rec-2"]);

    // 2. THEN crearRegistrosBatch called ONCE with BOTH new lineas
    expect(ops[1]).toBe("crearRegistrosBatch");
    expect(notion.crearRegistrosBatch).toHaveBeenCalledTimes(1);
    expect(notion.calls[1].pid).toBe("ped-2049");
    expect(notion.calls[1].lineas).toEqual([
      { nombre: "Hogaza rústica", cantidad: 1 },
      { nombre: "Bollitos", cantidad: 2 },
    ]);

    // 3. THEN refetch
    expect(ops[2]).toBe("loadRegistros");

    // result reflects fresh state
    expect(result.freshProds).toHaveLength(2);
    expect(result.freshProds[0].nombre).toBe("Hogaza rústica");
    expect(result.deleteWarning).toBe(false);
    expect(result.oldIds).toEqual(["old-rec-1", "old-rec-2"]);
  });

  it("REGRESSION: never calls crearRegistrosBatch before deleteRegistros when old products exist", async () => {
    const pedido = {
      id: "ped-1",
      productos: [{ id: "old-1", nombre: "X", unidades: 1 }],
    };
    const newLineas = [{ nombre: "Y", cantidad: 1, precio: 1 }];
    const notion = makeNotion({ freshRegistros: [{ id: "new-1", nombre: "Y", unidades: 1 }] });

    await aplicarModificacionProductos({ pedido, newLineas, notion });

    const firstDelete = notion.calls.findIndex((c) => c.op === "deleteRegistros");
    const firstCreate = notion.calls.findIndex((c) => c.op === "crearRegistrosBatch");
    expect(firstDelete).toBeGreaterThanOrEqual(0);
    expect(firstCreate).toBeGreaterThan(firstDelete);
  });

  it("when state lacks IDs (came from string parse), loads registros to get IDs BEFORE deleting", async () => {
    // Same shape as parseProductsStr output: { nombre, unidades }, no `id`.
    const pedido = {
      id: "ped-2",
      productos: [
        { nombre: "Brownie", unidades: 2 },
        { nombre: "Cookie", unidades: 1 },
      ],
    };
    const newLineas = [{ nombre: "Hogaza", cantidad: 1, precio: 5 }];
    const notion = makeNotion({
      initialRegistros: [
        { id: "loaded-1", nombre: "Brownie", unidades: 2 },
        { id: "loaded-2", nombre: "Cookie", unidades: 1 },
      ],
      freshRegistros: [{ id: "new-1", nombre: "Hogaza", unidades: 1 }],
    });

    await aplicarModificacionProductos({ pedido, newLineas, notion });

    // Order: loadRegistros (to get IDs) → delete → create (1 batch call) → loadRegistros (refetch)
    expect(notion.calls.map((c) => c.op)).toEqual([
      "loadRegistros",
      "deleteRegistros",
      "crearRegistrosBatch",
      "loadRegistros",
    ]);
    expect(notion.calls[1].ids).toEqual(["loaded-1", "loaded-2"]);

    // CRITICAL: the load-for-IDs happens BEFORE any create.
    // (This is the heart of the bug fix — load before create, not after.)
    const firstLoadIdx = notion.calls.findIndex((c) => c.op === "loadRegistros");
    const firstCreateIdx = notion.calls.findIndex((c) => c.op === "crearRegistrosBatch");
    expect(firstLoadIdx).toBeLessThan(firstCreateIdx);
  });

  it("uses IDs already in state without extra loadRegistros call", async () => {
    const pedido = {
      id: "ped-3",
      productos: [{ id: "in-state-1", nombre: "X", unidades: 1 }],
    };
    const newLineas = [{ nombre: "Y", cantidad: 1, precio: 1 }];
    const notion = makeNotion({ freshRegistros: [{ id: "new-1", nombre: "Y", unidades: 1 }] });

    await aplicarModificacionProductos({ pedido, newLineas, notion });

    // Only ONE loadRegistros (the refetch), not two.
    const loads = notion.calls.filter((c) => c.op === "loadRegistros");
    expect(loads).toHaveLength(1);
    expect(notion.calls[0].op).toBe("deleteRegistros");
    expect(notion.calls[0].ids).toEqual(["in-state-1"]);
  });

  it("skips delete entirely when pedido has zero products", async () => {
    const pedido = { id: "ped-empty", productos: [] };
    const newLineas = [{ nombre: "X", cantidad: 1, precio: 1 }];
    const notion = makeNotion({ freshRegistros: [{ id: "new-1", nombre: "X", unidades: 1 }] });

    await aplicarModificacionProductos({ pedido, newLineas, notion });

    expect(notion.deleteRegistros).not.toHaveBeenCalled();
    expect(notion.crearRegistrosBatch).toHaveBeenCalledTimes(1);
    expect(notion.crearRegistrosBatch.mock.calls[0][1]).toEqual(newLineas);
    expect(notion.loadRegistros).toHaveBeenCalledTimes(1); // only the refetch
  });

  it("skips crearRegistrosBatch entirely when newLineas is empty", async () => {
    const pedido = {
      id: "ped-cero",
      productos: [{ id: "old-1", nombre: "X", unidades: 1 }],
    };
    const notion = makeNotion({ freshRegistros: [] });

    await aplicarModificacionProductos({ pedido, newLineas: [], notion });

    expect(notion.deleteRegistros).toHaveBeenCalledTimes(1);
    expect(notion.crearRegistrosBatch).not.toHaveBeenCalled();
    expect(notion.loadRegistros).toHaveBeenCalledTimes(1); // only the refetch
  });

  it("treats non-array pedido.productos defensively as empty (no delete attempt)", async () => {
    const pedido = { id: "ped-weird", productos: "2x Brownie, 1x Cookie" }; // string by mistake
    const newLineas = [{ nombre: "X", cantidad: 1, precio: 1 }];
    const notion = makeNotion({ freshRegistros: [] });

    await aplicarModificacionProductos({ pedido, newLineas, notion });

    expect(notion.deleteRegistros).not.toHaveBeenCalled();
    expect(notion.crearRegistrosBatch).toHaveBeenCalledTimes(1);
  });

  it("returns deleteWarning=true and continues to create when delete fails", async () => {
    const pedido = {
      id: "ped-4",
      productos: [{ id: "old-1", nombre: "X", unidades: 1 }],
    };
    const newLineas = [{ nombre: "Y", cantidad: 1, precio: 1 }];
    const notion = makeNotion({
      freshRegistros: [
        { id: "old-1", nombre: "X", unidades: 1 },
        { id: "new-1", nombre: "Y", unidades: 1 },
      ],
      deleteThrows: true,
    });

    const result = await aplicarModificacionProductos({ pedido, newLineas, notion });

    expect(result.deleteWarning).toBe(true);
    expect(notion.crearRegistrosBatch).toHaveBeenCalledTimes(1); // still created the new one
    expect(result.freshProds).toHaveLength(2); // both old (still there) + new
  });

  it("propagates errors from crearRegistrosBatch itself (network/HTTP failure — does not swallow)", async () => {
    const pedido = { id: "ped-5", productos: [] };
    const newLineas = [{ nombre: "X", cantidad: 1, precio: 1 }];
    const notion = {
      loadRegistros: vi.fn().mockResolvedValue([]),
      deleteRegistros: vi.fn(),
      crearRegistrosBatch: vi.fn().mockRejectedValue(new Error("Notion 500")),
    };

    await expect(
      aplicarModificacionProductos({ pedido, newLineas, notion }),
    ).rejects.toThrow("Notion 500");
  });

  it("PERF-29: a batch with partial line failures is FATAL too (not swallowed as a silent partial success)", async () => {
    // createRegistrosBatch on the backend does not throw for a single bad
    // line — it reports it in `failed` and still returns 201. This function
    // must turn that into a thrown error so the caller's catch (notify err)
    // still fires, exactly like the old per-item loop did.
    const pedido = { id: "ped-parcial", productos: [] };
    const newLineas = [
      { nombre: "Brownie", cantidad: 1, precio: 4 },
      { nombre: "Producto inexistente", cantidad: 1, precio: 0 },
    ];
    const notion = makeNotion({ batchFailed: ["Producto inexistente"] });

    await expect(
      aplicarModificacionProductos({ pedido, newLineas, notion }),
    ).rejects.toThrow(/Producto inexistente/);
    expect(notion.crearRegistrosBatch).toHaveBeenCalledTimes(1);
    // No refetch after a fatal creation failure (mirrors the old loop, que
    // tampoco llegaba al Step 4 si `crearRegistro` lanzaba a mitad).
    expect(notion.loadRegistros).not.toHaveBeenCalled();
  });

  it("PERF-29: un repairFailed del batch no es fatal pero vuelve como repairWarning (igual que en crearPedido)", async () => {
    const pedido = { id: "ped-repair", productos: [] };
    const newLineas = [{ nombre: "Brownie", cantidad: 1, precio: 4 }];
    const notion = makeNotion({
      freshRegistros: [{ id: "r1", nombre: "Brownie", unidades: 1 }],
      batchExtra: { repairFailed: 1, _warning: "1 registro(s) sin vínculo verificado" },
    });
    const result = await aplicarModificacionProductos({ pedido, newLineas, notion });
    expect(result.repairWarning).toBe("1 registro(s) sin vínculo verificado");
    expect(result.freshProds).toHaveLength(1);
  });

  it("sin repairFailed no hay repairWarning", async () => {
    const pedido = { id: "ped-ok", productos: [] };
    const notion = makeNotion({ freshRegistros: [] });
    const result = await aplicarModificacionProductos({ pedido, newLineas: [{ nombre: "A", cantidad: 1, precio: 1 }], notion });
    expect(result.repairWarning).toBeNull();
  });

  it("sends registros in the order of newLineas within a single batch call (sequence preserved)", async () => {
    const pedido = { id: "ped-6", productos: [] };
    const newLineas = [
      { nombre: "Primero", cantidad: 1, precio: 1 },
      { nombre: "Segundo", cantidad: 2, precio: 2 },
      { nombre: "Tercero", cantidad: 3, precio: 3 },
    ];
    const notion = makeNotion({ freshRegistros: [] });

    await aplicarModificacionProductos({ pedido, newLineas, notion });

    expect(notion.crearRegistrosBatch).toHaveBeenCalledTimes(1);
    const [, lineasEnviadas] = notion.crearRegistrosBatch.mock.calls[0];
    expect(lineasEnviadas.map((l) => l.nombre)).toEqual(["Primero", "Segundo", "Tercero"]);
    expect(lineasEnviadas.map((l) => l.cantidad)).toEqual([1, 2, 3]);
  });
});

// Sequence: delete-then-create.
//
// Why this order matters: the previous create-then-delete flow caused
// data loss (#2049, Elena, 2026-04-25) because loadRegistros was called
// AFTER creating new ones — it returned old+new, and the subsequent
// deleteRegistros wiped everything including the just-created records.
//
// Trade-off accepted: if `crearRegistro` fails after `deleteRegistros`
// succeeds, the pedido is left with fewer products than before. The hook's
// catch surfaces this to the user via notify("err"). Worse than the
// previous duplication-on-failure mode, but eliminates silent data loss.
export async function aplicarModificacionProductos({ pedido, newLineas, notion }) {
  // ─── Step 1: capture oldIds BEFORE creating anything ───
  // If state already has IDs (because the OrderDetailModal useEffect loaded
  // them), reuse them. Otherwise loadRegistros to obtain them.
  let oldProds = Array.isArray(pedido?.productos) ? pedido.productos : [];
  const lacksIds = oldProds.length > 0 && !oldProds[0]?.id;
  if (lacksIds) {
    oldProds = (await notion.loadRegistros(pedido.id)) || [];
  }
  const oldIds = (Array.isArray(oldProds) ? oldProds : [])
    .filter((p) => p && p.id)
    .map((p) => p.id);

  // ─── Step 2: delete old (non-fatal — warn but continue if it fails) ───
  let deleteWarning = false;
  if (oldIds.length > 0) {
    try {
      await notion.deleteRegistros(oldIds);
    } catch (delErr) {
      // eslint-disable-next-line no-console
      console.error("Error borrando registros antiguos:", delErr);
      deleteWarning = true;
    }
  }

  // ─── Step 3: create new (fatal — let errors propagate to caller) ───
  // PERF-29: un solo POST /api/registros en modo batch (mismo endpoint que
  // ya usa crearPedido) en vez de N secuenciales — createRegistrosBatch en
  // el backend hace lotes de 3 en paralelo con verify-and-repair de la
  // relation Pedidos. El batch normal NO lanza por una linea suelta que
  // falle (la deja en `failed` para no perder el resto); aqui SÍ se
  // convierte en fatal, para conservar el contrato de esta funcion: un
  // producto que no se pudo crear deja el pedido con MENOS lineas que
  // antes, y eso tiene que llegar al catch del llamador (notify("err", …)),
  // no quedar silencioso.
  // Como en crearPedido: si el verify-and-repair no pudo confirmar la
  // relation Pedidos de alguna linea, se avisa (no es fatal: la linea existe).
  let repairWarning = null;
  if (newLineas.length > 0) {
    const batchResult = await notion.crearRegistrosBatch(pedido.id, newLineas);
    if (batchResult?.failed?.length > 0) {
      throw new Error(`No se pudieron crear: ${batchResult.failed.join(", ")}`);
    }
    if (batchResult?.repairFailed > 0) {
      repairWarning = batchResult._warning || `${batchResult.repairFailed} registro(s) creados sin vínculo verificado al pedido`;
    }
  }

  // ─── Step 4: refetch authoritative state ───
  const freshProds = (await notion.loadRegistros(pedido.id)) || [];

  return {
    freshProds: Array.isArray(freshProds) ? freshProds : [],
    deleteWarning,
    repairWarning,
    oldIds,
  };
}

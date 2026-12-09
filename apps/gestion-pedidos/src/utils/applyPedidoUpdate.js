// Pure function: apply a partial update to a pedido in BOTH the list and the
// optionally-open detail (`selectedPedido`). Used for optimistic writes and
// for rollbacks — call once with new values to apply, again with the old
// values to revert. Inputs are never mutated.
//
// Why this exists: pre-v2.18.4, `cambiarEstado` and `cambiarFechaPedido`
// updated `pedidos[]` but forgot to update `selectedPedido`, leaving the
// open modal showing stale data after a fecha change, or showing the
// optimistic value after a failed estado change rollback. Centralising the
// dual-slice update prevents that class of bug from coming back.
export function applyPedidoUpdate(pedidos, selectedPedido, id, fields) {
  if (!id || !fields) return { pedidos, selectedPedido };
  const newPedidos = (Array.isArray(pedidos) ? pedidos : []).map((p) =>
    p && p.id === id ? { ...p, ...fields } : p,
  );
  const newSelectedPedido =
    selectedPedido && selectedPedido.id === id
      ? { ...selectedPedido, ...fields }
      : selectedPedido;
  return { pedidos: newPedidos, selectedPedido: newSelectedPedido };
}

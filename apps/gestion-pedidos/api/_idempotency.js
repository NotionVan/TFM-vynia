// ─── Dedup warm best-effort (Fase 3 auditoria) ───
//
// Telegram reintenta la entrega del webhook ante lentitud o hiccups de red; un
// reintento re-ejecutaria la creacion de pedido y lo duplicaria. Este helper
// corta esos reintentos (por update_id) y los doble-taps en ✅ (por ref).
//
// Best-effort: el estado vive en la instancia warm de la lambda (se pierde en
// cold start). Suficiente para 2 usuarias; dedup perfecto cross-cold-start
// requeriria KV/Redis — descartado a proposito (ver docs/PLAN-REFACTOR-2026-07).
//
// Sin dependencias pesadas → importable y testeable de forma aislada (a
// diferencia del monolito telegram-webhook.js).

export const IDEM_TTL_MS = 10 * 60 * 1000;

// Devuelve true si `key` ya se vio dentro del TTL (y NO lo re-registra);
// false la primera vez (y lo registra). Poda perezosa por encima de 200 claves.
export function seenBefore(map, key, ttl = IDEM_TTL_MS) {
  if (key == null) return false;
  const now = Date.now();
  if (map.size > 200) {
    for (const [k, ts] of map) if (now - ts > ttl) map.delete(k);
  }
  const prev = map.get(key);
  if (prev != null && now - prev < ttl) return true;
  map.set(key, now);
  return false;
}

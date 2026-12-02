/**
 * Pure stock arithmetic (planning.md section 4 inventory invariant):
 *   available + held + allocated = limit, all nonnegative, when limit is finite.
 * Unlimited stock (limit === null) has available === null and is never capacity-checked.
 */
export interface StockCounters {
  limit: number | null;
  held: number;
  allocated: number;
  available: number | null;
}

export function computeAvailable(
  limit: number | null,
  held: number,
  allocated: number,
): number | null {
  return limit === null ? null : limit - held - allocated;
}

/** True when the invariant holds. Used by tests and as a defensive assertion in services. */
export function isValidStockState(s: StockCounters): boolean {
  if (s.held < 0 || s.allocated < 0) return false;
  if (s.limit === null) return s.available === null;
  if (s.available === null) return false;
  return s.available >= 0 && s.available === computeAvailable(s.limit, s.held, s.allocated);
}

/** Unlimited stock always admits the request; finite stock needs enough available units. */
export function canReserveQty(s: Pick<StockCounters, 'limit' | 'available'>, qty: number): boolean {
  if (s.limit === null) return true;
  return (s.available ?? 0) >= qty;
}

/** A new limit must never go below what is already committed (planning.md section 4). */
export function canLowerLimitTo(newLimit: number, held: number, allocated: number): boolean {
  return newLimit >= held + allocated;
}

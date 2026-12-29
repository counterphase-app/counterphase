/**
 * Already-computed catch-up nominations for the Brief.
 *
 * A pure read-through: it projects server state that the catch-up queue has
 * already ranked and filtered into the raw nomination objects the Brief payload
 * uses. It never ranks, scores, calls a model, or touches a route.
 */

const NOMINATIONS_TABLE = 'catch_up_nominations';

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * The already-computed catch-up nominations, in server order.
 *
 * Prefers an injected `ctx.getCatchUpNominations()` so callers and tests can
 * hand the Brief module a ready source. Otherwise reads the persisted
 * `catch_up_nominations` records when that table exists, and returns `[]` when
 * nothing has been computed yet. The returned objects stay raw: sanitising,
 * fail-closed flag checks, deduplication, and capping belong to
 * `brief/catch-up.mjs`.
 *
 * @param {any} ctx
 * @returns {any[]}
 */
export function listCatchUpNominations(ctx) {
  if (typeof ctx?.getCatchUpNominations === 'function') {
    const value = ctx.getCatchUpNominations();
    return Array.isArray(value) ? value.filter(isRecord) : [];
  }
  try {
    const records = ctx?.store?.readRecords?.(NOMINATIONS_TABLE);
    return isRecord(records) ? Object.values(records).filter(isRecord) : [];
  } catch {
    return [];
  }
}

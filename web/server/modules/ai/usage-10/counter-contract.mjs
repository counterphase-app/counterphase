/** One durable AI request counter shared by the web, Mac and phone surfaces (Run 10). */
import { createAllowance } from '../attempts.mjs';
import { dayOf as defaultDayOf } from '../limits.mjs';

export const SURFACES = Object.freeze(['web', 'mac', 'phone']);

/** @param {{ attempts: any, level: () => { preset?: string, limit?: number | null }, now?: () => number,
 *   dayOf?: (at: number) => string, newId?: () => string, hasBacklog?: () => boolean }} options */
export function createSharedUsageCounter({ attempts, level, now = Date.now, dayOf = defaultDayOf, newId, hasBacklog } = {}) {
  if (!attempts) throw new TypeError('createSharedUsageCounter needs an attempts store');

  const allowance = createAllowance({ attempts, level, now, dayOf, newId, hasBacklog });

  return {
    surfaces: SURFACES,
    reserve(surface, meta = {}) {
      if (!SURFACES.includes(surface)) throw new TypeError(`Unknown Counterphase surface: ${String(surface)}`);
      return allowance.reserve(meta);
    },
    settle: allowance.settle,
    usedToday: allowance.usedToday,
    sharesToday: allowance.sharesToday,
    limit: allowance.limit,
    remainingToday() {
      const limit = allowance.limit();
      if (limit === null) return Infinity;
      return Math.max(0, limit - allowance.usedToday());
    },
    day: () => dayOf(now()),
  };
}

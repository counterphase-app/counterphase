/** What going back to a backup does with agent messages. Nothing old that was handled or expired pops up again. */
import { COUNT_ROW } from './tables.mjs';

const RANK = { new: 0, seen: 1, expired: 2, answered: 3, collected: 4 };

/** As the person sees them. @param {Map<string, any>} rows @returns {Map<string, any>} */
export const shownMessages = (rows) => new Map([...rows].filter(([id, one]) => id !== COUNT_ROW && !one.removedAt));

/**
 * Restore messages from a backup without bringing back removed messages or reverting handled ones to "new".
 * @param {any} table   Of the database that is going to be used
 * @param {Map<string, any>} now   Current messages before restore
 * @param {(id: string) => boolean} isRemovedSince
 * @param {number} [at]   Current time in ms
 */
export function mergeMessages(table, now, isRemovedSince, at = Date.now()) {
  const rows = new Map(table.read());
  const numberOf = (all) => all.get(COUNT_ROW)?.n || 0;
  const count = Math.max(numberOf(rows), numberOf(now));
  const base = Math.max(0, ...[rows, now].flatMap((all) => [...all].map(([id, one]) => (id === COUNT_ROW ? Math.max(one.base || 0, one.top || 0) : one.revision || 0)))) + 1;

  for (const [id, one] of rows) {
    if (id === COUNT_ROW) continue;
    if (isRemovedSince(id)) {
      if (now.has(id)) table.put(id, now.get(id));
      else table.remove(id);
      continue;
    }
    const there = now.get(id);
    if (there) {
      // Handled wins over new; and if the current answer differs (withdrawn or changed), keep the present one.
      const answerDiffers = (one.reply?.n ?? null) !== (there.reply?.n ?? null)
        || (one.reply?.answer ?? null) !== (there.reply?.answer ?? null);
      if (there.removedAt || answerDiffers || (RANK[there.state] ?? 0) > (RANK[one.state] ?? 0)) {
        table.put(id, there);
        continue;
      }
      // Never return an old message to an agent that was removed since the backup.
      if (there.agent === null && one.agent !== null) {
        const detached = { ...one, agent: null, formerAgent: there.formerAgent || one.agent };
        if ((detached.state === 'new' || detached.state === 'seen') && detached.expiresAt <= at) {
          detached.state = 'expired';
        }
        table.put(id, detached);
        continue;
      }
    }
    // Anything already expired at the current time must not pop up as new.
    if ((one.state === 'new' || one.state === 'seen') && one.expiresAt <= at) {
      table.put(id, { ...one, state: 'expired' });
    }
  }
  // Keep tombstones of messages removed since the backup so an agent cannot bring them back.
  for (const [id, one] of now) {
    if (id !== COUNT_ROW && !rows.has(id) && one.removedAt) table.put(id, one);
  }
  const after = new Map(table.read());
  for (const [id, one] of after) if (id !== COUNT_ROW) table.put(id, { ...one, revision: base });
  if (after.size || now.size) table.put(COUNT_ROW, { n: count, base, top: base });
}

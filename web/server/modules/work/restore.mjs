/** What going back to a backup does with tasks and projects. */
import { asSeen, settleChange } from './book.mjs';
import { COUNT_ROW } from './tables.mjs';

/** As the person sees them. @param {Map<string, any>} rows @returns {Map<string, any>} */
export const shownWork = (rows) => new Map([...rows].filter(([id, one]) => id !== COUNT_ROW && !one.isLine).map(([id, one]) => [id, asSeen(one)]).filter(([, { removedAt }]) => !removedAt));

/**
 * The entries of the backup, without what was removed since. A change that its agent confirmed in the meantime is not sent again,
 * and no number is ever used twice.
 * @param {any} table   Of the database that is going to be used @param {Map<string, any>} now @param {(id: string) => boolean} isRemovedSince
 */
export function mergeWork(table, now, isRemovedSince) {
  const rows = new Map(table.read());
  const numberOf = (all) => all.get(COUNT_ROW)?.n || 0;
  const count = Math.max(numberOf(rows), numberOf(now));
  // No revision from before the restore counts after it, also not for an entry that is made again.
  const base = Math.max(0, ...[rows, now].flatMap((all) => [...all].map(([id, one]) => (id === COUNT_ROW ? Math.max(one.base || 0, one.top || 0) : one.revision || 0)))) + 1;
  for (const [id, one] of rows) {
    if (id === COUNT_ROW) continue;
    // A tick for a line of the Markdown list. That list was not put back.
    if (one.isLine) {
      if (now.has(id)) table.put(id, now.get(id));
      else table.remove(id);
      continue;
    }
    // What was removed is still needed, so that the agent hears that it was.
    if (isRemovedSince(id)) {
      if (now.has(id)) table.put(id, now.get(id));
      else table.remove(id);
      continue;
    }
    const there = now.get(id);
    let next = one;
    for (const [field, { n }] of Object.entries(one.changes || {})) if (there && there.changes?.[field]?.n !== n) next = settleChange(next, field);
    if (next !== one) table.put(id, next);
  }
  // Also when the words left the backup: its agent must not bring it back.
  for (const [id, one] of now) if (id !== COUNT_ROW && !rows.has(id) && (one.isLine || asSeen(one).removedAt)) table.put(id, one);
  const after = new Map(table.read());
  for (const [id, one] of after) if (id !== COUNT_ROW) table.put(id, { ...one, revision: base });
  if (after.size || now.size) table.put(COUNT_ROW, { n: count, base, top: base });
}

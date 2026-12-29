/** Parts of the day. The days of the year that are marked are in `src/shared/occasions.js`. */

/** From this hour on, by the clock of this computer. Before the first one it is still night. */
const PARTS = /** @type {const} */ ([[5, 'morning'], [12, 'afternoon'], [18, 'evening'], [23, 'night']]);

/** @param {number} at @returns {'morning' | 'afternoon' | 'evening' | 'night'} */
export function partOf(at) {
  const hour = new Date(at).getHours();
  return PARTS.findLast(([from]) => hour >= from)?.[1] || 'night';
}

/** Stays the same from the start of a part of the day to its end, also over midnight. */
export function partKey(at) {
  const date = new Date(at);
  const part = partOf(at);
  if (part === 'night' && date.getHours() < 12) date.setDate(date.getDate() - 1);
  return `${date.toLocaleDateString('en-CA')} ${part}`;
}

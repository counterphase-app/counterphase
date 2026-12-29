/**
 * Where the person last finished catching up in the Feed. One mark for the profile, so that every window and the next
 * start count "new" from the same moment. It holds times, counts, item ids and favourite names, never titles or text.
 */

/** How many earlier marks are kept, so that the last few finishes can be undone. */
const KEPT_BACK = 5;
const KNOWN_IDS = 600;
const SHOWN_IDS = 50;
const NAMES = 60;
const FOLDED = 500;

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const strings = (value, max) => (Array.isArray(value) ? value : [])
  .filter((entry) => typeof entry === 'string' && entry && entry.length <= 1024).slice(0, max);
const count = (value) => (Number.isInteger(value) && value > 0 ? Math.min(value, 100_000) : 0);
const time = (value) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

/** What the "You are caught up" page says about the finish. */
function readTally(value) {
  if (!isRecord(value)) return null;
  return {
    since: time(value.since),
    items: count(value.items), sources: count(value.sources),
    done: count(value.done), saved: count(value.saved), queued: count(value.queued),
    quiet: strings(value.quiet, NAMES),
    // The favourites the counts are about: once they change, the page no longer says those counts.
    of: strings(value.of, NAMES),
    upNextIds: strings(value.upNextIds, SHOWN_IDS),
    savedIds: strings(value.savedIds, SHOWN_IDS),
  };
}

const readPoint = (value) => (isRecord(value) && time(value.at)
  ? { at: time(value.at), known: strings(value.known, KNOWN_IDS), tally: readTally(value.tally) }
  : null);

/** What the settings file holds, or null before the first finish. */
export function readCatchUp(value) {
  const point = readPoint(value);
  if (!point) return null;
  return { ...point, before: (Array.isArray(value.before) ? value.before : []).map(readPoint).filter(Boolean).slice(-KEPT_BACK) };
}

/**
 * The mark after a finish. `from` is the mark the window counted from: one that counted from an older mark finishes
 * nothing, so that two windows cannot finish the same round twice.
 * @param {ReturnType<typeof readCatchUp>} mark
 */
export function finishCatchUp(mark, { from, known, tally } = /** @type {any} */ ({}), now = Date.now()) {
  if (time(from) !== (mark?.at || 0)) return mark;
  const before = mark ? [...mark.before, { at: mark.at, known: mark.known, tally: mark.tally }].slice(-KEPT_BACK) : [];
  return { at: Math.max(now, (mark?.at || 0) + 1), known: strings(known, KNOWN_IDS), tally: readTally(tally), before };
}

/** The mark as it was before the finish made at `at`. Any other finish stays. */
export function reopenCatchUp(mark, at) {
  if (!mark || mark.at !== time(at)) return mark;
  const last = mark.before.at(-1);
  return last ? { ...last, before: mark.before.slice(0, -1) } : null;
}

/**
 * The mark without what a removed source left in it, also in the earlier marks. The favourite names are not tied to a
 * source, so all of them go: at most the end page says less until the next finish.
 * @param {ReturnType<typeof readCatchUp>} mark @param {string[]} ids   Items of the removed source
 */
export function forgetInCatchUp(mark, ids) {
  if (!mark) return null;
  const gone = new Set(ids);
  const without = (list) => list.filter((id) => !gone.has(id));
  const forget = ({ at, known, tally }) => ({
    at, known: without(known), tally: tally && { ...tally, quiet: [], of: [], upNextIds: without(tally.upNextIds), savedIds: without(tally.savedIds) },
  });
  return { ...forget(mark), before: mark.before.map(forget) };
}

/** The favourites whose section the person folded in Catch up, by key. Names only, and only for the person. */
export const readFolded = (value) => [...new Set(strings(value, FOLDED))];

/** @param {string[]} folded @param {{ fold?: unknown, open?: unknown }} change   What was just folded stays when the list is full */
export function changeFolded(folded, { fold, open }) {
  const opened = new Set(strings(open, FOLDED));
  return readFolded([...strings(fold, FOLDED), ...folded]).filter((key) => !opened.has(key)).slice(0, FOLDED);
}

/** What a window needs of the mark: not the earlier ones. */
export function catchUpStatus(mark) {
  return mark ? { at: mark.at, known: mark.known, tally: mark.tally } : null;
}

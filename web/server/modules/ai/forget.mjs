/**
 * Takes everything that an AI or learning made from some items out of what is kept: results, signals, places in
 * editions and daily checks, and events. Used for what the server has in memory, for its copies and for older files.
 */
import { forgetInChecks, forgetOutcomes } from './daily-check.mjs';
import { forgetLesson, signalsOf } from './habits.mjs';

/** A mark with this in front lets go of what the person did with the items too, and not only of the line. */
export const ACTIONS = 'actions:';

/**
 * What the person let go of on “Your algorithm”. For what the server has in memory, and for every copy.
 * @param {{ signals?: Record<string, any>, checks?: Record<string, import('./daily-check.mjs').Check> }} data   Changed in place
 * @param {string[]} marks   Lines by id, with or without ACTIONS in front, or `all`
 */
export function forgetLearnt({ signals = {}, checks = {}, labels = {}, labelPriorities = {} }, marks) {
  if (marks.includes('all')) {
    for (const record of [signals, checks, labels, labelPriorities]) for (const id of Object.keys(record)) delete record[id];
    return;
  }
  if (marks.includes('labels')) {
    for (const record of [labels, labelPriorities]) for (const id of Object.keys(record)) delete record[id];
  }
  for (const mark of marks) {
    if (mark === 'labels') continue;
    if (!mark.startsWith(ACTIONS)) {
      forgetLesson(signals, mark);
      continue;
    }
    const ids = [...signalsOf(signals, mark.slice(ACTIONS.length)).keys()];
    for (const id of ids) delete signals[id];
    forgetOutcomes(checks, ids);
  }
}

/** @param {{ finished?: Record<string, number>, judged?: { at: number, ids: string[], events: string[][] }[] }} data @param {(id: string) => boolean} isGone */
export function forgetInEvents(data, isGone) {
  for (const id of Object.keys(data.finished || {})) if (isGone(id)) delete data.finished[id];
  if (!data.judged) return;
  data.judged = data.judged
    .map(({ at, ids, events }) => ({ at, ids: ids.filter((id) => !isGone(id)), events: events.map((event) => event.filter((id) => !isGone(id))).filter((event) => event.length > 1) }))
    .filter(({ ids }) => ids.length > 1);
}

/**
 * Removes gone or private item IDs from persisted catch-up nomination `carry` state (arrays or nested records).
 * Numeric quota counters are preserved untouched.
 * @param {any} carry
 * @param {(id: string) => boolean} isGone
 * @returns {{ value: any, changed: boolean }}
 */
export function forgetInCarry(carry, isGone) {
  if (typeof isGone !== 'function' || carry == null) return { value: carry, changed: false };
  if (Array.isArray(carry)) {
    const next = carry.filter((entry) => {
      if (typeof entry === 'string') return !isGone(entry);
      if (entry && typeof entry === 'object' && typeof entry.id === 'string') return !isGone(entry.id);
      return true;
    });
    return { value: next, changed: next.length !== carry.length };
  }
  if (typeof carry === 'object') {
    let changed = false;
    const next = {};
    for (const [key, val] of Object.entries(carry)) {
      if (isGone(key)) {
        changed = true;
        continue;
      }
      if (typeof val === 'string' && isGone(val)) {
        changed = true;
        continue;
      }
      if (Array.isArray(val) || (val && typeof val === 'object')) {
        const cleaned = forgetInCarry(val, isGone);
        next[key] = cleaned.value;
        if (cleaned.changed) changed = true;
      } else {
        next[key] = val;
      }
    }
    return { value: changed ? next : carry, changed };
  }
  return { value: carry, changed: false };
}

/**
 * Removes gone or private item IDs from persisted catch-up queue state (`queue`, `judgedIds`, `lastScannedId`, `carry`).
 * @param {any} catchUp   Changed in place
 * @param {(id: string) => boolean} isGone
 */
export function forgetInCatchUp(catchUp, isGone) {
  if (!catchUp || typeof catchUp !== 'object') return;
  if (Array.isArray(catchUp.queue)) {
    const rawCursor = Number.isInteger(catchUp.cursor) && catchUp.cursor >= 0 ? catchUp.cursor : 0;
    const cursor = Math.min(rawCursor, catchUp.queue.length);
    let removedBeforeCursor = 0;
    const nextQueue = [];
    for (let i = 0; i < catchUp.queue.length; i += 1) {
      const id = catchUp.queue[i];
      if (isGone(id)) {
        if (i < cursor) removedBeforeCursor += 1;
      } else {
        nextQueue.push(id);
      }
    }
    catchUp.queue = nextQueue;
    catchUp.cursor = Math.max(0, Math.min(cursor - removedBeforeCursor, nextQueue.length));
  }
  if (Array.isArray(catchUp.judgedIds)) {
    catchUp.judgedIds = catchUp.judgedIds.filter((id) => !isGone(id));
  }
  if (typeof catchUp.lastScannedId === 'string' && isGone(catchUp.lastScannedId)) {
    catchUp.lastScannedId = null;
    catchUp.scanCursor = 0;
  }
  if (catchUp.carry !== undefined) {
    const cleaned = forgetInCarry(catchUp.carry, isGone);
    if (cleaned.changed) catchUp.carry = cleaned.value;
  }
}

/**
 * A written Brief without the paragraphs that cite something that is gone, and without its id. It then says so.
 * @param {any} edition @param {(id: string) => boolean} isGone @param {object} [why]   Added when a paragraph went
 */
export function withoutCited(edition, isGone, why = {}) {
  const clean = (one) => {
    if (!one?.refs) return one;
    const gone = new Set([...one.refs.map(({ id }) => id), ...(one.paragraphs || []).flatMap(({ ids = [] }) => ids)].filter(isGone));
    if (!gone.size) return one;
    const kept = (one.paragraphs || []).filter(({ ids = [] }) => !ids.some((id) => gone.has(id)));
    // The fuller text under a paragraph can cite more than the paragraph does.
    const losesMore = ({ more }) => Boolean(more?.ids?.some((id) => gone.has(id)));
    const paragraphs = kept.map((one) => (losesMore(one) ? { ...one, more: undefined } : one));
    return { ...one, refs: one.refs.filter(({ id }) => !gone.has(id)), paragraphs,
      ...(one.withdrawn || paragraphs.length < (one.paragraphs || []).length || kept.some(losesMore) ? { withdrawn: true, ...why } : {}) };
  };
  const cleaned = clean(edition);
  return cleaned.history ? { ...cleaned, history: cleaned.history.map(clean).filter((one) => one.paragraphs?.length) } : cleaned;
}

/**
 * @param {any} data   As in saved.mjs. Parts can be missing. Changed in place
 * @param {{ isGone: (id: string) => boolean, isMadeFromGone?: (id: string) => boolean, isGoneSource?: (key: string) => boolean }} what
 *   `isMadeFromGone` is for the summary of another item, `isGoneSource` for signals about items that are no longer there
 */
export function forgetMade(data, { isGone, isMadeFromGone = () => false, isGoneSource = () => false }) {
  for (const id of Object.keys(data.results || {})) if (isGone(id) || isMadeFromGone(id)) delete data.results[id];
  for (const id of Object.keys(data.labels || {})) if (isGone(id) || isMadeFromGone(id)) delete data.labels[id];
  for (const id of Object.keys(data.labelPriorities || {})) if (isGone(id) || isMadeFromGone(id)) delete data.labelPriorities[id];
  for (const [id, { sourceKey }] of Object.entries(data.signals || {})) if (isGone(id) || isGoneSource(sourceKey)) delete data.signals[id];
  for (const id of Object.keys(data.itemSummaries || {})) if (isGone(id) || isMadeFromGone(id)) delete data.itemSummaries[id];
  for (const id of Object.keys(data.itemNotes || {})) if (isGone(id) || isMadeFromGone(id)) delete data.itemNotes[id];
  // Kept under the favourite's name, so the whole entry goes, name and all.
  for (const [key, { seen }] of Object.entries(data.sourceWeek || {})) if (seen?.some((id) => isGone(id) || isMadeFromGone(id))) delete data.sourceWeek[key];
  if (data.writtenEdition) data.writtenEdition = withoutCited(data.writtenEdition, (id) => isGone(id) || isMadeFromGone(id));
  forgetInEvents(data, isGone);
  forgetInChecks(data.checks || {}, isGone);
  forgetInCatchUp(data.catchUp, (id) => isGone(id) || isMadeFromGone(id));
  for (const [record, lists] of [[data, ['untaught', 'arrived']], [data.page, ['top', 'more', 'pool']], [data.briefChoice, ['top', 'more']]]) {
    for (const name of lists) if (Array.isArray(record?.[name])) record[name] = record[name].filter((id) => !isGone(id));
  }
  if (data.briefChoice && !data.briefChoice.top?.length && !data.briefChoice.more?.length) data.briefChoice = null;
  for (const record of [data.page?.frozen, data.page?.held]) for (const id of Object.keys(record || {})) if (isGone(id)) delete record[id];
}

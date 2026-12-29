/**
 * Whether learning improves the order, checked privately. Once a day the order is kept, with the place that each item
 * would have had without what was learnt, and with only what was learnt about whole sources and topics. Later it is noted what the person opened or finished from it. Only numbers
 * and item ids, for 60 days, on this computer.
 */
import { algorithm } from './algorithm.mjs';
import { dayOf } from './day.mjs';

const DAY_MS = 86_400_000;
const KEEP_MS = 60 * DAY_MS;
const MAX_PLACES = 100;
export const CHECK_PREFIX = 'check-';

/**
 * @typedef {{ at: number, places?: Record<string, [place: number, placeWithout: number, outcome: 0 | 1 | 2, placeWithoutLinks?: number]>,
 *   editions?: import('./left-out.mjs').Edition[] }} Check
 *   Places start at 1. The outcome is 1 for opened and 2 for finished. Earlier versions kept no fourth number. `editions` are the front pages of that day
 */

/** The records of checks among others. @returns {Record<string, Check>} */
export const pickChecks = (records) => Object.fromEntries(Object.entries(records).filter(([id]) => id.startsWith(CHECK_PREFIX)));

export const checkId = (at) => CHECK_PREFIX + dayOf(at);

/**
 * @param {Record<string, Check>} checks   Changed in place
 * @param {{ id: string, rank: number, rankWithout: number, rankWithoutLinks: number }[]} entries   What could be opened now
 */
export function addCheck(checks, entries, at) {
  const placesBy = (rank) => new Map(entries.toSorted((a, b) => b[rank] - a[rank]).map(({ id }, index) => [id, index + 1]));
  const [withLearning, without, withoutLinks] = ['rank', 'rankWithout', 'rankWithoutLinks'].map(placesBy);
  const places = Object.fromEntries([...withLearning]
    .filter(([id, place]) => Math.min(place, without.get(id)) <= MAX_PLACES)
    .map(([id, place]) => [id, [place, without.get(id), 0, withoutLinks.get(id)]]));
  checks[checkId(at)] = { ...checks[checkId(at)], at, places };
  for (const [id, check] of Object.entries(checks)) if (at - check.at > KEEP_MS) delete checks[id];
}

/**
 * Note how far the person got with an item of the last order. Undoing it takes it back.
 * @param {Record<string, Check>} checks   Changed in place
 * @param {string | null} reading
 */
export function noteOutcome(checks, id, reading, at) {
  const last = Object.values(checks).reduce((latest, check) => (check.places && check.at > (latest?.at || 0) ? check : latest), null);
  if (!last || at - last.at > DAY_MS || !last.places[id]) return;
  last.places[id][2] = reading === 'finished' ? 2 : ['read', 'opened'].includes(reading) ? 1 : 0;
}

/** The items keep their places, and nothing says what the person did with them. @param {Record<string, Check>} checks @param {string[]} ids */
export function forgetOutcomes(checks, ids) {
  for (const { places = {} } of Object.values(checks)) for (const id of ids) if (places[id]) places[id][2] = 0;
}

/** @param {(id: string) => boolean} isGone */
export function forgetInChecks(checks, isGone) {
  for (const { places = {}, editions = [] } of Object.values(checks)) {
    for (const ids of [places, ...editions.map(({ entries }) => entries)]) for (const id of Object.keys(ids)) if (isGone(id)) delete ids[id];
    // The item that stood for the same event.
    for (const { entries } of editions) for (const entry of Object.values(entries)) if (entry[6] && isGone(entry[6])) entry.length = 6;
  }
}

/** A short summary for the person. @param {Record<string, Check>} checks */
export function describeChecks(checks) {
  const list = Object.values(checks).filter(({ places }) => places);
  const opened = list.flatMap(({ places }) => Object.values(places)).filter(([, , outcome]) => outcome > 0);
  const finished = opened.filter(([, , outcome]) => outcome === 2);
  const days = `${list.length} ${list.length === 1 ? 'day' : 'days'}`;
  if (!opened.length) return `Counterphase has kept the order of ${days}, and nothing was opened from it yet. Look again in a few days.`;
  const { items } = algorithm().page;
  const row = (label, part) => {
    const mean = (list, index) => (list.reduce((sum, places) => sum + places[index], 0) / list.length).toFixed(1);
    const average = (index) => (part.length ? mean(part, index) : '-');
    const first = (index) => part.filter((places) => places[index] <= items).length;
    // Only the days on which it was kept, so it can be about fewer items than the rest.
    const kept = part.filter((places) => places[3]);
    const links = kept.length ? `${mean(kept, 0)} / ${mean(kept, 3)}` : '-';
    return [label, String(part.length), average(0), average(1), String(first(0)), String(first(1)), links];
  };
  const rows = [
    ['', 'Items', 'Place', 'Place without', `In first ${items}`, 'Without', 'With / without links'],
    row('Opened', opened), row('Finished', finished),
  ];
  const widths = rows[0].map((_, column) => Math.max(...rows.map((cells) => cells[column].length)));
  return `${days}, ${opened.length} ${opened.length === 1 ? 'item' : 'items'} opened. A lower place is better: it was nearer the top.

${rows.map((cells) => cells.map((cell, column) => (column ? cell.padStart(widths[column]) : cell.padEnd(widths[column]))).join('  ').trimEnd()).join('\n')}

"Without" is the same order without what Counterphase learnt from you. People open what they see first, so this favours the
order that was shown. "Links" are creators, subjects and topics within one source. Give it two to four weeks before you draw a conclusion.`;
}

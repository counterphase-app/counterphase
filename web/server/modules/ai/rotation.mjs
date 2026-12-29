/**
 * What it means that the person keeps scrolling past a top pick: it gives way, and it is a weak "not now".
 *
 * The count is in the item's own signal, `exposed`: { count, first, last, out? }. `out` is when the pick really left the
 * top. While nothing else is known of the item its `did` is `exposed`; whatever the person does with it later takes its
 * place, and with it the "not now" is gone.
 *
 * None of this is in the lessons (habits.mjs), because those are told to a model. It only orders the person's own Feed.
 */
import { ROTATION } from '../../../src/shared/pickRotation.js';
import { subjectKey } from './names.mjs';

/** The weak "not now", in the terms of a dismissal. */
export const NOT_NOW = Object.freeze({
  /** One rotated pick counts this much of a dismissal. */
  share: 0.1,
  /** It says nothing about a source or subject below this many items of it, */
  leastItems: 5,
  /** within this time. */
  windowMs: 14 * 86_400_000,
  /** The most points that it can take from an item, for its source and subjects together. */
  most: 5,
});

/** @typedef {{ count: number, first: number, last: number, out?: number }} Exposed */

/** One more visit in which it was seen and left, or the same when the last one is not over. @param {Exposed} [before] @returns {Exposed} */
export function addExposure(before, at) {
  if (!before) return { count: 1, first: at, last: at };
  if (at - before.last < ROTATION.visitGapMs) return before;
  return { ...before, count: before.count + 1, last: at };
}

/** Whether a pick gives way. `isCertain`: very likely wanted; it never stays shorter than an ordinary one. @param {Exposed} [exposed] */
export function isRested(exposed, isCertain, at) {
  if (!exposed) return false;
  if (exposed.out) return true;
  if (exposed.count < ROTATION.exposures) return false;
  return !isCertain || exposed.count >= ROTATION.certainExposures || at - exposed.first >= ROTATION.certainMs;
}

/** From this score an item is in the top band. @param {number[]} scores   Of the last week's items */
export function topBand(scores) {
  const sorted = [...scores].sort((a, b) => b - a);
  return Math.max(ROTATION.topScore, sorted[Math.max(0, Math.ceil(sorted.length * ROTATION.topShare) - 1)] ?? 0);
}

/**
 * What the weak signals take from the other items of a source or about a subject, as points for one item.
 * @param {Record<string, any>} signals
 * @param {number} at
 * @param {{ habits: { sourcePoints: number, doubt: number }, links: { subjectPoints: number } }} weights
 * @returns {(sourceKey: string, subjects?: string[]) => number}   Zero or less
 */
export function notNowPoints(signals, at, { habits, links }) {
  const counts = new Map();
  for (const { did, exposed, sourceKey, subjects = [] } of Object.values(signals)) {
    if (did !== 'exposed' || !exposed?.out || at - exposed.out > NOT_NOW.windowMs) continue;
    for (const key of new Set([`source ${sourceKey}`, ...subjects.map((name) => `subject ${subjectKey(name)}`)])) counts.set(key, (counts.get(key) || 0) + 1);
  }
  // The mean of a habit (habits.mjs) for items that were all dismissed, with each counted for its small share.
  const points = (key, most) => {
    const count = counts.get(key) || 0;
    const weight = count * NOT_NOW.share;
    return count < NOT_NOW.leastItems ? 0 : (-most * weight) / ((weight + habits.doubt) * 2);
  };
  return (sourceKey, subjects = []) => (counts.size
    ? Math.max(-NOT_NOW.most, points(`source ${sourceKey}`, habits.sourcePoints) + Math.max(-links.subjectPoints, subjects.reduce((sum, name) => sum + points(`subject ${subjectKey(name)}`, links.subjectPoints), 0)))
    : 0);
}

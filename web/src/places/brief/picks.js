import { isFeedItem } from '../feed/edition.js';
import { briefAgePlaces, isTopPlace } from '../../shared/feed-decision.js';

const agedRank = (item, now) => (item.feedPlace?.rank ?? Infinity) + briefAgePlaces(item, now);
/** The Feed's rank with the Brief's decay by age; at the same place the newer one goes first. */
export const byBriefRank = (now) => (a, b) => {
  const [one, other] = [agedRank(a, now), agedRank(b, now)];
  return (one === other ? 0 : one - other) || (b.publishedAt || 0) - (a.publishedAt || 0);
};

/**
 * Keeps in place what the person has seen, and gives every other place to the best of the rest.
 * @template {{ id: string }} T
 * @param {T[]} fresh   In today's order
 * @param {string[]} seen   What was on the screen, in the order it stood there
 * @param {(item: T) => boolean} [isFirst]   What goes first whatever was seen: a pin
 */
export function keepSeen(fresh, seen, isFirst = () => false) {
  if (!seen?.length) return fresh;
  const byId = new Map(fresh.map((item) => [item.id, item]));
  const first = fresh.filter(isFirst);
  return [...new Set([...first, ...seen.map((id) => byId.get(id)).filter(Boolean), ...fresh])];
}

/**
 * One row for each author or source at a time: the first in the order given stays, the others wait in the Feed. A pin
 * always stays, and holds its author's place. @template T @param {T[]} items @param {(item: T) => string} keyOf
 * @param {(item: T) => boolean} [isKept]
 */
export function onePerSource(items, keyOf, isKept = () => false) {
  const taken = new Set(items.filter(isKept).map(keyOf));
  return items.filter((item) => {
    if (isKept(item)) return true;
    const key = keyOf(item);
    if (taken.has(key)) return false;
    taken.add(key);
    return true;
  });
}

/**
 * How many items came since the hold began and would stand above something seen. Never counts a private one: the count
 * is words on the page, which an agent may read.
 * @param {any[]} fresh   In today's order  @param {number} most   How many places there are
 */
export function newAbove(fresh, seen, known, most) {
  if (!seen?.length || !known) return 0;
  const lowest = Math.max(...seen.map((id) => fresh.findIndex((item) => item.id === id)));
  return fresh.slice(0, most).filter((item, index) => index < lowest && !seen.includes(item.id) && !known.has(item.id) && !item.private).length;
}

/**
 * The Feed's top, as the person sees it under Priority (Don't miss, then Worth knowing): the server's one decision
 * (`feedPlace`) in its rank, less a place for each day of age (BRIEF_AGE). Items that stand in only while nothing is
 * sorted (`provisional`) count only when nothing sorted is in the top yet. Never what the person lowered, hid or handled.
 */
export function feedTopIds(items, now = Date.now()) {
  const top = items.filter((item) => isTopPlace(item.feedPlace) && isFeedItem(item) && !item.lowered && !item.hiddenBy
    && (item.pageView?.status ?? item.status) === 'active');
  const sorted = top.filter((item) => !item.feedPlace.provisional);
  return (sorted.length ? sorted : top).sort(byBriefRank(now)).map((item) => item.id);
}

/**
 * How long each kind of thing stays. What the person made is never here: saved, pinned and postponed items, notes,
 * highlights, rules and choices stay until the person deletes them.
 *
 * Lists show a kind for as many days as the person chose. An item of a feed is deleted three days later, so that a
 * longer choice brings it back. Mail only leaves the lists.
 */
import { FEED_MODULES, moduleOfItem } from '../../item-modules.mjs';

export const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
export const DAY_CHOICES = Object.freeze([2, 3, 5, 7, 14, 30]);
export const DEFAULT_LIMITS = Object.freeze({ mailDays: 7, feedDays: 7 });
export const GRACE_DAYS = 3;
export const LATEST_EPISODES = 10;
/** While the person is away for longer than the lists reach back, the best of what would leave stays for them. */
export const AWAY = Object.freeze({ items: 5, perSource: 2, score: 70 });
/** A longer gap than this between two clean-ups: the computer was off, or somebody set the clock. */
const GAP_MS = 3 * DAY_MS;

/** @typedef {{ mailDays: number, feedDays: number }} Limits */

/** @returns {Limits} */
export const readLimits = (saved) => ({
  mailDays: DAY_CHOICES.includes(saved?.mailDays) ? saved.mailDays : DEFAULT_LIMITS.mailDays,
  feedDays: DAY_CHOICES.includes(saved?.feedDays) ? saved.feedDays : DEFAULT_LIMITS.feedDays,
});

export const isKept = (state) => Boolean(state && (state.saved || state.pinned || state.briefDay || state.status === 'later' || state.userNote));
export const isFeedItem = (item) => FEED_MODULES.includes(moduleOfItem(item) || '');
const sourceOf = ({ sourceId, feedUrl }) => sourceId || feedUrl;

/** The newest episodes of each podcast, whatever their age. @param {{ kind?: string, publishedAt: number }[]} items @returns {Set<any>} */
export function latestEpisodes(items) {
  const counts = new Map();
  const latest = new Set();
  for (const item of items.filter(({ kind }) => kind === 'podcast').sort((a, b) => b.publishedAt - a.publishedAt)) {
    const count = (counts.get(sourceOf(item)) || 0) + 1;
    counts.set(sourceOf(item), count);
    if (count <= LATEST_EPISODES) latest.add(item);
  }
  return latest;
}

/**
 * Whether the lists show an item. Mail that nobody read stays, because only the person can say that it does not matter.
 * @param {any} item @param {any} state
 * @param {{ limits: Limits, at: number, latest: Set<any>, isUnfinished: (id: string) => boolean }} now
 */
export function isListed(item, state, { limits, at, latest, isUnfinished }) {
  if (isKept(state)) return true;
  if (item.kind === 'mail') return !(state?.read || state?.status === 'done') || item.publishedAt >= at - limits.mailDays * DAY_MS;
  if (!isFeedItem(item)) return true;
  return item.publishedAt >= at - limits.feedDays * DAY_MS || (item.awayUntil || 0) > at || latest.has(item) || isUnfinished(item.id);
}

/** Items of feeds that were published before this are deleted, and not fetched again. @param {Limits} limits @param {number} at */
export const oldestKept = ({ feedDays }, at) => at - (feedDays + GRACE_DAYS) * DAY_MS;

/** What is worth keeping for someone who was not there: what their AI rated highly, from different sources. */
export function bestWhileAway(items, scoreOf) {
  const counts = new Map();
  const best = [];
  for (const item of items.filter(({ id }) => scoreOf(id) >= AWAY.score).sort((a, b) => scoreOf(b.id) - scoreOf(a.id) || b.publishedAt - a.publishedAt)) {
    const count = counts.get(sourceOf(item)) || 0;
    if (count >= AWAY.perSource || best.length >= AWAY.items) continue;
    counts.set(sourceOf(item), count + 1);
    best.push(item);
  }
  return best;
}

/**
 * The time that a clean-up may count with. After a gap it is the time before the gap, for a day. So a clock that was
 * set wrong for a moment deletes nothing, and neither does the first minute after a month away.
 *
 * @param {{ at: number, before?: number, until?: number } | null} saved   What the last clean-up gave
 * @param {number} at
 * @returns {{ time: number, saved: { at: number, before?: number, until?: number } }}
 */
export function cleanUpTime(saved, at) {
  if (!saved || at < saved.at - HOUR_MS) return { time: at, saved: { at } };
  const isWaiting = saved.until && saved.at < saved.until;
  if (at - saved.at > GAP_MS) {
    const before = isWaiting ? saved.before ?? saved.at : saved.at;
    return { time: before, saved: { at, before, until: at + DAY_MS } };
  }
  if (saved.until && at < saved.until) return { time: saved.before ?? at, saved: { ...saved, at } };
  return { time: at, saved: { at } };
}

/**
 * Evidence from what the person does, for Feed Priority, when they stated no preference that covers an item.
 *
 * One kind, local and never sent to a model as such: `source`, a public source whose items the person has finished,
 * saved or kept again and again. Its new items can reach the top. A single play, a few opens or a show that posts
 * rarely are not evidence on their own (Astra's review, 21 Dec 2026): they go to the model as clues instead
 * (`personSignal` and `cadence` in the sorting request), and the model judges.
 *
 * See docs/PRIORITY-DIAGNOSIS-2026-12-21.md for why this exists at all: a profile with sources but no stated interests
 * had nothing in Don't miss or Worth knowing.
 */

const DAY_MS = 86_400_000;
/** Signals older than this say little about what the person follows now. */
export const ENGAGEMENT_DAYS = 120;
/** From this many points a source counts as one the person engages with: two finishes or saves, never one start. */
export const ENGAGED_POINTS = 4;
/** A new item: published within this time. */
export const FRESH_MS = 3 * DAY_MS;
/** A show that publishes at most this many episodes in 14 days (about four a week) counts as a show, not a news wire. */
export const SHOW_MAX_IN_WINDOW = 8;
const WINDOW_MS = 14 * DAY_MS;
/** Where these items sit among the evidence. Below most stated-interest matches, above Standard's Lower priority line. */
export const SOURCE_FLOOR = 55;
/** Listening to most of an episode counts as finishing it. A start counts for nothing here. */
const FINISHED_RATIO = 0.8;

const STRONG = new Set(['finished', 'saved', 'pinned', 'mattered', 'addedToBrief']);
const MEDIUM = new Set(['read', 'later']);
const AGAINST = new Set(['dismissed', 'left', 'unpinned']);
const SHOW_KINDS = new Set(['podcast', 'video']);

/**
 * Points one signal gives its source: a finish or save 2, a substantial read 1.5, a bare open or a start 0, an unopened
 * dismissal -1. More and Less count 3 either way.
 * @param {import('./learning.mjs').Signal} signal
 */
export function signalPoints(signal) {
  const did = signal.did || (signal.act === 'read' ? 'opened' : signal.act);
  const visit = signal.visit || {};
  let points = 0;
  if (STRONG.has(did)) points = 2;
  else if (MEDIUM.has(did)) points = 1.5;
  if ((Number(visit.playedRatio) || 0) >= FINISHED_RATIO) points = Math.max(points, 2);
  if (!points && AGAINST.has(did) && !visit.opened) points = -1;
  if (signal.feedback?.wish === 'more') points += 3;
  else if (signal.feedback?.wish === 'less') points -= 3;
  return points;
}

/**
 * Points per public source from the person's signals.
 * @param {Record<string, import('./learning.mjs').Signal>} signals
 * @returns {Map<string, number>}
 */
export function sourceEngagement(signals, at) {
  const points = new Map();
  for (const signal of Object.values(signals || {})) {
    const key = signal?.sourceKey;
    if (!key || /^(?:mail|calendar|note):/i.test(String(key))) continue;
    if (at - Math.max(signal.at || 0, signal.feedback?.at || 0) > ENGAGEMENT_DAYS * DAY_MS) continue;
    const value = signalPoints(signal);
    if (value) points.set(key, (points.get(key) || 0) + value);
  }
  return points;
}

/**
 * How many episodes each show published in the 14-day window, and its newest active episode.
 * @param {Array<{ id: string, kind?: string, status?: string, publishedAt?: number }>} items
 * @param {(item: object) => string | undefined} sourceKeyOf
 * @returns {Map<string, { count: number, newest?: { id: string, publishedAt: number } }>}
 */
export function showStats(items, sourceKeyOf, at) {
  const shows = new Map();
  for (const item of items) {
    if (!SHOW_KINDS.has(item.kind) || !Number.isFinite(item.publishedAt) || at - item.publishedAt > WINDOW_MS) continue;
    const key = sourceKeyOf(item);
    if (!key) continue;
    const show = shows.get(key) || { count: 0 };
    show.count += 1;
    if (item.status === 'active' && (!show.newest || item.publishedAt > show.newest.publishedAt)) show.newest = { id: item.id, publishedAt: item.publishedAt };
    shows.set(key, show);
  }
  return shows;
}

/**
 * The evidence for one item, or null.
 * @param {{ id: string, kind?: string, status?: string, publishedAt?: number }} item
 * @param {{ sourceKey?: string, score?: number, engagement: Map<string, number>, isLearningOn: boolean, at: number }} context
 * @returns {{ kind: 'source', score: number, why: string } | null}
 */
export function behaviourEvidence(item, { sourceKey, score, engagement, isLearningOn, at }) {
  if (!isLearningOn || !sourceKey || item.status !== 'active' || !Number.isFinite(item.publishedAt) || at - item.publishedAt > FRESH_MS) return null;
  const isShow = SHOW_KINDS.has(item.kind);
  const points = engagement.get(sourceKey) || 0;
  const base = Number.isFinite(score) ? score : 0;
  // A low score on an article from a source can mean advertising. An episode of a show is the content itself.
  if (points < ENGAGED_POINTS || (!isShow && base < 20)) return null;
  // A post has no end to read to. Its source can be a whole account with many people, so it is not "someone".
  const why = item.kind === 'video' ? 'New from a channel you keep watching.' : isShow ? 'New episode of a show you keep listening to.'
    : item.kind === 'social' ? 'New from a source you often read.' : 'New from a source you often read to the end.';
  return { kind: 'source', score: Math.max(base, SOURCE_FLOOR), why };
}

/**
 * Clues for the model about a source, never evidence on their own: how often the person finished or saved its items,
 * and whether it is a show that posts rarely. @returns {{ engagement?: 'repeated' | 'some' | 'against', cadence?: 'rare' }}
 */
export function sourceClues({ kind, sourceKey, isFollowed }, { engagement, shows }) {
  const points = sourceKey ? engagement?.get(sourceKey) || 0 : 0;
  const show = SHOW_KINDS.has(kind) && isFollowed && sourceKey ? shows?.get(sourceKey) : null;
  return {
    ...(points >= ENGAGED_POINTS ? { engagement: 'repeated' } : points > 0 ? { engagement: 'some' } : points < 0 ? { engagement: 'against' } : {}),
    ...(show && show.count <= SHOW_MAX_IN_WINDOW ? { cadence: 'rare' } : {}),
  };
}

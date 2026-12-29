/**
 * Feed author lift above source average using the local people store.
 *
 * - Replaces the creator bonus with the author's lift above the source average.
 * - Counts a single-author feed once (author lift = 0 when the feed has only one author).
 * - Keeps the combined adjustment (people, sources, topics, subjects) within ±50.
 * - Frequent mail correspondence alone gives posts no lift (only Feed score applies).
 */
import { peopleWeights, summarizePersonSignal } from './evidence.mjs';
import { isSourceNotPerson, normalizeIdentity, plainName } from './identities.mjs';

const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));
const round2 = (value) => Math.round(value * 100) / 100;

/**
 * Extract the author identity of a feed or social item.
 * Returns null for mail/events/notes, private items, or sources-not-people (editorial teams, multi-author bylines).
 * @param {any} item
 * @param {string} [sourceKey]
 */
export function extractItemAuthorIdentity(item, sourceKey = item?.sourceId || item?.feedUrl || '') {
  if (!item || item.private) return null;
  if (['mail', 'event', 'note'].includes(item.kind)) return null;

  let identity = null;
  if (item.kind === 'social') {
    // Shipped social items carry `extra.network` (`Mastodon` | `Bluesky` | `X`) and a handle:
    // `extra.handle` (`@name@host` | `@name.bsky.social`) for Mastodon/Bluesky, or the bare
    // `extra.xHandle` for X. Any older `extra.service/server/authorId/stableId` fields still win.
    const network = String(item.extra?.network || '').trim().toLowerCase();
    const sourceService = /^social:([^:]+):/.exec(String(sourceKey))?.[1] || '';
    const service = item.extra?.service || network || sourceService;
    const server = item.extra?.server || '';
    const stableId = item.extra?.authorId || item.extra?.stableId || '';
    const handle = item.extra?.xHandle || item.extra?.handle || item.author || '';
    if (service && (stableId || handle)) {
      identity = normalizeIdentity({
        kind: 'social',
        service,
        server,
        stableId,
        handle,
        label: item.extra?.authorName || item.author || handle,
      });
    }
  }

  if (!identity && item.author && sourceKey) {
    identity = normalizeIdentity({
      kind: 'byline',
      source: sourceKey,
      sourceLabel: item.sourceLabel || '',
      name: item.author,
    });
  }

  if (!identity) return null;
  if (isSourceNotPerson(identity).isSource) return null;
  return identity;
}

/**
 * Determine which feed sourceKeys are single-author feeds from a list of items.
 * A feed counts as single-author when all items with a valid author share one author
 * (or the author name matches the feed/source label).
 *
 * @param {any[]} items
 * @returns {Set<string>}
 */
export function detectSingleAuthorFeeds(items) {
  /** @type {Map<string, Set<string>>} */
  const authorsBySource = new Map();
  /** @type {Map<string, string>} */
  const labelBySource = new Map();

  for (const item of items) {
    if (!item || ['mail', 'event', 'note'].includes(item.kind)) continue;
    const sourceKey = item.sourceId || item.feedUrl || '';
    if (!sourceKey) continue;
    if (item.sourceLabel && !labelBySource.has(sourceKey)) labelBySource.set(sourceKey, item.sourceLabel);
    const ident = extractItemAuthorIdentity(item, sourceKey);
    if (!ident) continue;
    const set = authorsBySource.get(sourceKey) || new Set();
    set.add(ident.key);
    authorsBySource.set(sourceKey, set);
  }

  const single = new Set();
  for (const [sourceKey, keys] of authorsBySource.entries()) {
    if (keys.size <= 1) {
      single.add(sourceKey);
      continue;
    }
    const label = plainName(labelBySource.get(sourceKey) || '');
    if (label && [...keys].every((k) => k.endsWith(`:${label}`))) single.add(sourceKey);
  }
  return single;
}

/**
 * Compute author lift above source average using the people store.
 *
 * @param {{
 *   peopleStore: ReturnType<typeof import('./store.mjs').createPeopleStore>,
 *   item: any,
 *   sourceKey?: string,
 *   sourceAverageScore?: number,
 *   isSingleAuthorFeed?: boolean,
 *   otherPoints?: number,
 *   now?: number,
 *   weights?: ReturnType<typeof peopleWeights>,
 * }} params
 */
export function computeFeedAuthorLift({
  peopleStore,
  item,
  sourceKey = item?.sourceId || item?.feedUrl || '',
  sourceAverageScore = 0,
  isSingleAuthorFeed = false,
  otherPoints = 0,
  now = Date.now(),
  weights = peopleWeights(),
}) {
  const cap = weights.togetherPoints ?? 50;
  const maxPerson = weights.maxPoints ?? 20;

  if (!peopleStore || !item || item.private) {
    return { authorLift: 0, combinedPoints: round2(clamp(otherPoints, cap)), personId: null, why: '' };
  }

  if (peopleStore.effectiveMode(now).mode === 'off') {
    return { authorLift: 0, combinedPoints: 0, personId: null, why: '' };
  }

  const identity = extractItemAuthorIdentity(item, sourceKey);
  if (!identity) {
    return { authorLift: 0, combinedPoints: round2(clamp(otherPoints, cap)), personId: null, why: '' };
  }

  const scored = peopleStore.scoreIdentity(identity, now);
  if (!scored || scored.choices?.notImportant) {
    return { authorLift: 0, combinedPoints: round2(clamp(otherPoints, cap)), personId: scored?.personId || null, why: '' };
  }

  // Only Feed score lifts feed items — frequent mail correspondence alone gives posts zero lift!
  const feedScore = scored.feed.score;

  // Single-author feeds count once (no extra author lift stacked on top of source score)
  if (isSingleAuthorFeed) {
    return {
      authorLift: 0,
      combinedPoints: round2(clamp(otherPoints, cap)),
      personId: scored.personId,
      why: feedScore > 0 ? scored.whyFeed : '',
    };
  }

  const baseline = Math.max(0, Number(sourceAverageScore) || 0);
  const authorLift = round2(Math.max(0, Math.min(maxPerson, feedScore - baseline)));
  const combinedPoints = round2(clamp(otherPoints + authorLift, cap));

  return {
    authorLift,
    combinedPoints,
    personId: scored.personId,
    why: authorLift > 0 ? scored.whyFeed : '',
  };
}

/**
 * Compact, strictly anonymous people-signal summary for a non-private feed/social item
 * to include in the agent ranking prompt (no names, IDs, handles or why-lines).
 * Returns null for private items, mail/events/notes, unknown authors, or when learning is off.
 *
 * @param {{
 *   peopleStore: ReturnType<typeof import('./store.mjs').createPeopleStore>,
 *   item: any,
 *   sourceKey?: string,
 *   isSingleAuthorFeed?: boolean,
 *   now?: number,
 * }} params
 */
export function summarizeFeedAuthorSignal({
  peopleStore,
  item,
  sourceKey = item?.sourceId || item?.feedUrl || '',
  isSingleAuthorFeed = false,
  now = Date.now(),
}) {
  if (!peopleStore || !item || item.private) return null;
  if (['mail', 'event', 'note'].includes(item.kind)) return null;
  if (peopleStore.effectiveMode(now).mode === 'off') return null;

  const identity = extractItemAuthorIdentity(item, sourceKey);
  if (!identity) return null;

  const scored = peopleStore.scoreIdentity(identity, now);
  if (!scored) return null;

  const weights = peopleWeights();
  const hasFav = !scored.choices?.notImportant && scored.feed.starting >= weights.favouritePoints;
  const hasFollow = !scored.choices?.notImportant && scored.feed.starting >= weights.followPoints && scored.feed.starting < weights.favouritePoints;
  return summarizePersonSignal({
    choices: scored.choices || {},
    feedCounts: scored.feed?.counts,
    hasFollow,
    hasFav,
    isSingleAuthorFeed,
  });
}

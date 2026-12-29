/**
 * One decision per Feed story: where it goes and why. The server makes it (server/modules/ai/order.mjs) and sends it with
 * each item as `feedPlace`; Feed shows it and the Brief chooses only from its top (Test 6, Astra's recovery proposal,
 * cause 1). Without a server decision (the demo, a snapshot file, an older server) the browser runs this same function,
 * so there is still only one rule.
 *
 * Places:
 * - `lead`: Don’t miss. At most three, the strongest, one per source.
 * - `pick`: Worth knowing. A few more, varied by source. With nothing sorted yet, the newest item of a few followed
 *   sources stands in (`provisional`), so a new person never faces an empty or endless screen.
 * - `more`: other good choices, under Show more.
 * - `lower`: weak items (rated below the line, put aside, private, older than the sorting window), under Lower priority.
 *   Old is measured from the newest item here, however highly an old one is rated, so it never leads newer ones.
 *   Don't miss is stricter (`mayLead`): nothing past the time items are kept, and nothing older than two days while
 *   its source has something newer. What the person pinned, saved or left unfinished is exempt.
 * - `waiting`: not sorted yet.
 *
 * The model judges (its importance and reason); local code only enforces the person's own choices, privacy and variety.
 * Evidence from what the person stated or did keeps a strong item ahead of an equally rated one.
 */
import { feedSortPlace } from './sorted.js';

/** Don’t miss. */
export const SUMMARY_PRIORITY_LIMIT = 12;
export const LEADS = 3;
/** Worth knowing, after the leads, by the person's choice of amount. */
export const PICKS = Object.freeze({ calm: 4, balanced: 9, more: 15 });
/** The model's line between a good choice and a weak one (Standard: 40, as the sorting prompt's "a reason"). */
export const GOOD_LINE = Object.freeze({ calm: 50, balanced: 40, more: 30 });
/** From here the model gave a strong reason (prompt: 70 or more, at most one in ten), or the server marked it lifted. */
export const STRONG_LINE = Object.freeze({ calm: 70, balanced: 60, more: 55 });
/** Good choices per source in the top. */
export const PER_SOURCE = Object.freeze({ calm: 1, balanced: 2, more: 3 });
/** Strong items per source in the top: more than good ones, still not one source filling the screen. */
export const STRONG_PER_SOURCE = Object.freeze({ calm: 2, balanced: 4, more: 5 });
/** Newest items from followed sources shown while nothing is sorted yet. */
export const PROVISIONAL = Object.freeze({ calm: 3, balanced: 5, more: 8 });
/** Bounded within-group lift for a favourite (Decision 8). Never moves an item into Don't miss or out of Lower priority. */
export const FAVOURITE_LIFT = 8;
/**
 * The Brief's own order only: after its first day a pick stands one place lower for each day of its age, so a
 * twelve-day-old one gives way to what is new. Stored scores, the Feed and Mail do not know it; a pinned pick is exempt.
 */
export const BRIEF_AGE = Object.freeze({ freeDays: 1, placesPerDay: 1 });
/** This much older than the newest item is old news (the sorting window, server/modules/ai/order.mjs). */
const OLD_AFTER_MS = 14 * 86_400_000;
/** Don't miss is for what is fresh: older than this, an item does not lead while its source has something newer. */
export const FRESH_MS = 2 * 86_400_000;

const EVIDENCE = new Set(['favourite', 'friend', 'interest', 'goal', 'habit', 'source', 'chosen']);
const amountOf = (amount) => (Object.hasOwn(PICKS, amount) ? amount : 'balanced');
export const sourceOf = (item) => item.sourceLabel || item.feedUrl || item.author || item.id;
const orderOf = (item) => (Number.isFinite(item.sortOrder) ? item.sortOrder : Infinity);
const newestFirst = (a, b) => (b.publishedAt || 0) - (a.publishedAt || 0) || String(a.id).localeCompare(String(b.id));
const foldName = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

function favouriteSetOf(list) {
  if (!list) return null;
  if (list instanceof Set) return list.size ? list : null;
  if (!Array.isArray(list) || !list.length) return null;
  const out = new Set();
  for (const raw of list) {
    const key = foldName(raw);
    if (key) out.add(key);
  }
  return out.size ? out : null;
}

export function isFavouriteForRanking(item, favSet) {
  if (!item) return false;
  if (item.personFavourite || item.priorityEvidence?.kind === 'favourite') return true;
  if (!favSet) return false;
  const source = foldName(item.sourceLabel || item.publisherName || '');
  const author = foldName(item.author || '');
  if ((source && favSet.has(source)) || (author && favSet.has(author))) return true;
  if (item.kind === 'social') {
    const cleanAuthor = foldName(String(item.author || '').replace(/\s+\(@[^)\s]+\)$/i, ''));
    const rawHandle = String(item.extra?.xHandle || item.authorHandle || item.extra?.handle || '').trim();
    const bareHandle = foldName(rawHandle.replace(/^@/, ''));
    return Boolean((cleanAuthor && favSet.has(cleanAuthor)) || (bareHandle && (favSet.has(bareHandle) || favSet.has(`@${bareHandle}`))));
  }
  return false;
}

/**
 * Reorder items strictly within one group using the bounded favourite lift.
 * Never changes group membership or overrides stronger evidence levels.
 */
export function orderGroupWithFavourites(groupItems, { favourites, favouritesRankHigher = true, scoreOf, levelOf } = {}) {
  if (groupItems.length <= 1) return groupItems;
  const favSet = favouriteSetOf(favourites);
  const isFavourite = (item) => favouritesRankHigher !== false && isFavouriteForRanking(item, favSet);
  // `orderLift` is what the first few items about a subject say (server/modules/ai/habits.mjs, earlyPoints).
  if (!groupItems.some((item) => isFavourite(item) || item.orderLift)) return groupItems;
  const scored = groupItems.map((item, index) => {
    const rawScore = scoreOf ? scoreOf(item, index) : (Number.isFinite(item.score) ? item.score : Number.isFinite(item.priorityEvidence?.score) ? item.priorityEvidence.score : null);
    const hasScore = Number.isFinite(rawScore);
    const base = hasScore ? rawScore : (groupItems.length - index) * 4;
    const lifted = (isFavourite(item) ? FAVOURITE_LIFT : 0) + (item.orderLift || 0);
    const level = levelOf ? levelOf(item) : 0;
    return { item, index, chosen: isChosen(item) ? 1 : 0, level, effective: base + lifted };
  });
  return scored
    .sort((a, b) => b.chosen - a.chosen || b.level - a.level || b.effective - a.effective || a.index - b.index)
    .map(({ item }) => item);
}

/**
 * Within each tier, the aged items after the newer ones. The tiers keep the places they hold.
 * @param {any[]} items @param {(item: any) => { tier?: number, aged?: boolean } | undefined} decisionOf
 */
export function agedLast(items, decisionOf) {
  const tierOf = (item) => decisionOf(item)?.tier ?? 0;
  const queues = new Map();
  for (const item of items) queues.set(tierOf(item), [...(queues.get(tierOf(item)) || []), item]);
  for (const queue of queues.values()) queue.sort((a, b) => Number(Boolean(decisionOf(a)?.aged)) - Number(Boolean(decisionOf(b)?.aged)));
  return items.map((item) => queues.get(tierOf(item)).shift());
}
const isChosen = (item) => Boolean(item.pinned || item.sectionChoice === 'for-you');
/** How many places a Brief pick stands lower for its age. */
export function briefAgePlaces(item, now = Date.now()) {
  if (isChosen(item) || !Number.isFinite(item.publishedAt)) return 0;
  return Math.max(0, (now - item.publishedAt) / 86_400_000 - BRIEF_AGE.freeDays) * BRIEF_AGE.placesPerDay;
}
/** Seen and left often enough: it gives way to what is new (server/modules/ai/rotation.mjs). */
const isRested = (item) => Boolean(item.rested || item.feedPlace?.rested) && !isChosen(item);
const isPutAside = (item) => Boolean(item.lowered || item.sectionChoice === 'more');
/** An item picked to refill For you once earlier picks were read: a strong case, sorted or not, unless rated weak. */
const isRefillPick = (item) => Boolean(item.forYouPick && !isPutAside(item));

/** How strong the case is: 3 the person's own pick, 2.5 stated evidence, 2 strong model rating, 1 good, 0 weak. */
function strengthOf(item, amount) {
  if (isChosen(item)) return { level: 3, score: 100, evidence: { kind: 'chosen' } };
  const stated = item.priorityEvidence && EVIDENCE.has(item.priorityEvidence.kind) ? item.priorityEvidence : null;
  const isFavouriteEvidence = stated?.kind === 'favourite';
  // A match to an interest, goal or habit counts only when the model also rated the item above the line.
  // Favourite alone never promotes an item into Don't miss or rescues a weak item (Decision 8).
  const evidence = !isFavouriteEvidence && stated && ['interest', 'goal', 'habit'].includes(stated.kind) && Number.isFinite(stated.score) && stated.score < GOOD_LINE[amount]
    ? null
    : isFavouriteEvidence ? null : stated;
  const score = Number.isFinite(item.score) ? item.score : Number.isFinite(stated?.score) ? stated.score : undefined;
  if (evidence) return { level: 2.5, score: Math.max(score ?? 0, evidence?.score ?? 0, 50), evidence };
  if (item.lowPriority || item.belowLine) return { level: 0, score: score ?? 0 };
  if (Number.isFinite(score) && score < GOOD_LINE[amount]) return { level: 0, score };
  // A refill pick lifts a good or unsorted item; it never overrides the model's low rating.
  if (isRefillPick(item)) return { level: 2, score: Math.max(score ?? 0, STRONG_LINE[amount]) };
  if (Number.isFinite(score)) {
    return { level: score >= STRONG_LINE[amount] || item.priority === 'lifted' ? 2 : 1, score, ...(isFavouriteEvidence ? { evidence: stated } : {}) };
  }
  return { level: item.priority === 'lifted' ? 2 : 1, score: item.priority === 'lifted' ? 70 : 45, ...(isFavouriteEvidence ? { evidence: stated } : {}) };
}

/**
 * Whether the top may hold it: the person can tell why. Their own choice, evidence, the model's reason, or the Brief
 * already highlighting it (it then has to be on top, so that Brief and Feed agree). A bare rating is not a reason:
 * the sorting prompt asks for one with every importance of 40 or more. Without a server decision (an older server or
 * a snapshot), the server's own lifted mark stands for the verdict it was given; the server decides before it lifts.
 * Items without a model rating were placed by local rules and need no reason here.
 */
function hasReason(item, strength) {
  // Without a model's rating (no AI, sorting off, local rules) there is no bare rating to doubt: the rules placed it.
  if (!Number.isFinite(item.score)) return true;
  return strength.level >= 3 || Boolean(strength.evidence) || Boolean(reasonOf(item, strength.evidence))
    || (item.pagePlace !== undefined && item.pagePlace !== null) || item.priority === 'lifted';
}

/** The reason the person reads beside an item in the top: the evidence, then the model's own short reason. */
export function reasonOf(item, evidence) {
  if (evidence?.kind === 'chosen') return '';
  return String(evidence?.why || item.why || '').trim();
}

/**
 * @param {object[]} items   Feed items (reading, podcast, video, social), already without story copies
 * @param {{ sortingOff?: boolean, amount?: 'calm' | 'balanced' | 'more', favourites?: string[] | Set<string>, favouritesRankHigher?: boolean, keepDays?: number, now?: number }} [options]
 *   `keepDays` is the person's "Keep items for"; `now` the clock it is measured by.
 * @returns {Map<string, { place: 'lead' | 'pick' | 'more' | 'lower' | 'waiting', reason?: string, evidence?: string, provisional?: true, rested?: true, older?: number, rank: number }>}
 */
export function decideFeed(items, { sortingOff = false, amount: chosenAmount = 'balanced', favourites, favouritesRankHigher = true, keepDays, now = Date.now() } = {}) {
  const amount = amountOf(chosenAmount);
  const decisions = new Map();
  const candidates = [];
  /** Good ratings without a reason the person could read: under Show more, never on top. */
  const unexplained = [];
  const waiting = [];
  const lower = [];
  const outside = [];
  // A date ahead of the clock does not make everything else old.
  let newestAt = 0;
  /** The publish times of what is here, by source. */
  const times = new Map();
  for (const item of items) {
    if (!item?.id || !Number.isFinite(item.publishedAt) || (item.status && item.status !== 'active')) continue;
    if (feedSortPlace(item, { sortingOff }) === 'private') continue;
    const at = Math.min(item.publishedAt, now);
    newestAt = Math.max(newestAt, at);
    times.set(sourceOf(item), [...(times.get(sourceOf(item)) || []), at]);
  }
  const isOld = (item) => Number.isFinite(item.publishedAt) && item.publishedAt < newestAt - OLD_AFTER_MS;
  const isHeld = (item) => isChosen(item) || Boolean(item.saved || item.unfinished);
  /** Older than two days, and its source has something newer than this. */
  const isPassed = (item) => item.publishedAt < now - FRESH_MS && (times.get(sourceOf(item)) || []).some((at) => at > item.publishedAt);
  const isPastKeep = (item) => Boolean(keepDays) && item.publishedAt < now - keepDays * 86_400_000;
  const mayLead = (item) => isHeld(item) || !(isPastKeep(item) || isPassed(item));
  for (const item of items) {
    if (!item?.id) continue;
    const sortPlace = feedSortPlace(item, { sortingOff });
    if (!isChosen(item) && (isPutAside(item) || sortPlace === 'private' || item.status && item.status !== 'active')) {
      lower.push(item);
      continue;
    }
    if (!isChosen(item) && (sortPlace === 'outside' || isOld(item))) {
      outside.push(item);
      continue;
    }
    if (!isChosen(item) && !isRefillPick(item) && sortPlace === 'unsorted') {
      waiting.push(item);
      continue;
    }
    const strength = strengthOf(item, amount);
    if (strength.level === 0) lower.push(item);
    else if (hasReason(item, strength)) candidates.push({ item, ...strength });
    else unexplained.push({ item, ...strength });
  }
  const best = (a, b) => b.level - a.level || b.score - a.score || orderOf(a.item) - orderOf(b.item) || newestFirst(a.item, b.item);
  candidates.sort(best);

  const used = new Map();
  const take = (candidate, place, extra = {}) => {
    const source = sourceOf(candidate.item);
    used.set(source, (used.get(source) || 0) + 1);
    decisions.set(candidate.item.id, {
      place, ...extra,
      ...(isRested(candidate.item) ? { rested: true } : {}),
      ...(candidate.evidence ? { evidence: candidate.evidence.kind } : {}),
      ...(reasonOf(candidate.item, candidate.evidence) ? { reason: reasonOf(candidate.item, candidate.evidence) } : {}),
    });
  };
  const count = (source) => used.get(source) || 0;
  // Don’t miss: the strongest, one per source; strong cases first (candidates are in that order), then good ones.
  // What was seen and left often takes a place only when nothing else is there for it.
  const fresh = candidates.filter(({ item }) => !isRested(item));
  const rested = candidates.filter(({ item }) => isRested(item));
  const strong = fresh.filter((c) => c.level >= 2);
  const leading = [...fresh, ...rested].filter(({ item }) => mayLead(item));
  /** When the lead of each source was published. */
  const leadAt = new Map();
  for (const first of leading) {
    if (decisions.size >= LEADS) break;
    const source = sourceOf(first.item);
    if (first.level < 3 && count(source)) continue;
    // A strong source is stood for by its newest strong item, not by its highest rated one.
    const candidate = first.level < 2 || isHeld(first.item) ? first : leading
      .filter((c) => sourceOf(c.item) === source && c.level >= first.level && c.level < 3 && isRested(c.item) === isRested(first.item))
      .sort((a, b) => newestFirst(a.item, b.item))[0];
    take(candidate, 'lead');
    leadAt.set(source, candidate.item.publishedAt);
    const older = (times.get(source) || []).filter((at) => at < candidate.item.publishedAt).length;
    if (older) decisions.get(candidate.item.id).older = older;
  }
  /** More than two days older than its source's lead: it folds behind that one, under Show more. */
  const isBehindLead = (item) => !isHeld(item) && item.publishedAt < leadAt.get(sourceOf(item)) - FRESH_MS;
  // Worth knowing: the person's own picks and every other strong case first, a few per source, then good choices,
  // varied by source.
  const picks = PICKS[amount];
  const pickCount = () => [...decisions.values()].filter(({ place }) => place === 'pick').length;
  // With only a few sources, variety cannot fill the room: the best remaining good choices do, still best first.
  for (const [pool, cap] of [[strong, STRONG_PER_SOURCE[amount]], [fresh, PER_SOURCE[amount]], [fresh, Infinity], [rested, Infinity]]) {
    for (const candidate of pool) {
      if (pickCount() >= picks) break;
      if (decisions.has(candidate.item.id) || isBehindLead(candidate.item)) continue;
      if (candidate.level < 3 && count(sourceOf(candidate.item)) >= cap) continue;
      take(candidate, 'pick');
    }
  }
  // Nothing sorted yet: the newest item of a few followed sources, one each, so the first screen is short and useful.
  // Read or not: skipping what was read would put that source's older item in its place.
  const top = decisions.size;
  if (top < LEADS + picks && waiting.length) {
    const room = Math.min(PROVISIONAL[amount], LEADS + picks - top);
    const seen = new Set(decisions.size ? [...used.keys()] : []);
    const newest = [...waiting].sort(newestFirst);
    let added = 0;
    for (const item of newest) {
      if (added >= room) break;
      const source = sourceOf(item);
      if (seen.has(source)) continue;
      seen.add(source);
      added += 1;
      decisions.set(item.id, { place: 'pick', provisional: true, reason: 'New from a source you follow. Not sorted yet.' });
    }
  }
  // Under Worth knowing an item over two days old stands below the newer ones that are as strong.
  for (const [id, decision] of decisions) {
    if (decision.place !== 'pick') continue;
    const candidate = candidates.find(({ item }) => item.id === id);
    const item = candidate?.item || waiting.find((one) => one.id === id);
    decision.tier = candidate?.level ?? 0;
    if (item && !isHeld(item) && item.publishedAt < now - FRESH_MS) decision.aged = true;
  }
  for (const candidate of [...candidates, ...unexplained.sort(best)]) {
    if (!decisions.has(candidate.item.id)) decisions.set(candidate.item.id, { place: 'more', ...(isRested(candidate.item) ? { rested: true } : {}), ...(candidate.evidence ? { evidence: candidate.evidence.kind } : {}) });
  }
  for (const item of waiting) if (!decisions.has(item.id)) decisions.set(item.id, { place: 'waiting' });
  const weakScore = (item) => (Number.isFinite(item.score) ? item.score : -1);
  for (const item of [...lower].sort((a, b) => weakScore(b) - weakScore(a) || orderOf(a) - orderOf(b) || newestFirst(a, b))) decisions.set(item.id, { place: 'lower' });
  for (const item of outside) decisions.set(item.id, { place: 'lower', outside: true });

  // Bounded lift of favourites and first subjects within each group only: never moves items across group boundaries.
  const byId = new Map(items.filter((item) => item?.id).map((item) => [item.id, item]));
  const strengthScore = new Map([...candidates, ...unexplained].map(({ item, score }) => [item.id, score]));
  const strengthLevel = new Map([...candidates, ...unexplained].map(({ item, level }) => [item.id, level]));
  const liftOptions = {
    favourites,
    favouritesRankHigher,
    levelOf: (item) => strengthLevel.get(item.id) ?? 0,
    scoreOf: (item) => strengthScore.get(item.id) ?? (Number.isFinite(item.score) ? item.score : Number.isFinite(item.priorityEvidence?.score) ? item.priorityEvidence.score : null),
  };
  const buckets = { lead: [], pick: [], more: [], waiting: [], lower: [], outside: [] };
  for (const [id, decision] of decisions) {
    const item = byId.get(id);
    if (!item) continue;
    const key = decision.outside ? 'outside' : decision.place;
    (buckets[key] || buckets.lower).push(item);
  }
  const orderedIds = [
    ...orderGroupWithFavourites(buckets.lead, liftOptions),
    ...agedLast(orderGroupWithFavourites(buckets.pick, liftOptions), (item) => decisions.get(item.id)),
    ...orderGroupWithFavourites(buckets.more, liftOptions),
    ...buckets.waiting,
    ...orderGroupWithFavourites(buckets.lower, liftOptions),
    ...buckets.outside,
  ].map(({ id }) => id);
  let rank = 0;
  const finalDecisions = new Map();
  for (const id of orderedIds) {
    const decision = decisions.get(id);
    if (!decision) continue;
    decision.rank = rank++;
    finalDecisions.set(id, decision);
  }
  return finalDecisions;
}

/**
 * Whether a decision puts an item in the Feed's top (Don’t miss or Worth knowing), where the Brief may choose it. A
 * provisional pick counts: while nothing is sorted the Brief and the Feed show the same few.
 */
export const isTopPlace = (decision) => decision?.place === 'lead' || decision?.place === 'pick';

/**
 * The decision for each item: the server's when it sent one, otherwise this module's, made over the same items.
 * @returns {Map<string, ReturnType<typeof decideFeed> extends Map<string, infer D> ? D : never>}
 */
export function feedDecisions(items, options) {
  // What the person just did here wins until the server has seen it: what they put aside is no longer on top.
  const local = (item) => (isPutAside(item) && !isChosen(item) ? { ...item.feedPlace, place: 'lower' } : item.feedPlace);
  // A decision made before the item's sorting changed is stale: then the whole list is decided here again, so the
  // top never holds an item twice.
  const isStale = (item) => {
    const isWaiting = feedSortPlace(item, options) === 'unsorted';
    const { place, provisional } = item.feedPlace;
    return isWaiting ? !(place === 'waiting' || provisional || item.forYouPick || isChosen(item)) : place === 'waiting' || Boolean(provisional);
  };
  const withServer = items.filter((item) => item?.feedPlace?.place);
  if (withServer.some(isStale)) return decideFeed(items, options);
  if (withServer.length && withServer.length === items.filter((item) => item?.id).length) {
    return new Map(withServer.map((item) => [item.id, local(item)]));
  }
  const decided = decideFeed(items.filter((item) => !item?.feedPlace?.place), options);
  for (const item of withServer) decided.set(item.id, local(item));
  return decided;
}

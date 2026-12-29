/**
 * People evidence scoring, decay, caps, daily limits, minimum evidence,
 * starting values, explicit choices and human-readable "Why this?" sentences.
 *
 * Stores IDs, kind, weight and date — never message text.
 */
import { algorithm } from '../ai/algorithm.mjs';

export const DAY_MS = 86_400_000;
const MONTH_MS = 30 * DAY_MS;

export const DEFAULT_PEOPLE_WEIGHTS = Object.freeze({
  contactPoints: 2,
  followPoints: 1,
  favouritePoints: 15,
  familyPoints: 12,
  startedThreadPoints: 2,
  repliedPoints: 3,
  fastReplyBonus: 0.5,
  fastReplyMinReplies: 10,
  readPostPoints: 1,
  repliedPostPoints: 2,
  pinnedPoints: 3,
  addedToBriefPoints: 2.5,
  unpinnedPoints: -0.3,
  minItems: 3,
  minDays: 2,
  maxPerDay: 5,
  halfLifeDays: 30,
  maxPoints: 20,
  togetherPoints: 50,
});

export function peopleWeights() {
  try {
    return { ...DEFAULT_PEOPLE_WEIGHTS, ...(algorithm().people || {}) };
  } catch {
    return DEFAULT_PEOPLE_WEIGHTS;
  }
}

export const STARTING_KINDS = new Set(['contact', 'follow', 'favourite', 'family']);
export const BEHAVIOURAL_KINDS = new Set(['started-thread', 'replied', 'read-post', 'replied-post', 'pinned', 'added-to-brief', 'unpinned']);

/** Normalise kind aliases (e.g. 'vip' / 'favourite/vip' -> 'favourite'). */
export function normalizeEvidenceKind(kind) {
  const clean = String(kind || '').trim().toLowerCase();
  if (clean === 'vip' || clean === 'favorite' || clean === 'favourite/vip' || clean === 'favorite/vip') return 'favourite';
  if (STARTING_KINDS.has(clean) || BEHAVIOURAL_KINDS.has(clean)) return clean;
  return null;
}

/** Place ('mail' | 'feed') for a given evidence kind and identity. */
export function placeOfEvidence(kind, identityKind, explicitPlace) {
  if (explicitPlace === 'mail' || explicitPlace === 'feed') return explicitPlace;
  if (kind === 'contact' || kind === 'family' || kind === 'started-thread' || kind === 'replied') return 'mail';
  if (kind === 'follow' || kind === 'read-post' || kind === 'replied-post') return 'feed';
  if (kind === 'favourite' || kind === 'pinned' || kind === 'added-to-brief' || kind === 'unpinned') return identityKind === 'email' ? 'mail' : 'feed';
  return 'feed';
}

/** Base weight for an evidence kind from algorithm.jsonc. */
export function baseWeightOf(kind, weights = peopleWeights()) {
  switch (kind) {
    case 'contact': return weights.contactPoints;
    case 'follow': return weights.followPoints;
    case 'favourite': return weights.favouritePoints;
    case 'family': return weights.familyPoints;
    case 'started-thread': return weights.startedThreadPoints;
    case 'replied': return weights.repliedPoints;
    case 'read-post': return weights.readPostPoints;
    case 'replied-post': return weights.repliedPostPoints;
    case 'pinned': return weights.pinnedPoints;
    case 'added-to-brief': return weights.addedToBriefPoints;
    case 'unpinned': return weights.unpinnedPoints;
    default: return 0;
  }
}

/** Calendar day key in UTC (YYYY-MM-DD) for deterministic day-counting across hosts. */
export function calendarDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

const round2 = (n) => Math.round(n * 100) / 100;

/** Median of a sorted or unsorted array of positive numbers, or null when fewer than `min`. */
export function medianReplyMs(entries, minCount) {
  const times = entries
    .filter((e) => e.kind === 'replied' && Number.isFinite(e.replyMs) && e.replyMs >= 0)
    .map((e) => e.replyMs)
    .sort((a, b) => a - b);
  if (times.length < minCount) return null;
  const mid = Math.floor(times.length / 2);
  return times.length % 2 === 1 ? times[mid] : (times[mid - 1] + times[mid]) / 2;
}

/**
 * Deduplicate behavioural evidence so only the strongest action counts once per conversation or post.
 * Entries without a `refId` count as distinct items by their own `id`.
 * @param {any[]} entries
 */
export function strongestPerRef(entries) {
  // Older outbox evidence used the local thread ID while Sent copies used the
  // RFC reference. Only join those keys when the records point to the same parent.
  const mailReply = (entry) => entry.place === 'mail' && entry.kind === 'replied' && entry.sourceId && entry.itemId && entry.refId;
  const partKey = (entry, id) => JSON.stringify([entry.sourceId, id]);
  const byParent = new Map();
  for (const entry of entries) {
    if (mailReply(entry) && entry.refId.startsWith('<')) byParent.set(partKey(entry, entry.itemId), entry.refId);
  }
  const aliases = new Map();
  for (const entry of entries) {
    if (!mailReply(entry) || entry.refId.startsWith('<')) continue;
    const canonical = byParent.get(partKey(entry, entry.itemId));
    if (canonical) aliases.set(partKey(entry, entry.refId), canonical);
  }
  /** @type {Map<string, any>} */
  const best = new Map();
  for (const entry of entries) {
    const refId = (mailReply(entry) && aliases.get(partKey(entry, entry.refId))) || entry.refId;
    const key = refId ? `ref:${entry.place}:${refId}` : `id:${entry.id}`;
    const prev = best.get(key);
    if (!prev || entry.weight > prev.weight || (entry.weight === prev.weight && entry.at > prev.at)) {
      best.set(key, entry);
    }
  }
  return [...best.values()];
}

/**
 * Compute starting value for a person in one place ('mail' | 'feed').
 * Uses the highest applicable starting value. Starting values apply immediately and never fade.
 */
export function startingValueForPlace(person, identityRecords, place, weights = peopleWeights()) {
  const choices = person.choices || {};
  if (choices.notImportant) return 0;
  let highest = 0;
  if (choices.important) highest = Math.max(highest, weights.favouritePoints);
  if (place === 'mail' && choices.family && !choices.notFamily) {
    highest = Math.max(highest, weights.familyPoints);
  }
  for (const ident of identityRecords) {
    const start = ident.starting || {};
    if (place === 'mail' && start.contact) highest = Math.max(highest, weights.contactPoints);
    if (place === 'feed' && start.follow) highest = Math.max(highest, weights.followPoints);
    if (start.favourite && (!start.favourite.places || start.favourite.places.includes(place))) {
      highest = Math.max(highest, weights.favouritePoints);
    }
    if (place === 'mail' && start.family && !choices.notFamily) {
      highest = Math.max(highest, weights.familyPoints);
    }
  }
  return highest;
}

/**
 * Score one place ('mail' | 'feed') for a person from their linked identities.
 * @param {any} person
 * @param {any[]} identityRecords
 * @param {'mail' | 'feed'} place
 * @param {number} now
 * @param {{ weights?: typeof DEFAULT_PEOPLE_WEIGHTS, usualMedianReplyMs?: number | null, learningOff?: boolean }} [options]
 */
export function scorePersonPlace(person, identityRecords, place, now, options = {}) {
  const weights = options.weights || peopleWeights();
  const choices = person.choices || {};

  // Collect all behavioural evidence across linked identities for this place
  const rawEntries = identityRecords.flatMap((ident) => (ident.evidence || []).filter((e) => e.place === place && BEHAVIOURAL_KINDS.has(e.kind)));
  const deduped = strongestPerRef(rawEntries);

  // Count distinct days and items
  /** @type {Map<string, any[]>} */
  const byDay = new Map();
  for (const entry of deduped) {
    const day = calendarDay(entry.at);
    const list = byDay.get(day) || [];
    list.push(entry);
    byDay.set(day, list);
  }

  const itemCount = deduped.length;
  const distinctDays = byDay.size;
  const meetsMinimum = itemCount >= weights.minItems && distinctDays >= weights.minDays;

  // Off removes learned effects everywhere (starting values from explicit choices & habits are suppressed in scoring)
  if (options.learningOff) {
    return {
      score: 0,
      starting: 0,
      decayed: 0,
      itemCount,
      distinctDays,
      meetsMinimum,
      counts: countByKind(deduped, now),
    };
  }

  if (choices.notImportant) {
    return {
      score: 0,
      starting: 0,
      decayed: 0,
      itemCount,
      distinctDays,
      meetsMinimum,
      counts: countByKind(deduped, now),
    };
  }

  const starting = startingValueForPlace(person, identityRecords, place, weights);
  const median = place === 'mail' ? (options.usualMedianReplyMs ?? null) : null;

  let decayed = 0;
  const hasExplicitPinOrAdd = deduped.some((e) => e.kind === 'pinned' || e.kind === 'added-to-brief');
  if (meetsMinimum || hasExplicitPinOrAdd) {
    for (const dayEntries of byDay.values()) {
      // Max 5 items per person per day: keep the strongest 5 for that day
      const capped = [...dayEntries]
        .sort((a, b) => effectiveWeight(b, median, weights) - effectiveWeight(a, median, weights) || b.at - a.at)
        .slice(0, weights.maxPerDay);
      for (const entry of capped) {
        const ageMs = Math.max(0, now - entry.at);
        const factor = 0.5 ** (ageMs / (weights.halfLifeDays * DAY_MS));
        decayed += effectiveWeight(entry, median, weights) * factor;
      }
    }
  }

  decayed = round2(decayed);
  const score = round2(Math.max(0, Math.min(weights.maxPoints, starting + decayed)));
  return {
    score,
    starting,
    decayed,
    itemCount,
    distinctDays,
    meetsMinimum,
    counts: countByKind(deduped, now),
  };
}

function effectiveWeight(entry, median, weights) {
  let w = entry.weight;
  if (entry.kind === 'replied' && median !== null && Number.isFinite(entry.replyMs) && entry.replyMs < median) {
    w += weights.fastReplyBonus;
  }
  return w;
}

function countByKind(entries, now) {
  const recent = { total: 0, replied: 0, 'started-thread': 0, 'read-post': 0, 'replied-post': 0, pinned: 0, 'added-to-brief': 0, unpinned: 0 };
  const all = { total: 0, replied: 0, 'started-thread': 0, 'read-post': 0, 'replied-post': 0, pinned: 0, 'added-to-brief': 0, unpinned: 0 };
  for (const e of entries) {
    all.total += 1;
    if (Object.hasOwn(all, e.kind)) all[e.kind] += 1;
    if (now - e.at <= MONTH_MS) {
      recent.total += 1;
      if (Object.hasOwn(recent, e.kind)) recent[e.kind] += 1;
    }
  }
  return { all, recent };
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const countWord = (n) => (n >= 0 && n < NUMBER_WORDS.length ? NUMBER_WORDS[n] : String(n));
const plural = (n, singular, many) => `${countWord(n)} ${n === 1 ? singular : many}`;

/**
 * Plain-English "Why this?" explanation for a person, overall or for one place.
 * E.g. "You replied to Jo in four conversations this month."
 */
export function describePersonWhy(person, identityRecords, scores, { place = 'any' } = {}) {
  const name = person.name || identityRecords[0]?.label || 'this person';
  const choices = person.choices || {};

  if (choices.notImportant) return 'Marked as not important.';

  const mailCounts = scores.mail.counts;
  const feedCounts = scores.feed.counts;

  const activityForMail = () => {
    if (mailCounts.recent.replied > 0) return `You replied to ${name} in ${plural(mailCounts.recent.replied, 'conversation', 'conversations')} this month.`;
    if (mailCounts.recent['started-thread'] > 0) return `You started ${plural(mailCounts.recent['started-thread'], 'conversation', 'conversations')} with ${name} this month.`;
    if (mailCounts.all.replied > 0) return `You replied to ${name} in ${plural(mailCounts.all.replied, 'conversation', 'conversations')}.`;
    if (mailCounts.all['started-thread'] > 0) return `You started ${plural(mailCounts.all['started-thread'], 'conversation', 'conversations')} with ${name}.`;
    if (mailCounts.all.pinned > 0) return `You pinned ${mailCounts.all.pinned} ${mailCounts.all.pinned === 1 ? 'item' : 'items'} from ${name}.`;
    if (mailCounts.all['added-to-brief'] > 0) return `You added ${mailCounts.all['added-to-brief']} ${mailCounts.all['added-to-brief'] === 1 ? 'item' : 'items'} from ${name} for today.`;
    return '';
  };

  const activityForFeed = () => {
    if (feedCounts.recent['replied-post'] > 0) return `You replied to ${plural(feedCounts.recent['replied-post'], 'post', 'posts')} by ${name} this month.`;
    if (feedCounts.recent['read-post'] > 0) return `You read ${plural(feedCounts.recent['read-post'], 'post', 'posts')} by ${name} this month.`;
    if (feedCounts.all['replied-post'] > 0) return `You replied to ${plural(feedCounts.all['replied-post'], 'post', 'posts')} by ${name}.`;
    if (feedCounts.all['read-post'] > 0) return `You read ${plural(feedCounts.all['read-post'], 'post', 'posts')} by ${name}.`;
    if (feedCounts.all.pinned > 0) return `You pinned ${feedCounts.all.pinned} ${feedCounts.all.pinned === 1 ? 'post' : 'posts'} by ${name}.`;
    if (feedCounts.all['added-to-brief'] > 0) return `You added ${feedCounts.all['added-to-brief']} ${feedCounts.all['added-to-brief'] === 1 ? 'post' : 'posts'} by ${name} for today.`;
    return '';
  };

  const hasContact = identityRecords.some((i) => i.starting?.contact);
  const hasFollow = identityRecords.some((i) => i.starting?.follow);
  const hasFav = identityRecords.some((i) => i.starting?.favourite);

  if (place === 'feed') {
    const feedAct = activityForFeed();
    if (choices.important || hasFav) return feedAct ? `Marked as important. ${feedAct}` : 'Marked as important.';
    if (feedAct) return feedAct;
    if (hasFollow) return `You follow ${name}.`;
    return '';
  }

  if (place === 'mail') {
    const mailAct = activityForMail();
    if (choices.family && !choices.notFamily) return mailAct ? `Confirmed family. ${mailAct}` : 'Marked as family.';
    if (choices.important || hasFav) return mailAct ? `Marked as important. ${mailAct}` : 'Marked as important.';
    if (mailAct) return mailAct;
    if (hasContact) return `${name} is in your contacts.`;
    return '';
  }

  // Overall description for Your algorithm → People
  const parts = [];
  if (choices.family && !choices.notFamily) parts.push('Confirmed family.');
  if (choices.important || hasFav) parts.push('Marked as important.');
  const mailAct = activityForMail();
  const feedAct = activityForFeed();
  if (mailAct) parts.push(mailAct);
  if (feedAct) parts.push(feedAct);
  if (!parts.length) {
    if (hasContact && hasFollow) parts.push(`In your contacts and followed by you.`);
    else if (hasContact) parts.push(`${name} is in your contacts.`);
    else if (hasFollow) parts.push(`You follow ${name}.`);
    else parts.push('Not enough activity yet.');
  }
  return parts.join(' ');
}

/**
 * Compact, strictly anonymous people-signal summary for the ranking prompt (feed/social items).
 * Contains ZERO names, person IDs, handles, addresses or why-lines.
 * Only feed engagement and explicit choices are included (mail correspondence alone adds nothing).
 *
 * @param {{ choices?: Record<string, any>, feedCounts?: { recent?: Record<string, number>, all?: Record<string, number> }, hasFollow?: boolean, hasFav?: boolean, isSingleAuthorFeed?: boolean }} params
 * @returns {{ important?: true, family?: true, notImportant?: true, follows?: true, engagement?: 'high' | 'medium' | 'low', singleAuthorFeed?: true } | null}
 */
export function summarizePersonSignal({ choices = {}, feedCounts = { recent: {}, all: {} }, hasFollow = false, hasFav = false, isSingleAuthorFeed = false } = {}) {
  const recentReplies = (Number(feedCounts?.recent?.['replied-post']) || 0) + (Number(feedCounts?.recent?.pinned) || 0) + (Number(feedCounts?.recent?.['added-to-brief']) || 0);
  const recentReads = Number(feedCounts?.recent?.['read-post']) || 0;
  const allReplies = (Number(feedCounts?.all?.['replied-post']) || 0) + (Number(feedCounts?.all?.pinned) || 0) + (Number(feedCounts?.all?.['added-to-brief']) || 0);
  const allReads = Number(feedCounts?.all?.['read-post']) || 0;
  const allTotal = Number(feedCounts?.all?.total) || (allReplies + allReads);

  const engagement = (recentReplies >= 2 || recentReads >= 4 || allReplies >= 4 || allReads >= 8)
    ? 'high'
    : (recentReplies >= 1 || recentReads >= 2 || allReplies >= 2 || allReads >= 3)
      ? 'medium'
      : allTotal >= 1
        ? 'low'
        : undefined;

  const cue = {
    ...(!choices.notImportant && (choices.important || hasFav) ? { important: true } : {}),
    ...(!choices.notImportant && choices.family && !choices.notFamily ? { family: true } : {}),
    ...(choices.notImportant ? { notImportant: true } : {}),
    ...(!choices.notImportant && hasFollow ? { follows: true } : {}),
    ...(!choices.notImportant && engagement ? { engagement } : {}),
  };
  if (!Object.keys(cue).length) return null;
  if (isSingleAuthorFeed) cue.singleAuthorFeed = true;
  return cue;
}

/**
 * Pure local catch-up ranking module: no database, no clock, no network.
 *
 * - Enforces privacy, permission, hidden, done, and snooze gates BEFORE any scoring, grouping, or nomination.
 * - Scores every eligible item 0–100 from explicit cues first (goals, interests/less, important people,
 *   unanswered direct requests, deadlines, source/author cues, explicit More/Less), with capped learned
 *   penalties and optional `learningOff` / cold-start handling. Relevance is computed BEFORE age decay.
 * - Applies an additive-only `freshnessBonus(ageMs)` (max 5 points, halving every 3 days).
 * - Produces two orders (`byRelevance`, `withFreshness`) over deduplicated mail threads and feed stories,
 *   preserving distinct new facts as `alsoIds`.
 * - Nominates protected slots (4 best all ages, 2 older alternating 7–20d / 21+d with borrowing,
 *   1 uncertain/conflicting, 1 rotating unseen from an under-represented source) with unmet `carry`
 *   and a stable rotating `cursor`, while keeping explicit pins and "always show" nominated.
 */

import { isItemOpenForAgent } from './agent-first.mjs';
import { evaluateItemGoals } from './goals.mjs';
import { matchReports, groupReports } from './event-groups.mjs';
import { loweredBy } from '../layout/less.mjs';
import { matchItemAgainstInterests } from '../../../src/state/interests.js';

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
export const FRESHNESS_MAX = 5;
export const FRESHNESS_HALF_LIFE_MS = 3 * DAY_MS;

export const OLDER_NEAR_MIN_DAYS = 7;
export const OLDER_FAR_MIN_DAYS = 21;

export const BASE_RELEVANCE = 30;
export const LEARNED_BOOST_CAP = 14;
export const LEARNED_PENALTY_CAP = -12;
export const LEARNED_BULK_REQUEST_PENALTY_CAP = -8;

const ALLOWED_PERMISSION_VALUES = new Set(['allowed', 'agent', 'public', 'open', true]);
const ALLOWED_AI_VALUES = new Set(['agent', 'allowed', 'public', 'open', 'cloud', 'local', true]);
const BLOCKED_PRIVACY_VALUES = new Set(['private', 'unknown', 'no-ai', 'none', 'denied', 'local-only', false]);
const DONE_STATUSES = new Set(['done', 'completed', 'archived', 'dismissed']);
const MAIL_KINDS = new Set(['mail', 'email', 'message']);

const DIRECT_REQUEST_RE = /\b(?:can you|could you|would you|will you|please\s+(?:reply|confirm|send|review|approve|sign|let me know|get back|respond|check|update|share|fill|complete|advise|clarify)|need(?:s)?\s+your\s+(?:reply|response|approval|confirmation|input|signature|review|decision|answer)|let me know|waiting\s+(?:on|for)\s+(?:you|your)|action\s+required|response\s+(?:needed|requested)|reply\s+requested|follow(?:ing)?\s+up|rsvp|urgent\s+request)\b/i;
const DEADLINE_TODAY_TEXT_RE = /\b(?:due\s+today|deadline\s+(?:is\s+)?today|by\s+(?:end\s+of\s+(?:the\s+)?day|eod|5\s*pm)\s+today|expires\s+today)\b/i;
const RESOLUTION_TEXT_RE = /\b(?:never\s*mind|disregard|no\s+longer\s+needed|all\s+sorted|already\s+(?:handled|resolved|sorted|done|taken\s+care\s+of)|please\s+ignore\s+(?:my\s+)?(?:previous|earlier)|cancel(?:led|ing)?\s+(?:this\s+)?request|request\s+withdrawn|withdrawn|problem\s+solved|thanks,?\s+all\s+set)\b/i;
const BULK_SENDER_RE = /\b(?:noreply|no-reply|newsletter|digest|marketing|promo|promotions|notifications?|updates?|mailer-daemon|donotreply|automated)\b/i;

const TOKEN_RE = /\p{N}+(?:[.,:/%-]\p{N}+)*|[\p{L}\p{M}]+/gu;
const FACT_NUMBER_RE = /\d+(?:[.,:/%-]\d+)*%?/g;
const STOP_WORDS = new Set([
  'about', 'after', 'again', 'against', 'also', 'been', 'before', 'being', 'between', 'both',
  'could', 'does', 'doing', 'down', 'during', 'each', 'from', 'further', 'have', 'having', 'here',
  'hers', 'herself', 'himself', 'into', 'itself', 'just', 'more', 'most', 'myself', 'once', 'only',
  'other', 'ours', 'over', 'same', 'should', 'some', 'such', 'than', 'that', 'their', 'theirs',
  'them', 'themselves', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'under',
  'until', 'very', 'were', 'what', 'when', 'where', 'which', 'while', 'whom', 'will', 'with',
  'would', 'your', 'yours', 'said', 'says', 'report', 'reports', 'article', 'story', 'update',
  'today', 'yesterday', 'week', 'month', 'year', 'news', 'latest',
]);

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const cleanText = (value) => (typeof value === 'string' ? value.trim() : '');
const lower = (value) => cleanText(value).toLowerCase();

function toSet(input) {
  if (!input) return null;
  if (input instanceof Set) return input;
  if (Array.isArray(input)) return new Set(input);
  return null;
}

function hasInCollection(collection, value) {
  if (!collection || value === undefined || value === null || value === '') return false;
  if (collection instanceof Set) return collection.has(value);
  if (Array.isArray(collection)) return collection.includes(value);
  if (typeof collection === 'object') return Boolean(collection[value]);
  return false;
}

function lookupMap(mapOrObj, key) {
  if (!mapOrObj || !key) return undefined;
  if (mapOrObj instanceof Map) return mapOrObj.get(key);
  if (typeof mapOrObj === 'object' && Object.prototype.hasOwnProperty.call(mapOrObj, key)) {
    return mapOrObj[key];
  }
  return undefined;
}

function toTimestamp(value) {
  if (Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function getItemTimestamp(item) {
  if (!item || typeof item !== 'object') return null;
  for (const field of ['publishedAt', 'receivedAt', 'createdAt', 'timestamp', 'date']) {
    const ts = toTimestamp(item[field]);
    if (ts !== null) return ts;
  }
  return null;
}

export function getSourceKey(item) {
  if (!item || typeof item !== 'object') return '';
  return cleanText(
    item.sourceKey
    || item.source
    || item.feedUrl
    || item.sourceId
    || item.sourceLabel
    || item.sender
    || item.from
    || '',
  );
}

function getSenderKey(item) {
  if (!item || typeof item !== 'object') return '';
  const raw = item.senderEmail || item.fromEmail || item.sender || item.from || '';
  if (typeof raw === 'object' && raw !== null) {
    return lower(raw.email || raw.address || raw.name || '');
  }
  const str = cleanText(raw);
  const angleMatch = str.match(/<([^>]+)>/);
  return lower(angleMatch ? angleMatch[1] : str);
}

function getAuthorKey(item) {
  if (!item || typeof item !== 'object') return '';
  return lower(item.author || item.creator || item.byline || '');
}

function isMailItem(item) {
  return MAIL_KINDS.has(lower(item?.kind));
}

function getThreadKey(item) {
  if (!item || typeof item !== 'object') return '';
  if (typeof item.threadId === 'string' && item.threadId.trim()) return item.threadId.trim();
  if (typeof item.conversationId === 'string' && item.conversationId.trim()) return item.conversationId.trim();
  if (Array.isArray(item.thread) && typeof item.thread[0] === 'string' && item.thread[0].trim()) {
    return item.thread[0].trim();
  }
  return '';
}

function normalizeUrl(rawUrl) {
  const str = cleanText(rawUrl);
  if (!str) return '';
  try {
    const u = new URL(str);
    u.hash = '';
    for (const key of [...u.searchParams.keys()]) {
      if (/^(?:utm_|fbclid|gclid|mc_|ref|source|si$)/i.test(key)) u.searchParams.delete(key);
    }
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    return `${u.hostname.toLowerCase()}${pathname}${u.search}`;
  } catch {
    return str.toLowerCase().replace(/#.*$/, '').replace(/\/+$/, '');
  }
}

function normalizeTitle(title) {
  return lower(title)
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isPinnedItem(item, cues = {}) {
  if (!item || typeof item !== 'object') return false;
  if (item.pinned === true || item.state?.pinned === true) return true;
  if (hasInCollection(cues.pinnedIds, item.id)) return true;
  return false;
}

export function isAlwaysShowItem(item, cues = {}) {
  if (!item || typeof item !== 'object') return false;
  if (item.alwaysShow === true || item.state?.alwaysShow === true) return true;
  if (item.rule?.alwaysShow === true || item.rule?.effect === 'always' || item.rule?.effect === 'always-show') {
    return true;
  }
  const always = cues.alwaysShow;
  if (!always) return false;
  if (typeof always === 'function') return Boolean(always(item));
  const sourceKey = getSourceKey(item);
  const senderKey = getSenderKey(item);
  const authorKey = getAuthorKey(item);
  return (
    hasInCollection(always.ids, item.id)
    || hasInCollection(always.sources, sourceKey)
    || hasInCollection(always.sources, lower(sourceKey))
    || hasInCollection(always.senders, senderKey)
    || hasInCollection(always.authors, authorKey)
  );
}

/**
 * Fail-closed gate checked BEFORE any scoring, grouping, or nomination.
 * Excludes private, No AI, unknown-permission, hidden, done, and snoozed items.
 */
export function isItemEligible(item, cues = {}, now = undefined) {
  if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) return false;
  if (!isItemOpenForAgent(item)) return false;

  // Fail-closed permission & privacy checks
  if (item.localOnly === true || item.unknownPermission === true || item.permissionKnown === false) return false;
  if (item.allowed === false || item.permitted === false || item.hasPermission === false) return false;

  if (item.permission !== undefined && !ALLOWED_PERMISSION_VALUES.has(item.permission)) return false;
  if (item.permissions !== undefined && !ALLOWED_PERMISSION_VALUES.has(item.permissions)) return false;
  if (item.aiPermission !== undefined && !ALLOWED_PERMISSION_VALUES.has(item.aiPermission)) return false;
  if (item.ai !== undefined && !ALLOWED_AI_VALUES.has(item.ai)) return false;
  if (item.privacy !== undefined && BLOCKED_PRIVACY_VALUES.has(item.privacy)) return false;
  if (item.visibility !== undefined && BLOCKED_PRIVACY_VALUES.has(item.visibility)) return false;

  if (typeof cues.isPrivate === 'function' && cues.isPrivate(item)) return false;
  if (hasInCollection(cues.privateIds, item.id)) return false;
  if (typeof cues.isAllowed === 'function' && !cues.isAllowed(item)) return false;

  if (cues.permissions) {
    const idPerm = lookupMap(cues.permissions, item.id);
    if (idPerm !== undefined && !ALLOWED_PERMISSION_VALUES.has(idPerm)) return false;
    const srcPerm = lookupMap(cues.permissions, getSourceKey(item));
    if (srcPerm !== undefined && !ALLOWED_PERMISSION_VALUES.has(srcPerm)) return false;
  }

  // Hidden items
  if (item.hidden === true || Boolean(item.hiddenBy) || item.status === 'hidden' || item.state?.status === 'hidden') {
    return false;
  }
  if (hasInCollection(cues.hiddenIds, item.id)) return false;

  // Done / completed items (note: `read: true` is NOT done — a read message can still need a reply)
  if (
    item.done === true
    || item.isDone === true
    || item.completed === true
    || DONE_STATUSES.has(lower(item.status))
    || DONE_STATUSES.has(lower(item.state?.status))
  ) {
    return false;
  }
  if (hasInCollection(cues.doneIds, item.id)) return false;

  // Snoozed items
  if (
    item.snoozed === true
    || item.isSnoozed === true
    || lower(item.status) === 'snoozed'
    || lower(item.state?.status) === 'snoozed'
  ) {
    return false;
  }
  const snoozedUntil = toTimestamp(item.snoozedUntil ?? item.state?.snoozedUntil ?? item.laterUntil);
  if (snoozedUntil !== null && (now === undefined || snoozedUntil > now)) return false;
  if (hasInCollection(cues.snoozedIds, item.id)) return false;

  return true;
}

/**
 * Additive-only freshness bonus: at most 5 points at age 0, halving every 3 days.
 * Never multiplied against relevance.
 */
export function freshnessBonus(ageMs) {
  if (!Number.isFinite(ageMs)) return 0;
  const clampedAge = Math.max(0, ageMs);
  return FRESHNESS_MAX * Math.pow(0.5, clampedAge / FRESHNESS_HALF_LIFE_MS);
}

function resolvePersonMatch(item, cues = {}) {
  if (typeof cues.matchPerson === 'function') {
    const matched = cues.matchPerson(item);
    if (matched) return matched;
  }
  const senderKey = getSenderKey(item);
  const authorKey = getAuthorKey(item);
  const itemPersonId = cleanText(item.personId || item.senderPersonId || '');

  if (Array.isArray(cues.people)) {
    for (const person of cues.people) {
      if (!person || typeof person !== 'object') continue;
      const pid = cleanText(person.personId || person.id || '');
      const emails = [person.email, ...(Array.isArray(person.emails) ? person.emails : [])]
        .map(lower)
        .filter(Boolean);
      const names = [person.name, ...(Array.isArray(person.aliases) ? person.aliases : [])]
        .map(lower)
        .filter(Boolean);
      const matched =
        (itemPersonId && pid && itemPersonId === pid)
        || (senderKey && (emails.includes(senderKey) || names.includes(senderKey)))
        || (authorKey && (emails.includes(authorKey) || names.includes(authorKey)));
      if (matched) {
        return {
          personId: pid || senderKey || authorKey,
          choices: {
            important: Boolean(person.important || person.vip || person.group === 'important'),
            family: Boolean(person.family || person.group === 'family'),
            friend: Boolean(person.friend || person.group === 'friends'),
            notImportant: Boolean(person.notImportant),
            notFamily: Boolean(person.notFamily),
          },
        };
      }
    }
  }

  if (cues.importantPeople) {
    const candidates = [itemPersonId, senderKey, authorKey, lower(item.senderName || ''), lower(item.fromName || '')].filter(Boolean);
    const list = cues.importantPeople instanceof Set
      ? [...cues.importantPeople]
      : Array.isArray(cues.importantPeople)
        ? cues.importantPeople
        : Object.keys(cues.importantPeople).filter((k) => cues.importantPeople[k]);
    const normalized = new Set(
      list.map((entry) => (typeof entry === 'string' ? lower(entry) : lower(entry?.email || entry?.personId || entry?.id || entry?.name || ''))).filter(Boolean),
    );
    const hit = candidates.find((c) => normalized.has(lower(c)));
    if (hit) {
      return {
        personId: itemPersonId || hit,
        choices: { important: true },
      };
    }
  }

  if (itemPersonId || item.fromImportantPerson || item.isImportantPerson) {
    return {
      personId: itemPersonId || senderKey || authorKey || item.id,
      choices: {
        important: Boolean(item.fromImportantPerson || item.isImportantPerson),
        family: Boolean(item.fromFamily),
        friend: Boolean(item.fromFriend),
      },
    };
  }

  return null;
}

function isDirectRequest(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.answered === true || item.replied === true || item.resolved === true || item.settled === true || item.withdrawn === true) {
    return false;
  }
  if (
    item.directRequest === true
    || item.isDirectRequest === true
    || item.needsReply === true
    || item.unansweredRequest === true
    || item.actionRequired === true
  ) {
    return true;
  }
  const text = `${cleanText(item.title)} ${cleanText(item.excerpt)} ${cleanText(item.body)}`;
  if (!text.trim()) return false;
  if (DIRECT_REQUEST_RE.test(text)) return true;
  if (isMailItem(item) && (item.toMe === true || item.isDirect === true || item.addressedDirectly === true) && text.includes('?')) {
    return true;
  }
  return false;
}

function isBulkItem(item, cues = {}, learningOff = false) {
  if (item.isBulk === true || item.bulk === true || item.listId || item.isNewsletter === true) return true;
  const senderKey = getSenderKey(item);
  if (senderKey && BULK_SENDER_RE.test(senderKey)) return true;
  if (!learningOff && cues.learned?.bulkSenders) {
    if (hasInCollection(cues.learned.bulkSenders, senderKey) || hasInCollection(cues.learned.bulkSenders, getSourceKey(item))) {
      return true;
    }
  }
  return false;
}

function evaluateDeadline(item, now) {
  if (item.deadlineToday === true || item.dueToday === true) {
    return { delta: 24, reason: 'deadline-today' };
  }
  const deadlineMs = toTimestamp(item.deadlineAt ?? item.dueAt ?? item.dueDate ?? item.startsAt);
  if (deadlineMs !== null && Number.isFinite(now)) {
    const diff = deadlineMs - now;
    // Today: from 6 hours ago (in-progress/just-due today) up to 24 hours ahead
    if (diff >= -6 * HOUR_MS && diff <= 24 * HOUR_MS) {
      return { delta: 24, reason: 'deadline-today' };
    }
    if (diff > 24 * HOUR_MS && diff <= 3 * DAY_MS) {
      return { delta: 14, reason: 'deadline-soon' };
    }
    if (diff > 3 * DAY_MS && diff <= 7 * DAY_MS) {
      return { delta: 7, reason: 'upcoming-date' };
    }
    return { delta: 0, reason: '' };
  }
  const text = `${cleanText(item.title)} ${cleanText(item.excerpt)} ${cleanText(item.body)}`;
  if (DEADLINE_TODAY_TEXT_RE.test(text)) {
    return { delta: 20, reason: 'deadline-today' };
  }
  return { delta: 0, reason: '' };
}

function matchExplicitSet(spec, item) {
  if (!spec) return false;
  if (typeof spec === 'function') return Boolean(spec(item));
  const sourceKey = getSourceKey(item);
  const senderKey = getSenderKey(item);
  const authorKey = getAuthorKey(item);
  const topic = lower(item.topic || '');
  if (hasInCollection(spec.ids, item.id)) return true;
  if (sourceKey && (hasInCollection(spec.sources, sourceKey) || hasInCollection(spec.sources, lower(sourceKey)))) return true;
  if (senderKey && hasInCollection(spec.senders, senderKey)) return true;
  if (authorKey && hasInCollection(spec.authors, authorKey)) return true;
  if (topic && hasInCollection(spec.topics, topic)) return true;
  if (Array.isArray(spec.topics) && spec.topics.length && matchItemAgainstInterests(item, spec.topics)) return true;
  return false;
}

function lookupFeedback(table, item) {
  if (!table || typeof table !== 'object') return 0;
  let total = 0;
  const sourceKey = getSourceKey(item);
  const senderKey = getSenderKey(item);
  const authorKey = getAuthorKey(item);
  const topic = lower(item.topic || '');

  const addVal = (val) => {
    if (Number.isFinite(val)) total += val;
  };
  addVal(lookupMap(table.items, item.id));
  addVal(lookupMap(table.sources, sourceKey) ?? lookupMap(table.sources, lower(sourceKey)));
  addVal(lookupMap(table.senders, senderKey));
  addVal(lookupMap(table.authors, authorKey));
  addVal(lookupMap(table.topics, topic));
  return total;
}

function evaluateSourceVariety(item, cues = {}) {
  if (isMailItem(item)) return { delta: 0, reason: '' };
  const sourceKey = getSourceKey(item);
  if (!sourceKey) return { delta: 0, reason: '' };

  if (item.rareSource === true || hasInCollection(cues.rareSources, sourceKey) || hasInCollection(cues.rareSources, lower(sourceKey))) {
    return { delta: 14, reason: 'rare-source' };
  }

  const counts = cues.sourceCounts;
  if (!counts) return { delta: 0, reason: '' };
  const count = lookupMap(counts, sourceKey);
  if (!Number.isFinite(count) || count <= 0) return { delta: 0, reason: '' };

  const total = Number.isFinite(cues.totalFeedItems)
    ? cues.totalFeedItems
    : Number.isFinite(cues.totalItems)
      ? cues.totalItems
      : 0;
  if (total < 10) return { delta: 0, reason: '' };

  const share = count / total;
  if (count === 1 || (count <= 2 && share <= 0.01)) {
    return { delta: 14, reason: 'rare-source' };
  }
  if (count <= 5 && share <= 0.025) {
    return { delta: 8, reason: 'underrepresented-source' };
  }
  if ((share >= 0.08 && count >= 15) || (share >= 0.03 && count >= 25)) {
    return { delta: -6, reason: 'high-volume-source' };
  }
  return { delta: 0, reason: '' };
}

function evaluateLearnedCues(item, cues = {}) {
  const learned = cues.learned || cues.habits;
  let total = 0;
  const reasons = [];

  if (learned && typeof learned === 'object') {
    const sourceKey = getSourceKey(item);
    const senderKey = getSenderKey(item);
    const authorKey = getAuthorKey(item);
    const topic = lower(item.topic || '');

    const add = (val, label) => {
      if (!Number.isFinite(val) || val === 0) return;
      total += val;
      reasons.push(label);
    };

    add(lookupMap(learned.sources, sourceKey) ?? lookupMap(learned.sources, lower(sourceKey)), 'learned-source');
    add(lookupMap(learned.senders, senderKey), 'learned-sender');
    add(lookupMap(learned.authors, authorKey), 'learned-author');
    add(lookupMap(learned.topics, topic), 'learned-topic');
    add(lookupMap(learned.relationships, senderKey), 'learned-relationship');
    add(lookupMap(learned.completion, sourceKey) ?? lookupMap(learned.completion, lower(sourceKey)), 'learned-completion');

    if (senderKey && hasInCollection(learned.bulkSenders, senderKey)) {
      total -= 10;
      reasons.push('learned-bulk-sender');
    }
  }

  if (Number.isFinite(item.learnedScore) && item.learnedScore !== 0) {
    total += item.learnedScore;
    reasons.push(item.learnedScore > 0 ? 'learned-boost' : 'learned-penalty');
  }
  if (Number.isFinite(item.learnedPenalty) && item.learnedPenalty !== 0) {
    total -= Math.abs(item.learnedPenalty);
    reasons.push('learned-penalty');
  }
  if (Number.isFinite(item.learnedBoost) && item.learnedBoost !== 0) {
    total += Math.abs(item.learnedBoost);
    reasons.push('learned-boost');
  }

  return { rawDelta: total, reasons };
}

/**
 * Score a single eligible item purely from explicit cues, structural signals, and (if enabled) capped learned cues.
 * Relevance is 0–100 and is computed BEFORE any age decay.
 *
 * @param {any} item
 * @param {any} [cues]
 * @returns {{ relevance: number, reasons: string[] }}
 */
export function scoreItem(item, cues = {}) {
  if (!item || typeof item !== 'object') {
    return { relevance: 0, reasons: [] };
  }

  const learningOff = Boolean(cues.learningOff);
  const now = Number.isFinite(cues.now) ? cues.now : undefined;
  const reasons = [];

  let score = BASE_RELEVANCE;
  let positiveStrength = 0;
  let negativeStrength = 0;

  const addDelta = (delta, reason) => {
    if (!Number.isFinite(delta) || delta === 0) return;
    score += delta;
    if (delta > 0) positiveStrength += delta;
    else negativeStrength += Math.abs(delta);
    if (reason) reasons.push(reason);
  };

  // 1. Explicit pin / always-show
  const pinned = isPinnedItem(item, cues);
  const alwaysShow = isAlwaysShowItem(item, cues);
  if (pinned) addDelta(24, 'pinned');
  if (alwaysShow) addDelta(20, 'always-show');

  // 2. Explicit More / Less & explicit feedback (outweighs passive habits)
  const explicitMore =
    item.explicitFeedback === 'more'
    || item.rule?.effect === 'more'
    || matchExplicitSet(cues.explicitMore, item);
  const explicitLess =
    item.explicitFeedback === 'less'
    || (Boolean(item.rule) && item.rule.effect === 'less')
    || matchExplicitSet(cues.explicitLess, item);

  const explicitFeedbackPoints =
    (Number.isFinite(item.explicitFeedback) ? item.explicitFeedback : 0)
    + lookupFeedback(cues.explicitFeedback, item);

  if (explicitMore) addDelta(20, 'explicit-more');
  if (explicitLess) addDelta(-22, 'explicit-less');
  if (explicitFeedbackPoints !== 0) {
    const clampedExplicit = clamp(explicitFeedbackPoints, -25, 25);
    addDelta(clampedExplicit, clampedExplicit > 0 ? 'explicit-feedback-more' : 'explicit-feedback-less');
  }

  // 3. Explicit interests & less topics
  const interests = Array.isArray(cues.interests) ? cues.interests : [];
  const lessTopics = Array.isArray(cues.less) ? cues.less : [];
  let matchedInterest = null;
  if (interests.length > 0) {
    const hit = matchItemAgainstInterests(item, interests);
    if (hit) {
      matchedInterest = typeof hit === 'string' ? hit : hit.interest || hit.label || 'interest';
      addDelta(18, `interest:${matchedInterest}`);
    }
  }
  let matchedLessTopic = null;
  if (lessTopics.length > 0) {
    const lowered = loweredBy(item, lessTopics);
    if (lowered !== undefined) {
      matchedLessTopic = lowered;
      addDelta(-20, `less:${lowered}`);
    }
  }

  const hasExplicitPositive = explicitMore || explicitFeedbackPoints > 0 || Boolean(matchedInterest);
  const hasExplicitNegative = explicitLess || explicitFeedbackPoints < 0 || Boolean(matchedLessTopic);

  // 4. Goals (reuse evaluateItemGoals from goals.mjs)
  const sourceKey = getSourceKey(item);
  const sourceTitle = cleanText(item.sourceTitle || item.sourceLabel || item.feedTitle || '');
  const topic = cleanText(item.topic || '');
  const subjects = Array.isArray(item.subjects) ? item.subjects : [];
  const personMatch = resolvePersonMatch(item, cues);
  const peoplePrefs = cues.peoplePrefs || {};
  const goals = Array.isArray(cues.goals) ? cues.goals : [];

  const goalEval = goals.length
    ? evaluateItemGoals(item, { sourceKey, sourceTitle, topic, subjects, personMatch, peoplePrefs }, goals)
    : { delta: 0, isGoalFriend: false, isGoalOtherNews: false, why: '' };

  let goalDelta = goalEval.delta;
  if (hasExplicitPositive) goalDelta = Math.max(0, goalDelta);
  else if (hasExplicitNegative) goalDelta = Math.min(0, goalDelta);
  if (goalDelta !== 0) {
    addDelta(goalDelta, goalEval.why ? `goal:${goalEval.why}` : (goalDelta > 0 ? 'goal-match' : 'goal-lowered'));
  }

  // 5. Important people (mail sender / family / friend / VIP)
  if (personMatch) {
    const pref = peoplePrefs[personMatch.personId] || {};
    const choices = personMatch.choices || {};
    const isNotImportant = Boolean(pref.notImportant || choices.notImportant);
    const isImportant = !isNotImportant && Boolean(pref.important || choices.important || pref.family || choices.family);
    const isFriend = !isNotImportant && !isImportant && Boolean(pref.friend || choices.friend);
    if (isImportant) {
      addDelta(22, 'important-person');
    } else if (isFriend) {
      addDelta(12, 'confirmed-friend');
    }
  }

  // 6. Unanswered direct request (works even with no history and even from a bulk sender)
  const directRequest = isDirectRequest(item);
  if (directRequest) {
    addDelta(24, 'unanswered-direct-request');
  }

  // 7. Deadline coming today (counts on its own, whatever the arrival date)
  const deadline = evaluateDeadline(item, now);
  if (deadline.delta !== 0) {
    addDelta(deadline.delta, deadline.reason);
  }

  // 8. Explicit source & author cues (active even when learningOff is true)
  if (cues.sourceCues) {
    const val = lookupMap(cues.sourceCues, sourceKey) ?? lookupMap(cues.sourceCues, lower(sourceKey));
    if (Number.isFinite(val) && val !== 0) {
      const clamped = clamp(val, -18, 18);
      addDelta(clamped, clamped > 0 ? 'source-cue-more' : 'source-cue-less');
    }
  }
  if (cues.authorCues) {
    const authorKey = getAuthorKey(item);
    const val = lookupMap(cues.authorCues, authorKey);
    if (Number.isFinite(val) && val !== 0) {
      const clamped = clamp(val, -18, 18);
      addDelta(clamped, clamped > 0 ? 'author-cue-more' : 'author-cue-less');
    }
  }

  // 9. Source variety (useful on cold start and for rare sources)
  const variety = evaluateSourceVariety(item, cues);
  if (variety.delta !== 0) {
    addDelta(variety.delta, variety.reason);
  }

  // 10. Structural bulk-sender baseline (only when NOT an unusual direct request or deadline today)
  const bulk = isBulkItem(item, cues, learningOff);
  if (bulk && !directRequest && deadline.reason !== 'deadline-today' && !hasExplicitPositive && goalDelta <= 0) {
    addDelta(-8, 'bulk-sender');
  }

  // 11. Learned / passive habit cues (omitted when learningOff; capped; never reverse explicit feedback)
  if (!learningOff) {
    const learned = evaluateLearnedCues(item, cues);
    if (learned.rawDelta !== 0) {
      const penaltyCap = (directRequest || deadline.reason === 'deadline-today')
        ? LEARNED_BULK_REQUEST_PENALTY_CAP
        : LEARNED_PENALTY_CAP;
      let bounded = clamp(learned.rawDelta, penaltyCap, LEARNED_BOOST_CAP);

      // Explicit feedback and approved goals outweigh passive habits
      if (hasExplicitPositive || goalDelta > 0) bounded = Math.max(0, bounded);
      else if (hasExplicitNegative || goalDelta < 0) bounded = Math.min(0, bounded);

      if (bounded !== 0) {
        addDelta(bounded, learned.reasons[0] || (bounded > 0 ? 'learned-boost' : 'learned-penalty'));
      }
    }
  }

  const relevance = clamp(Math.round(score * 100) / 100, 0, 100);
  // Record conflict/uncertainty clue cleanly via non-breaking reasons without changing return shape
  if (positiveStrength >= 12 && negativeStrength >= 8 && !reasons.includes('conflicting-signals')) {
    reasons.push('conflicting-signals');
  }

  return { relevance, reasons };
}

/**
 * Resolve mail threads before scoring: drops explicitly resolved/answered messages and messages
 * settled by a later outbound reply or withdrawal in the same thread.
 * Only ever inspects already-eligible items (private/No-AI/unknown-permission items are already excluded).
 */
function filterUnresolvedMail(eligibleItems, cues = {}) {
  const resolvedIds = toSet(cues.resolvedIds);
  const resolvedThreadIds = toSet(cues.resolvedThreadIds);
  const settledMessageIds = new Set();

  // Group mail items by threadId to detect later settling replies/withdrawals
  const byThread = new Map();
  for (const item of eligibleItems) {
    if (!isMailItem(item)) continue;
    const isOutboundOrSettler = Boolean(
      item.fromMe === true
      || item.isReplyFromMe === true
      || lower(item.direction) === 'outbound'
      || lower(item.folder) === 'sent'
      || item.resolvesThread === true
      || item.settled === true
      || item.withdrawn === true
      || item.resolved === true
      || item.answered === true
      || item.replied === true,
    );
    if (item.resolvesId && typeof item.resolvesId === 'string') {
      settledMessageIds.add(item.resolvesId);
    }
    if (isOutboundOrSettler && item.inReplyTo && typeof item.inReplyTo === 'string') {
      settledMessageIds.add(item.inReplyTo);
    }
    if (isOutboundOrSettler && !isPinnedItem(item, cues) && !isAlwaysShowItem(item, cues)) {
      settledMessageIds.add(item.id);
    }

    const threadKey = getThreadKey(item);
    if (!threadKey) continue;
    const list = byThread.get(threadKey) || [];
    list.push(item);
    byThread.set(threadKey, list);
  }

  for (const [threadKey, members] of byThread.entries()) {
    if (resolvedThreadIds?.has(threadKey)) {
      for (const m of members) {
        if (!isPinnedItem(m, cues) && !isAlwaysShowItem(m, cues)) settledMessageIds.add(m.id);
      }
      continue;
    }

    // Find latest settling timestamp in the thread
    let latestSettleTs = -Infinity;
    for (const m of members) {
      const ts = getItemTimestamp(m) ?? -Infinity;
      const text = `${cleanText(m.title)} ${cleanText(m.excerpt)} ${cleanText(m.body)}`;
      const isOutboundReply = Boolean(
        m.fromMe === true
        || m.isReplyFromMe === true
        || lower(m.direction) === 'outbound'
        || lower(m.folder) === 'sent',
      );
      const isExplicitSettler = Boolean(
        m.resolvesThread === true
        || m.settled === true
        || m.withdrawn === true
        || m.resolved === true
        || m.answered === true
        || m.replied === true,
      );
      const isTextWithdrawal = RESOLUTION_TEXT_RE.test(text);

      if (isOutboundReply || isExplicitSettler) {
        if (ts > latestSettleTs) latestSettleTs = ts;
        if (!isPinnedItem(m, cues) && !isAlwaysShowItem(m, cues)) {
          settledMessageIds.add(m.id);
        }
      } else if (isTextWithdrawal) {
        if (ts > latestSettleTs) latestSettleTs = ts;
        if (!isPinnedItem(m, cues) && !isAlwaysShowItem(m, cues) && !isDirectRequest(m)) {
          settledMessageIds.add(m.id);
        }
      }
    }

    if (latestSettleTs > -Infinity) {
      for (const m of members) {
        if (isPinnedItem(m, cues) || isAlwaysShowItem(m, cues)) continue;
        const ts = getItemTimestamp(m) ?? -Infinity;
        if (ts <= latestSettleTs) {
          settledMessageIds.add(m.id);
        }
      }
    }
  }

  return eligibleItems.filter((item) => {
    if (!isMailItem(item)) return true;
    if (isPinnedItem(item, cues) || isAlwaysShowItem(item, cues)) return true;
    if (resolvedIds?.has(item.id) || settledMessageIds.has(item.id)) return false;
    if (
      item.resolved === true
      || item.answered === true
      || item.replied === true
      || item.settled === true
      || item.withdrawn === true
      || lower(item.status) === 'resolved'
      || lower(item.status) === 'answered'
    ) {
      return false;
    }
    return true;
  });
}

function extractFactProfile(item) {
  const text = `${cleanText(item.title)} ${cleanText(item.excerpt)} ${cleanText(item.body)}`;
  const numbers = new Set((text.match(FACT_NUMBER_RE) || []).map((n) => n.toLowerCase()));
  const words = new Set();
  for (const token of text.match(TOKEN_RE) || []) {
    const w = token.toLowerCase();
    if (w.length < 4 || STOP_WORDS.has(w) || /^\d/.test(w)) continue;
    words.add(w);
  }
  const explicitFacts = new Set(
    (Array.isArray(item.facts) ? item.facts : [])
      .concat(Array.isArray(item.newFacts) ? item.newFacts : [])
      .map((f) => lower(String(f)))
      .filter(Boolean),
  );
  return { numbers, words, explicitFacts };
}

function hasDistinctNewFacts(candidateItem, keptProfiles) {
  if (candidateItem.hasNewFacts === true) return true;
  if (Array.isArray(candidateItem.newFacts) && candidateItem.newFacts.length > 0) return true;

  const profile = extractFactProfile(candidateItem);

  if (profile.explicitFacts.size > 0) {
    for (const fact of profile.explicitFacts) {
      if (!keptProfiles.some((p) => p.explicitFacts.has(fact))) return true;
    }
  }

  let novelNumbers = 0;
  for (const num of profile.numbers) {
    if (!keptProfiles.some((p) => p.numbers.has(num))) novelNumbers += 1;
  }
  if (novelNumbers >= 1) return true;

  let novelWords = 0;
  for (const word of profile.words) {
    if (!keptProfiles.some((p) => p.words.has(word))) novelWords += 1;
  }
  if (novelWords >= 4 && profile.words.size > 0 && novelWords / profile.words.size >= 0.25) {
    return true;
  }
  return false;
}

function compareByRelevance(a, b) {
  if (b.relevance !== a.relevance) return b.relevance - a.relevance;
  const aTs = a.publishedAt ?? -Infinity;
  const bTs = b.publishedAt ?? -Infinity;
  if (bTs !== aTs) return bTs - aTs;
  return a.id.localeCompare(b.id);
}

function compareWithFreshness(a, b) {
  if (b.scoreWithFreshness !== a.scoreWithFreshness) return b.scoreWithFreshness - a.scoreWithFreshness;
  return compareByRelevance(a, b);
}

/**
 * Collapse scored mail items to one representative per thread (the best by relevance).
 */
function collapseMailThreads(entries, cues) {
  const byThread = new Map();
  const standalone = [];

  for (const entry of entries) {
    const threadKey = getThreadKey(entry.item);
    if (!threadKey) {
      standalone.push(entry);
      continue;
    }
    const list = byThread.get(threadKey) || [];
    list.push(entry);
    byThread.set(threadKey, list);
  }

  const kept = [...standalone];
  for (const members of byThread.values()) {
    members.sort((a, b) => {
      const aPin = isPinnedItem(a.item, cues) || isAlwaysShowItem(a.item, cues) ? 1 : 0;
      const bPin = isPinnedItem(b.item, cues) || isAlwaysShowItem(b.item, cues) ? 1 : 0;
      if (bPin !== aPin) return bPin - aPin;
      return compareByRelevance(a, b);
    });
    const best = members[0];
    const otherIds = members.slice(1).map((m) => m.id);
    kept.push(otherIds.length ? { ...best, threadMemberIds: otherIds } : best);
  }

  return kept;
}

/**
 * Group feed copies of one story: keep one lead per story, preserving copies with distinct new facts in `alsoIds`.
 */
function collapseFeedStories(entries, cues) {
  if (entries.length <= 1) {
    return entries.map((e) => ({ ...e, alsoIds: [] }));
  }

  const ordered = [...entries].sort(compareByRelevance);
  const byId = new Map(ordered.map((e) => [e.id, e]));
  const fixed = new Set(
    ordered
      .filter((e) => isPinnedItem(e.item, cues) || isAlwaysShowItem(e.item, cues))
      .map((e) => e.id),
  );

  // Build adjacency map combining explicit storyKey/storyId, canonical URL, identical title (within 72h), and event-groups
  const neighbors = new Map();
  const link = (a, b) => {
    if (a === b) return;
    if (!neighbors.has(a)) neighbors.set(a, new Set());
    if (!neighbors.has(b)) neighbors.set(b, new Set());
    neighbors.get(a).add(b);
    neighbors.get(b).add(a);
  };

  const byStoryKey = new Map();
  const byUrl = new Map();
  const byTitle = new Map();

  for (const e of ordered) {
    const sk = cleanText(e.item.storyId || e.item.storyKey || e.item.eventId || '');
    if (sk) {
      const list = byStoryKey.get(sk) || [];
      for (const prev of list) link(prev, e.id);
      list.push(e.id);
      byStoryKey.set(sk, list);
    }

    const url = normalizeUrl(e.item.canonicalUrl || e.item.url || '');
    if (url) {
      const list = byUrl.get(url) || [];
      for (const prev of list) link(prev, e.id);
      list.push(e.id);
      byUrl.set(url, list);
    }

    const normTitle = normalizeTitle(e.item.title || '');
    if (normTitle && normTitle.split(' ').length >= 3) {
      const list = byTitle.get(normTitle) || [];
      for (const prev of list) {
        const prevEntry = byId.get(prev);
        const dt = Math.abs((prevEntry.publishedAt ?? 0) - (e.publishedAt ?? 0));
        if (dt <= 72 * HOUR_MS) link(prev, e.id);
      }
      list.push(e.id);
      byTitle.set(normTitle, list);
    }
  }

  // Reuse pure content matcher from event-groups.mjs for near-duplicate reports
  const reports = ordered.map((e) => ({
    id: e.id,
    kind: cleanText(e.item.kind || 'reading'),
    source: getSourceKey(e.item) || e.id,
    title: cleanText(e.item.title || ''),
    excerpt: cleanText(e.item.excerpt || e.item.body || ''),
    publishedAt: e.publishedAt ?? 0,
  }));
  const matched = matchReports(reports);
  const contentGroups = groupReports(matched, { order: ordered.map((e) => e.id), fixed });
  for (const [leadId, members] of contentGroups.entries()) {
    for (const memberId of members) link(leadId, memberId);
  }

  // Greedy grouping in relevance order (fixed/pinned items never become absorbed members)
  const taken = new Set();
  const out = [];

  for (const lead of ordered) {
    if (taken.has(lead.id)) continue;
    taken.add(lead.id);

    const candidateMemberIds = [...(neighbors.get(lead.id) || [])]
      .filter((id) => !taken.has(id) && !fixed.has(id));
    candidateMemberIds.sort((a, b) => compareByRelevance(byId.get(a), byId.get(b)));

    const keptProfiles = [extractFactProfile(lead.item)];
    const alsoIds = [];

    for (const memberId of candidateMemberIds) {
      taken.add(memberId);
      const member = byId.get(memberId);
      if (hasDistinctNewFacts(member.item, keptProfiles)) {
        alsoIds.push(memberId);
        keptProfiles.push(extractFactProfile(member.item));
      }
    }

    out.push({ ...lead, alsoIds });
  }

  return out;
}

/**
 * Rank all eligible items in two orders (`byRelevance` and `withFreshness`) over the exact same
 * deduplicated set of items (one per unresolved mail thread, one per feed story with distinct new
 * facts preserved as `alsoIds`).
 *
 * @param {any[]} items
 * @param {any} [cues]
 * @param {number} [now]
 * @param {{ scoreItem?: (item: any, cues: any) => { relevance: number, reasons: string[] } }} [options]
 */
export function rankTwo(items, cues = {}, now = 0, options = {}) {
  const list = Array.isArray(items) ? items : [];
  const scoreFn = options.scoreItem || cues.scoreItem || scoreItem;

  // 1. Respect decisions & privacy BEFORE any counting, grouping, or scoring
  const eligible = list.filter((item) => isItemEligible(item, cues, now));

  // 2. Drop resolved/answered mail threads before scoring
  const unresolved = filterUnresolvedMail(eligible, cues);

  // 3. Build source counts over ONLY eligible feed items (if not provided by caller)
  let sourceCounts = cues.sourceCounts;
  let totalFeedItems = cues.totalFeedItems;
  if (!sourceCounts) {
    sourceCounts = new Map();
    totalFeedItems = 0;
    for (const item of unresolved) {
      if (isMailItem(item)) continue;
      const key = getSourceKey(item);
      if (!key) continue;
      sourceCounts.set(key, (sourceCounts.get(key) || 0) + 1);
      totalFeedItems += 1;
    }
  }
  const scoringCues = {
    ...cues,
    now,
    sourceCounts,
    totalFeedItems,
  };

  // 4. Score every eligible unresolved item (relevance computed BEFORE any age decay)
  const mailEntries = [];
  const feedEntries = [];

  for (const item of unresolved) {
    const scored = scoreFn(item, scoringCues);
    const relevance = clamp(Number.isFinite(scored?.relevance) ? scored.relevance : 0, 0, 100);
    const reasons = Array.isArray(scored?.reasons) ? scored.reasons : [];
    const publishedAt = getItemTimestamp(item);
    const ageMs = publishedAt !== null && Number.isFinite(now) ? Math.max(0, now - publishedAt) : 0;
    const bonus = freshnessBonus(ageMs);
    const scoreWithFreshness = Math.round((relevance + bonus) * 10000) / 10000;

    const entry = {
      id: item.id,
      item,
      relevance,
      freshnessBonus: bonus,
      scoreWithFreshness,
      reasons,
      publishedAt,
      ageMs,
      alsoIds: [],
      pinned: isPinnedItem(item, cues),
      alwaysShow: isAlwaysShowItem(item, cues),
    };

    if (isMailItem(item)) mailEntries.push(entry);
    else feedEntries.push(entry);
  }

  // 5. Collapse mail threads (one per thread, best kept) and feed copies (one per story, distinct new facts in alsoIds)
  const deduped = [
    ...collapseMailThreads(mailEntries, cues),
    ...collapseFeedStories(feedEntries, cues),
  ];

  // 6. Produce two orders of the exact same items, differing ONLY by the additive freshness bonus
  const byRelevance = [...deduped].sort(compareByRelevance);
  const withFreshness = [...deduped].sort(compareWithFreshness);

  return { byRelevance, withFreshness };
}

function defaultIsUncertain(item, entry) {
  if (!item || typeof item !== 'object') return false;
  if (item.uncertain === true || item.conflicting === true) return true;
  if (Number.isFinite(item.confidence) && item.confidence < 0.6) return true;
  if (Array.isArray(entry?.reasons) && entry.reasons.includes('conflicting-signals')) return true;
  return false;
}

function hydrateCursor(rawCursor) {
  if (Number.isInteger(rawCursor) && rawCursor >= 0) {
    return { rotatingIndex: rawCursor, olderTurn: 0 };
  }
  if (rawCursor && typeof rawCursor === 'object') {
    return {
      rotatingIndex: Number.isInteger(rawCursor.rotatingIndex) && rawCursor.rotatingIndex >= 0 ? rawCursor.rotatingIndex : 0,
      olderTurn: Number.isInteger(rawCursor.olderTurn) && rawCursor.olderTurn >= 0 ? rawCursor.olderTurn : 0,
    };
  }
  return { rotatingIndex: 0, olderTurn: 0 };
}

function hydrateCarry(rawCarry) {
  const src = rawCarry && typeof rawCarry === 'object' ? rawCarry : {};
  const nonNeg = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
  return {
    bestAllAges: nonNeg(src.bestAllAges),
    older: nonNeg(src.older),
    uncertain: nonNeg(src.uncertain),
    rotating: nonNeg(src.rotating),
  };
}

function computeQuotas(places, incomingCarry) {
  const n = Math.max(0, Math.floor(Number.isFinite(places) ? places : 8));
  if (n === 0) {
    return {
      targets: { bestAllAges: 0, older: 0, uncertain: 0, rotating: 0 },
      unservedCarry: { ...incomingCarry },
    };
  }

  // Base priority order: 4 bestAllAges -> 2 older -> 1 uncertain -> 1 rotating
  let bestAllAges = Math.min(4, n);
  let rem = n - bestAllAges;
  let older = Math.min(2, rem);
  rem -= older;
  let uncertain = Math.min(1, rem);
  rem -= uncertain;
  let rotating = Math.min(1, rem);
  rem -= rotating;

  // Extra places above 8 go to bestAllAges first
  if (rem > 0) bestAllAges += rem;

  // Apply carried unmet protected places by borrowing from bestAllAges (keeping at least 1 bestAllAges when n >= 2)
  const unservedCarry = { bestAllAges: 0, older: 0, uncertain: 0, rotating: 0 };
  const minBest = n >= 2 ? 1 : n;

  const applyCarryFor = (bucket, amount) => {
    if (amount <= 0) return;
    const canBorrow = Math.max(0, bestAllAges - minBest);
    const granted = Math.min(amount, canBorrow);
    if (bucket === 'older') older += granted;
    else if (bucket === 'uncertain') uncertain += granted;
    else if (bucket === 'rotating') rotating += granted;
    bestAllAges -= granted;
    unservedCarry[bucket] += amount - granted;
  };

  // Only honor carried protected slots when space reaches that priority level (or n >= 8)
  if (n >= 5) applyCarryFor('older', incomingCarry.older);
  else unservedCarry.older = incomingCarry.older;

  if (n >= 7) applyCarryFor('uncertain', incomingCarry.uncertain);
  else unservedCarry.uncertain = incomingCarry.uncertain;

  if (n >= 8) applyCarryFor('rotating', incomingCarry.rotating);
  else unservedCarry.rotating = incomingCarry.rotating;

  return {
    targets: { bestAllAges, older, uncertain, rotating },
    unservedCarry,
  };
}

/**
 * Nominate catch-up items in priority order with protected quotas:
 * - 4 best of all ages (`withFreshness`)
 * - 2 best remaining older items by `byRelevance` alone, alternating 7–20 days and 21+ days (borrowing from any age when empty)
 * - 1 uncertain or conflicting case
 * - 1 rotating unseen item from an under-represented source, chosen by a stable `cursor`
 *
 * Explicit pins and "always show" items stay nominated. Unmet quota places are returned in `carry`.
 *
 * @param {{ byRelevance: any[], withFreshness: any[] }} ranked
 * @param {{
 *   places?: number,
 *   cursor?: number | { rotatingIndex?: number, olderTurn?: number },
 *   carry?: { bestAllAges?: number, older?: number, uncertain?: number, rotating?: number },
 *   sourceOf?: (item: any, entry?: any) => string,
 *   isUncertain?: (item: any, entry?: any) => boolean,
 *   seen?: Iterable<string>,
 *   excludeIds?: Iterable<string>,
 *   cues?: any,
 *   now?: number,
 * }} [options]
 */
export function nominate(
  ranked,
  {
    places = 8,
    cursor,
    carry,
    sourceOf,
    isUncertain,
    seen,
    excludeIds,
    cues = {},
    now,
  } = {},
) {
  const cur = hydrateCursor(cursor);
  const incomingCarry = hydrateCarry(carry);
  const seenSet = new Set(seen || []);
  const excludedSet = new Set(excludeIds || []);
  const uncertainFn = typeof isUncertain === 'function' ? isUncertain : defaultIsUncertain;
  const sourceFn = typeof sourceOf === 'function'
    ? (entry) => cleanText(sourceOf(entry.item ?? entry, entry))
    : (entry) => getSourceKey(entry.item ?? entry);

  // Defense-in-depth: re-verify eligibility so private/No-AI/unknown/hidden/done/snoozed items are never nominated
  const filterEligibleEntries = (arr) => (Array.isArray(arr) ? arr : []).filter((entry) => {
    const raw = entry?.item ?? entry;
    if (!raw || excludedSet.has(entry.id ?? raw.id)) return false;
    return isItemEligible(raw, cues, now);
  });

  const withFreshness = filterEligibleEntries(ranked?.withFreshness);
  const byRelevance = filterEligibleEntries(ranked?.byRelevance);

  const selected = new Set();
  const picks = [];
  const nominatedSourceCounts = new Map();
  const totalSourceCounts = new Map();

  for (const entry of byRelevance) {
    const src = sourceFn(entry) || entry.id;
    totalSourceCounts.set(src, (totalSourceCounts.get(src) || 0) + 1);
  }

  const pickEntry = (entry, bucket, reason) => {
    const id = entry.id ?? entry.item.id;
    if (selected.has(id)) return false;
    selected.add(id);
    const src = sourceFn(entry) || id;
    nominatedSourceCounts.set(src, (nominatedSourceCounts.get(src) || 0) + 1);
    picks.push({ id, bucket, reason });
    return true;
  };

  const { targets, unservedCarry } = computeQuotas(places, incomingCarry);
  const filled = { bestAllAges: 0, older: 0, uncertain: 0, rotating: 0, pinned: 0, overflow: 0 };
  const unmet = {
    bestAllAges: unservedCarry.bestAllAges,
    older: unservedCarry.older,
    uncertain: unservedCarry.uncertain,
    rotating: unservedCarry.rotating,
  };

  // 0. Explicit pins & "always show" stay nominated (even at 0 places)
  for (const entry of withFreshness) {
    const raw = entry.item ?? entry;
    const pinned = Boolean(entry.pinned || isPinnedItem(raw, cues));
    const always = Boolean(entry.alwaysShow || isAlwaysShowItem(raw, cues));
    if (pinned || always) {
      if (pickEntry(entry, 'pinned', pinned ? 'pinned' : 'always-show')) {
        filled.pinned += 1;
      }
    }
  }

  const desiredCount = Math.max(0, Math.floor(Number.isFinite(places) ? places : 8));

  // 1. Best of all ages (withFreshness), counting pinned/alwaysShow toward this quota
  const remainingBestQuota = Math.max(0, targets.bestAllAges - filled.pinned);
  for (const entry of withFreshness) {
    if (filled.bestAllAges >= remainingBestQuota || picks.length >= desiredCount) break;
    if (pickEntry(entry, 'bestAllAges', 'best-all-ages')) {
      filled.bestAllAges += 1;
    }
  }
  const bestActual = Math.min(targets.bestAllAges, filled.pinned + filled.bestAllAges);
  if (bestActual < targets.bestAllAges) {
    unmet.bestAllAges += targets.bestAllAges - bestActual;
  }

  // 2. Protected older items by relevance alone, alternating 7–20 days and 21+ days, borrowing from any age when empty
  const nearMinMs = OLDER_NEAR_MIN_DAYS * DAY_MS;
  const farMinMs = OLDER_FAR_MIN_DAYS * DAY_MS;
  const ageOf = (entry) => {
    if (Number.isFinite(entry.ageMs)) return entry.ageMs;
    const ts = getItemTimestamp(entry.item ?? entry);
    if (ts !== null && Number.isFinite(now)) return Math.max(0, now - ts);
    return 0;
  };

  const nextFromBand = (predicate) => byRelevance.find((entry) => !selected.has(entry.id) && predicate(entry));
  const isNearOlder = (entry) => {
    const age = ageOf(entry);
    return age >= nearMinMs && age < farMinMs;
  };
  const isFarOlder = (entry) => ageOf(entry) >= farMinMs;

  let olderTurn = cur.olderTurn;
  for (let i = 0; i < targets.older; i += 1) {
    if (picks.length >= desiredCount) {
      unmet.older += 1;
      continue;
    }
    const wantNear = olderTurn % 2 === 0;
    let candidate = wantNear ? nextFromBand(isNearOlder) : nextFromBand(isFarOlder);
    let reason = wantNear ? 'older-7-20d' : 'older-21+d';

    if (!candidate) {
      // Borrow from the other older band first
      candidate = wantNear ? nextFromBand(isFarOlder) : nextFromBand(isNearOlder);
      reason = wantNear ? 'older-borrowed-21+d' : 'older-borrowed-7-20d';
    }

    if (candidate) {
      pickEntry(candidate, 'older', reason);
      filled.older += 1;
      olderTurn += 1;
    } else {
      // Both older bands empty: borrow from any age by relevance, and record unmet older place in carry
      const fallback = nextFromBand(() => true);
      if (fallback) {
        pickEntry(fallback, 'older', 'older-borrowed-any-age');
        filled.older += 1;
      }
      unmet.older += 1;
      olderTurn += 1;
    }
  }

  // 3. Uncertain or conflicting case
  for (let i = 0; i < targets.uncertain; i += 1) {
    if (picks.length >= desiredCount) {
      unmet.uncertain += 1;
      continue;
    }
    const candidate = byRelevance.find((entry) => !selected.has(entry.id) && Boolean(uncertainFn(entry.item ?? entry, entry)));
    if (candidate) {
      pickEntry(candidate, 'uncertain', 'uncertain-or-conflicting');
      filled.uncertain += 1;
    } else {
      unmet.uncertain += 1;
    }
  }

  // 4. Rotating unseen item from an under-represented source, chosen by stable cursor
  let rotatingIndex = cur.rotatingIndex;
  for (let i = 0; i < targets.rotating; i += 1) {
    if (picks.length >= desiredCount) {
      unmet.rotating += 1;
      continue;
    }
    const unseen = byRelevance.filter((entry) => {
      if (selected.has(entry.id)) return false;
      const raw = entry.item ?? entry;
      if (seenSet.has(entry.id) || raw.seen === true) return false;
      return true;
    });

    if (unseen.length === 0) {
      unmet.rotating += 1;
      continue;
    }

    // Prefer sources with fewest items already nominated (ideally 0)
    let minNominated = Infinity;
    for (const entry of unseen) {
      const count = nominatedSourceCounts.get(sourceFn(entry) || entry.id) || 0;
      if (count < minNominated) minNominated = count;
    }

    const underrepresented = unseen.filter(
      (entry) => (nominatedSourceCounts.get(sourceFn(entry) || entry.id) || 0) === minNominated,
    );

    // Order pool stably by source rarity (total count asc), source key, then id (NOT relevance, so low scores get a turn)
    underrepresented.sort((a, b) => {
      const srcA = sourceFn(a) || a.id;
      const srcB = sourceFn(b) || b.id;
      const totA = totalSourceCounts.get(srcA) || 0;
      const totB = totalSourceCounts.get(srcB) || 0;
      if (totA !== totB) return totA - totB;
      if (srcA !== srcB) return srcA.localeCompare(srcB);
      return a.id.localeCompare(b.id);
    });

    const chosen = underrepresented[rotatingIndex % underrepresented.length];
    pickEntry(chosen, 'rotating', 'rotating-underrepresented');
    filled.rotating += 1;
    rotatingIndex += 1;
  }

  // 5. If any protected bucket had no eligible candidates (e.g. no uncertain items), backfill remaining places up to `places`
  //    while still preserving `unmet` in `carry` for the next call.
  if (picks.length < desiredCount) {
    for (const entry of withFreshness) {
      if (picks.length >= desiredCount) break;
      if (pickEntry(entry, 'overflow', 'backfill')) {
        filled.overflow += 1;
      }
    }
  }

  return {
    ids: picks.map((p) => p.id),
    picks,
    cursor: { rotatingIndex, olderTurn },
    carry: unmet,
    quotas: filled,
  };
}

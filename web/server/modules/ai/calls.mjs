import { isSpecificFeedInterest } from '../../../src/shared/importance.js';
import { itemType } from '../../../src/shared/itemType.js';
/**
 * Calls to an AI, one at a time. Opened items go first. An item is marked as sent before the call, so it is never paid
 * for twice, also not after a crash.
 */
import { matchItemAgainstInterests } from '../../../src/state/interests.js';
import { loweredBy } from '../layout/less.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { storyBodyRevision, verifiedStoryQuotes } from '../../story-evidence.mjs';
import { cleanLine } from '../../text.mjs';
import { isItemOpenForAgent, timeoutForItems } from './agent-first.mjs';
import { noteSorter } from './first-day.mjs';
import { AiError, timeUp } from './errors.mjs';
import { feedPersonCueOf, withFeedPersonFloor } from './decide.mjs';
import { checkJudgement } from './event-groups.mjs';
import { evaluateItemGoals, goalsPromptHash, publicGoalsForPrompt } from './goals.mjs';
import { classifyAiPauseReason, dayOf, SENT_KINDS } from './limits.mjs';
import { isSocialPost } from '../../../src/shared/socialSummary.js';
import { resultForStory, currentFeedSummary, feedContentHash, feedResultIsCurrent, titleHash } from './order.mjs';
import { DEFAULT_MAX_INPUT_TOKENS, DEFAULT_MAX_ITEMS, estimateTokens, maxInputTokensOf, maxItemsOf, packBatch } from './pack.mjs';
import { itemRetry, retrySize } from './item-retry.mjs';
import { actionRequired } from './limits.mjs';
import { DECISION_CONCURRENCY } from './attempts.mjs';
import { usesLanes } from './lanes.mjs';
import { isUnsure, reviewableState } from './experience.mjs';
import { canSuggestAsks } from './asks.mjs';
import { showStats, sourceClues, sourceEngagement } from './source-evidence.mjs';
import { ANSWER_SCHEMA, buildPrompt, itemText, LEAN_ANSWER_SCHEMA, LEAN_BACKLOG, LEAN_SYSTEM_PROMPT, leanAnswerTokens, readAnswer, readEvents, MAX_STORY_TEXT_CHARS, STORY_CONTINUATION_PROMPT, STORY_PROMPT, SYSTEM_PROMPT } from './prompt.mjs';

const HOUR_MS = 3_600_000;
export const MAX_ITEM_AGE_MS = 14 * 24 * HOUR_MS;
/** The newest Feed items that the first Brief waits for. */
export const FIRST_PASS_MS = 48 * HOUR_MS;
/** How many Feed items count as seen first: Don't miss and the top of Worth knowing. */
export const VISIBLE_FEED = 12;
const REVIEW_GAP_MS = 20_000;
/** How long an Ask opened on an item keeps it at the front of the review, and how many can wait at once. */
const ASK_WANTED_MS = 2 * 60_000;
const MAX_ASK_WANTED = 8;
const MAX_KNOWN_CHARS = 400;
/** For one item: other reports that an AI gets as a headline, so that it can say whether they belong together. */
const MAX_HEADLINES = 2;
const systemPromptFor = (batch) => [
  SYSTEM_PROMPT,
  ...(batch.some(({ storyRevision }) => storyRevision) ? [STORY_PROMPT] : []),
  ...(batch.some(({ storyContinuation }) => storyContinuation) ? [STORY_CONTINUATION_PROMPT] : []),
].join('\n\n');
const SCHEMA_TEXT = JSON.stringify(ANSWER_SCHEMA);
const LEAN_SCHEMA_TEXT = JSON.stringify(LEAN_ANSWER_SCHEMA);

const nextMidnightOf = (at) => new Date(at).setHours(24, 0, 0, 0);

/**
 * The sorter for a job and the pool its automatic requests are counted in: `{ label, pool, used, limit }`, or null.
 * @param {import('./index.mjs').Desk} desk
 */
export function sorterOf(desk, job = 'read') {
  const ai = desk.limits.provider(job);
  if (!ai?.supported) return null;
  const pool = desk.allowance ? desk.allowance.poolOf(ai, { job, role: 'sorting', origin: 'automatic' }) : 'subscription';
  if (!desk.allowance) return { label: ai.label, pool, used: null, limit: null };
  if (pool === 'subscription') {
    // During the first backlog its sorting is kept out of the daily total. See docs/SORTING-STATUS.md.
    const firstBacklog = desk.allowance.firstBacklogOf?.(ai, job);
    return { label: ai.label, pool, isBilled: ai.isBilled, used: desk.allowance.usedToday(), limit: desk.allowance.sortingLimit ? desk.allowance.sortingLimit(ai) : desk.allowance.limit(ai),
      ...(job === 'mail' && desk.allowance.mailReserveOnly?.(ai) ? { mailReserveOnly: true } : {}),
      ...(desk.allowance.continuing?.() ? { continuing: true } : {}),
      ...(firstBacklog ? { firstBacklog } : {}) };
  }
  const { used, limit } = desk.allowance.poolToday(pool);
  return { label: ai.label, pool, used, limit };
}

/** @param {import('./index.mjs').Desk} desk */
export function createCalls(desk) {
  const { store, now, data, abort, readConfig, onWarning, quietMs, minBatch } = desk;
  let running = null;
  let localLabelWork;
  let opening;
  /** What waits for an AI, as of the last look: `{ id, at }`, newest first. */
  let pendingList = [];
  /** The last allowance refusal, for the status: `{ reason, until, pool, at }`. */
  let lastRefusal = null;
  /** When the last automatic sorting request ended, for `finishedAt`. In memory only; after a start the times of the results stand in. */
  let lastSortEndedAt = 0;

  const currentSort = result => (result?.sortGeneration || 0) === (data.sortGeneration || 0);

  store.registerStorySorter?.(['reading', 'social'], (raw) => {
    const result = data.results[raw.id];
    if (!['ok', 'sent'].includes(result?.state) || !feedResultIsCurrent(raw, result)) return null;
    if (!currentSort(result)) return null;
    const { state, score, at, by, sorterUnsure } = result;
    return { state, score, at, by, sorterUnsure };
  });

  /** What the person asked for, plus non-private learnt habits and goals for the agent. Private/No AI items and names/IDs stay out. */
  function reader({ includeGoals = true, includeHabits = true, includeSourceTopics = true } = {}) {
    const key = (topic) => topic.trim().toLowerCase();
    const unwanted = new Set(desk.topics.less.map(key));
    const wanted = new Map();
    const publicFeedTopics = includeSourceTopics ? desk.feeds
      .filter((feed) => desk.items.seesSource(feed.url, feed.module))
      .map((feed) => feed.topic)
      .filter(Boolean) : [];
    for (const topic of [...desk.topics.interests, ...(desk.config.interests?.topics || []), ...publicFeedTopics]) {
      if (!unwanted.has(key(topic)) && !wanted.has(key(topic))) wanted.set(key(topic), topic);
    }
    const goals = includeGoals
      ? publicGoalsForPrompt(desk.overrides?.activeGoals?.() || [], { door: desk.items })
      : [];
    const habits = includeHabits && !desk.learning.isLearningOff()
      ? desk.lessons.habits({
        isPublicSource: (sourceKey) => !/^(?:mail|calendar|social|note):/i.test(String(sourceKey || '')) && desk.items.seesSource(sourceKey),
      })
      : null;
    const often = habits?.often.filter(isSpecificFeedInterest) || [];
    const hasHabits = Boolean(often.length || habits?.seldom.length);
    return {
      interests: [...wanted.values()].slice(0, 30),
      less: desk.topics.less.slice(0, 30),
      selectivity: desk.selectivity?.('feed') || 'balanced',
      ...(goals.length ? { goals } : {}),
      ...(hasHabits ? { habits: { ...habits, often } } : {}),
    };
  }

  const isSent = () => Object.entries(data.results).some(([id, result]) => id !== opening?.id && result.state === 'sent');

  /** How the person treats each source, worked out at most once a minute for all requests. Never sent: only the clue. */
  let clueBase = null;
  function cluesOf() {
    const at = now();
    if (clueBase && at - clueBase.at < 60_000) return clueBase;
    const learningOff = desk.learning.isLearningOff();
    const items = learningOff ? [] : desk.items.listItems?.(desk.feeds) || [];
    clueBase = {
      at,
      engagement: learningOff ? new Map() : sourceEngagement(data.signals, at),
      shows: showStats(items, (item) => { const one = desk.items.getItem(item.id); return one ? desk.learning.sourceKey(one) : undefined; }, at),
    };
    return clueBase;
  }

  /**
   * Who made it, when, and how the person relates to its source: separate fields, so the model can tell a programme
   * from its publisher and a byline from a site. Only for items that may go to a model; never names of people the
   * person knows, never private items.
   */
  function sourceFacts(raw, { sourceKey, isOpen, personSignal, fromFriend }) {
    if (!isOpen) return {};
    const kind = itemType(raw) === 'video' ? 'video' : raw.kind || 'reading';
    const source = sourceName(raw);
    // A byline only when it can't be someone the person knows or starred: their names never go to a model.
    const isKnownPerson = fromFriend || personSignal || isStarred(raw) || Boolean(desk.peopleLift?.matchItemPerson?.(raw));
    const author = kind === 'social' || isKnownPerson ? '' : cleanLine(raw.author || '', 80);
    const isShow = kind === 'podcast' || kind === 'video';
    const ageHours = Number.isFinite(raw.publishedAt) ? Math.max(0, Math.round((now() - raw.publishedAt) / 3_600_000)) : null;
    const isFollowed = Boolean(desk.learning.feedOf(raw));
    const clues = desk.learning.isLearningOff() ? {} : sourceClues({ kind, sourceKey, isFollowed }, cluesOf());
    return {
      ...(ageHours !== null ? { ageHours } : {}),
      ...(author && author.toLowerCase() !== source.toLowerCase() ? { [isShow ? 'publisher' : 'author']: author } : {}),
      ...(isShow && source ? { programme: true } : {}),
      ...(isFollowed ? { follow: personSignal?.favourite ? 'favourite' : 'subscribed' } : personSignal?.favourite ? { follow: 'favourite' } : {}),
      ...clues,
    };
  }

  function toBatchItem(id, singleAuthorFeeds = null, automatic = false) {
    const raw = desk.items.getItem(id);
    const text = itemText(raw);
    const lead = desk.groups.leads.get(id);
    const isVideo = itemType(raw) === 'video';
    const previous = !isVideo && data.finished[lead] && desk.items.getItem(lead);
    const finished = isItemOpenForAgent(previous, { door: desk.items, store }) ? previous : null;
    const activeGoals = desk.overrides?.activeGoals?.() || [];
    const hasFriendGoal = activeGoals.some((g) => g.enabled !== false && (g.brief?.friendsPlaces > 0 || (g.people || []).some((p) => p.group && p.delta > 0)));
    const personMatch = hasFriendGoal && desk.peopleLift?.matchItemPerson ? desk.peopleLift.matchItemPerson(raw) : null;
    const sourceKey = desk.learning.sourceKey(raw);
    const fromFriend = Boolean(
      hasFriendGoal
      && personMatch
      && evaluateItemGoals(raw, { sourceKey, sourceTitle: sourceName(raw), personMatch, peoplePrefs: desk.overrides?.peoplePreferences?.() || {} }, activeGoals).isGoalFriend,
    );
    const isOpen = isItemOpenForAgent(raw, { door: desk.items, store });
    const peopleCue = !desk.learning.isLearningOff()
      && isOpen
      && typeof desk.peopleLift?.feedAuthorCue === 'function'
      ? desk.peopleLift.feedAuthorCue({
        item: raw,
        sourceKey,
        isSingleAuthorFeed: Boolean(singleAuthorFeeds?.has(sourceKey)),
        now: now(),
      })
      : null;
    const creatorEngagement = !desk.learning.isLearningOff()
      && isOpen
      && !/^(?:mail|calendar|social|note):/i.test(String(sourceKey || ''))
      && desk.items.seesSource(sourceKey)
      && typeof desk.lessons?.creatorCue === 'function'
      ? desk.lessons.creatorCue(sourceKey, desk.taste.partsOf(raw, undefined, desk.learning.feedOf(raw)).creator)
      : null;
    const learntSignal = peopleCue
      ? (!peopleCue.notImportant && !peopleCue.engagement && creatorEngagement ? { ...peopleCue, engagement: creatorEngagement } : peopleCue)
      : (creatorEngagement ? { engagement: creatorEngagement } : null);
    // A starred source or author is the person's own choice, not something learnt. Only the flag goes, never the name.
    const personSignal = isOpen && !learntSignal?.notImportant && (isStarred(raw) || desk.peopleLift?.itemFavourite?.(raw))
      ? { ...learntSignal, favourite: true }
      : learntSignal;
    return {
      id, kind: isVideo ? 'video' : raw.kind || 'reading', source: sourceName(raw), title: raw.title, text, titleHash: titleHash(raw.title), contentHash: feedContentHash(raw),
      ...(automatic ? { storyRevision: storyBodyRevision(raw) } : {}),
      ...(fromFriend ? { fromFriend: true } : {}),
      ...(personSignal ? { personSignal } : {}),
      ...(finished ? { knownId: lead, known: cleanLine(finished.title, MAX_KNOWN_CHARS) } : {}),
      facts: sourceFacts(raw, { sourceKey, isOpen, personSignal, fromFriend }),
    };
  }
  const sourceName = (raw) => desk.learning.feedOf(raw)?.title || raw.sourceLabel || '';
  /** As the Favourites of Feed: the source or the author is starred. See src/places/feed/tiers.js. */
  function isStarred(raw) {
    const starred = new Set((desk.favourites?.() || []).map((name) => String(name).trim().toLowerCase()).filter(Boolean));
    if (!starred.size || raw.lowered) return false;
    const fold = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');
    return [fold(sourceName(raw)), fold(raw.sourceLabel), fold(raw.author)].some((name) => name && starred.has(name));
  }

  /**
   * Packs one sorting call within item and token bounds. Each event group (its lead, any similar items, and the
   * headlines of its other reports or already-read matches) is packed as one unit so a lead and its headlines always
   * go in the same request without exceeding the item, headline, or token limits.
   */
  function fillBatch(found, ai, known, singleAuthorFeeds, { lean = false, maxItems = maxItemsOf(ai) } = {}) {
    const maxInputTokens = maxInputTokensOf(ai);
    // A lean request asks for no events, so it carries no headlines to compare with.
    const maxHeadlines = lean ? 0 : Math.floor(maxItems / 3);
    const readBefore = [...desk.matches.docs.keys()].filter(
      (id) => data.results[id]?.at && !desk.groups.leads.has(id) && desk.items.getItem(id)?.state.status === 'active',
    );
    const serialise = (list, headlines = []) => {
      const names = ai.isLocal && !desk.learning.isLearningOff() ? desk.taste.namesFor(list) : [];
      return lean
        ? `${LEAN_SYSTEM_PROMPT}\n${LEAN_SCHEMA_TEXT}\n${buildPrompt(list, known, [], names)}`
        : `${systemPromptFor(list)}\n${SCHEMA_TEXT}\n${buildPrompt(list, known, headlines, names)}`;
    };
    const headlinesFor = (groupItems, cap) => {
      const groupIds = new Set(groupItems.map(({ id }) => id));
      const seen = new Set();
      const list = [];
      for (const one of groupItems) {
        const others = [
          ...(desk.groups.members.get(one.id) || []),
          ...readBefore.filter((id) => desk.matches.hasSupport(one.id, id)),
        ];
        for (const id of others) {
          if (list.length >= cap) return list;
          if (groupIds.has(id) || seen.has(id) || !isStoryLead(id)) continue;
          const raw = desk.items.getItem(id);
          if (!isItemOpenForAgent(raw, { door: desk.items, store })) continue;
          seen.add(id);
          list.push({ id, source: sourceName(raw), title: raw.title });
        }
      }
      return list;
    };

    const units = [];
    const pending = new Set(found.map(({ id }) => id));
    const companionLimit = Math.min(MAX_HEADLINES, maxItems - 1);
    const batchItem = (id) => {
      const item = toBatchItem(id, singleAuthorFeeds, true);
      // No story quotes in a lean request.
      if (lean) delete item.storyRevision;
      return item;
    };
    // Bound the number of prepared units, but look past that window for each anchor's related reports.
    for (const id of pending) {
      if (units.length >= DEFAULT_MAX_ITEMS * 2) break;
      pending.delete(id);
      const item = batchItem(id);
      const next = [];
      if (desk.matches.docs.has(id)) {
        for (const other of pending) {
          if (next.length >= companionLimit) break;
          if (desk.matches.hasSupport(id, other)) next.push(other);
        }
      }
      let groupItems = [item, ...next.map(batchItem)];
      let groupHeadlines = headlinesFor(groupItems, Math.min(MAX_HEADLINES, maxHeadlines, Math.max(0, maxItems - groupItems.length)));
      if ((groupItems.length > 1 || groupHeadlines.length > 0) && estimateTokens(serialise(groupItems, groupHeadlines)) > maxInputTokens) {
        groupItems = [item];
        groupHeadlines = headlinesFor(groupItems, Math.min(MAX_HEADLINES, maxHeadlines, Math.max(0, maxItems - 1)));
        while (groupHeadlines.length > 0 && estimateTokens(serialise(groupItems, groupHeadlines)) > maxInputTokens) {
          groupHeadlines.pop();
        }
      }
      units.push({ items: groupItems, headlines: groupHeadlines });
      if (groupItems.length > 1) for (const other of next) pending.delete(other);
    }

    const flatten = (unitList) => {
      const batch = [];
      const batchIds = new Set();
      for (const unit of unitList) {
        for (const item of unit.items) {
          batch.push(item);
          batchIds.add(item.id);
        }
      }
      const headlines = [];
      const seen = new Set();
      for (const unit of unitList) {
        for (const headline of unit.headlines) {
          if (batchIds.has(headline.id) || seen.has(headline.id)) continue;
          seen.add(headline.id);
          headlines.push(headline);
        }
      }
      return { batch, headlines };
    };

    const overBound = 'x'.repeat(maxInputTokens * 3 + 3);
    const serialiseUnits = (unitList) => {
      const { batch, headlines } = flatten(unitList);
      if (batch.length + headlines.length > maxItems || headlines.length > maxHeadlines) return overBound;
      return serialise(batch, headlines);
    };

    const packed = packBatch(units, serialiseUnits, { maxItems, maxInputTokens });
    const { batch, headlines } = flatten(packed.batch);
    const oversize = packed.oversize.flatMap((unit) => unit.items);
    return { batch, headlines, oversize };
  }

  function detectSingleAuthorFeeds() {
    const publicItems = desk.peopleLift && !desk.learning.isLearningOff()
      ? desk.items.listItems(desk.feeds).filter((item) => isItemOpenForAgent(item, { door: desk.items, store }))
      : [];
    return publicItems.length && typeof desk.peopleLift?.detectSingleAuthorFeeds === 'function'
      ? desk.peopleLift.detectSingleAuthorFeeds(publicItems)
      : new Set();
  }

  /** Packs one catch-up sorting batch in sync order within item and token bounds. */
  function packCatchUp(found, ai, known, maxItems) {
    const serialise = (list) => {
      const names = ai.isLocal && !desk.learning.isLearningOff() ? desk.taste.namesFor(list) : [];
      return `${systemPromptFor(list)}\n${SCHEMA_TEXT}\n${buildPrompt(list, known, [], names)}`;
    };
    return packBatch(found, serialise, { maxItems, maxInputTokens: maxInputTokensOf(ai) });
  }

  /** A failed or timed-out request for this item may be tried again now. */
  function mayRetry(raw, result, at = now()) {
    return result?.state === 'failed' && feedResultIsCurrent(raw, result)
      && Number.isFinite(result.retryAt) && result.retryAt <= at;
  }

  const isStoryLead = (id) => !desk.items.storyLead || desk.items.storyLead(id) === id;
  const hasSortedCopy = (id) => Boolean(desk.items.storyCopySort?.(id));
  /** Whether sorting may send this item itself: not a copy of a story that another copy stands for, or has a result for. */
  const maySort = (id) => isStoryLead(id) && !hasSortedCopy(id);
  function needsOwnStorySort(id) {
    const lead = desk.groups.leads.get(id);
    return !lead || data.finished[lead] || !isItemOpenForAgent(desk.items.getItem(lead), { door: desk.items, store });
  }

  /** All recent Feed arrivals, newest first. Items that failed are tried again after a wait, at most twice. */
  function candidates() {
    const at = now();
    const cutoff = at - MAX_ITEM_AGE_MS;
    const found = [...desk.items.listAll().values()]
      .filter(({ kind, isHere, status, at: came }) => isHere && status === 'active' && came >= cutoff && SENT_KINDS.includes(kind))
      .filter(({ id }) => {
        if (!maySort(id)) return false;
        const raw = desk.items.getItem(id);
        const result = data.results[id];
        return isItemOpenForAgent(raw, { door: desk.items, store })
          && !(result?.at && currentSort(result) && feedResultIsCurrent(raw, result) && !mayRetry(raw, result, at));
      });
    if (!found.length) return found;
    // The worker needs current groups even when nobody has opened the Feed.
    desk.order.listEntries();
    const newest = found.filter(({ id }) => needsOwnStorySort(id))
      .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
    return newest.length > LEAN_BACKLOG ? acrossSources(newest) : newest;
  }

  /**
   * A backlog is read one source at a time, newest first within each: the first requests then cover many sources, so
   * the Feed top, which takes one or two from a source, fills after the first answers instead of after many.
   */
  function acrossSources(newest) {
    const bySource = new Map();
    for (const entry of newest) {
      const raw = desk.items.getItem(entry.id);
      const key = raw?.feedUrl || raw?.sourceKey || raw?.sourceLabel || raw?.source || '';
      if (!bySource.has(key)) bySource.set(key, []);
      bySource.get(key).push(entry);
    }
    const queues = [...bySource.values()];
    const order = [];
    for (let round = 0; order.length < newest.length; round += 1) {
      for (const queue of queues) if (queue[round]) order.push(queue[round]);
    }
    return order;
  }

  /** Whether the worker has looked for what waits since the start. */
  let looked = false;
  function noteWaiting(found) {
    looked = true;
    desk.sortingLookedAt ??= now();
    pendingList = found.map(({ id, at }) => ({ id, at }));
    desk.waiting = found.length + Object.values(data.results).filter((result) => result.retryAt > now()).length;
  }

  /** Real counts of the Feed items that sorting covers within `span` of now. See docs/SORTING-STATUS.md. */
  function windowCounts(span) {
    const at = now();
    const cutoff = at - span;
    let pending = 0;
    let sorted = 0;
    let unsure = 0;
    let failed = 0;
    /** When the newest settled item of the window was sent. */
    let settledAt = 0;
    for (const { id, kind, isHere, status, at: came } of desk.items.listAll().values()) {
      if (!isHere || status !== 'active' || came < cutoff || !SENT_KINDS.includes(kind) || !isStoryLead(id)) continue;
      const raw = desk.items.getItem(id);
      if (!isItemOpenForAgent(raw, { door: desk.items, store })) continue;
      const result = id === opening?.id ? opening.previous : resultForStory(desk, raw);
      const retrying = result?.state === 'failed' && Number.isFinite(result.retryAt);
      if (!result?.at || !currentSort(result) || !feedResultIsCurrent(raw, result) || retrying) {
        if (needsOwnStorySort(id)) pending += 1;
      } else if (result.state === 'ok') {
        if (isUnsure(result)) unsure += 1;
        else sorted += 1;
        settledAt = Math.max(settledAt, result.at);
      } else if (result.state === 'sent') {
        pending += 1;
      } else if (result.state === 'failed' || result.state === 'local') {
        failed += 1;
      }
    }
    // A request ends after it was sent, so the end of the last one is the better time when it is known.
    const finishedAt = settledAt ? Math.max(settledAt, lastSortEndedAt) : null;
    return { sorted, unsure, failed, pending, total: sorted + unsure + failed + pending, finishedAt };
  }

  /** The choices can change while this runs, also between two calls. */
  async function readChoices() {
    const budget = () => JSON.stringify(desk.config.aiBudget);
    const choices = () => JSON.stringify([desk.config.ai, desk.config.aiFor, desk.config.aiBackup, desk.config.aiBackupFor, desk.config.aiHostModel, desk.config.isSettingUp, budget()]);
    const before = [choices(), budget()];
    desk.config = await readConfig();
    if (noteSorter(desk)) desk.saved.saveSoon();
    if (choices() === before[0]) return;
    desk.limits.forgetOldPauses({ isNewBudget: budget() !== before[1] });
    store.touch();
  }

  function startOpened() {
    const options = { isAsked: true, roleOverride: 'intelligence' };
    if (opening || desk.limits.isPaused('read', options)) return;
    const id = desk.results.nextOpened();
    if (!id) return;
    const ai = desk.limits.provider('read', options);
    if (!ai?.supported) return;
    const job = { id, previous: data.results[id] };
    opening = job;
    job.work = runBatch(ai, { batch: [toBatchItem(id)], headlines: [] }, 'opened')
      .catch((err) => onWarning(err instanceof CounterphaseError ? err.message : 'A summary could not be written.'))
      .finally(() => {
        opening = null;
        wake();
      });
  }

  async function tick() {
    await readChoices();
    await desk.changes.readFeeds();
    if (data.learningPause && !desk.learning.isLearningPaused()) {
      data.learningPause = null;
      desk.saved.saveSoon();
      store.touch();
    }
    // Set when the old items of catch-up could not be sent. What has just arrived is never held up by them.
    let passCatchUp = false;
    for (;;) {
      const at = now();
      if (abort.signal.aborted || data.mode === 'off') return;
      if (desk.labels && !desk.labels.hasAgent()) desk.labels.classifyVisible();
      if (desk.labels?.hasPending() && !localLabelWork) {
        localLabelWork = desk.labels.resolveAmbiguous().finally(() => { localLabelWork = null; });
      }
      startOpened();
      if (data.mode !== 'background') return;
      if (!desk.limits.provider()?.supported) {
        if (desk.order.listEntries().some(({ isOpen }) => isOpen)) {
          desk.agentFirst?.recordFallback('brief', 'absent');
          desk.agentFirst?.recordFallback('feed', 'absent');
        }
        return;
      }
      const found = candidates();
      const wasWaiting = desk.waiting;
      const wasResting = desk.isResting;
      const sorter = desk.limits.provider();
      noteWaiting(found);
      desk.isResting = Boolean(desk.allowance?.isPaced(sorter));
      const hasCatchUp = !passCatchUp && Boolean(desk.catchUp?.hasWork?.());
      // A backlog is sorted at once. Waiting for quiet only helps to fill a batch of new arrivals.
      const freshReady = found.length > 0 && (found.length >= minBatch || at - desk.lastAddedAt >= quietMs || at - desk.lastRunAt >= 30_000);
      const allowanceLimit = desk.allowance ? desk.allowance.limit(sorter) : null;
      const overFreshAllowance = desk.allowance
        ? !desk.allowance.canReserve('fresh', sorter)
        : (desk.agentFirst
          ? desk.agentFirst.isOverBudget()
          : (allowanceLimit !== null && (allowanceLimit === 0 || desk.allowance.usedToday() >= allowanceLimit)));
      if (found.length && overFreshAllowance && !desk.isResting) {
        if (desk.agentFirst) {
          const reason = desk.agentFirst.budget() === 0 ? 'off' : 'budget';
          desk.agentFirst.recordFallback('brief', reason);
          desk.agentFirst.recordFallback('feed', reason);
        }
      }
      if (wasWaiting !== desk.waiting || wasResting !== desk.isResting) store.touch();

      const hasFresh = freshReady && !overFreshAllowance;
      const nextShare = desk.allowance
        ? desk.allowance.nextShare({ hasFresh, hasCatchUp, provider: sorter })
        : hasFresh ? 'fresh' : hasCatchUp ? 'catchUp' : null;
      if (!nextShare) {
        desk.itemSummaries?.wakeStoredArticles?.();
        startReview();
        // Behind sorting and the Brief: labels for learning, then a fresh look at sorting before the next request.
        if (!found.length && desk.feedLabels && (await desk.feedLabels.runOnce())) {
          await readChoices();
          continue;
        }
        return;
      }

      if (nextShare === 'fresh') {
        const wasPaused = desk.limits.isPaused();
        for (const one of desk.limits.candidates()) await desk.meter.refresh(one);
        if (desk.limits.isPaused()) { startReview(); return void (wasPaused || store.touch()); }
        const ai = desk.limits.provider();
        if (!ai?.supported || data.mode !== 'background') return;
        const known = reader({ includeSourceTopics: false });
        const singleAuthorFeeds = detectSingleAuthorFeeds();
        let rest = found.filter(({ id }) => isItemOpenForAgent(desk.items.getItem(id), { door: desk.items, store }));
        // A decision-only cloud sorter answers one item per request, so a few go at once. A subscription CLI shares
        // its lanes with Mail, see lanes.mjs. Everything else sends one request at a time.
        const lanes = ai.decision && !ai.staysLocal ? DECISION_CONCURRENCY : usesLanes(ai) ? desk.lanes.capacity(ai) : 1;
        // While a backlog waits, a request asks only for a rank and a short reason. Intelligence writes the rest.
        const lean = !ai.decision && found.length > LEAN_BACKLOG;
        const batches = [];
        const currentGoalsHash = goalsPromptHash(known.goals || []);
        for (let lane = 0; lane < lanes && rest.length; lane += 1) {
          const maxItems = retrySize(data.results[rest[0].id], maxItemsOf(ai));
          const cohort = rest.filter(({ id }) => retrySize(data.results[id], maxItemsOf(ai)) === maxItems);
          const packed = { ...fillBatch(cohort, ai, known, singleAuthorFeeds, { lean, maxItems }), lean };
          for (const { id, titleHash: hash, contentHash } of packed.oversize) {
            data.results[id] = {
              titleHash: hash, contentHash,
              at,
              state: 'local',
              sortGeneration: data.sortGeneration || 0,
              revision: (data.results[id]?.revision || 0) + 1,
              ...(currentGoalsHash ? { goalsHash: currentGoalsHash } : {}),
            };
          }
          if (!packed.batch.length) break;
          batches.push(packed);
          const taken = new Set([...packed.batch, ...packed.oversize].map(({ id }) => id));
          rest = rest.filter(({ id }) => !taken.has(id));
        }
        if (!batches.length) {
          noteWaiting(candidates());
          desk.saved.saveSoon();
          store.touch();
          return;
        }
        desk.lastRunAt = at;
        const done = await Promise.all(batches.map((packed) => runBatch(ai, packed, 'items')));
        if (!done.every(Boolean)) return;
        // Intelligence keeps up with what the person sees first, between sorting rounds.
        startReview({ between: true });
        await readChoices();
        continue;
      }

      const wasPaused = desk.limits.isPaused();
      for (const one of desk.limits.candidates()) await desk.meter.refresh(one);
      if (desk.limits.isPaused()) return void (wasPaused || store.touch());
      const ai = desk.limits.provider();
      if (!ai?.supported || data.mode !== 'background') return;
      // Catch-up nominates old items 8 at a time, see catch-up.mjs.
      const queued = desk.catchUp.next(DEFAULT_MAX_ITEMS, (id) => !(data.results[id]?.retryAt > now()));
      if (!queued.length) {
        if (!hasFresh) return;
        passCatchUp = true;
        continue;
      }
      const singleAuthorFeeds = detectSingleAuthorFeeds();
      const bound = Math.min(maxItemsOf(ai), DEFAULT_MAX_ITEMS);
      const width = ({ id }) => retrySize(data.results[id], bound);
      const maxItems = width(queued[0]);
      const batchItems = queued.filter((item) => width(item) === maxItems).map(({ id }) => toBatchItem(id, singleAuthorFeeds, true));
      const known = reader({ includeSourceTopics: false });
      const packed = packCatchUp(batchItems, ai, known, maxItems);
      if (packed.oversize.length) {
        const currentGoalsHash = goalsPromptHash(known.goals || []);
        for (const { id: itemId, titleHash: hash, contentHash } of packed.oversize) {
          data.results[itemId] = {
            titleHash: hash, contentHash,
            at,
            state: 'local',
            revision: (data.results[itemId]?.revision || 0) + 1,
            ...(currentGoalsHash ? { goalsHash: currentGoalsHash } : {}),
          };
        }
        desk.catchUp.judged(packed.oversize.map(({ id: itemId }) => itemId));
      }
      if (!packed.batch.length) {
        desk.saved.saveSoon();
        store.touch();
        continue;
      }
      if (!(await runBatch(ai, { batch: packed.batch, headlines: [] }, 'items', { share: 'catchUp' }))) {
        if (!hasFresh) return;
        passCatchUp = true;
      }
      await readChoices();
    }
  }

  /** The Feed items a person sees first: the front page, then the best ranked. At most `VISIBLE_FEED` of them. */
  function visibleFeedIds() {
    const page = desk.briefSignal?.().aborted ? null : data.page;
    const onPage = page ? [...page.top, ...page.more] : [];
    const cutoff = now() - MAX_ITEM_AGE_MS;
    const ranked = [...desk.items.listAll().values()]
      .filter(({ id, isHere, status, at, kind }) => isHere && status === 'active' && at >= cutoff && SENT_KINDS.includes(kind)
        && data.results[id]?.state === 'ok' && Number.isInteger(data.results[id].score))
      .sort((a, b) => data.results[b.id].score - data.results[a.id].score || b.at - a.at || a.id.localeCompare(b.id))
      .map(({ id }) => id);
    return [...new Set([...onPage, ...ranked])].filter((id) => isItemOpenForAgent(desk.items.getItem(id), { door: desk.items, store })).slice(0, VISIBLE_FEED);
  }

  /** Intelligence output on a Feed item: a summary, or a review by the Intelligence model. */
  const hasIntelligence = (id) => {
    if (desk.itemSummaries?.has(id)) return true;
    const raw = desk.items.getItem(id);
    const result = data.results[id];
    if (isSocialPost(raw) && result?.state === 'ok' && feedResultIsCurrent(raw, result) && !isUnsure(result)) return true;
    return Boolean(result && feedResultIsCurrent(raw, result) && (result.reviewKey || result.priorityReview || (!result.decisionOnly && currentFeedSummary(raw, result))));
  };

  /** Items the person opened Ask on that have no suggestions yet: id -> when. Reviewed before anything else. */
  const askWanted = new Map();
  /** Items that a review was asked to write suggestions for: id -> the revision of the result then. Not asked twice. */
  const askTried = new Map();
  const forgetOldWanted = () => {
    for (const [id, at] of askWanted) if (now() - at > ASK_WANTED_MS) askWanted.delete(id);
  };

  /**
   * The person opened Ask on this item. Its suggestions, or a review at the front of the queue to write them, within
   * the review's own limits. Never a request of its own: it waits for the next review.
   * @returns {{ state: 'done' | 'working' | 'none' | 'off' }}
   */
  function wantAsks(id) {
    const raw = typeof id === 'string' ? desk.items.getItem(id) : null;
    // Private, gone, or not a Feed item: nothing is sent.
    if (!raw || !SENT_KINDS.includes(raw.kind || 'reading') || !isItemOpenForAgent(raw, { door: desk.items, store })) return { state: 'none' };
    const result = data.results[id];
    const isCurrent = result?.state === 'ok' && feedResultIsCurrent(raw, result);
    if (isCurrent && result.asks?.length) return { state: 'done' };
    if (!desk.agentFirst?.reviewEnabled('read')) return { state: 'off' };
    if (!isCurrent || !Number.isInteger(result.score) || !canSuggestAsks(`${raw.title || ''}\n${itemText(raw)}`) || askTried.get(id) === result.revision) return { state: 'none' };
    forgetOldWanted();
    if (!askWanted.has(id)) {
      if (askWanted.size >= MAX_ASK_WANTED) askWanted.delete(askWanted.keys().next().value);
      askWanted.set(id, now());
      wake();
    }
    return { state: 'working' };
  }

  let lastReviewAt = 0;
  /**
   * Reviews the shortlist and uncertain decisions. Between sorting rounds it runs only when a visible item
   * still has no Intelligence output, and at most every `REVIEW_GAP_MS`.
   */
  let reviewing = null;
  let reviewAgain = false;
  function startReview(options) {
    if (abort.signal.aborted) return;
    if (reviewing) {
      if (!options?.between) reviewAgain = true;
      return;
    }
    reviewing = reviewFeed(options).finally(() => {
      reviewing = null;
      if (reviewAgain) {
        reviewAgain = false;
        startReview();
      }
    });
  }

  async function reviewFeed({ between = false } = {}) {
    if (!desk.agentFirst.reviewEnabled('read') || desk.allowance?.canReserve('fresh') === false) return;
    forgetOldWanted();
    // Someone waits for these: they go alone and first, also between sorting rounds.
    const wanted = new Set([...askWanted.keys()].filter((id) => data.results[id]?.state === 'ok' && Number.isInteger(data.results[id].score) && desk.items.getItem(id)));
    if (wanted.size) return reviewWanted(wanted);
    if (between && (now() - lastReviewAt < REVIEW_GAP_MS || (visibleFeedIds().every(hasIntelligence) && !unsureToReview().length))) return;
    lastReviewAt = now();
    const cutoff = now() - MAX_ITEM_AGE_MS;
    const visible = visibleFeedIds();
    const place = new Map(visible.map((id, index) => [id, index]));
    const unsure = new Set(unsureToReview().map(({ id }) => id));
    const shortlist = [...desk.items.listAll().values()]
      .filter(({ id, isHere, status, at, kind }) => isHere && status === 'active' && at >= cutoff && SENT_KINDS.includes(kind)
        && (place.has(id) || unsure.has(id)) && (!data.results[id]?.reviewKey || !feedResultIsCurrent(desk.items.getItem(id), data.results[id]))
        && data.results[id]?.state === 'ok' && Number.isInteger(data.results[id].score))
      .sort((a, b) => (place.get(a.id) ?? Infinity) - (place.get(b.id) ?? Infinity)
        || data.results[b.id].score - data.results[a.id].score || b.at - a.at || a.id.localeCompare(b.id))
      .slice(0, DEFAULT_MAX_ITEMS * 2);
    await reviewShortlist(shortlist);
  }

  /** Only the items the person opened Ask on. Whatever comes of it, each is asked once for this result. */
  async function reviewWanted(wanted) {
    const shortlist = [...wanted].map((id) => ({ id })).slice(0, DEFAULT_MAX_ITEMS);
    try {
      await reviewShortlist(shortlist, wanted);
    } finally {
      for (const { id } of shortlist) {
        askWanted.delete(id);
        askTried.set(id, data.results[id]?.revision);
      }
      store.touch();
    }
  }

  async function reviewShortlist(shortlist, wanted = new Set()) {
    if (!shortlist.length) return;
    const results = shortlist.map(({ id }) => ({ ...data.results[id] }));
    const singleAuthorFeeds = detectSingleAuthorFeeds();
    await desk.agentFirst.enrich('read', results, null, abort.signal, {
      context: () => reader(),
      isWanted: (index) => wanted.has(shortlist[index].id),
      candidate(index, answer) {
        const { id } = shortlist[index];
        const isAsked = wanted.has(id);
        const raw = desk.items.getItem(id);
        if (!raw || (raw.state?.read && !isAsked) || !feedResultIsCurrent(raw, answer) || data.results[id]?.revision !== answer.revision) return null;
        const { title, text, source, kind, personSignal, fromFriend } = toBatchItem(id, singleAuthorFeeds);
        // Placed by the person's own choices: a review changes no place there (order.mjs), but the item still gets its summary line and suggestions.
        return { id, evidence: { title, text, source, kind }, signals: { personSignal, fromFriend }, base: { rank: answer.score, ...(!isSocialPost(raw) && (answer.decisionOnly || answer.lean) ? { needsContext: true } : {}), ...(isUnsure(answer) ? { unsure: true } : {}) } };
      },
      persist(candidates) {
        for (const { id, index } of candidates) data.results[id] = results[index];
        desk.saved.writeRecords();
        store.touch();
      },
    });
  }

  function canExtendStory(raw, revision) {
    return data.longerStoryEvidence === true && revision && raw?.storyBody === true
      && /^https?:\/\//i.test(raw.feedUrl) && (!raw.kind || raw.kind === 'reading')
      && raw.localOnly !== true && desk.items.seesSource(raw.feedUrl, raw.module)
      && isItemOpenForAgent(raw, { door: desk.items, store })
      && storyBodyRevision(raw) === revision;
  }

  // Use spare space in the existing request. Keep the same batch, provider and allowance.
  function extendStories(batch, known, headlines, names) {
    const extended = batch.slice();
    for (const [index, item] of batch.entries()) {
      const raw = desk.items.getItem(item.id);
      if (!canExtendStory(raw, item.storyRevision)) continue;
      const longer = itemText(raw, MAX_STORY_TEXT_CHARS);
      if (longer === item.text) continue;
      const start = item.text.replace(/…$/u, '').length;
      for (let end = longer.length; end > start + 24; end = start + Math.floor((end - start) / 2)) {
        const storyContinuation = longer.slice(start, end).replace(/[\uD800-\uDBFF]$/u, '').trim();
        extended[index] = { ...item, storyContinuation };
        const wire = `${systemPromptFor(extended)}\n${SCHEMA_TEXT}\n${buildPrompt(extended, known, headlines, names)}`;
        // Longer story text keeps its earlier bound, so a larger batch never sends more of an item than before.
        if (estimateTokens(wire) <= DEFAULT_MAX_INPUT_TOKENS) break;
        extended[index] = item;
      }
    }
    return extended;
  }

  /** @param {'items' | 'opened'} counter  Which daily count this belongs to */
  /** Automatic sorting through a subscription CLI waits for one of its lanes first, see lanes.mjs. */
  async function runBatch(ai, packed, counter, options = {}) {
    if (counter !== 'items' || !usesLanes(ai)) return runBatchNow(ai, packed, counter, options);
    let release;
    try {
      release = await desk.lanes.acquire(ai, 'read', abort.signal);
    } catch {
      return false;
    }
    try {
      return await runBatchNow(ai, packed, counter, options);
    } finally {
      release();
    }
  }

  async function runBatchNow(ai, { batch, headlines, lean = false }, counter, { share } = {}) {
    const isCatchUp = share === 'catchUp';
    const at = now();
    const before = new Map(batch.map(({ id }) => [id, data.results[id]]));
    const generation = data.sortGeneration || 0;
    for (const { id, titleHash, contentHash } of batch) {
      const previous = before.get(id);
      const stillReads = counter === 'items' && previous?.contentHash === contentHash && !currentSort(previous);
      const detail = {};
      if (stillReads) {
        for (const key of ['summary', 'summaryBy', 'keyPoints', 'storySelection', 'overview', 'overviewBy', 'asks', 'topic', 'subjects', 'angle', 'personal']) {
          if (Object.hasOwn(previous, key)) detail[key] = previous[key];
        }
      }
      data.results[id] = { ...detail, titleHash, contentHash, at, state: 'sent',
        sortGeneration: counter === 'items' ? generation : previous?.sortGeneration || 0, revision: (previous?.revision || 0) + 1 };
    }
    const counted = batch.length + headlines.length;
    data.usage = { day: dayOf(at), items: desk.limits.used('items'), opened: desk.limits.used('opened'), calls: desk.limits.used('calls') + 1 };
    data.usage[counter] += counted;
    /** Another batch can run at the same time, so a refund takes away only what this one added. */
    const refundUsage = () => {
      if (data.usage.day !== dayOf(at)) return;
      data.usage = { ...data.usage, calls: Math.max(0, (data.usage.calls || 0) - 1), [counter]: Math.max(0, (data.usage[counter] || 0) - counted) };
    };
    function markFailed(id, size = batch.length) {
      const result = data.results[id];
      const previous = before.get(id);
      if (counter === 'opened' && previous?.state === 'ok' && previous.contentHash === result.contentHash) {
        data.results[id] = { ...previous, summaryFailed: true };
        return;
      }
      const retry = counter === 'items'
        ? itemRetry(previous?.contentHash === result.contentHash ? previous : null, size, now())
        : {};
      data.results[id] = { ...result, state: 'failed', ...retry, ...(isCatchUp ? { catchUpFailures: retry.failedTries } : {}) };
    }
    if (counter === 'items') desk.agentFirst?.recordCall('read');
    if (ai.isBilled) await desk.saved.save();
    else desk.saved.saveSoon();
    store.touch();
    const isSorting = counter === 'items';
    const known = reader({ includeGoals: isSorting, includeHabits: isSorting, includeSourceTopics: !isSorting });
    const currentGoalsHash = goalsPromptHash(known.goals || []);
    let ok = false;
    let timedOut = false;
    const callAbort = new AbortController();
    // A larger request gets more time, see timeoutForItems.
    const timeoutMs = ai.account === 'gliner' ? 45000 : timeoutForItems(desk.agentFirst?.timeoutMs?.() || 0, counted);
    const timer = counter === 'items' && timeoutMs > 0
      ? setTimeout(() => {
        timedOut = true;
        callAbort.abort(timeUp('Agent timed out'));
      }, timeoutMs)
      : null;
    timer?.unref?.();
    try {
      const ids = [...batch.flatMap(({ id, knownId }) => [id, ...(knownId ? [knownId] : [])]), ...headlines.map(({ id }) => id)];
      const names = ai.isLocal && !desk.learning.isLearningOff() ? desk.taste.namesFor(batch) : [];
      if (counter === 'items' && !ai.decision && !lean && data.longerStoryEvidence) batch = extendStories(batch, known, headlines, names);
      const extendedItems = batch.filter(({ storyContinuation }) => storyContinuation);
      let attemptId = null;
      const { text } = await desk.send('read', ai, {
        onAttempt: (id) => { attemptId = id; },
        ids,
        systemPrompt: lean ? LEAN_SYSTEM_PROMPT : systemPromptFor(batch),
        prompt: buildPrompt(batch, known, lean ? [] : headlines, names),
        schema: lean ? LEAN_ANSWER_SCHEMA : ANSWER_SCHEMA,
        ...(lean ? { maxAnswerTokens: leanAnswerTokens(batch.length) } : {}),
        ...(counter === 'items' || extendedItems.length ? {
          canDispatch: () => (counter !== 'items' || batch.every(({ id }) => maySort(id)))
            && extendedItems.every(({ id, storyRevision }) => canExtendStory(desk.items.getItem(id), storyRevision)),
        } : {}),
        signal: callAbort.signal,
        origin: counter === 'opened' ? 'direct-person' : 'automatic',
        ...(counter === 'opened' ? { roleOverride: 'intelligence' } : {}),
        ...(isCatchUp ? { share: 'catchUp' } : {}),
      });
      clearTimeout(timer);
      let answers = [];
      try {
        answers = readAnswer(text, batch, known.interests, known);
      } finally {
        // The answer came and was counted. Only that Counterphase could not use all of it is added.
        if (!answers.length || answers.includes(null)) desk.allowance?.noteRejected?.(attemptId);
      }
      const settledIds = [];
      const missing = answers.filter((answer) => !answer).length;
      answers.forEach((answer, index) => {
        const { id } = batch[index];
        const { knownId, contentHash, storyRevision, storyContinuation, text: sentText } = batch[index];
        const current = desk.items.getItem(id);
        if (!data.results[id] || !isItemOpenForAgent(current, { door: desk.items, store })
          || feedContentHash(current) !== contentHash
          || (knownId && !isItemOpenForAgent(desk.items.getItem(knownId), { door: desk.items, store }))) {
          delete data.results[id];
          return;
        }
        if (!answer) {
          markFailed(id, missing);
          return;
        }
        settledIds.push(id);
        // Key points would push down the text that the person is already reading.
        if (counter === 'opened') delete answer.keyPoints;
        const previousSelection = before.get(id)?.storySelection;
        const revision = storyRevision || previousSelection ? storyBodyRevision(current) : null;
        const quotes = storyRevision && storyRevision === revision
          ? verifiedStoryQuotes(answer.storyQuotes, sentText, current.body,
            canExtendStory(current, storyRevision) ? storyContinuation : undefined) : [];
        const extended = quotes.some((quote) => !verifiedStoryQuotes([quote], sentText, current.body).length);
        delete answer.storyQuotes;
        const storySelection = quotes.length ? { revision, quotes, ...(extended ? { extended: true } : {}) }
          : counter === 'opened' && previousSelection?.revision === revision && (!previousSelection?.extended || data.longerStoryEvidence) ? previousSelection : null;
        // Only a decision-only sorter can be unsure. Its unsure answer is not a sorting result.
        const sorterUnsure = Boolean(ai.decision && answer.unsure);
        delete answer.unsure;
        // The decision-only path applies its own person floor (decide.mjs). Kept for the guards on learning, see order.mjs.
        const personCue = feedPersonCueOf(batch[index]);
        if (!ai.decision) answer.score = withFeedPersonFloor(answer.score, personCue);
        data.results[id] = {
          ...data.results[id],
          ...(storySelection ? { storySelection } : {}),
          state: 'ok',
          by: ai.label,
          sorter: { account: ai.account, model: ai.model },
          ...answer,
          // An unsure first sort gives no score to keep: the model that read the opened item settles it.
          ...(counter === 'opened' && before.get(id)?.decisionOnly && !before.get(id).sorterUnsure && before.get(id).contentHash === contentHash
            ? { score: before.get(id).score, sorter: before.get(id).sorter } : {}),
          ...(ai.decision ? { decisionOnly: true } : {}),
          ...(sorterUnsure ? { sorterUnsure: true } : {}),
          // Sorted with a rank and a short reason only. Intelligence adds the rest, see experience.mjs.
          ...(lean ? { lean: true } : {}),
          ...(personCue ? { personCue } : {}),
          ...(currentGoalsHash ? { goalsHash: currentGoalsHash, goalAppliedByAgent: true } : {}),
          ...(counter === 'opened' && before.get(id)?.state === 'ok' && before.get(id).contentHash === contentHash
            ? { score: before.get(id).score, priorityMatch: before.get(id).priorityMatch, why: before.get(id).why } : {}),
        };
        if (!personCue) delete data.results[id].personCue;
        setBasis('summary', id, []);
      });
      if (isCatchUp && settledIds.length) desk.catchUp?.judged(settledIds);
      for (const { id } of batch) desk.learning.addFound(id);
      desk.learning.relearn();
      if (!answers.some(Boolean)) throw new AiError('unusable', 'Counterphase couldn’t use the model’s answer.');
      const read = [...batch, ...headlines].map(({ id }) => id);
      const events = read.length > 1 && readEvents(text, read.length);
      if (events && read.every((id) => isItemOpenForAgent(desk.items.getItem(id), { door: desk.items, store }))) addJudgement({ at, ...checkJudgement({ ids: read, events: events.map((event) => event.map((index) => read[index])) }, desk.matches) });
      if (counter === 'items' && !isCatchUp) {
        desk.agentFirst?.clearFallback('brief');
        desk.agentFirst?.clearFallback('feed');
      }
      ok = true;
      if (counter === 'items') lastRefusal = null;
    } catch (cause) {
      const err = timedOut
        ? new AiError('temporary', 'The agent took too long.')
        : cause instanceof AiError ? cause : new AiError('unusable', 'The AI could not be used.');
      const recoverable = !err.daily && !actionRequired(err) && !['limit', 'withdrawn', 'stopped'].includes(err.kind);
      const mayBePaid = timedOut || ['unusable', 'stopped'].includes(err.kind);
      const hasBackup = !err.daily && !mayBePaid && err.kind !== 'withdrawn'
        && desk.limits.provider()?.key !== ai.key && !desk.limits.isPaused('read');
      for (const { id } of batch) {
        const result = data.results[id];
        if (!result) continue;
        if (!mayBePaid && !(recoverable && counter === 'items' && !hasBackup)) {
          const previous = before.get(id);
          if (previous) {
            if (!data.longerStoryEvidence && previous.storySelection?.extended) delete previous.storySelection;
            data.results[id] = previous;
          } else delete data.results[id];
        } else if (result.state === 'sent') {
          if (err.kind === 'stopped') data.results[id] = { ...result, state: 'failed' };
          else markFailed(id);
        }
      }
      if (!mayBePaid) {
        refundUsage();
        if (counter === 'items' && !timedOut) desk.agentFirst?.refundCall('read');
      }
      if (counter === 'items' && err.daily) {
        lastRefusal = { reason: err.reason === 'fair' ? 'fair' : err.reason === 'pace' ? 'pace' : 'limit', until: err.until ?? null, pool: err.pool || 'subscription', at: now() };
      }
      if (counter === 'items' && !isCatchUp && (err.daily || actionRequired(err))) {
        const reason = err.daily ? 'budget' : 'absent';
        desk.agentFirst?.recordFallback('brief', reason);
        desk.agentFirst?.recordFallback('feed', reason);
      }
      ok = counter === 'items' && (recoverable || hasBackup);
    } finally {
      clearTimeout(timer);
      if (counter === 'items' && !isCatchUp && batch.some(({ id }) => data.results[id]?.state === 'ok')) lastSortEndedAt = now();
    }
    desk.results.prune();
    if (data.mode === 'background') noteWaiting(candidates());
    if (counter === 'items') store.events?.emit?.('sorting-progress');
    if (counter === 'opened' || ai.isBilled) await desk.saved.save();
    else desk.saved.saveSoon();
    store.touch();
    return ok;
  }

  /** Items can have gone while the AI was reading. */
  const setBasis = (type, id, ids) => store.setBasis(type, id, ids.filter((one) => desk.items.getItem(one)));

  function addJudgement(judgement) {
    data.judged.push(judgement);
    setBasis('judgement', String(judgement.at), judgement.ids);
  }

  let retryTimer;
  function retrySoon(at) {
    clearTimeout(retryTimer);
    if (!Number.isFinite(at) || abort.signal.aborted) return;
    retryTimer = setTimeout(wake, Math.min(Math.max(1, at - now()), 2 ** 31 - 1));
    retryTimer.unref();
  }
  abort.signal.addEventListener('abort', () => clearTimeout(retryTimer), { once: true });

  function wake() {
    if (abort.signal.aborted) return;
    running ||= tick()
      .catch((err) => onWarning(err instanceof CounterphaseError ? err.message : 'AI summaries stopped for now.'))
      .finally(() => {
        running = null;
        const pause = desk.limits.pauseOf('read');
        const retryAt = Math.min(...Object.values(data.results).map((result) => result.retryAt > now() ? result.retryAt : Infinity));
        retrySoon(Math.min(pause?.until ?? (pause ? Infinity : retryAt), desk.feedLabels?.nextRetry?.() ?? Infinity, desk.labels?.nextRetry?.() ?? Infinity, desk.agentFirst?.enrich?.nextRetry?.() ?? Infinity));
        // Opened while the last round was ending.
        if (!opening && desk.results.hasOpened() && !desk.limits.isPaused('read', { isAsked: true, roleOverride: 'intelligence' }) && data.mode !== 'off' && desk.limits.provider('read', { isAsked: true, roleOverride: 'intelligence' })?.supported && desk.results.nextOpened()) wake();
      });
  }

  /** The Feed sorting job, for the snapshot. See docs/SORTING-STATUS.md. */
  function job() {
    const at = now();
    const ai = desk.limits.provider('read');
    const counts = windowCounts(MAX_ITEM_AGE_MS);
    const sorterInfo = sorterOf(desk, 'read');
    const base = {
      sorted: counts.sorted, unsure: counts.unsure, total: counts.total, pending: counts.pending, failed: counts.failed,
      windowDays: MAX_ITEM_AGE_MS / (24 * HOUR_MS), sorter: ai?.supported ? ai.label : null,
      ...(sorterInfo ? { allowance: { pool: sorterInfo.pool, used: sorterInfo.used, limit: sorterInfo.limit, ...(sorterInfo.isBilled ? { isBilled: true } : {}), ...(sorterInfo.firstBacklog ? { firstBacklog: sorterInfo.firstBacklog } : {}) } } : {}),
    };
    if (!ai) return { ...base, state: 'off', reason: 'no_sorter' };
    if (!ai.supported) return { ...base, state: 'off', reason: 'unsupported' };
    if (desk.config.isSettingUp) return { ...base, state: 'off', reason: 'setting_up' };
    if (data.mode === 'off') return { ...base, state: 'off', reason: 'ai_off' };
    if (data.mode === 'open') return { ...base, state: 'off', reason: 'open_only' };
    if (sorterInfo?.limit === 0) return { ...base, state: 'off', reason: 'usage_off' };
    // An in-flight item outside this window does not keep this Feed pass open.
    if (looked && !counts.pending) return { ...base, state: 'done', ...(counts.finishedAt ? { finishedAt: counts.finishedAt } : {}) };
    if (isSent()) return { ...base, state: 'working' };
    const pause = desk.limits.pauseOf('read');
    if (pause) {
      const reason = pause.reason || classifyAiPauseReason(null, pause.message);
      if (reason === 'usage_pause') return { ...base, state: 'held', reason, resumesAt: pause.until ?? null, ...(pause.usagePause ? { usagePause: pause.usagePause } : {}) };
      if (pause.until !== null) return { ...base, state: 'held', reason, ...(reason === 'credit' ? { message: pause.message } : {}), resumesAt: pause.until };
      return { ...base, state: 'failed', reason, message: pause.message, resumesAt: pause.until ?? null };
    }
    // When the worker looks again by itself, for "next round in …". See the timer in index.mjs.
    const next = Number.isFinite(desk.nextRoundAt) ? { nextAt: desk.nextRoundAt } : {};
    // Before the first look, what waits is not known yet.
    if (!looked) return { ...base, state: 'queued', ...next };
    if (desk.allowance?.isSpent(ai, 'read')) {
      const pool = desk.allowance.poolOf(ai, { job: 'read', role: 'sorting', origin: 'automatic' });
      return { ...base, state: 'limit', reason: pool === 'decision' ? 'ceiling' : 'daily', resetsAt: nextMidnightOf(at) };
    }
    if (desk.allowance?.isPaced(ai, 'read')) return { ...base, state: 'held', reason: 'pace', resumesAt: desk.allowance.resumesAt(ai, 'read') };
    if (lastRefusal && lastRefusal.until > at && at - lastRefusal.at < 60_000) {
      if (lastRefusal.reason === 'limit') return { ...base, state: 'limit', reason: lastRefusal.pool === 'decision' ? 'ceiling' : 'daily', resetsAt: lastRefusal.until ?? nextMidnightOf(at) };
      return { ...base, state: 'held', reason: lastRefusal.reason, resumesAt: lastRefusal.until };
    }
    const retryAt = Math.min(...Object.values(data.results).map((result) => result.retryAt > at ? result.retryAt : Infinity));
    if (!pendingList.length && Number.isFinite(retryAt)) return { ...base, state: 'held', reason: 'retry', resumesAt: retryAt };
    if (running && desk.lanes?.isBehind(ai, 'read')) return { ...base, state: 'queued', reason: 'fair' };
    return running ? { ...base, state: 'working' } : { ...base, state: 'queued', ...next };
  }

  /**
   * The newest 48 hours, for the first Brief and the first front page. `settled` when sorting cannot go further now.
   * `wake` when someone waits for the answer (the first Brief), so the worker looks now rather than at its next tick.
   */
  function firstPass({ wake: waits = false } = {}) {
    if (waits && !looked) wake();
    const recent = windowCounts(FIRST_PASS_MS);
    const currentJob = job();
    const full = {
      sorted: currentJob.sorted,
      total: currentJob.total,
      pending: currentJob.pending,
      done: currentJob.state === 'done' || (looked && currentJob.pending === 0),
    };
    const counts = recent.total > 0 ? recent : full;
    const state = currentJob.state;
    const paused = state === 'held' && !['fair', 'retry'].includes(currentJob.reason);
    return {
      sorted: counts.sorted,
      total: counts.total,
      settled: !paused && (['off', 'limit', 'failed'].includes(state) || (looked && counts.pending === 0)),
      paused,
      window: full,
    };
  }

  /** Explicit choices place this item, so a review would not change it. */
  const isPlacedByPerson = (id, item) => Boolean(loweredBy(item, desk.topics.less) || matchItemAgainstInterests(item, desk.topics.interests)
    || desk.labels?.priorityOf(id) || desk.ruleOf(item));

  /** Recent items the sorter was unsure of that Intelligence can still look at and has not yet. */
  function unsureToReview() {
    const cutoff = now() - MAX_ITEM_AGE_MS;
    return [...desk.items.listAll().values()].filter(({ id, isHere, status, at, kind }) => {
      if (!isHere || status !== 'active' || at < cutoff || !SENT_KINDS.includes(kind) || !isUnsure(data.results[id]) || data.results[id].reviewKey || desk.agentFirst?.enrich?.setAside?.(id)) return false;
      const raw = desk.items.getItem(id);
      if (!raw || raw.state?.read || !feedResultIsCurrent(raw, data.results[id]) || !isItemOpenForAgent(raw, { door: desk.items, store })) return false;
      const item = { ...raw, ...raw.state, chips: raw.chips || [] };
      return reviewableState(item) && !isPlacedByPerson(id, item);
    });
  }

  /** Visible Feed items with Intelligence output, out of the visible ones, and the unsure items still waiting for it. */
  function intelligenceCoverage() {
    const visible = visibleFeedIds();
    const covered = visible.filter(hasIntelligence).length;
    const failed = visible.filter((id) => !hasIntelligence(id) && desk.agentFirst?.enrich?.setAside?.(id)).length;
    return { covered, visible: visible.length, unsure: unsureToReview().length, ...(failed ? { failed } : {}) };
  }

  return { isSent, maySort, reader, isStarred, wake, wantAsks, job, clearRefusal: () => { lastRefusal = null; lastReviewAt = 0; }, firstPass, intelligenceCoverage, finished: () => running || reviewing || localLabelWork || opening?.work };
}

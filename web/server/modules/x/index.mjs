/**
 * X through Grok server module.
 *
 * Looks up favourite people and chosen topics on X through xAI's Grok twice a day,
 * stores real posts in the Feed with their exact words from X (exact.mjs), or with the plain notice that the wording is Grok's,
 * enforces a monthly money limit (80% warning, hard stop across restarts and concurrent calls),
 * stays off until a key is saved and the cost agreement is accepted, and removes everything with one switch.
 */
import { createExactPosts, repliedTo, withExactWords } from './exact.mjs';
import { originalPostRoute } from './original.mjs';
import { parseXPostUrl, statusIdOf } from './links.mjs';
import { X_POST_CONSENT } from '../../../src/shared/xPost.js';
import { EVENTS } from '../../contract.mjs';
import { createCredentialStore } from '../../credentials.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { readRemoval } from '../../privacy.mjs';
import {
  BudgetError,
  createBudget,
  DEFAULT_MONTHLY_LIMIT_USD,
  estimateMonthlyCost,
  normaliseBudgetState,
  planMonthlyPacing,
  TWICE_DAILY_MS,
} from './budget.mjs';
import {
  buildPeopleRequest,
  buildTopicRequest,
  createXaiTransport,
  DEFAULT_MODEL,
  LOOKBACK_HOURS,
  MODEL_OPTIONS,
  normaliseModel,
  XaiTransportError,
} from './client.mjs';
import { batchHandles, normaliseHandle } from './handles.mjs';
import {
  FAVOURITES_SOURCE_ID,
  makeTopicId,
  peopleResultToEntries,
  topicResultToEntries,
  topicSourceId,
} from './items.mjs';
import {
  cleanText,
  extractUsage,
  GROK_WORDING_NOTICE,
  GrokParseError,
  parsePeopleAnswer,
  parseTopicAnswer,
  timeOfId,
} from './parser.mjs';

const FORMAT = 'counterphase-x-1';
const X_KEY_NAME = 'xai';
export const MAX_TOPICS = 12;
export const MAX_QUERY_LENGTH = 300;
export const MAX_LABEL_LENGTH = 40;
export { TWICE_DAILY_MS };
const DEFAULT_TICK_MS = 5 * 60_000;
/** A look-up that fails can still cost money, so each next try waits twice as long, up to the usual half day. */
const RETRY_MS = 3_600_000;
/** Stored posts that still have Grok's wording, looked up at X in one go. */
const MAX_STORED_AT_ONCE = 40;
const MAX_GONE = 500;
/** "Get recent posts from X" under a post: how often for one account, and how far back. */
const AUTHOR_WAIT_MS = 15 * 60_000;
const AUTHOR_LOOKBACK_MS = 7 * 24 * 3_600_000;
const MAX_AUTHOR_POSTS = 8;

export const CONSENT_STATEMENT = 'Your favourite X accounts, topics and a date range are sent to xAI (api.x.ai), which searches X and bills your xAI API key.';

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/**
 * @param {{ sendRequest?: ReturnType<typeof createXaiTransport>, credentials?: ReturnType<typeof createCredentialStore>, tickMs?: number }} [options]
 * @returns {import('../../contract.mjs').ServerModule}
 */
export function createXModule(options = {}) {
  return {
    id: 'x',
    start: (ctx) => startX(ctx, options),
  };
}

export default createXModule();

/** @param {import('../../contract.mjs').ModuleContext} ctx */
async function startX(ctx, options) {
  const { store, now, onWarning } = ctx;
  const credentials = options.credentials || createCredentialStore({ dataDir: ctx.dataDir });
  const sendRequest = options.sendRequest || createXaiTransport();
  const tickMs = options.tickMs ?? DEFAULT_TICK_MS;
  /** The look-ups that are going on, at most one round at a time. @type {{ abort: AbortController, done: Promise<any> } | null} */
  let round = null;
  /** Look-ups of one account that the person asked for, by its name. @type {Map<string, { abort: AbortController, done: Promise<any> }>} */
  const authorRounds = new Map();
  let recheckAfterRound = false;
  let forceAfterRound = false;
  let isStopped = false;

  const saved = await ctx.settings.read().catch(() => null);
  const state = normaliseState(saved, now());
  const saveState = async () => {
    await ctx.settings.write({ format: FORMAT, ...state });
  };

  const budget = createBudget({ state: state.budget, save: saveState, now });

  // ---- The exact words of the posts ---------------------------------------------------------------
  const exact = createExactPosts({ fetchFn: ctx.fetchFn, now });
  /** Stored posts that X could not give, each asked for once until the next start. @type {Set<string>} */
  const tried = new Set();
  /** @type {{ abort: AbortController, done: Promise<void> } | null} */
  let storedCheck = null;
  const allSources = () => [FAVOURITES_SOURCE_ID, ...state.topics.map(({ id }) => topicSourceId(id))];
  const rememberGone = (id) => { state.gone = [...state.gone.filter((one) => one !== id), id].slice(-MAX_GONE); };

  /** The posts that are stored from these sources, through the person's door, as `upsertItems` takes them. */
  function storedPosts(sources = allSources()) {
    const { person } = ctx.doors;
    return [...person.listAll().values()].filter(({ kind, isHere, url }) => kind === 'social' && isHere && statusIdOf(url))
      .map(({ id }) => person.getItem(id)).filter((item) => sources.includes(item?.sourceId))
      .map(({ id, guid, kind, sourceLabel, title, author, excerpt, body, publishedAt, url, extra }) => ({
        id, entry: { externalId: guid, kind, sourceLabel, title, author, excerpt, body, publishedAt, url, extra },
      }));
  }

  /** The stored entry of each post that already has its exact words, by the number of the post. */
  function exactStored() {
    const found = new Map();
    for (const { entry } of storedPosts()) if (entry.extra?.xExact) found.set(statusIdOf(entry.url), entry);
    return found;
  }

  /** What Grok found, with the posts' own words where X gives them. Posts that are gone or someone else's are left out. */
  async function exactEntries(entries, signal) {
    const stored = exactStored();
    const checked = await Promise.all(entries.map(async (entry) => {
      const id = statusIdOf(entry.url);
      if (state.gone.includes(id)) return null;
      const before = stored.get(id);
      if (before) {
        const { grokNotice: _notice, xContext: _context, ...extra } = entry.extra;
        const { xKind, xContext, xExact } = before.extra;
        return { ...entry, title: before.title, author: before.author, excerpt: before.excerpt, body: before.body,
          extra: { ...extra, xKind, xExact, ...(xContext && { xContext }) } };
      }
      if (!state.exactPosts) return entry;
      const result = await withExactWords(entry, exact, signal);
      if (result.drop === 'gone') rememberGone(id);
      if (result.drop === 'other') state.droppedNotAPost += 1;
      return result.drop ? null : result.entry || entry;
    }));
    return checked.filter(Boolean);
  }

  /** Posts stored with Grok's wording, from before this switch or while X asked for a pause, get their own words. */
  async function checkStored(signal) {
    for (const source of allSources()) {
      const waiting = storedPosts([source])
        .filter(({ id, entry }) => !entry.extra?.xExact && entry.extra?.xHandle && !tried.has(entry.externalId) && !store.privacy.isPrivate(id))
        .slice(0, MAX_STORED_AT_ONCE).map(({ entry }) => entry);
      if (!waiting.length) continue;
      const gone = new Set();
      const found = await Promise.all(waiting.map(async (entry) => {
        const result = await withExactWords(entry, exact, signal);
        if (signal.aborted) return null;
        if (result.keep === 'failed') tried.add(entry.externalId);
        if (result.drop) gone.add(entry.externalId);
        if (result.drop === 'gone') rememberGone(statusIdOf(entry.url));
        return result.entry || null;
      }));
      if (signal.aborted || !state.exactPosts) return;
      // The person can have removed some of them in the meantime.
      const here = new Set(storedPosts([source]).map(({ entry }) => entry.externalId));
      const ready = found.filter((entry) => entry && here.has(entry.externalId));
      if (ready.length) await store.upsertItems(source, ready);
      if (gone.size) {
        await store.removeSource(source, { keepSaved: true, keepOwn: true, fromBackups: false, only: (item) => gone.has(item.guid) });
        await saveState();
      }
      if (exact.isPaused()) return;
    }
  }

  /** Earlier versions stored what Grok said about a topic, also that it had found nothing. What the person kept stays. */
  async function removeWithoutPost() {
    const isNoPost = ({ url }) => !statusIdOf(url);
    for (const source of allSources()) {
      if (store.linksOfSource(source).every(statusIdOf)) continue;
      await store.removeSource(source, { keepSaved: true, keepOwn: true, fromBackups: false, only: isNoPost });
    }
  }
  await removeWithoutPost().catch((err) => onWarning(`Items from X that are no posts could not be removed: ${errorMessage(err)}`));

  function kickStoredCheck() {
    if (isStopped || storedCheck || !state.exactPosts || !state.enabled || !isSocialOn() || exact.isPaused()) return;
    const abort = new AbortController();
    storedCheck = { abort, done: checkStored(abort.signal)
      .catch((err) => onWarning(`Exact posts from X could not be stored: ${errorMessage(err)}`))
      .finally(() => { storedCheck = null; }) };
  }

  async function setExactPosts(on) {
    if (typeof on !== 'boolean') throw invalid('Choose whether to load exact posts from X.');
    state.exactPosts = on;
    await saveState();
    if (on) {
      tried.clear();
      kickStoredCheck();
    } else {
      storedCheck?.abort.abort();
      await storedCheck?.done;
    }
    store.touch();
    return buildPublicStatus(await hasKey());
  }

  /** Whether the page shows each post that the person opens in X's own frame. This server sends nothing for it. */
  async function setOwnView(on) {
    if (typeof on !== 'boolean') throw invalid('Choose whether to show posts in X’s own view.');
    state.ownView = on;
    await saveState();
    store.touch();
    return buildPublicStatus(await hasKey());
  }

  /** The post behind a link that the person opened, for the reading pane. */
  async function openPost({ url: raw, consent }, signal) {
    const url = parseXPostUrl(raw);
    if (!url) throw invalid('That is not the link of a post on X.');
    const id = statusIdOf(url);
    const at = timeOfId(id);
    const stored = exactStored().get(id);
    if (stored) {
      const { xHandle, xKind, xContext, xExact } = stored.extra;
      return { state: 'shown', url, at, post: { text: stored.body, author: stored.author, handle: xHandle, ...xExact }, xKind, ...(xContext && { xContext }) };
    }
    if (!state.exactPosts && consent !== X_POST_CONSENT) return { state: 'off', url, at };
    const answer = await exact.get(url, signal);
    if (answer.state !== 'shown') return { state: answer.state === 'gone' ? 'gone' : 'unavailable', url, at };
    const { date: _date, ...post } = answer.post;
    return { state: 'shown', url, at, post, ...repliedTo(answer.post) };
  }

  const hasValidConsent = () => state.consent?.statement === CONSENT_STATEMENT && Number.isFinite(state.consent?.acceptedAt);
  /** Why a key can't be kept on this computer, and '' when it can. */
  let keyProblem = '';
  const hasKey = async () => {
    keyProblem = (await credentials.availability?.().catch(() => null))?.reason || '';
    try {
      return await credentials.has(X_KEY_NAME);
    } catch {
      return false;
    }
  };

  const isSocialOn = () => store.choices.isOn('social');
  const canSearch = () => !isStopped && state.enabled && hasValidConsent() && isSocialOn();

  function currentEstimate({ peopleCount = state.people.length, topicCount = state.topics.filter((t) => t.enabled).length, limitUsd = state.budget.limitUsd } = {}) {
    return planMonthlyPacing({
      peopleCount,
      topicCount,
      limitUsd,
      recentCosts: state.budget.recentCosts,
    });
  }

  const cycleIntervalMs = () => currentEstimate().intervalMs || TWICE_DAILY_MS;
  const isDue = (last, name) => {
    const interval = cycleIntervalMs();
    const { at = 0, failed = 0 } = state.tries[name] || {};
    return now() - last >= interval && now() - at >= Math.min(interval, failed ? RETRY_MS * 2 ** (failed - 1) : 0);
  };
  const hasDueWork = () => (state.people.length > 0 && isDue(state.lastPeopleRunAt, 'people'))
    || state.topics.some((t) => t.enabled && isDue(state.lastTopicRuns[t.id] || 0, t.id));
  /** Saved together with the reserved money, before anything is sent. */
  const noteTry = (name) => { state.tries[name] = { at: now(), failed: (state.tries[name]?.failed || 0) + 1 }; };

  function nextRetryAt() {
    if (!state.lastError || ['auth', 'budget'].includes(state.lastErrorKind || '')) return null;
    const activeNames = [
      ...(state.people.length > 0 ? ['people'] : []),
      ...state.topics.filter((t) => t.enabled).map((t) => t.id),
    ];
    let earliest = Infinity;
    for (const name of activeNames) {
      const entry = state.tries[name];
      if (!entry || !entry.failed) continue;
      const retryAt = entry.at + Math.min(TWICE_DAILY_MS, RETRY_MS * 2 ** (entry.failed - 1));
      if (retryAt < earliest) earliest = retryAt;
    }
    return Number.isFinite(earliest) ? earliest : null;
  }

  /** Starts a non-forced look-up round immediately when enabled and due, coalescing concurrent triggers into one round. */
  function kickDueRun() {
    if (isStopped || !state.enabled || !hasValidConsent() || !isSocialOn() || !hasDueWork()) return;
    if (round) {
      recheckAfterRound = true;
      return;
    }
    void runCycle({ force: false }).catch((err) => onWarning(`X through Grok could not refresh: ${errorMessage(err)}`));
  }

  /** Only real posts, each with its link. What was asked for something that the person took away in the meantime is not kept. */
  async function keep(source, found, isStillWanted) {
    const entries = found.filter(({ url }) => statusIdOf(url));
    if (!entries.length || !state.enabled || !isStillWanted()) return 0;
    await store.upsertItems(source, entries);
    return entries.length;
  }

  /** Which accounts and topics had nothing in their last look-up, and since when. Said in Settings, never in the Feed. */
  function noteFound(name, hasPosts, sinceMs) {
    if (hasPosts) delete state.nothingSince[name];
    else state.nothingSince[name] = sinceMs;
  }
  const nothingNew = () => [
    ...state.people.map((handle) => ({ name: `@${handle}`, since: state.nothingSince[`@${handle.toLowerCase()}`] })),
    ...state.topics.filter((t) => t.enabled).map((t) => ({ name: t.label || t.query, since: state.nothingSince[t.id] })),
  ].filter(({ since }) => since);

  async function stopRound() {
    round?.abort.abort();
    storedCheck?.abort.abort();
    for (const { abort } of authorRounds.values()) abort.abort();
    await round?.done;
    await storedCheck?.done;
    await Promise.allSettled([...authorRounds.values()].map(({ done }) => done));
  }

  /**
   * Asks Grok once for posts of these people, within the monthly limit. The answer is only real posts of theirs.
   * @param {string[]} batch @param {AbortSignal} signal @param {{ sinceMs: number, perPerson?: number }} options
   */
  async function askForPeople(batch, signal, { sinceMs, perPerson }) {
    const key = await credentials.get(X_KEY_NAME).catch(() => null);
    if (!key) throw new CounterphaseError('There is no xAI key saved. Enter it in Settings.', 'conflict');

    const slot = await budget.reserve('people');
    const body = buildPeopleRequest({
      handles: batch,
      sinceMs,
      nowMs: now(),
      leaveOutReplies: state.leaveOutReplies,
      model: state.model,
    });

    let raw;
    try {
      raw = await sendRequest({ key, body, signal, kind: 'people', batch });
    } catch (err) {
      const free = err instanceof XaiTransportError ? err.free : false;
      await slot.settle({ free });
      throw err;
    }

    let parsed;
    try {
      parsed = parsePeopleAnswer(raw, { batch, nowMs: now(), leaveOutReplies: state.leaveOutReplies, ...(perPerson ? { perPerson } : {}) });
    } catch (err) {
      const usage = extractUsage(raw);
      await slot.settle({ actualCostUsd: usage?.costUsd ?? null });
      throw err;
    }

    await slot.settle({ actualCostUsd: parsed.usage.costUsd });
    state.droppedNotAPost += parsed.notAPost;
    return { parsed, slot, entries: await exactEntries(peopleResultToEntries(parsed), signal) };
  }

  /** Runs one batch of favourite people against `sendRequest`. */
  async function runPeopleBatch(batch, signal) {
    const at = now();
    const sinceMs = state.lastPeopleRunAt ? Math.max(at - 48 * 3_600_000, state.lastPeopleRunAt - 3_600_000) : at - 24 * 3_600_000;
    const { parsed, slot, entries } = await askForPeople(batch, signal, { sinceMs });
    const added = await keep(FAVOURITES_SOURCE_ID, entries, () => batch.every((handle) => state.people.includes(handle)));
    for (const handle of batch) noteFound(`@${handle.toLowerCase()}`, !parsed.quiet.includes(handle), sinceMs);
    return { added, dropped: parsed.dropped, costUsd: parsed.usage.costUsd ?? slot.estimateUsd };
  }

  /**
   * The recent posts of the one who wrote a post, when the person presses for them. One request each time, never on its
   * own. The time is kept before anything is sent, so a second page or a restart asks for nothing within the wait.
   */
  async function findAuthor({ id }) {
    const item = typeof id === 'string' ? ctx.doors.agents.getItem(id) : null;
    const handle = item?.kind === 'social' && item.extra?.network === 'X' ? normaliseHandle(item.extra.xHandle) : null;
    if (!handle) throw new CounterphaseError('This is not there any more.', 'not_found');
    if (isStopped || !state.enabled || !hasValidConsent() || !isSocialOn()) throw new CounterphaseError('Switch on X first, in Settings.', 'conflict');
    const name = handle.toLowerCase();
    let going = authorRounds.get(name);
    if (!going) {
      const last = state.authorRuns[name];
      if (last && now() - last < AUTHOR_WAIT_MS) {
        const minutes = Math.ceil((AUTHOR_WAIT_MS - (now() - last)) / 60_000);
        return { state: 'soon', added: 0, message: `X was searched for @${handle} a moment ago. You can do it again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.` };
      }
      const abort = new AbortController();
      going = { abort, done: lookUpAuthor(handle, name, abort.signal).finally(() => authorRounds.delete(name)) };
      authorRounds.set(name, going);
    }
    return going.done;
  }

  async function lookUpAuthor(handle, name, signal) {
    const at = now();
    for (const [one, before] of Object.entries(state.authorRuns)) if (at - before >= AUTHOR_WAIT_MS) delete state.authorRuns[one];
    // Saved together with the reserved money, before anything is sent.
    state.authorRuns[name] = at;
    try {
      const { entries } = await askForPeople([handle], signal, { sinceMs: at - AUTHOR_LOOKBACK_MS, perPerson: MAX_AUTHOR_POSTS });
      const own = entries.filter(({ extra }) => !extra.repostedBy && extra.xHandle?.toLowerCase() === name);
      const added = signal.aborted ? 0 : await keep(FAVOURITES_SOURCE_ID, own, () => !isStopped);
      return { state: 'done', added, ...(added ? {} : { message: `X returned no recent posts by @${handle}, so nothing was added.` }) };
    } catch (err) {
      // Nothing was spent, so nothing has to wait.
      if (err instanceof BudgetError || err instanceof CounterphaseError || (err instanceof XaiTransportError && err.free)) delete state.authorRuns[name];
      return err instanceof BudgetError
        ? { state: 'budget', added: 0, message: 'Not enough is left of this month’s allowance for X, so nothing was sent.' }
        : { state: 'failed', added: 0, message: errorMessage(err) };
    } finally {
      await saveState();
      store.touch();
    }
  }

  /**
   * One search of X for words that the person typed into Find, when they press for it. What it finds is only answered,
   * never kept. The same words asked twice at once are one search.
   */
  async function searchX({ query: raw }) {
    const query = cleanText(raw, { max: MAX_QUERY_LENGTH });
    if (!query) throw invalid('Write something to search for.');
    if (!canSearch()) throw new CounterphaseError('Switch on X first, in Settings.', 'conflict');
    // A space is in no handle, so this name is no account's.
    const name = `search ${query}`;
    let going = authorRounds.get(name);
    if (!going) {
      const abort = new AbortController();
      going = { abort, done: lookUpWords(query, abort.signal).finally(() => authorRounds.delete(name)) };
      authorRounds.set(name, going);
    }
    return going.done;
  }

  async function lookUpWords(query, signal) {
    try {
      const { entries } = await askForTopic({ id: makeTopicId(query), query }, signal);
      const results = entries.map(({ url, author, excerpt, publishedAt, extra }) => (
        { url, handle: extra.xHandle, author, text: excerpt, at: publishedAt, isExact: Boolean(extra.xExact) }
      ));
      return { state: 'done', results: signal.aborted ? [] : results };
    } catch (err) {
      return err instanceof BudgetError
        ? { state: 'budget', message: 'Not enough is left of this month’s allowance for X, so nothing was sent.' }
        : { state: 'failed', message: errorMessage(err) };
    } finally {
      await saveState();
      store.touch();
    }
  }

  /**
   * Asks Grok once for posts about some words, within the monthly limit. The answer is only real posts.
   * @param {{ id: string, label?: string, query: string }} topic @param {AbortSignal} signal
   */
  async function askForTopic(topic, signal) {
    const key = await credentials.get(X_KEY_NAME).catch(() => null);
    if (!key) throw new CounterphaseError('There is no xAI key saved. Enter it in Settings.', 'conflict');

    const slot = await budget.reserve('topic');
    const at = now();
    const body = buildTopicRequest({ query: topic.query, nowMs: at, model: state.model });

    let raw;
    try {
      raw = await sendRequest({ key, body, signal, kind: 'topic', topic });
    } catch (err) {
      const free = err instanceof XaiTransportError ? err.free : false;
      await slot.settle({ free });
      throw err;
    }

    let parsed;
    try {
      parsed = parseTopicAnswer(raw, { nowMs: now() });
    } catch (err) {
      const usage = extractUsage(raw);
      await slot.settle({ actualCostUsd: usage?.costUsd ?? null });
      throw err;
    }

    await slot.settle({ actualCostUsd: parsed.usage.costUsd });
    state.droppedNotAPost += parsed.notAPost;
    return { parsed, slot, at, entries: await exactEntries(topicResultToEntries(topic, parsed), signal) };
  }

  /** Runs one topic against `sendRequest`. */
  async function runTopic(topic, signal) {
    const { parsed, slot, at, entries } = await askForTopic(topic, signal);
    const isStillWanted = () => state.topics.some(({ id }) => id === topic.id);
    const added = await keep(topicSourceId(topic.id), entries, isStillWanted);
    if (isStillWanted()) {
      state.lastTopicRuns[topic.id] = now();
      noteFound(topic.id, entries.length > 0, at - LOOKBACK_HOURS * 3_600_000);
    }
    delete state.tries[topic.id];
    await saveState();
    return { added, dropped: parsed.dropped, costUsd: parsed.usage.costUsd ?? slot.estimateUsd };
  }

  /** Runs all due favourite people batches and topics (or all of them when `force` is true). */
  function runCycle(options) {
    if (isStopped) return Promise.resolve({ ran: 0, added: 0, skipped: 'disabled' });
    if (!round) {
      const abort = new AbortController();
      round = {
        abort,
        done: lookUp(options, abort.signal).finally(() => {
          round = null;
          const shouldForce = forceAfterRound;
          const shouldRecheck = recheckAfterRound;
          forceAfterRound = false;
          recheckAfterRound = false;
          store.touch();
          if (shouldForce && !isStopped && state.enabled && hasValidConsent() && isSocialOn()) {
            void runCycle({ force: true }).catch((err) => onWarning(`X through Grok could not refresh: ${errorMessage(err)}`));
          } else if (shouldRecheck) {
            kickDueRun();
          }
        }),
      };
      store.touch();
      return round.done;
    }
    if (options?.requeueForce) {
      forceAfterRound = true;
      recheckAfterRound = true;
    }
    return round.done;
  }

  async function lookUp({ force = false } = {}, signal) {
    if (!state.enabled || !hasValidConsent() || !isSocialOn()) {
      return { ran: 0, added: 0, skipped: 'disabled' };
    }
    if (!(await hasKey())) {
      return { ran: 0, added: 0, skipped: 'no_key' };
    }
    // After an auth-kind refusal, keep the error visible and do not burn silent background ticks until the person acts.
    if (!force && state.lastErrorKind === 'auth') {
      return { ran: 0, added: 0, skipped: 'auth' };
    }
    if (force) {
      state.tries = {};
    }

    let attempted = 0;
    let ran = 0;
    let added = 0;
    let lastError = null;
    let lastErrorKind = null;
    let lastErrorStatus = null;

    const batches = batchHandles(state.people);
    const peopleDue = batches.length > 0 && (force || isDue(state.lastPeopleRunAt, 'people'));
    if (peopleDue) {
      let anySucceeded = false;
      noteTry('people');
      for (const batch of batches) {
        if (signal.aborted) break;
        attempted += 1;
        try {
          const res = await runPeopleBatch(batch, signal);
          ran += 1;
          added += res.added;
          anySucceeded = true;
        } catch (err) {
          lastError = errorMessage(err);
          lastErrorKind = errorKind(err);
          lastErrorStatus = errorStatus(err);
          if (isFinal(err)) break;
        }
      }
      if (anySucceeded) {
        state.lastPeopleRunAt = now();
        delete state.tries.people;
        await saveState();
      }
    }

    if (!lastError || !['auth', 'budget', 'rate_limit'].includes(lastErrorKind || '')) {
      for (const topic of state.topics.filter((t) => t.enabled)) {
        if (signal.aborted) break;
        if (!force && !isDue(state.lastTopicRuns[topic.id] || 0, topic.id)) continue;
        noteTry(topic.id);
        attempted += 1;
        try {
          const res = await runTopic(topic, signal);
          ran += 1;
          added += res.added;
        } catch (err) {
          lastError = errorMessage(err);
          lastErrorKind = errorKind(err);
          lastErrorStatus = errorStatus(err);
          if (isFinal(err)) break;
        }
      }
    }

    // Idle ticks where nothing was due must never clear a stored error or hide why X stopped.
    if (attempted === 0) {
      return { ran: 0, added: 0, skipped: 'not_due', ...(state.lastError ? { error: state.lastError } : {}) };
    }

    state.lastError = lastError;
    state.lastErrorKind = lastErrorKind;
    state.lastErrorStatus = lastErrorStatus;
    await saveState();
    store.touch();
    return { ran, added, ...(lastError ? { error: lastError } : {}) };
  }

  // ---- Periodic twice-a-day check -----------------------------------------------------------------
  const timer = setInterval(() => {
    if (!round) runCycle().catch((err) => onWarning(`X through Grok could not refresh: ${errorMessage(err)}`)).finally(kickStoredCheck);
  }, tickMs);
  timer.unref();
  const onChoicesChanged = () => {
    if (state.enabled && isSocialOn()) kickDueRun();
  };
  store.events.on(EVENTS.choicesChanged, onChoicesChanged);

  // ---- Settings & lifecycle mutations -------------------------------------------------------------

  async function saveKey(rawKey) {
    if (typeof rawKey !== 'string' || !rawKey.trim()) throw invalid('Enter your xAI API key.');
    await hasKey();
    if (keyProblem) throw new CounterphaseError(`${keyProblem} So the key was not saved.`, 'unavailable');
    await credentials.set(X_KEY_NAME, rawKey.trim());
    if (state.enabled) {
      const hadErrorOrNeverRan = Boolean(state.lastError || state.lastErrorKind || Object.keys(state.tries).length);
      state.lastError = null;
      state.lastErrorKind = null;
      state.lastErrorStatus = null;
      state.tries = {};
      await saveState();
      if (hasDueWork()) kickDueRun();
      else if (hadErrorOrNeverRan && !isStopped && hasValidConsent() && isSocialOn()) {
        void runCycle({ force: true, requeueForce: true }).catch((err) => onWarning(`X through Grok could not refresh: ${errorMessage(err)}`));
      }
    }
    store.touch();
  }

  async function setModel(rawModel) {
    const model = normaliseModel(rawModel);
    if (!model) throw invalid('Enter a valid Grok model name (for example grok-4.3 or grok-4.7).');
    const changed = state.model !== model;
    state.model = model;
    if (state.enabled && (changed || state.lastError)) {
      state.lastError = null;
      state.lastErrorKind = null;
      state.lastErrorStatus = null;
      state.tries = {};
    }
    await saveState();
    if (state.enabled && (changed || hasDueWork())) {
      if (changed && !isStopped && hasValidConsent() && isSocialOn()) {
        void runCycle({ force: true, requeueForce: true }).catch((err) => onWarning(`X through Grok could not refresh: ${errorMessage(err)}`));
      } else if (hasDueWork()) {
        kickDueRun();
      }
    }
    store.touch();
    return buildPublicStatus(await hasKey());
  }

  async function enable({ key, agreedStatement, monthlyLimitUsd } = {}) {
    const keyInput = typeof key === 'string' && key.trim() ? key.trim() : null;
    const keyAvailable = keyInput ? true : await hasKey();
    if (!keyAvailable) {
      throw new CounterphaseError('Enter your xAI API key before switching on X through Grok.', 'conflict');
    }

    if (agreedStatement !== undefined && agreedStatement !== CONSENT_STATEMENT) {
      throw invalid('You need to agree to the cost and xAI notice before switching on X through Grok.');
    }
    const consentReady = agreedStatement === CONSENT_STATEMENT || hasValidConsent();
    if (!consentReady) {
      throw new CounterphaseError('Agree to the cost and xAI notice before switching on X through Grok.', 'conflict');
    }

    if (monthlyLimitUsd !== undefined) {
      try {
        await budget.setLimit(Number(monthlyLimitUsd));
      } catch (err) {
        if (err instanceof BudgetError) throw invalid(err.message);
        throw err;
      }
    }
    if (state.budget.limitUsd <= 0) {
      throw new CounterphaseError('Set a monthly limit before switching on X through Grok.', 'conflict');
    }

    if (keyInput) await saveKey(keyInput);
    if (agreedStatement === CONSENT_STATEMENT) {
      state.consent = { statement: CONSENT_STATEMENT, acceptedAt: now() };
    }
    state.enabled = true;
    if (['auth', 'budget'].includes(state.lastErrorKind || '')) state.tries = {};
    state.lastError = null;
    state.lastErrorKind = null;
    state.lastErrorStatus = null;
    await saveState();
    kickDueRun();
    store.touch();
    return buildPublicStatus(true);
  }

  async function disable() {
    state.enabled = false;
    await saveState();
    await stopRound();
    store.touch();
    return buildPublicStatus(await hasKey());
  }

  /** One switch: removes all X posts from the Feed, all favourite people, all topics, consent, and the xAI key. */
  async function removeAll(choice) {
    const removal = { keepSaved: false, ...readRemoval(choice) };
    state.enabled = false;
    await stopRound();
    const topicIds = state.topics.map((t) => t.id);
    // The key first: if that fails, everything stays and the page says so.
    await credentials.remove(X_KEY_NAME);
    await store.removeSource(FAVOURITES_SOURCE_ID, removal);
    for (const id of topicIds) {
      await store.removeSource(topicSourceId(id), removal);
    }

    state.consent = null;
    state.people = [];
    state.topics = [];
    state.lastPeopleRunAt = 0;
    state.lastTopicRuns = {};
    state.tries = {};
    state.authorRuns = {};
    state.nothingSince = {};
    state.gone = [];
    exact.forget();
    state.lastError = null;
    state.lastErrorKind = null;
    state.lastErrorStatus = null;
    await saveState();
    store.touch();
    return buildPublicStatus(false);
  }

  async function setPeople(rawHandles) {
    if (!Array.isArray(rawHandles)) throw invalid('Send a list of X handles.');
    const prev = new Set(state.people.map((handle) => handle.toLowerCase()));
    const next = [];
    const seen = new Set();
    for (const raw of rawHandles) {
      const handle = normaliseHandle(raw);
      if (!handle) throw invalid(`"${String(raw).slice(0, 40)}" is not a valid X handle.`);
      const key = handle.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        next.push(handle);
      }
      if (next.length >= 100) break;
    }
    const nextSet = new Set(next.map((handle) => handle.toLowerCase()));
    const added = next.filter((handle) => !prev.has(handle.toLowerCase()));
    const removed = state.people.filter((handle) => !nextSet.has(handle.toLowerCase()));
    state.people = next;
    for (const handle of removed) delete state.nothingSince[`@${handle.toLowerCase()}`];
    if (!next.length) {
      await store.removeSource(FAVOURITES_SOURCE_ID, { keepSaved: false, keepOwn: true, fromBackups: false });
      state.lastPeopleRunAt = 0;
    } else if (removed.length) {
      // The posts of the others stay. A post that is left without its handle has it in the name of its author.
      const gone = new Set(removed.map((handle) => handle.toLowerCase()));
      const handleOf = ({ extra, author }) => String(extra?.xHandle || /@(\w{1,15})\)?$/.exec(author || '')?.[1] || '').toLowerCase();
      await store.removeSource(FAVOURITES_SOURCE_ID, { keepSaved: false, keepOwn: true, fromBackups: false, only: (item) => gone.has(handleOf(item)) });
    }
    await saveState();
    if (added.length) kickDueRun();
    store.touch();
    if (added.length || removed.length) {
      store.events.emit('x-people-changed', { added, removed });
    }
    return buildPublicStatus(await hasKey());
  }

  async function addTopic({ query, label = '', publicTopic } = {}) {
    const cleanQuery = cleanText(query, { max: MAX_QUERY_LENGTH });
    if (!cleanQuery) throw invalid('Write a topic to look up.');
    if (state.topics.length >= MAX_TOPICS) throw invalid(`You can keep at most ${MAX_TOPICS} topics.`);
    const id = makeTopicId(cleanQuery);
    if (state.topics.some((t) => t.id === id)) throw invalid('That topic is already in your list.');
    const cleanLabel = cleanText(label, { max: MAX_LABEL_LENGTH });
    state.topics.push({ id, query: cleanQuery, label: cleanLabel, enabled: true, ...(publicTopic === true && { publicTopic: true }) });
    await saveState();
    kickDueRun();
    store.touch();
    return buildPublicStatus(await hasKey());
  }

  async function setTopicLinks({ id, publicTopic }) {
    const topic = state.topics.find((t) => t.id === id);
    if (!topic) throw invalid('That topic was not found.');
    if (typeof publicTopic !== 'boolean') throw invalid('Choose whether to show related story links.');
    if (publicTopic) topic.publicTopic = true;
    else delete topic.publicTopic;
    await saveState();
    store.touch();
    return buildPublicStatus(cachedHasKey);
  }

  async function removeTopic(id) {
    if (typeof id !== 'string' || !state.topics.some((t) => t.id === id)) throw invalid('That topic was not found.');
    state.topics = state.topics.filter((t) => t.id !== id);
    delete state.lastTopicRuns[id];
    delete state.tries[id];
    delete state.nothingSince[id];
    await store.removeSource(topicSourceId(id), { keepSaved: false, keepOwn: true, fromBackups: false });
    await saveState();
    store.touch();
    return buildPublicStatus(await hasKey());
  }

  async function setLimit(limitUsd) {
    try {
      await budget.setLimit(Number(limitUsd));
    } catch (err) {
      if (err instanceof BudgetError) throw invalid(err.message);
      throw err;
    }
    if (state.enabled && !budget.status().isStopped) {
      if (state.lastErrorKind === 'budget') {
        state.lastError = null;
        state.lastErrorKind = null;
        state.lastErrorStatus = null;
        state.tries = {};
        await saveState();
      }
      kickDueRun();
    }
    store.touch();
    return buildPublicStatus(await hasKey());
  }

  function buildPublicStatus(keyPresent) {
    const budgetStatus = budget.status();
    const estimate = currentEstimate();
    const hasCompletedRun = state.lastPeopleRunAt > 0 || Object.values(state.lastTopicRuns).some((at) => at > 0);
    return {
      enabled: state.enabled,
      running: Boolean(round),
      hasKey: Boolean(keyPresent),
      ...(keyProblem ? { keyProblem } : {}),
      hasConsent: hasValidConsent(),
      consentStatement: CONSENT_STATEMENT,
      grokNotice: GROK_WORDING_NOTICE,
      cadence: 'twice_daily',
      model: state.model,
      defaultModel: DEFAULT_MODEL,
      modelOptions: [...MODEL_OPTIONS],
      people: [...state.people],
      topics: state.topics.map((t) => ({ ...t })),
      leaveOutReplies: state.leaveOutReplies,
      exactPosts: state.exactPosts,
      ownView: state.ownView,
      droppedNotAPost: state.droppedNotAPost,
      budget: budgetStatus,
      canSearch: canSearch(),
      searchesLeft: budget.runsLeft('topic'),
      estimate,
      lastPeopleRunAt: state.lastPeopleRunAt,
      lastTopicRuns: { ...state.lastTopicRuns },
      hasCompletedRun,
      nothingNew: nothingNew(),
      lastError: state.lastError,
      lastErrorKind: state.lastErrorKind,
      lastErrorStatus: state.lastErrorStatus,
      nextRetryAt: nextRetryAt(),
    };
  }

  let cachedHasKey = await hasKey();
  const refreshCachedKey = async () => {
    cachedHasKey = await hasKey();
    return cachedHasKey;
  };

  const post = (name, work) => ({
    method: /** @type {const} */ ('POST'),
    path: `/api/x/${name}`,
    door: /** @type {const} */ ('person'),
    handle: async ({ body }) => ({ body: await work(body || {}) }),
  });

  return {
    routes: [
      originalPostRoute(ctx),
      { method: /** @type {const} */ ('POST'), path: '/api/x/post', door: /** @type {const} */ ('person'), onlyPage: true,
        handle: async ({ body, signal }) => ({ body: await openPost(body || {}, signal) }) },
      { ...post('author', findAuthor), onlyPage: true },
      { ...post('search', searchX), onlyPage: true },
      post('exact', async (body) => setExactPosts(body.on)),
      post('own-view', async (body) => setOwnView(body.on)),
      {
        method: 'GET',
        path: '/api/x/status',
        door: 'person',
        handle: async ({ query }) => {
          const keyPresent = await refreshCachedKey();
          const status = buildPublicStatus(keyPresent);
          const previewPeople = query.has('people') ? Number(query.get('people')) : undefined;
          const previewTopics = query.has('topics') ? Number(query.get('topics')) : undefined;
          const previewLimit = query.has('limit') ? Number(query.get('limit')) : undefined;
          if (Number.isFinite(previewPeople) || Number.isFinite(previewTopics) || Number.isFinite(previewLimit)) {
            status.estimate = currentEstimate({
              peopleCount: Number.isFinite(previewPeople) ? previewPeople : state.people.length,
              topicCount: Number.isFinite(previewTopics) ? previewTopics : state.topics.filter((t) => t.enabled).length,
              limitUsd: Number.isFinite(previewLimit) && previewLimit > 0 ? previewLimit : state.budget.limitUsd,
            });
          }
          return { body: status };
        },
      },
      {
        method: 'GET',
        path: '/api/x/estimate',
        door: 'person',
        handle: async ({ query }) => {
          const previewPeople = query.has('people') ? Number(query.get('people')) : state.people.length;
          const previewTopics = query.has('topics') ? Number(query.get('topics')) : state.topics.filter((t) => t.enabled).length;
          const previewLimit = query.has('limit') ? Number(query.get('limit')) : state.budget.limitUsd;
          return {
            body: {
              estimate: currentEstimate({
                peopleCount: Number.isFinite(previewPeople) ? previewPeople : state.people.length,
                topicCount: Number.isFinite(previewTopics) ? previewTopics : state.topics.filter((t) => t.enabled).length,
                limitUsd: Number.isFinite(previewLimit) && previewLimit > 0 ? previewLimit : state.budget.limitUsd,
              }),
            },
          };
        },
      },
      post('key', async (body) => {
        await saveKey(body.key);
        return buildPublicStatus(await refreshCachedKey());
      }),
      post('enable', async (body) => {
        const res = await enable(body);
        cachedHasKey = res.hasKey;
        return res;
      }),
      post('disable', async () => disable()),
      { method: /** @type {const} */ ('GET'), path: '/api/x/removal', door: /** @type {const} */ ('person'), handle: async () => {
        const all = [FAVOURITES_SOURCE_ID, ...state.topics.map(({ id }) => topicSourceId(id))].map((id) => store.countSource(id));
        const sum = (field) => all.reduce((total, one) => total + one[field], 0);
        return { body: { ok: true, items: sum('items'), saved: sum('saved'), noted: sum('noted'), highlighted: sum('highlighted'), own: sum('own') } };
      } },
      post('remove', async (body) => {
        const res = await removeAll(body);
        cachedHasKey = false;
        return res;
      }),
      post('people', async (body) => setPeople(body.handles ?? body.people)),
      post('topic-add', async (body) => addTopic(body)),
      post('topic-links', setTopicLinks),
      post('topic-remove', async (body) => removeTopic(body.id)),
      post('limit', async (body) => setLimit(body.limitUsd)),
      post('model', async (body) => setModel(body.model)),
      post('refresh', async (body) => {
        if (!state.enabled) throw new CounterphaseError('Switch on X first, in Settings.', 'conflict');
        const result = await runCycle({ force: body.force !== false });
        return { ...result, status: buildPublicStatus(await refreshCachedKey()) };
      }),
    ],
    status(door) {
      if (door?.name !== 'person') return undefined;
      return buildPublicStatus(cachedHasKey);
    },
    sources() {
      if (!state.enabled) return [];
      const list = [];
      if (state.people.length) {
        list.push({ id: FAVOURITES_SOURCE_ID, title: 'X via Grok · Favourite people', type: 'social', everyMs: TWICE_DAILY_MS });
      }
      for (const topic of state.topics.filter((t) => t.enabled)) {
        list.push({ id: topicSourceId(topic.id), title: `X via Grok · ${topic.label || topic.query}`, type: 'social', everyMs: TWICE_DAILY_MS });
      }
      return list;
    },
    async stop() {
      isStopped = true;
      recheckAfterRound = false;
      forceAfterRound = false;
      store.events.off(EVENTS.choicesChanged, onChoicesChanged);
      clearInterval(timer);
      await stopRound();
      await budget.flush();
    },
  };
}

function normaliseState(saved, nowMs) {
  const people = (Array.isArray(saved?.people) ? saved.people : [])
    .map(normaliseHandle)
    .filter(Boolean);
  const topics = (Array.isArray(saved?.topics) ? saved.topics : [])
    .filter((t) => t && typeof t.id === 'string' && typeof t.query === 'string' && t.query.trim())
    .slice(0, MAX_TOPICS)
    .map((t) => ({
      id: t.id,
      query: cleanText(t.query, { max: MAX_QUERY_LENGTH }),
      label: cleanText(t.label, { max: MAX_LABEL_LENGTH }),
      enabled: t.enabled !== false,
      ...(t.publicTopic === true && { publicTopic: true }),
    }));
  const consent = saved?.consent && saved.consent.statement === CONSENT_STATEMENT && Number.isFinite(saved.consent.acceptedAt)
    ? { statement: CONSENT_STATEMENT, acceptedAt: saved.consent.acceptedAt }
    : null;
  const lastTopicRuns = {};
  if (saved?.lastTopicRuns && typeof saved.lastTopicRuns === 'object') {
    for (const [id, ts] of Object.entries(saved.lastTopicRuns)) {
      if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) lastTopicRuns[id] = ts;
    }
  }
  const lastPeopleRunAt = typeof saved?.lastPeopleRunAt === 'number' && Number.isFinite(saved.lastPeopleRunAt) ? saved.lastPeopleRunAt : 0;
  const lastError = typeof saved?.lastError === 'string' ? saved.lastError : null;
  const lastErrorKind = typeof saved?.lastErrorKind === 'string' ? saved.lastErrorKind : null;
  const lastErrorStatus = Number.isInteger(saved?.lastErrorStatus) ? saved.lastErrorStatus : null;
  const rawTries = readTries(saved?.tries);
  // Self-heal an orphaned silent-dead state where an earlier build wiped lastError while leaving failed tries behind.
  const hasAnyRun = lastPeopleRunAt > 0 || Object.keys(lastTopicRuns).length > 0;
  const tries = !lastError && !hasAnyRun ? {} : rawTries;
  return {
    enabled: Boolean(saved?.enabled) && Boolean(consent),
    consent,
    model: normaliseModel(saved?.model) || DEFAULT_MODEL,
    people: [...new Set(people)],
    topics,
    leaveOutReplies: Boolean(saved?.leaveOutReplies),
    exactPosts: saved?.exactPosts !== false,
    ownView: saved?.ownView === true,
    /** How many things in Grok's answers were no post. Only the number. */
    droppedNotAPost: Number.isSafeInteger(saved?.droppedNotAPost) && saved.droppedNotAPost > 0 ? saved.droppedNotAPost : 0,
    /** The numbers of posts that X no longer has, so that they are not asked for again. */
    gone: (Array.isArray(saved?.gone) ? saved.gone : []).filter((id) => typeof id === 'string' && /^\d{1,25}$/.test(id)).slice(-MAX_GONE),
    budget: normaliseBudgetState(saved?.budget ?? { limitUsd: DEFAULT_MONTHLY_LIMIT_USD }, nowMs),
    lastPeopleRunAt,
    lastTopicRuns,
    nothingSince: Object.fromEntries(Object.entries(saved?.nothingSince || {}).filter(([, at]) => Number.isFinite(at) && at > 0)),
    tries,
    /** When the person last asked for the posts of one account, by its name. */
    authorRuns: Object.fromEntries(Object.entries(saved?.authorRuns || {}).filter(([, at]) => Number.isFinite(at) && at > 0 && at <= nowMs)),
    lastError,
    lastErrorKind,
    lastErrorStatus,
  };
}

const readTries = (value) => Object.fromEntries(Object.entries(value || {}).filter(([, one]) => Number.isFinite(one?.at) && Number.isInteger(one?.failed)).map(([id, { at, failed }]) => [id, { at, failed }]));

/** The others would fail in the same way. */
const isFinal = (err) => err instanceof BudgetError || (err instanceof XaiTransportError && ['auth', 'rate_limit'].includes(err.kind));

function errorStatus(err) {
  return err instanceof XaiTransportError && Number.isInteger(err.status) ? err.status : null;
}

function errorKind(err) {
  if (err instanceof BudgetError) return 'budget';
  if (err instanceof XaiTransportError) {
    if (err.kind === 'auth') return 'auth';
    if (err.kind === 'rate_limit') return 'rate_limit';
    if (err.kind === 'network' || err.kind === 'timeout') return 'network';
    if (err.kind === 'server') return 'server';
    return 'other';
  }
  if (err instanceof GrokParseError) return 'parse';
  if (err instanceof CounterphaseError) return 'auth';
  return 'other';
}

function errorMessage(err) {
  if (err instanceof BudgetError || err instanceof XaiTransportError || err instanceof GrokParseError || err instanceof CounterphaseError) {
    return err.message;
  }
  return 'Could not read X through Grok right now.';
}

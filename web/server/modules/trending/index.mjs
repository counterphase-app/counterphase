/**
 * Trending (agent-first): runs `EMERGING_PROMPT` as the default background pass through the shared
 * agent-first layer (batch/content-hash cache, daily call budget, timeout, privacy gate).
 * Counting (`countTopics`) is the immediate fallback when there is no agent, a weak/local agent,
 * the agent is slow, or today's budget is spent.
 *
 * The AI gets headlines only of public feed items through the agents' door. Private and "No AI"
 * items are never sent. Refresh bypasses the cooldown while keeping the daily cap; "Find new"
 * asks the AI for up to 3 additional emerging topics outside those already shown.
 *
 * The AI sees the newest 60 titles and names at most 3 topics. On a large feed that is a few hours, so counting over the
 * whole day stands under it (`countTopics`): no request, and never fewer than two sources.
 */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { EVENTS } from '../../contract.mjs';
import { contentHash, createAgentFirst, filterPublicForAgent } from '../ai/agent-first.mjs';
import { AiError } from '../ai/errors.mjs';
import {
  countTopics,
  isRecent,
  isSame,
  MIN_SOURCES,
  MIN_STORIES,
  sourcesOf,
  WIDE_WINDOW_MS,
  WINDOW_MS,
} from './groups.mjs';
import {
  buildEmergingPrompt,
  EMERGING_PROMPT,
  EMERGING_SCHEMA,
  MAX_EMERGING_ITEMS,
  MAX_EMERGING_TOPICS,
  readEmergingTopics,
} from './verdicts.mjs';
import { directionTo } from '../../../src/places/settings/table.js';

const FORMAT = 'counterphase-trending-1';
const MINUTE_MS = 60_000;
/** News does not change by the minute, and an AI costs something. */
export const LEAST_GAP_MS = 60 * MINUTE_MS;
export const MAX_RUNS_PER_DAY = 8;
/** Feeds arrive one after the other, so their items are looked at together. */
const SETTLE_MS = 15_000;
export const MAX_TOPICS = 8;
/** How long a topic "Find new" proposed stays at the front (matches Mac). */
const FOUND_TTL_MS = 12 * 3_600_000;
const FEED_KINDS = ['reading', 'video', 'podcast', 'social'];
const FREE_PROBLEMS = ['limit', 'attention', 'temporary', 'withdrawn'];
const dayOf = (at) => new Date(at).toLocaleDateString('en-CA');
const emergingKey = (ids) => `emerging:${crypto.createHash('sha256').update([...ids].sort().join(',')).digest('hex').slice(0, 12)}`;
const itemTitleHash = (item) => contentHash({ title: item.title || '', sourceLabel: item.sourceLabel || '' });

/** @typedef {{ key: string, name: string, why?: string, new?: string, ids: string[], asked: string[], fallback?: boolean }} Verdict */
/** @typedef {{ key: string, name: string, why: string, new: string, ids: string[], asked: string[], at: number }} FoundTopic */

const isVerdict = (one) => Boolean(one) && typeof one.key === 'string' && typeof one.name === 'string' && [one.ids, one.asked].every((ids) => Array.isArray(ids) && ids.every((id) => typeof id === 'string'));
const isFoundTopic = (one) => isVerdict(one) && Number.isFinite(one.at);

/**
 * @param {{ settleMs?: number, onLooked?: () => void, agentFirst?: ReturnType<typeof createAgentFirst>, timeoutMs?: number }} [options]   For tests
 * @returns {import('../../contract.mjs').ServerModule}
 */
export function createTrendingModule({ settleMs = SETTLE_MS, onLooked = () => {}, agentFirst, timeoutMs } = {}) {
  return { id: 'trending', start: (ctx) => startTrending(ctx, { settleMs, onLooked, agentFirst, timeoutMs }) };
}
export default createTrendingModule();

/**
 * @param {import('../../contract.mjs').ModuleContext & { getAgentFirst?: () => ReturnType<typeof createAgentFirst> | null }} ctx
 * @param {{ settleMs: number, onLooked: () => void, agentFirst?: ReturnType<typeof createAgentFirst>, timeoutMs?: number }} options
 */
async function startTrending({ doors, store, settings, now, listView, askAi, hasAi = () => true, getAgentFirst, onWarning }, { settleMs, onLooked, agentFirst: injectedRunner, timeoutMs }) {
  const door = doors.agents;
  const saved = await settings.read();
  /** @type {Verdict[]} */
  let verdicts = Array.isArray(saved?.verdicts) ? saved.verdicts.filter(isVerdict) : [];
  /** @type {FoundTopic[]} */
  let found = Array.isArray(saved?.found) ? saved.found.filter(isFoundTopic) : [];
  /** @type {Verdict[]} */
  let fallbackTopics = [];
  /** What counting finds in all of the feed, under the topics of the AI, which sees only the newest 60. Not kept: it costs no AI. */
  let counted = { at: 0, topics: /** @type {ReturnType<typeof countTopics>} */ ([]) };
  /** The items of the looks in which the AI had room for another topic: what it saw whole and left out stays out. @type {{ at: number, ids: string[] }[]} */
  let declined = Array.isArray(saved?.declined) ? saved.declined.filter((one) => Number.isFinite(one?.at) && Array.isArray(one.ids)) : [];
  let runs = { day: '', count: 0, at: 0, ...saved?.runs };
  let updatedAt = Number.isFinite(saved?.updatedAt) ? saved.updatedAt : runs.at || 0;
  let timer;
  let running = null;
  let isStopped = false;

  const localRunner = createAgentFirst({
    now,
    door,
    store,
    hasAi,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
  const runner = () => injectedRunner || getAgentFirst?.() || localRunner;

  let saving = Promise.resolve();
  const save = () => (saving = settings.write({ format: FORMAT, verdicts, found, declined, runs, updatedAt }).catch((err) => {
    if (!(err instanceof CounterphaseError)) throw err;
    onWarning('What is trending could not be kept. It is looked up again after a restart.');
  }));

  /** What an AI said about several items goes as soon as one of them may no longer go to an AI. */
  const isOpen = ({ asked }) => asked.every((id) => door.getItem(id));
  function forget() {
    runner().pruneUnavailable(door);
    counted = { ...counted, topics: counted.topics.filter(isOpen) };
    const openVerdicts = verdicts.filter(isOpen);
    const openFound = found.filter(isOpen);
    const openFallback = fallbackTopics.filter(isOpen);
    const changed = openVerdicts.length !== verdicts.length || openFound.length !== found.length || openFallback.length !== fallbackTopics.length;
    if (!changed) return;
    verdicts = openVerdicts;
    found = openFound;
    fallbackTopics = openFallback;
    void save();
  }

  const readItems = (ids, at) => ids.map((id) => door.getItem(id)).filter((item) => item && isRecent(item, at));
  const isTopic = (items) => items.length >= MIN_STORIES && sourcesOf(items) >= MIN_SOURCES;
  const todayCount = (at) => (runs.day === dayOf(at) ? runs.count : 0);

  /** Public feed items eligible for trending (never mail, notes, private, or No AI). */
  function eligibleFeedItems(allItems) {
    const { allowed } = filterPublicForAgent(allItems, { door, store });
    return allowed.filter((item) => FEED_KINDS.includes(item.kind) && !item.hiddenBy && Number.isFinite(item.publishedAt));
  }

  function recentPool(usable, at, excludeIds = new Set()) {
    const base = excludeIds.size ? usable.filter((item) => !excludeIds.has(item.id)) : usable;
    let pool = base.filter((item) => isRecent(item, at, WINDOW_MS));
    if (pool.length < 6) pool = base.filter((item) => isRecent(item, at, WIDE_WINDOW_MS));
    pool.sort((a, b) => b.publishedAt - a.publishedAt || a.id.localeCompare(b.id));
    return pool.slice(0, MAX_EMERGING_ITEMS);
  }

  /**
   * Default background pass: runs `EMERGING_PROMPT` through the shared layer.
   * Falls back to counting when there is no agent, a weak/local agent, timeout, or budget limit.
   */
  async function look({ force = false } = {}) {
    const at = now();
    const today = todayCount(at);
    // A clock that was put back must not stop this for long.
    const isSoon = !force && at >= runs.at && at - runs.at < LEAST_GAP_MS;
    // Counting has a pace of its own: also right after a restart, and on a day without calls left.
    let usable;
    if (force || !counted.at || (!isSoon && Math.abs(at - counted.at) >= LEAST_GAP_MS)) {
      usable = eligibleFeedItems(await listView(door));
      const before = JSON.stringify(counted.topics);
      counted = { at, topics: countTopics(usable, at) };
      if (JSON.stringify(counted.topics) !== before) store.touch();
    }
    if (isSoon) return { ok: true, skipped: 'cooldown', topics: allTopics(at), updatedAt, fallback: runner().fallbackFor('trending') };
    if (today >= MAX_RUNS_PER_DAY) {
      return { ok: true, capped: true, notice: 'You’ve reached today’s refresh limit.', topics: allTopics(at), updatedAt, fallback: runner().fallbackFor('trending') };
    }

    usable ??= eligibleFeedItems(await listView(door));
    const pool = recentPool(usable, at);
    if (pool.length < MIN_STORIES || sourcesOf(pool) < MIN_SOURCES) {
      if (force) {
        updatedAt = at;
        await save();
        store.touch();
      }
      return { ok: true, topics: allTopics(at), updatedAt, fallback: runner().fallbackFor('trending') };
    }

    const count = () => {
      runs = { day: dayOf(at), count: today + 1, at };
      updatedAt = at;
    };

    const activeRunner = runner();
    const outcome = await activeRunner.run({
      area: 'trending',
      job: 'trending',
      scope: 'trending:emerging',
      items: pool,
      hashOf: itemTitleHash,
      door,
      force,
      allowWeakOrLocal: false,
      ask: async ({ allowed, signal }) => {
        try {
          const answer = await askAi('trending', {
            ids: allowed.map(({ id }) => id),
            systemPrompt: EMERGING_PROMPT,
            schema: EMERGING_SCHEMA,
            prompt: buildEmergingPrompt(allowed, []),
            signal,
          });
          const parsed = readEmergingTopics(answer.text, allowed);
          return { parsed, allowed };
        } catch (err) {
          // Paid / unusable failures count toward the per-module refresh cap, matching prior behaviour.
          if (!(err instanceof AiError) || !FREE_PROBLEMS.includes(err.kind)) {
            count();
            await save();
          }
          throw err;
        }
      },
      fallback: () => countTopics(usable, at).map((one) => ({ ...one, fallback: true })),
    });

    if (outcome.source === 'cache') {
      return { ok: true, cached: true, topics: allTopics(at), updatedAt, fallback: activeRunner.fallbackFor('trending') };
    }

    if (outcome.source === 'agent') {
      count();
      const { parsed, allowed } = outcome.value;
      const askedIds = allowed.map(({ id }) => id);
      for (const item of allowed) {
        activeRunner.setCached('trending:emerging', item.id, itemTitleHash(item), true);
      }
      fallbackTopics = [];
      declined = [...(parsed.length < MAX_EMERGING_TOPICS ? [{ at, ids: askedIds }] : []), ...declined.filter((one) => at - one.at < WIDE_WINDOW_MS)].slice(0, 2 * MAX_RUNS_PER_DAY);
      verdicts = parsed.map((one) => ({
        key: emergingKey(one.ids),
        name: one.name,
        ...(one.why ? { why: one.why } : {}),
        ...(one.new ? { new: one.new } : {}),
        ids: readItems(one.ids, at).map(({ id }) => id),
        asked: askedIds,
      }));
      verdicts = verdicts.filter((one) => isOpen(one) && readItems(one.ids, at).length >= MIN_STORIES);
      found = found.filter((one) => isOpen(one) && at - one.at <= FOUND_TTL_MS && readItems(one.ids, at).length >= MIN_STORIES);
      await save();
      store.touch();
      return { ok: true, topics: allTopics(at), updatedAt, fallback: null };
    }

    // Fallback path: counting produced topics immediately (no agent / weak / slow / budget).
    fallbackTopics = Array.isArray(outcome.value) ? outcome.value : [];
    updatedAt = at;
    store.touch();
    return { ok: true, topics: allTopics(at), updatedAt, fallback: outcome.fallback };
  }

  /** "Find new": asks the AI for up to 3 emerging topics from titles only, outside the topics already shown. */
  async function findNew() {
    const at = now();
    if (!hasAi()) {
      return { ok: true, hasAi: false, found: 0, topics: allTopics(at), updatedAt, notice: `Find new needs an AI. Choose one in ${directionTo('ai.use')}.`, fallback: runner().fallbackFor('trending') };
    }
    const today = todayCount(at);
    if (today >= MAX_RUNS_PER_DAY) {
      return { ok: true, capped: true, found: 0, topics: allTopics(at), updatedAt, notice: 'You’ve reached today’s refresh limit.', fallback: runner().fallbackFor('trending') };
    }
    const shownTopics = topics(at);
    const shownIds = new Set(shownTopics.flatMap(({ ids }) => ids));
    const usable = eligibleFeedItems(await listView(door));
    const pool = recentPool(usable, at, shownIds);
    if (pool.length < MIN_STORIES || sourcesOf(pool) < MIN_SOURCES) {
      return { ok: true, found: 0, topics: allTopics(at), updatedAt, notice: 'Nothing else new in the last day.', fallback: runner().fallbackFor('trending') };
    }
    const count = () => {
      runs = { day: dayOf(at), count: today + 1, at };
      updatedAt = at;
    };
    const activeRunner = runner();
    const outcome = await activeRunner.run({
      area: 'trending',
      job: 'trending',
      scope: 'trending:find-new',
      items: pool,
      hashOf: itemTitleHash,
      door,
      force: true,
      allowWeakOrLocal: true,
      ask: async ({ allowed, signal }) => {
        try {
          const answer = await askAi('trending', {
            ids: allowed.map(({ id }) => id),
            systemPrompt: EMERGING_PROMPT,
            schema: EMERGING_SCHEMA,
            prompt: buildEmergingPrompt(allowed, shownTopics.map(({ label }) => label)),
            signal,
          });
          return readEmergingTopics(answer.text, allowed);
        } catch (err) {
          if (!(err instanceof AiError) || !FREE_PROBLEMS.includes(err.kind)) {
            count();
            await save();
          }
          throw err;
        }
      },
      fallback: ({ reason, error }) => {
        if (reason === 'absent') return `Find new needs an AI. Choose one in ${directionTo('ai.use')}.`;
        const dailyLimit = reason === 'budget' && (!error || (error.daily && error.reason === 'limit'));
        if (dailyLimit && activeRunner.isOverBudget()) return '';
        return 'The model could not be reached. Try again in a moment.';
      },
    });

    if (outcome.source === 'fallback') {
      return { ok: true, found: 0, topics: allTopics(at), updatedAt, notice: outcome.value, fallback: outcome.fallback };
    }

    count();
    const shownNames = new Set(shownTopics.map(({ label }) => label.toLowerCase()));
    const fresh = (outcome.value || []).filter(({ name }) => !shownNames.has(name.toLowerCase()));
    if (fresh.length) {
      found = fresh.map((one) => ({ key: emergingKey(one.ids), name: one.name, why: one.why, new: one.new, ids: one.ids, asked: one.ids, at }));
    }
    found = found.filter((one) => isOpen(one) && at - one.at <= FOUND_TTL_MS && readItems(one.ids, at).length >= MIN_STORIES);
    await save();
    store.touch();
    return { ok: true, found: fresh.length, topics: allTopics(at), updatedAt, notice: fresh.length ? '' : 'Nothing new stands out in the last day.', fallback: null };
  }

  function wake() {
    if (isStopped || timer || running) return;
    timer = setTimeout(() => {
      timer = undefined;
      running = look().catch((err) => {
        // Away, off or at its limit: the AI says so itself in Settings, and this tries again later.
        if (!(err instanceof AiError)) onWarning('Trending could not be made. The rest of the Feed keeps working.');
      }).finally(() => {
        running = null;
        onLooked();
      });
    }, settleMs);
    timer.unref();
  }

  async function refreshNow() {
    clearTimeout(timer);
    timer = undefined;
    if (running) await running;
    let result;
    const work = look({ force: true }).then((res) => {
      result = res;
    }).catch((err) => {
      if (err instanceof AiError) {
        result = { ok: true, topics: allTopics(now()), updatedAt, notice: err.kind === 'attention' ? err.message : 'The model could not be reached. Try again in a moment.', fallback: runner().fallbackFor('trending') };
        return;
      }
      throw err;
    });
    running = work.finally(() => {
      running = null;
      onLooked();
    });
    await running;
    return result;
  }

  async function findNewNow() {
    clearTimeout(timer);
    timer = undefined;
    if (running) await running;
    let result;
    const work = findNew().then((res) => {
      result = res;
    });
    running = work.finally(() => {
      running = null;
    });
    await running;
    return result;
  }

  const forgetOn = [EVENTS.madePrivate, EVENTS.sourceRemoved, EVENTS.choicesChanged];
  forgetOn.forEach((name) => store.events.on(name, forget));
  forget();

  /** Those of `topics`, and under them what counting finds. A `reserve` topic is for a page that has fewer than three. */
  function allTopics(at) {
    const shown = topics(at);
    for (const { key, name, ids, asked, reserve } of counted.topics) {
      if (shown.length >= MAX_TOPICS) break;
      const items = readItems(ids, at);
      const here = items.map(({ id }) => id);
      if (!isOpen({ asked }) || !isTopic(items) || shown.some((other) => other.key === key || isSame(other.ids, here))) continue;
      if (declined.some((look) => here.every((id) => look.ids.includes(id)))) continue;
      shown.push({ key, label: name, ids: here, fallback: true, ...(reserve ? { reserve: true } : {}) });
    }
    return shown;
  }

  /** Emerging topics lead, then agent verdicts, then counted topics when no agent topics exist. */
  function topics(at) {
    const shown = [];
    for (const one of found) {
      if (shown.length >= MAX_TOPICS) break;
      if (at - one.at > FOUND_TTL_MS || !isOpen(one)) continue;
      const items = readItems(one.ids, at);
      if (!isTopic(items)) continue;
      const ids = items.map(({ id }) => id);
      if (!shown.some((other) => isSame(other.ids, ids))) {
        shown.push({ key: one.key, label: one.name, ids, ...(one.why ? { why: one.why } : {}), ...(one.new ? { new: one.new } : {}), found: true });
      }
    }
    const primary = verdicts.length ? verdicts : fallbackTopics;
    const all = primary
      .filter((one) => one.name && isOpen(one))
      .map(({ key, name, why, new: freshNote, ids, fallback }) => ({ key, label: name, why: why || '', new: freshNote || '', fallback: Boolean(fallback), items: readItems(ids, at) }))
      .filter(({ items }) => isTopic(items));
    all.sort((a, b) => sourcesOf(b.items) - sourcesOf(a.items) || b.items.length - a.items.length || a.key.localeCompare(b.key));
    for (const { key, label, why, new: freshNote, fallback, items } of all) {
      if (shown.length >= MAX_TOPICS) break;
      const ids = items.map(({ id }) => id);
      if (!shown.some((other) => isSame(other.ids, ids))) {
        shown.push({ key, label, ids, ...(why ? { why } : {}), ...(freshNote ? { new: freshNote } : {}), ...(fallback ? { fallback: true } : {}) });
      }
    }
    return shown;
  }

  /** For a connected agent: the topics there are, or else those that counting finds. Asks no AI and starts no look. */
  async function listForAgent() {
    const at = now();
    const known = topics(at);
    const shown = known.length ? known : countTopics(eligibleFeedItems(await listView(door)), at)
      .filter((one) => isTopic(readItems(one.ids, at))).map(({ name, ids }) => ({ label: name, ids }));
    return shown.map(({ label, why, new: fresh, ids }) => ({ name: label, ...(why ? { why } : {}), ...(fresh ? { new: fresh } : {}), ids }));
  }

  const routes = [
    { method: 'GET', path: '/api/trending/list', door: 'agents', handle: async () => ({ body: { topics: await listForAgent() } }) },
    { method: 'POST', path: '/api/trending/refresh', door: 'person', handle: async () => ({ body: await refreshNow() }) },
    { method: 'POST', path: '/api/trending/find-new', door: 'person', handle: async () => ({ body: await findNewNow() }) },
  ];

  return {
    routes,
    /** For the written Brief: the topics there are now, made from what the agents' door gives. Asks no AI. */
    trendingTopics: () => topics(now()),
    status(asker) {
      if (asker.name !== 'person') return {};
      // Only a page in front asks, so nothing is asked for a person who is not there.
      wake();
      const at = now();
      const fallback = runner().fallbackFor('trending');
      return {
        topics: allTopics(at),
        updatedAt,
        hasAi: hasAi(),
        runsToday: todayCount(at),
        maxRunsPerDay: MAX_RUNS_PER_DAY,
        ...(fallback ? { fallback } : {}),
      };
    },
    async stop() {
      isStopped = true;
      clearTimeout(timer);
      forgetOn.forEach((name) => store.events.off(name, forget));
      await running;
      await saving;
    },
  };
}

/**
 * Shared agent-first sorting layer: batching & content-hash caching, daily per-person
 * call budget, timeout & immediate fallback to rules, quiet fallback notice state,
 * local-only trial metrics (calls/day + time-to-Brief), and strict privacy gating.
 *
 * Nothing runs in the background here; callers invoke this only during refreshes
 * the person already expects or explicit actions.
 */
import crypto from 'node:crypto';

import { timeUp } from './errors.mjs';
import { dayOf } from './limits.mjs';
import {
  BUDGET_EXHAUSTED_COMPACT,
  BUDGET_EXHAUSTED_NOTE,
  FALLBACK_NOTE,
  FALLBACK_TOOLTIP,
  formatAgentSortingBudget,
} from '../../../src/shared/agentFirst.js';

export {
  BUDGET_EXHAUSTED_COMPACT,
  BUDGET_EXHAUSTED_NOTE,
  FALLBACK_NOTE,
  FALLBACK_TOOLTIP,
  formatAgentSortingBudget,
};

/** Modest default daily budget of agent-first sorting calls per person (0 = Off). */
export const DEFAULT_DAILY_CALL_BUDGET = 24;
export const MAX_DAILY_CALL_BUDGET = 200;
/** Timeout before falling back immediately to local rules so Brief/Feed never stalls. */
export const DEFAULT_AGENT_TIMEOUT_MS = 12_000;
/** The longest a sorting request may take, however many items it carries. */
export const MAX_AGENT_TIMEOUT_MS = 40_000;
/** Items one request may carry within the base timeout. Each further item adds a sixth of it: 2 s of the default 12 s. */
const ITEMS_IN_BASE_TIMEOUT = 4;

/** The timeout for one sorting request of `items` items: the base for up to 4, then a sixth more per item, at most 40 s. */
export function timeoutForItems(base, items) {
  if (!(base > 0)) return base;
  const extra = Math.max(0, (Number(items) || 0) - ITEMS_IN_BASE_TIMEOUT);
  return Math.round(Math.min(base * (1 + extra / 6), Math.max(base, MAX_AGENT_TIMEOUT_MS)));
}

const MAX_CACHE_ENTRIES = 2000;
const MAX_BRIEF_SAMPLES = 20;
const KEEP_METRIC_DAYS = 14;

export const isDailyCallBudget = (value) => Number.isInteger(value) && value >= 0 && value <= MAX_DAILY_CALL_BUDGET;

/**
 * Stable 16-char SHA-256 content hash for an item or arbitrary payload.
 * Changing an item's title, excerpt, body, author, source or kind changes its hash.
 */
export function contentHash(input) {
  let material;
  if (typeof input === 'string') {
    material = input;
  } else if (input && typeof input === 'object') {
    material = JSON.stringify({
      title: input.title ?? '',
      excerpt: input.excerpt ?? '',
      body: input.body ?? '',
      author: input.author ?? '',
      sourceLabel: input.sourceLabel ?? '',
      kind: input.kind ?? '',
      sender: input.sender ?? '',
    });
  } else {
    material = String(input ?? '');
  }
  return crypto.createHash('sha256').update(material).digest('hex').slice(0, 16);
}

/**
 * Cache key for one scoped entry. With only `scope` and `id` the key is exactly what older versions used.
 * When any of `role`, `model` or `policyVersion` is given, they become part of the key, so an entry cached
 * for another role, model or field policy is never reused.
 */
export function scopedCacheKey(scope, id, { role, model, policyVersion } = {}) {
  if (role === undefined && model === undefined && policyVersion === undefined) return `${scope}:${id}`;
  return `${scope}:${id}|r=${role || ''}|m=${model || ''}|p=${policyVersion ?? ''}`;
}

/**
 * Privacy gate: private items, "No AI" items/accounts, and notes may NEVER be sent to the agent.
 * When `door` (the agents' door) is provided, the item must also be visible through it.
 */
export function isItemOpenForAgent(item, { door, store } = {}) {
  if (!item || typeof item !== 'object') return false;
  if (item.kind === 'note') return false;
  if (item.private || item.isPrivate) return false;
  if (item.noAi === true || item.ai === 'none' || item.ai === 'no-ai') return false;
  if (item.id && store?.privacy?.isPrivate?.(item.id)) return false;
  if (door && item.id && !door.getItem(item.id)) return false;
  return true;
}

/** Partition items into agent-eligible (`allowed`) and privacy-excluded (`blocked`). */
export function filterPublicForAgent(items, options = {}) {
  const allowed = [];
  const blocked = [];
  for (const item of items || []) {
    if (isItemOpenForAgent(item, options)) allowed.push(item);
    else blocked.push(item);
  }
  return { allowed, blocked };
}

/**
 * Create the shared agent-first coordinator.
 *
 * @param {{
 *   now?: () => number,
 *   data?: any,
 *   door?: any,
 *   store?: any,
 *   allowance?: { usedToday: () => number, limit: () => number | null } | null,
 *   hasAi?: () => boolean,
 *   isWeakOrLocal?: (job?: string) => boolean,
 *   timeoutMs?: number,
 *   onChange?: () => void,
 * }} [options]
 */
export function createAgentFirst({
  now = Date.now,
  data = {},
  door = null,
  store = null,
  allowance = null,
  hasAi = () => true,
  isWeakOrLocal = () => false,
  timeoutMs = DEFAULT_AGENT_TIMEOUT_MS,
  onChange = () => {},
  /** Jobs whose current sorter is counted in its own pool, so the subscription total does not stop them here. */
  hasOwnPool = () => false,
} = {}) {
  if (!isDailyCallBudget(data.agentSortingBudget)) data.agentSortingBudget = DEFAULT_DAILY_CALL_BUDGET;
  if (!data.agentSorting || typeof data.agentSorting !== 'object') {
    data.agentSorting = { day: '', calls: 0, byJob: {}, byDay: {}, saved: 0, savedByJob: {}, savedByDay: {} };
  }
  if (!data.agentSorting.byJob || typeof data.agentSorting.byJob !== 'object') data.agentSorting.byJob = {};
  if (!data.agentSorting.byDay || typeof data.agentSorting.byDay !== 'object') data.agentSorting.byDay = {};
  if (!Number.isFinite(data.agentSorting.saved)) data.agentSorting.saved = 0;
  if (!data.agentSorting.savedByJob || typeof data.agentSorting.savedByJob !== 'object') data.agentSorting.savedByJob = {};
  if (!data.agentSorting.savedByDay || typeof data.agentSorting.savedByDay !== 'object') data.agentSorting.savedByDay = {};

  /** @type {Map<string, { scope: string, id: string, hash: string, value: any, at: number, by?: string, role?: string, model?: string, policyVersion?: number | string | null }>} */
  const cache = new Map();
  /** @type {Map<string, { active: boolean, reason: string, at: number }>} */
  const fallbacks = new Map();

  let briefStartedAt = null;
  const briefTiming = {
    firstMs: null,
    lastMs: null,
    count: 0,
    /** @type {{ at: number, durationMs: number, sortedByAgent: boolean, fallback: boolean }[]} */
    recent: [],
  };

  function ensureToday() {
    const today = dayOf(now());
    if (data.agentSorting.day !== today) {
      data.agentSorting.day = today;
      data.agentSorting.calls = 0;
      data.agentSorting.byJob = {};
      data.agentSorting.saved = 0;
      data.agentSorting.savedByJob = {};
    }
    return today;
  }

  function pruneDays() {
    for (const bucket of [data.agentSorting.byDay, data.agentSorting.savedByDay]) {
      const keys = Object.keys(bucket).sort();
      while (keys.length > KEEP_METRIC_DAYS) {
        delete bucket[keys.shift()];
      }
    }
  }

  const budget = () => {
    if (allowance) {
      const limit = allowance.limit();
      return limit === null ? Infinity : limit;
    }
    return isDailyCallBudget(data.agentSortingBudget) ? data.agentSortingBudget : DEFAULT_DAILY_CALL_BUDGET;
  };

  function callsToday() {
    if (allowance) return allowance.usedToday();
    const today = dayOf(now());
    return data.agentSorting.day === today ? data.agentSorting.calls || 0 : 0;
  }

  function savedToday() {
    const today = dayOf(now());
    return data.agentSorting.day === today ? data.agentSorting.saved || 0 : 0;
  }

  const remaining = () => Math.max(0, budget() - callsToday());
  const isOverBudget = () => budget() === 0 || callsToday() >= budget();

  function recordCall(job = 'sorting') {
    if (allowance) {
      onChange();
      return;
    }
    const today = ensureToday();
    data.agentSorting.calls += 1;
    data.agentSorting.byJob[job] = (data.agentSorting.byJob[job] || 0) + 1;
    data.agentSorting.byDay[today] = data.agentSorting.calls;
    pruneDays();
    onChange();
  }

  function recordSavedCall(job = 'sorting', count = 1) {
    if (!Number.isFinite(count) || count <= 0) return;
    const n = Math.round(count);
    if (n <= 0) return;
    const today = ensureToday();
    data.agentSorting.saved = (data.agentSorting.saved || 0) + n;
    data.agentSorting.savedByJob[job] = (data.agentSorting.savedByJob[job] || 0) + n;
    data.agentSorting.savedByDay[today] = data.agentSorting.saved;
    pruneDays();
    onChange();
  }

  function refundCall(job = 'sorting') {
    if (allowance) {
      onChange();
      return;
    }
    const today = ensureToday();
    if (data.agentSorting.calls > 0) data.agentSorting.calls -= 1;
    if (data.agentSorting.byJob[job] > 0) data.agentSorting.byJob[job] -= 1;
    data.agentSorting.byDay[today] = data.agentSorting.calls;
    onChange();
  }

  // ---- Content-hash cache -------------------------------------------------------------------------

  function getCached(scope, id, hash, options) {
    const entry = cache.get(scopedCacheKey(scope, id, options));
    if (!entry || entry.hash !== hash) return undefined;
    return entry.value;
  }

  function setCached(scope, id, hash, value, by = 'agent', options) {
    const key = scopedCacheKey(scope, id, options);
    if (cache.has(key)) cache.delete(key);
    cache.set(key, { scope, id, hash, value, at: now(), by, role: options?.role, model: options?.model, policyVersion: options?.policyVersion });
    while (cache.size > MAX_CACHE_ENTRIES) {
      cache.delete(cache.keys().next().value);
    }
  }

  /** Split `items` into already-cached entries (matching id + content hash) and pending ones to send. */
  function partition(scope, items, hashOf = contentHash, options) {
    const cached = new Map();
    const pending = [];
    for (const item of items) {
      const hash = hashOf(item);
      const hit = getCached(scope, item.id, hash, options);
      if (hit !== undefined) cached.set(item.id, hit);
      else pending.push({ item, hash });
    }
    return { cached, pending };
  }

  function forgetItem(id) {
    for (const [key, entry] of cache) {
      if (entry.id === id) {
        cache.delete(key);
      } else if (entry.scope === 'brief-choice' && entry.value && (entry.value.top?.includes(id) || entry.value.more?.includes(id))) {
        cache.delete(key);
      }
    }
    if (data.briefChoice) {
      const top = (data.briefChoice.top || []).filter((one) => one !== id);
      const more = (data.briefChoice.more || []).filter((one) => one !== id);
      if (top.length !== (data.briefChoice.top || []).length || more.length !== (data.briefChoice.more || []).length) {
        data.briefChoice = top.length || more.length ? { ...data.briefChoice, top, more } : null;
        onChange();
      }
    }
  }

  function forgetWhere(predicate) {
    for (const [key, entry] of cache) {
      if (predicate(entry)) cache.delete(key);
    }
  }

  /** Drop every cached entry that belongs to one role, after its model or field policy changed. */
  function clearCacheForRole(role) {
    for (const [key, entry] of cache) {
      if (entry.role === role) cache.delete(key);
    }
  }

  function pruneUnavailable(activeDoor = door) {
    if (!activeDoor) return;
    for (const [key, entry] of cache) {
      if (entry.scope === 'brief-choice' && entry.value) {
        const ids = [...(entry.value.top || []), ...(entry.value.more || [])];
        if (ids.some((id) => !activeDoor.getItem(id))) cache.delete(key);
      } else if (entry.id && entry.scope !== 'rule' && entry.scope !== 'trending:pool' && !activeDoor.getItem(entry.id)) {
        cache.delete(key);
      }
    }
    if (data.briefChoice) {
      const top = (data.briefChoice.top || []).filter((id) => Boolean(activeDoor.getItem(id)));
      const more = (data.briefChoice.more || []).filter((id) => Boolean(activeDoor.getItem(id)));
      if (top.length !== (data.briefChoice.top || []).length || more.length !== (data.briefChoice.more || []).length) {
        data.briefChoice = top.length || more.length ? { ...data.briefChoice, top, more } : null;
        onChange();
      }
    }
  }

  function getPersistedBriefChoice() {
    const bc = data.briefChoice;
    if (!bc || typeof bc !== 'object' || typeof bc.key !== 'string' || !Array.isArray(bc.top) || !Array.isArray(bc.more)) return null;
    return { key: bc.key, top: [...bc.top], more: [...bc.more], at: Number.isFinite(bc.at) ? bc.at : 0 };
  }

  function setPersistedBriefChoice(choice) {
    if (!choice) {
      if (data.briefChoice !== null && data.briefChoice !== undefined) {
        data.briefChoice = null;
        onChange();
      }
      return;
    }
    data.briefChoice = {
      key: String(choice.key || ''),
      top: Array.isArray(choice.top) ? [...choice.top] : [],
      more: Array.isArray(choice.more) ? [...choice.more] : [],
      at: Number.isFinite(choice.at) ? choice.at : now(),
    };
    onChange();
  }

  // ---- Fallback state -----------------------------------------------------------------------------

  function recordFallback(area, reason) {
    const prev = fallbacks.get(area);
    const next = { active: true, reason, at: now() };
    fallbacks.set(area, next);
    if (!prev || !prev.active || prev.reason !== reason) onChange();
    return fallbackFor(area);
  }

  function clearFallback(area) {
    if (!fallbacks.has(area)) return;
    fallbacks.delete(area);
    onChange();
  }

  function dailyNotice() {
    const limit = budget();
    const used = callsToday();
    const budgetUsedUp = limit > 0 && used >= limit;
    if (!allowance || !budgetUsedUp) return { budgetUsedUp, budgetLine: BUDGET_EXHAUSTED_NOTE, budgetCompact: BUDGET_EXHAUSTED_COMPACT };
    return {
      budgetUsedUp,
      budgetLine: `Counterphase has used ${used} automatic ${used === 1 ? 'request' : 'requests'} today across all models (daily limit ${limit}). Sorting uses local rules until tomorrow. Ask is counted separately.`,
      budgetCompact: `${used} automatic ${used === 1 ? 'request' : 'requests'} today · Daily limit ${limit} · Ask is separate`,
    };
  }

  function fallbackFor(area) {
    const state = fallbacks.get(area);
    if (!state?.active) return null;
    const notice = dailyNotice();
    return {
      active: true,
      area,
      reason: state.reason,
      at: state.at,
      note: FALLBACK_NOTE,
      tooltip: FALLBACK_TOOLTIP,
      ...notice,
      compact: notice.budgetUsedUp ? notice.budgetCompact : FALLBACK_NOTE,
    };
  }

  function fallbackSummary() {
    const areas = {};
    let active = false;
    for (const area of fallbacks.keys()) {
      const entry = fallbackFor(area);
      if (!entry) continue;
      areas[area] = entry;
      active = true;
    }
    return {
      active,
      note: FALLBACK_NOTE,
      tooltip: FALLBACK_TOOLTIP,
      ...dailyNotice(),
      areas,
    };
  }

  // ---- Local-only trial metrics (calls/day + time-to-Brief) ---------------------------------------

  function markBriefStart(at = now()) {
    if (briefStartedAt === null) briefStartedAt = at;
  }

  function recordBriefReady({ at = now(), durationMs, sortedByAgent = false, fallback = false } = {}) {
    const elapsed = Number.isFinite(durationMs)
      ? Math.max(0, Math.round(durationMs))
      : briefStartedAt !== null
        ? Math.max(0, Math.round(at - briefStartedAt))
        : 0;
    if (briefTiming.firstMs === null) briefTiming.firstMs = elapsed;
    briefTiming.lastMs = elapsed;
    briefTiming.count += 1;
    briefTiming.recent.push({ at, durationMs: elapsed, sortedByAgent: Boolean(sortedByAgent), fallback: Boolean(fallback) });
    if (briefTiming.recent.length > MAX_BRIEF_SAMPLES) briefTiming.recent.shift();
    briefStartedAt = null;
  }

  function metrics() {
    const today = dayOf(now());
    const used = callsToday();
    const saved = savedToday();
    const limit = Number.isFinite(budget()) ? budget() : MAX_DAILY_CALL_BUDGET;
    return {
      day: today,
      calls: {
        today: used,
        budget: limit,
        remaining: Math.max(0, limit - used),
        savedToday: saved,
        savedByJob: data.agentSorting.day === today ? { ...(data.agentSorting.savedByJob || {}) } : {},
        savedByDay: { ...(data.agentSorting.savedByDay || {}) },
        byJob: data.agentSorting.day === today ? { ...data.agentSorting.byJob } : {},
        byDay: { ...data.agentSorting.byDay },
      },
      timeToBrief: {
        firstMs: briefTiming.firstMs,
        lastMs: briefTiming.lastMs,
        count: briefTiming.count,
        recent: briefTiming.recent.map((one) => ({ ...one })),
      },
      fallback: fallbackSummary(),
    };
  }

  // ---- Timeout-guarded execution ------------------------------------------------------------------

  async function withTimeout(work, ms) {
    const controller = new AbortController();
    let timedOut = false;
    let timer = null;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort(timeUp('Agent timed out'));
        const err = new Error('Agent timed out');
        err.name = 'TimeoutError';
        reject(err);
      }, ms);
      timer.unref?.();
    });
    try {
      return await Promise.race([work(controller.signal), timeoutPromise]);
    } catch (err) {
      if (timedOut) {
        const timeoutErr = new Error('Agent timed out');
        timeoutErr.name = 'TimeoutError';
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Run an agent-first job with privacy gate, content-hash cache, daily call budget,
   * timeout, and immediate fallback to local rules.
   *
   * @param {{
   *   area: string,
   *   job: string,
   *   scope?: string,
   *   items?: any[],
   *   hashOf?: (item: any) => string,
   *   cacheKey?: string,
   *   contentKey?: any,
   *   door?: any,
   *   timeoutMs?: number,
   *   allowWeakOrLocal?: boolean,
   *   force?: boolean,
   *   ask: (ctx: { pending: { item: any, hash: string }[], allowed: any[], cached: Map<string, any>, signal: AbortSignal }) => Promise<any>,
   *   fallback: (ctx: { reason: string, cached: Map<string, any>, pending: { item: any, hash: string }[], allowed: any[], blocked: any[], error?: any }) => any | Promise<any>,
   * }} request
   */
  async function run({
    area,
    job,
    scope = job,
    items = null,
    hashOf = contentHash,
    cacheKey = null,
    contentKey = null,
    door: callDoor = door,
    timeoutMs: callTimeoutMs = timeoutMs,
    allowWeakOrLocal = false,
    force = false,
    role,
    model,
    policyVersion,
    ask,
    fallback,
  }) {
    // 1. Privacy gate: private and "No AI" items are NEVER passed to the agent.
    let allowed = [];
    let blocked = [];
    let cached = new Map();
    let pending = [];
    const scopedOptions = role === undefined && model === undefined && policyVersion === undefined ? undefined : { role, model, policyVersion };

    if (Array.isArray(items)) {
      ({ allowed, blocked } = filterPublicForAgent(items, { door: callDoor, store }));
      if (!force) {
        ({ cached, pending } = partition(scope, allowed, hashOf, scopedOptions));
        if (allowed.length > 0 && pending.length === 0) {
          return { source: 'cache', value: null, cached, pending: [], allowed, blocked, fallback: null };
        }
      } else {
        pending = allowed.map((item) => ({ item, hash: hashOf(item) }));
      }
    } else if (cacheKey !== null && !force) {
      const hash = contentHash(contentKey ?? cacheKey);
      const hit = getCached(scope, cacheKey, hash, scopedOptions);
      if (hit !== undefined) {
        return { source: 'cache', value: hit, cached, pending, allowed, blocked, fallback: null };
      }
    }

    const doFallback = async (reason, error) => {
      const fb = recordFallback(area, reason);
      const value = await fallback({ reason, cached, pending, allowed, blocked, error });
      return { source: 'fallback', reason, value, cached, pending, allowed, blocked, fallback: fb };
    };

    // 2. Daily call budget check. A sorter with its own pool is checked when its slot is reserved.
    if (!hasOwnPool(job)) {
      if (budget() === 0) return doFallback('off');
      if (callsToday() >= budget()) return doFallback('budget');
    }

    // 3. Agent availability check.
    if (!hasAi()) return doFallback('absent');

    // 4. Weak or local agent check (when caller prefers fallback for weak/local models).
    if (!allowWeakOrLocal && isWeakOrLocal(job)) return doFallback('weak');

    // 5. Count call & run with timeout.
    recordCall(job);
    try {
      const result = await withTimeout(
        (signal) => ask({ pending, allowed, cached, signal }),
        callTimeoutMs,
      );
      if (cacheKey !== null) {
        const hash = contentHash(contentKey ?? cacheKey);
        setCached(scope, cacheKey, hash, result, 'agent', scopedOptions);
      }
      clearFallback(area);
      return { source: 'agent', value: result, cached, pending, allowed, blocked, fallback: null };
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        return doFallback('slow', err);
      }
      if (err?.daily) {
        return doFallback('budget', err);
      }
      if (err?.kind === 'attention') {
        refundCall(job);
        return doFallback('absent', err);
      }
      if (err?.kind === 'limit') {
        refundCall(job);
        return doFallback('budget', err);
      }
      return doFallback('error', err);
    }
  }

  return {
    budget,
    callsToday,
    savedToday,
    remaining,
    isOverBudget,
    recordCall,
    recordSavedCall,
    refundCall,
    getCached,
    setCached,
    partition,
    forgetItem,
    forgetWhere,
    clearCacheForRole,
    pruneUnavailable,
    getPersistedBriefChoice,
    setPersistedBriefChoice,
    clearCache: () => cache.clear(),
    recordFallback,
    clearFallback,
    fallbackFor,
    fallbackSummary,
    markBriefStart,
    recordBriefReady,
    metrics,
    run,
    timeoutMs: () => timeoutMs,
  };
}

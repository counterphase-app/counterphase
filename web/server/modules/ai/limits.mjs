/** Which AI does a job now, and how much of it may be used. */
import { JOBS, roleOf, useOf } from './jobs.mjs';

export const DEFAULT_DAILY_ITEMS = 60;
export const MAX_DAILY_ITEMS = 500;
/** How many places on the 15-item Brief may be reserved for new sources and topics. */
export const MAX_EXPLORE_PLACES = 4;
/** Summaries for opened items are counted apart. This only stops something that runs away. */
export const DEFAULT_DAILY_OPENED = 100;
/** 'background' also summarises what is opened. 'open' does only that. */
export const MODES = Object.freeze(['background', 'open', 'off']);
/** What is summarised and scored: public content only. */
export const SENT_KINDS = Object.freeze(['reading', 'podcast', 'video', 'social']);

const RATE_BACKOFF_MS = [5_000, 15_000, 30_000, 60_000];

export const dayOf = (at) => new Date(at).toLocaleDateString('en-CA');
export const isDailyItems = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_DAILY_ITEMS;
export const isExplorePlaces = (value) => Number.isInteger(value) && value >= 0 && value <= MAX_EXPLORE_PLACES;

/**
 * Why an AI is not used at the moment. Without `until` the person has to do something.
 * @typedef {{ until: number | null, message: string, reason?: string }} Pause
 */

/** Classify why an AI call paused, mirroring Mac NeedsAHand AssistantFailure. */
export function classifyAiPauseReason(err, message = '') {
  const text = `${err?.message || ''} ${message || ''}`.toLowerCase();
  if (/credit|billing|balance|payment required|monthly amount|budget/.test(text)) return 'credit';
  if (err?.reason === 'codex_tool_blocked') return err.reason;
  if (/api key|key was refused|invalid key|did not accept the key|there is no .* key|unauthori[sz]ed|401|403|sign in|not signed in/.test(text)) return 'auth';
  if (/not found on this computer|update (codex|claude code)|version .* too old/.test(text)) return 'program';
  if (/chosen model|does not offer|subscription required|no active (plan|subscription)/.test(text)) return 'plan';
  if (err?.kind === 'limit' || /rate limit|too many requests|429|quota|allowance|limit/.test(text)) return 'rate_limit';
  if (/offline|unreachable|timed out|timeout|connection|network|enotfound|econnrefused|not answer/.test(text)) return 'offline';
  return 'other';
}

export function actionRequired(err) {
  if (err?.kind !== 'attention' || err.reason === 'codex_tool_blocked') return false;
  return ['auth', 'credit', 'program', 'plan'].includes(err.reason || classifyAiPauseReason(err));
}

/**
 * The choice that a job follows, from the person's settings alone. Pure: it only reads `job` and `config`.
 *
 * Precedence:
 * 1. A per-job override (`config.aiFor[job]`), except the role key `sorting` itself.
 * 2. A per-use override (`config.aiFor[use]`). `config.aiFor.sorting` may serve sorting-role jobs only:
 *    it must never capture an intelligence-role job such as `mailSummary`.
 * 3. The role default: sorting follows `config.aiFor.sorting` or `config.ai`, intelligence follows `config.ai`.
 *
 * @param {string} job
 * @param {{ ai?: any, aiFor?: Record<string, any> }} config
 * @param {{ roleOverride?: 'sorting' | 'intelligence' }} [options]
 */
export function resolveChoiceFor(job, config, { roleOverride } = {}) {
  const role = roleOverride || roleOf(job);
  const use = useOf(job);
  if (config?.aiFor?.[job]?.type === 'decision' && role === 'intelligence') return config.ai;
  if (job !== 'sorting' && config?.aiFor?.[job]) return config.aiFor[job];
  if (config?.aiFor?.sorting?.type === 'decision' && use === 'sorting') {
    return role === 'sorting' && ['read', 'mail'].includes(job) ? config.aiFor.sorting : config.ai;
  }
  if (config?.aiFor?.[use] && (use !== 'sorting' || role === 'sorting')) return config.aiFor[use];
  if (role === 'sorting') return config?.aiFor?.sorting || config?.ai;
  return config?.ai;
}

/** @param {import('./index.mjs').Desk} desk */
export function createLimits(desk) {
  const { now, data } = desk;
  const pauses = new Map();
  const keys = (ai, lane) => [`${lane}/model:${ai.key}`, `${lane}/account:${ai.account}`];
  const laneOf = ({ job = 'read', roleOverride, experience } = {}) =>
    experience || (job === 'read' && roleOverride === 'intelligence') ? 'review' : job;
  const inLane = (ai, options) => keys(ai, laneOf(options)).map((key) => pauses.get(key));
  const manual = new Map();
  let firstBriefLiftUntil = 0;
  const FIRST_BRIEF_LIFT_LANES = new Set(['read', 'mail', 'brief']);
  const FIRST_BRIEF_LIFT_MAX_MS = 30 * 60_000;

  /** Strictly local models (llama.cpp, Ollama or LM Studio) that the person has already configured. Never cloud. */
  function localCandidates() {
    if (desk.config.isSettingUp) return [];
    const { ai, aiFor, aiBackup, aiBackupFor } = desk.config;
    const primary = aiFor?.sorting || ai;
    const choices = [primary, aiBackup, ...Object.values(aiBackupFor || {}), ...Object.values(aiFor || {})];
    const seen = new Set();
    return choices
      .map(desk.describe)
      .filter((one) => one?.supported && one.isLocal && !seen.has(one.key) && seen.add(one.key));
  }

  /**
   * The AI that the person chose for a job, then the backup.
   *
   * What a person keeps on their own computer never goes to a cloud by itself. So for a local AI only llama.cpp, Ollama and LM Studio
   * can be the backup: they are seen to be local at every question, and an address is not.
   */
  function candidates(job = 'read', options = {}) {
    if (JOBS[job]?.localOnly) return localCandidates();
    // A key or an address that the person entered during the setup waits for the start, like everything else.
    if (desk.config.isSettingUp) return [];
    const role = options.roleOverride || roleOf(job);
    // `choice` is a model that the person switched to in one conversation of Ask. It counts as the choice of Settings.
    let mainChoice = options.choice || resolveChoiceFor(job, desk.config, options);
    // Preserve the local processing boundary for automatic jobs on older setups.
    if (!options.isAsked && !data.experienceLimit && role === 'intelligence' && useOf(job) === 'sorting'
      && desk.config.aiFor?.sorting?.type !== 'decision' && desk.describe(desk.config.aiFor?.sorting)?.staysLocal && !desk.describe(mainChoice)?.staysLocal) {
      mainChoice = desk.config.aiFor.sorting;
    }
    const main = desk.describe(mainChoice);
    if (!main) return [];
    if (main.decision) return [main];
    const backupChoice = desk.config.aiBackupFor?.[role] ?? desk.config.aiBackup;
    const backup = desk.describe(backupChoice);
    return backup?.supported && backup.key !== main.key && (!main.staysLocal || backup.isLocal) ? [main, backup] : [main];
  }

  /** First unblocked local model already configured by the person, or null. */
  const localProvider = () => localCandidates().find((ai) => !blockedBy(ai, { job: 'localLabels' })) || null;

  /**
   * @returns {Pause | null} Direct requests can use the portion of the plan held back from background work.
   */
  function blockedBy(ai, options = {}) {
    const pause = inLane(ai, options).find((one) => one && (one.until === null || one.until > now()));
    const overBudget = options.metered ? null : desk.meter.overBudget(ai, options);
    const lane = laneOf(options);
    const held = desk.meter.heldBy(ai);
    const firstBriefLift = firstBriefLiftUntil > now() && FIRST_BRIEF_LIFT_LANES.has(lane) && !held?.usagePause?.exhausted;
    const bypassShare = (manual.get(lane) || 0) > now() || (manual.get('*') || 0) > now() || firstBriefLift;
    return pause || (options.isAsked || bypassShare ? null : held)
      || (overBudget && { ...overBudget, reason: 'credit' });
  }

  /** Looked up for every question, so that a change in Settings counts at once. */
  function provider(job = 'read', options = {}) {
    const all = candidates(job, options);
    return all.find((ai) => ai.supported && !blockedBy(ai, { ...options, job })) || all[0] || null;
  }

  /** @returns {Pause | null} Why no AI can do this job now */
  function pauseOf(job = 'read', options = {}) {
    const all = candidates(job, options).filter(({ supported }) => supported);
    const held = all.map((ai) => blockedBy(ai, { ...options, job }));
    if (!all.length || held.includes(null)) return null;
    return held.filter(({ until }) => until !== null).sort((a, b) => a.until - b.until)[0] || held[0];
  }
  const isPaused = (job, options) => pauseOf(job, options) !== null;

  function pauseAfter(ai, err, options) {
    if (err.daily) return;
    if (err.kind === 'temporary' && laneOf(options) === 'read') {
      const [first, backup] = candidates('read');
      if (first?.key === ai.key && backup?.supported && !blockedBy(backup)) {
        pauses.set(keys(ai, 'read')[0], { until: now() + 2_000, reason: 'retry', message: err.message });
      }
      return;
    }
    if (!(err.kind === 'limit' || actionRequired(err))) return;
    const key = keys(ai, laneOf(options))[err.isAccount ? 1 : 0];
    const old = pauses.get(key);
    if (err.kind === 'limit') {
      const streak = (old?.streak || 0) + 1;
      const wait = RATE_BACKOFF_MS[Math.min(streak, RATE_BACKOFF_MS.length) - 1];
      const until = Number.isFinite(err.until) ? Math.max(now(), err.until) : now() + wait;
      err.until = Math.max(until, old?.until || 0);
      pauses.set(key, { streak, until: err.until, reason: err.reason || 'rate_limit', message: err.message });
    } else {
      pauses.set(key, { until: null, reason: err.reason || classifyAiPauseReason(err), message: err.message });
    }
  }

  // A success only clears expired waits that were already there when its request began.
  function answered(ai, options, before) {
    keys(ai, laneOf(options)).forEach((key, index) => {
      const pause = pauses.get(key);
      if (pause && pause === before[index] && pause.until !== null && pause.until <= now()) pauses.delete(key);
    });
  }

  function resume(ai) {
    for (const key of pauses.keys()) {
      if (key.endsWith(`/model:${ai.key}`) || key.endsWith(`/account:${ai.account}`)) pauses.delete(key);
    }
  }

  function retry(scope, { untilFirstBrief = false } = {}) {
    const isSortingScope = !scope || FIRST_BRIEF_LIFT_LANES.has(scope);
    const clearScopes = isSortingScope ? [...FIRST_BRIEF_LIFT_LANES] : [scope];
    // Feed and Mail sorting go together. A block that needs the person (no end time) in sorting is not lifted by a retry of
    // the Brief, nor the other way round.
    const pressed = scope === 'brief' ? ['brief'] : isSortingScope ? ['read', 'mail'] : [scope];
    for (const [key, pause] of pauses) {
      if (!scope || (pause.until === null ? pressed : clearScopes).some((one) => key.startsWith(`${one}/`))) pauses.delete(key);
    }
    // Give a manual retry time to dispatch despite the user-configured background share.
    // One press covers both Feed and Mail sorting; before the first Brief exists it also lifts
    // sorting and Brief writing until that first edition is written (capped at 30 min as a safety bound).
    if (isSortingScope && untilFirstBrief) {
      firstBriefLiftUntil = now() + FIRST_BRIEF_LIFT_MAX_MS;
      for (const lane of FIRST_BRIEF_LIFT_LANES) manual.set(lane, now() + 60_000);
      return { untilFirstBrief: true };
    }
    if (isSortingScope) {
      manual.set('read', now() + 60_000);
      manual.set('mail', now() + 60_000);
      if (!scope || scope === 'brief') manual.set('brief', now() + 60_000);
    } else {
      manual.set(scope, now() + 60_000);
    }
    return { untilFirstBrief: false };
  }

  function endFirstBriefLift() {
    if (!firstBriefLiftUntil) return false;
    firstBriefLiftUntil = 0;
    for (const lane of FIRST_BRIEF_LIFT_LANES) manual.delete(lane);
    return true;
  }

  const isFirstBriefLiftActive = () => firstBriefLiftUntil > now();

  function forgetOldPauses({ isNewBudget = false } = {}) {
    const { ai, aiFor, aiBackup, aiBackupFor } = desk.config;
    const chosen = [ai, aiBackup, ...Object.values(aiBackupFor || {}), ...Object.values(aiFor || {})].map(desk.describe).filter(Boolean);
    for (const key of pauses.keys()) {
      if (!chosen.some((one) => key.endsWith(`/model:${one.key}`) || (!isNewBudget || !one.isBilled) && key.endsWith(`/account:${one.account}`))) pauses.delete(key);
    }
  }

  /** @param {'sorting' | 'intelligence'} role @param {string} job */
  function roleHealth(role, job, isAsked = true) {
    // A planned pause still leaves the model available for direct requests.
    const options = { roleOverride: role, isAsked };
    const mainChoice = resolveChoiceFor(job, desk.config, options);
    const main = desk.describe(mainChoice);
    if (!main) {
      return { state: 'none', available: false, needsSetup: true, reason: 'other', message: 'Counterphase needs an AI. Choose one in Settings.' };
    }
    if (!main.supported) {
      return { state: 'unsupported', available: false, needsSetup: true, reason: 'other', label: main.label, model: main.model, message: `${main.label} is saved as your choice, but Counterphase can't use it. Choose another AI in Settings.` };
    }
    const pause = pauseOf(job, options);
    const active = provider(job, options);
    if (!pause) {
      return { state: 'ready', available: true, needsSetup: false, label: active?.label, model: active?.model, staysLocal: active?.staysLocal };
    }
    const reason = pause.reason || classifyAiPauseReason(null, pause.message);
    const state = pause.until === null ? 'attention' : 'paused';
    return {
      state,
      available: false,
      needsSetup: state === 'attention' || reason === 'credit' || reason === 'auth',
      reason,
      message: pause.message,
      label: main.label,
      model: main.model,
      staysLocal: main.staysLocal,
      resumesAt: pause.until ?? null,
      ...(pause.usagePause ? { usagePause: pause.usagePause } : {}),
    };
  }

  /**
   * Per-role health for the Settings page. This is only about whether each role has a working AI now:
   * a provider outage, a missing key, exhausted credit or a rate limit. It never mentions the daily
   * automatic request limit, which is counted separately by `allowance`.
   */
  function roleStatus() {
    const sorting = roleHealth('sorting', 'read');
    const intelligence = roleHealth('intelligence', 'brief');
    const assistant = roleHealth('intelligence', 'ask');
    // The writer runs in the background even when direct requests are still allowed.
    const writer = roleHealth('intelligence', 'brief', false);
    const feed = provider('read');
    const midnight = new Date(now()).setHours(0, 0, 0, 0);
    const rankedToday = feed?.decision ? Object.values(data.results || {}).filter(result =>
      result.state === 'ok' && result.at >= midnight && result.sorter?.account === feed.account).length : undefined;
    return { sorting, intelligence, assistant, writer, ...(rankedToday !== undefined ? { rankedToday } : {}), withoutAi: !sorting.available && !intelligence.available && !assistant.available };
  }

  const used = (what) => (data.usage.day === dayOf(now()) ? data.usage[what] || 0 : 0);

  return { mailSortingLabel: () => provider('mail')?.label, candidates, localCandidates, localProvider, provider, blockedBy, pauseOf, isPaused, pauseAfter, inLane, answered, resume, retry, endFirstBriefLift, isFirstBriefLiftActive, forgetOldPauses, roleStatus, used };
}

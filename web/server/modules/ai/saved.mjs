/** What this feature keeps in the database, read once at the start and written after changes. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_SUBSCRIPTION_PAUSE_PERCENT, subscriptionPausePercentOf } from '../../../src/shared/subscriptionUsage.js';
import { legacyBudgetOf, migrateUsageLevel } from './usage-level.mjs';
import { isDailyItems, isExplorePlaces, DEFAULT_DAILY_ITEMS, DEFAULT_DAILY_OPENED, MODES } from './limits.mjs';
import { pickChecks } from './daily-check.mjs';
import { LIFETIME_KEY, pickDays, restoreLifetime } from './meter.mjs';
import { isFirstBacklog } from './first-day.mjs';
import { MAX_SYNC_SEEN, REPORT_ID_RE, SYNC_MAX_AGE_MS } from './learning-sync.mjs';

const FORMAT = 'counterphase-ai-1';

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isPage = (value) => isRecord(value) && typeof value.id === 'string' && [value.top, value.more, value.pool].every(Array.isArray);
const isBriefChoice = (value) => isRecord(value)
  && typeof value.key === 'string' && value.key.length > 0
  && Array.isArray(value.top) && value.top.every((id) => typeof id === 'string')
  && Array.isArray(value.more) && value.more.every((id) => typeof id === 'string');

const isPrototypeKey = (name) => Object.prototype.hasOwnProperty.call(Object.prototype, name);

/** Receipts of reports already seen, restored into a fresh null-prototype dictionary with only safe ids and times. */
function restoreSyncSeen(raw, now) {
  const seen = Object.create(null);
  if (!isRecord(raw)) return seen;
  const cutoff = now() - SYNC_MAX_AGE_MS;
  for (const [id, at] of Object.entries(raw)) {
    if (typeof id !== 'string' || !REPORT_ID_RE.test(id) || isPrototypeKey(id)) continue;
    if (!Number.isSafeInteger(at) || at <= 0 || at < cutoff) continue;
    seen[id] = at;
  }
  const ids = Object.keys(seen);
  if (ids.length > MAX_SYNC_SEEN) {
    ids.sort((a, b) => seen[a] - seen[b]);
    for (const id of ids.slice(0, ids.length - MAX_SYNC_SEEN)) delete seen[id];
  }
  return seen;
}

/** @param {{ store: any, settings: { read: () => Promise<any> }, dataDir?: string, now: () => number }} options */
export async function readSaved({ store, settings, dataDir, now = Date.now }) {
  const state = store.readRecords('ai_state');
  // Earlier versions kept all of it in this feature's file. It stays until it is certain that nobody goes back.
  const stored = state.settings ? { format: FORMAT, ...state.settings, ...state.progress, results: store.readRecords('ai_results'), signals: store.readRecords('ai_signals') } : await settings.read();
  const saved = stored?.format === FORMAT ? stored : {};
  /**
   * results: id -> { titleHash, at, state: 'sent' | 'ok' | 'failed', revision, catchUpFailures?, by?, score?, summary?, why?, topic?, keyPoints?, adds?, subjects?, isPersonal? }
   * `at` is when it was paid for, or 0 when it may be tried again.
   */
  const usageLevel = migrateUsageLevel(saved);
  let experienceLimitChosen = saved.experienceLimitChosen === true || [8, 48, 72].includes(saved.experienceLimit);
  // Old setup used the Settings endpoint even when the person accepted its suggested 24. The setup record
  // is the best available provenance for an old 24. Keep explicit Settings choices made with this version.
  if (dataDir && experienceLimitChosen && saved.experienceLimit === 24 && !saved.experienceLimitResolved) {
    const setup = await fs.readFile(path.join(dataDir, 'modules', 'start.json'), 'utf8')
      .then(text => JSON.parse(text)?.setup).catch(() => null);
    if (setup?.hasBegun && setup.experienceLimit === 24) experienceLimitChosen = false;
  }
  const data = {
    // Earlier versions saved only on or off.
    mode: MODES.includes(saved.mode) ? saved.mode : saved.enabled === false ? 'off' : 'background',
    dailyItems: isDailyItems(saved.dailyItems) ? saved.dailyItems : DEFAULT_DAILY_ITEMS,
    dailyOpened: isDailyItems(saved.dailyOpened) ? saved.dailyOpened : DEFAULT_DAILY_OPENED,
    usageLevel,
    localUnlimitedDefault: saved.localUnlimitedDefault === true && usageLevel.preset === 'unlimited',
    experienceLimitChosen,
    longerStoryEvidence: saved.longerStoryEvidence === true,
    experienceLimit: [8, 24, 48, 72].includes(saved.experienceLimit) ? saved.experienceLimit : 0,
    subscriptionPausePercent: subscriptionPausePercentOf(saved.subscriptionPausePercent),
    subscriptionPauseChosen: saved.subscriptionPauseChosen === true
      || (saved.subscriptionPausePercent !== undefined && subscriptionPausePercentOf(saved.subscriptionPausePercent) !== DEFAULT_SUBSCRIPTION_PAUSE_PERCENT),
    agentSortingBudget: legacyBudgetOf(usageLevel),
    agentSorting: isRecord(saved.agentSorting) ? saved.agentSorting : { day: '', calls: 0, byJob: {}, byDay: {} },
    usage: isRecord(saved.usage) ? saved.usage : { day: '', items: 0, opened: 0, calls: 0 },
    // By AI, or by `account:` for all models of one. Earlier versions kept one pause, with its AI in it.
    // By account: what its own program last said is left. { at, triedAt, list }
    windows: isRecord(saved.windows) ? saved.windows : {},
    // What was used on each day. Own records, like the checks.
    days: pickDays(state),
    // Running lifetime totals that survive pruning of old day records and attempt rows.
    lifetimeUsage: restoreLifetime(state[LIFETIME_KEY], pickDays(state)),
    results: isRecord(saved.results) ? saved.results : {},
    itemSummaries: Object.assign(Object.create(null), isRecord(saved.itemSummaries) ? saved.itemSummaries : {}),
    sourceWeek: Object.assign(Object.create(null), isRecord(saved.sourceWeek) ? saved.sourceWeek : {}),
    itemNotes: Object.assign(Object.create(null), isRecord(saved.itemNotes) ? saved.itemNotes : {}),
    signals: isRecord(saved.signals) ? saved.signals : {},
    // Nothing is recorded until this time, or until the person goes on when `until` is null.
    visitGeneration: Number.isSafeInteger(saved.visitGeneration) ? saved.visitGeneration : 0,
    learningPause: isRecord(saved.learningPause) ? saved.learningPause : null,
    // Off stops learning and removes learned effects everywhere, while keeping explicit rules and topics.
    learningOff: Boolean(saved.learningOff),
    // What is remembered about the learning row in Glance: { reachedAt?, closed?, asked? }. See learning-stage.mjs.
    learningRow: isRecord(saved.learningRow) ? saved.learningRow : null,
    // Local labels are on by default; switching off stops local labelling while keeping explicit label rules.
    labelsOff: Boolean(saved.labelsOff),
    labelsClearedAt: Number.isSafeInteger(saved.labelsClearedAt) ? saved.labelsClearedAt : 0,
    // Reserved discovery places on the 15-item Brief (0–4); null uses algorithm.jsonc default (2).
    explorePlaces: isExplorePlaces(saved.explorePlaces) ? saved.explorePlaces : null,
    // Top picks of the Feed that the person keeps scrolling past give way. See rotation.mjs.
    replacesSeen: saved.replacesSeen !== false,
    // Items that were used during a pause. Their state stays, so without this a later click would still teach it.
    untaught: Array.isArray(saved.untaught) ? saved.untaught : [],
    page: isPage(saved.page) ? { less: [], frozen: {}, held: {}, ...saved.page } : null,
    // Last agent-curated Brief choice, persisted with its age-independent key across restarts.
    writtenEdition: isRecord(saved.writtenEdition) ? saved.writtenEdition : null,
    briefChoice: isBriefChoice(saved.briefChoice)
      ? { key: saved.briefChoice.key, top: [...saved.briefChoice.top], more: [...saved.briefChoice.more], at: Number.isFinite(saved.briefChoice.at) ? saved.briefChoice.at : 0 }
      : null,
    // Accounts that an agent removed, while items of theirs are still on the page.
    leaving: Array.isArray(saved.leaving) ? saved.leaving : [],
    arrived: Array.isArray(saved.arrived) ? saved.arrived : [],
    // Both are kept for 72 hours. finished: lead of an event -> when the person finished it. judged: what the AI said
    // about the items of one call, { at, ids, events }, the latest last.
    finished: isRecord(saved.finished) ? saved.finished : {},
    judged: Array.isArray(saved.judged) ? saved.judged : [],
    // Refilled "For you" picks: itemId -> { at, why, by?, fallback? }
    forYouPicks: isRecord(saved.forYouPicks) ? saved.forYouPicks : {},
    // Catch-up queue state (cursor, judgedIds, lastSeenAt). See catch-up.mjs.
    catchUp: isRecord(saved.catchUp) ? saved.catchUp : null,
    // Sorter key -> when it was first seen chosen after setup. 0 for a sorter chosen before this was recorded.
    sortersChosenAt: isRecord(saved.sortersChosenAt) ? Object.fromEntries(Object.entries(saved.sortersChosenAt).filter(([, at]) => Number.isSafeInteger(at) && at >= 0)) : null,
    // The first backlog after setup: `{ startedAt, doneAt?, reason?, quietSince? }`. See first-day.mjs.
    sortGeneration: Number.isSafeInteger(saved.sortGeneration) ? saved.sortGeneration : 0,
    // The sorting version of the build that last sorted this profile, and the last re-sort it started. See resort-upgrade.mjs.
    sortedForVersion: Number.isSafeInteger(saved.sortedForVersion) ? saved.sortedForVersion : 0,
    lastResort: isRecord(saved.lastResort) && Number.isSafeInteger(saved.lastResort.at) ? { at: saved.lastResort.at, reason: String(saved.lastResort.reason || ''), version: Number(saved.lastResort.version) || 0 } : null,
    firstBacklog: isFirstBacklog(saved.firstBacklog) ? { ...saved.firstBacklog } : null,
    // What the person corrected in the taste graph. See taste.mjs.
    taste: store.readRecords('taste_choices'),
    // Report ids already seen, so a retry after a restart never teaches twice. Restored, pruned by age and cap.
    syncSeen: restoreSyncSeen(saved.syncSeen, now),
    // L5/L5b labels (IDs, label, confidence, action, date only), agent priorities, and explicit person label rules.
    labels: store.readRecords('local_labels'),
    labelRules: store.readRecords('label_rules'),
    labelPriorities: store.readRecords('label_priorities'),
    // Each has its own record, so that a day is written once and an earlier version can ignore them.
    checks: pickChecks(state),
  };
  // The last run ended during a call. It may have been paid for.
  for (const result of Object.values(data.results)) if (result.state === 'sent') result.state = 'failed';
  // Provider waits and action-required states are checked afresh by the worker.
  for (const result of Object.values(data.results)) {
    if (result.state === 'failed' && Number.isFinite(result.retryAt)) result.retryAt = now();
    if (Number.isFinite(result.labelRetry?.retryAt)) result.labelRetry.retryAt = now();
  }
  return { data, isFirstStart: !stored };
}

/** Default coalescing window for rebuildable AI progress and bookkeeping writes. */
const PROGRESS_FLUSH_MS = 6000;
const MAX_RETRY_BACKOFF_MS = 60_000;

/** @param {import('./index.mjs').Desk} desk */
export function createSaved(desk) {
  const { store, data, onWarning } = desk;
  const flushMs = Number.isFinite(desk.progressFlushMs) ? Math.max(0, desk.progressFlushMs) : PROGRESS_FLUSH_MS;
  let saveTimer = null;
  let dirty = false;
  let retryFailures = 0;

  function writeRecords() {
    desk.events.forgetOldEvents();
    desk.labels?.purgeRevoked();
    store.cleanBasis('judgement', (id) => data.judged.some(({ at }) => String(at) === id));
    store.cleanBasis('summary', (id) => Boolean(data.results[id]));
    const usageLevel = migrateUsageLevel(data);
    const { localUnlimitedDefault, experienceLimitChosen, mode, dailyItems, dailyOpened, longerStoryEvidence, experienceLimit, subscriptionPausePercent, subscriptionPauseChosen, visitGeneration, learningPause, learningOff, learningRow, labelsOff, labelsClearedAt, explorePlaces, replacesSeen, untaught, leaving, usage, agentSorting, windows, days, lifetimeUsage, page, briefChoice, arrived, finished, judged, forYouPicks, catchUp, sortersChosenAt, sortGeneration, sortedForVersion, lastResort, firstBacklog, results, itemSummaries, sourceWeek, signals, checks, syncSeen } = data;
    store.saveRecords({
      ai_state: { settings: { localUnlimitedDefault, experienceLimitChosen, experienceLimitResolved: true, mode, dailyItems, dailyOpened, longerStoryEvidence, experienceLimit, subscriptionPausePercent, subscriptionPauseChosen, usageLevel, agentSortingBudget: legacyBudgetOf(usageLevel), visitGeneration, learningPause, learningOff, learningRow, labelsOff, labelsClearedAt, explorePlaces, replacesSeen }, progress: { itemSummaries, sourceWeek, itemNotes: data.itemNotes, writtenEdition: data.writtenEdition, untaught, leaving, usage, agentSorting, windows, page, briefChoice, arrived, finished, judged, forYouPicks, catchUp, sortersChosenAt, sortGeneration, sortedForVersion, lastResort, firstBacklog, syncSeen }, ...checks, ...days, ...(lifetimeUsage ? { [LIFETIME_KEY]: lifetimeUsage } : {}) }, ai_results: results, ai_signals: signals, taste_choices: data.taste, local_labels: data.labels, label_rules: data.labelRules, label_priorities: data.labelPriorities, ...desk.taste.tables(),
    });
  }
  const save = async () => {
    clearTimeout(saveTimer);
    saveTimer = null;
    dirty = true;
    writeRecords();
    dirty = false;
    retryFailures = 0;
  };
  const flushIfDirty = async () => {
    if (dirty || saveTimer) await save();
  };
  function scheduleSave(delayMs = flushMs) {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (!dirty) return;
      void save().catch((err) => {
        retryFailures += 1;
        console.warn(`Counterphase AI progress write failed: ${err?.code || err?.message || err}`);
        try { onWarning?.(err?.message || String(err)); } catch {}
        const base = Math.max(10, flushMs);
        const backoff = Math.min(MAX_RETRY_BACKOFF_MS, base * (2 ** Math.min(retryFailures - 1, 6)));
        scheduleSave(backoff);
      });
    }, delayMs);
    saveTimer.unref?.();
  }
  // Coalesce rebuildable progress and learning bookkeeping in memory; flush periodically and on shutdown.
  const saveSoon = () => {
    dirty = true;
    scheduleSave(flushMs);
  };

  return { save, saveSoon, flushIfDirty, writeRecords, isDirty: () => dirty };
}

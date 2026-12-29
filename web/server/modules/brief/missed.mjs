/**
 * Runtime manager for Brief's "You might have missed" pass.
 *
 * - Agent-first via the shared agent-first layer: sends one compact cross-source digest per
 *   refresh when an AI is available and within budget; evaluateMissed is the immediate fallback.
 * - Strictly person-only in snapshots and routes: agents' door never sees its output or signals.
 * - Fail closed on privacy: private items and No AI accounts are excluded and purged on revocation.
 * - Honours L1 learning off (rule-based items still show; "Not important" is not learnt),
 *   learning pause (not learnt), Reset (clears all learnt signals) and Undo.
 */
import crypto from 'node:crypto';

import { EVENTS } from '../../contract.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { createAgentFirst } from '../ai/agent-first.mjs';
import {
  buildMissedDigest,
  curateMissedAgentFirst,
  evaluateMissed,
  isExcludedMail,
  isItemPermitted,
  isReminderPermitted,
  publicMissedItem,
} from './missed-engine.mjs';

const MAX_DISMISSED = 500;
const MAX_UNDOS = 50;
const DISMISSED_TTL_MS = 30 * 86_400_000;
const RETRY_COOLDOWN_MS = 10 * 60_000;
/**
 * After a request was answered, the next waits at least this long, whatever changed meanwhile (new mail, lanes of
 * sorted mail). Without it every change during the first sorting run asked again: 24 requests in 16 minutes.
 */
export const MISSED_REFRESH_GAP_MS = 60 * 60_000;
/** After a request that failed or timed out, the next waits this long, longer each time in a row. */
export const MISSED_RETRY_BACKOFF_MS = Object.freeze([10 * 60_000, 30 * 60_000, 2 * 3_600_000]);

const SIGNAL_BUCKETS = Object.freeze([
  ['sender', 'bySender'],
  ['domain', 'byDomain'],
  ['project', 'byProject'],
  ['agent', 'byAgent'],
  ['label', 'byLabel'],
  ['subkind', 'bySubkind'],
]);

const isRecord = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const newUndoId = () => `mnd-${crypto.randomBytes(8).toString('hex')}`;

export function emptyMissedState() {
  return {
    dismissed: {},
    signals: {
      bySender: {},
      byDomain: {},
      byProject: {},
      byAgent: {},
      byLabel: {},
      bySubkind: {},
    },
  };
}

export function normalizeMissedState(raw) {
  const base = emptyMissedState();
  if (!isRecord(raw)) return base;
  if (isRecord(raw.dismissed)) {
    for (const [id, entry] of Object.entries(raw.dismissed)) {
      if (isRecord(entry) && Number.isFinite(entry.at)) {
        base.dismissed[id] = {
          at: entry.at,
          ...(Array.isArray(entry.itemIds) ? { itemIds: entry.itemIds.filter((x) => typeof x === 'string') } : {}),
          ...(typeof entry.sourceId === 'string' && entry.sourceId ? { sourceId: entry.sourceId } : {}),
        };
      }
    }
  }
  if (isRecord(raw.signals)) {
    for (const [, bucket] of SIGNAL_BUCKETS) {
      if (!isRecord(raw.signals[bucket])) continue;
      for (const [k, v] of Object.entries(raw.signals[bucket])) {
        if (typeof k === 'string' && k && Number.isSafeInteger(v) && v > 0) {
          base.signals[bucket][k] = v;
        }
      }
    }
  }
  return base;
}

/**
 * @param {import('../../contract.mjs').ModuleContext & { hasAi?: () => boolean, getAgentFirst?: () => ReturnType<typeof createAgentFirst> | null }} ctx
 * @param {{ saved: any, save: () => Promise<void>, agentFirst?: ReturnType<typeof createAgentFirst>, timeoutMs?: number }} options
 */
export function createMissed(ctx, { saved, save, agentFirst: injectedRunner = null, timeoutMs } = {}) {
  const { store, doors, now, askAi, hasAi, getAgentFirst } = ctx;
  saved.missed = normalizeMissedState(saved.missed);

  /** Latest decorated items observed through `doors.agents` (strictly fail-closed). */
  let observedItems = null;
  /** Local read-only/feedback bridges from sibling modules via `store.events` (zero cross-module imports). */
  let peopleBridge = null;
  let progressBridge = null;
  let ruleOfFn = null;
  /** In-memory agent-curated result for the latest digest hash; cleared on any privacy/state revocation. */
  let curated = null;
  /** Last failed/fallback attempt for a digest hash so `wake()` does not retry in a tight loop on every status read. */
  let attempted = null;
  let inFlight = null;
  let isStopped = false;
  /** When a request last went to the AI, and how many in a row failed since the last answer. In memory only. */
  let lastAskedAt = -Infinity;
  let failuresInRow = 0;

  const localRunner = createAgentFirst({
    now,
    door: doors?.agents,
    store,
    hasAi: typeof hasAi === 'function' ? hasAi : () => false,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
  const runner = () => injectedRunner || getAgentFirst?.() || localRunner;
  const aiAvailable = () => typeof askAi === 'function' && (typeof hasAi !== 'function' || hasAi());
  const clearCurated = () => { curated = null; attempted = null; };

  /** In-memory reversible Undo entries for "Not important" actions. @type {Map<string, any>} */
  const undos = new Map();

  function safeReadRecords(table) {
    try {
      return store?.readRecords ? (store.readRecords(table) || {}) : {};
    } catch {
      return {};
    }
  }

  function readAiFlags(at) {
    const settings = (store?.readRecord ? store.readRecord('ai_state', 'settings') : safeReadRecords('ai_state')?.settings) || {};
    const learningOff = settings.learningOff === true || settings.learningMode === 'off';
    const pause = settings.learningPause;
    const learningPaused = !learningOff && Boolean(pause && (pause.until === null || pause.until > at));
    const labelsOff = settings.labelsOff === true;
    return { learningOff, learningPaused, labelsOff };
  }

  function pruneOldDismissals(at) {
    const entries = Object.entries(saved.missed.dismissed).filter(([, e]) => at - e.at < DISMISSED_TTL_MS);
    if (entries.length > MAX_DISMISSED) {
      entries.sort((a, b) => b[1].at - a[1].at);
      entries.length = MAX_DISMISSED;
    }
    saved.missed.dismissed = Object.fromEntries(entries);
  }

  function purgeRevoked({ itemIds = [], sourceIds = [] } = {}) {
    const revokedItems = new Set(itemIds);
    const revokedSources = new Set(sourceIds);
    const privacy = store?.privacy;
    let changed = false;

    for (const [id, entry] of Object.entries(saved.missed.dismissed)) {
      const badItem = (entry.itemIds || []).some((itemId) => revokedItems.has(itemId) || Boolean(privacy?.isPrivate?.(itemId)));
      const badSource = Boolean(entry.sourceId && (revokedSources.has(entry.sourceId) || (privacy?.isSourceOpen && !privacy.isSourceOpen(entry.sourceId))));
      if (badItem || badSource) {
        delete saved.missed.dismissed[id];
        changed = true;
      }
    }

    if (observedItems) {
      observedItems = observedItems.filter((item) => isItemPermitted(item, { privacy, door: doors?.agents }));
    }

    for (const [undoId, entry] of undos.entries()) {
      const badItem = (entry.itemIds || []).some((itemId) => revokedItems.has(itemId) || Boolean(privacy?.isPrivate?.(itemId)));
      const badSource = Boolean(entry.sourceId && (revokedSources.has(entry.sourceId) || (privacy?.isSourceOpen && !privacy.isSourceOpen(entry.sourceId))));
      if (badItem || badSource) undos.delete(undoId);
    }

    clearCurated();
    if (changed) void save();
    return changed;
  }

  function resetSignals() {
    saved.missed.signals = emptyMissedState().signals;
    clearCurated();
    // Drop undo links to already-cleared learnt signals so Undo cannot subtract into negatives.
    for (const entry of undos.values()) {
      entry.appliedSignals = [];
      entry.peopleSignalId = null;
    }
    void save();
    store?.touch?.();
  }

  function observeItems(items) {
    if (!Array.isArray(items) || !doors?.agents || !store?.privacy) return items;
    // Keep only items that pass the agents' door and privacy gate; never mutate `items`.
    observedItems = items.filter((item) => {
      if (!item || (item.kind !== 'mail' && item.kind !== 'event')) return false;
      return isItemPermitted(item, { privacy: store.privacy, door: doors.agents });
    });
    return items;
  }

  function currentItems() {
    if (observedItems) {
      return observedItems.filter((item) => isItemPermitted(item, { privacy: store?.privacy, door: doors?.agents }));
    }
    try {
      return doors?.agents?.listItems?.([]) || [];
    } catch {
      return [];
    }
  }

  function collectInput(at = now()) {
    pruneOldDismissals(at);
    const { learningOff, labelsOff } = readAiFlags(at);
    const items = currentItems();
    const rawReminders = safeReadRecords('reminders');
    const reminders = Object.values(rawReminders).filter((r) => isRecord(r) && typeof r.title === 'string');
    const rawWork = safeReadRecords('work');
    const work = Object.values(rawWork).filter((w) => isRecord(w) && typeof w.title === 'string' && (w.kind === 'task' || w.kind === 'project'));
    const rawMessages = safeReadRecords('messages');
    const messages = Object.values(rawMessages).filter((m) => isRecord(m) && typeof m.title === 'string' && typeof m.kind === 'string');
    let labels = {};
    if (!labelsOff) {
      if (store?.readRecord) {
        for (const item of items) {
          const entry = store.readRecord('local_labels', item.id);
          if (entry) labels[item.id] = entry;
        }
      } else {
        labels = safeReadRecords('local_labels');
      }
    }
    const folderProjects = progressBridge?.listProjects ? progressBridge.listProjects() : [];
    const remindersOn = store?.choices?.isOn ? store.choices.isOn('reminders') : true;

    return {
      items,
      reminders,
      work,
      folderProjects,
      messages,
      people: peopleBridge,
      labels,
      labelsOff,
      learningOff,
      remindersOn,
      ruleOf: ruleOfFn,
      dismissed: saved.missed.dismissed,
      signals: saved.missed.signals,
      privacy: store.privacy,
      door: doors.agents,
      now: at,
    };
  }

  function evaluateNow(at = now()) {
    if (!store?.privacy || !doors?.agents) return { shown: [], candidates: [] };
    return evaluateMissed(collectInput(at));
  }

  function curatedPickStillValid(candidate, input) {
    if (!candidate || saved.missed.dismissed[candidate.id]) return false;
    if (candidate.kind === 'reminder' && candidate.signature?.reminderId) {
      const rem = (input.reminders || []).find((r) => r?.id === candidate.signature.reminderId);
      if (!rem || rem.doneAt || !isReminderPermitted(rem, { privacy: store.privacy, door: doors.agents })) return false;
    }
    return (candidate.itemIds || []).every((id) => {
      if (store.privacy.isPrivate(id)) return false;
      const raw = doors.agents.getItem(id);
      if (!raw) return false;
      const checkItem = raw.status !== undefined ? raw : { ...raw, status: raw.state?.status };
      if (checkItem.kind === 'mail') return isItemPermitted(checkItem, { privacy: store.privacy, door: doors.agents }) && !isExcludedMail(checkItem);
      if (checkItem.kind === 'event') return isItemPermitted(checkItem, { privacy: store.privacy, door: doors.agents });
      return true;
    });
  }

  async function refresh(at = now(), { force = false } = {}) {
    if (isStopped || !store?.privacy || !doors?.agents) {
      return { shown: [], candidates: [], usedAgent: false, fallback: false, reason: 'stopped', digestHash: '' };
    }
    const input = collectInput(at);
    if (!aiAvailable()) {
      clearCurated();
      const local = evaluateMissed(input);
      return { ...local, usedAgent: false, cached: false, fallback: true, reason: 'absent', digestHash: '' };
    }
    const active = ctx.briefSignal?.();
    const result = await curateMissedAgentFirst(input, {
      askAi: active ? async (job, request) => {
        active.throwIfAborted();
        const signal = request.signal ? AbortSignal.any([active, request.signal]) : active;
        const answer = await askAi(job, { ...request, signal });
        active.throwIfAborted();
        return answer;
      } : askAi,
      agentFirst: runner(),
      store,
      timeoutMs,
      force,
    });
    if (isStopped || active?.aborted) return result;
    if (result.reason === 'agent') {
      lastAskedAt = at;
      failuresInRow = 0;
    } else if (result.reason === 'slow' || result.reason === 'error') {
      lastAskedAt = at;
      failuresInRow += 1;
    }
    if (result.usedAgent) {
      curated = {
        digestHash: result.digestHash,
        shown: result.shown,
        candidates: result.candidates,
        at,
      };
      attempted = null;
      store?.touch?.();
    } else if (result.reason === 'empty') {
      curated = { digestHash: '', shown: [], candidates: [], at };
      attempted = null;
    } else {
      curated = null;
      attempted = { digestHash: result.digestHash || '', at, reason: result.reason || 'error' };
    }
    return result;
  }

  function wake(at = now()) {
    if (isStopped || inFlight || !store?.privacy || !doors?.agents) return null;
    if (!aiAvailable()) return null;
    // At most one request an hour, and back-off after a failure: never a loop.
    const gap = failuresInRow ? MISSED_RETRY_BACKOFF_MS[Math.min(failuresInRow, MISSED_RETRY_BACKOFF_MS.length) - 1] : MISSED_REFRESH_GAP_MS;
    if (at - lastAskedAt < gap) return null;
    const input = collectInput(at);
    const digest = buildMissedDigest({ ...input, store });
    if (!digest.entries.length) return null;
    if (curated && curated.digestHash === digest.digestHash) return null;
    const af = runner();
    if (af.isOverBudget() && af.fallbackFor('missed')?.active) {
      return null;
    }
    if (attempted && attempted.digestHash === digest.digestHash) {
      if ((attempted.reason === 'budget' || attempted.reason === 'off') && af.isOverBudget()) return null;
      if (at - attempted.at < RETRY_COOLDOWN_MS) return null;
    }
    inFlight = refresh(at).catch(() => null).finally(() => { inFlight = null; });
    return inFlight;
  }

  function listFor(door, at = now()) {
    if (door?.name !== 'person') return [];
    if (!store?.privacy || !doors?.agents) return [];
    if (curated && aiAvailable()) {
      const input = collectInput(at);
      const digest = buildMissedDigest({ ...input, store });
      if (curated.digestHash === digest.digestHash) {
        const valid = curated.shown.filter((c) => curatedPickStillValid(c, input));
        if (valid.length === curated.shown.length) {
          return valid.map(publicMissedItem);
        }
      }
    }
    const { shown } = evaluateNow(at);
    return shown.map(publicMissedItem);
  }

  function applySignalDelta(sig, delta) {
    const applied = [];
    for (const [sigKey, bucket] of SIGNAL_BUCKETS) {
      const value = sig?.[sigKey];
      if (typeof value !== 'string' || !value) continue;
      const next = (saved.missed.signals[bucket][value] || 0) + delta;
      if (next > 0) saved.missed.signals[bucket][value] = next;
      else delete saved.missed.signals[bucket][value];
      applied.push([bucket, value]);
    }
    return applied;
  }

  async function dismiss(body) {
    const id = typeof body?.id === 'string' ? body.id.trim() : '';
    if (!id || id.length > 200) throw new CounterphaseError('Choose an item to dismiss.', 'invalid_request');
    const at = now();
    const { candidates } = evaluateNow(at);
    const match = curated?.candidates?.find((c) => c.id === id)
      || candidates.find((c) => c.id === id)
      || null;
    const sig = match?.signature || {};
    const itemIds = match?.itemIds || [];
    const sourceId = typeof sig.sourceId === 'string' ? sig.sourceId : '';

    saved.missed.dismissed[id] = {
      at,
      ...(itemIds.length ? { itemIds } : {}),
      ...(sourceId ? { sourceId } : {}),
    };
    pruneOldDismissals(at);

    const { learningOff, learningPaused } = readAiFlags(at);
    const peopleMode = peopleBridge?.effectiveMode ? peopleBridge.effectiveMode(at)?.mode : 'on';
    const canLearn = !learningOff && !learningPaused && peopleMode === 'on';

    let learnt = false;
    let appliedSignals = [];
    let peopleSignalId = null;

    if (canLearn && match) {
      appliedSignals = applySignalDelta(sig, 1);
      learnt = appliedSignals.length > 0;

      // Feed the local people record when a mail sender is involved (strictly privacy-gated & reversible).
      if (sig.sender && peopleBridge?.recordMissedNotImportant) {
        const res = peopleBridge.recordMissedNotImportant(
          { kind: 'email', address: sig.sender, label: sig.display || sig.sender },
          { at, itemId: sig.itemId, sourceId },
        );
        if (res?.recorded && res.signalId) {
          peopleSignalId = res.signalId;
          learnt = true;
        }
      }
    }

    const undoId = newUndoId();
    undos.set(undoId, {
      id,
      itemIds,
      sourceId,
      appliedSignals,
      peopleSignalId,
      at,
    });
    if (undos.size > MAX_UNDOS) {
      const oldest = undos.keys().next().value;
      if (oldest) undos.delete(oldest);
    }

    clearCurated();
    await save();
    store?.touch?.();
    return { undoId, learnt, missed: listFor(doors.person, at) };
  }

  async function undo(body) {
    const undoId = typeof body?.undoId === 'string' ? body.undoId.trim() : '';
    if (!undoId || !undos.has(undoId)) {
      throw new CounterphaseError('Nothing to put back.', 'conflict');
    }
    const entry = undos.get(undoId);
    undos.delete(undoId);

    delete saved.missed.dismissed[entry.id];
    for (const [bucket, value] of entry.appliedSignals || []) {
      const next = (saved.missed.signals[bucket]?.[value] || 0) - 1;
      if (next > 0) saved.missed.signals[bucket][value] = next;
      else delete saved.missed.signals[bucket][value];
    }
    if (entry.peopleSignalId && peopleBridge?.undoMissedNotImportant) {
      peopleBridge.undoMissedNotImportant(entry.peopleSignalId);
    }

    clearCurated();
    await save();
    store?.touch?.();
    return { restoredId: entry.id, missed: listFor(doors.person, now()) };
  }

  // ---- Event wiring (zero cross-module imports) --------------------------------------------------

  const listeners = {
    'people-changed': (bridge) => { peopleBridge = bridge; },
    'progress-changed': (bridge) => { progressBridge = bridge; },
    [EVENTS.rulesChanged]: ({ ruleOf } = {}) => { ruleOfFn = ruleOf || null; },
    'learning-reset': () => { resetSignals(); },
    'learning-changed': () => { clearCurated(); store?.touch?.(); },
    [EVENTS.madePrivate]: ({ ids = [], basedOn = [] } = {}) => {
      purgeRevoked({ itemIds: [...ids, ...basedOn.map((e) => e.id)] });
    },
    [EVENTS.sourceRemoved]: ({ sourceId, ids = [], kept = [] } = {}) => {
      purgeRevoked({ sourceIds: sourceId ? [sourceId] : [], itemIds: [...ids, ...kept] });
    },
    [EVENTS.choicesChanged]: () => {
      purgeRevoked({});
    },
    [EVENTS.historyCleared]: ({ ids = [] } = {}) => {
      purgeRevoked({ itemIds: ids });
    },
  };

  for (const [name, fn] of Object.entries(listeners)) store?.events?.on?.(name, fn);
  // Ask modules that started before brief (like people/rules) to announce their local bridges.
  store?.events?.emit?.('brief-missed-ready', {});

  return {
    observeItems,
    listFor,
    dismissedMailIds: at => Object.entries(saved.missed.dismissed)
      .filter(([id, entry]) => id.startsWith('mail:') && at - entry.at < DISMISSED_TTL_MS)
      .map(([id]) => id.slice(5)),
    dismiss,
    undo,
    resetSignals,
    evaluateNow,
    refresh,
    wake,
    finished: () => inFlight,
    stop() {
      isStopped = true;
      for (const [name, fn] of Object.entries(listeners)) store?.events?.off?.(name, fn);
      return inFlight ? inFlight.catch(() => {}) : Promise.resolve();
    },
  };
}

/**
 * Pure, resumable catch-up queue over stored items.
 *
 * Starts on the first sync or when the person returns after 48 hours or more. Walks all permitted items in chunks of
 * 200 with no age limit, appends late-imported items to the end while running, ranks scanned unjudged candidates via
 * `catch-up-rank.mjs`, and persists cursor, judged IDs, nomination cursor, and carry so restarts and repeated launches
 * continue cleanly without starting twice.
 */
import { isItemOpenForAgent } from './agent-first.mjs';
import { isItemEligible, nominate, rankTwo } from './catch-up-rank.mjs';
import { forgetInCarry } from './forget.mjs';

export const CATCH_UP_CHUNK_SIZE = 200;
export const CATCH_UP_GAP_MS = 48 * 60 * 60 * 1000;

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const DEFAULT_CARRY = Object.freeze({ bestAllAges: 0, older: 0, uncertain: 0, rotating: 0 });
const fnTokens = new WeakMap();
let nextFnToken = 1;

function tokenForFunction(fn) {
  let token = fnTokens.get(fn);
  if (!token) {
    token = `@fn${nextFnToken++}`;
    fnTokens.set(fn, token);
  }
  return token;
}

function fingerprintCues(cues) {
  if (!isRecord(cues)) return '{}';
  try {
    return JSON.stringify(cues, (_key, value) => {
      if (typeof value === 'function') return tokenForFunction(value);
      if (value instanceof Set) return ['__set__', ...[...value].sort()];
      if (value instanceof Map) return ['__map__', ...value.entries()];
      return value;
    });
  } catch {
    return String(Date.now());
  }
}

function uniqueStrings(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const value of list) {
    if (typeof value === 'string' && value.length > 0 && !seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

function hydrateNominationCursor(raw) {
  if (Number.isInteger(raw) && raw >= 0) {
    return { rotatingIndex: raw, olderTurn: 0 };
  }
  if (isRecord(raw)) {
    return {
      rotatingIndex: Number.isInteger(raw.rotatingIndex) && raw.rotatingIndex >= 0 ? raw.rotatingIndex : 0,
      olderTurn: Number.isInteger(raw.olderTurn) && raw.olderTurn >= 0 ? raw.olderTurn : 0,
    };
  }
  return { rotatingIndex: 0, olderTurn: 0 };
}

function hydrateCarryState(raw) {
  if (Array.isArray(raw)) return uniqueStrings(raw);
  if (isRecord(raw)) {
    const out = {
      bestAllAges: Number.isInteger(raw.bestAllAges) && raw.bestAllAges > 0 ? raw.bestAllAges : 0,
      older: Number.isInteger(raw.older) && raw.older > 0 ? raw.older : 0,
      uncertain: Number.isInteger(raw.uncertain) && raw.uncertain > 0 ? raw.uncertain : 0,
      rotating: Number.isInteger(raw.rotating) && raw.rotating > 0 ? raw.rotating : 0,
    };
    for (const [key, val] of Object.entries(raw)) {
      if (key in out) continue;
      if (Array.isArray(val)) out[key] = uniqueStrings(val);
      else if (typeof val === 'string' && val.length > 0) out[key] = val;
      else if (isRecord(val)) out[key] = structuredClone(val);
    }
    return out;
  }
  return { ...DEFAULT_CARRY };
}

function cloneCarry(carry) {
  if (Array.isArray(carry)) return [...carry];
  if (isRecord(carry)) return structuredClone(carry);
  return { ...DEFAULT_CARRY };
}

function carryEquals(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Checks whether an item may enter or leave the catch-up queue.
 * Excludes private, No AI, note, and hidden items with no age limit.
 */
export function isItemEligibleForCatchUp(item, isAllowed) {
  if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) return false;
  if (!isItemOpenForAgent(item)) return false;
  if (item.hidden || item.hiddenBy || item.state?.status === 'hidden') return false;
  if (typeof isAllowed === 'function' && !isAllowed(item)) return false;
  return true;
}

function hydrateState(raw) {
  const src = isRecord(raw) ? raw : {};
  const queue = uniqueStrings(src.queue);
  const judgedIds = uniqueStrings(src.judgedIds);
  const rawCursor = Number.isInteger(src.cursor) && src.cursor >= 0 ? src.cursor : 0;
  const cursor = Math.min(rawCursor, queue.length);
  const scanCursor = Number.isInteger(src.scanCursor) && src.scanCursor >= 0 ? src.scanCursor : 0;
  const lastScannedId = typeof src.lastScannedId === 'string' && src.lastScannedId.length > 0 ? src.lastScannedId : null;
  const lastSeenAt = Number.isFinite(src.lastSeenAt) ? src.lastSeenAt : null;
  const hasSynced = Boolean(src.hasSynced) || lastSeenAt !== null;
  const startedAt = Number.isFinite(src.startedAt) ? src.startedAt : null;
  const active = Boolean(src.active);
  const nominationCursor = hydrateNominationCursor(src.nominationCursor);
  const carry = hydrateCarryState(src.carry);
  return {
    active,
    cursor,
    scanCursor,
    lastScannedId,
    queue,
    judgedIds,
    lastSeenAt,
    hasSynced,
    startedAt,
    nominationCursor,
    carry,
  };
}

/**
 * Creates a pure catch-up queue backed by injected item listing, permission gate, cues provider, and state load/save callbacks.
 *
 * @param {{
 *   items: () => any[],
 *   isAllowed?: (item: any) => boolean,
 *   cues?: (() => any) | any,
 *   load?: () => any,
 *   save?: (state: any) => void,
 *   now?: () => number,
 *   chunkSize?: number,
 *   gapMs?: number,
 * }} options
 */
export function createCatchUp({
  items,
  isAllowed = () => true,
  cues = () => ({}),
  load = () => null,
  save = () => {},
  now = Date.now,
  chunkSize = CATCH_UP_CHUNK_SIZE,
  gapMs = CATCH_UP_GAP_MS,
}) {
  const state = hydrateState(load());
  const queueSet = new Set(state.queue);
  const judgedSet = new Set(state.judgedIds);
  let rankCache = null;

  function readItems() {
    const list = items?.();
    return Array.isArray(list) ? list : [];
  }

  function readCues() {
    const resolved = typeof cues === 'function' ? cues() : cues;
    return isRecord(resolved) ? resolved : {};
  }

  function snapshot() {
    return {
      active: state.active,
      cursor: state.cursor,
      scanCursor: state.scanCursor,
      lastScannedId: state.lastScannedId,
      queue: [...state.queue],
      judgedIds: [...judgedSet],
      lastSeenAt: state.lastSeenAt,
      hasSynced: state.hasSynced,
      startedAt: state.startedAt,
      nominationCursor: { ...state.nominationCursor },
      carry: cloneCarry(state.carry),
    };
  }

  function persist() {
    state.judgedIds = [...judgedSet];
    save(snapshot());
  }

  /**
   * Aligns scanCursor when the underlying item list shrank or shifted before scanning the next 200-item chunk.
   * Deduplication via `queueSet` and `judgedSet` guarantees existing entries are never doubled and late imports
   * are appended to the end of `state.queue`.
   */
  function syncScanPosition(allItems) {
    if (state.scanCursor === 0) return false;
    if (state.scanCursor > allItems.length) {
      state.scanCursor = 0;
      state.lastScannedId = null;
      return true;
    }
    if (state.lastScannedId !== null && allItems[state.scanCursor - 1]?.id !== state.lastScannedId) {
      state.scanCursor = 0;
      state.lastScannedId = null;
      return true;
    }
    return false;
  }

  /** Scans up to `chunkSize` (200) stored items in sync order and appends newly eligible IDs to the queue. */
  function scanOneChunk(allItems) {
    syncScanPosition(allItems);
    if (state.scanCursor >= allItems.length) return false;
    const end = Math.min(allItems.length, state.scanCursor + chunkSize);
    for (let i = state.scanCursor; i < end; i += 1) {
      const item = allItems[i];
      if (!item || typeof item.id !== 'string' || !item.id) continue;
      if (queueSet.has(item.id) || judgedSet.has(item.id)) continue;
      if (!isItemEligibleForCatchUp(item, isAllowed)) continue;
      state.queue.push(item.id);
      queueSet.add(item.id);
    }
    state.scanCursor = end;
    const lastItem = end > 0 ? allItems[end - 1] : null;
    state.lastScannedId = lastItem && isItemEligibleForCatchUp(lastItem, isAllowed) ? lastItem.id : null;
    return true;
  }

  /** Advances cursor past any contiguous prefix of judged, gone, or disallowed entries. */
  function advanceCursor(byId) {
    const before = state.cursor;
    while (state.cursor < state.queue.length) {
      const id = state.queue[state.cursor];
      if (judgedSet.has(id)) {
        state.cursor += 1;
        continue;
      }
      if (byId) {
        const item = byId.get(id);
        if (!item || !isItemEligibleForCatchUp(item, isAllowed)) {
          state.cursor += 1;
          continue;
        }
      }
      break;
    }
    return state.cursor !== before;
  }

  function collectScannedCandidates(byId) {
    const candidates = [];
    for (let i = state.cursor; i < state.queue.length; i += 1) {
      const id = state.queue[i];
      if (judgedSet.has(id)) continue;
      const item = byId.get(id);
      if (!item || !isItemEligibleForCatchUp(item, isAllowed)) continue;
      candidates.push(item);
    }
    return candidates;
  }

  function getRanked(candidates, resolvedCues, effectiveCues, at) {
    if (candidates.length === 0) return { byRelevance: [], withFreshness: [] };
    const candidateSig = candidates
      .map((item) => `${item.id}:${item.pinned ? 1 : 0}:${item.alwaysShow ? 1 : 0}`)
      .join('\0');
    const cacheKey = `${candidateSig}\n${fingerprintCues(resolvedCues)}`;
    if (rankCache && rankCache.key === cacheKey) {
      return rankCache.ranked;
    }
    const ranked = rankTwo(candidates, effectiveCues, at);
    rankCache = { key: cacheKey, ranked };
    return ranked;
  }

  /**
   * Starts catch-up on the first sync or when returning after `gapMs` (48h) or more.
   * Calling while already active resumes at the saved cursor unless an explicit retry requests a rescan.
   */
  function start({ at = now(), force = false, restartScan = false } = {}) {
    const allItems = readItems();
    if (state.active && !restartScan) {
      state.lastSeenAt = at;
      scanOneChunk(allItems);
      persist();
      return { started: false, active: state.active, resumed: true };
    }

    const isFirstSync = !state.hasSynced;
    if (isFirstSync && allItems.length === 0 && !force) {
      return { started: false, active: false, resumed: false };
    }

    const returnedAfterGap = state.lastSeenAt !== null && at - state.lastSeenAt >= gapMs;
    state.hasSynced = true;
    state.lastSeenAt = at;

    if (!isFirstSync && !returnedAfterGap && !force) {
      persist();
      return { started: false, active: false, resumed: false };
    }

    state.active = true;
    state.cursor = 0;
    state.scanCursor = 0;
    state.lastScannedId = null;
    state.queue = [];
    queueSet.clear();
    state.carry = { ...DEFAULT_CARRY };
    state.startedAt = at;
    rankCache = null;

    while (state.queue.length === 0 && scanOneChunk(allItems)) {
      // Walk in chunks of 200 until at least one eligible item is queued or all items are scanned.
    }
    if (state.queue.length === 0 && state.scanCursor >= allItems.length) {
      state.active = false;
    }
    persist();
    return { started: state.active, active: state.active, resumed: false };
  }

  /**
   * Called when new items are imported. Triggers the first sync if none has occurred yet;
   * while a catch-up run is active, appends newly imported eligible items to the end of the queue.
   */
  function onItemsAdded({ at = now() } = {}) {
    if (!state.hasSynced) return start({ at });
    if (!state.active) return { started: false, active: false, resumed: false };
    const allItems = readItems();
    let changed = false;
    while (scanOneChunk(allItems)) {
      changed = true;
      if (state.scanCursor >= allItems.length) break;
    }
    if (changed) persist();
    return { started: false, active: state.active, resumed: true };
  }

  /**
   * Returns up to `max` unjudged, permitted candidate items in nomination order, filling any rest from `byRelevance`.
   * Does not mark returned items as judged until `judged(ids)` is called.
   */
  function next(max = 8, ready = () => true) {
    if (!state.active || max <= 0) return [];
    const allItems = readItems();
    const byId = new Map();
    for (const item of allItems) {
      if (item && typeof item.id === 'string' && item.id) byId.set(item.id, item);
    }

    let changed = advanceCursor(byId);
    let candidates = collectScannedCandidates(byId);

    while (candidates.length < max && scanOneChunk(allItems)) {
      changed = true;
      candidates = collectScannedCandidates(byId);
    }

    const at = now();
    const resolvedCues = readCues();
    const effectiveCues = resolvedCues.isAllowed ? resolvedCues : { ...resolvedCues, isAllowed };
    let ranked = getRanked(candidates, resolvedCues, effectiveCues, at);

    while (ranked.byRelevance.length < max && scanOneChunk(allItems)) {
      changed = true;
      candidates = collectScannedCandidates(byId);
      ranked = getRanked(candidates, resolvedCues, effectiveCues, at);
    }

    const picked = [];
    const pickedIds = new Set();

    if (ranked.byRelevance.length > 0) {
      const nominated = nominate(ranked, {
        places: max,
        cursor: state.nominationCursor,
        carry: state.carry,
        cues: effectiveCues,
        now: at,
      });

      const nextNominationCursor = hydrateNominationCursor(nominated.cursor);
      const nextCarry = hydrateCarryState(nominated.carry);
      if (
        nextNominationCursor.rotatingIndex !== state.nominationCursor.rotatingIndex
        || nextNominationCursor.olderTurn !== state.nominationCursor.olderTurn
        || !carryEquals(nextCarry, state.carry)
      ) {
        state.nominationCursor = nextNominationCursor;
        state.carry = nextCarry;
        changed = true;
      }

      for (const id of nominated.ids) {
        if (picked.length >= max) break;
        if (pickedIds.has(id) || judgedSet.has(id) || !ready(id)) continue;
        const item = byId.get(id);
        if (!item || !isItemEligibleForCatchUp(item, isAllowed) || !isItemEligible(item, effectiveCues, at)) continue;
        pickedIds.add(id);
        picked.push(item);
      }

      if (picked.length < max) {
        for (const entry of ranked.byRelevance) {
          if (picked.length >= max) break;
          const id = entry.id;
          if (pickedIds.has(id) || judgedSet.has(id) || !ready(id)) continue;
          const item = byId.get(id);
          if (!item || !isItemEligibleForCatchUp(item, isAllowed) || !isItemEligible(item, effectiveCues, at)) continue;
          pickedIds.add(id);
          picked.push(item);
        }
      }
    }

    if (picked.length === 0 && state.scanCursor >= allItems.length && !ranked.byRelevance.some(({ id }) => !ready(id))) {
      state.cursor = state.queue.length;
      state.active = false;
      changed = true;
    }
    if (changed) persist();
    return picked;
  }

  /**
   * Marks only the IDs actually covered by an answer as judged.
   * Uncovered items from a partial answer stay in the queue for later calls.
   */
  function judged(ids) {
    let changed = false;
    let newlyJudged = 0;
    const newlyJudgedInQueue = new Set();
    for (const id of ids || []) {
      if (typeof id !== 'string' || !id || judgedSet.has(id)) continue;
      judgedSet.add(id);
      if (queueSet.has(id)) newlyJudgedInQueue.add(id);
      newlyJudged += 1;
      changed = true;
    }
    // Keep judged items partitioned before `cursor` so queue progress stays aligned even when nominated out of sync order.
    if (newlyJudgedInQueue.size > 0 && state.cursor < state.queue.length) {
      const front = [];
      const rest = [];
      for (let i = state.cursor; i < state.queue.length; i += 1) {
        const id = state.queue[i];
        if (newlyJudgedInQueue.has(id)) front.push(id);
        else rest.push(id);
      }
      if (front.length > 0) {
        state.queue.splice(state.cursor, state.queue.length - state.cursor, ...front, ...rest);
      }
    }
    if (advanceCursor(null)) changed = true;

    if (state.active && state.cursor >= state.queue.length) {
      const allItems = readItems();
      const byId = new Map();
      for (const item of allItems) {
        if (item && typeof item.id === 'string' && item.id) byId.set(item.id, item);
      }
      while (state.cursor >= state.queue.length && scanOneChunk(allItems)) {
        changed = true;
        advanceCursor(byId);
      }
      if (state.cursor >= state.queue.length && state.scanCursor >= allItems.length) {
        state.active = false;
        changed = true;
      }
    }

    if (changed) persist();
    return { judgedCount: newlyJudged, active: state.active, cursor: state.cursor };
  }

  /**
   * Removes gone or private item IDs from live catch-up state (`queue`, `judgedIds`, `lastScannedId`, `carry`),
   * keeping `cursor` and `scanCursor` consistent and persisting if anything changed.
   * @param {(id: string) => boolean} isGone
   */
  function forget(isGone) {
    if (typeof isGone !== 'function') return false;
    let changed = false;
    let removedBeforeCursor = 0;
    const nextQueue = [];
    for (let i = 0; i < state.queue.length; i += 1) {
      const id = state.queue[i];
      if (isGone(id)) {
        queueSet.delete(id);
        if (i < state.cursor) removedBeforeCursor += 1;
        changed = true;
      } else {
        nextQueue.push(id);
      }
    }
    if (changed) {
      state.queue = nextQueue;
      state.cursor = Math.max(0, Math.min(state.cursor - removedBeforeCursor, nextQueue.length));
    }
    for (const id of [...judgedSet]) {
      if (isGone(id)) {
        judgedSet.delete(id);
        changed = true;
      }
    }
    if (state.lastScannedId !== null && isGone(state.lastScannedId)) {
      state.lastScannedId = null;
      state.scanCursor = 0;
      changed = true;
    }
    const cleanedCarry = forgetInCarry(state.carry, isGone);
    if (cleanedCarry.changed) {
      state.carry = cleanedCarry.value;
      changed = true;
    }
    rankCache = null;
    if (changed) persist();
    return changed;
  }

  function hasWork() {
    if (!state.active) return false;
    const allItems = readItems();
    const byId = new Map();
    for (const item of allItems) {
      if (item && typeof item.id === 'string' && item.id) byId.set(item.id, item);
    }

    let changed = advanceCursor(byId);
    let candidates = collectScannedCandidates(byId);
    while (candidates.length === 0 && scanOneChunk(allItems)) {
      changed = true;
      candidates = collectScannedCandidates(byId);
    }

    const at = now();
    const resolvedCues = readCues();
    const effectiveCues = resolvedCues.isAllowed ? resolvedCues : { ...resolvedCues, isAllowed };
    let ranked = getRanked(candidates, resolvedCues, effectiveCues, at);

    while (ranked.byRelevance.length === 0 && scanOneChunk(allItems)) {
      changed = true;
      candidates = collectScannedCandidates(byId);
      ranked = getRanked(candidates, resolvedCues, effectiveCues, at);
    }

    if (ranked.byRelevance.length === 0 && state.scanCursor >= allItems.length) {
      state.cursor = state.queue.length;
      state.active = false;
      changed = true;
    }
    if (changed) persist();
    return ranked.byRelevance.length > 0;
  }

  return {
    start,
    onSync: start,
    onItemsAdded,
    next,
    judged,
    forget,
    hasWork,
    isActive: () => state.active,
    snapshot,
  };
}

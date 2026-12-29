/**
 * Local marks and cached model answers on parcel trackers (`tracker_state`).
 * Port of CounterphaseStore/TrackerStateStore.swift. Nothing here touches a mailbox.
 */
import crypto from 'node:crypto';

export const Namespace = Object.freeze({
  sender: (domain) => `sender|${domain}`,
  verdict: (key) => `model|${key}`,
  name: (key) => `name|${key}`,
  rename: (key) => `rename|${key}`,
  agent: (msgId) => `agent|${msgId}`,
});

const MAX_UNDOS = 25;
const CACHE_FLUSH_MS = 5000;
const MAX_RETRY_BACKOFF_MS = 60_000;
const isRebuildableKey = (key) => /^(?:agent|model|name)\|/.test(key);

/**
 * Open the local tracker state store backed by SQLite `tracker_state` (or in-memory when no store is passed).
 * @param {{ store?: any, now?: () => number, onChange?: () => void, onError?: (err: any) => void, flushMs?: number }} [options]
 */
export function openTrackerStateStore({
  store = null,
  now = Date.now,
  onChange = () => {},
  onError = (err) => console.warn(`Counterphase tracker cache write failed: ${err?.code || err?.message || err}`),
  flushMs = CACHE_FLUSH_MS,
} = {}) {
  /** @type {Record<string, { state: string, at: number, meta?: any }>} */
  let records = store?.readRecords ? { ...(store.readRecords('tracker_state') || {}) } : {};
  /** @type {Array<{ id: string, label: string, entries: Array<{ key: string, previous: { state: string, at: number, meta?: any } | null }> }>} */
  const undos = [];
  let dirty = false;
  let flushTimer = null;
  let retryFailures = 0;

  function writeDisk() {
    clearTimeout(flushTimer);
    flushTimer = null;
    if (store?.saveRecords) {
      store.saveRecords({ tracker_state: records });
    }
    dirty = false;
    retryFailures = 0;
  }

  function scheduleFlush(delayMs = flushMs) {
    if (!store?.saveRecords || flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      if (!dirty) return;
      try {
        writeDisk();
      } catch (err) {
        retryFailures += 1;
        try { onError(err); } catch {}
        const base = Math.max(10, flushMs);
        const backoff = Math.min(MAX_RETRY_BACKOFF_MS, base * (2 ** Math.min(retryFailures - 1, 6)));
        scheduleFlush(backoff);
      }
    }, delayMs);
    flushTimer.unref?.();
  }

  function persist() {
    dirty = true;
    writeDisk();
    onChange();
  }

  function persistSoon() {
    dirty = true;
    onChange();
    scheduleFlush(flushMs);
  }

  function flush({ throwOnError = false } = {}) {
    clearTimeout(flushTimer);
    flushTimer = null;
    if (!dirty) return true;
    try {
      writeDisk();
      return true;
    } catch (err) {
      if (throwOnError) throw err;
      retryFailures += 1;
      try { onError(err); } catch {}
      return false;
    }
  }

  const stampSec = () => Math.floor(now() / 1000);

  function all() {
    return { ...records };
  }

  function get(key) {
    return Object.hasOwn(records, key) ? records[key] : null;
  }

  function state(key) {
    return get(key)?.state ?? null;
  }

  function set(key, value, at = stampSec(), meta = undefined) {
    records = { ...records, [key]: { state: String(value), at, ...(meta !== undefined ? { meta } : {}) } };
    if (isRebuildableKey(key)) persistSoon();
    else persist();
  }

  function remove(key) {
    if (!Object.hasOwn(records, key)) return;
    const next = { ...records };
    delete next[key];
    records = next;
    persist();
  }

  /** Apply one or more reversible user mark changes and push an Undo entry. */
  function applyMarked(changes, label) {
    const entries = changes.map(({ key }) => ({
      key,
      previous: Object.hasOwn(records, key) ? { ...records[key] } : null,
    }));
    const next = { ...records };
    const at = stampSec();
    for (const { key, state: nextState, meta } of changes) {
      if (nextState === null || nextState === undefined) {
        delete next[key];
      } else {
        next[key] = { state: String(nextState), at, ...(meta !== undefined ? { meta } : {}) };
      }
    }
    records = next;
    const undo = { id: `trk-${crypto.randomBytes(6).toString('hex')}`, label, entries };
    undos.push(undo);
    if (undos.length > MAX_UNDOS) undos.shift();
    persist();
    return { id: undo.id, label: undo.label };
  }

  function lastUndo() {
    const top = undos[undos.length - 1];
    return top ? { id: top.id, label: top.label } : null;
  }

  function undo(id = '') {
    if (!undos.length) return null;
    const idx = id ? undos.findIndex((u) => u.id === id) : undos.length - 1;
    if (idx < 0) return null;
    const [entry] = undos.splice(idx, 1);
    const next = { ...records };
    for (const item of entry.entries) {
      if (item.previous) next[item.key] = { ...item.previous };
      else delete next[item.key];
    }
    records = next;
    persist();
    return { id: entry.id, label: entry.label };
  }

  /**
   * Purge cached agent-derived extractions/verdicts/names for revoked items or closed accounts.
   * Never drops the person's own manual marks (received/hidden/rename/sender).
   */
  function purgeAgentFor({ itemIds = [], sourceIds = [], isRevoked = null } = {}) {
    const idSet = new Set(itemIds);
    const sourceSet = new Set(sourceIds);
    const next = { ...records };
    let changed = false;

    for (const [key, entry] of Object.entries(next)) {
      if (key.startsWith('agent|')) {
        const msgId = key.slice(6);
        const src = entry?.meta?.sourceId || '';
        if (idSet.has(msgId) || (src && sourceSet.has(src)) || (isRevoked && isRevoked(msgId, src))) {
          delete next[key];
          changed = true;
        }
      } else if (key.startsWith('model|') || key.startsWith('name|')) {
        const msgId = entry?.meta?.msgId || '';
        const src = entry?.meta?.sourceId || '';
        if ((msgId && idSet.has(msgId)) || (src && sourceSet.has(src)) || (isRevoked && isRevoked(msgId, src))) {
          delete next[key];
          changed = true;
        }
      }
    }

    if (changed) {
      records = next;
      persist();
    }
    return changed;
  }

  return {
    all,
    hasAgentData: () => Object.keys(records).some((key) => /^(agent|model|name)\|/.test(key)),
    get,
    state,
    set,
    remove,
    applyMarked,
    lastUndo,
    undo,
    purgeAgentFor,
    flush,
  };
}

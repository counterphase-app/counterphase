/**
 * Watches chosen project folders for STATUS.md changes.
 * Uses fs.watch plus a lightweight stat-based fallback poll so changes show within 2 seconds
 * even when atomic renames or missing folders occur.
 */
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { readProject, STATUS_FILE } from './reader.mjs';

const DEBOUNCE_MS = 80;
const POLL_MS = 1000;
const ACTIVITY_POLL_MS = 30_000;
const WAIT_TIMEOUT_MS = 25_000;

/**
 * @param {{
 *   now?: () => number,
 *   pollMs?: number,
 *   activityPollMs?: number,
 *   activityStaleMs?: number,
 *   waitTimeoutMs?: number,
 *   onChange?: () => void,
 * }} [options]
 */
export function createProgressWatcher({
  now = Date.now,
  pollMs = POLL_MS,
  activityPollMs = ACTIVITY_POLL_MS,
  activityStaleMs,
  waitTimeoutMs = WAIT_TIMEOUT_MS,
  onChange = () => {},
} = {}) {
  /** @type {Map<string, { id: string, folder: string, watcher: fsSync.FSWatcher | null, debounce: any, reading: Promise<void> | null, queued: boolean, project: any, entryTimes: Map<string, number>, sig: string, lastActivityCheckAt: number }>} */
  const entries = new Map();
  /** @type {Set<{ after: number, resolve: (seq: number) => void, timer: any }>} */
  const waiters = new Set();
  let seq = 0;
  let checkedAt = 0;
  let pollTimer = null;
  let active = false;

  function bump() {
    seq += 1;
    checkedAt = now();
    for (const waiter of [...waiters]) {
      if (seq > waiter.after) {
        clearTimeout(waiter.timer);
        waiters.delete(waiter);
        waiter.resolve(seq);
      }
    }
    onChange();
  }

  function sameProject(a, b) {
    if (!a || !b) return false;
    return JSON.stringify(a) === JSON.stringify(b);
  }

  async function statSig(folder) {
    try {
      const stat = await fs.lstat(path.join(folder, STATUS_FILE));
      return `${stat.ino}:${stat.size}:${Math.round(stat.mtimeMs)}:${stat.isSymbolicLink() ? 'L' : stat.isFile() ? 'F' : 'O'}`;
    } catch (err) {
      return `err:${err?.code || 'unknown'}`;
    }
  }

  async function refreshEntry(entry, force = false) {
    if (entry.reading) {
      entry.queued = true;
      return entry.reading;
    }
    entry.reading = (async () => {
      do {
        entry.queued = false;
        const sig = await statSig(entry.folder);
        const activityDue = now() - (entry.lastActivityCheckAt || 0) >= activityPollMs;
        if (!force && !activityDue && sig === entry.sig && entry.project && !entry.project.issue) continue;
        entry.sig = sig;
        entry.lastActivityCheckAt = now();
        const result = await readProject({
          id: entry.id,
          folder: entry.folder,
          previous: entry.project,
          entryTimes: entry.entryTimes,
          now,
          ...(Number.isFinite(activityStaleMs) ? { activityStaleMs } : {}),
        });
        entry.entryTimes = result.entryTimes;
        const changed = !sameProject(entry.project, result.project);
        entry.project = result.project;
        checkedAt = now();
        if (changed) bump();
      } while (entry.queued && entries.has(entry.id));
    })().finally(() => {
      entry.reading = null;
    });
    return entry.reading;
  }

  function scheduleEntry(entry) {
    if (!active || !entries.has(entry.id)) return;
    clearTimeout(entry.debounce);
    entry.debounce = setTimeout(() => {
      void refreshEntry(entry, true);
    }, DEBOUNCE_MS);
  }

  function attachWatch(entry) {
    if (entry.watcher || !active) return;
    try {
      const watcher = fsSync.watch(entry.folder, { persistent: false }, (_event, filename) => {
        if (!filename || filename === STATUS_FILE || String(filename).startsWith(STATUS_FILE)) {
          scheduleEntry(entry);
        }
      });
      watcher.on('error', () => {
        try { watcher.close(); } catch {}
        if (entry.watcher === watcher) entry.watcher = null;
      });
      entry.watcher = watcher;
    } catch {
      entry.watcher = null;
    }
  }

  function closeEntry(entry) {
    clearTimeout(entry.debounce);
    if (entry.watcher) {
      try { entry.watcher.close(); } catch {}
      entry.watcher = null;
    }
  }

  async function pollTick() {
    if (!active) return;
    await Promise.all([...entries.values()].map(async (entry) => {
      if (!entry.watcher) attachWatch(entry);
      await refreshEntry(entry, false);
    }));
  }

  function startPolling() {
    if (pollTimer || !active) return;
    pollTimer = setInterval(() => {
      void pollTick();
    }, pollMs);
    pollTimer.unref?.();
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  return {
    get seq() { return seq; },
    get checkedAt() { return checkedAt; },

    /** Syncs the watched folder list and reads any new folders immediately. */
    async sync(folders, isOn) {
      active = Boolean(isOn);
      if (!active) {
        stopPolling();
        for (const entry of entries.values()) closeEntry(entry);
        return;
      }
      const wanted = new Map(folders.map((one) => [one.id, one]));
      let removed = false;
      for (const [id, entry] of entries) {
        if (!wanted.has(id) || wanted.get(id).folder !== entry.folder) {
          closeEntry(entry);
          entries.delete(id);
          removed = true;
        }
      }
      const added = [];
      for (const { id, folder } of folders) {
        let entry = entries.get(id);
        if (!entry) {
          entry = { id, folder, watcher: null, debounce: null, reading: null, queued: false, project: null, entryTimes: new Map(), sig: '', lastActivityCheckAt: 0 };
          entries.set(id, entry);
          added.push(entry);
        }
        attachWatch(entry);
      }
      if (entries.size > 0) startPolling();
      else stopPolling();

      if (added.length > 0) {
        await Promise.all(added.map((entry) => refreshEntry(entry, true)));
      } else if (removed) {
        bump();
      }
    },

    /** Re-reads all watched folders immediately. */
    async refreshAll() {
      if (!active) return;
      await Promise.all([...entries.values()].map((entry) => refreshEntry(entry, true)));
      checkedAt = now();
    },

    /** Returns projects in the order of `folders`. */
    list(folders) {
      return folders.map(({ id }) => entries.get(id)?.project).filter(Boolean);
    },

    /** Waits until seq > after, or returns current seq after timeout / stop. */
    wait(after) {
      const target = Number.isFinite(after) ? after : 0;
      if (seq > target) return Promise.resolve(seq);
      return new Promise((resolve) => {
        const waiter = { after: target, resolve, timer: null };
        waiter.timer = setTimeout(() => {
          waiters.delete(waiter);
          resolve(seq);
        }, waitTimeoutMs);
        waiter.timer.unref?.();
        waiters.add(waiter);
      });
    },

    async stop() {
      active = false;
      stopPolling();
      for (const entry of entries.values()) closeEntry(entry);
      entries.clear();
      for (const waiter of [...waiters]) {
        clearTimeout(waiter.timer);
        waiters.delete(waiter);
        waiter.resolve(seq);
      }
    },
  };
}

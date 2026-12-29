import { createProof } from './proof.mjs';
import { sourceId } from './records.mjs';

const KNOWN_STATUSES = new Set([
  'queued', 'preparing', 'starting', 'running', 'waiting',
  'completed', 'failed', 'cancelled', 'aborted', 'interrupted',
  'error', 'stopped', 'idle', 'unknown',
]);

const ISO_UTC = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year, month) {
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return days[month - 1];
}

const MAX_UTC_MS = 8_640_000_000_000_000;

/**
 * Converts valid UTC epoch milliseconds or strict ISO 8601 UTC text to epoch
 * milliseconds. Anything else (including normalising date strings such as
 * 2026-02-30) becomes null.
 */
function toEpochMs(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 && value <= MAX_UTC_MS ? value : null;
  }
  if (typeof value !== 'string') return null;

  const match = ISO_UTC.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fraction = match[7] === undefined ? '' : match[7];
  const ms = Number((fraction + '000').slice(0, 3));

  if (month < 1 || month > 12) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;

  // Build the instant through a year-2000 anchor, then set the year literally:
  // Date.UTC(year, ...) maps years 0–99 to 1900+year, which would corrupt
  // otherwise-valid ISO UTC timestamps such as 0099-01-01T00:00:00Z.
  const anchored = new Date(Date.UTC(2000, month - 1, day, hour, minute, second, ms));
  anchored.setUTCFullYear(year);
  return anchored.getTime();
}

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validHostId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[\0/\\]/.test(value);
}

/**
 * Stable opaque identity for one T3 thread. `projectId` here means the T3
 * container project, not a Counterphase product project.
 */
export function threadKey(hostId, environmentId, projectId, threadId) {
  return sourceId('t3', hostId, 'thread', JSON.stringify([environmentId, projectId, threadId]));
}

function deepCopyGrant(grant) {
  return {
    ...grant,
    roots: Array.isArray(grant.roots) ? grant.roots.slice() : grant.roots,
    gaps: Array.isArray(grant.gaps) ? grant.gaps.slice() : grant.gaps,
    approvedThreads: grant.approvedThreads instanceof Map
      ? new Map([...grant.approvedThreads].map(([id, pair]) => [
        id,
        isObjectLike(pair) ? { ...pair } : pair,
      ]))
      : grant.approvedThreads,
  };
}

function cloneCoverage(state) {
  if (!isObjectLike(state)) return state;
  return { ...state, gaps: Array.isArray(state.gaps) ? state.gaps.slice() : [] };
}

/**
 * Creates a read-only T3 metadata adapter. Each instance owns one private
 * scan; `begin` clears and starts a scan, `step` pages through the configured
 * proof source, and `revoke` clears everything until the next `begin`.
 *
 * @param {{ now?: () => number, proof?: any }} [options]
 */
export function createMetadata({ now, proof = createProof({ now }) } = {}) {
  let snapshot = null;
  let token = null;
  let rows = [];
  let finished = null;
  let stoppedCoverage = null;

  function internalize(entry) {
    if (!isObjectLike(entry)) return null;
    if (typeof entry.environmentId !== 'string' || entry.environmentId !== snapshot.environmentId) return null;
    if (typeof entry.projectId !== 'string' || entry.projectId !== snapshot.projectId) return null;
    if (typeof entry.threadId !== 'string' || entry.threadId.length === 0) return null;
    if (!snapshot.approvedThreads.has(entry.threadId)) return null;

    const status = typeof entry.status === 'string' && KNOWN_STATUSES.has(entry.status)
      ? entry.status
      : 'unknown';
    const parentId = typeof entry.parentId === 'string' && entry.parentId.length > 0
      ? entry.parentId
      : null;

    return {
      key: threadKey(snapshot.hostId, entry.environmentId, entry.projectId, entry.threadId),
      environmentId: entry.environmentId,
      t3ProjectId: entry.projectId,
      threadId: entry.threadId,
      status,
      updatedAt: toEpochMs(entry.updatedAt),
      settledAt: toEpochMs(entry.settledAt),
      archivedAt: toEpochMs(entry.archivedAt),
      completedAt: toEpochMs(entry.completedAt),
      parentId,
    };
  }

  function sameFacts(a, b) {
    return a.status === b.status
      && a.parentId === b.parentId
      && a.settledAt === b.settledAt
      && a.archivedAt === b.archivedAt
      && a.completedAt === b.completedAt;
  }

  function conflict(row, updatedAt) {
    return {
      ...row,
      status: 'unknown',
      parentId: null,
      updatedAt,
      settledAt: null,
      archivedAt: null,
      completedAt: null,
    };
  }

  function merge(existing, incoming) {
    const a = existing.updatedAt;
    const b = incoming.updatedAt;

    // Equal timestamps (including both-null): identical rows keep their facts,
    // genuinely different rows at the same time stay unknown regardless of the
    // arrival order, including a third repeat of one side of the conflict.
    if (a === b) {
      return sameFacts(existing, incoming) ? existing : conflict(existing, a);
    }
    if (a === null) return incoming;
    if (b === null) return existing;
    return a > b ? existing : incoming;
  }

  function finalize(staged) {
    const byKey = new Map();
    for (const row of staged) {
      const existing = byKey.get(row.key);
      byKey.set(row.key, existing ? merge(existing, row) : row);
    }

    const byThreadId = new Map();
    for (const row of byKey.values()) byThreadId.set(row.threadId, row);

    const out = [];
    for (const row of byKey.values()) {
      let parentKey = null;
      const parentId = row.parentId;
      if (
        typeof parentId === 'string'
        && parentId.length > 0
        && parentId !== row.threadId
        && snapshot.approvedThreads.has(parentId)
      ) {
        const parent = byThreadId.get(parentId);
        if (parent) parentKey = parent.key;
      }

      out.push({
        key: row.key,
        parentKey,
        environmentId: row.environmentId,
        t3ProjectId: row.t3ProjectId,
        threadId: row.threadId,
        status: row.status,
        updatedAt: row.updatedAt,
        settledAt: row.settledAt,
        archivedAt: row.archivedAt,
        completedAt: row.completedAt,
      });
    }

    out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return out;
  }

  function cloneStep(out) {
    return {
      threads: out.threads.map((thread) => ({ ...thread })),
      coverage: cloneCoverage(out.coverage),
      more: out.more,
    };
  }

  function begin(grant) {
    rows = [];
    token = null;
    finished = null;
    snapshot = null;
    stoppedCoverage = null;

    // Clear the previous proof session before validating any replacement, so a
    // denied begin never leaves a stale scan that could be read later.
    const deny = (code) => {
      const coverage = proof.revoke('t3');
      stoppedCoverage = coverage;
      return { ok: false, code, coverage: cloneCoverage(coverage) };
    };

    if (!isObjectLike(grant)) return deny('missing');
    if (grant.scope !== 'public') return deny('scope');
    if (!(grant.approvedThreads instanceof Map)) return deny('missing');
    if (!Number.isInteger(grant.limit) || grant.limit < 1 || grant.limit > 100) return deny('missing');
    if (!validHostId(grant.hostId)) return deny('missing');
    if (typeof grant.environmentId !== 'string' || grant.environmentId.length === 0) return deny('missing');
    if (typeof grant.projectId !== 'string' || grant.projectId.length === 0) return deny('missing');

    const copy = deepCopyGrant(grant);
    snapshot = deepCopyGrant(grant);
    const coverage = proof.configure('t3', copy);
    return { ok: true, coverage: cloneCoverage(coverage) };
  }

  function step() {
    if (finished) return cloneStep(finished);
    if (!snapshot) {
      const coverage = stoppedCoverage ?? proof.status('t3');
      return { threads: [], coverage: cloneCoverage(coverage), more: false };
    }

    const res = proof.page('t3', token);
    if (!isObjectLike(res) || !isObjectLike(res.coverage)) {
      snapshot = null;
      token = null;
      rows = [];
      stoppedCoverage = proof.status('t3');
      return { threads: [], coverage: cloneCoverage(stoppedCoverage), more: false };
    }

    if (res.coverage.error !== null) {
      snapshot = null;
      token = null;
      rows = [];
      stoppedCoverage = res.coverage;
      return { threads: [], coverage: cloneCoverage(res.coverage), more: false };
    }

    const entries = Array.isArray(res.entries) ? res.entries : [];
    for (const entry of entries) {
      const internal = internalize(entry);
      if (internal) rows.push(internal);
    }

    const nextToken = res.token ?? null;
    token = nextToken;

    if (nextToken !== null) {
      return { threads: [], coverage: cloneCoverage(res.coverage), more: true };
    }

    const threads = finalize(rows);
    rows = [];
    snapshot = null;
    token = null;
    const out = { threads, coverage: res.coverage, more: false };
    finished = out;
    return cloneStep(out);
  }

  function revoke() {
    snapshot = null;
    token = null;
    rows = [];
    finished = null;
    const coverage = proof.revoke('t3');
    stoppedCoverage = coverage;
    return cloneCoverage(coverage);
  }

  return { begin, step, revoke };
}

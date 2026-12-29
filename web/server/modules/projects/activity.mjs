import { visibleRows } from './inventory.mjs';

/**
 * 2e · Stream activity and person controls.
 *
 * `activity(stream, facts, controls, nowMs)` reduces scoped source facts and
 * the trusted person overlay into one stream state. It is pure, synchronous,
 * performs no I/O and never mutates its inputs.
 *
 * `control(snapshot, actor, { id, action, ackDecision = false })` applies one
 * person-only overlay change to a defensively copied snapshot. The overlay is
 * stored as `snapshot.controls` and is therefore separate from `rows`, so a
 * later rescan can carry it forward unchanged.
 *
 * States: active, greyed, previous, stale, hidden, archived, inactive.
 *
 * Fixed control error codes:
 *   E_INVALID         malformed arguments or snapshot
 *   access-denied     actor is missing, forged or not the trusted person
 *   action-unknown    action is not one of the six known actions
 *   target-missing    id does not exist, or is the wrong kind for the action
 *   decision-pending  archive blocked by an outstanding project decision
 */

const GREY_MS = 5 * 60 * 60 * 1000; // > 5 h  -> greyed
const PREVIOUS_MS = 48 * 60 * 60 * 1000; // > 48 h -> previous

const STREAM_ACTIONS = new Set(['keepActive', 'clearKeepActive', 'hide', 'show']);
const PROJECT_ACTIONS = new Set(['archive', 'restore']);
const ALL_ACTIONS = new Set([...STREAM_ACTIONS, ...PROJECT_ACTIONS]);

const COUNT_KINDS = Object.freeze(['project', 'stream', 'goal', 'milestone', 'task', 'output', 'evidence']);

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function hasDangerousOwnKey(object) {
  if (!isObjectLike(object)) return false;
  for (const key of Object.getOwnPropertyNames(object)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return true;
  }
  return false;
}

function truthy(value) {
  if (value === undefined || value === null || value === false || value === 0 || value === '') return false;
  if (isObjectLike(value) && value.allowed === false) return false;
  return true;
}

function emptyFlagMap() {
  return {};
}

function safeKey(key) {
  return typeof key === 'string' && key.length > 0 && !['__proto__', 'constructor', 'prototype'].includes(key);
}

function isFlagMapLike(value) {
  return value === undefined || value === null || value instanceof Map || value instanceof Set || Array.isArray(value) || isObjectLike(value);
}

function readFlagMap(value) {
  const out = emptyFlagMap();
  if (value === undefined || value === null) return out;
  if (value instanceof Map) {
    for (const [key, flag] of value) {
      if (safeKey(key) && truthy(flag)) out[key] = true;
    }
    return out;
  }
  if (value instanceof Set) {
    for (const key of value) {
      if (safeKey(key)) out[key] = true;
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (const key of value) {
      if (safeKey(key)) out[key] = true;
    }
    return out;
  }
  if (isObjectLike(value)) {
    for (const key of Object.keys(value)) {
      if (safeKey(key) && truthy(value[key])) out[key] = true;
    }
    return out;
  }
  return out;
}

function isArchivedMapLike(value) {
  return value === undefined || value === null || value instanceof Map || isObjectLike(value);
}

function archiveEntry(value) {
  if (!isObjectLike(value) || hasDangerousOwnKey(value)) return { acknowledged: false, counts: null };
  const acknowledged = value.acknowledged === true;
  let counts = null;
  if (isObjectLike(value.counts)) {
    counts = {};
    for (const kind of COUNT_KINDS) {
      if (typeof value.counts[kind] === 'number' && Number.isSafeInteger(value.counts[kind]) && value.counts[kind] >= 0) {
        counts[kind] = value.counts[kind];
      }
    }
  }
  return { acknowledged, counts };
}

function readArchivedMap(value) {
  const out = emptyFlagMap();
  if (value === undefined || value === null) return out;
  if (value instanceof Map) {
    for (const [key, entry] of value) {
      if (safeKey(key)) out[key] = archiveEntry(entry);
    }
    return out;
  }
  if (isObjectLike(value)) {
    for (const key of Object.keys(value)) {
      if (safeKey(key)) out[key] = archiveEntry(value[key]);
    }
    return out;
  }
  return out;
}

function controlsShapeOk(value) {
  if (value === undefined || value === null) return true;
  if (!isObjectLike(value) || hasDangerousOwnKey(value)) return false;
  for (const key of Object.keys(value)) {
    if (!['keepActive', 'hidden', 'archived'].includes(key)) return false;
  }
  if (!isFlagMapLike(value.keepActive) || !isFlagMapLike(value.hidden) || !isArchivedMapLike(value.archived)) return false;
  return true;
}

function normalizeControls(value) {
  return {
    keepActive: readFlagMap(value && value.keepActive),
    hidden: readFlagMap(value && value.hidden),
    archived: readArchivedMap(value && value.archived),
  };
}

function healthyCoverage(coverage) {
  if (!isObjectLike(coverage)) return false;
  if (coverage.connected !== true) return false;
  if (coverage.error !== null && coverage.error !== undefined) return false;
  return coverage.state === 'scanned' && coverage.hasMore !== true && coverage.truncated !== true;
}

function staleForCoverage(facts) {
  const coverage = facts && isObjectLike(facts) ? facts.coverage : undefined;
  if (isObjectLike(coverage) && (coverage.connected === false || coverage.error !== null && coverage.error !== undefined)) {
    return { state: 'stale', reason: 'coverage-disconnected' };
  }
  return { state: 'stale', reason: 'missing-coverage' };
}

function projectCounts(rows, projectId) {
  const counts = {};
  for (const kind of COUNT_KINDS) counts[kind] = 0;
  for (const row of rows) {
    if (!isObjectLike(row)) continue;
    if (row.kind === 'project') {
      if (row.id === projectId) counts.project += 1;
    } else if (row.projectId === projectId && typeof row.kind === 'string' && hasOwn(counts, row.kind)) {
      counts[row.kind] += 1;
    }
  }
  return counts;
}

function cloneSnapshot(snapshot) {
  const cloned = structuredClone(snapshot);
  cloned.controls = normalizeControls(snapshot.controls);
  return cloned;
}

function trustedPerson(actor) {
  if (!isObjectLike(actor) || hasDangerousOwnKey(actor)) return false;
  const keys = Object.keys(actor);
  if (keys.length !== 1) return false;
  const key = keys[0];
  if (key === 'kind') return actor.kind === 'person';
  return false;
}

/**
 * Classify one stream from its record, scoped facts, the person overlay and
 * an injected clock. The quiet clock always starts at `stream.lastActivityAt`
 * (the last substantive change) and never at a coverage scan time.
 *
 * @param {object} stream validated stream record
 * @param {object} facts { coverage, runClosed, liveRun, blocker, decision, commitment }
 * @param {object|undefined} controls overlay from snapshot.controls
 * @param {number} nowMs injected current time
 * @returns {{ state: string, reason: string }}
 */
export function activity(stream, facts, controls, nowMs) {
  const overlay = normalizeControls(controls);
  const f = isObjectLike(facts) ? facts : {};

  if (!isObjectLike(stream) || typeof stream.id !== 'string' || stream.id.length === 0
    || typeof stream.projectId !== 'string' || stream.projectId.length === 0) {
    return { state: 'stale', reason: 'invalid-stream' };
  }

  // Manual controls win over every automatic or factual state.
  if (overlay.hidden[stream.id]) return { state: 'hidden', reason: 'manual-hide' };
  if (overlay.archived[stream.projectId]) return { state: 'archived', reason: 'project-archived' };

  // Explicit settlement closes only this run, immediately. It never spreads
  // to a parent stream.
  if (truthy(f.runClosed)) return { state: 'inactive', reason: 'run-closed' };

  // A quiet decision needs honest coverage and a trustworthy clock.
  if (!healthyCoverage(f.coverage)) return staleForCoverage(f);

  if (!Number.isFinite(nowMs) || nowMs < 0) return { state: 'stale', reason: 'missing-time' };

  const lastActivityAt = stream.lastActivityAt;
  if (lastActivityAt === undefined || lastActivityAt === null || !Number.isFinite(lastActivityAt)) {
    return { state: 'stale', reason: 'missing-activity' };
  }
  if (lastActivityAt > nowMs) return { state: 'stale', reason: 'future-time' };

  // Keep-active, a live run and outstanding work prevent quiet demotion.
  if (overlay.keepActive[stream.id]) return { state: 'active', reason: 'keep-active' };
  if (truthy(f.liveRun)) return { state: 'active', reason: 'live-run' };
  if (truthy(f.blocker)) return { state: 'active', reason: 'blocker' };
  if (truthy(f.decision)) return { state: 'active', reason: 'decision' };
  if (truthy(f.commitment)) return { state: 'active', reason: 'commitment' };

  const elapsed = nowMs - lastActivityAt;
  if (elapsed > PREVIOUS_MS) return { state: 'previous', reason: 'quiet-previous' };
  if (elapsed > GREY_MS) return { state: 'greyed', reason: 'quiet-greyed' };
  return { state: 'active', reason: 'recent-activity' };
}

/**
 * Apply a person-only overlay change and return a defensively copied snapshot.
 * The input snapshot is never mutated, including on every failure path.
 *
 * @param {object} snapshot { rows, unmatched, gaps, scope, controls? }
 * @param {object} actor trusted person viewer shape
 * @param {{ id: string, action: string, ackDecision?: boolean }} options
 * @returns {{ ok: true, snapshot: object } | { ok: false, code: string }}
 */
export function control(snapshot, actor, options) {
  if (!trustedPerson(actor)) return { ok: false, code: 'access-denied' };

  if (!isObjectLike(snapshot) || !Array.isArray(snapshot.rows) || hasDangerousOwnKey(snapshot)) {
    return { ok: false, code: 'E_INVALID' };
  }
  if (!controlsShapeOk(snapshot.controls)) return { ok: false, code: 'E_INVALID' };

  if (!isObjectLike(options) || hasDangerousOwnKey(options)) return { ok: false, code: 'E_INVALID' };
  for (const key of Object.keys(options)) {
    if (!['id', 'action', 'ackDecision'].includes(key)) return { ok: false, code: 'E_INVALID' };
  }
  if (typeof options.action !== 'string' || !ALL_ACTIONS.has(options.action)) {
    return { ok: false, code: typeof options.action === 'string' ? 'action-unknown' : 'E_INVALID' };
  }
  if (typeof options.id !== 'string' || options.id.length === 0) return { ok: false, code: 'E_INVALID' };
  if (options.ackDecision !== undefined && typeof options.ackDecision !== 'boolean') {
    return { ok: false, code: 'E_INVALID' };
  }

  const id = options.id;
  const action = options.action;
  const ackDecision = options.ackDecision === true;

  const rows = visibleRows(snapshot, actor);
  let targetKind = null;
  for (const row of rows) {
    if (!isObjectLike(row) || typeof row.id !== 'string') continue;
    if (row.id === id) {
      if (typeof row.kind === 'string') targetKind = row.kind;
      break;
    }
  }
  if (targetKind === null) return { ok: false, code: 'target-missing' };

  const copied = cloneSnapshot(snapshot);
  const controls = copied.controls;

  if (STREAM_ACTIONS.has(action)) {
    if (targetKind !== 'stream') return { ok: false, code: 'target-missing' };
    if (action === 'keepActive') controls.keepActive[id] = true;
    else if (action === 'clearKeepActive') delete controls.keepActive[id];
    else if (action === 'hide') controls.hidden[id] = true;
    else if (action === 'show') delete controls.hidden[id];
    return { ok: true, snapshot: copied };
  }

  if (targetKind !== 'project') return { ok: false, code: 'target-missing' };

  if (action === 'archive') {
    const projectRow = rows.find((row) => isObjectLike(row) && row.kind === 'project' && row.id === id);
    if (projectRow && typeof projectRow.nextDecision === 'string' && projectRow.nextDecision.length > 0 && !ackDecision) {
      return { ok: false, code: 'decision-pending' };
    }
    controls.archived[id] = {
      acknowledged: ackDecision,
      counts: projectCounts(rows, id),
    };
    return { ok: true, snapshot: copied };
  }

  // restore
  delete controls.archived[id];
  return { ok: true, snapshot: copied };
}

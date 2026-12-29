/**
 * Projects page (slice 4 page) — Run 3 client state slice and stream
 * classification. Pure, synchronous ES module: no I/O, no model call, no
 * network fetch, and none of these helpers ever mutates its inputs.
 */

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeKey(key) {
  return typeof key === 'string' && key.length > 0 && !DANGEROUS_KEYS.has(key);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/** Returns milliseconds for a numeric timestamp or an ISO-ish string, else null. */
function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Reads a truthy-only flag map from an object, Map, Set or array. */
function readFlagMap(value) {
  const out = {};
  if (value === undefined || value === null) return out;
  if (value instanceof Map) {
    for (const [key, flag] of value) {
      if (safeKey(key) && flag) out[key] = true;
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
      if (safeKey(key) && value[key]) out[key] = true;
    }
    return out;
  }
  return out;
}

/**
 * @param {object} [initial]
 * @returns {{ expandedProjectId: string | null, keepActiveByStreamId: object, showPreviousByProjectId: object }}
 */
export function createProjectsPageState(initial = {}) {
  const source = isObjectLike(initial) ? initial : {};
  const state = {
    expandedProjectId: safeKey(source.expandedProjectId) ? source.expandedProjectId : null,
    keepActiveByStreamId: readFlagMap(source.keepActiveByStreamId),
    showPreviousByProjectId: readFlagMap(source.showPreviousByProjectId),
  };
  // Run 4 archive fields are additive so the Run 3 state shape stays intact.
  if (typeof source.archiveQuery === 'string') state.archiveQuery = source.archiveQuery;
  if (safeKey(source.pendingRestoreId)) state.pendingRestoreId = source.pendingRestoreId;
  return state;
}

/** Returns a new state with `expandedProjectId` set (or cleared for a bad/empty id). */
export function setExpandedProject(state, projectId) {
  const next = createProjectsPageState(state);
  return { ...next, expandedProjectId: safeKey(projectId) ? projectId : null };
}

/** Returns a new state with the per-stream Keep active flag flipped. */
export function toggleKeepActive(state, streamId) {
  const next = createProjectsPageState(state);
  if (!safeKey(streamId)) return next;
  const keepActiveByStreamId = { ...next.keepActiveByStreamId };
  if (Object.hasOwn(keepActiveByStreamId, streamId)) delete keepActiveByStreamId[streamId];
  else keepActiveByStreamId[streamId] = true;
  return { ...next, keepActiveByStreamId };
}

/** Returns a new state that reveals a project's Previous streams. */
export function showPreviousForProject(state, projectId) {
  const next = createProjectsPageState(state);
  if (!safeKey(projectId)) return next;
  return { ...next, showPreviousByProjectId: { ...next.showPreviousByProjectId, [projectId]: true } };
}

/** Returns a new state that collapses a project's Previous streams again. */
export function hidePreviousForProject(state, projectId) {
  const next = createProjectsPageState(state);
  if (!safeKey(projectId)) return next;
  const showPreviousByProjectId = { ...next.showPreviousByProjectId };
  delete showPreviousByProjectId[projectId];
  return { ...next, showPreviousByProjectId };
}

/** Returns a new state with the archive search query set (a plain string, never a key). */
export function setArchiveQuery(state, query) {
  const next = createProjectsPageState(state);
  return { ...next, archiveQuery: typeof query === 'string' ? query : '' };
}

/** Returns a new state beginning restore confirmation for one real project id. */
export function beginRestore(state, projectId) {
  const next = createProjectsPageState(state);
  return { ...next, pendingRestoreId: safeKey(projectId) ? projectId : null };
}

/** Returns a new state that dismisses the restore confirmation without restoring. */
export function cancelRestore(state) {
  const next = createProjectsPageState(state);
  return { ...next, pendingRestoreId: null };
}

/**
 * Classifies one stream's freshness.
 *
 * - keep active wins:  { state: 'active',   reason: 'kept-active' }
 * - no timestamp:      { state: 'unknown',  reason: 'no-activity' }
 * - age > 2880 min:    { state: 'previous', reason: '>48h' }
 * - age > 300 min:     { state: 'quiet',    reason: '>5h' }
 * - otherwise:         { state: 'active',   reason: 'recent' }
 *
 * `age` is `nowIso - stream.latestChangeAt` in whole minutes.
 *
 * @param {object} readModel output of `normalizeProjectActivity`
 * @param {string} streamId
 * @param {string|number} nowIso
 * @param {boolean} [keepActive]
 * @returns {{ state: string, reason: string } | null}
 */
export function classifyStream(readModel, streamId, nowIso, keepActive) {
  if (!isObjectLike(readModel)) return null;
  const stream = asArray(readModel.streams).find((entry) => isObjectLike(entry) && entry.id === streamId);
  if (!stream) return null;

  if (keepActive === true) return { state: 'active', reason: 'kept-active' };

  const atMs = toMs(stream.latestChangeAt);
  if (atMs === null) return { state: 'unknown', reason: 'no-activity' };

  const nowMs = toMs(nowIso) ?? Date.now();
  const age = Math.max(0, Math.floor((nowMs - atMs) / 60_000));

  if (age > 2880) return { state: 'previous', reason: '>48h' };
  if (age > 300) return { state: 'quiet', reason: '>5h' };
  return { state: 'active', reason: 'recent' };
}

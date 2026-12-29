// Pure, synchronous coverage state for a single source grant.
// Events are produced by the workspace and t3 adapters; this module only
// reduces them into an honest coverage view. It performs no I/O.

const ALLOWED_SOURCES = new Set(['workspace', 't3']);

const ALLOWED_GAP_CODES = new Set([
  'map',
  'tasks',
  'advisers',
  'missing-map',
  'missing-tasks',
  'missing-advisers',
  'partial-status',
  't3-unavailable',
  'unreadable-status',
]);

const ALLOWED_ERROR_CODES = new Set([
  'missing',
  'scope',
  'schema',
  'query',
  'cursor',
  'unavailable',
  'disconnected',
  'revoked',
  'invalid',
  'unknown',
]);

const T3_STATE = 'reports-only';
const T3_ACTION = 'connect-t3';
const WORKSPACE_STATE = 'unavailable';
const WORKSPACE_ACTION = 'select-folder';

function sanitizeSource(value) {
  return ALLOWED_SOURCES.has(value) ? value : 'workspace';
}

function sanitizeHostId(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) return null;
  if (/[\0/\\]/.test(value)) return null;
  return value;
}

function sanitizeRevision(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[\0/\\]/.test(value)) {
    return value;
  }
  return null;
}

function sanitizeTime(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function sanitizeCount(value) {
  return Number.isInteger(value) && value > 0 ? value : 0;
}

function sanitizeErrorCode(code) {
  if (typeof code === 'string' && ALLOWED_ERROR_CODES.has(code)) return code;
  return 'unknown';
}

function unionGaps(first, second) {
  const seen = new Set(first);
  const out = first.slice();
  if (Array.isArray(second)) {
    for (const value of second) {
      if (typeof value === 'string' && ALLOWED_GAP_CODES.has(value) && !seen.has(value)) {
        seen.add(value);
        out.push(value);
      }
    }
  }
  return out;
}

function copyState(previous) {
  return {
    source: previous.source,
    hostId: previous.hostId,
    revision: previous.revision,
    configured: previous.configured,
    connected: previous.connected,
    lastAttemptAt: previous.lastAttemptAt,
    lastSuccessAt: previous.lastSuccessAt,
    hasMore: previous.hasMore,
    truncated: previous.truncated,
    excluded: previous.excluded,
    gaps: previous.gaps.slice(),
    error: previous.error,
    state: previous.state,
    action: previous.action,
  };
}

function missingState(source) {
  if (source === 't3') {
    return { state: T3_STATE, action: T3_ACTION };
  }
  return { state: WORKSPACE_STATE, action: WORKSPACE_ACTION };
}

function emptyState(source, hostId, revision, state, action) {
  return {
    source,
    hostId,
    revision,
    configured: false,
    connected: false,
    lastAttemptAt: null,
    lastSuccessAt: null,
    hasMore: false,
    truncated: false,
    excluded: 0,
    gaps: [],
    error: null,
    state,
    action,
  };
}

function isSameGrant(previous, source, hostId, revision) {
  return Boolean(
    previous
    && previous.source === source
    && previous.hostId === hostId
    && previous.revision === revision,
  );
}

export function coverage(previous, event, nowMs) {
  if (!event || typeof event !== 'object') {
    return previous ? copyState(previous) : null;
  }

  const source = sanitizeSource(event.source);
  const hostId = sanitizeHostId(event.hostId);
  const revision = sanitizeRevision(event.revision);
  const ts = sanitizeTime(nowMs);

  if (event.type === 'configure') {
    return {
      source,
      hostId,
      revision,
      configured: true,
      connected: false,
      lastAttemptAt: null,
      lastSuccessAt: null,
      hasMore: false,
      truncated: false,
      excluded: 0,
      gaps: [],
      error: null,
      state: 'unscanned',
      action: null,
    };
  }

  if (event.type === 'revoke') {
    const missing = missingState(source);
    return emptyState(source, hostId, revision, missing.state, missing.action);
  }

  if (event.type === 'page') {
    if (!previous || !previous.configured || !isSameGrant(previous, source, hostId, revision)) {
      const missing = missingState(source);
      return previous ? copyState(previous) : emptyState(source, hostId, revision, missing.state, missing.action);
    }

    const excluded = previous.excluded + sanitizeCount(event.excluded);
    const gaps = unionGaps(previous.gaps, event.gaps);
    const hasMore = Boolean(event.hasMore);
    const truncated = Boolean(previous.truncated || event.truncated);
    const partial = hasMore || truncated || gaps.length > 0;

    return {
      source,
      hostId,
      revision,
      configured: true,
      connected: true,
      lastAttemptAt: ts,
      lastSuccessAt: ts,
      hasMore,
      truncated,
      excluded,
      gaps,
      error: null,
      state: partial ? 'partial' : 'scanned',
      action: null,
    };
  }

  if (event.type === 'fail' || event.type === 'disconnect') {
    const missing = missingState(source);
    const sameGrant = isSameGrant(previous, source, hostId, revision);
    const prevError = sameGrant ? previous.error : null;
    let error;
    if (event.type === 'fail') {
      const incoming = sanitizeErrorCode(event.code);
      if (incoming === 'schema') {
        error = 'schema';
      } else if (source === 't3' && prevError === 'schema') {
        error = 'schema';
      } else {
        error = incoming;
      }
    } else {
      error = source === 't3' && prevError === 'schema' ? 'schema' : 'disconnected';
    }

    return {
      source,
      hostId,
      revision,
      configured: sameGrant ? previous.configured : false,
      connected: false,
      lastAttemptAt: ts,
      lastSuccessAt: sameGrant ? previous.lastSuccessAt : null,
      hasMore: sameGrant ? previous.hasMore : false,
      truncated: sameGrant ? previous.truncated : false,
      excluded: sameGrant ? previous.excluded : 0,
      gaps: sameGrant ? previous.gaps.slice() : [],
      error,
      state: missing.state,
      action: missing.action,
    };
  }

  const missing = missingState(source);
  return previous ? copyState(previous) : emptyState(source, hostId, revision, missing.state, missing.action);
}

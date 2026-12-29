/**
 * 3e · Scoped session log hints.
 *
 * Pure reduction of synthetic scanner result rows into one latest session
 * hint ({sessionKey,at,kind}) per trusted session. The scanner itself, the
 * filesystem, transcript parsers and Git are all out of scope here: only the
 * already-scanned rows are reduced, so a T3 worktree label or a recent tail
 * can never establish thread identity, full history or completion.
 *
 * The whole grant is validated (including every approved session→folder
 * entry) before the row iterator is ever touched, so a malformed grant can
 * never admit rows. A row is only reduced after its source, session id and
 * exact canonical folderPath have matched the grant; invalid paths (including
 * undefined or null) are rejected before any state is read.
 */

import { sessionKey } from './hook-facts.mjs';

const VALID_KINDS = new Set(['working', 'needs_you', 'replied']);
const VALID_PROVIDERS = new Set(['claude', 'codex']);

// Session id allow-list mirrored from agent-events/read.mjs (ID_RE and MAX.id).
const ID_RE = /^[A-Za-z0-9._:@-]+$/;
const MAX_ID = 128;

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validHostId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[\0/\\]/.test(value);
}

function validSessionId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID && ID_RE.test(value);
}

/**
 * Canonical absolute path check, mirrored from projects/proof.mjs
 * `isCanonicalPath`: absolute, no null or backslash, no trailing slash
 * (except `/` itself), and no empty, `.` or `..` segments.
 */
function isCanonicalPath(value) {
  if (typeof value !== 'string') return false;
  if (value.length === 0) return false;
  if (value.includes('\0') || value.includes('\\')) return false;
  if (!value.startsWith('/')) return false;
  if (value === '/') return true;
  if (value.endsWith('/')) return false;
  const segments = value.split('/');
  for (let i = 1; i < segments.length; i += 1) {
    const segment = segments[i];
    if (segment === '' || segment === '.' || segment === '..') return false;
  }
  return true;
}

/** A well-formed approved map: every key is a valid session id and every value a canonical path. */
function validApproved(approved) {
  if (!(approved instanceof Map)) return false;
  for (const [sessionId, folderPath] of approved) {
    if (!validSessionId(sessionId)) return false;
    if (!isCanonicalPath(folderPath)) return false;
  }
  return true;
}

/**
 * Reduces synthetic scanner result rows for one trusted log grant into facts
 * and gaps.
 *
 * Grant shape (a separate log grant from 3d's hook grant):
 * - enabled: true, authenticated: true (revoked otherwise)
 * - scope: 'public', personScope: 'local' (scope otherwise)
 * - hostId: opaque local host id
 * - provider: 'claude' | 'codex' (t3 and unknown providers are denied)
 * - approved: Map<sessionId, exact canonical folderPath>
 *
 * Row shape (synthetic scanner result rows only):
 * - source, sessionId, folderPath are matched before any state is read
 * - state: 'working' | 'needs_you' | 'replied'
 * - lastActiveAt: safe positive epoch ms
 * - truncated: explicit true marks a partial tail (partial-log)
 *
 * `coverage` is opt-in scanner plumbing: an optional third argument carrying
 * the scanner's actual caps/tail facts. Only an explicit `truncated: true`
 * (the session cap or a bounded tail read was hit) is folded into the fixed
 * partial-log gap — including for an empty batch — and no counts, paths,
 * session ids or other sensitive data are echoed back.
 *
 * @param {Iterable<unknown>} rows synthetic scanner result rows
 * @param {unknown} grant
 * @param {{ truncated?: boolean }} [coverage]
 * @returns {{ facts: Array<{sessionKey:string,at:number,kind:string}>, gaps: string[] }}
 */
export function logFacts(rows, grant, coverage) {
  const deny = (code) => ({ facts: [], gaps: [code] });

  // Deny before touching `rows` at all, including a throwing iterator.
  // The approved map is validated entry-by-entry so a malformed session id or
  // folder path can never be accepted through a matching row.
  if (!isObjectLike(grant)) return deny('missing');
  if (grant.enabled !== true) return deny('revoked');
  if (grant.authenticated !== true) return deny('revoked');
  if (grant.scope !== 'public') return deny('scope');
  if (grant.personScope !== 'local') return deny('scope');
  if (!validHostId(grant.hostId)) return deny('missing');
  if (!VALID_PROVIDERS.has(grant.provider)) return deny('missing');
  if (!validApproved(grant.approved)) return deny('missing');

  const hostId = grant.hostId;
  const provider = grant.provider;
  const approved = grant.approved;

  let iterator;
  try {
    if (rows == null || typeof rows[Symbol.iterator] !== 'function') {
      return deny('invalid-log');
    }
    iterator = rows[Symbol.iterator]();
  } catch {
    return deny('invalid-log');
  }

  const latest = new Map();
  const gapSet = new Set();

  // Opt-in batch coverage. A throwing coverage object is treated as absent.
  try {
    if (isObjectLike(coverage) && coverage.truncated === true) {
      gapSet.add('partial-log');
    }
  } catch {
    /* ignore */
  }

  const internalize = (raw) => {
    // One broken row must never abort the rest of the batch: guard the whole
    // reduction of a single body (including property reads and the approved
    // folderPath lookup) and turn any failure into the fixed invalid-log gap.
    try {
      if (!isObjectLike(raw)) return 'invalid-log';
      // Preserve an explicit partial tail even when the rest of the row fails,
      // so partial coverage is never hidden by a later invalid field.
      if (raw.truncated === true) gapSet.add('partial-log');
      if (raw.source !== provider) return 'invalid-log';
      const sessionId = raw.sessionId;
      if (!validSessionId(sessionId) || !approved.has(sessionId)) return 'invalid-log';
      // Reject invalid paths (including undefined or null) before reading state.
      const folderPath = raw.folderPath;
      if (!isCanonicalPath(folderPath) || approved.get(sessionId) !== folderPath) return 'invalid-log';
      const kind = raw.state;
      if (!VALID_KINDS.has(kind)) return 'invalid-log';
      const at = raw.lastActiveAt;
      if (!Number.isSafeInteger(at) || at <= 0) return 'invalid-log';
      return { sessionKey: sessionKey(hostId, provider, sessionId), at, kind };
    } catch {
      return 'invalid-log';
    }
  };

  try {
    for (let step = iterator.next(); !step.done; step = iterator.next()) {
      const fact = internalize(step.value);
      if (fact === 'invalid-log') {
        gapSet.add('invalid-log');
        continue;
      }
      const current = latest.get(fact.sessionKey);
      if (!current || fact.at > current.at) {
        latest.set(fact.sessionKey, { at: fact.at, kind: fact.kind, conflicting: false });
      } else if (fact.at === current.at && fact.kind !== current.kind) {
        current.conflicting = true;
      }
    }
  } catch {
    gapSet.add('invalid-log');
  }

  const facts = [...latest.entries()]
    .map(([key, value]) => ({
      sessionKey: key,
      at: value.at,
      kind: value.conflicting ? 'unknown' : value.kind,
    }))
    .sort((a, b) => (a.sessionKey < b.sessionKey ? -1 : a.sessionKey > b.sessionKey ? 1 : 0));

  return { facts, gaps: [...gapSet].sort() };
}

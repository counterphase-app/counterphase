import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { TextDecoder } from 'node:util';
import { discover } from './workspace.mjs';
import { readT3Page } from './t3.mjs';
import { coverage } from './coverage.mjs';
import { MAX_BYTES, STATUS_FILE } from '../progress/reader.mjs';
import { parseStatus } from '../progress/format.mjs';

const SOURCES = new Set(['workspace', 't3']);

const DENIED_SEGMENTS = new Set([
  'work',
  'private',
  'credentials',
  'secrets',
  'library',
  'node_modules',
  'build',
  'dist',
]);

function sanitizeHostId(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) return null;
  if (/[\0/\\]/.test(value)) return null;
  return value;
}

function cloneCoverage(state) {
  return { ...state, gaps: state.gaps.slice() };
}

function defaultState(source) {
  if (source === 't3') {
    return {
      source: 't3', hostId: null, revision: null, configured: false, connected: false,
      lastAttemptAt: null, lastSuccessAt: null, hasMore: false, truncated: false,
      excluded: 0, gaps: [], error: null, state: 'reports-only', action: 'connect-t3',
    };
  }
  return {
    source: 'workspace', hostId: null, revision: null, configured: false, connected: false,
    lastAttemptAt: null, lastSuccessAt: null, hasMore: false, truncated: false,
    excluded: 0, gaps: [], error: null, state: 'unavailable', action: 'select-folder',
  };
}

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

function hasExcludedSegment(value) {
  if (value === '/') return false;
  const segments = value.split('/');
  for (let i = 1; i < segments.length; i += 1) {
    const segment = segments[i];
    if (segment.startsWith('.')) return true;
    if (DENIED_SEGMENTS.has(segment.toLowerCase())) return true;
  }
  return false;
}

function snapshotGrant(source, grant, hostId, revision) {
  const gaps = Array.isArray(grant.gaps) ? grant.gaps.slice() : [];
  const base = {
    hostId,
    revision,
    gaps,
    limit: grant.limit,
  };
  if (source === 'workspace') {
    return {
      ...base,
      roots: Array.isArray(grant.roots) ? grant.roots.slice() : [],
      projectContainers: Array.isArray(grant.projectContainers) ? grant.projectContainers.slice() : [],
    };
  }
  return {
    ...base,
    environmentId: grant.environmentId,
    projectId: grant.projectId,
    roots: Array.isArray(grant.roots) ? grant.roots.slice() : [],
    approvedThreads: grant.approvedThreads instanceof Map ? new Map(grant.approvedThreads) : grant.approvedThreads,
    dbPath: grant.dbPath,
  };
}

function randomToken() {
  return randomBytes(32).toString('hex');
}

/**
 * Creates an in-memory, single-session-per-source proof harness.
 * All methods are synchronous; no persistent cache is ever written.
 * @param {{ tree?: Map, now?: () => number }} [options]
 */
export function createProof({ tree = new Map(), now = Date.now } = {}) {
  const sessions = new Map();
  const statusStates = new Map();

  function configure(source, grant) {
    if (!SOURCES.has(source)) return undefined;

    // Clear the old session before validating any replacement.
    const previous = sessions.get(source);
    sessions.delete(source);

    if (grant === null || typeof grant !== 'object' || Array.isArray(grant)) {
      const prevState = previous?.coverageState ?? statusStates.get(source) ?? null;
      const state = coverage(prevState, { type: 'revoke', source, hostId: null, revision: null }, now());
      statusStates.set(source, state);
      return cloneCoverage(state);
    }

    const hostId = sanitizeHostId(grant.hostId);
    if (hostId === null) {
      const prevState = previous?.coverageState ?? statusStates.get(source) ?? null;
      const state = coverage(prevState, { type: 'revoke', source, hostId: null, revision: null }, now());
      statusStates.set(source, state);
      return cloneCoverage(state);
    }

    const revision = grant.revision === undefined ? null : grant.revision;
    const session = {
      source,
      hostId,
      revision,
      generation: (previous?.generation ?? 0) + 1,
      token: null,
      next: null,
      grant: snapshotGrant(source, grant, hostId, revision),
      coverageState: null,
    };
    const state = coverage(null, { type: 'configure', source, hostId, revision }, now());
    session.coverageState = state;
    sessions.set(source, session);
    statusStates.set(source, state);
    return cloneCoverage(state);
  }

  function rejected(source, session, code) {
    const prev = session?.coverageState ?? statusStates.get(source) ?? null;
    const event = {
      type: 'fail',
      source,
      hostId: session?.hostId ?? null,
      revision: session?.revision ?? null,
      code,
    };
    const state = coverage(prev, event, now());
    if (session) session.coverageState = state;
    statusStates.set(source, state);
    return { entries: [], token: null, coverage: cloneCoverage(state) };
  }

  function failPage(source, session, code) {
    const event = {
      type: 'fail',
      source,
      hostId: session.hostId,
      revision: session.revision,
      code,
    };
    const state = coverage(session.coverageState, event, now());
    session.coverageState = state;
    statusStates.set(source, state);
    return { entries: [], token: null, coverage: cloneCoverage(state) };
  }

  function page(source, token = null) {
    if (!SOURCES.has(source)) return rejected(source, null, 'unknown');

    const session = sessions.get(source);
    if (!session) return rejected(source, null, 'revoked');

    // Reject forged, replayed and cross-source tokens before any adapter I/O.
    let after = null;
    if (session.token === null) {
      if (token !== null) return rejected(source, session, 'invalid');
    } else {
      if (token !== session.token) return rejected(source, session, 'invalid');
      after = session.next;
    }

    // The current token is single-use; consume it before the adapter runs.
    session.token = null;
    session.next = null;

    const limit = session.grant.limit;
    let result;
    if (source === 'workspace') {
      result = discover(tree, session.grant, { after, limit });
    } else {
      result = readT3Page(session.grant, { after, limit });
    }

    if (!result || result.ok !== true) {
      return failPage(source, session, result?.code ?? 'unknown');
    }

    const next = result.next === undefined ? null : result.next;
    const nextToken = next === null ? null : randomToken();
    session.token = nextToken;
    session.next = next;

    const event = {
      type: 'page',
      source,
      hostId: session.hostId,
      revision: session.revision,
      gaps: session.grant.gaps,
      excluded: result.excluded === undefined ? 0 : result.excluded,
      hasMore: next !== null,
      truncated: Boolean(result.truncated),
    };
    const state = coverage(session.coverageState, event, now());
    session.coverageState = state;
    statusStates.set(source, state);
    return { entries: result.entries ?? [], token: nextToken, coverage: cloneCoverage(state) };
  }

  function revoke(source) {
    if (!SOURCES.has(source)) return undefined;
    const session = sessions.get(source);
    const prev = session?.coverageState ?? statusStates.get(source) ?? null;
    const event = {
      type: 'revoke',
      source,
      hostId: session?.hostId ?? null,
      revision: session?.revision ?? null,
    };
    sessions.delete(source);
    const state = coverage(prev, event, now());
    statusStates.set(source, state);
    return cloneCoverage(state);
  }

  function status(source) {
    if (!SOURCES.has(source)) return null;
    const state = statusStates.get(source);
    return cloneCoverage(state ?? defaultState(source));
  }

  return { configure, page, revoke, status };
}

/**
 * Reads STATUS.md from one trusted test directory and proves bounded, fail-closed
 * identity checking. Returns {ok:true, hasGoal} or {ok:false, code}.
 * @param {string} dir canonical absolute directory path
 * @param {{dir: string, dirDev: number, dirIno: number, leafDev: number, leafIno: number, scope: string}} expected
 */
export async function readFixtureStatus(dir, expected) {
  if (!expected || typeof expected !== 'object') return { ok: false, code: 'scope' };
  if (expected.scope !== 'public') return { ok: false, code: 'scope' };
  if (expected.dir !== undefined && expected.dir !== dir) return { ok: false, code: 'scope' };
  if (!isCanonicalPath(dir)) return { ok: false, code: 'scope' };
  // Reject excluded segments anywhere in the fixture path (allowing macOS's
  // canonical /private/var or /private/tmp system temp prefix).
  const checkPath = (dir.startsWith('/private/var/') || dir.startsWith('/private/tmp/'))
    ? dir.slice('/private'.length)
    : dir;
  if (hasExcludedSegment(checkPath)) {
    return { ok: false, code: 'scope' };
  }

  const dirDev = Number(expected.dirDev);
  const dirIno = Number(expected.dirIno);
  const leafDev = Number(expected.leafDev);
  const leafIno = Number(expected.leafIno);
  if (!Number.isInteger(dirDev) || !Number.isInteger(dirIno)
    || !Number.isInteger(leafDev) || !Number.isInteger(leafIno)) {
    return { ok: false, code: 'scope' };
  }

  // Reject alias ancestors: the directory must resolve to itself.
  let realDir;
  try {
    realDir = fs.realpathSync(dir);
  } catch {
    return { ok: false, code: 'scope' };
  }
  if (realDir !== dir) return { ok: false, code: 'scope' };

  // Verify directory identity before open.
  let dirStat;
  try {
    dirStat = fs.lstatSync(dir);
  } catch {
    return { ok: false, code: 'unavailable' };
  }
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return { ok: false, code: 'not-dir' };
  if (dirStat.dev !== dirDev || dirStat.ino !== dirIno) return { ok: false, code: 'changed' };

  const filePath = path.join(dir, STATUS_FILE);

  // Leaf must be a non-symlink regular file with a single link, matching expected identity.
  let linkStat;
  try {
    linkStat = fs.lstatSync(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, code: 'missing' };
    return { ok: false, code: 'unavailable' };
  }
  if (linkStat.isSymbolicLink()) return { ok: false, code: 'symlink' };
  if (!linkStat.isFile()) return { ok: false, code: 'not-file' };
  if (linkStat.nlink > 1) return { ok: false, code: 'hard-link' };
  if (linkStat.dev !== leafDev || linkStat.ino !== leafIno) return { ok: false, code: 'changed' };

  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);

  let handle;
  try {
    handle = await fs.promises.open(filePath, flags);
    try {
      const fstat = await handle.stat();
      if (!fstat.isFile()) return { ok: false, code: 'not-file' };
      if (fstat.nlink > 1) return { ok: false, code: 'hard-link' };
      if (fstat.dev !== leafDev || fstat.ino !== leafIno) return { ok: false, code: 'changed' };
      if (fstat.size > MAX_BYTES) return { ok: false, code: 'too-large' };

      // Verify directory identity again before reading any bytes.
      let dirStat2;
      try {
        dirStat2 = fs.lstatSync(dir);
      } catch {
        return { ok: false, code: 'changed' };
      }
      if (!dirStat2.isDirectory() || dirStat2.dev !== dirDev || dirStat2.ino !== dirIno) {
        return { ok: false, code: 'changed' };
      }
      try {
        if (fs.realpathSync(dir) !== dir) return { ok: false, code: 'changed' };
      } catch {
        return { ok: false, code: 'changed' };
      }

      const buf = Buffer.alloc(Math.min(fstat.size + 1, MAX_BYTES + 1));
      let total = 0;
      while (total < MAX_BYTES + 1) {
        const { bytesRead } = await handle.read(buf, total, buf.length - total, total);
        if (bytesRead === 0) break;
        total += bytesRead;
        if (total > MAX_BYTES) return { ok: false, code: 'too-large' };
        if (total > fstat.size) return { ok: false, code: 'growth' };
        if (total === buf.length && total < MAX_BYTES + 1) {
          // Probe for growth beyond the previously observed size.
          const probe = Buffer.alloc(1);
          const extra = await handle.read(probe, 0, 1, total);
          if (extra.bytesRead > 0) return { ok: false, code: 'growth' };
          break;
        }
      }

      // Re-check the opened inode after reading: replacement is caught even if it
      // happened mid-read, while the anchored descriptor keeps us inside the file.
      const fstatAfter = await handle.stat();
      if (!fstatAfter.isFile() || fstatAfter.dev !== leafDev || fstatAfter.ino !== leafIno) {
        return { ok: false, code: 'changed' };
      }

      const slice = buf.subarray(0, total);
      if (slice.includes(0)) return { ok: false, code: 'nul' };
      let sourceText;
      try {
        sourceText = new TextDecoder('utf-8', { fatal: true }).decode(slice);
      } catch {
        return { ok: false, code: 'utf8' };
      }
      const parsed = parseStatus(sourceText);
      return { ok: true, hasGoal: Boolean(parsed.goal) };
    } finally {
      await handle.close().catch(() => {});
    }
  } catch (err) {
    if (err?.code === 'ELOOP' || err?.code === 'EMLINK') return { ok: false, code: 'symlink' };
    if (err?.code === 'ENOENT') return { ok: false, code: 'missing' };
    return { ok: false, code: 'unavailable' };
  }
}

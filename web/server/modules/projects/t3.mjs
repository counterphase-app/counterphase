import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { inScope } from './workspace.mjs';

const THREADS = 'orchestration_v2_projection_threads';
const RUNS = 'orchestration_v2_projection_runs';
const PROJECTS = 'projection_projects';

const KNOWN_STATUSES = new Set([
  'queued', 'preparing', 'starting', 'running', 'waiting',
  'completed', 'failed', 'cancelled', 'aborted', 'interrupted',
  'error', 'stopped', 'idle', 'unknown',
]);

const REQUIRED_COLUMNS = {
  [THREADS]: ['thread_id', 'project_id', 'updated_at', 'archived_at', 'deleted_at', 'payload_json'],
  [RUNS]: ['thread_id', 'ordinal', 'status', 'completed_at'],
  [PROJECTS]: ['project_id', 'workspace_root'],
};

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

function normalizeGrant(grant, after, limit) {
  if (!grant || typeof grant !== 'object') return { ok: false, code: 'missing' };
  if (typeof grant.environmentId !== 'string' || grant.environmentId.length === 0) {
    return { ok: false, code: 'missing' };
  }
  if (typeof grant.projectId !== 'string' || grant.projectId.length === 0) {
    return { ok: false, code: 'missing' };
  }
  if (after === undefined) after = null;
  if (after !== null && typeof after !== 'string') return { ok: false, code: 'missing' };
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return { ok: false, code: 'missing' };

  const roots = grant.roots;
  if (!Array.isArray(roots) || roots.length === 0) return { ok: false, code: 'scope' };
  for (const root of roots) {
    if (!isCanonicalPath(root) || hasExcludedSegment(root)) return { ok: false, code: 'scope' };
  }

  const approvedThreads = grant.approvedThreads;
  if (!(approvedThreads instanceof Map)) return { ok: false, code: 'missing' };
  for (const [threadId, pair] of approvedThreads) {
    if (typeof threadId !== 'string' || threadId.length === 0) return { ok: false, code: 'missing' };
    if (!pair || typeof pair !== 'object') return { ok: false, code: 'scope' };
    if (typeof pair.root !== 'string') return { ok: false, code: 'scope' };
    if (pair.worktree !== null && typeof pair.worktree !== 'string') return { ok: false, code: 'scope' };
  }

  return {
    ok: true,
    environmentId: grant.environmentId,
    projectId: grant.projectId,
    roots,
    approvedThreads,
    after,
    limit,
  };
}

function validTimestamp(value) {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

function hasSchemaIssue(db) {
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    const meta = db.prepare('SELECT type FROM sqlite_master WHERE name = ?').get(table);
    if (!meta || meta.type !== 'table') return true;
    const names = new Set();
    for (const row of db.prepare('SELECT name FROM pragma_table_info(?)').all(table)) {
      names.add(row.name);
    }
    for (const column of columns) {
      if (!names.has(column)) return true;
    }
  }
  return false;
}

function resolveParent(db, grant, parentThreadId) {
  const pair = grant.approvedThreads.get(parentThreadId);
  if (!pair) return null;
  const row = db.prepare(`SELECT t.thread_id, json_extract(t.payload_json, '$.worktreePath') AS worktreePath, p.workspace_root
FROM ${THREADS} t
LEFT JOIN ${PROJECTS} p ON p.project_id = t.project_id
WHERE t.thread_id = ? AND t.project_id = ? AND t.deleted_at IS NULL`).get(parentThreadId, grant.projectId);
  if (!row) return null;
  if (typeof row.workspace_root !== 'string' || row.workspace_root !== pair.root) return null;
  if (hasExcludedSegment(row.workspace_root) || !inScope(row.workspace_root, grant.roots)) return null;
  if (row.worktreePath === null) {
    if (pair.worktree !== null) return null;
  } else if (pair.worktree === null) {
    return null;
  } else {
    if (typeof row.worktreePath !== 'string' || row.worktreePath !== pair.worktree) return null;
    if (hasExcludedSegment(row.worktreePath) || !inScope(row.worktreePath, grant.roots)) return null;
  }
  return parentThreadId;
}

function resolveEntry(db, grant, row) {
  const threadId = row.thread_id;
  if (typeof threadId !== 'string' || threadId.length === 0) return null;
  const pair = grant.approvedThreads.get(threadId);
  if (!pair) return null;

  const workspaceRoot = row.workspace_root;
  if (typeof workspaceRoot !== 'string' || workspaceRoot !== pair.root) return null;
  if (hasExcludedSegment(workspaceRoot) || !inScope(workspaceRoot, grant.roots)) return null;

  const worktree = row.worktreePath;
  if (worktree === null) {
    if (pair.worktree !== null) return null;
  } else if (pair.worktree === null) {
    return null;
  } else {
    if (typeof worktree !== 'string' || worktree !== pair.worktree) return null;
    if (hasExcludedSegment(worktree) || !inScope(worktree, grant.roots)) return null;
  }

  const status = typeof row.status === 'string' && KNOWN_STATUSES.has(row.status) ? row.status : 'unknown';
  let parentId = null;
  if (row.relationship === 'subagent') {
    const requested = row.parentThreadId;
    if (typeof requested === 'string' && requested.length > 0) {
      parentId = resolveParent(db, grant, requested);
    }
  }

  return {
    environmentId: grant.environmentId,
    projectId: grant.projectId,
    threadId,
    parentId,
    status,
    completedAt: validTimestamp(row.completedAt),
    updatedAt: validTimestamp(row.updated_at),
    archivedAt: validTimestamp(row.archived_at),
    settledAt: validTimestamp(row.settledAt),
  };
}

/**
 * Query one page of approved T3 thread metadata from an already-open read-only
 * database handle. Exported separately so callers can record the exact SQL.
 */
export function queryT3Page(db, grant, { after = null, limit = 50 } = {}) {
  const normalized = normalizeGrant(grant, after, limit);
  if (!normalized.ok) return { ok: false, code: normalized.code };
  const { after: afterValue, limit: limitValue } = normalized;

  try {
    if (hasSchemaIssue(db)) return { ok: false, code: 'schema' };

    const select = [
      't.thread_id',
      't.updated_at',
      't.archived_at',
      "json_extract(t.payload_json, '$.worktreePath') AS worktreePath",
      "json_extract(t.payload_json, '$.lineage.relationshipToParent') AS relationship",
      "json_extract(t.payload_json, '$.lineage.parentThreadId') AS parentThreadId",
      "json_extract(t.payload_json, '$.settledAt') AS settledAt",
      `(SELECT r.status FROM ${RUNS} r WHERE r.thread_id = t.thread_id ORDER BY r.ordinal DESC LIMIT 1) AS status`,
      `(SELECT r.completed_at FROM ${RUNS} r WHERE r.thread_id = t.thread_id ORDER BY r.ordinal DESC LIMIT 1) AS completedAt`,
      'p.workspace_root',
    ].join(', ');

    const afterSql = afterValue === null ? '' : ' AND t.thread_id > ?';
    const sql = `SELECT ${select} FROM ${THREADS} t LEFT JOIN ${PROJECTS} p ON p.project_id = t.project_id WHERE t.deleted_at IS NULL AND t.project_id = ?${afterSql} ORDER BY t.thread_id ASC LIMIT ?`;
    const params = afterValue === null
      ? [normalized.projectId, limitValue + 1]
      : [normalized.projectId, afterValue, limitValue + 1];

    const rows = db.prepare(sql).all(...params);
    const hasMore = rows.length > limitValue;
    const examined = hasMore ? rows.slice(0, limitValue) : rows;

    const entries = [];
    let excluded = 0;
    for (const row of examined) {
      const entry = resolveEntry(db, normalized, row);
      if (entry === null) {
        excluded += 1;
        continue;
      }
      entries.push(entry);
    }

    let next = null;
    if (hasMore && examined.length > 0) {
      next = examined[examined.length - 1].thread_id;
    }

    return { ok: true, entries, next, excluded, truncated: false };
  } catch {
    return { ok: false, code: 'query' };
  }
}

/**
 * Open a closed DELETE-journal SQLite fixture read-only and read one page.
 * Only tests may create the fixture; this never writes or copies it.
 */
export function readT3Page(grant, { after = null, limit = 50 } = {}, Database = DatabaseSync) {
  const normalized = normalizeGrant(grant, after, limit);
  if (!normalized.ok) return { ok: false, code: normalized.code };

  const dbPath = grant.dbPath;
  if (typeof dbPath !== 'string') return { ok: false, code: 'missing' };
  if (!isCanonicalPath(dbPath)) return { ok: false, code: 'scope' };

  let stat;
  try {
    stat = fs.lstatSync(dbPath);
  } catch {
    return { ok: false, code: 'missing' };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return { ok: false, code: 'scope' };

  try {
    if (fs.realpathSync(dbPath) !== dbPath) return { ok: false, code: 'scope' };
  } catch {
    return { ok: false, code: 'scope' };
  }

  for (const suffix of ['-journal', '-wal', '-shm']) {
    try {
      fs.lstatSync(`${dbPath}${suffix}`);
      return { ok: false, code: 'scope' };
    } catch {
      // absent sidecar is expected
    }
  }

  let db;
  try {
    db = new Database(dbPath, { readOnly: true, allowExtension: false });
  } catch {
    return { ok: false, code: 'query' };
  }
  try {
    return queryT3Page(db, grant, { after, limit });
  } finally {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
}

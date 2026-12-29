import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readT3Page, queryT3Page } from '../server/modules/projects/t3.mjs';

const THREADS = 'orchestration_v2_projection_threads';
const RUNS = 'orchestration_v2_projection_runs';
const PROJECTS = 'projection_projects';

function tmpDir() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'projects-t3-')));
}

function snapshotDir(dir) {
  const snapshot = {};
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.lstatSync(p);
    snapshot[name] = st.isDirectory() ? { dir: true } : { size: st.size, mtimeMs: st.mtimeMs };
  }
  return snapshot;
}

function createTables(db, { runsWithOrdinal = true, threadsAsView = false } = {}) {
  db.exec('PRAGMA journal_mode = DELETE');
  if (threadsAsView) {
    db.exec(`CREATE TABLE ${THREADS} (thread_id TEXT, project_id TEXT, updated_at TEXT, archived_at TEXT, deleted_at TEXT, payload_json TEXT)`);
    db.exec(`DROP TABLE ${THREADS}`);
    db.exec(`CREATE VIEW ${THREADS} AS SELECT 't1' AS thread_id, 'proj-a' AS project_id, '2026-01-01T00:00:00.000Z' AS updated_at, NULL AS archived_at, NULL AS deleted_at, '{}' AS payload_json`);
  } else {
    db.exec(`CREATE TABLE ${THREADS} (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, updated_at TEXT, archived_at TEXT, deleted_at TEXT, payload_json TEXT)`);
  }
  db.exec(`CREATE TABLE ${PROJECTS} (project_id TEXT, workspace_root TEXT)`);
  db.exec(`CREATE TABLE ${RUNS} (thread_id TEXT, ${runsWithOrdinal ? 'ordinal INTEGER, ' : ''}status TEXT, completed_at TEXT)`);
}

function insertProject(db, projectId, workspaceRoot) {
  db.prepare(`INSERT INTO ${PROJECTS} (project_id, workspace_root) VALUES (?, ?)`).run(projectId, workspaceRoot);
}

function insertRun(db, threadId, ordinal, status, completedAt) {
  db.prepare(`INSERT INTO ${RUNS} (thread_id, ordinal, status, completed_at) VALUES (?, ?, ?, ?)`)
    .run(threadId, ordinal, status, completedAt);
}

function insertThread(db, { id, projectId, worktree, updatedAt = '2026-01-01T00:00:00.000Z', archivedAt = null, deletedAt = null, relationship = null, parentThreadId = null, settledAt = null, extra = null }) {
  const payload = {
    worktreePath: worktree,
    lineage: { relationshipToParent: relationship, parentThreadId },
    settledAt,
    ...(extra ?? {}),
  };
  db.prepare(`INSERT INTO ${THREADS} (thread_id, project_id, updated_at, archived_at, deleted_at, payload_json) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, projectId, updatedAt, archivedAt, deletedAt, JSON.stringify(payload));
}

function makeGrant(dbPath, approvedThreads, { projectId = 'proj-a', environmentId = 'env-1', roots = ['/srv/a'] } = {}) {
  return { dbPath, environmentId, projectId, roots, revision: 'rev-1', approvedThreads };
}

test('drains 162 threads, deduplicates, honours highest-ordinal run and denied first page', () => {
  const dir = tmpDir();
  const dbPath = path.join(dir, 'statev2.sqlite');
  const approved = new Map([
    ['t002', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['t004', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['t005', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['t006', { root: '/srv/a', worktree: '/srv/a/w' }],
  ]);
  const grant = makeGrant(dbPath, approved);

  const db = new DatabaseSync(dbPath);
  try {
    createTables(db);
    insertProject(db, 'proj-a', '/srv/a');
    insertProject(db, 'proj-other', '/srv/other');

    for (let i = 0; i < 162; i += 1) {
      const id = `t${String(i).padStart(3, '0')}`;
      if (i === 2) {
        insertThread(db, { id, projectId: 'proj-a', worktree: '/srv/a/w', deletedAt: '2026-01-02T00:00:00.000Z' });
      } else if (i === 3) {
        insertThread(db, { id, projectId: 'proj-other', worktree: '/srv/other/w' });
      } else if (i === 4) {
        insertThread(db, { id, projectId: 'proj-a', worktree: '/srv/a/w', updatedAt: '2026-01-03T00:00:00.000Z' });
        insertRun(db, id, 1, 'waiting', null);
      } else if (i === 5) {
        insertThread(db, {
          id, projectId: 'proj-a', worktree: '/srv/a/w', updatedAt: '2026-01-04T00:00:00.000Z',
          archivedAt: '2025-12-02T00:00:00.000Z', relationship: 'subagent', parentThreadId: 't004',
          settledAt: '2025-12-01T00:00:00.000Z',
        });
        insertRun(db, id, 1, 'running', null);
        insertRun(db, id, 2, 'completed', '2025-12-01T12:00:00.000Z');
      } else if (i === 6) {
        insertThread(db, { id, projectId: 'proj-a', worktree: '/srv/a/w', updatedAt: '2026-01-05T00:00:00.000Z' });
        insertRun(db, id, 3, 'running', null);
        insertRun(db, id, 2, 'failed', '2026-01-01T01:00:00.000Z');
        insertRun(db, id, 1, 'queued', null);
      } else {
        insertThread(db, { id, projectId: 'proj-a', worktree: '/srv/a/w' });
      }
    }
  } finally {
    db.close();
  }

  const before = snapshotDir(dir);
  const first = readT3Page(grant, { after: null, limit: 2 });
  assert.equal(first.ok, true);
  assert.deepEqual(first.entries.map((e) => e.threadId), []);
  assert.equal(first.excluded, 2);
  assert.equal(first.next, 't001');
  assert.equal(first.truncated, false);

  const entries = [];
  let after = first.next;
  let guard = 0;
  while (after !== null) {
    const res = readT3Page(grant, { after, limit: 2 });
    assert.equal(res.ok, true);
    assert.equal(res.truncated, false);
    entries.push(...res.entries);
    after = res.next;
    guard += 1;
    assert.ok(guard < 1000, 'drain did not terminate');
  }

  const ids = entries.map((e) => e.threadId);
  assert.deepEqual(ids, ['t004', 't005', 't006']);
  assert.equal(new Set(ids).size, ids.length, 'each eligible id appears exactly once');

  const byId = new Map(entries.map((e) => [e.threadId, e]));
  assert.equal(byId.get('t004').parentId, null);
  assert.equal(byId.get('t004').status, 'waiting');
  assert.equal(byId.get('t004').completedAt, null);
  assert.equal(byId.get('t005').parentId, 't004');
  assert.equal(byId.get('t005').status, 'completed');
  assert.equal(byId.get('t005').completedAt, '2025-12-01T12:00:00.000Z');
  assert.equal(byId.get('t005').archivedAt, '2025-12-02T00:00:00.000Z');
  assert.equal(byId.get('t005').settledAt, '2025-12-01T00:00:00.000Z');
  assert.equal(byId.get('t006').status, 'running');
  assert.equal(byId.get('t006').completedAt, null);

  assert.deepEqual(snapshotDir(dir), before);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('root/worktree scope, alias, mixed and denied-parent threads never leak', () => {
  const dir = tmpDir();
  const dbPath = path.join(dir, 'statev2.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    createTables(db);
    insertProject(db, 'proj-a', '/srv/a');
    insertProject(db, 'proj-b', '/srv/b');

    insertThread(db, { id: 't_root_a2', projectId: 'proj-a', worktree: '/srv/a/w' });
    insertThread(db, { id: 't_worktree_a2', projectId: 'proj-a', worktree: '/srv/a2/w' });
    insertThread(db, { id: 't_work_worktree', projectId: 'proj-a', worktree: '/srv/a/Work/w' });
    insertThread(db, { id: 't_null_wt_ok', projectId: 'proj-a', worktree: null });
    insertThread(db, { id: 't_null_wt_denied', projectId: 'proj-a', worktree: null });
    insertThread(db, { id: 't_alias', projectId: 'proj-a', worktree: '/srv/a/../a/w' });
    insertThread(db, { id: 't_mixed', projectId: 'proj-a', worktree: '/srv/b/w' });
    insertThread(db, { id: 't_subagent', projectId: 'proj-a', worktree: '/srv/a/w', relationship: 'subagent', parentThreadId: 't_denied_parent' });
    insertThread(db, { id: 't_denied_parent', projectId: 'proj-a', worktree: '/srv/a/w' });
    insertThread(db, { id: 't_control', projectId: 'proj-a', worktree: '/srv/a/w' });
  } finally {
    db.close();
  }

  const approved = new Map([
    ['t_root_a2', { root: '/srv/a2', worktree: '/srv/a/w' }],
    ['t_worktree_a2', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['t_work_worktree', { root: '/srv/a', worktree: '/srv/a/Work/w' }],
    ['t_null_wt_ok', { root: '/srv/a', worktree: null }],
    ['t_null_wt_denied', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['t_alias', { root: '/srv/a', worktree: '/srv/a/../a/w' }],
    ['t_mixed', { root: '/srv/a', worktree: '/srv/b/w' }],
    ['t_subagent', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['t_control', { root: '/srv/a', worktree: '/srv/a/w' }],
  ]);
  const grant = makeGrant(dbPath, approved, { roots: ['/srv/a'] });

  const before = snapshotDir(dir);
  const res = readT3Page(grant, { after: null, limit: 100 });
  assert.equal(res.ok, true);
  assert.deepEqual(res.entries.map((e) => e.threadId), ['t_control', 't_null_wt_ok', 't_subagent']);
  assert.equal(res.excluded, 7);
  assert.equal(res.next, null);
  assert.equal(res.truncated, false);

  const sub = res.entries.find((e) => e.threadId === 't_subagent');
  assert.equal(sub.parentId, null, 'denied parent must not leak into parentId');

  assert.deepEqual(readT3Page({ ...grant, projectId: null }, { limit: 50 }), { ok: false, code: 'missing' });
  assert.deepEqual(readT3Page({ ...grant, environmentId: null }, { limit: 50 }), { ok: false, code: 'missing' });

  assert.deepEqual(snapshotDir(dir), before);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('SQL projection is strict and sentinel payload content never reaches output or errors', () => {
  const dir = tmpDir();
  const dbPath = path.join(dir, 'statev2.sqlite');
  const sentinel = 'SENTINEL-9f2c3d-TITLE-BODY-MESSAGE-TURN-REQUEST';
  const db = new DatabaseSync(dbPath);
  try {
    createTables(db);
    insertProject(db, 'proj-a', '/srv/a');
    insertThread(db, { id: 't_parent', projectId: 'proj-a', worktree: '/srv/a/w' });
    insertThread(db, {
      id: 't_child', projectId: 'proj-a', worktree: '/srv/a/w',
      relationship: 'subagent', parentThreadId: 't_parent', settledAt: '2026-01-01T00:00:00.000Z',
      extra: { title: sentinel, body: sentinel, messages: [sentinel], requests: [sentinel], turnItems: [sentinel] },
    });
    insertRun(db, 't_parent', 1, 'waiting', null);
    insertRun(db, 't_child', 1, 'completed', '2026-01-01T01:00:00.000Z');
  } finally {
    db.close();
  }

  const approved = new Map([
    ['t_parent', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['t_child', { root: '/srv/a', worktree: '/srv/a/w' }],
  ]);
  const grant = makeGrant(dbPath, approved);

  const recorded = [];
  const real = new DatabaseSync(dbPath, { readOnly: true });
  const wrapper = {
    prepare(sql) {
      recorded.push(sql);
      const stmt = real.prepare(sql);
      return {
        all(...args) { return stmt.all(...args); },
        get(...args) { return stmt.get(...args); },
      };
    },
  };

  try {
    const res = queryT3Page(wrapper, grant, { after: null, limit: 50 });
    assert.equal(res.ok, true);
    assert.deepEqual(res.entries.map((e) => e.threadId), ['t_child', 't_parent']);
    assert.equal(res.entries.find((e) => e.threadId === 't_child').parentId, 't_parent');

    for (const sql of recorded) {
      assert.ok(!/select\s+\*/i.test(sql), `SELECT * forbidden: ${sql}`);
      assert.ok(!/(title|body|message|turn|request)/i.test(sql), `forbidden identifier in: ${sql}`);
      if (/\bpayload_json\b/.test(sql)) {
        assert.ok(/json_extract\s*\(\s*t\.payload_json\b/i.test(sql), `payload_json must appear only inside json_extract: ${sql}`);
      }
    }

    const full = readT3Page(grant, { limit: 50 });
    assert.equal(full.ok, true);
    assert.ok(!JSON.stringify(full).includes(sentinel), 'output must not contain sentinel payload');

    const err = readT3Page({ ...grant, projectId: null }, { limit: 50 });
    assert.deepEqual(err, { ok: false, code: 'missing' });
    assert.ok(!JSON.stringify(err).includes(sentinel), 'errors must not contain sentinel payload');
  } finally {
    real.close();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('opens read-only with extensions disabled and rejects missing or linked databases', () => {
  const dir = tmpDir();
  const dbPath = path.join(dir, 'statev2.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    createTables(db);
    insertProject(db, 'proj-a', '/srv/a');
    insertThread(db, { id: 't1', projectId: 'proj-a', worktree: '/srv/a/w' });
    insertRun(db, 't1', 1, 'completed', '2026-01-01T00:00:00.000Z');
  } finally {
    db.close();
  }

  const approved = new Map([['t1', { root: '/srv/a', worktree: '/srv/a/w' }]]);
  const grant = makeGrant(dbPath, approved);
  const before = snapshotDir(dir);
  const beforeBytes = fs.readFileSync(dbPath);

  class ProbeDatabase extends DatabaseSync {
    static opened = [];
    constructor(p, opts) {
      super(p, opts);
      this.openOptions = opts;
      ProbeDatabase.opened.push(this);
    }
    close() {
      this.closeRequested = true;
    }
  }

  try {
    const res = readT3Page(grant, { limit: 50 }, ProbeDatabase);
    assert.equal(res.ok, true);
    assert.deepEqual(res.entries.map((e) => e.threadId), ['t1']);

    const opened = ProbeDatabase.opened.at(-1);
    assert.deepEqual(opened.openOptions, { readOnly: true, allowExtension: false });
    assert.throws(() => {
      opened.prepare('CREATE TABLE probe_write (id INTEGER)').run();
    }, (err) => /readonly|read-only|read only/i.test(String(err)));

    const missingPath = path.join(dir, 'missing.sqlite');
    assert.deepEqual(readT3Page({ ...grant, dbPath: missingPath }, { limit: 50 }), { ok: false, code: 'missing' });
    assert.equal(fs.existsSync(missingPath), false, 'missing database must stay absent');

    const linkPath = path.join(dir, 'link.sqlite');
    fs.symlinkSync(dbPath, linkPath);
    assert.deepEqual(readT3Page({ ...grant, dbPath: linkPath }, { limit: 50 }), { ok: false, code: 'scope' });
    fs.unlinkSync(linkPath);

    const aliasDir = path.join(dir, 'alias-dir');
    fs.symlinkSync(dir, aliasDir);
    assert.deepEqual(readT3Page({ ...grant, dbPath: path.join(aliasDir, 'statev2.sqlite') }, { limit: 50 }), { ok: false, code: 'scope' });
    fs.unlinkSync(aliasDir);

    const walPath = `${dbPath}-wal`;
    fs.writeFileSync(walPath, '');
    assert.deepEqual(readT3Page(grant, { limit: 50 }), { ok: false, code: 'scope' });
    fs.unlinkSync(walPath);
  } finally {
    for (const inst of ProbeDatabase.opened) {
      try { DatabaseSync.prototype.close.call(inst); } catch {}
    }
  }

  assert.deepEqual(snapshotDir(dir), before, 'no journal, WAL, SHM, copy or changed fixture files');
  assert.deepEqual(fs.readFileSync(dbPath), beforeBytes, 'database bytes must be unchanged');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('schema validation rejects missing run ordinal and view-replaced threads', () => {
  {
    const dir = tmpDir();
    const dbPath = path.join(dir, 'statev2.sqlite');
    const db = new DatabaseSync(dbPath);
    try {
      createTables(db, { runsWithOrdinal: false });
      insertProject(db, 'proj-a', '/srv/a');
      insertThread(db, { id: 't1', projectId: 'proj-a', worktree: '/srv/a/w' });
    } finally {
      db.close();
    }
    const grant = makeGrant(dbPath, new Map([['t1', { root: '/srv/a', worktree: '/srv/a/w' }]]));
    const before = snapshotDir(dir);
    assert.deepEqual(readT3Page(grant, { limit: 50 }), { ok: false, code: 'schema' });
    assert.deepEqual(snapshotDir(dir), before);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  {
    const dir = tmpDir();
    const dbPath = path.join(dir, 'statev2.sqlite');
    const db = new DatabaseSync(dbPath);
    try {
      createTables(db, { threadsAsView: true });
      insertProject(db, 'proj-a', '/srv/a');
    } finally {
      db.close();
    }
    const grant = makeGrant(dbPath, new Map([['t1', { root: '/srv/a', worktree: '/srv/a/w' }]]));
    const before = snapshotDir(dir);
    assert.deepEqual(readT3Page(grant, { limit: 50 }), { ok: false, code: 'schema' });
    assert.deepEqual(snapshotDir(dir), before);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

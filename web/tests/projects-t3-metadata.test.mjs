import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createMetadata, threadKey } from '../server/modules/projects/t3-metadata.mjs';

const THREADS = 'orchestration_v2_projection_threads';
const RUNS = 'orchestration_v2_projection_runs';
const PROJECTS = 'projection_projects';

const NOW = 1_700_000_000_000;
const THREAD_FIELDS = [
  'key', 'parentKey', 'environmentId', 't3ProjectId', 'threadId',
  'status', 'updatedAt', 'settledAt', 'archivedAt', 'completedAt',
].sort();

function tmpDir() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'projects-t3-metadata-')));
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

function createTables(db) {
  db.exec('PRAGMA journal_mode = DELETE');
  db.exec(`CREATE TABLE ${THREADS} (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, updated_at TEXT, archived_at TEXT, deleted_at TEXT, payload_json TEXT)`);
  db.exec(`CREATE TABLE ${PROJECTS} (project_id TEXT, workspace_root TEXT)`);
  db.exec(`CREATE TABLE ${RUNS} (thread_id TEXT, ordinal INTEGER, status TEXT, completed_at TEXT)`);
}

function insertProject(db, projectId, workspaceRoot) {
  db.prepare(`INSERT INTO ${PROJECTS} (project_id, workspace_root) VALUES (?, ?)`).run(projectId, workspaceRoot);
}

function insertRun(db, threadId, ordinal, status, completedAt) {
  db.prepare(`INSERT INTO ${RUNS} (thread_id, ordinal, status, completed_at) VALUES (?, ?, ?, ?)`)
    .run(threadId, ordinal, status, completedAt);
}

function insertThread(db, { id, projectId, worktree, updatedAt = '2026-01-01T00:00:00.000Z', archivedAt = null, deletedAt = null, relationship = null, parentThreadId = null, settledAt = null }) {
  const payload = {
    worktreePath: worktree,
    lineage: { relationshipToParent: relationship, parentThreadId },
    settledAt,
  };
  db.prepare(`INSERT INTO ${THREADS} (thread_id, project_id, updated_at, archived_at, deleted_at, payload_json) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, projectId, updatedAt, archivedAt, deletedAt, JSON.stringify(payload));
}

function makeGrant(overrides = {}) {
  return {
    scope: 'public',
    hostId: 'host-1',
    revision: 'rev-1',
    limit: 10,
    environmentId: 'env-1',
    projectId: 'proj-a',
    roots: ['/srv/a'],
    approvedThreads: new Map(),
    dbPath: '/nonexistent-fixture.sqlite',
    ...overrides,
  };
}

function makeEntry(overrides = {}) {
  return {
    environmentId: 'env-1',
    projectId: 'proj-a',
    threadId: 't1',
    parentId: null,
    status: 'completed',
    completedAt: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
    archivedAt: null,
    settledAt: null,
    ...overrides,
  };
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Map) {
    for (const [key, pair] of value) {
      deepFreeze(key);
      deepFreeze(pair);
    }
    return value;
  }
  for (const key of Object.getOwnPropertyNames(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function makeMockProof() {
  const base = {
    source: 't3', hostId: null, revision: null, configured: false, connected: false,
    lastAttemptAt: null, lastSuccessAt: null, hasMore: false, truncated: false,
    excluded: 0, gaps: [], error: null, state: 'reports-only', action: 'connect-t3',
  };
  const current = { ...base };
  const state = { grant: null, pages: [] };
  const calls = { configure: [], page: [], revoke: [], status: [] };

  const clone = (c) => ({ ...c, gaps: c.gaps.slice() });

  return {
    state,
    calls,
    configure(source, grant) {
      calls.configure.push({ source, grant });
      state.grant = grant;
      Object.assign(current, base, {
        hostId: grant.hostId,
        revision: grant.revision ?? null,
        configured: true,
        state: 'unscanned',
        action: null,
      });
      return clone(current);
    },
    page(source, token) {
      calls.page.push({ source, token });
      const item = state.pages.shift();
      if (!item) throw new Error('mock proof: no page queued');

      if (item.fail) {
        Object.assign(current, base, {
          hostId: state.grant?.hostId ?? null,
          revision: state.grant?.revision ?? null,
          configured: true,
          connected: false,
          lastAttemptAt: NOW,
          error: item.fail,
          state: 'reports-only',
          action: 'connect-t3',
        });
        return { entries: [], token: null, coverage: clone(current) };
      }

      const nextToken = item.token ?? null;
      Object.assign(current, base, {
        hostId: state.grant?.hostId ?? null,
        revision: state.grant?.revision ?? null,
        configured: true,
        connected: true,
        lastAttemptAt: NOW,
        lastSuccessAt: NOW,
        hasMore: nextToken !== null,
        truncated: false,
        excluded: item.excluded ?? 0,
        gaps: item.gaps ?? [],
        error: null,
        state: nextToken !== null ? 'partial' : 'scanned',
        action: null,
      });
      return { entries: item.entries ?? [], token: nextToken, coverage: clone(current) };
    },
    revoke(source) {
      calls.revoke.push({ source });
      Object.assign(current, base, {
        hostId: state.grant?.hostId ?? null,
        revision: state.grant?.revision ?? null,
        state: 'reports-only',
        action: 'connect-t3',
      });
      state.grant = null;
      return clone(current);
    },
    status(source) {
      calls.status.push({ source });
      return clone(current);
    },
  };
}

function assertThreadShape(thread) {
  assert.deepEqual(Object.keys(thread).sort(), THREAD_FIELDS);
}

test('drains 162 closed DELETE-journal rows at limit 2 with denied first page and reconciles a later parent', () => {
  const dir = tmpDir();
  const dbPath = path.join(dir, 'statev2.sqlite');
  const hostId = 'host-1';
  const approved = new Map([
    ['t004', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['t005', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['t006', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['t009', { root: '/srv/a', worktree: '/srv/a/w' }],
  ]);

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
          archivedAt: '2025-12-02T00:00:00.000Z', relationship: 'subagent', parentThreadId: 't009',
          settledAt: '2025-12-01T00:00:00.000Z',
        });
        insertRun(db, id, 1, 'running', null);
        insertRun(db, id, 2, 'completed', '2025-12-01T12:00:00.000Z');
      } else if (i === 6) {
        insertThread(db, { id, projectId: 'proj-a', worktree: '/srv/a/w', updatedAt: '2026-01-05T00:00:00.000Z' });
        insertRun(db, id, 3, 'running', null);
        insertRun(db, id, 2, 'failed', '2026-01-01T01:00:00.000Z');
        insertRun(db, id, 1, 'queued', null);
      } else if (i === 9) {
        insertThread(db, { id, projectId: 'proj-a', worktree: '/srv/a/w', updatedAt: '2026-01-06T00:00:00.000Z' });
        insertRun(db, id, 1, 'waiting', null);
      } else {
        insertThread(db, { id, projectId: 'proj-a', worktree: '/srv/a/w' });
      }
    }
  } finally {
    db.close();
  }

  fs.writeFileSync(path.join(dir, 'delivery.sentinel'), 'untouched\n');
  const before = snapshotDir(dir);
  const beforeBytes = fs.readFileSync(dbPath);

  const metadata = createMetadata({ now: () => NOW });
  const grant = makeGrant({
    hostId,
    limit: 2,
    approvedThreads: approved,
    dbPath,
  });
  const begun = metadata.begin(grant);
  assert.equal(begun.ok, true);
  assert.equal(begun.coverage.state, 'unscanned');

  let final = null;
  let guard = 0;
  while (true) {
    const res = metadata.step();
    guard += 1;
    assert.ok(guard < 1000, 'drain did not terminate');
    if (res.more) {
      assert.deepEqual(res.threads, [], 'threads stay empty until the final page');
    } else {
      final = res;
      break;
    }
  }

  const expectedKeys = ['t004', 't005', 't006', 't009']
    .map((id) => threadKey(hostId, 'env-1', 'proj-a', id))
    .sort();
  assert.deepEqual(final.threads.map((t) => t.key), expectedKeys);
  assert.equal(new Set(final.threads.map((t) => t.key)).size, final.threads.length);

  const byId = new Map(final.threads.map((t) => [t.threadId, t]));
  for (const thread of final.threads) assertThreadShape(thread);

  assert.equal(byId.get('t004').parentKey, null);
  assert.equal(byId.get('t004').status, 'waiting');
  assert.equal(byId.get('t004').updatedAt, Date.parse('2026-01-03T00:00:00.000Z'));
  assert.equal(byId.get('t004').completedAt, null);

  assert.equal(byId.get('t005').parentKey, threadKey(hostId, 'env-1', 'proj-a', 't009'));
  assert.equal(byId.get('t005').status, 'completed');
  assert.equal(byId.get('t005').completedAt, Date.parse('2025-12-01T12:00:00.000Z'));
  assert.equal(byId.get('t005').settledAt, Date.parse('2025-12-01T00:00:00.000Z'));
  assert.equal(byId.get('t005').archivedAt, Date.parse('2025-12-02T00:00:00.000Z'));

  assert.equal(byId.get('t006').status, 'running');
  assert.equal(byId.get('t006').completedAt, null);
  assert.equal(byId.get('t006').updatedAt, Date.parse('2026-01-05T00:00:00.000Z'));

  assert.equal(byId.get('t009').parentKey, null);
  assert.equal(byId.get('t009').status, 'waiting');

  assert.deepEqual(snapshotDir(dir), before, 'filenames, bytes and mtimes must be unchanged');
  assert.deepEqual(fs.readFileSync(dbPath), beforeBytes, 'database bytes must be unchanged');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('deduplicates overlapping pages, converts times strictly, drops unapproved identities and survives grant mutation', () => {
  const proof = makeMockProof();
  const metadata = createMetadata({ now: () => NOW, proof });
  const hostId = 'host-1';
  const approved = new Map([
    ['t1', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['t2', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['t3', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['t4', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['t5', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['tParent', { root: '/srv/a', worktree: '/srv/a/w' }],
  ]);
  const grant = makeGrant({ hostId, limit: 2, approvedThreads: approved });

  proof.state.pages.push(
    {
      token: 'tok-1',
      entries: [
        makeEntry({ threadId: 't1', status: 'completed', updatedAt: '2026-01-10T00:00:00.000Z', completedAt: '2026-01-10T01:00:00.000Z' }),
        makeEntry({ threadId: 't2', status: 'running', updatedAt: '2026-01-11T00:00:00.000Z', parentId: 'tParent' }),
        makeEntry({ threadId: 't5', status: 'running', updatedAt: '2026-02-01T00:00:00.000Z', settledAt: '2026-02-01T00:00:00.000Z', archivedAt: '2026-02-02T00:00:00.000Z', completedAt: '2026-02-03T00:00:00.000Z', parentId: 'tParent' }),
      ],
    },
    {
      token: 'tok-2',
      entries: [
        makeEntry({ threadId: 't2', status: 'completed', updatedAt: '2026-01-12T00:00:00.000Z', parentId: 'tParent', completedAt: '2026-01-12T01:00:00.000Z' }),
        makeEntry({ threadId: 't3', status: 'not-a-real-status', updatedAt: 'not-a-date', settledAt: 'garbage-date', archivedAt: 'also-bad' }),
        makeEntry({ threadId: 't4', status: 'completed', updatedAt: '2026-01-13T00:00:00.000Z', parentId: 'tUnapproved' }),
        makeEntry({ threadId: 't5', status: 'completed', updatedAt: '2026-02-01T00:00:00.000Z', parentId: 'tParent' }),
      ],
    },
    {
      token: null,
      entries: [
        makeEntry({ environmentId: 'env-2', threadId: 't1', status: 'completed', updatedAt: '2026-01-14T00:00:00.000Z' }),
        makeEntry({ threadId: 'tParent', status: 'waiting', updatedAt: '2026-01-15T00:00:00.000Z' }),
      ],
    },
  );

  const begun = metadata.begin(grant);
  assert.equal(begun.ok, true);

  // Mutating the original grant and its approved pairs after begin has no effect.
  const configuredGrant = proof.calls.configure[0].grant;
  assert.notEqual(configuredGrant, grant);
  assert.notEqual(configuredGrant.approvedThreads, grant.approvedThreads);
  grant.approvedThreads.set('t9', { root: '/srv/a', worktree: '/srv/a/w' });
  grant.approvedThreads.get('t1').root = '/srv/elsewhere';
  grant.approvedThreads.delete('tParent');
  grant.environmentId = 'env-CHANGED';
  grant.limit = 99;

  const r1 = metadata.step();
  assert.equal(r1.more, true);
  assert.deepEqual(r1.threads, []);
  const r2 = metadata.step();
  assert.equal(r2.more, true);
  assert.deepEqual(r2.threads, []);
  const r3 = metadata.step();
  assert.equal(r3.more, false);

  const threads = r3.threads;
  assert.equal(new Set(threads.map((t) => t.key)).size, threads.length, 'no duplicate keys');
  for (const thread of threads) assertThreadShape(thread);
  for (const thread of threads) {
    for (const field of ['updatedAt', 'settledAt', 'archivedAt', 'completedAt']) {
      assert.ok(thread[field] === null || typeof thread[field] === 'number', `${field} is ms or null`);
    }
  }

  const expectedKeys = ['t1', 't2', 't3', 't4', 't5', 'tParent']
    .map((id) => threadKey(hostId, 'env-1', 'proj-a', id))
    .sort();
  assert.deepEqual(threads.map((t) => t.key), expectedKeys);

  const byId = new Map(threads.map((t) => [t.threadId, t]));

  // t1 stays env-1; the same thread id in another environment is not merged in.
  assert.equal(byId.get('t1').environmentId, 'env-1');
  assert.equal(byId.get('t1').status, 'completed');
  assert.equal(byId.get('t1').updatedAt, Date.parse('2026-01-10T00:00:00.000Z'));
  assert.ok(!threads.some((t) => t.environmentId === 'env-2'), 'unapproved environment must not leak');

  // t2 keeps the newest valid updatedAt version and its approved parent.
  assert.equal(byId.get('t2').status, 'completed');
  assert.equal(byId.get('t2').updatedAt, Date.parse('2026-01-12T00:00:00.000Z'));
  assert.equal(byId.get('t2').parentKey, threadKey(hostId, 'env-1', 'proj-a', 'tParent'));

  // t3 has unknown status and all invalid date text becomes null.
  assert.equal(byId.get('t3').status, 'unknown');
  assert.equal(byId.get('t3').updatedAt, null);
  assert.equal(byId.get('t3').settledAt, null);
  assert.equal(byId.get('t3').archivedAt, null);
  assert.equal(byId.get('t3').completedAt, null);

  // t4 requested an unapproved parent, so parentKey stays null.
  assert.equal(byId.get('t4').parentKey, null);

  // t5 has two equal-version pages: the conflict clears status, parent and
  // every closure fact while keeping the equal updatedAt value.
  assert.equal(byId.get('t5').status, 'unknown');
  assert.equal(byId.get('t5').parentKey, null);
  assert.equal(byId.get('t5').updatedAt, Date.parse('2026-02-01T00:00:00.000Z'));
  assert.equal(byId.get('t5').settledAt, null);
  assert.equal(byId.get('t5').archivedAt, null);
  assert.equal(byId.get('t5').completedAt, null);

  // tParent is present at finish and has no parent of its own.
  assert.equal(byId.get('tParent').parentKey, null);
  assert.equal(byId.get('tParent').status, 'waiting');

  const serialized = JSON.stringify(threads);
  for (const leaked of ['not-a-date', 'garbage-date', 'also-bad', 'not-a-real-status', 'tUnapproved']) {
    assert.ok(!serialized.includes(leaked), `must not leak ${leaked}`);
  }

  // The configured grant is a deep copy and was not affected by later mutation.
  assert.equal(configuredGrant.environmentId, 'env-1');
  assert.equal(configuredGrant.limit, 2);
  assert.equal(configuredGrant.approvedThreads.get('t1').root, '/srv/a');
  assert.equal(configuredGrant.approvedThreads.has('tParent'), true);

  // No further reads after the final page.
  const again = metadata.step();
  assert.deepEqual(again, r3);
  assert.equal(proof.calls.page.length, 3);
});

test('begin and step never mutate frozen grants or page entries', () => {
  const proof = makeMockProof();
  const metadata = createMetadata({ now: () => NOW, proof });

  const approved = new Map([
    ['t1', { root: '/srv/a', worktree: '/srv/a/w' }],
  ]);
  const grant = deepFreeze(makeGrant({
    limit: 2,
    approvedThreads: approved,
  }));
  deepFreeze(approved);
  const entry = deepFreeze(makeEntry({ threadId: 't1', updatedAt: '2026-01-01T00:00:00.000Z' }));

  proof.state.pages.push({ token: null, entries: [entry] });

  const begun = metadata.begin(grant);
  assert.equal(begun.ok, true);
  const res = metadata.step();
  assert.equal(res.more, false);
  assert.equal(res.threads.length, 1);
  assert.equal(res.threads[0].threadId, 't1');
  assert.equal(res.threads[0].updatedAt, Date.parse('2026-01-01T00:00:00.000Z'));

  // Frozen containers are untouched by the adapter.
  assert.equal(approved.size, 1);
  assert.deepEqual(grant.roots, ['/srv/a']);
  assert.equal(grant.environmentId, 'env-1');
  assert.equal(proof.calls.page.length, 1);
});

test('schema failure after page one reports reports-only/schema/connect-t3 with no threads and stops', () => {
  const proof = makeMockProof();
  const metadata = createMetadata({ now: () => NOW, proof });
  const grant = makeGrant({
    approvedThreads: new Map([['t1', { root: '/srv/a', worktree: '/srv/a/w' }]]),
  });

  proof.state.pages.push(
    { token: 'tok-1', entries: [makeEntry({ threadId: 't1' })] },
    { fail: 'schema' },
  );

  const begun = metadata.begin(grant);
  assert.equal(begun.ok, true);

  const first = metadata.step();
  assert.equal(first.more, true);
  assert.deepEqual(first.threads, []);

  const second = metadata.step();
  assert.equal(second.more, false);
  assert.deepEqual(second.threads, [], 'staged rows are discarded on failure');
  assert.equal(second.coverage.error, 'schema');
  assert.equal(second.coverage.state, 'reports-only');
  assert.equal(second.coverage.action, 'connect-t3');

  const third = metadata.step();
  assert.deepEqual(third.threads, []);
  assert.equal(third.more, false);
  assert.equal(third.coverage.error, 'schema');
  assert.equal(third.coverage.state, 'reports-only');
  assert.equal(third.coverage.action, 'connect-t3');
  assert.equal(proof.calls.page.length, 2, 'no stale reads after failure');
});

test('revoke halfway and invalid scope replacement leave no stale reads or sidecars', () => {
  const dir = tmpDir();
  const dbPath = path.join(dir, 'statev2.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    createTables(db);
    insertProject(db, 'proj-a', '/srv/a');
    insertThread(db, { id: 't1', projectId: 'proj-a', worktree: '/srv/a/w', updatedAt: '2026-01-01T00:00:00.000Z' });
    insertRun(db, 't1', 1, 'completed', '2026-01-01T01:00:00.000Z');
    insertThread(db, { id: 't2', projectId: 'proj-a', worktree: '/srv/a/w', updatedAt: '2026-01-02T00:00:00.000Z' });
    insertRun(db, 't2', 1, 'waiting', null);
  } finally {
    db.close();
  }

  fs.writeFileSync(path.join(dir, 'delivery.sentinel'), 'untouched\n');
  const before = snapshotDir(dir);
  const beforeBytes = fs.readFileSync(dbPath);

  const metadata = createMetadata({ now: () => NOW });
  const grant = makeGrant({
    limit: 1,
    approvedThreads: new Map([
      ['t1', { root: '/srv/a', worktree: '/srv/a/w' }],
      ['t2', { root: '/srv/a', worktree: '/srv/a/w' }],
    ]),
    dbPath,
  });

  const begun = metadata.begin(grant);
  assert.equal(begun.ok, true);
  const first = metadata.step();
  assert.equal(first.more, true, 'limit 1 leaves a second page, so the scan is still open');
  assert.deepEqual(first.threads, [], 'threads stay empty until the final page');

  const revoked = metadata.revoke();
  assert.equal(revoked.state, 'reports-only');
  assert.equal(revoked.action, 'connect-t3');

  const bad = metadata.begin({ ...grant, scope: 'private' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'scope');

  const after = metadata.step();
  assert.deepEqual(after.threads, []);
  assert.equal(after.more, false);
  assert.equal(after.coverage.error, null, 'a stale page call would report revoked');
  assert.equal(after.coverage.state, 'reports-only');
  assert.equal(after.coverage.action, 'connect-t3');

  const missing = metadata.begin({ ...grant, approvedThreads: undefined });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'missing');

  assert.deepEqual(snapshotDir(dir), before, 'no journal, WAL, SHM, copy or changed fixture files');
  assert.deepEqual(fs.readFileSync(dbPath), beforeBytes, 'database bytes must be unchanged');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('begin denies missing, non-public and malformed grants without configuring proof', () => {
  const proof = makeMockProof();
  const metadata = createMetadata({ now: () => NOW, proof });
  const valid = makeGrant({
    approvedThreads: new Map([['t1', { root: '/srv/a', worktree: '/srv/a/w' }]]),
  });

  const cases = [
    [null, 'missing'],
    ['nope', 'missing'],
    [{ ...valid, scope: 'private' }, 'scope'],
    [{ ...valid, approvedThreads: undefined }, 'missing'],
    [{ ...valid, approvedThreads: { t1: { root: '/srv/a', worktree: '/srv/a/w' } } }, 'missing'],
    [{ ...valid, limit: 0 }, 'missing'],
    [{ ...valid, limit: 101 }, 'missing'],
    [{ ...valid, limit: 1.5 }, 'missing'],
    [{ ...valid, hostId: '' }, 'missing'],
    [{ ...valid, environmentId: '' }, 'missing'],
    [{ ...valid, projectId: '' }, 'missing'],
  ];

  for (const [grant, code] of cases) {
    const res = metadata.begin(grant);
    assert.equal(res.ok, false);
    assert.equal(res.code, code);
    assert.equal(res.coverage.state, 'reports-only');
  }
  assert.equal(proof.calls.configure.length, 0, 'denied begins never configure proof');
  assert.equal(proof.calls.page.length, 0);

  const step = metadata.step();
  assert.deepEqual(step.threads, []);
  assert.equal(step.more, false);
  assert.equal(step.coverage.state, 'reports-only');
  assert.equal(proof.calls.page.length, 0, 'no reads after denied begin');
});

test('threadKey is injective across environment, project and thread ids and rejects invalid parts', () => {
  const base = threadKey('host-1', 'env-1', 'proj-a', 't1');
  assert.notEqual(base, threadKey('host-1', 'env-2', 'proj-a', 't1'));
  assert.notEqual(base, threadKey('host-1', 'env-1', 'proj-b', 't1'));
  assert.notEqual(base, threadKey('host-1', 'env-1', 'proj-a', 't2'));
  assert.notEqual(base, threadKey('host-2', 'env-1', 'proj-a', 't1'));
  assert.equal(typeof base, 'string');
  assert.equal(base.length, 64);

  assert.throws(() => threadKey('', 'env-1', 'proj-a', 't1'));

  // The JSON tuple key is non-empty even when a tuple member is empty, so only
  // the owner id is rejected by sourceId; the other parts stay injective.
  assert.equal(typeof threadKey('host-1', '', 'proj-a', 't1'), 'string');
  assert.notEqual(base, threadKey('host-1', '', 'proj-a', 't1'));
  assert.equal(typeof threadKey('host-1', 'env-1', '', 't1'), 'string');
  assert.notEqual(base, threadKey('host-1', 'env-1', '', 't1'));
  assert.equal(typeof threadKey('host-1', 'env-1', 'proj-a', ''), 'string');
  assert.notEqual(base, threadKey('host-1', 'env-1', 'proj-a', ''));
});

test('identical rows on overlapping pages at equal updatedAt preserve their facts', () => {
  const proof = makeMockProof();
  const metadata = createMetadata({ now: () => NOW, proof });
  const hostId = 'host-1';
  const approved = new Map([
    ['t1', { root: '/srv/a', worktree: '/srv/a/w' }],
    ['tParent', { root: '/srv/a', worktree: '/srv/a/w' }],
  ]);
  const grant = makeGrant({ hostId, limit: 2, approvedThreads: approved });
  const T = '2026-03-01T00:00:00.000Z';
  const pageOne = makeEntry({
    threadId: 't1',
    status: 'completed',
    parentId: 'tParent',
    updatedAt: T,
    settledAt: '2026-03-01T00:30:00.000Z',
    completedAt: '2026-03-01T01:00:00.000Z',
    archivedAt: null,
  });
  const pageTwo = makeEntry({
    threadId: 't1',
    status: 'completed',
    parentId: 'tParent',
    updatedAt: T,
    settledAt: '2026-03-01T00:30:00.000Z',
    completedAt: '2026-03-01T01:00:00.000Z',
    archivedAt: null,
  });

  proof.state.pages.push(
    { token: 'tok-1', entries: [pageOne] },
    {
      token: null,
      entries: [
        pageTwo,
        makeEntry({ threadId: 'tParent', status: 'waiting', updatedAt: '2026-03-02T00:00:00.000Z' }),
      ],
    },
  );

  const begun = metadata.begin(grant);
  assert.equal(begun.ok, true);
  const r1 = metadata.step();
  assert.equal(r1.more, true);
  assert.deepEqual(r1.threads, []);
  const r2 = metadata.step();
  assert.equal(r2.more, false);

  assert.equal(r2.threads.length, 2);
  const byId = new Map(r2.threads.map((t) => [t.threadId, t]));
  assert.equal(byId.get('t1').status, 'completed');
  assert.equal(byId.get('t1').parentKey, threadKey(hostId, 'env-1', 'proj-a', 'tParent'));
  assert.equal(byId.get('t1').updatedAt, Date.parse(T));
  assert.equal(byId.get('t1').settledAt, Date.parse('2026-03-01T00:30:00.000Z'));
  assert.equal(byId.get('t1').completedAt, Date.parse('2026-03-01T01:00:00.000Z'));
  assert.equal(byId.get('t1').archivedAt, null);
  assert.equal(byId.get('tParent').parentKey, null);
});

test('genuine equal-time conflicts stay unknown across any ordering including a third repeat', () => {
  const T = '2026-03-01T00:00:00.000Z';
  const A = () => makeEntry({
    threadId: 't1',
    status: 'completed',
    updatedAt: T,
    completedAt: '2026-03-01T01:00:00.000Z',
  });
  const B = () => makeEntry({ threadId: 't1', status: 'running', updatedAt: T });

  const orderings = [
    [A(), B()],
    [B(), A()],
    [A(), B(), A()],
    [A(), A(), B()],
    [B(), A(), B()],
    [A(), B(), B()],
  ];

  for (const entries of orderings) {
    const proof = makeMockProof();
    const metadata = createMetadata({ now: () => NOW, proof });
    const approved = new Map([['t1', { root: '/srv/a', worktree: '/srv/a/w' }]]);
    const grant = makeGrant({ hostId: 'host-1', limit: 2, approvedThreads: approved });
    proof.state.pages.push({ token: null, entries });

    assert.equal(metadata.begin(grant).ok, true);
    const res = metadata.step();
    assert.equal(res.more, false);
    assert.equal(res.threads.length, 1);
    const t1 = res.threads[0];
    assert.equal(t1.status, 'unknown');
    assert.equal(t1.parentKey, null);
    assert.equal(t1.settledAt, null);
    assert.equal(t1.archivedAt, null);
    assert.equal(t1.completedAt, null);
    assert.equal(t1.updatedAt, Date.parse(T));
  }
});

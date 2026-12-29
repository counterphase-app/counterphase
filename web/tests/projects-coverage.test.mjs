import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coverage } from '../server/modules/projects/coverage.mjs';

const ALLOWED_KEYS = [
  'source',
  'hostId',
  'revision',
  'configured',
  'connected',
  'lastAttemptAt',
  'lastSuccessAt',
  'hasMore',
  'truncated',
  'excluded',
  'gaps',
  'error',
  'state',
  'action',
];

function configure(source, hostId, revision) {
  return { source, hostId, revision, type: 'configure' };
}

function page(source, hostId, revision, extra = {}) {
  return {
    source,
    hostId,
    revision,
    type: 'page',
    hasMore: false,
    truncated: false,
    excluded: 0,
    gaps: [],
    ...extra,
  };
}

test('configure resets to unscanned, disconnected, null times and empty history', () => {
  const s = coverage(null, configure('workspace', 'h1', 1), 10);
  assert.deepEqual(Object.keys(s).sort(), [...ALLOWED_KEYS].sort());
  assert.equal(s.source, 'workspace');
  assert.equal(s.hostId, 'h1');
  assert.equal(s.revision, 1);
  assert.equal(s.configured, true);
  assert.equal(s.connected, false);
  assert.equal(s.lastAttemptAt, null);
  assert.equal(s.lastSuccessAt, null);
  assert.equal(s.hasMore, false);
  assert.equal(s.truncated, false);
  assert.equal(s.excluded, 0);
  assert.deepEqual(s.gaps, []);
  assert.equal(s.error, null);
  assert.equal(s.state, 'unscanned');
  assert.equal(s.action, null);
});

test('configure at 1, page at 2, disconnect at 3 gives last success 2 and clears connected', () => {
  let s = coverage(null, configure('workspace', 'h1', 1), 1);
  s = coverage(s, page('workspace', 'h1', 1), 2);
  assert.equal(s.connected, true);
  assert.equal(s.lastAttemptAt, 2);
  assert.equal(s.lastSuccessAt, 2);

  s = coverage(s, { source: 'workspace', hostId: 'h1', revision: 1, type: 'disconnect' }, 3);
  assert.equal(s.connected, false);
  assert.equal(s.lastAttemptAt, 3);
  assert.equal(s.lastSuccessAt, 2);
  assert.equal(s.configured, true);
  assert.equal(s.state, 'unavailable');
  assert.equal(s.action, 'select-folder');
});

test('schema failure before first success keeps null last success and visible schema code', () => {
  const s = coverage(
    null,
    { source: 't3', hostId: 'h1', revision: 1, type: 'fail', code: 'schema' },
    5,
  );
  assert.equal(s.lastSuccessAt, null);
  assert.equal(s.lastAttemptAt, 5);
  assert.equal(s.connected, false);
  assert.equal(s.error, 'schema');
  assert.equal(s.state, 'reports-only');
  assert.equal(s.action, 'connect-t3');
});

test('missing workspace maps to unavailable and select-folder', () => {
  const s = coverage(
    null,
    { source: 'workspace', hostId: 'h1', revision: 1, type: 'fail', code: 'missing' },
    5,
  );
  assert.equal(s.error, 'missing');
  assert.equal(s.state, 'unavailable');
  assert.equal(s.action, 'select-folder');
  assert.equal(s.connected, false);
});

test('final empty page cannot erase prior truncation, missing map/tasks/advisers or exclusion count', () => {
  let s = coverage(null, configure('workspace', 'h1', 1), 1);
  s = coverage(
    s,
    page('workspace', 'h1', 1, {
      hasMore: true,
      truncated: true,
      excluded: 3,
      gaps: ['missing-map', 'missing-tasks', 'missing-advisers'],
    }),
    2,
  );
  assert.equal(s.truncated, true);
  assert.equal(s.excluded, 3);
  assert.deepEqual(s.gaps, ['missing-map', 'missing-tasks', 'missing-advisers']);
  assert.equal(s.state, 'partial');

  s = coverage(s, page('workspace', 'h1', 1, { hasMore: false, truncated: false, excluded: 0, gaps: [] }), 3);
  assert.equal(s.truncated, true);
  assert.equal(s.excluded, 3);
  assert.deepEqual(s.gaps, ['missing-map', 'missing-tasks', 'missing-advisers']);
  assert.equal(s.state, 'partial');
});

test('clean two-page inventory accumulates exclusions and ends scanned within the grant', () => {
  let s = coverage(null, configure('workspace', 'h1', 1), 1);
  s = coverage(s, page('workspace', 'h1', 1, { hasMore: true, excluded: 2 }), 2);
  assert.equal(s.state, 'partial');
  assert.equal(s.excluded, 2);
  s = coverage(s, page('workspace', 'h1', 1, { hasMore: false, excluded: 1 }), 3);
  assert.equal(s.state, 'scanned');
  assert.equal(s.excluded, 3);
  assert.equal(s.connected, true);
  assert.equal(s.lastSuccessAt, 3);
});

test('truncation sticks until a fresh configure', () => {
  let s = coverage(null, configure('workspace', 'h1', 1), 1);
  s = coverage(s, page('workspace', 'h1', 1, { truncated: true }), 2);
  assert.equal(s.truncated, true);
  s = coverage(s, configure('workspace', 'h1', 2), 4);
  assert.equal(s.truncated, false);
  assert.equal(s.excluded, 0);
  assert.equal(s.revision, 2);
  assert.equal(s.state, 'unscanned');
});

test('revoke clears the grant and replaying an old page does not resurrect it', () => {
  let s = coverage(null, configure('workspace', 'h1', 1), 1);
  s = coverage(s, page('workspace', 'h1', 1, { excluded: 4 }), 2);
  assert.equal(s.connected, true);

  const revoked = coverage(s, { source: 'workspace', hostId: 'h1', revision: 1, type: 'revoke' }, 10);
  assert.equal(revoked.configured, false);
  assert.equal(revoked.connected, false);
  assert.equal(revoked.lastAttemptAt, null);
  assert.equal(revoked.lastSuccessAt, null);
  assert.equal(revoked.excluded, 0);
  assert.deepEqual(revoked.gaps, []);

  const replay = coverage(revoked, page('workspace', 'h1', 1, { excluded: 2 }), 11);
  assert.equal(replay.configured, false);
  assert.equal(replay.connected, false);
  assert.equal(replay.lastSuccessAt, null);
  assert.equal(replay.excluded, 0);
});

test('stale page events are ignored', () => {
  let s = coverage(null, configure('workspace', 'h1', 1), 1);
  s = coverage(s, page('workspace', 'h1', 1), 2);
  const stale = coverage(s, page('workspace', 'h1', 2), 3);
  assert.equal(stale.revision, 1);
  assert.equal(stale.lastSuccessAt, 2);
  assert.equal(stale.connected, true);
});

test('failure preserves same-grant last success and retains earlier t3 schema error', () => {
  let s = coverage(null, configure('t3', 'h1', 1), 1);
  s = coverage(s, page('t3', 'h1', 1), 2);
  s = coverage(s, { source: 't3', hostId: 'h1', revision: 1, type: 'fail', code: 'schema' }, 4);
  assert.equal(s.lastSuccessAt, 2);
  assert.equal(s.lastAttemptAt, 4);
  assert.equal(s.connected, false);
  assert.equal(s.error, 'schema');
  assert.equal(s.state, 'reports-only');
  assert.equal(s.action, 'connect-t3');

  s = coverage(s, { source: 't3', hostId: 'h1', revision: 1, type: 'fail', code: 'unavailable' }, 5);
  assert.equal(s.error, 'schema');
  assert.equal(s.state, 'reports-only');
  assert.equal(s.action, 'connect-t3');
});

test('injected path, title, raw error and cursor canaries never serialise', () => {
  let s = coverage(null, configure('workspace', 'h1', 1), 1);
  s = coverage(
    s,
    {
      source: 'workspace',
      hostId: 'h1',
      revision: 1,
      type: 'page',
      hasMore: false,
      truncated: false,
      excluded: 1,
      gaps: ['missing-map', '/secret/gap-path'],
      path: '/secret/home',
      title: 'secret title',
      rawError: 'boom-secret',
      cursor: 'cursor-secret',
    },
    2,
  );
  const failed = coverage(
    s,
    {
      source: 'workspace',
      hostId: 'h1',
      revision: 1,
      type: 'fail',
      code: 'SQLITE_ERROR: /Users/secret/db.sqlite',
      rawError: 'driver-secret',
    },
    3,
  );
  const json = JSON.stringify([s, failed]);
  assert.ok(!json.includes('/secret/home'));
  assert.ok(!json.includes('/secret/gap-path'));
  assert.ok(!json.includes('secret title'));
  assert.ok(!json.includes('boom-secret'));
  assert.ok(!json.includes('cursor-secret'));
  assert.ok(!json.includes('SQLITE_ERROR'));
  assert.ok(!json.includes('driver-secret'));
  assert.equal(failed.error, 'unknown');
  assert.deepEqual(Object.keys(s).sort(), [...ALLOWED_KEYS].sort());
  assert.deepEqual(Object.keys(failed).sort(), [...ALLOWED_KEYS].sort());
});

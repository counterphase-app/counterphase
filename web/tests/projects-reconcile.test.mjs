import { test } from 'node:test';
import assert from 'node:assert/strict';

import { reconcile } from '../server/modules/projects/reconcile.mjs';
import { threadKey } from '../server/modules/projects/t3-metadata.mjs';
import { sessionKey } from '../server/modules/projects/hook-facts.mjs';
import { sourceId } from '../server/modules/projects/records.mjs';
import { buildT3ThreadLink } from '../server/modules/sessions/attention.mjs';

const HOST = 'host-1';
const ENV = 'env-1';
const T3P = 't3p';
const AGENT = 'agent-a';

const STREAM_FIELDS = ['projectId', 'streamId', 'reportKeys', 'threadKeys', 'sessionKeys', 'liveRun', 'closedRun', 'hint'].sort();

const claudeKey = (id) => sessionKey(HOST, 'claude', id);
const codexKey = (id) => sessionKey(HOST, 'codex', id);
const tKey = (id, environmentId = ENV) => threadKey(HOST, environmentId, T3P, id);
const rKey = (eventId) => sourceId('report', AGENT, 'event', eventId);

// ---------------------------------------------------------------------------
// Fixture builders (shaped like 2c rows and 3a/3b/3c/3d/3e output records).
// ---------------------------------------------------------------------------

function projectRow(id, title = 'CANARY-TITLE') {
  return { kind: 'project', id, title, lifecycle: 'active', bindingIds: [], changedAt: 1 };
}

function streamRow(id, projectId, { parentId = null, latestUpdate = 'CANARY-UPDATE' } = {}) {
  return { kind: 'stream', id, projectId, parentId, role: 'builder', goalIds: [], lifecycle: 'active', latestUpdate };
}

function taskRow(id, projectId, streamId, title = 'CANARY-TASK') {
  return {
    kind: 'task',
    id,
    projectId,
    streamId,
    title,
    goalId: `g-${id}`,
    state: 'open',
    due: '2026-12-20',
    accepts: 'reported',
  };
}

function thread(threadId, { status = 'completed', settledAt = null, updatedAt = 1, environmentId = ENV } = {}) {
  return {
    key: tKey(threadId, environmentId),
    parentKey: null,
    environmentId,
    t3ProjectId: T3P,
    threadId,
    status,
    updatedAt,
    settledAt,
    archivedAt: null,
    completedAt: null,
  };
}

function link(threadId, projectId, streamId, { parentStreamId = null, environmentId = ENV } = {}) {
  return {
    key: tKey(threadId, environmentId),
    projectId,
    streamId,
    parentStreamId,
    href: buildT3ThreadLink(environmentId, threadId),
  };
}

function receipt(eventId, projectId, stored) {
  return { key: rKey(eventId), projectId, stored };
}

function hookFact(sessionKeyValue, kind, at, turnId = '') {
  // A deterministic, per-event key in the spirit of 3d's
  // sourceId('hook', hostId, 'event', dedupeKeyOf(event)); only its uniqueness
  // matters to reconcile (dedupe and tie-break).
  return {
    sessionKey: sessionKeyValue,
    key: sourceId('hook', HOST, 'event', `${sessionKeyValue}\u0000${turnId}\u0000${kind}`),
    at,
    kind,
  };
}

function logFact(sessionKeyValue, kind, at) {
  return { sessionKey: sessionKeyValue, at, kind };
}

function sessions({ runIds = [], saved = [], threaded = [], repos = [], repoStreams = [] } = {}) {
  return { runIds, saved, threaded, repos, repoStreams };
}

function shuffle(values) {
  const out = [...values];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  for (const key of Object.getOwnPropertyNames(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function streamBy(result, streamId) {
  return result.streams.find((one) => one.streamId === streamId);
}

// ---------------------------------------------------------------------------

test('one update, its retry and echo, two Stop forwards, a log reply and a linked running child reconcile to one report, one session, one thread and a live run', () => {
  const rows = [
    projectRow('p1'),
    streamRow('adv-1', 'p1'),
    streamRow('run-1', 'p1', { parentId: 'adv-1' }),
    taskRow('task-1', 'p1', 'run-1'),
  ];
  const kReport = rKey('evt-1');
  const sess1 = claudeKey('sess-1');

  const input = {
    rows,
    receipts: [
      receipt('evt-1', 'p1', [
        { id: 'run-1', revision: 5 },
        { id: 'task-1', revision: 3 },
      ]),
      // Retry: same event key, reordered stored entries.
      receipt('evt-1', 'p1', [
        { id: 'task-1', revision: 3 },
        { id: 'run-1', revision: 5 },
      ]),
      // agent-mcp-update echo — a different shape that must be ignored.
      { agentId: AGENT, program: 'claude', at: 999, entries: [{ kind: 'stream', ref: 'run-1', title: 'CANARY-ECHO', latestUpdate: 'CANARY-ECHO' }] },
    ],
    threads: [thread('t-run-1', { status: 'running', settledAt: null, updatedAt: 6000 })],
    links: [link('t-run-1', 'p1', 'run-1', { parentStreamId: 'adv-1' })],
    hooks: [
      hookFact(sess1, 'stop', 1000, 'turn-1'),
      hookFact(sess1, 'stop', 1500, 'turn-2'),
    ],
    logs: [logFact(sess1, 'replied', 2000)],
    sessions: sessions({
      runIds: ['run-1'],
      saved: [{ sessionKey: sess1, projectId: 'p1', streamId: 'run-1' }],
    }),
  };

  const expected = {
    streams: [
      { projectId: 'p1', streamId: 'adv-1', reportKeys: [], threadKeys: [], sessionKeys: [], liveRun: false, closedRun: false, hint: null },
      { projectId: 'p1', streamId: 'run-1', reportKeys: [kReport], threadKeys: [tKey('t-run-1')], sessionKeys: [sess1], liveRun: true, closedRun: false, hint: { kind: 'stop', at: 1500 } },
    ],
    unmatched: [],
  };

  const result = reconcile(input);
  assert.deepEqual(result, expected);
  for (const stream of result.streams) assert.deepEqual(Object.keys(stream).sort(), STREAM_FIELDS);

  // Shuffle every input and compare exact JSON — the reduction is order-free.
  const shuffled = {
    rows: shuffle(rows),
    receipts: shuffle(input.receipts),
    threads: shuffle(input.threads),
    links: shuffle(input.links),
    hooks: shuffle(input.hooks),
    logs: shuffle(input.logs),
    sessions: sessions({ runIds: ['run-1'], saved: [{ sessionKey: sess1, projectId: 'p1', streamId: 'run-1' }] }),
  };
  assert.equal(JSON.stringify(reconcile(shuffled)), JSON.stringify(result));
});

test('settling a child closes only that single-run stream; restarting keeps it live and late Stop, permission or newer log cannot close it', () => {
  const rows = [projectRow('p1'), streamRow('adv-1', 'p1'), streamRow('run-1', 'p1', { parentId: 'adv-1' })];
  const links = [link('t-run-1', 'p1', 'run-1', { parentStreamId: 'adv-1' })];
  const sess1 = claudeKey('sess-1');

  const settled = reconcile({
    rows,
    receipts: [],
    threads: [thread('t-run-1', { status: 'completed', settledAt: 5000, updatedAt: 4000 })],
    links,
    hooks: [],
    logs: [],
    sessions: sessions({ runIds: ['run-1'] }),
  });
  assert.equal(streamBy(settled, 'run-1').closedRun, true);
  assert.equal(streamBy(settled, 'run-1').liveRun, false);
  assert.equal(streamBy(settled, 'adv-1').closedRun, false, 'closure never propagates to a parent adviser');

  // Restart the child: live status wins over the stale settledAt.
  const restarted = reconcile({
    rows,
    receipts: [],
    threads: [thread('t-run-1', { status: 'running', settledAt: 5000, updatedAt: 6000 })],
    links,
    hooks: [hookFact(sess1, 'stop', 7000, 'turn-9'), hookFact(codexKey('sess-2'), 'permission_request', 8000)],
    logs: [logFact(sess1, 'replied', 9000)],
    sessions: sessions({
      runIds: ['run-1'],
      saved: [
        { sessionKey: sess1, projectId: 'p1', streamId: 'run-1' },
        { sessionKey: codexKey('sess-2'), projectId: 'p1', streamId: 'run-1' },
      ],
    }),
  });
  assert.equal(streamBy(restarted, 'run-1').liveRun, true);
  assert.equal(streamBy(restarted, 'run-1').closedRun, false, 'late Stop, permission or newer log must not close a live run');
  assert.equal(streamBy(restarted, 'adv-1').closedRun, false);

  // An unknown or non-live status without explicit settlement never closes.
  const unsettled = reconcile({
    rows,
    receipts: [],
    threads: [thread('t-run-1', { status: 'unknown', settledAt: 5000 })],
    links,
    hooks: [],
    logs: [],
    sessions: sessions({ runIds: ['run-1'] }),
  });
  assert.equal(streamBy(unsettled, 'run-1').closedRun, false);
  assert.equal(streamBy(unsettled, 'run-1').liveRun, false);
});

test('two worktrees with one common directory and different subpaths stay separate; an ambiguous directory is unmatched', () => {
  const rows = [projectRow('p1'), streamRow('run-1', 'p1'), streamRow('run-2', 'p1')];
  const sessA = claudeKey('sess-a');
  const sessB = claudeKey('sess-b');

  const result = reconcile({
    rows,
    receipts: [],
    threads: [],
    links: [],
    hooks: [],
    logs: [],
    sessions: sessions({
      repos: [
        { sessionKey: sessA, commonDir: '/repo', subpath: 'apps/one' },
        { sessionKey: sessB, commonDir: '/repo', subpath: 'apps/two' },
      ],
      repoStreams: [
        { commonDir: '/repo', subpath: 'apps/one', projectId: 'p1', streamId: 'run-1' },
        { commonDir: '/repo', subpath: 'apps/two', projectId: 'p1', streamId: 'run-2' },
      ],
    }),
  });

  assert.deepEqual(result.unmatched, []);
  assert.deepEqual(streamBy(result, 'run-1').sessionKeys, [sessA]);
  assert.deepEqual(streamBy(result, 'run-2').sessionKeys, [sessB]);

  // Two repo entries resolve one (commonDir, subpath): ambiguous → unmatched.
  const ambiguous = reconcile({
    rows,
    receipts: [],
    threads: [],
    links: [],
    hooks: [],
    logs: [],
    sessions: sessions({
      repos: [{ sessionKey: sessA, commonDir: '/repo', subpath: 'shared' }],
      repoStreams: [
        { commonDir: '/repo', subpath: 'shared', projectId: 'p1', streamId: 'run-1' },
        { commonDir: '/repo', subpath: 'shared', projectId: 'p1', streamId: 'run-2' },
      ],
    }),
  });
  assert.deepEqual(ambiguous.unmatched, [sessA]);
  assert.deepEqual(streamBy(ambiguous, 'run-1').sessionKeys, []);
  assert.deepEqual(streamBy(ambiguous, 'run-2').sessionKeys, []);
});

test('session resolution prefers saved mapping, then explicit linked thread, then unique repository plus subpath', () => {
  const rows = [projectRow('p1'), streamRow('run-1', 'p1'), streamRow('run-2', 'p1'), streamRow('run-3', 'p1')];
  const sess = claudeKey('sess-1');
  const threads = [thread('t-run-2', { status: 'running' })];
  const links = [link('t-run-2', 'p1', 'run-2')];

  // Saved mapping wins over both lower tiers.
  const savedWins = reconcile({
    rows,
    receipts: [],
    threads,
    links,
    hooks: [],
    logs: [],
    sessions: sessions({
      saved: [{ sessionKey: sess, projectId: 'p1', streamId: 'run-1' }],
      threaded: [{ sessionKey: sess, threadKey: tKey('t-run-2') }],
      repos: [{ sessionKey: sess, commonDir: '/repo', subpath: 'apps/three' }],
      repoStreams: [{ commonDir: '/repo', subpath: 'apps/three', projectId: 'p1', streamId: 'run-3' }],
    }),
  });
  assert.deepEqual(streamBy(savedWins, 'run-1').sessionKeys, [sess]);
  assert.deepEqual(savedWins.unmatched, []);

  // Without saved, the explicit linked thread resolves.
  const threadWins = reconcile({
    rows,
    receipts: [],
    threads,
    links,
    hooks: [],
    logs: [],
    sessions: sessions({
      threaded: [{ sessionKey: sess, threadKey: tKey('t-run-2') }],
      repos: [{ sessionKey: sess, commonDir: '/repo', subpath: 'apps/three' }],
      repoStreams: [{ commonDir: '/repo', subpath: 'apps/three', projectId: 'p1', streamId: 'run-3' }],
    }),
  });
  assert.deepEqual(streamBy(threadWins, 'run-2').sessionKeys, [sess]);
  assert.deepEqual(threadWins.unmatched, []);

  // Without saved or threaded, the unique repository + subpath resolves.
  const repoWins = reconcile({
    rows,
    receipts: [],
    threads: [],
    links: [],
    hooks: [],
    logs: [],
    sessions: sessions({
      repos: [{ sessionKey: sess, commonDir: '/repo', subpath: 'apps/three' }],
      repoStreams: [{ commonDir: '/repo', subpath: 'apps/three', projectId: 'p1', streamId: 'run-3' }],
    }),
  });
  assert.deepEqual(streamBy(repoWins, 'run-3').sessionKeys, [sess]);
  assert.deepEqual(repoWins.unmatched, []);

  // Conflicting saved mappings are ambiguous → unmatched, no fall-through.
  const conflicted = reconcile({
    rows,
    receipts: [],
    threads,
    links,
    hooks: [],
    logs: [],
    sessions: sessions({
      saved: [
        { sessionKey: sess, projectId: 'p1', streamId: 'run-1' },
        { sessionKey: sess, projectId: 'p1', streamId: 'run-2' },
      ],
      threaded: [{ sessionKey: sess, threadKey: tKey('t-run-2') }],
    }),
  });
  assert.deepEqual(conflicted.unmatched, [sess]);
  assert.deepEqual(streamBy(conflicted, 'run-1').sessionKeys, []);
});

test('removing bindings and revoking a source rebuilds cleanly without mutating frozen inputs or leaking stale links', () => {
  const rows = deepFreeze([projectRow('p1'), streamRow('adv-1', 'p1'), streamRow('run-1', 'p1', { parentId: 'adv-1' })]);
  const kReport = rKey('evt-x');
  const sess1 = claudeKey('sess-1');

  const full = {
    rows,
    receipts: deepFreeze([receipt('evt-x', 'p1', [{ id: 'run-1', revision: 1 }])]),
    threads: deepFreeze([thread('t-run-1', { status: 'running' })]),
    links: deepFreeze([link('t-run-1', 'p1', 'run-1', { parentStreamId: 'adv-1' })]),
    hooks: deepFreeze([hookFact(sess1, 'stop', 1000, 'turn-1')]),
    logs: deepFreeze([logFact(sess1, 'replied', 2000)]),
    sessions: sessions({ runIds: ['run-1'], saved: [{ sessionKey: sess1, projectId: 'p1', streamId: 'run-1' }] }),
  };

  const first = reconcile(full);
  assert.deepEqual(streamBy(first, 'run-1').reportKeys, [kReport]);
  assert.deepEqual(streamBy(first, 'run-1').threadKeys, [tKey('t-run-1')]);
  assert.deepEqual(streamBy(first, 'run-1').sessionKeys, [sess1]);
  assert.equal(streamBy(first, 'run-1').liveRun, true);

  const firstJson = JSON.stringify(first);

  // Mutating the returned arrays must not affect a later call (fresh copies).
  first.streams[0].reportKeys.push('x');
  first.unmatched.push('y');
  assert.equal(JSON.stringify(reconcile(full)), firstJson);

  // Remove bindings (no links) and revoke the T3 source (no threads), drop the
  // receipt and the saved session mapping; the same frozen rows stay in place.
  const rebuilt = reconcile({
    rows,
    receipts: [],
    threads: [],
    links: [],
    hooks: [],
    logs: [],
    sessions: sessions({ runIds: ['run-1'] }),
  });
  assert.deepEqual(rebuilt, {
    streams: [
      { projectId: 'p1', streamId: 'adv-1', reportKeys: [], threadKeys: [], sessionKeys: [], liveRun: false, closedRun: false, hint: null },
      { projectId: 'p1', streamId: 'run-1', reportKeys: [], threadKeys: [], sessionKeys: [], liveRun: false, closedRun: false, hint: null },
    ],
    unmatched: [],
  });
});

test('business fields, evidence, titles, paths and hidden keys never leak into the result', () => {
  const rows = [projectRow('p1'), streamRow('run-1', 'p1'), taskRow('task-1', 'p1', 'run-1')];
  const sess1 = claudeKey('sess-1');
  const sess2 = claudeKey('sess-2');

  const result = reconcile({
    rows,
    receipts: [receipt('evt-1', 'p1', [{ id: 'run-1', revision: 1 }, { id: 'task-1', revision: 2 }])],
    threads: [thread('t-run-1', { status: 'running' }), thread('t-hidden', { status: 'running' })],
    links: [link('t-run-1', 'p1', 'run-1'), link('t-hidden', 'p1', 'hidden-1')],
    hooks: [hookFact(sess1, 'stop', 1000, 'turn-1')],
    logs: [logFact(sess1, 'replied', 2000)],
    sessions: sessions({
      runIds: ['run-1'],
      saved: [{ sessionKey: sess1, projectId: 'p1', streamId: 'run-1' }],
      repos: [{ sessionKey: sess2, commonDir: '/srv/private', subpath: 'apps/one' }],
      repoStreams: [{ commonDir: '/srv/private', subpath: 'apps/one', projectId: 'p1', streamId: 'run-1' }],
    }),
  });

  // The hidden stream (linked but absent from rows) never gets an entry.
  assert.equal(result.streams.some((one) => one.streamId === 'hidden-1'), false);

  const serialized = JSON.stringify(result);
  for (const leak of ['CANARY-TITLE', 'CANARY-UPDATE', 'CANARY-TASK', '/srv', 'hidden-1', 'CANARY-ECHO']) {
    assert.ok(!serialized.includes(leak), `must not leak ${leak}`);
  }

  // A receipt for another project cannot associate into this project.
  const foreign = reconcile({
    rows,
    receipts: [receipt('evt-f', 'p-other', [{ id: 'run-1', revision: 1 }])],
    threads: [],
    links: [],
    hooks: [],
    logs: [],
    sessions: sessions({}),
  });
  assert.deepEqual(streamBy(foreign, 'run-1').reportKeys, []);

  // Activity with no trusted mapping never invents or populates a stream.
  const unmapped = reconcile({
    rows: [projectRow('p1'), streamRow('run-1', 'p1')],
    receipts: [],
    threads: [],
    links: [],
    hooks: [hookFact(claudeKey('sess-9'), 'stop', 1000, 'turn-1')],
    logs: [logFact(claudeKey('sess-9'), 'replied', 2000)],
    sessions: sessions({}),
  });
  assert.deepEqual(streamBy(unmapped, 'run-1').sessionKeys, []);
  assert.deepEqual(unmapped.unmatched, []);
});

test('ignored business and metadata fields are never read (CANARY getters)', () => {
  const stream = { kind: 'stream', id: 's1', projectId: 'p1' };
  for (const field of ['title', 'role', 'goalIds', 'lifecycle', 'lastActivityAt', 'inactiveReason', 'latestUpdate', 'next', 'evidence', 'parentId']) {
    Object.defineProperty(stream, field, { enumerable: true, get() { throw new Error(`CANARY read: stream.${field}`); } });
  }

  const task = { kind: 'task', id: 't1', projectId: 'p1', streamId: 's1' };
  for (const field of ['title', 'goalId', 'milestoneId', 'state', 'due', 'blocker', 'required', 'doneLooksLike', 'accepts', 'evidence']) {
    Object.defineProperty(task, field, { enumerable: true, get() { throw new Error(`CANARY read: task.${field}`); } });
  }

  const thread = { key: tKey('t1'), status: 'running', settledAt: null };
  for (const field of ['parentKey', 'environmentId', 't3ProjectId', 'threadId', 'updatedAt', 'archivedAt', 'completedAt']) {
    Object.defineProperty(thread, field, { enumerable: true, get() { throw new Error(`CANARY read: thread.${field}`); } });
  }

  const result = reconcile({
    rows: [projectRow('p1'), stream, task],
    receipts: [receipt('evt-1', 'p1', [{ id: 't1', revision: 1 }])],
    threads: [thread],
    links: [{ key: tKey('t1'), projectId: 'p1', streamId: 's1', parentStreamId: null, href: null }],
    hooks: [],
    logs: [],
    sessions: sessions({}),
  });

  assert.equal(result.streams.length, 1);
  assert.deepEqual(result.streams[0].threadKeys, [tKey('t1')]);
  assert.deepEqual(result.streams[0].reportKeys, [rKey('evt-1')]);
  assert.deepEqual(result.streams[0].sessionKeys, []);
  assert.equal(result.streams[0].liveRun, true);
});

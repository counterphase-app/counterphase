import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runtime } from '../server/modules/projects/runtime.mjs';
import { parseStatus } from '../server/modules/progress/format.mjs';
import { coverage } from '../server/modules/projects/coverage.mjs';

const HOST = 'host-1';
const REV = 'rev-1';
const NOW = 1_700_000_000_000;

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

function localPerson() {
  return { kind: 'person', personScope: 'local', threadAccess: 'current' };
}

/**
 * Builds a person-only progress status shape the way the progress module
 * emits it, using the real `parseStatus` for the STATUS.md text and then
 * layering on the internal/path/edit-history fields the adapter must drop.
 */
function progressStatus(statusMd, extra = {}) {
  const parsed = parseStatus(statusMd);
  return {
    on: true,
    shareWithAgent: true,
    needsCount: parsed.needs.length,
    projects: [
      {
        id: 'proj-alpha',
        folder: '/home/marc/CANARY-FOLDER',
        title: parsed.title,
        goal: parsed.goal,
        doneLooksLike: parsed.doneLooksLike,
        latestUpdate: parsed.latestUpdate,
        owner: parsed.owner,
        due: parsed.due,
        needs: parsed.needs.map((one, i) => ({ ...one, line: i + 1, changed: NOW - 1, how: 'CANARY-HOW', on: '2026-12-01' })),
        steps: parsed.steps.map((one, i) => ({ ...one, line: i + 1, changed: NOW - 1, proof: 'CANARY-PROOF', for: 'CANARY-FOR', on: '2026-12-01' })),
        problems: [{ line: 0, reason: 'CANARY-PROBLEM', text: 'CANARY' }],
        updated: NOW,
        finished: false,
        stale: false,
        statusOutOfDate: false,
        hasGood: true,
        issue: null,
        rules: { hasRule: true, activeFiles: ['/srv/CANARY'] },
        doneLooksLikeChange: { by: 'agent', previous: 'CANARY-PREVIOUS', at: NOW },
      },
    ],
    checkedAt: NOW,
    seq: 5,
    prompt: 'CANARY-PROMPT',
    canRevealFolder: true,
    ...extra,
  };
}

/**
 * Builds a person-only work status shape the way the work module emits it,
 * including the internal fields the adapter must drop.
 */
function workStatus(extra = {}) {
  return {
    today: '2026-12-17',
    zone: 'Pacific/Auckland',
    tasks: [
      {
        id: 'work-t1', kind: 'task', title: 'Ship the adapter', state: 'doing',
        when: { span: 'today', day: '2026-12-17' }, group: 'today', place: 1,
        due: '2026-12-20', project: 'Adapter', doneLooksLike: 'Merged',
        from: 'Your agent', agent: 'agent-a', revision: 3, ref: 't-1',
        createdAt: NOW, changedAt: NOW, doneAt: null, notToldAt: null,
        keptBy: 'Claude', isWaiting: false, heardAt: NOW,
      },
    ],
    projects: [
      {
        id: 'work-p1', kind: 'project', title: 'Adapter', state: 'running',
        doneLooksLike: 'Shipped', latestUpdate: 'Wiring',
        goalFlag: { at: NOW, note: 'CANARY-NOTE' }, due: '', project: '',
        link: 'https://CANARY', thread: 't-1', next: 'Merge', needs: 'CANARY-NEEDS',
        createdAt: NOW, changedAt: NOW, from: 'Your agent', agent: 'agent-a', revision: 2,
      },
    ],
    isOn: true,
    scope: 'new_chats',
    isShared: false,
    isUsed: true,
    hasTasks: true,
    hasAgentTask: true,
    lastAdded: { agent: 'Claude', title: 'CANARY', at: NOW },
    list: { path: '/srv/CANARY-LIST', agent: 'agent-a', sections: [], unclear: [], lost: [], readAt: NOW },
    counts: { 'agent-a': 2 },
    ...extra,
  };
}

// --- version-2 snapshot fixtures (person-visible) ---------------------------

function access(extra = {}) {
  return { person: true, agentIds: [], brief: true, ...extra };
}

function projectRow(id, title = 'Atlas') {
  return {
    kind: 'project', id, revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    title, lifecycle: 'active', bindingIds: [], nextDecision: null, changedAt: NOW,
    evidence: [], proposed: false,
  };
}

function streamRow(id, projectId) {
  return {
    kind: 'stream', id, revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    projectId, parentId: null, role: 'builder', goalIds: [], lifecycle: 'active',
    lastActivityAt: NOW - 1000, inactiveReason: null, latestUpdate: 'Update', next: null,
    evidence: [], proposed: false,
  };
}

function goalRow(id, projectId) {
  return {
    kind: 'goal', id, revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    projectId, outcome: 'Outcome', doneLooksLike: null, required: true, targetDay: null,
    planKnown: true, partial: false, evidence: [], proposed: false,
  };
}

function taskRow(id, projectId, goalId, streamId) {
  return {
    kind: 'task', id, revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    projectId, title: 'Task', goalId, milestoneId: undefined, streamId,
    state: 'open', due: null, blocker: null, required: true, doneLooksLike: 'Done',
    accepts: 'reported', evidence: [], proposed: false,
  };
}

function evidenceRow(id, projectId, subjectId) {
  return {
    kind: 'evidence', id, revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    projectId, subjectId, claim: 'Claim', level: 'reported', observedAt: NOW - 10,
    effectiveAt: NOW - 10, resultId: null, personConfirmed: null, resultPassed: null,
    reasonCode: null,
  };
}

function v2Snapshot() {
  return {
    rows: [
      projectRow('p1'),
      streamRow('run-1', 'p1'),
      goalRow('g1', 'p1'),
      taskRow('t1', 'p1', 'g1', 'run-1'),
      evidenceRow('e1', 'p1', 't1'),
    ],
    unmatched: [],
    gaps: [],
    scope: { hostId: HOST, revision: REV },
  };
}

function healthyCoverage() {
  return {
    source: 't3', hostId: HOST, revision: REV, configured: true, connected: true,
    lastAttemptAt: NOW, lastSuccessAt: NOW, hasMore: false, truncated: false,
    excluded: 0, gaps: [], error: null, state: 'scanned', action: null,
  };
}

function sources(overrides = {}) {
  return {
    hostId: HOST,
    revision: REV,
    t3: { threads: [], coverage: healthyCoverage(), more: false },
    bindings: [],
    receipts: [],
    hooks: [],
    logs: [],
    sessions: { runIds: [], saved: [], threaded: [], repos: [], repoStreams: [] },
    facts: new Map(),
    ...overrides,
  };
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Map) {
    for (const [k, v] of value) {
      deepFreeze(k);
      deepFreeze(v);
    }
    return value;
  }
  for (const key of Object.getOwnPropertyNames(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

const STATUS_MD = `# Atlas
Ship the recovery adapter.
Owner: Marc
Due: 2026-12-31
Latest update: Wiring the person projection.

## Done when
The adapter passes its focused tests.

## Needs you
- Confirm the output shape | blocks: Naming | due: 2026-12-20 | how: Reply here

## Steps
- done: Build runtime adapter | by: Claude | proof: node --test
- now: Write integration tests | by: Claude
- todo: Report entry point | by: Claude
`;

// ---------------------------------------------------------------------------
// 1. No v2 data: useful safe legacy rows and explicit unavailable fields.
// ---------------------------------------------------------------------------

test('a local person with no v2 data gets useful safe legacy rows and explicit unavailable fields', () => {
  const result = runtime({
    viewer: localPerson(),
    progress: progressStatus(STATUS_MD),
    work: workStatus(),
    nowMs: NOW,
  });

  assert.equal(result.person, true);
  assert.equal(result.projects, null);

  // Explicit unavailable fields, never silently absent.
  assert.equal(result.unavailable.projects, true);
  assert.equal(result.unavailable.goalCounts, true);
  assert.equal(result.unavailable.coverage, true);
  for (const key of ['projects', 'goalCounts', 'coverage']) {
    assert.equal(typeof result.unavailable[key], 'boolean');
  }

  // Useful safe progress rows.
  assert.equal(result.legacy.progress.on, true);
  assert.equal(result.legacy.progress.shareWithAgent, true);
  assert.equal(result.legacy.progress.needsCount, 1);
  assert.equal(result.legacy.progress.projects.length, 1);

  const project = result.legacy.progress.projects[0];
  assert.equal(project.id, 'proj-alpha');
  assert.equal(project.title, 'Atlas');
  assert.equal(project.goal, 'Ship the recovery adapter.');
  assert.equal(project.doneLooksLike, 'The adapter passes its focused tests.');
  assert.equal(project.latestUpdate, 'Wiring the person projection.');
  assert.equal(project.owner, 'Marc');
  assert.equal(project.due, '2026-12-31');
  assert.equal(project.updated, NOW);
  assert.equal(project.hasGood, true);

  // Safe needs/steps keep only their display fields.
  assert.deepEqual(project.needs, [{ title: 'Confirm the output shape', blocks: 'Naming', due: '2026-12-20' }]);
  assert.deepEqual(project.steps, [
    { state: 'done', title: 'Build runtime adapter', by: 'Claude', due: '' },
    { state: 'now', title: 'Write integration tests', by: 'Claude', due: '' },
    { state: 'todo', title: 'Report entry point', by: 'Claude', due: '' },
  ]);

  // Useful safe work rows.
  assert.equal(result.legacy.work.isOn, true);
  assert.equal(result.legacy.work.hasTasks, true);
  assert.equal(result.legacy.work.hasAgentTask, true);
  assert.equal(result.legacy.work.tasks.length, 1);
  assert.equal(result.legacy.work.projects.length, 1);
  assert.equal(result.legacy.work.tasks[0].id, 'work-t1');
  assert.equal(result.legacy.work.tasks[0].title, 'Ship the adapter');
  assert.deepEqual(result.legacy.work.tasks[0].when, { span: 'today', day: '2026-12-17' });
  assert.equal(result.legacy.work.projects[0].id, 'work-p1');

  // No private/internal/path/edit-history text or fabricated fields leak.
  const json = JSON.stringify(result);
  for (const leak of ['CANARY', '/srv', '/home', 'goalFlag', 'proof', 'how', 'problems', 'prompt']) {
    assert.ok(!json.includes(leak), `must not leak ${leak}`);
  }
  for (const field of ['access', 'revision', 'grant', 'met', 'total', 'counts']) {
    assert.ok(!json.includes(`"${field}"`), `must not fabricate ${field}`);
  }
});

// ---------------------------------------------------------------------------
// 2. Revoked and non-local viewers never read the protected inputs.
// ---------------------------------------------------------------------------

test('revoked and non-local viewers cannot read protected inputs', () => {
  const throwing = () => new Proxy({}, { get() { throw new Error('read protected input'); } });

  const deniedViewers = [
    { kind: 'agent', agentId: 'A', enabled: true },
    { kind: 'brief' },
    { kind: 'person', personScope: 'remote', threadAccess: 'current' },
    { kind: 'person', threadAccess: 'revoked' },
    { kind: 'person' },
    { kind: 'nope' },
    undefined,
  ];

  for (const viewer of deniedViewers) {
    const result = runtime({
      viewer,
      progress: throwing(),
      work: throwing(),
      snapshot: throwing(),
      sources: throwing(),
      nowMs: NOW,
    });

    assert.equal(result.person, false);
    assert.deepEqual(result.legacy.progress.projects, []);
    assert.deepEqual(result.legacy.work.tasks, []);
    assert.deepEqual(result.legacy.work.projects, []);
    assert.equal(result.legacy.progress.on, false);
    assert.equal(result.legacy.work.isOn, false);
    assert.equal(result.projects, null);
    assert.equal(result.unavailable.projects, true);
    assert.equal(result.unavailable.goalCounts, true);
    assert.equal(result.unavailable.coverage, true);
  }
});

// ---------------------------------------------------------------------------
// 3. With a v2 snapshot and connected sources, sourceView is wired through.
// ---------------------------------------------------------------------------

test('a v2 snapshot plus connected sources wires sourceView alongside legacy', () => {
  const result = runtime({
    viewer: localPerson(),
    progress: progressStatus(STATUS_MD),
    work: workStatus(),
    snapshot: v2Snapshot(),
    sources: sources(),
    nowMs: NOW,
  });

  assert.equal(result.person, true);
  assert.ok(result.projects, 'projects read model is present');
  assert.equal(result.projects.inventory.version, 2);
  assert.equal(result.projects.counts.length, 1);
  assert.equal(result.projects.counts[0].goalId, 'g1');
  assert.equal(result.projects.counts[0].met, 1);
  assert.equal(result.projects.counts[0].total, 1);
  assert.equal(result.projects.coverage.connected, true);

  assert.equal(result.unavailable.projects, false);
  assert.equal(result.unavailable.goalCounts, false);
  assert.equal(result.unavailable.coverage, false);

  // Legacy and v2 stay in separate buckets.
  assert.equal(result.legacy.progress.projects.length, 1);
  assert.equal(result.legacy.work.tasks.length, 1);
});

// ---------------------------------------------------------------------------
// 4. A disconnected source keeps goal counts but marks coverage unavailable.
// ---------------------------------------------------------------------------

test('disconnected coverage keeps goal counts but marks coverage unavailable', () => {
  let cov = coverage(null, { type: 'configure', source: 't3', hostId: HOST, revision: REV }, NOW);
  cov = coverage(cov, { type: 'disconnect', source: 't3', hostId: HOST, revision: REV }, NOW + 100);

  const result = runtime({
    viewer: localPerson(),
    snapshot: v2Snapshot(),
    sources: sources({ t3: { threads: [], coverage: cov, more: false }, facts: new Map() }),
    nowMs: NOW + 100,
  });

  assert.ok(result.projects);
  assert.equal(result.projects.coverage.connected, false);
  assert.equal(result.unavailable.goalCounts, false, 'counts still come from the snapshot rows');
  assert.equal(result.unavailable.coverage, true, 'coverage is unavailable while disconnected');
});

// ---------------------------------------------------------------------------
// 5. No name-based join: same titles stay separate, nothing is cross-written.
// ---------------------------------------------------------------------------

test('same-named legacy and v2 records stay separate; no name-based join or fabrication', () => {
  const progress = progressStatus(STATUS_MD, { projects: [{ id: 'proj-atlas', folder: '/x', title: 'Atlas', goal: '', doneLooksLike: '', latestUpdate: '', owner: '', due: '', updated: NOW, finished: false, stale: false, statusOutOfDate: false, hasGood: true, needs: [], steps: [] }] });
  const work = workStatus({ projects: [{ id: 'work-atlas', kind: 'project', title: 'Atlas', state: 'running', doneLooksLike: '', latestUpdate: '', due: '', project: '', from: 'The person' }] });

  const result = runtime({
    viewer: localPerson(),
    progress,
    work,
    snapshot: v2Snapshot(), // v2 project 'p1' is also titled "Atlas"
    sources: sources(),
    nowMs: NOW,
  });

  const legacyIds = new Set([
    result.legacy.progress.projects.map((one) => one.id),
    result.legacy.work.projects.map((one) => one.id),
  ].flat());
  assert.deepEqual([...legacyIds].sort(), ['proj-atlas', 'work-atlas']);

  const v2Ids = result.projects.inventory.rows.map((one) => one.id);
  assert.ok(v2Ids.includes('p1'), 'v2 project survives');
  for (const id of legacyIds) assert.ok(!v2Ids.includes(id), `legacy id ${id} must not enter the v2 model`);

  // The v2 goal counts count only the v2 evidence, never the legacy rows.
  assert.equal(result.projects.counts[0].met, 1);
  assert.equal(result.legacy.progress.projects[0].title, 'Atlas');
});

// ---------------------------------------------------------------------------
// 6. Frozen inputs are never mutated and results are fresh on every call.
// ---------------------------------------------------------------------------

test('does not mutate frozen inputs and returns fresh arrays on every call', () => {
  const progress = deepFreeze(progressStatus(STATUS_MD));
  const work = deepFreeze(workStatus());
  const snapshot = deepFreeze(v2Snapshot());
  const src = deepFreeze(sources());

  const first = runtime({ viewer: localPerson(), progress, work, snapshot, sources: src, nowMs: NOW });
  assert.equal(first.legacy.progress.projects.length, 1);
  assert.equal(first.projects.counts[0].met, 1);

  first.legacy.progress.projects.push('x');
  first.legacy.work.tasks.push('y');
  first.projects.counts.push('z');

  const second = runtime({ viewer: localPerson(), progress, work, snapshot, sources: src, nowMs: NOW });
  assert.equal(second.legacy.progress.projects.length, 1);
  assert.equal(second.legacy.work.tasks.length, 1);
  assert.equal(second.projects.counts.length, 1);
});

test('viewer denial happens before resolving protected input getters', () => {
  const denied = { kind: 'person', personScope: 'local', threadAccess: 'revoked' };
  const input = { viewer: denied };
  for (const field of ['progress', 'work', 'snapshot', 'sources', 'nowMs']) {
    Object.defineProperty(input, field, { get() { throw new Error(field); } });
  }
  assert.equal(runtime(input).person, false);
  assert.equal(runtime(null).person, false);
});

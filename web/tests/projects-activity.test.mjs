import test from 'node:test';
import assert from 'node:assert/strict';

import { activity, control } from '../server/modules/projects/activity.mjs';

const H = 60 * 60 * 1000;
const BASE = 1_700_000_000_000;

function stream(id, projectId, lastActivityAt, extra = {}) {
  return {
    kind: 'stream',
    owner: { type: 'source', id: 'src' },
    access: { person: true, agentIds: [], brief: true },
    id,
    revision: 1,
    projectId,
    parentId: null,
    role: 'builder',
    goalIds: [],
    lifecycle: 'active',
    lastActivityAt,
    inactiveReason: null,
    latestUpdate: null,
    next: null,
    evidence: [],
    proposed: false,
    ...extra,
  };
}

function coverage(state = 'scanned', overrides = {}) {
  return {
    source: 'workspace',
    hostId: 'h1',
    revision: 1,
    configured: true,
    connected: true,
    lastAttemptAt: BASE,
    lastSuccessAt: BASE,
    hasMore: false,
    truncated: false,
    excluded: 0,
    gaps: [],
    error: null,
    state,
    action: null,
    ...overrides,
  };
}

function facts(overrides = {}) {
  return {
    coverage: coverage(),
    runClosed: false,
    liveRun: false,
    blocker: null,
    decision: null,
    commitment: null,
    ...overrides,
  };
}

function project(id, extra = {}) {
  return {
    kind: 'project',
    id,
    revision: 1,
    owner: { type: 'source', id: 'src' },
    access: { person: true, agentIds: [], brief: true },
    title: `Project ${id}`,
    lifecycle: 'active',
    bindingIds: [],
    nextDecision: null,
    changedAt: BASE,
    evidence: [],
    proposed: false,
    ...extra,
  };
}

function makeRows() {
  const p1 = project('p1', { nextDecision: 'Pick a database' });
  const g1 = {
    kind: 'goal', id: 'g1', revision: 1,
    owner: { type: 'source', id: 'src' },
    access: { person: true, agentIds: [], brief: true },
    projectId: 'p1', outcome: 'Goal', planKnown: false, proposed: false,
  };
  const m1 = {
    kind: 'milestone', id: 'm1', revision: 1,
    owner: { type: 'source', id: 'src' },
    access: { person: true, agentIds: [], brief: true },
    projectId: 'p1', goalId: 'g1', order: 0, outcome: 'Milestone', planKnown: false, proposed: false,
  };
  const s1 = stream('s1', 'p1', BASE);
  const t1 = {
    kind: 'task', id: 't1', revision: 1,
    owner: { type: 'source', id: 'src' },
    access: { person: true, agentIds: [], brief: true },
    projectId: 'p1', title: 'Setup', milestoneId: 'm1', streamId: 's1',
    state: 'done', accepts: 'reported', proposed: false,
  };
  return [p1, g1, m1, s1, t1];
}

function makeSnapshot(rows = makeRows(), controls = { keepActive: {}, hidden: {}, archived: {} }) {
  return { rows, unmatched: [], gaps: [], scope: {}, controls };
}

const P1_COUNTS = {
  project: 1,
  goal: 1,
  milestone: 1,
  stream: 1,
  task: 1,
  output: 0,
  evidence: 0,
};

test('activity thresholds are strict at 5 h and 48 h', () => {
  const s = stream('s1', 'p1', BASE);
  assert.deepEqual(activity(s, facts(), undefined, BASE + 5 * H), { state: 'active', reason: 'recent-activity' });
  assert.deepEqual(activity(s, facts(), undefined, BASE + 5 * H + 1), { state: 'greyed', reason: 'quiet-greyed' });
  assert.deepEqual(activity(s, facts(), undefined, BASE + 48 * H), { state: 'greyed', reason: 'quiet-greyed' });
  assert.deepEqual(activity(s, facts(), undefined, BASE + 48 * H + 1), { state: 'previous', reason: 'quiet-previous' });
});

test('keepActive, live run, blocker and disconnect each win at 49 h', () => {
  const s = stream('s1', 'p1', BASE);
  const now = BASE + 49 * H;
  assert.deepEqual(activity(s, facts(), { keepActive: { s1: true } }, now), { state: 'active', reason: 'keep-active' });
  assert.deepEqual(activity(s, facts({ liveRun: true }), undefined, now), { state: 'active', reason: 'live-run' });
  assert.deepEqual(activity(s, facts({ blocker: 'waiting on review' }), undefined, now), { state: 'active', reason: 'blocker' });
  assert.deepEqual(activity(s, facts({ decision: 'choose storage' }), undefined, now), { state: 'active', reason: 'decision' });
  assert.deepEqual(activity(s, facts({ commitment: 'ship this week' }), undefined, now), { state: 'active', reason: 'commitment' });
  const disconnected = coverage('unavailable', { connected: false, error: 'disconnected', action: 'select-folder' });
  assert.deepEqual(activity(s, facts({ coverage: disconnected }), undefined, now), { state: 'stale', reason: 'coverage-disconnected' });
});

test('missing coverage, missing time and future time are stale', () => {
  const s = stream('s1', 'p1', BASE);
  assert.deepEqual(activity(s, facts({ coverage: undefined }), undefined, BASE), { state: 'stale', reason: 'missing-coverage' });
  assert.deepEqual(activity(s, facts(), undefined, undefined), { state: 'stale', reason: 'missing-time' });
  const future = stream('s1', 'p1', BASE + 1);
  assert.deepEqual(activity(future, facts(), undefined, BASE), { state: 'stale', reason: 'future-time' });
});

test('settled child closes only that run; new work revives a quiet sibling', () => {
  const now = BASE;
  const parent = stream('parent', 'p1', BASE);
  const child = stream('child', 'p1', BASE, { parentId: 'parent' });
  const sibling = stream('sibling', 'p1', BASE - 60 * H, { parentId: 'parent' });

  assert.deepEqual(activity(child, facts({ runClosed: true }), undefined, now), { state: 'inactive', reason: 'run-closed' });
  assert.deepEqual(activity(parent, facts(), undefined, now), { state: 'active', reason: 'recent-activity' });
  assert.deepEqual(activity(sibling, facts(), undefined, now), { state: 'previous', reason: 'quiet-previous' });

  const later = BASE + 10 * 60 * 1000;
  const refreshedSibling = stream('sibling', 'p1', later, { parentId: 'parent' });
  assert.deepEqual(activity(parent, facts(), undefined, later), { state: 'active', reason: 'recent-activity' });
  assert.deepEqual(activity(child, facts({ runClosed: true }), undefined, later), { state: 'inactive', reason: 'run-closed' });
  assert.deepEqual(activity(refreshedSibling, facts(), undefined, later), { state: 'active', reason: 'recent-activity' });
});

test('manual hiding wins over new substantive work', () => {
  const later = BASE + 10 * 60 * 1000;
  const sibling = stream('sibling', 'p1', later, { parentId: 'parent' });
  assert.deepEqual(activity(sibling, facts(), { hidden: { sibling: true } }, later), { state: 'hidden', reason: 'manual-hide' });
});

test('agent, forged person and unknown targets/actions fail without mutation', () => {
  const snap = makeSnapshot();
  const before = structuredClone(snap);

  assert.deepEqual(control(snap, { kind: 'agent', agentId: 'a1' }, { id: 'p1', action: 'archive' }), { ok: false, code: 'access-denied' });
  assert.deepEqual(snap, before);

  assert.deepEqual(control(snap, { kind: 'agent', agentId: 'a1' }, { id: 'p1', action: 'restore' }), { ok: false, code: 'access-denied' });
  assert.deepEqual(snap, before);

  assert.deepEqual(control(snap, { kind: 'person', person: true }, { id: 'p1', action: 'archive' }), { ok: false, code: 'access-denied' });
  assert.deepEqual(snap, before);

  assert.deepEqual(control(snap, { kind: 'person' }, { id: 'p1', action: 'freeze' }), { ok: false, code: 'action-unknown' });
  assert.deepEqual(snap, before);

  assert.deepEqual(control(snap, { kind: 'person' }, { id: 'missing', action: 'hide' }), { ok: false, code: 'target-missing' });
  assert.deepEqual(snap, before);

  assert.deepEqual(control(snap, { kind: 'person' }, { id: 's1', action: 'archive' }), { ok: false, code: 'target-missing' });
  assert.deepEqual(snap, before);
});

test('person acknowledges, archives, rescans and restores with original counts', () => {
  const snap = makeSnapshot();
  const before = structuredClone(snap);

  const blocked = control(snap, { kind: 'person' }, { id: 'p1', action: 'archive' });
  assert.deepEqual(blocked, { ok: false, code: 'decision-pending' });
  assert.deepEqual(snap, before);

  const archived = control(snap, { kind: 'person' }, { id: 'p1', action: 'archive', ackDecision: true });
  assert.equal(archived.ok, true);
  assert.ok(archived.snapshot.controls.archived.p1);
  assert.deepEqual(archived.snapshot.controls.archived.p1.counts, P1_COUNTS);
  assert.deepEqual(snap, before);

  // Rescan: the same rows plus a new unrelated project, overlay carried over.
  const rescanned = {
    rows: [...before.rows, project('p2')],
    unmatched: [],
    gaps: [],
    scope: {},
    controls: archived.snapshot.controls,
  };
  assert.deepEqual(activity(stream('s1', 'p1', BASE), facts(), rescanned.controls, BASE), { state: 'archived', reason: 'project-archived' });

  const restored = control(rescanned, { kind: 'person' }, { id: 'p1', action: 'restore' });
  assert.equal(restored.ok, true);
  assert.equal(restored.snapshot.controls.archived.p1, undefined);
  assert.equal(restored.snapshot.rows.filter((row) => row.projectId === 'p1').length, 4);
  assert.equal(restored.snapshot.rows.filter((row) => row.kind === 'project' && row.id === 'p1').length, 1);
  assert.equal(restored.snapshot.rows.filter((row) => row.kind === 'project' && row.id === 'p2').length, 1);
});

test('person overlay stream controls are defensive copies', () => {
  const snap = makeSnapshot();
  const before = structuredClone(snap);

  const kept = control(snap, { kind: 'person' }, { id: 's1', action: 'keepActive' });
  assert.equal(kept.ok, true);
  assert.equal(kept.snapshot.controls.keepActive.s1, true);
  assert.deepEqual(snap, before);
  assert.deepEqual(activity(stream('s1', 'p1', BASE - 49 * H), facts(), kept.snapshot.controls, BASE), { state: 'active', reason: 'keep-active' });

  const hidden = control(kept.snapshot, { kind: 'person' }, { id: 's1', action: 'hide' });
  assert.equal(hidden.ok, true);
  assert.equal(hidden.snapshot.controls.hidden.s1, true);
  assert.deepEqual(activity(stream('s1', 'p1', BASE), facts(), hidden.snapshot.controls, BASE), { state: 'hidden', reason: 'manual-hide' });

  const shown = control(hidden.snapshot, { kind: 'person' }, { id: 's1', action: 'show' });
  assert.equal(shown.ok, true);
  assert.equal(shown.snapshot.controls.hidden.s1, undefined);

  const cleared = control(shown.snapshot, { kind: 'person' }, { id: 's1', action: 'clearKeepActive' });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.snapshot.controls.keepActive.s1, undefined);
});

// Supervisor regressions: controls cannot bypass current inventory permissions.
test('controls deny hidden targets, revoked parents and alternate actor shapes', () => {
  const snap = makeSnapshot();
  const denied = structuredClone(snap);
  denied.rows.find(r => r.id === 'p1').access.person = false;
  for (const id of ['p1', 's1']) {
    const action = id === 'p1' ? 'archive' : 'hide';
    assert.deepEqual(control(denied, {kind:'person'}, {id,action,ackDecision:true}), {ok:false,code:'target-missing'});
  }
  assert.deepEqual(control(snap, {type:'person'}, {id:'s1',action:'hide'}), {ok:false,code:'access-denied'});
  for (const cov of [coverage('partial'), coverage('scanned',{truncated:true}), coverage('scanned',{hasMore:true})]) {
    assert.equal(activity(stream('s1','p1',BASE), facts({coverage:cov}), undefined, BASE+49*H).state, 'stale');
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';

import { createContract, INSTRUCTIONS } from '../server/modules/projects/contract.mjs';

const AGENT_A = 'agent-a';
const AGENT_B = 'agent-b';
const NOW = 1700000000000;
const OP = /^[A-Za-z0-9_-]{1,80}$/;

const E_FORBIDDEN = 'E_FORBIDDEN';
const E_CONFLICT = 'E_CONFLICT';
const E_EVENT_REUSE = 'E_EVENT_REUSE';
const E_INVALID = 'E_INVALID';
const E_REFERENCE = 'E_REFERENCE';
const E_CYCLE = 'E_CYCLE';

function sourceOwner(id = 'src-1') {
  return { type: 'source', id };
}

function agentOwner(id = AGENT_A) {
  return { type: 'agent', id };
}

function broadAccess() {
  return { person: true, agentIds: [AGENT_A, AGENT_B], brief: true };
}

function restrictiveAccess(id = AGENT_A) {
  return { person: false, agentIds: [id], brief: false };
}

function actor(overrides = {}) {
  return {
    kind: 'agent',
    agentId: AGENT_A,
    enabled: true,
    trusted: true,
    scope: 'new_chats',
    grants: ['p1'],
    ...overrides,
  };
}

function projectRow() {
  return {
    kind: 'project',
    id: 'p1',
    revision: 1,
    owner: sourceOwner(),
    access: broadAccess(),
    title: 'Counterphase Projects',
    lifecycle: 'running',
    bindingIds: ['binding-1'],
    nextDecision: null,
    changedAt: NOW,
  };
}

function goalRow() {
  return {
    kind: 'goal',
    id: 'g1',
    revision: 1,
    owner: sourceOwner(),
    access: broadAccess(),
    projectId: 'p1',
    outcome: 'Ship keyboard navigation',
    planKnown: true,
    partial: false,
  };
}

function milestoneRow() {
  return {
    kind: 'milestone',
    id: 'm1',
    revision: 1,
    owner: agentOwner(),
    access: restrictiveAccess(),
    projectId: 'p1',
    goalId: 'g1',
    order: 0,
    outcome: 'Keyboard milestone',
    planKnown: true,
  };
}

function streamRow() {
  return {
    kind: 'stream',
    id: 's2',
    revision: 4,
    owner: agentOwner(),
    access: restrictiveAccess(),
    projectId: 'p1',
    role: 'Builder',
    goalIds: ['g1'],
    lifecycle: 'running',
    lastActivityAt: NOW,
    latestUpdate: null,
    next: null,
    evidence: [],
  };
}

function taskRow() {
  return {
    kind: 'task',
    id: 't3',
    revision: 2,
    owner: agentOwner(),
    access: restrictiveAccess(),
    projectId: 'p1',
    title: 'Keyboard navigation',
    milestoneId: 'm1',
    streamId: 's2',
    state: 'doing',
    accepts: 'reported',
    doneLooksLike: 'Keys work',
    evidence: [],
  };
}

function evidenceRow() {
  return {
    kind: 'evidence',
    id: 'e8',
    revision: 1,
    owner: sourceOwner(),
    access: broadAccess(),
    projectId: 'p1',
    namespace: 'review',
    sourceKey: 'src-e8',
    digest: 'digest-e8',
    observedAt: NOW,
    effectiveAt: NOW,
    subjectId: 't3',
    claim: 'Review notes',
    level: 'review',
  };
}

function baseRows() {
  return [projectRow(), goalRow(), milestoneRow(), streamRow(), taskRow(), evidenceRow()];
}

function twoProjectRows() {
  return [
    ...baseRows(),
    {
      kind: 'project',
      id: 'p2',
      revision: 1,
      owner: sourceOwner('src-2'),
      access: { person: true, agentIds: [AGENT_A], brief: true },
      title: 'Another project',
      lifecycle: 'running',
      bindingIds: ['binding-2'],
      changedAt: NOW,
    },
    {
      kind: 'evidence',
      id: 'e2',
      revision: 1,
      owner: sourceOwner('src-2'),
      access: { person: true, agentIds: [AGENT_A], brief: true },
      projectId: 'p2',
      namespace: 'review',
      sourceKey: 'src-e2',
      digest: 'digest-e2',
      observedAt: NOW,
      effectiveAt: NOW,
      subjectId: 'p2',
      claim: 'Other project proof',
      level: 'review',
    },
  ];
}

function makeContract(rows = baseRows(), legacy = { listWork: () => ({}), updateWork: () => ({}) }, now = NOW) {
  return createContract({ snapshot: { rows, unmatched: [], gaps: [] }, legacy, now: () => now });
}

function planChanges() {
  return [
    { kind: 'stream', id: 's2', revision: 4, latestUpdate: 'Review ready', next: 'Check keyboard navigation', evidence: ['e8'] },
    { kind: 'task', id: 't3', revision: 2, streamId: 's2', milestoneId: 'm1', state: 'done', evidence: ['e8'] },
    { kind: 'output', id: 'o9', revision: 0, taskId: 't3', title: 'Review notes', ref: 'e8', evidence: ['e8'] },
  ];
}

function planBody(eventId = 'run7-change3') {
  return { version: 2, eventId, projectId: 'p1', changes: planChanges() };
}

function rowById(c, viewer, id) {
  return c.listWork(viewer, { version: 2 }).rows.find((row) => row.id === id);
}

function revisionOf(c, viewer, id) {
  return rowById(c, viewer, id)?.revision;
}

test('Plan example stores s2=5, t3=3, o9=1 and replays the same event idempotently', () => {
  const c = makeContract();
  const viewer = actor();
  const listing = c.listWork(viewer, { version: 2 });

  assert.equal(listing.version, 2);
  assert.equal(listing.instructions, INSTRUCTIONS);
  assert.equal(listing.capabilities.listWork.version, 2);
  assert.equal(listing.capabilities.updateWork.version, 2);
  assert.equal(listing.capabilities.updateWork.maxChanges, 50);
  assert.ok(Array.isArray(listing.capabilities.updateWork.kinds));
  assert.deepEqual(listing.capabilities.updateWork.kinds, ['goal', 'milestone', 'stream', 'task', 'output']);
  assert.ok(listing.rows.every((row) => Object.hasOwn(row, 'kind') && Object.hasOwn(row, 'id')));
  assert.equal(listing.rows.some((row) => row.id === 'e8'), true);

  const first = c.updateWork(viewer, planBody());
  assert.deepEqual(first, {
    ok: true,
    stored: [
      { id: 's2', revision: 5 },
      { id: 't3', revision: 3 },
      { id: 'o9', revision: 1 },
    ],
  });

  assert.equal(revisionOf(c, viewer, 's2'), 5);
  assert.equal(revisionOf(c, viewer, 't3'), 3);
  assert.equal(revisionOf(c, viewer, 'o9'), 1);
  assert.equal(rowById(c, viewer, 's2').latestUpdate, 'Review ready');
  assert.equal(rowById(c, viewer, 's2').next, 'Check keyboard navigation');
  assert.equal(rowById(c, viewer, 't3').state, 'done');
  assert.equal(rowById(c, viewer, 't3').streamId, 's2');
  assert.equal(rowById(c, viewer, 't3').milestoneId, 'm1');
  assert.equal(rowById(c, viewer, 'o9').outputKind, 'review');
  assert.equal(rowById(c, viewer, 'o9').ref, 'e8');
  assert.equal(rowById(c, viewer, 'o9').taskId, 't3');

  // Reordered object keys (same change order) must digest to the same receipt.
  const reordered = {
    version: 2,
    projectId: 'p1',
    eventId: 'run7-change3',
    changes: [
      { revision: 4, evidence: ['e8'], next: 'Check keyboard navigation', kind: 'stream', id: 's2', latestUpdate: 'Review ready' },
      { state: 'done', milestoneId: 'm1', streamId: 's2', revision: 2, evidence: ['e8'], kind: 'task', id: 't3' },
      { title: 'Review notes', ref: 'e8', taskId: 't3', kind: 'output', revision: 0, id: 'o9', evidence: ['e8'] },
    ],
  };
  assert.deepEqual(c.updateWork(viewer, reordered), first);

  // Mutating the returned acknowledgement must not mutate the stored receipt.
  const mutated = c.updateWork(viewer, planBody());
  mutated.stored.push({ id: 'evil', revision: 99 });
  mutated.ok = false;
  const retried = c.updateWork(viewer, reordered);
  assert.deepEqual(retried, {
    ok: true,
    stored: [
      { id: 's2', revision: 5 },
      { id: 't3', revision: 3 },
      { id: 'o9', revision: 1 },
    ],
  });

  assert.equal(revisionOf(c, viewer, 's2'), 5);
  assert.equal(revisionOf(c, viewer, 't3'), 3);
  assert.equal(revisionOf(c, viewer, 'o9'), 1);

  // The same event id under another agent never retrieves agent A's receipt.
  const other = actor({ agentId: AGENT_B, grants: ['p1'] });
  const byB = c.updateWork(other, planBody());
  assert.notDeepEqual(byB, first);
  assert.equal(byB.ok, false);
  assert.equal(byB.code, E_FORBIDDEN);
});

test('a stale middle revision leaves the rest of the batch untouched and the event is unconsumed', () => {
  const c = makeContract();
  const viewer = actor();
  const before = c.listWork(viewer, { version: 2 });

  const stale = c.updateWork(viewer, {
    version: 2,
    eventId: 'run7-change3',
    projectId: 'p1',
    changes: [
      { kind: 'stream', id: 's2', revision: 4, latestUpdate: 'Review ready', next: 'Check keyboard navigation', evidence: ['e8'] },
      { kind: 'task', id: 't3', revision: 1, streamId: 's2', milestoneId: 'm1', state: 'done', evidence: ['e8'] },
      { kind: 'output', id: 'o9', revision: 0, taskId: 't3', title: 'Review notes', ref: 'e8', evidence: ['e8'] },
    ],
  });

  assert.deepEqual(stale, { ok: false, code: E_CONFLICT, conflicts: [{ id: 't3', revision: 2 }] });
  assert.deepEqual(c.listWork(viewer, { version: 2 }), before);

  // Corrected revision with the same, still unconsumed event id succeeds.
  const corrected = c.updateWork(viewer, {
    version: 2,
    eventId: 'run7-change3',
    projectId: 'p1',
    changes: planChanges(),
  });
  assert.deepEqual(corrected, {
    ok: true,
    stored: [
      { id: 's2', revision: 5 },
      { id: 't3', revision: 3 },
      { id: 'o9', revision: 1 },
    ],
  });
});

test('two writers using revision 4 get exactly one success', () => {
  const c = makeContract();
  const viewer = actor();

  const first = c.updateWork(viewer, {
    version: 2,
    eventId: 'writer-1',
    projectId: 'p1',
    changes: [{ kind: 'stream', id: 's2', revision: 4, latestUpdate: 'First writer', evidence: ['e8'] }],
  });
  assert.deepEqual(first, { ok: true, stored: [{ id: 's2', revision: 5 }] });

  const second = c.updateWork(viewer, {
    version: 2,
    eventId: 'writer-2',
    projectId: 'p1',
    changes: [{ kind: 'stream', id: 's2', revision: 4, latestUpdate: 'Second writer', evidence: ['e8'] }],
  });
  assert.deepEqual(second, { ok: false, code: E_CONFLICT, conflicts: [{ id: 's2', revision: 5 }] });
  assert.equal(revisionOf(c, viewer, 's2'), 5);
});

test('foreign, cross-project, oversized, cycle, orphan, forged and revoked writes are rejected without state changes', () => {
  const c = makeContract(twoProjectRows());
  const viewer = actor();
  const before = c.listWork(viewer, { version: 2 });

  // Source-owned rows are not agent-editable.
  const sourceEdit = c.updateWork(viewer, {
    version: 2,
    eventId: 'source-edit',
    projectId: 'p1',
    changes: [{ kind: 'goal', id: 'g1', revision: 1, outcome: 'CANARY source edit', evidence: ['e8'] }],
  });
  assert.deepEqual(sourceEdit, { ok: false, code: E_FORBIDDEN });

  // Another agent's owned rows are foreign.
  const other = actor({ agentId: AGENT_B, grants: ['p1'] });
  const foreignEdit = c.updateWork(other, {
    version: 2,
    eventId: 'foreign-edit',
    projectId: 'p1',
    changes: [{ kind: 'stream', id: 's2', revision: 4, latestUpdate: 'CANARY foreign edit', evidence: ['e8'] }],
  });
  assert.deepEqual(foreignEdit, { ok: false, code: E_FORBIDDEN });

  // Evidence from another project cannot prove a p1 change.
  const crossProject = c.updateWork(viewer, {
    version: 2,
    eventId: 'cross-project',
    projectId: 'p1',
    changes: [{ kind: 'stream', id: 's2', revision: 4, latestUpdate: 'Cross project', evidence: ['e2'] }],
  });
  assert.deepEqual(crossProject, { ok: false, code: E_REFERENCE });

  // Oversized title fails with a fixed code and no echoed payload.
  const oversized = c.updateWork(viewer, {
    version: 2,
    eventId: 'oversized',
    projectId: 'p1',
    changes: [{ kind: 'task', id: 't3', revision: 2, title: `CANARY ${'x'.repeat(220)}`, evidence: ['e8'] }],
  });
  assert.equal(oversized.ok, false);
  assert.equal(oversized.code, E_INVALID);
  assert.equal(JSON.stringify(oversized).includes('CANARY'), false);

  // A stream cannot become its own parent.
  const cycle = c.updateWork(viewer, {
    version: 2,
    eventId: 'cycle',
    projectId: 'p1',
    changes: [{ kind: 'stream', id: 's2', revision: 4, parentId: 's2', evidence: ['e8'] }],
  });
  assert.deepEqual(cycle, { ok: false, code: E_CYCLE });

  // Removal that would leave t3.streamId dangling fails atomically.
  const orphan = c.updateWork(viewer, {
    version: 2,
    eventId: 'orphan',
    projectId: 'p1',
    changes: [{ kind: 'stream', id: 's2', revision: 4, remove: true, evidence: ['e8'] }],
  });
  assert.deepEqual(orphan, { ok: false, code: E_REFERENCE });

  // Owner and access are server stamps; sending them is an unknown field.
  const forgedOwner = c.updateWork(viewer, {
    version: 2,
    eventId: 'forged-owner',
    projectId: 'p1',
    changes: [{ kind: 'stream', id: 's2', revision: 4, owner: { type: 'agent', id: 'evil' }, evidence: ['e8'] }],
  });
  assert.deepEqual(forgedOwner, { ok: false, code: E_INVALID });
  assert.equal(JSON.stringify(forgedOwner).includes('evil'), false);

  // No failed write may publish rows or change the visible inventory.
  assert.deepEqual(c.listWork(viewer, { version: 2 }), before);
});

test('replay re-checks current authorisation: a revoked grant never returns the stored receipt', () => {
  const c = makeContract();
  const viewer = actor();
  assert.equal(c.updateWork(viewer, planBody()).ok, true);

  const revoked = actor({ grants: [] });
  const retried = c.updateWork(revoked, planBody());
  assert.deepEqual(retried, { ok: false, code: E_FORBIDDEN });
  assert.equal(revisionOf(c, viewer, 's2'), 5);
  assert.equal(revisionOf(c, viewer, 't3'), 3);
  assert.equal(revisionOf(c, viewer, 'o9'), 1);
});

test('scope is enforced: when_asked needs an explicit request and off never writes', () => {
  const c = makeContract();

  const whenAskedNoRequest = actor({ scope: 'when_asked' });
  const refused = c.updateWork(whenAskedNoRequest, planBody());
  assert.deepEqual(refused, { ok: false, code: E_FORBIDDEN });

  const whenAskedExplicit = actor({ scope: 'when_asked', asked: true });
  assert.equal(c.updateWork(whenAskedExplicit, planBody('asked-1')).ok, true);

  const off = actor({ scope: 'off' });
  assert.deepEqual(c.updateWork(off, planBody('off-1')), { ok: false, code: E_FORBIDDEN });
});

test('flat list, create, confirm and remove delegate unchanged; mixed and unknown versions never call legacy', () => {
  const legacyCalls = { list: [], update: [] };
  const legacyReply = { legacy: true, reply: 'kept', refused: [{ id: 'x', why: 'person said no' }], notes: ['note'] };
  const legacy = {
    listWork: (receivedActor, body) => {
      legacyCalls.list.push({ actor: receivedActor, body });
      return { ...legacyReply, method: 'listWork', body };
    },
    updateWork: (receivedActor, body) => {
      legacyCalls.update.push({ actor: receivedActor, body });
      return { ...legacyReply, method: 'updateWork', body };
    },
  };
  const c = makeContract(baseRows(), legacy);
  const viewer = actor();

  const flatList = { from: 3 };
  assert.deepEqual(c.listWork(viewer, flatList), { ...legacyReply, method: 'listWork', body: flatList });
  assert.equal(legacyCalls.list.length, 1);
  assert.equal(legacyCalls.list[0].actor, viewer);
  assert.deepEqual(legacyCalls.list[0].body, flatList);

  const flatUpdate = {
    tasks: [{ id: 'a', title: 'Task', doneLooksLike: 'Done' }],
    projects: [{ id: 'p', title: 'Project', doneLooksLike: 'Done' }],
    remove: [{ id: 'b', revision: 2 }],
    confirm: [1, 2],
  };
  assert.deepEqual(c.updateWork(viewer, flatUpdate), { ...legacyReply, method: 'updateWork', body: flatUpdate });
  assert.equal(legacyCalls.update.length, 1);
  assert.equal(legacyCalls.update[0].actor, viewer);
  assert.deepEqual(legacyCalls.update[0].body, flatUpdate);

  // Version 2 never falls back to legacy, even when the v2 body is invalid.
  assert.deepEqual(c.updateWork(viewer, { version: 2, tasks: [{ id: 'a' }] }), { ok: false, code: E_INVALID });
  assert.deepEqual(c.updateWork(viewer, { version: 3, changes: planChanges() }), { ok: false, code: E_INVALID });
  assert.deepEqual(c.updateWork(viewer, { version: 2, eventId: 'e', projectId: 'p1', changes: [] }), { ok: false, code: E_INVALID });
  assert.deepEqual(c.listWork(viewer, { version: 3 }), { ok: false, code: E_INVALID });
  assert.equal(legacyCalls.list.length, 1);
  assert.equal(legacyCalls.update.length, 1);

  // A valid v2 list returns the versioned projection, not the legacy reply.
  const v2List = c.listWork(viewer, { version: 2 });
  assert.equal(v2List.version, 2);
  assert.equal(Object.hasOwn(v2List, 'instructions'), true);
  assert.equal(Object.hasOwn(v2List, 'capabilities'), true);
  assert.equal(legacyCalls.list.length, 1);
});

test('changed payload under the same event id is event reuse, and CANARY never leaks from errors', () => {
  const c = makeContract();
  const viewer = actor();
  assert.equal(c.updateWork(viewer, planBody('same-event')).ok, true);

  const changed = c.updateWork(viewer, {
    version: 2,
    eventId: 'same-event',
    projectId: 'p1',
    changes: [
      { kind: 'stream', id: 's2', revision: 5, latestUpdate: 'CANARY changed payload', evidence: ['e8'] },
    ],
  });
  assert.equal(changed.ok, false);
  assert.equal(changed.code, E_EVENT_REUSE);
  assert.equal(JSON.stringify(changed).includes('CANARY'), false);
});

// --- Regressions for the security gaps parked with 7a855b17 ----------------

function rowsWithOwnedInvisibleStream() {
  const rows = baseRows();
  const stream = rows.find((row) => row.id === 's2');
  stream.access = { person: false, agentIds: [AGENT_B], brief: false };
  return rows;
}

function rowsWithHiddenProject() {
  const rows = baseRows();
  const project = rows.find((row) => row.id === 'p1');
  project.access = { person: false, agentIds: [AGENT_B], brief: false };
  return rows;
}

function rowsWithHiddenMilestone() {
  return [
    ...baseRows(),
    {
      kind: 'milestone',
      id: 'm9',
      revision: 1,
      owner: agentOwner(AGENT_B),
      access: restrictiveAccess(AGENT_B),
      projectId: 'p1',
      goalId: 'g1',
      order: 1,
      outcome: 'Hidden milestone',
      planKnown: true,
    },
  ];
}

function rowsWithInvisibleEvidenceSubject() {
  return [
    ...rowsWithHiddenMilestone(),
    {
      kind: 'evidence',
      id: 'e9',
      revision: 1,
      owner: sourceOwner('src-9'),
      access: restrictiveAccess(),
      projectId: 'p1',
      namespace: 'review',
      sourceKey: 'src-e9',
      digest: 'digest-e9',
      observedAt: NOW,
      effectiveAt: NOW,
      subjectId: 'm9',
      claim: 'Hidden proof',
      level: 'review',
    },
  ];
}

test('tombstoned ids are never reused after a remove', () => {
  const c = makeContract();
  const viewer = actor();

  assert.equal(c.updateWork(viewer, planBody('graveyard-1')).ok, true);
  const removed = c.updateWork(viewer, {
    version: 2,
    eventId: 'graveyard-2',
    projectId: 'p1',
    changes: [{ kind: 'output', id: 'o9', revision: 1, remove: true, evidence: ['e8'] }],
  });
  assert.deepEqual(removed, { ok: true, stored: [{ id: 'o9', revision: 2 }] });
  assert.equal(revisionOf(c, viewer, 'o9'), undefined);

  const reuse = c.updateWork(viewer, {
    version: 2,
    eventId: 'graveyard-3',
    projectId: 'p1',
    changes: [
      { kind: 'output', id: 'o9', revision: 0, taskId: 't3', title: 'Reused tombstone', ref: 'e8', evidence: ['e8'] },
    ],
  });
  assert.deepEqual(reuse, { ok: false, code: E_FORBIDDEN });
  assert.equal(revisionOf(c, viewer, 'o9'), undefined);
});

test('uncertain and Stop-hook changes are stored as separate proposals', () => {
  const c = makeContract();
  const viewer = actor();

  // An uncertain match needs no doneLooksLike and is stamped server-side
  // with state proposed, keeping it separate from agreed work.
  const proposed = c.updateWork(viewer, {
    version: 2,
    eventId: 'proposal-1',
    projectId: 'p1',
    changes: [
      { kind: 'task', id: 'tp1', revision: 0, title: 'Uncertain match', milestoneId: 'm1', streamId: 's2', proposal: true, evidence: ['e8'] },
    ],
  });
  assert.deepEqual(proposed, { ok: true, stored: [{ id: 'tp1', revision: 1 }] });
  assert.equal(rowById(c, viewer, 'tp1').state, 'proposed');
  assert.equal(Object.hasOwn(rowById(c, viewer, 'tp1'), 'doneLooksLike'), false);

  // Agreed new tasks still need doneLooksLike.
  const agreedWithoutProof = c.updateWork(viewer, {
    version: 2,
    eventId: 'agreed-no-proof',
    projectId: 'p1',
    changes: [
      { kind: 'task', id: 'ta1', revision: 0, title: 'Agreed without proof', milestoneId: 'm1', streamId: 's2', evidence: ['e8'] },
    ],
  });
  assert.deepEqual(agreedWithoutProof, { ok: false, code: E_INVALID });

  // A Stop-proposed window stamps every created change as a proposal.
  const stopped = actor({ stopProposed: true });
  const stopWrite = c.updateWork(stopped, {
    version: 2,
    eventId: 'stop-1',
    projectId: 'p1',
    changes: [
      { kind: 'task', id: 'ts1', revision: 0, title: 'Stop hook proposal', milestoneId: 'm1', streamId: 's2', evidence: ['e8'] },
    ],
  });
  assert.deepEqual(stopWrite, { ok: true, stored: [{ id: 'ts1', revision: 1 }] });
  assert.equal(rowById(c, stopped, 'ts1').state, 'proposed');

  // Only the literal true flag counts, and the proposed stamp itself is
  // server-side and never accepted from the request.
  const badFlag = c.updateWork(viewer, {
    version: 2,
    eventId: 'proposal-bad-flag',
    projectId: 'p1',
    changes: [
      { kind: 'task', id: 'tb1', revision: 0, title: 'Bad flag', milestoneId: 'm1', streamId: 's2', proposal: 'yes', evidence: ['e8'] },
    ],
  });
  assert.deepEqual(badFlag, { ok: false, code: E_INVALID });

  const forgedStamp = c.updateWork(viewer, {
    version: 2,
    eventId: 'proposed-stamp',
    projectId: 'p1',
    changes: [
      { kind: 'task', id: 'tst1', revision: 0, title: 'Forged stamp', milestoneId: 'm1', streamId: 's2', proposed: true, evidence: ['e8'] },
    ],
  });
  assert.deepEqual(forgedStamp, { ok: false, code: E_INVALID });
  assert.equal(JSON.stringify(forgedStamp).includes('Forged stamp'), false);
});

test('current permission closure gates ownership, project, links and evidence', () => {
  const viewer = actor();

  // Ownership alone does not establish current write access: a row the agent
  // owns but can no longer see fails closed without echoing the payload.
  const ownedInvisible = makeContract(rowsWithOwnedInvisibleStream());
  const lost = ownedInvisible.updateWork(viewer, {
    version: 2,
    eventId: 'owned-invisible',
    projectId: 'p1',
    changes: [{ kind: 'stream', id: 's2', revision: 4, latestUpdate: 'CANARY lost row', evidence: ['e8'] }],
  });
  assert.deepEqual(lost, { ok: false, code: E_FORBIDDEN });
  assert.equal(JSON.stringify(lost).includes('CANARY'), false);

  // A stale grant alone does not authorise writes when the project row is no
  // longer visible under the current closure.
  const hiddenProject = makeContract(rowsWithHiddenProject());
  const granted = hiddenProject.updateWork(viewer, planBody('hidden-project'));
  assert.deepEqual(granted, { ok: false, code: E_FORBIDDEN });

  // Links must name rows the agent currently sees in the inventory.
  const hiddenLink = makeContract(rowsWithHiddenMilestone());
  const linkWrite = hiddenLink.updateWork(viewer, {
    version: 2,
    eventId: 'invisible-link',
    projectId: 'p1',
    changes: [
      { kind: 'task', id: 't9', revision: 0, title: 'Hidden link', milestoneId: 'm9', streamId: 's2', doneLooksLike: 'Done', evidence: ['e8'] },
    ],
  });
  assert.deepEqual(linkWrite, { ok: false, code: E_FORBIDDEN });

  // Cited evidence must be visible through its whole ancestor closure, even
  // when the change itself targets an owned, visible row.
  const invisibleEvidence = makeContract(rowsWithInvisibleEvidenceSubject());
  const cite = invisibleEvidence.updateWork(viewer, {
    version: 2,
    eventId: 'invisible-evidence',
    projectId: 'p1',
    changes: [{ kind: 'stream', id: 's2', revision: 4, latestUpdate: 'Cite hidden proof', evidence: ['e9'] }],
  });
  assert.deepEqual(cite, { ok: false, code: E_REFERENCE });
});

test('an output ref must be one of its cited, currently permitted evidence ids', () => {
  const c = makeContract(twoProjectRows());
  const viewer = actor();

  const uncited = c.updateWork(viewer, {
    version: 2,
    eventId: 'uncited-ref',
    projectId: 'p1',
    changes: [{ kind: 'output', id: 'oR', revision: 0, taskId: 't3', title: 'Uncited ref', ref: 'e2', evidence: ['e8'] }],
  });
  assert.deepEqual(uncited, { ok: false, code: E_REFERENCE });
});

test('unversioned envelopes that mix in version-2 keys never reach legacy', () => {
  const legacyCalls = { list: 0, update: 0 };
  const legacy = {
    listWork: () => {
      legacyCalls.list += 1;
      return { legacy: true };
    },
    updateWork: () => {
      legacyCalls.update += 1;
      return { legacy: true };
    },
  };
  const c = makeContract(baseRows(), legacy);
  const viewer = actor();

  assert.deepEqual(
    c.updateWork(viewer, { tasks: [{ id: 'a', title: 'Task', doneLooksLike: 'Done' }], eventId: 'mixed' }),
    { ok: false, code: E_INVALID },
  );
  assert.deepEqual(c.updateWork(viewer, { remove: [{ id: 'b', revision: 2 }], projectId: 'p1' }), { ok: false, code: E_INVALID });
  assert.deepEqual(c.listWork(viewer, { from: 0, limit: 10 }), { ok: false, code: E_INVALID });
  assert.equal(legacyCalls.list, 0);
  assert.equal(legacyCalls.update, 0);
});

test('Map and Set scope metadata is cloned defensively and drives visibility', () => {
  const viewer = actor();
  const sources = new Map([['src-1', true]]);
  const allowed = new Set(['src-1']);

  const c = createContract({
    snapshot: { rows: baseRows(), unmatched: [], gaps: [], scope: { sources, allowedSources: allowed } },
    legacy: { listWork: () => ({}), updateWork: () => ({}) },
    now: () => NOW,
  });
  assert.equal(rowById(c, viewer, 'p1')?.id, 'p1');

  // Mutating the caller's Map and Set after creation must not leak into the
  // contract's private copy.
  sources.set('src-1', false);
  allowed.delete('src-1');
  assert.equal(rowById(c, viewer, 'p1')?.id, 'p1');

  const denied = new Set(['src-1']);
  const hidden = createContract({
    snapshot: { rows: baseRows(), unmatched: [], gaps: [], scope: { deniedSources: denied } },
    legacy: { listWork: () => ({}), updateWork: () => ({}) },
    now: () => NOW,
  });
  assert.equal(hidden.listWork(viewer, { version: 2 }).rows.some((row) => row.id === 'p1'), false);
});

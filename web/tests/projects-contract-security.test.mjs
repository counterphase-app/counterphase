/**
 * Projects 2f · contract security regressions (projects-contract-security).
 *
 * Synthetic-fixture security tests against the real contract implementation
 * (web/server/modules/projects/contract.mjs). This file locks down the cases
 * the Flash review of the 2f repair identified as missing or dropped from
 * projects-contract.test.mjs, plus the six security gaps Sol parked with
 * 7a855b17 (cto-handover.md 17 Dec 09:41 UTC, lines 824-831):
 *
 *   1. removed (tombstoned) ids are never reused
 *   2. uncertain / Stop-hook changes stay separate proposals and never touch
 *      agreed rows
 *   3. write and replay checks use the current inventory ancestor/source
 *      permission closure and current project visibility
 *   4. an output ref must be one of its cited, currently permitted evidence ids
 *   5. unversioned mixed envelopes and dangerous own keys never reach legacy
 *   6. cloneValue preserves Map/Set scope metadata
 *
 * Fail-closed expectations used here:
 *   - `trusted` must be exactly `true`; missing or non-boolean fails closed.
 *   - v2 envelopes with dangerous own keys must return E_INVALID, never call
 *     the injected legacy methods.
 *   - Stop-proposed windows and `proposal: true` may create new proposal rows
 *     but must never edit or remove agreed rows (E_FORBIDDEN).
 *   - Removing an id that does not exist must return a fixed error code, never
 *     throw.
 *   - Foreign writes and a different agent replaying the same event must fail
 *     E_FORBIDDEN *before* cited evidence is inspected, so foreign and
 *     no-longer-visible rows never leak evidence-policy details through a
 *     different error code (the contract's own ordering comment).
 *
 * Flagged unknowns (no weakened expectations, no guessed codes):
 *   - The spec does not fix a single error code for an absent-id removal;
 *     this file asserts a fixed-code failure plus unchanged state (see test 1).
 *   - Evidence rows are immutable through updateWork and their subjects are
 *     pinned by records validation, so a genuine mid-instance evidence-grant
 *     revocation cannot be manufactured through the fixture API; test 10
 *     asserts the strongest constructible variants and the structural limit.
 *   - Updates/removals of rows that are *already proposals* under a
 *     Stop-proposed window are unspecified in the 2f spec and are not tested.
 *
 * Synthetic data only. No network, no real data, no production writes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createContract, INSTRUCTIONS } from '../server/modules/projects/contract.mjs';

const AGENT_A = 'agent-a';
const AGENT_B = 'agent-b';
const NOW = 1700000000000;

const E_FORBIDDEN = 'E_FORBIDDEN';
const E_CONFLICT = 'E_CONFLICT';
const E_EVENT_REUSE = 'E_EVENT_REUSE';
const E_INVALID = 'E_INVALID';
const E_REFERENCE = 'E_REFERENCE';
const E_CYCLE = 'E_CYCLE';
const E_DUPLICATE = 'E_DUPLICATE';

/** The only codes the contract may ever return; tests never accept new codes. */
const FIXED_CODES = new Set([E_FORBIDDEN, E_CONFLICT, E_EVENT_REUSE, E_INVALID, E_REFERENCE, E_CYCLE, E_DUPLICATE]);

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

/** Extra evidence rows sharing subject t3 with distinct levels and sources. */
function extraEvidenceRows() {
  return [
    {
      kind: 'evidence',
      id: 'e7',
      revision: 1,
      owner: sourceOwner('src-7'),
      access: broadAccess(),
      projectId: 'p1',
      namespace: 'review',
      sourceKey: 'src-e7',
      digest: 'digest-e7',
      observedAt: NOW,
      effectiveAt: NOW,
      subjectId: 't3',
      claim: 'Second review notes',
      level: 'review',
    },
    {
      kind: 'evidence',
      id: 'e6',
      revision: 1,
      owner: sourceOwner('src-6'),
      access: broadAccess(),
      projectId: 'p1',
      namespace: 'note',
      sourceKey: 'src-e6',
      digest: 'digest-e6',
      observedAt: NOW,
      effectiveAt: NOW,
      subjectId: 't3',
      claim: 'Manual note',
      level: 'manual',
    },
    {
      kind: 'evidence',
      id: 'e5',
      revision: 1,
      owner: sourceOwner('src-5'),
      access: broadAccess(),
      projectId: 'p1',
      namespace: 'estimate',
      sourceKey: 'src-e5',
      digest: 'digest-e5',
      observedAt: NOW,
      effectiveAt: NOW,
      subjectId: 't3',
      claim: 'Rough estimate',
      level: 'estimate',
    },
  ];
}

/** Second project with its own permitted evidence (cross-project fixture). */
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

/**
 * A removable chain for replay-denial tests: the output o9 is created over
 * pre-existing g9/m9/t9/e9, then o9+t9+m9 can be removed together (e9's
 * subject is g9, so the evidence pin does not block the removal). Replaying
 * the original o9 batch afterwards must fail because taskId t9 is gone.
 */
function securityRows() {
  return [
    {
      kind: 'project',
      id: 'p1',
      revision: 1,
      owner: sourceOwner('src-1'),
      access: restrictiveAccess(),
      title: 'Security project',
      lifecycle: 'running',
      bindingIds: ['binding-1'],
      nextDecision: null,
      changedAt: NOW,
    },
    {
      kind: 'goal',
      id: 'g9',
      revision: 1,
      owner: sourceOwner('src-1'),
      access: restrictiveAccess(),
      projectId: 'p1',
      outcome: 'Goal nine',
      planKnown: true,
    },
    {
      kind: 'milestone',
      id: 'm9',
      revision: 1,
      owner: agentOwner(),
      access: restrictiveAccess(),
      projectId: 'p1',
      goalId: 'g9',
      order: 0,
      outcome: 'Milestone nine',
      planKnown: true,
    },
    {
      kind: 'task',
      id: 't9',
      revision: 1,
      owner: agentOwner(),
      access: restrictiveAccess(),
      projectId: 'p1',
      title: 'Task nine',
      milestoneId: 'm9',
      state: 'todo',
      accepts: 'reported',
      doneLooksLike: 'Done',
    },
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
      subjectId: 'g9',
      claim: 'Goal nine review',
      level: 'review',
    },
  ];
}

/** Evidence e9 whose subject (m9) belongs to agent B, so A cannot see it. */
function rowsWithInvisibleEvidenceSubject() {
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

/** Asserts a fail-closed response whose exact code the spec does not fix. */
function assertFixedFailure(result, comment = 'fail closed with a fixed code') {
  assert.equal(typeof result, 'object', comment);
  assert.notEqual(result, null, comment);
  assert.equal(result.ok, false, comment);
  assert.ok(FIXED_CODES.has(result.code), `${comment}: fixed error code, got ${JSON.stringify(result)}`);
}

// ---------------------------------------------------------------------------
// 1 · Absent-id removal must fail closed, never throw
// ---------------------------------------------------------------------------

test('removing an id that does not exist fails closed with a fixed code and never throws', () => {
  const c = makeContract();
  const viewer = actor();
  const before = c.listWork(viewer, { version: 2 });

  // A removal of an absent id at a non-zero revision is rejected outright.
  const staleRevision = c.updateWork(viewer, {
    version: 2,
    eventId: 'absent-remove-stale',
    projectId: 'p1',
    changes: [{ kind: 'stream', id: 'sX', revision: 3, remove: true, evidence: ['e8'] }],
  });
  // Absent, tombstoned and inaccessible targets have the same denial.
  assert.deepEqual(staleRevision, { ok: false, code: E_FORBIDDEN });

  // UNKNOWN CODE: the 2f spec does not fix a code for removing an absent id
  // at revision 0 (it is neither a tombstone of an owned row nor a valid
  // create). The contract must fail closed with a fixed code - never throw,
  // never publish, never echo the payload.
  const absent = c.updateWork(viewer, {
    version: 2,
    eventId: 'absent-remove-0',
    projectId: 'p1',
    changes: [{ kind: 'stream', id: 'sX', revision: 0, remove: true, evidence: ['e8'] }],
  });
  assertFixedFailure(absent);
  assert.deepEqual(absent, staleRevision);

  // No state change, no receipt consumption: the same event id stays usable.
  assert.deepEqual(c.listWork(viewer, { version: 2 }), before);
  const after = c.updateWork(viewer, planBody('absent-remove-0'));
  assert.equal(after.ok, true);
});

// ---------------------------------------------------------------------------
// 2 · Stop-proposed windows: new proposals only, agreed rows untouched
// ---------------------------------------------------------------------------

test('a Stop-proposed window stores new rows as proposals but must not edit agreed rows', () => {
  const c = makeContract();
  const viewer = actor();
  const stopped = actor({ stopProposed: true });

  // Positive control: a Stop-hook creation is stored as a separate proposal
  // with server-stamped state and no doneLooksLike requirement.
  const stopWrite = c.updateWork(stopped, {
    version: 2,
    eventId: 'stop-new-1',
    projectId: 'p1',
    changes: [
      { kind: 'task', id: 'ts1', revision: 0, title: 'Stop hook proposal', milestoneId: 'm1', streamId: 's2', evidence: ['e8'] },
    ],
  });
  assert.deepEqual(stopWrite, { ok: true, stored: [{ id: 'ts1', revision: 1 }] });
  assert.equal(rowById(c, stopped, 'ts1').state, 'proposed');
  assert.equal(Object.hasOwn(rowById(c, stopped, 'ts1'), 'doneLooksLike'), false);

  // A Stop-proposed window must never edit an agreed row in place.
  const edit = c.updateWork(stopped, {
    version: 2,
    eventId: 'stop-edit-1',
    projectId: 'p1',
    changes: [
      { kind: 'stream', id: 's2', revision: 4, latestUpdate: 'CANARY stop edit', evidence: ['e8'] },
    ],
  });
  assert.deepEqual(edit, { ok: false, code: E_FORBIDDEN });
  assert.equal(JSON.stringify(edit).includes('CANARY'), false);
  assert.equal(revisionOf(c, stopped, 's2'), 4);
  assert.equal(rowById(c, stopped, 's2').latestUpdate, null);
});

test('a Stop-proposed window must not remove agreed rows', () => {
  const c = makeContract();
  const viewer = actor();

  // Agreed task owned by A, otherwise removable (nothing references it).
  const created = c.updateWork(viewer, {
    version: 2,
    eventId: 'stop-create-t9',
    projectId: 'p1',
    changes: [
      { kind: 'task', id: 't9', revision: 0, title: 'Agreed task nine', milestoneId: 'm1', streamId: 's2', doneLooksLike: 'Done', evidence: ['e8'] },
    ],
  });
  assert.deepEqual(created, { ok: true, stored: [{ id: 't9', revision: 1 }] });

  const stopped = actor({ stopProposed: true });
  const removal = c.updateWork(stopped, {
    version: 2,
    eventId: 'stop-remove-1',
    projectId: 'p1',
    changes: [{ kind: 'task', id: 't9', revision: 1, remove: true, evidence: ['e8'] }],
  });
  assert.deepEqual(removal, { ok: false, code: E_FORBIDDEN });
  assert.equal(revisionOf(c, viewer, 't9'), 1);
  assert.equal(rowById(c, viewer, 't9').title, 'Agreed task nine');
});

// ---------------------------------------------------------------------------
// 3 · proposal:true separates new work but never authorizes destructive edits
// ---------------------------------------------------------------------------

test('proposal:true stores new rows as separate proposals but must not authorize destructive edits', () => {
  const c = makeContract();
  const viewer = actor();

  // Positive control: an uncertain new task becomes a proposal.
  const proposed = c.updateWork(viewer, {
    version: 2,
    eventId: 'proposal-new-1',
    projectId: 'p1',
    changes: [
      { kind: 'task', id: 'tp1', revision: 0, title: 'Uncertain match', milestoneId: 'm1', streamId: 's2', proposal: true, evidence: ['e8'] },
    ],
  });
  assert.deepEqual(proposed, { ok: true, stored: [{ id: 'tp1', revision: 1 }] });
  assert.equal(rowById(c, viewer, 'tp1').state, 'proposed');
  assert.equal(Object.hasOwn(rowById(c, viewer, 'tp1'), 'doneLooksLike'), false);

  // Only the literal true flag counts, and the proposed stamp is server-side.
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

  // proposal:true must never edit an agreed row in place.
  const destructiveEdit = c.updateWork(viewer, {
    version: 2,
    eventId: 'proposal-edit-agreed',
    projectId: 'p1',
    changes: [
      { kind: 'task', id: 't3', revision: 2, title: 'CANARY proposed edit', proposal: true, evidence: ['e8'] },
    ],
  });
  assert.deepEqual(destructiveEdit, { ok: false, code: E_FORBIDDEN });
  assert.equal(JSON.stringify(destructiveEdit).includes('CANARY'), false);
  assert.equal(revisionOf(c, viewer, 't3'), 2);
  assert.equal(rowById(c, viewer, 't3').title, 'Keyboard navigation');

  // Agreed task owned by A, otherwise removable.
  const created = c.updateWork(viewer, {
    version: 2,
    eventId: 'proposal-create-t9',
    projectId: 'p1',
    changes: [
      { kind: 'task', id: 't9', revision: 0, title: 'Agreed task nine', milestoneId: 'm1', streamId: 's2', doneLooksLike: 'Done', evidence: ['e8'] },
    ],
  });
  assert.equal(created.ok, true);

  // proposal:true must never tombstone an agreed row.
  const destructiveRemove = c.updateWork(viewer, {
    version: 2,
    eventId: 'proposal-remove-agreed',
    projectId: 'p1',
    changes: [{ kind: 'task', id: 't9', revision: 1, remove: true, proposal: true, evidence: ['e8'] }],
  });
  assert.deepEqual(destructiveRemove, { ok: false, code: E_FORBIDDEN });
  assert.equal(revisionOf(c, viewer, 't9'), 1);
});

// ---------------------------------------------------------------------------
// 4 · Dangerous own keys on v2 envelopes never reach legacy
// ---------------------------------------------------------------------------

test('v2 envelopes with dangerous own keys never reach legacy', () => {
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

  const dangerousUpdate = { version: 2, eventId: 'danger-update', projectId: 'p1', changes: planChanges(), constructor: 1 };
  assert.deepEqual(c.updateWork(viewer, dangerousUpdate), { ok: false, code: E_INVALID });
  assert.equal(legacyCalls.update, 0);

  const dangerousList = { version: 2, constructor: 1 };
  assert.deepEqual(c.listWork(viewer, dangerousList), { ok: false, code: E_INVALID });
  assert.equal(legacyCalls.list, 0);

  // __proto__ as a computed own key must be treated the same way.
  const protoBody = { version: 2, eventId: 'danger-proto', projectId: 'p1', changes: planChanges(), ['__proto__']: { evil: true } };
  assert.deepEqual(c.updateWork(viewer, protoBody), { ok: false, code: E_INVALID });
  assert.equal(legacyCalls.update, 0);

  // Dangerous keys on individual changes fail closed without state changes.
  const before = c.listWork(viewer, { version: 2 });
  const dangerousChange = c.updateWork(viewer, {
    version: 2,
    eventId: 'danger-change',
    projectId: 'p1',
    changes: [
      { kind: 'stream', id: 's2', revision: 4, latestUpdate: 'CANARY dangerous change', evidence: ['e8'], constructor: 1 },
    ],
  });
  assert.deepEqual(dangerousChange, { ok: false, code: E_INVALID });
  assert.equal(legacyCalls.update, 0);
  assert.deepEqual(c.listWork(viewer, { version: 2 }), before);

  // Dangerous keys on the actor itself fail closed as untrusted.
  const dangerousActor = actor({ constructor: 1 });
  assert.deepEqual(c.updateWork(dangerousActor, planBody('danger-actor')), { ok: false, code: E_FORBIDDEN });
});

// ---------------------------------------------------------------------------
// 5 · trusted must be exactly true
// ---------------------------------------------------------------------------

test('trusted must be exactly true; missing or non-boolean fails closed for list and update', () => {
  const viewer = actor();

  // Control: exactly true writes.
  assert.equal(makeContract().updateWork(viewer, planBody('trusted-control')).ok, true);

  // Missing trusted fails closed for both methods on a fresh contract.
  const missing = actor();
  delete missing.trusted;
  assert.deepEqual(makeContract().updateWork(missing, planBody('trusted-missing')), { ok: false, code: E_FORBIDDEN });
  assert.deepEqual(makeContract().listWork(missing, { version: 2 }), { ok: false, code: E_FORBIDDEN });

  for (const forged of ['yes', 1, 'true', {}]) {
    const untrusted = actor({ trusted: forged });
    assert.deepEqual(makeContract().updateWork(untrusted, planBody(`trusted-${JSON.stringify(forged)}`)), { ok: false, code: E_FORBIDDEN });
  }

  assert.deepEqual(makeContract().updateWork(actor({ trusted: false }), planBody('trusted-false')), { ok: false, code: E_FORBIDDEN });
});

// ---------------------------------------------------------------------------
// 6 · Tombstones: removed ids are never reused
// ---------------------------------------------------------------------------

test('tombstoned ids are never reused and removal replays idempotently', () => {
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
  assert.equal(c.listWork(viewer, { version: 2 }).rows.some((row) => row.id === 'o9'), false);

  // The tombstoned id can never be recreated, at any revision.
  const recreate = c.updateWork(viewer, {
    version: 2,
    eventId: 'graveyard-3',
    projectId: 'p1',
    changes: [
      { kind: 'output', id: 'o9', revision: 0, taskId: 't3', title: 'Reused tombstone', ref: 'e8', evidence: ['e8'] },
    ],
  });
  assert.deepEqual(recreate, { ok: false, code: E_FORBIDDEN });

  // Nor updated, nor removed again under a fresh event.
  const update = c.updateWork(viewer, {
    version: 2,
    eventId: 'graveyard-4',
    projectId: 'p1',
    changes: [{ kind: 'output', id: 'o9', revision: 1, title: 'Update tombstone', ref: 'e8', evidence: ['e8'] }],
  });
  assert.deepEqual(update, { ok: false, code: E_FORBIDDEN });

  const removeAgain = c.updateWork(viewer, {
    version: 2,
    eventId: 'graveyard-5',
    projectId: 'p1',
    changes: [{ kind: 'output', id: 'o9', revision: 1, remove: true, evidence: ['e8'] }],
  });
  assert.deepEqual(removeAgain, { ok: false, code: E_FORBIDDEN });

  // The original removal replays with its stored acknowledgement.
  const replay = c.updateWork(viewer, {
    version: 2,
    eventId: 'graveyard-2',
    projectId: 'p1',
    changes: [{ kind: 'output', id: 'o9', revision: 1, remove: true, evidence: ['e8'] }],
  });
  assert.deepEqual(replay, removed);
  assert.equal(revisionOf(c, viewer, 'o9'), undefined);
});

// ---------------------------------------------------------------------------
// 7 · Replay re-checks the current closure
// ---------------------------------------------------------------------------

test('replay re-checks current links: a tombstoned ancestor fails closed', () => {
  const c = makeContract(securityRows());
  const viewer = actor();

  const create = {
    version: 2,
    eventId: 'replay-ancestor',
    projectId: 'p1',
    changes: [
      { kind: 'output', id: 'o9', revision: 0, taskId: 't9', title: 'Review out', ref: 'e9', evidence: ['e9'] },
    ],
  };
  assert.deepEqual(c.updateWork(viewer, create), { ok: true, stored: [{ id: 'o9', revision: 1 }] });

  // Remove o9, its task t9 and the now-unreferenced milestone m9 together;
  // e9's subject is g9, so the evidence grant chain stays intact.
  const removal = c.updateWork(viewer, {
    version: 2,
    eventId: 'replay-ancestor-remove',
    projectId: 'p1',
    changes: [
      { kind: 'output', id: 'o9', revision: 1, remove: true, evidence: ['e9'] },
      { kind: 'task', id: 't9', revision: 1, remove: true, evidence: ['e9'] },
      { kind: 'milestone', id: 'm9', revision: 1, remove: true, evidence: ['e9'] },
    ],
  });
  assert.equal(removal.ok, true);
  assert.equal(revisionOf(c, viewer, 'o9'), undefined);
  assert.equal(revisionOf(c, viewer, 't9'), undefined);

  // The original batch is identical, but its link target t9 is tombstoned:
  // the replay must fail closed instead of returning the stored receipt.
  const replay = c.updateWork(viewer, create);
  assert.deepEqual(replay, { ok: false, code: E_FORBIDDEN });

  // Fresh writes with the same dangling link are rejected the same way.
  const fresh = c.updateWork(viewer, {
    version: 2,
    eventId: 'fresh-dangling',
    projectId: 'p1',
    changes: [
      { kind: 'output', id: 'o10', revision: 0, taskId: 't9', title: 'Dangling out', ref: 'e9', evidence: ['e9'] },
    ],
  });
  assert.deepEqual(fresh, { ok: false, code: E_FORBIDDEN });
});

test('replay re-checks the current project grant and never serves another agent\'s receipt', () => {
  const c = makeContract();
  const viewer = actor();
  const first = c.updateWork(viewer, planBody('replay-grant'));
  assert.deepEqual(first, {
    ok: true,
    stored: [
      { id: 's2', revision: 5 },
      { id: 't3', revision: 3 },
      { id: 'o9', revision: 1 },
    ],
  });

  // Identical retry by the same authorised agent returns the original ack.
  assert.deepEqual(c.updateWork(viewer, planBody('replay-grant')), first);

  // A revoked project grant fails before the receipt is consulted.
  const revoked = actor({ grants: [] });
  assert.deepEqual(c.updateWork(revoked, planBody('replay-grant')), { ok: false, code: E_FORBIDDEN });

  // Agent B can never retrieve agent A's receipt. This must fail E_FORBIDDEN
  // before cited evidence is inspected, so a foreign agent learns nothing
  // about evidence policy from the error code.
  const other = actor({ agentId: AGENT_B, grants: ['p1'] });
  const byB = c.updateWork(other, planBody('replay-grant'));
  assert.deepEqual(byB, { ok: false, code: E_FORBIDDEN });

  assert.equal(revisionOf(c, viewer, 's2'), 5);
  assert.equal(revisionOf(c, viewer, 't3'), 3);
  assert.equal(revisionOf(c, viewer, 'o9'), 1);
});

test('cited evidence and its subject cannot be revoked mid-instance; failed writes never publish', () => {
  const c = makeContract();
  const viewer = actor();
  const first = c.updateWork(viewer, planBody('replay-evidence'));
  assert.deepEqual(first.ok, true);

  // Evidence rows are not updatable: a removal attempt is rejected outright.
  const removeEvidence = c.updateWork(viewer, {
    version: 2,
    eventId: 'remove-evidence',
    projectId: 'p1',
    changes: [{ kind: 'evidence', id: 'e8', revision: 1, remove: true, evidence: ['e8'] }],
  });
  assert.deepEqual(removeEvidence, { ok: false, code: E_INVALID });

  // Removing the evidence subject t3 is rejected because e8.subjectId pins it.
  const removeSubject = c.updateWork(viewer, {
    version: 2,
    eventId: 'remove-subject',
    projectId: 'p1',
    changes: [{ kind: 'task', id: 't3', revision: 3, remove: true, evidence: ['e8'] }],
  });
  assert.deepEqual(removeSubject, { ok: false, code: E_REFERENCE });

  // Neither failed write published, and no revocation was manufactured: the
  // original receipt still replays identically.
  assert.deepEqual(c.updateWork(viewer, planBody('replay-evidence')), first);
  assert.equal(revisionOf(c, viewer, 'e8'), 1);
  assert.equal(revisionOf(c, viewer, 't3'), 3);
});

// ---------------------------------------------------------------------------
// 8 · Current permission closure gates ownership, project, links and evidence
// ---------------------------------------------------------------------------

test('current permission closure gates ownership, project visibility, links and evidence', () => {
  const viewer = actor();

  // Ownership alone does not establish current write access: a row the agent
  // owns but can no longer see fails closed without echoing the payload.
  const ownedInvisibleRows = baseRows();
  ownedInvisibleRows.find((row) => row.id === 's2').access = { person: false, agentIds: [AGENT_B], brief: false };
  const ownedInvisible = makeContract(ownedInvisibleRows);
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
  const hiddenProjectRows = baseRows();
  hiddenProjectRows.find((row) => row.id === 'p1').access = { person: false, agentIds: [AGENT_B], brief: false };
  const hiddenProject = makeContract(hiddenProjectRows);
  assert.deepEqual(hiddenProject.updateWork(viewer, planBody('hidden-project')), { ok: false, code: E_FORBIDDEN });

  // Links must name rows the agent currently sees in the inventory.
  const hiddenLinkRows = [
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
  const hiddenLink = makeContract(hiddenLinkRows);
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

  // A denied source hides every row it grants, so both the project check and
  // the listing fail closed.
  const deniedSource = createContract({
    snapshot: { rows: baseRows(), unmatched: [], gaps: [], scope: { deniedSources: ['src-1'] } },
    legacy: { listWork: () => ({}), updateWork: () => ({}) },
    now: () => NOW,
  });
  assert.deepEqual(deniedSource.updateWork(viewer, planBody('denied-source')), { ok: false, code: E_FORBIDDEN });
  assert.equal(deniedSource.listWork(viewer, { version: 2 }).rows.some((row) => row.id === 'p1'), false);

  // A denied source on the cited evidence itself fails the evidence check
  // with E_REFERENCE while the project stays visible.
  const deniedEvidenceSource = createContract({
    snapshot: { rows: securityRows(), unmatched: [], gaps: [], scope: { deniedSources: new Set(['src-9']) } },
    legacy: { listWork: () => ({}), updateWork: () => ({}) },
    now: () => NOW,
  });
  const deniedCite = deniedEvidenceSource.updateWork(viewer, {
    version: 2,
    eventId: 'denied-evidence-source',
    projectId: 'p1',
    changes: [
      { kind: 'output', id: 'o9', revision: 0, taskId: 't9', title: 'Denied proof', ref: 'e9', evidence: ['e9'] },
    ],
  });
  assert.deepEqual(deniedCite, { ok: false, code: E_REFERENCE });

  // Foreign rows fail E_FORBIDDEN before evidence inspection: the error code
  // must not disclose whether agent B can see the cited evidence.
  const c = makeContract();
  const other = actor({ agentId: AGENT_B, grants: ['p1'] });
  const foreign = c.updateWork(other, {
    version: 2,
    eventId: 'foreign-edit',
    projectId: 'p1',
    changes: [{ kind: 'stream', id: 's2', revision: 4, latestUpdate: 'CANARY foreign edit', evidence: ['e8'] }],
  });
  assert.deepEqual(foreign, { ok: false, code: E_FORBIDDEN });
  assert.equal(JSON.stringify(foreign).includes('CANARY'), false);
});

// ---------------------------------------------------------------------------
// 9 · Output ref must be cited, currently permitted evidence
// ---------------------------------------------------------------------------

test('an output ref must be one of its cited, currently permitted evidence ids', () => {
  const c = makeContract([...twoProjectRows(), ...extraEvidenceRows()]);
  const viewer = actor();

  // Ref not among the cited evidence ids.
  const uncited = c.updateWork(viewer, {
    version: 2,
    eventId: 'uncited-ref',
    projectId: 'p1',
    changes: [{ kind: 'output', id: 'oR', revision: 0, taskId: 't3', title: 'Uncited ref', ref: 'e7', evidence: ['e8'] }],
  });
  assert.deepEqual(uncited, { ok: false, code: E_REFERENCE });

  // Ref names a non-evidence row.
  const notEvidence = c.updateWork(viewer, {
    version: 2,
    eventId: 'ref-not-evidence',
    projectId: 'p1',
    changes: [{ kind: 'output', id: 'oR2', revision: 0, taskId: 't3', title: 'Task ref', ref: 't3', evidence: ['e8'] }],
  });
  assert.deepEqual(notEvidence, { ok: false, code: E_REFERENCE });

  // Ref names evidence from another project.
  const crossProjectRef = c.updateWork(viewer, {
    version: 2,
    eventId: 'cross-project-ref',
    projectId: 'p1',
    changes: [{ kind: 'output', id: 'oR3', revision: 0, taskId: 't3', title: 'Foreign ref', ref: 'e2', evidence: ['e2'] }],
  });
  assert.deepEqual(crossProjectRef, { ok: false, code: E_REFERENCE });

  // Estimate-level evidence is never permitted proof.
  const estimate = c.updateWork(viewer, {
    version: 2,
    eventId: 'estimate-evidence',
    projectId: 'p1',
    changes: [{ kind: 'stream', id: 's2', revision: 4, latestUpdate: 'Estimate proof', evidence: ['e5'] }],
  });
  assert.deepEqual(estimate, { ok: false, code: E_REFERENCE });

  // Non-review refs never get a default outputKind.
  const noDefaultKind = c.updateWork(viewer, {
    version: 2,
    eventId: 'manual-ref-no-kind',
    projectId: 'p1',
    changes: [{ kind: 'output', id: 'oR4', revision: 0, taskId: 't3', title: 'Manual ref', ref: 'e6', evidence: ['e6'] }],
  });
  assert.deepEqual(noDefaultKind, { ok: false, code: E_INVALID });

  // An explicit outputKind makes a non-review ref acceptable.
  const withKind = c.updateWork(viewer, {
    version: 2,
    eventId: 'manual-ref-with-kind',
    projectId: 'p1',
    changes: [{ kind: 'output', id: 'oR5', revision: 0, taskId: 't3', title: 'Manual ref', outputKind: 'note', ref: 'e6', evidence: ['e6'] }],
  });
  assert.deepEqual(withKind, { ok: true, stored: [{ id: 'oR5', revision: 1 }] });

  // A new output without a ref fails closed.
  const missingRef = c.updateWork(viewer, {
    version: 2,
    eventId: 'missing-ref',
    projectId: 'p1',
    changes: [{ kind: 'output', id: 'oR6', revision: 0, taskId: 't3', title: 'No ref', evidence: ['e8'] }],
  });
  assert.deepEqual(missingRef, { ok: false, code: E_REFERENCE });

  // A ref to evidence the agent cannot see fails closed.
  const invisibleEvidence = makeContract(rowsWithInvisibleEvidenceSubject());
  const invisibleRef = invisibleEvidence.updateWork(viewer, {
    version: 2,
    eventId: 'invisible-ref',
    projectId: 'p1',
    changes: [{ kind: 'output', id: 'oR7', revision: 0, taskId: 't3', title: 'Invisible ref', ref: 'e9', evidence: ['e9'] }],
  });
  assert.deepEqual(invisibleRef, { ok: false, code: E_REFERENCE });

  // Updating an existing output's ref requires the new ref to be cited too.
  const created = c.updateWork(viewer, planBody('ref-update'));
  assert.equal(created.ok, true);
  const updateRef = c.updateWork(viewer, {
    version: 2,
    eventId: 'ref-update-uncited',
    projectId: 'p1',
    changes: [{ kind: 'output', id: 'o9', revision: 1, ref: 'e7', evidence: ['e8'] }],
  });
  assert.deepEqual(updateRef, { ok: false, code: E_REFERENCE });
  assert.equal(rowById(c, viewer, 'o9').ref, 'e8');
});

// ---------------------------------------------------------------------------
// 10 · Genuinely unversioned mixed envelopes never reach legacy
// ---------------------------------------------------------------------------

test('genuinely unversioned envelopes that mix in version-2 keys never reach legacy', () => {
  const legacyCalls = { list: [], update: [] };
  const legacyReply = { legacy: true };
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

  // Pure unversioned flat requests still delegate unchanged (positive control).
  const flatList = { from: 3 };
  assert.deepEqual(c.listWork(viewer, flatList), { ...legacyReply, method: 'listWork', body: flatList });
  const flatUpdate = { tasks: [{ id: 'a', title: 'Task', doneLooksLike: 'Done' }] };
  assert.deepEqual(c.updateWork(viewer, flatUpdate), { ...legacyReply, method: 'updateWork', body: flatUpdate });
  assert.equal(legacyCalls.list.length, 1);
  assert.equal(legacyCalls.update.length, 1);

  // Unversioned envelopes carrying a version-2-only key are rejected before
  // legacy handling - both directions.
  const mixedUpdateTasks = { tasks: [{ id: 'a', title: 'Task', doneLooksLike: 'Done' }], eventId: 'mixed' };
  assert.deepEqual(c.updateWork(viewer, mixedUpdateTasks), { ok: false, code: E_INVALID });
  const mixedUpdateRemove = { remove: [{ id: 'b', revision: 2 }], projectId: 'p1' };
  assert.deepEqual(c.updateWork(viewer, mixedUpdateRemove), { ok: false, code: E_INVALID });
  const mixedUpdateChanges = { confirm: [1, 2], changes: planChanges() };
  assert.deepEqual(c.updateWork(viewer, mixedUpdateChanges), { ok: false, code: E_INVALID });
  const mixedList = { from: 0, limit: 10 };
  assert.deepEqual(c.listWork(viewer, mixedList), { ok: false, code: E_INVALID });
  const mixedListProject = { from: 0, projectId: 'p1' };
  assert.deepEqual(c.listWork(viewer, mixedListProject), { ok: false, code: E_INVALID });

  // Versioned envelopes mixing legacy keys are equally rejected.
  assert.deepEqual(c.updateWork(viewer, { version: 2, confirm: [1, 2] }), { ok: false, code: E_INVALID });

  assert.equal(legacyCalls.list.length, 1);
  assert.equal(legacyCalls.update.length, 1);
});

// ---------------------------------------------------------------------------
// 11 · Map/Set scope metadata is cloned defensively and drives visibility
// ---------------------------------------------------------------------------

test('Map and Set scope metadata is cloned defensively and drives visibility', () => {
  const viewer = actor();
  const sources = new Map([['src-1', true]]);
  const allowed = new Set(['src-1']);

  const c = createContract({
    snapshot: { rows: baseRows(), unmatched: [], gaps: [], scope: { sources, allowedSources: allowed } },
    legacy: { listWork: () => ({}), updateWork: () => ({}) },
    now: () => NOW,
  });

  const listing = c.listWork(viewer, { version: 2 });
  assert.equal(listing.version, 2);
  assert.equal(listing.instructions, INSTRUCTIONS);
  assert.equal(listing.capabilities.listWork.version, 2);
  assert.equal(listing.capabilities.updateWork.version, 2);
  assert.ok(listing.rows.some((row) => row.id === 'p1'));

  // Mutating the caller's Map and Set after creation must not leak into the
  // contract's private copy.
  sources.set('src-1', false);
  allowed.delete('src-1');
  assert.ok(c.listWork(viewer, { version: 2 }).rows.some((row) => row.id === 'p1'));
  assert.equal(c.updateWork(viewer, planBody('clone-leak')).ok, true);

  // A denied source set hides every row it grants.
  const denied = new Set(['src-1']);
  const hidden = createContract({
    snapshot: { rows: baseRows(), unmatched: [], gaps: [], scope: { deniedSources: denied } },
    legacy: { listWork: () => ({}), updateWork: () => ({}) },
    now: () => NOW,
  });
  assert.equal(hidden.listWork(viewer, { version: 2 }).rows.some((row) => row.id === 'p1'), false);
});

// ---------------------------------------------------------------------------
// 12 · Grants may arrive as arrays, Sets, Maps and objects
// ---------------------------------------------------------------------------

test('project grants arrive as arrays, Sets, Maps, objects and wildcards; only truthy current grants write', () => {
  // Each variant runs against a fresh contract so revisions never interfere.
  const attempt = (overrides, eventId) => makeContract().updateWork(actor(overrides), planBody(eventId));

  assert.equal(attempt({ grants: new Set(['p1']) }, 'grant-set').ok, true);
  assert.equal(attempt({ grants: new Map([['p1', true]]) }, 'grant-map').ok, true);
  assert.equal(attempt({ grants: { p1: true } }, 'grant-object').ok, true);
  assert.equal(attempt({ grants: '*' }, 'grant-star').ok, true);
  assert.equal(attempt({ grants: ['*'] }, 'grant-array-star').ok, true);

  assert.deepEqual(attempt({ grants: new Map([['p1', false]]) }, 'grant-map-false'), { ok: false, code: E_FORBIDDEN });
  assert.deepEqual(attempt({ grants: { p1: false } }, 'grant-object-false'), { ok: false, code: E_FORBIDDEN });
  assert.deepEqual(attempt({ grants: [] }, 'grant-empty'), { ok: false, code: E_FORBIDDEN });
  assert.deepEqual(attempt({ grants: undefined }, 'grant-missing'), { ok: false, code: E_FORBIDDEN });
});

// Synthetic probes for the additional Flash findings on contract.mjs.
// In-memory fixtures only. No network, no git, no real data.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createContract } from '../server/modules/projects/contract.mjs';

const AGENT_A = 'agent-a';
const AGENT_B = 'agent-b';
const NOW = 1700000000000;

const E_FORBIDDEN = 'E_FORBIDDEN';
const E_INVALID = 'E_INVALID';
const E_REFERENCE = 'E_REFERENCE';

function broadAccess() {
  return { person: true, agentIds: [AGENT_A, AGENT_B], brief: true };
}

function agentAccess() {
  return { person: false, agentIds: [AGENT_A], brief: false };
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

function baseRows() {
  return [
    { kind: 'project', id: 'p1', revision: 1, owner: { type: 'source', id: 'src-1' }, access: broadAccess(), title: 'Probe project', lifecycle: 'running', bindingIds: ['binding-1'], nextDecision: null, changedAt: NOW },
    { kind: 'goal', id: 'g1', revision: 1, owner: { type: 'source', id: 'src-1' }, access: broadAccess(), projectId: 'p1', outcome: 'Probe goal', planKnown: true, partial: false },
    { kind: 'milestone', id: 'm1', revision: 1, owner: { type: 'agent', id: AGENT_A }, access: agentAccess(), projectId: 'p1', goalId: 'g1', order: 0, outcome: 'Probe milestone', planKnown: true },
    { kind: 'stream', id: 's2', revision: 4, owner: { type: 'agent', id: AGENT_A }, access: agentAccess(), projectId: 'p1', role: 'Builder', goalIds: ['g1'], lifecycle: 'running', lastActivityAt: NOW, latestUpdate: null, next: null, evidence: [] },
    { kind: 'task', id: 't3', revision: 2, owner: { type: 'agent', id: AGENT_A }, access: agentAccess(), projectId: 'p1', title: 'Probe task', milestoneId: 'm1', streamId: 's2', state: 'doing', accepts: 'reported', doneLooksLike: 'Works', evidence: [] },
    { kind: 'evidence', id: 'e8', revision: 1, owner: { type: 'source', id: 'src-1' }, access: broadAccess(), projectId: 'p1', namespace: 'review', sourceKey: 'src-e8', digest: 'digest-e8', observedAt: NOW, effectiveAt: NOW, subjectId: 't3', claim: 'Probe review', level: 'review' },
  ];
}

function makeContract(rows = baseRows(), legacy = { listWork: () => ({}), updateWork: () => ({}) }) {
  return createContract({ snapshot: { rows, unmatched: [], gaps: [] }, legacy, now: () => NOW });
}

function update(c, viewer, eventId, changes) {
  return c.updateWork(viewer, { version: 2, eventId, projectId: 'p1', changes });
}

function rowById(c, viewer, id) {
  return c.listWork(viewer, { version: 2 }).rows.find((row) => row.id === id);
}

test('finding 1: trusted must be exactly true', () => {
  const c = makeContract();
  const changes = [{ kind: 'stream', id: 's2', revision: 4, latestUpdate: 'Trusted probe', evidence: ['e8'] }];

  // missing trusted
  const missing = { ...actor() };
  delete missing.trusted;
  assert.deepEqual(update(c, missing, 't-1', changes), { ok: false, code: E_FORBIDDEN });

  // explicit false
  assert.deepEqual(update(c, actor({ trusted: false }), 't-2', changes), { ok: false, code: E_FORBIDDEN });

  // non-boolean truthy value is still not trusted
  assert.deepEqual(update(c, actor({ trusted: 'true' }), 't-3', changes), { ok: false, code: E_FORBIDDEN });

  // listWork requires the same
  const missingList = { ...actor() };
  delete missingList.trusted;
  assert.deepEqual(c.listWork(missingList, { version: 2 }), { ok: false, code: E_FORBIDDEN });

  // trusted: true still works
  const ok = update(c, actor(), 't-4', changes);
  assert.equal(ok.ok, true);
});

test('finding 2: dangerous own keys are rejected before legacy delegation', () => {
  const calls = { list: 0, update: 0 };
  const legacy = {
    listWork: () => { calls.list += 1; return { legacy: true }; },
    updateWork: () => { calls.update += 1; return { legacy: true }; },
  };
  const c = makeContract(baseRows(), legacy);
  const viewer = actor();

  const evilList = { from: 3 };
  Object.defineProperty(evilList, '__proto__', { value: { hacked: true }, enumerable: true });
  assert.deepEqual(c.listWork(viewer, evilList), { ok: false, code: E_INVALID });

  const evilUpdate = { tasks: [{ id: 'a' }] };
  Object.defineProperty(evilUpdate, 'constructor', { value: { hacked: true }, enumerable: true });
  assert.deepEqual(c.updateWork(viewer, evilUpdate), { ok: false, code: E_INVALID });

  const evilV2 = { version: 2, eventId: 'e', projectId: 'p1', changes: [] };
  Object.defineProperty(evilV2, 'prototype', { value: { hacked: true }, enumerable: true });
  assert.deepEqual(c.updateWork(viewer, evilV2), { ok: false, code: E_INVALID });

  assert.equal(calls.list, 0);
  assert.equal(calls.update, 0);

  // Plain flat envelopes still delegate unchanged.
  const flat = { tasks: [{ id: 'a', title: 'Task', doneLooksLike: 'Done' }], projects: [], remove: [], confirm: [1] };
  assert.deepEqual(c.updateWork(viewer, flat), { legacy: true });
  assert.equal(calls.update, 1);
  assert.deepEqual(c.listWork(viewer, { from: 1 }), { legacy: true });
  assert.equal(calls.list, 1);
});

test('finding 3: removing a nonexistent row is rejected with a fixed code, no crash', () => {
  const c = makeContract();
  const viewer = actor();
  const before = c.listWork(viewer, { version: 2 });

  const gone = update(c, viewer, 'rm-1', [{ kind: 'task', id: 'nope-99', revision: 0, remove: true, evidence: ['e8'] }]);
  assert.deepEqual(gone, { ok: false, code: E_FORBIDDEN });
  assert.equal(JSON.stringify(gone).includes('nope-99'), false);

  // revision mismatch is not required to trigger the safe rejection
  const goneRev = update(c, viewer, 'rm-2', [{ kind: 'task', id: 'nope-99', revision: 7, remove: true, evidence: ['e8'] }]);
  assert.deepEqual(goneRev, { ok: false, code: E_FORBIDDEN });

  assert.deepEqual(c.listWork(viewer, { version: 2 }), before);

  // A real removal still tombstones and the id is never reusable afterwards.
  const made = update(c, viewer, 'mk-1', [{ kind: 'output', id: 'o9', revision: 0, taskId: 't3', title: 'Probe output', ref: 'e8', evidence: ['e8'] }]);
  assert.equal(made.ok, true);
  assert.deepEqual(update(c, viewer, 'rm-3', [{ kind: 'output', id: 'o9', revision: 1, remove: true, evidence: ['e8'] }]), { ok: true, stored: [{ id: 'o9', revision: 2 }] });
  assert.deepEqual(update(c, viewer, 'rm-4', [{ kind: 'output', id: 'o9', revision: 2, remove: true, evidence: ['e8'] }]), { ok: false, code: E_FORBIDDEN });
  assert.deepEqual(update(c, viewer, 'mk-2', [{ kind: 'output', id: 'o9', revision: 0, taskId: 't3', title: 'Reuse', ref: 'e8', evidence: ['e8'] }]), { ok: false, code: E_FORBIDDEN });
});

test('finding 4: Stop/proposal requests never modify or delete agreed rows', () => {
  const c = makeContract();
  const viewer = actor();
  const before = c.listWork(viewer, { version: 2 });

  // proposal:true update of an agreed task
  const propEdit = update(c, viewer, 'p-1', [{ kind: 'task', id: 't3', revision: 2, state: 'done', proposal: true, evidence: ['e8'] }]);
  assert.deepEqual(propEdit, { ok: false, code: E_FORBIDDEN });
  assert.equal(JSON.stringify(propEdit).includes('CANARY'), false);

  // Stop-window update of an agreed stream (no proposal key needed)
  const stopEdit = update(c, actor({ stopProposed: true }), 'p-2', [{ kind: 'stream', id: 's2', revision: 4, latestUpdate: 'CANARY stop edit', evidence: ['e8'] }]);
  assert.deepEqual(stopEdit, { ok: false, code: E_FORBIDDEN });
  assert.equal(JSON.stringify(stopEdit).includes('CANARY'), false);

  // Stop-window removal of an agreed stream
  const stopRemove = update(c, actor({ stopProposed: true }), 'p-3', [{ kind: 'stream', id: 's2', revision: 4, remove: true, evidence: ['e8'] }]);
  assert.deepEqual(stopRemove, { ok: false, code: E_FORBIDDEN });

  // proposal:true removal of an agreed stream
  const propRemove = update(c, viewer, 'p-4', [{ kind: 'stream', id: 's2', revision: 4, remove: true, proposal: true, evidence: ['e8'] }]);
  assert.deepEqual(propRemove, { ok: false, code: E_FORBIDDEN });

  assert.deepEqual(c.listWork(viewer, { version: 2 }), before);

  // Plain agreed edits still work (no weakening).
  const agreed = update(c, viewer, 'p-5', [{ kind: 'task', id: 't3', revision: 2, state: 'done', evidence: ['e8'] }]);
  assert.deepEqual(agreed, { ok: true, stored: [{ id: 't3', revision: 3 }] });
});

test('finding 4: proposal state stays consistent across create and update paths', () => {
  const c = makeContract();
  const viewer = actor();

  // Creation with proposal:true stamps proposed and forces task state.
  const created = update(c, viewer, 'q-1', [
    { kind: 'task', id: 't9', revision: 0, title: 'Uncertain match', milestoneId: 'm1', state: 'doing', proposal: true, evidence: ['e8'] },
  ]);
  assert.deepEqual(created, { ok: true, stored: [{ id: 't9', revision: 1 }] });
  const t9 = rowById(c, viewer, 't9');
  // `proposed` is stamped server-side but excluded from the agent projection
  // by 2c AGENT_FIELDS. The forced 'proposed' state only happens when the
  // proposed branch ran, so it observably proves the stamp.
  assert.equal(t9.state, 'proposed');

  // Creation from a Stop-proposed window (no proposal key) stamps the same.
  const stopCreated = update(c, actor({ stopProposed: true }), 'q-2', [
    { kind: 'task', id: 't10', revision: 0, title: 'Stop proposed', milestoneId: 'm1', evidence: ['e8'] },
  ]);
  assert.deepEqual(stopCreated, { ok: true, stored: [{ id: 't10', revision: 1 }] });
  const t10 = rowById(c, viewer, 't10');
  assert.equal(t10.state, 'proposed');

  // Updating an existing proposal with proposal:true keeps it proposed and
  // forces state back to 'proposed' even when the change sends another state.
  const propUpdate = update(c, viewer, 'q-3', [
    { kind: 'task', id: 't9', revision: 1, state: 'done', title: 'Still uncertain', proposal: true, evidence: ['e8'] },
  ]);
  assert.deepEqual(propUpdate, { ok: true, stored: [{ id: 't9', revision: 2 }] });
  const t9b = rowById(c, viewer, 't9');
  assert.equal(t9b.state, 'proposed');
  assert.equal(t9b.title, 'Still uncertain');

  // Stop-window update of an existing proposal is stamped the same way.
  const stopPropUpdate = update(c, actor({ stopProposed: true }), 'q-4', [
    { kind: 'task', id: 't10', revision: 1, state: 'waiting', evidence: ['e8'] },
  ]);
  assert.deepEqual(stopPropUpdate, { ok: true, stored: [{ id: 't10', revision: 2 }] });
  const t10b = rowById(c, viewer, 't10');
  assert.equal(t10b.state, 'proposed');

  // A proposal can still remove its own proposal row, and the id is tombstoned.
  const propRemove = update(c, viewer, 'q-5', [{ kind: 'task', id: 't10', revision: 2, remove: true, proposal: true, evidence: ['e8'] }]);
  assert.deepEqual(propRemove, { ok: true, stored: [{ id: 't10', revision: 3 }] });
  assert.deepEqual(update(c, viewer, 'q-6', [{ kind: 'task', id: 't10', revision: 0, title: 'Reuse', milestoneId: 'm1', proposal: true, evidence: ['e8'] }]), { ok: false, code: E_FORBIDDEN });

  // Nothing above leaked a payload value.
  for (const response of [created, stopCreated, propUpdate, stopPropUpdate, propRemove]) {
    assert.equal(JSON.stringify(response).includes('CANARY'), false);
  }
});

test('unknown and inaccessible removal targets and ungranted projects are indistinguishable', () => {
  const c = makeContract();
  const other = actor({ agentId: AGENT_B });
  for (const id of ['t3', 'absent']) {
    assert.deepEqual(update(c, other, 'remove-' + id, [
      { kind: 'task', id, revision: 2, remove: true, evidence: ['e8'] },
    ]), { ok: false, code: E_FORBIDDEN });
  }
  for (const projectId of ['p1', 'absent']) {
    assert.deepEqual(c.updateWork(actor({ grants: [] }), { version: 2, projectId,
      eventId: 'probe', changes: [] }), { ok: false, code: E_FORBIDDEN });
  }
});

test('existing stream changes still require evidence and Stop cannot replay an agreed write', () => {
  const c = makeContract();
  const change = { kind: 'stream', id: 's2', revision: 4, latestUpdate: 'Update' };
  assert.deepEqual(update(c, actor(), 'no-proof', [change]), { ok: false, code: E_REFERENCE });
  const valid = [{ ...change, evidence: ['e8'] }];
  assert.equal(update(c, actor(), 'normal', valid).ok, true);
  assert.deepEqual(update(c, actor({ stopProposed: true }), 'normal', valid),
    { ok: false, code: 'E_EVENT_REUSE' });
  assert.equal(rowById(c, actor(), 's2').revision, 5);
});

test('finding 5: replay re-checks the live target row and preserves provable removals', () => {
  const c = makeContract();
  const viewer = actor();

  const created = update(c, viewer, 'mk-1', [{ kind: 'task', id: 't9', revision: 0, title: 'Probe task', milestoneId: 'm1', streamId: 's2', doneLooksLike: 'Done', evidence: ['e8'] }]);
  assert.deepEqual(created, { ok: true, stored: [{ id: 't9', revision: 1 }] });

  const updated = update(c, viewer, 'upd-1', [{ kind: 'task', id: 't9', revision: 1, state: 'done', evidence: ['e8'] }]);
  assert.deepEqual(updated, { ok: true, stored: [{ id: 't9', revision: 2 }] });

  // While the target is still live, owned and visible, the identical retry
  // keeps returning the original acknowledgement.
  assert.deepEqual(update(c, viewer, 'upd-1', [{ kind: 'task', id: 't9', revision: 1, state: 'done', evidence: ['e8'] }]), updated);

  const removed = update(c, viewer, 'rm-1', [{ kind: 'task', id: 't9', revision: 2, remove: true, evidence: ['e8'] }]);
  assert.deepEqual(removed, { ok: true, stored: [{ id: 't9', revision: 3 }] });

  // After the target was removed, replays of the earlier create/update
  // events must not resurrect the stale receipt and must not leak the id.
  const staleUpdate = update(c, viewer, 'upd-1', [{ kind: 'task', id: 't9', revision: 1, state: 'done', evidence: ['e8'] }]);
  assert.deepEqual(staleUpdate, { ok: false, code: E_FORBIDDEN });
  assert.equal(JSON.stringify(staleUpdate).includes('t9'), false);

  const staleCreate = update(c, viewer, 'mk-1', [{ kind: 'task', id: 't9', revision: 0, title: 'Probe task', milestoneId: 'm1', streamId: 's2', doneLooksLike: 'Done', evidence: ['e8'] }]);
  assert.deepEqual(staleCreate, { ok: false, code: E_FORBIDDEN });
  assert.equal(JSON.stringify(staleCreate).includes('t9'), false);

  // The removal itself is safely provable from the tombstone, so its own
  // idempotent replay keeps the original acknowledgement.
  assert.deepEqual(update(c, viewer, 'rm-1', [{ kind: 'task', id: 't9', revision: 2, remove: true, evidence: ['e8'] }]), removed);
});

test('finding 5: replay rejects stale links to tombstoned same-batch ids', () => {
  const c = makeContract();
  const viewer = actor();

  const createBatch = [
    { kind: 'stream', id: 's9', revision: 0, parentId: 's8', role: 'Builder', lifecycle: 'running', goalIds: ['g1'], evidence: ['e8'] },
    { kind: 'stream', id: 's8', revision: 0, role: 'Builder', lifecycle: 'running', goalIds: ['g1'], evidence: ['e8'] },
  ];
  const made = update(c, viewer, 'links-1', createBatch);
  assert.deepEqual(made, { ok: true, stored: [{ id: 's9', revision: 1 }, { id: 's8', revision: 1 }] });

  // While every batch-created row is still live, the replay stays valid.
  assert.deepEqual(update(c, viewer, 'links-1', createBatch), made);

  // Detach the link and tombstone s8 in one atomic batch, leaving no orphan.
  const detach = update(c, viewer, 'links-2', [
    { kind: 'stream', id: 's9', revision: 1, parentId: null, evidence: ['e8'] },
    { kind: 'stream', id: 's8', revision: 1, remove: true, evidence: ['e8'] },
  ]);
  assert.deepEqual(detach, { ok: true, stored: [{ id: 's9', revision: 2 }, { id: 's8', revision: 2 }] });

  // The link s9.parentId -> s8 is now stale: the replay must not reuse the
  // old batch id set and must fail closed without echoing the ids.
  const replay = update(c, viewer, 'links-1', createBatch);
  assert.deepEqual(replay, { ok: false, code: E_FORBIDDEN });
  assert.equal(JSON.stringify(replay).includes('s8'), false);
  assert.equal(JSON.stringify(replay).includes('s9'), false);
});

test('finding 6: a null Map grant never authorises writes', () => {
  const c = makeContract();
  const viewer = actor();
  const change = [{ kind: 'stream', id: 's2', revision: 4, latestUpdate: 'Grant probe', evidence: ['e8'] }];
  const before = c.listWork(viewer, { version: 2 });

  const nullMap = actor({ grants: new Map([['p1', null]]) });
  assert.deepEqual(update(c, nullMap, 'g-1', change), { ok: false, code: E_FORBIDDEN });

  const nullObject = actor({ grants: { p1: null } });
  assert.deepEqual(update(c, nullObject, 'g-2', change), { ok: false, code: E_FORBIDDEN });

  const stringy = actor({ grants: new Map([['p1', 'true']]) });
  assert.deepEqual(update(c, stringy, 'g-3', change), { ok: false, code: E_FORBIDDEN });

  assert.deepEqual(c.listWork(viewer, { version: 2 }), before);

  // An explicit true entry still authorises...
  assert.deepEqual(update(c, actor({ grants: new Map([['p1', true]]) }), 'g-4', change),
    { ok: true, stored: [{ id: 's2', revision: 5 }] });

  // ...and a null grant also blocks the replay of the earlier success.
  assert.deepEqual(update(c, nullMap, 'g-4', change), { ok: false, code: E_FORBIDDEN });
  assert.equal(rowById(c, viewer, 's2').revision, 5);
});

test('finding 7: malformed stopProposed fails closed, never downgrading to an ordinary edit', () => {
  const c = makeContract();
  const viewer = actor();
  const change = [{ kind: 'stream', id: 's2', revision: 4, latestUpdate: 'Stop probe', evidence: ['e8'] }];
  const before = c.listWork(viewer, { version: 2 });

  const malformed = ['true', 1, {}, [], null];
  malformed.forEach((bad, index) => {
    const refused = update(c, actor({ stopProposed: bad }), 'st-' + index, change);
    assert.deepEqual(refused, { ok: false, code: E_FORBIDDEN }, JSON.stringify(bad));
  });
  assert.deepEqual(c.listWork(viewer, { version: 2 }), before);

  // stopProposed: false is a real boolean and stays an ordinary agreed write.
  assert.deepEqual(update(c, actor({ stopProposed: false }), 'st-false', change),
    { ok: true, stored: [{ id: 's2', revision: 5 }] });

  // stopProposed: true stays a proposal window and never touches agreed rows.
  assert.deepEqual(update(c, actor({ stopProposed: true }), 'st-true', [{ kind: 'stream', id: 's2', revision: 5, latestUpdate: 'CANARY', evidence: ['e8'] }]),
    { ok: false, code: E_FORBIDDEN });
});

test('finding 8: inherited proposal/remove flags and non-plain change prototypes are rejected without mutation or event consumption', () => {
  const c = makeContract();
  const viewer = actor();
  const before = c.listWork(viewer, { version: 2 });

  // Object.create({ proposal: true }) with own valid creation fields is a
  // non-plain prototype: it must be rejected, never stamped as a proposal.
  const inheritedProposal = Object.create({ proposal: true });
  Object.assign(inheritedProposal, { kind: 'task', id: 't9', revision: 0, title: 'Inherited proposal', milestoneId: 'm1', doneLooksLike: 'Done', evidence: ['e8'] });
  assert.deepEqual(update(c, viewer, 'inh-prop-1', [inheritedProposal]), { ok: false, code: E_INVALID });

  // Object.create({ remove: true }) is rejected the same way and never removes.
  const inheritedRemove = Object.create({ remove: true });
  Object.assign(inheritedRemove, { kind: 'task', id: 't3', revision: 2, evidence: ['e8'] });
  assert.deepEqual(update(c, viewer, 'inh-rm-1', [inheritedRemove]), { ok: false, code: E_INVALID });

  // No mutation and no event consumption: state is unchanged and the rejected
  // event ids remain free for a later valid batch.
  assert.deepEqual(c.listWork(viewer, { version: 2 }), before);
  assert.deepEqual(update(c, viewer, 'inh-prop-1', [{ kind: 'task', id: 't9', revision: 0, title: 'Real task', milestoneId: 'm1', doneLooksLike: 'Done', evidence: ['e8'] }]),
    { ok: true, stored: [{ id: 't9', revision: 1 }] });

  // Ordinary and null-prototype records keep working for both flags.
  const nullAgreed = Object.assign(Object.create(null), { kind: 'task', id: 't10', revision: 0, title: 'Null agreed', milestoneId: 'm1', doneLooksLike: 'Done', evidence: ['e8'] });
  assert.deepEqual(update(c, viewer, 'null-agreed-1', [nullAgreed]), { ok: true, stored: [{ id: 't10', revision: 1 }] });
  assert.equal(rowById(c, viewer, 't10').state, 'todo');

  const nullProposal = Object.assign(Object.create(null), { kind: 'task', id: 't11', revision: 0, title: 'Null proposal', milestoneId: 'm1', proposal: true, evidence: ['e8'] });
  assert.deepEqual(update(c, viewer, 'null-prop-1', [nullProposal]), { ok: true, stored: [{ id: 't11', revision: 1 }] });
  assert.equal(rowById(c, viewer, 't11').state, 'proposed');
});

test('finding 8: replay rejects non-plain change prototypes before returning a stale receipt', () => {
  const c = makeContract();
  const viewer = actor();

  // A valid create stores a receipt.
  const created = update(c, viewer, 'mk-1', [{ kind: 'task', id: 't9', revision: 0, title: 'Probe task', milestoneId: 'm1', doneLooksLike: 'Done', evidence: ['e8'] }]);
  assert.deepEqual(created, { ok: true, stored: [{ id: 't9', revision: 1 }] });

  // Replaying the same event with a non-plain prototype (same own fields, so
  // the same digest) must be rejected, never returning the stored receipt.
  const inheritedReplay = Object.create({ proposal: true });
  Object.assign(inheritedReplay, { kind: 'task', id: 't9', revision: 0, title: 'Probe task', milestoneId: 'm1', doneLooksLike: 'Done', evidence: ['e8'] });
  const replayed = update(c, viewer, 'mk-1', [inheritedReplay]);
  assert.deepEqual(replayed, { ok: false, code: E_FORBIDDEN });
  assert.equal(JSON.stringify(replayed).includes('t9'), false);
});

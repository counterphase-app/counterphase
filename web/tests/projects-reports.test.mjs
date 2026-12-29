import { test } from 'node:test';
import assert from 'node:assert/strict';

import { submitReport } from '../server/modules/projects/reports.mjs';
import { createContract, INSTRUCTIONS } from '../server/modules/projects/contract.mjs';
import { sourceId } from '../server/modules/projects/records.mjs';

const NOW = 1_700_000_000_000;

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

// ---------------------------------------------------------------------------
// Trusted actor and synthetic record fixtures (valid 2a records schema).
// ---------------------------------------------------------------------------

function agentActor(agentId, { grants = [], scope = 'new_chats', explicit = true, stopProposed = false } = {}) {
  return deepFreeze({
    kind: 'agent',
    agentId,
    enabled: true,
    trusted: true,
    scope,
    grants,
    explicit,
    stopProposed,
  });
}

function projectRow(id, { title = `Project ${id}`, lifecycle = 'running', agentIds = ['agent-a'] } = {}) {
  return {
    kind: 'project',
    id,
    revision: 1,
    owner: { type: 'agent', id: 'agent-a' },
    access: { person: true, agentIds, brief: true },
    title,
    lifecycle,
    bindingIds: [],
    changedAt: NOW,
  };
}

function goalRow(id, projectId, { owner = 'agent-a', outcome = 'Goal', planKnown = true } = {}) {
  return {
    kind: 'goal',
    id,
    revision: 1,
    owner: { type: 'agent', id: owner },
    access: { person: true, agentIds: [owner], brief: true },
    projectId,
    outcome,
    planKnown,
  };
}

function milestoneRow(id, projectId, goalId, { owner = 'agent-a', outcome = 'Milestone', order = 0, planKnown = true } = {}) {
  return {
    kind: 'milestone',
    id,
    revision: 1,
    owner: { type: 'agent', id: owner },
    access: { person: true, agentIds: [owner], brief: true },
    projectId,
    goalId,
    order,
    outcome,
    planKnown,
  };
}

function streamRow(id, projectId, overrides = {}) {
  const owner = overrides.owner ?? 'agent-a';
  return {
    kind: 'stream',
    id,
    revision: overrides.revision ?? 1,
    owner: { type: 'agent', id: owner },
    access: { person: true, agentIds: overrides.agentIds ?? [owner], brief: true },
    projectId,
    role: overrides.role ?? 'Build',
    goalIds: overrides.goalIds ?? [],
    lifecycle: overrides.lifecycle ?? 'running',
    ...(overrides.parentId !== undefined ? { parentId: overrides.parentId } : {}),
    ...(overrides.lastActivityAt !== undefined ? { lastActivityAt: overrides.lastActivityAt } : {}),
    ...(overrides.latestUpdate !== undefined ? { latestUpdate: overrides.latestUpdate } : {}),
    ...(overrides.next !== undefined ? { next: overrides.next } : {}),
    ...(overrides.evidence !== undefined ? { evidence: overrides.evidence } : {}),
  };
}

function taskRow(id, projectId, overrides = {}) {
  const owner = overrides.owner ?? 'agent-a';
  return {
    kind: 'task',
    id,
    revision: overrides.revision ?? 1,
    owner: { type: 'agent', id: owner },
    access: { person: true, agentIds: overrides.agentIds ?? [owner], brief: true },
    projectId,
    title: overrides.title ?? `Task ${id}`,
    state: overrides.state ?? 'doing',
    accepts: overrides.accepts ?? 'reported',
    ...(overrides.goalId !== undefined ? { goalId: overrides.goalId } : { milestoneId: overrides.milestoneId ?? 'm1' }),
    ...(overrides.streamId !== undefined ? { streamId: overrides.streamId } : {}),
    ...(overrides.evidence !== undefined ? { evidence: overrides.evidence } : {}),
  };
}

function evidenceRow(id, projectId, subjectId, overrides = {}) {
  const agentIds = overrides.agentIds ?? ['agent-a'];
  return {
    kind: 'evidence',
    id,
    revision: 1,
    owner: { type: 'source', id: overrides.sourceId ?? 'run-source' },
    access: { person: true, agentIds, brief: true },
    projectId,
    namespace: overrides.namespace ?? 'run',
    sourceKey: overrides.sourceKey ?? `src-${id}`,
    digest: overrides.digest ?? `digest-${id}`,
    observedAt: overrides.observedAt ?? NOW,
    effectiveAt: overrides.effectiveAt ?? NOW,
    subjectId,
    claim: overrides.claim ?? `Evidence ${id}`,
    level: overrides.level ?? 'reported',
  };
}

function plan78Body(overrides = {}) {
  return {
    version: 2,
    eventId: 'run7-change3',
    projectId: 'p1',
    changes: [
      { kind: 'stream', id: 's2', revision: 4, latestUpdate: 'Review ready', next: 'Check keyboard navigation', evidence: ['e8'] },
      { kind: 'task', id: 't3', revision: 2, streamId: 's2', milestoneId: 'm1', state: 'done', evidence: ['e8'] },
      { kind: 'output', id: 'o9', revision: 0, taskId: 't3', title: 'Review notes', ref: 'e8', evidence: ['e8'] },
    ],
    ...overrides,
  };
}

function plan78Rows() {
  return [
    projectRow('p1', { agentIds: ['agent-a'], title: 'Counterphase' }),
    goalRow('g1', 'p1', { owner: 'agent-a' }),
    milestoneRow('m1', 'p1', 'g1', { owner: 'agent-a' }),
    streamRow('s2', 'p1', { revision: 4, owner: 'agent-a', latestUpdate: 'Before', next: null, evidence: ['e8'] }),
    taskRow('t3', 'p1', { revision: 2, owner: 'agent-a', milestoneId: 'm1', streamId: 's2', state: 'doing', evidence: ['e8'] }),
    evidenceRow('e8', 'p1', 's2', { agentIds: ['agent-a'], level: 'review' }),
  ];
}

function spyContract(contract) {
  const calls = [];
  return {
    calls,
    contract: {
      listWork(actor, body) {
        const result = contract.listWork(actor, body);
        calls.push({ method: 'listWork', actor, body, result });
        return result;
      },
      updateWork(actor, body) {
        const result = contract.updateWork(actor, body);
        calls.push({ method: 'updateWork', actor, body, result });
        return result;
      },
    },
  };
}

function visibleRows(contract, actor) {
  return contract.listWork(actor, { version: 2 }).rows;
}

// ---------------------------------------------------------------------------

test('dispatches the Plan example through one scoped list and one update, with identical receipt on reordered retry', () => {
  const contract = createContract({ snapshot: { rows: plan78Rows() }, now: () => NOW });
  const spy = spyContract(contract);
  const actor = agentActor('agent-a', { grants: ['p1'] });
  const body = deepFreeze(plan78Body());

  const first = submitReport(spy.contract, actor, body);

  assert.equal(spy.calls.length, 2);
  assert.equal(spy.calls[0].method, 'listWork');
  assert.deepEqual(spy.calls[0].body, { version: 2 });
  assert.equal(spy.calls[0].result.version, 2);
  assert.equal(spy.calls[0].result.instructions, INSTRUCTIONS);
  assert.ok(spy.calls[0].result.rows.some((row) => row.kind === 'project' && row.id === 'p1'));
  assert.equal(spy.calls[1].method, 'updateWork');

  const expectedStored = [
    { id: 's2', revision: 5 },
    { id: 't3', revision: 3 },
    { id: 'o9', revision: 1 },
  ];
  assert.deepEqual(first.ack, { ok: true, stored: expectedStored });
  assert.deepEqual(first.receipt, {
    key: sourceId('report', 'agent-a', 'event', 'run7-change3'),
    projectId: 'p1',
    stored: expectedStored,
  });

  // A retry with the same changes but reordered object keys is the same event.
  const reordered = {
    projectId: 'p1',
    version: 2,
    eventId: 'run7-change3',
    changes: [
      { evidence: ['e8'], kind: 'stream', latestUpdate: 'Review ready', id: 's2', revision: 4, next: 'Check keyboard navigation' },
      { id: 't3', revision: 2, kind: 'task', evidence: ['e8'], streamId: 's2', state: 'done', milestoneId: 'm1' },
      { evidence: ['e8'], revision: 0, kind: 'output', title: 'Review notes', id: 'o9', taskId: 't3', ref: 'e8' },
    ],
  };
  const retry = submitReport(spy.contract, actor, reordered);
  assert.deepEqual(retry.ack, { ok: true, stored: expectedStored });
  assert.deepEqual(retry.receipt, first.receipt, 'identical receipt after reordered retry');
  assert.equal(spy.calls.length, 4, 'one more scoped list plus replayed update');

  // Mutating a returned acknowledgement must not reach the receipt or later replays.
  first.ack.stored[0].revision = 999;
  first.ack.stored.push({ id: 'forged', revision: 99 });
  assert.deepEqual(first.receipt.stored, expectedStored);
  assert.deepEqual(retry.receipt.stored, expectedStored);

  // The same event ID with a changed body is event reuse, not an edit.
  const changed = plan78Body({ eventId: 'run7-change3' });
  changed.changes[0].latestUpdate = 'Different text';
  const reuse = submitReport(spy.contract, actor, changed);
  assert.equal(reuse.ack.ok, false);
  assert.equal(reuse.ack.code, 'E_EVENT_REUSE');
  assert.equal(reuse.receipt, null);

  // No rows leaked into the acknowledgement beyond the acknowledged pairs.
  const serialized = JSON.stringify(retry.ack);
  assert.ok(!serialized.includes('owner'));
  assert.ok(!serialized.includes('access'));
});

test('shared adviser reports to two granted projects and is denied foreign, revoked, forged and unasked changes with no partial writes', () => {
  const rows = [
    projectRow('p1', { agentIds: ['agent-b'], title: 'Atlas' }),
    goalRow('g1', 'p1', { owner: 'agent-b' }),
    milestoneRow('m1', 'p1', 'g1', { owner: 'agent-b' }),
    streamRow('s1', 'p1', { revision: 2, owner: 'agent-b', latestUpdate: 'Before', evidence: ['e1'] }),
    streamRow('s3', 'p1', { revision: 1, owner: 'agent-c', agentIds: ['agent-c'], latestUpdate: 'Other owner', evidence: ['e1'] }),
    evidenceRow('e1', 'p1', 's1', { agentIds: ['agent-b'] }),

    projectRow('p2', { agentIds: ['agent-b'], title: 'Birch' }),
    goalRow('g2', 'p2', { owner: 'agent-b' }),
    milestoneRow('m2', 'p2', 'g2', { owner: 'agent-b' }),
    streamRow('s2', 'p2', { revision: 3, owner: 'agent-b', latestUpdate: 'Before', evidence: ['e2'] }),
    evidenceRow('e2', 'p2', 's2', { agentIds: ['agent-b'] }),
    evidenceRow('eRevoked', 'p2', 's2', { agentIds: ['agent-x'] }),

    projectRow('p3', { agentIds: ['agent-c'], title: 'Cedar' }),
  ];
  const contract = createContract({ snapshot: { rows }, now: () => NOW });
  const adviser = (explicit, stopProposed = false) => agentActor('agent-b', { grants: ['p1', 'p2'], explicit, stopProposed });

  // Two granted projects work, each with its own receipt and event key.
  const p1 = submitReport(contract, adviser(true), {
    version: 2, eventId: 'b-p1-1', projectId: 'p1',
    changes: [{ kind: 'stream', id: 's1', revision: 2, latestUpdate: 'Atlas ready', evidence: ['e1'] }],
  });
  assert.deepEqual(p1.ack, { ok: true, stored: [{ id: 's1', revision: 3 }] });
  assert.equal(p1.receipt.projectId, 'p1');
  assert.equal(p1.receipt.key, sourceId('report', 'agent-b', 'event', 'b-p1-1'));

  const p2 = submitReport(contract, adviser(true), {
    version: 2, eventId: 'b-p2-1', projectId: 'p2',
    changes: [{ kind: 'stream', id: 's2', revision: 3, latestUpdate: 'Birch ready', evidence: ['e2'] }],
  });
  assert.deepEqual(p2.ack, { ok: true, stored: [{ id: 's2', revision: 4 }] });
  assert.equal(p2.receipt.projectId, 'p2');
  assert.notEqual(p2.receipt.key, p1.receipt.key);

  // Everything after the two successful reports must refuse without writing.
  const stable = visibleRows(contract, adviser(true));

  // A third, ungranted project is refused before any write.
  const third = submitReport(contract, adviser(true), {
    version: 2, eventId: 'b-p3-1', projectId: 'p3',
    changes: [{ kind: 'stream', id: 'sX', revision: 0, role: 'Build', goalIds: [], lifecycle: 'running', evidence: ['e1'] }],
  });
  assert.equal(third.ack.ok, false);
  assert.equal(third.ack.code, 'E_FORBIDDEN');
  assert.equal(third.receipt, null);
  assert.ok(!JSON.stringify(third.ack).includes('p3'), 'ungranted project id must not leak');

  // Evidence this agent cannot access is refused.
  const revoked = submitReport(contract, adviser(true), {
    version: 2, eventId: 'b-p2-2', projectId: 'p2',
    changes: [{ kind: 'stream', id: 's2', revision: 4, latestUpdate: 'Citing revoked', evidence: ['eRevoked'] }],
  });
  assert.equal(revoked.ack.ok, false);
  assert.equal(revoked.ack.code, 'E_REFERENCE');
  assert.equal(revoked.receipt, null);

  // Another owner's row is refused without disclosing its identity.
  const foreign = submitReport(contract, adviser(true), {
    version: 2, eventId: 'b-p1-2', projectId: 'p1',
    changes: [{ kind: 'stream', id: 's3', revision: 1, latestUpdate: 'Mine now', evidence: ['e1'] }],
  });
  assert.equal(foreign.ack.ok, false);
  assert.equal(foreign.ack.code, 'E_FORBIDDEN');
  assert.equal(foreign.receipt, null);
  assert.ok(!JSON.stringify(foreign.ack).includes('s3'), 'another owner row id must not leak');

  // Forged person confirmation is refused: personConfirmed is evidence-only
  // proof (see counts.mjs). accepts: 'confirmed' merely declares a task's
  // requirement in counts.mjs, it is not proof of confirmation, so only the
  // forged personConfirmed field is denied here.
  const forged = submitReport(contract, adviser(true), {
    version: 2, eventId: 'b-p1-3', projectId: 'p1',
    changes: [{ kind: 'task', id: 't1', revision: 0, title: 'Forged', state: 'done', milestoneId: 'm1', doneLooksLike: 'Done looks like', personConfirmed: true, evidence: ['e1'] }],
  });
  assert.equal(forged.ack.ok, false);
  assert.equal(forged.ack.code, 'E_INVALID');
  assert.equal(forged.receipt, null);

  // when_asked without an explicit request is refused.
  const unasked = submitReport(contract, agentActor('agent-b', { grants: ['p1', 'p2'], scope: 'when_asked', explicit: false }), {
    version: 2, eventId: 'b-p2-3', projectId: 'p2',
    changes: [{ kind: 'stream', id: 's2', revision: 4, latestUpdate: 'Not asked', evidence: ['e2'] }],
  });
  assert.equal(unasked.ack.ok, false);
  assert.equal(unasked.ack.code, 'E_FORBIDDEN');
  assert.equal(unasked.receipt, null);

  // A batch with one valid and one foreign change writes nothing.
  const mixed = submitReport(contract, adviser(true), {
    version: 2, eventId: 'b-p1-4', projectId: 'p1',
    changes: [
      { kind: 'stream', id: 's1', revision: 3, latestUpdate: 'Should not land', evidence: ['e1'] },
      { kind: 'stream', id: 's3', revision: 1, latestUpdate: 'Foreign', evidence: ['e1'] },
    ],
  });
  assert.equal(mixed.ack.ok, false);
  assert.equal(mixed.ack.code, 'E_FORBIDDEN');
  assert.equal(mixed.receipt, null);
  assert.deepEqual(visibleRows(contract, adviser(true)), stable, 'no partial change from any denied batch');
});

test('trusted Stop follow-up creates a separate proposal with proposed flag and null receipt; unsafe proposal edits and removals are refused without mutation', () => {
  const rows = [
    projectRow('p1', { agentIds: ['claude'], title: 'Claude project' }),
    streamRow('s1', 'p1', { revision: 1, owner: 'claude', latestUpdate: 'Before', evidence: ['e1'] }),
    streamRow('s2', 'p1', { revision: 1, owner: 'claude', latestUpdate: 'Before', evidence: ['e1'] }),
    evidenceRow('e1', 'p1', 's1', { agentIds: ['claude'] }),
  ];
  const contract = createContract({ snapshot: { rows }, now: () => NOW });
  const spy = spyContract(contract);
  const claude = (stopProposed) => agentActor('claude', { grants: ['p1'], stopProposed });

  // Positive separate proposal: the Stop follow-up creates a brand new
  // proposed row and never touches agreed s1.
  const stopBody = deepFreeze({
    version: 2, eventId: 'stop-1', projectId: 'p1',
    changes: [{ kind: 'stream', id: 'stop-s1', revision: 0, role: 'Build', goalIds: [], lifecycle: 'running', latestUpdate: 'Stop summary', evidence: ['e1'] }],
  });
  const stop = submitReport(spy.contract, claude(true), stopBody);
  assert.deepEqual(stop.ack, { ok: true, proposed: true, stored: [{ id: 'stop-s1', revision: 1 }] });
  assert.equal(stop.receipt, null, 'proposal produces no receipt');

  // The trusted Stop provenance reached 2f unchanged (pass-through).
  const dispatched = spy.calls.filter((call) => call.method === 'updateWork').at(-1);
  assert.equal(dispatched.actor.stopProposed, true);
  assert.deepEqual(dispatched.body, stopBody);

  // Readback: agreed s1 is untouched and the proposal is a separate row.
  const afterProposal = visibleRows(spy.contract, claude(false));
  const s1 = afterProposal.find((row) => row.id === 's1');
  const proposedRow = afterProposal.find((row) => row.id === 'stop-s1');
  assert.equal(s1.revision, 1);
  assert.equal(s1.latestUpdate, 'Before');
  assert.equal(proposedRow.revision, 1);
  assert.equal(proposedRow.latestUpdate, 'Stop summary');

  // Replay: the same event yields the identical acknowledgement, still no
  // receipt, no second proposed row and no leaked receipt key.
  const replay = submitReport(spy.contract, claude(true), stopBody);
  assert.deepEqual(replay.ack, stop.ack, 'identical acknowledgement on replay');
  assert.equal(replay.receipt, null);
  assert.ok(!JSON.stringify(replay).includes(sourceId('report', 'claude', 'event', 'stop-1')), 'receipt key never leaks');
  assert.equal(visibleRows(spy.contract, claude(false)).filter((row) => row.id === 'stop-s1').length, 1, 'replay stores nothing new');

  // Unsafe proposal-classified edits and removals are refused before any
  // contract call and mutate nothing.
  const beforeUnsafe = spy.calls.length;
  const unsafeEdit = submitReport(spy.contract, claude(true), {
    version: 2, eventId: 'stop-edit-1', projectId: 'p1',
    changes: [{ kind: 'stream', id: 's1', revision: 1, latestUpdate: 'Stop summary', evidence: ['e1'] }],
  });
  assert.equal(unsafeEdit.ack.ok, false);
  assert.equal(unsafeEdit.ack.code, 'E_FORBIDDEN');
  assert.equal(unsafeEdit.receipt, null);

  const unsafeRemove = submitReport(spy.contract, claude(true), {
    version: 2, eventId: 'stop-remove-1', projectId: 'p1',
    changes: [{ kind: 'stream', id: 's1', revision: 1, remove: true, evidence: ['e1'] }],
  });
  assert.equal(unsafeRemove.ack.ok, false);
  assert.equal(unsafeRemove.ack.code, 'E_FORBIDDEN');
  assert.equal(unsafeRemove.receipt, null);

  // An uncertain per-change classification cannot edit agreed work either.
  const uncertainEdit = submitReport(spy.contract, claude(false), {
    version: 2, eventId: 'uncertain-edit-1', projectId: 'p1',
    changes: [{ kind: 'stream', id: 's1', revision: 1, proposal: true, latestUpdate: 'Uncertain', evidence: ['e1'] }],
  });
  assert.equal(uncertainEdit.ack.ok, false);
  assert.equal(uncertainEdit.ack.code, 'E_FORBIDDEN');
  assert.equal(uncertainEdit.receipt, null);
  assert.equal(spy.calls.length, beforeUnsafe, 'refused proposal edits and removals never dispatch');

  // Stronger readback: agreed work is still untouched and s1 still accepts
  // its original revision, proving no proposal consumed it.
  const s1After = visibleRows(spy.contract, claude(false)).find((row) => row.id === 's1');
  assert.equal(s1After.revision, 1);
  assert.equal(s1After.latestUpdate, 'Before');

  // An uncertain creation stays a separate proposal with null receipt.
  const uncertainCreate = submitReport(spy.contract, claude(false), {
    version: 2, eventId: 'uncertain-create-1', projectId: 'p1',
    changes: [{ kind: 'stream', id: 'uncertain-s1', revision: 0, proposal: true, role: 'Build', goalIds: [], lifecycle: 'running', latestUpdate: 'Uncertain new', evidence: ['e1'] }],
  });
  assert.deepEqual(uncertainCreate.ack, { ok: true, proposed: true, stored: [{ id: 'uncertain-s1', revision: 1 }] });
  assert.equal(uncertainCreate.receipt, null);
  const uncertainRow = visibleRows(spy.contract, claude(false)).find((row) => row.id === 'uncertain-s1');
  assert.equal(uncertainRow.latestUpdate, 'Uncertain new');

  // A normal report from a different session still works, and s1 still
  // accepts revision 1, proving the proposals never modified agreed work.
  const normal = submitReport(spy.contract, claude(false), {
    version: 2, eventId: 'normal-1', projectId: 'p1',
    changes: [{ kind: 'stream', id: 's1', revision: 1, latestUpdate: 'Normal report', evidence: ['e1'] }],
  });
  assert.deepEqual(normal.ack, { ok: true, stored: [{ id: 's1', revision: 2 }] });
  assert.equal(normal.receipt.projectId, 'p1');
  assert.equal(normal.receipt.key, sourceId('report', 'claude', 'event', 'normal-1'));

  // A stale revision returns one conflict with only the visible owned row disclosed.
  const stale = submitReport(spy.contract, claude(false), {
    version: 2, eventId: 'stale-1', projectId: 'p1',
    changes: [{ kind: 'stream', id: 's1', revision: 1, latestUpdate: 'Too late', evidence: ['e1'] }],
  });
  assert.deepEqual(stale.ack, { ok: false, code: 'E_CONFLICT', conflicts: [{ id: 's1', revision: 2 }] });
  assert.equal(stale.receipt, null);

  // Retrying the same stale event is still a conflict, never an accidental replay.
  const staleAgain = submitReport(spy.contract, claude(false), {
    version: 2, eventId: 'stale-1', projectId: 'p1',
    changes: [{ kind: 'stream', id: 's1', revision: 1, latestUpdate: 'Too late', evidence: ['e1'] }],
  });
  assert.deepEqual(staleAgain.ack, { ok: false, code: 'E_CONFLICT', conflicts: [{ id: 's1', revision: 2 }] });
  assert.equal(staleAgain.receipt, null);
});

test('denies missing, flat, mixed, unknown-version and untrusted-field envelopes before reading data', () => {
  const actor = agentActor('agent-a', { grants: ['p1'] });
  const calls = [];
  const contract = {
    listWork: () => { calls.push('listWork'); return { version: 2, rows: [], unmatched: [], gaps: [], next: null }; },
    updateWork: () => { calls.push('updateWork'); return { ok: true, stored: [] }; },
  };

  const cases = [
    [null, 'E_INVALID'],
    [[], 'E_INVALID'],
    [{}, 'E_INVALID'],
    [{ version: 3, eventId: 'x', projectId: 'p1', changes: [] }, 'E_INVALID'],
    [{ version: 2, tasks: [], eventId: 'x', projectId: 'p1', changes: [{}] }, 'E_INVALID'],
    [{ version: 2, projects: [], eventId: 'x', projectId: 'p1', changes: [{}] }, 'E_INVALID'],
    [{ tasks: [{ id: 't1' }] }, 'E_INVALID'],
    [{ projects: [{ id: 'p1' }] }, 'E_INVALID'],
    [{ version: 2, eventId: 'x', projectId: 'p1' }, 'E_INVALID'],
    [{ version: 2, eventId: 'x', projectId: 'p1', changes: [] }, 'E_INVALID'],
    [{ version: 2, eventId: 'x', projectId: 'p1', changes: Array.from({ length: 51 }, (_, i) => ({ kind: 'stream', id: `s${i}`, revision: 0 })) }, 'E_INVALID'],
    // Untrusted envelope fields never pass through.
    [{ version: 2, eventId: 'x', projectId: 'p1', changes: [{ kind: 'stream', id: 's0', revision: 0 }], confirm: true }, 'E_INVALID'],
    [{ version: 2, eventId: 'x', projectId: 'p1', changes: [{ kind: 'stream', id: 's0', revision: 0 }], extra: 'field' }, 'E_INVALID'],
    // Ambiguous per-change classification flags are refused before reading.
    [{ version: 2, eventId: 'x', projectId: 'p1', changes: [{ kind: 'stream', id: 's0', revision: 0, proposal: 'yes' }] }, 'E_INVALID'],
    [{ version: 2, eventId: 'x', projectId: 'p1', changes: [{ kind: 'stream', id: 's0', revision: 0, remove: 'yes' }] }, 'E_INVALID'],
    // Proposal-classified edits of agreed work fail closed before reading.
    [{ version: 2, eventId: 'x', projectId: 'p1', changes: [{ kind: 'stream', id: 's1', revision: 1, proposal: true, evidence: ['e1'] }] }, 'E_FORBIDDEN'],
  ];

  for (const [body, code] of cases) {
    const res = submitReport(contract, actor, body);
    assert.equal(res.ack.ok, false, JSON.stringify(body));
    assert.equal(res.ack.code, code, JSON.stringify(body));
    assert.equal(res.receipt, null);
  }
  assert.equal(calls.length, 0, 'denied envelopes never read data');

  // An untrusted or ambiguously classified actor is refused before the
  // contract is touched: missing, non-boolean, doubled or untrusted Stop
  // provenance all fail closed.
  const protoActor = JSON.parse('{"agentId":"agent-a","explicit":true,"stopProposed":false,"__proto__":{"polluted":true}}');
  const badActors = [
    null,
    {},
    { kind: 'person', agentId: 'agent-a', enabled: true, trusted: true, scope: 'new_chats', grants: ['p1'], explicit: true, stopProposed: false },
    { kind: 'agent', agentId: 'agent-a', enabled: true, trusted: false, scope: 'new_chats', grants: ['p1'], explicit: true, stopProposed: false },
    { kind: 'agent', agentId: 'agent-a', enabled: true, trusted: true, scope: 'new_chats', grants: ['p1'], explicit: true },
    { kind: 'agent', agentId: 'agent-a', enabled: true, trusted: true, scope: 'new_chats', grants: ['p1'], explicit: true, stopProposed: 'no' },
    { kind: 'agent', agentId: 'agent-a', enabled: true, trusted: true, scope: 'new_chats', grants: ['p1'], explicit: true, stopProposed: 1 },
    { kind: 'agent', agentId: 'agent-a', enabled: true, trusted: true, scope: 'new_chats', grants: ['p1'], explicit: true, stopProposed: null },
    { kind: 'agent', agentId: 'agent-a', enabled: true, trusted: true, scope: 'new_chats', grants: ['p1'], explicit: true, stopProposed: false, proposed: true },
    { kind: 'agent', agentId: '', enabled: true, trusted: true, scope: 'new_chats', grants: ['p1'], explicit: true, stopProposed: false },
    { kind: 'agent', agentId: 'agent-a', enabled: true, trusted: true, scope: 'new_chats', grants: ['p1'], explicit: 'yes', stopProposed: false },
    protoActor,
  ];
  for (const bad of badActors) {
    const res = submitReport(contract, bad, plan78Body());
    assert.equal(res.ack.ok, false);
    assert.equal(res.ack.code, 'E_FORBIDDEN');
    assert.equal(res.receipt, null);
  }
  assert.equal(calls.length, 0, 'untrusted actors never read data');

  // A listWork that refuses scope is surfaced and never dispatched.
  const gateCalls = [];
  const gateContract = {
    listWork: () => { gateCalls.push('listWork'); return { ok: false, code: 'E_FORBIDDEN' }; },
    updateWork: () => { gateCalls.push('updateWork'); return { ok: true, stored: [] }; },
  };
  const gated = submitReport(gateContract, actor, plan78Body());
  assert.deepEqual(gated.ack, { ok: false, code: 'E_FORBIDDEN' });
  assert.equal(gated.receipt, null);
  assert.deepEqual(gateCalls, ['listWork']);
});

test('fails closed on malformed stored pairs, negative conflict revisions and untrusted envelope fields', () => {
  const actor = agentActor('agent-a', { grants: ['p1'] });

  // Malformed stored pairs never yield a receipt.
  const okList = () => ({ version: 2, rows: [], unmatched: [], gaps: [], next: null });
  const malformedStored = [
    { listWork: okList, updateWork: () => ({ ok: true, stored: [{ id: 's1', revision: -1 }] }) },
    { listWork: okList, updateWork: () => ({ ok: true, stored: [{ id: 's1' }] }) },
    { listWork: okList, updateWork: () => ({ ok: true, stored: [{ id: 's1', revision: 2 }, { id: 'bad id!', revision: 3 }] }) },
    { listWork: okList, updateWork: () => ({ ok: true, stored: 'not-an-array' }) },
  ];
  for (const contract of malformedStored) {
    const res = submitReport(contract, actor, plan78Body());
    assert.equal(res.ack.ok, false);
    assert.equal(res.ack.code, 'E_INVALID');
    assert.equal(res.receipt, null);
  }

  // Negative conflict revisions are rejected, not passed through.
  const negConflict = {
    listWork: okList,
    updateWork: () => ({ ok: false, code: 'E_CONFLICT', conflicts: [{ id: 's1', revision: -1 }] }),
  };
  const neg = submitReport(negConflict, actor, plan78Body());
  assert.deepEqual(neg.ack, { ok: false, code: 'E_CONFLICT' });
  assert.equal(neg.receipt, null);

  // A well-formed conflict pair is preserved for reread.
  const validConflict = {
    listWork: okList,
    updateWork: () => ({ ok: false, code: 'E_CONFLICT', conflicts: [{ id: 's1', revision: 2 }] }),
  };
  const okConflict = submitReport(validConflict, actor, plan78Body());
  assert.deepEqual(okConflict.ack, { ok: false, code: 'E_CONFLICT', conflicts: [{ id: 's1', revision: 2 }] });
  assert.equal(okConflict.receipt, null);
});

test('one acknowledgement cannot mix agreed creations with uncertain proposals', () => {
  const rows = [
    projectRow('p1', { agentIds: ['claude'] }),
    streamRow('s1', 'p1', { revision: 1, owner: 'claude', evidence: ['e1'] }),
    evidenceRow('e1', 'p1', 's1', { agentIds: ['claude'] }),
  ];
  const actor = agentActor('claude', { grants: ['p1'] });
  const base = { kind: 'stream', id: 'normal', revision: 0, role: 'Build', goalIds: [],
    lifecycle: 'running', latestUpdate: 'New', evidence: ['e1'] };
  const changes = [base, { ...base, id: 'uncertain', proposal: true }];
  for (const batch of [changes, [...changes].reverse()]) {
    const contract = createContract({ snapshot: { rows }, now: () => NOW });
    const before = visibleRows(contract, actor);
    const result = submitReport(contract, actor, { version: 2, eventId: 'mixed', projectId: 'p1', changes: batch });
    assert.deepEqual(result, { ack: { ok: false, code: 'E_FORBIDDEN' }, receipt: null });
    assert.deepEqual(visibleRows(contract, actor), before);
  }
});

test('inherited proposal/remove flags and non-plain change prototypes are refused before dispatch with no mutation, receipt or event consumption', () => {
  const actor = agentActor('agent-a', { grants: ['p1'] });
  const calls = [];
  const contract = {
    listWork: () => { calls.push('listWork'); return { version: 2, rows: [], unmatched: [], gaps: [], next: null }; },
    updateWork: () => { calls.push('updateWork'); return { ok: true, stored: [{ id: 's0', revision: 1 }] }; },
  };

  // Object.create({ proposal: true }) with own valid creation fields.
  const inheritedProposal = Object.create({ proposal: true });
  Object.assign(inheritedProposal, { kind: 'stream', id: 's0', revision: 0, role: 'Build', goalIds: [], lifecycle: 'running', evidence: ['e1'] });
  const prop = submitReport(contract, actor, { version: 2, eventId: 'inh-prop-1', projectId: 'p1', changes: [inheritedProposal] });
  assert.deepEqual(prop, { ack: { ok: false, code: 'E_INVALID' }, receipt: null });

  // Object.create({ remove: true }) is refused the same way.
  const inheritedRemove = Object.create({ remove: true });
  Object.assign(inheritedRemove, { kind: 'stream', id: 's1', revision: 1, evidence: ['e1'] });
  const rm = submitReport(contract, actor, { version: 2, eventId: 'inh-rm-1', projectId: 'p1', changes: [inheritedRemove] });
  assert.deepEqual(rm, { ack: { ok: false, code: 'E_INVALID' }, receipt: null });

  // The contract is never read or dispatched for an inherited-flag envelope.
  assert.equal(calls.length, 0, 'inherited-flag envelopes never read or dispatch');

  // Ordinary and null-prototype change records keep working through dispatch.
  const nullProposal = Object.assign(Object.create(null), { kind: 'stream', id: 's0', revision: 0, proposal: true, role: 'Build', goalIds: [], lifecycle: 'running', evidence: ['e1'] });
  const ok = submitReport(contract, actor, { version: 2, eventId: 'null-prop-1', projectId: 'p1', changes: [nullProposal] });
  assert.deepEqual(ok, { ack: { ok: true, proposed: true, stored: [{ id: 's0', revision: 1 }] }, receipt: null });
  assert.deepEqual(calls, ['listWork', 'updateWork'], 'null-prototype proposal dispatches exactly one list and one update');
});

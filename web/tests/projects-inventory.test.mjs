import test from 'node:test';
import assert from 'node:assert/strict';

import { inventory, visibleRows } from '../server/modules/projects/inventory.mjs';

const EMPTY = Object.freeze({ version: 2, rows: [], unmatched: [], gaps: [], next: null });

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function sourceOwner(id) {
  return { type: 'source', id };
}

test('person, agent A, agent B and brief produce distinct strictly allowlisted JSON', () => {
  const pCore = {
    kind: 'project', id: 'p-core', revision: 1,
    owner: sourceOwner('src-a'),
    access: { person: true, agentIds: ['A'], brief: true },
    title: 'Core', lifecycle: 'running', bindingIds: ['CANARY-binding'],
    nextDecision: 'Pick direction', changedAt: 1700000000000,
    evidence: [], proposed: false,
  };
  const gPerson = {
    kind: 'goal', id: 'g-person', revision: 1,
    owner: sourceOwner('src-a'),
    access: { person: true, agentIds: [], brief: false },
    projectId: 'p-core', outcome: 'A person-only outcome',
    required: true, planKnown: false, partial: false,
  };
  const gA = {
    kind: 'goal', id: 'g-a', revision: 1,
    owner: sourceOwner('src-a'),
    access: { person: false, agentIds: ['A'], brief: false },
    projectId: 'p-core', outcome: 'Agent A goal', planKnown: true, partial: true,
  };
  const gOwn = {
    kind: 'goal', id: 'g-own', revision: 2,
    owner: { type: 'agent', id: 'A' },
    access: { person: false, agentIds: ['A'], brief: false },
    projectId: 'p-core', outcome: 'Owned goal', planKnown: false,
  };
  const tA = {
    kind: 'task', id: 't-a', revision: 1,
    owner: sourceOwner('src-a'),
    access: { person: false, agentIds: ['A'], brief: false },
    projectId: 'p-core', title: 'Agent task', goalId: 'g-a',
    state: 'doing', required: true, doneLooksLike: 'Ship it',
    accepts: 'reported', evidence: [],
  };
  const pSecret = {
    kind: 'project', id: 'p-secret', revision: 1,
    owner: sourceOwner('src-a'),
    access: { person: true, agentIds: ['A'], brief: false },
    title: 'Secret', lifecycle: 'paused', bindingIds: ['CANARY-secret'],
    nextDecision: 'Hide me from Brief', changedAt: 1700000000001,
    evidence: [], proposed: true,
  };

  const snapshot = deepFreeze({ rows: [pCore, gPerson, gA, gOwn, tA, pSecret], unmatched: [], gaps: [] });
  const person = deepFreeze({ kind: 'person' });
  const agentA = deepFreeze({ kind: 'agent', agentId: 'A', enabled: true });
  const agentB = deepFreeze({ kind: 'agent', agentId: 'B', enabled: true });
  const brief = deepFreeze({ kind: 'brief' });

  assert.deepEqual(inventory(snapshot, person), {
    version: 2,
    rows: [
      { kind: 'goal', id: 'g-person', revision: 1, projectId: 'p-core', outcome: 'A person-only outcome', required: true, planKnown: false, partial: false },
      { kind: 'project', id: 'p-core', revision: 1, title: 'Core', lifecycle: 'running', nextDecision: 'Pick direction', changedAt: 1700000000000, evidence: [], proposed: false },
      { kind: 'project', id: 'p-secret', revision: 1, title: 'Secret', lifecycle: 'paused', nextDecision: 'Hide me from Brief', changedAt: 1700000000001, evidence: [], proposed: true },
    ],
    unmatched: [],
    gaps: [],
    next: null,
  });

  assert.deepEqual(inventory(snapshot, agentA), {
    version: 2,
    rows: [
      { kind: 'goal', id: 'g-a', revision: 1, ownership: 'other', projectId: 'p-core', outcome: 'Agent A goal', planKnown: true, partial: true },
      { kind: 'goal', id: 'g-own', revision: 2, ownership: 'own', projectId: 'p-core', outcome: 'Owned goal', planKnown: false },
      { kind: 'project', id: 'p-core', revision: 1, ownership: 'other', title: 'Core', lifecycle: 'running', nextDecision: 'Pick direction', changedAt: 1700000000000, evidence: [] },
      { kind: 'project', id: 'p-secret', revision: 1, ownership: 'other', title: 'Secret', lifecycle: 'paused', nextDecision: 'Hide me from Brief', changedAt: 1700000000001, evidence: [] },
      { kind: 'task', id: 't-a', revision: 1, ownership: 'other', projectId: 'p-core', title: 'Agent task', goalId: 'g-a', state: 'doing', required: true, doneLooksLike: 'Ship it', accepts: 'reported', evidence: [] },
    ],
    unmatched: [],
    gaps: [],
    next: null,
  });

  assert.deepEqual(inventory(snapshot, agentB), EMPTY);
  assert.deepEqual(inventory(snapshot, {}), EMPTY);
  assert.deepEqual(inventory(snapshot, undefined), EMPTY);
  assert.deepEqual(inventory(snapshot, { kind: 'agent', agentId: 'A', enabled: false }), EMPTY);
  assert.deepEqual(inventory(snapshot, { kind: 'agent', agentId: 'A', enabled: true, scope: false }), EMPTY);

  const briefResult = inventory(snapshot, brief);
  assert.deepEqual(briefResult, {
    version: 2,
    rows: [
      { kind: 'project', id: 'p-core', title: 'Core', lifecycle: 'running', nextDecision: 'Pick direction', changedAt: 1700000000000 },
    ],
    unmatched: [],
    gaps: [],
    next: null,
  });
  assert.deepEqual(Object.keys(briefResult.rows[0]).sort(), ['changedAt', 'id', 'kind', 'lifecycle', 'nextDecision', 'title']);

  for (const result of [inventory(snapshot, person), inventory(snapshot, agentA), inventory(snapshot, agentB), briefResult]) {
    const json = JSON.stringify(result);
    for (const forbidden of ['"access"', '"bindingIds"', '"digest"', '"sourceKey"', '"paths"', '"owner"', 'CANARY']) {
      assert.ok(!json.includes(forbidden), `${forbidden} must never appear in inventory output`);
    }
  }

  const agentRows = inventory(snapshot, agentA).rows;
  assert.equal(agentRows.find((row) => row.id === 'g-own').ownership, 'own');
  assert.equal(agentRows.find((row) => row.id === 'g-a').ownership, 'other');
});

test('parent, evidence-target and source denial close transitively with no stale references', () => {
  const proj = {
    kind: 'project', id: 'proj', revision: 1,
    owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    title: 'P', lifecycle: 'running', bindingIds: [], changedAt: 1700000000100,
  };
  const goalOk = {
    kind: 'goal', id: 'goal-ok', revision: 1,
    owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'proj', outcome: 'Visible goal', planKnown: true,
    evidence: ['ev-ok', 'ev-denied'], extraUnknown: 'CANARY-extra',
  };
  const goalDenied = {
    kind: 'goal', id: 'goal-denied', revision: 1,
    owner: sourceOwner('src-main'),
    access: { person: false, agentIds: [], brief: true },
    projectId: 'proj', outcome: 'Denied goal', planKnown: true,
  };
  const mDenied = {
    kind: 'milestone', id: 'm-denied', revision: 1,
    owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'proj', goalId: 'goal-denied', order: 0,
    outcome: 'Denied milestone', planKnown: true,
  };
  const tDenied = {
    kind: 'task', id: 't-denied', revision: 1,
    owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'proj', title: 'Denied task', goalId: 'goal-denied',
    state: 'todo', accepts: 'reported',
  };
  const streamOk = {
    kind: 'stream', id: 'stream-ok', revision: 1,
    owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'proj', role: 'Main', goalIds: ['goal-ok', 'goal-denied'], lifecycle: 'running',
  };
  const streamDenied = {
    kind: 'stream', id: 'stream-denied', revision: 1,
    owner: sourceOwner('src-main'),
    access: { person: false, agentIds: [], brief: true },
    projectId: 'proj', role: 'Denied stream', goalIds: ['goal-ok'], lifecycle: 'running',
  };
  const taskStream = {
    kind: 'task', id: 'task-stream', revision: 1,
    owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'proj', title: 'Stream task', goalId: 'goal-ok',
    streamId: 'stream-denied', state: 'todo', accepts: 'reported',
  };
  const outGood = {
    kind: 'output', id: 'out-good', revision: 1,
    owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'proj', title: 'Good output', outputKind: 'note',
    taskId: 'task-stream', ref: 'ev-ok', producerId: 'src-main', at: 1700000000000,
  };
  const outBad = {
    kind: 'output', id: 'out-bad', revision: 1,
    owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'proj', title: 'Bad output', outputKind: 'note',
    taskId: 'task-stream', ref: 'ev-denied', producerId: 'src-main', at: 1700000000001,
  };
  const evOk = {
    kind: 'evidence', id: 'ev-ok', revision: 1,
    owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'proj', namespace: 'ns-main', sourceKey: 'CANARY-source', digest: 'CANARY-digest',
    observedAt: 1700000000200, effectiveAt: 1700000000210, subjectId: 'task-stream',
    claim: 'Evidence ok', level: 'reported', resultId: 'ev-denied',
    personConfirmed: true, resultPassed: true, reasonCode: 'OK_CODE',
    paths: ['/CANARY/path'],
  };
  const evDenied = {
    kind: 'evidence', id: 'ev-denied', revision: 1,
    owner: sourceOwner('src-main'),
    access: { person: false, agentIds: [], brief: true },
    projectId: 'proj', namespace: 'ns-main', sourceKey: 'CANARY-deny-source', digest: 'CANARY-deny-digest',
    observedAt: 1700000000300, effectiveAt: 1700000000310, subjectId: 'task-stream',
    claim: 'Denied evidence', level: 'reported', resultPassed: false,
  };
  const taskEv = {
    kind: 'task', id: 'task-ev', revision: 1,
    owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'proj', title: 'Evidence task', goalId: 'goal-ok',
    state: 'done', accepts: 'confirmed', evidence: ['ev-ok', 'ev-denied'],
  };

  const snapshot = deepFreeze({
    rows: [proj, goalOk, goalDenied, mDenied, tDenied, streamOk, streamDenied, taskStream, outGood, outBad, evOk, evDenied, taskEv],
    unmatched: [],
    gaps: [],
  });
  const person = deepFreeze({ kind: 'person' });
  const before = JSON.parse(JSON.stringify(snapshot));

  const result = inventory(snapshot, person);
  assert.deepEqual(result.rows, [
    { kind: 'evidence', id: 'ev-ok', revision: 1, projectId: 'proj', subjectId: 'task-stream', claim: 'Evidence ok', level: 'reported', observedAt: 1700000000200, effectiveAt: 1700000000210, personConfirmed: true, resultPassed: true, reasonCode: 'OK_CODE' },
    { kind: 'goal', id: 'goal-ok', revision: 1, projectId: 'proj', outcome: 'Visible goal', planKnown: true, evidence: ['ev-ok'] },
    { kind: 'output', id: 'out-good', revision: 1, projectId: 'proj', title: 'Good output', outputKind: 'note', taskId: 'task-stream', ref: 'ev-ok', producerId: 'src-main', at: 1700000000000 },
    { kind: 'project', id: 'proj', revision: 1, title: 'P', lifecycle: 'running', changedAt: 1700000000100 },
    { kind: 'stream', id: 'stream-ok', revision: 1, projectId: 'proj', role: 'Main', goalIds: ['goal-ok'], lifecycle: 'running' },
    { kind: 'task', id: 'task-ev', revision: 1, projectId: 'proj', title: 'Evidence task', goalId: 'goal-ok', state: 'done', accepts: 'confirmed', evidence: ['ev-ok'] },
    { kind: 'task', id: 'task-stream', revision: 1, projectId: 'proj', title: 'Stream task', goalId: 'goal-ok', state: 'todo', accepts: 'reported' },
  ]);

  const ids = result.rows.map((row) => row.id);
  for (const hidden of ['goal-denied', 'm-denied', 't-denied', 'stream-denied', 'out-bad', 'ev-denied']) {
    assert.ok(!ids.includes(hidden), `${hidden} must be hidden`);
  }

  const streamOkRow = result.rows.find((row) => row.id === 'stream-ok');
  assert.deepEqual(streamOkRow.goalIds, ['goal-ok']);
  const taskStreamRow = result.rows.find((row) => row.id === 'task-stream');
  assert.equal(Object.prototype.hasOwnProperty.call(taskStreamRow, 'streamId'), false);
  const evOkRow = result.rows.find((row) => row.id === 'ev-ok');
  assert.equal(Object.prototype.hasOwnProperty.call(evOkRow, 'resultId'), false);
  assert.deepEqual(result.rows.find((row) => row.id === 'goal-ok').evidence, ['ev-ok']);
  assert.deepEqual(result.rows.find((row) => row.id === 'task-ev').evidence, ['ev-ok']);

  const json = JSON.stringify(result);
  assert.ok(!json.includes('CANARY'));
  assert.ok(!json.includes('"access"'));
  assert.ok(!json.includes('"bindingIds"'));
  assert.ok(!json.includes('"digest"'));
  assert.ok(!json.includes('"sourceKey"'));
  assert.ok(!json.includes('"paths"'));
  assert.ok(!json.includes('extraUnknown'));

  assert.deepEqual(visibleRows(snapshot, person), result.rows);
  assert.deepEqual(snapshot, before);

  // ---- deny a source after page 1, then requery the same viewer ----
  const pSrc = {
    kind: 'project', id: 'p-src', revision: 1, owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    title: 'Source project', lifecycle: 'running', bindingIds: [], changedAt: 1700000000400,
  };
  const gOther = {
    kind: 'goal', id: 'g-other', revision: 1, owner: sourceOwner('src-other'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'p-src', outcome: 'Other source goal', planKnown: true,
  };
  const gSrc = {
    kind: 'goal', id: 'g-src', revision: 1, owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'p-src', outcome: 'Main source goal', planKnown: true,
  };
  const evMain = {
    kind: 'evidence', id: 'ev-main', revision: 1, owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'p-src', namespace: 'ns', sourceKey: 'CANARY-main', digest: 'CANARY-main-digest',
    observedAt: 1700000000500, effectiveAt: 1700000000510, subjectId: 'g-src',
    claim: 'Main evidence', level: 'reported',
  };
  const evOther = {
    kind: 'evidence', id: 'ev-other', revision: 1, owner: sourceOwner('src-other'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'p-src', namespace: 'ns', sourceKey: 'CANARY-other', digest: 'CANARY-other-digest',
    observedAt: 1700000000600, effectiveAt: 1700000000610, subjectId: 'g-other',
    claim: 'Other evidence', level: 'reported',
  };

  const denied = new Set();
  const rowsB = deepFreeze([pSrc, gOther, gSrc, evMain, evOther]);
  const unmatchedB = deepFreeze(['match-main', 'match-other']);
  const gapsB = deepFreeze([
    { code: 'status-missing', projectId: 'p-src', source: 'src-main' },
    { code: 'key-missing', sourceKey: 'k-other', source: 'src-other' },
  ]);
  const snapshotB = {
    rows: rowsB,
    unmatched: unmatchedB,
    gaps: gapsB,
    scope: {
      deniedSources: denied,
      unmatchedSources: { 'match-main': 'src-main', 'match-other': 'src-other' },
    },
  };
  const rowsBCopy = JSON.parse(JSON.stringify(rowsB));
  const unmatchedBCopy = JSON.parse(JSON.stringify(unmatchedB));
  const gapsBCopy = JSON.parse(JSON.stringify(gapsB));

  const page1 = inventory(snapshotB, person, { from: 0, limit: 2 });
  assert.deepEqual(page1.rows.map((row) => row.id), ['ev-main', 'ev-other']);
  assert.equal(page1.next, 2);
  assert.deepEqual(page1.unmatched, ['match-main', 'match-other']);
  assert.deepEqual(page1.gaps, [
    { code: 'status-missing', projectId: 'p-src' },
    { code: 'key-missing', sourceKey: 'k-other' },
  ]);
  assert.ok(!JSON.stringify(page1).includes('CANARY'));

  denied.add('src-other');

  const pageAfter = inventory(snapshotB, person, { from: 0, limit: 100 });
  assert.deepEqual(pageAfter.rows.map((row) => row.id), ['ev-main', 'g-src', 'p-src']);
  assert.equal(pageAfter.next, null);
  assert.deepEqual(pageAfter.unmatched, ['match-main']);
  assert.deepEqual(pageAfter.gaps, [{ code: 'status-missing', projectId: 'p-src' }]);
  assert.ok(!JSON.stringify(pageAfter).includes('CANARY'));

  assert.deepEqual(rowsB, rowsBCopy);
  assert.deepEqual(unmatchedB, unmatchedBCopy);
  assert.deepEqual(gapsB, gapsBCopy);

  assert.deepEqual(inventory(snapshotB, {}), EMPTY);
  assert.deepEqual(inventory(snapshotB, { kind: 'agent', agentId: 'A', enabled: false }), EMPTY);
  const briefB = inventory(snapshotB, { kind: 'brief' });
  assert.deepEqual(briefB.unmatched, []);
  assert.deepEqual(briefB.rows.map((row) => row.id), ['g-src', 'p-src']);
});

test('hidden rows never affect paging or next', () => {
  const hidden = [];
  for (let i = 0; i < 100; i += 1) {
    hidden.push({
      kind: 'project', id: `a-${String(i).padStart(3, '0')}`, revision: 1,
      owner: sourceOwner('src-hidden'),
      access: { person: false, agentIds: [], brief: true },
      title: 'Hidden', lifecycle: 'running', bindingIds: [], changedAt: 1700000000000,
    });
  }
  const z1 = {
    kind: 'project', id: 'z-1', revision: 1, owner: sourceOwner('src-shown'),
    access: { person: true, agentIds: [], brief: true },
    title: 'Allowed one', lifecycle: 'running', bindingIds: [], changedAt: 1700000000001,
  };
  const z2 = {
    kind: 'project', id: 'z-2', revision: 1, owner: sourceOwner('src-shown'),
    access: { person: true, agentIds: [], brief: true },
    title: 'Allowed two', lifecycle: 'running', bindingIds: [], changedAt: 1700000000002,
  };

  const withHidden = deepFreeze({ rows: [...hidden, z1, z2], unmatched: [], gaps: [] });
  const baseline = deepFreeze({ rows: [z1, z2], unmatched: [], gaps: [] });
  const person = deepFreeze({ kind: 'person' });

  const hiddenPage1 = inventory(withHidden, person, { from: 0, limit: 1 });
  const baselinePage1 = inventory(baseline, person, { from: 0, limit: 1 });
  assert.equal(JSON.stringify(hiddenPage1), JSON.stringify(baselinePage1));
  assert.equal(hiddenPage1.next, 1);
  assert.deepEqual(hiddenPage1.rows.map((row) => row.id), ['z-1']);

  const hiddenPage2 = inventory(withHidden, person, { from: 1, limit: 1 });
  const baselinePage2 = inventory(baseline, person, { from: 1, limit: 1 });
  assert.equal(JSON.stringify(hiddenPage2), JSON.stringify(baselinePage2));
  assert.equal(hiddenPage2.next, null);
  assert.deepEqual(hiddenPage2.rows.map((row) => row.id), ['z-2']);
});

test('visibleRows returns the full unpaged working set with evidence facts and never mutates inputs', () => {
  const snapshot = deepFreeze({
    rows: [
      {
        kind: 'project', id: 'p', revision: 1, owner: sourceOwner('src-d'),
        access: { person: true, agentIds: [], brief: true },
        title: 'P', lifecycle: 'running', bindingIds: [], changedAt: 1700000000000,
      },
      {
        kind: 'goal', id: 'g-no-done', revision: 1, owner: sourceOwner('src-d'),
        access: { person: true, agentIds: [], brief: true },
        projectId: 'p', outcome: 'No done looks like', planKnown: false,
      },
      {
        kind: 'goal', id: 'g-with-done', revision: 1, owner: sourceOwner('src-d'),
        access: { person: true, agentIds: [], brief: true },
        projectId: 'p', outcome: 'With done', doneLooksLike: 'All checks pass', planKnown: true,
      },
      {
        kind: 'evidence', id: 'ev-facts', revision: 1, owner: sourceOwner('src-d'),
        access: { person: true, agentIds: [], brief: true },
        projectId: 'p', namespace: 'ns-d', sourceKey: 'sk-d', digest: 'digest-d',
        observedAt: 1700000000100, effectiveAt: 1700000000110, subjectId: 'g-no-done',
        claim: 'Fact claim', level: 'tested', personConfirmed: true,
        resultPassed: false, reasonCode: 'NEEDS_TEST',
      },
    ],
    unmatched: [],
    gaps: [],
  });
  const person = deepFreeze({ kind: 'person' });
  const before = JSON.parse(JSON.stringify(snapshot));

  const working = visibleRows(snapshot, person);
  assert.equal(working.length, 4);
  assert.deepEqual(working.map((row) => row.id), ['ev-facts', 'g-no-done', 'g-with-done', 'p']);

  const facts = working.find((row) => row.id === 'ev-facts');
  assert.deepEqual(facts, {
    kind: 'evidence', id: 'ev-facts', revision: 1, projectId: 'p', subjectId: 'g-no-done',
    claim: 'Fact claim', level: 'tested', observedAt: 1700000000100, effectiveAt: 1700000000110,
    personConfirmed: true, resultPassed: false, reasonCode: 'NEEDS_TEST',
  });

  const noDone = working.find((row) => row.id === 'g-no-done');
  assert.equal(Object.prototype.hasOwnProperty.call(noDone, 'doneLooksLike'), false);
  assert.equal(working.find((row) => row.id === 'g-with-done').doneLooksLike, 'All checks pass');

  assert.deepEqual(inventory(snapshot, person).rows, working);
  assert.deepEqual(visibleRows(snapshot, {}), []);
  assert.deepEqual(visibleRows(snapshot, { kind: 'agent', agentId: 'A', enabled: false }), []);

  assert.notEqual(working, snapshot.rows);
  working[0].claim = 'MUTATED';
  assert.deepEqual(snapshot, before);
});

test('explicit source-grant maps and scoped diagnostics filter by source and fixed code', () => {
  const pMain = {
    kind: 'project', id: 'p-main', revision: 1, owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    title: 'Main project', lifecycle: 'running', bindingIds: [], changedAt: 1,
  };
  const gMain = {
    kind: 'goal', id: 'g-main', revision: 1, owner: sourceOwner('src-main'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'p-main', outcome: 'Main goal', planKnown: true,
  };
  const pOther = {
    kind: 'project', id: 'p-other', revision: 1, owner: sourceOwner('src-other'),
    access: { person: true, agentIds: [], brief: true },
    title: 'Other project', lifecycle: 'running', bindingIds: [], changedAt: 2,
  };
  const gOther = {
    kind: 'goal', id: 'g-other', revision: 1, owner: sourceOwner('src-other'),
    access: { person: true, agentIds: [], brief: true },
    projectId: 'p-other', outcome: 'Other goal', planKnown: true,
  };
  const person = deepFreeze({ kind: 'person' });

  const noScope = deepFreeze({ rows: [pMain, gMain, pOther, gOther], unmatched: [], gaps: [] });
  assert.deepEqual(inventory(noScope, person).rows.map((row) => row.id), ['g-main', 'g-other', 'p-main', 'p-other']);

  const allowed = deepFreeze({ rows: [pMain, gMain, pOther, gOther], unmatched: [], gaps: [], scope: { allowedSources: ['src-main'] } });
  assert.deepEqual(inventory(allowed, person).rows.map((row) => row.id), ['g-main', 'p-main']);

  const granted = deepFreeze({
    rows: [pMain, gMain, pOther, gOther],
    unmatched: ['u-main', 'u-other', 'u-bad'],
    gaps: [
      { code: 'status-missing', projectId: 'p-main', source: 'src-main' },
      { code: 'malformed', sourceKey: 'sk-other', source: 'src-other' },
      { code: 'NOT_A_CODE', projectId: 'p-main', source: 'src-main' },
    ],
    scope: {
      sources: { 'src-main': true },
      unmatchedSources: { 'u-main': 'src-main', 'u-other': 'src-other', 'u-bad': 'src-missing' },
      unmatchedGrants: { 'u-main': true, 'u-other': true, 'u-bad': true },
      gapGrants: { 'status-missing': true, malformed: false, NOT_A_CODE: true },
    },
  });
  const result = inventory(granted, person);
  assert.deepEqual(result.rows.map((row) => row.id), ['g-main', 'p-main']);
  assert.deepEqual(result.unmatched, ['u-main']);
  assert.deepEqual(result.gaps, [{ code: 'status-missing', projectId: 'p-main' }]);

  const clamped = inventory(noScope, person, { from: -1, limit: 0 });
  assert.deepEqual(clamped.rows.map((row) => row.id), ['g-main']);
  assert.equal(clamped.next, 1);
  assert.equal(inventory(noScope, person, { from: 0, limit: 200 }).rows.length, 4);
});

test('visibleRows for brief retains brief-permitted evidence facts while inventory stays labels-only', () => {
  const snap = deepFreeze({
    rows: [
      {
        kind: 'project', id: 'p1', revision: 1, owner: sourceOwner('s1'),
        access: { person: true, agentIds: [], brief: true },
        title: 'P1', lifecycle: 'running', bindingIds: [], changedAt: 1,
      },
      {
        kind: 'goal', id: 'g1', revision: 1, owner: sourceOwner('s1'),
        access: { person: true, agentIds: [], brief: true },
        projectId: 'p1', outcome: 'G1', planKnown: true,
      },
      {
        kind: 'task', id: 't1', revision: 1, owner: sourceOwner('s1'),
        access: { person: true, agentIds: [], brief: true },
        projectId: 'p1', title: 'T1', goalId: 'g1', state: 'done', required: true, accepts: 'reported',
      },
      {
        kind: 'evidence', id: 'e-ok', revision: 1, owner: sourceOwner('s1'),
        access: { person: true, agentIds: [], brief: true },
        projectId: 'p1', namespace: 'ns', sourceKey: 'k1', digest: 'd1',
        observedAt: 1, effectiveAt: 1, subjectId: 't1', claim: 'Done', level: 'reported',
      },
      {
        kind: 'evidence', id: 'e-no-brief', revision: 1, owner: sourceOwner('s1'),
        access: { person: true, agentIds: [], brief: false },
        projectId: 'p1', namespace: 'ns', sourceKey: 'k2', digest: 'd2',
        observedAt: 2, effectiveAt: 2, subjectId: 't1', claim: 'Secret', level: 'confirmed', personConfirmed: true,
      },
    ],
    unmatched: [],
    gaps: [],
  });
  const brief = deepFreeze({ kind: 'brief' });
  const working = visibleRows(snap, brief);
  assert.deepEqual(working.map((r) => r.id), ['e-ok', 'g1', 'p1', 't1']);
  const inv = inventory(snap, brief);
  assert.deepEqual(inv.rows.map((r) => r.id), ['g1', 'p1']);
});

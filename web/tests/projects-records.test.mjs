import test from 'node:test';
import assert from 'node:assert/strict';

import { sourceId, validateRecords } from '../server/modules/projects/records.mjs';

const E_INVALID = 'E_INVALID';
const E_DUPLICATE = 'E_DUPLICATE';
const E_REFERENCE = 'E_REFERENCE';
const E_CYCLE = 'E_CYCLE';
const E_SOURCE_ID = 'E_SOURCE_ID';

function makeOwner() {
  return { type: 'source', id: 'owner-1' };
}

function makeAccess() {
  return { person: true, agentIds: ['agent-1'], brief: true };
}

/**
 * A valid seven-kind graph in reverse order: evidence, output, task,
 * milestone, goal, stream, then project last.  References point in both
 * directions on purpose so forward references are exercised.
 */
function baseRows() {
  return [
    {
      kind: 'evidence',
      id: 'ev-1',
      revision: 1,
      owner: makeOwner(),
      access: makeAccess(),
      projectId: 'prj-1',
      namespace: 't3',
      sourceKey: 'src-1',
      digest: 'abc123',
      observedAt: 1700000000000,
      effectiveAt: 1700000000000,
      subjectId: 'task-1',
      claim: 'claim text',
      level: 'confirmed',
      personConfirmed: true,
      resultPassed: true,
      reasonCode: 'EVIDENCE_OK',
    },
    {
      kind: 'output',
      id: 'out-1',
      revision: 1,
      owner: makeOwner(),
      access: makeAccess(),
      projectId: 'prj-1',
      title: 'Output title',
      outputKind: 'file',
      taskId: 'task-1',
      ref: 'ev-1',
      producerId: 'producer-1',
      at: 1700000000000,
      proposed: true,
      evidence: ['ev-1'],
    },
    {
      kind: 'task',
      id: 'task-1',
      revision: 1,
      owner: makeOwner(),
      access: makeAccess(),
      projectId: 'prj-1',
      title: 'Task title',
      milestoneId: 'ms-1',
      streamId: 'strm-1',
      state: 'doing',
      due: '2024-01-02',
      blocker: null,
      required: true,
      doneLooksLike: 'Done',
      accepts: 'confirmed',
      proposed: false,
      evidence: ['ev-1'],
    },
    {
      kind: 'milestone',
      id: 'ms-1',
      revision: 1,
      owner: makeOwner(),
      access: makeAccess(),
      projectId: 'prj-1',
      goalId: 'goal-1',
      order: 0,
      outcome: 'Milestone outcome',
      doneLooksLike: 'Done',
      required: true,
      targetDay: '2024-01-01',
      planKnown: true,
      proposed: true,
      evidence: ['ev-1'],
    },
    {
      kind: 'goal',
      id: 'goal-1',
      revision: 1,
      owner: makeOwner(),
      access: makeAccess(),
      projectId: 'prj-1',
      outcome: 'Goal outcome',
      doneLooksLike: 'Done',
      required: true,
      targetDay: '2024-01-01',
      planKnown: true,
      partial: false,
      proposed: true,
      evidence: ['ev-1'],
    },
    {
      kind: 'stream',
      id: 'strm-1',
      revision: 1,
      owner: makeOwner(),
      access: makeAccess(),
      projectId: 'prj-1',
      role: 'worker',
      goalIds: ['goal-1'],
      lifecycle: 'running',
      lastActivityAt: 1700000000000,
      inactiveReason: null,
      latestUpdate: null,
      next: null,
      proposed: true,
      evidence: ['ev-1'],
    },
    {
      kind: 'project',
      id: 'prj-1',
      revision: 1,
      owner: makeOwner(),
      access: makeAccess(),
      title: 'Demo project',
      lifecycle: 'running',
      bindingIds: ['binding-1'],
      nextDecision: null,
      changedAt: 1700000000000,
      proposed: true,
      evidence: ['ev-1'],
    },
  ];
}

function makeStream(id, projectId, parentId, goalIds = []) {
  const row = {
    kind: 'stream',
    id,
    revision: 1,
    owner: makeOwner(),
    access: makeAccess(),
    projectId,
    role: 'worker',
    goalIds,
    lifecycle: 'running',
  };
  if (parentId !== null) row.parentId = parentId;
  return row;
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function assertInvalid(rows, code) {
  const result = validateRecords(rows);
  assert.deepEqual(result, { ok: false, code });
  return result;
}

test('sourceId stays fixed for the same tuple and differs per namespace, owner, kind or key', () => {
  const fixed = sourceId('ns', 'owner-1', 'task', 'key-1');
  assert.equal(typeof fixed, 'string');
  assert.equal(fixed.length, 64);
  assert.equal(fixed, sourceId('ns', 'owner-1', 'task', 'key-1'));
  assert.notEqual(fixed, sourceId('ns', 'owner-1', 'task', 'key-2'));
  assert.notEqual(fixed, sourceId('ns', 'owner-2', 'task', 'key-1'));
  assert.notEqual(fixed, sourceId('ns', 'owner-1', 'goal', 'key-1'));
  assert.notEqual(fixed, sourceId('other-ns', 'owner-1', 'task', 'key-1'));
});

test('sourceId tuple delimiters cannot collide', () => {
  assert.notEqual(sourceId('a:b', 'c', 'd', 'e'), sourceId('a', 'b:c', 'd', 'e'));
  assert.notEqual(sourceId('a/b', 'c', 'd', 'e'), sourceId('a', 'b/c', 'd', 'e'));
  assert.notEqual(sourceId('a|b', 'c', 'd', 'e'), sourceId('a', 'b|c', 'd', 'e'));
  assert.notEqual(sourceId('a,b', 'c', 'd', 'e'), sourceId('a', 'b,c', 'd', 'e'));
  assert.notEqual(sourceId('a\0b', 'c', 'd', 'e'), sourceId('a', 'b\0c', 'd', 'e'));
  assert.notEqual(sourceId('a","b', 'c', 'd', 'e'), sourceId('a', 'b","c', 'd', 'e'));
});

test('sourceId rejects invalid inputs with a fixed code and no echoed values', () => {
  for (const bad of ['', 0, 1, null, undefined, {}, [], true]) {
    assert.throws(
      () => sourceId(bad, 'owner-1', 'task', 'key-1'),
      (err) => err instanceof Error && err.code === E_SOURCE_ID,
    );
  }
  assert.throws(() => sourceId('ns', '', 'task', 'key-1'), (err) => err.code === E_SOURCE_ID);
  assert.throws(() => sourceId('ns', 'owner-1', '', 'key-1'), (err) => err.code === E_SOURCE_ID);
  assert.throws(() => sourceId('ns', 'owner-1', 'task', ''), (err) => err.code === E_SOURCE_ID);

  try {
    sourceId('', 'secret-owner', 'task', 'secret-key');
    assert.fail('sourceId should have thrown for an empty namespace');
  } catch (err) {
    assert.equal(err.code, E_SOURCE_ID);
    assert.equal(err.message.includes('secret-owner'), false);
    assert.equal(err.message.includes('secret-key'), false);
  }
});

test('validateRecords accepts a reversed seven-kind graph and returns defensive copies', () => {
  const rows = deepFreeze(baseRows());
  const result = validateRecords(rows);

  assert.equal(result.ok, true);
  assert.ok(Array.isArray(result.rows));
  assert.equal(result.rows.length, rows.length);

  for (let i = 0; i < rows.length; i += 1) {
    const src = rows[i];
    const dst = result.rows[i];

    assert.deepEqual(dst, src);
    assert.notEqual(dst, src);
    assert.notEqual(dst.owner, src.owner);
    assert.notEqual(dst.access, src.access);
    assert.notEqual(dst.access.agentIds, src.access.agentIds);

    for (const key of Object.keys(src)) {
      const value = src[key];
      if (Array.isArray(value)) assert.notEqual(dst[key], value);
      else if (value && typeof value === 'object') assert.notEqual(dst[key], value);
    }
  }

  // Mutating returned rows must not leak into the inputs or later results.
  const first = result.rows[0];
  first.id = 'mutated';
  first.owner.type = 'agent';
  first.access.agentIds.push('evil');
  first.access.person = false;

  const project = result.rows.find((row) => row.kind === 'project');
  project.bindingIds.push('evil');

  assert.equal(rows[0].id, 'ev-1');
  assert.equal(rows[0].owner.type, 'source');
  assert.equal(rows[0].access.agentIds.length, 1);
  assert.equal(rows.find((row) => row.kind === 'project').bindingIds.length, 1);

  const again = validateRecords(rows);
  assert.equal(again.ok, true);
  assert.equal(again.rows[0].id, 'ev-1');
  assert.equal(again.rows[0].owner.type, 'source');
  assert.equal(again.rows[0].access.agentIds.length, 1);
});

test('duplicate ids fail with a fixed code', () => {
  const rows = baseRows();
  rows[1].id = 'ev-1';
  assertInvalid(rows, E_DUPLICATE);
});

test('orphans fail: missing projectId is invalid and unknown parent is a reference error', () => {
  const missingProjectId = baseRows();
  delete missingProjectId[0].projectId;
  assertInvalid(missingProjectId, E_INVALID);

  const unknownParent = baseRows();
  unknownParent[5].parentId = 'missing-stream';
  assertInvalid(unknownParent, E_REFERENCE);
});

test('foreign milestone linking into another project fails', () => {
  const rows = baseRows();
  rows.push({
    kind: 'project',
    id: 'prj-2',
    revision: 1,
    owner: makeOwner(),
    access: makeAccess(),
    title: 'Other project',
    lifecycle: 'running',
    bindingIds: ['binding-2'],
    changedAt: 1700000000000,
  });
  rows.push({
    kind: 'milestone',
    id: 'ms-2',
    revision: 1,
    owner: makeOwner(),
    access: makeAccess(),
    projectId: 'prj-2',
    goalId: 'goal-1',
    order: 0,
    outcome: 'Foreign milestone',
    planKnown: true,
  });
  assertInvalid(rows, E_REFERENCE);
});

test('output pointing to a stream fails', () => {
  const rows = baseRows();
  rows[1].taskId = 'strm-1';
  assertInvalid(rows, E_REFERENCE);
});

test('task with both or neither goalId/milestoneId fails', () => {
  const both = baseRows();
  both[2].goalId = 'goal-1';
  assertInvalid(both, E_INVALID);

  const neither = baseRows();
  delete neither[2].milestoneId;
  assertInvalid(neither, E_INVALID);
});

test('stream self-cycle and three-stream cycle fail', () => {
  const self = baseRows();
  self[5].parentId = 'strm-1';
  assertInvalid(self, E_CYCLE);

  const three = baseRows();
  three[5].parentId = 'strm-2';
  three.push(makeStream('strm-2', 'prj-1', 'strm-3'));
  three.push(makeStream('strm-3', 'prj-1', 'strm-1'));
  assertInvalid(three, E_CYCLE);
});

test('unsafe revisions fail without returning partial rows', () => {
  for (const revision of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    const rows = baseRows();
    rows[0].revision = revision;
    assertInvalid(rows, E_INVALID);
  }
});

test('bogus owner shapes fail', () => {
  const typeEnum = baseRows();
  typeEnum[0].owner.type = 'person';
  assertInvalid(typeEnum, E_INVALID);

  const typeNumber = baseRows();
  typeNumber[0].owner.type = 1;
  assertInvalid(typeNumber, E_INVALID);

  const missingId = baseRows();
  delete missingId[0].owner.id;
  assertInvalid(missingId, E_INVALID);

  const extraKey = baseRows();
  extraKey[0].owner.extra = true;
  assertInvalid(extraKey, E_INVALID);

  const badId = baseRows();
  badId[0].owner.id = 'bad id!';
  assertInvalid(badId, E_INVALID);
});

test('access fields require exact types and reject extra or missing fields', () => {
  const extra = baseRows();
  extra[0].access.extra = true;
  assertInvalid(extra, E_INVALID);

  for (const key of ['person', 'agentIds', 'brief']) {
    const missing = baseRows();
    delete missing[0].access[key];
    assertInvalid(missing, E_INVALID);
  }

  const wrongPerson = baseRows();
  wrongPerson[0].access.person = 'yes';
  assertInvalid(wrongPerson, E_INVALID);

  const wrongBrief = baseRows();
  wrongBrief[0].access.brief = 1;
  assertInvalid(wrongBrief, E_INVALID);

  const badAgent = baseRows();
  badAgent[0].access.agentIds = ['not a valid id'];
  assertInvalid(badAgent, E_INVALID);
});

test('inherited prototype fields are denied, not inherited', () => {
  const inheritedAccess = baseRows();
  inheritedAccess[0].access = Object.create({ person: true, agentIds: ['agent-1'], brief: true });
  assertInvalid(inheritedAccess, E_INVALID);

  const inheritedRow = baseRows();
  inheritedRow[0] = Object.create(Object.assign({}, inheritedRow[0]));
  assertInvalid(inheritedRow, E_INVALID);
});

test('JSON "__proto__" keys are rejected without echoing any values', () => {
  const ownerEvil = baseRows();
  ownerEvil[0].owner = JSON.parse(
    '{"__proto__":{"type":"agent","id":"evil-owner"},"type":"source","id":"owner-1"}',
  );
  const ownerResult = assertInvalid(ownerEvil, E_INVALID);
  assert.equal(JSON.stringify(ownerResult).includes('evil-owner'), false);

  const accessEvil = baseRows();
  accessEvil[0].access = JSON.parse(
    '{"__proto__":{"person":true,"agentIds":["evil-agent"],"brief":true},"person":true,"agentIds":["agent-1"],"brief":true}',
  );
  const accessResult = assertInvalid(accessEvil, E_INVALID);
  assert.equal(JSON.stringify(accessResult).includes('evil-agent'), false);

  const rowEvil = baseRows();
  rowEvil.push(JSON.parse(
    '{"__proto__":{"kind":"project"},"kind":"project","id":"prj-extra","revision":1,"owner":{"type":"source","id":"owner-1"},"access":{"person":true,"agentIds":["agent-1"],"brief":true},"title":"Evil project","lifecycle":"running","bindingIds":["binding-evil"],"changedAt":1700000000000}',
  ));
  const rowResult = assertInvalid(rowEvil, E_INVALID);
  assert.equal(JSON.stringify(rowResult).includes('Evil project'), false);
  assert.equal(JSON.stringify(rowResult).includes('binding-evil'), false);
});

test('validateRecords rejects non-array input', () => {
  assertInvalid(null, E_INVALID);
  assertInvalid({}, E_INVALID);
});

test('evidence may target its own project and cannot self-reference resultId', () => {
  const projectTargeted = baseRows();
  projectTargeted[0].subjectId = 'prj-1';
  const ok = validateRecords(projectTargeted);
  assert.equal(ok.ok, true);

  const selfResult = baseRows();
  selfResult[0].resultId = 'ev-1';
  assertInvalid(selfResult, E_REFERENCE);
});

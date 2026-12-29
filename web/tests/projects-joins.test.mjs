import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { joinFixtures } from '../server/modules/projects/joins.mjs';
import { sourceId } from '../server/modules/projects/records.mjs';

const OWNER_ID = 'owner-1';

function projectRow(id, title, bindingIds) {
  return {
    kind: 'project',
    id,
    revision: 1,
    owner: { type: 'agent', id: 'marc' },
    access: { person: true, agentIds: [], brief: true },
    title,
    lifecycle: 'running',
    bindingIds,
    changedAt: 1700000000000,
  };
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.getOwnPropertyNames(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
      deepFreeze(descriptor.value);
    }
  }
  return value;
}

test('alias entries join one status and one list row into one task with two evidence claims, with stable ids after line moves', () => {
  const project = projectRow('p1', 'Counterphase', ['counterphase-status']);
  const entries = [
    { sourceKey: 'alias-a', targetKey: 'status-file', bindingId: 'counterphase-status' },
    { sourceKey: 'alias-b', targetKey: 'status-file', bindingId: 'counterphase-status' },
  ];
  const statusDoc = {
    sourceKey: 'status-file',
    namespace: 'status',
    ownerId: OWNER_ID,
    scope: 'public',
    access: { person: true, agentIds: [], brief: true },
    digest: 'digest-status',
    observedAt: 1700000001000,
    kind: 'status',
    text: '# Counterphase\n\nBuild the thing\n\n## Steps\n\n- done: Ship it',
    lineKeys: { '7': 'step-ship' },
  };
  const listDoc = {
    sourceKey: 'tasks-file',
    namespace: 'tasks',
    ownerId: OWNER_ID,
    scope: 'public',
    access: { person: true, agentIds: [], brief: true },
    digest: 'digest-list',
    observedAt: 1700000002000,
    kind: 'list',
    text: '- [ ] Ship it',
    lineKeys: { '1': 'list-ship' },
  };

  const goalId = sourceId('status', OWNER_ID, 'goal', 'status-file');
  const taskId = sourceId('status', OWNER_ID, 'task', 'step-ship');
  const statusEvidenceId = sourceId('status', OWNER_ID, 'evidence', 'step-ship');
  const listEvidenceId = sourceId('tasks', OWNER_ID, 'evidence', 'list-ship');
  const bindings = new Map([['list-ship', { projectId: 'p1', taskId }]]);

  const result1 = joinFixtures({ projects: [project], entries, documents: [statusDoc, listDoc], bindings });

  assert.deepEqual(result1.unmatched, []);
  assert.deepEqual(result1.gaps, []);

  const projects = result1.rows.filter((row) => row.kind === 'project');
  const tasks = result1.rows.filter((row) => row.kind === 'task');
  const evidence = result1.rows.filter((row) => row.kind === 'evidence');
  assert.equal(projects.length, 1);
  assert.equal(tasks.length, 1);
  assert.equal(evidence.length, 2);

  const task = tasks[0];
  assert.equal(task.id, taskId);
  assert.deepEqual(task.owner, { type: 'source', id: OWNER_ID });
  assert.deepEqual(task.evidence, [statusEvidenceId, listEvidenceId]);
  assert.equal(task.state, 'done');
  assert.equal(task.accepts, 'reported');

  const byId = new Map(result1.rows.map((row) => [row.id, row]));
  assert.equal(byId.get(goalId).kind, 'goal');
  assert.equal(byId.get(statusEvidenceId).subjectId, taskId);
  assert.equal(byId.get(statusEvidenceId).sourceKey, 'step-ship');
  assert.equal(byId.get(listEvidenceId).subjectId, taskId);
  assert.equal(byId.get(listEvidenceId).sourceKey, 'list-ship');
  for (const one of evidence) {
    assert.equal(one.level, 'reported');
    assert.ok(!('personConfirmed' in one));
    assert.ok(!('resultPassed' in one));
  }

  // Replay after moving the step line; the stable key map keeps the same ids.
  const movedStatusDoc = {
    ...statusDoc,
    text: '# Counterphase\n\nBuild the thing\n## Steps\n- done: Ship it',
    lineKeys: { '5': 'step-ship' },
  };
  const result2 = joinFixtures({ projects: [project], entries, documents: [movedStatusDoc, listDoc], bindings });

  assert.deepEqual(result2.rows.map((row) => row.id).sort(), result1.rows.map((row) => row.id).sort());
  assert.deepEqual(result2.rows.find((row) => row.kind === 'task').evidence, [statusEvidenceId, listEvidenceId]);
});

test('same-named projects never bind by name or bracket tag; mappings apply, undo, and dismiss', () => {
  const atlasA = projectRow('atlas-a', 'Atlas', ['atlas-a-status']);
  const atlasB = projectRow('atlas-b', 'Atlas', ['atlas-b-status']);
  const statusA = {
    sourceKey: 'status-a',
    namespace: 'status',
    ownerId: OWNER_ID,
    scope: 'public',
    access: { person: true, agentIds: [], brief: true },
    digest: 'digest-a',
    observedAt: 1700000001000,
    kind: 'status',
    bindingId: 'atlas-a-status',
    text: '# Atlas\n\nAtlas goal\n\n## Steps\n\n- todo: Do thing',
    lineKeys: { '7': 'step-do' },
  };
  const listX = {
    sourceKey: 'list-x',
    namespace: 'tasks',
    ownerId: OWNER_ID,
    scope: 'public',
    access: { person: true, agentIds: [], brief: true },
    digest: 'digest-x',
    observedAt: 1700000002000,
    kind: 'list',
    text: '- [ ] [Atlas] A task',
    lineKeys: { '1': 'task-x' },
  };
  const goalA = sourceId('status', OWNER_ID, 'goal', 'status-a');

  const apply = joinFixtures({
    projects: [atlasA, atlasB],
    entries: [],
    documents: [statusA, listX],
    bindings: new Map([['list-x', { projectId: 'atlas-a', goalId: goalA }]]),
  });

  assert.equal(apply.unmatched.length, 0);
  assert.equal(apply.rows.filter((row) => row.kind === 'project').length, 2);
  assert.equal(apply.rows.filter((row) => row.kind === 'task' && row.projectId === 'atlas-b').length, 0);
  const boundTask = apply.rows.find((row) => row.kind === 'task' && row.title === 'A task');
  assert.ok(boundTask);
  assert.equal(boundTask.projectId, 'atlas-a');
  assert.equal(boundTask.goalId, goalA);
  assert.ok(apply.gaps.some((gap) => gap.code === 'status-missing' && gap.projectId === 'atlas-b'));

  const undo = joinFixtures({
    projects: [atlasA, atlasB],
    entries: [],
    documents: [statusA, listX],
    bindings: new Map(),
  });

  assert.ok(undo.unmatched.includes('list-x'));
  assert.equal(undo.rows.filter((row) => row.kind === 'task' && row.title === 'A task').length, 0);
  assert.equal(undo.rows.filter((row) => row.kind === 'task' && row.projectId === 'atlas-b').length, 0);
  assert.ok(undo.gaps.some((gap) => gap.code === 'task-unbound' && gap.sourceKey === 'list-x'));
  assert.ok(undo.gaps.some((gap) => gap.code === 'status-missing' && gap.projectId === 'atlas-b'));

  const dismissed = joinFixtures({
    projects: [atlasA, atlasB],
    entries: [],
    documents: [statusA, listX],
    bindings: new Map([['list-x', { dismissed: true }]]),
  });

  assert.ok(!dismissed.unmatched.includes('list-x'));
  assert.equal(dismissed.rows.filter((row) => row.kind === 'task' && row.title === 'A task').length, 0);
  assert.ok(dismissed.gaps.some((gap) => gap.code === 'status-missing' && gap.projectId === 'atlas-b'));
});

test('private headings, neighbours, bodies, comments, private tasks, and denied documents never leak CANARY', () => {
  const p1 = projectRow('p1', 'Project', ['p1-status']);
  const goal1 = {
    kind: 'goal',
    id: 'g1',
    revision: 1,
    owner: { type: 'agent', id: 'marc' },
    access: { person: true, agentIds: [], brief: true },
    projectId: 'p1',
    outcome: 'Public goal',
    planKnown: false,
  };
  const listDoc = {
    sourceKey: 'list-doc',
    namespace: 'tasks',
    ownerId: OWNER_ID,
    scope: 'public',
    access: { person: true, agentIds: [], brief: true },
    digest: 'digest-list',
    observedAt: 1700000001000,
    kind: 'list',
    projectId: 'p1',
    goalId: 'g1',
    lineKeys: { '14': 'public-task' },
    text: [
      '# Project',
      '',
      '## Work CANARY_HEADING_WORK',
      '',
      '- [ ] CANARY_PRIVATE_WORK_TASK',
      '',
      '## Health CANARY_HEADING_HEALTH',
      '',
      '- [ ] CANARY_PRIVATE_HEALTH_TASK',
      '',
      '## Tasks',
      '',
      'CANARY_ABOVE',
      '- [ ] Public task. CANARY_BODY `due:2026-12-20`',
      'CANARY_BELOW',
      '',
      '<!-- CANARY_COMMENT -->',
    ].join('\n'),
  };
  const denied = {
    sourceKey: 'denied-doc',
    namespace: 'denied',
    ownerId: OWNER_ID,
    scope: 'private',
    access: { person: true, agentIds: [], brief: true },
    digest: 'digest-denied',
    observedAt: 1700000002000,
    kind: 'list',
    projectId: 'p1',
    goalId: 'g1',
    lineKeys: {},
  };
  Object.defineProperty(denied, 'text', {
    get() {
      throw new Error('CANARY_TEXT_READ');
    },
  });

  deepFreeze(p1);
  deepFreeze(goal1);
  deepFreeze(listDoc);
  deepFreeze(denied);

  const result = joinFixtures({
    projects: [p1, goal1],
    entries: [],
    documents: [listDoc, denied],
    bindings: new Map(),
  });

  const json = JSON.stringify(result);
  assert.ok(!json.includes('CANARY'), 'CANARY leaked into the result');
  assert.ok(!json.includes('CANARY_TEXT_READ'), 'denied document text was read');

  assert.equal(result.unmatched.length, 0);
  assert.ok(result.gaps.some((gap) => gap.code === 'scope-denied' && gap.sourceKey === 'denied-doc'));

  const task = result.rows.find((row) => row.kind === 'task');
  assert.ok(task);
  assert.equal(task.title, 'Public task');
  assert.equal(task.due, '2026-12-20');
  assert.equal(task.state, 'todo');

  const evidence = result.rows.find((row) => row.kind === 'evidence');
  assert.ok(evidence);
  assert.equal(evidence.level, 'reported');
  assert.equal(evidence.claim, 'Public task');
});

test('oversize, unclosed comments, and forged confirmations never create verified progress; inputs stay frozen with zero I/O', () => {
  const p1 = projectRow('p1', 'Counterphase', ['p1-status']);
  const oversize = {
    sourceKey: 'big-doc',
    namespace: 'status',
    ownerId: OWNER_ID,
    scope: 'public',
    access: { person: true, agentIds: [], brief: true },
    digest: 'digest-big',
    observedAt: 1700000001000,
    kind: 'status',
    projectId: 'p1',
    text: 'x'.repeat(200_001),
    lineKeys: {},
  };
  const unclosed = {
    sourceKey: 'unclosed-doc',
    namespace: 'status',
    ownerId: OWNER_ID,
    scope: 'public',
    access: { person: true, agentIds: [], brief: true },
    digest: 'digest-unclosed',
    observedAt: 1700000002000,
    kind: 'status',
    projectId: 'p1',
    text: '# P\n\nGoal\n\n## Steps\n\n- todo: Thing\n<!-- CANARY_UNCLOSED',
    lineKeys: { '7': 'step-thing' },
  };
  const confirmed = {
    sourceKey: 'confirmed-doc',
    namespace: 'status',
    ownerId: OWNER_ID,
    scope: 'public',
    access: { person: true, agentIds: [], brief: true },
    digest: 'digest-confirmed',
    observedAt: 1700000003000,
    kind: 'status',
    projectId: 'p1',
    text: '# P\n\nGoal\n\n## Steps\n\n- confirmed: Ship it | proof: CANARY_PROOF',
    lineKeys: { '7': 'step-ship' },
  };

  const fixture = {
    projects: [p1],
    entries: [],
    documents: [oversize, unclosed, confirmed],
    bindings: new Map(),
  };
  deepFreeze(fixture.projects);
  deepFreeze(fixture.entries);
  deepFreeze(fixture.documents);
  deepFreeze(fixture.bindings);
  const before = structuredClone(fixture);

  const require = createRequire(import.meta.url);
  const fs = require('node:fs');
  const patched = [];
  const names = [
    'readFileSync', 'readdirSync', 'statSync', 'lstatSync', 'realpathSync', 'accessSync',
    'openSync', 'readSync', 'writeFileSync', 'appendFileSync', 'mkdirSync', 'rmSync',
    'unlinkSync', 'existsSync',
  ];
  for (const name of names) {
    try {
      if (typeof fs[name] === 'function') {
        patched.push([name, fs[name]]);
        fs[name] = () => {
          throw new Error('FS_IO_DETECTED');
        };
      }
    } catch {
      // Some runtimes may expose a read-only builtin; the module is still pure.
    }
  }

  let result;
  let ioError = null;
  try {
    result = joinFixtures(fixture);
  } catch (error) {
    ioError = error;
  } finally {
    for (const [name, original] of patched) {
      try {
        fs[name] = original;
      } catch {
        // Ignore restore failures in read-only runtimes.
      }
    }
  }

  assert.equal(ioError, null, 'joinFixtures must not perform file system I/O');
  assert.deepEqual(fixture, before, 'frozen inputs must not be mutated');

  assert.ok(result.gaps.some((gap) => gap.code === 'oversize' && gap.sourceKey === 'big-doc'));
  assert.ok(result.gaps.some((gap) => gap.code === 'unclosed-comment' && gap.sourceKey === 'unclosed-doc'));
  assert.ok(!result.gaps.some((gap) => gap.code === 'status-missing'));

  const tasks = result.rows.filter((row) => row.kind === 'task');
  const evidence = result.rows.filter((row) => row.kind === 'evidence');
  assert.equal(tasks.length, 1);
  assert.equal(evidence.length, 1);
  assert.equal(tasks[0].state, 'done');
  assert.equal(tasks[0].title, 'Ship it');
  assert.equal(evidence[0].level, 'reported');
  assert.ok(!('personConfirmed' in evidence[0]));
  assert.ok(!('resultPassed' in evidence[0]));
  for (const row of result.rows) {
    assert.ok(!('personConfirmed' in row) || row.personConfirmed !== true);
    assert.ok(!('resultPassed' in row) || row.resultPassed !== true);
  }

  const json = JSON.stringify(result);
  assert.ok(!json.includes('CANARY_PROOF'));
  assert.ok(!json.includes('CANARY_UNCLOSED'));
});

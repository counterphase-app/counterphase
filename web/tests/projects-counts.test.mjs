import test from 'node:test';
import assert from 'node:assert/strict';

import { countGoals } from '../server/modules/projects/counts.mjs';
import { visibleRows } from '../server/modules/projects/inventory.mjs';
import { validateRecords } from '../server/modules/projects/records.mjs';

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function entryFor(counts, goalId) {
  return counts.find((entry) => entry.goalId === goalId);
}

function countFrozen(rows) {
  const frozen = deepFreeze(rows);
  const before = JSON.stringify(frozen);
  const result = countGoals(frozen);
  assert.equal(JSON.stringify(frozen), before);
  return result;
}

function record(kind, id, fields = {}) {
  return {
    kind,
    id,
    revision: 1,
    owner: { type: 'source', id: 'src-1' },
    access: { person: true, agentIds: [], brief: true },
    ...fields,
  };
}

function evidenceRow(id, fields = {}) {
  return record('evidence', id, {
    projectId: 'p1',
    namespace: 'ns-1',
    sourceKey: `sk-${id}`,
    digest: `digest-${id}`,
    observedAt: 0,
    effectiveAt: 0,
    subjectId: 't1',
    claim: `claim-${id}`,
    level: 'reported',
    ...fields,
  });
}

const FORBIDDEN_OUTPUT = ['CANARY', '"claim"', '"sourceKey"', '"digest"', '"access"', '"owner"', '"namespace"'];

test('milestones: duplicate self-reports, empty criteria never pass vacuously, and reopen wins ties', () => {
  const p1 = record('project', 'p1', {
    title: 'Project one', lifecycle: 'running', bindingIds: [], changedAt: 1,
  });
  const g1 = record('goal', 'g1', {
    projectId: 'p1', outcome: 'Goal one', required: true, planKnown: true, partial: false,
  });
  const m1 = record('milestone', 'm1', {
    projectId: 'p1', goalId: 'g1', order: 0, outcome: 'Milestone one', required: true, planKnown: true,
  });
  const m2 = record('milestone', 'm2', {
    projectId: 'p1', goalId: 'g1', order: 1, outcome: 'Milestone two has empty criteria', required: true, planKnown: true,
  });
  const m3 = record('milestone', 'm3', {
    projectId: 'p1', goalId: 'g1', order: 2, outcome: 'Milestone three pending', required: true, planKnown: true,
  });
  const t1 = record('task', 't1', {
    projectId: 'p1', title: 'Self report step', milestoneId: 'm1', state: 'done', required: true, accepts: 'reported',
  });
  const t3 = record('task', 't3', {
    projectId: 'p1', title: 'Pending check', milestoneId: 'm3', state: 'todo', required: true, accepts: 'reported',
  });
  const e1 = evidenceRow('e1', {
    subjectId: 't1', effectiveAt: 100, revision: 1, level: 'reported', claim: 'CANARY_REPORT_ONE',
  });
  const e2 = evidenceRow('e2', {
    subjectId: 't1', effectiveAt: 200, revision: 1, level: 'reported', claim: 'CANARY_REPORT_TWO',
  });

  const base = validateRecords([p1, g1, m1, m2, m3, t1, t3, e1, e2]);
  assert.equal(base.ok, true, base.code);
  deepFreeze(base.rows);

  const baseCounts = countGoals(base.rows);
  assert.deepEqual(entryFor(baseCounts, 'g1'), {
    goalId: 'g1',
    unit: 'milestones',
    met: 1,
    total: 3,
    label: '1 of 3 milestones',
    partial: false,
    checks: [
      {
        id: 't1',
        milestoneId: 'm1',
        accepts: 'reported',
        reported: true,
        tested: false,
        confirmed: false,
        met: true,
        status: 'met',
        reasonCode: null,
      },
      {
        id: 't3',
        milestoneId: 'm3',
        accepts: 'reported',
        reported: false,
        tested: false,
        confirmed: false,
        met: false,
        status: 'pending',
        reasonCode: null,
      },
    ],
  });

  // Reopen the passing check, then replay the old report out of order.
  // e2 is deliberately placed after the reopen rows in the input array.
  const e3 = evidenceRow('e3', {
    subjectId: 't1', effectiveAt: 300, revision: 1, level: 'reopen', reasonCode: 'NEEDS_RECHECK', claim: 'CANARY_REOPEN',
  });
  const e4 = evidenceRow('e4', {
    subjectId: 't1', effectiveAt: 400, revision: 2, level: 'reported', claim: 'CANARY_REPORT_THREE',
  });
  const e5 = evidenceRow('e5', {
    subjectId: 't1', effectiveAt: 400, revision: 2, level: 'reopen', reasonCode: 'REOPEN_TIE', claim: 'CANARY_REOPEN_TIE',
  });

  const reopened = validateRecords([p1, g1, m1, m2, m3, t1, t3, e1, e3, e4, e5, e2]);
  assert.equal(reopened.ok, true, reopened.code);
  deepFreeze(reopened.rows);

  const reopenedCounts = countGoals(reopened.rows);
  assert.deepEqual(entryFor(reopenedCounts, 'g1'), {
    goalId: 'g1',
    unit: 'milestones',
    met: 0,
    total: 3,
    label: '0 of 3 milestones',
    partial: false,
    checks: [
      {
        id: 't1',
        milestoneId: 'm1',
        accepts: 'reported',
        reported: false,
        tested: false,
        confirmed: false,
        met: false,
        status: 'reopened',
        reasonCode: 'REOPEN_TIE',
      },
      {
        id: 't3',
        milestoneId: 'm3',
        accepts: 'reported',
        reported: false,
        tested: false,
        confirmed: false,
        met: false,
        status: 'pending',
        reasonCode: null,
      },
    ],
  });

  const json = JSON.stringify(reopenedCounts);
  for (const forbidden of FORBIDDEN_OUTPUT) {
    assert.ok(!json.includes(forbidden), `${forbidden} must never appear in counts output`);
  }
  assert.equal(JSON.stringify(baseCounts).includes('CANARY'), false);
  assert.equal(Object.isFrozen(base.rows[0]), true);
});

test('tested tasks need a permitted passing result; forged confirmation cannot advance tested or confirmed', () => {
  const gTest = {
    kind: 'goal', id: 'g-test', revision: 1, projectId: 'p2', outcome: 'Test goal', planKnown: true, partial: false,
  };
  const tTest = {
    kind: 'task', id: 't-test', revision: 1, projectId: 'p2', title: 'Tested task', goalId: 'g-test',
    state: 'done', required: true, accepts: 'tested',
  };

  const ev = (id, fields = {}) => ({
    kind: 'evidence', id, revision: 1, projectId: 'p2', subjectId: 't-test',
    claim: `CANARY_${id}`, level: 'reported', effectiveAt: 1, ...fields,
  });

  const rep = ev('rep', { level: 'reported', effectiveAt: 1 });

  // Missing resultId.
  const missing = countFrozen([gTest, tTest, rep, ev('test-missing', { level: 'tested', effectiveAt: 2 })]);
  assert.deepEqual(entryFor(missing, 'g-test'), {
    goalId: 'g-test',
    unit: 'tasks',
    met: 0,
    total: 1,
    label: '0 of 1 tasks',
    partial: false,
    checks: [
      {
        id: 't-test',
        accepts: 'tested',
        reported: true,
        tested: false,
        confirmed: false,
        met: false,
        status: 'reported done, awaiting review',
        reasonCode: null,
      },
    ],
  });

  // Denied result (resultId absent from the permitted working set).
  const denied = countFrozen([gTest, tTest, rep, ev('test-denied', { level: 'tested', resultId: 'result-absent', effectiveAt: 2 })]);
  assert.equal(entryFor(denied, 'g-test').checks[0].tested, false);
  assert.equal(entryFor(denied, 'g-test').checks[0].met, false);
  assert.equal(entryFor(denied, 'g-test').checks[0].status, 'reported done, awaiting review');

  // Failing result (resultPassed !== true).
  const failing = countFrozen([
    gTest,
    tTest,
    rep,
    ev('result-fail', { level: 'result', resultPassed: false, effectiveAt: 2 }),
    ev('test-fail', { level: 'tested', resultId: 'result-fail', effectiveAt: 2 }),
  ]);
  assert.equal(entryFor(failing, 'g-test').checks[0].tested, false);
  assert.equal(entryFor(failing, 'g-test').checks[0].met, false);
  assert.equal(entryFor(failing, 'g-test').checks[0].status, 'reported done, awaiting review');

  // Valid passing result advances tested and therefore met.
  const passing = countFrozen([
    gTest,
    tTest,
    rep,
    ev('result-pass', { level: 'result', resultPassed: true, effectiveAt: 2 }),
    ev('test-valid', { level: 'tested', resultId: 'result-pass', effectiveAt: 2 }),
  ]);
  assert.deepEqual(entryFor(passing, 'g-test').checks[0], {
    id: 't-test',
    accepts: 'tested',
    reported: true,
    tested: true,
    confirmed: false,
    met: true,
    status: 'met',
    reasonCode: null,
  });
  assert.equal(entryFor(passing, 'g-test').met, 1);
  assert.equal(entryFor(passing, 'g-test').total, 1);
  assert.equal(entryFor(passing, 'g-test').label, '1 of 1 tasks');

  // Forged agent confirmation: level confirmed but no person provenance.
  const forged = countFrozen([
    gTest,
    tTest,
    rep,
    ev('result-pass', { level: 'result', resultPassed: true, effectiveAt: 2 }),
    ev('test-valid', { level: 'tested', resultId: 'result-pass', effectiveAt: 2 }),
    ev('forged', { level: 'confirmed', personConfirmed: false, effectiveAt: 3 }),
  ]);
  const forgedCheck = entryFor(forged, 'g-test').checks[0];
  assert.equal(forgedCheck.confirmed, false);
  assert.equal(forgedCheck.tested, true);
  assert.equal(forgedCheck.met, true);

  // Trusted person provenance confirms.
  const trusted = countFrozen([
    gTest,
    tTest,
    rep,
    ev('result-pass', { level: 'result', resultPassed: true, effectiveAt: 2 }),
    ev('test-valid', { level: 'tested', resultId: 'result-pass', effectiveAt: 2 }),
    ev('forged', { level: 'confirmed', personConfirmed: false, effectiveAt: 3 }),
    ev('trusted', { level: 'confirmed', personConfirmed: true, effectiveAt: 4 }),
  ]);
  const trustedCheck = entryFor(trusted, 'g-test').checks[0];
  assert.equal(trustedCheck.confirmed, true);
  assert.equal(trustedCheck.tested, true);
  assert.equal(trustedCheck.met, true);

  // Explicit person confirmation on an untested task satisfies the lower
  // threshold without inventing a test.
  const personOnly = countFrozen([
    gTest,
    tTest,
    ev('person-only', { level: 'confirmed', personConfirmed: true, effectiveAt: 1 }),
  ]);
  const personCheck = entryFor(personOnly, 'g-test').checks[0];
  assert.equal(personCheck.tested, false);
  assert.equal(personCheck.confirmed, true);
  assert.equal(personCheck.met, true);
  assert.equal(personCheck.status, 'met');

  const json = JSON.stringify(trusted);
  for (const forbidden of FORBIDDEN_OUTPUT) {
    assert.ok(!json.includes(forbidden), `${forbidden} must never appear in counts output`);
  }
});

test('optional and proposed tasks are excluded; unknown plans are never inferred; state and estimates cannot move counts', () => {
  const gA = {
    kind: 'goal', id: 'g-a', revision: 1, projectId: 'p3', outcome: 'Goal A', planKnown: true, partial: false,
  };
  const gB = {
    kind: 'goal', id: 'g-b', revision: 1, projectId: 'p3', outcome: 'Goal B', planKnown: true, partial: false,
  };
  const a1 = {
    kind: 'task', id: 'a1', revision: 1, projectId: 'p3', title: 'A one', goalId: 'g-a',
    state: 'done', required: true, accepts: 'reported',
  };
  const b1 = {
    kind: 'task', id: 'b1', revision: 1, projectId: 'p3', title: 'B one', goalId: 'g-b',
    state: 'done', required: true, accepts: 'reported',
  };
  const b2 = {
    kind: 'task', id: 'b2', revision: 1, projectId: 'p3', title: 'B two', goalId: 'g-b',
    state: 'todo', required: true, accepts: 'reported',
  };
  const bOptional = {
    kind: 'task', id: 'b-optional', revision: 1, projectId: 'p3', title: 'B optional', goalId: 'g-b',
    state: 'todo', required: false, accepts: 'reported',
  };
  const bProposed = {
    kind: 'task', id: 'b-proposed', revision: 1, projectId: 'p3', title: 'B proposed', goalId: 'g-b',
    state: 'proposed', required: true, proposed: true, accepts: 'reported',
  };

  const ev = (id, subjectId, level = 'reported') => ({
    kind: 'evidence', id, revision: 1, projectId: 'p3', subjectId,
    claim: `CANARY_${id}`, level, effectiveAt: 1,
  });

  const baselineRows = [
    gA, gB, a1, b1, b2, bOptional, bProposed,
    ev('e-a', 'a1'),
    ev('e-b1', 'b1'),
    ev('e-b-optional', 'b-optional'),
    ev('e-b-proposed', 'b-proposed'),
  ];

  const baseline = countFrozen(baselineRows);
  assert.deepEqual(baseline.map((entry) => entry.goalId), ['g-a', 'g-b']);

  const baselineB = entryFor(baseline, 'g-b');
  assert.deepEqual(baselineB, {
    goalId: 'g-b',
    unit: 'tasks',
    met: 1,
    total: 2,
    label: '1 of 2 tasks',
    partial: false,
    checks: [
      {
        id: 'b1',
        accepts: 'reported',
        reported: true,
        tested: false,
        confirmed: false,
        met: true,
        status: 'met',
        reasonCode: null,
      },
      {
        id: 'b2',
        accepts: 'reported',
        reported: false,
        tested: false,
        confirmed: false,
        met: false,
        status: 'pending',
        reasonCode: null,
      },
    ],
  });
  assert.deepEqual(entryFor(baseline, 'g-a').met, 1);
  assert.deepEqual(entryFor(baseline, 'g-a').total, 1);

  // planKnown false means the denominator is unknown, even when tasks exist.
  const unknownPlan = countFrozen([
    { ...gB, planKnown: false }, gA, a1, b1, b2, bOptional, bProposed,
    ev('e-a', 'a1'), ev('e-b1', 'b1'), ev('e-b-optional', 'b-optional'), ev('e-b-proposed', 'b-proposed'),
  ]);
  assert.deepEqual(entryFor(unknownPlan, 'g-b'), {
    goalId: 'g-b',
    unit: 'none',
    met: null,
    total: null,
    label: 'No checklist yet',
    partial: false,
    checks: [],
  });

  // Stream updates, task state changes and estimate evidence never move counts.
  const changedRows = [
    gA, gB, a1, b1, { ...b2, state: 'done' }, bOptional, bProposed,
    {
      kind: 'stream', id: 'stream-p3', revision: 1, projectId: 'p3', role: 'Main',
      goalIds: ['g-b'], lifecycle: 'running', latestUpdate: 'Stream says 80 percent complete',
    },
    ev('e-a', 'a1'),
    ev('e-b1', 'b1'),
    ev('e-b-optional', 'b-optional'),
    ev('e-b-proposed', 'b-proposed'),
    ev('e-estimate', 'b2', 'estimate'),
  ];
  assert.deepEqual(entryFor(countFrozen(changedRows), 'g-b'), baselineB);

  const json = JSON.stringify(baseline);
  for (const forbidden of FORBIDDEN_OUTPUT) {
    assert.ok(!json.includes(forbidden), `${forbidden} must never appear in counts output`);
  }
});

test('confirmed acceptance, safe reason codes, and unknown milestone plans stay deterministic', () => {
  const gConf = {
    kind: 'goal', id: 'g-conf', revision: 1, projectId: 'p5', outcome: 'Confirm goal', planKnown: true, partial: false,
  };
  const tc = {
    kind: 'task', id: 'tc', revision: 1, projectId: 'p5', title: 'Confirm task', goalId: 'g-conf',
    state: 'done', required: true, accepts: 'confirmed',
  };

  const evConf = (id, fields = {}) => ({
    kind: 'evidence', id, revision: 1, projectId: 'p5', subjectId: 'tc',
    claim: `CANARY_${id}`, level: 'reported', effectiveAt: 1, ...fields,
  });

  const reportedOnly = countFrozen([gConf, tc, evConf('rep', { level: 'reported', effectiveAt: 1 })]);
  const reportedCheck = entryFor(reportedOnly, 'g-conf').checks[0];
  assert.equal(reportedCheck.reported, true);
  assert.equal(reportedCheck.tested, false);
  assert.equal(reportedCheck.confirmed, false);
  assert.equal(reportedCheck.met, false);
  assert.equal(reportedCheck.status, 'pending');

  const testedAwaiting = countFrozen([
    gConf,
    tc,
    evConf('rep', { level: 'reported', effectiveAt: 1 }),
    evConf('tested-direct', { level: 'tested', resultPassed: true, effectiveAt: 2 }),
  ]);
  const testedCheck = entryFor(testedAwaiting, 'g-conf').checks[0];
  assert.equal(testedCheck.tested, true);
  assert.equal(testedCheck.confirmed, false);
  assert.equal(testedCheck.met, false);
  assert.equal(testedCheck.status, 'reported done, awaiting review');

  const confirmed = countFrozen([
    gConf,
    tc,
    evConf('rep', { level: 'reported', effectiveAt: 1 }),
    evConf('tested-direct', { level: 'tested', resultPassed: true, effectiveAt: 2 }),
    evConf('person', { level: 'confirmed', personConfirmed: true, effectiveAt: 3 }),
  ]);
  const confirmedCheck = entryFor(confirmed, 'g-conf').checks[0];
  assert.equal(confirmedCheck.confirmed, true);
  assert.equal(confirmedCheck.met, true);
  assert.equal(confirmedCheck.status, 'met');

  // Unsafe reason codes are nulled; only a safe code can mark a check reopened.
  const gReopen = {
    kind: 'goal', id: 'g-reopen', revision: 1, projectId: 'p5', outcome: 'Reopen goal', planKnown: true, partial: false,
  };
  const tr = {
    kind: 'task', id: 'tr', revision: 1, projectId: 'p5', title: 'Reopen task', goalId: 'g-reopen',
    state: 'done', required: true, accepts: 'reported',
  };
  const evReopen = (id, fields = {}) => ({
    kind: 'evidence', id, revision: 1, projectId: 'p5', subjectId: 'tr',
    claim: `CANARY_${id}`, level: 'reported', effectiveAt: 1, ...fields,
  });

  const unsafe = countFrozen([
    gReopen,
    tr,
    evReopen('report', { level: 'reported', effectiveAt: 1 }),
    evReopen('reopen-unsafe', { level: 'reopen', reasonCode: 'bad code!', effectiveAt: 2 }),
  ]);
  const unsafeCheck = entryFor(unsafe, 'g-reopen').checks[0];
  assert.equal(unsafeCheck.reported, false);
  assert.equal(unsafeCheck.reasonCode, null);
  assert.equal(unsafeCheck.status, 'pending');

  const safe = countFrozen([
    gReopen,
    tr,
    evReopen('report', { level: 'reported', effectiveAt: 1 }),
    evReopen('reopen-safe', { level: 'reopen', reasonCode: 'SAFE_REOPEN', effectiveAt: 2 }),
  ]);
  const safeCheck = entryFor(safe, 'g-reopen').checks[0];
  assert.equal(safeCheck.reported, false);
  assert.equal(safeCheck.reasonCode, 'SAFE_REOPEN');
  assert.equal(safeCheck.status, 'reopened');

  // A required milestone with an unknown plan is still in the denominator but
  // cannot be met, and flags the whole goal as partial.
  const gMil = {
    kind: 'goal', id: 'g-mil', revision: 1, projectId: 'p5', outcome: 'Milestone goal', planKnown: true, partial: false,
  };
  const mOk = {
    kind: 'milestone', id: 'm-ok', revision: 1, projectId: 'p5', goalId: 'g-mil', order: 0,
    outcome: 'Known milestone', required: true, planKnown: true,
  };
  const mUnknown = {
    kind: 'milestone', id: 'm-unknown', revision: 1, projectId: 'p5', goalId: 'g-mil', order: 1,
    outcome: 'Unknown milestone', required: true, planKnown: false,
  };
  const tOk = {
    kind: 'task', id: 't-ok', revision: 1, projectId: 'p5', title: 'Known check', milestoneId: 'm-ok',
    state: 'done', required: true, accepts: 'reported',
  };
  const tUnknown = {
    kind: 'task', id: 't-unknown', revision: 1, projectId: 'p5', title: 'Unknown check', milestoneId: 'm-unknown',
    state: 'todo', required: true, accepts: 'reported',
  };
  const evOk = {
    kind: 'evidence', id: 'e-mil-ok', revision: 1, projectId: 'p5', subjectId: 't-ok',
    claim: 'CANARY_MIL_OK', level: 'reported', effectiveAt: 1,
  };

  const milestones = countFrozen([gMil, mOk, mUnknown, tOk, tUnknown, evOk]);
  assert.deepEqual(entryFor(milestones, 'g-mil'), {
    goalId: 'g-mil',
    unit: 'milestones',
    met: 1,
    total: 2,
    label: '1 of 2 milestones',
    partial: true,
    checks: [
      {
        id: 't-ok',
        milestoneId: 'm-ok',
        accepts: 'reported',
        reported: true,
        tested: false,
        confirmed: false,
        met: true,
        status: 'met',
        reasonCode: null,
      },
      {
        id: 't-unknown',
        milestoneId: 'm-unknown',
        accepts: 'reported',
        reported: false,
        tested: false,
        confirmed: false,
        met: false,
        status: 'pending',
        reasonCode: null,
      },
    ],
  });

  const json = JSON.stringify(milestones);
  for (const forbidden of FORBIDDEN_OUTPUT) {
    assert.ok(!json.includes(forbidden), `${forbidden} must never appear in counts output`);
  }
});

test('2c Brief integration: denied claims are excluded, claim text never leaks, and frozen inputs are not mutated', () => {
  const sourceOwner = { type: 'source', id: 'src-brief' };
  const briefProject = {
    kind: 'project', id: 'p-brief', revision: 1, owner: sourceOwner,
    access: { person: true, agentIds: [], brief: true },
    title: 'Brief project', lifecycle: 'running', bindingIds: [], changedAt: 1,
  };
  const briefGoal = {
    kind: 'goal', id: 'g-brief', revision: 1, owner: sourceOwner,
    access: { person: true, agentIds: [], brief: true },
    projectId: 'p-brief', outcome: 'Brief goal', planKnown: true, partial: false,
  };
  const briefTask = {
    kind: 'task', id: 't-brief', revision: 1, owner: sourceOwner,
    access: { person: true, agentIds: [], brief: true },
    projectId: 'p-brief', title: 'Brief task', goalId: 'g-brief',
    state: 'todo', required: true, accepts: 'reported',
  };
  const allowedClaim = {
    kind: 'evidence', id: 'e-allowed-brief', revision: 1, owner: sourceOwner,
    access: { person: true, agentIds: [], brief: true },
    projectId: 'p-brief', namespace: 'ns-brief', sourceKey: 'sk-allowed', digest: 'digest-allowed',
    observedAt: 1, effectiveAt: 1, subjectId: 't-brief',
    claim: 'CANARY_ALLOWED_CLAIM_TEXT', level: 'reported',
  };
  const deniedClaim = {
    kind: 'evidence', id: 'e-denied-brief', revision: 1, owner: sourceOwner,
    access: { person: true, agentIds: [], brief: false },
    projectId: 'p-brief', namespace: 'ns-brief', sourceKey: 'sk-denied', digest: 'digest-denied',
    observedAt: 2, effectiveAt: 2, subjectId: 't-brief',
    claim: 'CANARY_CLAIM_TEXT', level: 'reopen', reasonCode: 'DENIED_REOPEN',
  };

  const snapshot = deepFreeze({
    rows: [briefProject, briefGoal, briefTask, allowedClaim, deniedClaim],
    unmatched: [],
    gaps: [],
  });
  const before = JSON.parse(JSON.stringify(snapshot));
  const briefViewer = deepFreeze({ kind: 'brief' });

  const withDenied = countGoals(deepFreeze(visibleRows(snapshot, briefViewer)));
  const withoutDeniedSnapshot = {
    rows: snapshot.rows.filter((row) => row.id !== 'e-denied-brief'),
    unmatched: [],
    gaps: [],
  };
  const withoutDenied = countGoals(deepFreeze(visibleRows(withoutDeniedSnapshot, briefViewer)));

  assert.deepEqual(withDenied, [
    {
      goalId: 'g-brief',
      unit: 'tasks',
      met: 1,
      total: 1,
      label: '1 of 1 tasks',
      partial: false,
      checks: [
        {
          id: 't-brief',
          accepts: 'reported',
          reported: true,
          tested: false,
          confirmed: false,
          met: true,
          status: 'met',
          reasonCode: null,
        },
      ],
    },
  ]);
  assert.equal(JSON.stringify(withDenied), JSON.stringify(withoutDenied));

  const json = JSON.stringify(withDenied);
  assert.ok(!json.includes('CANARY'));
  for (const forbidden of ['"claim"', '"sourceKey"', '"digest"', '"access"', '"owner"', '"namespace"']) {
    assert.ok(!json.includes(forbidden), `${forbidden} must never appear in counts output`);
  }

  assert.deepEqual(snapshot, before);
  assert.equal(Object.isFrozen(snapshot.rows[0]), true);
});

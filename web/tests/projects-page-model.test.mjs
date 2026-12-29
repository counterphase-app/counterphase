/** Page read model for Projects (slice 4): normalise local activity, no AI calls. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeProjectActivity, splitAttention, summaryForProject } from '../src/places/projects/model.mjs';

const NOW = '2026-01-01T00:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const fresh = (at) => Math.max(0, Math.round((NOW_MS - at) / 60_000));

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

test('normalises synthetic project activity into the page read model', () => {
  const input = {
    projects: [{ id: 'p1', name: 'Launch', owner: 'person', status: 'active', goalIds: ['g1'] }],
    streams: [
      { id: 's1', projectId: 'p1', parentStreamId: null, sourceIds: ['src-a', 'src-b'] },
      { id: 's2', projectId: 'p1', parentStreamId: 's1', sourceIds: ['src-a'] },
    ],
    goals: [{ id: 'g1', projectId: 'p1', text: 'Ship the app', doneLooksLike: 'It works' }],
    milestones: [
      { id: 'm1', goalId: 'g1', projectId: 'p1', label: 'Design', required: true, done: true },
      { id: 'm2', goalId: 'g1', projectId: 'p1', label: 'Build', required: true, done: false },
    ],
    tasks: [
      { id: 't1', streamId: 's1', projectId: 'p1', state: 'done', title: 'Wire the app' },
      { id: 't2', streamId: 's2', projectId: 'p1', state: 'running', title: 'Test the app' },
    ],
    outputs: [{ id: 'o1', streamId: 's1', taskId: 't1', label: 'App bundle', done: true, confirmed: true }],
    evidence: [{ id: 'e1', recordId: 't1', streamId: 's1', summary: 'Wired the app', at: 1000, kind: 'change', reopened: false, revision: 1 }],
  };

  const model = normalizeProjectActivity(input, NOW);

  assert.equal(model.projects.length, 1);
  const project = model.projects[0];
  assert.equal(project.id, 'p1');
  assert.equal(project.name, 'Launch');
  assert.equal(project.status, 'active');
  assert.deepEqual(project.goals, [
    {
      id: 'g1',
      text: 'Ship the app',
      progress: {
        completedMilestones: 1,
        knownMilestones: 2,
        completedRequiredSteps: 1,
        knownRequiredSteps: 2,
        knownStepsUnknown: false,
      },
    },
  ]);
  assert.deepEqual(project.nextMilestone, { id: 'm2', label: 'Build' });
  assert.deepEqual(project.runningTasks, [{ id: 't2', title: 'Test the app', state: 'running', streamId: 's2' }]);
  assert.deepEqual(project.latestChange, { at: 1000, summary: 'Wired the app', kind: 'change' });
  assert.equal(project.freshnessMinutes, fresh(1000));
  assert.deepEqual(project.streamIds, ['s1', 's2']);

  assert.equal(model.streams.length, 2);
  assert.deepEqual(model.streams[0], {
    id: 's1',
    projectId: 'p1',
    latestChangeAt: 1000,
    checks: [{ id: 't1', title: 'Wire the app', state: 'done', blocker: null }],
    outputs: [{ id: 'o1', taskId: 't1', label: 'App bundle', done: true, confirmed: true }],
    blockers: [],
    sourceLinks: ['src-a', 'src-b'],
  });
  assert.deepEqual(model.streams[1].checks, [{ id: 't2', title: 'Test the app', state: 'running', blocker: null }]);
  assert.equal(model.streams[1].latestChangeAt, null);
  assert.deepEqual(model.attention, { decisions: [], blockers: [] });
  assert.deepEqual(model.unmatchedByProject, {});
});

test('counts duplicate stable task and evidence IDs once across streams', () => {
  const input = {
    projects: [{ id: 'p1', name: 'Dedup', status: 'active' }],
    streams: [
      { id: 's1', projectId: 'p1', parentStreamId: null },
      { id: 's2', projectId: 'p1', parentStreamId: 's1' },
    ],
    goals: [{ id: 'g1', projectId: 'p1', text: 'Goal' }],
    milestones: [],
    tasks: [
      { id: 't1', streamId: 's1', projectId: 'p1', state: 'done', title: 'Once' },
      { id: 't1', streamId: 's2', projectId: 'p1', state: 'done', title: 'Twice' },
    ],
    outputs: [],
    evidence: [
      { id: 'e1', recordId: 't1', streamId: 's1', summary: 'older', at: 1000, kind: 'change', revision: 1 },
      { id: 'e2', recordId: 't1', streamId: 's2', summary: 'newer wins', at: 2000, kind: 'change', revision: 2 },
    ],
  };

  const model = normalizeProjectActivity(input, NOW);
  const goal = model.projects[0].goals[0];
  assert.deepEqual(model.streams.flatMap(stream => stream.checks.map(check => [check.id, check.state])), [['t1', 'done']]);
  assert.equal(goal.progress.knownStepsUnknown, true);
  assert.equal(goal.progress.knownRequiredSteps, 0);
  assert.equal(goal.progress.completedRequiredSteps, 0);
  assert.deepEqual(model.projects[0].latestChange, { at: 2000, summary: 'newer wins', kind: 'change' });
  assert.equal(model.streams.find((stream) => stream.id === 's1').latestChangeAt, null);
  assert.equal(model.streams.find((stream) => stream.id === 's2').latestChangeAt, 2000);
});

test('sets knownStepsUnknown when no checklist denominator is known', () => {
  const model = normalizeProjectActivity(
    {
      projects: [{ id: 'p1', name: 'Empty', status: 'active' }],
      streams: [{ id: 's1', projectId: 'p1' }],
      goals: [{ id: 'g1', projectId: 'p1', text: 'Goal' }],
    },
    NOW,
  );
  assert.deepEqual(model.projects[0].goals[0].progress, {
    completedMilestones: 0,
    knownMilestones: 0,
    completedRequiredSteps: 0,
    knownRequiredSteps: 0,
    knownStepsUnknown: true,
  });
});

test('reopened evidence decrements completed counts and becomes the latest change', () => {
  const input = {
    projects: [{ id: 'p1', name: 'Reopen', status: 'active' }],
    streams: [{ id: 's1', projectId: 'p1' }],
    goals: [{ id: 'g1', projectId: 'p1', text: 'Goal' }],
    milestones: [{ id: 'm1', goalId: 'g1', projectId: 'p1', label: 'Milestone', required: true, done: true }],
    tasks: [{ id: 't1', streamId: 's1', projectId: 'p1', state: 'done', title: 'Step' }],
    outputs: [],
    evidence: [
      { id: 'e1', recordId: 'm1', streamId: 's1', summary: 'reopened milestone', at: 5000, kind: 'change', reopened: true, revision: 1 },
      { id: 'e2', recordId: 't1', streamId: 's1', summary: 'reopened step', at: 6000, kind: 'change', reopened: true, revision: 1 },
    ],
  };

  const model = normalizeProjectActivity(input, NOW);
  const progress = model.projects[0].goals[0].progress;
  assert.equal(progress.completedMilestones, 0);
  assert.equal(progress.completedRequiredSteps, 0);
  assert.deepEqual(model.projects[0].latestChange, { at: 6000, summary: 'reopened step', kind: 'reopened' });
});

test('latest change uses the newest evidence and never a stream-only timestamp', () => {
  const model = normalizeProjectActivity(
    {
      projects: [{ id: 'p1', name: 'Latest', status: 'active' }],
      streams: [{ id: 's1', projectId: 'p1' }, { id: 's2', projectId: 'p1' }],
      goals: [],
      milestones: [],
      tasks: [],
      outputs: [],
      evidence: [
        { id: 'e1', recordId: 'r1', streamId: 's1', summary: 'older change', at: 1000, kind: 'change', revision: 1 },
        { id: 'e2', recordId: 'r2', streamId: 's2', summary: 'newer change', at: 3000, kind: 'change', revision: 1 },
      ],
    },
    NOW,
  );
  assert.deepEqual(model.projects[0].latestChange, { at: 3000, summary: 'newer change', kind: 'change' });
  assert.equal(model.streams.find((stream) => stream.id === 's1').latestChangeAt, 1000);
  assert.equal(model.streams.find((stream) => stream.id === 's2').latestChangeAt, 3000);
});

test('splits decisions and blockers from the read model in read order', () => {
  const input = {
    projects: [{ id: 'p1', name: 'Attention', status: 'active' }],
    streams: [{ id: 's1', projectId: 'p1' }],
    goals: [],
    milestones: [],
    tasks: [
      { id: 't1', streamId: 's1', projectId: 'p1', state: 'running', title: 'Wire DB', blocker: 'Waiting on DB access' },
      { id: 't2', streamId: 's1', projectId: 'p1', state: 'todo', title: 'Review', blocker: 'Blocked by review' },
    ],
    outputs: [],
    evidence: [
      { id: 'd1', recordId: 'dec1', streamId: 's1', summary: 'Which database?', at: 2000, kind: 'decision', revision: 1 },
      { id: 'd0', recordId: 'dec0', streamId: 's1', summary: 'Earlier decision', at: 1000, kind: 'decision', revision: 1 },
      { id: 'b1', recordId: 't1', streamId: 's1', summary: 'No DB access', at: 3000, kind: 'blocker', revision: 1 },
    ],
  };

  const model = normalizeProjectActivity(input, NOW);
  assert.deepEqual(model.attention.decisions, [
    { projectId: 'p1', projectName: 'Attention', text: 'Earlier decision', at: 1000 },
  ]);
  assert.deepEqual(model.attention.blockers, [
    { projectId: 'p1', projectName: 'Attention', text: 'Waiting on DB access', at: null, taskId: 't1' },
    { projectId: 'p1', projectName: 'Attention', text: 'Blocked by review', at: null, taskId: 't2' },
    { projectId: 'p1', projectName: 'Attention', text: 'No DB access', at: 3000, taskId: 't1' },
  ]);
  assert.deepEqual(splitAttention(model), model.attention);
  assert.deepEqual(model.projects[0].runningTasks.map((task) => task.id), ['t1', 't2']);
});

test('never calls fetch or a model provider', () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('no fetch');
  };
  try {
    const model = normalizeProjectActivity(
      { projects: [{ id: 'p1', name: 'No AI', status: 'active' }] },
      NOW,
    );
    assert.equal(model.projects[0].id, 'p1');
  } finally {
    if (original === undefined) delete globalThis.fetch;
    else globalThis.fetch = original;
  }
});

test('missing arrays default to empty', () => {
  const model = normalizeProjectActivity({}, NOW);
  assert.deepEqual(model, {
    projects: [],
    streams: [],
    attention: { decisions: [], blockers: [] },
    unmatchedByProject: {},
  });
});

test('omits cycle-included child streams from streams and counts', () => {
  const input = {
    projects: [{ id: 'p1', name: 'Cycle', status: 'active' }],
    streams: [
      { id: 's1', projectId: 'p1', parentStreamId: null },
      { id: 's2', projectId: 'p1', parentStreamId: 's1' },
      { id: 'sa', projectId: 'p1', parentStreamId: 'sb' },
      { id: 'sb', projectId: 'p1', parentStreamId: 'sa' },
    ],
    goals: [{ id: 'g1', projectId: 'p1', text: 'Goal' }],
    milestones: [],
    tasks: [
      { id: 't1', streamId: 's1', projectId: 'p1', state: 'done', title: 'Visible' },
      { id: 't2', streamId: 'sa', projectId: 'p1', state: 'done', title: 'Cycle child' },
    ],
    outputs: [],
    evidence: [
      { id: 'e1', recordId: 't1', streamId: 's1', summary: 'visible change', at: 1000, kind: 'change', revision: 1 },
      { id: 'e2', recordId: 't2', streamId: 'sa', summary: 'cycle change', at: 2000, kind: 'change', revision: 1 },
    ],
  };

  const model = normalizeProjectActivity(input, NOW);
  assert.deepEqual(model.streams.map((stream) => stream.id), ['s1', 's2']);
  const progress = model.projects[0].goals[0].progress;
  assert.deepEqual(model.streams.flatMap(stream => stream.checks.map(check => [check.id, check.state])), [['t1', 'done']]);
  assert.equal(progress.knownStepsUnknown, true);
  assert.equal(progress.knownRequiredSteps, 0);
  assert.equal(progress.completedRequiredSteps, 0);
  assert.deepEqual(model.projects[0].latestChange, { at: 1000, summary: 'visible change', kind: 'change' });
});

test('project without activity has null freshness and no latest change', () => {
  const model = normalizeProjectActivity(
    {
      projects: [{ id: 'p1', name: 'Quiet', status: 'active' }],
      streams: [{ id: 's1', projectId: 'p1' }],
    },
    NOW,
  );
  assert.equal(model.projects[0].latestChange, null);
  assert.equal(model.projects[0].freshnessMinutes, null);
});

test('does not mutate its input', () => {
  const input = deepFreeze({
    projects: [{ id: 'p1', name: 'Frozen', status: 'active' }],
    streams: [{ id: 's1', projectId: 'p1' }],
    goals: [{ id: 'g1', projectId: 'p1', text: 'Goal' }],
    milestones: [{ id: 'm1', goalId: 'g1', projectId: 'p1', label: 'M', required: true, done: false }],
    tasks: [{ id: 't1', streamId: 's1', projectId: 'p1', state: 'todo', title: 'Task' }],
    outputs: [],
    evidence: [{ id: 'e1', recordId: 't1', streamId: 's1', summary: 'change', at: 1000, kind: 'change', revision: 1 }],
  });
  const before = JSON.stringify(input);
  normalizeProjectActivity(input, NOW);
  assert.equal(JSON.stringify(input), before);
});

test('summaryForProject recomputes freshness for the given time', () => {
  const model = normalizeProjectActivity(
    {
      projects: [{ id: 'p1', name: 'Summary', status: 'active' }],
      streams: [{ id: 's1', projectId: 'p1' }],
      evidence: [{ id: 'e1', recordId: 'r1', streamId: 's1', summary: 'change', at: 1000, kind: 'change', revision: 1 }],
    },
    NOW,
  );
  const later = '2026-01-01T01:00:00.000Z';
  const summary = summaryForProject(model, 'p1', later);
  assert.equal(summary.id, 'p1');
  assert.equal(summary.freshnessMinutes, Math.max(0, Math.round((Date.parse(later) - 1000) / 60_000)));
  assert.equal(summaryForProject(model, 'missing', later), null);
});

const now='2026-12-17T12:00:00Z';
const data = {
 projects:[{id:'p',name:'A',status:'active',goalIds:['g']}],
 goals:[{id:'g',projectId:'p',text:'Release'}],
 streams:[{id:'s',projectId:'p'}],
};
const evidence=(id,kind,at)=>({id,recordId:id,streamId:'s',summary:id,kind,at,revision:1});
test('only earliest outstanding decision',()=>{
 const decisions=[evidence('later','decision',3000),evidence('older','decision',1000),evidence('first','decision',2000)];
 decisions.push({...evidence('older','change',4000),id:'resolved',revision:2});
 const {attention}=normalizeProjectActivity({...data,evidence:decisions},now);
 assert.deepEqual(attention.decisions.map(d=>d.text),['first']);
});
test('done tasks do not retain blockers',()=>{
 const tasks=[{id:'t',projectId:'p',streamId:'s',state:'done',title:'Old',blocker:'obsolete'}];
 assert.equal(normalizeProjectActivity({...data,tasks},now).attention.blockers.length,0);
});
test('cycle evidence cannot shadow a valid entry even at higher revision',()=>{
 const valid=evidence('r','change',1000);
 const invalid={...valid,id:'cycle',streamId:'a',revision:2,at:2000,summary:'wrong'};
 const streams=[...data.streams,{id:'a',projectId:'p',parentStreamId:'b'},{id:'b',projectId:'p',parentStreamId:'a'}];
 for(const rows of [[valid,invalid],[invalid,valid]]) assert.equal(normalizeProjectActivity({...data,streams,evidence:rows},now).projects[0].latestChange?.summary,'r');
});
test('unassigned tasks cannot manufacture a known denominator',()=>{
 const tasks=[{id:'t',projectId:'p',streamId:'s',state:'done',title:'Extra'}];
 const progress=normalizeProjectActivity({...data,tasks},now).projects[0].goals[0].progress;
 assert.equal(progress.knownStepsUnknown,true);
});

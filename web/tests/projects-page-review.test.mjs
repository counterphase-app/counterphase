/** Projects page (slice 4) — reported-done work through the real read model and renderer. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeProjectActivity } from '../src/places/projects/model.mjs';
import { renderActiveProjectsList, SUMMARY_COPY } from '../src/places/projects/summary-view.mjs';
import { renderProjectsPage } from '../src/places/projects/views.mjs';

const NOW = '2026-01-01T00:05:00.000Z';

function project(id, name, status = 'active') {
  return { id, name, status };
}

function stream(id, projectId) {
  return { id, projectId };
}

function task(id, streamId, projectId, state, title, blocker) {
  const out = { id, streamId, projectId, state, title };
  if (blocker !== undefined) out.blocker = blocker;
  return out;
}

test('reported-done task surfaces the awaiting-review placeholder through the real read model', () => {
  const input = {
    projects: [project('p1', 'Launch')],
    streams: [stream('s1', 'p1')],
    goals: [],
    milestones: [],
    tasks: [
      task('t-running', 's1', 'p1', 'running', 'Test the app'),
      task('t-done', 's1', 'p1', 'done', 'Wire the app'),
    ],
    outputs: [],
    evidence: [],
  };

  const model = normalizeProjectActivity(input, NOW);
  const one = model.projects[0];

  // Reported work is separate from running tasks, never merged into them.
  assert.deepEqual(one.runningTasks.map((t) => t.id), ['t-running']);
  assert.deepEqual(one.reportedDoneTasks, [{ id: 't-done', title: 'Wire the app', state: 'done', streamId: 's1' }]);

  const html = renderProjectsPage(model, { nowIso: NOW });
  assert.ok(html.includes('Wire the app'));
  assert.ok(html.includes(SUMMARY_COPY.reportedDoneAwaitingReview));
});

test('running tasks alone do not render the awaiting-review placeholder', () => {
  const input = {
    projects: [project('p1', 'Launch')],
    streams: [stream('s1', 'p1')],
    goals: [],
    milestones: [],
    tasks: [task('t-running', 's1', 'p1', 'running', 'Test the app')],
    outputs: [],
    evidence: [],
  };

  const model = normalizeProjectActivity(input, NOW);
  const html = renderActiveProjectsList(model.projects, { nowIso: NOW });
  assert.ok(html.includes('Test the app'));
  assert.ok(!html.includes(SUMMARY_COPY.reportedDoneAwaitingReview));
});

test('confirmed and tested tasks are excluded from reported-done work', () => {
  const input = {
    projects: [project('p1', 'Launch')],
    streams: [stream('s1', 'p1')],
    goals: [],
    milestones: [],
    tasks: [
      task('t-done', 's1', 'p1', 'done', 'Reported done'),
      task('t-tested', 's1', 'p1', 'tested', 'Tested step'),
      task('t-confirmed', 's1', 'p1', 'confirmed', 'Confirmed step'),
    ],
    outputs: [],
    evidence: [],
  };

  const model = normalizeProjectActivity(input, NOW);
  assert.deepEqual(model.projects[0].reportedDoneTasks.map((t) => t.id), ['t-done']);
  assert.deepEqual(model.projects[0].runningTasks.map((t) => t.id), []);
});

test('reported-done work stays scoped to its own project', () => {
  const input = {
    projects: [project('p1', 'Alpha'), project('p2', 'Beta')],
    streams: [stream('s1', 'p1'), stream('s2', 'p2')],
    goals: [],
    milestones: [],
    tasks: [
      task('t1-done', 's1', 'p1', 'done', 'Alpha done'),
      task('t2-done', 's2', 'p2', 'done', 'Beta done'),
    ],
    outputs: [],
    evidence: [],
  };

  const model = normalizeProjectActivity(input, NOW);
  const p1 = model.projects.find((p) => p.id === 'p1');
  const p2 = model.projects.find((p) => p.id === 'p2');
  assert.deepEqual(p1.reportedDoneTasks.map((t) => t.id), ['t1-done']);
  assert.deepEqual(p2.reportedDoneTasks.map((t) => t.id), ['t2-done']);

  const html = renderProjectsPage(model, { nowIso: NOW });
  const p1Card = html.slice(html.indexOf('data-project-id="p1"'), html.indexOf('data-project-id="p2"'));
  assert.ok(p1Card.includes('Alpha done'));
  assert.ok(!p1Card.includes('Beta done'));
});

test('reported-done tasks with blockers are not inflated into blockers', () => {
  const input = {
    projects: [project('p1', 'Launch')],
    streams: [stream('s1', 'p1')],
    goals: [],
    milestones: [],
    tasks: [task('t-done', 's1', 'p1', 'done', 'Wire the app', 'Obsolete blocker')],
    outputs: [],
    evidence: [],
  };

  const model = normalizeProjectActivity(input, NOW);
  assert.deepEqual(model.projects[0].reportedDoneTasks.map((t) => t.id), ['t-done']);
  assert.deepEqual(model.attention.blockers, []);
});

test('reported-done work does not inflate running task or project counts', () => {
  const input = {
    projects: [project('p1', 'Launch')],
    streams: [stream('s1', 'p1')],
    goals: [],
    milestones: [],
    tasks: [task('t-done', 's1', 'p1', 'done', 'Wire the app')],
    outputs: [],
    evidence: [],
  };

  const model = normalizeProjectActivity(input, NOW);
  assert.equal(model.projects[0].runningTasks.length, 0);
  assert.equal(model.projects[0].reportedDoneTasks.length, 1);

  const html = renderActiveProjectsList(model.projects, { nowIso: NOW });
  assert.ok(html.includes('<span class="pr-count">1</span>'), 'project count stays 1');
});

test('never calls fetch while normalising or rendering reported-done work', () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('no fetch');
  };
  try {
    const input = {
      projects: [project('p1', 'Launch')],
      streams: [stream('s1', 'p1')],
      goals: [],
      milestones: [],
      tasks: [task('t-done', 's1', 'p1', 'done', 'Wire the app')],
      outputs: [],
      evidence: [],
    };
    const model = normalizeProjectActivity(input, NOW);
    assert.ok(renderProjectsPage(model, { nowIso: NOW }).includes('Wire the app'));
  } finally {
    if (original === undefined) delete globalThis.fetch;
    else globalThis.fetch = original;
  }
});

test('a reopened task no longer awaits confirmation of its earlier completion', () => {
  const model = normalizeProjectActivity({
    projects: [project('p1', 'Launch')],
    streams: [stream('s1', 'p1')],
    tasks: [task('t1', 's1', 'p1', 'done', 'Review draft')],
    evidence: [{ id: 'e1', recordId: 't1', streamId: 's1', revision: 2, at: 1000, kind: 'change', reopened: true }],
  }, NOW);
  assert.deepEqual(model.projects[0].reportedDoneTasks, []);
  assert.ok(!renderProjectsPage(model, { nowIso: NOW }).includes(SUMMARY_COPY.reportedDoneAwaitingReview));
});

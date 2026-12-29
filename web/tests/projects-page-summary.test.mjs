/** Projects page (slice 4) — decisions/blockers first plus project summary rows. */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  renderActiveProjectsList,
  renderAttentionSection,
  renderNotStartedGroup,
  SUMMARY_COPY,
} from '../src/places/projects/summary-view.mjs';
import { renderProjectsPage } from '../src/places/projects/views.mjs';

const NOW = '2026-01-01T00:05:00.000Z';

function fullProject(overrides = {}) {
  return {
    id: 'p1',
    name: 'Launch',
    status: 'active',
    goals: [
      {
        id: 'g1',
        text: 'Ship the app',
        progress: {
          completedMilestones: 1,
          knownMilestones: 2,
          completedRequiredSteps: 0,
          knownRequiredSteps: 0,
          knownStepsUnknown: false,
        },
      },
    ],
    nextMilestone: { id: 'm2', label: 'Build' },
    runningTasks: [{ id: 't2', title: 'Test the app', state: 'running' }],
    latestChange: { at: 2000, summary: 'Wired the app', kind: 'change' },
    freshnessMinutes: 3,
    streamIds: ['s1'],
    ...overrides,
  };
}

test('renders decisions before blockers, each under its own heading', () => {
  const html = renderAttentionSection(
    {
      decisions: [{ projectId: 'p1', projectName: 'Launch', text: 'Pick a database', at: 1000 }],
      blockers: [{ projectId: 'p1', projectName: 'Launch', text: 'Need DB access', at: 2000 }],
    },
    NOW,
  );

  const decisionsAt = html.indexOf(SUMMARY_COPY.decisionsHeading);
  const blockersAt = html.indexOf(SUMMARY_COPY.blockersHeading);
  assert.ok(decisionsAt >= 0, 'decisions heading renders');
  assert.ok(blockersAt > decisionsAt, 'blockers heading renders after decisions');
  assert.ok(html.indexOf('Pick a database') > decisionsAt);
  assert.ok(html.indexOf('Need DB access') > blockersAt);
});

test('attention section hides empty groups and disappears when both are empty', () => {
  const blockersOnly = renderAttentionSection(
    { decisions: [], blockers: [{ projectId: 'p1', projectName: 'Launch', text: 'Blocked', at: 2000 }] },
    NOW,
  );
  assert.ok(!blockersOnly.includes(SUMMARY_COPY.decisionsHeading));
  assert.ok(blockersOnly.includes(SUMMARY_COPY.blockersHeading));
  assert.equal(renderAttentionSection({ decisions: [], blockers: [] }, NOW), '');
});

test('active project row contains goals, progress, next milestone, running tasks, latest change and freshness', () => {
  const html = renderActiveProjectsList([fullProject()], { nowIso: NOW });

  assert.ok(html.includes('Ship the app'));
  assert.ok(html.includes('Goal'));
  assert.ok(html.includes(SUMMARY_COPY.partiallyPlanned), 'partial known progress uses placeholder');
  assert.ok(html.includes(SUMMARY_COPY.nextMilestone));
  assert.ok(html.includes('Build'));
  assert.ok(html.includes(SUMMARY_COPY.runningTasks));
  assert.ok(html.includes('Test the app'));
  assert.ok(html.includes(SUMMARY_COPY.latestChange));
  assert.ok(html.includes('Wired the app'));
  assert.ok(html.includes(SUMMARY_COPY.freshness));
});

test('unknown goal denominator uses the no-checklist placeholder', () => {
  const project = fullProject({
    goals: [{ id: 'g1', text: 'Ship the app', progress: { completedMilestones: 0, knownMilestones: 0, completedRequiredSteps: 0, knownRequiredSteps: 0, knownStepsUnknown: true } }],
  });
  assert.ok(renderActiveProjectsList([project], { nowIso: NOW }).includes(SUMMARY_COPY.noChecklistYet));
});

test('done-unconfirmed running tasks use the awaiting-review placeholder', () => {
  const project = fullProject({ runningTasks: [{ id: 't1', title: 'Wire DB', state: 'done' }] });
  assert.ok(renderActiveProjectsList([project], { nowIso: NOW }).includes(SUMMARY_COPY.reportedDoneAwaitingReview));
});

test('missing next milestone, running tasks and latest change rows are hidden', () => {
  const project = fullProject({ nextMilestone: null, runningTasks: [], latestChange: null, freshnessMinutes: null });
  const html = renderActiveProjectsList([project], { nowIso: NOW });

  assert.ok(!html.includes(SUMMARY_COPY.nextMilestone));
  assert.ok(!html.includes(SUMMARY_COPY.runningTasks));
  assert.ok(!html.includes(SUMMARY_COPY.latestChange));
  assert.ok(!html.includes(SUMMARY_COPY.freshness), 'freshness hides when there is no latest change');
});

test('agentOrder ordering is respected', () => {
  const projects = [
    { id: 'p1', name: 'Alpha', status: 'active', latestChange: { at: 3000, summary: 'a' } },
    { id: 'p2', name: 'Beta', status: 'active', latestChange: { at: 5000, summary: 'b' } },
    { id: 'p3', name: 'Gamma', status: 'active', latestChange: { at: 1000, summary: 'c' } },
  ];
  const html = renderActiveProjectsList(projects, { nowIso: NOW, agentOrder: ['p3', 'p1', 'p2'] });
  assert.ok(html.indexOf('data-project-id="p3"') < html.indexOf('data-project-id="p1"'));
  assert.ok(html.indexOf('data-project-id="p1"') < html.indexOf('data-project-id="p2"'));
});

test('without agentOrder, latest change timestamp descending is used', () => {
  const projects = [
    { id: 'p1', name: 'Alpha', status: 'active', latestChange: { at: 1000, summary: 'oldest' } },
    { id: 'p2', name: 'Beta', status: 'active', latestChange: { at: 5000, summary: 'newest' } },
    { id: 'p3', name: 'Gamma', status: 'active', latestChange: { at: 3000, summary: 'middle' } },
  ];
  const html = renderActiveProjectsList(projects, { nowIso: NOW });
  assert.ok(html.indexOf('data-project-id="p2"') < html.indexOf('data-project-id="p3"'));
  assert.ok(html.indexOf('data-project-id="p3"') < html.indexOf('data-project-id="p1"'));
});

test('not started group renders only for fixtures with no status', () => {
  const readModel = {
    projects: [
      { id: 'p1', name: 'Launch', status: 'active', latestChange: { at: 2000, summary: 'started' } },
      { id: 'p2', name: 'Quiet', status: null, goals: [] },
    ],
    streams: [],
    attention: { decisions: [], blockers: [] },
    unmatchedByProject: {},
  };
  const html = renderProjectsPage(readModel, { nowIso: NOW });

  assert.ok(html.includes('Not started'));
  assert.ok(html.includes('No status yet. Your agent adds one when work starts here.'));
  assert.ok(html.includes('Start with your agent'));
  assert.ok(html.indexOf('data-project-id="p1"') < html.indexOf('data-project-id="p2"'));
});

test('renderProjectsPage orders decisions, blockers, active list, then not started', () => {
  const readModel = {
    projects: [
      { id: 'p1', name: 'Launch', status: 'active', latestChange: { at: 2000, summary: 'started' } },
      { id: 'p2', name: 'Quiet', status: null },
    ],
    streams: [],
    attention: {
      decisions: [{ projectId: 'p1', projectName: 'Launch', text: 'Pick a database', at: 1000 }],
      blockers: [{ projectId: 'p1', projectName: 'Launch', text: 'Need DB access', at: 2000 }],
    },
    unmatchedByProject: {},
  };
  const html = renderProjectsPage(readModel, { nowIso: NOW });

  const decisionsAt = html.indexOf(SUMMARY_COPY.decisionsHeading);
  const blockersAt = html.indexOf(SUMMARY_COPY.blockersHeading);
  const activeAt = html.indexOf(SUMMARY_COPY.activeProjectsHeading);
  const notStartedAt = html.indexOf('Not started');
  assert.ok(decisionsAt >= 0);
  assert.ok(decisionsAt < blockersAt);
  assert.ok(blockersAt < activeAt);
  assert.ok(activeAt < notStartedAt);
});

test('no empty headings or empty sections are rendered', () => {
  assert.equal(renderProjectsPage({}, { nowIso: NOW }), '');
  assert.equal(renderActiveProjectsList([], { nowIso: NOW }), '');
  assert.equal(renderNotStartedGroup([], { nowIso: NOW }), '');

  const html = renderProjectsPage(
    {
      projects: [{ id: 'p1', name: 'Launch', status: 'active' }],
      streams: [],
      attention: { decisions: [], blockers: [] },
      unmatchedByProject: {},
    },
    { nowIso: NOW },
  );
  assert.ok(html.length > 0);
  assert.ok(!html.includes('<h2></h2>'));
  assert.ok(!html.includes('aria-label=""'));
  assert.ok(!html.includes('<ul class="pr-list pr-card"></ul>'));
});

test('escapes user and data strings', () => {
  const project = fullProject({ name: '<script>alert("x")</script>' });
  const html = renderActiveProjectsList([project], { nowIso: NOW });
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('never calls fetch or a model provider while rendering the page', () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('no fetch');
  };
  try {
    const html = renderProjectsPage(
      {
        projects: [fullProject()],
        streams: [],
        attention: {
          decisions: [{ projectId: 'p1', projectName: 'Launch', text: 'Pick a database', at: 1000 }],
          blockers: [],
        },
        unmatchedByProject: {},
      },
      { nowIso: NOW },
    );
    assert.ok(html.includes('Launch'));
  } finally {
    if (original === undefined) delete globalThis.fetch;
    else globalThis.fetch = original;
  }
});

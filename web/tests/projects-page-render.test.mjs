/** Projects page (slice 4) — Run 5 client render integration. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeProjectActivity } from '../src/places/projects/model.mjs';
import { SUMMARY_COPY } from '../src/places/projects/summary-view.mjs';
import { STREAMS_COPY } from '../src/places/projects/streams-view.mjs';
import {
  ARCHIVE_COPY,
  renderProjectsPageBody,
  renderProjectsPageView,
} from '../src/places/projects/page-view.js';

const NOW = '2026-01-01T00:05:00.000Z';
const NOW_MS = Date.parse(NOW);

function progress() {
  return {
    completedMilestones: 0,
    knownMilestones: 0,
    completedRequiredSteps: 0,
    knownRequiredSteps: 0,
    knownStepsUnknown: true,
  };
}

function project(overrides = {}) {
  return {
    id: 'p1',
    name: 'Launch',
    status: 'active',
    goals: [],
    nextMilestone: null,
    runningTasks: [],
    reportedDoneTasks: [],
    latestChange: null,
    freshnessMinutes: null,
    streamIds: [],
    ...overrides,
  };
}

function stream(overrides = {}) {
  return {
    id: 's1',
    projectId: 'p1',
    latestChangeAt: NOW_MS - 5 * 60_000,
    checks: [],
    outputs: [],
    blockers: [],
    sourceLinks: [],
    ...overrides,
  };
}

function readModel(overrides = {}) {
  return {
    projects: [],
    streams: [],
    attention: { decisions: [], blockers: [] },
    unmatchedByProject: {},
    ...overrides,
  };
}

/** A project that has summary fields plus one recent, renderable stream. */
function activeProjectWithStream() {
  return project({
    id: 'p1',
    name: 'Launch',
    status: 'active',
    goals: [
      { id: 'g1', text: 'Ship the app', progress: progress() },
    ],
    nextMilestone: { id: 'm1', label: 'Build' },
    runningTasks: [{ id: 't1', title: 'Wire the app', state: 'running' }],
    reportedDoneTasks: [],
    latestChange: { at: NOW_MS, summary: 'Wired the app', kind: 'change' },
    freshnessMinutes: 5,
    streamIds: ['s1'],
  });
}

test('renders decisions, blockers, active projects, not started, then archive in order', () => {
  const model = readModel({
    projects: [
      activeProjectWithStream(),
      project({ id: 'p2', name: 'Quiet', status: null }),
      project({ id: 'p3', name: 'Old', status: 'archived', goals: [{ id: 'g3', text: 'Retire', progress: progress() }] }),
    ],
    streams: [
      stream({ id: 's1', checks: [{ id: 'c1', title: 'Wire DB', state: 'done', blocker: null }], sourceLinks: ['src/a.mjs'] }),
    ],
    attention: {
      decisions: [{ projectId: 'p1', projectName: 'Launch', text: 'Pick a database', at: NOW_MS }],
      blockers: [{ projectId: 'p1', projectName: 'Launch', text: 'Need DB access', at: NOW_MS }],
    },
  });

  const html = renderProjectsPageBody(model, { nowIso: NOW });

  const decisionsAt = html.indexOf(SUMMARY_COPY.decisionsHeading);
  const blockersAt = html.indexOf(SUMMARY_COPY.blockersHeading);
  const activeAt = html.indexOf(SUMMARY_COPY.activeProjectsHeading);
  const notStartedAt = html.indexOf('Not started');
  const archiveAt = html.indexOf(ARCHIVE_COPY.archive);

  assert.ok(decisionsAt >= 0, 'decisions heading renders');
  assert.ok(decisionsAt < blockersAt, 'blockers render after decisions');
  assert.ok(blockersAt < activeAt, 'active projects render after blockers');
  assert.ok(activeAt < notStartedAt, 'not started renders after active projects');
  assert.ok(notStartedAt < archiveAt, 'archive renders last');
});

test('expanded active project shows its stream with a Keep active toggle; collapsed project hides streams', () => {
  const model = readModel({
    projects: [activeProjectWithStream()],
    streams: [stream({ id: 's1', checks: [{ id: 'c1', title: 'Wire DB', state: 'done', blocker: null }] })],
  });

  const collapsed = renderProjectsPageBody(model, { nowIso: NOW, ui: { expandedProjectId: null } });
  assert.ok(!collapsed.includes(STREAMS_COPY.keepActive), 'collapsed project hides the Keep active toggle');
  assert.ok(!collapsed.includes('Wire DB'), 'collapsed project hides stream content');
  assert.ok(collapsed.includes('data-action="projects-expand"'), 'expand control is present');

  const expanded = renderProjectsPageBody(model, { nowIso: NOW, ui: { expandedProjectId: 'p1' } });
  assert.ok(expanded.includes(STREAMS_COPY.keepActive), 'expanded project shows the Keep active toggle');
  assert.ok(expanded.includes('data-action="projects-keep-active-toggle"'), 'Keep active is a person-only per-stream control');
  assert.ok(expanded.includes('Wire DB'), 'expanded project shows stream content');
  assert.ok(expanded.includes('aria-expanded="true"'), 'expanded project is marked open');
});

test('archive section hides when there are no archived projects', () => {
  const model = readModel({ projects: [project({ id: 'p1', name: 'Launch', status: 'active' })] });
  const html = renderProjectsPageBody(model, { nowIso: NOW });
  assert.ok(!html.includes(ARCHIVE_COPY.archive), 'no archive heading without archived projects');
  assert.ok(!html.includes('projects-archive-restore'), 'no restore control without archived projects');
});

test('archive search filters case-insensitively by name and goal text', () => {
  const model = readModel({
    projects: [
      project({ id: 'p3', name: 'Alpha', status: 'archived' }),
      project({ id: 'p4', name: 'Beta', status: 'archived', goals: [{ id: 'g4', text: 'Land the beta', progress: progress() }] }),
    ],
  });

  const all = renderProjectsPageBody(model, { nowIso: NOW });
  assert.ok(all.includes('Alpha') && all.includes('Beta'), 'both archived projects render with no query');

  const byName = renderProjectsPageBody(model, { nowIso: NOW, ui: { archiveQuery: 'ALP' } });
  assert.ok(byName.includes('Alpha'));
  assert.ok(!byName.includes('Beta'), 'name search is case-insensitive and excludes non-matches');

  const byGoal = renderProjectsPageBody(model, { nowIso: NOW, ui: { archiveQuery: 'LAND' } });
  assert.ok(byGoal.includes('Beta'));
  assert.ok(!byGoal.includes('Alpha'), 'goal-text search matches and excludes non-matches');
});

test('restore renders a person-only confirm bar with data-confirm and Undo', () => {
  const model = readModel({
    projects: [project({ id: 'p3', name: 'Old', status: 'archived' })],
  });

  const pending = renderProjectsPageBody(model, { nowIso: NOW, ui: { pendingRestoreId: 'p3' } });
  assert.ok(pending.includes('data-action="projects-archive-restore"'), 'restore confirm control renders');
  assert.ok(pending.includes('data-confirm'), 'restore confirm bar carries data-confirm');
  assert.ok(pending.includes(ARCHIVE_COPY.undo), 'Undo control renders on the confirm bar');
  assert.ok(pending.includes(ARCHIVE_COPY.confirmRestore), 'confirm prompt renders');
});

test('escapes untrusted project, goal, stream and archive strings', () => {
  const model = readModel({
    projects: [
      project({
        id: 'p1',
        name: '<script>alert(1)</script>',
        status: 'active',
        goals: [{ id: 'g1', text: '<img onerror=x>', progress: progress() }],
        runningTasks: [{ id: 't1', title: '<b>bold</b>', state: 'running' }],
        streamIds: ['s1'],
      }),
      project({ id: 'p3', name: '<svg/onload=x>', status: 'archived' }),
    ],
    streams: [
      stream({ id: 's1', checks: [{ id: 'c1', title: '<i>check</i>', state: 'done', blocker: null }] }),
    ],
  });

  const html = renderProjectsPageBody(model, { nowIso: NOW, ui: { expandedProjectId: 'p1' } });

  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img onerror'));
  assert.ok(!html.includes('<b>'));
  assert.ok(!html.includes('<svg/onload'));
  assert.ok(!html.includes('<i>check</i>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('unknown goal denominator uses the no-checklist placeholder, never an invented count', () => {
  const model = readModel({
    projects: [project({ id: 'p1', name: 'Launch', status: 'active', goals: [{ id: 'g1', text: 'Ship', progress: progress() }] })],
  });
  const html = renderProjectsPageBody(model, { nowIso: NOW });
  assert.ok(html.includes(SUMMARY_COPY.noChecklistYet), 'no-checklist placeholder renders');
  assert.ok(!html.includes('0 of 0 steps'), 'no fabricated zero count is rendered');
});

test('empty or missing read model renders nothing and no empty headings', () => {
  assert.equal(renderProjectsPageBody({}, { nowIso: NOW }), '');
  assert.equal(renderProjectsPageBody(null, { nowIso: NOW }), '');
  assert.equal(renderProjectsPageBody(readModel(), { nowIso: NOW }), '');

  const html = renderProjectsPageBody(readModel({ projects: [project({ id: 'p1', name: 'Launch', status: 'active' })] }), { nowIso: NOW });
  assert.ok(html.length > 0);
  assert.ok(!html.includes('<h2></h2>'));
  assert.ok(!html.includes('aria-label=""'));
});

test('never calls fetch while rendering the page', () => {
  const model = readModel({
    projects: [activeProjectWithStream()],
    streams: [stream({ id: 's1', checks: [{ id: 'c1', title: 'Wire DB', state: 'done', blocker: null }] })],
    attention: {
      decisions: [{ projectId: 'p1', projectName: 'Launch', text: 'Pick a database', at: NOW_MS }],
      blockers: [],
    },
  });

  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('no fetch');
  };
  try {
    const html = renderProjectsPageBody(model, { nowIso: NOW, ui: { expandedProjectId: 'p1' } });
    assert.ok(html.includes('Launch'));
    assert.ok(html.includes(STREAMS_COPY.keepActive));
  } finally {
    if (original === undefined) delete globalThis.fetch;
    else globalThis.fetch = original;
  }
});

test('real read model classifies streams and the composed page includes decisions first and Keep active', () => {
  const input = {
    projects: [project({ id: 'p1', name: 'Launch', status: 'active' })],
    streams: [stream({ id: 's1', projectId: 'p1' })],
    goals: [{ id: 'g1', projectId: 'p1', text: 'Ship the app' }],
    milestones: [{ id: 'm1', goalId: 'g1', projectId: 'p1', label: 'Build', required: true, done: false }],
    tasks: [{ id: 't1', streamId: 's1', projectId: 'p1', state: 'running', title: 'Wire the app' }],
    outputs: [],
    evidence: [
      { id: 'e1', recordId: 'd1', streamId: 's1', summary: 'Pick a database', at: NOW_MS - 1000, kind: 'decision', revision: 1 },
    ],
  };

  const model = normalizeProjectActivity(input, NOW);
  const html = renderProjectsPageBody(model, { nowIso: NOW, ui: { expandedProjectId: 'p1' } });

  const decisionsAt = html.indexOf(SUMMARY_COPY.decisionsHeading);
  const activeAt = html.indexOf(SUMMARY_COPY.activeProjectsHeading);
  assert.ok(decisionsAt >= 0, 'decision from evidence renders');
  assert.ok(decisionsAt < activeAt, 'decisions render before active projects');
  assert.ok(html.includes('Wire the app'), 'running task renders through the read model');
  assert.ok(html.includes(STREAMS_COPY.keepActive), 'classified stream renders with Keep active');
});

test('renderProjectsPageView preserves legacy renderProgress and never joins legacy into the v2 page', () => {
  const model = readModel({
    projects: [project({ id: 'p1', name: 'Launch', status: 'active' })],
  });
  const legacyProject = { id: 'legacy1', title: 'LegacyFolder', issue: { kind: 'missing' }, steps: [], needs: [], rules: {} };
  const state = {
    projectsPage: { readModel: model, ui: {}, unavailable: { projects: false, goalCounts: false, coverage: true } },
    progress: { view: 'rows', openIds: [], showHelp: false, showFolders: false, busy: false, error: null, expandedLists: {}, recentAddedIds: [] },
    server: { progress: { folders: [], projects: [legacyProject], shareWithAgent: false, checkedAt: 0, prompt: '' } },
    isReadOnly: false,
  };

  const body = renderProjectsPageBody(model, { nowIso: NOW });
  assert.ok(!body.includes('LegacyFolder'), 'legacy rows never join the version-2 read model');

  const view = renderProjectsPageView(state);
  assert.ok(view.includes('Launch'), 'version-2 project renders');
  assert.ok(view.includes('LegacyFolder'), 'real legacy data is preserved');
  assert.ok(view.includes('No status yet. Your agent adds one when work starts here.'), 'legacy controls/copy preserved');
});

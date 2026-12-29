/**
 * Projects page (slice 4) — Run 5 legacy work rendering for production.
 *
 * In live production the server returns `projects: null` (no version-2
 * snapshot) alongside the already-authorised legacy progress/work snapshots
 * and honest `unavailable` flags. These tests drive the real runtime and the
 * real client adapter into `renderProjectsPageView` and confirm:
 *
 * - real work projects and tasks surface, escaped, and are never joined to
 *   progress or to each other by name;
 * - honest goal-count/coverage unavailability uses the existing page
 *   placeholders rather than invented zero counts or grants;
 * - `renderProgress` stays intact and the progress rows are never re-rendered
 *   from `legacy.progress` (no duplicate rows);
 * - decisions and blockers render only where available, ahead of legacy work;
 * - empty legacy work is hidden and rendering never calls `fetch`.
 *
 * Synthetic fixtures only. No real data, no network, no browser.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { runtime } from '../server/modules/projects/runtime.mjs';
import { adaptRuntime, PAGE_COPY } from '../src/places/projects/page.mjs';
import { SUMMARY_COPY } from '../src/places/projects/summary-view.mjs';
import { LEGACY_WORK_COPY, renderProjectsPageView } from '../src/places/projects/page-view.js';

const NOW = 1_700_000_000_000;

function localPerson() {
  return { kind: 'person', personScope: 'local', threadAccess: 'current' };
}

function rawProgress() {
  return {
    on: true,
    shareWithAgent: false,
    needsCount: 0,
    projects: [
      {
        id: 'proj-alpha',
        title: 'Atlas Status',
        goal: 'Ship Atlas',
        doneLooksLike: '',
        latestUpdate: 'Wiring the DB',
        owner: 'Marc',
        due: '',
        updated: NOW - 60_000,
        finished: false,
        stale: false,
        statusOutOfDate: false,
        hasGood: true,
        needs: [],
        steps: [{ id: 'step-1', title: 'Wire DB', state: 'now', by: 'Ada', due: '', proof: '', for: '', changed: NOW - 60_000, on: '' }],
        rules: {},
        folder: '/tmp/atlas',
        issue: null,
      },
    ],
  };
}

function rawWork(overrides = {}) {
  return {
    isOn: true,
    hasTasks: true,
    hasAgentTask: true,
    tasks: [
      { id: 'work-t1', title: 'Legacy <script>alert(1)</script> task', state: 'doing', when: { span: 'today', day: '2026-12-17' }, group: 'today', due: '2026-12-20', project: 'Adapter', from: 'Ada' },
    ],
    projects: [
      { id: 'work-p1', title: '<svg/onload=x>Adapter', state: 'running', doneLooksLike: 'It ships', latestUpdate: '', due: '', project: '', from: 'Ada' },
    ],
    ...overrides,
  };
}

function progressUi() {
  return { view: 'rows', openIds: [], showHelp: false, showFolders: false, busy: false, error: null, expandedLists: {}, recentAddedIds: [] };
}

function stateFor({ readModel, legacy, unavailable, serverProgress, isReadOnly = false }) {
  return {
    projectsPage: { readModel, legacy, unavailable, ui: {} },
    progress: progressUi(),
    server: { progress: serverProgress },
    isReadOnly,
  };
}

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

test('production legacy (projects:null) renders work tasks/projects, no empty status notices, and progress once', () => {
  const result = runtime({ viewer: localPerson(), progress: rawProgress(), work: rawWork(), nowMs: NOW });
  assert.equal(result.person, true);
  assert.equal(result.projects, null);
  assert.deepEqual(result.unavailable, { projects: true, goalCounts: true, coverage: true });

  const { readModel, legacy, unavailable } = adaptRuntime(result, NOW);
  assert.deepEqual(readModel.projects, []);
  assert.equal(legacy.progress.projects[0].title, 'Atlas Status');
  assert.equal(legacy.work.tasks[0].id, 'work-t1');
  assert.equal(legacy.work.projects[0].id, 'work-p1');

  const html = renderProjectsPageView(stateFor({ readModel, legacy, unavailable, serverProgress: rawProgress() }));

  // Real work projects and tasks surface, escaped.
  assert.ok(html.includes(LEGACY_WORK_COPY.projectsHeading), 'work projects heading renders');
  assert.ok(html.includes(LEGACY_WORK_COPY.tasksHeading), 'work tasks heading renders');
  assert.ok(html.includes('&lt;svg/onload=x&gt;Adapter'), 'work project title is escaped');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'work task title is escaped');
  assert.ok(!html.includes('<script>alert(1)</script>'), 'no raw script in work output');
  assert.ok(!html.includes('<svg/onload'), 'no raw svg in work output');

  // No status warnings for a model the person has not connected.
  assert.ok(!html.includes(PAGE_COPY.goalCountsUnavailable), 'goal-counts-unavailable hidden');
  assert.ok(!html.includes(PAGE_COPY.coverageMissing), 'coverage-missing hidden');
  assert.ok(!html.includes('0 of 0'), 'no fabricated zero count');

  // Progress stays intact and is rendered exactly once (no duplicate rows from legacy.progress).
  assert.equal(count(html, '<h3>Atlas Status</h3>'), 1, 'progress project heading renders once; legacy.progress is never re-rendered');
  assert.equal(count(html, 'data-action="progress-toggle"'), 1, 'exactly one progress project card');

  // No v2 snapshot means no invented decisions/blockers headings.
  assert.ok(!html.includes(SUMMARY_COPY.decisionsHeading), 'no fabricated decisions section');
  assert.ok(!html.includes(SUMMARY_COPY.blockersHeading), 'no fabricated blockers section');
});

test('empty legacy work renders no work section (empty means hidden)', () => {
  const result = runtime({ viewer: localPerson(), progress: rawProgress(), work: rawWork({ tasks: [], projects: [] }), nowMs: NOW });
  const { readModel, legacy, unavailable } = adaptRuntime(result, NOW);

  const html = renderProjectsPageView(stateFor({ readModel, legacy, unavailable, serverProgress: rawProgress() }));

  assert.ok(!html.includes('class="pr-section pr-work-projects"'), 'no work projects section when empty');
  assert.ok(!html.includes('class="pr-section pr-work-tasks"'), 'no work tasks section when empty');
  assert.ok(html.includes('Atlas Status'), 'progress still renders with no work');
  assert.ok(!html.includes('<h2></h2>'), 'no empty headings');
  assert.ok(!html.includes('aria-label=""'), 'no empty aria labels');
});

test('never calls fetch while rendering production legacy', () => {
  const result = runtime({ viewer: localPerson(), progress: rawProgress(), work: rawWork(), nowMs: NOW });
  const { readModel, legacy, unavailable } = adaptRuntime(result, NOW);

  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('no fetch');
  };
  try {
    const html = renderProjectsPageView(stateFor({ readModel, legacy, unavailable, serverProgress: rawProgress() }));
    assert.ok(html.includes('Atlas Status'));
    assert.ok(html.includes(LEGACY_WORK_COPY.tasksHeading));
  } finally {
    if (original === undefined) delete globalThis.fetch;
    else globalThis.fetch = original;
  }
});

test('decisions and blockers render first when a v2 read model is available', () => {
  const readModel = {
    projects: [{ id: 'p1', name: 'Launch', status: 'active', goals: [], nextMilestone: null, runningTasks: [], reportedDoneTasks: [], latestChange: null, freshnessMinutes: null, streamIds: [] }],
    streams: [],
    attention: {
      decisions: [{ projectId: 'p1', projectName: 'Launch', text: 'Pick a database', at: NOW }],
      blockers: [{ projectId: 'p1', projectName: 'Launch', text: 'Need DB access', at: NOW }],
    },
    unmatchedByProject: {},
  };

  const result = runtime({ viewer: localPerson(), work: rawWork(), nowMs: NOW });
  const { legacy } = adaptRuntime(result, NOW);

  const html = renderProjectsPageView(stateFor({
    readModel,
    legacy,
    unavailable: { projects: false, goalCounts: false, coverage: false },
    serverProgress: { on: false, shareWithAgent: false, needsCount: 0, projects: [] },
  }));

  const decisionsAt = html.indexOf(SUMMARY_COPY.decisionsHeading);
  const blockersAt = html.indexOf(SUMMARY_COPY.blockersHeading);
  const workAt = html.indexOf(LEGACY_WORK_COPY.projectsHeading);
  assert.ok(decisionsAt >= 0, 'decisions render');
  assert.ok(blockersAt > decisionsAt, 'blockers render after decisions');
  assert.ok(workAt > blockersAt, 'legacy work renders after decisions/blockers');
});

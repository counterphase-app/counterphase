/**
 * Projects page (slice 4 page) — Run 5 end-to-end integration.
 *
 * Wires the real server module, runtime, client adapter, full page renderer
 * and store action registration through one focused test file:
 *
 * - the person-door route composes the already-authorised progress/work
 *   snapshots and reports the version-2 read model (or its honest absence);
 * - agents are refused with not_allowed and an unauthorised HTTP request is 403;
 * - with no version-2 snapshot the page omits irrelevant warnings and counts.
 * - with a synthetic version-2 snapshot and matching sources, goal counts
 *   equal the `countGoals` output, streams classify, and the full page shows
 *   decisions first, blockers second, stream Keep active and archive search
 *   and restore-confirm controls;
 * - legacy progress/work rows pass through escaped and are never joined to
 *   version-2 records;
 * - every registered renderer action/change resolves to a store method;
 * - rendering never calls `fetch` (zero AI calls).
 *
 * Synthetic fixtures only. No real data, no network beyond loopback.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createProjectsPageModule } from '../server/modules/projects/index.mjs';
import { MODULES } from '../server/modules/index.mjs';
import { runtime } from '../server/modules/projects/runtime.mjs';
import { guardRoute } from '../server/door.mjs';
import { CounterphaseError } from '../server/errors.mjs';
import { createLiveServer } from '../server/live-server.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { adaptRuntime, PAGE_COPY } from '../src/places/projects/page.mjs';
import { renderProjectsPage } from '../src/places/projects/page-view.js';
import { STREAMS_COPY } from '../src/places/projects/streams-view.mjs';
import { SUMMARY_COPY } from '../src/places/projects/summary-view.mjs';
import { ARCHIVE_COPY } from '../src/places/projects/archive-view.mjs';
import {
  projectsPageActions,
  projectsPageChanges,
  projectsPageSlice,
} from '../src/places/projects/store.js';

const HOST = 'host-1';
const REV = 'rev-1';
const NOW = 1_700_000_000_000;

// ---------------------------------------------------------------------------
// Synthetic version-2 fixtures (invented contents, no real data)
// ---------------------------------------------------------------------------

function localPerson() {
  return { kind: 'person', personScope: 'local', threadAccess: 'current' };
}

function access() {
  return { person: true, agentIds: [], brief: true };
}

function projectRow(id, title, lifecycle, nextDecision = null) {
  return {
    kind: 'project', id, revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    title, lifecycle, bindingIds: [], nextDecision,
    changedAt: NOW - 2_000_000, evidence: [], proposed: false,
  };
}

function streamRow(id, projectId, lastActivityAt = NOW - 60_000, latestUpdate = 'Wiring the adapter') {
  return {
    kind: 'stream', id, revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    projectId, parentId: null, role: 'builder', goalIds: ['g1'], lifecycle: 'active',
    lastActivityAt, inactiveReason: null, latestUpdate,
    next: null, evidence: [], proposed: false,
  };
}

function goalRow(id, projectId, outcome) {
  return {
    kind: 'goal', id, revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    projectId, outcome, doneLooksLike: 'It works', required: true,
    targetDay: null, planKnown: true, partial: false, evidence: [], proposed: false,
  };
}

function milestoneRow(id, goalId, projectId) {
  return {
    kind: 'milestone', id, revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    projectId, goalId, order: 1, outcome: 'Build the core', doneLooksLike: null,
    required: true, targetDay: null, planKnown: true, evidence: [], proposed: false,
  };
}

function taskRow(id, milestoneId, goalId, { required = true, state = 'doing', title, blocker = null } = {}) {
  return {
    kind: 'task', id, revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    projectId: 'p1', title, goalId, milestoneId, streamId: 'run-1', state, due: null,
    blocker, required, doneLooksLike: 'Done', accepts: 'confirmed', evidence: [], proposed: false,
  };
}

function evidenceRow(id, subjectId, level, { claim, personConfirmed, effectiveAt } = {}) {
  return {
    kind: 'evidence', id, revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    projectId: 'p1', subjectId, claim: claim ?? `Claim for ${subjectId}`, level,
    observedAt: effectiveAt ?? NOW - 1000, effectiveAt: effectiveAt ?? NOW - 1000,
    resultId: null, personConfirmed: personConfirmed ?? null, resultPassed: null, reasonCode: null,
  };
}

function v2Snapshot() {
  return {
    rows: [
      projectRow('p1', 'Atlas', 'active', 'Pick a database'),
      streamRow('run-1', 'p1'),
      goalRow('g1', 'p1', 'Ship the app'),
      milestoneRow('m1', 'g1', 'p1'),
      taskRow('t1', 'm1', 'g1', { title: 'Wire the DB' }),
      taskRow('t2', 'm1', 'g1', { required: false, title: 'Review the plan', blocker: 'Waiting on review' }),
      evidenceRow('e1', 't1', 'confirmed', { claim: 'Confirmed the DB wiring', personConfirmed: true }),
      projectRow('p2', 'Old Atlas', 'active'),
      streamRow('run-2', 'p2'),
    ],
    unmatched: [],
    gaps: [],
    scope: { hostId: HOST, revision: REV },
    controls: { archived: { p2: true } },
  };
}

function healthyCoverage() {
  return {
    source: 't3', hostId: HOST, revision: REV, configured: true, connected: true,
    lastAttemptAt: NOW, lastSuccessAt: NOW, hasMore: false, truncated: false,
    excluded: 0, gaps: [], error: null, state: 'scanned', action: null,
  };
}

function sources() {
  return {
    hostId: HOST,
    revision: REV,
    t3: { threads: [], coverage: healthyCoverage(), more: false },
    bindings: [],
    receipts: [],
    hooks: [],
    logs: [],
    sessions: { runIds: [], saved: [], threaded: [], repos: [], repoStreams: [] },
    facts: new Map(),
  };
}

function legacyProgress() {
  return {
    on: true,
    shareWithAgent: false,
    needsCount: 1,
    projects: [{
      id: 'proj-alpha', title: 'Atlas Legacy', goal: '', doneLooksLike: '', latestUpdate: '',
      owner: '', due: '', updated: NOW, finished: false, stale: false, statusOutOfDate: false,
      hasGood: true, needs: [], steps: [],
    }],
  };
}

function legacyWork() {
  return {
    isOn: true,
    hasTasks: true,
    hasAgentTask: true,
    tasks: [{ id: 'work-t1', assignee: 'agent', title: 'Legacy <script>alert(1)</script> task', state: 'doing' }, { id: 'personal', title: 'Passport reminder', agent: 'ask', doneLooksLike: 'Personal' }],
    projects: [{ id: 'work-p1', title: '<svg/onload=x>Adapter', state: 'running' }],
  };
}

function progressUi() {
  return { view: 'rows', openIds: [], showHelp: false, showFolders: false, busy: false, error: null, expandedLists: {}, recentAddedIds: [] };
}

function stateFor({ readModel, legacy, unavailable, ui = {}, serverProgress }) {
  return {
    projectsPage: { readModel, legacy, unavailable, ui },
    progress: progressUi(),
    server: { progress: serverProgress },
    isReadOnly: false,
  };
}

function makeDoors() {
  const person = { name: 'person' };
  return {
    person,
    agents: { name: 'agents' },
    of: (by) => (by === 'person' ? person : { name: 'agents' }),
  };
}

function makeCtx(status = {}) {
  return {
    doors: makeDoors(),
    moduleStatus: async () => status,
    now: () => NOW,
  };
}

async function startRoute(status = {}) {
  const ctx = makeCtx(status);
  const running = await createProjectsPageModule().start(ctx);
  const route = running.routes.find((one) => one.path === '/api/projects/page');
  assert.ok(route, 'expected the projects page route');
  return { route, ctx };
}

function request(port, pathname, { headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// 1 · Server route and denial
// ---------------------------------------------------------------------------

test('the person-door route returns person:true with legacy, projects and unavailable', async () => {
  assert.ok(MODULES.some((module) => module.id === 'projects'), 'projects module is registered');

  const status = { progress: legacyProgress(), work: legacyWork() };
  const { route, ctx } = await startRoute(status);
  assert.equal(route.method, 'GET');
  assert.equal(route.path, '/api/projects/page');
  assert.equal(route.door, 'person');

  const guarded = guardRoute(route, ctx.doors);
  const { body } = await guarded.handle({ by: 'person', body: undefined, query: new URLSearchParams() });

  assert.equal(body.ok, true);
  assert.equal(body.person, true);
  assert.equal(body.projects, null);
  assert.deepEqual(body.unavailable, { projects: true, goalCounts: true, coverage: true });
  assert.equal(body.legacy.progress.projects[0].title, 'Atlas Legacy');
  assert.equal(body.legacy.work.tasks[0].id, 'work-t1');
});

test('an agent is rejected with not_allowed and the denied runtime result is empty and honest', async () => {
  const { route, ctx } = await startRoute();
  const guarded = guardRoute(route, ctx.doors);
  await assert.rejects(
    () => guarded.handle({ by: 'agent', body: undefined, query: new URLSearchParams() }),
    (err) => err instanceof CounterphaseError && err.code === 'not_allowed',
  );

  const denied = runtime({ viewer: { kind: 'agent', agentId: 'A', enabled: true } });
  assert.equal(denied.person, false);
  assert.equal(denied.projects, null);
  assert.deepEqual(denied.unavailable, { projects: true, goalCounts: true, coverage: true });
  assert.deepEqual(denied.legacy.progress.projects, []);
  assert.deepEqual(denied.legacy.work.tasks, []);
});

test('an unauthorised HTTP request to the projects page route returns 403', async (t) => {
  const { route, ctx } = await startRoute();
  const guarded = guardRoute(route, ctx.doors);
  const live = createLiveServer({
    store: {},
    doors: ctx.doors,
    refresher: { isRefreshing: () => false, refresh: async () => {} },
    getFeeds: async () => [],
    modules: {
      getRoutes: (pathname) => (pathname === '/api/projects/page' ? { GET: guarded } : undefined),
      status: () => ({}),
      land: () => false,
      needs: () => [],
      checkSources: () => [],
      decorate: (items) => items,
    },
  });
  const port = await live.listen(0);
  t.after(() => live.close());

  const res = await request(port, '/api/projects/page', { headers: { [SERVER_API.tokenHeader]: live.askToken } });
  assert.equal(res.status, 403);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, false);
  assert.equal(body.code, 'not_allowed');
});

// ---------------------------------------------------------------------------
// 2 · No version-2 snapshot: honest missing states, never invented counts
// ---------------------------------------------------------------------------

test('with no version-2 snapshot the page omits irrelevant warnings and invented counts', () => {
  const result = runtime({ viewer: localPerson(), progress: legacyProgress(), work: legacyWork(), nowMs: NOW });
  assert.equal(result.projects, null);
  assert.equal(result.unavailable.goalCounts, true);

  const { readModel, legacy, unavailable } = adaptRuntime(result, NOW);
  assert.deepEqual(readModel.projects, []);
  assert.equal(unavailable.projects, true);
  assert.equal(unavailable.goalCounts, true);
  assert.equal(unavailable.coverage, true);

  const html = renderProjectsPage(stateFor({
    readModel,
    legacy,
    unavailable,
    serverProgress: { on: false, shareWithAgent: false, needsCount: 0, projects: [] },
  }));

  assert.ok(!html.includes(PAGE_COPY.goalCountsUnavailable), 'goal-counts-missing placeholder hidden');
  assert.ok(!html.includes(PAGE_COPY.coverageMissing), 'coverage-missing placeholder hidden');
  assert.ok(!html.includes('0 of 0'), 'no fabricated zero count');
  assert.ok(!html.includes(SUMMARY_COPY.decisionsHeading), 'no fabricated decisions section');
  assert.ok(!html.includes(SUMMARY_COPY.blockersHeading), 'no fabricated blockers section');
});

// ---------------------------------------------------------------------------
// 3 · Version-2 snapshot: counts, streams, attention, archive controls
// ---------------------------------------------------------------------------

test('with a version-2 snapshot goal counts equal countGoals and streams classify', () => {
  const result = runtime({ viewer: localPerson(), snapshot: v2Snapshot(), sources: sources(), nowMs: NOW });
  assert.equal(result.person, true);
  assert.equal(result.unavailable.projects, false);
  assert.ok(result.projects, 'version-2 projection is present');

  const { readModel } = adaptRuntime(result, NOW);
  const atlas = readModel.projects.find((project) => project.id === 'p1');
  assert.ok(atlas, 'active project p1 is in the read model');

  const count = result.projects.counts.find((entry) => entry.goalId === 'g1');
  assert.ok(count, 'countGoals produced a g1 count');
  assert.equal(count.met, 1);
  assert.equal(count.total, 1);
  assert.equal(atlas.goals[0].progress.completedRequiredSteps, count.met);
  assert.equal(atlas.goals[0].progress.knownRequiredSteps, count.total);
  assert.equal(atlas.goals[0].progress.knownStepsUnknown, false);

  assert.deepEqual(readModel.attention.decisions.map((item) => item.text), ['Pick a database']);
  assert.deepEqual(readModel.attention.blockers.map((item) => item.text), ['Waiting on review']);

  assert.equal(readModel.projects.find((project) => project.id === 'p2').status, 'archived');
});

test('the full page shows decisions first, blockers second, stream Keep active and archive controls', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const result = runtime({
    viewer: localPerson(),
    progress: legacyProgress(),
    work: legacyWork(),
    snapshot: v2Snapshot(),
    sources: sources(),
    nowMs: NOW,
  });
  const { readModel, legacy, unavailable } = adaptRuntime(result, NOW);

  const html = renderProjectsPage(stateFor({
    readModel,
    legacy,
    unavailable,
    ui: { expandedProjectId: 'p1', archiveQuery: '', pendingRestoreId: 'p2' },
    serverProgress: { on: false, shareWithAgent: false, needsCount: 0, projects: [] },
  }));

  const decisionsAt = html.indexOf(SUMMARY_COPY.decisionsHeading);
  const blockersAt = html.indexOf(SUMMARY_COPY.blockersHeading);
  const activeAt = html.indexOf(SUMMARY_COPY.activeProjectsHeading);
  const archiveAt = html.indexOf(ARCHIVE_COPY.archive);

  assert.ok(decisionsAt >= 0, 'decisions heading renders');
  assert.ok(decisionsAt < blockersAt, 'blockers render after decisions');
  assert.ok(blockersAt < activeAt, 'active projects render after blockers');
  assert.ok(activeAt < archiveAt, 'archive renders after active projects');

  assert.ok(html.includes(STREAMS_COPY.keepActive), 'stream Keep active control renders');
  assert.ok(html.includes('data-action="projects-keep-active-toggle"'), 'Keep active is a registered person control');
  assert.ok(html.includes('data-action="projects-archive-search"'), 'archive search control renders');
  assert.ok(html.includes('data-action="projects-archive-restore"'), 'archive restore control renders');
  assert.ok(html.includes('data-confirm'), 'restore confirm bar renders');
  assert.ok(html.includes(ARCHIVE_COPY.undo), 'Undo renders on the restore confirm bar');
});

// ---------------------------------------------------------------------------
// 4 · Legacy rows stay escaped and never join the version-2 model
// ---------------------------------------------------------------------------

test('legacy progress/work rows flow through escaped and never join version-2 records', () => {
  const result = runtime({
    viewer: localPerson(),
    progress: legacyProgress(),
    work: legacyWork(),
    snapshot: v2Snapshot(),
    sources: sources(),
    nowMs: NOW,
  });
  const { readModel, legacy, unavailable } = adaptRuntime(result, NOW);

  const v2Ids = new Set(readModel.projects.map((project) => project.id));
  assert.ok(!v2Ids.has('proj-alpha'), 'legacy progress id never enters the v2 model');
  assert.ok(!v2Ids.has('work-p1'), 'legacy work project id never enters the v2 model');

  const html = renderProjectsPage(stateFor({
    readModel,
    legacy,
    unavailable,
    ui: {},
    serverProgress: legacyProgress(),
  }));

  assert.ok(!html.includes('Passport reminder'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'legacy work task title is escaped');
  assert.ok(html.includes('&lt;svg/onload=x&gt;Adapter'), 'legacy work project title is escaped');
  assert.ok(!html.includes('<script>alert(1)</script>'), 'no raw legacy script output');
  assert.ok(!html.includes('<svg/onload'), 'no raw legacy svg output');
});

// ---------------------------------------------------------------------------
// 5 · Every registered action resolves to a store method
// ---------------------------------------------------------------------------

test('every registered projects action and change resolves to a store method', () => {
  const state = { section: 'progress', server: {}, items: [] };
  const prefs = { get: () => ({}), set: () => {} };
  const core = {
    state,
    own: { activeAdapter: { callFeature: async () => ({}) } },
    isServer: true,
    prefs,
    notify() {},
    actions: {},
  };
  const slice = projectsPageSlice(core, {
    adaptRuntime: (result) => ({ readModel: result?.readModel ?? null, legacy: result?.legacy ?? null, unavailable: result?.unavailable ?? {} }),
  });

  const expectedMethods = [
    'toggleProjectsExpanded',
    'projectsAskStart',
    'toggleProjectsKeepActive',
    'showProjectsPrevious',
    'hideProjectsPrevious',
    'setProjectsArchiveQuery',
    'beginProjectsRestore',
    'cancelProjectsRestore',
    'confirmProjectsRestore',
  ];
  for (const name of expectedMethods) {
    assert.equal(typeof slice[name], 'function', `${name} must exist on the store`);
  }

  for (const [action, run] of Object.entries(projectsPageActions)) {
    assert.equal(typeof run, 'function', `${action} must be a registered function`);
    assert.doesNotThrow(() => run({ store: slice, id: 'p1', el: { dataset: {} }, event: null, root: null }));
  }
  for (const [change, run] of Object.entries(projectsPageChanges)) {
    assert.equal(typeof run, 'function', `${change} must be a registered function`);
    assert.doesNotThrow(() => run({ store: slice, el: { value: '' }, event: null, root: null }));
  }
});

// ---------------------------------------------------------------------------
// 6 · Zero AI calls: rendering never touches fetch
// ---------------------------------------------------------------------------

test('the page renders with fetch disabled (zero AI calls)', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const result = runtime({
    viewer: localPerson(),
    progress: legacyProgress(),
    work: legacyWork(),
    snapshot: v2Snapshot(),
    sources: sources(),
    nowMs: NOW,
  });
  const { readModel, legacy, unavailable } = adaptRuntime(result, NOW);

  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('no fetch');
  };
  try {
    const html = renderProjectsPage(stateFor({
      readModel,
      legacy,
      unavailable,
      ui: { expandedProjectId: 'p1', archiveQuery: '', pendingRestoreId: null },
      serverProgress: legacyProgress(),
    }));
    assert.ok(html.includes('Atlas'), 'version-2 project renders without fetch');
    assert.ok(html.includes(STREAMS_COPY.keepActive), 'stream Keep active renders without fetch');
    assert.ok(html.includes(ARCHIVE_COPY.archive), 'archive renders without fetch');
  } finally {
    if (original === undefined) delete globalThis.fetch;
    else globalThis.fetch = original;
  }
});

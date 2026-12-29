/** Projects page (slice 4) — the Run 5 `adaptRuntime` client adapter. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { runtime } from '../server/modules/projects/runtime.mjs';
import { adaptRuntime, PAGE_COPY } from '../src/places/projects/page.mjs';
import { renderProjectsPage } from '../src/places/projects/views.mjs';
import { classifyStream, createProjectsPageState } from '../src/places/projects/state.mjs';
import { renderStreamsForProject, STREAMS_COPY } from '../src/places/projects/streams-view.mjs';
import { SUMMARY_COPY } from '../src/places/projects/summary-view.mjs';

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

function projectRow() {
  return {
    kind: 'project', id: 'p1', revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    title: 'Atlas', lifecycle: 'active', bindingIds: [], nextDecision: 'Pick a database',
    changedAt: NOW - 2_000_000, evidence: [], proposed: false,
  };
}

function streamRow() {
  return {
    kind: 'stream', id: 'run-1', revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    projectId: 'p1', parentId: null, role: 'builder', goalIds: ['g1'], lifecycle: 'active',
    lastActivityAt: NOW - 60_000, inactiveReason: null, latestUpdate: 'Wiring the adapter',
    next: null, evidence: [], proposed: false,
  };
}

function goalRow() {
  return {
    kind: 'goal', id: 'g1', revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    projectId: 'p1', outcome: 'Ship the app', doneLooksLike: 'It works', required: true,
    targetDay: null, planKnown: true, partial: false, evidence: [], proposed: false,
  };
}

function milestoneRow() {
  return {
    kind: 'milestone', id: 'm1', revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    projectId: 'p1', goalId: 'g1', order: 1, outcome: 'Build the core', doneLooksLike: null,
    required: true, targetDay: null, planKnown: true, evidence: [], proposed: false,
  };
}

function taskRow(id, { milestoneId, goalId, required, state, title, blocker, accepts }) {
  return {
    kind: 'task', id, revision: 1, owner: { type: 'source', id: 'src-a' }, access: access(),
    projectId: 'p1', title, goalId: goalId ?? undefined, milestoneId: milestoneId ?? undefined,
    streamId: 'run-1', state, due: null, blocker: blocker ?? null, required: required === true,
    doneLooksLike: 'Done', accepts: accepts ?? 'confirmed', evidence: [], proposed: false,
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
      projectRow(),
      streamRow(),
      goalRow(),
      milestoneRow(),
      taskRow('t1', { milestoneId: 'm1', goalId: 'g1', required: true, state: 'doing', title: 'Wire the DB', accepts: 'confirmed' }),
      taskRow('t2', { goalId: 'g1', required: false, state: 'doing', title: 'Review the plan', blocker: 'Waiting on review' }),
      evidenceRow('e1', 't1', 'confirmed', { claim: 'Confirmed the DB wiring', personConfirmed: true }),
    ],
    unmatched: [],
    gaps: [],
    scope: { hostId: HOST, revision: REV },
  };
}

function healthyCoverage() {
  return {
    source: 't3', hostId: HOST, revision: REV, configured: true, connected: true,
    lastAttemptAt: NOW, lastSuccessAt: NOW, hasMore: false, truncated: false,
    excluded: 0, gaps: [], error: null, state: 'scanned', action: null,
  };
}

function sources(overrides = {}) {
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
    ...overrides,
  };
}

function legacyProgress() {
  return {
    on: true,
    shareWithAgent: false,
    needsCount: 1,
    projects: [{ id: 'proj-alpha', title: 'Atlas Legacy', goal: '', doneLooksLike: '', latestUpdate: '', owner: '', due: '', updated: NOW, finished: false, stale: false, statusOutOfDate: false, hasGood: true, needs: [], steps: [] }],
  };
}

function legacyWork() {
  return {
    isOn: true,
    hasTasks: true,
    hasAgentTask: true,
    tasks: [{ id: 'work-t1', title: 'Legacy task', state: 'doing' }],
    projects: [{ id: 'work-p1', title: 'Adapter', state: 'running', doneLooksLike: '', latestUpdate: '', due: '', project: '', from: '' }],
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('adaptRuntime turns real runtime/sourceView output into the page read model', () => {
  const result = runtime({
    viewer: localPerson(),
    progress: legacyProgress(),
    work: legacyWork(),
    snapshot: v2Snapshot(),
    sources: sources(),
    nowMs: NOW,
  });

  assert.equal(result.person, true);
  assert.ok(result.projects, 'version-2 projection is present');
  assert.equal(result.unavailable.projects, false);

  const { readModel, legacy, unavailable } = adaptRuntime(result, NOW);

  assert.equal(readModel.projects.length, 1);
  const project = readModel.projects[0];
  assert.equal(project.id, 'p1');
  assert.equal(project.name, 'Atlas');
  assert.equal(project.status, 'active');

  // Authoritative goal counts equal the countGoals output.
  const count = result.projects.counts[0];
  assert.equal(count.goalId, 'g1');
  const progress = project.goals[0].progress;
  assert.equal(progress.completedRequiredSteps, count.met);
  assert.equal(progress.knownRequiredSteps, count.total);
  assert.equal(progress.completedMilestones, count.met);
  assert.equal(progress.knownMilestones, count.total);
  assert.equal(progress.knownStepsUnknown, false);

  // Decisions surface first from the project's own next decision.
  assert.equal(readModel.attention.decisions.length, 1);
  assert.equal(readModel.attention.decisions[0].text, 'Pick a database');
  assert.equal(readModel.attention.decisions[0].projectName, 'Atlas');

  // Blockers come from a running task's blocker, never from completed work.
  assert.deepEqual(readModel.attention.blockers.map((b) => b.text), ['Waiting on review']);
  assert.deepEqual(project.runningTasks.map((t) => t.id), ['t2']);
  assert.equal(project.reportedDoneTasks.length, 0);

  // Legacy is passed through untouched and never joined into the v2 model.
  assert.equal(legacy, result.legacy);
  assert.equal(legacy.progress.projects[0].id, 'proj-alpha');
  assert.equal(legacy.work.tasks[0].id, 'work-t1');
  const v2Ids = readModel.projects.map((p) => p.id);
  assert.ok(!v2Ids.includes('proj-alpha'), 'legacy id must not enter the v2 model');
  assert.ok(!v2Ids.includes('work-p1'), 'work id must not enter the v2 model');

  // Coverage is available and carried as page metadata.
  assert.equal(unavailable.coverage, false);
  assert.equal(readModel.coverage.connected, true);
});

test('streams classify and render checks, blockers, source links and Keep active', () => {
  const result = runtime({
    viewer: localPerson(),
    snapshot: v2Snapshot(),
    sources: sources(),
    nowMs: NOW,
  });
  const { readModel } = adaptRuntime(result, NOW);

  const classification = classifyStream(readModel, 'run-1', NOW);
  assert.equal(classification.state, 'active');
  assert.equal(classification.reason, 'recent');

  const project = readModel.projects[0];
  const html = renderStreamsForProject(project, readModel, createProjectsPageState(), { nowIso: NOW });
  assert.ok(html.includes('run-1'), 'stream row renders');
  assert.ok(html.includes(STREAMS_COPY.keepActive), 'per-stream Keep active toggle renders');
  assert.ok(html.includes('Wire the DB'), 'checks render');
  assert.ok(html.includes('Waiting on review'), 'blockers render');
});

test('renderProjectsPage shows decisions first, blockers second, then the project', () => {
  const result = runtime({
    viewer: localPerson(),
    snapshot: v2Snapshot(),
    sources: sources(),
    nowMs: NOW,
  });
  const { readModel } = adaptRuntime(result, NOW);

  const html = renderProjectsPage(readModel, { nowIso: NOW });
  const decisionsAt = html.indexOf(SUMMARY_COPY.decisionsHeading);
  const blockersAt = html.indexOf(SUMMARY_COPY.blockersHeading);
  const projectAt = html.indexOf('data-project-id="p1"');
  assert.ok(decisionsAt >= 0, 'decisions heading renders');
  assert.ok(blockersAt > decisionsAt, 'blockers render after decisions');
  assert.ok(projectAt > blockersAt, 'project summary renders after attention');
  assert.ok(html.includes('Pick a database'));
  assert.ok(html.includes('Waiting on review'));
  assert.ok(html.includes('Ship the app'));
});

test('no v2 snapshot yields an empty read model with honest unavailable flags', () => {
  const result = runtime({ viewer: localPerson(), progress: legacyProgress(), work: legacyWork(), nowMs: NOW });
  assert.equal(result.projects, null);
  assert.equal(result.unavailable.goalCounts, true);

  const { readModel, legacy, unavailable } = adaptRuntime(result, NOW);
  assert.deepEqual(readModel, {
    projects: [],
    streams: [],
    attention: { decisions: [], blockers: [] },
    unmatchedByProject: {},
  });
  assert.equal(unavailable.projects, true);
  assert.equal(unavailable.goalCounts, true);
  assert.equal(unavailable.coverage, true);

  // Legacy rows remain useful even with no v2 data.
  assert.equal(legacy.progress.projects[0].id, 'proj-alpha');
  assert.equal(legacy.work.tasks[0].id, 'work-t1');

  // No invented zero counts render.
  assert.equal(renderProjectsPage(readModel, { nowIso: NOW }), '');
});

test('a goal with no checklist renders the honest placeholder, not zero counts', () => {
  const snapshot = {
    rows: [projectRow(), streamRow(), goalRow()],
    unmatched: [],
    gaps: [],
    scope: { hostId: HOST, revision: REV },
  };
  const result = runtime({ viewer: localPerson(), snapshot, sources: sources(), nowMs: NOW });
  assert.equal(result.projects.counts[0].unit, 'none');

  const { readModel } = adaptRuntime(result, NOW);
  const progress = readModel.projects[0].goals[0].progress;
  assert.equal(progress.knownStepsUnknown, true);
  assert.equal(progress.knownRequiredSteps, 0);

  const html = renderProjectsPage(readModel, { nowIso: NOW });
  assert.ok(html.includes(SUMMARY_COPY.noChecklistYet), 'shows the no-checklist placeholder');
  assert.ok(!html.includes('0 of 0'), 'never fabricates a zero denominator');
});

test('unavailable goal counts force knownStepsUnknown instead of inventing counts', () => {
  const result = runtime({ viewer: localPerson(), snapshot: v2Snapshot(), sources: sources(), nowMs: NOW });
  const coerced = { ...result, unavailable: { ...result.unavailable, goalCounts: true } };

  const { readModel, unavailable } = adaptRuntime(coerced, NOW);
  assert.equal(unavailable.goalCounts, true);
  const progress = readModel.projects[0].goals[0].progress;
  assert.equal(progress.knownStepsUnknown, true);
  assert.equal(progress.knownRequiredSteps, 0);
  assert.equal(progress.completedRequiredSteps, 0);
});

test('adaptRuntime is pure and never calls fetch', () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('no fetch');
  };
  try {
    const result = runtime({ viewer: localPerson(), snapshot: v2Snapshot(), sources: sources(), nowMs: NOW });
    const { readModel } = adaptRuntime(result, NOW);
    assert.ok(renderProjectsPage(readModel, { nowIso: NOW }).includes('Atlas'));
  } finally {
    if (original === undefined) delete globalThis.fetch;
    else globalThis.fetch = original;
  }
});

test('PAGE_COPY exposes the reviewed Projects labels', () => {
  assert.equal(PAGE_COPY.correctMatch, 'Correct match');
  assert.equal(PAGE_COPY.coverageMissing, 'Project status unavailable');
  assert.equal(PAGE_COPY.goalCountsUnavailable, 'Goal counts unavailable');
});

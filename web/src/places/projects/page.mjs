/**
 * Projects page (slice 4 page) — Run 5 client adapter.
 *
 * `adaptRuntime(runtimeResult, nowIso)` turns the server's version-2 Projects
 * read model (the `runtime`/`sourceView` output) into the page-facing read
 * model produced by `normalizeProjectActivity`. It is synchronous and pure:
 * no network, no model call, no storage mutation and no T3 access.
 *
 * The two read models stay in separate buckets:
 *
 * - Flat legacy progress/work rows are passed through untouched under
 *   `legacy` and are never joined into the version-2 read model.
 * - The version-2 read model is built only from the server's version-2
 *   projection (`projects.inventory`, `projects.counts`, `projects.activity`,
 *   `projects.links`, `projects.unmatched` and `projects.coverage`).
 *
 * Authoritative goal counts come from `projects.counts` (the `countGoals`
 * output). The adapter never invents a denominator: when a goal has no known
 * checklist, or when `unavailable.goalCounts` is true, the goal is marked
 * `knownStepsUnknown: true` so the page shows the honest missing state instead
 * of a fabricated zero count.
 */

import { normalizeProjectActivity } from './model.mjs';

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Placeholders for wording Comms will replace. See PLACEHOLDERS-FOR-COMMS.md. */
export const PAGE_COPY = Object.freeze({
  correctMatch: 'Correct match',
  coverageMissing: 'Project status unavailable',
  goalCountsUnavailable: 'Goal counts unavailable',
});

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function safeId(value) {
  return typeof value === 'string' && value.length > 0 && !DANGEROUS_KEYS.has(value);
}

function text(value) {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function finiteTime(value) {
  return Number.isFinite(value) ? value : null;
}

function emptyReadModel() {
  return { projects: [], streams: [], attention: { decisions: [], blockers: [] }, unmatchedByProject: {} };
}

function cloneCoverage(coverage) {
  return isObjectLike(coverage) ? { ...coverage } : null;
}

/**
 * Maps a version-2 task `state` plus its authoritative `counts` check into the
 * page model's task state. A met check is completed; a reopened check is back
 * to active work; a reported-but-unconfirmed check awaits the person's review.
 */
function mappedTaskState(row, check) {
  if (isObjectLike(check)) {
    if (check.met === true) return 'confirmed';
    if (check.status === 'reopened') return 'running';
    if (check.status === 'reported done, awaiting review') return 'done';
  }
  const state = text(row.state);
  if (state === 'done') return 'done';
  if (state === 'doing') return 'running';
  return 'todo';
}

/**
 * Builds the Run 1 input consumed by `normalizeProjectActivity` from the
 * server's version-2 projection. Nothing is invented here: every record comes
 * from `inventory.rows`, source links from `links`, goal/milestone completion
 * from the authoritative `counts`, archive state from `activity`, and project
 * decisions from the project's own `nextDecision`.
 */
function buildRun1Input(projects) {
  const inventory = isObjectLike(projects?.inventory) ? projects.inventory : {};
  const rows = asArray(inventory.rows);
  const counts = asArray(projects?.counts);
  const links = asArray(projects?.links);
  const activity = asArray(projects?.activity);

  const input = {
    projects: [],
    streams: [],
    goals: [],
    milestones: [],
    tasks: [],
    outputs: [],
    evidence: [],
  };

  // Authoritative check status by task id, and milestone completion from the
  // countGoals checks (a milestone is done only when it has at least one
  // required check and every check is met).
  const checkByTask = new Map();
  const milestoneAgg = new Map();
  for (const count of counts) {
    if (!isObjectLike(count)) continue;
    for (const check of asArray(count.checks)) {
      if (!isObjectLike(check) || !safeId(check.id)) continue;
      checkByTask.set(check.id, check);
      if (safeId(check.milestoneId)) {
        const agg = milestoneAgg.get(check.milestoneId) || { total: 0, met: 0 };
        agg.total += 1;
        if (check.met === true) agg.met += 1;
        milestoneAgg.set(check.milestoneId, agg);
      }
    }
  }

  // Projects archived by the person surface through 2e activity as
  // `state: 'archived'` (reason `project-archived`).
  const archivedProjectIds = new Set();
  for (const entry of activity) {
    if (isObjectLike(entry) && entry.state === 'archived' && safeId(entry.projectId)) {
      archivedProjectIds.add(entry.projectId);
    }
  }

  const goalProject = new Map();
  const milestoneGoal = new Map();
  const taskStream = new Map();
  const projectFirstStream = new Map();

  const outputRows = [];
  const evidenceRows = [];
  const decisionRows = [];

  for (const row of rows) {
    if (!isObjectLike(row) || !safeId(row.id)) continue;
    const kind = row.kind;

    if (kind === 'project') {
      const status = archivedProjectIds.has(row.id) ? 'archived' : text(row.lifecycle);
      input.projects.push({ id: row.id, name: text(row.title) ?? row.id, status });
      if (text(row.nextDecision)) {
        decisionRows.push({ projectId: row.id, text: row.nextDecision, at: finiteTime(row.changedAt) });
      }
    } else if (kind === 'stream') {
      input.streams.push({
        id: row.id,
        projectId: text(row.projectId),
        parentStreamId: text(row.parentId),
        sourceIds: [],
      });
      if (safeId(row.projectId) && !projectFirstStream.has(row.projectId)) {
        projectFirstStream.set(row.projectId, row.id);
      }
      // A stream's own last activity gives it a freshness timestamp without
      // inventing an evidence claim. Only the time and its own update text are
      // used; completion evidence still wins by timestamp.
      const lastActivityAt = finiteTime(row.lastActivityAt);
      if (lastActivityAt !== null) {
        input.evidence.push({
          id: `${row.id}:activity`,
          recordId: row.id,
          streamId: row.id,
          summary: text(row.latestUpdate),
          at: lastActivityAt,
          kind: 'change',
          reopened: false,
          revision: 0,
        });
      }
    } else if (kind === 'goal') {
      input.goals.push({
        id: row.id,
        projectId: text(row.projectId),
        text: text(row.outcome),
        doneLooksLike: text(row.doneLooksLike),
      });
      if (safeId(row.projectId)) goalProject.set(row.id, row.projectId);
    } else if (kind === 'milestone') {
      const agg = milestoneAgg.get(row.id);
      const done = agg ? agg.total > 0 && agg.met === agg.total : false;
      input.milestones.push({
        id: row.id,
        goalId: text(row.goalId),
        projectId: text(row.projectId),
        label: text(row.outcome),
        required: row.required === true,
        done,
      });
      if (safeId(row.goalId)) milestoneGoal.set(row.id, row.goalId);
    } else if (kind === 'task') {
      const streamId = text(row.streamId);
      input.tasks.push({
        id: row.id,
        streamId,
        projectId: text(row.projectId),
        state: mappedTaskState(row, checkByTask.get(row.id)),
        title: text(row.title),
        blocker: text(row.blocker),
      });
      if (safeId(streamId)) taskStream.set(row.id, streamId);
    } else if (kind === 'output') {
      outputRows.push(row);
    } else if (kind === 'evidence') {
      evidenceRows.push(row);
    }
  }

  // Source links: each link row's href becomes a source link on its stream.
  for (const link of links) {
    if (!isObjectLike(link) || !safeId(link.streamId)) continue;
    if (typeof link.href !== 'string' || link.href.length === 0) continue;
    const stream = input.streams.find((entry) => entry.id === link.streamId);
    if (stream && !stream.sourceIds.includes(link.href)) stream.sourceIds.push(link.href);
  }

  // Outputs resolve their stream through the task they belong to.
  for (const row of outputRows) {
    const streamId = safeId(row.taskId) ? (taskStream.get(row.taskId) ?? null) : null;
    input.outputs.push({
      id: row.id,
      streamId,
      taskId: text(row.taskId),
      label: text(row.title),
      done: false,
      confirmed: false,
    });
  }

  // Evidence facts resolve to a stream through their subject (task, milestone
  // or goal) so the page model can attach them to the right project.
  for (const row of evidenceRows) {
    input.evidence.push({
      id: row.id,
      recordId: text(row.subjectId),
      streamId: subjectStream(row.subjectId, taskStream, milestoneGoal, goalProject, projectFirstStream),
      summary: text(row.claim),
      at: finiteTime(row.effectiveAt) ?? finiteTime(row.observedAt),
      kind: 'change',
      reopened: row.level === 'reopen',
      revision: Number.isFinite(row.revision) ? row.revision : 0,
    });
  }

  // Outstanding project decisions surface first, beside the work they hold up.
  for (const decision of decisionRows) {
    input.evidence.push({
      id: `${decision.projectId}:decision`,
      recordId: `${decision.projectId}:decision`,
      streamId: projectFirstStream.get(decision.projectId) ?? null,
      summary: decision.text,
      at: decision.at,
      kind: 'decision',
      reopened: false,
      revision: 0,
    });
  }

  return input;
}

function subjectStream(subjectId, taskStream, milestoneGoal, goalProject, projectFirstStream) {
  if (!safeId(subjectId)) return null;
  if (taskStream.has(subjectId)) return taskStream.get(subjectId);
  const goalId = milestoneGoal.get(subjectId);
  const projectId = goalId ? goalProject.get(goalId) : goalProject.get(subjectId);
  if (safeId(projectId)) return projectFirstStream.get(projectId) ?? null;
  return null;
}

/**
 * Reconciles each goal's page progress with the authoritative `countGoals`
 * output. A goal with a known checklist shows `met of total`; a goal with no
 * checklist, or whose counts are unavailable, is marked `knownStepsUnknown`
 * rather than showing an invented zero denominator.
 */
function applyAuthoritativeCounts(readModel, counts, unavailable) {
  const byGoal = new Map();
  for (const count of asArray(counts)) {
    if (isObjectLike(count) && safeId(count.goalId)) byGoal.set(count.goalId, count);
  }

  for (const project of asArray(readModel?.projects)) {
    for (const goal of asArray(project?.goals)) {
      if (unavailable.goalCounts === true) {
        goal.progress = {
          completedMilestones: 0,
          knownMilestones: 0,
          completedRequiredSteps: 0,
          knownRequiredSteps: 0,
          knownStepsUnknown: true,
        };
        continue;
      }
      const count = byGoal.get(goal.id);
      if (count && typeof count.met === 'number' && typeof count.total === 'number') {
        goal.progress = {
          completedMilestones: count.met,
          knownMilestones: count.total,
          completedRequiredSteps: count.met,
          knownRequiredSteps: count.total,
          knownStepsUnknown: false,
        };
      } else {
        goal.progress = {
          completedMilestones: 0,
          knownMilestones: 0,
          completedRequiredSteps: 0,
          knownRequiredSteps: 0,
          knownStepsUnknown: true,
        };
      }
    }
  }
}

function applyMilestoneChecks(readModel, input, counts) {
  const taskTitles = new Map(input.tasks.map(task => [task.id, task.title]));
  const checksByMilestone = new Map();
  for (const count of asArray(counts)) {
    for (const check of asArray(count?.checks)) {
      if (!safeId(check?.milestoneId) || !taskTitles.has(check.id)) continue;
      if (!checksByMilestone.has(check.milestoneId)) checksByMilestone.set(check.milestoneId, []);
      checksByMilestone.get(check.milestoneId).push({
        title: taskTitles.get(check.id),
        met: check.met === true,
        status: text(check.status),
      });
    }
  }
  const projectByGoal = new Map(input.goals.map(goal => [goal.id, goal.projectId]));
  const projects = new Map(readModel.projects.map(project => [project.id, project]));
  for (const milestone of input.milestones) {
    const project = projects.get(milestone.projectId || projectByGoal.get(milestone.goalId));
    if (!project || !milestone.label) continue;
    project.milestones ??= [];
    project.milestones.push({ title: milestone.label, checks: checksByMilestone.get(milestone.id) || [] });
  }
}

/**
 * @param {object} runtimeResult output of `runtime({ viewer, progress, work, snapshot, sources, nowMs })`
 * @param {string|number} [nowIso] current time (ISO string or epoch milliseconds)
 * @returns {{
 *   readModel: object,
 *   legacy: object | null,
 *   unavailable: { projects: boolean, goalCounts: boolean, coverage: boolean },
 * }}
 */
export function adaptRuntime(runtimeResult, nowIso = new Date().toISOString()) {
  const result = isObjectLike(runtimeResult) ? runtimeResult : {};
  const projects = result.projects;
  const legacy = result.legacy ?? null;

  const missing = projects == null;
  const unavailable = {
    projects: missing || result.unavailable?.projects === true,
    goalCounts: missing || result.unavailable?.goalCounts === true,
    coverage: missing || result.unavailable?.coverage === true,
  };

  if (missing) {
    return { readModel: emptyReadModel(), legacy, unavailable };
  }

  const input = buildRun1Input(projects);
  const readModel = normalizeProjectActivity(input, nowIso);
  applyAuthoritativeCounts(readModel, projects.counts, unavailable);
  applyMilestoneChecks(readModel, input, unavailable.goalCounts ? [] : projects.counts);

  // Page metadata (not part of the Run 1 model): current coverage and the
  // unmatched thread/session keys for the "Correct match" action.
  readModel.coverage = cloneCoverage(projects.coverage);
  readModel.unmatched = asArray(projects.unmatched).filter((key) => typeof key === 'string');

  return { readModel, legacy, unavailable };
}

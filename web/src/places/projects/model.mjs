/**
 * Projects page (slice 4 page) read model.
 *
 * `normalizeProjectActivity(input, nowIso)` reduces normalised local activity
 * data into the page-facing read model. It is a pure, synchronous module: no
 * network, no model call, no storage mutation and no T3 access. It never
 * mutates its inputs.
 *
 * The input is the normalised local activity shape:
 *   { projects, streams, goals, milestones, tasks, outputs, evidence }
 *
 * Interpretation notes kept deliberately small and local:
 * - A goal's "milestones" are its milestone records. A goal's "required steps"
 *   are its milestones flagged `required: true`; the normalised task shape has
 *   no goalId, so tasks are never used for per-goal step progress.
 * - Evidence is deduplicated by stable `recordId` plus `revision`; the highest
 *   revision wins. A reopened evidence entry for a milestone/task id marks that
 *   check as no longer completed (it decrements the completed count).
 * - Cycle-included child streams are omitted from stream models and counts.
 *   They are removed before task/evidence dedupe so a duplicate in a cycle
 *   stream can never suppress a valid record from a visible stream.
 */

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const COMPLETED_TASK_STATES = new Set(['done', 'tested', 'confirmed']);

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeId(value) {
  return typeof value === 'string' && value.length > 0 && !DANGEROUS_KEYS.has(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/** Returns milliseconds for a numeric timestamp or an ISO-ish string, else null. */
function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function revisionOf(evidence) {
  return isObjectLike(evidence) && Number.isFinite(evidence.revision) ? evidence.revision : 0;
}

function blockerText(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function dedupeById(list) {
  const byId = new Map();
  const out = [];
  for (const item of list) {
    if (!isObjectLike(item) || !safeId(item.id)) continue;
    if (byId.has(item.id)) continue;
    byId.set(item.id, item);
    out.push(item);
  }
  return out;
}

/**
 * Evidence is deduplicated by stable recordId plus revision: the highest
 * revision wins and ties keep the first occurrence. Evidence without a stable
 * recordId/id is kept as-is (it cannot be deduplicated).
 */
function dedupeEvidence(list) {
  const byKey = new Map();
  const order = [];
  for (const item of list) {
    if (!isObjectLike(item)) continue;
    const key = safeId(item.recordId) ? item.recordId : safeId(item.id) ? item.id : null;
    if (key === null) {
      order.push({ key: null, item });
      continue;
    }
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, item);
      order.push({ key, item });
    } else if (revisionOf(item) > revisionOf(existing)) {
      byKey.set(key, item);
    }
  }
  return order.map(({ key, item }) => (key === null ? item : byKey.get(key)));
}

/** Returns ids of streams that sit inside a parent cycle. */
function cycleStreamIds(streams) {
  const byId = new Map();
  for (const stream of streams) {
    if (isObjectLike(stream) && safeId(stream.id)) byId.set(stream.id, stream);
  }

  const inCycle = new Set();
  const state = new Map(); // 0 = unvisited, 1 = on the current path, 2 = done
  const visit = (id, stack) => {
    state.set(id, 1);
    const parentId = byId.get(id)?.parentStreamId;
    if (safeId(parentId) && byId.has(parentId)) {
      if (parentId === id) {
        inCycle.add(id);
      } else if (state.get(parentId) === 1) {
        const start = stack.indexOf(parentId);
        for (let i = start; i < stack.length; i += 1) inCycle.add(stack[i]);
      } else if (!state.has(parentId)) {
        stack.push(parentId);
        visit(parentId, stack);
        stack.pop();
      }
    }
    state.set(id, 2);
  };

  for (const stream of streams) {
    if (!isObjectLike(stream) || !safeId(stream.id) || state.has(stream.id)) continue;
    visit(stream.id, [stream.id]);
  }
  return inCycle;
}

function dedupeStrings(list) {
  const out = [];
  const seen = new Set();
  for (const value of asArray(list)) {
    if (typeof value === 'string' && value.length > 0 && !seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

/** The raw `at` of the newest evidence entry in `list`, or null. */
function maxRawAt(list) {
  let best = null;
  let bestMs = -Infinity;
  for (const entry of list) {
    const ms = toMs(entry?.at);
    if (ms !== null && ms > bestMs) {
      bestMs = ms;
      best = entry?.at ?? null;
    }
  }
  return best;
}

function compareByAt(a, b) {
  const aMs = toMs(a?.at);
  const bMs = toMs(b?.at);
  const aSort = aMs === null ? Infinity : aMs;
  const bSort = bMs === null ? Infinity : bMs;
  return aSort - bSort;
}

function isCompletedTask(task) {
  return COMPLETED_TASK_STATES.has(task?.state);
}

/** A task is "running" when its state says so, or when it is blocked (and not finished). */
function isRunningTask(task) {
  if (task?.state === 'running') return true;
  return blockerText(task?.blocker) !== null && !isCompletedTask(task);
}

function nextMilestoneFor(projectMilestones, reopenedIds) {
  const required = projectMilestones.filter((milestone) => milestone.required === true);
  const pool = required.length > 0 ? required : projectMilestones;
  for (const milestone of pool) {
    const completed = milestone.done === true && !reopenedIds.has(milestone.id);
    if (!completed) return { id: milestone.id, label: milestone.label ?? null };
  }
  return null;
}

function latestChangeFor(evidenceList) {
  let best = null;
  let bestMs = -Infinity;
  for (const entry of evidenceList) {
    const ms = toMs(entry?.at);
    if (ms !== null && ms > bestMs) {
      bestMs = ms;
      best = entry;
    }
  }
  if (!best) return null;
  return {
    at: best.at ?? null,
    summary: best.summary ?? null,
    kind: best.reopened === true ? 'reopened' : (best.kind ?? null),
  };
}

function freshnessMinutes(latestChange, nowMs) {
  if (!latestChange) return null;
  const atMs = toMs(latestChange.at);
  if (atMs === null) return null;
  return Math.max(0, Math.round((nowMs - atMs) / 60_000));
}

function buildUnmatched(knownProjectIds, { goals, milestones, tasks, outputs, evidence }, streamById, taskById) {
  const byProject = new Map();
  const add = (projectId, record) => {
    if (!safeId(projectId)) return;
    if (knownProjectIds.has(projectId)) return;
    const list = byProject.get(projectId) || [];
    list.push(record);
    byProject.set(projectId, list);
  };

  for (const goal of goals) add(goal.projectId, goal);
  for (const milestone of milestones) add(milestone.projectId, milestone);
  for (const task of tasks) add(task.projectId, task);
  for (const output of outputs) {
    const task = safeId(output.taskId) ? taskById.get(output.taskId) : undefined;
    add(task?.projectId, output);
  }
  for (const entry of evidence) {
    const stream = safeId(entry.streamId) ? streamById.get(entry.streamId) : undefined;
    add(stream?.projectId, entry);
  }

  const out = {};
  for (const key of [...byProject.keys()].sort()) {
    if (!DANGEROUS_KEYS.has(key)) out[key] = byProject.get(key);
  }
  return out;
}

/**
 * @param {object} [input] normalised local activity data
 * @param {string} [nowIso] current time (ISO string or epoch milliseconds)
 * @returns {object} page-facing read model
 */
export function normalizeProjectActivity(input = {}, nowIso = new Date().toISOString()) {
  const source = isObjectLike(input) ? input : {};

  const projects = dedupeById(asArray(source.projects));
  const goals = dedupeById(asArray(source.goals));
  const milestones = dedupeById(asArray(source.milestones));

  const allStreams = dedupeById(asArray(source.streams));
  const cycleIds = cycleStreamIds(allStreams);
  const streams = allStreams.filter((stream) => !cycleIds.has(stream.id));
  const validStreamIds = new Set(streams.map((stream) => stream.id));

  // Unmatched records keep the whole deduped input; page-facing records remove
  // cycle-included streams BEFORE dedupe so a cycle stream can never suppress
  // a valid record from a visible stream.
  const allTasks = dedupeById(asArray(source.tasks));
  const allOutputs = dedupeById(asArray(source.outputs));
  const allEvidence = dedupeEvidence(asArray(source.evidence));

  const visibleTasks = dedupeById(
    asArray(source.tasks).filter((task) => safeId(task.streamId) && validStreamIds.has(task.streamId)),
  );
  const visibleOutputs = dedupeById(
    asArray(source.outputs).filter((output) => safeId(output.streamId) && validStreamIds.has(output.streamId)),
  );
  const visibleEvidence = dedupeEvidence(
    asArray(source.evidence).filter((entry) => safeId(entry.streamId) && validStreamIds.has(entry.streamId)),
  );

  const nowMs = toMs(nowIso) ?? Date.now();

  const projectById = new Map(projects.map((project) => [project.id, project]));
  const streamById = new Map(streams.map((stream) => [stream.id, stream]));
  const taskById = new Map(allTasks.map((task) => [task.id, task]));
  const knownProjectIds = new Set(projects.map((project) => project.id));

  const reopenedIds = new Set();
  for (const entry of visibleEvidence) {
    if (entry.reopened === true && safeId(entry.recordId)) reopenedIds.add(entry.recordId);
  }

  const evidenceByStream = new Map();
  for (const entry of visibleEvidence) {
    const list = evidenceByStream.get(entry.streamId) || [];
    list.push(entry);
    evidenceByStream.set(entry.streamId, list);
  }

  const projectStreamIds = new Map();
  for (const stream of streams) {
    if (!safeId(stream.projectId)) continue;
    const list = projectStreamIds.get(stream.projectId) || [];
    list.push(stream.id);
    projectStreamIds.set(stream.projectId, list);
  }

  // Stream read model.
  const streamModels = streams.map((stream) => {
    const streamEvidence = evidenceByStream.get(stream.id) || [];
    const streamTasks = visibleTasks.filter((task) => task.streamId === stream.id);
    const streamOutputs = visibleOutputs.filter((output) => output.streamId === stream.id);

    const checks = streamTasks.map((task) => ({
      id: task.id,
      title: task.title ?? null,
      state: task.state ?? null,
      blocker: blockerText(task.blocker),
    }));

    const outputModels = streamOutputs.map((output) => ({
      id: output.id,
      taskId: output.taskId ?? null,
      label: output.label ?? null,
      done: output.done === true,
      confirmed: output.confirmed === true,
    }));

    const taskBlockers = [];
    for (const task of streamTasks) {
      const text = blockerText(task.blocker);
      if (text === null || isCompletedTask(task)) continue;
      taskBlockers.push({ taskId: task.id, text, at: null });
    }
    const evidenceBlockers = [];
    for (const entry of streamEvidence) {
      if (entry.kind !== 'blocker' || entry.reopened === true) continue;
      evidenceBlockers.push({
        taskId: safeId(entry.recordId) ? entry.recordId : null,
        text: entry.summary ?? null,
        at: entry.at ?? null,
      });
    }
    const blockers = dedupeBlockers(taskBlockers, evidenceBlockers);

    return {
      id: stream.id,
      projectId: stream.projectId ?? null,
      latestChangeAt: maxRawAt(streamEvidence),
      checks,
      outputs: outputModels,
      blockers,
      sourceLinks: dedupeStrings(stream.sourceIds),
    };
  });

  // Project read model.
  const projectModels = projects.map((project) => {
    const projectGoals = goals.filter((goal) => goal.projectId === project.id);
    const projectMilestones = milestones.filter((milestone) => milestone.projectId === project.id);
    const projectTasks = visibleTasks.filter((task) => task.projectId === project.id);

    const goalModels = projectGoals.map((goal) => {
      const goalMilestones = milestones.filter((milestone) => milestone.goalId === goal.id);
      const knownMilestones = goalMilestones.length;
      const completedMilestones = goalMilestones.filter(
        (milestone) => milestone.done === true && !reopenedIds.has(milestone.id),
      ).length;

      const requiredMilestones = goalMilestones.filter((milestone) => milestone.required === true);
      const knownRequiredSteps = requiredMilestones.length;
      const completedRequiredSteps = requiredMilestones.filter(
        (milestone) => milestone.done === true && !reopenedIds.has(milestone.id),
      ).length;

      return {
        id: goal.id,
        text: goal.text ?? null,
        progress: {
          completedMilestones,
          knownMilestones,
          completedRequiredSteps,
          knownRequiredSteps,
          knownStepsUnknown: knownMilestones === 0 && knownRequiredSteps === 0,
        },
      };
    });

    const streamIds = projectStreamIds.get(project.id) || [];
    const projectEvidence = [];
    for (const streamId of streamIds) {
      const list = evidenceByStream.get(streamId);
      if (list) projectEvidence.push(...list);
    }

    const runningTasks = [];
    const seenRunning = new Set();
    for (const task of projectTasks) {
      if (!isRunningTask(task) || seenRunning.has(task.id)) continue;
      seenRunning.add(task.id);
      runningTasks.push({
        id: task.id,
        title: task.title ?? null,
        state: task.state ?? null,
        streamId: task.streamId ?? null,
      });
    }

    // Reported-done (state 'done') tasks are finished work still awaiting the
    // person's confirmation. They are kept separate from running tasks so the
    // summary can surface them without inflating running tasks, counts or
    // blockers. Confirmed/tested tasks stay finished and are never listed here.
    const reportedDoneTasks = [];
    const seenReportedDone = new Set();
    for (const task of projectTasks) {
      if (task.state !== 'done' || reopenedIds.has(task.id) || seenReportedDone.has(task.id)) continue;
      seenReportedDone.add(task.id);
      reportedDoneTasks.push({
        id: task.id,
        title: task.title ?? null,
        state: task.state ?? null,
        streamId: task.streamId ?? null,
      });
    }

    const latestChange = latestChangeFor(projectEvidence);

    return {
      id: project.id,
      name: project.name ?? project.id,
      status: project.status ?? null,
      goals: goalModels,
      nextMilestone: nextMilestoneFor(projectMilestones, reopenedIds),
      runningTasks,
      reportedDoneTasks,
      latestChange,
      freshnessMinutes: freshnessMinutes(latestChange, nowMs),
      streamIds,
    };
  });

  const attention = buildAttention(projectById, visibleEvidence, visibleTasks, streamById);

  return {
    projects: projectModels,
    streams: streamModels,
    attention,
    unmatchedByProject: buildUnmatched(
      knownProjectIds,
      { goals, milestones, tasks: allTasks, outputs: allOutputs, evidence: allEvidence },
      streamById,
      taskById,
    ),
  };
}

function dedupeBlockers(taskBlockers, evidenceBlockers) {
  const out = [];
  const seen = new Set();
  for (const blocker of [...taskBlockers, ...evidenceBlockers]) {
    const key = `${blocker.taskId ?? ''}\u0000${blocker.text ?? ''}\u0000${blocker.at ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(blocker);
  }
  return out;
}

function buildAttention(projectById, evidence, tasks, streamById) {
  const projectNameOf = (projectId) => {
    const project = projectById.get(projectId);
    return project ? (project.name ?? project.id) : projectId;
  };
  const projectIdOfEvidence = (entry) => {
    if (!safeId(entry.streamId)) return null;
    const stream = streamById.get(entry.streamId);
    return stream ? stream.projectId : null;
  };

  // Earliest unresolved decision per project; a reopened decision is resolved.
  const decisionsByProject = new Map();
  for (const entry of evidence) {
    if (entry.kind !== 'decision' || entry.reopened === true) continue;
    const projectId = projectIdOfEvidence(entry);
    if (!safeId(projectId) || !projectById.has(projectId)) continue;
    const existing = decisionsByProject.get(projectId);
    if (!existing || compareByAt(entry, existing) < 0) decisionsByProject.set(projectId, entry);
  }
  const decisions = [...decisionsByProject.entries()]
    .map(([projectId, entry]) => ({
      projectId,
      projectName: projectNameOf(projectId),
      text: entry.summary ?? null,
      at: entry.at ?? null,
    }))
    .sort(compareByAt);

  const blockers = [];
  for (const task of tasks) {
    const text = blockerText(task.blocker);
    if (text === null || isCompletedTask(task)) continue;
    if (!safeId(task.projectId) || !projectById.has(task.projectId)) continue;
    blockers.push({
      projectId: task.projectId,
      projectName: projectNameOf(task.projectId),
      text,
      at: null,
      taskId: task.id,
    });
  }

  const evidenceBlockers = [];
  for (const entry of evidence) {
    if (entry.kind !== 'blocker' || entry.reopened === true) continue;
    const projectId = projectIdOfEvidence(entry);
    if (!safeId(projectId) || !projectById.has(projectId)) continue;
    evidenceBlockers.push({
      projectId,
      projectName: projectNameOf(projectId),
      text: entry.summary ?? null,
      at: entry.at ?? null,
      taskId: safeId(entry.recordId) ? entry.recordId : null,
    });
  }
  evidenceBlockers.sort(compareByAt);
  blockers.push(...evidenceBlockers);

  return { decisions, blockers };
}

/**
 * Splits the read model's attention into decisions and blockers arrays,
 * preserving their read order for rendering. It never renders text itself.
 *
 * @param {object} readModel output of `normalizeProjectActivity`
 * @returns {{ decisions: object[], blockers: object[] }}
 */
export function splitAttention(readModel) {
  const attention = isObjectLike(readModel) && isObjectLike(readModel.attention) ? readModel.attention : {};
  return {
    decisions: Array.isArray(attention.decisions) ? [...attention.decisions] : [],
    blockers: Array.isArray(attention.blockers) ? [...attention.blockers] : [],
  };
}

/**
 * Returns the page summary for one project: its read-model entry with
 * `freshnessMinutes` recomputed against `nowIso`, or null when unknown.
 *
 * @param {object} readModel output of `normalizeProjectActivity`
 * @param {string} projectId
 * @param {string} [nowIso]
 * @returns {object | null}
 */
export function summaryForProject(readModel, projectId, nowIso = new Date().toISOString()) {
  if (!isObjectLike(readModel) || !safeId(projectId)) return null;
  const projects = Array.isArray(readModel.projects) ? readModel.projects : [];
  const project = projects.find((entry) => isObjectLike(entry) && entry.id === projectId);
  if (!project) return null;
  const nowMs = toMs(nowIso) ?? Date.now();
  return { ...project, freshnessMinutes: freshnessMinutes(project.latestChange, nowMs) };
}

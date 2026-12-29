/**
 * 2d · Evidence counts by goal.
 *
 * Pure synchronous arithmetic over the authorised unpaged working set from
 * 2c `visibleRows(snapshot, viewer)`. It also accepts validated 2a rows
 * directly. This module performs no I/O, never mutates its inputs, and never
 * returns raw evidence text (`claim`), source keys, digests, access or owners.
 */

const SAFE_REASON = /^[A-Z][A-Z0-9_]*$/;

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compareIds(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function orderOf(value) {
  return Number.isFinite(value) ? value : 0;
}

function isProposed(row) {
  return row.proposed === true;
}

function isRequired(row) {
  return row.required === true;
}

function isReopen(evidence) {
  return evidence.level === 'reopen';
}

function safeReasonCode(value) {
  return typeof value === 'string' && SAFE_REASON.test(value) ? value : null;
}

function compareMilestones(a, b) {
  const aOrder = orderOf(a.order);
  const bOrder = orderOf(b.order);
  if (aOrder !== bOrder) return aOrder - bOrder;
  return compareIds(a.id, b.id);
}

function compareEvidence(a, b) {
  const aEffective = orderOf(a.effectiveAt);
  const bEffective = orderOf(b.effectiveAt);
  if (aEffective !== bEffective) return aEffective - bEffective;

  const aRevision = orderOf(a.revision);
  const bRevision = orderOf(b.revision);
  if (aRevision !== bRevision) return aRevision - bRevision;

  // On identical effectiveAt + revision, non-reopen rows sort before reopen
  // rows so the reopen is processed last and wins the tie.
  const aReopen = isReopen(a);
  const bReopen = isReopen(b);
  if (aReopen !== bReopen) return aReopen ? 1 : -1;

  return compareIds(a.id, b.id);
}

function indexEvidence(rows) {
  // Estimates never count as completion, so they are not permitted evidence.
  // Among permitted rows, deduplicate by evidence id: the first occurrence wins.
  const permittedById = new Map();
  for (const row of rows) {
    if (!isObjectLike(row) || row.kind !== 'evidence') continue;
    if (typeof row.id !== 'string' || row.id.length === 0) continue;
    if (row.level === 'estimate') continue;
    if (!permittedById.has(row.id)) permittedById.set(row.id, row);
  }
  return permittedById;
}

function groupEvidence(permittedById) {
  const bySubject = new Map();
  for (const evidence of permittedById.values()) {
    if (typeof evidence.subjectId !== 'string' || evidence.subjectId.length === 0) continue;
    if (!bySubject.has(evidence.subjectId)) bySubject.set(evidence.subjectId, []);
    bySubject.get(evidence.subjectId).push(evidence);
  }
  for (const group of bySubject.values()) group.sort(compareEvidence);
  return bySubject;
}

function evaluateCheck(evidenceRows, permittedById) {
  const flags = { reported: false, tested: false, confirmed: false };
  let reasonCode = null;
  if (!evidenceRows) return { ...flags, reasonCode };

  for (const evidence of evidenceRows) {
    if (isReopen(evidence)) {
      flags.reported = false;
      flags.tested = false;
      flags.confirmed = false;
      reasonCode = safeReasonCode(evidence.reasonCode);
      continue;
    }

    if (evidence.level === 'reported') flags.reported = true;

    if (evidence.level === 'tested') {
      const resultId = evidence.resultId;
      if (typeof resultId === 'string' && resultId.length > 0) {
        const result = permittedById.get(resultId);
        if (result && result.projectId === evidence.projectId && result.resultPassed === true) {
          flags.tested = true;
        }
      } else if (evidence.resultPassed === true) {
        flags.tested = true;
      }
    }

    if (evidence.personConfirmed === true) flags.confirmed = true;
  }

  return { reported: flags.reported, tested: flags.tested, confirmed: flags.confirmed, reasonCode };
}

function isMet(accepts, flags) {
  if (accepts === 'reported') return flags.reported || flags.tested || flags.confirmed;
  if (accepts === 'tested') return flags.tested || flags.confirmed;
  if (accepts === 'confirmed') return flags.confirmed;
  return false;
}

function statusFor(accepts, flags, met, reasonCode) {
  if (met) return 'met';
  const awaiting = accepts === 'confirmed' ? flags.tested && !met : flags.reported && !met;
  if (awaiting) return 'reported done, awaiting review';
  if (reasonCode !== null) return 'reopened';
  return 'pending';
}

function makeCheck(task, subjectGroups, permittedById) {
  const flags = evaluateCheck(subjectGroups.get(task.id), permittedById);
  const accepts = task.accepts;
  const met = isMet(accepts, flags);

  const check = { id: task.id };
  if (typeof task.milestoneId === 'string') check.milestoneId = task.milestoneId;
  check.accepts = accepts;
  check.reported = flags.reported;
  check.tested = flags.tested;
  check.confirmed = flags.confirmed;
  check.met = met;
  check.status = statusFor(accepts, flags, met, flags.reasonCode);
  check.reasonCode = flags.reasonCode;
  return check;
}

function collectRows(rows) {
  const goals = new Map();
  const milestones = new Map();
  const tasks = new Map();
  for (const row of rows) {
    if (!isObjectLike(row)) continue;
    if (row.kind === 'goal') {
      if (isProposed(row)) continue;
      if (typeof row.id !== 'string' || row.id.length === 0) continue;
      if (!goals.has(row.id)) goals.set(row.id, row);
    } else if (row.kind === 'milestone') {
      if (typeof row.id !== 'string' || row.id.length === 0) continue;
      if (!milestones.has(row.id)) milestones.set(row.id, row);
    } else if (row.kind === 'task') {
      if (typeof row.id !== 'string' || row.id.length === 0) continue;
      if (!tasks.has(row.id)) tasks.set(row.id, row);
    }
  }
  return { goals, milestones, tasks };
}

function computeGoal(goal, milestoneRows, taskRows, subjectGroups, permittedById) {
  const requiredMilestones = [];
  for (const milestone of milestoneRows) {
    if (milestone.goalId !== goal.id) continue;
    if (isProposed(milestone)) continue;
    if (!isRequired(milestone)) continue;
    requiredMilestones.push(milestone);
  }
  requiredMilestones.sort(compareMilestones);

  const requiredGoalTasks = [];
  for (const task of taskRows) {
    if (task.goalId !== goal.id) continue;
    if (isProposed(task)) continue;
    if (!isRequired(task)) continue;
    requiredGoalTasks.push(task);
  }
  requiredGoalTasks.sort((a, b) => compareIds(a.id, b.id));

  const planKnown = goal.planKnown === true;

  if (planKnown && requiredMilestones.length > 0) {
    const milestoneIds = new Set(requiredMilestones.map((milestone) => milestone.id));
    const milestoneById = new Map(requiredMilestones.map((milestone) => [milestone.id, milestone]));

    const checks = [];
    for (const task of taskRows) {
      if (typeof task.milestoneId !== 'string') continue;
      if (!milestoneIds.has(task.milestoneId)) continue;
      if (isProposed(task)) continue;
      if (!isRequired(task)) continue;
      checks.push(makeCheck(task, subjectGroups, permittedById));
    }
    checks.sort((a, b) => {
      const byMilestone = compareMilestones(milestoneById.get(a.milestoneId), milestoneById.get(b.milestoneId));
      if (byMilestone !== 0) return byMilestone;
      return compareIds(a.id, b.id);
    });

    let met = 0;
    for (const milestone of requiredMilestones) {
      if (milestone.planKnown !== true) continue;
      const ownChecks = checks.filter((check) => check.milestoneId === milestone.id);
      // Empty criteria never pass vacuously: at least one required check must exist.
      if (ownChecks.length > 0 && ownChecks.every((check) => check.met)) met += 1;
    }

    return {
      goalId: goal.id,
      unit: 'milestones',
      met,
      total: requiredMilestones.length,
      label: `${met} of ${requiredMilestones.length} milestones`,
      partial: Boolean(goal.partial || requiredMilestones.some((milestone) => milestone.planKnown !== true)),
      checks,
    };
  }

  if (planKnown && requiredGoalTasks.length > 0) {
    const checks = requiredGoalTasks.map((task) => makeCheck(task, subjectGroups, permittedById));
    const met = checks.filter((check) => check.met).length;
    return {
      goalId: goal.id,
      unit: 'tasks',
      met,
      total: requiredGoalTasks.length,
      label: `${met} of ${requiredGoalTasks.length} tasks`,
      partial: Boolean(goal.partial),
      checks,
    };
  }

  return {
    goalId: goal.id,
    unit: 'none',
    met: null,
    total: null,
    label: 'No checklist yet',
    partial: Boolean(goal.partial),
    checks: [],
  };
}

/**
 * @param {unknown} visibleRows authorised unpaged working set from 2c
 * @returns {{ goalId: string, unit: string, met: number | null, total: number | null,
 *   label: string, partial: boolean, checks: object[] }[]}
 */
export function countGoals(visibleRows) {
  const rows = Array.isArray(visibleRows) ? visibleRows : [];
  const permittedById = indexEvidence(rows);
  const subjectGroups = groupEvidence(permittedById);
  const { goals, milestones, tasks } = collectRows(rows);

  const milestoneRows = [...milestones.values()];
  const taskRows = [...tasks.values()];

  const out = [];
  for (const goal of goals.values()) {
    out.push(computeGoal(goal, milestoneRows, taskRows, subjectGroups, permittedById));
  }
  out.sort((a, b) => compareIds(a.goalId, b.goalId));
  return out;
}

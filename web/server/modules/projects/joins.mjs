/**
 * Joins slice-1 workspace entries, public STATUS fixtures, and Markdown task
 * lists into validated 2a records. Everything here is synthetic in-memory
 * data; this module performs no I/O.
 */
import { Buffer } from 'node:buffer';

import { readList, plainLine } from '../work/markdown-list.mjs';
import { isDate, parseStatus } from '../progress/format.mjs';
import { MAX } from '../work/read.mjs';
import { sourceId, validateRecords } from './records.mjs';

const MAX_TEXT_BYTES = 200_000;
const OP_ID = /^[A-Za-z0-9_-]{1,80}$/;
const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

const STATUS_TO_TASK = Object.freeze({
  todo: 'todo',
  now: 'doing',
  waiting: 'waiting',
  done: 'done',
  tested: 'done',
  confirmed: 'done',
});

const LIST_TO_TASK = Object.freeze({
  todo: 'todo',
  waiting: 'waiting',
  done: 'done',
});

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function isDismissed(value) {
  return isObjectLike(value) && value.dismissed === true;
}

function safeToken(value) {
  return typeof value === 'string' && SAFE_TOKEN.test(value) ? value : null;
}

function safeSourceKey(doc) {
  return isObjectLike(doc) ? safeToken(doc.sourceKey) : null;
}

function buildGap(code, extras = {}) {
  const gap = { code };
  for (const key of Object.keys(extras)) {
    if (key === 'code') continue;
    const value = extras[key];
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) gap[key] = value;
    else if (typeof value === 'string' && SAFE_TOKEN.test(value)) gap[key] = value;
  }
  return gap;
}

function copyRow(row) {
  const out = { ...row };
  for (const key of Object.keys(out)) {
    const val = out[key];
    if (Array.isArray(val)) out[key] = [...val];
    else if (isObjectLike(val)) out[key] = copyRow(val);
  }
  return out;
}

function normalizeBindings(bindings) {
  if (bindings instanceof Map) return bindings;
  const map = new Map();
  if (isObjectLike(bindings)) {
    for (const key of Object.keys(bindings)) map.set(key, bindings[key]);
  }
  return map;
}

function readDocumentAccess(access) {
  if (!isObjectLike(access)) return { ok: false };
  if (typeof access.person !== 'boolean' || typeof access.brief !== 'boolean' || !Array.isArray(access.agentIds)) {
    return { ok: false };
  }
  const agentIds = [];
  for (const id of access.agentIds) {
    if (typeof id !== 'string' || !OP_ID.test(id)) return { ok: false };
    agentIds.push(id);
  }
  const permitted = access.person === true || access.brief === true || agentIds.length > 0;
  return { ok: true, permitted, access: { person: access.person, agentIds, brief: access.brief } };
}

function documentBasics(doc) {
  if (!isObjectLike(doc)) return { ok: false };
  if (typeof doc.sourceKey !== 'string' || doc.sourceKey.length === 0) return { ok: false };
  if (typeof doc.namespace !== 'string' || doc.namespace.length === 0 || doc.namespace.length > MAX.name) return { ok: false };
  if (typeof doc.ownerId !== 'string' || !OP_ID.test(doc.ownerId)) return { ok: false };
  if (doc.kind !== 'status' && doc.kind !== 'list') return { ok: false };
  if (typeof doc.digest !== 'string' || doc.digest.length === 0 || doc.digest.length > MAX.link) return { ok: false };
  if (!Number.isSafeInteger(doc.observedAt) || doc.observedAt < 0) return { ok: false };
  return { ok: true, sourceKey: doc.sourceKey, namespace: doc.namespace, ownerId: doc.ownerId, kind: doc.kind };
}

function lineKeyAt(lineKeys, line) {
  if (lineKeys instanceof Map) {
    if (lineKeys.has(line)) return lineKeys.get(line);
    if (lineKeys.has(String(line))) return lineKeys.get(String(line));
    return null;
  }
  if (!isObjectLike(lineKeys)) return null;
  if (hasOwn(lineKeys, line)) return typeof lineKeys[line] === 'string' ? lineKeys[line] : null;
  if (hasOwn(lineKeys, String(line))) return typeof lineKeys[String(line)] === 'string' ? lineKeys[String(line)] : null;
  return null;
}

function hasUnclosedComment(text) {
  const open = text.lastIndexOf('<!--');
  return open !== -1 && text.indexOf('-->', open) === -1;
}

function ownerFor(doc) {
  return { type: 'source', id: doc.ownerId };
}

/**
 * @param {{ projects?: unknown, entries?: unknown, documents?: unknown, bindings?: unknown }} input
 * @returns {{ rows: any[], unmatched: string[], gaps: any[] }}
 */
export function joinFixtures({ projects = [], entries = [], documents = [], bindings = new Map() } = {}) {
  const projectList = Array.isArray(projects) ? projects : [];
  const entryList = Array.isArray(entries) ? entries : [];
  const documentList = Array.isArray(documents) ? documents : [];
  const bindingMap = normalizeBindings(bindings);

  const working = new Map();
  const gaps = [];
  const gapSet = new Set();
  const unmatchedSet = new Set();
  const statusAttempted = new Set();
  const projectIdSet = new Set();
  const bindingProjects = new Map();

  const addWorking = (row) => {
    if (!working.has(row.id)) working.set(row.id, row);
    return working.get(row.id);
  };
  const pushGap = (code, extras = {}) => {
    const gap = buildGap(code, extras);
    const key = JSON.stringify(gap);
    if (!gapSet.has(key)) {
      gapSet.add(key);
      gaps.push(gap);
    }
  };
  const addUnmatched = (doc) => {
    const key = safeSourceKey(doc);
    if (key !== null) unmatchedSet.add(key);
  };

  for (const row of projectList) {
    if (!isObjectLike(row) || typeof row.id !== 'string' || row.id.length === 0) continue;
    const copy = copyRow(row);
    addWorking(copy);
    if (copy.kind === 'project') {
      projectIdSet.add(copy.id);
      if (Array.isArray(copy.bindingIds)) {
        for (const bindingId of copy.bindingIds) {
          if (typeof bindingId !== 'string' || bindingId.length === 0) continue;
          if (!bindingProjects.has(bindingId)) bindingProjects.set(bindingId, new Set());
          bindingProjects.get(bindingId).add(copy.id);
        }
      }
    }
  }

  const byTarget = new Map();
  for (const entry of entryList) {
    if (!isObjectLike(entry)) continue;
    const target = typeof entry.targetKey === 'string' && entry.targetKey
      ? entry.targetKey
      : (typeof entry.sourceKey === 'string' ? entry.sourceKey : null);
    if (!target) continue;
    let ids = byTarget.get(target);
    if (!ids) {
      ids = new Set();
      byTarget.set(target, ids);
    }
    if (typeof entry.bindingId === 'string' && entry.bindingId) ids.add(entry.bindingId);
  }
  const canonicalByTarget = new Map();
  for (const [target, ids] of byTarget) canonicalByTarget.set(target, ids.size === 1 ? [...ids][0] : null);

  const isPermittedProject = (projectId) => {
    if (!projectId || !projectIdSet.has(projectId)) return false;
    const proj = working.get(projectId);
    if (!proj || proj.kind !== 'project') return false;
    const check = readDocumentAccess(proj.access);
    return check.ok && check.permitted;
  };

  const resolveProject = (doc) => {
    const sourceBinding = bindingMap.get(doc.sourceKey);
    if (isDismissed(sourceBinding)) return { dismissed: true };
    if (isObjectLike(sourceBinding) && typeof sourceBinding.projectId === 'string' && sourceBinding.projectId) {
      return isPermittedProject(sourceBinding.projectId) ? { projectId: sourceBinding.projectId } : { denied: true };
    }
    if (typeof doc.projectId === 'string' && doc.projectId) {
      return isPermittedProject(doc.projectId) ? { projectId: doc.projectId } : { denied: true };
    }
    const bindingId = (typeof doc.bindingId === 'string' && doc.bindingId)
      || canonicalByTarget.get(doc.sourceKey)
      || null;
    if (bindingId) {
      const ids = bindingProjects.get(bindingId);
      if (ids && ids.size === 1) {
        const only = [...ids][0];
        return isPermittedProject(only) ? { projectId: only } : { denied: true };
      }
      if (ids && ids.size > 1) return { ambiguous: true };
    }
    return { unmatched: true };
  };

  const makeEvidence = (doc, access, projectId, subjectId, title, lineKey, evidenceId) => ({
    kind: 'evidence',
    id: evidenceId,
    revision: 1,
    owner: ownerFor(doc),
    access,
    projectId,
    namespace: doc.namespace,
    sourceKey: lineKey,
    digest: doc.digest,
    observedAt: doc.observedAt,
    effectiveAt: doc.observedAt,
    subjectId,
    claim: plainLine(title, MAX.line),
    level: 'reported',
  });

  const processStatus = (doc, access, projectId) => {
    statusAttempted.add(projectId);
    let parsed;
    try {
      parsed = parseStatus(doc.text);
    } catch {
      pushGap('malformed', { sourceKey: safeSourceKey(doc) });
      return;
    }
    if (parsed.problems.length > 0) {
      pushGap('malformed', { sourceKey: safeSourceKey(doc) });
      return;
    }

    const sourceBinding = bindingMap.get(doc.sourceKey);
    let goalId = sourceId(doc.namespace, doc.ownerId, 'goal', doc.sourceKey);
    if (isObjectLike(sourceBinding) && typeof sourceBinding.goalId === 'string' && sourceBinding.goalId) {
      goalId = sourceBinding.goalId;
    }
    let goalRow = null;
    if (parsed.goal) {
      const outcome = plainLine(parsed.goal, MAX.line);
      if (outcome) {
        goalRow = {
          kind: 'goal',
          id: goalId,
          revision: 1,
          owner: ownerFor(doc),
          access,
          projectId,
          outcome,
          planKnown: false,
        };
        addWorking(goalRow);
      }
    }

    for (const step of parsed.steps) {
      const lineKey = lineKeyAt(doc.lineKeys, step.line);
      if (!lineKey) {
        pushGap('key-missing', { sourceKey: safeSourceKey(doc) });
        continue;
      }
      const lineBinding = bindingMap.get(lineKey);
      const stepSourceBinding = bindingMap.get(doc.sourceKey);
      if (isDismissed(lineBinding) || isDismissed(stepSourceBinding)) continue;
      const taskBinding = isObjectLike(lineBinding) ? lineBinding : (isObjectLike(stepSourceBinding) ? stepSourceBinding : null);
      const taskId = taskBinding && typeof taskBinding.taskId === 'string' && taskBinding.taskId
        ? taskBinding.taskId
        : sourceId(doc.namespace, doc.ownerId, 'task', lineKey);
      const stepGoalId = (taskBinding && typeof taskBinding.goalId === 'string' && taskBinding.goalId)
        ? taskBinding.goalId
        : (goalRow ? goalId : null);
      if (!stepGoalId) {
        pushGap('goal-missing', { sourceKey: safeSourceKey(doc) });
        continue;
      }
      const title = plainLine(step.title, MAX.title);
      if (!title) continue;
      const state = STATUS_TO_TASK[step.state] || 'todo';
      const due = step.due && isDate(step.due) ? step.due : null;
      const evidenceId = sourceId(doc.namespace, doc.ownerId, 'evidence', lineKey);

      let taskRow = working.get(taskId);
      if (!taskRow) {
        taskRow = {
          kind: 'task',
          id: taskId,
          revision: 1,
          owner: ownerFor(doc),
          access,
          projectId,
          title,
          goalId: stepGoalId,
          state,
          accepts: 'reported',
          evidence: [],
          ...(due ? { due } : {}),
        };
        addWorking(taskRow);
      } else if (!Array.isArray(taskRow.evidence)) {
        taskRow.evidence = [];
      }
      if (!taskRow.evidence.includes(evidenceId)) taskRow.evidence.push(evidenceId);
      addWorking(makeEvidence(doc, access, projectId, taskId, title, lineKey, evidenceId));
    }
  };

  const processList = (doc, access, docProjectId) => {
    let list;
    try {
      list = readList(doc.text, {});
    } catch {
      pushGap('malformed', { sourceKey: safeSourceKey(doc) });
      return;
    }
    if (list.isTooLong) {
      pushGap('list-too-long', { sourceKey: safeSourceKey(doc) });
      return;
    }

    for (const task of list.tasks) {
      if (task.isPrivate) continue;
      const lineKey = lineKeyAt(doc.lineKeys, task.line + 1);
      if (!lineKey) {
        pushGap('key-missing', { sourceKey: safeSourceKey(doc) });
        continue;
      }
      const lineBinding = bindingMap.get(lineKey);
      const sourceBinding = bindingMap.get(doc.sourceKey);
      if (isDismissed(lineBinding) || isDismissed(sourceBinding)) continue;
      const taskBinding = isObjectLike(lineBinding) ? lineBinding : (isObjectLike(sourceBinding) ? sourceBinding : null);
      const projectId = (taskBinding && typeof taskBinding.projectId === 'string' && taskBinding.projectId) || docProjectId;
      if (!projectId || !isPermittedProject(projectId)) {
        addUnmatched(doc);
        pushGap('task-unbound', { sourceKey: safeSourceKey(doc) });
        continue;
      }

      const boundTaskId = taskBinding && typeof taskBinding.taskId === 'string' && taskBinding.taskId
        ? taskBinding.taskId
        : null;
      if (boundTaskId) {
        const existing = working.get(boundTaskId);
        if (!existing || existing.kind !== 'task' || existing.projectId !== projectId) {
          pushGap('task-missing', { sourceKey: safeSourceKey(doc) });
          continue;
        }
        const evidenceId = sourceId(doc.namespace, doc.ownerId, 'evidence', lineKey);
        if (!Array.isArray(existing.evidence)) existing.evidence = [];
        if (!existing.evidence.includes(evidenceId)) existing.evidence.push(evidenceId);
        addWorking(makeEvidence(doc, access, projectId, boundTaskId, task.title, lineKey, evidenceId));
        continue;
      }

      const goalId = (taskBinding && typeof taskBinding.goalId === 'string' && taskBinding.goalId)
        || (typeof doc.goalId === 'string' && doc.goalId)
        || null;
      const milestoneId = (taskBinding && typeof taskBinding.milestoneId === 'string' && taskBinding.milestoneId)
        || (typeof doc.milestoneId === 'string' && doc.milestoneId)
        || null;
      if (goalId && milestoneId) {
        addUnmatched(doc);
        pushGap('task-ambiguous', { sourceKey: safeSourceKey(doc) });
        continue;
      }
      if (!goalId && !milestoneId) {
        addUnmatched(doc);
        pushGap('task-unbound', { sourceKey: safeSourceKey(doc) });
        continue;
      }

      const taskId = sourceId(doc.namespace, doc.ownerId, 'task', lineKey);
      const state = LIST_TO_TASK[task.state] || 'todo';
      const due = task.due || null;
      const evidenceId = sourceId(doc.namespace, doc.ownerId, 'evidence', lineKey);
      const taskRow = {
        kind: 'task',
        id: taskId,
        revision: 1,
        owner: ownerFor(doc),
        access,
        projectId,
        title: task.title,
        state,
        accepts: 'reported',
        evidence: [evidenceId],
        ...(goalId ? { goalId } : { milestoneId }),
        ...(due ? { due } : {}),
      };
      addWorking(taskRow);
      addWorking(makeEvidence(doc, access, projectId, taskId, task.title, lineKey, evidenceId));
    }
  };

  const dispatch = (doc) => {
    const basics = documentBasics(doc);
    if (!basics.ok) {
      pushGap('invalid-document', { sourceKey: safeSourceKey(doc) });
      return;
    }
    // Grant first: a denied document's text getter may throw and must never run.
    if (doc.scope !== 'public') {
      pushGap('scope-denied', { sourceKey: safeSourceKey(doc) });
      return;
    }
    const accessCheck = readDocumentAccess(doc.access);
    if (!accessCheck.ok || !accessCheck.permitted) {
      pushGap('access-denied', { sourceKey: safeSourceKey(doc) });
      return;
    }

    let text;
    try {
      text = doc.text;
    } catch {
      pushGap('text-unavailable', { sourceKey: safeSourceKey(doc) });
      return;
    }
    if (typeof text !== 'string') {
      pushGap('invalid-text', { sourceKey: safeSourceKey(doc) });
      return;
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) {
      pushGap('oversize', { sourceKey: safeSourceKey(doc) });
      return;
    }
    if (hasUnclosedComment(text)) {
      pushGap('unclosed-comment', { sourceKey: safeSourceKey(doc) });
      return;
    }

    const resolved = resolveProject(doc);
    if (resolved.dismissed) return;
    if (resolved.denied) {
      pushGap('access-denied', { sourceKey: safeSourceKey(doc) });
      return;
    }
    if (resolved.ambiguous) {
      addUnmatched(doc);
      pushGap('binding-ambiguous', { sourceKey: safeSourceKey(doc) });
      return;
    }
    if (basics.kind === 'status') {
      if (!resolved.projectId) {
        addUnmatched(doc);
        return;
      }
      processStatus(doc, accessCheck.access, resolved.projectId);
    } else {
      processList(doc, accessCheck.access, resolved.projectId || null);
    }
  };

  // Status first, so a shared task keeps its source owner when a list row joins it later.
  for (const doc of documentList) {
    if (isObjectLike(doc) && doc.kind === 'status') dispatch(doc);
  }
  for (const doc of documentList) {
    if (isObjectLike(doc) && doc.kind === 'list') dispatch(doc);
  }
  for (const doc of documentList) {
    if (!isObjectLike(doc) || (doc.kind !== 'status' && doc.kind !== 'list')) dispatch(doc);
  }

  for (const projectId of projectIdSet) {
    if (!statusAttempted.has(projectId)) pushGap('status-missing', { projectId });
  }

  const validation = validateRecords([...working.values()]);
  if (!validation.ok) {
    pushGap(validation.code, {});
    return { rows: [], unmatched: [...unmatchedSet], gaps };
  }
  return { rows: validation.rows, unmatched: [...unmatchedSet], gaps };
}

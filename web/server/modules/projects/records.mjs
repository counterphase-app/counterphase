import { createHash } from 'node:crypto';

import { MAX, PROJECT_STATES, TASK_STATES } from '../work/read.mjs';

export const E_INVALID = 'E_INVALID';
export const E_DUPLICATE = 'E_DUPLICATE';
export const E_REFERENCE = 'E_REFERENCE';
export const E_CYCLE = 'E_CYCLE';
export const E_SOURCE_ID = 'E_SOURCE_ID';

const KIND_NAMES = Object.freeze([
  'project',
  'stream',
  'goal',
  'milestone',
  'task',
  'output',
  'evidence',
]);

const OWNER_TYPES = Object.freeze(['source', 'agent']);
const ACCEPT_STATES = Object.freeze(['reported', 'tested', 'confirmed']);

const OP_ID = /^[A-Za-z0-9_-]{1,80}$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const CODE_STRING = /^[A-Z][A-Z0-9_]*$/;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const COMMON_FIELDS = Object.freeze(['kind', 'id', 'revision', 'owner', 'access']);

const KIND_FIELDS = Object.freeze({
  project: Object.freeze([
    'title',
    'lifecycle',
    'bindingIds',
    'nextDecision',
    'changedAt',
    'evidence',
    'proposed',
  ]),
  stream: Object.freeze([
    'projectId',
    'parentId',
    'role',
    'goalIds',
    'lifecycle',
    'lastActivityAt',
    'inactiveReason',
    'latestUpdate',
    'next',
    'evidence',
    'proposed',
  ]),
  goal: Object.freeze([
    'projectId',
    'outcome',
    'doneLooksLike',
    'required',
    'targetDay',
    'planKnown',
    'partial',
    'evidence',
    'proposed',
  ]),
  milestone: Object.freeze([
    'projectId',
    'goalId',
    'order',
    'outcome',
    'doneLooksLike',
    'required',
    'targetDay',
    'planKnown',
    'evidence',
    'proposed',
  ]),
  task: Object.freeze([
    'projectId',
    'title',
    'goalId',
    'milestoneId',
    'streamId',
    'state',
    'due',
    'blocker',
    'required',
    'doneLooksLike',
    'accepts',
    'evidence',
    'proposed',
  ]),
  output: Object.freeze([
    'projectId',
    'title',
    'outputKind',
    'taskId',
    'milestoneId',
    'ref',
    'producerId',
    'at',
    'evidence',
    'proposed',
  ]),
  evidence: Object.freeze([
    'projectId',
    'namespace',
    'sourceKey',
    'digest',
    'observedAt',
    'effectiveAt',
    'subjectId',
    'claim',
    'level',
    'resultId',
    'personConfirmed',
    'resultPassed',
    'reasonCode',
  ]),
});

const ALLOWED_FIELDS = new Map(
  KIND_NAMES.map((kind) => [kind, new Set([...COMMON_FIELDS, ...KIND_FIELDS[kind]])]),
);

class ValidationError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function invalid(code) {
  return new ValidationError(code);
}

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function hasDangerousOwnKey(object) {
  for (const key of Object.getOwnPropertyNames(object)) {
    if (DANGEROUS_KEYS.has(key)) return true;
  }
  return false;
}

function readOpaqueId(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > MAX.id || !OP_ID.test(value)) {
    throw invalid(E_INVALID);
  }
  return value;
}

function readNonEmptyString(value, max = Number.POSITIVE_INFINITY) {
  if (typeof value !== 'string' || value.length === 0 || value.trim().length === 0 || value.length > max) {
    throw invalid(E_INVALID);
  }
  return value;
}

function readNullableString(value, max = Number.POSITIVE_INFINITY) {
  if (value === null) return null;
  return readNonEmptyString(value, max);
}

function readCodeString(value) {
  if (typeof value !== 'string' || !CODE_STRING.test(value)) throw invalid(E_INVALID);
  return value;
}

function readEnum(value, allowed) {
  if (typeof value !== 'string' || !allowed.includes(value)) throw invalid(E_INVALID);
  return value;
}

function readBoolean(value) {
  if (typeof value !== 'boolean') throw invalid(E_INVALID);
  return value;
}

function readPositiveRevision(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw invalid(E_INVALID);
  return value;
}

function readNonNegativeInt(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw invalid(E_INVALID);
  return value;
}

function readEpochMs(value) {
  return readNonNegativeInt(value);
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function readIsoDay(value) {
  if (typeof value !== 'string' || !ISO_DAY.test(value)) throw invalid(E_INVALID);
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const daysInMonth = [
    31,
    isLeapYear(year) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) {
    throw invalid(E_INVALID);
  }
  return value;
}

function readOpaqueIdList(value) {
  if (!Array.isArray(value)) throw invalid(E_INVALID);
  return value.map(readOpaqueId);
}

function readBindingIds(value) {
  if (!Array.isArray(value)) throw invalid(E_INVALID);
  return value.map((one) => readNonEmptyString(one, MAX.link));
}

function readAgentIds(value) {
  if (!Array.isArray(value)) throw invalid(E_INVALID);
  const seen = new Set();
  const deduplicated = [];
  for (const one of value) {
    const id = readOpaqueId(one);
    if (!seen.has(id)) {
      seen.add(id);
      deduplicated.push(id);
    }
  }
  return deduplicated;
}

function readTitle(value) {
  return readNonEmptyString(value, MAX.title);
}

function readOutcome(value) {
  return readNonEmptyString(value, MAX.line);
}

function readDoneLooksLike(value) {
  if (typeof value !== 'string') throw invalid(E_INVALID);
  if (value.length > 20 * MAX.doneLooksLike) throw invalid(E_INVALID);
  const lines = value
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((one) => one.trim())
    .filter(Boolean);
  if (lines.length === 0) throw invalid(E_INVALID);
  if (lines.length > MAX.doneLooksLikeLines) throw invalid(E_INVALID);
  if (lines.join('\n').length > MAX.doneLooksLike) throw invalid(E_INVALID);
  return value;
}

function readOwner(value) {
  if (!isObjectLike(value)) throw invalid(E_INVALID);
  if (hasDangerousOwnKey(value)) throw invalid(E_INVALID);
  const keys = Object.keys(value);
  if (keys.length !== 2 || !hasOwn(value, 'type') || !hasOwn(value, 'id')) throw invalid(E_INVALID);
  const type = readEnum(value.type, OWNER_TYPES);
  const id = readOpaqueId(value.id);
  return { type, id };
}

function readAccess(value) {
  if (!isObjectLike(value)) throw invalid(E_INVALID);
  if (hasDangerousOwnKey(value)) throw invalid(E_INVALID);
  const keys = Object.keys(value);
  if (
    keys.length !== 3 ||
    !hasOwn(value, 'person') ||
    !hasOwn(value, 'agentIds') ||
    !hasOwn(value, 'brief')
  ) {
    throw invalid(E_INVALID);
  }
  const person = readBoolean(value.person);
  const agentIds = readAgentIds(value.agentIds);
  const brief = readBoolean(value.brief);
  return { person, agentIds, brief };
}

function validateRowShape(row) {
  if (!isObjectLike(row)) throw invalid(E_INVALID);
  if (hasDangerousOwnKey(row)) throw invalid(E_INVALID);

  for (const key of COMMON_FIELDS) {
    if (!hasOwn(row, key)) throw invalid(E_INVALID);
  }

  const kind = readEnum(row.kind, KIND_NAMES);
  const id = readOpaqueId(row.id);
  const revision = readPositiveRevision(row.revision);
  const owner = readOwner(row.owner);
  const access = readAccess(row.access);

  const allowed = ALLOWED_FIELDS.get(kind);
  for (const key of Object.keys(row)) {
    if (!allowed.has(key)) throw invalid(E_INVALID);
  }

  const out = { kind, id, revision, owner, access };

  const req = (key, reader) => {
    if (!hasOwn(row, key)) throw invalid(E_INVALID);
    out[key] = reader(row[key]);
  };
  const opt = (key, reader) => {
    if (hasOwn(row, key)) out[key] = reader(row[key]);
  };

  switch (kind) {
    case 'project':
      req('title', readTitle);
      req('lifecycle', (value) => readEnum(value, PROJECT_STATES));
      req('bindingIds', readBindingIds);
      opt('nextDecision', (value) => readNullableString(value, MAX.link));
      req('changedAt', readEpochMs);
      opt('evidence', readOpaqueIdList);
      opt('proposed', readBoolean);
      break;
    case 'stream':
      req('projectId', readOpaqueId);
      opt('parentId', (value) => (value === null ? null : readOpaqueId(value)));
      req('role', (value) => readNonEmptyString(value, MAX.name));
      req('goalIds', readOpaqueIdList);
      req('lifecycle', (value) => readEnum(value, PROJECT_STATES));
      opt('lastActivityAt', (value) => (value === null ? null : readEpochMs(value)));
      opt('inactiveReason', (value) => readNullableString(value, MAX.line));
      opt('latestUpdate', (value) => readNullableString(value, MAX.line));
      opt('next', (value) => readNullableString(value, MAX.line));
      opt('evidence', readOpaqueIdList);
      opt('proposed', readBoolean);
      break;
    case 'goal':
      req('projectId', readOpaqueId);
      req('outcome', readOutcome);
      opt('doneLooksLike', readDoneLooksLike);
      opt('required', readBoolean);
      opt('targetDay', readIsoDay);
      req('planKnown', readBoolean);
      opt('partial', readBoolean);
      opt('evidence', readOpaqueIdList);
      opt('proposed', readBoolean);
      break;
    case 'milestone':
      req('projectId', readOpaqueId);
      req('goalId', readOpaqueId);
      req('order', readNonNegativeInt);
      req('outcome', readOutcome);
      opt('doneLooksLike', readDoneLooksLike);
      opt('required', readBoolean);
      opt('targetDay', readIsoDay);
      req('planKnown', readBoolean);
      opt('evidence', readOpaqueIdList);
      opt('proposed', readBoolean);
      break;
    case 'task': {
      req('projectId', readOpaqueId);
      req('title', readTitle);
      const hasGoal = hasOwn(row, 'goalId');
      const hasMilestone = hasOwn(row, 'milestoneId');
      if (hasGoal === hasMilestone) throw invalid(E_INVALID);
      if (hasGoal) req('goalId', readOpaqueId);
      else req('milestoneId', readOpaqueId);
      opt('streamId', readOpaqueId);
      req('state', (value) => readEnum(value, TASK_STATES));
      opt('due', readIsoDay);
      opt('blocker', (value) => readNullableString(value, MAX.line));
      opt('required', readBoolean);
      opt('doneLooksLike', readDoneLooksLike);
      req('accepts', (value) => readEnum(value, ACCEPT_STATES));
      opt('evidence', readOpaqueIdList);
      opt('proposed', readBoolean);
      break;
    }
    case 'output': {
      req('projectId', readOpaqueId);
      req('title', readTitle);
      req('outputKind', (value) => readNonEmptyString(value, MAX.name));
      const hasTask = hasOwn(row, 'taskId');
      const hasMilestone = hasOwn(row, 'milestoneId');
      if (hasTask === hasMilestone) throw invalid(E_INVALID);
      if (hasTask) req('taskId', readOpaqueId);
      else req('milestoneId', readOpaqueId);
      req('ref', readOpaqueId);
      req('producerId', readOpaqueId);
      req('at', readEpochMs);
      opt('evidence', readOpaqueIdList);
      opt('proposed', readBoolean);
      break;
    }
    case 'evidence':
      req('projectId', readOpaqueId);
      req('namespace', (value) => readNonEmptyString(value, MAX.name));
      req('sourceKey', (value) => readNonEmptyString(value, MAX.link));
      req('digest', (value) => readNonEmptyString(value, MAX.link));
      req('observedAt', readEpochMs);
      req('effectiveAt', readEpochMs);
      req('subjectId', readOpaqueId);
      req('claim', (value) => readNonEmptyString(value, MAX.line));
      req('level', (value) => readNonEmptyString(value, MAX.name));
      opt('resultId', readOpaqueId);
      opt('personConfirmed', readBoolean);
      opt('resultPassed', readBoolean);
      opt('reasonCode', readCodeString);
      break;
    default:
      throw invalid(E_INVALID);
  }

  return out;
}

function validateReferences(row, index) {
  if (row.kind === 'project') {
    if (row.evidence) {
      for (const evidenceId of row.evidence) {
        const target = index.get(evidenceId);
        if (!target || target.kind !== 'evidence' || target.projectId !== row.id) {
          throw invalid(E_REFERENCE);
        }
      }
    }
    return;
  }

  const projectTarget = index.get(row.projectId);
  if (!projectTarget || projectTarget.kind !== 'project') throw invalid(E_REFERENCE);

  const mustExist = (id, expectedKind) => {
    const target = index.get(id);
    if (!target) throw invalid(E_REFERENCE);
    if (expectedKind !== null && target.kind !== expectedKind) throw invalid(E_REFERENCE);
    const targetProjectId = target.kind === 'project' ? target.row.id : target.projectId;
    if (targetProjectId !== row.projectId) throw invalid(E_REFERENCE);
    return target;
  };

  const check = (field, expectedKind) => mustExist(row[field], expectedKind);

  switch (row.kind) {
    case 'stream':
      if (row.parentId !== undefined && row.parentId !== null) check('parentId', 'stream');
      for (const goalId of row.goalIds) mustExist(goalId, 'goal');
      break;
    case 'goal':
      break;
    case 'milestone':
      check('goalId', 'goal');
      break;
    case 'task':
      if (row.goalId !== undefined) check('goalId', 'goal');
      if (row.milestoneId !== undefined) check('milestoneId', 'milestone');
      if (row.streamId !== undefined) check('streamId', 'stream');
      break;
    case 'output':
      if (row.taskId !== undefined) check('taskId', 'task');
      if (row.milestoneId !== undefined) check('milestoneId', 'milestone');
      check('ref', 'evidence');
      break;
    case 'evidence': {
      mustExist(row.subjectId, null);
      if (row.resultId !== undefined) {
        if (row.resultId === row.id) throw invalid(E_REFERENCE);
        const target = mustExist(row.resultId, 'evidence');
        if (!hasOwn(target.row, 'resultPassed') || typeof target.row.resultPassed !== 'boolean') {
          throw invalid(E_REFERENCE);
        }
      }
      break;
    }
    default:
      throw invalid(E_REFERENCE);
  }

  if (row.evidence) {
    for (const evidenceId of row.evidence) mustExist(evidenceId, 'evidence');
  }
}

function detectStreamCycle(rows) {
  const parent = new Map();
  for (const row of rows) {
    if (row.kind === 'stream') parent.set(row.id, row.parentId ?? null);
  }

  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map();
  for (const id of parent.keys()) color.set(id, WHITE);

  const visit = (id) => {
    color.set(id, GRAY);
    const parentId = parent.get(id);
    if (parentId !== null && parentId !== undefined) {
      const state = color.get(parentId);
      if (state === GRAY) return true;
      if (state === WHITE && visit(parentId)) return true;
    }
    color.set(id, BLACK);
    return false;
  };

  for (const id of parent.keys()) {
    if (color.get(id) === WHITE && visit(id)) return true;
  }
  return false;
}

function isSafeTuplePart(value) {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Stable opaque identity for a source item. The JSON tuple is injective for
 * strings (quotes, backslashes and control characters are escaped), so the
 * delimiter-like characters listed in the contract cannot collide.
 *
 * @param {string} namespace
 * @param {string} ownerId
 * @param {string} kind
 * @param {string} key
 * @returns {string} SHA-256 hex digest
 */
export function sourceId(namespace, ownerId, kind, key) {
  if (
    !isSafeTuplePart(namespace) ||
    !isSafeTuplePart(ownerId) ||
    !isSafeTuplePart(kind) ||
    !isSafeTuplePart(key)
  ) {
    throw invalid(E_SOURCE_ID);
  }
  return createHash('sha256').update(JSON.stringify([namespace, ownerId, kind, key])).digest('hex');
}

/**
 * Validate and defensively copy project records.
 *
 * @param {unknown} rows
 * @returns {{ ok: true, rows: any[] } | { ok: false, code: string }}
 */
export function validateRecords(rows) {
  try {
    if (!Array.isArray(rows)) return { ok: false, code: E_INVALID };

    const index = new Map();
    const normalized = [];

    // Pass 1: shape validation and duplicate detection.
    for (const row of rows) {
      const out = validateRowShape(row);
      if (index.has(out.id)) return { ok: false, code: E_DUPLICATE };
      index.set(out.id, { kind: out.kind, projectId: out.projectId ?? null, row: out });
      normalized.push(out);
    }

    // Pass 2: same-project typed references, now that forward references exist.
    for (const row of normalized) validateReferences(row, index);

    if (detectStreamCycle(normalized)) return { ok: false, code: E_CYCLE };

    return { ok: true, rows: normalized };
  } catch (err) {
    if (err instanceof ValidationError) return { ok: false, code: err.code };
    throw err;
  }
}

/**
 * 2c · Person, agent and Brief inventory.
 *
 * Builds fresh, strictly allowlisted projections from a validated 2b snapshot
 * (`{ rows, unmatched, gaps }`) plus trusted source/scope grant metadata.
 * This module is synchronous, performs no I/O, and never mutates its inputs.
 */

const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

/** Fixed vocabulary of gap codes that may ever leave this module. */
const SAFE_GAP_CODES = new Set([
  'E_INVALID',
  'E_DUPLICATE',
  'E_REFERENCE',
  'E_CYCLE',
  'E_SOURCE_ID',
  'malformed',
  'key-missing',
  'goal-missing',
  'status-missing',
  'list-too-long',
  'task-unbound',
  'task-ambiguous',
  'task-missing',
  'invalid-document',
  'scope-denied',
  'access-denied',
  'text-unavailable',
  'invalid-text',
  'oversize',
  'unclosed-comment',
  'binding-ambiguous',
]);

const PERSON_FIELDS = Object.freeze({
  project: Object.freeze(['title', 'lifecycle', 'nextDecision', 'changedAt', 'evidence', 'proposed']),
  stream: Object.freeze(['projectId', 'parentId', 'role', 'goalIds', 'lifecycle', 'lastActivityAt', 'inactiveReason', 'latestUpdate', 'next', 'evidence', 'proposed']),
  goal: Object.freeze(['projectId', 'outcome', 'doneLooksLike', 'required', 'targetDay', 'planKnown', 'partial', 'evidence', 'proposed']),
  milestone: Object.freeze(['projectId', 'goalId', 'order', 'outcome', 'doneLooksLike', 'required', 'targetDay', 'planKnown', 'evidence', 'proposed']),
  task: Object.freeze(['projectId', 'title', 'goalId', 'milestoneId', 'streamId', 'state', 'due', 'blocker', 'required', 'doneLooksLike', 'accepts', 'evidence', 'proposed']),
  output: Object.freeze(['projectId', 'title', 'outputKind', 'taskId', 'milestoneId', 'ref', 'producerId', 'at', 'evidence', 'proposed']),
  evidence: Object.freeze(['projectId', 'subjectId', 'claim', 'level', 'observedAt', 'effectiveAt', 'resultId', 'personConfirmed', 'resultPassed', 'reasonCode']),
});

const AGENT_FIELDS = Object.freeze({
  project: Object.freeze(['title', 'lifecycle', 'nextDecision', 'changedAt', 'evidence']),
  stream: Object.freeze(['projectId', 'parentId', 'role', 'goalIds', 'lifecycle', 'lastActivityAt', 'inactiveReason', 'latestUpdate', 'next', 'evidence']),
  goal: Object.freeze(['projectId', 'outcome', 'doneLooksLike', 'required', 'targetDay', 'planKnown', 'partial', 'evidence']),
  milestone: Object.freeze(['projectId', 'goalId', 'order', 'outcome', 'doneLooksLike', 'required', 'targetDay', 'planKnown', 'evidence']),
  task: Object.freeze(['projectId', 'title', 'goalId', 'milestoneId', 'streamId', 'state', 'due', 'blocker', 'required', 'doneLooksLike', 'accepts', 'evidence']),
  output: Object.freeze(['projectId', 'title', 'outputKind', 'taskId', 'milestoneId', 'ref', 'producerId', 'at', 'evidence']),
  evidence: Object.freeze(['projectId', 'subjectId', 'level', 'effectiveAt', 'resultId']),
});

const BRIEF_FIELDS = Object.freeze({
  project: Object.freeze(['title', 'lifecycle', 'nextDecision', 'changedAt']),
  goal: Object.freeze(['projectId', 'outcome', 'targetDay', 'planKnown', 'partial']),
});

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function truthy(value) {
  if (value === undefined || value === null || value === false || value === 0 || value === '') return false;
  if (isObjectLike(value) && value.allowed === false) return false;
  return true;
}

function readSet(value) {
  if (value === undefined || value === null) return null;
  if (value instanceof Set) return new Set([...value].filter((one) => typeof one === 'string'));
  if (value instanceof Map) {
    const out = new Set();
    for (const [key, flag] of value) if (typeof key === 'string' && truthy(flag)) out.add(key);
    return out;
  }
  if (Array.isArray(value)) return new Set(value.filter((one) => typeof one === 'string'));
  if (isObjectLike(value)) {
    const out = new Set();
    for (const key of Object.keys(value)) if (truthy(value[key])) out.add(key);
    return out;
  }
  return null;
}

function readMap(value) {
  if (value === undefined || value === null) return null;
  if (value instanceof Map) return new Map(value);
  if (value instanceof Set) return new Map([...value].map((one) => [one, true]));
  if (Array.isArray(value)) return new Map(value.map((one) => [one, true]));
  if (isObjectLike(value)) return new Map(Object.entries(value));
  return null;
}

function scopeField(snapshot, name) {
  if (isObjectLike(snapshot) && isObjectLike(snapshot.scope) && snapshot.scope[name] !== undefined) return snapshot.scope[name];
  if (isObjectLike(snapshot)) return snapshot[name];
  return undefined;
}

function viewerKind(viewer) {
  if (!isObjectLike(viewer)) return null;
  const kind = viewer.kind !== undefined ? viewer.kind : viewer.type;
  if (kind === 'agent') {
    if (viewer.enabled !== true) return null;
    if (viewer.scope === false) return null;
    if (typeof viewer.agentId !== 'string' || viewer.agentId.length === 0) return null;
    return 'agent';
  }
  if (kind === 'person' || kind === 'brief') return kind;
  return null;
}

function accessAllowed(row, viewer, kind) {
  if (!isObjectLike(row.access)) return false;
  if (kind === 'person') return hasOwn(row.access, 'person') && row.access.person === true;
  if (kind === 'brief') {
    return hasOwn(row.access, 'person') && row.access.person === true
      && hasOwn(row.access, 'brief') && row.access.brief === true;
  }
  if (kind === 'agent') {
    const agentId = viewer.agentId;
    if (typeof agentId !== 'string' || agentId.length === 0) return false;
    return hasOwn(row.access, 'agentIds') && Array.isArray(row.access.agentIds) && row.access.agentIds.includes(agentId);
  }
  return false;
}

function rowSourceIds(row) {
  const ids = [];
  if (isObjectLike(row.owner) && row.owner.type === 'source' && typeof row.owner.id === 'string' && row.owner.id.length > 0) {
    ids.push(row.owner.id);
  }
  if (typeof row.namespace === 'string' && row.namespace.length > 0) ids.push(row.namespace);
  return ids;
}

function sourceAllowed(row, snapshot) {
  const ids = rowSourceIds(row);
  if (ids.length === 0) return true;

  const denied = readSet(scopeField(snapshot, 'deniedSources'));
  if (denied) {
    for (const id of ids) if (denied.has(id)) return false;
  }

  const primary = ids[0];
  const allowed = readSet(scopeField(snapshot, 'allowedSources'));
  if (allowed && !allowed.has(primary)) return false;

  const sources = readMap(scopeField(snapshot, 'sources'));
  if (sources) {
    if (!truthy(sources.get(primary))) return false;
    for (let i = 1; i < ids.length; i += 1) {
      if (sources.has(ids[i]) && !truthy(sources.get(ids[i]))) return false;
    }
  }
  return true;
}

function sourceGrantAllows(source, snapshot) {
  if (typeof source !== 'string' || source.length === 0) return true;
  const denied = readSet(scopeField(snapshot, 'deniedSources'));
  if (denied && denied.has(source)) return false;
  const allowed = readSet(scopeField(snapshot, 'allowedSources'));
  if (allowed && !allowed.has(source)) return false;
  const sources = readMap(scopeField(snapshot, 'sources'));
  if (sources && !truthy(sources.get(source))) return false;
  return true;
}

function grantAllowed(value) {
  if (value === undefined || value === null || value === false) return false;
  if (isObjectLike(value) && value.allowed === false) return false;
  return true;
}

function rowIndex(snapshot) {
  const index = new Map();
  if (!isObjectLike(snapshot) || !Array.isArray(snapshot.rows)) return index;
  for (const row of snapshot.rows) {
    if (!isObjectLike(row) || typeof row.id !== 'string' || row.id.length === 0) continue;
    if (!index.has(row.id)) index.set(row.id, row);
  }
  return index;
}

function rowVisible(row, visible) {
  switch (row.kind) {
    case 'project':
      return true;
    case 'stream': {
      if (row.projectId === undefined || !visible.has(row.projectId)) return false;
      if (row.parentId !== undefined && row.parentId !== null && !visible.has(row.parentId)) return false;
      return true;
    }
    case 'goal':
      return row.projectId !== undefined && visible.has(row.projectId);
    case 'milestone':
      return row.projectId !== undefined && visible.has(row.projectId) && row.goalId !== undefined && visible.has(row.goalId);
    case 'task': {
      if (row.projectId === undefined || !visible.has(row.projectId)) return false;
      if (row.goalId !== undefined && !visible.has(row.goalId)) return false;
      if (row.milestoneId !== undefined && !visible.has(row.milestoneId)) return false;
      return row.goalId !== undefined || row.milestoneId !== undefined;
    }
    case 'output': {
      if (row.projectId === undefined || !visible.has(row.projectId)) return false;
      if (row.taskId !== undefined && !visible.has(row.taskId)) return false;
      if (row.milestoneId !== undefined && !visible.has(row.milestoneId)) return false;
      if (row.taskId === undefined && row.milestoneId === undefined) return false;
      return row.ref !== undefined && visible.has(row.ref);
    }
    case 'evidence': {
      if (row.projectId === undefined || !visible.has(row.projectId)) return false;
      return row.subjectId !== undefined && visible.has(row.subjectId);
    }
    default:
      return false;
  }
}

function computeVisibleIds(snapshot, viewer, kind) {
  const index = rowIndex(snapshot);
  const candidates = new Set();
  for (const [id, row] of index) {
    if (accessAllowed(row, viewer, kind) && sourceAllowed(row, snapshot)) candidates.add(id);
  }

  const visible = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of candidates) {
      if (visible.has(id)) continue;
      if (rowVisible(index.get(id), visible)) {
        visible.add(id);
        changed = true;
      }
    }
  }
  return { index, visible };
}

function includeField(out, field, value, visible) {
  if (field === 'evidence' || field === 'goalIds') {
    if (!Array.isArray(value)) return;
    out[field] = value.filter((id) => typeof id === 'string' && visible.has(id));
    return;
  }
  if (field === 'streamId' || field === 'resultId') {
    if (typeof value === 'string' && visible.has(value)) out[field] = value;
    return;
  }
  out[field] = value;
}

function projectRow(row, viewer, kind, visible) {
  const fields = kind === 'person' ? PERSON_FIELDS[row.kind] : kind === 'agent' ? AGENT_FIELDS[row.kind] : BRIEF_FIELDS[row.kind];
  if (!fields) return null;

  const out = { kind: row.kind, id: row.id };
  if (kind === 'person' || kind === 'agent') out.revision = row.revision;
  if (kind === 'agent') {
    out.ownership = isObjectLike(row.owner) && row.owner.type === 'agent' && row.owner.id === viewer.agentId ? 'own' : 'other';
  }
  for (const field of fields) {
    if (!hasOwn(row, field)) continue;
    includeField(out, field, row[field], visible);
  }
  return out;
}

function compareById(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function visibleUnmatched(snapshot, kind) {
  if (kind !== 'person' && kind !== 'agent') return [];
  if (!isObjectLike(snapshot) || !Array.isArray(snapshot.unmatched)) return [];

  const grants = readMap(scopeField(snapshot, 'unmatchedGrants'));
  const denied = readSet(scopeField(snapshot, 'deniedSources'));
  const allowed = readSet(scopeField(snapshot, 'allowedSources'));
  const sources = readMap(scopeField(snapshot, 'sources'));
  const unmatchedSources = readMap(scopeField(snapshot, 'unmatchedSources'));

  const out = [];
  const seen = new Set();
  for (const id of snapshot.unmatched) {
    if (typeof id !== 'string' || !SAFE_TOKEN.test(id) || seen.has(id)) continue;
    let grant;
    if (grants) {
      grant = grants.get(id);
      if (!grantAllowed(grant)) continue;
    }

    let source = null;
    if (isObjectLike(grant) && typeof grant.source === 'string') source = grant.source;
    else if (unmatchedSources && unmatchedSources.has(id)) source = unmatchedSources.get(id);

    if (source !== null) {
      if (!sourceGrantAllows(source, snapshot)) continue;
    } else {
      if (allowed || sources) continue; // fail closed without a source grant
      if (denied && denied.has(id)) continue;
    }
    seen.add(id);
    out.push(id);
  }
  return out;
}

function projectGap(gap) {
  if (!isObjectLike(gap) || typeof gap.code !== 'string' || !SAFE_GAP_CODES.has(gap.code)) return null;
  const out = { code: gap.code };
  for (const key of Object.keys(gap)) {
    if (key === 'code' || key === 'source') continue;
    const value = gap[key];
    if ((key === 'sourceKey' || key === 'projectId') && typeof value === 'string' && SAFE_TOKEN.test(value)) {
      out[key] = value;
    } else if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
      out[key] = value;
    }
  }
  return out;
}

function visibleGaps(snapshot, kind) {
  if (!kind) return [];
  if (!isObjectLike(snapshot) || !Array.isArray(snapshot.gaps)) return [];

  const grants = readMap(scopeField(snapshot, 'gapGrants'));
  const denied = readSet(scopeField(snapshot, 'deniedSources'));
  const allowed = readSet(scopeField(snapshot, 'allowedSources'));
  const sources = readMap(scopeField(snapshot, 'sources'));
  const gapSources = readMap(scopeField(snapshot, 'gapSources'));

  const out = [];
  const seen = new Set();
  for (const gap of snapshot.gaps) {
    const projected = projectGap(gap);
    if (!projected) continue;
    const key = JSON.stringify(projected);
    if (seen.has(key)) continue;

    if (grants) {
      const grant = grants.get(gap.code);
      if (!grantAllowed(grant)) continue;
    }

    let source = null;
    if (isObjectLike(gap) && typeof gap.source === 'string') source = gap.source;
    else if (gapSources) {
      const keyId = (typeof gap.sourceKey === 'string' && gap.sourceKey)
        || (typeof gap.projectId === 'string' && gap.projectId)
        || gap.code;
      if (gapSources.has(keyId)) source = gapSources.get(keyId);
    }

    if (source !== null) {
      if (!sourceGrantAllows(source, snapshot)) continue;
    } else {
      if (allowed || sources) continue; // fail closed without a source grant
      if (denied) {
        if ((typeof gap.sourceKey === 'string' && denied.has(gap.sourceKey))
          || (typeof gap.projectId === 'string' && denied.has(gap.projectId))) continue;
      }
    }
    seen.add(key);
    out.push(projected);
  }
  return out;
}

function readFrom(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function readLimit(value) {
  if (!Number.isSafeInteger(value)) return 50;
  return Math.min(100, Math.max(1, value));
}

/**
 * Internal working set for server consumers (counts, activity) before paging.
 * Enforces every viewer, source, ancestor and output-evidence grant, prunes
 * inaccessible optional references, and retains allowed evidence facts.
 * Never serialise this working set directly to external callers.
 *
 * @param {{ rows?: unknown[], unmatched?: unknown[], gaps?: unknown[], scope?: object }} snapshot
 * @param {unknown} viewer
 * @returns {object[]}
 */
export function visibleRows(snapshot, viewer) {
  const kind = viewerKind(viewer);
  if (!kind) return [];

  const { index, visible } = computeVisibleIds(snapshot, viewer, kind);
  const working = [];
  for (const id of visible) {
    const row = index.get(id);
    const out = projectRow(row, viewer, 'person', visible);
    if (out) working.push(out);
  }
  working.sort(compareById);
  return working;
}

/**
 * @param {{ rows?: unknown[], unmatched?: unknown[], gaps?: unknown[], scope?: object }} snapshot
 * @param {unknown} viewer
 * @param {{ from?: number, limit?: number }} [options]
 * @returns {{ version: 2, rows: object[], unmatched: string[], gaps: object[], next: number | null }}
 */
export function inventory(snapshot, viewer, { from = 0, limit = 50 } = {}) {
  const kind = viewerKind(viewer);
  if (!kind) return { version: 2, rows: [], unmatched: [], gaps: [], next: null };

  const { index, visible } = computeVisibleIds(snapshot, viewer, kind);
  const rows = [];
  for (const id of visible) {
    const row = index.get(id);
    const out = projectRow(row, viewer, kind, visible);
    if (out) rows.push(out);
  }
  rows.sort(compareById);

  const start = readFrom(from);
  const count = readLimit(limit);
  const page = rows.slice(start, start + count);
  const next = start + page.length < rows.length ? start + page.length : null;

  return {
    version: 2,
    rows: page,
    unmatched: visibleUnmatched(snapshot, kind),
    gaps: visibleGaps(snapshot, kind),
    next,
  };
}

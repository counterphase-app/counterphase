/**
 * 3g · Reconnect and permission regression.
 *
 * `sourceView(snapshot, viewer, sources, nowMs)` is the top-level read model
 * for the Projects surface. It wires the accepted 2c/2d/2e and 3b–3f modules
 * together without adding a new store or scheduler. It is synchronous,
 * performs no I/O, never mutates its inputs and never derives changed rows
 * from 2f acknowledgements.
 *
 * Output contract:
 *   { inventory, counts, activity, links, unmatched, coverage }
 * - `inventory` — 2c `inventory(snapshot, viewer)`, always computed.
 * - `counts`    — 2d `countGoals(visibleRows(snapshot, viewer))`, always
 *                 computed from the complete authorised working set.
 * - `activity`  — per-visible-stream 2e states: `{streamId, projectId, state,
 *                 reason}` sorted by streamId then projectId. Empty for
 *                 non-local readers.
 * - `links`     — authorised 3b link rows only (never receipts or the 3f
 *                 working set). Empty for non-local readers or lost access.
 * - `unmatched` — sorted, de-duplicated union of 3b unmatched thread keys and
 *                 3f unmatched session keys. Empty for non-local readers.
 * - `coverage`  — the 3a T3 coverage object, defensively copied through a
 *                 strict field allow-list (never a raw spread). `null` for
 *                 non-local readers or a foreign/revoked/stale identity.
 *
 * Viewer contract: a "local person" is `kind === 'person'` (or `type`), an
 * explicit `personScope === 'local'`, and `threadAccess === 'current'`.
 * Agents, Brief, unknown viewers and any person without an explicit local
 * scope are denied before `sources` is read at all.
 *
 * Identity contract: the current authorised grant is the 3a T3 coverage
 * identity — `source: 't3'` plus the `hostId` and `revision` carried by
 * coverage.mjs/t3-metadata. The same hostId and revision must be stamped on
 * `snapshot.scope`, on `sources`, and on `sources.t3.coverage`. A foreign
 * host, a revoked grant (`configured !== true` or `error === 'revoked'`) or a
 * stale revision is rejected before any batch field is read, so replaying an
 * old batch (even one whose data throws on access) yields empty
 * activity/links/unmatched and `null` coverage.
 *
 * `sources` contract (current authorised fixture batches only):
 *   {
 *     hostId: string,          // current host; must match snapshot.scope.hostId
 *     revision: string|number, // current grant revision; must match
 *                              // snapshot.scope.revision and the T3 coverage
 *     t3: { threads, coverage, more },   // 3a createMetadata().step() result
 *     bindings: [...],         // 3b trusted bindings
 *     receipts: [...],         // 3c acknowledgements (filtered to permitted)
 *     hooks: [...],            // 3d facts
 *     logs: [...],             // 3e facts
 *     sessions: { runIds, saved, threaded, repos, repoStreams }, // 3f sessions
 *     controls: { keepActive, hidden, archived }, // 2e overlay (optional)
 *     facts: Map|object streamId -> { coverage, blocker, decision, commitment }
 *   }
 *
 * The live 3a coverage is overlaid on 2e activity: a current disconnect (or
 * partial coverage) marks a T3-dependent stream stale even when its cached
 * `facts.coverage` still reports healthy. Person hide/archive/keep controls
 * live in `snapshot.controls` and always win over any `sources.controls`
 * override. Links are rebuilt from the current 3a threads only while the T3
 * coverage is connected, so no link survives a disconnect, revocation or loss
 * of access.
 */

import { inventory, visibleRows } from './inventory.mjs';
import { countGoals } from './counts.mjs';
import { activity } from './activity.mjs';
import { streamLinks } from './stream-links.mjs';
import { reconcile } from './reconcile.mjs';

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Coverage field/value allow-list mirrored from coverage.mjs. Only these
// fields and safe values ever leave this module, so a hostile or stale
// coverage object cannot leak extra fields, paths or gap/error codes.
const COVERAGE_SOURCES = new Set(['workspace', 't3']);
const COVERAGE_GAPS = new Set([
  'map',
  'tasks',
  'advisers',
  'missing-map',
  'missing-tasks',
  'missing-advisers',
  'partial-status',
  't3-unavailable',
  'unreadable-status',
]);
const COVERAGE_ERRORS = new Set([
  'missing',
  'scope',
  'schema',
  'query',
  'cursor',
  'unavailable',
  'disconnected',
  'revoked',
  'invalid',
  'unknown',
]);
const COVERAGE_STATES = new Set(['unscanned', 'partial', 'scanned', 'reports-only', 'unavailable']);
const COVERAGE_ACTIONS = new Set(['connect-t3', 'select-folder']);

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasDangerousOwnKey(object) {
  if (!isObjectLike(object)) return false;
  for (const key of Object.getOwnPropertyNames(object)) {
    if (DANGEROUS_KEYS.has(key)) return true;
  }
  return false;
}

/** Mirrors the host id allow-list shared by coverage/proof/hook-facts/log-facts. */
function validHostId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[\0/\\]/.test(value);
}

/** Mirrors coverage.mjs `sanitizeRevision`: a finite number or a safe string. */
function validRevision(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[\0/\\]/.test(value)) {
    return value;
  }
  return null;
}

/**
 * Only a local person may read local sources. The check reads the viewer's
 * plain identity fields and never touches `sources`; an agent, Brief, unknown
 * viewer, non-local person, revoked thread access, or a person without an
 * explicit local personScope is denied here before anything else.
 */
function localPerson(viewer) {
  if (!isObjectLike(viewer) || hasDangerousOwnKey(viewer)) return false;
  const kind = viewer.kind !== undefined ? viewer.kind : viewer.type;
  if (kind !== 'person') return false;
  if (viewer.personScope !== 'local') return false;
  return viewer.threadAccess === 'current';
}

function emptyActivityLinks() {
  return { activity: [], links: [], unmatched: [], coverage: null };
}

function safeTime(value) {
  return Number.isFinite(value) ? value : null;
}

function safeExcluded(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/**
 * Defensive copy of the 3a T3 coverage through the strict field/value
 * allow-list. Extra fields, unsafe gap/error codes, unknown states/actions
 * and malformed scalar values are dropped or normalised, never echoed.
 */
function cloneCoverage(state) {
  if (!isObjectLike(state)) return null;
  const gaps = [];
  if (Array.isArray(state.gaps)) {
    for (const gap of state.gaps) {
      if (typeof gap === 'string' && COVERAGE_GAPS.has(gap)) gaps.push(gap);
    }
  }
  return {
    source: COVERAGE_SOURCES.has(state.source) ? state.source : 't3',
    hostId: validHostId(state.hostId) ? state.hostId : null,
    revision: validRevision(state.revision),
    configured: state.configured === true,
    connected: state.connected === true,
    lastAttemptAt: safeTime(state.lastAttemptAt),
    lastSuccessAt: safeTime(state.lastSuccessAt),
    hasMore: state.hasMore === true,
    truncated: state.truncated === true,
    excluded: safeExcluded(state.excluded),
    gaps,
    error: typeof state.error === 'string' && COVERAGE_ERRORS.has(state.error) ? state.error : null,
    state: typeof state.state === 'string' && COVERAGE_STATES.has(state.state) ? state.state : 'reports-only',
    action: typeof state.action === 'string' && COVERAGE_ACTIONS.has(state.action) ? state.action : null,
  };
}

/** Mirrors the healthy-coverage gate inside 2e `activity`. */
function healthyCoverageState(coverage) {
  if (!isObjectLike(coverage)) return false;
  if (coverage.connected !== true) return false;
  if (coverage.error !== null && coverage.error !== undefined) return false;
  return coverage.state === 'scanned' && coverage.hasMore !== true && coverage.truncated !== true;
}

/** The current authorised grant identity lives in the trusted 2c scope. */
function snapshotIdentity(snapshot) {
  if (!isObjectLike(snapshot) || hasDangerousOwnKey(snapshot)) return null;
  const scope = snapshot.scope;
  if (!isObjectLike(scope) || hasDangerousOwnKey(scope)) return null;
  const hostId = validHostId(scope.hostId) ? scope.hostId : null;
  const revision = validRevision(scope.revision);
  if (hostId === null || revision === null) return null;
  return { hostId, revision };
}

/** The identity stamped on a source batch, read before any batch field. */
function sourcesIdentity(sources) {
  if (!isObjectLike(sources) || hasDangerousOwnKey(sources)) return null;
  const hostId = validHostId(sources.hostId) ? sources.hostId : null;
  const revision = validRevision(sources.revision);
  if (hostId === null || revision === null) return null;
  return { hostId, revision };
}

function readFacts(facts, streamId) {
  if (facts instanceof Map) return facts.get(streamId);
  if (isObjectLike(facts) && Object.prototype.hasOwnProperty.call(facts, streamId)) return facts[streamId];
  return undefined;
}

function compareStreamEntry(a, b) {
  if (a.streamId !== b.streamId) return a.streamId < b.streamId ? -1 : 1;
  return a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0;
}

function sortedUnmatched(linkUnmatched, reconUnmatched) {
  const set = new Set();
  for (const value of linkUnmatched) if (typeof value === 'string') set.add(value);
  for (const value of reconUnmatched) if (typeof value === 'string') set.add(value);
  return [...set].sort();
}

/**
 * @param {object} snapshot 2b snapshot plus trusted scope and 2e controls
 * @param {object} viewer server-context viewer
 * @param {object} sources current authorised local-person fixture batches
 * @param {number} nowMs injected clock for 2e activity
 * @returns {{
 *   inventory: object,
 *   counts: object[],
 *   activity: Array<{streamId:string,projectId:string,state:string,reason:string}>,
 *   links: object[],
 *   unmatched: string[],
 *   coverage: object|null,
 * }}
 */
export function sourceView(snapshot, viewer, sources, nowMs) {
  // 2c inventory and the complete authorised working set are always computed
  // (viewer-scoped), regardless of whether local sources may be read.
  const inv = inventory(snapshot, viewer);
  const working = visibleRows(snapshot, viewer);
  const counts = countGoals(working);

  // Agents, Brief and non-local readers never touch local sources.
  if (!localPerson(viewer)) {
    return { inventory: inv, counts, ...emptyActivityLinks() };
  }

  // Reject a foreign, revoked or stale grant identity before reading any
  // batch. The identity is the 3a T3 coverage grant (source 't3', hostId,
  // revision); the snapshot scope, the source batch and the coverage must all
  // agree, and the coverage must still be configured for this grant. Any
  // throwing identity getter is treated as a stale identity.
  let t3 = null;
  let coverage = null;
  let connected = false;
  try {
    const snapshotId = snapshotIdentity(snapshot);
    if (!snapshotId) throw new Error('stale');

    const sourcesId = sourcesIdentity(sources);
    if (!sourcesId || sourcesId.hostId !== snapshotId.hostId || sourcesId.revision !== snapshotId.revision) {
      throw new Error('stale');
    }

    t3 = isObjectLike(sources) ? sources.t3 : undefined;
    const cov = isObjectLike(t3) && !hasDangerousOwnKey(t3) ? t3.coverage : undefined;
    if (!isObjectLike(cov) || hasDangerousOwnKey(cov)) throw new Error('stale');
    if (cov.source !== 't3') throw new Error('stale');
    const covHostId = validHostId(cov.hostId) ? cov.hostId : null;
    const covRevision = validRevision(cov.revision);
    if (covHostId !== snapshotId.hostId || covRevision !== snapshotId.revision) throw new Error('stale');
    // A revoked (or never-configured) grant is not a current identity.
    if (cov.configured !== true || cov.error === 'revoked') throw new Error('stale');

    coverage = cov;
    connected = cov.connected === true && cov.error === null;
  } catch {
    return { inventory: inv, counts, ...emptyActivityLinks() };
  }

  // 3a result: threads are only trusted while the T3 coverage is connected.
  const threads = connected && Array.isArray(t3.threads) ? t3.threads : [];

  const bindings = Array.isArray(sources.bindings) ? sources.bindings : [];
  const receipts = Array.isArray(sources.receipts) ? sources.receipts : [];
  const hooks = Array.isArray(sources.hooks) ? sources.hooks : [];
  const logs = Array.isArray(sources.logs) ? sources.logs : [];
  const sessions = isObjectLike(sources.sessions) ? sources.sessions : {};
  const facts = sources.facts;

  // Only the person can set these controls. Source batches carry no authority.
  const controls = isObjectLike(snapshot?.controls) ? snapshot.controls : undefined;

  // Rebuild 3b links and 3f reconciliation fresh on every call. No link is
  // ever cached across calls or across a loss of access.
  const linkResult = streamLinks({ threads, rows: working, bindings, viewer });
  const links = linkResult.links;

  const recon = reconcile({
    rows: working,
    receipts,
    threads,
    links,
    hooks,
    logs,
    sessions,
  });
  const reconByStream = new Map();
  for (const entry of recon.streams) reconByStream.set(entry.streamId, entry);

  // Overlay the live 3a coverage on each stream's cached facts: a current
  // disconnect or partial coverage makes every T3-dependent stream stale even
  // when its cached `facts.coverage` still reports healthy.
  const t3Healthy = healthyCoverageState(coverage);

  const activityOut = [];
  for (const row of working) {
    if (!isObjectLike(row) || row.kind !== 'stream') continue;
    const streamId = row.id;
    if (typeof streamId !== 'string' || streamId.length === 0) continue;

    const supplied = readFacts(facts, streamId);
    const f = isObjectLike(supplied) ? supplied : {};
    const reconEntry = reconByStream.get(streamId);

    const mergedFacts = {
      coverage: t3Healthy ? f.coverage : coverage,
      runClosed: reconEntry ? reconEntry.closedRun : false,
      liveRun: reconEntry ? reconEntry.liveRun : false,
      blocker: f.blocker,
      decision: f.decision,
      commitment: f.commitment,
    };

    const result = activity(row, mergedFacts, controls, nowMs);
    activityOut.push({
      streamId,
      projectId: typeof row.projectId === 'string' ? row.projectId : '',
      state: result.state,
      reason: result.reason,
    });
  }
  activityOut.sort(compareStreamEntry);

  return {
    inventory: inv,
    counts,
    activity: activityOut,
    links,
    unmatched: sortedUnmatched(linkResult.unmatched, recon.unmatched),
    coverage: cloneCoverage(coverage),
  };
}

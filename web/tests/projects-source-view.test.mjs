import { test } from 'node:test';
import assert from 'node:assert/strict';

import { sourceView } from '../server/modules/projects/source-view.mjs';
import { coverage } from '../server/modules/projects/coverage.mjs';
import { control } from '../server/modules/projects/activity.mjs';
import { createMetadata, threadKey } from '../server/modules/projects/t3-metadata.mjs';
import { sessionKey } from '../server/modules/projects/hook-facts.mjs';
import { sourceId } from '../server/modules/projects/records.mjs';
import { buildT3ThreadLink } from '../server/modules/sessions/attention.mjs';

const HOST = 'host-1';
const ENV = 'env-1';
const T3P = 't3p';
const AGENT = 'agent-a';
const REV = 'rev-1';
const NOW = 1_700_000_000_000;

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

function sourceOwner(id = 'src-a') {
  return { type: 'source', id };
}

function access(extra = {}) {
  return { person: true, agentIds: [], brief: true, ...extra };
}

function projectRow(id, { title = 'CANARY-TITLE', lifecycle = 'active', nextDecision = null, changedAt = NOW } = {}) {
  return {
    kind: 'project', id, revision: 1, owner: sourceOwner(), access: access(),
    title, lifecycle, bindingIds: [], nextDecision, changedAt,
    evidence: [], proposed: false,
  };
}

function streamRow(id, projectId, { parentId = null, role = 'builder', lastActivityAt = NOW - 1000, latestUpdate = 'CANARY-UPDATE' } = {}) {
  return {
    kind: 'stream', id, revision: 1, owner: sourceOwner(), access: access(),
    projectId, parentId, role, goalIds: [], lifecycle: 'active',
    lastActivityAt, inactiveReason: null, latestUpdate, next: null,
    evidence: [], proposed: false,
  };
}

function goalRow(id, projectId, { planKnown = true, partial = false } = {}) {
  return {
    kind: 'goal', id, revision: 1, owner: sourceOwner(), access: access(),
    projectId, outcome: 'CANARY-OUTCOME', doneLooksLike: null, required: true,
    targetDay: null, planKnown, partial, evidence: [], proposed: false,
  };
}

function taskRow(id, projectId, { goalId, streamId, required = true, accepts = 'reported', state = 'open' } = {}) {
  return {
    kind: 'task', id, revision: 1, owner: sourceOwner(), access: access(),
    projectId, title: 'CANARY-TASK', goalId, milestoneId: undefined, streamId,
    state, due: null, blocker: null, required, doneLooksLike: 'Done',
    accepts, evidence: [], proposed: false,
  };
}

function evidenceRow(id, projectId, subjectId, { level = 'reported', effectiveAt = NOW - 10, reasonCode = null } = {}) {
  return {
    kind: 'evidence', id, revision: 1, owner: sourceOwner(), access: access(),
    projectId, subjectId, claim: 'CANARY-CLAIM', level, observedAt: effectiveAt,
    effectiveAt, resultId: null, personConfirmed: null, resultPassed: null,
    reasonCode,
  };
}

function snapshot(rows, { revision = REV, controls } = {}) {
  return { rows, unmatched: [], gaps: [], scope: { hostId: HOST, revision }, controls };
}

function localPerson() {
  return { kind: 'person', personScope: 'local', threadAccess: 'current' };
}

function thread(threadId, { status = 'completed', settledAt = null, updatedAt = NOW - 2000 } = {}) {
  return {
    key: threadKey(HOST, ENV, T3P, threadId),
    parentKey: null,
    environmentId: ENV,
    t3ProjectId: T3P,
    threadId,
    status,
    updatedAt,
    settledAt,
    archivedAt: null,
    completedAt: null,
  };
}

function metaEntry(threadId, { status = 'completed', updatedAt = NOW - 2000, settledAt = null } = {}) {
  return {
    environmentId: ENV,
    projectId: T3P,
    threadId,
    parentId: null,
    status,
    completedAt: null,
    updatedAt,
    archivedAt: null,
    settledAt,
  };
}

function binding(key, projectId, streamId, { via = 'assignment', allowOpen = true } = {}) {
  return { key, projectId, streamId, via, allowOpen };
}

function receipt(eventId, projectId, stored) {
  return { key: sourceId('report', AGENT, 'event', eventId), projectId, stored };
}

function hookFact(sessionKeyValue, kind, at, turnId = '') {
  return {
    sessionKey: sessionKeyValue,
    key: sourceId('hook', HOST, 'event', `${sessionKeyValue}\u0000${turnId}\u0000${kind}`),
    at,
    kind,
  };
}

function logFact(sessionKeyValue, kind, at) {
  return { sessionKey: sessionKeyValue, at, kind };
}

function sessions({ runIds = [], saved = [], threaded = [], repos = [], repoStreams = [] } = {}) {
  return { runIds, saved, threaded, repos, repoStreams };
}

function healthyCoverage(at = NOW) {
  return {
    source: 't3', hostId: HOST, revision: REV, configured: true, connected: true,
    lastAttemptAt: at, lastSuccessAt: at, hasMore: false, truncated: false,
    excluded: 0, gaps: [], error: null, state: 'scanned', action: null,
  };
}

function factsFor(streamIds, coverageObj) {
  const map = new Map();
  for (const id of streamIds) map.set(id, { coverage: coverageObj });
  return map;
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
    sessions: sessions(),
    facts: new Map(),
    ...overrides,
  };
}

function activityFor(result, streamId) {
  return result.activity.find((one) => one.streamId === streamId);
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Map) {
    for (const [k, v] of value) {
      deepFreeze(k);
      deepFreeze(v);
    }
    return value;
  }
  for (const key of Object.getOwnPropertyNames(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function shuffle(values) {
  const out = [...values];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Real 3a metadata + 3a coverage helpers (no I/O, no network)
// ---------------------------------------------------------------------------

function cloneCov(c) {
  if (!c || typeof c !== 'object') return c;
  return { ...c, gaps: Array.isArray(c.gaps) ? c.gaps.slice() : [] };
}

/** A synthetic proof that reduces real `coverage` events from a page queue. */
function makeProof(pages) {
  const state = { session: null, coverageState: null };

  return {
    configure(source, grant) {
      state.session = { source, hostId: grant.hostId, revision: grant.revision ?? null };
      state.coverageState = coverage(null, {
        type: 'configure', source, hostId: grant.hostId, revision: grant.revision ?? null,
      }, NOW);
      return cloneCov(state.coverageState);
    },
    page(source) {
      const s = state.session;
      const item = pages.shift();
      if (!item || item.fail) {
        state.coverageState = coverage(state.coverageState, {
          type: 'fail', source, hostId: s?.hostId ?? null, revision: s?.revision ?? null,
          code: item?.fail ?? 'revoked',
        }, NOW);
        return { entries: [], token: null, coverage: cloneCov(state.coverageState) };
      }
      const nextToken = item.token ?? null;
      state.coverageState = coverage(state.coverageState, {
        type: 'page', source, hostId: s.hostId, revision: s.revision,
        gaps: item.gaps ?? [], excluded: item.excluded ?? 0,
        hasMore: nextToken !== null, truncated: Boolean(item.truncated),
      }, NOW);
      return { entries: item.entries ?? [], token: nextToken, coverage: cloneCov(state.coverageState) };
    },
    revoke(source) {
      const s = state.session;
      state.coverageState = coverage(state.coverageState, {
        type: 'revoke', source, hostId: s?.hostId ?? null, revision: s?.revision ?? null,
      }, NOW);
      state.session = null;
      return cloneCov(state.coverageState);
    },
    status(source) {
      return cloneCov(state.coverageState ?? {
        source, hostId: null, revision: null, configured: false, connected: false,
        lastAttemptAt: null, lastSuccessAt: null, hasMore: false, truncated: false,
        excluded: 0, gaps: [], error: null, state: 'reports-only', action: 'connect-t3',
      });
    },
  };
}

function metadataGrant(overrides = {}) {
  return {
    scope: 'public',
    hostId: HOST,
    revision: REV,
    limit: 2,
    environmentId: ENV,
    projectId: T3P,
    approvedThreads: new Map(),
    ...overrides,
  };
}

function drainMetadata(metadata) {
  let final = null;
  let guard = 0;
  while (true) {
    guard += 1;
    if (guard > 100) throw new Error('drain did not terminate');
    const res = metadata.step();
    if (!res.more) {
      final = res;
      break;
    }
  }
  return final;
}

// ---------------------------------------------------------------------------
// 3g exit criterion 1: one visible product, two advisers, a settled child and
// duplicate self-reports produce one met check; reopen zeroes it; hooks and
// logs never move the count.
// ---------------------------------------------------------------------------

test('one product, two advisers, a settled child and duplicate self-reports yield one met check; reopen zeroes it and hooks/logs never count', () => {
  const rows = [
    projectRow('p1'),
    streamRow('adv-1', 'p1', { role: 'adviser' }),
    streamRow('adv-2', 'p1', { role: 'adviser' }),
    streamRow('run-1', 'p1', { parentId: 'adv-1', role: 'builder' }),
    goalRow('g1', 'p1'),
    taskRow('t1', 'p1', { goalId: 'g1', streamId: 'run-1', required: true, accepts: 'reported' }),
    evidenceRow('e1', 'p1', 't1', { level: 'reported', effectiveAt: NOW - 20 }),
    evidenceRow('e2', 'p1', 't1', { level: 'reported', effectiveAt: NOW - 15 }),
  ];

  const kThread = threadKey(HOST, ENV, T3P, 't-run-1');
  const src = sources({
    t3: { threads: [thread('t-run-1', { status: 'completed', settledAt: NOW - 100 })], coverage: healthyCoverage(), more: false },
    bindings: [binding(kThread, 'p1', 'run-1')],
    facts: factsFor(['adv-1', 'adv-2', 'run-1'], healthyCoverage()),
    sessions: sessions({ runIds: ['run-1'] }),
  });

  const snap = snapshot(rows);
  const result = sourceView(snap, localPerson(), src, NOW);

  // Counts: one required self-report step, met once despite two reports.
  assert.equal(result.counts.length, 1);
  assert.equal(result.counts[0].goalId, 'g1');
  assert.equal(result.counts[0].unit, 'tasks');
  assert.equal(result.counts[0].met, 1);
  assert.equal(result.counts[0].total, 1);
  assert.equal(result.counts[0].checks.length, 1);
  assert.equal(result.counts[0].checks[0].id, 't1');
  assert.equal(result.counts[0].checks[0].met, true);

  // The settled child is a single-run stream with an explicit settlement.
  assert.equal(activityFor(result, 'run-1').state, 'inactive');
  assert.equal(activityFor(result, 'run-1').reason, 'run-closed');
  assert.equal(activityFor(result, 'adv-1').state, 'active');
  assert.equal(activityFor(result, 'adv-2').state, 'active');

  // Replaying all sources (shuffled) yields identical counts and one link.
  const replayed = sourceView(snap, localPerson(), {
    ...src,
    t3: { ...src.t3, threads: shuffle(src.t3.threads) },
    bindings: shuffle(src.bindings),
    receipts: shuffle(src.receipts),
    hooks: shuffle(src.hooks),
    logs: shuffle(src.logs),
  }, NOW);
  assert.deepEqual(replayed.counts, result.counts);
  assert.equal(replayed.links.length, 1);
  assert.equal(replayed.links[0].streamId, 'run-1');

  // Hook and log changes never move the count or the link.
  const noisy = sourceView(snap, localPerson(), {
    ...src,
    hooks: [hookFact(sessionKey(HOST, 'claude', 'sess-1'), 'stop', NOW, 'turn-1')],
    logs: [logFact(sessionKey(HOST, 'claude', 'sess-1'), 'replied', NOW)],
  }, NOW);
  assert.deepEqual(noisy.counts, result.counts);
  assert.deepEqual(noisy.links, result.links);

  // Reopen via newer authorised evidence zeroes the met check.
  const reopened = snapshot([...rows, evidenceRow('e3', 'p1', 't1', { level: 'reopen', effectiveAt: NOW - 5, reasonCode: 'REOPENED' })]);
  const reopenedResult = sourceView(reopened, localPerson(), src, NOW);
  assert.equal(reopenedResult.counts[0].met, 0);
  assert.equal(reopenedResult.counts[0].checks[0].met, false);
  assert.equal(reopenedResult.counts[0].checks[0].reasonCode, 'REOPENED');
});

// ---------------------------------------------------------------------------
// Real 3a metadata + coverage pages wire into links, activity and coverage.
// ---------------------------------------------------------------------------

test('real t3-metadata pages and real coverage events wire into links, activity and coverage', () => {
  const rows = [projectRow('p1'), streamRow('run-1', 'p1', { lastActivityAt: NOW - 1000 })];
  const approved = new Map([['t-run-1', { root: '/srv/a', worktree: '/srv/a/w' }]]);
  const proof = makeProof([
    { token: null, entries: [metaEntry('t-run-1', { status: 'running', updatedAt: NOW - 2000 })] },
  ]);
  const metadata = createMetadata({ now: () => NOW, proof });
  const begun = metadata.begin(metadataGrant({ approvedThreads: approved }));
  assert.equal(begun.ok, true);
  assert.equal(begun.coverage.state, 'unscanned');
  const t3 = drainMetadata(metadata);
  assert.equal(t3.more, false);
  assert.equal(t3.threads.length, 1);
  assert.equal(t3.threads[0].threadId, 't-run-1');
  assert.equal(t3.coverage.state, 'scanned');
  assert.equal(t3.coverage.connected, true);

  const kThread = threadKey(HOST, ENV, T3P, 't-run-1');
  const src = sources({
    t3,
    bindings: [binding(kThread, 'p1', 'run-1')],
    sessions: sessions({ runIds: ['run-1'] }),
    facts: factsFor(['run-1'], t3.coverage),
  });

  const result = sourceView(snapshot(rows), localPerson(), src, NOW);
  assert.equal(result.coverage.connected, true);
  assert.equal(result.coverage.state, 'scanned');
  assert.equal(result.links.length, 1);
  assert.deepEqual(result.links, [{
    key: kThread,
    projectId: 'p1',
    streamId: 'run-1',
    parentStreamId: null,
    href: buildT3ThreadLink(ENV, 't-run-1'),
  }]);
  assert.equal(activityFor(result, 'run-1').state, 'active');
  assert.equal(activityFor(result, 'run-1').reason, 'live-run');
});

// ---------------------------------------------------------------------------
// 3g exit criterion 2: disconnect after success keeps last success and the
// setup action, marks the dependent stream stale, keeps a scoped report, and
// reconnect restores the single link without duplicating it.
// ---------------------------------------------------------------------------

test('disconnect after success keeps last success and setup action, keeps a scoped report, and reconnect restores one link', () => {
  const rows = [projectRow('p1'), streamRow('run-1', 'p1', { lastActivityAt: NOW - 1000 })];
  const kThread = threadKey(HOST, ENV, T3P, 't-run-1');
  const scopedReport = receipt('evt-1', 'p1', [{ id: 'run-1', revision: 1 }]);

  // Build the connected coverage via the coverage module (configure + page).
  let cov = coverage(null, { type: 'configure', source: 't3', hostId: HOST, revision: REV }, NOW);
  cov = coverage(cov, { type: 'page', source: 't3', hostId: HOST, revision: REV, hasMore: false, truncated: false, excluded: 0, gaps: [] }, NOW);

  const connected = sources({
    t3: { threads: [thread('t-run-1', { status: 'running' })], coverage: cov, more: false },
    bindings: [binding(kThread, 'p1', 'run-1')],
    receipts: [scopedReport],
    sessions: sessions({ runIds: ['run-1'] }),
    facts: factsFor(['run-1'], cov),
  });

  const snap = snapshot(rows);
  const success = sourceView(snap, localPerson(), connected, NOW);
  assert.equal(success.links.length, 1);
  assert.equal(success.links[0].streamId, 'run-1');
  assert.equal(success.coverage.connected, true);
  assert.equal(success.coverage.lastSuccessAt, NOW);
  assert.equal(activityFor(success, 'run-1').state, 'active');
  assert.equal(activityFor(success, 'run-1').reason, 'live-run');
  assert.deepEqual(success.unmatched, [], 'a report key is never an unmatched key');

  // Disconnect via the coverage module's disconnect event. Thread data is left
  // in place to prove no stale link is cached after loss of access. The scoped
  // report is kept (it does not depend on a T3 connection).
  const disconnectedCov = coverage(cov, { type: 'disconnect', source: 't3', hostId: HOST, revision: REV }, NOW + 100);
  const disconnected = sources({
    t3: { threads: [thread('t-run-1', { status: 'running' })], coverage: disconnectedCov, more: false },
    bindings: [binding(kThread, 'p1', 'run-1')],
    receipts: [scopedReport],
    sessions: sessions({ runIds: ['run-1'] }),
    facts: factsFor(['run-1'], disconnectedCov),
  });

  const afterDisconnect = sourceView(snap, localPerson(), disconnected, NOW + 100);
  assert.deepEqual(afterDisconnect.links, [], 'no cached link survives loss of access');
  assert.equal(afterDisconnect.coverage.connected, false);
  assert.equal(afterDisconnect.coverage.lastSuccessAt, NOW, 'last success survives a disconnect');
  assert.equal(afterDisconnect.coverage.action, 'connect-t3', 'setup action survives');
  assert.equal(afterDisconnect.coverage.state, 'reports-only');
  assert.equal(activityFor(afterDisconnect, 'run-1').state, 'stale');
  assert.equal(activityFor(afterDisconnect, 'run-1').reason, 'coverage-disconnected');
  assert.deepEqual(afterDisconnect.unmatched, []);

  // Reconnect with overlapping pages (duplicate thread entries deduplicated by
  // 3b) restores the single link, still with the scoped report.
  const reconnectedCov = coverage(disconnectedCov, { type: 'page', source: 't3', hostId: HOST, revision: REV, hasMore: false, truncated: false, excluded: 0, gaps: [] }, NOW + 200);
  const reconnected = sources({
    t3: {
      threads: [thread('t-run-1', { status: 'running' }), thread('t-run-1', { status: 'running' })],
      coverage: reconnectedCov,
      more: false,
    },
    bindings: [binding(kThread, 'p1', 'run-1')],
    receipts: [scopedReport],
    sessions: sessions({ runIds: ['run-1'] }),
    facts: factsFor(['run-1'], reconnectedCov),
  });

  const restored = sourceView(snap, localPerson(), reconnected, NOW + 200);
  assert.equal(restored.links.length, 1, 'reconnect restores exactly one link');
  assert.deepEqual(restored.links, [{
    key: kThread,
    projectId: 'p1',
    streamId: 'run-1',
    parentStreamId: null,
    href: buildT3ThreadLink(ENV, 't-run-1'),
  }]);
  assert.equal(restored.coverage.connected, true);
  assert.equal(restored.coverage.lastSuccessAt, NOW + 200);
  assert.deepEqual(restored.unmatched, []);
});

// ---------------------------------------------------------------------------
// Foreign host, stale revision and missing scope are rejected before a batch
// is read, even one whose data throws on access.
// ---------------------------------------------------------------------------

test('foreign host, stale revision and missing scope are rejected before reading a batch, even one whose data throws', () => {
  const rows = [projectRow('p1'), streamRow('run-1', 'p1')];
  const snap = snapshot(rows, { revision: REV });

  const throwing = () => new Proxy({}, { get() { throw new Error('read stale batch'); } });
  const makeBatch = (overrides = {}) => ({
    hostId: HOST,
    revision: REV,
    t3: { threads: throwing(), coverage: healthyCoverage(), more: false },
    bindings: throwing(),
    receipts: throwing(),
    hooks: throwing(),
    logs: throwing(),
    sessions: throwing(),
    facts: throwing(),
    controls: throwing(),
    ...overrides,
  });

  // Wrong host alone (revision correct) — reject before touching t3/bindings.
  const wrongHost = sourceView(snap, localPerson(), makeBatch({ hostId: 'host-other' }), NOW);
  assert.deepEqual(wrongHost.activity, []);
  assert.deepEqual(wrongHost.links, []);
  assert.deepEqual(wrongHost.unmatched, []);
  assert.equal(wrongHost.coverage, null);

  // Wrong revision alone (host correct) — reject before touching t3/bindings.
  const wrongRevision = sourceView(snap, localPerson(), makeBatch({ revision: 'rev-other' }), NOW);
  assert.deepEqual(wrongRevision.activity, []);
  assert.deepEqual(wrongRevision.links, []);
  assert.equal(wrongRevision.coverage, null);

  // Stale revision: the snapshot moved to rev-2 but the batch still says rev-1.
  const staleSnapshot = snapshot(rows, { revision: 'rev-2' });
  const stale = sourceView(staleSnapshot, localPerson(), makeBatch(), NOW);
  assert.deepEqual(stale.activity, []);
  assert.deepEqual(stale.links, []);
  assert.equal(stale.coverage, null);

  // Missing scope entirely: no hostId/revision in the trusted scope.
  const noScope = { rows, unmatched: [], gaps: [] };
  const missing = sourceView(noScope, localPerson(), sources(), NOW);
  assert.deepEqual(missing.activity, []);
  assert.deepEqual(missing.links, []);
  assert.equal(missing.coverage, null);

  // A current identity still works, proving the above are not blanket empties.
  const ok = sourceView(snap, localPerson(), sources({ facts: factsFor(['run-1'], healthyCoverage()) }), NOW);
  assert.equal(ok.coverage.connected, true);
  assert.deepEqual(ok.links, []);
});

// ---------------------------------------------------------------------------
// A revoked grant (revoke mid-scan) is rejected before the old batch is read.
// ---------------------------------------------------------------------------

test('revoke mid-scan rejects the old revision before batch reads, even with throwing data', () => {
  const rows = [projectRow('p1'), streamRow('run-1', 'p1')];
  const approved = new Map([['t-run-1', { root: '/srv/a', worktree: '/srv/a/w' }]]);
  const proof = makeProof([
    { token: 'tok-1', entries: [metaEntry('t-run-1', { status: 'running', updatedAt: NOW - 2000 })] },
    { token: null, entries: [metaEntry('t-run-1', { status: 'running', updatedAt: NOW - 2000 })] },
  ]);
  const metadata = createMetadata({ now: () => NOW, proof });
  assert.equal(metadata.begin(metadataGrant({ limit: 1, approvedThreads: approved })).ok, true);
  const first = metadata.step();
  assert.equal(first.more, true, 'limit 1 leaves a second page, so the scan is still open');

  // Revoke halfway through the scan: the grant identity is gone.
  const revokedCov = metadata.revoke();
  assert.equal(revokedCov.state, 'reports-only');
  assert.equal(revokedCov.action, 'connect-t3');
  assert.equal(revokedCov.configured, false);

  // Replaying the old revision batch (whose data throws) is rejected before
  // any batch field is read, because the coverage is no longer configured.
  const throwing = () => new Proxy({}, { get() { throw new Error('read stale batch'); } });
  const oldBatch = {
    hostId: HOST,
    revision: REV,
    t3: { threads: throwing(), coverage: revokedCov, more: false },
    bindings: throwing(),
    receipts: throwing(),
    hooks: throwing(),
    logs: throwing(),
    sessions: throwing(),
    facts: throwing(),
    controls: throwing(),
  };
  const snap = snapshot(rows, { revision: REV });
  const result = sourceView(snap, localPerson(), oldBatch, NOW);
  assert.deepEqual(result.activity, []);
  assert.deepEqual(result.links, []);
  assert.deepEqual(result.unmatched, []);
  assert.equal(result.coverage, null);
});

// ---------------------------------------------------------------------------
// Agents, Brief and non-local readers never touch local sources.
// ---------------------------------------------------------------------------

test('agents, Brief and non-local readers get empty local fields and null coverage before touching sources', () => {
  const rows = [projectRow('p1'), streamRow('run-1', 'p1')];
  const snap = snapshot(rows);

  const hostileSources = new Proxy({ hostId: HOST, revision: REV }, {
    get(target, key) {
      if (key === 'hostId' || key === 'revision') return target[key];
      throw new Error('read local sources');
    },
  });

  const deniedViewers = [
    { kind: 'agent', agentId: 'A', enabled: true },
    { kind: 'brief' },
    { kind: 'person', personScope: 'remote', threadAccess: 'current' },
    { kind: 'person', threadAccess: 'revoked' },
    { kind: 'person', personScope: 'local' },
    { kind: 'person', threadAccess: 'current' },
    { kind: 'person' },
    { kind: 'nope' },
    undefined,
  ];

  for (const viewer of deniedViewers) {
    const result = sourceView(snap, viewer, hostileSources, NOW);
    assert.deepEqual(result.activity, []);
    assert.deepEqual(result.links, []);
    assert.deepEqual(result.unmatched, []);
    assert.equal(result.coverage, null);
    assert.equal(result.inventory.version, 2);
    assert.ok(Array.isArray(result.counts));
  }

  // Private sources absent (undefined) yield the same empty local fields.
  const absent = sourceView(snap, { kind: 'brief' }, undefined, NOW);
  assert.deepEqual(absent.activity, []);
  assert.equal(absent.coverage, null);
});

// ---------------------------------------------------------------------------
// No CANARY, raw T3 ids, paths or hook data leak; counts never come from
// hidden facts; coverage output is an allow-listed copy.
// ---------------------------------------------------------------------------

test('CANARY, raw T3 ids, paths, hook data and extra coverage fields never leak, and counts ignore hidden sources', () => {
  const rows = [
    projectRow('p1', { title: 'Project One' }),
    streamRow('run-1', 'p1', { latestUpdate: 'Update One' }),
    { ...goalRow('g1', 'p1'), outcome: 'Goal One' },
    { ...taskRow('t1', 'p1', { goalId: 'g1', streamId: 'run-1', accepts: 'reported' }), title: 'Task One' },
    { ...evidenceRow('e1', 'p1', 't1', { level: 'reported' }), claim: 'Evidence One' },
    // Hidden rows that must never surface or contribute to counts.
    { ...projectRow('p-hidden', { title: 'CANARY-HIDDEN-PROJECT' }), access: { person: false, agentIds: [], brief: false } },
    { ...evidenceRow('e-hidden', 'p1', 't1', { level: 'reopen', effectiveAt: NOW, reasonCode: 'REOPENED' }), access: { person: false, agentIds: [], brief: false }, claim: 'CANARY-HIDDEN-CLAIM' },
  ];
  const kThread = threadKey(HOST, ENV, T3P, 't-run-1');

  const claudeKey = sessionKey(HOST, 'claude', 'sess-1');
  const cov = {
    ...healthyCoverage(),
    secret: 'CANARY-COVERAGE-SECRET',
    path: '/srv/CANARY-PATH',
    gaps: ['map', 'CANARY-GAP', 'tasks'],
  };
  const src = sources({
    t3: {
      threads: [{ ...thread('t-run-1'), rawTitle: 'CANARY-THREAD-TITLE' }],
      coverage: cov,
      more: false,
    },
    bindings: [binding(kThread, 'p1', 'run-1')],
    facts: new Map([['run-1', { coverage: cov, path: '/srv/CANARY-PATH' }]]),
    hooks: [{ ...hookFact(claudeKey, 'stop', NOW, 'turn-1'), payload: 'CANARY-HOOK-PAYLOAD' }],
    logs: [logFact(claudeKey, 'replied', NOW)],
    receipts: [{ ...receipt('evt-1', 'p1', [{ id: 'run-1', revision: 1 }]), note: 'CANARY-RECEIPT-NOTE' }],
    sessions: sessions({ runIds: ['run-1'], saved: [{ sessionKey: claudeKey, projectId: 'p1', streamId: 'run-1' }] }),
  });

  const result = sourceView(snapshot(rows), localPerson(), src, NOW);
  const json = JSON.stringify(result);

  for (const leak of ['CANARY', '"/srv', '"threadId"', '"environmentId"', '"t3ProjectId"', '"parentKey"', '"secret"', '"path"']) {
    assert.ok(!json.includes(leak), `must not leak ${leak}`);
  }

  // The coverage copy is allow-listed: only known gaps survive.
  assert.deepEqual(result.coverage.gaps, ['map', 'tasks']);
  assert.equal(result.coverage.source, 't3');
  assert.equal(result.coverage.hostId, HOST);
  assert.equal(result.coverage.revision, REV);

  // Counts come only from the visible rows, never from hidden reopen evidence,
  // receipts, hooks or logs.
  assert.equal(result.counts[0].met, 1);

  // A receipt pointing at a hidden stream adds nothing.
  const hiddenReceipt = sources({
    ...src,
    receipts: [receipt('evt-9', 'p1', [{ id: 'hidden-stream', revision: 1 }])],
  });
  const withHidden = sourceView(snapshot(rows), localPerson(), hiddenReceipt, NOW);
  assert.deepEqual(withHidden.counts, result.counts);
  assert.deepEqual(withHidden.links, result.links);
});

// ---------------------------------------------------------------------------
// A current disconnect overlays cached healthy facts; empty controls stay safe.
// ---------------------------------------------------------------------------

test('a current disconnect overlays cached healthy facts and empty controls stay safe', () => {
  const rows = [projectRow('p1'), streamRow('run-1', 'p1', { lastActivityAt: NOW - 1000 })];
  const snap = snapshot(rows);

  const disconnectedCov = coverage(healthyCoverage(), { type: 'disconnect', source: 't3', hostId: HOST, revision: REV }, NOW + 100);
  const src = sources({
    t3: { threads: [], coverage: disconnectedCov, more: false },
    facts: factsFor(['run-1'], healthyCoverage()), // cached healthy, now stale
    controls: {},
  });

  const result = sourceView(snap, localPerson(), src, NOW + 100);
  assert.equal(result.coverage.connected, false);
  assert.equal(result.coverage.state, 'reports-only');
  assert.equal(result.coverage.action, 'connect-t3');
  assert.equal(activityFor(result, 'run-1').state, 'stale');
  assert.equal(activityFor(result, 'run-1').reason, 'coverage-disconnected');
  assert.deepEqual(result.links, []);
});

// ---------------------------------------------------------------------------
// Snapshot hide/archive/keep controls win over source overrides.
// ---------------------------------------------------------------------------

test('snapshot hide/archive/keep controls win over source overrides', () => {
  const rows = [projectRow('p1'), streamRow('run-1', 'p1', { lastActivityAt: NOW - 1000 })];

  const snap = snapshot(rows, {
    controls: { keepActive: {}, hidden: { 'run-1': true }, archived: {} },
  });
  // A hostile source override tries to keep the stream active and clear hides.
  const src = sources({
    facts: factsFor(['run-1'], healthyCoverage()),
    controls: { keepActive: { 'run-1': true }, hidden: {}, archived: {} },
  });

  const result = sourceView(snap, localPerson(), src, NOW);
  assert.equal(activityFor(result, 'run-1').state, 'hidden');
  assert.equal(activityFor(result, 'run-1').reason, 'manual-hide');
});

// ---------------------------------------------------------------------------
// Person controls survive refresh and restore without duplicating history.
// ---------------------------------------------------------------------------

test('hide and archive, refresh and restore preserve person controls without duplicating history', () => {
  const rows = [
    projectRow('p1'),
    streamRow('run-1', 'p1', { lastActivityAt: NOW - 1000 }),
    streamRow('run-2', 'p1', { lastActivityAt: NOW - 1000 }),
    goalRow('g1', 'p1'),
    taskRow('t1', 'p1', { goalId: 'g1', streamId: 'run-1', accepts: 'reported' }),
    evidenceRow('e1', 'p1', 't1', { level: 'reported' }),
  ];
  const base = snapshot(rows);
  const src = sources({ facts: factsFor(['run-1', 'run-2'], healthyCoverage()) });

  const baseline = sourceView(base, localPerson(), src, NOW);
  assert.equal(activityFor(baseline, 'run-1').state, 'active');
  assert.equal(activityFor(baseline, 'run-2').state, 'active');
  const baselineCounts = JSON.stringify(baseline.counts);

  // Hide one stream through 2e control, then refresh with the same overlay.
  const hidden = control(base, { kind: 'person' }, { id: 'run-1', action: 'hide' });
  assert.equal(hidden.ok, true);
  const hiddenView = sourceView(hidden.snapshot, localPerson(), src, NOW);
  assert.equal(activityFor(hiddenView, 'run-1').state, 'hidden');
  assert.equal(activityFor(hiddenView, 'run-1').reason, 'manual-hide');
  assert.equal(activityFor(hiddenView, 'run-2').state, 'active');

  // Archive the project, then refresh a rescan that keeps the same controls.
  // Manual hiding wins over the project archive for run-1.
  const archived = control(hidden.snapshot, { kind: 'person' }, { id: 'p1', action: 'archive' });
  assert.equal(archived.ok, true);
  const refreshed = snapshot(rows, { controls: archived.snapshot.controls });
  const archivedView = sourceView(refreshed, localPerson(), src, NOW);
  assert.equal(activityFor(archivedView, 'run-1').state, 'hidden');
  assert.equal(activityFor(archivedView, 'run-2').state, 'archived');
  assert.equal(activityFor(archivedView, 'run-2').reason, 'project-archived');
  assert.equal(JSON.stringify(archivedView.counts), baselineCounts, 'archive retains history and counts');

  // Restore the project and show the stream without duplicating history.
  const restored = control(refreshed, { kind: 'person' }, { id: 'p1', action: 'restore' });
  assert.equal(restored.ok, true);
  const afterRestore = sourceView(restored.snapshot, localPerson(), src, NOW);
  assert.equal(activityFor(afterRestore, 'run-1').state, 'hidden');
  assert.equal(activityFor(afterRestore, 'run-2').state, 'active');

  const shown = control(restored.snapshot, { kind: 'person' }, { id: 'run-1', action: 'show' });
  const finalView = sourceView(shown.snapshot, localPerson(), src, NOW);
  assert.equal(activityFor(finalView, 'run-1').state, 'active');
  assert.equal(activityFor(finalView, 'run-2').state, 'active');
  assert.equal(JSON.stringify(finalView.counts), baselineCounts);
  assert.equal(finalView.counts.length, baseline.counts.length);
});

// ---------------------------------------------------------------------------
// Frozen inputs are never mutated and every call returns fresh copies.
// ---------------------------------------------------------------------------

test('does not mutate frozen inputs and returns fresh arrays on every call', () => {
  const rows = deepFreeze([
    projectRow('p1'),
    streamRow('run-1', 'p1', { lastActivityAt: NOW - 1000 }),
  ]);
  const snap = deepFreeze(snapshot([...rows]));
  const cov = healthyCoverage();
  const src = deepFreeze(sources({
    t3: { threads: [thread('t-run-1', { status: 'running' })], coverage: cov, more: false },
    bindings: [binding(threadKey(HOST, ENV, T3P, 't-run-1'), 'p1', 'run-1')],
    sessions: sessions({ runIds: ['run-1'] }),
    facts: factsFor(['run-1'], cov),
  }));

  const first = sourceView(snap, localPerson(), src, NOW);
  assert.equal(first.links.length, 1);

  first.activity.push('x');
  first.links.push('y');
  first.unmatched.push('z');

  const second = sourceView(snap, localPerson(), src, NOW);
  assert.equal(second.activity.length, first.activity.length - 1);
  assert.equal(second.links.length, 1);
  assert.deepEqual(second.unmatched, []);
});

test('absent person controls never delegate authority to a source', () => {
  const rows = [projectRow('p1'), streamRow('run-1', 'p1', { lastActivityAt: NOW - 1000 })];
  const src = sources({ facts: factsFor(['run-1'], healthyCoverage()) });
  Object.defineProperty(src, 'controls', { get() { throw new Error('untrusted controls'); } });
  for (const controls of [undefined, null, 'invalid']) {
    const view = sourceView(snapshot(rows, { controls }), localPerson(), src, NOW);
    assert.equal(activityFor(view, 'run-1').state, 'active');
  }
});

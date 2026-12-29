/**
 * Run 6 — role-aware routing, per-role health, host model preservation, and
 * role/model/policy-aware cache keys. Synthetic data only; no keychain, no network, no UI.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createAgentFirst, scopedCacheKey } from '../server/modules/ai/agent-first.mjs';
import { DEFAULT_CLAUDE_MODEL } from '../server/modules/ai/claude-code.mjs';
import { DEFAULT_CODEX_MODEL } from '../server/modules/ai/codex.mjs';
import { DAILY_LIMIT_MESSAGE, JOBS, roleOf, splitReadJob, useOf } from '../server/modules/ai/jobs.mjs';
import { createLimits, resolveChoiceFor } from '../server/modules/ai/limits.mjs';
import { createProviders } from '../server/modules/ai/providers.mjs';
import { CLAUDE, CODEX, OLLAMA, setUp } from './server-ai-helpers.mjs';

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

const choice = (id, extra = {}) => ({ id, ...extra });
const aiOf = (id, extra = {}) => ({
  key: id,
  account: id,
  label: id,
  model: id,
  supported: true,
  batch: 10,
  isLocal: false,
  staysLocal: false,
  isBilled: false,
  price: null,
  ...extra,
});

const INTEL = choice('intelligence');
const SORT = choice('sorting');
const BACKUP = choice('backup');
const LOCAL = choice('local');
const LOCAL_2 = choice('local-2');
const CLOUD = choice('cloud');
const BRIEF = choice('brief');
const ASK = choice('ask');
const SEARCH = choice('search');

function describeFrom(map) {
  return (one) => {
    if (!one) return null;
    if (one.__ai) return one.__ai;
    const id = one.id ?? one.key ?? one.label ?? JSON.stringify(one);
    return map[id] || aiOf(id);
  };
}

function makeLimits({ config, pauses = {}, map = {}, meter = {} } = {}) {
  const desk = {
    now: () => NOW,
    data: { pauses: { ...pauses }, usage: { day: '2026-12-16' }, windows: {}, days: {} },
    config,
    describe: describeFrom(map),
    meter: {
      heldBy: () => meter.held ?? null,
      overBudget: () => meter.over ?? null,
    },
  };
  desk.limits = createLimits(desk);
  // Provider pauses live in memory since c6daa55f (docs/SORTING-PAUSES.md, "Stored pauses"), so a seeded
  // pause is made the way a failed request makes it: a rate or credit limit with a deadline, or a cause the
  // person must fix, in every lane of that AI.
  for (const [id, pause] of Object.entries(pauses)) {
    const ai = desk.describe({ id });
    const err = pause.until === null
      ? { kind: 'attention', reason: pause.reason, message: pause.message }
      : { kind: 'limit', until: pause.until, reason: pause.reason, message: pause.message };
    for (const job of [...Object.keys(JOBS), 'review']) desk.limits.pauseAfter(ai, { ...err }, { job });
  }
  return desk;
}

const AI_MAP = {
  intelligence: aiOf('intelligence', { label: 'Intelligence AI', model: 'intelligence-model' }),
  sorting: aiOf('sorting', { label: 'Sorting AI', model: 'sorting-model' }),
  backup: aiOf('backup', { label: 'Backup AI', model: 'backup-model' }),
  'backup-sorting': aiOf('backup-sorting', { label: 'Sorting Backup AI' }),
  local: aiOf('local', { isLocal: true, staysLocal: true, label: 'Local AI' }),
  'local-2': aiOf('local-2', { isLocal: true, staysLocal: true, label: 'Local AI 2' }),
  cloud: aiOf('cloud', { label: 'Cloud AI' }),
  brief: aiOf('brief', { label: 'Brief AI' }),
  ask: aiOf('ask', { label: 'Ask AI' }),
  search: aiOf('search', { label: 'Search AI' }),
};

// ---- 1. Role resolution & override precedence ---------------------------------------------------

test('mailSummary now follows the brief use, and splitReadJob routes the summary pass to intelligence', () => {
  assert.equal(useOf('mailSummary'), 'brief');
  assert.equal(roleOf('mailSummary'), 'intelligence');
  assert.equal(JOBS.mailSummary.role, 'intelligence');

  assert.deepEqual(splitReadJob('read'), { job: 'read', role: 'sorting', use: 'sorting' });
  assert.deepEqual(splitReadJob('read', { needsSummary: true }), { job: 'mailSummary', role: 'intelligence', use: 'brief' });
  assert.deepEqual(splitReadJob('brief'), { job: 'brief', role: 'intelligence', use: 'brief' });
});

test('resolveChoiceFor follows job override, use override, then the role default', () => {
  const config = {
    ai: INTEL,
    aiFor: {
      sorting: SORT,
      brief: BRIEF,
      ask: ASK,
      search: SEARCH,
    },
  };

  for (const job of ['read', 'forYou', 'mail', 'event', 'tracking']) {
    assert.equal(resolveChoiceFor(job, config), SORT, job);
  }
  for (const job of ['reason', 'judge', 'rule', 'trending']) assert.equal(resolveChoiceFor(job, config), INTEL, job);
  assert.equal(resolveChoiceFor('mailSummary', config), BRIEF, 'mailSummary follows brief, never sorting');
  assert.equal(resolveChoiceFor('brief', config), BRIEF);
  assert.equal(resolveChoiceFor('ask', config), ASK);
  assert.equal(resolveChoiceFor('search', config), SEARCH);
  assert.equal(resolveChoiceFor('speech', config), INTEL);

  // `config.aiFor.sorting` can never capture an intelligence job.
  assert.equal(resolveChoiceFor('mailSummary', { ai: INTEL, aiFor: { sorting: SORT } }), INTEL);

  // Without a dedicated sorting model, sorting follows Intelligence ("Same as Intelligence").
  assert.equal(resolveChoiceFor('read', { ai: INTEL, aiFor: {} }), INTEL);

  // Clearing a specific use override returns to the role default.
  assert.equal(resolveChoiceFor('ask', { ai: INTEL, aiFor: { ask: ASK, sorting: SORT } }), ASK);
  assert.equal(resolveChoiceFor('ask', { ai: INTEL, aiFor: { sorting: SORT } }), INTEL);

  // An explicit role override routes a pass apart from its job's usual role.
  assert.equal(resolveChoiceFor('read', { ai: INTEL, aiFor: { sorting: SORT } }, { roleOverride: 'intelligence' }), INTEL);
  assert.equal(resolveChoiceFor('read', { ai: INTEL, aiFor: { sorting: SORT } }, { roleOverride: 'sorting' }), SORT);
});

test('candidates and provider never silently switch a failed role to the other role', () => {
  const desk = makeLimits({
    config: { ai: INTEL, aiFor: { sorting: SORT } },
    map: AI_MAP,
    pauses: {
      sorting: { until: null, failures: 2, reason: 'program', message: 'Sorting needs its program, which was not found on this computer.' },
    },
  });

  // Sorting is paused and has no approved backup: it stays with Sorting, it does NOT borrow Intelligence.
  assert.deepEqual(desk.limits.candidates('read').map((one) => one.key), ['sorting']);
  assert.equal(desk.limits.provider('read').key, 'sorting');
  assert.equal(desk.limits.pauseOf('read').reason, 'program');

  // Intelligence is untouched by the sorting failure.
  assert.deepEqual(desk.limits.candidates('brief').map((one) => one.key), ['intelligence']);
  assert.equal(desk.limits.provider('brief').key, 'intelligence');
  assert.equal(desk.limits.pauseOf('brief'), null);

  const intelDesk = makeLimits({
    config: { ai: INTEL, aiFor: { sorting: SORT } },
    map: AI_MAP,
    pauses: {
      intelligence: { until: null, failures: 2, reason: 'credit', message: 'Intelligence credit is used up.' },
    },
  });
  assert.deepEqual(intelDesk.limits.candidates('brief').map((one) => one.key), ['intelligence']);
  assert.equal(intelDesk.limits.provider('brief').key, 'intelligence');
  assert.equal(intelDesk.limits.pauseOf('brief').reason, 'credit');
  assert.deepEqual(intelDesk.limits.candidates('read').map((one) => one.key), ['sorting']);
});

test('only a person-approved backup for the role is used, and per-role backup wins over global', () => {
  const desk = makeLimits({
    config: {
      ai: INTEL,
      aiFor: { sorting: SORT },
      aiBackup: BACKUP,
      aiBackupFor: { sorting: choice('backup-sorting') },
    },
    map: AI_MAP,
    pauses: {
      sorting: { until: NOW + 60_000, failures: 0, reason: 'rate_limit', message: 'Sorting rate limited.' },
    },
  });

  assert.deepEqual(desk.limits.candidates('read').map((one) => one.key), ['sorting', 'backup-sorting']);
  assert.equal(desk.limits.provider('read').key, 'backup-sorting');

  const intelDesk = makeLimits({
    config: { ai: INTEL, aiFor: { sorting: SORT }, aiBackup: BACKUP },
    map: AI_MAP,
    pauses: {
      intelligence: { until: null, failures: 2, reason: 'auth', message: 'Intelligence needs a key.' },
    },
  });
  assert.deepEqual(intelDesk.limits.candidates('brief').map((one) => one.key), ['intelligence', 'backup']);
  assert.equal(intelDesk.limits.provider('brief').key, 'backup');
});

test('a local main never falls back to a cloud backup, and localLabels stays strictly local', () => {
  const localMainCloudBackup = makeLimits({
    config: { ai: LOCAL, aiBackup: CLOUD },
    map: AI_MAP,
  });
  assert.deepEqual(localMainCloudBackup.limits.candidates('read').map((one) => one.key), ['local']);

  const localMainLocalBackup = makeLimits({
    config: { ai: LOCAL, aiBackup: LOCAL_2 },
    map: AI_MAP,
  });
  assert.deepEqual(localMainLocalBackup.limits.candidates('read').map((one) => one.key), ['local', 'local-2']);

  const noLocal = makeLimits({
    config: { ai: CLOUD, aiFor: { sorting: CLOUD }, aiBackup: CLOUD },
    map: AI_MAP,
  });
  assert.deepEqual(noLocal.limits.candidates('localLabels'), []);

  const localForLabels = makeLimits({
    config: { ai: CLOUD, aiFor: { sorting: LOCAL }, aiBackup: CLOUD },
    map: AI_MAP,
  });
  assert.deepEqual(localForLabels.limits.candidates('localLabels').map((one) => one.key), ['local']);
  assert.equal(localForLabels.limits.provider('localLabels').key, 'local');
});

// ---- 2. Per-role status (roleStatus) & withoutAi -------------------------------------------------

test('roleStatus reports sorting attention while intelligence stays ready', () => {
  const desk = makeLimits({
    config: { ai: INTEL, aiFor: { sorting: SORT } },
    map: AI_MAP,
    pauses: {
      sorting: { until: null, failures: 2, reason: 'auth', message: 'Sorting key is not accepted.' },
    },
  });

  const roles = desk.limits.roleStatus();
  assert.equal(roles.sorting.state, 'attention');
  assert.equal(roles.sorting.available, false);
  assert.equal(roles.sorting.needsSetup, true);
  assert.equal(roles.sorting.reason, 'auth');
  assert.equal(roles.sorting.message, 'Sorting key is not accepted.');

  assert.equal(roles.intelligence.state, 'ready');
  assert.equal(roles.intelligence.available, true);
  assert.equal(roles.intelligence.needsSetup, false);
  assert.equal(roles.withoutAi, false);
});

test('roleStatus says withoutAi only when both roles are unavailable, and never reports the daily limit', () => {
  const desk = makeLimits({
    config: { ai: INTEL, aiFor: { sorting: SORT } },
    map: AI_MAP,
    pauses: {
      sorting: { until: NOW + 60_000, failures: 0, reason: 'credit', message: 'Your Sorting allowance is used up for now.' },
      intelligence: { until: null, failures: 2, reason: 'program', message: 'Intelligence needs its program, which was not found on this computer.' },
    },
  });

  const roles = desk.limits.roleStatus();
  assert.equal(roles.sorting.state, 'paused');
  assert.equal(roles.sorting.available, false);
  assert.equal(roles.sorting.needsSetup, true, 'credit means the person must set something up again');
  assert.equal(roles.sorting.reason, 'credit');
  assert.notEqual(roles.sorting.message, DAILY_LIMIT_MESSAGE);

  assert.equal(roles.intelligence.state, 'attention');
  assert.equal(roles.intelligence.available, false);
  assert.equal(roles.intelligence.needsSetup, true);
  assert.equal(roles.intelligence.reason, 'program');

  assert.equal(roles.withoutAi, true);
});

test('roleStatus distinguishes none and unsupported from provider pauses', () => {
  const none = makeLimits({ config: { ai: null }, map: AI_MAP }).limits.roleStatus();
  assert.equal(none.sorting.state, 'none');
  assert.equal(none.sorting.available, false);
  assert.equal(none.sorting.needsSetup, true);
  assert.equal(none.intelligence.state, 'none');
  assert.equal(none.withoutAi, true);

  const unsupportedMap = { unsupported: aiOf('unsupported', { supported: false, label: 'Old AI' }) };
  const unsupported = makeLimits({ config: { ai: choice('unsupported') }, map: { ...AI_MAP, ...unsupportedMap } }).limits.roleStatus();
  assert.equal(unsupported.sorting.state, 'unsupported');
  assert.equal(unsupported.sorting.available, false);
  assert.equal(unsupported.sorting.needsSetup, true);
  assert.equal(unsupported.intelligence.state, 'unsupported');
  assert.equal(unsupported.withoutAi, true);
});

test('status exposes roles to the person door only, never through the agents door', async (t) => {
  const { start } = await setUp(t, { config: { ai: CLAUDE } });
  const running = await start();

  const person = running.status({ name: 'person' });
  assert.ok(person.roles, 'person status has roles');
  assert.equal(person.roles.withoutAi, false);
  assert.equal(person.roles.intelligence.available, true);
  assert.equal(person.roles.sorting.available, true);

  const agents = running.status({ name: 'agents' });
  assert.equal(agents.roles, undefined, 'agent status never has roles');

  const routeStatus = (await running.call('GET /api/ai/status')).status;
  assert.equal(routeStatus.roles, undefined, 'GET /api/ai/status is an agents-door route and never leaks roles');
});

// ---- 3. Choices aliases & roles overview --------------------------------------------------------

test('choices accept intelligence as an alias for main, and overview returns role choices', async (t) => {
  const { start, file } = await setUp(t, { config: { ai: CLAUDE } });
  const running = await start();

  const first = await running.call('GET /api/ai/choices');
  assert.deepEqual(first.roles, { intelligence: CLAUDE, sorting: null, assistant: null, sortingFollowsIntelligence: true });

  await running.call('POST /api/ai/choices', { use: 'intelligence', choice: CODEX });
  assert.deepEqual((await file.read()).ai, CODEX);

  await running.call('POST /api/ai/choices', { use: 'sorting', choice: OLLAMA });
  assert.deepEqual((await file.read()).aiFor, { sorting: OLLAMA });

  const withSorting = await running.call('GET /api/ai/choices');
  assert.deepEqual(withSorting.roles, { intelligence: CODEX, sorting: OLLAMA, assistant: null, sortingFollowsIntelligence: false });

  await running.call('POST /api/ai/choices', { use: 'sorting', choice: null });
  assert.deepEqual((await file.read()).aiFor, {});

  const cleared = await running.call('GET /api/ai/choices');
  assert.deepEqual(cleared.roles, { intelligence: CODEX, sorting: null, assistant: null, sortingFollowsIntelligence: true });

  await assert.rejects(
    running.call('POST /api/ai/choices', { use: 'intelligence', choice: null }),
    { code: 'invalid_request' },
  );
});

// ---- 4. Host / launching model preservation ------------------------------------------------------

test('a CLI choice keeps its host model instead of downgrading to the default, and default still works', async () => {
  const asked = [];
  const desk = {
    dataDir: '/tmp/counterphase-ai-usage-6',
    now: () => NOW,
    askClaude: async (request) => { asked.push(['claude', request.model]); return { text: 'ok' }; },
    askCodex: async (request) => { asked.push(['codex', request.model]); return { text: 'ok' }; },
    askLocal: async () => ({ text: 'ok' }),
    askCloud: async () => ({ text: 'ok' }),
    talkClaude: null,
    readClaude: null,
    readCodex: null,
    readCloud: null,
    credentials: {},
    config: { ai: { type: 'cli', cli: 'claude', model: 'default' } },
  };
  const describe = createProviders(desk);

  const opus = describe({ type: 'cli', cli: 'claude', model: 'default', hostModel: 'claude-opus-5-5' });
  assert.equal(opus.model, 'claude-opus-5-5');
  await opus.ask({});
  assert.deepEqual(asked[0], ['claude', 'claude-opus-5-5']);

  const plain = describe({ type: 'cli', cli: 'claude', model: 'default' });
  assert.equal(plain.model, DEFAULT_CLAUDE_MODEL);
  assert.equal(plain.model, 'haiku');
  await plain.ask({});
  assert.deepEqual(asked[1], ['claude', 'haiku']);

  const codex = describe({ type: 'cli', cli: 'codex', model: 'default' });
  assert.equal(codex.model, DEFAULT_CODEX_MODEL);

  // `config.aiHostModel[cli]` applies only when the choice is the Intelligence AI itself.
  desk.config.ai = { type: 'cli', cli: 'claude', model: 'default' };
  desk.config.aiHostModel = { claude: 'claude-opus-5-5' };
  const intelligence = describe(desk.config.ai);
  assert.equal(intelligence.model, 'claude-opus-5-5');

  // A different CLI choice does not borrow that host model.
  const sorting = describe({ type: 'cli', cli: 'codex', model: 'default' });
  assert.equal(sorting.model, DEFAULT_CODEX_MODEL);
});

// ---- 5. Role, model & policy-aware cache keys ----------------------------------------------------

test('scopedCacheKey is backwards-compatible without role/model/policy and scoped with them', () => {
  assert.equal(scopedCacheKey('brief', 'item-1'), 'brief:item-1');
  assert.equal(scopedCacheKey('brief', 'item-1', {}), 'brief:item-1');
  assert.equal(scopedCacheKey('brief', 'item-1', { role: 'sorting' }), 'brief:item-1|r=sorting|m=|p=');
  assert.equal(
    scopedCacheKey('brief', 'item-1', { role: 'sorting', model: 'model-a', policyVersion: 1 }),
    'brief:item-1|r=sorting|m=model-a|p=1',
  );
  assert.equal(
    scopedCacheKey('brief', 'item-1', { role: 'intelligence', model: '', policyVersion: undefined }),
    'brief:item-1|r=intelligence|m=|p=',
  );
});

test('agent-first cache keys miss when role, model or policy version changes', async () => {
  let asked = 0;
  const agentFirst = createAgentFirst({
    now: () => NOW,
    hasAi: () => true,
    isWeakOrLocal: () => false,
    data: { agentSortingBudget: 100 },
  });
  const runOnce = (options) => agentFirst.run({
    area: 'test',
    job: 'read',
    cacheKey: 'entry-1',
    contentKey: 'content-1',
    role: options.role,
    model: options.model,
    policyVersion: options.policyVersion,
    ask: async () => { asked += 1; return 'agent-value'; },
    fallback: () => 'fallback-value',
  });

  const tuple = { role: 'sorting', model: 'model-a', policyVersion: 1 };

  const first = await runOnce(tuple);
  assert.equal(first.source, 'agent');
  assert.equal(first.value, 'agent-value');
  assert.equal(asked, 1);

  const hit = await runOnce(tuple);
  assert.equal(hit.source, 'cache');
  assert.equal(hit.value, 'agent-value');
  assert.equal(asked, 1, 'same tuple is a hit');

  assert.equal((await runOnce({ ...tuple, model: 'model-b' })).source, 'agent');
  assert.equal(asked, 2, 'model change misses');

  assert.equal((await runOnce({ ...tuple, role: 'intelligence' })).source, 'agent');
  assert.equal(asked, 3, 'role change misses');

  assert.equal((await runOnce({ ...tuple, policyVersion: 2 })).source, 'agent');
  assert.equal(asked, 4, 'policy version change misses');

  assert.equal((await runOnce(tuple)).source, 'cache', 'original tuple is still cached');
  assert.equal(asked, 4);

  agentFirst.clearCacheForRole('sorting');
  assert.equal((await runOnce(tuple)).source, 'agent', 'clearing a role drops its cached entries');
  assert.equal(asked, 5);
});

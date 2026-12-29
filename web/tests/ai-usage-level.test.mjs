import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_DAILY_CALL_BUDGET } from '../server/modules/ai/agent-first.mjs';
import {
  JOBS,
  ORIGINS,
  ROLES,
  createAsk,
  createSender,
  isAutomatic,
  originFor,
  roleOf,
} from '../server/modules/ai/jobs.mjs';
import { createRoutes } from '../server/modules/ai/routes.mjs';
import { createSaved, readSaved } from '../server/modules/ai/saved.mjs';
import {
  DEFAULT_PRESET,
  PRESETS,
  USAGE_LEVEL_VERSION,
  isUsageLevel,
  legacyBudgetOf,
  migrateUsageLevel,
} from '../server/modules/ai/usage-level.mjs';

const EXPECTED_JOBS = [
  'read',
  'forYou',
  'localLabels',
  'feedLabels',
  'mail',
  'mailReply',
  'mailSummary',
  'reason',
  'judge',
  'rule',
  'event',
  'ask',
  'search',
  'trending',
  'brief',
  'tracking',
  'speech',
  'setupProbe',
  'itemSummary',
  'itemLonger',
  'itemNote',
  'sourceWeek',
  'translate',
];

const SORTING_JOBS = ['read', 'forYou', 'localLabels', 'feedLabels', 'mail', 'event', 'tracking'];
const INTELLIGENCE_JOBS = ['reason', 'judge', 'rule', 'trending', 'mailReply', 'mailSummary', 'ask', 'search', 'brief', 'speech', 'setupProbe', 'itemSummary', 'itemLonger', 'itemNote', 'sourceWeek', 'translate'];

test('usage-level migration covers presets, custom, missing, invalid and existing v1 records', () => {
  assert.equal(USAGE_LEVEL_VERSION, 1);
  assert.equal(DEFAULT_PRESET, 'low');
  assert.deepEqual(PRESETS, { low: 24, standard: 72, high: 144, unlimited: null, off: 0 });

  assert.deepEqual(migrateUsageLevel({ agentSortingBudget: 0 }), { version: 1, preset: 'off', limit: 0 });
  assert.deepEqual(migrateUsageLevel({ agentSortingBudget: 8 }), { version: 1, preset: 'custom', limit: 8 });
  assert.deepEqual(migrateUsageLevel({ agentSortingBudget: 24 }), { version: 1, preset: 'low', limit: 24 });
  assert.deepEqual(migrateUsageLevel({ agentSortingBudget: 72 }), { version: 1, preset: 'standard', limit: 72 });
  assert.deepEqual(migrateUsageLevel({ agentSortingBudget: 37 }), { version: 1, preset: 'custom', limit: 37 });

  assert.deepEqual(migrateUsageLevel({}), { version: 1, preset: 'low', limit: 24 });
  assert.deepEqual(migrateUsageLevel(null), { version: 1, preset: 'low', limit: 24 });
  assert.deepEqual(migrateUsageLevel(undefined), { version: 1, preset: 'low', limit: 24 });
  assert.deepEqual(migrateUsageLevel({ agentSortingBudget: 'x' }), { version: 1, preset: 'low', limit: 24 });
  assert.deepEqual(migrateUsageLevel({ agentSortingBudget: -1 }), { version: 1, preset: 'low', limit: 24 });
  assert.deepEqual(migrateUsageLevel({ agentSortingBudget: 999 }), { version: 1, preset: 'low', limit: 24 });

  // Existing valid v1 record takes precedence over legacy budget.
  assert.deepEqual(
    migrateUsageLevel({
      usageLevel: { version: 1, preset: 'unlimited', limit: null },
      agentSortingBudget: 8,
    }),
    { version: 1, preset: 'unlimited', limit: null },
  );
  assert.deepEqual(
    migrateUsageLevel({
      usageLevel: { version: 1, preset: 'custom', limit: 45 },
      agentSortingBudget: 24,
    }),
    { version: 1, preset: 'custom', limit: 45 },
  );
  for (const [preset, limit] of [['low', 8], ['standard', 24], ['high', 72]]) {
    assert.deepEqual(migrateUsageLevel({ usageLevel: { version: 1, preset, limit } }), { version: 1, preset: 'custom', limit });
  }
  assert.deepEqual(migrateUsageLevel({ usageLevel: { version: 1, preset: 'off', limit: 0 }, agentSortingBudget: 72 }),
    { version: 1, preset: 'off', limit: 0 });
  // Invalid version falls back to legacy budget migration.
  assert.deepEqual(
    migrateUsageLevel({
      usageLevel: { version: 2, preset: 'standard', limit: 72 },
      agentSortingBudget: 8,
    }),
    { version: 1, preset: 'custom', limit: 8 },
  );
});

test('isUsageLevel validates presets, custom bounds and rejects malformed inputs', () => {
  assert.equal(isUsageLevel({ preset: 'low' }), true);
  assert.equal(isUsageLevel({ preset: 'standard', limit: 72 }), true);
  assert.equal(isUsageLevel({ version: 1, preset: 'high', limit: 144 }), true);
  assert.equal(isUsageLevel({ preset: 'unlimited' }), true);
  assert.equal(isUsageLevel({ version: 1, preset: 'unlimited', limit: null }), true);
  assert.equal(isUsageLevel({ preset: 'off' }), true);
  assert.equal(isUsageLevel({ preset: 'off', limit: 0 }), true);
  assert.equal(isUsageLevel({ preset: 'custom', limit: 1 }), true);
  assert.equal(isUsageLevel({ preset: 'custom', limit: 37 }), true);
  assert.equal(isUsageLevel({ preset: 'custom', limit: MAX_DAILY_CALL_BUDGET }), true);

  assert.equal(isUsageLevel(null), false);
  assert.equal(isUsageLevel('standard'), false);
  assert.equal(isUsageLevel({}), false);
  assert.equal(isUsageLevel({ preset: 'bogus' }), false);
  assert.equal(isUsageLevel({ preset: 'low', limit: 72 }), false);
  assert.equal(isUsageLevel({ preset: 'unlimited', limit: 0 }), false);
  assert.equal(isUsageLevel({ preset: 'custom' }), false);
  assert.equal(isUsageLevel({ preset: 'custom', limit: 0 }), false);
  assert.equal(isUsageLevel({ preset: 'custom', limit: -1 }), false);
  assert.equal(isUsageLevel({ preset: 'custom', limit: MAX_DAILY_CALL_BUDGET + 1 }), false);
  assert.equal(isUsageLevel({ version: 2, preset: 'low' }), false);
  assert.equal(isUsageLevel({ preset: 'low', extra: true }), false);
});

test('legacyBudgetOf maps every preset and never maps unlimited to 0', () => {
  assert.equal(legacyBudgetOf({ version: 1, preset: 'off', limit: 0 }), 0);
  assert.equal(legacyBudgetOf({ version: 1, preset: 'custom', limit: 8 }), 8);
  assert.equal(legacyBudgetOf({ version: 1, preset: 'low', limit: 24 }), 24);
  assert.equal(legacyBudgetOf({ version: 1, preset: 'standard', limit: 72 }), 72);
  assert.equal(legacyBudgetOf({ version: 1, preset: 'custom', limit: 37 }), 37);

  const unlimitedBudget = legacyBudgetOf({ version: 1, preset: 'unlimited', limit: null });
  assert.equal(unlimitedBudget, MAX_DAILY_CALL_BUDGET);
  assert.notEqual(unlimitedBudget, 0);
});

test('saved round trip (migrate -> write -> read) preserves preset and leaves today counts untouched', async () => {
  const tables = {};
  const store = {
    readRecords: (name) => structuredClone(tables[name] || {}),
    saveRecords: (records) => {
      for (const [name, value] of Object.entries(records)) {
        tables[name] = structuredClone(value);
      }
    },
    cleanBasis: () => {},
  };

  const todayCounts = {
    agentSorting: { day: '2026-12-16', calls: 5, byJob: { read: 5 }, byDay: { '2026-12-16': 5 } },
    usage: { day: '2026-12-16', items: 11, opened: 2, calls: 7 },
  };

  // Start from legacy file without usageLevel (agentSortingBudget: 72 -> standard).
  const initial = await readSaved({
    store,
    settings: {
      read: async () => ({
        format: 'counterphase-ai-1',
        agentSortingBudget: 72,
        ...todayCounts,
      }),
    },
  });
  assert.deepEqual(initial.data.usageLevel, { version: 1, preset: 'standard', limit: 72 });
  assert.equal(initial.data.agentSortingBudget, 72);
  assert.deepEqual(initial.data.agentSorting, todayCounts.agentSorting);
  assert.deepEqual(initial.data.usage, todayCounts.usage);

  // Switch to unlimited, write, and read back from store.
  initial.data.usageLevel = { version: 1, preset: 'unlimited', limit: null };
  const saver = createSaved({
    store,
    data: initial.data,
    onWarning: () => {},
    events: { forgetOldEvents: () => {} },
    labels: { purgeRevoked: () => {} },
    taste: { tables: () => ({}) },
  });
  await saver.save();

  assert.deepEqual(tables.ai_state.settings.usageLevel, { version: 1, preset: 'unlimited', limit: null });
  assert.equal(tables.ai_state.settings.agentSortingBudget, MAX_DAILY_CALL_BUDGET);

  const reloaded = await readSaved({ store, settings: { read: async () => null } });
  assert.deepEqual(reloaded.data.usageLevel, { version: 1, preset: 'unlimited', limit: null });
  assert.equal(reloaded.data.agentSortingBudget, MAX_DAILY_CALL_BUDGET);
  assert.deepEqual(reloaded.data.agentSorting, todayCounts.agentSorting);
  assert.deepEqual(reloaded.data.usage, todayCounts.usage);
});

test('POST /api/ai/settings accepts usageLevel and keeps agentSortingBudget in step', async () => {
  const data = {
    mode: 'background',
    dailyItems: 20,
    dailyOpened: 10,
    usageLevel: { version: 1, preset: 'low', limit: 24 },
    agentSortingBudget: 24,
    results: {},
  };
  let savedCount = 0;
  const routes = createRoutes({
    store: { touch: () => {}, events: { emit() {} } },
    now: () => 0,
    data,
    readConfig: () => ({}),
    doors: { person: { name: 'person' } },
    status: () => ({ usageLevel: data.usageLevel, agentSortingBudget: data.agentSortingBudget }),
    lessons: { list: () => [] },
    saved: { save: async () => { savedCount += 1; } },
    calls: { wake: () => {} },
  });
  const settingsRoute = routes.find((r) => r.method === 'POST' && r.path === '/api/ai/settings');
  assert.ok(settingsRoute);

  await settingsRoute.handle({ body: { usageLevel: { preset: 'unlimited' } } });
  assert.deepEqual(data.usageLevel, { version: 1, preset: 'unlimited', limit: null });
  assert.equal(data.agentSortingBudget, MAX_DAILY_CALL_BUDGET);

  await settingsRoute.handle({ body: { usageLevel: { preset: 'custom', limit: 37 } } });
  assert.deepEqual(data.usageLevel, { version: 1, preset: 'custom', limit: 37 });
  assert.equal(data.agentSortingBudget, 37);

  await settingsRoute.handle({ body: { agentSortingBudget: 8 } });
  assert.deepEqual(data.usageLevel, { version: 1, preset: 'custom', limit: 8 });
  assert.equal(data.agentSortingBudget, 8);
  assert.equal(savedCount, 3);

  await assert.rejects(
    () => settingsRoute.handle({ body: { usageLevel: { preset: 'custom', limit: 0 } } }),
    /Check the setting and try again\./,
  );
});

test('registered AI jobs each have the expected role', () => {
  assert.deepEqual(Object.keys(JOBS).sort(), [...EXPECTED_JOBS].sort());
  assert.deepEqual(ROLES, ['sorting', 'intelligence']);

  for (const job of Object.keys(JOBS)) {
    const role = roleOf(job);
    assert.ok(ROLES.includes(role), `Expected ${job} role "${role}" to be in ROLES`);
    assert.equal(JOBS[job].role, role);
  }
  for (const job of SORTING_JOBS) assert.equal(roleOf(job), 'sorting');
  for (const job of INTELLIGENCE_JOBS) assert.equal(roleOf(job), 'intelligence');
  assert.equal(roleOf('nonexistentJob'), 'sorting');
});

test('isAutomatic and originFor enforce door and claimed origin rules', () => {
  assert.deepEqual(ORIGINS, ['automatic', 'direct-person', 'agent', 'unknown']);

  assert.equal(isAutomatic('direct-person'), false);
  assert.equal(isAutomatic('automatic'), true);
  assert.equal(isAutomatic('agent'), true);
  assert.equal(isAutomatic('unknown'), true);
  assert.equal(isAutomatic(undefined), true);

  assert.equal(originFor({ door: 'agents', claimed: 'direct-person' }), 'agent');
  assert.equal(originFor({ door: 'agents', claimed: 'automatic' }), 'agent');
  assert.equal(originFor({ door: 'agents' }), 'agent');
  assert.equal(originFor({ door: 'person', claimed: 'direct-person' }), 'direct-person');
  assert.equal(originFor({ door: 'person', claimed: 'automatic' }), 'automatic');
  assert.equal(originFor({ door: 'person' }), 'unknown');
  assert.equal(originFor({ claimed: 'direct-person' }), 'unknown');
  assert.equal(originFor({ claimed: 'automatic' }), 'automatic');
  assert.equal(originFor({}), 'unknown');
  assert.equal(originFor(), 'unknown');
});

test('send passes job, role and origin meta to meter.begin and createAsk forwards origin', async () => {
  const calls = [];
  const fakeMeter = {
    async begin(ai, use, size, meta) {
      calls.push({ ai, use, size, meta });
      return () => {};
    },
  };
  const fakeDoor = { getItem: (id) => (id === 'item-1' ? { id } : null) };
  const fakeAi = { label: 'Fake AI', supported: true, ask: async () => ({ text: 'ok' }) };
  const send = createSender({
    doors: { agents: fakeDoor },
    abort: new AbortController(),
    meter: fakeMeter,
  });

  const directRes = await send('ask', fakeAi, {
    ids: ['item-1'],
    systemPrompt: 'sys',
    prompt: 'hello',
    origin: 'direct-person',
  });
  assert.equal(directRes.text, 'ok');
  assert.deepEqual(calls[0].meta, { job: 'ask', role: 'intelligence', origin: 'direct-person' });
  assert.equal(calls[0].use, 'ask');
  assert.equal(calls[0].size, 8);

  await send('read', fakeAi, {
    ids: ['item-1'],
    systemPrompt: 'sys',
    prompt: 'feed',
  });
  assert.deepEqual(calls[1].meta, { job: 'read', role: 'sorting', origin: 'unknown' });

  const ask = createAsk({
    limits: {
      provider: () => fakeAi,
      blockedBy: () => null,
      resume: () => {},
      pauseAfter: () => {},
      isPaused: () => false,
    },
    send,
    saved: { saveSoon: () => {} },
    store: { touch: () => {}, events: { emit() {} } },
  });

  const askRes = await ask(
    'mailSummary',
    { ids: ['item-1'], systemPrompt: 'sys', prompt: 'summarise' },
    { origin: 'direct-person' },
  );
  assert.equal(askRes.text, 'ok');
  assert.deepEqual(calls[2].meta, { job: 'mailSummary', role: 'intelligence', origin: 'direct-person' });

  // Nested call with origin already on request preserves it when no options.origin is passed.
  await ask('search', { ids: ['item-1'], systemPrompt: 'sys', prompt: 'find', origin: 'agent' });
  assert.deepEqual(calls[3].meta, { job: 'search', role: 'intelligence', origin: 'agent' });
});

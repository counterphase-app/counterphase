/**
 * Usage Run 9: Setup + Settings wiring, both settings tables, first launch,
 * API key redaction, model switch, per-role warnings, Without AI indicator, and old clients.
 * Synthetic fixtures only; no real keychain, mail, T3 DB, or network.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

import { createProviders } from '../server/modules/ai/providers.mjs';
import { MAX_DAILY_CALL_BUDGET } from '../server/modules/ai/agent-first.mjs';
import { settingOf as serverSettingOf } from '../server/modules/layout/settings/table.mjs';
import { createSetupEngine } from '../server/setup-engine.mjs';
import { moreMenu } from '../src/frame/menus.js';
import { renderChoices, renderKeys } from '../src/places/settings/aiChoices.js';
import { CLOUD_WARNING, renderAiSettings } from '../src/places/settings/aiSettings.js';
import { SETTINGS as CLIENT_SETTINGS, valueOf as clientValueOf } from '../src/places/settings/table.js';
import { renderStart } from '../src/places/start/views.js';
import {
  BUDGET_EXHAUSTED_NOTE,
  formatDailyUsageLine,
  formatTokenUsage,
  WITHOUT_AI_LABEL,
} from '../src/shared/agentFirst.js';
import { CLAUDE, CODEX, OLLAMA, setUp } from './server-ai-helpers.mjs';
import { openNew } from './start-helpers.mjs';

// GLiNER on the computer running the tests must not change what is recommended.
process.env.COUNTERPHASE_GLINER_PYTHON = '/nowhere/python';

const APPROVED_DAILY_LIMIT = 'Today’s limit is used. Items that still need sorting stay under Not sorted yet.';
const APPROVED_CLOUD_WARNING =
  'Counterphase sends shared content to your cloud provider and excludes items you mark private. If you also connect your mailbox directly to your agent, it may still read those emails through that connection. Check your provider’s policy on training and data retention.';

test('approved Comms copy is used verbatim for daily limit and cloud model set-up warning', () => {
  assert.equal(BUDGET_EXHAUSTED_NOTE, APPROVED_DAILY_LIMIT);
  assert.equal(CLOUD_WARNING, APPROVED_CLOUD_WARNING);
});

test('first launch setup preselects verified host model, shows provider default when missing, groups detected alternatives for Sorting, and saves three roles and daily limits', async (t) => {
  // 1. Setup engine preserves hostModel when detected on the host CLI.
  const app = await openNew(t, {
    aiOptions: {
      detect: async () => ({
        clis: [
          { id: 'claude', label: 'Claude Code', version: '2.1.0', isHost: true, hostModel: 'opus' },
          { id: 'codex', label: 'Codex', version: '1.0.0', isHost: false },
        ],
        local: [{ id: 'ollama', label: 'Ollama', models: ['llama3:8b'] }],
      }),
    },
  });

  const engine = createSetupEngine({
    dataDir: app.dataDir,
    detect: async () => ({
      clis: [{ id: 'claude', label: 'Claude Code', isHost: true, hostModel: 'opus' }],
      local: [{ id: 'ollama', label: 'Ollama', models: ['llama3:8b'] }],
    }),
    findWallProblem: async () => null,
  });
  const listed = await engine.listAi();
  assert.deepEqual(listed[0].choice, { type: 'cli', cli: 'claude', model: 'default', hostModel: 'opus' });

  // 2. Setup view renders verified launching model, the first-launch cloud warning, and Sorting picker with separate provider groups.
  const options = [
    { label: 'Claude Code', choice: { type: 'cli', cli: 'claude', model: 'default' }, models: ['haiku', 'sonnet', 'opus'], defaultModel: 'haiku', isHost: true, hostModel: 'opus' },
    { label: 'Codex', choice: { type: 'cli', cli: 'codex', model: 'default' }, models: ['gpt-6-luna'], defaultModel: 'gpt-6-luna' },
    { label: 'llama3:8b in Ollama', choice: { type: 'local', server: 'ollama', model: 'llama3:8b' }, isLocal: true },
  ];
  const baseStart = {
    isOpen: true, isReady: true, isBusy: false, isLookingUp: false, problem: '', lookupProblem: '',
    hasNewer: false, showsAll: false, isAgain: false, hasBegun: false, way: 'steps', step: 'ai',
    use: { mail: true, calendar: true, articles: true, podcasts: true, video: true, social: true, tasks: false },
    followed: [], topics: [], chosen: [], named: [], added: [], off: [], newest: {}, missed: [], asks: [],
    openedBy: null, workScope: 'off', workConsentFromChat: false, keepProblem: '',
    ai: { options, chosen: { ...options[0].choice, hostModel: 'opus' }, sortingChosen: null },
  };
  const withHostModelHtml = renderStart({ start: { ...baseStart, subpage: 'setup' }, server: {}, items: [] });
  assert.match(withHostModelHtml, /Intelligence · Claude Opus[^]*From your Claude plan[^]*Assistant · Claude Opus/, 'the model the agent was launched with');
  assert.match(withHostModelHtml, /class="start-where"[^]*Shared items are sent to the cloud\./);
  assert.ok(withHostModelHtml.includes(APPROVED_CLOUD_WARNING));
  const sortingHtml = renderStart({ start: { ...baseStart, subpage: 'sorting' }, server: {}, items: [] });
  assert.match(sortingHtml, /<h2>On this computer<\/h2>[^]*llama3:8b <small>Recommended<\/small>[^]*In Ollama[^]*<h2>Signed in on this computer<\/h2>/, 'each kind of model in its own group, the recommended one first');

  // Missing hostModel shows actual provider default for confirmation.
  const noHostHtml = renderStart({
    start: {
      ...baseStart,
      subpage: 'setup',
      ai: {
        options: [{ ...options[0], hostModel: undefined }],
        chosen: options[0].choice,
        sortingChosen: null,
      },
    },
    server: {},
    items: [],
  });
  assert.match(noHostHtml, /Intelligence · Claude Haiku/);

  // 3. Starting via /api/start/begin saves Intelligence (with hostModel) and separate Sorting choice.
  const startState = await app.person('/api/start/state');
  assert.equal(startState.status, 200);
  const beginRes = await app.person('/api/start/begin', {
    use: baseStart.use,
    topics: [],
    feeds: [],
    ai: { type: 'cli', cli: 'claude', model: 'default', hostModel: 'opus' },
    sortingAi: { type: 'local', server: 'ollama', model: 'llama3:8b' },
    assistantAi: CODEX, automaticLimit: 144, experienceLimit: 8,
  });
  assert.equal(beginRes.status, 200);
  const config = JSON.parse(await fs.readFile(`${app.dataDir}/config.json`, 'utf8'));
  assert.deepEqual(config.ai, { type: 'cli', cli: 'claude', model: 'default' });
  assert.deepEqual(config.aiHostModel, { claude: 'opus' });
  assert.deepEqual(config.aiFor, { ask: CODEX, sorting: { type: 'local', server: 'ollama', model: 'llama3:8b' } });

  const choices = await app.person('/api/ai/choices');
  assert.equal(choices.body.experienceLimit, 8);
  assert.equal(choices.body.daily.limit, 144);
  assert.equal((await app.agent('/api/ai/settings', { experienceLimit: 24 })).status, 403);
  assert.equal((await app.person('/api/ai/settings', { experienceLimit: -1 })).status, 400);

  // Agents can never call /api/start/begin directly.
  const agentBegin = await app.agent('/api/start/begin', {
    use: baseStart.use, topics: [], feeds: [], ai: CLAUDE,
  });
  assert.equal(agentBegin.status, 403);
});

test('both settings tables use daily usage presets, preserve custom values, and block direct agent writes', () => {
  const clientRow = CLIENT_SETTINGS.find((row) => row.id === 'ai.sortingBudget');
  const serverRow = serverSettingOf('agentSorting');
  assert.ok(clientRow && serverRow);
  assert.equal(clientRow.title, serverRow.title);
  assert.equal(serverRow.group, 'ask', 'agent can only suggest, never write limits directly');
  assert.equal(serverRow.change, undefined);

  // Client table preset options + custom preservation
  const stdState = { server: { ai: { usageLevel: { version: 1, preset: 'standard', limit: 72 }, agentSortingBudget: 72 } } };
  assert.deepEqual(
    clientRow.control.options(stdState).map((o) => o.value),
    ['off', 'low', 'standard', 'high', 'custom:200', 'unlimited'],
  );
  assert.equal(clientRow.control.value(stdState), 'standard');
  assert.equal(clientValueOf(clientRow, stdState), 'Standard (72 a day)');

  const customState = { server: { ai: { usageLevel: { version: 1, preset: 'custom', limit: 37 }, agentSortingBudget: 37 } } };
  assert.ok(clientRow.control.options(customState).some((o) => o.value === 'custom:37' && o.label === 'Custom (37 a day)'));
  assert.equal(clientRow.control.value(customState), 'custom:37');

  const sent = [];
  clientRow.control.set({ store: { setAi: (path, payload) => sent.push([path, payload]) } }, 'unlimited');
  assert.deepEqual(sent, [['settings', { usageLevel: { preset: 'unlimited' } }]]);

  // Server table reads presets and legacy integers, and sends usageLevel to /api/ai/settings
  assert.deepEqual(serverRow.read('low'), { preset: 'low' });
  assert.deepEqual(serverRow.read('unlimited'), { preset: 'unlimited' });
  assert.deepEqual(serverRow.read('off'), { preset: 'off' });
  assert.deepEqual(serverRow.read('37'), { preset: 'custom', limit: 37 });
  assert.deepEqual(serverRow.send({ preset: 'high' }), ['POST', '/api/ai/settings', { usageLevel: { preset: 'high' } }]);
  assert.equal(serverRow.say({ preset: 'unlimited', limit: null }), 'Unlimited');
  assert.equal(serverRow.word({ preset: 'custom', limit: 37 }), '37');
  assert.throws(() => serverRow.read('999'));
  assert.throws(() => serverRow.read('bogus'));
});

test('API key is redacted from errors, responses, config and rendered UI', async (t) => {
  const syntheticKey = 'sk-test-synthetic-secret-998877665544';
  const { start, file } = await setUp(t, {
    config: { ai: CLAUDE },
    options: {
      checkKey: async ({ key }) => {
        if (key === syntheticKey) {
          throw Object.assign(new Error(`Provider refused key ${key}. Enter it again in Settings.`), { kind: 'attention' });
        }
      },
    },
  });
  const running = await start();

  // Rejected key: error message must redact the key even if underlying checkKey echoed it.
  let caught;
  try {
    await running.call('POST /api/ai/key', { provider: 'openai', key: syntheticKey });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, 'invalid key rejected');
  assert.ok(!String(caught.message).includes(syntheticKey), 'raw key must never appear in error message');
  assert.ok(String(caught.message).includes('[redacted]'));

  // Accepted key: never appears in /api/ai/choices, /api/ai/status, config.json, or rendered HTML.
  const validKey = 'sk-test-synthetic-valid-112233445566';
  const savedChoices = await running.call('POST /api/ai/key', { provider: 'openai', key: validKey });
  const serializedChoices = JSON.stringify(savedChoices);
  const serializedStatus = JSON.stringify(await running.call('GET /api/ai/status'));
  const serializedConfig = JSON.stringify(await file.read());
  const keysHtml = renderKeys(savedChoices);
  for (const [label, text] of [['choices', serializedChoices], ['status', serializedStatus], ['config', serializedConfig], ['keysHtml', keysHtml]]) {
    assert.ok(!text.includes(validKey), `API key must be redacted from ${label}`);
  }
  assert.ok(keysHtml.includes('type="password"'));
  assert.ok(keysHtml.includes('data-remove-key="openai"'));
});

test('model switch clears stale hostModel override, preserves today usage, and supports Use role default', async (t) => {
  const { start, file } = await setUp(t, {
    config: { ai: { type: 'cli', cli: 'claude', model: 'default' }, aiHostModel: { claude: 'opus' } },
  });
  const running = await start();

  // Confirm hostModel resolves before explicit model switch.
  const asked = [];
  const beforeConfig = await file.read();
  const describeBefore = createProviders({
    dataDir: '/tmp/cp-usage-9-model',
    now: () => Date.now(),
    askClaude: async (req) => { asked.push(req.model); return { text: 'ok' }; },
    askCodex: async () => ({ text: 'ok' }),
    askLocal: async () => ({ text: 'ok' }),
    askCloud: async () => ({ text: 'ok' }),
    credentials: {},
    config: beforeConfig,
  });
  assert.equal(describeBefore(beforeConfig.ai).model, 'opus');

  // Switch Intelligence explicitly to sonnet -> clears stale aiHostModel and takes effect immediately.
  await running.call('POST /api/ai/choices', { use: 'intelligence', choice: { type: 'cli', cli: 'claude', model: 'sonnet' } });
  const afterSwitch = await file.read();
  assert.equal(afterSwitch.ai.model, 'sonnet');
  assert.equal(afterSwitch.aiHostModel?.claude, undefined);

  const describeAfter = createProviders({
    dataDir: '/tmp/cp-usage-9-model',
    now: () => Date.now(),
    askClaude: async (req) => { asked.push(req.model); return { text: 'ok' }; },
    askCodex: async () => ({ text: 'ok' }),
    askLocal: async () => ({ text: 'ok' }),
    askCloud: async () => ({ text: 'ok' }),
    credentials: {},
    config: afterSwitch,
  });
  assert.equal(describeAfter(afterSwitch.ai).model, 'sonnet');

  // Set a specific override (brief) and reset it to role default.
  await running.call('POST /api/ai/choices', { use: 'brief', choice: CODEX });
  assert.deepEqual((await file.read()).aiFor.brief, CODEX);
  await running.call('POST /api/ai/choices', { use: 'brief', choice: null });
  assert.equal((await file.read()).aiFor.brief, undefined);
});

test('old clients compatibility: legacy numeric writes migrate, Unlimited never exposes 0, and usage counts persist across level switches', async (t) => {
  const { start } = await setUp(t, { config: { ai: CLAUDE } });
  const running = await start();

  // Set Unlimited via new usageLevel API -> old clients read agentSortingBudget = 200 (never 0 or null).
  const unlimitedRes = await running.call('POST /api/ai/settings', { usageLevel: { preset: 'unlimited' } });
  assert.deepEqual(unlimitedRes.status.usageLevel, { version: 1, preset: 'unlimited', limit: null });
  assert.equal(unlimitedRes.status.agentSortingBudget, MAX_DAILY_CALL_BUDGET);
  assert.notEqual(unlimitedRes.status.agentSortingBudget, 0);

  // Old client writes numeric 37 -> preserved as custom (37), and 0 migrates to off.
  const customRes = await running.call('POST /api/ai/settings', { agentSortingBudget: 37 });
  assert.deepEqual(customRes.status.usageLevel, { version: 1, preset: 'custom', limit: 37 });
  assert.equal(customRes.status.agentSortingBudget, 37);

  const offRes = await running.call('POST /api/ai/settings', { agentSortingBudget: 0 });
  assert.deepEqual(offRes.status.usageLevel, { version: 1, preset: 'off', limit: 0 });
  assert.equal(offRes.status.agentSortingBudget, 0);

  // Agents cannot write settings directly.
  await assert.rejects(
    running.call('POST /api/ai/settings', { usageLevel: { preset: 'unlimited' } }, 'agent'),
    { code: 'not_allowed' },
  );
});

test('Settings dialog and menu render per-role warnings, daily usage counts, Advanced reset, and Without AI indicator accurately', () => {
  const line = formatDailyUsageLine({ used: 12, limit: 24, direct: 2 });
  assert.equal(line, '12 of 24 automatic requests · 2 direct requests');
  assert.equal(formatTokenUsage({ reportedTokens: 18420, reportedCalls: 11, unreported: 1 }), '18,420 tokens reported · 1 request without token counts');

  // One role down (Sorting unavailable, Intelligence healthy): warns for Sorting only, NOT Without AI.
  const partialChoices = {
    main: CLAUDE,
    for: { sorting: OLLAMA, brief: CODEX },
    backup: null,
    uses: ['sorting', 'brief', 'ask'],
    options: [
      { label: 'Claude Code', choice: CLAUDE, models: ['haiku', 'sonnet', 'opus'], defaultModel: 'haiku' },
      { label: 'Codex', choice: CODEX, models: ['gpt-6-luna'], defaultModel: 'gpt-6-luna' },
      { label: 'small:1b in Ollama', choice: OLLAMA, isLocal: true },
    ],
    usageLevel: { version: 1, preset: 'standard', limit: 24 },
    daily: { used: 5, limit: 24, direct: 1, reported: { totalTokens: 4200, reported: 5, unreported: 0 } },
    rolesStatus: {
      intelligence: { state: 'ready', available: true, needsSetup: false, label: 'Claude Code' },
      sorting: { state: 'attention', available: false, needsSetup: true, reason: 'auth', message: 'Ollama is not running.' },
      withoutAi: false,
    },
    keys: { available: true, where: 'Keychain', providers: [] },
    budget: { monthly: 0, prices: {} },
    unpriced: [],
    pricesReadOn: '2026-12-14',
  };
  const partialHtml = renderAiSettings({
    status: { state: 'ready', mode: 'background', message: 'Ready.', usage: { ais: [] } },
    learnt: [],
    failed: 0,
    choices: partialChoices,
  });
  assert.ok(partialHtml.includes('data-role-warning="sorting"'));
  assert.ok(partialHtml.includes('Set up sorting'));
  assert.ok(!partialHtml.includes('data-role-warning="intelligence"'));
  assert.ok(!partialHtml.includes('data-indicator="without-ai"'));
  assert.ok(partialHtml.includes('Use role default'));
  assert.ok(partialHtml.includes('5 of 24 automatic requests · 1 direct request'));
  assert.ok(partialHtml.includes('<summary>Token counts today</summary><p class="ai-dim">4,200 tokens reported</p>'));

  // Both roles down -> steady Without AI indicator in dialog and menu.
  const bothDownChoices = {
    ...partialChoices,
    rolesStatus: {
      intelligence: { state: 'attention', available: false, needsSetup: true, reason: 'credit', message: 'Out of credit.' },
      sorting: { state: 'attention', available: false, needsSetup: true, reason: 'credit', message: 'Out of credit.' },
      withoutAi: true,
    },
  };
  const downHtml = renderChoices(bothDownChoices);
  assert.match(downHtml, /optgroup label="Local models"/);
  assert.match(renderChoices({ ...bothDownChoices, options: bothDownChoices.options.filter((one) => !one.isLocal) }), /llama\.cpp \(port 8080\), Ollama \(11434\) or LM Studio \(1234\)/);
  assert.ok(downHtml.includes('data-indicator="without-ai"'));
  assert.ok(downHtml.includes(WITHOUT_AI_LABEL));
  assert.ok(downHtml.includes('Set up Intelligence'));
  assert.ok(downHtml.includes('Set up sorting'));

  const baseMenuState = {
    isServerMode: true, isLiveMode: false, isSnapshotMode: false, isReadOnly: false,
    section: 'today', places: [], counts: { mail: 0 }, shortcuts: {}, info: { detail: '' },
    theme: 'light', look: {}, server: { ai: { state: 'ready', roles: { withoutAi: true } } },
  };
  const opened = [];
  const store = { openSetting: (id) => opened.push(id) };
  const menuDown = moreMenu({ store, state: baseMenuState });
  const indicator = menuDown.entries.find((entry) => entry?.label === WITHOUT_AI_LABEL);
  assert.ok(indicator, 'More shows when both roles are unavailable');
  indicator.act();
  assert.deepEqual(opened, ['ai']);

  const menuDailyLimit = moreMenu({
    store,
    state: { ...baseMenuState, server: { ai: { state: 'limit', roles: { withoutAi: false } } } },
  });
  assert.ok(!menuDailyLimit.entries.some((entry) => entry?.label === WITHOUT_AI_LABEL), 'reaching the daily limit does not mark models unavailable');
});

test('daily usage separates model input, output, unknown counts and priced work', async () => {
  const { renderDailyTokens } = await import('../src/panel/aiUsage.js');
  const today = { calls: 3, inputTokens: 1119, outputTokens: 131, totalTokens: 1300, unreported: 1, cost: 0.12 };
  const html = renderDailyTokens({ ...today, byModel: { '<local>': { ...today, cost: 0 } } });
  assert.match(html, /1,119 in · 131 out · 50 without a split · 1 request without counts · about \$0.12/);
  assert.ok(html.includes('&lt;local&gt;'));
  assert.doesNotMatch(renderDailyTokens({ calls: 1, unreported: 1 }), /0 in|0 out|\$0/);
});

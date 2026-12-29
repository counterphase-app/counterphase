import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { AiError } from '../server/modules/ai/errors.mjs';
import { createAsk, createSender, JOBS, useOf } from '../server/modules/ai/jobs.mjs';
import { createLimits } from '../server/modules/ai/limits.mjs';
import { createMeter } from '../server/modules/ai/meter.mjs';
import { CLAUDE, CODEX, OLLAMA, OPENAI, setUp, settle, T0, until } from './server-ai-helpers.mjs';

const HOUR = 3_600_000;
/** Who sorted, in order. The review after a sort is a job of its own and comes when it can. */
const sorters = (asked) => asked.filter(({ isReview }) => !isReview).map(({ by }) => by);
const away = () => { throw new AiError('temporary', 'It is not running.'); };
const usedUp = (until_ = T0 + 2 * HOUR) => () => { throw new AiError('limit', 'Your Claude allowance is used up for now.', { until: until_ }); };
const OWN = { type: 'api', provider: 'custom', address: 'http://192.168.1.5:8080/v1', model: 'mine' };

test('sorting follows the main AI, or has its own, and a change counts while it runs', async (t) => {
  const { asked, start, change, replies } = await setUp(t, { config: { ai: CLAUDE } });
  const running = await start();
  await running.add(1);
  await until(() => running.summaries().length === 1);
  await change({ aiFor: { sorting: OLLAMA } });
  await settle();
  await running.add(2);
  await until(() => running.summaries().length === 2);
  assert.deepEqual(sorters(asked), ['claude', 'ollama']);

  // Changed in the middle of a question: that one is finished and kept, and the next goes to the new one.
  replies.ollama = async () => { await change({ aiFor: {}, ai: CODEX }); };
  await running.add(3, 4, 5, 6, 7, 8);
  await until(() => running.summaries().length === 8);
  assert.deepEqual(sorters(asked), ['claude', 'ollama', 'ollama', 'codex']);
  assert.equal(new Set(asked.flatMap(({ titles }) => titles)).size, 8, 'nothing was sent twice');
});

test('every job asks the AI that was chosen for it, and only that one', async () => {
  for (const job of Object.keys(JOBS)) {
    const asked = [];
    let now = T0;
    const desk = /** @type {any} */ ({
      now: () => now, data: { mode: 'background', pauses: {}, windows: {}, days: {}, usage: {} }, abort: new AbortController(), saved: { save: async () => {}, saveSoon() {} }, store: { touch() {} },
      doors: { agents: { getItem: () => ({}) } }, config: { ai: 'main', aiFor: { [useOf(job) === 'sorting' && JOBS[job].role === 'intelligence' ? job : useOf(job)]: 'own' }, aiBackup: 'backup' },
      describe: (name) => name && { key: name, account: name, label: name, supported: true, ...(JOBS[job].localOnly ? { isLocal: true, staysLocal: true } : {}), ask: async () => { asked.push(name); if (desk.broken?.includes(name)) away(); return { text: `by ${name}` }; } },
    });
    desk.meter = createMeter(desk);
    desk.limits = createLimits(desk);
    desk.send = createSender(desk);
    const ask = () => createAsk(desk)(job, { ids: [], systemPrompt: '', prompt: '' });
    assert.deepEqual(await ask(), { text: 'by own', by: 'own' }, job);
    desk.broken = ['own'];
    assert.equal((await ask()).by, 'backup');
    desk.broken = ['own', 'backup'];
    await assert.rejects(ask(), { kind: 'temporary' });
    await assert.rejects(ask(), { kind: 'temporary' });
    assert.deepEqual(asked, job === 'read'
      ? ['own', 'own', 'backup', 'backup', 'backup']
      : ['own', 'own', 'backup', 'own', 'backup', 'own', 'backup'], job);
    now += 2_001;
    desk.config = { ai: 'main' };
    assert.equal((await ask()).by, 'main');
  }
});

test('the backup reads the same items once, and the main AI goes on by itself after the reset', async (t) => {
  const { asked, start, clock, replies } = await setUp(t, { config: { ai: CLAUDE, aiBackup: OLLAMA }, replies: { claude: usedUp() } });
  let running = await start();
  await running.add(1, 2);
  await until(() => running.summaries().length === 2);
  assert.deepEqual(running.summaries().map(([, by]) => by), ['Ollama', 'Ollama']);
  assert.match(running.status().message, /^Ollama helps out\. Your Claude allowance is used up/);
  await running.stop();
  running = await start();
  await running.add(3);
  await until(() => running.summaries().length === 3);
  delete replies.claude;
  clock.at += 2 * HOUR + 1000;
  await running.add(4);
  await until(() => running.summaries().length === 4);
  assert.deepEqual(sorters(asked), ['claude', 'ollama', 'claude', 'ollama', 'claude'], 'the primary is rechecked after a restart');
  assert.equal(running.status().state, 'ready');
});

test('a local choice never goes to a cloud by itself', async (t) => {
  for (const ai of [OLLAMA, OWN]) {
    for (const aiBackup of [CLAUDE, OPENAI, OWN, { ...OWN, address: 'https://ai.example.com/v1' }]) {
      const { asked, start, credentials } = await setUp(t, { config: { ai, aiBackup }, replies: { ollama: away, custom: away } });
      credentials.secrets.set('openai', 'invented-key');
      const running = await start();
      await running.add(1);
      await until(() => running.status({ name: 'person' }).sortingJobs.feed.reason === 'retry');
      await settle(30);
      assert.deepEqual([...new Set(asked.map(({ by }) => by))], [ai === OWN ? 'custom' : 'ollama'], JSON.stringify(aiBackup));
      assert.notEqual(running.status().state, 'attention');
      await running.stop();
    }
  }
  const { asked, start } = await setUp(t, { config: { ai: OLLAMA, aiBackup: { type: 'local', server: 'lmstudio', model: 'other' } }, replies: { ollama: away } });
  const running = await start();
  await running.add(1);
  await until(() => running.summaries().length === 1);
  assert.deepEqual(asked.map(({ by }) => by), ['ollama', 'lmstudio']);
});

test('a malformed batch leaves no half result and splits without involving the backup', async (t) => {
  const { asked, start, clock, replies } = await setUp(t, { config: { ai: OPENAI, aiBackup: CLAUDE }, replies: { openai: () => ({ text: '{"items":[{"n":1,"importance":50,"summ' }) } });
  const running = await start();
  await running.add(1, 2);
  await until(() => asked.length === 1 && running.status().state !== 'working');
  for (let i = 0; i < 4; i += 1) {
    clock.at += 3 * HOUR;
    await settle();
  }
  assert.deepEqual(running.summaries(), []);
  assert.deepEqual(asked.map(({ by }) => by), ['openai', 'openai', 'openai', 'openai'], 'two full requests and two isolated items, all on the chosen provider');
  assert.deepEqual(asked.map(({ titles }) => titles.length), [2, 2, 1, 1]);
  delete replies.openai;
  await running.add(3);
  await until(() => running.summaries().length === 1);
  assert.equal((await running.call('GET /api/ai/status')).failed, 2);
});

test('a locked password store does not hide the AI that needs no key', async (t) => {
  const { start, credentials } = await setUp(t, { config: { ai: CLAUDE }, options: { detect: async () => ({ clis: [{ id: 'claude', label: 'Claude Code' }], local: [] }) } });
  credentials.has = async () => { throw new Error('locked'); };
  const running = await start();
  const { keys, options, main } = await running.call('GET /api/ai/choices');
  assert.deepEqual([keys.isLocked, keys.providers.every(({ stored }) => !stored), main], [true, true, CLAUDE]);
  assert.ok(options.some(({ choice }) => choice.cli === 'claude'));
});

test('where the wall can not be built, Claude Code and Codex are not offered, and the person hears why', async (t) => {
  const found = { clis: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }], local: [{ id: 'ollama', label: 'Ollama', models: ['small:1b'] }] };
  let problem = 'Install it.';
  const { start, credentials } = await setUp(t, { options: { platform: 'linux', detect: async () => found, findWallProblem: async (platform) => (platform === 'linux' ? problem : null) } });
  credentials.availability = async () => ({ available: false, reason: 'No keyring.' });
  const running = await start();
  const without = await running.call('GET /api/ai/choices');
  assert.deepEqual([without.options.map(({ label }) => label), without.unusable, without.programProblem, without.keys], [['small:1b in Ollama'], ['Claude Code', 'Codex'], 'Install it.', { available: false, reason: 'No keyring.', providers: [] }]);
  await assert.rejects(running.call('POST /api/ai/key', { provider: 'openai', key: 'invented-key-123456' }), { message: 'No keyring.' });
  problem = null;
  const works = await running.call('GET /api/ai/choices');
  assert.deepEqual([works.options.map(({ label }) => label), works.unusable], [['Claude Code', 'Codex', 'small:1b in Ollama'], []]);
});

test('the choices of Settings are checked, saved and used, and leave the rest of the file alone', async (t) => {
  const { start, file, credentials } = await setUp(t, {
    config: { ai: CLAUDE, accounts: 'later', other: { kept: true } },
    options: { detect: async () => ({ clis: [{ id: 'claude', label: 'Claude Code' }, { id: 'agy', label: 'Antigravity' }], local: [{ id: 'ollama', label: 'Ollama', models: ['small:1b'] }] }) },
  });
  const running = await start();
  const first = await running.call('GET /api/ai/choices');
  assert.deepEqual(first.options.map(({ label }) => label), ['Claude Code', 'small:1b in Ollama'], 'nothing that can not work');
  assert.ok(Array.isArray(first.unusable));
  assert.deepEqual([first.uses, first.backup, first.main], [['sorting', 'brief', 'ask', 'search', 'speech'], null, CLAUDE], 'only jobs that exist');

  const choose = (body, by) => running.call('POST /api/ai/choices', body, by);
  await Promise.all([choose({ use: 'backup', choice: OLLAMA }), choose({ use: 'sorting', choice: OLLAMA }), running.call('POST /api/ai/budget', { monthly: 5 })]);
  const saved = await file.read();
  assert.deepEqual([saved.ai, saved.aiBackup, saved.aiFor, saved.aiBudget, saved.accounts, saved.other], [CLAUDE, OLLAMA, { sorting: OLLAMA }, { monthly: 5 }, 'later', { kept: true }]);
  await choose({ use: 'sorting', choice: null });
  await choose({ use: 'backup', choice: null });
  assert.deepEqual([(await file.read()).aiFor, (await file.read()).aiBackup], [{}, undefined]);

  for (const bad of [{}, { use: 'main', choice: null }, { use: 'extra', choice: OLLAMA }, { use: 'main', choice: { type: 'cli', cli: 'agy' } }, { use: 'main', choice: { type: 'none' } }, { use: 'backup', choice: OPENAI }, { use: 'main', choice: { ...OLLAMA, model: 'default' } }]) {
    await assert.rejects(choose(bad), { code: 'invalid_request' }, JSON.stringify(bad));
  }
  for (const by of ['agent', 'ask']) await assert.rejects(choose({ use: 'main', choice: OLLAMA }, by), { code: 'not_allowed' });
  assert.deepEqual((await file.read()).ai, CLAUDE);
  assert.equal(credentials.secrets.size, 0);
});

test('a key is tried, kept only in the password store, and never comes out again', async (t) => {
  let problem = null;
  const { start, file, credentials, dataDir } = await setUp(t, { config: { ai: CLAUDE }, options: { checkKey: async () => { if (problem) throw problem; } } });
  const running = await start();
  const KEY = 'invented-key-123456';
  const add = (body) => running.call('POST /api/ai/key', body);
  problem = new AiError('attention', 'OpenAI did not accept the key. Enter it again in Settings.');
  await assert.rejects(add({ provider: 'openai', key: KEY }), (err) => err.code === 'invalid_request' && err.message.endsWith('Nothing was saved.') && !err.message.includes(KEY));
  assert.equal(credentials.secrets.size, 0);
  problem = null;
  const answer = await add({ provider: 'openai', key: ` ${KEY}\n` });
  assert.equal(credentials.secrets.get('openai'), KEY);
  assert.ok(answer.options.some(({ label }) => label === 'OpenAI key'));
  await running.call('POST /api/ai/choices', { use: 'main', choice: OPENAI });

  await add({ provider: 'custom', address: 'https://ai.example.com/v1/', model: 'mine', key: KEY, use: 'backup' });
  assert.deepEqual([credentials.secrets.get('custom'), (await file.read()).aiBackup], [`https://ai.example.com|${KEY}`, { ...OWN, address: 'https://ai.example.com/v1' }]);
  for (const address of ['http://ai.example.com/v1', 'https://a:b@ai.example.com', 'https://ai.example.com/?key=x', 'file:///etc/hosts', 'nothing']) {
    await assert.rejects(add({ provider: 'custom', address, model: 'mine' }), { code: 'invalid_request' }, address);
  }
  const seen = JSON.stringify([await running.call('GET /api/ai/choices'), await running.call('GET /api/ai/usage'), running.status()]);
  const files = await Promise.all((await fs.readdir(dataDir, { recursive: true, withFileTypes: true })).filter((one) => one.isFile()).map((one) => fs.readFile(path.join(one.parentPath, one.name), 'latin1')));
  assert.ok(![seen, ...files].some((text) => text.includes(KEY)));

  await running.call('POST /api/ai/key/remove', { provider: 'custom' });
  assert.deepEqual([credentials.secrets.has('custom'), (await file.read()).aiBackup], [false, undefined]);
});

test('with "Only when I open something" the Brief does not ask, and a click of the person does', async (t) => {
  const { asked, start } = await setUp(t, { config: { ai: CLAUDE } });
  const running = await start();
  await running.call('POST /api/ai/settings', { mode: 'open' });
  const question = { ids: [], systemPrompt: '', prompt: '{"items":[]}', schema: {} };
  await assert.rejects(running.askAs('brief', question), { name: 'AiError', kind: 'attention' });
  assert.equal(asked.length, 0);
  await running.askAs('reason', question, { isAsked: true });
  assert.equal(asked.length, 1);
});

test('legacy Codex allowance preserves usage and stays capped until an explicit change', async (t) => {
  const { start, store, asked } = await setUp(t, { config: { ai: { ...CODEX, model: 'luna' } } });
  store.saveRecords({ ai_state: { settings: { agentSortingBudget: 72, subscriptionPausePercent: 75 } } });
  const { dayOf } = await import('../server/modules/ai/day.mjs');
  for (let i = 0; i < 72; i++) {
    assert.equal(store.aiAttempts.reserve({ id: `legacy-${i}`, day: dayOf(T0), at: T0, limit: 72, automatic: true }).ok, true);
    store.aiAttempts.settle(`legacy-${i}`, { outcome: 'answered' });
  }

  const running = await start();
  const choices = () => running.call('GET /api/ai/choices');
  const expanded = await choices();
  assert.deepEqual([expanded.daily.used, expanded.daily.limit, expanded.subscriptionPausePercent], [72, 72, 75]);
  assert.equal(store.readRecords('ai_state').settings.usageLevel.limit, 72, 'saved at startup');
  await running.add(1);
  assert.equal((await choices()).daily.used, 72);
  assert.equal(asked.length, 0);
  await running.call('POST /api/ai/settings', { usageLevel: { preset: 'custom', limit: 73 } });
  await until(() => running.summaries().length === 1);
  assert.ok(asked.some(({ by, model }) => by === 'codex' && model === 'luna'));
  assert.ok((await choices()).daily.used > 72);
  await running.call('POST /api/ai/settings', { usageLevel: { preset: 'standard' } });
  await running.stop();

  const restarted = await start();
  assert.equal((await restarted.call('GET /api/ai/choices')).daily.limit, 72);
});

test('saved automatic allowances retain their numeric limits across providers', async (t) => {
  for (const [label, config, preset, limit, expected, mode] of [
    ['local', { ai: OLLAMA }, 'high', 72, 72],
    ['metered', { ai: OPENAI }, 'high', 72, 72],
    ['metered backup', { ai: CODEX, aiBackup: OPENAI }, 'high', 72, 72],
    ['metered sorting', { ai: CODEX, aiFor: { sorting: OPENAI } }, 'high', 72, 72],
    ['paused', { ai: CODEX }, 'high', 72, 72, 'off'],
    ['off', { ai: CODEX }, 'off', 0, 0],
    ['low', { ai: CODEX }, 'low', 8, 8],
    ['standard', { ai: CODEX }, 'standard', 24, 24],
    ['custom', { ai: CODEX }, 'custom', 72, 72],
    ['larger', { ai: CODEX }, 'custom', 200, 200],
    ['unlimited', { ai: CODEX }, 'unlimited', null, null],
  ]) {
    await t.test(label, async (t) => {
      const { start, store } = await setUp(t, { config });
      store.saveRecords({ ai_state: { settings: { mode, usageLevel: { preset, limit, version: 1 } } } });
      const app = await start();
      assert.equal((await app.call('GET /api/ai/choices')).daily.limit, expected);
    });
  }
});

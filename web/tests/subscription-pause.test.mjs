import assert from 'node:assert/strict';
import test from 'node:test';

import { createConfigFile } from '../server/config.mjs';
import { createStartModule } from '../server/modules/start/index.mjs';
import { newRecord } from '../server/modules/start/record.mjs';
import { JsonFile } from '../server/storage.mjs';
import { renderAiSettings } from '../src/places/settings/aiSettings.js';
import { renderStartSubscriptionPause } from '../src/places/start/subscriptionPause.js';
import { CLAUDE, FEED, OLLAMA, setUp, T0, until } from './server-ai-helpers.mjs';
import { startFeature } from './server-door-helpers.mjs';

const HOUR = 3_600_000;

test('reported subscription usage follows the saved threshold and leaves direct requests available', async (t) => {
  const { asked, start, store } = await setUp(t, {
    config: { ai: CLAUDE, aiBudget: { monthly: 21 } },
    options: { readClaude: async () => [{ name: 'week', used: 0.75, resetsAt: T0 + HOUR }] },
  });
  let running = await start();
  const settings = (subscriptionPausePercent, by = 'person') => running.call('POST /api/ai/settings', { subscriptionPausePercent }, by);
  const choices = () => running.call('GET /api/ai/choices');
  const before = await choices();
  assert.equal(before.subscriptionPausePercent, 75);

  await running.add(1, 2);
  await until(() => running.status().state === 'paused');
  assert.match(running.status().message, /75% of this week’s allowance/);
  assert.equal(asked.length, 0);
  const { id } = store.listItems([FEED]).find(({ title }) => title === 'Post 1');
  const summary = () => running.call('POST /api/ai/summary', { id, viewer: 'viewer-1' });
  await until(async () => (await summary()).state === 'done');
  assert.equal(asked.length, 1);

  await assert.rejects(settings(95, 'agent'), { code: 'not_allowed' });
  for (const value of [0, 76, '85', 95.5, null, {}]) {
    await assert.rejects(settings(value), { code: 'invalid_request' });
  }
  assert.equal((await choices()).subscriptionPausePercent, 75);
  assert.equal((await settings(85)).status.subscriptionPausePercent, 85);
  await until(() => running.summaries().length === 2);
  await settings(25);
  assert.match(running.status().message, /75% of this week’s allowance, past the 25% limit you set/);
  await running.stop();

  running = await start();
  const after = await choices();
  assert.equal(after.subscriptionPausePercent, 25);
  assert.equal(after.daily.limit, before.daily.limit);
  assert.deepEqual(after.budget, before.budget);
  assert.match(renderAiSettings({ ...(await running.call('GET /api/ai/status')), choices: after }), /id="ai-subscription-pause"[\s\S]*?<option value="25" selected>/);
});

test('setup keeps its draft across restart and applies it for a sorting-only subscription', async (t) => {
  const { dataDir, start, store } = await setUp(t, { options: { readClaude: async () => [] } });
  const file = createConfigFile(dataDir);
  const settings = new JsonFile(`${dataDir}/modules/start.json`);
  await settings.write({ setup: newRecord() });
  const ai = await start();
  const request = async (method, path, body, by) => {
    if (path === '/api/choices/modules') return { modules: [] };
    if (path === '/api/brief/greeting') return { ok: true };
    return ai.call(`${method} ${path}`, body, by);
  };
  const openSetup = () => startFeature(createStartModule({ loadCatalogueFn: async () => ({ topics: [] }) }), {
    dataDir, store, settings, request, accounts: { list: () => [] },
  });
  let setup = await openSetup();
  t.after(() => setup.stop());
  const call = (name, body, by = 'person') => setup.routes.find(({ path }) => path === `/api/start/${name}`).handle({ body, by }).then(({ body }) => body);
  const threshold = async () => (await ai.call('GET /api/ai/choices')).subscriptionPausePercent;
  const choices = { ai: OLLAMA, sortingAi: CLAUDE };

  await assert.rejects(call('save', { subscriptionPausePercent: 95 }, 'agent'), { code: 'not_allowed' });
  await assert.rejects(call('save', { subscriptionPausePercent: 76 }), { code: 'invalid_request' });
  await assert.rejects(call('begin', { ...choices, subscriptionPausePercent: '95' }), { code: 'invalid_request' });
  await call('save', { subscriptionPausePercent: 60 });
  assert.equal(await threshold(), 75, 'the draft takes effect when setup begins');
  await setup.stop();
  setup = await openSetup();
  assert.equal((await call('state')).subscriptionPausePercent, 60);
  await call('begin', choices);
  assert.equal(await threshold(), 60);
  assert.deepEqual((await file.read()).aiFor.sorting, CLAUDE);

  await call('finish', {});
  await call('again', {});
  assert.equal((await call('state')).subscriptionPausePercent, null, 'setup can use the current settings without a draft');
  await call('begin', choices);
  assert.equal(await threshold(), 60);
});

test('setup renders the full set of percentages for either subscription role', () => {
  const local = { choice: OLLAMA };
  const cli = { choice: CLAUDE };
  const start = { ai: { subscriptionPausePercent: 85 } };
  const sortingOnly = renderStartSubscriptionPause(start, local, cli);
  assert.match(sortingOnly, /data-action="start-subscription-pause"/);
  assert.deepEqual([...sortingOnly.matchAll(/<option value="(\d+)"/g)].map(([, value]) => Number(value)), [25, 50, 60, 70, 75, 80, 85, 90, 95]);
  assert.match(sortingOnly, /<option value="85" selected>/);
  assert.match(renderStartSubscriptionPause({ ...start, subscriptionPausePercent: 25 }, cli, null), /<option value="25" selected>/);
  assert.match(renderStartSubscriptionPause({ ai: {} }, cli, null), /<option value="75" selected>/);
  assert.equal(renderStartSubscriptionPause(start, local, null), '');
});

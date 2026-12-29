/**
 * The default usage level of a new profile: Unlimited when every role runs on a subscription CLI or this computer,
 * High with a paid key or Jev. Existing profiles keep their level. Synthetic settings only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createConfigFile } from '../server/config.mjs';
import { effectiveUsageLevel, isUnmetered } from '../server/modules/ai/usage-level.mjs';
import { migrateUsageLevel } from '../server/modules/ai/usage-level.mjs';
import { setupLimits } from '../src/places/start/model.js';
import { AiError } from '../server/modules/ai/errors.mjs';
import { CLAUDE, settle, setUp, T0 } from './server-ai-helpers.mjs';
import { openNew } from './start-helpers.mjs';

const codex = { type: 'cli', cli: 'codex', model: 'gpt-6.2-sol' };
const luna = { ...codex, model: 'gpt-6-luna' };
const claude = { type: 'cli', cli: 'claude', model: 'default' };
const local = { type: 'local', server: 'ollama', model: 'small:4b' };
const key = { type: 'api', provider: 'openai', model: 'default' };
const jev = { type: 'decision', provider: 'jev' };

test('setup suggests Unlimited for a CLI or local model and High with a paid key or Jev', () => {
  assert.equal(setupLimits({ ai: { chosen: codex, sortingChosen: luna } }).usageLevel.preset, 'unlimited');
  assert.equal(setupLimits({ ai: { chosen: claude } }).usageLevel.preset, 'unlimited');
  assert.equal(setupLimits({ ai: { chosen: codex, sortingChosen: local } }).usageLevel.preset, 'unlimited');
  assert.equal(setupLimits({ ai: { chosen: key } }).usageLevel.preset, 'high');
  assert.equal(setupLimits({ ai: { chosen: codex, assistantChosen: key } }).usageLevel.preset, 'high');
  assert.equal(setupLimits({ ai: { chosen: codex, sortingChosen: jev } }).usageLevel.preset, 'high');
  // A choice the person made stays, and Unlimited is not kept for a paid key.
  assert.equal(setupLimits({ ai: { chosen: codex }, usageLevel: { preset: 'high' } }).usageLevel.preset, 'high');
  assert.equal(setupLimits({ ai: { chosen: codex }, usageLevel: { preset: 'low' } }).usageLevel.preset, 'low');
  assert.equal(setupLimits({ ai: { chosen: key }, usageLevel: { preset: 'unlimited' } }).usageLevel.preset, 'high');
});

test('a new Codex profile starts with Unlimited, and a paid key brings the count of High back', async (t) => {
  const { person, dataDir } = await openNew(t);
  const started = await person('/api/start/begin', { ai: codex, sortingAi: luna, jobMode: 'custom' });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const choices = async () => (await person('/api/ai/choices')).body;
  assert.equal((await choices()).usageLevel.preset, 'unlimited');
  assert.equal((await choices()).daily.limit, null);
  const file = createConfigFile(dataDir);
  await file.write({ ...await file.read(), aiFor: { ...(await file.read()).aiFor, ask: key } });
  assert.equal((await choices()).daily.limit, 144, 'a paid key in the routing: High');
});

test('setup with Low chosen on a CLI keeps Low', async (t) => {
  const { person } = await openNew(t);
  const started = await person('/api/start/begin', { ai: codex, usageLevel: { preset: 'low' } });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal((await person('/api/ai/choices')).body.daily.limit, 24);
});

test('existing profiles keep the level they have', () => {
  assert.deepEqual(migrateUsageLevel({ usageLevel: { version: 1, preset: 'high', limit: 144 } }), { version: 1, preset: 'high', limit: 144 });
  assert.deepEqual(migrateUsageLevel({ agentSortingBudget: 72 }), { version: 1, preset: 'standard', limit: 72 });
  // Only the default of setup follows the routing; an explicit High stays High on a CLI.
  const desk = { config: { ai: codex }, data: { usageLevel: { version: 1, preset: 'high', limit: 144 } } };
  assert.equal(effectiveUsageLevel(desk).limit, 144);
  assert.equal(isUnmetered({ ai: codex, aiFor: { sorting: luna } }), true);
  assert.equal(isUnmetered({ ai: codex, aiBackup: key }), false);
});

/** Like `until`, with room for slower machines. */
async function until(check, what = 'condition', ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out: ${what}`);
}

test('on Unlimited the plan-share pause still stops background work at 75%', { timeout: 60_000 }, async (t) => {
  const env = await setUp(t, { config: { ai: CLAUDE }, options: { readClaude: async () => [{ name: 'week', used: 0.76, resetsAt: T0 + 3_600_000 }] } });
  const running = await env.start();
  await running.call('POST /api/ai/settings', { usageLevel: { preset: 'unlimited' } });
  await running.add(1, 2, 3);
  await until(() => running.status().state === 'paused', 'the plan-share pause');
  assert.equal(running.status().reason, 'usage_pause');
  assert.equal(env.asked.length, 0, 'nothing was sent');
});

test('on Unlimited a provider rate limit backs off instead of asking again', { timeout: 60_000 }, async (t) => {
  let limited = 0;
  const env = await setUp(t, { config: { ai: CLAUDE }, replies: { claude: () => { limited += 1; throw new AiError('limit', 'Claude is rate limited (429).', { until: T0 + 30 * 60_000 }); } } });
  const running = await env.start();
  await running.call('POST /api/ai/settings', { usageLevel: { preset: 'unlimited' } });
  await running.add(1, 2, 3);
  await until(() => limited >= 1, 'the rate limit');
  await settle(300);
  await running.drain();
  const feed = running.status({ name: 'person' }).sortingJobs.feed;
  assert.deepEqual([feed.state, feed.reason], ['held', 'rate_limit']);
  const asked = env.asked.length;
  await settle(300);
  assert.equal(env.asked.length, asked, 'no more requests while held');
  assert.ok(asked <= 2, `asked ${asked} times`);
});

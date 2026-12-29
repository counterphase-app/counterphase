/** The learning row in Glance: what it counts, its stages, and when it stays away. Invented data only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CONFIG_FORMAT } from '../server/config.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { countFeedSignals, countMailSignals, stageOf, STAYS_MS } from '../server/modules/ai/learning-stage.mjs';
import { openMailLearning } from '../server/modules/mail/learning-state.mjs';
import { JsonFile } from '../server/storage.mjs';
import { PRESS } from '../src/agent/table.js';
import { renderLearningRow } from '../src/panel/learningRow.js';
import { startFeature } from './server-door-helpers.mjs';

const T0 = new Date(2026, 11, 13, 12).getTime();
const FEED = { url: 'https://a.example/feed', title: 'Alpha' };
const signals = (count, did = 'saved') => Object.fromEntries(Array.from({ length: count }, (_, n) => [`${did}-${n}`, { sourceKey: FEED.url, source: 'Alpha', did, at: T0 }]));

async function tempDir(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-stage-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

async function open(t, { count = 0, ai = { type: 'cli', cli: 'claude', model: 'default' }, mail = 0 } = {}) {
  const dataDir = await tempDir(t);
  const clock = { at: T0 };
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  store.saveRecords({ ai_state: { settings: { mode: 'open' } }, ai_signals: signals(count) });
  const config = { format: CONFIG_FORMAT, ai, interests: null, accounts: null, feeds: [FEED] };
  const settings = new JsonFile(path.join(dataDir, 'ai.json'));
  const running = [];
  t.after(async () => {
    for (const one of running) await one.stop();
    await store.close();
  });
  const start = async () => {
    const one = await startFeature(createAiModule({ askClaude: async () => assert.fail('No model is asked.'), tickMs: 3_600_000, settleMs: 0 }), {
      dataDir, store, readConfig: async () => config, getFeeds: async () => [FEED], now, settings, onWarning: assert.fail, mailLearningCount: () => mail,
    });
    running.push(one);
    return {
      stop: async () => { running.splice(running.indexOf(one), 1); await one.stop(); },
      call: async (route, body, by = 'person') => (await one.routes.find(({ method, path: at }) => `${method} ${at}` === route).handle({ body, by })).body,
      row: () => one.status(one.doors.person).learningStage,
      forAgents: () => one.status(one.doors.agents),
    };
  };
  return { start, clock };
}

test('the stages begin at 15, 60 and 150', () => {
  assert.deepEqual([0, 14, 15, 59, 60, 149, 150, 900].map(stageOf), [1, 1, 2, 2, 3, 3, 4, 4]);
});

test('glances, opened items and mail in the Feed records count nothing', () => {
  for (const did of ['glanced', 'opened', 'left', 'unpinned', 'passed']) assert.equal(countFeedSignals(signals(20, did)), 0, did);
  assert.equal(countFeedSignals({ ...signals(2), ...signals(3, 'dismissed'), a: { sourceKey: FEED.url, did: 'opened', feedback: { wish: 'more', at: T0 } } }), 6);
  assert.equal(countFeedSignals({ a: { sourceKey: 'mail:invented', did: 'dismissed' } }), 0);
});

test('one sender counts at most five times, over all Mail records together', async (t) => {
  const from = (sender, count) => Object.fromEntries(Array.from({ length: count }, (_, n) => [`${sender}-${n}`, { sender }]));
  assert.equal(countMailSignals([from('shop@a.example', 40), from('shop@a.example', 3), from('friend@b.example', 2)]), 7);
  const learning = await openMailLearning({ dataDir: await tempDir(t), now: () => T0 });
  for (let n = 0; n < 9; n += 1) learning.recordSenderHandling({ id: `m${n}`, sender: 'shop@a.example', sourceId: 'mail:invented', action: 'archived' });
  assert.equal(learning.usefulCount(), 5);
  await learning.resetNewsletters();
  assert.equal(learning.usefulCount(), 0);
});

test('the status has counts only, for the person only, and nothing without an AI or with learning off', async (t) => {
  const running = await (await open(t, { count: 12, mail: 3 })).start();
  assert.deepEqual(running.row(), { stage: 2, count: 15, hidden: false });
  assert.equal(running.forAgents().learningStage, undefined);
  await running.call('POST /api/ai/learning/off', { off: true });
  assert.equal(running.row().hidden, true);
  await running.call('POST /api/ai/learning/off', { off: false });
  assert.equal(running.row().hidden, false);
  await running.call('POST /api/ai/learning/pause', { until: null });
  assert.equal(running.row().hidden, true);
  assert.equal((await (await open(t, { count: 20, ai: { type: 'none' } })).start()).row().hidden, true);
});

test('closing is remembered, and a reset starts again from the first stage', async (t) => {
  const { start } = await open(t, { count: 70 });
  let running = await start();
  assert.equal(running.row().stage, 3);
  await assert.rejects(running.call('POST /api/ai/learning/row', { closed: 'yes' }), { code: 'invalid_request' });
  await assert.rejects(running.call('POST /api/ai/learning/row', { closed: true }, 'agent'), { code: 'not_allowed' });
  await running.call('POST /api/ai/learning/row', { closed: true });
  await running.stop();
  running = await start();
  assert.equal(running.row().hidden, true, 'after a restart too');
  await running.call('POST /api/ai/learning/reset', {});
  assert.deepEqual(running.row(), { stage: 1, count: 0, hidden: false });
});

test('the last stage asks once and goes 14 days later', async (t) => {
  const { start, clock } = await open(t, { count: 150 });
  let running = await start();
  assert.deepEqual(running.row(), { stage: 4, count: 150, hidden: false });
  assert.equal((await running.call('POST /api/ai/learning/row', { asked: true })).status.learningStage.asked, true);
  await running.stop();
  clock.at = T0 + STAYS_MS - 1;
  running = await start();
  assert.equal(running.row().hidden, false);
  clock.at = T0 + STAYS_MS;
  assert.equal(running.row().hidden, true);
});

test('the row says its stage in words and opens what was learnt', () => {
  const draw = (learningStage, more) => renderLearningRow({ server: { ai: { learningStage } }, panel: {}, ...more });
  const html = draw({ stage: 2, count: 1234, hidden: false });
  assert.match(html, /aria-label="Step 2 of 4:"/);
  assert.match(html, /learnt from 1,234 of your choices/);
  assert.match(html, /data-action="open-setting" data-id="you\.learning"/);
  assert.equal(html.match(/class="is-on"/g).length, 2);
  assert.doesNotMatch(html, /answer-learning-row/);
  assert.match(draw({ stage: 4, count: 150, hidden: false }), /answer-learning-row/);
  assert.doesNotMatch(draw({ stage: 4, count: 150, hidden: false, asked: true }), /answer-learning-row/);
  assert.equal(draw({ stage: 1, count: 0, hidden: true }), '');
  assert.equal(draw(undefined), '');
  for (const action of ['close-learning-row', 'answer-learning-row']) assert.equal(PRESS[action], 'person');
});

import test from 'node:test';
import assert from 'node:assert/strict';

import ai from '../server/modules/ai/index.mjs';
import { pickChecks } from '../server/modules/ai/daily-check.mjs';
import { guardRoute } from '../server/door.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { renderAiSettings } from '../src/ui/aiSettings.js';
import { renderAppHtml } from '../src/ui/render.js';
import { DAY, HOUR, post, setUp, T0, until } from './server-edition-helpers.mjs';
import { connect, launch } from './server-tell-agent-helpers.mjs';

const visit = (running, id) => running.call('POST /api/ai/visit', { id, opened: true, original: false, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true });
const signals = async (running, store) => {
  // Also what is saved a second later.
  await running.call('POST /api/ai/settings', { dailyItems: 60 });
  return store.readRecords('ai_signals');
};

test('during a pause nothing is recorded, and it ends by itself', async (t) => {
  const { publish, start, store, feeds: [alpha, beta], clock, idOf, setTopics } = await setUp(t);
  await publish(alpha, Array.from({ length: 20 }, (_, n) => post(alpha, n)));
  await publish(beta, Array.from({ length: 20 }, (_, n) => post(beta, n)));
  let running = await start();
  const id = (n) => idOf(store.listItems([alpha]).filter(({ sourceLabel }) => sourceLabel === 'Alpha')[n].title);
  const [a, b, c, d, e] = [0, 1, 2, 3, 4].map(id);
  running.page();
  await visit(running, a);
  await store.applyChanges({ changes: [{ id: b, saved: true }] });
  const before = await signals(running, store);
  assert.deepEqual(Object.keys(before).sort(), [a, b].sort());
  const outcomes = () => Object.values(pickChecks(store.readRecords('ai_state'))).map(({ places }) => places);
  const placesBefore = outcomes();

  const paused = await running.call('POST /api/ai/learning/pause', { until: T0 + DAY });
  assert.deepEqual([paused.status.learningPause, paused.status.measure], [{ until: T0 + DAY }, undefined], 'a browser measures nothing');
  await running.stop();
  running = await start();
  await visit(running, c);
  await store.applyChanges({ changes: [{ id: d, saved: true, read: true }, { id: e, status: 'done' }] });
  const { id: from } = running.page();
  const passed = running.shown().filter((one) => ![a, b, c, d, e].includes(one));
  clock.at += HOUR;
  await publish(beta, [post(beta, 21, -1)]);
  await running.call('POST /api/ai/front-page', { reason: 'new', from, seen: passed });
  assert.notEqual(running.page().id, from, 'the page itself goes on');
  assert.deepEqual(await signals(running, store), before);
  assert.deepEqual(outcomes(), placesBefore);
  const answer = await running.call('POST /api/ai/mattered', { id: c });
  assert.deepEqual([answer.found, answer.mattered], [true, false]);
  assert.match(answer.text, /Learning is paused, so this changes nothing\.$/);

  // What the person asks for is not learning.
  setTopics({ interests: ['Beta'] });
  assert.ok(running.items().length);
  // Taking something back still works.
  await store.applyChanges({ changes: [{ id: b, saved: false }] });
  assert.deepEqual(Object.keys(await signals(running, store)), [a]);

  clock.at = T0 + DAY + 1;
  await until(() => running.status().measure, 'the end of the pause');
  assert.equal(running.status().learningPause, undefined);
  // What was used during the pause does not teach later either. The next items do.
  await store.applyChanges({ changes: [{ id: c, status: 'done' }, { id: d, status: 'done' }] });
  await visit(running, c);
  assert.deepEqual(Object.keys(await signals(running, store)), [a]);
  await visit(running, id(6));
  assert.equal(Object.keys(await signals(running, store)).length, 2);
});

test('only the person pauses and goes on, and for at most a year', async (t) => {
  const { start, clock } = await setUp(t);
  const running = await start();
  for (const until of [undefined, 'x', T0, T0 - 1, T0 + 400 * DAY, 1.5]) await assert.rejects(running.call('POST /api/ai/learning/pause', { until }), { code: 'invalid_request' });
  for (const by of ['agent', 'ask']) for (const route of ['pause', 'resume']) await assert.rejects(running.call(`POST /api/ai/learning/${route}`, { until: null }, by), { code: 'not_allowed' });
  assert.deepEqual((await running.call('POST /api/ai/learning/pause', { until: null })).status.learningPause, { until: null });
  clock.at += 300 * DAY;
  assert.ok(running.status().learningPause, 'by hand');
  const html = renderAiSettings(await running.call('GET /api/ai/status'));
  assert.match(html, /Learning is paused\. Counterphase keeps what it already learnt\./);
  const resumed = await running.call('POST /api/ai/learning/resume', {});
  assert.ok(resumed.status.measure);
  assert.match(renderAiSettings(resumed), /id="ai-learning-pause"/);
});

test('an agent can only suggest a pause, and the click of the person makes it', async (t) => {
  const { dataDir, openPage } = await launch(t, { modules: [sources, ai, createLayoutModule({ waitMs: 60 })] });
  const page = await openPage();
  const agent = connect(t, dataDir);
  const tomorrow = new Date(Date.now() + DAY);
  assert.equal((await agent.call('suggest_learning_pause', { until: 'soon or later' })).isError, true);
  assert.equal((await agent.call('suggest_learning_pause', { until: new Date(Date.now() - DAY).toISOString() })).isError, true);
  assert.match((await agent.call('suggest_learning_pause', { until: tomorrow.toISOString() })).text, /not paused/);
  assert.match((await agent.call('suggest_learning_pause', { until: tomorrow.toISOString() })).text, /already suggested/);
  await page.store.syncServer();
  assert.ok(page.state().server.ai.measure, 'nothing is paused yet');
  const [{ id, pauseUntil }] = page.state().server.layout.suggestions;
  assert.equal(pauseUntil, tomorrow.getTime());
  assert.match(renderAppHtml(page.state()), /Some-agent suggested to pause learning until/);

  assert.equal(await page.store.answerSuggestion(id, true), true);
  await page.store.syncServer({ force: true });
  assert.deepEqual(page.state().server.ai.learningPause, { until: pauseUntil });
  assert.equal(page.state().server.ai.measure, undefined);
  assert.equal(page.state().server.layout.suggestions.length, 0);

  // "Not now" is respected.
  await page.ask('/api/ai/learning/resume', {});
  await agent.call('suggest_learning_pause', { until: tomorrow.toISOString() });
  await page.store.syncServer();
  await page.store.answerSuggestion(page.state().server.layout.suggestions[0].id, false);
  assert.match((await agent.call('suggest_learning_pause', { until: new Date(Date.now() + 2 * DAY).toISOString() })).text, /Not now/);
});

test('a program cannot use the routes of the page', async () => {
  const ctx = { now: Date.now, store: { events: { emit() {}, on() {} }, touch() {}, choices: { modules: () => [] } }, settings: { read: async () => null, write: async () => {} }, request: async () => ({ sources: [] }) };
  const routes = (await createLayoutModule().start(ctx)).routes.map((route) => guardRoute(route, { of: () => ({}) }));
  for (const name of ['change', 'undo', 'suggestions/add', 'suggestions/decline']) {
    const { handle } = routes.find(({ path }) => path === `/api/layout/${name}`);
    for (const by of ['agent', 'ask']) await assert.rejects(handle({ body: { id: 1 }, by }), { code: 'not_allowed' });
  }
});

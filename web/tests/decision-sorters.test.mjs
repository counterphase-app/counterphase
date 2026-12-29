import test from 'node:test';
import assert from 'node:assert/strict';
import { CLAUDE, FEED, setUp, until } from './server-ai-helpers.mjs';
import { decisionProvider, jev } from '../server/modules/ai/decide.mjs';
import { readAnswer } from '../server/modules/ai/prompt.mjs';
import { readSorting } from '../server/modules/mail/sort-prompt.mjs';
import { resolveChoiceFor } from '../server/modules/ai/limits.mjs';

const choice = { type: 'decision', provider: 'jev' };
function fake(t, selected, capture = []) {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.typesafe.ai/v1/systemone');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-key');
    const body = JSON.parse(options.body);
    capture.push(body);
    const probabilities = Object.fromEntries(Object.keys(body.questions.priority.criteria).map((key, i) => [key, Number(i === selected)]));
    return Response.json({ answers: { priority: { probabilities } }, usage: { input_tokens: 120, output_tokens: 15 } });
  });
}
test('specialists rank eligible items once, keep opened summaries with Intelligence and keys out of settings', async t => {
  const calls = [];
  fake(t, 0, calls);
  const { start, file, store, asked } = await setUp(t, { config: { ai: CLAUDE, aiBudget: { monthly: 5 } } });
  const running = await start();
  const choose = (use, choice) => running.call('POST /api/ai/choices', { use, choice });
  await assert.rejects(choose('read', choice));
  await running.call('POST /api/ai/key', { provider: 'jev', key: 'synthetic-key' });
  await assert.rejects(choose('main', choice));
  await choose('read', choice);
  await choose('mail', { type: 'decision', provider: 'gliner' });
  const config = await file.read();
  assert.deepEqual(resolveChoiceFor('read', config, { roleOverride: 'intelligence' }), CLAUDE);
  assert.equal(resolveChoiceFor('mail', config).provider, 'gliner');
  assert.deepEqual(resolveChoiceFor('mailSummary', config), CLAUDE);
  const settings = await running.call('GET /api/ai/choices');
  assert.ok(settings.jevStored);
  assert.ok(!JSON.stringify(settings).includes('synthetic-key'));
  await running.add(1, 2);
  await until(() => calls.length >= 3);
  await running.drain();
  assert.deepEqual(calls.slice(1).map(({ state }) => JSON.parse(state).items.length), [1, 1]);
  assert.equal(asked.filter(({ isLabels }) => !isLabels).length, 0);
  const status = running.status({ name: 'person' });
  assert.equal(status.roles.rankedToday, 2);
  const { feedActivity } = await import('../src/shared/modelActivity.js');
  assert.match(feedActivity(status), /Jev ranked 2 Feed items today/);
  const id = store.listItems([FEED])[0].id;
  assert.equal(running.summarise({ id, viewer: 'test' }).state, 'waiting');
  await until(() => asked.filter(({ isLabels }) => !isLabels).length === 1);
  await running.drain();
  assert.equal(asked.filter(({ isLabels }) => !isLabels)[0].by, 'claude');
  assert.equal(calls.length, 3);
});
test('mail receives a lane without invented prose and Jev reports both token counts', async t => {
  fake(t, 0);
  const result = await decisionProvider('jev', { get: async () => 'synthetic-key' }).ask({
    prompt: JSON.stringify({ mails: [{ subject: 'Please reply' }] }), signal: AbortSignal.timeout(5000),
  });
  assert.deepEqual(result.tokens, [120, 15]);
  assert.deepEqual(readSorting(result.text, [{}], true), [{ lane: 'matters', group: 'reply', rank: 90 }]);
  assert.deepEqual(readSorting(result.text, [{}]), [null]);
});
test('invalid probabilities are rejected and feed scoring keeps only grounded summaries', async t => {
  fake(t, 9);
  await assert.rejects(jev('x', { a: 'a', b: 'b' }, async () => 'synthetic-key', AbortSignal.timeout(5000)), { kind: 'unusable' });
  const text = 'The harbour ferry resumes service on Monday.';
  const read = (fields) => readAnswer(JSON.stringify({ items: [{ n: 1, importance: 80, ...fields }] }), [{ text }], []);
  assert.deepEqual(read({}), [{ score: 80 }]);
  assert.deepEqual(read({ summary: 'The ferry will return next week.' }), [{ score: 80 }]);
  assert.deepEqual(read({ summary: text }), [{ score: 80, summary: text }]);
});

test('offline GLiNER smoke through worker', { skip: process.env.TEST_GLINER !== '1', timeout: 55000 }, async t => {
  const { start, asked, store } = await setUp(t, { config: { ai: CLAUDE, aiBackup: CLAUDE } });
  const running = await start();
  await running.call('POST /api/ai/choices', { use: 'read', choice: { type: 'decision', provider: 'gliner' } });
  await running.add(1);
  const deadline = Date.now() + 50000;
  while (Date.now() < deadline) {
    const state = { results: store.readRecords('ai_results') };
    if (Object.values(state.results || {}).some(entry => entry.decisionOnly && entry.sorter.account === 'gliner')) {
      assert.equal(asked.length, 0);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  assert.fail('No local decision recorded');
});

test('setup and Settings offer Jev only for Sorting and persist the choice without changing Intelligence', async t => {
  const { renderStart } = await import('../src/places/start/views.js');
  const { renderChoices } = await import('../src/places/settings/aiChoices.js');
  const { sortingOptions, choiceForOption } = await import('../src/shared/modelChoices.js');
  const luna = { type: 'cli', cli: 'codex', model: 'gpt-6-luna' };
  const { start, file, credentials } = await setUp(t, { options: { detect: async () => ({ clis: [{ id: 'codex', label: 'Codex' }], local: [] }), findWallProblem: async () => null } });
  const running = await start();
  const roles = { intelligence: luna, sorting: choice, assistant: null };
  const save = () => running.call('POST /api/ai/choices', { use: 'setup', roles });
  await assert.rejects(save(), /Jev key/);
  await credentials.set('jev', 'synthetic-key');
  const ai = await running.call('GET /api/ai/choices');
  const options = sortingOptions(ai);
  const index = options.findIndex(one => one.choice.provider === 'jev');
  assert.deepEqual(choiceForOption(options[index]), choice);
  const page = (subpage) => renderStart({ start: { isOpen: true, isReady: true, step: 'ai', subpage, way: 'steps', use: {}, followed: [], topics: [], chosen: [], named: [], added: [], off: [], newest: {}, missed: [], asks: [], ai: { ...ai, chosen: luna, sortingChosen: choice } }, server: {}, items: [] });
  assert.match(page('setup'), /Sorting · Jev[^]*Intelligence · Codex/);
  assert.match(page('sorting'), /data-id="sorting:jev" aria-pressed="true"[^]*Jev/);
  for (const role of ['main', 'ask']) assert.doesNotMatch(page(role), /Jev/, 'only Sorting');
  await save();
  const config = await file.read();
  assert.deepEqual(config.ai, luna);
  for (const job of ['read', 'mail']) assert.deepEqual(resolveChoiceFor(job, config), choice);
  for (const job of ['mailSummary', 'ask', 'tracking', 'forYou', 'event']) assert.deepEqual(resolveChoiceFor(job, config), luna);
  assert.deepEqual(resolveChoiceFor('read', config, { roleOverride: 'intelligence' }), luna);
  const saved = await running.call('GET /api/ai/choices');
  assert.match(renderChoices(saved), /id="ai-use-sorting"[^]*?selected>TypeSafe Jev/);
  assert.equal(renderChoices(saved).match(/Jev · cloud \(from Sorting\)/g)?.length, 2);
  await running.call('POST /api/ai/key/remove', { provider: 'jev' });
  await assert.rejects(save(), /Jev key/);
  assert.deepEqual((await file.read()).aiFor.sorting, choice);
});

test('changing the cloud writer keeps an explicit Jev selection until switching to local', async () => {
  const { startSlice } = await import('../src/places/start/state.js');
  const state = {};
  const writes = [];
  const slice = startSlice({ state, prefs: { get: () => 0 }, notify() {},
    own: { activeAdapter: { callFeature: async (_, patch) => ({ seq: writes.push(patch) }) } } });
  state.start.ai = { options: [{ choice: CLAUDE, signedIn: true, models: ['sonnet', 'opus'] },
    { choice: { type: 'local', server: 'ollama', model: 'small' } }], sortingChosen: choice };
  await slice.chooseStartModel(0, 'opus');
  assert.deepEqual(writes.at(-1).sortingAi, choice);
  assert.equal(state.start.jobMode, 'custom');
  await slice.chooseStartModel(1);
  assert.equal(writes.at(-1).sortingAi, null);
});

test('a confident Jev marketing result stays out of newsletters', async t => {
  fake(t, 3);
  const result = await decisionProvider('jev', { get: async () => 'synthetic-key' }).ask({
    prompt: JSON.stringify({ mails: [{ subject: 'Discover what’s new' }] }), signal: AbortSignal.timeout(5000),
  });
  const [sort] = readSorting(result.text, [{}], true);
  assert.equal(sort.category, 'promotion');
  assert.equal(sort.lane, 'held');
});

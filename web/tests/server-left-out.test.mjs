import test from 'node:test';
import assert from 'node:assert/strict';

import { pickChecks } from '../server/modules/ai/daily-check.mjs';
import { learn } from '../server/modules/ai/learning.mjs';
import { feedNamed, HOUR, post, setUp, T0, until } from './server-edition-helpers.mjs';

const many = Array.from({ length: 10 }, (_, n) => feedNamed(`S${String.fromCharCode(97 + n)}`));
const reasonsOf = async (running) => Object.fromEntries((await running.call('GET /api/ai/left-out')).items.map(({ title, reason, text }) => [title, { reason, text }]));

test('an edition remembers why each candidate was left out', async (t) => {
  const busy = feedNamed('Busy');
  const { feeds, publish, start, setTopics, store, idOf } = await setUp(t, { feeds: [busy, ...many] });
  await publish(busy, Array.from({ length: 6 }, (_, n) => post(busy, n, n * 0.1)));
  for (const [index, feed] of many.entries()) await publish(feed, [post(feed, index, 1 + index), post(feed, index + 10, 20 + index)]);
  // Two reports of one event.
  const title = 'Harbour bridge closes after storm damages pillars in Ostmark';
  await publish(many[0], [post(many[0], 30, 0.5, { title })]);
  await publish(many[1], [post(many[1], 31, 0.4, { title: `${title} today` })]);
  const running = await start();
  setTopics({ less: ['valley'] });
  const shown = running.shown();
  assert.equal(shown.length, 15);
  const reasons = await reasonsOf(running);
  const titles = Object.keys(reasons);
  for (const id of shown) assert.ok(!titles.includes(store.getItem(id).title));
  assert.equal(titles.length + shown.length, store.listItems(feeds).length, 'every candidate has an answer');
  assert.deepEqual(reasons['fjord Busy5'], { reason: 'source', text: 'The page already had 2 items from Busy, the most that one source could have.' });
  const [event] = Object.entries(reasons).filter(([, { reason }]) => reason === 'sameEvent');
  assert.match(event[1].text, /^The page had another report of the same event: “Harbour bridge closes/);
  const old = reasons['tundra Sj19'];
  assert.deepEqual([old.reason, old.text], ['old', 'It was 29 hours old, and newer items took the 15 places.']);

  // Only ids and numbers are kept.
  await running.stop();
  const [check] = Object.values(pickChecks(store.readRecords('ai_state')));
  assert.ok(check.places && check.editions.length === 1);
  for (const [id, [...numbers]] of Object.entries(check.editions[0].entries)) {
    assert.match(id, /^feed-[0-9a-f]{24}$/);
    const lead = numbers[6];
    assert.ok(numbers.slice(0, 6).every(Number.isFinite) && (lead === undefined || /^feed-/.test(lead)));
  }
  assert.ok(idOf('fjord Busy5'));
});

test('the other reasons: asked for less, and not yet read by an AI', async (t) => {
  const { publish, start, setTopics, model } = await setUp(t, { feeds: many, ai: { type: 'cli', cli: 'claude', model: 'default' } });
  for (const [index, feed] of many.entries()) await publish(feed, [post(feed, index, 1 + index), post(feed, index + 10, 2 + index)]);
  model.isOn = false;
  const running = await start();
  setTopics({ less: ['amber'] });
  assert.equal(running.shown().length, 15);
  const reasons = await reasonsOf(running);
  assert.deepEqual(reasons['amber Sa0'], { reason: 'lowered', text: 'You had asked for less of this.' });
  const unread = Object.values(reasons).filter(({ reason }) => reason === 'notRead');
  assert.equal(unread.length, 4);
  assert.match(unread[0].text, /^No AI had read it yet, .* It stood at place \d+, and the page has 15\.$/);
  model.isOn = true;
});

test('"this mattered" explains the moment of the choice, counts at once, and can be taken back', async (t) => {
  const busy = feedNamed('Busy', { topic: 'Rivers' });
  const { publish, start, store, clock, idOf } = await setUp(t, { feeds: [busy, ...many] });
  await publish(busy, Array.from({ length: 6 }, (_, n) => post(busy, n, n)));
  for (const [index, feed] of many.entries()) await publish(feed, [post(feed, index), post(feed, index + 10)]);
  const running = await start();
  running.page();
  const id = idOf('fjord Busy5');
  const why = (await reasonsOf(running))['fjord Busy5'].text;

  // Later the answer is still about then, also after a restart.
  clock.at += 30 * HOUR;
  await running.stop();
  const again = await start();
  const answer = await again.call('POST /api/ai/mattered', { id });
  assert.deepEqual(answer, { ok: true, found: true, id, title: 'fjord Busy5', mattered: true, text: why });
  assert.deepEqual(await again.learnt(), { Busy: 'You marked 1 as important. Shown higher.', Rivers: 'You marked 1 as important. Shown higher.' });
  assert.equal(again.items().find((item) => item.id === id).why, 'You said that an item from Busy mattered.');

  // Dismissing it afterwards does not take it back. The person can.
  await store.applyChanges({ changes: [{ id, status: 'done' }] });
  assert.match((await again.learnt()).Busy, /1 as important/);
  await store.applyChanges({ changes: [{ id, status: 'active' }] });
  assert.equal((await again.call('POST /api/ai/mattered', { id, undo: true })).mattered, false);
  assert.deepEqual(await again.learnt(), {});

  // By address, with another way of writing it, or unknown.
  assert.equal((await again.call('POST /api/ai/mattered', { url: 'https://www.busy.example/5/?utm_source=x' })).id, id);
  assert.deepEqual(await again.call('POST /api/ai/mattered', { url: 'https://nowhere.example/story' }), { ok: true, found: false, text: 'No source of yours had this.' });
  // Nothing was chosen since it arrived.
  await publish(busy, [post(busy, 8, -30)]);
  assert.match((await again.call('POST /api/ai/mattered', { id: idOf('inlet Busy8') })).text, /^It arrived after your page was chosen/);

  for (const body of [{}, { id, url: 'https://a.example' }, { id, undo: 'yes' }, { url: 'x'.repeat(2001) }, null]) await assert.rejects(again.call('POST /api/ai/mattered', body), { code: 'invalid_request' });
  for (const by of ['agent', 'ask', undefined]) await assert.rejects(again.call('POST /api/ai/mattered', { id }, by === undefined ? 'module' : by), { code: 'not_allowed' });
  await assert.rejects(again.call('GET /api/ai/left-out', undefined, 'agent'), { code: 'not_allowed' });
  await assert.rejects(again.call('GET /api/ai/left-out', undefined, 'person', 'edition=x'), { code: 'not_found' });
});

test('one strong signal never counts for more than the most that a source can gain', () => {
  const signals = Object.fromEntries(Array.from({ length: 300 }, (_, n) => [`i${n}`, { sourceKey: 'https://a.example', source: 'A', did: 'mattered', at: T0 - n * 5 * HOUR }]));
  assert.equal(learn(signals, T0).points('https://a.example'), 40);
  assert.equal(learn({ i0: signals.i0 }, T0).points('https://a.example'), 12);
});

test('what was left out goes with its source', async (t) => {
  const { publish, start, store, feeds } = await setUp(t, { feeds: [feedNamed('Alpha')], flushMs: 0 }); // Checks are saved a moment later (d0b6cc00).
  await publish(feeds[0], [post(feeds[0], 1)]);
  const social = 'social:bluesky:did:plc:abc';
  await store.upsertItems(social, Array.from({ length: 20 }, (_, n) => ({ externalId: `p${n}`, kind: 'social', sourceLabel: 'Ada', title: `Post ${n}`, body: `Words of their own number ${n}`, publishedAt: T0 - n * HOUR })));
  const running = await start();
  running.page();
  const kept = () => JSON.stringify(pickChecks(store.readRecords('ai_state')));
  await until(() => kept().includes('"editions"'));
  assert.match(kept(), /src-/);
  await store.removeSource(social);
  assert.doesNotMatch(kept(), /src-/);
  // Nor does a later save, from what was still in memory, bring them back.
  await running.stop();
  assert.match(kept(), /"editions"/);
  assert.doesNotMatch(kept(), /src-/);
});

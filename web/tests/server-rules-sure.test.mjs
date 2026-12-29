/** An item is moved only after an AI has said so twice. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { until } from './server-mail-helpers.mjs';
import { CLAUDE, judging, openRules, SMALL, standIn, video } from './server-rules-helpers.mjs';

const RULE = 'never show me Harbour Lab unless it’s Mia Tan';
const no = judging(() => 'no');
const itemsOf = (inputs) => inputs.flatMap((input) => input.items || [input]).map(({ title }) => title).sort();
const ALL = ['Video 1', 'Video 2', 'Video 3'];

test('a small model is asked about one item at a time, and once more before an item is moved', async (t) => {
  const ai = standIn({ judge: judging(({ title }) => (title === 'Video 2' ? 'yes' : 'no')) });
  const app = await openRules(t, { ai, choice: SMALL });
  await app.write(RULE);
  await until(async () => (await app.hidden()).length === 2, 'both answers');
  assert.deepEqual(ai.of('judge').map(({ items }) => items.length), [1, 1, 1]);
  assert.ok(ai.of('sure').every(({ items }) => !items));
  assert.deepEqual(itemsOf(ai.of('sure')), ['Video 1', 'Video 1', 'Video 3', 'Video 3'], 'not about the one that stays anyway');
});

test('when the second answer is not certain, the item stays, and it is not asked again', async (t) => {
  for (const choice of [SMALL, CLAUDE]) {
    const doubt = { says: 'nobody is named', open: true, answer: 'no' };
    const ai = standIn({ judge: no, sure: ({ items }) => (items ? { answers: items.map(({ n }) => ({ n, ...doubt })) } : doubt) });
    const app = await openRules(t, { ai, choice });
    await app.write(RULE);
    await app.settled();
    const before = ai.asked.length;
    await app.call('undo', {});
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.deepEqual([await app.hidden(), ai.asked.length], [[], before]);
  }
});

test('when the AI goes away between the two answers, everything is shown and only the second is asked later', async (t) => {
  let isAway = true;
  const ai = standIn({
    judge: no,
    sure: ({ items }) => {
      if (isAway) throw Object.assign(new Error('The AI is away.'), { kind: 'limit', until: Date.now() + 100 });
      return { answers: items.map(({ n }) => ({ n, says: '', open: false, answer: 'no' })) };
    },
  });
  const app = await openRules(t, { ai });
  await app.write(RULE);
  await until(async () => (await app.rules()).away, 'the note that it is away');
  assert.deepEqual([await app.hidden(), (await app.rules()).waiting], [[], 3]);
  isAway = false;
  await until(async () => (await app.hidden()).length === 3, 'the second answer');
  assert.deepEqual(itemsOf(ai.of('judge')), ALL, 'each item once');
});

test('several rules share the second question', async (t) => {
  const ai = standIn({ judge: no });
  const videos = [1, 2, 3].map((n) => video(n));
  const app = await openRules(t, { ai, videos });
  const { draft } = await app.call('draft', { text: RULE });
  const other = await app.call('draft', { text: 'never show me The Paper unless it’s about cooking' });
  await Promise.all([app.call('save', { draft: draft.id }), app.call('save', { draft: other.draft.id })]);
  await until(async () => (await app.hidden()).length === 6, 'all answers');
  assert.equal(ai.of('sure').length, 1);
  assert.equal(new Set(ai.of('sure')[0].items.map(({ description }) => description)).size, 2);
});

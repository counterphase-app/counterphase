/** Simulated readers: what links do for the order, and where they must do nothing. `tests/taste-simulation.mjs` says how they read. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { READERS, simulate } from './taste-simulation.mjs';

const lines = async (run) => (await run.call('GET /api/ai/taste')).taste.lines;
const annaIn = (list) => list.find(({ type, name }) => type === 'creator' && name === 'Anna Example');

test('one writer of a mixed paper comes up, and the page stays mixed', async (t) => {
  // Without links this reader finds them at place 14 of 44 on average.
  const { figures, results } = await simulate(t, { days: 10, ...READERS['likes one writer of a mixed paper'] });
  assert.ok(figures.place < 8, `place ${figures.place}`);
  assert.ok(figures.sources >= 7, `${figures.sources} sources`);
  for (const { page } of results) assert.ok(page.filter(({ source, author }) => source === 'Daily World' && author === 'Anna Example').length <= 4);
});

test('someone who likes everything teaches nothing about writers, topics or subjects', async (t) => {
  const run = await simulate(t, { days: 8, wants: () => true });
  assert.deepEqual((await lines(run)).filter(({ type }) => ['creator', 'here'].includes(type)), []);
});

test('a wrong link wears off by itself in days, and goes at once when the person says so', async (t) => {
  let saidSo = null;
  const days = [];
  await simulate(t, {
    days: 16, wants: ({ source, author }, day) => source === 'Daily World' && author === (day < 7 ? 'Anna Example' : 'Ben Example'),
    async onDay({ day, call }) {
      const { taste } = await call('GET /api/ai/taste');
      const anna = annaIn(taste.lines);
      days.push(anna?.effect || 'none');
      if (day !== 6) return;
      const { taste: after, undo } = await call('POST /api/ai/taste/wrong', { id: anna.id, wrong: true });
      saidSo = annaIn(after.lines) || 'gone';
      await call('POST /api/ai/learning/undo', { undo });
    },
  });
  assert.deepEqual([days[6], saidSo], ['higher', 'gone']);
  const until = days.findIndex((effect, day) => day > 6 && effect !== 'higher') - 6;
  t.diagnostic(`It stopped after ${until} days: ${days.join(', ')}`);
  assert.ok(until > 0 && until <= 10, days.join(', '));
});

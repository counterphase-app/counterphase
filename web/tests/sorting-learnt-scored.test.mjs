/** Learning counts for items that a model scored: a share of the learnt points, within a cap, with guards. Synthetic data only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { algorithm } from '../server/modules/ai/algorithm.mjs';
import { learn } from '../server/modules/ai/habits.mjs';
import { learntForScored } from '../server/modules/ai/order.mjs';
import { feedLowBelow } from '../server/modules/ai/selectivity.mjs';
import { CLAUDE, FEED, setUp, until } from './server-ai-helpers.mjs';

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 20, 12).getTime();
const order = algorithm().order;
const SOURCE = 'https://w.example/feed';
const signal = (n, did) => ({ sourceKey: SOURCE, source: 'Daily Tech', did, at: NOW - (n % 6) * DAY });
const signals = (list) => Object.fromEntries(list.map((did, n) => [`s${n}`, signal(n, did)]));
const standard = feedLowBelow('balanced');

test('the share and the cap sit beside the other weights', () => {
  assert.equal(order.learntShare, 0.5);
  assert.equal(order.learntMost, 25);
  assert.equal(learntForScored(80, { score: 50, order }), 25, 'capped up');
  assert.equal(learntForScored(-80, { score: 50, order }), -25, 'capped down');
});

test('a source the person finished 10 of 12 times lifts an item scored 35 above Lower priority at Standard', () => {
  const learnt = learn(signals([...Array(10).fill('finished'), 'dismissed', 'dismissed']), NOW).points(SOURCE);
  const points = learntForScored(learnt, { score: 35, order });
  assert.ok(points > 5 && points <= order.learntMost, `${learnt} learnt, ${points} added`);
  assert.ok(35 + points >= standard, `35 + ${points.toFixed(1)} reaches ${standard}`);
});

test('a source the person keeps dismissing lowers an item scored 45 into Lower priority', () => {
  const learnt = learn(signals(Array(12).fill('dismissed')), NOW).points(SOURCE);
  const points = learntForScored(learnt, { score: 45, order });
  assert.ok(points < 0, `${learnt} learnt, ${points} added`);
  assert.ok(45 + points < standard, `45 ${points.toFixed(1)} is below ${standard}`);
});

test('learning never lowers family, a friend or a strong reason, never takes a favourite below its floor, and never raises advertising', () => {
  const dismissed = learn(signals(Array(12).fill('dismissed')), NOW).points(SOURCE);
  const finished = learn(signals(Array(12).fill('finished')), NOW).points(SOURCE);
  assert.equal(learntForScored(dismissed, { score: 60, personCue: 'friend', order }), 0, 'a friend\'s post is not lowered');
  assert.equal(learntForScored(dismissed, { score: 45, isFriend: true, order }), 0, 'a confirmed friend from a goal is not lowered');
  assert.equal(learntForScored(dismissed, { score: 75, order }), 0, 'a strong reason, such as an ask, keeps its mark');
  assert.equal(learntForScored(dismissed, { score: 50, personCue: 'favourite', order }), 0, 'a favourite stays at its floor');
  assert.equal(learntForScored(dismissed, { score: 52, personCue: 'favourite', order }), -2, 'and can go down to it');
  assert.equal(learntForScored(finished, { score: 12, order }), 0, 'advertising is never raised');
  assert.ok(learntForScored(finished, { score: 60, personCue: 'friend', order }) > 0, 'a friend can still be raised');
  // The doubt in habits.mjs: two actions move nothing, three less than twelve.
  const of = (list) => learntForScored(learn(signals(list), NOW).points(SOURCE), { score: 35, order });
  assert.equal(of(['finished', 'finished']), 0);
  assert.ok(of(Array(3).fill('finished')) < of(Array(12).fill('finished')), `${of(Array(3).fill('finished'))} < ${of(Array(12).fill('finished'))}`);
});

/** One feed, every item scored by the model. */
async function sorted(t, importance) {
  const env = await setUp(t, {
    config: { ai: CLAUDE },
    replies: {
      async claude(request) {
        const input = JSON.parse(request.prompt);
        if (!input.items || request.systemPrompt.startsWith('Review which items')) return undefined;
        return { text: JSON.stringify({ items: input.items.map(({ n }) => ({ n, importance, why: 'A concrete local change.' })) }) };
      },
    },
  });
  const running = await env.start();
  await running.add(...Array.from({ length: 25 }, (_, i) => i + 1));
  const items = () => running.decorate(env.store.listItems([FEED]), { name: 'person' });
  await until(() => items().every((item) => item.sortState === 'model'), 'sorted');
  const ids = items().map(({ id }) => id);
  // Items on the front page keep their place whatever their score. Opened in the pane, which teaches nothing, the rest
  // leave the page and are placed by their score alone.
  const offPage = async () => {
    await env.store.applyChanges({ changes: ids.slice(12).map((id) => ({ id, read: true })) });
    return items().filter(({ id }) => ids.slice(12).includes(id));
  };
  return { env, running, items, ids, offPage };
}
const finish = (running, id) => running.call('POST /api/ai/visit', { id, opened: true, original: false, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true });

test('in the order: finished items lift the rest of a source out of Lower priority, and the reason says so', { timeout: 60_000 }, async (t) => {
  const { env, running, ids, offPage } = await sorted(t, 35);
  const first = await offPage();
  assert.ok(first.length >= 5 && first.every((item) => item.lowPriority), JSON.stringify(first.map(({ title, lowPriority, forYouPick, pageKeeps, priority }) => [title, lowPriority, forYouPick, pageKeeps, priority])));
  await env.store.applyChanges({ changes: ids.slice(0, 12).map((id) => ({ id, read: true })) });
  for (const id of ids.slice(0, 10)) await finish(running, id);
  await env.store.applyChanges({ changes: ids.slice(10, 12).map((id) => ({ id, read: false, status: 'done' })) });
  const after = await offPage();
  assert.ok(after.length > 0 && after.every((item) => !item.lowPriority), JSON.stringify(after[0]));
  assert.ok(after.every((item) => item.whyLearnt && /^You often finish items from /.test(item.why)), after[0].why);
});

test('in the order: dismissed items lower the rest of a source scored 45, and the model\'s reason stays', { timeout: 60_000 }, async (t) => {
  const { env, ids, offPage } = await sorted(t, 45);
  const first = await offPage();
  assert.ok(first.length >= 5 && first.every((item) => !item.lowPriority), 'at first 45 shows');
  // Over four days: one day of dismissing counts for little, see habits.skippedPerDay.
  for (let day = 0; day < 4; day += 1) {
    await env.store.applyChanges({ changes: ids.slice(day * 3, day * 3 + 3).map((id) => ({ id, status: 'done' })) });
    env.clock.at += DAY;
  }
  const after = await offPage();
  assert.ok(after.length > 0 && after.every((item) => item.lowPriority && item.why === 'A concrete local change.'), JSON.stringify(after[0]));
});

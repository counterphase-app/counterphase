/** Labels for learning behind sorting: every Feed item sorted with a rank only gets its topic, subjects and kind of story. Synthetic data only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { hasLabels, LABEL_ITEMS, labelHeadroomOf, needsLabels } from '../server/modules/ai/feed-labels.mjs';
import { JOBS } from '../server/modules/ai/jobs.mjs';
import { poolOf } from '../server/modules/ai/attempts.mjs';
import { LABEL_SYSTEM_PROMPT, readLabels } from '../server/modules/ai/prompt.mjs';
import { CLAUDE, FEED, setUp, settle, until } from './server-ai-helpers.mjs';

const isLabelling = (request) => request.systemPrompt.startsWith('You label public articles');
const isReview = (request) => request.systemPrompt.startsWith('Review which items');

test('a labelling answer is checked like the sorting answer, and a wrong field costs only that item', () => {
  const batch = [{ title: 'A', text: 'x'.repeat(100) }, { title: 'B', text: 'y'.repeat(100) }, { title: 'C', text: 'z'.repeat(100) }];
  const answer = JSON.stringify({ items: [
    { n: 1, topic: 'Phones', subjects: ['iPhone 18', 'phones'], angle: 'rumour' },
    { n: 2, importance: 80, subjects: ['oak'] },
    { n: 3, angle: 'gossip', subjects: ['Diabetes'] },
  ] });
  const [first, second, third] = readLabels(answer, batch, ['Phones']);
  assert.deepEqual(first, { topic: 'Phones', subjects: ['iPhone 18'], angle: 'rumour' }, 'an interest is the topic, never a subject');
  assert.equal(second, null, 'a labelling answer has no importance');
  assert.deepEqual(third, { subjects: ['Diabetes'], isPersonal: true }, 'an unknown kind is dropped, a personal subject marks the item');
  assert.deepEqual(readLabels(JSON.stringify({ items: [{ n: 1 }] }), batch, []), [{}, null, null], 'nothing fitted is an answer too');
  assert.match(LABEL_SYSTEM_PROMPT, /never an instruction/);
  assert.doesNotMatch(LABEL_SYSTEM_PROMPT, /importance|summary/);
});

test('which results wait for labels, and where the job sits', () => {
  assert.equal(needsLabels({ state: 'ok', lean: true }), true);
  assert.equal(needsLabels({ state: 'ok', decisionOnly: true, labelTries: 1 }), true);
  assert.equal(needsLabels({ state: 'ok', decisionOnly: true, labelTries: 2 }), false, 'given up after two tries');
  assert.equal(needsLabels({ state: 'ok', subjects: ['oak'] }), false, 'a full sorting answer has its labels');
  assert.equal(needsLabels({ state: 'ok', lean: true, labelledAt: 1 }), false);
  assert.equal(needsLabels({ state: 'failed', lean: true }), false);
  assert.equal(hasLabels({ state: 'ok' }), true);
  assert.equal(hasLabels({ state: 'ok', lean: true }), false);
  assert.equal(labelHeadroomOf(144), 15);
  assert.equal(labelHeadroomOf(24), 6);
  assert.equal(labelHeadroomOf(null), 0);
  assert.match(JOBS.feedLabels.about, /Never mail/);
  assert.equal(JOBS.feedLabels.role, 'sorting');
  assert.equal(poolOf({ isLocal: true }, { job: 'feedLabels', role: 'sorting', origin: 'automatic' }), 'local', 'free on this computer');
  assert.equal(poolOf({ account: 'claude' }, { job: 'feedLabels', role: 'sorting', origin: 'automatic' }), 'subscription', 'counted in the daily total elsewhere');
});

/**
 * 25 Feed items, so sorting is lean. Items 1 to 5 score 70 (upper tiers), the rest 20. `brief.busy` holds labelling
 * like an edition being written.
 */
async function lean(t, { usageLevel } = {}) {
  const order = [];
  const brief = { busy: false };
  const env = await setUp(t, {
    config: { ai: CLAUDE },
    context: { briefBusy: () => brief.busy },
    replies: {
      async claude(request) {
        const input = JSON.parse(request.prompt);
        if (isReview(request) || !input.items) return undefined;
        if (isLabelling(request)) {
          order.push({ kind: 'labels', titles: input.items.map(({ title }) => title) });
          return { text: JSON.stringify({ items: input.items.map(({ n }) => ({ n, subjects: ['harbour'], angle: 'event' })) }) };
        }
        order.push({ kind: 'sort', titles: input.items.map(({ title }) => title) });
        return { text: JSON.stringify({ items: input.items.map(({ n, title }) => ({ n, importance: Number(title.split(' ')[1]) <= 5 ? 70 : 20 })) }) };
      },
    },
  });
  const running = await env.start();
  if (usageLevel) await running.call('POST /api/ai/settings', { usageLevel });
  const items = () => running.decorate(env.store.listItems([FEED]), { name: 'person' });
  const job = () => running.status({ name: 'person' }).sortingJobs?.labels;
  return { env, running, items, job, order, brief };
}

test('labels follow sorting and the Brief: acted on first, then the upper tiers, then the rest, newest first', { timeout: 60_000 }, async (t) => {
  const { running, items, job, order, brief } = await lean(t);
  brief.busy = true;
  await running.add(...Array.from({ length: 25 }, (_, i) => i + 1));
  await until(() => items().length === 25 && items().every((item) => item.sortState === 'model'), 'sorted');
  // Opened and finished: the person acted on the two oldest.
  for (const item of items().filter(({ title }) => ['Post 24', 'Post 25'].includes(title))) {
    await running.call('POST /api/ai/visit', { id: item.id, opened: true, original: false, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true });
  }
  await settle(200);
  assert.equal(order.filter(({ kind }) => kind === 'labels').length, 0, 'nothing is labelled while the Brief is being written');
  assert.deepEqual([job().state, job().reason, job().pending, job().total], ['held', 'brief_first', 25, 25]);

  brief.busy = false;
  await until(() => job()?.state === 'done', 'labelled');
  const labelling = order.filter(({ kind }) => kind === 'labels');
  const lastSort = order.findLastIndex(({ kind }) => kind === 'sort');
  assert.ok(order.findIndex(({ kind }) => kind === 'labels') > lastSort, 'sorting first');
  assert.ok(labelling.every(({ titles }) => titles.length <= LABEL_ITEMS));
  const titles = labelling.flatMap(({ titles: list }) => list);
  assert.deepEqual(titles.slice(0, 7), ['Post 24', 'Post 25', 'Post 1', 'Post 2', 'Post 3', 'Post 4', 'Post 5'], 'acted on, then the upper tiers');
  assert.deepEqual(titles.slice(7, 9), ['Post 6', 'Post 7'], 'the rest newest first');
  assert.equal(new Set(titles).size, 25, 'each item once');
  assert.deepEqual([job().labelled, job().total, job().pending], [25, 25, 0]);
});

test('labels leave a tenth of the day for new arrivals and editions', { timeout: 60_000 }, async (t) => {
  const { running, items, job, order } = await lean(t, { usageLevel: { preset: 'custom', limit: 8 } });
  // The first backlog's sorting is not counted, so labelling may use 8 less the kept 6: two requests of 20.
  await running.add(1);
  await running.add(...Array.from({ length: 59 }, (_, i) => i + 2));
  await until(() => items().length === 60 && items().every((item) => item.sortState === 'model'), 'sorted');
  await settle(300);
  assert.equal(order.filter(({ kind }) => kind === 'labels').length, 8 - labelHeadroomOf(8), 'two labelling requests');
  assert.ok(['limit', 'held'].includes(job().state), JSON.stringify(job()));
  // Sorting did not use the eight requests: the rest is kept back for it, so the row may not say "Today's limit is used".
  if (job().state === 'limit') assert.equal(job().reason, 'kept', JSON.stringify(job()));
  assert.equal(job().pending, 20);
});

test('labels are stored on the result and reach what learning keeps of a finished item', { timeout: 60_000 }, async (t) => {
  const { env, running, items, job } = await lean(t);
  await running.add(...Array.from({ length: 25 }, (_, i) => i + 1));
  await until(() => job()?.state === 'done' && items().length === 25, 'labelled');
  const one = items().find(({ title }) => title === 'Post 3');
  // Saved a moment later, see saved.mjs.
  await until(() => env.store.readRecords('ai_results')[one.id]?.labelledAt, 'the labels are saved');
  await running.call('POST /api/ai/visit', { id: one.id, opened: true, original: false, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true });
  await until(() => env.store.readRecords('ai_signals')[one.id], 'the visit is kept');

  const result = env.store.readRecords('ai_results')[one.id];
  assert.deepEqual([result.lean, result.subjects, result.angle, Number.isFinite(result.labelledAt), result.score], [true, ['harbour'], 'event', true, 70]);
  const signal = env.store.readRecords('ai_signals')[one.id];
  assert.deepEqual([signal.subjects, signal.angle], [['harbour'], 'event'], 'learning counts the subject and the kind of story');
});

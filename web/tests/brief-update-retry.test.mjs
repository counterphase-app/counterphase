/**
 * Test 7: "Couldn't update your Brief · Tried at 19:06". A failed update is tried once more and Details says why; a whole
 * article or mail body that arrives meanwhile no longer throws the edition away; a sentence may name the day. Stand-in
 * writer only, synthetic data.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createEditions } from '../server/modules/brief/editions.mjs';
import { briefActivityRow } from '../src/design/production.js';

const NOW = new Date(2026, 11, 21, 19, 6).getTime();
const story = (id, title, gist) => ({ id, kind: 'reading', status: 'active', title, sourceLabel: 'Harbour Journal', gist, excerpt: gist, body: gist, publishedAt: NOW - 3_600_000, extra: {} });

function world(t, onAnswer, answerText = (rows) => rows[0].text) {
  const items = [story('clock', 'The new harbour clock keeps its own time', 'The harbour clock was fitted with a new spring in March.')];
  const saved = {};
  const asked = [];
  let clock = NOW;
  const getItem = id => items.find(item => item.id === id) || null;
  const ctx = {
    now: () => clock, store: { touch() {} }, canWriteEdition: () => true,
    doors: { agents: { getItem }, person: { getItem } },
    listView: async () => items,
    askAi: async (job, request) => {
      const rows = JSON.parse(request.prompt).items;
      asked.push(JSON.parse(request.prompt).localTime);
      request.onDispatch('Stand-in');
      onAnswer(items, asked.length);
      return { text: JSON.stringify({ sections: [{ section: 'news', text: answerText(rows), items: [1] }] }) };
    },
  };
  const worker = createEditions(ctx, saved, async () => {});
  t.after(() => worker.stop());
  const settle = async () => {
    for (let n = 0; n < 4; n += 1) {
      worker.wake();
      await worker.finished();
      clock += 3000;
    }
  };
  return { worker, asked, settle };
}

test('a whole article that arrives while the Brief is written does not throw the edition away', async (t) => {
  const { worker, asked, settle } = world(t, (items) => { items[0].body = `${items[0].body} ${'More of the article. '.repeat(40)}`; });
  await settle();
  assert.equal(worker.read().state, 'ready');
  assert.equal(asked.length, 1, 'written once');
  // Read again later, after the body changed once more: still there.
  assert.ok(worker.read().paragraphs.length > 0);
});

test('when what it was written from changes, it is tried once more; twice, and Details says why', async (t) => {
  const once = world(t, (items, n) => { if (n === 1) items[0].gist = items[0].excerpt = 'The harbour clock now runs three minutes fast.'; });
  await once.settle();
  assert.equal(once.asked.length, 2, 'tried once more');
  assert.equal(once.worker.read().state, 'ready');

  const twice = world(t, (items, n) => { items[0].gist = items[0].excerpt = `Change number ${n} to the harbour clock.`; });
  await twice.settle();
  assert.equal(twice.asked.length, 2, 'not more than once more');
  const edition = twice.worker.read();
  assert.equal(edition.state, 'deferred');
  assert.equal(edition.failure, 'changed');
  const row = briefActivityRow({ server: { brief: { edition }, ai: {} } }, NOW + 60_000);
  assert.match(row.detail, /Some of its sources changed while it was being written\./);
});

test('a sentence may name the day of the week it was written on', async (t) => {
  const { worker, asked, settle } = world(t, () => {}, () => 'On Monday the harbour clock was fitted with a new spring in March.');
  await settle();
  assert.match(asked[0], /^Monday,? 21 December 2026/);
  assert.match(worker.read().paragraphs[0]?.text || '', /^On Monday/);
});

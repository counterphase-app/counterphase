/** An answer of Grok without a real post is no item. Everything is invented; nothing asks xAI or X. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { CONSENT_STATEMENT, createXModule } from '../server/modules/x/index.mjs';
import { FAVOURITES_SOURCE_ID, makeTopicId, topicSourceId } from '../server/modules/x/items.mjs';
import { renderXSettings } from '../src/places/settings/xSettings.js';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const QUERY = 'harbour gates';
const TOPIC_SOURCE = topicSourceId(makeTopicId(QUERY));
const EMPTY = `No posts were returned by the search for ${QUERY} since 2026-12-20.`;
const postId = String(BigInt(Date.now() - 3_600_000 - 1_288_834_974_657) << 22n);
const link = `https://x.com/mara_quay/status/${postId}`;
const answer = (value, citations = []) => JSON.stringify({
  id: 'r1', status: 'completed', citations, usage: { cost_in_usd_ticks: 1 },
  output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }],
});

async function open(t, { answers, ...more }) {
  const module = createXModule({ credentials: fakeCredentials(), sendRequest: async ({ kind }) => answers[kind] });
  const app = await openReaders(t, { accounts: [], modules: [module], ...more });
  const call = async (name, body) => {
    const got = await app.person(`/api/x/${name}`, body);
    assert.equal(got.status, 200, got.text);
    return got.body;
  };
  const items = async () => (await app.person('/api/items')).body.items.filter(({ kind }) => kind === 'social');
  return { ...app, call, items };
}

test('an answer without posts gives no item, whatever its words, and Settings says so', async (t) => {
  const words = { headline: EMPTY, summary: EMPTY, key_points: [EMPTY] };
  const answers = {
    topic: answer({ ...words, notable_posts: [{ url: '', author_handle: 'mara_quay', gist: EMPTY }] }),
    people: answer({ people: [{ handle: 'mara_quay', ...words, posts: [] }] }),
  };
  const app = await open(t, { answers });
  await app.call('exact', { on: false });
  await app.call('people', { handles: ['mara_quay'] });
  await app.call('topic-add', { query: QUERY });
  await app.call('enable', { key: 'invented-key-for-tests', agreedStatement: CONSENT_STATEMENT });
  await app.call('refresh', { force: true });
  assert.deepEqual(await app.items(), []);
  const status = await app.call('status');
  assert.deepEqual(status.nothingNew.map(({ name }) => name), ['@mara_quay', QUERY]);
  assert.match(renderXSettings(status), /Nothing new for @mara_quay[\s\S]* since \d/);

  answers.topic = answer({ ...words, notable_posts: [{ url: link, author_handle: 'mara_quay', gist: 'The gate is open.' }] }, [link]);
  await app.call('refresh', { force: true });
  assert.deepEqual((await app.items()).map(({ sourceUrl }) => sourceUrl), [link]);
  assert.deepEqual((await app.call('status')).nothingNew.map(({ name }) => name), ['@mara_quay']);
});

test('at start, stored items without a post go, and what the person kept stays', async (t) => {
  const entry = (externalId, url) => ({
    externalId, kind: 'social', sourceLabel: 'X via Grok', title: externalId, author: 'Grok', excerpt: EMPTY, body: EMPTY,
    publishedAt: Date.now() - 3_600_000, ...(url ? { url } : {}), extra: { network: 'X', via: 'grok-x' },
  });
  const answers = {};
  const first = await open(t, { answers });
  await first.call('people', { handles: ['mara_quay'] });
  await first.call('topic-add', { query: QUERY });
  await first.store.upsertItems(TOPIC_SOURCE, [entry('empty'), entry('profile', 'https://x.com/mara_quay'), entry('saved'), entry('pinned'), entry('noted'), entry('post', link)]);
  await first.store.upsertItems(FAVOURITES_SOURCE_ID, [entry('person empty')]);
  for (const [title, change] of [['saved', { saved: true }], ['pinned', { pinned: true }], ['noted', { userNote: 'Mine' }]]) {
    const got = await first.person('/api/items/state', { changes: [{ id: await first.idOf(title), ...change }], notes: [] });
    assert.equal(got.status, 200, got.text);
  }
  assert.equal((await first.items()).length, 7);
  await first.close();

  const second = await open(t, { answers, dataDir: first.dataDir });
  assert.deepEqual((await second.items()).map(({ title }) => title).sort(), ['noted', 'pinned', 'post', 'saved']);
  assert.deepEqual(second.warnings, []);
});

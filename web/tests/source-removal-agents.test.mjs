/** An agent, Ask and a card that an agent suggested only stop following a source. Losing its items for good is the person's. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { DATABASE_FILE, openCopy, openTable } from '../server/database.mjs';
import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { daysAgo, rss } from './server-sources-helpers.mjs';

const DID = 'did:plc:invented';
const API = 'https://public.api.bsky.app/xrpc';
const PROFILE = { did: DID, handle: 'bee.example', displayName: 'Bee' };
const FEED = 'https://journal.example/feed.xml';
const PAGES = {
  [FEED]: rss('Journal', ['one', 'two'].map((id) => `<guid>${id}</guid><title>Story ${id}</title><link>https://journal.example/${id}</link><description>Boats.</description><pubDate>${new Date(daysAgo(0.1)).toUTCString()}</pubDate>`).join('</item><item>')),
  [`${API}/app.bsky.actor.getProfile`]: PROFILE,
  [`${API}/app.bsky.feed.getAuthorFeed`]: { feed: [{ post: { uri: `at://${DID}/app.bsky.feed.post/a`, author: PROFILE, record: { text: 'A hive', createdAt: daysAgo(0.1) }, indexedAt: daysAgo(0.1) } }] },
};
const EVERYTHING = { withOwn: true, fromBackups: true };

async function open(t) {
  const app = await openReaders(t, { accounts: [], pages: PAGES, feeds: [{ url: FEED, title: 'Journal', topic: 'News' }], modules: [sources, createLayoutModule({ waitMs: 60 }), keep, agents] });
  // The feed is from setup: taking back an “Added” would leave no change of its own.
  assert.equal((await app.person('/api/sources/add', { address: 'https://bsky.app/profile/bee.example' })).status, 200);
  await app.refresh();
  const [one, hive] = [await app.idOf('Story one'), await app.idOf('A hive')];
  assert.ok(one && hive);
  await app.person('/api/items/state', { changes: [{ id: one, saved: true, userNote: 'Mine' }] });
  const social = (await app.person('/api/sources/list')).body.sources.find(({ type }) => type === 'bluesky').id;
  const change = async () => (await app.person('/api/keep/changes')).body.changes.find(({ label }) => label === 'Removed the source');
  return { ...app, one, hive, social, change };
}

/** Everything as it was, with a way back. */
async function comesBack(app) {
  assert.ok(app.store.hasStoredItem(app.one), 'the items are only hidden');
  assert.deepEqual(app.store.listOwn(), [], 'nothing was cut down to a title');
  const { n } = await app.change();
  assert.equal((await app.person('/api/keep/changes/undo', { n })).status, 200);
  await app.refresh();
  const { body: { items } } = await app.person('/api/items');
  const back = items.find(({ id }) => id === app.one);
  assert.deepEqual([back.saved, back.userNote], [true, 'Mine']);
}

for (const by of ['agent', 'ask']) {
  test(`what ${by} removes is hidden and can come back, whatever it asks for`, async (t) => {
    const app = await open(t);
    await app.inside.request('POST', '/api/sources/remove', { id: FEED, ...EVERYTHING }, by);
    assert.equal((await app.person('/api/sources/list')).body.sources.some(({ id }) => id === FEED), false);
    await comesBack(app);
  });

  test(`what ${by} removes stays in the backups`, async (t) => {
    const app = await open(t);
    const copy = path.join(app.dataDir, 'backups', 'before-update');
    await fs.mkdir(copy, { recursive: true });
    const live = new DatabaseSync(path.join(app.dataDir, DATABASE_FILE), { readOnly: true });
    live.prepare('VACUUM INTO ?').run(path.join(copy, DATABASE_FILE));
    live.close();
    await app.inside.request('POST', '/api/sources/remove', { id: app.social, ...EVERYTHING }, by);
    assert.equal(app.store.hasStoredItem(app.hive), false);
    const db = openCopy(copy);
    t.after(() => db.close());
    assert.ok(openTable(db, 'items').read().has(app.hive));
  });
}

test('yes to a card “Stop following” is not yes to losing its items', async (t) => {
  const app = await open(t);
  const headers = { [AGENT_HEADER]: crypto.randomBytes(32).toString('base64url') };
  const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
  await fetch(app.origin + CONTROL_AGENT_PATH, { method: 'POST', headers: { ...headers, [CONTROL_HEADER]: controlToken, 'Content-Type': 'application/json' }, body: JSON.stringify({ program: 'Codex', place: '~/.codex' }) });
  const asked = async () => app.agent('/api/layout/agent/settings', { changes: [{ setting: 'removeSource', value: FEED }] }, headers);
  const [known] = (await app.person('/api/items')).body.modules.agents.list;
  assert.equal((await app.person('/api/agents/approve', { id: known.id })).status, 200);
  const answer = await asked();
  assert.deepEqual(answer.body.suggested, ['removeSource'], answer.text);
  const [{ id }] = (await app.person('/api/items')).body.modules.layout.suggestions;
  assert.equal((await app.person('/api/layout/suggestions/add', { id })).status, 200);
  await comesBack(app);
});

test('the person removing it takes it all, and keeps only their own words', async (t) => {
  const app = await open(t);
  assert.equal((await app.person('/api/sources/remove', { id: FEED })).status, 200);
  assert.equal(app.store.hasStoredItem(app.one), false);
  assert.deepEqual(app.store.listOwn().map(({ id, note }) => [id, note]), [[app.one, 'Mine']]);
  assert.equal(await app.change(), undefined, 'nothing says that it can be undone');
});

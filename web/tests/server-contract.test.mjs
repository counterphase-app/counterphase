import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { ACTIONS, EVENTS } from '../server/contract.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { AGENT_HEADER, CONTROL_HEADER, CONTROL_SESSION_PATH } from '../server/live-server.mjs';
import { startServer } from '../server/run-server.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { approveAgent, registerKeeper } from './approved-agent.mjs';

const T0 = Date.UTC(2026, 11, 13, 12);
async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-contract-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}
const episode = (n, extra = {}) => ({
  externalId: `e${n}`, kind: 'podcast', sourceLabel: 'Example Show', title: `Episode ${n}`, publishedAt: T0 - n * 1000,
  media: { url: `https://media.example/${n}.mp3`, mimeType: 'audio/mpeg', durationSec: 60 }, ...extra,
});

test('source items are stored, announced once, acted on and removed, and kept items stay', async (t) => {
  const dataDir = await tempDir(t);
  const store = await openFeedStore({ dataDir, now: () => T0 });
  const seen = [];
  store.events.on(EVENTS.itemsAdded, ({ ids }) => seen.push(ids.length));
  store.events.on(EVENTS.stateChanged, ({ changes }) => seen.push(changes[0].saved));
  store.events.on(EVENTS.stateChanged, () => { throw new Error('a broken listener'); });

  await store.upsertItems('podcasts:example', [episode(1), episode(2), episode(3)]);
  await store.upsertItems('podcasts:example', [episode(1, { title: 'Renamed' })]);
  const [first, second] = store.listItems([]);
  assert.deepEqual([first.title, first.kind, first.sourceLabel, first.durationSec], ['Renamed', 'podcast', 'Example Show', 60]);
  await store.applyChanges({ changes: [{ id: second.id, ...ACTIONS.save }] });
  assert.deepEqual(seen, [3, true]);

  await store.upsertItems('podcasts:example', [episode(1)], { complete: true });
  assert.deepEqual(store.listItems([]).map((item) => item.title), ['Episode 1', 'Episode 2']);
  await store.removeSource('podcasts:example');
  assert.deepEqual((await openFeedStore({ dataDir, now: () => T0 })).listItems([]).map((item) => item.title), ['Episode 2']);
  for (const bad of [episode(1, { kind: 'note' }), episode(1, { externalId: '' }), episode(1, { publishedAt: NaN })]) {
    await assert.rejects(store.upsertItems('podcasts:example', [bad]), { code: 'invalid_source' });
  }
  await assert.rejects(store.upsertItems('../x', []), { code: 'invalid_source' });
});

test('features add guarded routes and order, and a broken feature changes nothing', async (t) => {
  const dataDir = await tempDir(t);
  const warnings = [];
  const modules = [
    { id: 'broken', start: async () => { throw new Error('secret detail'); } },
    { id: 'outside', start: async () => ({ routes: [{ method: 'GET', path: '/api/items', handle: async () => ({ body: {} }) }] }) },
    { id: 'lossy', start: async () => ({ decorate: () => [] }) },
    {
      id: 'good',
      async start({ store, settings }) {
        await store.upsertItems('social:good', [episode(1), episode(2)]);
        await settings.write({ a: 1 });
        return {
          routes: [{ method: 'GET', path: '/api/good/both', door: 'none', handle: async () => ({ body: 'get' }) },
            { method: 'POST', path: '/api/good/both', door: 'none', handle: async () => ({ body: 'post' }) },
            { method: 'POST', path: '/api/good/echo', door: 'none', handle: async ({ body, query }) => ({ status: 201, body: { body, q: query.get('q') } }) }],
          decorate: (items) => [...items].reverse().map((item) => ({ ...item, why: 'Because' })),
          status: () => ({ ready: true }),
        };
      },
    },
  ];
  const running = await startServer({ dataDir, port: 0, refreshInBackground: false, modules: [registerKeeper, ...modules], onWarning: (m) => warnings.push(m) });
  t.after(() => running.close());
  const { controlToken } = JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8'));
  const call = (method, urlPath, headers = {}, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: running.port, path: urlPath, method, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: text.startsWith('{') ? JSON.parse(text) : text }));
    });
    req.on('error', reject);
    req.end(body);
  });
  const origin = `http://127.0.0.1:${running.port}`;

  assert.equal((await call('POST', CONTROL_SESSION_PATH, { [CONTROL_HEADER]: 'wrong' })).status, 403);
  assert.equal((await call('POST', CONTROL_SESSION_PATH, { [CONTROL_HEADER]: controlToken, Origin: origin })).status, 403);
  const { body: { token } } = await call('POST', CONTROL_SESSION_PATH, { [CONTROL_HEADER]: controlToken });
  const auth = { [SERVER_API.tokenHeader]: token, [AGENT_HEADER]: await approveAgent(dataDir), Origin: origin, 'Content-Type': 'application/json' };

  assert.equal((await call('POST', '/api/good/echo?q=7', { ...auth, [SERVER_API.tokenHeader]: 'wrong' }, '{}')).status, 403);
  assert.equal((await call('POST', '/api/good/echo?q=7', { ...auth, Origin: 'https://evil.example' }, '{}')).status, 403);
  assert.equal((await call('GET', '/api/good/echo', auth)).status, 405);
  assert.deepEqual(await call('POST', '/api/good/echo?q=7', auth, '{"x":1}'), { status: 201, body: { body: { x: 1 }, q: '7' } });

  assert.deepEqual([(await call('GET', '/api/good/both', auth)).body, (await call('POST', '/api/good/both', auth, '{}')).body], ['"get"', '"post"']);
  assert.equal((await call('DELETE', '/api/good/both', auth)).status, 405);

  const { body } = await call('GET', SERVER_API.items, auth);
  assert.deepEqual(body.items.map((item) => [item.title, item.why, item.sortOrder]), [['Episode 2', 'Because', 0], ['Episode 1', 'Because', 1]]);
  assert.deepEqual(body.modules, { good: { ready: true } });
  assert.equal(warnings.length, 2);
  assert.ok(!warnings.join().includes('secret detail'));
});

test('a feature reads the list in the order and words the browser shows', async (t) => {
  let read;
  const modules = [
    { id: 'reader', start: async (ctx) => { read = () => ctx.listView(ctx.doors.person); await ctx.store.upsertItems('social:good', [episode(1), episode(2)]); return {}; } },
    { id: 'order', start: async () => ({ decorate: (items) => [...items].reverse().map((item) => ({ ...item, why: 'Because' })) }) },
  ];
  const running = await startServer({ dataDir: await tempDir(t), port: 0, refreshInBackground: false, modules });
  t.after(() => running.close());
  assert.deepEqual((await read()).map((item) => [item.title, item.why, item.sortOrder]), [['Episode 2', 'Because', 0], ['Episode 1', 'Because', 1]]);
});

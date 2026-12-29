import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createConfigFile } from '../server/config.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { CONTROL_LAUNCH_PATH, SERVER_MODE_PATH } from '../server/live-server.mjs';
import { createRefresher } from '../server/refresher.mjs';
import { startServer } from '../server/run-server.mjs';
import { createServerAdapter, openServerSession, SERVER_API } from '../src/adapter/serverAdapter.js';
import { createStore } from '../src/state/store.js';
import { renderAppHtml } from '../src/ui/render.js';

const FEED_A = { url: 'https://a.example/feed', title: 'Alpha', topic: 'Design' };
const FEED_B = { url: 'https://b.example/feed', title: 'Beta' };
const T0 = Date.UTC(2026, 11, 13, 12);
const DAY = 86_400_000;

const entry = (n, extra = {}) => ({
  guid: `g${n}`, url: `https://a.example/post/${n}`, title: `Post ${n}`, author: '', excerpt: `About ${n}`, body: `Body ${n}`,
  publishedAt: T0 - n * 60_000, ...extra,
});
const ok = (at = T0) => ({ lastAttemptAt: at, lastSuccessAt: at, nextAttemptAt: at + 1, failures: 0, error: null });

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-live-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

test('read, later, done, saved and notes survive refreshes and restarts', async (t) => {
  const dataDir = await tempDir(t);
  const now = () => T0;
  let store = await openFeedStore({ dataDir, now });
  await store.recordFetch(FEED_A.url, [entry(1), entry(2), entry(3)], ok());
  const [a, b, c] = store.listItems([FEED_A]).map((item) => item.id);
  await store.applyChanges({
    changes: [{ id: a, read: true, saved: true, savedBucket: 'top-picks' }, { id: b, status: 'done' }, { id: c, status: 'later', userNote: 'Why' }],
    notes: [{ id: 'note-local-1-1', title: 'N', body: 'Text', status: 'active', pinned: true }],
  });
  await store.recordFetch(FEED_A.url, [entry(1, { title: 'Post 1, corrected' }), entry(2)], ok());

  store = await openFeedStore({ dataDir, now });
  const items = new Map(store.listItems([FEED_A]).map((item) => [item.id, item]));
  assert.deepEqual([items.get(a).title, items.get(a).saved, items.get(a).read], ['Post 1, corrected', true, true]);
  assert.equal(items.get(b).status, 'done');
  assert.deepEqual([items.get(c).status, items.get(c).userNote], ['later', 'Why']);
  assert.deepEqual([items.get('note-local-1-1').body, items.get('note-local-1-1').pinned], ['Text', true]);
  await store.applyChanges({ deletedNotes: ['note-local-1-1'] });
  assert.ok(!(await openFeedStore({ dataDir, now })).listItems([FEED_A]).some((item) => item.kind === 'note'));

  // A removed feed disappears, except for what the person kept.
  assert.deepEqual(store.listItems([]).map((item) => item.id).sort(), [a, c].sort());
});

test('the same article is stored once, and separate entries stay separate', async (t) => {
  const store = await openFeedStore({ dataDir: await tempDir(t), now: () => T0 });
  await store.recordFetch(FEED_A.url, [entry(1), entry(1), entry(2, { guid: 'https://a.example/post/2#0' })], ok());
  await store.recordFetch(FEED_A.url, [entry(2, { guid: 'https://a.example/post/2#1', url: 'https://a.example/post/2?utm_source=rss' })], ok());
  await store.recordFetch(FEED_B.url, [entry(9, { guid: 'other', url: 'http://www.a.example/post/1/?utm_medium=x' })], ok());
  // Since story copies (763fcaaa) the copy in a second feed is kept as its own item and grouped for the person's page,
  // which shows it once, with the other feed as a copy (live-server.mjs uses storyCopies).
  const listed = store.listItems([FEED_A, FEED_B]);
  const shown = store.storyCopies(listed.map((item) => ({ ...item }))).filter((item) => !item.storyLead);
  assert.equal(shown.length, 2);
  assert.ok(shown.some((item) => item.storyCopies?.some(({ source }) => ['Alpha', 'Beta'].includes(source))), 'the other feed is named as a copy');
  assert.deepEqual(store.listItems([FEED_B]).map((item) => item.sourceLabel), ['Beta'], 'a shared article stays with the feed that is left');

  const pages = await openFeedStore({ dataDir: await tempDir(t), now: () => T0 });
  const same = { url: 'https://a.example/status' };
  await pages.recordFetch(FEED_A.url, [entry(1, same), entry(2, same), entry(3, { guid: '', url: undefined }), entry(4, { guid: '', url: undefined })], ok());
  await pages.recordFetch(FEED_A.url, [entry(1, same), entry(2, same), entry(3, { guid: '', url: undefined })], ok());
  assert.equal(pages.listItems([FEED_A]).length, 4);
});

test('a new feed starts with recent entries, and old unkept items expire', async (t) => {
  let at = T0;
  const store = await openFeedStore({ dataDir: await tempDir(t), now: () => at });
  const archive = Array.from({ length: 80 }, (_, n) => entry(n));
  await store.recordFetch(FEED_A.url, archive, ok(at));
  assert.equal(store.listItems([FEED_A]).length, 80);
  await store.recordFetch(FEED_A.url, archive, ok(at));
  assert.equal(store.listItems([FEED_A]).length, 80, 'rechecking the same entries does not make copies');
  const kept = store.listItems([FEED_A])[3].id;
  await store.applyChanges({ changes: [{ id: kept, saved: true }] });

  // A week later only what the person kept is in the list, also when the publisher still lists the rest.
  at = T0 + 6 * DAY;
  await store.recordFetch(FEED_A.url, null, ok(at));
  assert.equal(store.listItems([FEED_A]).length, 80);
  at = T0 + 8 * DAY;
  await store.recordFetch(FEED_A.url, null, ok(at));
  assert.deepEqual(store.listItems([FEED_A]).map(({ id }) => id), [kept]);
  at += 40 * DAY;
  await store.recordFetch(FEED_A.url, [entry(0, { guid: 'fresh', url: 'https://a.example/fresh', publishedAt: at })], ok(at));
  assert.equal(store.listItems([FEED_A]).length, 2);
  assert.ok(store.listItems([FEED_A]).some((item) => item.id === kept));
});

test('Feed first imports three days or three stories, then takes older stories newest first while idle', async (t) => {
  const dataDir = await tempDir(t);
  const store = await openFeedStore({ dataDir, now: () => T0 });
  const recent = Array.from({ length: 5 }, (_, n) => entry(n));
  const older = Array.from({ length: 35 }, (_, n) => entry(n + 5, { publishedAt: T0 - (8 + n) * DAY }));
  await store.recordFetch(FEED_A.url, [...older, ...recent], ok());
  const sparse = older.map((item, n) => ({ ...item, guid: `sparse-${n}` }));
  await store.recordFetch(FEED_B.url, sparse, ok());
  const titles = (current, feed) => current.listItems([feed]).map((item) => item.title);
  assert.deepEqual(new Set(titles(store, FEED_A)), new Set(recent.map(({ title }) => title)));
  assert.deepEqual(new Set(titles(store, FEED_B)), new Set(older.slice(0, 3).map(({ title }) => title)));

  const reopened = await openFeedStore({ dataDir, now: () => T0 });
  let idle = false;
  const refresher = createRefresher({
    store: reopened, getFeeds: async () => [FEED_A], now: () => T0, isIdle: () => idle,
    fetchFn: async () => assert.fail('the feed is not due for another request'),
  });
  t.after(() => refresher.stop());
  await refresher.refresh();
  assert.equal(titles(reopened, FEED_A).length, 5);
  idle = true;
  await refresher.refresh();
  const batch = reopened.listItems([FEED_A]).filter((item) => item.extra?.intakeBackfill);
  assert.equal(batch.length, 30);
  assert.deepEqual(new Set(batch.map(({ title }) => title)), new Set(older.slice(0, 30).map(({ title }) => title)));
  await refresher.refresh();
  assert.equal(titles(reopened, FEED_A).length, 40);
  assert.equal(titles(reopened, FEED_B).length, 3, 'work starts only for enabled feeds');
});

test('invalid changes are refused as a whole, and unreadable files are kept aside', async (t) => {
  const dataDir = await tempDir(t);
  const store = await openFeedStore({ dataDir, now: () => T0 });
  await store.recordFetch(FEED_A.url, [entry(1)], ok());
  const { id } = store.listItems([FEED_A])[0];
  for (const input of [null, [], { other: 1 }, { changes: {} }, { changes: [{ id, saved: 'yes' }] }, { changes: [{ id, title: 'x' }] },
    { changes: [{ id: '__proto__', saved: true }] }, { changes: [{ id, saved: true }, { id, status: 'gone' }] },
    { notes: [{ id: 'note-local-1', title: 'x', body: 'y'.repeat(200_000) }] }, { deletedNotes: [id] }]) {
    await assert.rejects(store.applyChanges(input), { code: 'invalid_change' });
  }
  assert.equal(store.listItems([FEED_A])[0].saved, false);
  assert.deepEqual(await store.applyChanges({ changes: [{ id: `feed-${'0'.repeat(24)}`, saved: true }] }), { ignored: [`feed-${'0'.repeat(24)}`] });

  await fs.writeFile(path.join(dataDir, 'state.json'), '{"half');
  const reopened = await openFeedStore({ dataDir, now: () => T0 });
  assert.equal(reopened.recoveredFiles.length, 1);
  assert.equal(await fs.readFile(reopened.recoveredFiles[0], 'utf8'), '{"half');
  assert.equal(reopened.listItems([FEED_A]).length, 1);
});

const rss = (...titles) =>
  Buffer.from(`<rss><channel><title>F</title>${titles.map((title) => `<item><title>${title}</title><link>https://a.example/${title}</link></item>`).join('')}</channel></rss>`);
const reply = (url, status, body = Buffer.alloc(0), headers = {}) => ({ status, url, body, headers });

test('refresh uses conditional requests, isolates failures and backs off', async (t) => {
  let at = T0;
  const store = await openFeedStore({ dataDir: await tempDir(t), now: () => at });
  const requests = [];
  let broken = true;
  const fetchFn = async (url, { headers }) => {
    requests.push({ url, headers });
    if (url === FEED_B.url) return broken ? reply(url, 503, undefined, { 'retry-after': '7200' }) : reply(url, 200, rss('b1'));
    if (headers['If-None-Match'] === '"v1"') return reply(url, 304);
    return reply(url, 200, rss('a1', 'a2'), { etag: '"v1"', 'last-modified': 'Sat, 12 Dec 2026 00:00:00 GMT' });
  };
  const refresher = createRefresher({ store, getFeeds: async () => [FEED_A, FEED_B], fetchFn, now: () => at, intervalMs: 1_800_000 });
  await Promise.all([refresher.refresh(), refresher.refresh()]);
  assert.equal(requests.length, 2, 'overlapping refreshes share one run');
  assert.equal(store.listItems([FEED_A, FEED_B]).length, 2);
  assert.match(store.getFeedStatus(FEED_B.url).error, /HTTP 503/);

  assert.equal((await refresher.refresh()).checked, 0, 'nothing is due yet');
  assert.equal((await refresher.refresh({ manual: true })).checked, 0, 'a manual refresh cannot hammer a site');
  at += 1_800_000;
  await refresher.refresh();
  assert.equal(requests.length, 3, 'Retry-After is respected');
  assert.equal(requests[2].headers['If-None-Match'], '"v1"');
  assert.equal(requests[2].headers['If-Modified-Since'], 'Sat, 12 Dec 2026 00:00:00 GMT');
  assert.equal(store.listItems([FEED_A, FEED_B]).length, 2);
  at += 7_200_000;
  broken = false;
  await refresher.refresh();
  assert.equal(store.getFeedStatus(FEED_B.url).error, null);
  assert.equal(store.listItems([FEED_A, FEED_B]).length, 3);
  await refresher.stop();
  assert.equal((await refresher.refresh()).checked, 0);
});

async function launch(t, dataDir, { feeds = [FEED_A], fetchFn } = {}) {
  const config = createConfigFile(dataDir);
  await config.write({ ...(await config.read()), feeds });
  const running = await startServer({ dataDir, port: 0, fetchFn: fetchFn || (async (url) => reply(url, 200, rss('one', 'two', 'three'))) });
  let closed = false;
  const close = async () => {
    if (!closed) await running.close();
    closed = true;
  };
  t.after(close);
  const url = new URL(running.url);
  const call = (pathname, options = {}) =>
    fetch(url.origin + pathname, {
      ...options,
      headers: { ...(options.method === 'POST' ? { origin: url.origin, 'content-type': 'application/json' } : {}), ...options.headers },
    });
  return { running, origin: url.origin, port: url.port, code: url.hash.slice('#cap='.length), call, close };
}

function rawResponse(port, { method = 'GET', path: requestPath = '/', headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: requestPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function raw(port, options) {
  return (await rawResponse(port, options)).status;
}

async function openClient(server) {
  const token = await openServerSession({ launchCode: server.code, fetchFn: server.call });
  const adapter = createServerAdapter({ token, fetchFn: server.call });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  for (let i = 0; i < 100 && (store.getState().server.refreshing || !store.getState().items.length); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    await store.syncServer();
  }
  return { token, adapter, store };
}

test('the API needs this run\'s token, an exact Host and a same-origin write', async (t) => {
  const server = await launch(t, await tempDir(t));
  const { call, origin, port, code } = server;
  assert.equal(server.running.url.startsWith('http://127.0.0.1:'), true);
  const host = { host: `127.0.0.1:${port}` };

  for (const headers of [{}, { [SERVER_API.tokenHeader]: 'wrong' }, { [SERVER_API.tokenHeader]: code }]) {
    assert.equal((await call(SERVER_API.items, { headers })).status, 403);
  }
  for (const hostHeader of ['evil.example', `evil.example:${port}`, 'localhost.evil.example', `localhost:${Number(port) + 1}`, 'localhost', '[::1]', `[::1]:${port}`, '127.0.0.1', `127.0.0.1:${Number(port) + 1}`]) {
    assert.equal(await raw(port, { headers: { host: hostHeader } }), 403, hostHeader);
  }
  assert.equal(await raw(port, { method: 'POST', path: SERVER_API.session, headers: { host: `localhost:${port}`, [SERVER_API.launchHeader]: code } }), 403, 'localhost POST stays 403');
  const launchHeaders = { [SERVER_API.launchHeader]: code };
  assert.equal(await raw(port, { method: 'POST', path: SERVER_API.session, headers: { ...host, ...launchHeaders } }), 403, 'no Origin');
  assert.equal(await raw(port, { method: 'POST', path: SERVER_API.session, headers: { ...host, ...launchHeaders, origin: 'http://127.0.0.1:1' } }), 403);
  assert.equal(await raw(port, { method: 'POST', path: SERVER_API.session, headers: { ...host, ...launchHeaders, origin: `http://localhost:${port}` } }), 403, 'localhost Origin on POST');
  const { token } = await (await call(SERVER_API.session, { method: 'POST', headers: launchHeaders })).json();
  assert.ok(token.length >= 43);
  assert.equal((await call(SERVER_API.session, { method: 'POST', headers: launchHeaders })).status, 403, 'a link works once');

  const auth = { [SERVER_API.tokenHeader]: token };
  assert.equal((await call(SERVER_API.items, { headers: auth })).status, 200);
  const write = (headers) => raw(port, { method: 'POST', path: SERVER_API.state, headers: { ...host, ...auth, 'content-type': 'application/json', ...headers } });
  assert.equal(await write({}), 403, 'a write without Origin');
  assert.equal(await write({ origin: 'https://evil.example' }), 403);
  assert.equal(await write({ origin: `http://localhost:${port}` }), 403);
  assert.equal(await write({ origin: 'null' }), 403);
  assert.equal(await write({ origin, 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await write({ origin, 'sec-fetch-site': 'same-site' }), 403);
  assert.equal(await write({ origin, 'content-type': 'text/plain' }), 400);
  assert.equal((await call(SERVER_API.state, { method: 'POST', headers: auth, body: '{"changes":[]}' })).status, 200);
  assert.equal((await call(SERVER_API.state, { method: 'POST', headers: auth, body: 'x'.repeat(5 * 1024 * 1024) })).status, 413);
  assert.equal((await call(SERVER_API.state, { headers: auth })).status, 405);
  assert.equal(await raw(port, { method: 'OPTIONS', path: SERVER_API.state, headers: { ...host, origin: 'https://evil.example' } }), 403);
  assert.equal(await raw(port, { method: 'POST', path: CONTROL_LAUNCH_PATH, headers: { ...host, ...auth } }), 403);
});

test('localhost on the same port redirects GET and HEAD to 127.0.0.1 and serves nothing else', async (t) => {
  const server = await launch(t, await tempDir(t));
  const { call, origin, port, code } = server;
  const localhost = `localhost:${port}`;

  // GET and HEAD on exact localhost:<same port> get 307 to 127.0.0.1:<port> with same path & query, no body, no cookie.
  for (const [method, requestPath] of [
    ['GET', '/'],
    ['HEAD', '/'],
    ['GET', '/feed?view=saved&q=hello%20world'],
    ['HEAD', '/settings?tab=sources'],
    ['GET', `${SERVER_API.items}?after=1`],
  ]) {
    const res = await rawResponse(port, { method, path: requestPath, headers: { host: localhost } });
    assert.equal(res.status, 307, `${method} ${requestPath}`);
    assert.equal(res.headers.location, `${origin}${requestPath}`, `${method} ${requestPath} location`);
    assert.equal(res.body, '', `${method} ${requestPath} serves no data`);
    assert.equal(res.headers['set-cookie'], undefined, `${method} ${requestPath} sets no cookie`);
    assert.equal(res.headers['cache-control'], 'no-store');
  }

  // Non-GET/HEAD methods under localhost stay 403, and no capability exchange happens.
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const res = await rawResponse(port, {
      method,
      path: SERVER_API.session,
      headers: { host: localhost, [SERVER_API.launchHeader]: code },
    });
    assert.equal(res.status, 403, `${method} on localhost`);
    assert.equal(res.headers.location, undefined);
    assert.equal(res.headers['set-cookie'], undefined);
  }

  // Wrong Origin on GET to localhost or POST to 127.0.0.1 stays 403.
  assert.equal(await raw(port, { method: 'GET', path: '/', headers: { host: localhost, origin: `http://${localhost}` } }), 403);
  assert.equal(await raw(port, { method: 'GET', path: '/', headers: { host: localhost, origin: 'https://evil.example' } }), 403);
  assert.equal(await raw(port, { method: 'GET', path: '/', headers: { host: localhost, origin } }), 403);
  assert.equal(await raw(port, { method: 'POST', path: SERVER_API.session, headers: { host: `127.0.0.1:${port}`, origin: `http://${localhost}`, [SERVER_API.launchHeader]: code } }), 403);

  // Absolute-form URL on localhost cannot become an open redirect.
  assert.equal(await raw(port, { method: 'GET', path: 'http://evil.example/x', headers: { host: localhost } }), 403);

  // DNS-rebinding and wrong-port/wrong-host checks stay 403.
  for (const badHost of [
    `evil.example:${port}`,
    'localhost.evil.example',
    `localhost.evil.example:${port}`,
    `localhost:${Number(port) + 1}`,
    'localhost',
    '[::1]',
    `[::1]:${port}`,
  ]) {
    const res = await rawResponse(port, { method: 'GET', path: '/', headers: { host: badHost } });
    assert.equal(res.status, 403, badHost);
    assert.equal(res.headers.location, undefined, badHost);
  }

  // The launch code was never consumed by any localhost request and still exchanges cleanly on 127.0.0.1.
  const sessionRes = await call(SERVER_API.session, { method: 'POST', headers: { [SERVER_API.launchHeader]: code } });
  assert.equal(sessionRes.status, 200);
  const { token } = await sessionRes.json();
  assert.ok(token.length >= 43);

  // Even with a valid token, GET /api/items under localhost redirects without returning data.
  const apiUnderLocalhost = await rawResponse(port, {
    method: 'GET',
    path: SERVER_API.items,
    headers: { host: localhost, [SERVER_API.tokenHeader]: token },
  });
  assert.equal(apiUnderLocalhost.status, 307);
  assert.equal(apiUnderLocalhost.headers.location, `${origin}${SERVER_API.items}`);
  assert.equal(apiUnderLocalhost.body, '');
  assert.equal(apiUnderLocalhost.headers['set-cookie'], undefined);

  // POST to API with Origin http://localhost:<port> stays 403 even with valid Host and token.
  assert.equal(
    await raw(port, {
      method: 'POST',
      path: SERVER_API.state,
      headers: {
        host: `127.0.0.1:${port}`,
        origin: `http://${localhost}`,
        [SERVER_API.tokenHeader]: token,
        'content-type': 'application/json',
      },
    }),
    403,
  );
});

test('pages carry strict headers, no token, and no server files', async (t) => {
  const server = await launch(t, await tempDir(t));
  const page = await server.call('/');
  const html = await page.text();
  assert.match(html, /connect-src 'self'/);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal(page.headers.get('access-control-allow-origin'), null);
  const mode = await (await server.call(SERVER_MODE_PATH)).text();
  assert.match(mode, /"enabled":true/);
  assert.ok(!`${html}${mode}`.includes(server.code));
  for (const blocked of ['/server/live-server.mjs', '/counterphase.mjs', '/server/feed-catalogue.json', '/.claude-plugin/plugin.json', '/src/../server/config.mjs', '/%2e%2e/AGENTS.md', '/api/unknown']) {
    assert.ok([403, 404].includes(await raw(server.port, { path: blocked, headers: { host: `127.0.0.1:${server.port}` } })), blocked);
  }
  // An address that is not there leads to the nearest place. A file that is not there is simply not there.
  const lost = (path) => new Promise((resolve, reject) => http.get({ port: server.port, path, headers: { host: `127.0.0.1:${server.port}`, 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none' } }, (res) => { res.resume(); resolve([res.statusCode, res.headers.location]); }).on('error', reject));
  assert.deepEqual(await lost('/settings/you'), [302, '/settings#you']);
  assert.deepEqual(await lost('/feed/old/one'), [302, '/feed']);
  assert.deepEqual(await lost('/nothing'), [302, '/']);
  assert.deepEqual(await lost('//evil.example/x'), [302, '/']);
  assert.deepEqual(await lost('/settings/%0d%0aSet-Cookie:x'), [302, '/settings']);
  assert.deepEqual([(await lost('/src/none.js'))[0], (await lost('/settings/app.js'))[0], (await lost('/mail'))[0]], [404, 404, 200]);
  assert.match(await fs.readFile(new URL('../index.html', import.meta.url), 'utf8'), /connect-src 'none'/);
});

test('a second serve reuses the running server, and a stale run file is replaced', async (t) => {
  const dataDir = await tempDir(t);
  const server = await launch(t, dataDir);
  const second = await startServer({ dataDir, port: 0 });
  assert.equal(second.alreadyRunning, true);
  assert.equal(new URL(second.url).origin, server.origin);
  const code = new URL(second.url).hash.slice('#cap='.length);
  assert.ok(await openServerSession({ launchCode: code, fetchFn: server.call }));
  await server.close();
  await assert.rejects(fs.access(path.join(dataDir, 'running.json')));

  await fs.writeFile(path.join(dataDir, 'running.json'), JSON.stringify({ pid: process.pid, port: 1, controlToken: 'x' }));
  const third = await launch(t, dataDir);
  assert.equal(third.running.alreadyRunning, false);
});

test('the web client loads real items, saves through the adapter, and finds them after a restart', async (t) => {
  const dataDir = await tempDir(t);
  const first = await launch(t, dataDir);
  let { store } = await openClient(first);
  const state = store.getState();
  assert.deepEqual(state.items.map((item) => item.title), ['one', 'two', 'three']);
  assert.deepEqual(state.visibleSections.map((section) => section.id), ['today', 'reading', 'video', 'social', 'podcast', 'mail', 'event', 'note', 'saved']);
  assert.equal(state.isReadOnly, false);
  const [a, b, c] = state.items.map((item) => item.id);
  store.toggleSave(a);
  store.toggleDone(b);
  store.toggleLater(c);
  store.undo();
  store.selectItem(a);
  store.createNote({ title: 'Mine', body: 'Text' });
  for (let i = 0; i < 100 && first; i += 1) {
    await store.syncServer();
    if (store.getState().items.some((item) => item.kind === 'note' && item.timestampLabel === 'Updated Just now')) break;
  }
  await first.close();

  const second = await launch(t, dataDir);
  ({ store } = await openClient(second));
  const byId = new Map(store.getState().items.map((item) => [item.id, item]));
  assert.deepEqual([byId.get(a).saved, byId.get(a).read], [true, true]);
  assert.equal(byId.get(b).status, 'done');
  assert.equal(byId.get(c).status, 'active', 'the undo was saved too');
  assert.ok([...byId.values()].some((item) => item.kind === 'note' && item.body === 'Text'));
});

/** A pretend server for adapter edge cases. */
function fakeServer(items) {
  const server = { items: structuredClone(items), revision: 1, posts: [], fail: null, onItems: null };
  server.fetchFn = async (pathname, options) => {
    const json = (status, body) => new Response(JSON.stringify(body), { status });
    if (server.fail === 'down') throw new TypeError('fetch failed');
    if (pathname === SERVER_API.state) {
      const body = JSON.parse(options.body);
      if (server.fail === 'reject') return json(400, { ok: false, message: 'That note is too long to save.' });
      server.posts.push(body);
      for (const change of body.changes) Object.assign(server.items.find((item) => item.id === change.id), change);
      server.revision += 1;
      return json(200, { ok: true, ignored: [] });
    }
    const body = {
      format: 'counterphase-server-snapshot-1', revision: `r${server.revision}`, greeting: 'Hi', briefDateLabel: 'Today', atAGlance: '', refreshing: false,
      items: structuredClone(server.items),
    };
    await server.onItems?.();
    if (options.headers[SERVER_API.revisionHeader] === body.revision) return json(200, { format: body.format, revision: body.revision, unchanged: true });
    return json(200, body);
  };
  return server;
}
const clientItem = (id, extra = {}) => ({
  id, kind: 'reading', sourceLabel: 'S', author: 'A', avatarInitials: 'A', avatarTone: 'teal', title: id, gist: 'Publisher excerpt', body: 'b', timestampLabel: 'now',
  sortOrder: 0, priority: 'normal', status: 'active', saved: false, pinned: false, read: false, userNote: '', chips: [], ...extra,
});
async function openFake(items) {
  const server = fakeServer(items);
  const store = createStore(createServerAdapter({ token: 't', fetchFn: server.fetchFn }), {
    themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null,
  });
  await store.init();
  return { server, store };
}
const find = (store, id) => store.getState().items.find((item) => item.id === id);

test('only changed fields are sent, so another tab is not overwritten', async () => {
  const { server, store } = await openFake([clientItem('x'), clientItem('y')]);
  server.items[0].status = 'done';
  server.revision += 1;
  store.toggleSave('x');
  await store.syncServer();
  assert.deepEqual(server.posts[0].changes, [{ id: 'x', saved: true, savedBucket: 'top-picks' }]);
  assert.deepEqual([find(store, 'x').status, find(store, 'x').saved], ['done', true]);
});

test('a change made while items are downloading is kept', async () => {
  const { server, store } = await openFake([clientItem('x')]);
  server.revision += 1;
  server.onItems = () => {
    server.onItems = null;
    store.toggleDone('x');
  };
  await store.syncServer();
  assert.equal(find(store, 'x').status, 'done');
  assert.equal(server.items[0].status, 'done');
});

test('a stopped server keeps the page and the change, and retries later', async () => {
  const { server, store } = await openFake([clientItem('x')]);
  server.fail = 'down';
  store.toggleSave('x');
  await store.syncServer();
  assert.equal(find(store, 'x').saved, true);
  assert.match(store.getState().server.problem, /not running/);
  assert.match(renderAppHtml(store.getState()), /role="alert"[\s\S]*not running/);
  server.fail = null;
  await store.syncServer();
  assert.equal(store.getState().server.problem, null);
  assert.equal(server.items[0].saved, true);

  server.fail = 'reject';
  store.toggleDone('x');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.match(store.getState().toast.message, /too long/);
  server.fail = null;
  await store.syncServer();
  assert.equal(find(store, 'x').status, 'active', 'a refused change is taken back to what is saved');
});

test('undo after a refresh keeps new items and changes from elsewhere', async () => {
  const { server, store } = await openFake([clientItem('x'), clientItem('y')]);
  store.toggleSave('x');
  await store.syncServer();
  server.items.unshift(clientItem('new'));
  server.items.find((item) => item.id === 'y').status = 'done';
  server.revision += 1;
  await store.syncServer();
  store.undo();
  await store.syncServer();
  assert.equal(find(store, 'x').saved, false);
  assert.equal(find(store, 'y').status, 'done');
  assert.ok(find(store, 'new'));
  assert.equal(server.items.find((item) => item.id === 'x').saved, false);
});

test('the server view never uses demo wording or presents publisher text as a summary', async () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const { store } = await openFake([clientItem('x', { title: hostile, sourceUrl: 'javascript:alert(1)' })]);
  for (const prepare of [() => {}, () => store.setSection('reading'), () => store.setStatusFilter('done'), () => store.toggleCustomization(true)]) {
    prepare();
    const html = renderAppHtml(store.getState());
    assert.ok(!html.includes(hostile) && !html.includes('href="javascript'));
    assert.ok(!/\bdemo\b|synthetic|Counterphase summary/i.test(html.replace(/data-action="[^"]*"/g, '')), html.match(/.{60}(\bdemo\b|synthetic|Counterphase summary).{20}/i)?.[0]);
  }
  store.toggleCustomization(false);
  assert.equal((await store.importSnapshotText('{}')).ok, false);
  store.addInterest('design');
  assert.ok(!store.getState().suggestedInterests.includes('compost'));
});

test('a page without access explains how to get a new link', async () => {
  const store = createStore(createServerAdapter({ token: null }), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  assert.match(store.getState().server.problem, /new link/);
  const saved = new Map([['counterphase.web.server.token.v1', 'kept']]);
  const storage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  assert.equal(await openServerSession({ launchCode: null, storage }), 'kept', 'a reload keeps access');
});

test('live assets revalidate current bytes and dynamic responses stay no-store', async (t) => {
  const server = await launch(t, await tempDir(t), { feeds: [] });
  const fixture = await fs.mkdtemp(new URL('../src/cache-test-', import.meta.url));
  t.after(() => fs.rm(fixture, { recursive: true, force: true }));
  const script = path.join(fixture, 'fixture.js');
  const scriptUrl = '/src/' + path.basename(fixture) + '/fixture.js';
  await fs.writeFile(script, 'export const value = 1;');

  let coldBytes = 0;
  let repeatBytes = 0;
  for (const asset of [scriptUrl, '/src/main.js', '/styles.css']) {
    const response = await server.call(asset);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-cache');
    const etag = response.headers.get('etag');
    assert.match(etag, /^"[a-f0-9]{64}"$/);
    coldBytes += (await response.arrayBuffer()).byteLength;

    const repeat = await server.call(asset, { headers: { 'If-None-Match': `"other", W/${etag}` } });
    assert.equal(repeat.status, 304);
    for (const header of ['etag', 'cache-control', 'vary', 'content-security-policy']) {
      assert.equal(repeat.headers.get(header), response.headers.get(header));
    }
    repeatBytes += (await repeat.arrayBuffer()).byteLength;
    const head = await server.call(asset, { method: 'HEAD', headers: { 'If-None-Match': etag } });
    assert.equal(head.status, 304);
    assert.equal(await head.text(), '');
  }
  assert.ok(coldBytes > 0);
  assert.equal(repeatBytes, 0);
  t.diagnostic(`Asset body transfer: ${coldBytes} bytes cold, ${repeatBytes} bytes revalidated`);

  const { mtime, atime } = await fs.stat(script);
  const first = await server.call(scriptUrl);
  const oldTag = first.headers.get('etag');
  await first.arrayBuffer();
  await fs.writeFile(script, 'export const value = 2;');
  await fs.utimes(script, atime, mtime);
  const changed = await server.call(scriptUrl, { headers: { 'If-None-Match': oldTag } });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get('etag'), oldTag);
  assert.equal(await changed.text(), 'export const value = 2;');

  const token = await openServerSession({ launchCode: server.code, fetchFn: async (...args) => {
    const response = await server.call(...args);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('etag'), null);
    return response;
  } });
  assert.ok(token);
  for (const [url, status, headers, method] of [
    ['/', 200],
    ['/mail', 200],
    [SERVER_MODE_PATH, 200],
    ['/assets/x.svg', 200],
    [scriptUrl, 200, { 'Service-Worker': 'script' }],
    [scriptUrl, 403, { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors' }],
    [SERVER_API.items, 403],
    [SERVER_API.items, 200, { [SERVER_API.tokenHeader]: token }],
    [SERVER_API.session, 403, {}, 'POST'],
    ['/src/missing-cache-test.js', 404],
  ]) {
    const response = await server.call(url, { method, headers: { ...headers, 'If-None-Match': '*' } });
    assert.equal(response.status, status, url);
    assert.equal(response.headers.get('cache-control'), 'no-store', url);
    assert.equal(response.headers.get('etag'), null, url);
    await response.arrayBuffer();
  }
});

test('a progress change sends status without replacing the items', async (t) => {
  const dataDir = await tempDir(t);
  let progress = 1;
  let fixtureStore;
  const server = await startServer({
    dataDir, port: 0, refreshInBackground: false,
    modules: [{
      id: 'sample-progress',
      async start({ store }) {
        fixtureStore = store;
        return { status: () => ({ progress }) };
      },
    }],
    fetchFn: async (url) => reply(url, 404, ''),
  });
  t.after(() => server.close());
  const url = new URL(server.url);
  const call = (pathname, options = {}) => fetch(url.origin + pathname, {
    ...options, headers: { Origin: url.origin, ...options.headers },
  });
  const token = await openServerSession({ launchCode: url.hash.slice('#cap='.length), fetchFn: call });
  const seed = (title) => fixtureStore.upsertItems('saved:performance-test', [{
    externalId: 'row', kind: 'reading', title, body: 'Synthetic text.', url: 'https://example.test/item', publishedAt: Date.now(),
  }]);
  await seed('Initial item');
  const answers = [];
  const adapter = createServerAdapter({ token, fetchFn: async (pathname, options) => {
    const response = await call(pathname, options);
    if (pathname.startsWith(SERVER_API.items)) answers.push(await response.clone().json());
    return response;
  } });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  const first = store.peek().items;
  assert.equal(first[0].title, 'Initial item');
  progress = 2;
  fixtureStore.touch();
  assert.equal((await store.syncServer()).ok, true);
  assert.equal(answers.at(-1).modulesDelta.changed['sample-progress'].progress, 2);
  assert.equal(answers.at(-1).items, undefined);
  assert.equal(store.peek().items, first);
  await seed('New item text');
  assert.equal((await store.syncServer()).ok, true);
  assert.equal(answers.at(-1).items, undefined);
  assert.equal(answers.at(-1).itemsDelta.upserted[0].title, 'New item text');
  assert.equal(store.peek().items[0].title, 'New item text');
});

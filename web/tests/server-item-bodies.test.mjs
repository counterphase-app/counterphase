import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import choices from '../server/modules/choices/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { startServer } from '../server/run-server.mjs';
import { createServerAdapter, openServerSession, SERVER_API } from '../src/adapter/serverAdapter.js';
import { followItemBodies } from '../src/adapter/itemBodies.js';
import { mailImportance } from '../src/shared/importance.js';
import { readingLength } from '../src/reader/length.js';
import { createStore } from '../src/state/store.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { fakeCredentials, message, PASSWORD, startImap, USER } from './server-mail-helpers.mjs';

const AT = Date.UTC(2026, 11, 21, 12, 0, 0);

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-bodies-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

test('list payload omits article and mail bodies while preserving row facts, and fetches body on open', async (t) => {
  const dataDir = await tempDir(t);
  let fixtureStore;
  const server = await startServer({
    dataDir,
    port: 0,
    now: () => AT,
    refreshInBackground: false,
    modules: [{
      id: 'bodies-fixture',
      async start({ store }) {
        fixtureStore = store;
        return {};
      },
    }],
    fetchFn: async (url) => ({ status: 404, url, body: Buffer.alloc(0), headers: {} }),
  });
  t.after(() => server.close());

  const longArticleBody = Array.from({ length: 240 }, (_, i) => `word${i}`).join(' ');
  const mailBody = 'Hello,\n\nCould you say whether Thursday suits you?\nPlease confirm before tomorrow at 14:00.\n\nOdile';
  await fixtureStore.upsertItems('saved:bodies-test', [
    { externalId: 'a1', kind: 'reading', title: 'Long report', excerpt: 'Short gist.', body: longArticleBody, url: 'https://example.test/a1', publishedAt: AT - 1000 },
    { externalId: 'a2', kind: 'reading', title: 'Second report', excerpt: 'Second gist.', body: 'Second full article text.', url: 'https://example.test/a2', publishedAt: AT - 2000 },
    { externalId: 's1', kind: 'social', title: 'Social note', excerpt: 'Post text.', body: 'Short social post stays inline.', url: 'https://example.test/s1', publishedAt: AT - 3000 },
  ], { complete: true });
  await fixtureStore.upsertItems('mail:home', [
    { externalId: 'm1', kind: 'mail', title: 'Re: Thursday plan', author: 'Odile <odile@example.test>', sender: 'odile@example.test', excerpt: 'Could you say whether Thursday suits you?', body: mailBody, publishedAt: AT - 500 },
  ], { complete: true });

  const url = new URL(server.url);
  const call = (pathname, options = {}) => fetch(url.origin + pathname, {
    ...options,
    headers: { Origin: url.origin, ...options.headers },
  });
  const token = await openServerSession({ launchCode: url.hash.slice('#cap='.length), fetchFn: call });
  const noteRes = await call(SERVER_API.state, {
    method: 'POST',
    headers: { [SERVER_API.tokenHeader]: token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ notes: [{ id: 'note-local-bodies-1', title: 'My note', body: 'Note text stays in list.', status: 'active' }] }),
  });
  assert.equal(noteRes.status, 200);

  // Full /api/items (no bodies=0 header) still carries bodies for non-browser callers.
  const fullRes = await call(SERVER_API.items, { headers: { [SERVER_API.tokenHeader]: token } });
  const fullJson = await fullRes.json();
  const fullMail = fullJson.items.find((i) => i.kind === 'mail');
  const fullArticle = fullJson.items.find((i) => i.title === 'Long report');
  assert.equal(fullArticle.body, longArticleBody);

  // Slim /api/items omits bodies for mail and articles, keeps notes & social, and preserves reading length & mail importance.
  const bodyRequests = [];
  const adapter = createServerAdapter({
    token,
    fetchFn: async (pathname, options) => {
      if (pathname.startsWith(SERVER_API.itemBody)) bodyRequests.push(pathname);
      return call(pathname, options);
    },
  });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();

  const items = store.peek().items;
  const slimArticle = items.find((i) => i.title === 'Long report');
  const slimArticle2 = items.find((i) => i.title === 'Second report');
  const slimSocial = items.find((i) => i.title === 'Social note');
  const slimNote = items.find((i) => i.kind === 'note');
  const slimMail = items.find((i) => i.kind === 'mail');

  assert.equal(slimArticle.body, '');
  assert.equal(slimArticle.bodyOmitted, true);
  assert.equal(readingLength(slimArticle), readingLength(fullArticle), 'reading length preserved without body');
  assert.equal(slimSocial.body, 'Short social post stays inline.');
  assert.equal(slimNote.body, 'Note text stays in list.');
  assert.equal(slimMail.body, '');
  assert.equal(slimMail.bodyOmitted, true);
  assert.deepEqual(mailImportance(slimMail, AT), mailImportance(fullMail, AT), 'mail importance preserved without body');

  // Fetch both the selected article and its neighbour before opening the next row.
  store.setSection('reading');
  const follower = followItemBodies({ store, fetchBody: adapter.fetchItemBody });
  t.after(() => follower.stop());

  for (let i = 0; i < 40 && store.peek().items.some((x) => [slimArticle.id, slimArticle2.id].includes(x.id) && x.bodyOmitted); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(store.peek().items.find((x) => x.id === slimArticle.id).body, longArticleBody);
  assert.equal(store.peek().items.find((x) => x.id === slimArticle.id).bodyOmitted, false);
  assert.equal(store.peek().items.find((x) => x.id === slimArticle2.id).body, 'Second full article text.');
  assert.equal(bodyRequests.length, 2);
  store.selectItem(slimArticle2.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(bodyRequests.length, 2, 'opening a prefetched body makes no second request');

  // A subsequent delta updating the opened article does not wipe its hydrated body.
  await fixtureStore.upsertItems('saved:bodies-test', [
    { externalId: 'a1', kind: 'reading', title: 'Long report (updated)', excerpt: 'Short gist.', body: longArticleBody, url: 'https://example.test/a1', publishedAt: AT - 1000 },
    { externalId: 'a2', kind: 'reading', title: 'Second report', excerpt: 'Second gist.', body: 'Second full article text.', url: 'https://example.test/a2', publishedAt: AT - 2000 },
    { externalId: 's1', kind: 'social', title: 'Social note', excerpt: 'Post text.', body: 'Short social post stays inline.', url: 'https://example.test/s1', publishedAt: AT - 3000 },
  ], { complete: true });
  await store.syncServer();
  const afterDelta = store.peek().items.find((x) => x.id === slimArticle.id);
  assert.equal(afterDelta.title, 'Long report (updated)');
  assert.equal(afterDelta.body, longArticleBody);
  assert.equal(afterDelta.bodyOmitted, false);

  // Security & error handling on /api/item/body.
  assert.equal((await call(`${SERVER_API.itemBody}?id=${encodeURIComponent(slimArticle.id)}`)).status, 403, 'requires auth token');
  assert.equal((await call(`${SERVER_API.itemBody}?id=feed-000000000000000000000000`, { headers: { [SERVER_API.tokenHeader]: token } })).status, 404);
});

test('prefetch hydrates silently without re-rendering and skips mail when server Mail loads messages', async () => {
  const fetched = [];
  const calls = [];
  let listener;
  const current = {
    isServerMode: true,
    ready: true,
    isReadOnly: false,
    section: 'feed',
    mail: { isOn: true },
    selectedItem: { id: 'm1', kind: 'mail', bodyOmitted: true },
    visibleItems: [
      { id: 'r1', kind: 'reading', bodyOmitted: true },
      { id: 'r2', kind: 'reading', bodyOmitted: true },
      { id: 'r3', kind: 'reading', bodyOmitted: true },
      { id: 'r4', kind: 'reading', bodyOmitted: true },
    ],
  };
  const store = {
    getState: () => current,
    subscribe: (fn) => { listener = fn; return () => {}; },
    setItemBody: (id, body, options) => {
      calls.push({ id, body, options });
      for (const item of [current.selectedItem, ...current.visibleItems]) {
        if (item?.id === id) { item.body = body; item.bodyOmitted = false; }
      }
    },
  };
  const stop = followItemBodies({
    store,
    fetchBody: async (id) => {
      fetched.push(id);
      return { body: `body:${id}` };
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(fetched, ['r1', 'r2'], 'only two bodies prefetch and mailbox details use their own route');
  assert.ok(calls.every(({ options }) => options.silent), 'prefetch does not trigger a re-render');
  current.selectedItem = current.visibleItems[3];
  listener(current);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(fetched, ['r1', 'r2', 'r4', 'r3'], 'an explicit open takes precedence over its neighbour');
  assert.deepEqual(calls.at(-2), { id: 'r4', body: 'body:r4', options: { silent: false } });
  assert.deepEqual(calls.at(-1), { id: 'r3', body: 'body:r3', options: { silent: true } });
  stop.stop();
});

test('silent body hydration updates inputView without repaint, and immediate open, archive and Undo lose nothing', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-silent-hydrate-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }));

  const fullBody = 'Hydrated full story text that must survive inputView, open, archive and Undo.';
  let fixtureStore;
  const server = await startServer({
    dataDir,
    port: 0,
    now: () => AT,
    refreshInBackground: false,
    modules: [{
      id: 'silent-fixture',
      async start({ store }) {
        fixtureStore = store;
        return {
          // Verify extra fields on sorted mail (such as the design branch's optional `mail.kind`) survive trimming & deltas.
          decorate: (items) => items.map((item) => (item.kind === 'mail' ? { ...item, mail: { ...(item.mail || {}), kind: 'receipt', group: 'good' } } : item)),
        };
      },
    }],
    fetchFn: async (url) => ({ status: 404, url, body: Buffer.alloc(0), headers: {} }),
  });
  t.after(() => server.close());

  await fixtureStore.upsertItems('saved:silent-test', [
    { externalId: 'a1', kind: 'reading', title: 'First story', excerpt: 'First gist.', body: fullBody, url: 'https://example.test/a1', publishedAt: AT - 1000 },
    { externalId: 'a2', kind: 'reading', title: 'Second story', excerpt: 'Second gist.', body: 'Second story full text.', url: 'https://example.test/a2', publishedAt: AT - 2000 },
    { externalId: 'm1', kind: 'mail', title: 'Sorted mail with kind', excerpt: 'Mail gist.', body: 'Ordinary mail text.', url: 'https://example.test/m1', publishedAt: AT - 3000 },
  ], { complete: true });

  const { origin, hash } = new URL(server.url);
  const call = (pathname, options = {}) => fetch(`${origin}${pathname}`, {
    ...options,
    headers: { Origin: origin, ...options.headers },
  });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: call });
  const adapter = createServerAdapter({ token, fetchFn: call });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  store.setSection('feed');
  await new Promise((resolve) => setTimeout(resolve, 10));

  // Verify optional `mail.kind` survived slim trimming and client load.
  const mailItem = store.peek().items.find((item) => item.kind === 'mail');
  assert.equal(mailItem.mail.kind, 'receipt', 'extra field `mail.kind` survives list body trimming');
  assert.equal(mailItem.bodyOmitted, true);

  // Select the second item so the first item is hydrated silently (background prefetch).
  const first = store.peek().items.find((item) => item.title === 'First story');
  const second = store.peek().items.find((item) => item.title === 'Second story');
  store.selectItem(second.id);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(store.inputView().selectedId, second.id);
  assert.equal(store.inputView().items.find((item) => item.id === first.id).bodyOmitted, true);

  let repaints = 0;
  const unsub = store.subscribe(() => { repaints += 1; });
  t.after(unsub);

  // Silent background hydration must NOT trigger a repaint, yet inputView() and peek() must see the hydrated body immediately.
  store.setItemBody(first.id, fullBody, { silent: true });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(repaints, 0, 'silent body hydration must not schedule a repaint');
  assert.equal(store.peek().items.find((item) => item.id === first.id).body, fullBody);
  const fastView = store.inputView();
  assert.equal(fastView.items.find((item) => item.id === first.id).body, fullBody, 'inputView().items sees hydrated body');
  assert.equal(fastView.items.find((item) => item.id === first.id).bodyOmitted, false);
  assert.equal(fastView.visibleItems.find((item) => item.id === first.id).body, fullBody, 'inputView().visibleItems sees hydrated body');

  // Trusted action 1: open the silently hydrated item immediately.
  store.selectItem(first.id);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(store.inputView().selectedItem.id, first.id);
  assert.equal(store.inputView().selectedItem.body, fullBody);
  assert.equal(store.inputView().selectedItem.bodyOmitted, false);

  // Trusted action 2: archive (Done) the item immediately and sync.
  store.toggleDone(first.id);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(store.inputView().items.find((item) => item.id === first.id).status, 'done');
  assert.equal(store.inputView().items.find((item) => item.id === first.id).body, fullBody);
  await store.syncServer();
  assert.equal(store.peek().items.find((item) => item.id === first.id).status, 'done');
  assert.equal(store.peek().items.find((item) => item.id === first.id).body, fullBody);

  // Trusted action 3: Undo immediately and verify active status, hydrated body, and mail.kind all survive delta sync.
  store.undo();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(store.inputView().items.find((item) => item.id === first.id).status, 'active');
  assert.equal(store.inputView().items.find((item) => item.id === first.id).body, fullBody);
  await store.syncServer();
  assert.equal(store.peek().items.find((item) => item.id === first.id).status, 'active');
  assert.equal(store.peek().items.find((item) => item.id === first.id).body, fullBody);
  assert.equal(store.peek().items.find((item) => item.id === mailItem.id).mail.kind, 'receipt');
});

test('a phrase present only in an unopened row body is found in Feed, Saved and Mail', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const dataDir = await tempDir(t);
  const filler = 'Ordinary opening paragraph about coastal weather and ferry schedules. '.repeat(12);
  const imap = await startImap(t, {
    messages: [
      { uid: 2, at: '21-Dec-2026 11:59:00 +0000', raw: message({ From: 'Ada <ada@example.org>', Subject: 'Top mail decoy' }, 'Top mail ordinary text.') },
      { uid: 1, at: '21-Dec-2026 11:55:00 +0000', raw: message({ From: 'Bo <bo@example.org>', Subject: 'Harbour ledger' }, `${filler}\n\nHidden note: saffron astrolabe confirmed.`) },
    ],
  });

  let fixtureStore;
  const server = await startServer({
    dataDir,
    port: 0,
    now: () => AT,
    refreshInBackground: false,
    modules: [
      choices,
      createMailModule({ credentials: fakeCredentials(), tickMs: 5, imapOptions: { plainLoopback: true } }),
      {
        id: 'filter-fixture',
        async start({ store }) {
          fixtureStore = store;
          return {};
        },
      },
    ],
    fetchFn: async (url) => ({ status: 404, url, body: Buffer.alloc(0), headers: {} }),
  });
  t.after(() => server.close());

  const { origin, hash } = new URL(server.url);
  const call = (pathname, options = {}) => fetch(`${origin}${pathname}`, {
    ...options,
    headers: { Origin: origin, ...options.headers },
  });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: call });
  const auth = { [SERVER_API.tokenHeader]: token, 'Content-Type': 'application/json' };

  // Connect the synthetic IMAP mailbox so Mail has real unopened rows.
  const accRes = await call('/api/mail/accounts', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home' }),
  });
  assert.equal(accRes.status, 200);

  // Wait for the synthetic IMAP mailbox to finish its initial sync into the store.
  for (let i = 0; i < 100; i += 1) {
    const snap = await (await call(SERVER_API.items, { headers: { [SERVER_API.tokenHeader]: token, [SERVER_API.bodiesHeader]: 'omitted' } })).json();
    if (snap.items.some((item) => item.title === 'Harbour ledger')) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  // Insert Feed items (newest decoy so target rows are NOT top-prefetched), Saved item, and Private item.
  await fixtureStore.upsertItems('saved:filter-test', [
    { externalId: 'top', kind: 'reading', title: 'Top feed decoy', excerpt: 'Decoy gist.', body: 'Top decoy body.', url: 'https://example.test/top', publishedAt: AT - 1000 },
    { externalId: 'feed-target', kind: 'reading', title: 'Harbour Dispatch', excerpt: 'Brief coastal update.', body: `${filler}\n\nInstrument check: celadon barometer calibrated.`, url: 'https://example.test/feed-target', publishedAt: AT - 2000 },
    { externalId: 'saved-target', kind: 'reading', title: 'Kept Almanac', excerpt: 'Saved entry summary.', body: `${filler}\n\nArchive note: verdigris compass logged.`, url: 'https://example.test/saved-target', publishedAt: AT - 3000 },
    { externalId: 'private-target', kind: 'reading', title: 'Personal Memo', excerpt: 'Private summary.', body: `${filler}\n\nPrivate token: obsidian sundial.`, url: 'https://example.test/private-target', publishedAt: AT - 4000 },
  ], { complete: true });

  const slimSnap = await (await call(SERVER_API.items, { headers: { [SERVER_API.tokenHeader]: token, [SERVER_API.bodiesHeader]: 'omitted' } })).json();
  const savedItem = slimSnap.items.find((i) => i.title === 'Kept Almanac');
  const privateItem = slimSnap.items.find((i) => i.title === 'Personal Memo');
  const feedTarget = slimSnap.items.find((i) => i.title === 'Harbour Dispatch');
  assert.equal(feedTarget.body, '', 'Feed target body is omitted from list payload');
  assert.equal(savedItem.body, '', 'Saved target body is omitted from list payload');

  // Mark Kept Almanac saved, and Personal Memo private (private stays local and searchable by person only).
  await call(SERVER_API.state, { method: 'POST', headers: auth, body: JSON.stringify({ changes: [{ id: savedItem.id, saved: true }] }) });
  await call('/api/choices/item', { method: 'POST', headers: auth, body: JSON.stringify({ id: privateItem.id, private: true }) });

  // Person door finds private body locally; unauthenticated call is rejected.
  const privMatch = await (await call(`${SERVER_API.bodyMatches}?q=${encodeURIComponent('obsidian sundial')}`, { headers: { [SERVER_API.tokenHeader]: token } })).json();
  assert.deepEqual(privMatch.ids, [privateItem.id]);
  assert.equal((await call(`${SERVER_API.bodyMatches}?q=obsidian`)).status, 403);

  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(null, {
    width: 1280,
    height: 800,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)});`,
  });

  const setFilter = async (phrase) => {
    await page.until(() => document.getElementById('search-input'));
    await page.run((text) => {
      const input = document.getElementById('search-input');
      input.focus();
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, phrase);
  };

  // 1. Feed: phrase only in unopened body finds "Harbour Dispatch".
  await page.goTo(`${origin}/feed`);
  await page.until(() => document.querySelector('[data-part="list"] [data-action="select-item"]'));
  await setFilter('celadon barometer');
  await page.until(() => document.querySelector('[data-part="list"]')?.textContent.includes('Harbour Dispatch'));
  assert.equal(await page.run(() => document.querySelector('[data-part="list"]')?.textContent.includes('Top feed decoy')), false);

  // 2. Saved: phrase only in unopened body finds "Kept Almanac".
  await page.goTo(`${origin}/saved`);
  await page.until(() => document.querySelector('[data-part="list"]')?.textContent.includes('Kept Almanac'));
  await setFilter('verdigris compass');
  await page.until(() => document.querySelector('[data-part="list"]')?.textContent.includes('Kept Almanac'));

  // 3. Mail: phrase only in unopened body finds "Harbour ledger".
  await page.goTo(`${origin}/mail`);
  await page.until(() => document.querySelector('[data-part="list"]')?.textContent.includes('Top mail decoy'));
  await setFilter('saffron astrolabe');
  await page.until(() => document.querySelector('[data-part="list"]')?.textContent.includes('Harbour ledger'));
  await page.until(() => !document.querySelector('[data-part="list"]')?.textContent.includes('Top mail decoy'));
  assert.equal(await page.run(() => document.querySelector('[data-part="list"]')?.textContent.includes('Top mail decoy')), false);
});

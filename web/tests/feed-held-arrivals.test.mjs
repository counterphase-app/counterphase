/**
 * Held arrivals must never leave a Feed tab, filtered view or Mail inbox empty or nearly empty,
 * and switching tab/place or finishing the first sort while away must release the hold.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { createStore } from '../src/state/store.js';
import { renderEmptyState } from '../src/shared/emptyState.js';
import { memoryStorage } from './server-tell-agent-helpers.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { FEED_URLS } from './fixtures/feed-held-arrivals-standins.mjs';

const STANDINS = fileURLToPath(new URL('./fixtures/feed-held-arrivals-standins.mjs', import.meta.url));
const CLI = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));
const SESSION_KEY = 'counterphase.web.server.token.v1';
const NOW = Date.parse('2026-12-22T10:00:00Z');

const feedItem = (id, kind, sourceLabel, extra = {}) => ({
  id,
  kind,
  module: kind === 'reading' ? 'feeds' : kind === 'podcast' ? 'podcasts' : kind === 'video' ? 'youtube' : 'social',
  status: 'active',
  pinned: false,
  read: false,
  saved: false,
  title: `Title ${id}`,
  gist: `Gist ${id}`,
  body: `Body text for ${id}.`,
  sourceLabel,
  author: sourceLabel,
  avatarInitials: sourceLabel.slice(0, 2).toUpperCase(),
  avatarTone: 'world',
  timestampLabel: '10:00',
  publishedAt: NOW - 60_000,
  sortOrder: 0,
  priority: 'normal',
  // Listen & watch lists only what can be played.
  ...(kind === 'podcast' ? { media: { url: `https://example.com/audio/${id}.mp3` } } : {}),
  ...extra,
});

const mailItem = (id, extra = {}) => ({
  id,
  kind: 'mail',
  module: 'mail',
  status: 'active',
  pinned: false,
  read: false,
  saved: false,
  title: `Subject ${id}`,
  gist: `Preview ${id}`,
  body: `Body ${id}`,
  sourceLabel: `Sender ${id}`,
  author: `Sender ${id}`,
  avatarInitials: 'SM',
  avatarTone: 'mail',
  timestampLabel: '10:00',
  publishedAt: NOW - 60_000,
  sortOrder: 0,
  priority: 'normal',
  mail: { account: 'mail:home', box: 'inbox', conversation: `conv-${id}`, group: 'good', lane: 'recent', sortState: 'model', line: `Line ${id}` },
  ...extra,
});

function makeAdapter(getSnapshot) {
  let rev = 0;
  return {
    getInfo: () => ({ mode: 'server', readOnly: false }),
    load: async () => getSnapshot(++rev),
    sync: async () => getSnapshot(++rev),
    saveItems: async () => {},
    reset: async () => ({ items: [] }),
    callFeature: async () => ({ ok: true }),
  };
}

test('held arrivals are counted per view, auto-release empty/sparse views, and release on tab/place/sort-done', async () => {
  const items = [
    ...Array.from({ length: 8 }, (_, i) => feedItem(`r${i}`, 'reading', 'Alder Press')),
  ];
  let feedJob = { state: 'working', done: 4, total: 20 };
  let refreshing = true;
  const snapshot = (rev) => ({
    format: 'counterphase-server-snapshot-1',
    door: 'person',
    revision: `rev-${rev}`,
    greeting: 'Good morning',
    briefDateLabel: 'Tuesday 22 December',
    atAGlance: '',
    refreshing,
    checks: [],
    chosen: {
      modules: [
        { id: 'feeds', on: true },
        { id: 'podcasts', on: true },
        { id: 'youtube', on: true },
        { id: 'social', on: true },
      ],
      sources: { feeds: 1, podcasts: 1, social: 1 },
    },
    ai: { state: 'ready', mode: 'background', sortingJobs: { feed: feedJob } },
    sources: { favourites: [], networks: ['mastodon'] },
    items: [...items],
  });

  const storage = memoryStorage();
  const store = createStore(makeAdapter(snapshot), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  // Enter Feed All while sorting is still running (8 articles, 0 podcasts).
  store.setSection('feed');
  assert.equal(store.getState().visibleItems.length, 8);
  assert.equal(store.getState().feed.newCount, 0);

  // Wave 2 arrives while the person is reading Feed All: 4 new articles, 6 podcasts, 5 social posts.
  refreshing = false;
  items.push(
    ...Array.from({ length: 4 }, (_, i) => feedItem(`r-new-${i}`, 'reading', 'Birch Weekly')),
    ...Array.from({ length: 6 }, (_, i) => feedItem(`p-new-${i}`, 'podcast', 'Harbour Audio')),
    ...Array.from({ length: 5 }, (_, i) => feedItem(`s-new-${i}`, 'social', '@nora@mastodon.example', { extra: { network: 'mastodon' } })),
  );
  await store.syncServer();
  // On All, rows stay held while the person is reading All (15 arrivals held).
  assert.equal(store.getState().visibleItems.length, 8);
  assert.equal(store.getState().feed.newCount, 15);

  // Switch to Listen & watch: hold releases immediately so all 6 podcasts show (never empty + "Show 15 new").
  store.setSection('podcast');
  assert.equal(store.getState().visibleItems.length, 6);
  assert.equal(store.getState().feed.newCount, 0);

  // While staying on Listen & watch (6 podcasts), 3 new articles arrive: Listen & watch count must stay 0!
  items.push(...Array.from({ length: 3 }, (_, i) => feedItem(`r-more-${i}`, 'reading', 'Cedar Press')));
  await store.syncServer();
  assert.equal(store.getState().visibleItems.length, 6);
  assert.equal(store.getState().feed.newCount, 0, 'arrivals for Read must not show as new items on Listen & watch');

  // Switch to Read: releases hold so all 15 articles appear.
  store.setSection('reading');
  assert.equal(store.getState().visibleItems.length, 15);
  assert.equal(store.getState().feed.newCount, 0);

  // First sort completes while the person is on Brief: new arrivals while away are released immediately.
  store.setSection('today');
  items.push(feedItem('r-after-sort', 'reading', 'Birch Weekly'));
  feedJob = { state: 'done', done: 27, total: 27 };
  await store.syncServer();
  assert.equal(store.getState().feed.newCount, 0, 'first sort finishing while away releases the edition hold');

  // Source filter releases held items matching that source so choosing a source is never empty behind a hold.
  store.setSection('feed');
  items.push(feedItem('birch-fresh-1', 'reading', 'Birch Weekly'), feedItem('birch-fresh-2', 'reading', 'Birch Weekly'));
  await store.syncServer();
  assert.equal(store.getState().feed.newCount, 2);
  store.setFeedSource({ kind: 'source', key: 'birch weekly', name: 'Birch Weekly' });
  assert.equal(store.getState().feed.newCount, 0);
  assert.ok(store.getState().visibleItems.some(({ id }) => id === 'birch-fresh-1'));

  // Saved never holds arrivals behind the Feed edition.
  store.clearFeedSource();
  const savedItem = feedItem('saved-fresh', 'reading', 'Alder Press', { saved: true });
  items.push(savedItem);
  store.setStatusFilter('saved');
  await store.syncServer();
  assert.ok(store.getState().visibleItems.some(({ id }) => id === 'saved-fresh'));

  // Sparse / empty view auto-releases when items for that view arrive while sitting on the tab.
  store.setSection('social');
  assert.equal(store.getState().visibleItems.length, 5);
  // Mark 4 social items done so only 1 remains (< 3), then 2 new social items arrive -> auto-releases at once!
  for (const one of items) {
    if (['s-new-0', 's-new-1', 's-new-2', 's-new-3'].includes(one.id)) one.status = 'done';
  }
  items.push(
    feedItem('s-late-1', 'social', '@nora@mastodon.example', { extra: { network: 'mastodon' } }),
    feedItem('s-late-2', 'social', '@nora@mastodon.example', { extra: { network: 'mastodon' } }),
  );
  await store.syncServer();
  assert.equal(store.getState().feed.newCount, 0, 'nearly empty Social view admits held social arrivals immediately');
  assert.equal(store.getState().visibleItems.length, 3);
});

test('Feed Social > X never holds arrivals behind "Nothing new from these accounts in the last 2 days." + "Show 3 new items"', async () => {
  const xPost = (id, text) => feedItem(id, 'social', '@ada_harbour', {
    module: 'x',
    source: 'x:people',
    title: text,
    extra: { network: 'x', sourceUrl: `https://x.com/ada_harbour/status/${id}` },
  });
  const items = [
    ...Array.from({ length: 6 }, (_, i) => feedItem(`r${i}`, 'reading', 'Alder Press')),
    ...Array.from({ length: 4 }, (_, i) => feedItem(`m${i}`, 'social', '@nora@mastodon.example', { extra: { network: 'mastodon' } })),
  ];
  const xState = { enabled: true, hasKey: true, running: false, hasCompletedRun: true, lastPeopleRunAt: NOW - 10_000, people: ['ada_harbour'], topics: [] };
  const snapshot = (rev) => ({
    format: 'counterphase-server-snapshot-1',
    door: 'person',
    revision: `rev-${rev}`,
    greeting: 'Good morning',
    briefDateLabel: 'Tuesday 22 December',
    atAGlance: '',
    refreshing: false,
    checks: [],
    chosen: { modules: [{ id: 'feeds', on: true }, { id: 'social', on: true }], sources: { feeds: 1, social: 1 } },
    sources: { favourites: [], networks: ['mastodon', 'x'] },
    x: { ...xState },
    items: [...items],
  });

  const storage = memoryStorage();
  const store = createStore(makeAdapter(snapshot), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('social');
  store.setSocialNetwork('x');

  // Truly empty X view shows the honest 2-day empty state and 0 held items.
  assert.equal(store.getState().visibleItems.length, 0);
  assert.equal(store.getState().feed.newCount, 0);
  assert.match(renderEmptyState(store.getState()), /Nothing new from these accounts in the last 2 days\./);

  // Case 1: 3 X posts arrive while the person is sitting on the empty Social > X view -> auto-releases at once!
  items.push(xPost('x1', 'Morning harbour update'), xPost('x2', 'New jetty opens'), xPost('x3', 'Tide chart posted'));
  await store.syncServer();
  assert.equal(store.getState().visibleItems.length, 3, 'all 3 X posts appear immediately without clicking Show 3 new items');
  assert.equal(store.getState().feed.newCount, 0);

  // Case 2: User is on Feed > All while 3 more X posts arrive (held behind All), then switches to Social > X -> releases at once!
  store.setSection('feed');
  items.push(xPost('x4', 'Afternoon ferry'), xPost('x5', 'Wind easing'), xPost('x6', 'Evening light'));
  await store.syncServer();
  assert.equal(store.getState().feed.newCount, 3, 'held while reading Feed All');
  store.setSection('social');
  assert.equal(store.getState().visibleItems.length, 6, 'all 6 X posts visible immediately on Social > X');
  assert.equal(store.getState().feed.newCount, 0);

  // Case 3: Sitting on Social > Mastodon (4 visible) while 3 more X posts arrive, then clicking the X chip -> releases at once!
  store.setSocialNetwork('mastodon');
  assert.equal(store.getState().visibleItems.length, 4);
  items.push(xPost('x7', 'Harbour bell'), xPost('x8', 'Dock lantern'), xPost('x9', 'Night watch'));
  await store.syncServer();
  assert.equal(store.getState().feed.newCount, 0, 'X arrivals do not count as new while viewing Mastodon');
  store.setSocialNetwork('x');
  assert.equal(store.getState().visibleItems.length, 9, 'switching to X chip releases held X posts immediately');
  assert.equal(store.getState().feed.newCount, 0);
});

test('Mail never stays empty behind Show N new and releases held arrivals when returning from Brief', async () => {
  const items = [mailItem('m1', { publishedAt: NOW - 120_000 })];
  const snapshot = (rev) => ({
    format: 'counterphase-server-snapshot-1',
    door: 'person',
    revision: `rev-${rev}`,
    greeting: 'Good morning',
    briefDateLabel: 'Tuesday 22 December',
    atAGlance: '',
    refreshing: false,
    checks: [],
    chosen: { modules: [{ id: 'mail', on: true }], sources: { mail: 1 } },
    mail: { accounts: 1, list: [{ source: 'mail:home', label: 'Home', ai: 'agent', state: 'ok' }] },
    items: [...items],
  });
  const storage = memoryStorage();
  const store = createStore(makeAdapter(snapshot), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('mail');
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['m1']);

  // m1 leaves inbox (archived) while m2 arrives: Mail must NOT show an empty inbox with pendingArrivals=1.
  items.splice(0, 1, mailItem('m2', { publishedAt: NOW }));
  await store.syncServer();
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), ['m2']);
  assert.equal(store.getState().mail.inboxReview.pendingArrivals, 0);

  // Returning from Brief to Mail releases held arrivals too.
  items.push(mailItem('m3', { publishedAt: NOW + 10_000 }));
  await store.syncServer();
  assert.equal(store.getState().mail.inboxReview.pendingArrivals, 1);
  store.setSection('today');
  store.setSection('mail');
  assert.equal(store.getState().visibleItems.length, 2);
  assert.equal(store.getState().mail.inboxReview.pendingArrivals, 0);
});

async function launchShipped(cleanup, root, waveFile) {
  const child = spawn(process.execPath, ['--import', STANDINS, CLI, 'serve', '--no-open', '--port=0'], {
    env: {
      PATH: path.dirname(process.execPath),
      HOME: root,
      TMPDIR: root,
      COUNTERPHASE_DATA_DIR: path.join(root, 'data'),
      COUNTERPHASE_HELD_ARRIVALS_STANDINS: '1',
      COUNTERPHASE_WAVE_FILE: waveFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.resume();
  const closed = once(child, 'close');
  cleanup.defer(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.kill('SIGTERM');
    try { await closed; } finally { clearTimeout(timeout); }
  });
  let output = '';
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    output += chunk;
    const found = /It works once: (https?:\/\/[^\s]+)\r?\n/.exec(output);
    if (found) return { url: found[1] };
    if (output.length > 32_768) break;
  }
  throw new Error('Shipped CLI did not print its launch URL.');
}

test('shipped server: returning from Brief to Feed Listen & watch shows arriving podcasts instead of No items to show', { skip: NO_BROWSER, timeout: 90_000 }, async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-held-arrivals-'));
  cleanup.defer(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const waveFile = path.join(root, 'wave.txt');
  await fs.writeFile(waveFile, '1', 'utf8');

  const { url } = await launchShipped(cleanup, root, waveFile);
  const { origin, hash } = new URL(url);
  const session = await fetch(`${origin}/api/session`, {
    method: 'POST',
    headers: { Origin: origin, 'X-Counterphase-Launch': hash.slice('#cap='.length) },
  });
  assert.equal(session.status, 200);
  const { token } = await session.json();
  const call = async (route, body) => {
    const res = await fetch(`${origin}/api/${route}`, {
      method: 'POST',
      headers: { Origin: origin, 'X-Counterphase-Token': token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert.ok(res.ok, `${route} -> ${res.status}`);
    return res.json();
  };

  // Finish setup with the first 3 feeds immediately (Wave 1: 9 articles); then open Feed and read a card.
  await call('start/import', {
    text: `<opml version="2.0"><body>${FEED_URLS.slice(0, 3).map((feedUrl, idx) => `<outline text="Feed ${idx}" xmlUrl="${feedUrl}"/>`).join('')}</body></opml>`,
  });
  await call('start/save', { added: FEED_URLS.slice(0, 3) });
  await call('start/begin', {
    feeds: FEED_URLS.slice(0, 3),
    ai: { type: 'local', server: 'ollama', model: 'fixture-model' },
  });
  await call('refresh');

  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  cleanup.defer(() => browser.close());
  const page = await browser.page(origin, {
    width: 1440,
    height: 900,
    before: `if (location.origin === ${JSON.stringify(origin)}) sessionStorage.setItem(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(token)});`,
  });

  // Finish Setup and open Feed at once while wave 1 is present, then open one card to read.
  await page.until(() => {
    const btn = document.querySelector('.start [data-action="start-open-feed"]');
    return Boolean(btn && !btn.disabled);
  });
  await page.click('[data-action="start-open-feed"]');
  await page.until(() => document.querySelectorAll('.priority-list [data-action="select-item"]').length >= 6);
  await page.run(() => document.querySelector('.priority-list [data-action="select-item"]').click());
  await page.until(() => document.querySelector('.detail-col')?.textContent.includes('report'));

  // Wave 2 feeds finish arriving (4 more articles + 6 podcasts + 5 social posts) while the person reads Feed All.
  await fs.writeFile(waveFile, '2', 'utf8');
  for (const feedUrl of FEED_URLS.slice(3)) {
    await call('sources/add', { address: feedUrl });
  }
  await call('refresh');
  await page.run(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.until(() => document.querySelector('[data-action="show-new-in-feed"]')?.textContent.includes('new item'));

  // Go to the Brief, then return to Feed and choose the Listen & watch tab.
  await page.click('[data-action="nav"][data-section="today"]');
  await page.until(() => document.querySelector('[data-action="nav"][data-section="today"][aria-current="page"]'));
  await page.click('[data-action="nav"][data-section="feed"]');
  await page.until(() => document.querySelector('[data-action="nav"][data-section="feed"][aria-current="page"]'));
  await page.click('[data-action="nav"][data-section="podcast"]');
  await page.until(() => document.querySelectorAll('.priority-list [data-action="select-item"]').length >= 6);

  const listen = await page.run(() => ({
    count: document.querySelectorAll('.priority-list [data-action="select-item"]').length,
    empty: Boolean(document.querySelector('.empty-state')),
    showNew: document.querySelector('[data-action="show-new-in-feed"]')?.textContent.trim() || '',
    hasEpisode: document.querySelector('.priority-list')?.textContent.includes('Dockyard audio episode'),
    listActive: document.querySelector('[data-action="feed-presentation"][data-view="list"]')?.getAttribute('aria-pressed'),
  }));
  assert.equal(listen.empty, false, 'Listen & watch must not show No items to show');
  assert.equal(listen.showNew, '', 'Listen & watch must not hold its episodes behind Show N new items');
  assert.equal(listen.hasEpisode, true, 'arrived podcasts must be visible immediately');
  assert.equal(listen.listActive, 'true', 'Listen & watch defaults to List by design per tab');

  // Check Read and Social tabs too: neither may be empty or stuck behind Show N new items.
  await page.click('[data-action="nav"][data-section="reading"]');
  await page.until(() => document.querySelector('.priority-list')?.textContent.includes('Late harbour report'));
  assert.equal(await page.run(() => document.querySelector('[data-action="show-new-in-feed"]')), null);

  await page.click('[data-action="nav"][data-section="social"]');
  await page.until(() => document.querySelector('.priority-list')?.textContent.includes('Mastodon note'));
  assert.equal(await page.run(() => document.querySelector('[data-action="show-new-in-feed"]')), null);

  // Source filter on All shows its items immediately; a text query matching nothing still shows empty state cleanly.
  await page.click('[data-action="nav"][data-section="feed"]');
  await page.until(() => document.querySelector('[data-menu="feedSources"]'));
  await page.click('[data-menu="feedSources"]');
  await page.until(() => [...document.querySelectorAll('.sf-options button')].some((el) => el.textContent.includes('Dockyard Radio')));
  await page.run(() => [...document.querySelectorAll('.sf-options button')].find((el) => el.textContent.includes('Dockyard Radio')).click());
  await page.until(() => document.querySelector('.priority-list')?.textContent.includes('Dockyard audio episode'));
  assert.equal(await page.run(() => Boolean(document.querySelector('.empty-state'))), false);

  await page.run(() => {
    const input = document.getElementById('search-input');
    input.value = 'zzznomatch999';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.until(() => document.querySelector('.sf-empty')?.textContent.includes('Nothing from Dockyard Radio'));
  await wait(50);
});

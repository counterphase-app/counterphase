import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import test from 'node:test';

import { EVENTS } from '../server/contract.mjs';
import { openArticles } from '../server/modules/reading/articles.mjs';
import { MIN_WORDS, readArticle } from '../server/modules/reading/article.mjs';
import { createFetchAhead, fetchAheadCandidates, FETCH_INTERVAL_MS } from '../server/modules/reading/prefetch.mjs';
import { connectionOf } from '../src/reader/fetchAhead.js';
import { readerAddress } from '../src/reader/linkReader.js';
import { renderLinkedText } from '../src/player/views.js';
import { feedRowContent } from '../src/places/feed/design-row.js';
import { linkedAddress } from '../src/shared/itemType.js';
import { feedTitle } from '../src/shared/importance.js';
import { tempDir } from './server-sources-helpers.mjs';

const SITE = 'https://quay.example/';
const html = (name) => fs.readFile(new URL(`fixtures/article-reader/${name}.html`, import.meta.url), 'utf8');
const response = (body, headers = {}) => ({ status: 200, headers: { 'content-type': 'text/html', ...headers }, body: Buffer.from(body) });
const item = (n, more = {}) => ({ id: `src-${String(n).padStart(24, '0')}`, kind: 'reading', status: 'active', sortState: 'model',
  url: SITE + n, sourceUrl: SITE + n, title: 'Harbour footbridge reopens', body: 'A short account.', publishedAt: n, ...more });

for (const [name, types] of [
  ['news', ['picture', 'h2', 'quote']], ['blog', ['h2', 'list', 'code']], ['newsletter', ['h2', 'picture', 'list']],
  ['paid', []], ['video', []], ['links', []],
]) {
  test(`extracts the saved ${name} fixture`, async () => {
    const article = readArticle(await html(name), SITE);
    const blocks = JSON.stringify(article.blocks);
    for (const type of types) assert.ok(article.blocks.some((block) => block.type === type), type);
    for (const noise of ['Accept tracking cookies', 'Other stories we recommend', 'Section index', 'Publication index',
      'Subscribe to the mailing list', 'Previous post', 'ByRosa', 'continue reading this article']) assert.ok(!blocks.includes(noise), noise);
    assert.equal(article.isPaid, name === 'paid');
    assert.equal(article.words >= MIN_WORDS, Boolean(types.length));
    if (name === 'news') {
      assert.equal(blocks.match(/six weeks of repairs/g)?.length, 1);
      assert.equal(article.blocks.find(({ type }) => type === 'picture').caption, 'The new deck at high tide.');
      assert.equal(article.site, 'Quay Gazette');
    }
    if (name === 'blog') assert.equal(article.blocks.find(({ type }) => type === 'code').text, 'sample = 12\n  print(sample)');
    if (name === 'links') assert.equal(article.words, 0);
  });
}

test('plain external links open in Reader and deliberate browser actions remain available', () => {
  function click(flags = {}, attrs = [], href = SITE) {
    return readerAddress({ button: 0, target: { closest: () => ({ href, hasAttribute: (name) => attrs.includes(name) }) }, ...flags },
      { origin: 'http://localhost:5050' });
  }
  assert.equal(click(), SITE);
  for (const flags of [{ metaKey: true }, { ctrlKey: true }, { button: 1 }, { defaultPrevented: true }]) assert.equal(click(flags), '');
  for (const attr of ['download', 'data-open-browser']) assert.equal(click({}, [attr]), '');
  assert.equal(click({}, [], 'http://localhost:5050/mail'), '');
  assert.equal(click({}, [], 'javascript:void(0)'), '');
  assert.match(renderLinkedText('Details at https://www.quay.example/path.'), />quay\.example<\/a>\.<\/p>/);
  const post = item(1, { title: SITE, url: 'https://posts.example/@rosa/413', body: SITE, extra: { link: { title: SITE, url: SITE } } });
  assert.equal(feedTitle(post), 'quay.example');
  assert.equal(feedRowContent(post).title, 'quay.example');
  assert.equal(linkedAddress({ ...post, extra: { link: { url: 'https://posts.example/blog' } } }), 'https://posts.example/blog');
});

test('fetch-ahead selects the highest visible tiers, newest within each, and excludes private, low and unsorted items', () => {
  const older = item(1);
  const newest = item(7);
  const top = item(2, { priority: 'lifted' });
  const oldTop = item(0, { priority: 'lifted' });
  const others = [item(9, { lowPriority: true }), item(10, { private: true }), item(11, { localLabel: { localOnly: true } }),
    item(12, { status: 'done' }), item(13, { sortState: 'pending' }), item(14, { hiddenBy: ['rule'] }),
    item(15, { sortState: 'outside' }), item(16, { groupLead: top.id })];
  assert.deepEqual(fetchAheadCandidates([older, newest, oldTop, top, ...others], [], false), [top, oldTop, newest, older]);
});

test('fetch-ahead requires Whole articles and a usable connection and shares one timed slot across tabs', async () => {
  let now = 10000;
  let wholeArticles = false;
  let listed = 0;
  const high = item(2, { priority: 'lifted' });
  const normal = item(1);
  const selected = [];
  const door = { getItem: (id) => [normal, high].find((one) => one.id === id) };
  const ctx = { now: () => now, moduleStatus: () => ({ layout: { wholeArticles } }),
    listView: () => { listed += 1; return [normal, high]; }, store: { getRevision: () => `settings-${wholeArticles}` } };
  const job = createFetchAhead(ctx, {
    canPrefetch: (item) => !selected.includes(item.id),
    get: async (item) => selected.push(item.id),
  });
  const tick = (online, metered, ids = [high.id, normal.id]) => job.tick({ door, body: { online, metered, ids } });
  assert.deepEqual(connectionOf({ onLine: false, connection: { saveData: true } }), { online: false, metered: true });
  assert.equal(connectionOf({ connection: { type: 'cellular' } }).metered, true);
  await tick(true, false);
  wholeArticles = true;
  now += FETCH_INTERVAL_MS;
  await tick(false, false);
  await tick(true, true);
  await tick(true, false, ['not-in-the-top-selection']);
  assert.deepEqual(selected, []);
  now += FETCH_INTERVAL_MS;
  await Promise.all([tick(true, false), tick(true, false)]);
  await tick(true, false);
  assert.deepEqual(selected, [high.id]);
  now += FETCH_INTERVAL_MS;
  await tick(true, false);
  assert.deepEqual(selected, [high.id, normal.id]);
  assert.equal(listed, 1, 'the list is made once for as long as nothing changes');
  job.stop();
});

test('article writes emit one event, honour cache validators and no-store, and pause a refusing site', async (t) => {
  let now = 10000;
  const canonical = SITE + 'footbridge';
  const page = (await html('news')).replace('</head>', `<link rel="canonical" href="${canonical}"></head>`);
  const remembered = new Map();
  const entries = [item(1), item(2), item(3), item(4), item(5)];
  const [one, noStore, refused, other, hidden] = entries;
  const events = new EventEmitter();
  const stored = [];
  const calls = [];
  events.on(EVENTS.articleStored, ({ id }) => stored.push(id));
  const context = {
    dataDir: await tempDir(t), now: () => now, doors: { person: { getItem: (id) => entries.find((item) => item.id === id) } },
    store: { events, hasItem: (id) => entries.some((item) => item.id === id),
      privacy: { isPrivate: (id) => id === hidden.id }, touch() {},
      rememberStoryArticle(id, value) { if (value) remembered.set(id, value); else remembered.delete(id); } },
    async fetchFn(url, options) {
      calls.push(url);
      if (options.headers['If-None-Match']) return { status: 304, url, headers: { 'cache-control': 'max-age=10' }, body: Buffer.alloc(0) };
      if (url === refused.url) return { status: 429, url, headers: { 'retry-after': '30' }, body: Buffer.alloc(0) };
      return { ...response(page, url === noStore.url ? { 'cache-control': 'no-store' } : { 'cache-control': 'max-age=10', etag: '"edition"' }), url };
    },
  };
  const articles = await openArticles(context);
  assert.equal((await articles.get(one, { background: true })).state, 'ready');
  assert.deepEqual(stored, [one.id]);
  assert.match(articles.evidenceOf(one).text, /new deck at high tide/);
  assert.equal(remembered.get(one.id).canonical, canonical);
  assert.equal(remembered.get(one.id).finalUrl, one.url);
  assert.match(remembered.get(one.id).text, /six weeks of repairs/);
  remembered.clear();
  await openArticles(context);
  assert.equal(remembered.get(one.id).canonical, canonical);
  assert.equal(articles.canPrefetch(one), false);
  now += 11000;
  assert.equal(articles.canPrefetch(one), false, 'background does not revalidate the same article');
  assert.equal((await articles.get(one)).state, 'ready');
  assert.deepEqual(stored, [one.id]);
  assert.equal((await articles.get(noStore, { background: true })).state, 'ready');
  assert.equal(articles.has(noStore.id), false);
  assert.equal(articles.canPrefetch(noStore), false, 'a no-store publisher is checked once in the background');
  assert.equal(articles.canPrefetch({ ...noStore, url: 'https://thequay.example/new-edition' }), true);
  assert.equal((await articles.get(refused, { background: true })).state, 'refused');
  assert.equal(articles.canPrefetch(other), false);
  assert.equal((await articles.get(other)).state, 'refused');
  assert.equal(articles.canPrefetch(hidden), false);
  assert.equal((await articles.get(hidden)).state, 'short');
  now += 31000;
  assert.equal(articles.canPrefetch(other), true);
  assert.deepEqual(calls, [one.url, one.url, noStore.url, refused.url]);
  assert.equal(remembered.has(noStore.id), false);
  await articles.forget([one.id]);
  assert.equal(remembered.has(one.id), false);
});

test('one page request runs per host and the byte cap removes the oldest unread entry first', async (t) => {
  const page = await html('news');
  let now = 10000;
  const oldest = item(1, { state: { read: true } });
  const unread = item(2);
  const latest = item(3);
  const entries = [oldest, unread, latest];
  let active = 0;
  const context = {
    dataDir: await tempDir(t), now: () => ++now, doors: { person: { getItem: (id) => entries.find((item) => item.id === id) } },
    store: { events: new EventEmitter(), hasItem: () => true, privacy: { isPrivate: () => false }, touch() {} },
    async fetchFn(url) {
      assert.equal(++active, 1);
      await new Promise((resolve) => setImmediate(resolve));
      --active;
      return { ...response(page), url };
    },
  };
  const initial = await openArticles(context);
  await initial.get(oldest);
  const file = await fs.stat(`${context.dataDir}/articles/${oldest.id}.json`);
  const articles = await openArticles(context, { maxFolderBytes: file.size * 2 + 10 });
  const requests = [articles.get(unread), articles.openPage(SITE + 'link'), articles.get(latest)];
  assert.deepEqual((await Promise.all(requests)).map(({ state }) => state), ['ready', 'ready', 'ready']);
  assert.equal(articles.has(oldest.id), true);
  assert.equal(articles.has(unread.id), false);
  assert.equal(articles.has(latest.id), true);
});

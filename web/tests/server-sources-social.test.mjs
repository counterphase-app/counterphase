import test from 'node:test';
import assert from 'node:assert/strict';
import keep from '../server/modules/keep/index.mjs';
import sourcesModule from '../server/modules/sources/index.mjs';

import { createPoller } from '../server/modules/sources/poller.mjs';
import { fetchPosts, parseAccount } from '../server/modules/sources/social.mjs';
import { renderAppHtml } from '../src/ui/render.js';
import { daysAgo, launch, pretendInternet, rss } from './server-sources-helpers.mjs';

const NOW = Date.now();
const DID = 'did:plc:abcdef';
const API = 'https://public.api.bsky.app/xrpc';
const POSTS = 'https://example.social/api/v1/accounts/7/statuses';
const FEED = `${API}/app.bsky.feed.getAuthorFeed`;
const PROFILE = { did: DID, handle: 'bee.example', displayName: 'Bee' };
const status = (id, extra = {}) => ({
  id: String(id), created_at: daysAgo(1), url: `https://example.social/@ada/${id}`, content: `<p>Post ${id}</p>`,
  account: { username: 'ada', acct: 'ada', display_name: 'Ada :verified:' }, spoiler_text: '', sensitive: false, reblog: null, media_attachments: [], ...extra,
});
const skeet = (id, record = {}, extra = {}) => ({
  post: { uri: `at://${DID}/app.bsky.feed.post/${id}`, author: PROFILE, record: { text: `Post ${id}`, createdAt: daysAgo(1.1), ...record }, indexedAt: daysAgo(1.1), ...extra },
});
const PAGES = {
  'https://example.social/api/v1/accounts/lookup': (url) => (url.endsWith('acct=ada') || url.endsWith('acct=Ada') ? { id: '7', username: 'ada', display_name: 'Ada' } : { status: 404 }),
  [POSTS]: [status(1)],
  [`${API}/app.bsky.actor.getProfile`]: (url) => (/bee\.example|did%3Aplc/.test(url) ? PROFILE : { status: 400 }),
  [FEED]: { feed: [skeet('a')] },
};
const mastodon = { id: 'social:mastodon:example.social:ada', type: 'mastodon', host: 'example.social', accountId: '7', handle: '@ada@example.social', title: 'Ada' };
const bluesky = { id: `social:bluesky:${DID}`, type: 'bluesky', host: 'public.api.bsky.app', accountId: DID, handle: '@bee.example', title: 'Bee' };
const read = async (account, posts, headers = {}) =>
  fetchPosts(account, { now: NOW, fetchFn: pretendInternet({ [account.type === 'mastodon' ? POSTS : FEED]: { headers, body: JSON.stringify(account.type === 'mastodon' ? posts : { feed: posts }) } }).fetchFn });

test('names and addresses of accounts are recognised, and other things are not', () => {
  const kind = (address) => { const found = parseAccount(address); return found && [found.type, found.host || found.actor, found.isCertain]; };
  for (const [address, expected] of [
    ['@ada@Example.Social', ['mastodon', 'example.social', true]], ['ada@example.social', ['mastodon', 'example.social', true]],
    ['https://example.social/@ada', ['mastodon', 'example.social', false]], ['https://example.social/@bob@other.example', ['mastodon', 'other.example', false]],
    ['@bee.example', ['bluesky', 'bee.example', true]], ['bee.bsky.social', ['bluesky', 'bee.bsky.social', true]],
    ['https://bsky.app/profile/bee.example/post/1', ['bluesky', 'bee.example', true]], [`bsky.app/profile/${DID}`, ['bluesky', DID, true]],
    ['example.com', null], ['https://example.com/@ada/post', null], ['@ada@localhost', null], ['@ada@127.0.0.1', null], ['@ada', null], ['ada@example.social:81', null], ['https://bsky.app/', null],
  ]) assert.deepEqual(kind(address), expected, address);
});

test('both networks are added by name, shown as plain text with links, and removed', async (t) => {
  const { ask, store, refresh, internet, dataDir, close } = await launch(t, { pages: PAGES, modules: [sourcesModule, keep] });
  assert.equal((await ask('/api/sources/add', { address: '@ada@example.social' })).added, 'Ada');
  const { sources } = await ask('/api/sources/add', { address: 'https://bsky.app/profile/bee.example' });
  assert.deepEqual(sources.map(({ type, title, address }) => [type, title, address]), [['mastodon', 'Ada', '@ada@example.social'], ['bluesky', 'Bee', '@bee.example']]);
  await assert.rejects(ask('/api/sources/add', { address: 'https://example.social/@ada' }), /already follow Ada/);
  assert.ok(internet.requests.every(({ options }) => !options.headers.Authorization && !options.headers.Cookie));

  const state = await refresh();
  assert.match(state.atAGlance, /^2 unread\.$/);
  assert.deepEqual(state.items.map(({ title, author, sourceLabel, sourceUrl }) => [title, author, sourceLabel, sourceUrl]), [
    ['Post 1', 'Ada', '@ada@example.social', 'https://example.social/@ada/1'], ['Post a', 'Bee', '@bee.example', `https://bsky.app/profile/${DID}/post/a`],
  ]);
  store.setSection('social');
  store.selectItem(state.items[0].id);
  assert.match(renderAppHtml(store.getState()), /href="https:\/\/example\.social\/@ada\/1"[^>]*rel="noopener noreferrer"/);
  const saved = state.items[0].id;
  store.toggleSave(saved);
  await store.syncServer();
  for (const { id } of sources) await ask('/api/sources/remove', { id });
  await store.syncServer();
  assert.deepEqual(store.getState().items, [], 'the person removed them, so their posts go');
  assert.deepEqual(store.getState().server.keep.own.map(({ id, title }) => [id, title]), [[saved, 'Post 1']], 'what they saved stays, as a title');
  await ask('/api/sources/add', { address: '@bee.example' });
  await close();

  const again = await launch(t, { pages: PAGES, dataDir });
  assert.equal((await again.ask('/api/sources/list')).sources.length, 1);
  assert.deepEqual((await again.refresh()).items.map(({ title }) => title), ['Post a']);
});

test('missing accounts, other sites and people who want a sign-in are handled in plain words', async (t) => {
  const { ask } = await launch(t, {
    pages: {
      ...PAGES,
      'https://closed.example/api/v1/accounts/lookup': { status: 401 },
      'https://blog.example/@ada': rss('A blog', '<title>x</title>'),
      [`${API}/app.bsky.actor.getProfile`]: (url) => (url.includes('shy.example') ? { ...PROFILE, labels: [{ val: '!no-unauthenticated' }] } : { status: 400 }),
      'https://me.example/.well-known/webfinger': { links: [null, { rel: 'self', href: 'https://example.social/users/ada' }] },
    },
  });
  await assert.rejects(ask('/api/sources/add', { address: '@nobody@example.social' }), /No public account/);
  await assert.rejects(ask('/api/sources/add', { address: '@nobody.example' }), /No public account/);
  await assert.rejects(ask('/api/sources/add', { address: '@ada@closed.example' }), /not signed in/);
  await assert.rejects(ask('/api/sources/add', { address: '@shy.example' }), /signed in to Bluesky/);
  assert.equal((await ask('/api/sources/add', { address: 'https://blog.example/@ada' })).sources[0].type, 'feed', 'a website with the same form of address');
  assert.equal((await ask('/api/sources/add', { address: '@ada@me.example' })).sources[1].address, '@ada@example.social');
});

test('Mastodon boosts, warnings, pictures and long posts are kept apart', async () => {
  const { entries: [boost, warned, long, empty, ...rest] } = await read(mastodon, [
    status(1, { reblog: status(9, { url: 'https://other.example/9', account: { username: 'bob', acct: 'bob@other.example', display_name: '' } }) }),
    status(2, { spoiler_text: 'Film ending', media_attachments: [{ type: 'image', description: 'A cat' }, { type: 'video' }] }),
    status(3, { content: `<p>${'word '.repeat(60)}</p><p>See <a href="https://a.example/long"><span class="invisible">https://</span><span>a.example/long</span></a></p>`, card: { url: 'https://a.example/long', title: 'T' } }),
    status(4, { content: '', url: 'javascript:alert(1)', poll: { options: [{ title: 'Yes' }, { title: 'No' }] } }),
    status(5, { created_at: 'never' }), { id: null }, 'x', null,
  ]);
  assert.deepEqual([boost.externalId, boost.author, boost.extra.handle, boost.extra.repostedBy, boost.url], ['1', 'bob', '@bob@other.example', 'Ada', 'https://other.example/9']);
  assert.deepEqual([warned.title, warned.excerpt, warned.body], ['Content warning: Film ending', '', 'Post 2\n\nImage: A cat\n\nVideo without a description']);
  assert.ok(long.title.length <= 110 && long.title.endsWith('word…') && long.excerpt.startsWith('…word'));
  assert.equal(long.body.split('https://a.example/long').length, 2, 'the same address is not repeated');
  assert.deepEqual([empty.body, empty.url], ['Poll: Yes / No', undefined]);
  assert.equal(rest.length, 0);
});

test('Mastodon custom emoji codes are left out of the text, other colons stay', async () => {
  const { entries: [post] } = await read(mastodon, [
    status(1, { content: '<p>Low tide at noon :harbourseal: :wave:</p><p>Times: 12:30 and :notlisted:</p>', emojis: [{ shortcode: 'harbourseal' }, { shortcode: 'wave' }] }),
  ]);
  assert.equal(post.body, 'Low tide at noon\n\nTimes: 12:30 and :notlisted:');
});

test('Bluesky links, quotes, pictures, reposts and labels are read', async () => {
  const words = 'Bees 🐝 read a.example/lo... and this page';
  const at = (part) => ({ byteStart: Buffer.byteLength(words.slice(0, words.indexOf(part))), byteEnd: Buffer.byteLength(words.slice(0, words.indexOf(part) + part.length)) });
  const link = (part, uri) => ({ index: at(part), features: [{ $type: 'app.bsky.richtext.facet#link', uri }] });
  const { entries: [linked, quoted, repost, adult, ...rest] } = await read(bluesky, [
    skeet('a', { text: words, facets: [link('this page', 'https://b.example/'), link('a.example/lo...', 'https://a.example/long'), link('read', 'javascript:alert(1)'), { index: { byteStart: 5, byteEnd: 9999 }, features: 'x' }] }),
    skeet('b', {}, { embed: { $type: 'app.bsky.embed.recordWithMedia#view', media: { images: [{ alt: 'A hive' }] }, record: { record: { author: { displayName: 'Cy' }, value: { text: 'Original' } } } } }),
    { ...skeet('c'), reason: { $type: 'app.bsky.feed.defs#reasonRepost', by: PROFILE, indexedAt: daysAgo(-1000) } },
    skeet('d', {}, { labels: [{ val: 'porn' }] }),
    skeet('e', {}, { author: { ...PROFILE, labels: [{ val: '!no-unauthenticated' }] } }),
    { post: { uri: 'at://x', author: PROFILE, record: {} } }, {}, null,
  ]);
  assert.equal(linked.body, 'Bees 🐝 read https://a.example/long and this page (https://b.example/)');
  assert.equal(quoted.body, 'Post b\n\nQuoting Cy:\nOriginal\n\nImage: A hive');
  assert.deepEqual([repost.externalId.startsWith('repost:'), repost.extra.repostedBy, repost.publishedAt], [true, 'Bee', NOW], 'a date in the future is corrected');
  assert.equal(adult.title, 'Content warning: Sensitive content');
  assert.equal(rest.length, 0);
});

test('hostile posts stay text, also behind a warning', async (t) => {
  const { ask, store, refresh } = await launch(t, {
    pages: { ...PAGES, [POSTS]: [status(1, { content: '&lt;img src=x onerror=alert(1)&gt; <script>bad()</script>', spoiler_text: '"><script>', account: { username: 'a', display_name: '<b>Ada' } })] },
  });
  await ask('/api/sources/add', { address: '@ada@example.social' });
  await refresh();
  store.setSection('social');
  store.selectItem(store.getState().items[0].id);
  const html = renderAppHtml(store.getState());
  assert.ok(!/<img|<script|<b>Ada|bad\(\)/.test(html));
  assert.match(html, /<details class="post-warning"><summary>Show this post<\/summary>/);
});

test('checks are spaced out, and a pause that a server asks for is kept for all its accounts', async () => {
  let at = NOW;
  const other = { ...mastodon, id: 'social:mastodon:example.social:bob', accountId: '8' };
  let answer = { headers: { 'x-ratelimit-remaining': '1', 'x-ratelimit-reset': new Date(NOW + 2 * 3600_000).toISOString() }, body: '[]' };
  const { fetchFn, requests } = pretendInternet({ [POSTS]: () => answer, 'https://example.social/api/v1/accounts/8/statuses': () => answer });
  const stored = [];
  const checks = new Map();
  const problemOf = (id) => checks.get(id)?.error || '';
  const store = { choices: { isOn: () => true }, getFeedStatus: (id) => checks.get(id) || null, recordCheck: (id, status) => checks.set(id, { ...checks.get(id), ...status }) };
  const poller = createPoller({ now: () => at, fetchFn, onWarning: () => {}, store: { ...store, upsertItems: async (id, entries) => stored.push([id, entries.length]) } }, () => [mastodon, other]);
  await poller.refresh();
  assert.deepEqual([requests.length, stored], [1, [[mastodon.id, 0]]]);
  at += 3600_000;
  await poller.refresh({ manual: true });
  assert.equal(requests.length, 1, 'a manual refresh respects the pause too');
  at += 3600_000;
  answer = { status: 429, headers: { 'retry-after': '600' } };
  await poller.refresh();
  assert.equal(requests.length, 2);
  assert.match(problemOf(mastodon.id), /asked for a pause/);
  at += 600_000;
  answer = { body: JSON.stringify([status(1)]) };
  await poller.refresh({ manual: true });
  assert.deepEqual([requests.length, problemOf(mastodon.id), stored.at(-1)], [4, '', [other.id, 1]]);
  at += 30_000;
  await poller.refresh({ manual: true });
  assert.equal(requests.length, 4, 'pressing refresh again and again does not ask again');
  await poller.stop();
  await poller.refresh();
  assert.equal(requests.length, 4);
});

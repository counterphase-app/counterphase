import test from 'node:test';
import assert from 'node:assert/strict';
import keep from '../server/modules/keep/index.mjs';
import sourcesModule from '../server/modules/sources/index.mjs';

import { renderAppHtml } from '../src/ui/render.js';
import { renderSourceList } from '../src/ui/sourcesDialog.js';
import { launch, rss } from './server-sources-helpers.mjs';

const SETUP = { url: 'https://setup.example/feed', title: 'From setup', topic: 'Design' };
const article = (n) => `<guid>${n}</guid><title>${n}</title><link>https://site.example/${n}</link>`;
const PAGES = {
  [SETUP.url]: rss('From setup', article('s1'), article('s2')),
  'https://blog.example/': { headers: { 'content-type': 'text/html' }, body: '<html><link rel="alternate" type="application/rss+xml" href="/feed.xml"></html>' },
  'https://blog.example/feed.xml': rss('Blog', article('b1')),
  'https://itunes.apple.com/lookup': { results: [{ feedUrl: 'https://show.example/feed' }] },
  'https://show.example/feed': rss('Show', '<title>E</title><enclosure url="https://cdn.example/e.mp3" type="audio/mpeg"/>'),
};

test('a website and an Apple Podcasts page are added, shown, kept after a restart and removed', async (t) => {
  const first = await launch(t, { pages: PAGES, feeds: [SETUP] });
  const added = await first.ask('/api/sources/add', { address: ' blog.example ' });
  assert.equal(added.added, 'Blog');
  await first.ask('/api/sources/add', { address: 'https://podcasts.apple.com/gb/podcast/a-show/id123456?i=1' });
  assert.deepEqual((await first.ask('/api/sources/list')).sources.map(({ type, title }) => [type, title]), [['feed', 'From setup'], ['feed', 'Blog'], ['podcast', 'Show']]);
  let { items } = await first.refresh();
  assert.deepEqual(items.map(({ title }) => title).sort(), ['E', 'b1', 's1', 's2']);
  for (const address of ['blog.example', 'https://blog.example/feed.xml']) {
    await assert.rejects(first.ask('/api/sources/add', { address }), /already follow Blog/);
  }
  first.store.toggleSave(items.find(({ title }) => title === 'b1').id);
  await first.store.syncServer();
  await first.close();

  const second = await launch(t, { pages: PAGES, feeds: [SETUP], dataDir: first.dataDir, modules: [sourcesModule, keep] });
  const { removed, sources } = await second.ask('/api/sources/remove', { id: 'https://blog.example/feed.xml' });
  assert.deepEqual([removed, sources.length], [{ title: 'Blog', address: 'https://blog.example/feed.xml' }, 2]);
  await second.ask('/api/sources/remove', { id: 'https://show.example/feed' });
  ({ items } = await second.refresh());
  assert.deepEqual(items.map(({ title }) => title).sort(), ['s1', 's2'], 'the person removed it, so its items go');
  assert.deepEqual(second.store.getState().server.keep.own.map(({ title }) => title), ['b1'], 'what they saved stays, as a title');
  await assert.rejects(second.ask('/api/sources/remove', { id: 'https://blog.example/feed.xml' }), /do not follow/);
});

test('a feed from setup can be removed and brought back without touching the setup answers', async (t) => {
  const { ask, config, refresh, internet, store } = await launch(t, { pages: PAGES, feeds: [SETUP] });
  await refresh();
  const { removed } = await ask('/api/sources/remove', { id: SETUP.url });
  let state = await refresh();
  assert.deepEqual(state.items, []);
  assert.match(state.atAGlance, /no sources yet/);
  store.setSection('feed');
  const feedHtml = renderAppHtml(store.getState());
  assert.match(feedHtml, /<h2>Add a source to your Feed<\/h2>/);
  assert.match(feedHtml, /<button type="button"[^>]*id="first-source" data-action="open-sources">Add a source<\/button>/);
  assert.deepEqual((await config.read()).feeds, [SETUP]);
  const before = internet.requests.length;
  await ask('/api/sources/add', { address: removed.address });
  assert.equal(internet.requests.length, before, 'undo needs no lookup');
  state = await refresh();
  assert.equal(state.items.length, 2);
  assert.equal(state.items[0].chips[0].label, 'Design');
});

test('bad, private and secret addresses are refused in plain words, and nothing is saved', async (t) => {
  const { ask, internet } = await launch(t, { pages: { ...PAGES, 'https://empty.example/': '<html></html>', 'https://moved.example/': { url: 'https://moved.example/feed?token=abc', body: PAGES[SETUP.url] } } });
  for (const [address, message] of [
    ['', /Type an address/], [null, /Type an address/], [{ a: 1 }, /Type an address/], ['two words', /not a web address/],
    ['https://user:pass@blog.example/', /private key or password/], ['https://blog.example/feed?token=abc', /private key or password/], ['moved.example', /private key or password/],
    ['empty.example', /does not offer a feed/], ['gone.example', /HTTP 404/], ['x'.repeat(3000), /not a web address/],
  ]) {
    await assert.rejects(ask('/api/sources/add', { address }), (err) => message.test(err.message) && !err.message.includes('abc'), String(address).slice(0, 60));
  }
  assert.ok(!internet.requests.some(({ url }) => url.includes('pass')));
  assert.deepEqual((await ask('/api/sources/list')).sources, []);
});

test('two changes at the same moment are both kept', async (t) => {
  const { ask } = await launch(t, { pages: PAGES });
  await Promise.all([ask('/api/sources/add', { address: 'blog.example' }), ask('/api/sources/add', { address: 'https://show.example/feed' })]);
  assert.equal((await ask('/api/sources/list')).sources.length, 2);
  const results = await Promise.allSettled([1, 2].map(() => ask('/api/sources/add', { address: SETUP.url })));
  assert.deepEqual(results.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
});

test('the list escapes what publishers write', () => {
  const html = renderSourceList([{ id: '"><script>', type: 'other', title: '<img src=x>', address: 'https://a.example/x', problem: '<b>' }]);
  assert.ok(!/<script|<img|<b>/.test(html));
  assert.match(html, /a\.example/);
});

/** Opening a Bluesky or Mastodon post where the person can answer it with their own account. Invented accounts only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { MENUS } from '../src/frame/menus.js';
import { openOnNetwork } from '../src/reader/openOnNetwork.js';
import { renderPostCard } from '../src/reader/postCard.js';
import { launch } from './server-sources-helpers.mjs';

const SKEET = 'https://bsky.app/profile/did:plc:kelp/post/abc';
const TOOT = 'https://far.example/@bo/19';
const post = (network, sourceUrl) => ({ id: 'p1', kind: 'social', title: 'A post', body: 'A post', author: 'Bo Ferry', sourceUrl, extra: { network } });
const at = (mastodonServer) => ({ items: [], server: { sources: { mastodonServer } } });
const urlOf = (item, home) => openOnNetwork(at(home), item)?.url;

test('the address is that of the post, or of the person’s own Mastodon server', () => {
  assert.deepEqual(openOnNetwork(at('home.example'), post('Bluesky', SKEET)), { label: 'Open on Bluesky', url: SKEET });
  assert.deepEqual(openOnNetwork(at(), post('Mastodon', TOOT)), { label: 'Open on Mastodon', url: TOOT });
  assert.equal(urlOf(post('Mastodon', `${TOOT}?a=1&b=2`), 'home.example'), 'https://home.example/authorize_interaction?uri=https%3A%2F%2Ffar.example%2F%40bo%2F19%3Fa%3D1%26b%3D2');
  for (const home of ['home.example/x', 'user@home.example', 'home.example:8443', 'localhost', 'javascript:alert(1)', 7]) assert.equal(urlOf(post('Mastodon', TOOT), home), TOOT, String(home));
  for (const [network, url] of [
    ['Bluesky', 'https://bsky.app.evil.example/profile/a/post/b'], ['Bluesky', 'https://elsewhere.example/profile/a/post/b'], ['Bluesky', 'https://bsky.app/profile/a'], ['Bluesky', SKEET.replace('https', 'http')],
    ['Mastodon', TOOT.replace('https', 'http')], ['Mastodon', 'https://a:b@far.example/@bo/19'], ['Mastodon', 'https://far.example:8443/@bo/19'], ['Mastodon', 'javascript:alert(1)'], ['Mastodon', undefined], ['X', 'https://x.com/bo/status/19'],
  ]) assert.equal(openOnNetwork(at('home.example'), post(network, url)), null, String(url));
});

test('the card and the menu open it in a new tab', (t) => {
  const card = renderPostCard(at('home.example'), post('Mastodon', TOOT), { avatar: '' });
  assert.match(card, /<a class="b source-link-pill" data-open-browser href="https:\/\/home\.example\/authorize_interaction\?uri=[^"]+" target="_blank" rel="noopener noreferrer">[\s\S]*<span>Open on Mastodon<\/span>/);
  // With no way of its own on the network, the reader's top row is the way out: the card adds none.
  assert.doesNotMatch(renderPostCard(at(), post('Mastodon', TOOT.replace('https', 'http')), { avatar: '' }), /post-actions/);

  const opened = [];
  const before = { window: globalThis.window, document: globalThis.document };
  t.after(() => Object.assign(globalThis, before));
  globalThis.window = { open: (...args) => opened.push(args), matchMedia: () => ({ matches: false }) };
  globalThis.document = { activeElement: null, documentElement: { dataset: {} }, querySelector: () => null, querySelectorAll: () => [] };
  const entriesOf = (item) => {
    const state = { ...at(), items: [item], selectedItem: item, selectedId: item.id, isReadOnly: true, section: 'social', feed: {}, podcast: {}, mail: {}, felt: {}, panel: {} };
    return MENUS.item({ store: {}, state, id: item.id, el: { closest: () => null } }).entries.filter(Boolean);
  };
  entriesOf(post('Bluesky', SKEET)).find(({ label }) => label === 'Open on Bluesky').act();
  assert.deepEqual(opened, [[SKEET, '_blank', 'noopener,noreferrer']]);
  assert.equal(entriesOf({ ...post('X', 'https://x.com/bo/status/19') }).some(({ label }) => /^Open on/.test(label)), false);
});

test('the person’s server is known from the follows they brought in, and not from someone added by name', async (t) => {
  const app = await launch(t);
  const account = (host, home, name) => ({ id: `social:mastodon:${home}:${name}`, type: 'mastodon', host, accountId: '7', handle: `@${name}@${home}`, title: name });
  const follow = async (...accounts) => {
    await app.ask('/api/sources/follow', { accounts });
    return (await app.refresh()).server.sources.mastodonServer;
  };
  assert.equal(await follow(account('far.example', 'far.example', 'bo')), undefined);
  assert.equal(await follow(account('home.example', 'far.example', 'cy')), 'home.example');
  assert.equal(await follow(account('second.example', 'far.example', 'di')), undefined, 'two servers: nobody can tell');
});

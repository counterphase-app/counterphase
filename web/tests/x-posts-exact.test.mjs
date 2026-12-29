/** Posts on X in their own words. Everything is invented; xAI and X are two small servers on this computer. */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { requestOnce, safeFetch } from '../server/safe-fetch.mjs';
import { createXaiTransport } from '../server/modules/x/client.mjs';
import { createExactPosts } from '../server/modules/x/exact.mjs';
import { CONSENT_STATEMENT, createXModule } from '../server/modules/x/index.mjs';
import { readOriginal } from '../server/modules/x/original.mjs';
import { feedRowContent, renderDesignFeedRow } from '../src/places/feed/design-row.js';
import { renderXSettings } from '../src/places/settings/xSettings.js';
import { renderLinkPage } from '../src/reader/linkReader.js';
import { renderXPost } from '../src/reader/xPost.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { openPaper } from './server-reading-helpers.mjs';

const OEMBED = 'https://publish.x.com/oembed';
const idAt = (time, n = 0) => String((BigInt(time - 1_288_834_974_657) << 22n) + BigInt(n));
const linkOf = (handle, id) => `https://x.com/${handle}/status/${id}`;
/** The shape of X's own answer. */
const embed = (handle, name, id, html) => ({
  url: `https://x.com/${handle}/status/${id}`, author_name: name, author_url: `https://x.com/${handle}`,
  html: `<blockquote class="twitter-tweet" data-dnt="true"><p lang="en" dir="ltr">${html}</p>&mdash; ${name} (@${handle}) <a href="https://x.com/${handle}/status/${id}?ref_src=twsrc%5Etfw">December 22, 2026</a></blockquote>\n\n`,
  width: 550, height: null, type: 'rich', cache_age: '3153600000', provider_name: 'Twitter', provider_url: 'https://twitter.com', version: '1.0',
});

async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

/** X's oEmbed: `posts` by number, a status instead of a post, 404 for the rest. */
async function standInForX(t, posts) {
  const asked = [];
  let atOnce = 0;
  const seen = { asked, most: 0 };
  const origin = await listen(t, (req, res) => {
    const query = new URL(req.url, 'http://x').searchParams;
    const id = query.get('url').split('/').at(-1);
    asked.push({ id, query: Object.fromEntries(query), headers: req.headers });
    seen.most = Math.max(seen.most, atOnce += 1);
    setTimeout(() => {
      atOnce -= 1;
      const post = posts[id] ?? 404;
      res.writeHead(typeof post === 'number' ? post : 200, { 'content-type': 'application/json', 'set-cookie': 'guest=1' });
      res.end(typeof post === 'number' ? '' : JSON.stringify(post));
    }, 10);
  });
  // The guarded fetch with all its checks; only the last step goes to this computer.
  seen.fetchFn = (address, options) => safeFetch(address, { ...options, transport: (url, how) => {
    assert.equal(url.origin + url.pathname, OEMBED);
    return requestOnce(new URL(`${origin}/${url.search}`), { ...how, lookup: undefined, isAllowedAddress: () => true });
  } });
  return seen;
}

async function open(t, { people = [], topic, posts = {}, exact, clock }) {
  const x = await standInForX(t, posts);
  const xai = await listen(t, (req, res) => {
    let body = '';
    req.on('data', (part) => { body += part; });
    req.on('end', () => {
      const answer = JSON.parse(body).text.format.name === 'counterphase_x_people' ? { people } : topic;
      const cited = [...people.flatMap((one) => one.posts), ...(topic?.notable_posts || [])].map(({ url }) => url).filter(Boolean);
      res.end(JSON.stringify({ id: 'r1', status: 'completed', citations: cited, output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }], usage: { cost_in_usd_ticks: 1 } }));
    });
  });
  const credentials = fakeCredentials();
  const module = createXModule({ credentials, tickMs: 25, sendRequest: createXaiTransport({ fetchFn: (_url, init) => fetch(xai, init) }) });
  const start = module.start;
  const app = await openReaders(t, { accounts: [], modules: [{ ...module, start: (ctx) => start({ ...ctx, fetchFn: x.fetchFn, ...(clock ? { now: () => clock.at } : {}) }) }] });
  const call = async (name, body) => {
    const answer = await app.person(`/api/x/${name}`, body);
    assert.equal(answer.status, 200, answer.text);
    return answer.body;
  };
  if (exact === false) await call('exact', { on: false });
  if (people.length) await call('people', { handles: people.map(({ handle }) => handle) });
  if (topic) await call('topic-add', { query: 'harbour gates' });
  await call('enable', { key: 'invented-key-for-tests', agreedStatement: CONSENT_STATEMENT });
  await call('refresh', { force: false });
  const items = async () => (await app.person('/api/items')).body.items.filter(({ kind }) => kind === 'social');
  return { ...app, x, call, items };
}
const until = async (check) => {
  for (let i = 0; i < 200; i += 1) {
    const found = await check();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('It did not happen');
};
const view = { isServerMode: true, items: [], server: {}, section: 'social', podcast: {}, feed: {} };

test('only real posts are kept, in their own words, with their own time and the initials of their author', async (t) => {
  const at = Date.now() - 41 * 60_000 - 5000;
  const [real, removed, stranger] = [idAt(at), idAt(at, 1), idAt(at, 2)];
  const post = (url, handle, text = 'Discussed how a gate might work.') => ({ url, handle, display_name: 'Grok Name', time: '', kind: 'post', text });
  const app = await open(t, {
    people: [
      { handle: 'mara_quay', posts: [post(linkOf('mara_quay', real), 'mara_quay'), post(linkOf('mara_quay', removed), 'mara_quay'), post('https://x.com/mara_quay', 'mara_quay', 'An account about gates.')] },
      { handle: 'odo_pier', posts: [post('', 'odo_pier', 'Several posts were about boats.'), post(linkOf('mara_quay', idAt(at, 3)), 'odo_pier'), post(linkOf('odo_pier', stranger), 'odo_pier')] },
    ],
    topic: { headline: 'Gates', summary: 'People talk about gates.', key_points: [], notable_posts: [] },
    posts: {
      [real]: embed('mara_quay', 'Mara Quay', real, 'The gate is <b>open</b>.'),
      [stranger]: embed('someone_else', 'Someone Else', stranger, 'Not by Odo.'),
    },
  });
  // The first answer had markup that is not of a post, so it is not trusted.
  assert.match((await app.items())[0].body, /Grok's wording/);
  assert.equal((await app.items()).length, 1, 'removed, someone else’s, and everything that is no post are left out');
  assert.equal((await app.call('status')).droppedNotAPost, 5, 'an account, a summary, another author, a stranger’s number, a topic summary');
  assert.match((await app.person('/api/diagnostics')).text, /x\.droppedNotAPost: 5/);
});

test('the paraphrase gives way to the exact text, and row and card show who and when', async (t) => {
  const at = Date.now() - 41 * 60_000 - 5000;
  const id = idAt(at);
  const app = await open(t, {
    people: [{ handle: 'mara_quay', posts: [{ url: linkOf('mara_quay', id), handle: 'mara_quay', time: '', kind: 'post', text: 'A paraphrase.' }] }],
    posts: { [id]: embed('mara_quay', 'Mara Quay', id, 'The east gate is open &amp; dry.<br><br>Notes: <a href="https://t.co/abc">quay.example/notes…</a> <a href="https://twitter.com/hashtag/gates?src=hash">#gates</a>') },
  });
  const [item] = await app.items();
  assert.equal(item.body, 'The east gate is open & dry.\n\nNotes: quay.example/notes… #gates');
  assert.equal(item.author, 'Mara Quay (@mara_quay)');
  assert.equal(item.publishedAt, at);
  assert.equal(item.avatarInitials, 'MQ');
  assert.equal(feedRowContent(item).age.at, at);
  assert.match(renderDesignFeedRow(view, item), />41 min ago</);
  const row = renderDesignFeedRow(view, item);
  const card = renderXPost(view, item);
  for (const markup of [row, card]) {
    assert.match(markup, /The east gate is open &amp; dry\./);
    assert.match(markup, /\bidt-\d[^>]*>MQ</);
    assert.doesNotMatch(markup, /Grok|paraphrase/);
  }
  assert.match(card, /href="https:\/\/t\.co\/abc"[^>]*>quay\.example\/notes…</);
  assert.match(card, /data-action="show-x-frame"/);
  assert.doesNotMatch(card, /<iframe/);
  const framed = renderXPost({ ...view, xFrame: item.id }, item);
  assert.match(framed, new RegExp(`src="https://platform\\.twitter\\.com/embed/Tweet\\.html\\?id=${id}&amp;dnt=true&amp;theme=light" sandbox="allow-scripts allow-same-origin allow-popups" credentialless referrerpolicy="no-referrer"`));
  assert.doesNotMatch(framed, /conversation=|hide_?thread/i);

  const [{ query, headers }] = app.x.asked;
  assert.deepEqual(query, { url: `https://twitter.com/mara_quay/status/${id}`, omit_script: '1', dnt: '1' });
  assert.deepEqual([headers.cookie, headers.authorization, headers.referer], [undefined, undefined, undefined]);
  await app.call('refresh', { force: true });
  assert.equal(app.x.asked.length, 1, 'a post is asked for once');
});

test('switched off, the paraphrase and its note stay and X is not asked; switching on replaces it', async (t) => {
  const id = idAt(Date.now() - 3600_000);
  const url = linkOf('mara_quay', id);
  const app = await open(t, {
    exact: false,
    people: [{ handle: 'mara_quay', posts: [{ url, handle: 'mara_quay', time: '', kind: 'post', text: 'A paraphrase.' }] }],
    posts: { [id]: embed('mara_quay', 'Mara Quay', id, 'The exact words.') },
  });
  const [item] = await app.items();
  assert.match(renderXPost(view, item), /Grok’s wording[\s\S]*A paraphrase\.[\s\S]*data-action="show-x-post"/);
  assert.equal((await app.call('post', { url })).state, 'off');
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(app.x.asked, []);
  assert.doesNotMatch(renderXSettings(await app.call('status')), /id="x-exact"[^>]* checked/);
  assert.match(renderXSettings({}), /id="x-exact"[^>]* checked[\s\S]*Load exact posts from X[\s\S]*Counterphase asks X for each post it shows you, by its link\. X sees your network address, not your account\./);

  await app.call('exact', { on: true });
  await until(async () => (await app.items())[0].body === 'The exact words.');
  assert.equal(app.x.asked.length, 1);
});

test('a reply shows the post it answers above it, and a guessed parent by someone else is not shown', async (t) => {
  const now = Date.now();
  const [parent, reply, unrelated, second] = [idAt(now - 7200_000), idAt(now - 3600_000), idAt(now - 7100_000), idAt(now - 3500_000)];
  const app = await open(t, {
    people: [{ handle: 'mara_quay', posts: [
      { url: linkOf('mara_quay', reply), handle: 'mara_quay', kind: 'reply', text: 'Agreed with Odo about the tide.', in_reply_to: { handle: 'odo_pier', url: linkOf('odo_pier', parent), text: 'Grok on the parent.' } },
      { url: linkOf('mara_quay', second), handle: 'mara_quay', kind: 'reply', text: 'Thanked someone for a map.', in_reply_to: { handle: 'nils', url: linkOf('nils', unrelated), text: 'Grok on a map.' } },
    ] }],
    posts: {
      [parent]: embed('odo_pier', 'Odo Pier', parent, 'The tide turns at noon.'),
      [reply]: embed('mara_quay', 'Mara Quay', reply, '<a href="https://twitter.com/odo_pier">@odo_pier</a> Noon it is.'),
      [unrelated]: embed('nils', 'Nils', unrelated, 'Unrelated.'),
      [second]: embed('mara_quay', 'Mara Quay', second, '<a href="https://twitter.com/tove">@tove</a> Thank you for the map.'),
    },
  });
  // The answer cites only the two replies, so both parents are Grok's guess.
  const items = await app.items();
  const card = (words) => renderXPost(view, items.find(({ body }) => body.includes(words)));
  const known = card('Noon it is');
  assert.match(known, /In reply to <bdi>@odo_pier<\/bdi>[\s\S]*The tide turns at noon\.[\s\S]*Noon it is\./);
  assert.doesNotMatch(known, /Grok/);
  assert.match(card('Thank you for the map'), /In reply to <bdi>@tove<\/bdi>/);
  assert.doesNotMatch(card('Thank you for the map'), /Unrelated|Grok on a map/);
  assert.equal(app.x.asked.some(({ id }) => id === unrelated), false);
});

test('at most four at a time, and after X asks for a pause nothing is asked for 15 minutes', async (t) => {
  const clock = { at: Date.now() };
  const ids = Array.from({ length: 9 }, (_, n) => idAt(clock.at - 3600_000, n));
  const handles = ['ann', 'bob', 'cat'];
  const posts = Object.fromEntries(ids.map((id) => [id, 429]));
  const app = await open(t, {
    clock, posts,
    people: handles.map((handle, h) => ({ handle, posts: ids.slice(h * 3, h * 3 + 3).map((id) => ({ url: linkOf(handle, id), handle, kind: 'post', text: `Paraphrase ${id}.` })) })),
  });
  assert.equal((await app.items()).length, 9, 'the paraphrases stay meanwhile');
  assert.ok(app.x.asked.length <= 4 && app.x.most <= 4);
  const before = app.x.asked.length;
  ids.forEach((id, n) => { posts[id] = n === 8 ? 404 : embed(handles[Math.floor(n / 3)], 'A Name', id, `Exact ${id}`); });
  clock.at += 14 * 60_000;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(app.x.asked.length, before);
  clock.at += 2 * 60_000;
  const items = await until(async () => {
    const list = await app.items();
    return list.length === 8 && list.every(({ body }) => body.startsWith('Exact')) && list;
  });
  assert.equal(items.length, 8, 'the removed one is gone');
  assert.equal(app.x.asked.length, before + 9);
  assert.equal(app.x.most, 4);
});

test('one redirect is followed, only between the two hosts of X’s oEmbed and to the same path', async () => {
  const id = idAt(Date.now() - 3600_000);
  const old = 'https://publish.twitter.com/oembed';
  const ask = async (...locations) => {
    const asked = [];
    const exact = createExactPosts({ now: Date.now, fetchFn: (address, options) => safeFetch(address, { ...options, transport: async (url, { headers }) => {
      asked.push(url.origin + url.pathname);
      assert.equal(headers.Cookie, undefined);
      const location = locations[asked.length - 1];
      return location ? { status: 301, headers: { location: location + url.search, 'set-cookie': 'guest=1' }, body: Buffer.alloc(0) }
        : { status: 200, headers: {}, body: Buffer.from(JSON.stringify(embed('mara_quay', 'Mara Quay', id, 'Open.'))) };
    } }) });
    return { state: (await exact.get(linkOf('mara_quay', id))).state, asked };
  };
  assert.deepEqual(await ask(), { state: 'shown', asked: [OEMBED] });
  assert.deepEqual(await ask(old), { state: 'shown', asked: [OEMBED, old] });
  assert.deepEqual(await ask(old, OEMBED), { state: 'failed', asked: [OEMBED, old] }, 'not a second one');
  for (const other of ['https://publish.twitter.com/other', 'http://publish.twitter.com/oembed', 'https://publish.twitter.com:8443/oembed', 'https://elsewhere.example/oembed', 'https://publish.twitter.com.evil.example/oembed', 'https://127.0.0.1/oembed', OEMBED]) {
    assert.deepEqual(await ask(other), { state: 'failed', asked: [OEMBED] }, other);
  }
});

test('the text is the paragraph alone, and author_url says whose it is', () => {
  const id = '20';
  const read = (change = {}) => readOriginal(Buffer.from(JSON.stringify({ ...embed('mara_quay', 'Mara Quay', id, 'One &amp; two<br><a href="https://t.co/abc">quay.example</a>'), ...change })), id);
  assert.deepEqual(read(), { text: 'One & two\nquay.example', author: 'Mara Quay', handle: 'mara_quay', date: 'December 22, 2026', lang: 'en', links: [{ text: 'quay.example', url: 'https://t.co/abc' }] });
  for (const author_url of [undefined, 'https://x.com/someone_else', 'https://elsewhere.example/mara_quay', 'https://x.com/mara_quay/status/20']) assert.equal(read({ author_url }), null);
});

test('other pages on X keep their name and say that X only opens in the browser', () => {
  const page = (url, title) => renderLinkPage({ url, answer: { state: 'short', title, site: 'X', url, frameBlocked: true } });
  for (const [url, title, name] of [
    ['https://x.com/mara_quay', 'X', '@mara_quay'], ['https://twitter.com/search?q=tide%20gates', '', 'Search for tide gates'],
    ['https://x.com/mara_quay', 'Mara Quay (@mara_quay) / X', 'Mara Quay (@mara_quay)'], ['https://x.com/home', 'X', 'A page on X'],
  ]) {
    const markup = page(url, title);
    assert.ok(markup.includes(name), `${url}: ${name}`);
    assert.match(markup, /X only opens in your browser\./);
    assert.doesNotMatch(markup, />\s*X\s*</);
  }
});

test('the link of a post on X in an article opens the post as a card in the pane', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const id = idAt(Date.now() - 3600_000);
  const words = 'People walked over the bridge for the first time since the winter storms on Monday morning, and the deck held. ';
  const oembed = () => ({ status: 200, body: JSON.stringify(embed('mara_quay', 'Mara Quay', id, '<a href="https://twitter.com/odo_pier">@odo_pier</a> The deck held.')) });
  const app = await openPaper(t, {
    entries: [{ id: 'bridge', title: 'The bridge reopens' }],
    modules: [createXModule({ credentials: fakeCredentials() })],
    pages: {
      'https://paper.example/bridge': { status: 200, headers: { 'content-type': 'text/html' }, body: `<html><head><title>The bridge reopens</title></head><body><article><h1>The bridge reopens</h1>${`<p>${words.repeat(3)}</p>`.repeat(6)}<p><a href="http://twitter.com/mara_quay/status/${id}?s=20">What the engineer wrote</a> about it.</p></article></body></html>` },
      [OEMBED]: oembed,
    },
  });
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/feed`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`, width: 1440, height: 900 });
  await page.until(() => document.querySelector('[data-action="select-item"]'));
  await page.run(() => [...document.querySelectorAll('[data-action="select-item"]')].find((one) => one.textContent.includes('The bridge reopens')).click());
  await page.until(() => document.querySelector('.detail-col a[href*="/status/"]'));
  await page.run(() => document.querySelector('.detail-col a[href*="/status/"]').click());
  await page.until(() => document.querySelector('.link-pane .link-page .x-post .x-post-text'));
  const shown = await page.run(() => ({
    text: document.querySelector('.link-page .x-post-text').textContent,
    parent: document.querySelector('.link-page .x-post-parent').textContent.trim(),
    open: document.querySelector('.link-page-body [data-open-browser]').textContent.trim(),
    frames: document.querySelectorAll('.link-page iframe').length,
  }));
  assert.deepEqual(shown, { text: '@odo_pier The deck held.', parent: 'In reply to @odo_pier', open: 'Open on X', frames: 0 });
  assert.equal(app.internet.requests.some(({ url }) => /^https?:\/\/(?:x|twitter)\.com/.test(url)), false, 'the blank page of X is never fetched');
  await page.click('.link-page [data-action="show-x-frame"]');
  await page.until((id) => document.querySelector('.link-page iframe.x-post-frame')?.src.includes(id), id);
});

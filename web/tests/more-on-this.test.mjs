/**
 * "More on this" and "More from" under an open item: what is here already, and nothing private to anybody. Everything is
 * invented, on a pretend internet; nothing asks a model, X or Bluesky.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import search from '../server/modules/search/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { CONSENT_STATEMENT, createXModule } from '../server/modules/x/index.mjs';
import { XaiTransportError } from '../server/modules/x/client.mjs';
import { FAVOURITES_SOURCE_ID } from '../server/modules/x/items.mjs';
import { mayTouch } from '../src/agent/table.js';
import { renderMore, webSearchAddress } from '../src/reader/more.js';
import { NO_BROWSER } from './browser.mjs';
import { openServerPage } from './page-helpers.mjs';
import { HOME, WORK } from './server-choices-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { daysAgo } from './server-sources-helpers.mjs';

const HOUR = 3_600_000;
const FEED = { url: 'https://gazette.example/feed', title: 'Harbour Gazette' };
const at = Date.now() - HOUR;
const ok = { lastAttemptAt: at, lastSuccessAt: at, nextAttemptAt: at + 1e9, failures: 0, error: null };
const article = (n, title, body = 'A short text.') => ({
  guid: `g${n}`, url: `https://gazette.example/${n}`, title, author: 'Ada Holm', excerpt: body, body: `${body} `.repeat(12), publishedAt: at - n * HOUR,
});
const ARTICLES = [
  article(1, 'Kelp forests return to the northern harbour', 'Divers counted more plants than last year.'),
  article(2, 'Kelp forests hold back the winter waves', 'A model of the northern coast.'),
  article(3, 'What kelp forests need to grow', 'Cold water, light and a rock to hold on to.'),
  article(4, 'Bread without a scale', 'Flour, water and a warm corner are enough.'),
  article(5, 'The harbour choir sings on Sunday', 'Doors open at seven.'),
];
const letter = (externalId, title, more = {}) => ({
  externalId, kind: 'mail', sourceLabel: 'Home', title, author: 'The Slow Letter <post@slow.example>', sender: 'post@slow.example', folder: 'INBOX', thread: [externalId], body: 'Text.', publishedAt: at, ...more,
});

const DID = 'did:plc:kelp';
const kelpWatch = { did: DID, handle: 'kelp.example', displayName: 'Kelp Watch' };
const skeet = (id, text, days = 0.1) => ({ post: {
  uri: `at://${DID}/app.bsky.feed.post/${id}`, author: kelpWatch, record: { text, createdAt: daysAgo(days) }, indexedAt: daysAgo(days),
} });
const status = (id, content, more = {}) => ({
  id, created_at: daysAgo(0.2), url: `https://harbour.example/@ada/${id}`, content: `<p>${content}</p>`, account: { username: 'ada', acct: 'ada', display_name: 'Ada Quay' }, media_attachments: [], ...more,
});
const BSKY = 'https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed';
const TOOTS = 'https://harbour.example/api/v1/accounts/7/statuses';

/** X as Grok would find it, with a stand-in for xAI. `found` is what the next answer has. */
const statusUrl = (handle, hoursAgo) => `https://x.com/${handle}/status/${BigInt(Date.now() - hoursAgo * HOUR - 1_288_834_974_657) << 22n}`;
function pretendGrok() {
  const grok = { asked: [], found: [], fail: null, usd: 0.01 };
  const credentials = fakeCredentials();
  const start = () => createXModule({ credentials, sendRequest: async ({ kind, body, batch }) => {
    grok.asked.push({ kind, body, batch });
    await grok.waits;
    if (grok.fail) throw grok.fail;
    return JSON.stringify({
      id: 'r1', status: 'completed', citations: grok.found.map(({ url }) => url), usage: { cost_in_usd_ticks: grok.usd * 1e10 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ people: batch.map((handle) => ({ handle, display_name: 'Mara Quay', headline: '', summary: '', key_points: [], posts: grok.found })) }) }] }],
    });
  } });
  return Object.assign(grok, { start });
}
const grokPost = (url, text) => ({ url, handle: 'mara_quay', display_name: 'Mara Quay', time: '', kind: 'post', text, in_reply_to: null, quoted: null, images: [] });
const storedPost = (n, title, more = {}) => ({
  externalId: `x-post-${n}`, kind: 'social', sourceLabel: 'X via Grok', title, author: 'Mara Quay (@mara_quay)', excerpt: title, body: title, publishedAt: at - n * HOUR, url: statusUrl('mara_quay', n + 1),
  extra: { network: 'X', via: 'grok-x', xHandle: 'mara_quay', xKind: 'post', ...more },
});
async function openX(t, grok) {
  const app = await openWorld(t, { modules: [grok.start()] });
  const x = async (name, body, ask = app.person) => ask(`/api/x/${name}`, body);
  await x('exact', { on: false });
  await x('limit', { limitUsd: 5 });
  const enabled = await x('enable', { key: 'invented-key-for-tests', agreedStatement: CONSENT_STATEMENT });
  assert.equal(enabled.status, 200, enabled.text);
  await app.store.upsertItems(FAVOURITES_SOURCE_ID, [storedPost(1, 'The gate is open'), storedPost(2, 'The gate is shut')]);
  return { ...app, x };
}

async function openWorld(t, { modules = [], pages = {} } = {}) {
  const app = await openReaders(t, {
    feeds: [FEED], modules: [sources, search, ...modules], accounts: [HOME, WORK],
    pages: {
      'https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile': kelpWatch,
      'https://harbour.example/api/v1/accounts/lookup': { id: '7', username: 'ada', display_name: 'Ada Quay' },
      [BSKY]: { feed: [skeet('one', 'Counted the plants at the pier'), skeet('two', 'Low water at noon', 0.5), skeet('three', 'New gloves, warm hands', 1)] },
      [TOOTS]: [
        status('12', 'The lock is shut today'), status('11', 'The lock opens again'),
        { ...status('20', ''), reblog: status('19', 'A boosted note', { account: { username: 'bo', acct: 'bo@far.example', display_name: 'Bo Ferry' } }) },
      ],
      ...pages,
    },
    seed: async (store) => {
      await store.recordFetch(FEED.url, ARTICLES, ok);
      await store.upsertItems(`mail:${HOME.id}`, [letter('m1', 'Kelp forests, a letter from the coast', { newsletter: true, isBulk: true, hasUnsubscribe: true })]);
      await store.upsertItems(`mail:${WORK.id}`, [letter('m2', 'Kelp forests budget, secret', { sourceLabel: 'Work' })]);
    },
  });
  assert.equal((await app.person('/api/choices/account', { account: HOME.id, ai: 'agent' })).status, 200);
  assert.equal((await app.person('/api/choices/account', { account: WORK.id, ai: 'none' })).status, 200);
  const more = async (path, title, ask = app.person) => (await ask(`/api/search/${path}`, { id: await app.idOf(title) })).body.items.map((one) => one.title);
  return { ...app, more };
}
const follow = async (app) => {
  for (const address of ['https://bsky.app/profile/kelp.example', '@ada@harbour.example']) assert.equal((await app.person('/api/sources/add', { address })).status, 200);
  await app.refresh();
};

test('more on this is what is about the same thing, from the Feed and Mail, and never private', async (t) => {
  const app = await openWorld(t);
  const found = await app.more('related', ARTICLES[0].title);
  assert.deepEqual([...found].sort(), [ARTICLES[1].title, ARTICLES[2].title, 'Kelp forests, a letter from the coast'].sort(), 'not itself, not the choir, not the bread, not the closed account');
  assert.deepEqual(await app.more('related', ARTICLES[0].title, app.agent), found, 'an agent reads the same');
  assert.deepEqual((await app.more('related', 'Kelp forests, a letter from the coast')).sort(), ARTICLES.slice(0, 3).map(({ title }) => title).sort(), 'from a newsletter in Mail');
  assert.deepEqual(await app.more('related', ARTICLES[3].title), []);

  const id = await app.idOf(ARTICLES[1].title);
  assert.equal((await app.person('/api/items/state', { changes: [{ id, status: 'done' }], notes: [] })).status, 200);
  const rows = (await app.person('/api/search/related', { id: await app.idOf(ARTICLES[0].title) })).body.items;
  assert.equal(rows.find((one) => one.id === id)?.isArchived, true, 'archived ones say so');
  assert.equal(rows.filter((one) => one.isArchived).length, 1);

  const secret = await app.idOf('Kelp forests budget, secret');
  for (const path of ['related', 'author']) {
    const [closed, gone] = [await app.person(`/api/search/${path}`, { id: secret }), await app.person(`/api/search/${path}`, { id: 'nothing-like-it' })];
    assert.equal(closed.status, 404);
    assert.equal(closed.text, gone.text, 'a private item answers as one that never was');
  }
});

test('more from an author is that author only, newest first', async (t) => {
  const app = await openWorld(t);
  await follow(app);
  assert.deepEqual(await app.more('author', 'Low water at noon'), ['Counted the plants at the pier', 'New gloves, warm hands']);
  assert.deepEqual(await app.more('author', 'The lock is shut today'), ['The lock opens again'], 'not what they boosted');
  assert.deepEqual(await app.more('author', 'A boosted note'), []);
});

test('newer posts of an author on Bluesky and Mastodon are asked for once, and stored as the others', async (t) => {
  const app = await openWorld(t);
  await follow(app);
  const count = (address) => app.internet.requests.filter(({ url }) => url.startsWith(address)).length;
  const check = async (title, ask = app.person) => ask('/api/sources/author', { id: await app.idOf(title) });
  for (const [title, address, add] of [
    ['Low water at noon', BSKY, (pages) => pages[BSKY].feed.unshift(skeet('four', 'Fresh kelp news', 0.01))],
    ['The lock is shut today', TOOTS, (pages) => pages[TOOTS].unshift(status('30', 'Fresh kelp news'))],
  ]) {
    add(app.internet.pages);
    const before = count(address);
    assert.deepEqual((await check(title)).body, { state: 'soon' }, 'the account was read a moment ago');
    assert.equal(count(address), before);
    const source = app.doors.person.getItem(await app.idOf(title)).sourceId;
    app.store.recordCheck(source, { ...app.store.getFeedStatus(source), lastAttemptAt: Date.now() - 2 * 60_000 });
    assert.deepEqual((await check(title)).body, { state: 'checked' });
    assert.ok(count(address) > before);
    assert.equal((await app.more('author', title)).filter((one) => one === 'Fresh kelp news').length, 1);
  }
  assert.equal((await check('A boosted note')).status, 409, 'nobody follows who was boosted');
  assert.equal((await check(ARTICLES[0].title)).status, 404);
  assert.equal((await check('Low water at noon', app.agent)).status, 403, 'an agent cannot ask for it');
});

test('recent posts from X: one request for one account, within the limit, and not twice in a quarter of an hour', async (t) => {
  const grok = pretendGrok();
  const app = await openX(t, grok);
  const id = await app.idOf('The gate is open');
  const get = async () => (await app.x('author', { id })).body;
  const posts = async () => (await app.person('/api/items')).body.items.filter(({ extra }) => extra?.network === 'X').length;

  assert.equal((await app.x('author', { id }, app.agent)).status, 403, 'an agent cannot spend it');
  assert.equal((await app.x('author', { id: await app.idOf(ARTICLES[0].title) })).status, 404);
  assert.equal(grok.asked.length, 0);

  let release;
  grok.waits = new Promise((resolve) => (release = resolve));
  const both = Promise.all([get(), get()]);
  setTimeout(release, 50);
  const [first, second] = await both;
  assert.equal(grok.asked.length, 1, 'two pages share one request');
  assert.deepEqual(first, second);
  assert.equal(first.state, 'done');
  assert.match(first.message, /returned no recent posts by @mara_quay, so nothing was added/);
  assert.equal(await posts(), 2, 'an empty answer is no item');
  assert.deepEqual([grok.asked[0].kind, grok.asked[0].batch, grok.asked[0].body.tools[0].allowed_x_handles], ['people', ['mara_quay'], ['mara_quay']]);
  assert.ok(!JSON.stringify(grok.asked[0].body).includes('gate'), 'nothing of the post goes along');
  const { budget, people } = (await app.x('status')).body;
  assert.equal(budget.runs, 1);
  assert.ok(budget.spentUsd > 0);
  assert.deepEqual(people, [], 'and nobody is followed by it');

  const soon = await get();
  assert.equal(soon.state, 'soon');
  assert.match(soon.message, /again in 15 minutes/);
  assert.equal(grok.asked.length, 1);
});

test('recent posts from X are stored, and a used up allowance sends nothing', async (t) => {
  const grok = pretendGrok();
  const app = await openX(t, grok);
  const id = await app.idOf('The gate is open');
  grok.found = [grokPost(statusUrl('mara_quay', 0.5), 'The ferry has a new timetable'), grokPost(statusUrl('mara_quay', 5), 'Fog on the quay this morning')];
  assert.deepEqual((await app.x('author', { id })).body, { state: 'done', added: 2 });
  assert.deepEqual(await app.more('author', 'The gate is open'), ['The ferry has a new timetable', 'The gate is shut', 'Fog on the quay this morning']);

  await app.store.upsertItems(FAVOURITES_SOURCE_ID, ['bo_ferry', 'ida_lock', 'tom_pier'].map((xHandle, n) => ({ ...storedPost(3 + n, `By ${xHandle}`, { xHandle }), url: statusUrl(xHandle, 4 + n) })));
  const by = async (handle) => (await app.x('author', { id: await app.idOf(`By ${handle}`) })).body;
  grok.fail = new XaiTransportError('network', 'xAI could not be reached.', { free: true });
  assert.deepEqual(await by('bo_ferry'), { state: 'failed', added: 0, message: 'xAI could not be reached.' });
  assert.equal((await by('bo_ferry')).state, 'failed', 'what cost nothing can be tried again at once');
  grok.fail = new XaiTransportError('timeout', 'xAI took too long.');
  await by('bo_ferry');
  assert.equal((await by('bo_ferry')).state, 'soon', 'and what may have cost something not');

  Object.assign(grok, { fail: null, found: [], usd: 4.6 });
  await by('ida_lock');
  const asked = grok.asked.length;
  const refused = await by('tom_pier');
  assert.deepEqual([refused.state, grok.asked.length], ['budget', asked]);
  assert.match(refused.message, /Not enough is left of this month’s allowance for X, so nothing was sent/);
  await app.x('limit', { limitUsd: 50 });
  assert.equal((await by('tom_pier')).state, 'done', 'a refusal starts no wait');
});

test('the web is searched by the browser of the person, with the title only', () => {
  assert.equal(webSearchAddress('Kelp & tides: 50%?\n #1'), 'https://duckduckgo.com/?q=Kelp%20%26%20tides%3A%2050%25%3F%20%231');
  const long = new URL(webSearchAddress('🌊'.repeat(300))).searchParams.get('q');
  assert.equal(long, '🌊'.repeat(200));
  assert.equal(webSearchAddress('  '), '');
  const state = { isServerMode: true, more: { id: 'a', topic: { state: 'ready', items: [] }, author: null } };
  const letterItem = { id: 'a', kind: 'mail', title: 'Kelp "news"', body: 'secret body', excerpt: 'secret line', newsletter: true, mail: { category: 'newsletter', line: 'secret summary' } };
  const html = renderMore(state, letterItem);
  assert.match(html, /<a data-open-browser href="https:\/\/duckduckgo\.com\/\?q=Kelp%20%22news%22" target="_blank" rel="noopener noreferrer">Search the web ›<\/a> <span>Opens your browser\. The search site sees the title\.<\/span>/);
  assert.ok(!html.includes('secret'));
  assert.equal(renderMore(state, { ...letterItem, private: { by: 'item' } }), '', 'never for a private item');
  assert.equal(mayTouch({ matches: (css) => css === 'a' }), 'person', 'an agent cannot press it');
});

test('the page says what X takes before the press', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const grok = pretendGrok();
  const app = await openX(t, grok);
  const page = await openServerPage(t, app, `/feed?item=${await app.idOf('The gate is open')}`);
  await page.click('[data-action="more-author"]');
  await page.until(() => document.querySelector('[data-action="more-x"]'));
  assert.equal(await page.run(() => document.querySelector('#more-x-about').textContent),
    'Uses one X request from your monthly allowance: $5.00 of $5.00 is left. Sends @mara_quay and a date to xAI, which searches X.');
  assert.equal(grok.asked.length, 0, 'opening the row asks nothing');
  Object.assign(grok, { found: [grokPost(statusUrl('mara_quay', 0.5), 'The ferry has a new timetable')], usd: 5 });
  await page.click('[data-action="more-x"]');
  await page.until(() => document.querySelector('#more-author .more-item b')?.textContent === 'The ferry has a new timetable');
  assert.match(await page.until(() => [...document.querySelectorAll('#more-author .more-line')].at(-1).textContent), /^1 newer post\.$/);
  assert.match(await page.run(() => document.querySelector('#more-x-about').textContent), /allowance for X is used up\. It starts again on 1 /);
  assert.equal(await page.run(() => document.querySelector('[data-action="more-x"]')), null);
  assert.equal(grok.asked.length, 1);
});

test('the page: nothing is asked before the press, a second press closes, and Back returns', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const app = await openWorld(t);
  await follow(app);
  const id = await app.idOf(ARTICLES[0].title);
  const page = await openServerPage(t, app, `/feed?item=${id}`);
  await page.until(() => document.querySelector('[data-action="more-topic"]'));
  assert.equal(await page.run(() => performance.getEntriesByType('resource').filter(({ name }) => name.includes('/api/search/')).length), 0);
  assert.equal(await page.run(() => document.querySelector('[data-action="more-author"]')), null, 'an article has no author row');
  const isOpen = () => document.querySelector('[data-action="more-topic"]').getAttribute('aria-expanded');
  await page.run(() => document.querySelector('[data-action="more-topic"]').focus());
  await page.press('Enter');
  await page.until(() => document.querySelectorAll('#more-topic .more-item').length === 3);
  assert.equal(await page.run(isOpen), 'true');
  assert.ok(await page.run(() => document.querySelector('#more-topic .more-list').compareDocumentPosition(document.querySelector('.more-web a')) & 4), 'after what is here');
  assert.equal(await page.run(() => document.activeElement.dataset.action), 'more-topic', 'the focus stays');
  await page.press('Enter');
  await page.until(() => !document.querySelector('#more-topic'));
  assert.equal(await page.run(isOpen), 'false');

  await page.press('Enter');
  const isShown = (title, needsSection) => document.querySelector('.detail-col h1, .detail-col h2')?.textContent.includes(title) && (!needsSection || Boolean(document.querySelector('#more-topic .more-item')));
  const openAndBack = async (view, goBack) => {
    await view.until(isShown, ARTICLES[0].title, true);
    await view.run((title) => [...document.querySelectorAll('.more-item')].find((row) => row.textContent.includes(title)).click(), ARTICLES[2].title);
    await view.until(isShown, ARTICLES[2].title, false);
    await goBack();
    await view.until(isShown, ARTICLES[0].title, true);
  };
  await openAndBack(page, () => page.run(() => history.back()));
  // On a phone the reader covers the list and has a Back of its own.
  await page.resize(390, 844);
  await page.goTo(`${app.origin}/feed?item=${id}`);
  await page.click('[data-action="more-topic"]');
  await openAndBack(page, () => page.click('[data-action="close-detail"]'));
  assert.ok(await page.run(() => document.documentElement.scrollWidth <= innerWidth), 'nothing is wider than the phone');
  await page.resize(1440, 900);

  const post = await app.idOf('Low water at noon');
  await page.goTo(`${app.origin}/feed?item=${post}`);
  await page.click('[data-action="more-author"]');
  await page.until(() => document.querySelectorAll('#more-author .more-item').length === 2);
  assert.equal(await page.run(() => document.querySelector('[data-action="more-author"] span').textContent), 'More from Kelp Watch');
  await page.click('[data-action="more-newer"]');
  await page.until(() => document.querySelector('.more-fresh .more-line').textContent.startsWith('Checked a moment ago'));
  await page.click('[data-action="more-topic"]');
  assert.match(await page.until(() => document.querySelector('#more-topic .more-line:not(:empty)')?.textContent.replace('Looking…', '')), /Nothing else about this/);

  const secret = await app.idOf('Kelp forests budget, secret');
  await page.goTo(`${app.origin}/mail?item=${secret}`);
  await page.until(() => document.querySelector('.detail-title'));
  assert.equal(await page.run(() => document.querySelector('.more-on')), null, 'nothing under a private item');
  assert.deepEqual(page.problems.filter((one) => !one.includes('/api/mail/')), [], 'there is no mail module in this world');
});

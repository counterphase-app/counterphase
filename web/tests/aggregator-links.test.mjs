/** Links of a news aggregator: consent walls are never shown as the page, and a publisher's own link in the entry is used. */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { parseFeed } from '../server/feed-parser.mjs';
import { createDestinations } from '../server/modules/reading/destinations.mjs';
import { fetchPage } from '../server/modules/reading/page.mjs';
import { requestOnce, safeFetch } from '../server/safe-fetch.mjs';
import { renderArticle } from '../src/reader/article.js';
import { renderLinkPage } from '../src/reader/linkReader.js';
import { FEED, openPaper } from './server-reading-helpers.mjs';

const STORY = 'https://news.google.com/rss/articles/CBMiInvented?oc=5';
const DIRECT = 'https://harbourpost.example/world/ferry-returns';
const WALL = '<!doctype html><title>Before you continue to Google</title><body><h1>Before you continue to Google</h1><p>We use cookies.</p><form><button>Reject all</button><button>Accept all</button></form></body>';
const TEXT = Array.from({ length: 12 }, () => '<p>The ferry returned to the stone quay this morning after a winter of careful repairs.</p>').join('');
const ARTICLE = `<!doctype html><title>The ferry returns</title><meta property="og:site_name" content="Harbour Post"><body><article>${TEXT}</article></body>`;
const ITEM = { id: 'feed-1', kind: 'reading', sourceUrl: STORY, sourceLabel: 'Harbour Post', title: 'The ferry returns - Harbour Post', body: 'Repairs took all winter.' };

/** A real server on this computer that answers for invented hosts, behind the guarded fetch. */
async function standIn(t, routes) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const address = `https://${req.headers.host}${req.url}`;
    seen.push({ address, cookie: req.headers.cookie });
    const { status = 200, headers = {}, body = '' } = routes[address] || { status: 404 };
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const transport = (url, options) => requestOnce(new URL(`http://127.0.0.1:${server.address().port}${url.pathname}${url.search}`), {
    ...options, headers: { ...options.headers, Host: url.host }, lookup: undefined, isAllowedAddress: () => true,
  });
  const ctx = { now: Date.now, fetchFn: (url, options) => safeFetch(url, { ...options, transport }) };
  const destinations = createDestinations(ctx, (address, signal) => fetchPage(ctx, address, { signal, opened: true }));
  return { seen, ctx, open: (url) => destinations.get(url) };
}

/** What the pane draws when the person asks for the website of an item. */
const draw = (answer, item = ITEM) => renderLinkPage({ url: item.sourceUrl, item, answer, original: true, website: Boolean(answer.website) });
const hasNoWall = (value) => assert.doesNotMatch(typeof value === 'string' ? value : JSON.stringify(value), /consent\.|before you continue|accounts\.google|\/sorry/i);

test('a redirect to a wall keeps the item, says one plain line, and never names the wall', async (t) => {
  const site = await standIn(t, {
    [STORY]: { status: 302, headers: { location: 'https://consent.google.com/m?continue=x' } },
    'https://consent.google.com/m?continue=x': { body: WALL },
    'https://track.example/a': { status: 302, headers: { location: 'https://harbourpost.example/consent?to=a' } },
    'https://harbourpost.example/consent?to=a': { body: ARTICLE },
    'https://track.example/b': { status: 302, headers: { location: 'https://www.google.com/sorry/index' } },
    'https://www.google.com/sorry/index': { status: 429 },
    'https://track.example/loop': { status: 302, headers: { location: 'https://accounts.google.com/x' } },
    'https://accounts.google.com/x': { status: 302, headers: { location: 'https://accounts.google.com/x' } },
  });
  for (const url of [STORY, 'https://track.example/a', 'https://track.example/b', 'https://track.example/loop']) {
    const answer = await site.open(url);
    assert.equal(answer.state, 'browser', url);
    assert.equal(answer.url, url);
    assert.equal(answer.website, '');
    hasNoWall(answer);
    const html = draw(answer, { ...ITEM, sourceUrl: url });
    hasNoWall(html);
    assert.match(html, /The ferry returns/);
    assert.match(html, /Repairs took all winter\./);
    assert.match(html, /Harbour Post only opens in your browser\./);
    assert.doesNotMatch(html, /<iframe/);
  }
  const page = await fetchPage(site.ctx, STORY);
  hasNoWall(page);
  const state = { isServerMode: true, getsArticles: true, openedId: ITEM.id, shortcuts: {}, articles: { [ITEM.id]: { state: page.state } } };
  assert.match(renderArticle(state, ITEM), /Harbour Post only opens in your browser\./);
});

test('an aggregator page that names no publisher is a wall too, and "Continue" on a consent page is not followed', async (t) => {
  const site = await standIn(t, {
    [STORY]: { body: '<!doctype html><title>Google News</title><body></body>' },
    'https://track.example/c': { status: 302, headers: { location: 'https://consent.youtube.com/m' } },
    'https://consent.youtube.com/m': { body: '<p>Click here to continue</p><a href="https://consent.youtube.com/save?yes=1">Continue</a>' },
  });
  const answer = await site.open(STORY);
  assert.equal(answer.state, 'browser');
  assert.doesNotMatch(draw(answer), /Google News|news\.google\.com<\/|<h\d[^>]*>[^<]*google/i);
  assert.equal((await site.open('https://track.example/c')).state, 'browser');
  assert.ok(site.seen.every(({ address, cookie }) => !address.includes('/save') && !cookie));
});

test('a site is framed only when its answer permits it, in a frame without access to the app', async (t) => {
  const site = await standIn(t, {
    'https://a.example/deny': { body: ARTICLE, headers: { 'x-frame-options': 'DENY' } },
    'https://a.example/none': { body: '<p>Map</p>', headers: { 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" } },
    'https://a.example/open': { body: ARTICLE },
  });
  const denied = await site.open('https://a.example/deny');
  assert.equal(denied.website, '');
  assert.match(draw(denied), /This site doesn’t allow being shown inside other apps\.[\s\S]*stone quay/);
  assert.doesNotMatch(draw(denied), /<iframe/);
  const none = await site.open('https://a.example/none');
  assert.equal(none.website, '');
  assert.doesNotMatch(draw({ ...none, blocks: undefined }), /<iframe/);
  assert.match(draw({ ...none, blocks: undefined }), /This site doesn’t allow being shown inside other apps\./);
  const open = await site.open('https://a.example/open');
  assert.equal(open.website, 'https://a.example/open');
  const frame = /<iframe[^>]*>/.exec(draw(open))[0];
  assert.match(frame, /sandbox="allow-scripts"/);
  assert.match(frame, /referrerpolicy="no-referrer"/);
  // No answer from the site, so nothing is known about frames: none is drawn.
  const paused = await createDestinations(site.ctx, async () => ({ state: 'refused' })).get('https://a.example/open');
  assert.equal(paused.website, '');
});

const feed = (description) => `<rss version="2.0"><channel><title>Harbour news</title><link>https://news.google.com/</link><item><guid isPermaLink="false">one</guid>
  <title>The ferry returns - Harbour Post</title><link>${STORY}</link><pubDate>${new Date(Date.now() - 3600_000).toUTCString()}</pubDate>
  <description><![CDATA[${description}]]></description><source url="https://harbourpost.example">Harbour Post</source></item></channel></rss>`;
const link = (url, words) => `<a href="${url}">${words}</a>`;
const urlOf = (description) => parseFeed(Buffer.from(feed(description)), { url: 'https://news.google.com/rss' }).entries[0].url;

test('only a publisher article link inside the entry replaces the aggregator link', () => {
  assert.equal(urlOf(link(DIRECT, 'The ferry returns')), DIRECT);
  assert.equal(urlOf(link(DIRECT, 'Read more')), DIRECT, 'on the site that <source> names');
  assert.equal(urlOf(link(STORY, 'The ferry returns')), STORY);
  assert.equal(urlOf(link('https://harbourpost.example/', 'Harbour Post')), STORY, 'a front page is not the article');
  assert.equal(urlOf(link('https://other.example/advert', 'Buy a boat')), STORY);
  assert.equal(urlOf(link(DIRECT, 'One') + link(`${DIRECT}-2`, 'Two')), STORY, 'no guess between two');
});

test('a stored item keeps its publisher name and takes the direct link at the next refresh', async (t) => {
  let description = link(STORY, 'The ferry returns');
  const app = await openPaper(t, { pages: { [FEED.url]: () => ({ status: 200, headers: { 'content-type': 'application/rss+xml' }, body: Buffer.from(feed(description)) }) } });
  const stored = async () => (await app.person('/api/items')).body.items.map(({ id, sourceUrl, sourceLabel }) => ({ id, sourceUrl, sourceLabel }));
  const [before] = await stored();
  assert.deepEqual([before.sourceUrl, before.sourceLabel], [STORY, 'Harbour Post']);
  description = link(DIRECT, 'The ferry returns');
  // The app itself asks a feed at most once a minute, so the second answer goes to the store as the refresher gives it.
  const at = Date.now();
  await app.store.recordFetch(FEED.url, parseFeed(Buffer.from(feed(description)), { url: FEED.url }).entries, { lastAttemptAt: at, lastSuccessAt: at });
  assert.deepEqual(await stored(), [{ ...before, sourceUrl: DIRECT }]);
});

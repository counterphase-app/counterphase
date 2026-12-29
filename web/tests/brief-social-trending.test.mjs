/** Social and Trending on the one-page Brief: how they are chosen, that no model is asked, and that they fit. Synthetic data only. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { briefControls } from '../src/places/brief/settings.js';
import { hidePart } from '../src/places/brief/parts.js';
import { briefSlot, socialPosts, socialSince } from '../src/places/brief/social.js';
import { noteOpened, noTopicMemory, trendingTopics } from '../src/places/brief/trendingPart.js';
import { renderBrief } from '../src/places/brief/views.js';
import { createStore } from '../src/state/store.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPaperPages, paper } from './server-reading-helpers.mjs';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const HOUR = 3_600_000;
const NOW = Date.now();
const LONG = 'The harbour clock runs three minutes fast again. The keeper says it is the cold, and that it will sort itself out by March, or by April if the wind stays in the east and the spring is late.';

const item = (id, kind, more = {}) => ({
  id, kind, status: 'active', pinned: false, title: `Title ${id}`, gist: '', body: LONG, author: `Author ${id}`, sourceLabel: `Source ${id}`,
  avatarInitials: 'AB', avatarTone: 'today', timestampLabel: '1h', chips: [], sortOrder: 1, publishedAt: NOW - HOUR, ...more,
});
let rank = 10;
const post = (id, more = {}) => item(id, 'social', {
  sourceUrl: `https://bsky.app/profile/${id}.example/post/1`, feedPlace: { place: 'more', rank: rank += 1 }, ...more,
  extra: { network: 'Bluesky', handle: `@${id}.example`, ...more.extra },
});

const story = (id, source) => item(id, 'reading', { sourceLabel: source, feedPlace: { place: 'more', rank: rank += 1 } });
const TOPIC_ITEMS = ['Alder', 'Birch', 'Cedar'].flatMap((source, s) => [1, 2, 3].map((n) => story(`t${n}-${s}`, source)));
const topic = (n, more = {}) => ({ key: `topic-${n}`, label: `Harbour topic ${n}`, why: 'Three sources report the electric ferry trials on the quay.', ids: [`t${n}-0`, `t${n}-1`, `t${n}-2`], ...more });

const ITEMS = [
  post('best', { feedPlace: { place: 'pick', rank: 1 }, summary: 'A made-up summary line', aiSummary: 'A made-up summary line' }),
  post('good', { extra: { network: 'Mastodon' } }),
  post('starred', { author: 'Rosa Bell', sourceLabel: 'Rosa Bell', hasPicture: true }),
  post('starred-again', { author: 'Rosa Bell', sourceLabel: 'Rosa Bell', extra: { handle: '@starred.example' } }),
  post('wanted', { ruledBy: 'more-1' }),
  post('private', { author: 'Rosa Bell', private: true, extra: { handle: '@hidden.example' } }),
  post('archived', { author: 'Rosa Bell', status: 'done', extra: { handle: '@gone.example' } }),
  post('old', { author: 'Rosa Bell', publishedAt: NOW - 60 * HOUR, extra: { handle: '@old.example' } }),
  post('weak', { feedPlace: { place: 'lower', rank: 2 } }),
  item('watch-1', 'video', { feedPlace: { place: 'more', rank: 90 }, durationSec: 600, media: { url: 'https://media.example/watch-1.mp4' } }),
  item('listen-1', 'podcast', { feedPlace: { place: 'more', rank: 91 }, durationSec: 900, media: { url: 'https://media.example/listen-1.mp3' } }),
  story('read-1', 'Harbour Journal'), story('read-2', 'The Estuary Post'),
  ...TOPIC_ITEMS,
];
for (const one of ITEMS.filter(({ id }) => id.startsWith('read-'))) one.feedPlace = { place: 'lead', rank: 0 };

/** The real store with a stand-in server; `calls` holds every request the page makes. */
async function openStore({ items = ITEMS, networks = ['bluesky', 'mastodon'], topics = [topic(1), topic(2), topic(3)], hidden = [] } = {}) {
  const calls = [];
  const load = async () => ({
    info: { mode: 'server', label: 'Server', readOnly: false }, items,
    chosen: { modules: [{ id: 'feeds', on: true }, { id: 'social', on: true }], sources: { feeds: true, social: true } },
    sources: { favourites: ['Rosa Bell'], networks }, x: { enabled: false },
    brief: { choices: { name: '', greeting: 'warm', days: [], birthday: '', parts: { order: [], hidden } } },
    ai: { state: 'ready', frontPage: { id: 'page-1', preparing: false, top: [], more: [], newCount: 0 } },
    rules: { list: [{ id: 'more-1', effect: 'more', label: 'More of Author wanted' }], felt: {}, proposals: [] },
    trending: { topics, updatedAt: NOW, hasAi: true },
  });
  const store = createStore({
    getInfo: () => ({ mode: 'server', label: 'Server', readOnly: false }), load, sync: load, saveItems: async () => {}, reset: load,
    callFeature: async (address) => { calls.push(address); return {}; },
  }, { themeStorage: memoryStorage(), interestStorage: memoryStorage() });
  await store.init();
  if (store.getState().section !== 'today') store.setSection('today');
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { store, calls };
}
const ids = (list) => list.map(({ id }) => id);
const keys = (list) => list.map(({ key }) => key);
const partOf = (html, id) => html.match(new RegExp(`<section class="bd-${id}"[\\s\\S]*?</section>`))?.[0] || '';

test('favourites first, then more like this, then the Feed’s order; one post for each account; never private, archived, old or weak', async () => {
  const { store } = await openStore();
  const state = store.getState();
  assert.deepEqual(ids(socialPosts(state, { now: NOW })), ['starred', 'wanted', 'best']);
  // The previous edition can be longer ago than a day.
  const paused = { ...state, server: { ...state.server, brief: { ...state.server.brief, edition: { slot: briefSlot(NOW) - 72 * HOUR, at: NOW - 71 * HOUR } } } };
  assert.equal(socialSince(state, NOW), NOW - 24 * HOUR);
  assert.equal(socialSince(paused, NOW), NOW - 71 * HOUR);
});

test('nothing that stands in Worth opening comes again, and a post has its own words without a summary line', async () => {
  const top = ITEMS.map((one) => (one.id === 'starred' ? { ...one, feedPlace: { place: 'lead', rank: 0 } } : one));
  const { store } = await openStore({ items: top });
  const html = renderBrief(store.getState(), true, NOW);
  assert.match(html.match(/aria-labelledby="part-picks"[\s\S]*?<\/section>/)[0], /data-id="starred"/);
  assert.equal(html.split('data-key="br-starred"').length, 2, 'once on the page');
  const social = partOf(html, 'social');
  assert.ok(social);
  assert.doesNotMatch(social, /data-id="starred"|data-id="private"/);
  assert.doesNotMatch(social, /ai-mark|made-up summary/);
  assert.match(social, /The harbour clock runs three minutes fast again/);
  assert.match(social, /data-action="select-item"/);
  assert.match(social, /data-section="social"/);
});

test('without a connected network there is no Social section', async () => {
  const { store } = await openStore({ networks: [] });
  assert.equal(partOf(renderBrief(store.getState(), true, NOW), 'social'), '');
});

const labels = (section) => [...section.matchAll(/<b dir="auto">([^<]*)<\/b>/g)].map(([, label]) => label);

test('Trending shows up to three topics at once: most sources first, then the newest, opened ones last; no model is asked', async () => {
  const single = [story('s1', 'The Verge'), story('s2', 'the  verge')];
  const more = [story('late-0', 'Alder'), story('late-1', 'Birch')].map((one) => ({ ...one, publishedAt: NOW - 1000 }));
  const newest = { ...TOPIC_ITEMS.find(({ id }) => id === 't2-0'), publishedAt: NOW - 60_000 };
  const { store, calls } = await openStore({
    items: [...ITEMS.map((one) => (one.id === 't2-0' ? newest : one)), ...single, ...more],
    topics: [{ key: 'late', label: 'Two sources only', ids: ['late-0', 'late-1'] }, topic(1), { key: 'single', label: 'One voice', ids: ['s1', 's2'] }, topic(2), topic(3)],
  });
  assert.deepEqual(keys(trendingTopics(store.getState())), ['topic-2', 'topic-1', 'topic-3', 'late']);
  const section = partOf(renderBrief(store.getState(), true, NOW), 'trending');
  assert.deepEqual(labels(section), ['Harbour topic 2', 'Harbour topic 1', 'Harbour topic 3']);
  assert.match(section, /3 sources · 3 items/);
  assert.equal(section.split('electric ferry trials').length, 2, 'the AI line stands on the first row only');
  assert.match(section, /class="bd-all" data-action="brief-trending-all">All 4 /);

  store.showTopic('topic-2');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(store.getState().feed.topic?.key, 'topic-2', 'the Feed shows its stories');
  store.setSection('today');
  assert.deepEqual(keys(trendingTopics(store.getState())), ['topic-1', 'topic-3', 'late', 'topic-2'], 'an opened topic sinks');
  assert.deepEqual(calls.filter((address) => /trending|edition|front-page/.test(address)), []);

  // An opened topic is news again once two more items came.
  const opened = noteOpened(noTopicMemory(), { key: 'before', ids: ['t2-0'] });
  assert.equal(keys(trendingTopics({ ...store.getState(), briefTopics: opened }))[0], 'topic-2');
});

test('an open topic shows its words in full, a post with its author, and Ask only where there is an AI', async () => {
  const said = post('said', { author: 'Rosa Bell', sourceLabel: 'Harbour voices', title: 'The first crossing' });
  const { store } = await openStore({ items: [...ITEMS, said], topics: [topic(1, { ids: ['t1-0', 't1-1', 'said'], new: 'The ferry sailed at nine.' }), topic(2)] });
  store.openTopicMore('topic-1');
  await new Promise((resolve) => setTimeout(resolve, 0));
  const state = store.getState();
  const section = partOf(renderBrief(state, true, NOW), 'trending');
  assert.equal(state.section, 'today');
  assert.match(section, /<li class="tr is-open"[^>]*><button[^>]*aria-expanded="true"/);
  assert.match(section, /The ferry sailed at nine\.<\/p><p class="tm-why" dir="auto">Three sources report the electric ferry trials on the quay\.<\/p>/);
  assert.match(section, /The first crossing<\/b><span class="tm-by"><span dir="auto">Rosa Bell<\/span> · <span dir="auto">Harbour voices<\/span> · <time/);
  assert.doesNotMatch(section, /topic-ask/);
  assert.match(partOf(renderBrief({ ...state, server: { ...state.server, ask: {} } }, true, NOW), 'trending'), /data-action="topic-ask"[^>]*>Ask about this</);
});

test('one topic stands alone without a link, and without topics there is no Trending', async () => {
  const section = partOf(renderBrief((await openStore({ topics: [topic(1)] })).store.getState(), true, NOW), 'trending');
  assert.deepEqual(labels(section), ['Harbour topic 1']);
  assert.match(section, /class="bd-all if-cut"/);
  assert.doesNotMatch(renderBrief((await openStore({ topics: [] })).store.getState(), true, NOW), /bd-trend/);
});

test('Trending is the first part of the side column', async () => {
  const html = renderBrief((await openStore()).store.getState(), true, NOW);
  const at = ['bd-side', 'part-trending', 'part-media', 'part-social'].map((mark) => html.indexOf(mark));
  assert.ok(at.every((one, index) => one > 0 && (!index || one > at[index - 1])), String(at));
});

test('each section has its own switch in the settings of the Brief, on by default', async () => {
  const { store } = await openStore();
  const controls = briefControls.briefParts(store.getState());
  assert.match(controls, /id="brief-part-social"[^>]*checked/);
  assert.match(controls, /id="brief-part-trending"[^>]*checked/);
  for (const part of ['social', 'trending']) {
    const { hidden } = hidePart(store.getState(), part, true);
    const html = renderBrief((await openStore({ hidden })).store.getState(), true, NOW);
    assert.equal(partOf(html, part), '', `${part} is off`);
    assert.ok(partOf(html, part === 'social' ? 'trending' : 'social'), 'the other stays');
  }
});

test('both fit at 1280 × 800 and other sizes without clipping, and the parts above keep their height', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const web = fileURLToPath(new URL('..', import.meta.url));
  const pages = {};
  for (const [name, hidden] of [['with', []], ['without', ['social', 'trending']]]) {
    const { store } = await openStore({ hidden });
    // The bar above the Brief is 72 high in the app (BOARD.top less the header band and the gaps).
    pages[`/${name}`] = `<!doctype html><link rel="stylesheet" href="/styles.css"><style>html,body{margin:0;height:100%}</style><div class="app route-design" style="display:flex;flex-direction:column;height:100vh"><div style="height:72px;flex:none"></div>${renderBrief(store.getState(), true, NOW)}</div>`;
  }
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    if (pages[pathname]) return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(pages[pathname]);
    const body = await fs.readFile(path.join(web, path.normalize(pathname))).catch(() => null);
    res.writeHead(body ? 200 : 204, { 'content-type': pathname.endsWith('.css') ? 'text/css' : 'application/octet-stream' }).end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await openBrowser();
  t.after(() => browser.close());
  const measure = () => {
    const shown = (css) => [...document.querySelectorAll(css)].filter((one) => one.getClientRects().length);
    const memo = document.querySelector('.bd-memo');
    const box = document.querySelector('.bd-more')?.getBoundingClientRect();
    const height = (css) => Math.round(document.querySelector(css)?.getBoundingClientRect().height || 0);
    return {
      board: Math.round(document.querySelector('.bd-in').getBoundingClientRect().width), room: Math.round(box?.height || 0),
      scrolls: memo.scrollHeight > memo.clientHeight + 1, media: height('.bd-media'), centre: height('.bd-centre'),
      posts: shown('.so').length, topics: shown('.tr').length,
      headings: shown('.bd-side h2').map((one) => one.textContent),
      cutTopics: shown('.bd-trend :is(.tr, .bd-h)').filter((one) => { const b = one.getBoundingClientRect(); const edge = document.querySelector('.bd-trend').getBoundingClientRect(); return b.bottom > edge.bottom + 0.5 || one.scrollHeight > one.clientHeight + 1; }).length,
      clipped: box ? shown('.bd-more :is(.so, .bd-h)').filter((one) => { const b = one.getBoundingClientRect(); return b.bottom > box.bottom + 0.5 || b.right > box.right + 0.5 || one.scrollHeight > one.clientHeight + 1; }).map((one) => one.className) : [],
      cut: shown('.so').filter((one) => { const text = one.querySelector('.so-text').getBoundingClientRect(); return text.bottom > one.getBoundingClientRect().bottom; }).length,
    };
  };
  for (const isDark of [false, true]) {
    const withParts = await browser.page(`http://127.0.0.1:${server.address().port}/with`, { width: 1280, height: 800, isDark });
    const without = await browser.page(`http://127.0.0.1:${server.address().port}/without`, { width: 1280, height: 800, isDark });
    for (const page of [withParts, without]) await page.until(() => document.readyState === 'complete' && getComputedStyle(document.querySelector('.bd')).display === 'flex');
    for (const [width, height] of [[1280, 800], [1280, 720], [1440, 900], [1440, 1200], [1440, 700], [1100, 680], [1100, 900]]) {
      await withParts.resize(width, height);
      await without.resize(width, height);
      const got = await withParts.run(measure);
      const before = await without.run(measure);
      const where = `${width} × ${height}: ${JSON.stringify(got)}`;
      assert.deepEqual({ scrolls: got.scrolls, clipped: got.clipped, cut: got.cut, cutTopics: got.cutTopics }, { scrolls: false, clipped: [], cut: 0, cutTopics: 0 }, where);
      assert.ok(got.media > 0, where);
      assert.deepEqual({ media: got.media, centre: got.centre }, { media: before.media, centre: before.centre }, where);
      assert.equal(got.headings.includes('Social'), got.posts > 0, where);
      assert.equal(got.headings.includes('Trending'), got.topics > 0, where);
      assert.ok(got.topics >= 2, where);
      if (height === 1200) assert.equal(got.topics, 3, where);
      if ((width === 1280 && height === 800) || height >= 900) assert.ok(got.posts && got.topics, where);
      if (height === 1200) assert.ok(got.posts >= 2, where);
    }
  }
});

test('in the page: a press opens the topic in its row and pushes the next part down; an item or "Open in Feed" leaves', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const names = ['Alder', 'Birch', 'Cedar'];
  const feeds = names.map((title) => ({ url: `https://${title.toLowerCase()}.example/feed`, title }));
  const subjects = ['Winter ferry', 'Harbour clock'];
  const pages = Object.fromEntries(feeds.map(({ url, title }) => [url, paper(subjects.flatMap((name, n) => [1, 2].map((part) => ({ id: `${title}-${n}-${part}`, title: `${name} ${part} by ${title}`, text: name, hoursAgo: part + n }))))]));
  let topics = [];
  const trending = { id: 'trending', start: async () => ({ status: (asker) => (asker.name === 'person' ? { topics, updatedAt: Date.now(), hasAi: true } : {}) }) };
  const server = await openPaperPages(t, { feeds, pages, modules: [trending] });
  topics = await Promise.all(subjects.map(async (label, n) => ({ key: `s${n}`, label, why: 'Three sources write about it, and none of them agrees with the others on the day. '.repeat(2).trim(), ids: await Promise.all(names.flatMap((title) => [1, 2].map((part) => server.idOf(`${label} ${part} by ${title}`)))) })));
  const page = await server.page('/feed', { width: 1280, height: 800 });
  await page.click('[data-action="nav"][data-section="today"]');
  await page.until(() => document.querySelectorAll('.tr').length === 2);
  const measure = () => page.run(() => {
    const trend = document.querySelector('.bd-trend');
    const next = trend.nextElementSibling?.getBoundingClientRect();
    return { items: document.querySelectorAll('.tr.is-open .tm-item').length, more: document.querySelector('.tm-rest')?.textContent, isToday: Boolean(document.querySelector('.bd')), height: trend.getBoundingClientRect().height, isClear: !next || next.top >= trend.getBoundingClientRect().bottom, isCut: [...document.querySelectorAll('.tr.is-open, .tm, .tm-why')].some((one) => one.scrollHeight > one.clientHeight + 1) };
  });
  const closed = await measure();
  await page.click('.tr-open[data-id="s0"]');
  await page.until(() => document.querySelector('.tr.is-open .tm'));
  const { height, ...open } = await measure();
  assert.deepEqual(open, { items: 5, more: '1 more', isToday: true, isClear: true, isCut: false });
  assert.ok(height > closed.height);
  await page.click('.tr-open[data-id="s1"]');
  await page.until(() => document.querySelector('.tr.is-open')?.dataset.key === 'tr-s1');
  assert.equal(await page.run(() => document.querySelectorAll('.tm').length), 1);
  await page.press('Escape');
  await page.until(() => !document.querySelector('.tm') && document.activeElement.matches('.tr-open[data-id="s1"]'));
  assert.deepEqual(await measure(), closed);

  await page.press('ArrowRight');
  await page.until(() => document.querySelector('.tm'));
  await page.click('.tm [data-action="show-topic"]');
  assert.match(await page.until(() => document.querySelector('.topic-chip')?.textContent), /Harbour clock/);
});

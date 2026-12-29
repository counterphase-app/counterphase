/** Trending at the top of the Feed: the row of topics, the filter it opens, and its two switches. Synthetic data only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { SETTINGS } from '../src/places/settings/table.js';
import { feedActions } from '../src/places/feed/actions.js';
import { pickTopics } from '../src/places/feed/trending.js';
import { renderTrendingStrip } from '../src/places/feed/trendingStrip.js';
import { createStore } from '../src/state/store.js';
import { NO_BROWSER } from './browser.mjs';
import { openPaperPages, paper } from './server-reading-helpers.mjs';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const NOW = Date.now();
const SOURCES = ['Alder', 'Birch', 'Cedar'];
const story = (id, sourceLabel, minutesAgo) => ({
  id, kind: 'reading', status: 'active', pinned: false, title: `Title ${id}`, gist: '', body: `Body ${id}`, author: sourceLabel, sourceLabel,
  avatarInitials: 'AB', avatarTone: 'world', timestampLabel: '1h', chips: [], sortOrder: 1, publishedAt: NOW - minutesAgo * 60_000,
});
const topicOf = (n, sources = SOURCES) => ({ topic: { key: `topic-${n}`, label: `Harbour topic ${n}`, ids: sources.map((_, s) => `t${n}-${s}`) }, items: sources.map((source, s) => story(`t${n}-${s}`, source, n * 10 + s)) });

async function openStore(made, storage = memoryStorage()) {
  const load = async () => ({
    info: { mode: 'server', label: 'Server', readOnly: false }, items: [...made.flatMap(({ items }) => items), story('other', 'Alder', 5)],
    chosen: { modules: [{ id: 'feeds', on: true }], sources: { feeds: true } }, sources: { favourites: [] }, x: { enabled: false },
    ai: { state: 'ready' }, trending: { topics: made.map(({ topic }) => topic), updatedAt: NOW, hasAi: true },
  });
  const store = createStore({ getInfo: () => ({ mode: 'server', label: 'Server', readOnly: false }), load, sync: load, saveItems: async () => {}, reset: load, callFeature: async () => ({}) },
    { themeStorage: storage, interestStorage: storage });
  await store.init();
  store.setSection('feed');
  return store;
}
const cards = (store) => [...renderTrendingStrip(store.getState()).matchAll(/class="tt"[^>]*data-id="([^"]+)"/g)].map(([, key]) => key);
const visible = (store) => store.getState().visibleItems.map(({ id }) => id).sort();

test('up to three topics, most sources first, and More opens the next ones; one source or no topics gives no strip at all', async () => {
  const store = await openStore([topicOf(1, ['Alder', 'Birch']), topicOf(2), topicOf(3), topicOf(4), topicOf(5)]);
  assert.deepEqual(cards(store), ['topic-2', 'topic-3', 'topic-4']);
  assert.match(renderTrendingStrip(store.getState()), />More</);
  store.toggleTrendingMore();
  assert.deepEqual(cards(store), ['topic-2', 'topic-3', 'topic-4', 'topic-5', 'topic-1']);
  store.openTopicMore('topic-1');
  assert.match(renderTrendingStrip(store.getState()), /data-id="topic-1" aria-expanded="true"[\s\S]*<li class="tts-under"[^>]*><div class="tm"/, 'an extra topic opens in place');
  assert.doesNotMatch(renderTrendingStrip(store.getState()), />Less<[\s\S]*ask-trending/, 'no Ask without an AI');
  store.toggleTrendingMore();
  assert.equal(cards(store).length, 3);
  assert.equal(renderTrendingStrip((await openStore([])).getState()), '');
  assert.equal(renderTrendingStrip((await openStore([topicOf(1, ['Alder', 'alder'])])).getState()), '');
});

test('Ask is in "More", also when there is one topic; topics of a longer look only fill up to three', async () => {
  const store = await openStore([topicOf(1)]);
  store.toggleTrendingMore();
  const state = store.getState();
  assert.doesNotMatch(renderTrendingStrip(state), />(More|Less)</, 'nothing more, and nobody to ask');
  const html = renderTrendingStrip({ ...state, server: { ...state.server, ask: {} } });
  assert.match(html, />Less<[\s\S]*No other topic has two sources right now\.[\s\S]*data-action="ask-trending">Ask what else is trending</);
  let asked;
  feedActions['ask-trending']({ store: { openAsk: (...args) => { asked = args; } } });
  assert.deepEqual(asked, [undefined, { isNew: true, draft: 'What else is trending in my Feed?' }], 'typed, not sent');

  const made = [1, 2, 3, 4, 5].map((n) => topicOf(n));
  const reserve = (from) => pickTopics(made.map(({ topic }, n) => ({ ...topic, ...(n >= from ? { reserve: true } : {}) })), made.flatMap(({ items }) => items)).length;
  assert.deepEqual([0, 1, 3, 4].map(reserve), [3, 3, 3, 4]);
});

test('a topic filters the Feed in place, and clearing it brings back the whole list and the selection', async () => {
  const store = await openStore([topicOf(1), topicOf(2)]);
  const before = { items: visible(store), selected: store.getState().selectedId };
  store.showTopic('topic-1');
  assert.deepEqual(visible(store), ['t1-0', 't1-1', 't1-2']);
  store.showTopic('topic-2');
  assert.deepEqual(visible(store), ['t2-0', 't2-1', 't2-2']);
  assert.equal(renderTrendingStrip(store.getState()), '');
  store.showAllOfFeed();
  assert.deepEqual({ items: visible(store), selected: store.getState().selectedId }, before);
  assert.deepEqual(cards(store), ['topic-1', 'topic-2'], 'each card keeps its place');
});

test('Hide leaves one line and is remembered in this browser; the switch in Settings takes the strip away', async () => {
  const storage = memoryStorage();
  const store = await openStore([topicOf(1), topicOf(2)], storage);
  store.foldTrending(true);
  assert.match(renderTrendingStrip(store.getState()).replace(/<[^>]+>/g, ''), /^Trending · 2 topics · Show$/);
  const again = await openStore([topicOf(1), topicOf(2)], storage);
  assert.deepEqual(cards(again), []);
  again.foldTrending(false);
  assert.equal(cards(again).length, 2);

  const setting = SETTINGS.find(({ id }) => id === 'feed.trending');
  assert.equal(setting.title, 'Show Trending in the Feed');
  assert.equal(setting.control.value(again.getState()), true, 'on by default');
  setting.control.set({ store: again }, false);
  assert.equal(renderTrendingStrip(again.getState()), '');
});

test('an open topic has its words in full, one item of each source first, five at most, and "N more"; looking is not a visit', async () => {
  const made = topicOf(1, ['Alder', 'Alder', 'Alder', 'Alder', 'Alder', 'Birch', 'Cedar']);
  const store = await openStore([{ ...made, topic: { ...made.topic, why: 'Three sources write about the clock.' } }, topicOf(2)]);
  assert.doesNotMatch(renderTrendingStrip(store.getState()), /class="tm"/);
  const before = visible(store);
  store.openTopicMore('topic-1');
  const html = renderTrendingStrip(store.getState());
  assert.match(html, /Three sources write about the clock\.<\/p>/);
  assert.deepEqual([...html.matchAll(/data-action="topic-item" data-id="([^"]+)"/g)].map(([, id]) => id), ['t1-0', 't1-5', 't1-6', 't1-1', 't1-2']);
  assert.match(html, />2 more</);
  assert.match(html, /data-action="show-topic" data-id="topic-1">Open in Feed/);
  assert.deepEqual(visible(store), before, 'the list is as it was');
  assert.equal(store.getState().briefTopics.opened.length, 0);
  store.noteTopicVisit();
  assert.equal(store.getState().briefTopics.opened.length, 1);
  store.openTopicMore('topic-2');
  assert.deepEqual([...renderTrendingStrip(store.getState()).matchAll(/class="tt"[^>]*data-id="([^"]+)" aria-expanded="true"/g)].map(([, id]) => id), ['topic-2'], 'one at a time');
  store.setSection('today');
  assert.equal(store.getState().feed.openTopic, null);
});

test('in the page: one row of equal height, a press opens the topic under it, "Open in Feed" filters, × and Escape return to the same place', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const feeds = SOURCES.map((title) => ({ url: `https://${title.toLowerCase()}.example/feed`, title }));
  const subjects = ['Winter ferry', 'Street lamps that nobody can switch off, and the people who tried to find the key', 'Harbour clock', 'Grey seals', 'Night market'];
  const pages = Object.fromEntries(feeds.map(({ url, title }, f) => [url, paper([
    ...subjects.map((name, n) => ({ id: `${title}-${n}`, title: `${name} by ${title}`, text: name, hoursAgo: 1 + n })),
    ...Array.from({ length: 12 }, (_, n) => ({ id: `${title}-x${n}`, title: `Something else ${n} from ${title}`, text: `Text ${n}`, hoursAgo: 8 + n + f / 4 })),
  ])]));
  let topics = [];
  const trending = { id: 'trending', start: async () => ({ status: (asker) => (asker.name === 'person' ? { topics, updatedAt: Date.now(), hasAi: true } : {}) }) };
  const server = await openPaperPages(t, { feeds, pages, modules: [trending] });
  topics = await Promise.all(subjects.map(async (label, n) => ({ key: `s${n}`, label, ids: await Promise.all(SOURCES.map((title) => server.idOf(`${label} by ${title}`))) })));
  const page = await server.page('/feed', { width: 1440, height: 900 });
  await page.until(() => document.querySelectorAll('.tt').length === 3);
  const row = () => page.run(() => {
    const boxes = [...document.querySelectorAll('.tt')].map((one) => one.getBoundingClientRect());
    return { heights: new Set(boxes.map(({ height }) => height)).size, tops: new Set(boxes.map(({ top }) => top)).size, tall: document.querySelector('.tts').getBoundingClientRect().height, page: document.documentElement.scrollWidth - innerWidth, scrolls: document.querySelector('.tts-row').scrollWidth > document.querySelector('.tts-row').clientWidth };
  });
  const wide = await row();
  assert.deepEqual([wide.heights, wide.tops, wide.page], [1, 1, 0]);
  assert.equal(await page.run(() => [...document.querySelectorAll('.tt .tr-facts')].filter((one) => one.scrollWidth > one.clientWidth).length), 0, 'the time is never cut');

  const panel = () => page.run(() => {
    const [box, row] = ['.tts > .tm', '.tts-row'].map((css) => document.querySelector(css)?.getBoundingClientRect());
    return box && { items: document.querySelectorAll('.tm-item').length, isUnder: box.top >= row.bottom, isWide: row.width - box.width < 8, chip: Boolean(document.querySelector('.topic-chip')), rows: document.querySelectorAll('.priority-list [data-feed-type]').length > 3, row: row.height };
  });
  const rowHeight = await page.run(() => document.querySelector('.tts-row').getBoundingClientRect().height);
  for (const close of ['press', 'Escape', 'ArrowLeft']) {
    if (close === 'press') await page.click('.tt[data-id="s1"]');
    else await page.press('ArrowRight');
    await page.until(() => document.querySelector('.tt[data-id="s1"]').getAttribute('aria-expanded') === 'true' && document.querySelector('.tm'));
    assert.deepEqual(await panel(), { items: 3, isUnder: true, isWide: true, chip: false, rows: true, row: rowHeight });
    if (close === 'press') await page.click('.tt[data-id="s1"]');
    else await page.press(close);
    await page.until(() => !document.querySelector('.tm') && document.activeElement.matches('.tt[data-id="s1"]'));
  }

  for (const leave of ['press', 'Escape']) {
    await page.run(() => { document.querySelector('.feed-col .lst').scrollTop = 60; });
    // The click of the test can scroll the card into view first, so the place is read as the press arrives.
    await page.run(() => document.addEventListener('pointerdown', () => { window.placeBefore = document.querySelector('.feed-col .lst').scrollTop; }, { capture: true, once: true }));
    if (leave === 'press') await page.click('.tt[data-id="s1"]');
    await page.until(() => document.querySelector('.tm'));
    const opened = await page.run(() => document.querySelector('.feed-col .lst').scrollTop);
    if (leave === 'press') assert.equal(opened, await page.run(() => window.placeBefore), 'the panel opens under its card, and the list does not jump');
    await page.run(() => document.addEventListener('pointerdown', () => { window.placeBefore = document.querySelector('.feed-col .lst').scrollTop; }, { capture: true, once: true }));
    await page.click('.tm [data-action="show-topic"]');
    const before = await page.run(() => window.placeBefore);
    assert.ok(before > 0, `the list is scrolled: ${before}`);
    assert.match(await page.until(() => document.querySelector('.priority-filter .topic-chip')?.textContent), /^Trending: Street lamps/);
    assert.equal(await page.run(() => document.querySelectorAll('.priority-list [data-feed-type]').length), 3);
    await page.until(() => document.activeElement.matches('.topic-chip .sf-clear'));
    if (leave === 'press') await page.click('.topic-chip .sf-clear');
    else await page.press('Escape');
    await page.until(() => !document.querySelector('.topic-chip') && document.querySelectorAll('.tt').length === 3);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(await page.run(() => document.querySelector('.feed-col .lst').scrollTop), before, `the place after ${leave}`);
    await page.until(() => document.activeElement.matches('.tt[data-id="s1"]'));
  }

  await page.press('Escape');
  await page.until(() => !document.querySelector('.tm'));

  await page.click('[data-action="toggle-trending-more"]');
  await page.until(() => document.querySelectorAll('.tts-rows .tt').length === 2);
  await page.click('.tts-rows .tt[data-id="s3"]');
  await page.until(() => document.querySelector('.tts-under .tm'));
  assert.deepEqual(await page.run(() => {
    const [card, box, rows] = ['.tts-rows .tt[data-id="s3"]', '.tts-under .tm', '.tts-rows'].map((css) => document.querySelector(css).getBoundingClientRect());
    return { isUnder: box.top >= card.bottom && box.top - card.bottom < 12, isWide: Math.abs(box.width - rows.width) < 1, items: document.querySelectorAll('.tm-item').length, cut: [...document.querySelectorAll('.tts-rows .tr-facts')].filter((one) => one.scrollWidth > one.clientWidth).length };
  }), { isUnder: true, isWide: true, items: 3, cut: 0 });
  await page.press('Escape');
  await page.until(() => !document.querySelector('.tm') && document.activeElement.matches('.tts-rows .tt'));
  await page.click('[data-action="toggle-trending-more"]');
  await page.until(() => !document.querySelector('.tts-rest'));
  await page.resize(320, 800);
  const narrow = await row();
  assert.deepEqual([narrow.heights, narrow.tops, narrow.tall, narrow.page, narrow.scrolls], [1, 1, wide.tall, 0, true]);
  await page.click('[data-action="fold-trending"]');
  await page.until(() => document.querySelector('.tts.is-folded'));
  await page.reload();
  assert.match(await page.until(() => document.querySelector('.tts.is-folded')?.innerText), /Trending · 5 topics · *\s*Show/);
});

/** Every item says when it is from, whether it is the newest of its series, and what came since. Invented data only. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { agentItem } from '../server/contract.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { indexSeries } from '../server/series.mjs';
import { renderBriefRow, renderMediaTile } from '../src/places/brief/board.js';
import { briefOnScreen } from '../src/places/brief/clock.js';
import { feedTopIds, keepSeen, newAbove } from '../src/places/brief/picks.js';
import { renderSocialPost } from '../src/places/brief/social.js';
import { renderTrendingTopic } from '../src/places/brief/trendingPart.js';
import { renderBrief } from '../src/places/brief/views.js';
import { renderDesignFeedRow } from '../src/places/feed/design-row.js';
import { feedLookOf } from '../src/places/feed/flow/state.js';
import { renderMailLine } from '../src/places/mail/rows.js';
import { mailSubline } from '../src/places/mail/message.js';
import { fullTime, renderTime, tickTimes, timeWords } from '../src/shared/itemTime.js';
import { renderNewer } from '../src/shared/series.js';
import { describe as describeFound, renderFind } from '../src/frame/find/views.js';
import { WIDGETS } from '../src/panel/widgets.js';
import { renderTurn } from '../src/places/ask/answer.js';
import { feedActions } from '../src/places/feed/actions.js';
import { renderLibrary } from '../src/places/library/views.js';
import { renderNowPlaying } from '../src/player/views.js';
import { renderReader } from '../src/reader/views.js';
import { createStore } from '../src/state/store.js';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const at = (...parts) => new Date(...parts).getTime();
const NOON = at(2026, 11, 22, 14, 30);
const NOW = Date.now();

const item = (id, kind, more = {}) => ({
  id, kind, status: 'active', pinned: false, title: `Title ${id}`, gist: '', body: 'Words about a harbour.', author: `Author ${id}`, sourceLabel: `Source ${id}`,
  avatarInitials: 'AB', avatarTone: 'today', timestampLabel: '1h', chips: [], sortOrder: 1, publishedAt: NOW - HOUR, ...more,
});

async function openStore(itemsNow) {
  const load = async () => ({
    info: { mode: 'server', label: 'Server', readOnly: false }, items: itemsNow(),
    chosen: { modules: [{ id: 'feeds', on: true }], sources: { feeds: true } }, sources: { favourites: [], networks: [] },
    brief: { choices: { name: '', greeting: 'warm', days: [], birthday: '', parts: { order: [], hidden: [] } } },
    ai: { state: 'ready', sortingJobs: { feed: { state: 'done' } }, frontPage: { id: 'page-1', preparing: false, top: [], more: [], newCount: 0 } },
    rules: { list: [], felt: {}, proposals: [] },
  });
  const store = createStore({
    getInfo: () => ({ mode: 'server', label: 'Server', readOnly: false }), load, sync: load, saveItems: async () => {}, reset: load, callFeature: async () => ({}),
  }, { themeStorage: memoryStorage(), interestStorage: memoryStorage() });
  await store.init();
  return store;
}

test('the label at each boundary', () => {
  const words = (when, form) => timeWords(when, NOON, form);
  assert.deepEqual([
    words(NOON), words(NOON - 59_000), words(NOON - MINUTE), words(NOON - 59 * MINUTE), words(NOON - HOUR), words(at(2026, 11, 22, 0, 0)),
    words(at(2026, 11, 21, 23, 59)), words(at(2026, 11, 21, 14, 5), 'wide'), words(at(2026, 11, 20, 9)), words(at(2026, 11, 16, 9)),
    words(at(2026, 11, 15, 9)), words(at(2025, 11, 10, 9)), words(at(2026, 11, 24, 9)), words(NaN),
  ], ['Just now', 'Just now', '1 min ago', '59 min ago', '13:30', '00:00', 'Yesterday', 'Yesterday 14:05', 'Sunday', 'Wednesday', '15 Dec', '10 Dec 2025', '24 Dec', '']);
  assert.equal(timeWords(at(2026, 11, 21, 23, 50), at(2026, 11, 22, 0, 2)), '12 min ago', 'across midnight');
  assert.equal(fullTime(at(2026, 11, 22, 14, 5), NOON), 'Tuesday 22 December, 14:05');
  assert.equal(fullTime(at(2025, 11, 22, 14, 5), NOON), 'Monday 22 December 2025, 14:05');
});

const dated = (html, name) => {
  const time = /<time[^>]*>/.exec(html)?.[0] || '';
  assert.match(time, /datetime="\d{4}-\d\d-\d\dT/, name);
  assert.match(time, /title="[^"]+"/, name);
  assert.match(time, /aria-label="[^"]+"/, name);
};
const FEED = { isServerMode: true, section: 'feed', items: [], feed: {}, server: {}, flow: {}, felt: {}, podcast: {}, mail: { details: {}, drafts: {} } };

test('every row type carries the time element', () => {
  const state = { ...FEED, section: 'today' };
  const episode = item('ep', 'podcast', { media: { url: 'https://media.example/ep.mp3' }, sourceLabel: 'Harbour Talk' });
  dated(renderBriefRow(state, item('read', 'reading')), 'Brief row');
  dated(renderMediaTile(state, episode, 0), 'media tile');
  dated(renderSocialPost(state, item('post', 'social'), 1), 'Brief social');
  dated(renderTrendingTopic(state, { key: 't', label: 'Ferry', ids: ['a'], sources: [item('a', 'reading')] }, 1), 'trending');
  for (const kind of ['reading', 'podcast', 'video', 'social']) dated(renderDesignFeedRow(FEED, item(kind, kind)), `Feed ${kind}`);
  const mail = item('m', 'mail', { mail: { box: 'inbox' } });
  dated(renderMailLine({ ...FEED, section: 'mail' }, mail), 'mail row');
  dated(mailSubline(FEED, mail), 'opened mail');
  assert.doesNotMatch(describeFound({ kind: 'reading', source: 'Field Notes', at: NOW }), /\d\d:\d\d/, 'Find has it in an element of its own');
});

test('so do the readers, the player, the side panel, the Library, search and Ask', async () => {
  const article = item('read', 'reading');
  const episode = item('ep', 'podcast', { media: { url: 'https://media.example/ep.mp3' }, durationSec: 900, positionSec: 100 });
  const mail = item('m', 'mail', { mail: { box: 'inbox' } });
  let items = [article, episode, item('film', 'video', { sourceUrl: 'https://www.youtube.com/watch?v=abc' }), item('post', 'social'), mail].map((one) => ({ ...one, saved: true, pinned: true }));
  const store = await openStore(() => items);
  const sections = { read: 'feed', ep: 'feed', film: 'feed', post: 'feed', m: 'mail' };
  for (const [id, section] of Object.entries(sections)) {
    store.setSection(section);
    store.selectItem(id, { openMobile: true });
    const state = store.getState();
    dated(renderReader(state), `reader ${id}`);
    assert.match(renderReader(state), /<time[^>]*data-tm="full"/, `reader ${id} in full`);
  }
  const base = store.getState();
  dated(renderNowPlaying({ ...base, podcast: { ...base.podcast, currentId: 'ep' } }, { inGlance: true }), 'Now playing');
  for (const id of ['pinned', 'continue']) dated(WIDGETS.find((one) => one.id === id).render(base), id);
  dated(renderLibrary({ ...base, section: 'saved', libraryTab: 'saved' }), 'Library');
  dated(renderTurn({ id: 't', state: 'done', text: 'Which?', parts: [], receipts: [], cards: [], sources: [{ id: 'read', title: 'Title read', kind: 'reading' }] }, base, { isLast: true }), 'Ask');
  dated(renderFind({ ...base, isServerMode: false, server: null, find: { ...base.find, isOpen: true, index: 0, query: 'title', help: { state: 'idle', results: [] }, answer: { query: 'title', words: ['title'], filters: [], results: [{ kind: 'reading', id: 'read', title: 'Title read', source: 'Field Notes', at: NOW - DAY }] } } }), 'Find');

  items = items.map((one) => ({ ...one, series: { newer: 2 } }));
  await store.syncServer();
  feedActions['open-newer']({ store, id: 'ep', root: { querySelector: () => null } });
  const opened = store.getState();
  assert.deepEqual([opened.section, opened.feed.sourceFilter?.name, feedLookOf(opened)], ['feed', 'Source ep', 'list']);
  store.setFeedLook('cards');
  assert.equal(feedLookOf(store.getState()), 'cards', 'the person can still choose another look');
});

test('the minute tick updates a label and touches nothing that is still true', () => {
  const node = (when, form = 'short') => {
    let writes = 0;
    let text = timeWords(when, NOON, form);
    return {
      getAttribute: (name) => (name === 'datetime' ? new Date(when).toISOString() : form),
      get textContent() { return text; },
      set innerHTML(html) { writes += 1; text = html.replace(/<[^>]+>/g, ''); },
      get writes() { return writes; },
    };
  };
  const [recent, old] = [node(NOON - 5 * MINUTE), node(NOON - 9 * DAY)];
  tickTimes({ querySelectorAll: () => [recent, old] }, NOON + MINUTE);
  assert.deepEqual([recent.textContent, recent.writes, old.writes], ['6 min ago', 1, 0]);
  assert.match(renderTime(NOON, { now: NOON }), /data-tm="short"/);
});

const SHOW = 'https://harbour.example/feed.xml';
const stored = (id, days, more = {}) => [id, { id, kind: 'podcast', feedUrl: SHOW, publishedAt: NOW - days * DAY, ...more }];

test('Latest on the newest episode, "2 newer" on an older one, nothing for private items', () => {
  const items = new Map([stored('new', 0), stored('mid', 2), stored('old', 5), stored('alone', 1, { feedUrl: 'https://other.example/feed' })]);
  const marked = (isPrivate, more = {}) => {
    const list = [...items.values()].map((one) => ({ ...one, status: 'active', private: isPrivate(one.id), ...more[one.id] }));
    return Object.fromEntries(indexSeries({ items, isPrivate }).mark(list).map(({ id, series }) => [id, series]));
  };
  const nobody = () => false;
  assert.deepEqual(marked(nobody), { new: { latest: true }, mid: { newer: 1 }, old: { newer: 2 }, alone: undefined });
  for (const gone of [{ status: 'done' }, { hiddenBy: { id: 'r' } }]) {
    assert.deepEqual(marked(nobody, { new: gone }), { new: { latest: true }, mid: undefined, old: { newer: 1 }, alone: undefined }, 'counts only what its list shows');
  }

  const row = (more) => renderDesignFeedRow(FEED, item('ep', 'podcast', { sourceLabel: 'Harbour Talk', ...more }));
  assert.match(row({ series: { latest: true } }), />Latest<\/span><time/);
  assert.match(row({ series: { newer: 2 } }), /data-action="open-newer"[^>]*aria-label="2 newer from Harbour Talk"[^>]*>2 newer</);
  assert.doesNotMatch(row({ series: { newer: 2 }, private: true }) + row({ series: { latest: true }, private: true }), /newer|Latest/);
  assert.equal(renderNewer({ ...FEED, feed: { sourceFilter: { kind: 'source' } } }, item('ep', 'podcast', { series: { newer: 2 } })), '', 'not inside that source');
  assert.equal(feedLookOf({ flow: { desktopLook: 'cards' }, feed: { sourceFilter: { newestFirst: true } } }), 'list');

  assert.deepEqual(marked((id) => id === 'new'), { new: undefined, mid: undefined, old: { newer: 1 }, alone: undefined }, 'a private item is neither marked, counted nor hinted at');
  assert.equal('series' in agentItem(item('ep', 'podcast', { series: { newer: 2 } })), false, 'agents');
});

test('a new episode takes the mark from the one before it', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'latest-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const store = await openFeedStore({ dataDir });
  const episode = (n, days) => ({ guid: `e${n}`, kind: 'podcast', title: `Episode ${n}`, url: `https://harbour.example/${n}`, publishedAt: NOW - days * DAY, media: { url: `https://harbour.example/${n}.mp3`, mimeType: 'audio/mpeg' } });
  const marks = () => Object.fromEntries(store.withSeries(store.listItems([{ url: SHOW, title: 'Harbour Talk' }])).map(({ title, series }) => [title, series]));
  await store.recordFetch(SHOW, [episode(1, 5), episode(2, 3)], {});
  assert.deepEqual(marks(), { 'Episode 1': { newer: 1 }, 'Episode 2': { latest: true } });
  await store.recordFetch(SHOW, [episode(1, 5), episode(2, 3), episode(3, 0)], {});
  assert.deepEqual(marks(), { 'Episode 1': { newer: 2 }, 'Episode 2': { newer: 1 }, 'Episode 3': { latest: true } });
});

test('Saved says when the person saved it, not when they last touched it', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saved-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  let time = NOW - 10 * DAY;
  const store = await openFeedStore({ dataDir, now: () => time });
  const page = (n) => ({ guid: `p${n}`, title: `Page ${n}`, url: `https://harbour.example/p${n}`, publishedAt: NOW - 11 * DAY });
  await store.recordFetch(SHOW, [page(1), page(2)], {});
  const list = () => store.withSavedTimes(store.listItems([{ url: SHOW, title: 'Harbour Talk' }]));
  const [mine, agents] = list().map(({ id }) => id);
  const savedAt = (id) => list().find((one) => one.id === id).savedAt;
  await store.applyChanges({ changes: [{ id: mine, saved: true }] }, { by: 'person' });
  await store.applyChanges({ changes: [{ id: agents, saved: true }] }, { by: 'agent' });
  time = NOW;
  await store.applyChanges({ changes: [{ id: mine, read: true, pinned: true }] }, { by: 'person' });
  assert.deepEqual([savedAt(mine), savedAt(agents)], [NOW - 10 * DAY, undefined]);
  assert.equal('savedAt' in agentItem(list().find((one) => one.id === mine)), false, 'agents');
  const items = [item('kept', 'reading', { saved: true, savedAt: NOW - 10 * DAY }), item('undated', 'reading', { saved: true })];
  const html = renderLibrary({ ...(await openStore(() => items)).getState(), section: 'saved', libraryTab: 'saved' });
  assert.equal(html.match(/>saved <time /g)?.length, 1);
});

test('the newest message of a conversation says Latest', () => {
  const mail = item('m', 'mail', { mail: { box: 'inbox' } });
  const state = (when) => ({ ...FEED, mail: { details: { m: { conversation: [{ id: 'x', at: when }] } } } });
  assert.match(mailSubline(state(NOW - DAY), mail), /Latest/);
  assert.doesNotMatch(mailSubline(state(NOW), mail), /Latest/);
  assert.doesNotMatch(mailSubline(FEED, mail), /Latest/, 'one message');
});

const pick = (id, rank, days, more = {}) => item(id, 'reading', { publishedAt: NOW - days * DAY, feedPlace: { place: 'pick', rank }, score: 70, ...more });

test('the Brief order gives way with age, and a pin does not', () => {
  assert.deepEqual(feedTopIds([pick('old', 0, 12), pick('a', 1, 0.2), pick('b', 2, 0.5), pick('c', 3, 3)], NOW), ['a', 'b', 'c', 'old']);
  assert.deepEqual(feedTopIds([pick('old', 0, 12, { pinned: true }), pick('a', 1, 0.2)], NOW), ['old', 'a']);
  assert.deepEqual(feedTopIds([pick('strong', 0, 1.5), pick('new', 1, 0)], NOW), ['strong', 'new'], 'gently');
});

test('what was seen stays, and a newer pick above it is counted', () => {
  const fresh = ['n', 'a', 'b', 'c'].map((id) => ({ id }));
  const ids = (list) => list.map(({ id }) => id);
  assert.deepEqual(ids(keepSeen(fresh, ['a', 'b'])), ['a', 'b', 'n', 'c']);
  assert.equal(newAbove(fresh, ['a', 'b'], new Set(['a', 'b', 'c']), 5), 1);
  assert.equal(newAbove(fresh, ['a', 'b'], new Set(['a', 'b', 'c', 'n']), 5), 0, 'only what came since');
  assert.equal(newAbove([{ id: 'n', private: true }, { id: 'a' }], ['a'], new Set(['a']), 5), 0, 'private');
});

test('what stands above a pick on the screen counts as seen, also when it was scrolled past', (t) => {
  const before = globalThis.window;
  globalThis.window = { innerHeight: 100 };
  t.after(() => { globalThis.window = before; });
  const row = (id, top, height = 40) => ({ dataset: { id }, getBoundingClientRect: () => ({ top, bottom: top + height, height }) });
  const rootOf = (rows) => ({ querySelectorAll: (selector) => (selector.startsWith('.bd-rows') ? rows : []) });
  assert.deepEqual(briefOnScreen(rootOf([row('a', -60), row('b', -10), row('hidden', 0, 0), row('c', 90), row('d', 140)])), { rows: ['a', 'b', 'c'], tiles: [] });
  assert.deepEqual(briefOnScreen(rootOf([row('a', 140)])).rows, []);
});

test('a better pick that arrives replaces an unseen one and waits behind "1 new" when the rows were seen', async () => {
  let items = [pick('a', 0, 0.1), pick('b', 1, 0.1)];
  const store = await openStore(() => items);
  store.setSection('today');
  const rows = () => [...renderBrief(store.getState(), true).matchAll(/<li class="br[^>]*data-key="br-([^"]+)"/g)].map(([, id]) => id);
  const arrive = async (id, rank) => {
    items = [pick(id, rank, 0), ...items];
    await store.syncServer();
  };
  await arrive('first', -1);
  assert.deepEqual(rows(), ['first', 'a', 'b'], 'nobody saw the rows yet');
  assert.doesNotMatch(renderBrief(store.getState(), true), /brief-show-new/);

  store.setBriefSight(() => ({ rows: ['first', 'a', 'b'], tiles: [] }));
  await arrive('second', -2);
  assert.deepEqual(rows().slice(0, 3), ['first', 'a', 'b'], 'nothing on the screen moves');
  assert.match(renderBrief(store.getState(), true), /data-action="brief-show-new" data-show="rows"[^>]*>1 new</);

  store.setBriefSight(null);
  store.showNewInBrief('rows');
  assert.deepEqual(rows(), ['second', 'first', 'a', 'b']);
  assert.doesNotMatch(renderBrief(store.getState(), true), /brief-show-new/);
});

test('"Latest" can be read in every theme', async () => {
  const css = await fs.readFile(new URL('../src/shared/itemTime.css', import.meta.url), 'utf8');
  const [, ground, ink] = /\.nw-latest \{[^}]*background: var\(--([a-z]+)[^;]*; color: var\(--([a-z]+)/.exec(css);
  const themes = await fs.readFile(new URL('../src/design/reference.css', import.meta.url), 'utf8');
  const light = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((one) => (one <= 0.03928 ? one / 12.92 : ((one + 0.055) / 1.055) ** 2.4)).reduce((sum, one, at) => sum + one * [0.2126, 0.7152, 0.0722][at], 0);
  for (const name of ['.app', '.app.mist', '.app.dark', '.app.harbour']) {
    const rule = themes.split('\n').find((line) => line.startsWith(`${name}{--bg:`));
    const [a, b] = [ground, ink].map((token) => light(new RegExp(`--${token}:(#[0-9A-Fa-f]{6})`).exec(rule)[1])).sort((x, y) => y - x);
    assert.ok((a + 0.05) / (b + 0.05) >= 4.5, `${name}: ${((a + 0.05) / (b + 0.05)).toFixed(2)}`);
  }
});

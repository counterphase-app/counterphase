/** The star beside the filters of the Feed and of Mail (finding 73): favourites only. Invented data only. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { feedActions } from '../src/places/feed/actions.js';
import { handleKeydown } from '../src/frame/keyboard.js';
import { renderMain } from '../src/frame/list.js';
import { renderFeedSourceButton, renderSourceMenuBody, sourceFilterForItem, sourceMenuDataFor, isFavouritesOnly } from '../src/places/feed/sourceFilter.js';
import { visibleMail } from '../src/places/mail/list.js';
import { displayedInboxGroups } from '../src/places/mail/inboxReview.js';
import { renderMailPage } from '../src/places/mail/page.js';
import { createStore } from '../src/state/store.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startListWorld } from './list-presentation-fixture.mjs';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const NOW = new Date(2026, 11, 21, 12).getTime();
const item = (id, kind, sourceLabel, more = {}) => ({
  id, kind, status: 'active', pinned: false, read: false, saved: false, title: `Title ${id}`, gist: '', body: `Body of ${id}.`, sourceLabel, author: sourceLabel,
  avatarInitials: 'HJ', avatarTone: 'world', timestampLabel: '2 h', publishedAt: NOW - 3600_000, sortOrder: 1, priority: 'normal', ...more,
});
const WORLD = [
  item('a1', 'reading', 'Harbour Journal', { title: 'Clock tower repairs' }),
  item('a2', 'reading', 'Harbour Journal', { title: 'Winter tide schedule' }),
  item('a3', 'reading', 'The Estuary Post', { title: 'Footbridge clockwork' }),
  item('a4', 'reading', 'The Estuary Post', { author: 'Rosa Bell', title: 'Rosa on the clock' }),
  item('p1', 'podcast', 'The Long Tide', { media: { url: 'https://tide.example/1.mp3', mimeType: 'audio/mpeg' } }),
  item('p2', 'podcast', 'Slow Boats', { media: { url: 'https://boats.example/1.mp3', mimeType: 'audio/mpeg' } }),
  item('s1', 'social', 'Rosa Bell', { extra: { network: 'Mastodon' } }),
  item('s2', 'social', 'Noor Halden', { extra: { network: 'Bluesky' } }),
  item('sv', 'reading', 'The Estuary Post', { saved: true, title: 'Saved bridge essay' }),
];

async function open({ favourites = ['Harbour Journal', 'Rosa Bell', 'The Long Tide'], storage = memoryStorage(), items = WORLD } = {}) {
  const info = { mode: 'server', label: 'Server', readOnly: false };
  const load = async () => ({
    info, items, sources: { favourites, networks: ['bluesky', 'mastodon'] }, x: { enabled: false },
    chosen: { modules: ['feeds', 'podcasts', 'youtube', 'social', 'mail'].map((id) => ({ id, on: true })), sources: { feeds: 2, podcasts: 2, social: 2 } },
  });
  const store = createStore({ getInfo: () => info, load, sync: load, saveItems: async () => {}, reset: load }, {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, viewStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('feed');
  return store;
}
const shown = (store) => store.getState().visibleItems.map(({ id }) => id).sort();
const press = (store, on, extra = {}) => feedActions['favourites-only']({ store, el: { dataset: { place: 'feed', on: String(on) }, hasAttribute: () => true, ...extra } });

test('the star and the menu entry are one state, in every Feed tab, with a source and with words', async () => {
  const store = await open();
  assert.match(renderFeedSourceButton(store.getState()), /aria-pressed="false" aria-label="Show favourites only"[\s\S]*All sources/);
  press(store, true);
  const on = renderFeedSourceButton(store.getState());
  assert.match(on, /aria-pressed="true" aria-label="Showing favourites only"[\s\S]*<span class="sf-lb">Favourites<\/span>/);
  const menu = () => renderSourceMenuBody(sourceMenuDataFor(store.getState()), store.getState().feed.sourceFilter, { favouritesOnly: isFavouritesOnly(store.getState()) }).listHtml;
  assert.match(menu(), /role="menuitemcheckbox" aria-checked="true" data-sf-kind="favourites"/);
  assert.match(menu(), /aria-checked="false" data-sf-kind="all"/);

  assert.deepEqual(shown(store), ['a1', 'a2', 'a4', 'p1', 's1']);
  for (const [section, ids] of [['reading', ['a1', 'a2', 'a4']], ['podcast', ['p1']], ['social', ['s1']]]) {
    store.setSection(section);
    assert.deepEqual(shown(store), ids, section);
  }
  store.setSection('feed');
  store.setQuery('clock');
  assert.deepEqual(shown(store), ['a1', 'a4']);
  store.setQuery('');
  store.setFeedSource(sourceFilterForItem(WORLD[2]));
  assert.deepEqual(shown(store), ['a4'], 'a favourite writer in a chosen source');
  assert.match(renderFeedSourceButton(store.getState()), /aria-pressed="true"[\s\S]*The Estuary Post/);

  // Escape in the list clears the source and leaves the star.
  const target = { tagName: 'BUTTON', closest: (css) => (css === '[data-part="list"]' ? {} : null) };
  handleKeydown({ key: 'Escape', target, preventDefault() {} }, store);
  assert.equal(store.getState().feed.sourceFilter, null);
  handleKeydown({ key: 'Escape', target, preventDefault() {} }, store);
  assert.equal(isFavouritesOnly(store.getState()), true);
  // Library is not filtered.
  store.goTo({ section: 'feed', status: 'saved' });
  assert.deepEqual(shown(store), ['sv']);
  store.setSection('feed');
  press(store, false);
  assert.equal(shown(store).length, WORLD.length);
});

test('the choice is kept in this browser, for the Feed and Mail apart', async () => {
  const storage = memoryStorage();
  const first = await open({ storage });
  press(first, true);
  const again = await open({ storage });
  assert.equal(isFavouritesOnly(again.getState()), true);
  assert.equal(again.getState().mail.favouritesOnly, false);
  again.setSection('today');
  again.setSection('feed');
  assert.deepEqual(shown(again), ['a1', 'a2', 'a4', 'p1', 's1']);
  again.setMailFavouritesOnly(true);
  press(again, false);
  const third = await open({ storage });
  assert.deepEqual([third.getState().feed.favouritesOnly, third.getState().mail.favouritesOnly], [false, true]);
});

test('an empty list says why, and Show all brings everything back', async () => {
  const none = await open({ favourites: [] });
  press(none, true);
  assert.match(renderMain(none.getState(), true), /No favourites yet\. Star a source or author to see them here\.[\s\S]*press the star[\s\S]*data-on="false">Show all</);
  const quiet = await open({ favourites: ['Never Seen Weekly'] });
  press(quiet, true);
  quiet.setFeedSource(sourceFilterForItem(WORLD[0]));
  assert.match(renderMain(quiet.getState(), true), /Nothing new from your favourites\.[\s\S]*Show all</);
  press(quiet, false, { hasAttribute: () => false });
  assert.equal(shown(quiet).length, WORLD.length, 'also the source');
});

test('Mail: favourite senders in the inbox, with groups and counts of what is shown', () => {
  const at = Date.now();
  const mail = (id, author, more = {}) => ({ id, kind: 'mail', title: `Letter ${id}`, author, sourceLabel: 'Home', gist: '', body: '', status: 'active', publishedAt: at - 3600_000, chips: [], mail: { account: 'mail:home', box: 'inbox', conversation: id, count: 1, group: 'good' }, ...more });
  const items = [
    mail('m1', 'Ana Borel <ana@choir.example>', { personFavourite: true }), mail('m2', 'Milo Low <milo@choir.example>'), mail('m3', 'Tess Row <tess@quay.example>'),
  ];
  const state = (more = {}, list = [{ id: 'home', source: 'mail:home', label: 'Home', ai: 'agent', state: 'ok' }]) => ({
    section: 'mail', statusFilter: 'active', query: '', items, place: { id: 'mail' }, ready: true, view: { density: { mail: 'balanced' }, folded: [], whole: [], batches: {} },
    server: { mail: { list } }, mail: { isOn: true, account: '', lists: {}, details: {}, drafts: {}, folder: null, favouritesOnly: true, ...more },
  });
  const ids = (value) => visibleMail(value).map(({ id }) => id);
  assert.deepEqual(ids(state()), ['m1']);
  assert.deepEqual(ids(state({ favouritesOnly: false })).sort(), ['m1', 'm2', 'm3']);
  const grouped = state({ inboxGrouping: 'type' });
  assert.deepEqual(displayedInboxGroups(grouped, visibleMail(grouped)).map((group) => group.items.map(({ id }) => id)), [['m1']], 'Archive all acts on what is shown');
  // Older mail from the mailbox has no mark of its own: its address says it.
  const old = [mail('old1', 'Ana Borel <ANA@choir.example>'), mail('old2', 'Milo Low <milo@choir.example>')];
  const searching = { ...state({}), query: 'letter' };
  searching.mail.lists = new Proxy({}, { get: () => ({ items: old, isAnswered: true }) });
  assert.deepEqual(ids(searching), ['old1']);
  // In Archived and in a private account the star is not drawn, so nothing is held back.
  assert.equal(ids({ ...state(), statusFilter: 'later', items: items.map((one) => ({ ...one, status: 'later' })) }).length, 3);
  assert.equal(ids(state({}, [{ id: 'home', source: 'mail:home', label: 'Home', ai: 'none', state: 'ok' }])).length, 3);
  const nobody = { ...state(), items: items.slice(1), visibleItems: [] };
  assert.match(renderMailPage(nobody, true), /aria-label="Showing favourite senders only"[\s\S]*No mail here from a favourite sender\.[\s\S]*data-place="mail" data-on="false">Show all</);
});

const story = (title, sourceLabel, author, h, score, more = {}) => ({ kind: 'reading', title, sourceLabel, author, h, score, why: 'About the harbour you follow.', body: 'The harbour office posts the new times each Monday. '.repeat(6), ...more });
const stories = [
  story('The quay bridge reopens on Friday', 'Harbour Journal', 'Rosa Bell', 1, 92),
  story('New moorings for the winter', 'River Chronicle', 'Ellis Knox', 2, 90),
  story('The lighthouse keeper retires', 'The Estuary Post', 'Noor Halden', 3, 88),
  story('Tide tables, explained by a pilot', 'Harbour Journal', 'Ines Marlow', 4, 86),
  story('A quieter engine for the ferry', 'River Chronicle', 'Ellis Knox', 5, 84),
  story('What the old charts got right', 'The Estuary Post', 'Bram Oakes', 6, 82),
];
const letter = (from, subject, ago, text) => ({ from, subject, ago, text });
const mails = [
  letter('Odile Farrow <odile@farrow.example>', 'Friday’s book stall', 1, 'Could you take 13:00 to 16:00 on Friday?\n\nOdile'),
  letter('Ana Borel <ana@choir.example>', 'Choir rehearsal', 2, 'Rehearsal starts at six on Thursday.'),
  letter('Milo Low <milo@choir.example>', 'Programme proof', 3, 'A proof is ready for you to read.'),
  letter('Tess Rowan <tess@quay.example>', 'Paint for the hull', 4, 'Two tins of blue are in the shed.'),
  letter('Ana Borel <ana@choir.example>', 'Scores for the spring', 5, 'The new scores are at the hall.'),
];

test('in the page: one press, no second row from 320 to 1440, and kept after a reload', { skip: NO_BROWSER, timeout: 160_000 }, async (t) => {
  const app = await startListWorld(t, { stories, mails });
  await app.call('sources/favourites', { name: 'Harbour Journal', on: true });
  await app.call('people/favourite', { id: (await app.call('items')).items.find(({ title }) => title === 'Choir rehearsal').id, on: true });
  await app.call('layout/change', { theme: 'black' });
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const shots = process.env.FAVOURITES_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  const page = await browser.page(`${app.origin}/feed`, { width: 1440, height: 900, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});` });
  const star = (place, on) => page.until((where, pressed) => {
    const el = document.querySelector(`.fvo-star[data-place="${where}"]`);
    return el?.checkVisibility() && el.getAttribute('aria-pressed') === String(pressed);
  }, place, on);
  // The star may not cost a line: the row is as high without it.
  const measure = (row) => page.run((css) => {
    const pair = document.querySelector('.fvo');
    const line = pair.closest(css);
    const box = pair.getBoundingClientRect();
    const withStar = line.getBoundingClientRect().height;
    const tops = new Set([...pair.children].map((el) => Math.round(el.getBoundingClientRect().top)));
    // As before the star: the bare menu in the pair's place.
    const bare = document.createElement('span');
    bare.style.cssText = 'display:inline-flex;flex:none;height:38px';
    const menu = pair.lastElementChild.cloneNode(true);
    if (css !== '.priority-filter') menu.style.cssText = 'padding:0 10px;gap:6px;flex:none';
    bare.append(menu);
    pair.replaceWith(bare);
    const without = line.getBoundingClientRect().height;
    bare.replaceWith(pair);
    return { withStar, without, tops: tops.size, inside: box.left >= 0 && box.right <= innerWidth, page: document.documentElement.scrollWidth <= innerWidth };
  }, row);
  const rowTitles = () => page.run(() => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].filter((el) => el.checkVisibility()).map((el) => el.textContent));

  for (const [place, row, yes, no] of [['feed', '.priority-filter', 'quay bridge reopens', 'New moorings'], ['mail', '.mail-design-head > .row', 'Choir rehearsal', 'Programme proof']]) {
    await page.resize(1440, 900);
    await page.goTo(`${app.origin}/${place}`);
    await star(place, false);
    await page.until((text) => document.querySelector('[data-part="list"]')?.textContent.includes(text), no);
    if (shots) await page.picture(path.join(shots, `favourites-${place}-off-1440.png`));
    for (const on of [false, true]) {
      if (on) await page.click('.fvo-star');
      await star(place, on);
      for (const width of [320, 360, 390, 768, 1100, 1440]) {
        await page.resize(width, 900);
        const got = await measure(row);
        assert.deepEqual(got, { withStar: got.without, without: got.without, tops: 1, inside: true, page: true }, `${place} ${width} ${on}`);
      }
    }
    await page.until((text) => !document.querySelector('[data-part="list"]').textContent.includes(text), no);
    assert.ok((await rowTitles()).some((text) => text.includes(yes)));
    await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 700 });
    if (shots) await page.picture(path.join(shots, `favourites-${place}-on-1440.png`));
    await page.reload();
    await star(place, true);
    assert.ok((await rowTitles()).every((text) => !text.includes(no)));
  }
  assert.deepEqual(page.problems ?? [], []);
});

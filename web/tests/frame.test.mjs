import test from 'node:test';
import assert from 'node:assert/strict';

import { createDemoAdapter } from '../src/adapter/demoAdapter.js';
import { readAddress, readInitialAddress, writeAddress } from '../src/frame/address.js';
import { renderAppHtml } from '../src/frame/app.js';
import { renderMenu, renderTabs } from '../src/frame/menu.js';
import { findEverything } from '../src/frame/find/views.js';
import { handleKeydown } from '../src/frame/keyboard.js';
import { KEYS, keysIn } from '../src/frame/keys.js';
import { chosenSections, placeOf, placesFrom } from '../src/frame/placeList.js';
import { resolveAllowedAssetPath } from '../serve.mjs';
import { createStore } from '../src/state/store.js';
import { NO_BROWSER } from './browser.mjs';
import { openDemo, openPanelTab } from './page-helpers.mjs';

const memory = () => {
  const saved = new Map();
  return { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => void saved.set(key, value), removeItem: (key) => void saved.delete(key) };
};
async function openStore(storage = memory()) {
  const store = createStore(createDemoAdapter({ storage }), { themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null });
  await store.init();
  return { store, storage, state: () => store.getState(), html: () => renderAppHtml(store.getState()) };
}
const press = (store, key, more = {}) => handleKeydown({ key, target: { tagName: 'BODY' }, preventDefault() {}, ...more }, store, {});
const ALL = ['today', 'mail', 'event', 'reading', 'video', 'podcast', 'social', 'saved', 'note'];
const modules = (...off) => ({ modules: ['mail', 'calendar', 'feeds', 'youtube', 'podcasts', 'social', 'notes'].map((id) => ({ id, on: !off.includes(id) })) });

test('the menu follows the modules of the person, and leaves no gap for what is off', () => {
  const items = [];
  const places = (chosen) => placesFrom(chosenSections({ visibleSectionIds: ALL, chosen, items }, false), chosen);
  assert.deepEqual(places(null).map(({ id, key }) => `${key} ${id}`), ['1 brief', '2 mail', '3 calendar', '4 feed', '5 saved']);
  assert.deepEqual(places(modules('mail')).map(({ id, key }) => `${key} ${id}`), ['1 brief', '2 calendar', '3 feed', '4 saved']);
  assert.ok(!places(modules('feeds', 'youtube', 'podcasts', 'social')).some(({ id }) => id === 'feed'), 'Feed goes when nothing is in it');

  const own = modules();
  own.modules.find(({ id }) => id === 'podcasts').ownTab = true;
  assert.ok(places(own).some(({ id, label }) => id === 'listen' && label === 'Listen'));
  const feed = places(own).find(({ id }) => id === 'feed');
  assert.deepEqual(feed.parts.map(({ section }) => section), ['reading', 'video', 'social'], 'a part with its own place leaves Feed');
  assert.equal(placeOf(places(null), 'podcast').id, 'feed');
  assert.equal(placeOf(places(null), 'note').id, 'saved');

  const reordered = { modules: [...modules().modules].reverse() };
  const order = places(reordered).map(({ id }) => id);
  assert.deepEqual([...order.slice(0, 2), order.at(-1)], ['brief', 'feed', 'saved']);
});

test('every place has an address that leads back to it, and the server knows it', async () => {
  const { store, state } = await openStore();
  const at = (address) => readAddress(new URL(address, 'http://127.0.0.1'));
  for (const section of ['today', 'mail', 'feed', 'reading', 'podcast', 'saved', 'note']) {
    store.setSection(section);
    const address = writeAddress(state());
    assert.equal(at(address).section, section);
    assert.equal(resolveAllowedAssetPath(new URL(address, 'http://127.0.0.1').pathname), 'index.html');
  }
  store.setSection('mail');
  store.setStatusFilter('later');
  assert.equal(writeAddress(state()), '/mail?show=later');
  store.setStatusFilter('active');
  const [first] = state().visibleItems;
  assert.equal(writeAddress(state()), '/mail', 'what nobody opened is not in the address');
  store.selectItem(first.id);
  assert.deepEqual(at(writeAddress(state())), { section: 'mail', status: undefined, itemId: first.id, setting: null });
  assert.equal(writeAddress(state(), { isCover: true }), '/mail', 'a closed item that would cover the list does not open again');
  store.openSetting('mail.density');
  assert.equal(writeAddress(state()), '/settings#mail.density');
  assert.equal(at('/settings#mail.density').setting, 'mail.density');
  assert.equal(at('/nonsense').section, 'today');
  assert.equal(resolveAllowedAssetPath('/nonsense'), null);
});

test('folding, "N more" and how much is shown work for each place, and are remembered', async () => {
  const { store, storage, state, html } = await openStore();
  store.setSection('mail');
  store.toggleFold('mail:rest');
  assert.match(html(), /data-id="mail:rest" aria-expanded="false"/);
  store.setDensity('mail', 'calm');
  assert.match(html(), /How much is shown: Just the essentials/);
  store.setSection('feed');
  assert.doesNotMatch(html(), /density-seg/, 'Feed header has no segmented amount control');
  assert.equal(state().view.density.feed, undefined, 'each place has its own');
  store.setSection('today');
  assert.doesNotMatch(html(), /density-seg/, 'Brief header has no segmented amount control');

  const again = await openStore(storage);
  assert.equal(again.state().view.density.mail, 'calm');
  assert.deepEqual(again.state().view.folded, ['mail:rest']);
  assert.equal(state().items.every(({ status }) => Boolean(status)), true);
});

test('the side panel holds what the person wants in it, in their order', async () => {
  const { store, storage, html } = await openStore();
  store.openPanel('glance');
  store.editGlance();
  assert.match(html(), /Add widgets/);
  assert.deepEqual(store.getState().panel.order, ['month', 'tasks']);
  assert.doesNotMatch(html(), /data-widget="(?:continue|note)"/);
  await store.addWidget('continue');
  await store.addWidget('note');
  assert.match(html(), /data-widget="note"/);
  store.removeWidget('note');
  assert.doesNotMatch(html(), /data-widget="note"/);
  assert.match(html(), /Add widgets/);
  store.addWidget('note');
  store.moveWidget('note', -1);
  store.placeWidget('note', 'continue');
  const order = store.getState().panel.order;
  assert.equal(order.indexOf('note') + 1, order.indexOf('continue'));
  store.foldWidget('note');
  assert.doesNotMatch(html(), /id="quick-note"/);
  const again = await openStore(storage);
  assert.deepEqual(again.state().panel.order, order);
  assert.deepEqual(again.state().panel.folded, ['note']);
});

test('a quick note is kept without leaving what is open', async () => {
  const { store, state } = await openStore();
  store.setSection('mail');
  const { selectedId } = state();
  store.createNote({ title: '', body: 'Buy bread', isQuick: true });
  assert.equal(state().selectedId, selectedId);
  assert.ok(state().items.some((item) => item.kind === 'note' && item.body === 'Buy bread'));
});

test('find looks at places, items and settings, and names the best first', async () => {
  const { store, state, html } = await openStore();
  store.openFind();
  assert.equal(findEverything(state())[0].results[0].title, 'Brief');
  store.typeInFind('class trip');
  const items = findEverything(state()).find(({ title }) => title === 'In Counterphase');
  assert.match(items.results[0].title, /Class trip/);
  store.typeInFind('dark');
  assert.ok(findEverything(state()).some(({ results }) => results.some(({ id }) => id === 'modules.theme')));
  store.typeInFind('<img src=x>');
  assert.match(html(), /Nothing found/);
  assert.doesNotMatch(html(), /<img/);
});

test('a private item is marked everywhere and gets no words of an AI', async () => {
  const { store, state, html } = await openStore();
  store.setSection('mail');
  const [item] = state().visibleItems;
  store.selectItem(item.id);
  await store.setPrivate(item.id, true);
  assert.match(html(), /class="lock"/);
  assert.match(html(), /class="private-pill"/);
  assert.doesNotMatch(html(), new RegExp(`data-id="${item.id}"[\\s\\S]{0,900}item-gist"><b>`));
  store.openPanel('summary');
  assert.match(html(), /Counterphase won’t ask your agent to read it\. An agent that has its own access can still do so\./);
  await store.setPrivate(item.id, false);
  assert.doesNotMatch(html(), /class="private-pill"/);
  store.togglePrivate(item.id);
  assert.match(html(), /class="private-pill"/);
  store.undo();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.doesNotMatch(html(), /class="private-pill"/);
});

test('the keyboard and its overview come from the same table', async () => {
  const { store, state, html } = await openStore();
  for (const place of state().places) {
    press(store, place.key);
    assert.equal(state().place.id, place.id);
    store.toggleShortcuts(true);
    for (const { label } of keysIn(state())) assert.ok(html().includes(`<dd>${label}</dd>`), `${place.id}: ${label}`);
    store.toggleShortcuts(false);
  }
  for (const row of KEYS) {
    if (row.keys.length) assert.ok(row.shown.some((shown) => !/[⌘⌃]/.test(shown)), `${row.label} also works without ⌘`);
    for (const key of row.keys) assert.equal(press(store, key, { target: { tagName: 'TEXTAREA' } }), false, `${key} while typing`);
  }
});

test('the same key does what the place needs', async () => {
  const { store, state } = await openStore();
  store.setSection('podcast');
  const episode = state().selectedItem;
  press(store, ' ');
  assert.equal(state().podcast.playingId, episode.id);
  const before = state().selectedItem.positionSec;
  press(store, 'ArrowRight');
  assert.equal(state().selectedItem.positionSec, before + 30);
  press(store, ']');
  assert.equal(state().podcast.speed, 1.25);
  store.setSection('mail');
  press(store, ']');
  assert.equal(state().panel.isOpen, true, 'elsewhere it is the side panel');
  press(store, 'P', { shiftKey: true });
  assert.equal(state().podcast.playingId, null, '⇧P pauses from anywhere');
  press(store, 'e');
  assert.equal(state().canUndo, true);
  press(store, 'z', { metaKey: true });
  assert.equal(state().canUndo, false);
  assert.equal(press(store, 'z', { metaKey: true, target: { tagName: 'INPUT' } }), false, 'in a field it takes back the typing');
  press(store, ',');
  assert.equal(state().section, 'settings');
  assert.equal(press(store, 'e'), false, 'nothing can be done to an item from Settings');
});

test('ArrowDown keeps moving when focus is on a row open button, and leaves radio and range controls alone', async () => {
  const { store, state } = await openStore();
  store.setSection('today');
  const openButton = () => ({
    tagName: 'BUTTON',
    type: 'button',
    closest: (selector) => (selector === '.brief .item-card' ? { dataset: { id: state().selectedId } } : null),
  });
  const first = state().selectedId;
  assert.equal(press(store, 'ArrowDown', { target: openButton() }), true);
  const second = state().selectedId;
  assert.notEqual(second, first, 'first ArrowDown moves selection');
  assert.equal(press(store, 'ArrowDown', { target: openButton() }), true);
  const third = state().selectedId;
  assert.notEqual(third, second, 'second ArrowDown keeps moving when focus is on button.open');
  assert.equal(press(store, ' ', { target: openButton() }), false, 'space still belongs to the button');
  for (const type of ['radio', 'range']) {
    for (const target of [{ tagName: 'INPUT', type }, { type }]) {
      assert.equal(press(store, 'ArrowDown', { target }), false, `ArrowDown on ${type} is left alone`);
      assert.equal(press(store, 'ArrowUp', { target }), false, `ArrowUp on ${type} is left alone`);
    }
  }
  assert.equal(state().selectedId, third);
});

test('primary navigation keeps optional places in the profile menu', async () => {
  const { store, state, html } = await openStore();
  const base = state();
  const withProjects = {
    ...base,
    places: [...base.places, { id: 'progress', label: 'Projects', icon: 'projects', tone: 'agents', sections: ['progress'], key: 'P' }],
  };
  const tabs = renderTabs(withProjects);
  assert.deepEqual([...tabs.matchAll(/class="tab [^"]+"[^>]*>[\s\S]*?<span>([^<]+)<\/span>/g)].map((m) => m[1]), ['Brief', 'Feed', 'Mail']);
  const header = renderMenu(withProjects);
  assert.match(header, /data-menu="phone-places"/);
  assert.doesNotMatch(header, /data-section="progress"/);
  store.setSection('feed');
  store.selectItem(state().selectedId);
  const feedHtml = html();
  assert.match(feedHtml, /<div class="commands-strip">[\s\S]*?<\/div>\s*<button[^>]*class="btn is-dots"/);
});

const browser = { skip: NO_BROWSER, timeout: 60_000 };
const place = () => [location.pathname + location.search + location.hash, document.title];

test('Feed previews selection and returns to the list address on close', async () => {
  const at = (path) => readInitialAddress(new URL(path, 'http://127.0.0.1'));
  assert.equal(at('/').section, 'today');
  const home = new URL('http://127.0.0.1/');
  const places = [{ id: 'feed', sections: ['feed', 'reading'] }, { id: 'saved', sections: ['saved'] }];
  assert.equal(readInitialAddress(home, { places, section: 'mail', visibleSectionIds: ['today', 'reading', 'saved'] }).section, 'today');
  assert.equal(readInitialAddress(home, { places, section: 'mail', visibleSectionIds: ['reading', 'saved'] }).section, 'feed');
  assert.equal(readInitialAddress(home, { places: places.slice(1), section: 'mail', visibleSectionIds: ['saved'] }).section, 'saved');
  assert.equal(at('/brief').section, 'today');
  assert.equal(at('/?item=story').section, 'today');
  assert.equal(at('/settings#ai').setting, 'ai');
  const { store, state, html, storage } = await openStore();
  assert.equal(state().panel.opensByItself, false);
  store.fitPanel('wide');
  assert.equal(state().panel.isOpen, false);
  store.togglePanel(true);
  assert.equal((await openStore(storage)).state().panel.opensByItself, true);
  store.goTo(at('/feed'));
  const selected = state().selectedId;
  assert.ok(selected, 'the store automatically selected a row');
  const serverFeedHtml = () => renderAppHtml({ ...state(), isServerMode: true });
  store.setFeedLook('stories');
  assert.match(serverFeedHtml(), /data-look="stories" aria-pressed="true">Overview/);
  store.setFeedLook('list');
  assert.equal(state().selectedId, selected);
  // Newest is chosen in the Feed's sort menu, and the four lists replace the type menu (design of 21 December).
  assert.match(serverFeedHtml(), /data-menu="feedSort" aria-haspopup="menu" aria-label="Sort: Newest"/);
  assert.match(serverFeedHtml(), /class="feed-lists"/);
  store.setFeedLook('stories');
  assert.equal(state().selectedId, selected);
  assert.match(html(), /class="shell editorial-home"/);
  assert.match(html(), /class="detail-col feed-preview/);
  press(store, 'j');
  assert.match(html(), /class="shell editorial-home"/);
  store.selectItem(state().selectedId);
  assert.match(html(), /class="detail-col/);
  assert.doesNotMatch(html(), /class="shell editorial-home"/);
  press(store, 'Escape');
  assert.equal(writeAddress(state()), '/feed');
  assert.match(html(), /class="shell editorial-home"/);
});

test('Feed reader opens and closes across desktop and mobile history', browser, async (t) => {
  const demo = await openDemo(t);
  for (const width of [1180, 390]) {
    const page = await demo.page('/', { width, height: 850 });
    await page.until(() => location.pathname === '/brief' && document.querySelector('.brief'));
    const tab = width > 860 ? '.menu' : '.tabs';
    assert.deepEqual(await page.run((selector) => [...document.querySelectorAll(`${selector} [data-action=nav]`)].map((button) => button.dataset.section), tab), width > 860 ? ['today', 'feed', 'mail', 'saved'] : ['today', 'feed', 'mail']);
    await page.click(`${tab} [data-section="feed"]`);
    const home = () => Boolean(document.querySelector('.shell.editorial-home') && location.pathname === '/feed' && !location.search);
    await page.until(home);
    assert.equal(await page.run(() => document.querySelector('.feed-preview')?.checkVisibility({ visibilityProperty: true }) === true), width > 860);
    await page.click('.item-card .item');
    await page.until(() => Boolean(document.querySelector('.detail-col:not(.is-empty)') && location.search.startsWith('?item=')));
    if (width > 860) {
      await page.until(() => !document.querySelector('[data-pane="list"]').hidden);
      assert.ok(await page.run(() => document.querySelector('.feed-col').getBoundingClientRect().width < innerWidth / 2));
    }
    const path = (await page.run(place))[0];
    await page.run(() => history.back());
    await page.until(home);
    await page.run(() => history.forward());
    await page.until(() => document.querySelector('.detail-col:not(.is-empty)'));
    if (width > 860) await page.press('Escape');
    else await page.click('.back-pill');
    await page.until(home);

    await page.goTo(demo.origin + path);
    await page.until(() => document.querySelector('.detail-col:not(.is-empty)'));
    if (width > 860) await page.press('Escape');
    else await page.click('.back-pill');
    await page.until(home);
    await page.click('.menu [data-menu="phone-places"]');
    await page.until(() => [...document.querySelectorAll('[role="menu"][aria-label="Profile"] button')]
      .some((item) => item.textContent.trim() === 'Settings'));
  }
});

test('back, forward, a reload and a link lead to the same place', browser, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/mail');
  assert.deepEqual(await page.run(place), ['/mail', 'Mail · Counterphase']);
  await page.click('.menu [data-section="feed"]');
  await page.click('.pills [data-section="podcast"]');
  assert.deepEqual(await page.run(place), ['/feed/listen', 'Feed · Counterphase']);
  await page.run(() => history.back());
  await page.until(() => location.pathname === '/feed');
  await page.run(() => history.back());
  await page.until(() => location.pathname === '/mail');
  assert.equal(await page.run(() => document.querySelector('.list-head h1').textContent), 'Mail');
  await page.run(() => history.forward());
  await page.until(() => location.pathname === '/feed');

  await page.goTo(`${demo.origin}/settings#modules.theme`);
  await page.until(() => document.querySelector('#setting-modules\\.theme.is-target'));
  await page.goTo(`${demo.origin}/mail`);
  await page.until(() => document.querySelector('.item-card'));
  await page.run(() => document.querySelectorAll('.item-card .item')[1].click());
  const opened = await page.run(() => [location.search, document.querySelector('.detail-title').textContent]);
  assert.match(opened[0], /^\?item=/);
  await page.goTo(`${demo.origin}/mail${opened[0]}`);
  await page.until(() => document.querySelector('.detail-title'));
  assert.equal(await page.run(() => document.querySelector('.detail-title').textContent), opened[1]);
  assert.deepEqual(page.problems.filter((problem) => !problem.includes('favicon')), []);
});

test('on a phone the open item covers the list, and Back uncovers it', browser, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/mail', { width: 390, height: 844, isPhone: true });
  const isCovered = () => document.querySelector('#app').dataset.mobileDetail === 'open';
  await page.run(() => document.querySelector('.item-card .item').focus());
  await page.press('Enter');
  await page.until(isCovered);
  await page.until(() => document.activeElement.matches('.back-pill'));
  assert.ok(await page.run(() => document.querySelector('[data-part="list"]').inert));
  await page.press('Escape');
  await page.until(() => document.activeElement.matches('.item-card .item'));
  await page.until(() => document.querySelector('#app').dataset.mobileDetail === 'closed');
  assert.equal(await page.run(() => location.pathname), '/mail');
  assert.equal(await page.run(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing sticks out');
});

test('Glance leaves at least 400 pixels for the desktop Mail reader', browser, async (t) => {
  const demo = await openDemo(t);
  for (const width of [1440, 1180, 1100, 1024, 1020, 1019, 1004, 961, 960, 900]) {
    const page = await demo.page('/mail', { width, height: 800 });
    assert.equal(await page.run(() => document.querySelector('.app-root').dataset.panel), 'closed');
    await openPanelTab(page, 'glance');
    const [reader, panel, list] = await page.run(() => ['.detail-col', '.panel', '.feed-col'].map((name) => {
      const element = document.querySelector(name);
      const { left, right, width: wide } = element.getBoundingClientRect();
      return { left, right, wide, visibility: getComputedStyle(element).visibility };
    }));
    assert.ok(reader.right <= panel.left + 1, `${width}: the panel covers nothing`);
    assert.ok(reader.wide >= 400, `${width}: there is room to read`);
    assert.equal(list.visibility, width < 1020 ? 'hidden' : 'visible', `${width}: the list folds only below 1020 pixels`);
    if (width >= 1020) assert.ok(list.wide >= 280, `${width}: the list has room`);
    assert.equal(await page.run(() => document.querySelector('.pane-handle[data-pane="list"]').hidden),
      width < 1020, `${width}: the list grip follows the list`);
    await page.click('.panel-head [data-action="toggle-panel"]');
    await page.close();
  }
});

test('find works with the keyboard only, and gives the focus back', browser, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/mail');
  await page.press('g');
  await page.until(() => document.activeElement.id === 'find-input');
  await page.type('patient pour');
  await page.press('Enter');
  await page.until(() => document.querySelector('.detail-title')?.textContent === 'The patient pour');
  assert.equal(await page.run(() => location.pathname), '/feed');
  await page.press('?');
  await page.until(() => document.querySelector('.overlay .keys'));
  await page.press('Escape');
  await page.until(() => !document.querySelector('.overlay'));
});

import test from 'node:test';
import assert from 'node:assert/strict';

import { renderAppHtml } from '../src/frame/app.js';
import { chooseNotices } from '../src/places/calendar/settings.js';
import { findSettings } from '../src/places/settings/search.js';
import { sectionOf, SETTING_SECTIONS, SETTINGS, settingsShown } from '../src/places/settings/table.js';
import { NO_BROWSER } from './browser.mjs';
import { openDemo } from './page-helpers.mjs';
import { everything, openDemoStore } from './settings-helpers.mjs';

test('every setting stands once in the table, with a title, a control and other words for it', () => {
  assert.equal(new Set(SETTINGS.map(({ id }) => id)).size, SETTINGS.length);
  const sections = SETTING_SECTIONS.map(({ id }) => id);
  for (const { id, title, synonyms, control } of SETTINGS) {
    assert.ok(sections.includes(sectionOf(id)), id);
    assert.ok(title && control?.kind, id);
    if (id === 'general.projects') continue;
    assert.ok(synonyms.length >= 3, `${id} has too few other words`);
    assert.ok(synonyms.every((word) => word === word.toLowerCase()), id);
  }
});

test('the search finds every setting by its title and by each of its other words', async () => {
  const demo = (await openDemoStore()).getState();
  const server = everything(demo);
  const found = new Set();
  for (const state of [demo, server]) {
    for (const setting of settingsShown(state)) {
      found.add(setting.id);
      for (const words of [setting.title, ...setting.synonyms]) {
        assert.ok(findSettings(state, words).some((result) => result.setting.id === setting.id), `${setting.id} is not found by “${words}”`);
      }
    }
  }
  assert.deepEqual(SETTINGS.filter(({ id }) => !found.has(id)).map(({ id }) => id), [
    'general.phone', // no iPhone app yet: shown only once the connection is on
    'general.whatItDoes', 'general.projects',
    'modules.tree', 'modules.changes',
    'brief.work', 'privacy.sessions',
  ], 'only deliberately archived settings can be absent from both surfaces');
});

test('every setting that is shown has its row, its control and an address', async () => {
  const store = await openDemoStore();
  for (const { id, control } of settingsShown(store.getState())) {
    store.openSetting(id);
    const html = renderAppHtml(store.getState());
    assert.match(html, new RegExp(`class="setting [^"]*is-target[^"]*" id="setting-${id}"`), id);
    if (control.kind !== 'custom') assert.match(html, new RegExp(`id="control-${id}"`), id);
  }
});

test('the settings work in a real browser and stay after a reload', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page();
  await page.goTo(`${demo.origin}/settings`);
  const choices = await page.run(async () => {
    const { SETTINGS } = await import('/src/places/settings/table.js');
    return SETTINGS.filter(({ control }) => control.kind === 'choice').map(({ id }) => id);
  });
  /** By its address, as a link does, without loading the page again for each of them. */
  const open = async (id) => {
    await page.run((setting) => void (location.hash = setting), id);
    return page.until((setting) => location.hash === `#${setting}` && document.querySelector('.setting') && (document.getElementById(`setting-${setting}`) ? 'yes' : 'no'), id);
  };
  const wanted = {};
  for (const id of choices) {
    if ((await open(id)) === 'no') continue;
    wanted[id] = await page.run((setting) => {
      const select = document.getElementById(`control-${setting}`);
      select.value = [...select.options].find((option) => !option.selected).value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return select.value;
    }, id);
  }
  assert.ok(Object.keys(wanted).length > 8);
  // The one choice over the three amounts follows them: the places were changed after it.
  await open('general.showAmount');
  wanted['general.showAmount'] = await page.run(() => document.getElementById('control-general.showAmount').value);
  await page.run(() => location.reload());
  for (const [id, value] of Object.entries(wanted)) {
    await open(id);
    assert.equal(await page.run((setting) => document.getElementById(`control-${setting}`).value, id), value, id);
  }
  // Search with the keyboard only: the first result is one press on Enter away.
  await page.press('/');
  await page.type('colour');
  await page.until(() => document.querySelector('.setting-open.is-first'));
  await page.press('Enter');
  await page.until(() => location.hash === '#modules.theme');
  assert.deepEqual(page.problems, []);
});

test('chooseNotices treats missing, throwing or rejecting Notification as denied', async () => {
  const original = globalThis.Notification;
  const calls = [];
  const store = { setNotices: (isAllowed, note) => calls.push([isAllowed, note]) };
  try {
    delete globalThis.Notification;
    assert.equal(await chooseNotices(store, true), false);
    globalThis.Notification = Object.assign(function Notification() {}, {
      requestPermission() { throw new TypeError('blocked'); },
    });
    assert.equal(await chooseNotices(store, true), false);
    globalThis.Notification = Object.assign(function Notification() {}, {
      requestPermission() { return Promise.reject(new Error('rejected')); },
    });
    assert.equal(await chooseNotices(store, true), false);
    globalThis.Notification = Object.assign(function Notification() {}, {
      requestPermission() { return Promise.resolve('granted'); },
    });
    assert.equal(await chooseNotices(store, true), true);
  } finally {
    if (original === undefined) delete globalThis.Notification;
    else globalThis.Notification = original;
  }
  assert.deepEqual(calls.slice(0, 3).map(([isAllowed, note]) => [isAllowed, Boolean(note)]), [[false, true], [false, true], [false, true]]);
  assert.deepEqual(calls[3], [true, undefined]);
});

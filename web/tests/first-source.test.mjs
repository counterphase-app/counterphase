/** A part of Counterphase that is on has its place, also before anything is connected to it. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { chosenSections } from '../src/frame/placeList.js';
import { NO_BROWSER } from './browser.mjs';
import { openNewPage, openNewServer } from './new-server-helpers.mjs';

const skip = NO_BROWSER;
const MENU = () => [...document.querySelectorAll('.nav-list .nav > span:not(.tile):not(.nav-count)')].map((name) => name.textContent);

test('a module that is on is in the menu without a source, and one that is off is not', () => {
  const shown = (modules) => chosenSections({ visibleSectionIds: ['reading', 'mail', 'event'], chosen: { modules }, items: [] }, true);
  assert.deepEqual(shown([{ id: 'mail', on: true }, { id: 'calendar', on: true }, { id: 'feeds', on: true }]), ['mail', 'event', 'reading']);
  assert.deepEqual(shown([{ id: 'mail', on: false }, { id: 'calendar', on: true }, { id: 'feeds', on: true }]), ['event', 'reading']);
});

test('only the person is told how many sources each module has', async (t) => {
  const server = await openNewServer(t, { accounts: [{ id: 'a'.repeat(12), type: 'mail', label: 'Home' }], feeds: [{ url: 'https://site.example/feed', title: 'Site' }, { url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1', title: 'Channel' }] });
  const chosen = async (ask) => (await ask('/api/items')).body.chosen;
  assert.deepEqual((await chosen(server.person)).sources, { feeds: 1, youtube: 1, mail: 1 });
  assert.equal((await chosen(server.agent)).sources, undefined);
});

test('the Feed and the calendar offer their first source too', { skip }, async (t) => {
  const page = await openNewPage(t, await openNewServer(t), '/feed');
  await page.until(() => document.querySelector('.empty-state h2')?.textContent === 'Add a source to your Feed');
  await page.click('#first-source');
  await page.until(() => document.querySelector('dialog[open]'));
  await page.goTo(`${await page.run(() => location.origin)}/calendar`);
  await page.until(() => document.querySelector('.cal-notices #first-source'));
  await page.click('#first-source');
  await page.until(() => document.querySelector('.mail-dialog form'));
  assert.match(await page.run(() => document.querySelector('.mail-dialog').innerText), /calendar/i);
});

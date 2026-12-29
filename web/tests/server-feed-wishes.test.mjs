/** More and less like this where the Feed is read: in the list, in Flow and in Focus. Invented data only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createRulesModule } from '../server/modules/rules/index.mjs';
import { NO_BROWSER } from './browser.mjs';
import { FEED, openPaperPages, paper } from './server-reading-helpers.mjs';

const OTHER = { url: 'https://harbour.example/feed', title: 'The Quiet Harbour and Coastal Review' };
const CAST = { url: 'https://radio.example/feed', title: 'Slow Radio', module: 'podcasts' };
const cast = paper([{ id: 'episode', hoursAgo: 5, more: '<enclosure url="https://radio.example/1.mp3" type="audio/mpeg"/>' }]);
const words = (id) => `The words of ${id}. `.repeat(60);
const PHONE = { width: 390, height: 844 };
const entries = ['one', 'two', 'three'].map((id, n) => ({ id, hoursAgo: n + 1, text: words(id) }));
const others = paper([{ id: 'boat', hoursAgo: 8, text: words('boat') }, { id: 'quay', hoursAgo: 9, text: words('quay') }]).replace(`<title>${FEED.title}<`, `<title>${OTHER.title}<`).replaceAll('https://paper.example/', 'https://harbour.example/');
const openFeed = (t) => openPaperPages(t, { entries, feeds: [FEED, OTHER], pages: { [OTHER.url]: others }, modules: [createRulesModule()] });
const flowTitle = () => [...document.querySelectorAll('.flow-page')].find((page) => Math.abs(page.offsetTop - document.querySelector('.flow').scrollTop) < 3)?.querySelector('h2')?.textContent;
const isPressed = (name) => document.querySelector(`.flow-page:has([aria-pressed="true"]) [aria-pressed="true"]`)?.textContent === name;

async function openFlow(tab) {
  await tab.click('[data-menu="feedOptions"]');
  const index = await tab.until(() => [...document.querySelectorAll('[role^="menuitem"]')]
    .find((button) => button.textContent.trim() === 'Flow')?.dataset.index);
  await tab.click(`[role^="menuitem"][data-index="${index}"]`);
}

test('in Flow the item in hand stays until the person goes on, and the next one is the next one', { skip: NO_BROWSER }, async (t) => {
  const { page: openPage, person } = await openFeed(t);
  const tab = await openPage('/feed', PHONE);
  await openFlow(tab);
  await tab.until(() => document.querySelector('.flow-rail span').textContent === '1 of 5');
  await tab.press('j');
  await tab.until(() => document.querySelector('.flow-rail span').textContent === '2 of 5');
  const at = await tab.run(flowTitle);
  await tab.press('-');
  await tab.until(isPressed, 'Less');
  await tab.until(() => document.querySelector('.toast.is-said')?.textContent.includes('Less of'));
  assert.ok((await person('/api/items')).body.items.some((item) => item.title === at && item.lowered));
  assert.equal(await tab.run(flowTitle), at, 'it did not move');
  const next = await tab.run(() => {
    const pages = [...document.querySelectorAll('.flow-page')];
    return pages[pages.findIndex((page) => Math.abs(page.offsetTop - document.querySelector('.flow').scrollTop) < 3) + 1].querySelector('h2').textContent;
  });
  await tab.press('j');
  await tab.until((title) => [...document.querySelectorAll('.flow-page')].find((page) => Math.abs(page.offsetTop - document.querySelector('.flow').scrollTop) < 3)?.querySelector('h2')?.textContent === title, next);
  await tab.press('z');
  await tab.until(() => document.querySelector('.toast')?.textContent.includes('Undid'));
  assert.equal((await person('/api/items')).body.items.filter((item) => item.lowered).length, 0);
  assert.deepEqual(tab.problems.filter((problem) => !problem.includes('/api/ai/')), []);
});

test('in Focus, pressing Less drops the item in hand to the end so J cannot advance to the next item', { skip: NO_BROWSER }, async (t) => {
  const { page: openPage, person } = await openFeed(t);
  const tab = await openPage('/feed');
  const list = await tab.run(() => [...document.querySelectorAll('.priority-list [data-feed-type] .open h3')].map((one) => one.textContent));
  await tab.run(() => document.querySelector('.priority-list .open').click());
  await tab.press('f');
  await tab.until((title) => document.querySelector('.focus h1')?.textContent === title, list[0]);
  await tab.press('-');
  await tab.until(() => document.querySelector('.focus .wishes [aria-pressed="true"]')?.textContent === 'Less');
  assert.ok((await person('/api/items')).body.items.find(({ title }) => title === list[0]).lowered);
  assert.equal(await tab.run(() => document.querySelector('.focus h1').textContent), list[0]);
  await tab.press('j');
  assert.equal(await tab.run(() => document.querySelector('.focus h1').textContent), 'About boat', 'pressing J after Less in Focus should advance to the next unlowered item');
  await tab.press('+');
  await tab.until(() => document.querySelector('.focus .wishes [aria-pressed="true"]')?.textContent === 'More');
  await tab.press('Escape');
  await tab.until((title) => [...document.querySelectorAll('.priority-lower [data-feed-type]')].some((one) => one.textContent.includes(title)), list[0]);
  assert.equal(await tab.run(() => document.querySelectorAll('.priority-lower [data-feed-type]').length), 3);
});

test('the way back has a ring for the keyboard, and none after a tap', { skip: NO_BROWSER }, async (t) => {
  const { page: openPage } = await openFeed(t);
  const tab = await openPage('/feed', PHONE);
  const ring = () => [document.activeElement.classList.contains('back-pill'), getComputedStyle(document.activeElement).outlineStyle];
  await tab.click('.priority-list .open');
  await tab.until(() => document.activeElement.matches('.back-pill'));
  assert.deepEqual(await tab.run(ring), [true, 'none']);
  await tab.press('Escape');
  await tab.until(() => document.querySelector('.app-root').dataset.mobileDetail === 'closed');
  await tab.press('Enter');
  await tab.until(() => document.activeElement.matches('.back-pill'));
  assert.deepEqual(await tab.run(ring), [true, 'solid']);
});

test('the name of the source stays in a row, also with letters of 200%', { skip: NO_BROWSER }, async (t) => {
  const { page: openPage } = await openFeed(t);
  for (const size of [{ width: 1280, height: 800 }, PHONE]) {
    const tab = await openPage('/feed', size);
    const look = () => [...document.querySelectorAll('.priority-list [data-feed-type]')].map((card) => {
      const top = card.querySelector('.src1, .meta');
      const name = card.querySelector('.src1 b, .meta .who');
      return { name: name.clientWidth, letter: parseFloat(getComputedStyle(name).fontSize), lines: Math.round(top.clientHeight / name.offsetHeight), isInside: top.scrollWidth <= top.clientWidth + 1 };
    });
    const initial = await tab.run(look);
    assert.ok(initial.length > 0);
    for (const { lines } of initial) assert.equal(lines, 1, 'one line as it is');
    await tab.run(() => { document.documentElement.style.fontSize = '200%'; });
    for (const { name, letter, isInside } of await tab.run(look)) assert.ok(name >= letter * 2.9 && isInside, `${name} for letters of ${letter}`);
  }
});

test('another report of an event opens beside the list, which stays as it is', { skip: NO_BROWSER }, async (t) => {
  const titles = ['About one', 'About two'];
  const asEvent = (items) => {
    const [lead, other] = titles.map((title) => items.find((item) => item.title === title));
    return lead && other ? items.map((item) => (item === lead ? { ...item, alsoIn: [{ id: other.id, source: other.sourceLabel, title: other.title }], storyCopies: [{ id: other.id, source: other.sourceLabel, title: other.title }] } : item === other ? { ...item, groupLead: lead.id } : item)) : items;
  };
  const { page: openPage } = await openPaperPages(t, { entries, feeds: [FEED, CAST], pages: { [CAST.url]: cast }, modules: [{ id: 'events', start: async () => ({ decorate: asEvent }) }] });
  const tab = await openPage('/feed/read');
  const beforeCount = await tab.run(() => document.querySelectorAll('.priority-list [data-feed-type]').length);
  await tab.click('.story-copies summary');
  await tab.click('.story-copies button');
  await tab.until(() => document.querySelector('.detail-title')?.textContent === 'About two');
  assert.deepEqual(await tab.run(() => [document.querySelector('.feed-lists [aria-pressed="true"]').textContent, document.querySelectorAll('.priority-list [data-feed-type]').length]), ['Read', beforeCount]);
});

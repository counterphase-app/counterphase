/** “What Counterphase has learnt” in a real browser: the lines, what they are based on, and what the person does with them. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { findRelated } from '../src/panel/related.js';
import { renderTaste } from '../src/places/algorithm/tasteViews.js';
import { NO_BROWSER } from './browser.mjs';
import { openServerPage } from './page-helpers.mjs';
import { LONG, openTaste } from './taste-page-helpers.mjs';

const browser = { skip: NO_BROWSER, timeout: 120_000 };
const SETTING = '/settings#you.learning';
const ROOT = '#setting-you\\.learning';
const has = (selector, text) => document.querySelector(selector)?.innerText.replace(/\s+/g, ' ').includes(text);
const lacks = (selector, text) => document.querySelector(selector) && !document.querySelector(selector).innerText.replace(/\s+/g, ' ').includes(text);
/** Opens the line with this name, and answers its id. */
const lineOf = (name) => [...document.querySelectorAll('.taste-line')].find((one) => one.innerText.replace(/\s+/g, ' ').startsWith(name))?.id;

async function open(page, name) {
  const id = await page.until(lineOf, name);
  if (!(await page.run((one) => document.getElementById(one).getAttribute('aria-expanded') === 'true', id))) await page.click(`#${id}`);
  await page.until(() => document.querySelector('.taste-about'));
  return id;
}

/** On a phone the message lies over the end of the list. */
async function closeToast(page) {
  await page.click('.toast-close');
  await page.until(() => !document.querySelector('.toast'));
}

test('a line opens to show from which items it came, and Forget, Not true and Less can each be taken back', browser, async (t) => {
  const app = await openTaste(t);
  const page = await openServerPage(t, app, SETTING);
  await page.until(has, ROOT, 'Anna Example in Daily World');
  for (const text of ['Workshop Weekly', 'You finished 4. Shown higher.', 'The rest of Daily World is not affected.', 'Oak You finished 6. Shown higher.', 'mostly Woodworking']) assert.ok(await page.run(has, ROOT, text), text);

  await open(page, 'Anna Example');
  assert.ok(await page.run(has, '.taste-about', LONG) && await page.run(has, '.taste-about', 'Last on'));
  await page.click('[data-action="forget-taste"]');
  await page.until(lacks, ROOT, 'Anna Example');
  assert.ok(await page.run(has, '.toast', 'Forgot “Anna Example”'));
  assert.ok(await page.run(() => document.activeElement.closest('.taste-list') !== null), 'the keyboard stays in the list');
  await page.press('z');
  await page.until(has, ROOT, 'Anna Example in Daily World');

  await open(page, 'Anna Example');
  await page.click('[data-action="wrong-taste"]');
  await page.until(has, ROOT, 'Corrected by you Anna Example in Daily World Not true, so it has no effect.');
  await page.click('[data-action="right-taste"]');
  await page.until(lacks, ROOT, 'Corrected by you');

  await open(page, 'Ben Example');
  await page.click('[data-action="less-taste"]');
  await page.until(has, '.felt-list', 'Less of');
  assert.deepEqual((await app.person('/api/items')).body.modules.rules.list.map(({ effect, label }) => [effect, label]), [['less', 'Less of anything from Daily World with Ben Example']]);
  assert.ok((await app.person('/api/items')).body.items.filter(({ author }) => author === 'Ben Example' ).every(({ lowered, status }) => lowered || status !== 'active'));
  await page.press('z');
  await page.until(() => !document.querySelector('.felt-list'));
  assert.deepEqual(page.problems, []);
});

test('Undo counts while the page still waits for the server, also twice in a row', browser, async (t) => {
  const app = await openTaste(t);
  const page = await openServerPage(t, app, SETTING);
  await open(page, 'Anna Example');
  await page.run(() => {
    const ask = window.fetch;
    window.fetch = async (url, ...more) => {
      const path = new URL(url, location.href).pathname;
      if (path === '/api/items') await new Promise((resolve) => setTimeout(resolve, 3000));
      if (path === '/api/ai/learning/undo') await new Promise((resolve) => setTimeout(resolve, 400));
      return ask(url, ...more);
    };
  });
  await page.click('[data-action="forget-taste"]');
  await page.until(lacks, ROOT, 'Anna Example');
  await page.until(() => document.activeElement.closest('.taste-list'));
  await open(page, 'Cleo Example');
  await page.click('[data-action="wrong-taste"]');
  await page.until(has, ROOT, 'Corrected by you Cleo Example');
  const from = Date.now();
  await page.press('z');
  await page.press('z');
  await page.until(has, ROOT, 'Anna Example in Daily World');
  await page.until(lacks, ROOT, 'Corrected by you');
  assert.ok(Date.now() - from < 2500, 'it does not wait for the rest of the page');
  const { lines, corrected } = await app.taste();
  assert.ok(lines.some(({ name }) => name === 'Anna Example') && !corrected.length);
  assert.deepEqual(page.problems, []);
});

test('two subjects become one, a wrong source topic goes, and an item opens from its line', browser, async (t) => {
  const app = await openTaste(t);
  const page = await openServerPage(t, app, SETTING, { width: 390, height: 844 });
  await open(page, 'Oak');
  await page.run(() => { document.querySelector('#taste-same-form select').value = 'oak wood'; });
  await page.click('#taste-same-form [type="submit"]');
  await page.until(has, ROOT, 'Oak The same as oak wood.');
  assert.ok((await app.person('/api/items')).body.items.some(({ title, subjects }) => title === 'Oiling oak' && subjects.includes('oak wood')));
  await closeToast(page);
  await page.click('[data-action="part-subjects"]');
  await page.until(lacks, ROOT, 'The same as oak wood.');
  await closeToast(page);
  await page.click('.taste-row [data-action="wrong-taste"]');
  await page.until(has, ROOT, 'Not mostly Woodworking.');
  await closeToast(page);
  await open(page, 'Anna Example');
  await page.click('[data-action="open-evidence"]');
  await page.until(() => document.querySelector('.detail-title')?.innerText.includes('tide tables'));
  assert.deepEqual(page.problems, []);
});

test('it fits a phone with large text, works with the keyboard alone, and says so when there is nothing or it fails', browser, async (t) => {
  const app = await openTaste(t);
  const page = await openServerPage(t, app, SETTING);
  const fits = () => document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll('.taste-list *')].every((one) => one.getBoundingClientRect().right <= window.innerWidth + 1);
  const id = await page.until(lineOf, 'Anna Example');
  await page.run((one) => document.getElementById(one).focus(), id);
  await page.press('Enter');
  await page.until(() => document.querySelector('.taste-about'));
  assert.equal(await page.run(() => document.activeElement.id), id);
  await page.press('Tab');
  assert.equal(await page.run(() => document.activeElement.dataset.action), 'open-evidence');
  for (const [width, size] of [[390, '100%'], [390, '200%'], [1440, '200%'], [1440, '100%']]) {
    await page.resize(width, 900);
    await page.run((text) => { document.documentElement.style.fontSize = text; }, size);
    assert.ok(await page.run(fits), `${width} ${size}`);
  }
  // Without its name a button only says "Forget".
  assert.ok(await page.run(() => [...document.querySelectorAll('.taste-tools .btn')].every((one) => /: Anna Example, in Daily World$/.test(one.getAttribute('aria-label')))));

  const empty = await openTaste(t, { isEmpty: true });
  const other = await openServerPage(t, empty, SETTING);
  await other.until(has, ROOT, 'Nothing yet. Counterphase needs at least three items');
  assert.deepEqual([...page.problems, ...other.problems], []);
});

test('names and titles of strangers are only text, and a failure can be tried again', () => {
  const evil = '<img src=x onerror=alert(1)>"';
  const line = { id: 'a'.repeat(16), type: 'subject', name: evil, source: evil, effect: 'higher', text: evil, last: 1, count: 1, together: [evil], items: [{ id: evil, title: evil, did: 'Read' }] };
  const html = renderTaste({ taste: { data: { lines: [line], about: [{ id: 'b', name: evil, topic: evil, text: evil }], corrected: [{ id: 'same x', type: 'same', name: evil, as: evil }], subjects: [evil, 'oak'], paused: null }, open: line.id, whole: [], isBusy: false, problem: evil } });
  assert.ok(!/<img/i.test(html) && !/="[^"]*<img/.test(html));
  assert.match(renderTaste({ taste: { data: null, problem: 'No answer.', whole: [] } }), /role="alert">No answer\.<.*data-action="load-taste">Try again/s);
  assert.match(renderTaste({ taste: { data: null, problem: '', whole: [] } }), /Loading…/);
});

test('Related finds what is about the same subject, and words only where no AI has read', () => {
  const item = (id, title, extra = {}) => ({ id, kind: 'reading', title, sourceLabel: 'A', status: 'active', ...extra });
  const items = [
    item('1', 'A chair', { subjects: ['oak', 'wood'] }), item('2', 'A table', { subjects: ['oak'] }), item('3', 'A shed', { subjects: ['wood'] }), item('4', 'A barn', { subjects: ['wood'] }), item('5', 'A gate', { subjects: ['wood'] }),
    item('6', 'Harbour ferry returns'), item('7', 'Ferry leaves harbour'), item('8', 'Something else'), item('9', 'Hidden oak', { subjects: ['oak'], hiddenBy: {} }), item('p', 'Private oak', { subjects: ['oak'], private: { by: 'item' } }),
  ];
  const related = (id) => findRelated(items, items.find((one) => one.id === id)).map((one) => one.id);
  assert.equal(related('1')[0], '2', 'the rarer subject first');
  assert.ok(!related('1').includes('9') && !related('1').includes('p'));
  assert.deepEqual([related('6'), related('8'), related('p')], [['7'], [], []]);
});

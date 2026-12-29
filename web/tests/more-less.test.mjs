/** More and less like this, as a person does it on the page. Invented data only. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { applyFelt, feelInDemo } from '../src/shared/moreLess/demo.js';
import { NO_BROWSER } from './browser.mjs';
import { openDemo, openServerPage } from './page-helpers.mjs';
import { judging, letter, openRules, standIn, video } from './server-rules-helpers.mjs';

const browser = { skip: NO_BROWSER, timeout: 120_000 };
const card = () => document.querySelector('.toast.is-said')?.innerText.replace(/\s+/g, ' ') || '';
const toast = () => document.querySelector('.toast')?.innerText.replace(/\s+/g, ' ') || '';
const titles = () => [...document.querySelectorAll('[data-feed-type] .open h3, .item-card .item-title')].map((one) => one.textContent.trim());
const felt = () => Boolean(document.querySelector('.feel [aria-pressed="true"], [data-reader-toolbar] [data-menu="item"][data-felt]'));

const openWith = async (t, options, { path }) => {
  const app = await openRules(t, options);
  return { ...app, page: await openServerPage(t, app, path) };
};

test('the demo moves what is alike, the latest wish wins, and notes are left alone', () => {
  const item = (id, more) => ({ id, kind: 'video', title: id, gist: '', body: '', author: 'Harbour Lab', sourceLabel: 'Harbour Lab', chips: [], status: 'active', sortOrder: 1, priority: 'normal', ...more });
  const items = [item('a'), item('b'), item('c', { sourceLabel: 'Other', author: 'Other' }), item('d', { saved: true })];
  const { felt, said } = feelInDemo(items, [], { id: 'a', wish: 'less' });
  assert.equal(said.label, 'Less of Harbour Lab');
  assert.equal(said.count, 1);
  assert.deepEqual(applyFelt(items, felt).map(({ lowered }) => Boolean(lowered)), [true, true, false, false]);
  const next = feelInDemo(items, felt, { id: 'b', wish: 'more' });
  assert.deepEqual(next.felt.map(({ wish, items: ids }) => [wish, ids]), [['more', ['b']]]);
});

test('in the demo one key says less, another reason replaces it, and one Undo takes back both', browser, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/feed');
  await page.press('-');
  await page.until(card);
  const first = await page.run(card);
  assert.match(first, /^Less of .*Undo/);
  await page.click('.said-others button');
  await page.until((before) => document.querySelector('.toast.is-said')?.innerText.replace(/\s+/g, ' ') !== before, first);
  await page.press('z');
  assert.match(await page.until(toast), /^Undid: Less of/);
  assert.equal(await page.run(() => document.querySelectorAll('[aria-pressed="true"].tray-btn, .feel [aria-pressed="true"]').length), 0);
  assert.deepEqual(page.problems, []);
});

test('on the page: less acts at once, the AI names a better reason, Undo puts everything back', browser, async (t) => {
  const ai = standIn({ reason: () => ({ n: 0, subject: '', style: 'interview' }), judge: judging(() => 'yes') });
  const { page, rules } = await openWith(t, { ai, videos: [1, 2, 3].map((n) => video(n, { body: `A long interview about boats, number ${n}.` })) }, { path: '/feed' });
  const before = await page.run(titles);
  await page.run(() => [...document.querySelectorAll('[data-feed-type], .item-card')].find((one) => one.textContent.includes('Video 1')).querySelector('.open, .item').click());
  await page.press('-');
  await page.until(() => /interviews/.test(document.querySelector('.toast.is-said b')?.textContent));
  assert.equal(await page.run(felt), true);
  assert.match((await rules()).list[0].label, /interviews/);
  await page.press('z');
  await page.until(() => /^Undid/.test(document.querySelector('.toast')?.innerText));
  await page.until(() => !document.querySelector('.feel [aria-pressed="true"], [data-reader-toolbar] [data-menu="item"][data-felt]'));
  assert.deepEqual((await rules()).list, []);
  assert.deepEqual((await page.run(titles)).sort(), before.sort());
  assert.deepEqual(page.problems, []);
});

test('Z right after the click takes back the click, also before the server answered', browser, async (t) => {
  const { page, rules } = await openWith(t, {}, { path: '/feed' });
  await page.press('e');
  await page.press('-');
  await page.press('z');
  await page.until(() => /^Undid: (Less|More)/.test(document.querySelector('.toast')?.innerText));
  assert.deepEqual((await rules()).list, []);
  assert.deepEqual(page.problems, []);
});

test('private mail has the same buttons, says only what it looked at, and goes to no AI', browser, async (t) => {
  const ai = standIn({ reason: () => ({ n: 1, subject: '', style: '' }) });
  const { page, hidden, write } = await openWith(t, { ai, mails: [[{ id: 'post' }, [letter('m1', { title: 'Your table' }), letter('m2', { title: 'Your chair' })]]] }, { path: '/mail' });
  await page.click('.lp .open[data-action="select-item"]');
  await page.until(() => document.querySelector('.route-mail-reader .detail-title + .row .sm b'));
  const sender = await page.run(() => document.querySelector('.route-mail-reader .detail-title + .row .sm b').textContent);
  await page.press('-');
  await page.until(card);
  assert.deepEqual(ai.of('reason'), []);
  await page.click('.toast-undo');
  await page.until(() => !document.querySelector('.feel [aria-pressed="true"]'));
  await write(`Never show me email from ${sender.replace(/<.*>/, '').trim()}`);
  assert.equal((await hidden()).length, 2);
});

test('on a phone all five actions of a row can be reached', browser, async (t) => {
  for (const [path, width] of [['/mail', 390], ['/mail', 320]]) {
    const demo = await openDemo(t);
    const page = await demo.page(path, { width, height: 844 });
    await page.click('.item-card:has(.tray > :nth-child(5)) .dots');
    const boxes = await page.run(() => [...document.querySelectorAll('.is-trayed .tray-btn')].map((one) => { const { left, right, width: wide } = one.getBoundingClientRect(); return { name: one.textContent, left, right, wide }; }));
    assert.equal(boxes.length, 5, path);
    for (const { name, left, right, wide } of boxes) assert.ok(left >= 0 && right <= width - 43 && wide >= 44, `${path} ${width}: ${name} ${left} ${right} ${wide}`);
    await page.click('.is-trayed [data-action="less"]');
    await page.until(card);
  }
});

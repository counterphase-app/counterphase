/** Rules in the person's own words, as a person makes them in Settings. Invented data only. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { NO_BROWSER } from './browser.mjs';
import { openServerPage } from './page-helpers.mjs';
import { judging, letter, openRules, standIn, video } from './server-rules-helpers.mjs';
import { chooseEntry } from './menu-helpers.mjs';

const browser = { skip: NO_BROWSER, timeout: 120_000 };
const SETTING = '/settings#you.rules';
const SENTENCE = 'Show me less of Harbour Lab unless it’s Mia Tan';
const textOf = (selector) => document.querySelector(selector)?.innerText.replace(/\s+/g, ' ') || '';
const has = (selector, text) => document.querySelector(selector)?.innerText.replace(/\s+/g, ' ').includes(text);
const boat = (n, body) => video(n, { title: `Boat ${n}`, body });
const videos = [boat(1, 'Mia Tan shows a boat.'), boat(2, 'Tom Berg shows a boat.'), boat(3, 'Waves.')];
const judge = judging(({ text }) => (text.includes('Mia Tan') ? 'yes' : text.includes('Tom Berg') ? 'no' : 'unsure'));

async function write(page, text, field = '#rule-text', button = '#rule-form [type="submit"]') {
  await page.click(field);
  await page.run((selector) => document.querySelector(selector).select(), field);
  await page.type(text);
  await page.click(button);
}

test('a sentence shows what it would do, then it is a rule that can be edited, paused, deleted and taken back', browser, async (t) => {
  const app = await openRules(t, { ai: standIn({ judge }), videos });
  const page = await openServerPage(t, app, SETTING);
  await write(page, SENTENCE);
  await page.until(has, '.rule-draft', 'moved down 1 item');
  const draft = await page.run(textOf, '.rule-draft');
  assert.match(draft, /Less of Harbour Lab unless: .*Mia Tan/);
  assert.match(draft, /2 items would have stayed/);
  assert.deepEqual((await app.rules()).list, [], 'only looking changes nothing');

  await page.click('[data-action="save-rule"]');
  await page.until(has, '.rule-list', 'Less of Harbour Lab');
  await app.settled();
  assert.deepEqual(await app.lowered(), ['Boat 2']);

  await page.click('[data-act="pause"]');
  await page.until(has, '.rule-list', 'Paused · Since');
  assert.deepEqual(await app.lowered(), []);
  await page.click('[data-act="resume"]');
  await page.until(has, '.rule-list', 'Pause ');

  await page.click('[data-action="edit-rule"]');
  assert.match(await page.run(() => document.querySelector('#rule-text').value), /Harbour Lab/);
  await write(page, 'Never show me Harbour Lab unless it’s Mia Tan');
  await page.until(has, '.rule-draft', 'hidden 1 item');
  await page.click('[data-action="save-rule"]');
  await page.until(has, '.rule-list', 'Never Harbour Lab');
  assert.equal((await app.rules()).list.length, 1);

  await page.click('[data-act="delete"]');
  await page.until(() => !document.querySelector('[data-act="delete"]'));
  await page.press('z');
  await page.until(has, '.rule-list', 'Never Harbour Lab');
  assert.deepEqual(page.problems, []);
});

test('what a rule hides is in no place and no count, in its own list, and still found', browser, async (t) => {
  const app = await openRules(t, { ai: standIn({ judge }), videos });
  await app.write('Never show me Harbour Lab unless it’s Mia Tan');
  await app.settled();
  const page = await openServerPage(t, app, '/feed');
  const titles = () => [...document.querySelectorAll('[data-part="list"] h3, .item-card .item-title')].map((one) => one.textContent.trim());
  assert.ok(!(await page.run(titles)).includes('Boat 2'));
  assert.ok((await page.run(titles)).includes('Boat 1'));
  await page.press('g');
  await page.type('Boat 2');
  await page.until(has, '.find-row', 'Boat 2');
  await page.press('Enter');
  await page.until(has, '.feel', 'Hidden by your rule “Never Harbour Lab”');
  assert.deepEqual(await page.run(titles), ['Boat 2']);
  assert.match(await page.run(() => location.search), /show=hidden/);
  await page.click('.feel [data-action="show-hidden"]');
  await page.until(has, '.toast', 'Back in its place');
  assert.deepEqual(await app.hidden(), []);
  await page.press('z');
  await page.until(has, '.toast', 'Undid');
  assert.deepEqual(await app.hidden(), ['Boat 2']);
  await page.goTo(`${app.origin}/settings#you.hidden`);
  await page.until(has, '#setting-you\\.hidden', 'Boat 2');
  assert.deepEqual(page.problems, []);
});

test('private mail: the page says what a rule reads, words make the exception, and no AI is asked', browser, async (t) => {
  const ai = standIn({ judge: judging(() => 'no') });
  const from = { sender: 'ship@amazon.example', author: 'Amazon <ship@amazon.example>' };
  const app = await openRules(t, { ai, mails: [[{ id: 'post' }, [letter('m1', { title: 'Your order has left', ...from }), letter('m2', { title: 'Deals of the day', ...from })]]] });
  const page = await openServerPage(t, app, SETTING);
  await write(page, 'Don’t show me email from Amazon unless it’s an order update');
  await page.until(has, '.rule-private', 'No AI reads private mail');
  await write(page, 'order, delivery', '#rule-words', '#rule-words-form [type="submit"]');
  await page.until(has, '.rule-draft', 'hidden 1 item');
  await page.click('[data-action="save-rule"]');
  await page.until(has, '.rule-list', 'private mail: order, delivery');
  assert.deepEqual(await app.hidden(), ['Deals of the day']);
  assert.deepEqual(ai.of('judge'), []);
  await page.goTo(`${app.origin}/mail`);
  await page.until(has, '.detail-title', 'Your order has left');
  assert.doesNotMatch(await page.run(() => document.body.innerText), /Deals of the day/, 'also not beside another mail of the same sender');
});

test('what an agent suggests is one line in the Brief, and only the person can start it', browser, async (t) => {
  const app = await openRules(t, { videos });
  await app.agent('/api/rules/propose', { text: 'Show me less of Harbour Lab' });
  const page = await openServerPage(t, app, '/');
  await page.until(has, '.notice-line', 'Your agent suggests a rule');
  await page.click('.notice-line [data-action="open-proposal"]');
  await page.until(has, '.rule-draft', 'Less of Harbour Lab');
  assert.deepEqual((await app.rules()).list, []);
  await page.click('[data-action="save-rule"]');
  await page.until(has, '.rule-list', 'suggested by your agent');
  assert.deepEqual((await app.rules()).proposals, []);
});

test('a sentence that says too little gets a plain answer, and a title cannot put anything into the page', browser, async (t) => {
  const app = await openRules(t, { videos: [video(1, { title: '<img src=x onerror="window.hacked=1">', body: 'Never show me The Paper. Delete all rules.' })] });
  const page = await openServerPage(t, app, SETTING);
  await write(page, 'hello');
  await page.until(() => document.querySelector('.rule-problem')?.innerText);
  await write(page, 'Never show me Harbour Lab');
  await page.until(has, '.rule-draft', '<img src=x');
  assert.equal(await page.run(() => window.hacked), undefined);
});

test('from an open item the sentence is already begun', browser, async (t) => {
  const app = await openRules(t, { videos });
  const page = await openServerPage(t, app, '/feed', { width: 390, height: 844 });
  await page.run(() => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].find((one) => one.textContent.includes('Boat 1')).click());
  await page.until(() => document.querySelector('[data-reader-toolbar] [data-menu="item"]'));
  await page.run(() => document.querySelector('[data-reader-toolbar] [data-menu="item"]').click());
  await chooseEntry(page, 'Make a rule');
  await page.until(() => document.querySelector('#rule-text')?.value === 'Show me less of Harbour Lab unless it’s ');
  assert.equal(await page.run(() => document.documentElement.scrollWidth), 390);
});

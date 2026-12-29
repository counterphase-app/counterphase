/** The bonsai: how it grows and what it says. It never goes back and never blames anyone. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { ago, careOf, droopAfter, growthOf, lineOf, stageOf } from '../src/panel/bonsai/care.js';
import { yearAt } from '../src/panel/bonsai/picture.js';
import { growBonsai, readBonsai } from '../server/modules/brief/bonsai.mjs';
import { EVENTS } from '../server/contract.mjs';
import { NO_BROWSER } from './browser.mjs';
import { openDemo } from './page-helpers.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (day, hour) => new Date(2026, 5, day, hour).getTime();

test('who comes every day always finds it well, and it droops after two and a half days', () => {
  assert.equal(droopAfter(48), 0);
  assert.equal(droopAfter(60), 0.5);
  assert.equal(droopAfter(84), droopAfter(4000), 'it never goes further');
  const tree = { tree: 'maple', wateredAt: at(1, 0), tended: 20 };
  const how = (now, more = {}) => lineOf({ ...tree, ...more }, now).split(',')[0];
  assert.deepEqual([at(2, 23), at(3, 6), at(3, 13)].map((now) => how(now)), ['Maple', 'A little thirsty', 'A bit droopy']);
  assert.equal(how(at(9, 20), { visitedAt: at(8, 7) }), 'Maple', 'a visit counts too');
  assert.equal(careOf(tree, at(1, 11)).growth, careOf(tree, at(29, 11)).growth, 'growth stays');
});

test('it grows in seven steps, up to full grown', () => {
  assert.deepEqual([0, 2.9, 3, 24, 52, 900].map(stageOf), [0, 0, 1, 4, 6, 6]);
  assert.deepEqual([0, 5.5, 900].map(growthOf), [0, 1.5, 6]);
});

test('its words are about the tree', () => {
  const now = at(10, 18);
  assert.equal(lineOf({ tree: 'maple', wateredAt: now - HOUR }, now), 'Maple, last watered an hour ago');
  assert.equal(lineOf({ tree: 'maple', wateredAt: at(8, 14) }, now), 'A little thirsty, last watered 2 days ago');
  assert.equal(lineOf({ tree: 'maple', wateredAt: at(1, 12) }, now), 'A bit droopy, last watered 9 days ago');
  assert.deepEqual([5 * 60_000, 25 * 60_000, 26 * HOUR, 20 * DAY, 90 * DAY].map((gone) => ago(now - gone, now)), ['just now', '20 minutes ago', 'yesterday', '2 weeks ago', 'a while ago']);
});

test('the seasons are the other way round in the south', () => {
  const june = new Date(2026, 5, 20);
  assert.ok(Math.abs(Math.abs(yearAt(june) - yearAt(june, -33)) - 0.5) < 0.01);
});

test('what the person does waters it, one day of care a day at most, and an agent does not', async () => {
  const events = new EventEmitter();
  const desk = { time: at(1, 10), saves: 0, saved: /** @type {any} */ ({ bonsai: null }) };
  const bonsai = growBonsai(/** @type {any} */ ({ store: { events }, now: () => desk.time }), { saved: desk.saved, save: async () => void (desk.saves += 1) });
  const read = (by = 'person') => events.emit(EVENTS.stateChanged, { changes: [], by });
  read();
  assert.equal(desk.saved.bonsai, null, 'nothing grows before someone chose a tree');
  bonsai.plant();
  desk.time += DAY / 2;
  read('agent');
  assert.equal(desk.saved.bonsai.tended, 0);
  for (let n = 0; n < 20; n += 1) read();
  assert.equal(desk.saved.bonsai.tended, 0.5);
  assert.equal(desk.saves, 1, 'the disk is left alone');
  desk.time += 30 * DAY;
  await bonsai.water();
  assert.equal(desk.saved.bonsai.tended, 1.5);
  desk.time -= DAY;
  await bonsai.water();
  assert.deepEqual([desk.saved.bonsai.tended, desk.saves], [1.5, 3], 'a clock that is set back does no harm');
  bonsai.plant();
  assert.equal(desk.saved.bonsai.tended, 1.5, 'another tree keeps the growth');
  for (const wrong of [null, {}, { wateredAt: -1, tended: 2 }, { wateredAt: 1, tended: NaN }]) assert.equal(readBonsai(wrong), null);
});

test('looking every day keeps it well without a drink, and a tree that became thirsty waits for one', async () => {
  const events = new EventEmitter();
  const desk = { time: at(1, 8), saved: /** @type {any} */ ({ bonsai: null }) };
  const bonsai = growBonsai(/** @type {any} */ ({ store: { events }, now: () => desk.time }), { saved: desk.saved, save: async () => {} });
  bonsai.visit();
  assert.equal(desk.saved.bonsai, null);
  bonsai.plant();
  const found = () => careOf(readBonsai(JSON.parse(JSON.stringify(desk.saved.bonsai))), desk.time).droop;
  for (let day = 2; day < 20; day += 1) {
    desk.time = at(day, day % 2 ? 7 : 23);
    assert.equal(found(), 0, `day ${day}`);
    bonsai.visit();
  }
  assert.deepEqual([desk.saved.bonsai.wateredAt, desk.saved.bonsai.tended], [at(1, 8), 0], 'the page never says that it was watered');
  desk.time += 3 * DAY;
  bonsai.visit();
  assert.ok(found() > 0.5);
  await bonsai.water();
  assert.equal(found(), 0);
});

for (const reduceMotion of [false, true]) {
  test(`the picture ${reduceMotion ? 'stands still for who asked for less motion' : 'moves a little in the breeze'}`, { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
    const demo = await openDemo(t);
    const page = await demo.page('/', { width: 900, height: 700, reduceMotion });
    const different = await page.run(async () => {
      const { keepBonsai } = await import('/src/panel/bonsai/picture.js');
      const root = document.createElement('div');
      root.innerHTML = '<canvas data-bonsai></canvas>';
      Object.assign(root.style, { position: 'fixed', top: 0, width: '176px' });
      root.firstChild.style.cssText = 'display:block;width:176px;height:208px';
      document.body.append(root);
      const state = { server: { brief: { bonsai: { wateredAt: Date.now(), tended: 60 }, weather: null, choices: { tree: 'maple' } } } };
      let wake;
      keepBonsai(root, /** @type {any} */ ({ getState: () => state, subscribe: (listener) => (wake = listener) }));
      wake();
      const look = () => root.firstChild.getContext('2d').getImageData(0, 0, root.firstChild.width, root.firstChild.height).data;
      // Reading a canvas for the first time makes the browser draw it again in another way.
      look();
      await new Promise((resolve) => setTimeout(resolve, 100));
      const first = look();
      if (!first.some(Boolean)) return 'nothing was drawn';
      await new Promise((resolve) => setTimeout(resolve, 700));
      const second = look();
      return first.reduce((sum, value, index) => sum + Math.abs(value - second[index]), 0);
    });
    assert.equal(different > 0, !reduceMotion, String(different));
    assert.deepEqual(page.problems.filter((one) => !one.includes('favicon')), []);
  });
}

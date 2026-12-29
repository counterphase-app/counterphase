/** Tracking at a glance: the word and colour of a parcel's stage, its steps, the order by day, and the row at 320 px. Invented data only. */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { createAiModule } from '../server/modules/ai/index.mjs';
import brief from '../server/modules/brief/index.mjs';
import choices from '../server/modules/choices/index.mjs';
import layout from '../server/modules/layout/index.mjs';
import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { startServer } from '../server/run-server.mjs';
import { buildTrackingModel } from '../src/places/mail/trackingRoute.js';
import { parcelLook } from '../src/places/tracking/status.js';
import { renderTrackingPanel } from '../src/places/tracking/views.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPanelTab } from './page-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const SHOTS_DIR = process.env.LOOK_SHOTS_DIR || '';
const DAY_MS = 86_400_000;
const NOW = new Date(2026, 11, 22, 10).getTime();
const dayOf = (offset, base = NOW) => new Date(base + offset * DAY_MS).toLocaleDateString('en-CA');

/** A card as the Tracking module sends it. */
function card(id, { status = 'Shipped', rank = 3, eta = '', title = 'Blue wool jumper', merchant = 'Harbour Knits', base = NOW, age = 1, hasStages = true, ...more } = {}) {
  const days = eta ? Math.round((Date.parse(eta) - Date.parse(dayOf(0, base))) / DAY_MS) : null;
  return {
    id, title, group: rank === 4 || days === 0 ? 'arriving' : 'onTheWay', stage: rank, late: false, delivered: false,
    briefDay: rank === 4 ? (status === 'Ready to collect' ? 'collect' : 'today') : days === 0 ? 'today' : days === 1 ? 'tomorrow' : null,
    etaPhrase: days === null ? null : days === 0 ? 'Arrives today' : days === 1 ? 'Arrives tomorrow' : `Arrives ${eta}`,
    stages: hasStages ? [2, 3, 4, 5].map((at) => ({ rank: at, reached: at <= rank })) : [],
    tracker: { merchant, status, rank, eta, order: `HK-${id}`, ts: Math.floor(base / 1000) - age * 3600, msgId: `gone-${id}` },
    ...more,
  };
}
const stateOf = (cards, items = []) => ({ items, tracking: {}, server: { tracking: { cards } } });
const only = (one) => {
  const model = buildTrackingModel(stateOf([one]), NOW);
  return [...model.today, ...model.onTheWay, ...model.delivered][0];
};
const lookOf = (one) => parcelLook(only(one), NOW);

test('each stage has its own word and tone', () => {
  const words = Object.fromEntries(Object.entries({
    ordered: card('1', { status: 'Ordered', rank: 2, eta: dayOf(4) }),
    shipped: card('2'),
    later: card('3', { eta: dayOf(2) }),
    tomorrow: card('4', { eta: dayOf(1) }),
    today: card('5', { eta: dayOf(0) }),
    van: card('6', { status: 'Out for delivery', rank: 4, eta: dayOf(0) }),
    collect: card('7', { status: 'Ready to collect', rank: 4 }),
    choice: card('8', { status: 'Needs a delivery choice', rank: 4 }),
    late: card('9', { eta: dayOf(-1), late: true, group: 'arriving', briefDay: 'late', etaPhrase: 'Was due Mon' }),
    delivered: card('10', { status: 'Delivered', rank: 5, delivered: true, group: 'delivered' }),
  }).map(([name, one]) => { const { tone, word, day } = lookOf(one); return [name, [tone, word, day]]; }));
  assert.deepEqual(words, {
    ordered: ['ordered', 'Ordered', 'Sat 26 Dec'],
    shipped: ['shipped', 'Shipped', ''],
    later: ['shipped', 'Shipped', 'Thu 24 Dec'],
    tomorrow: ['arriving', 'Arrives tomorrow', ''],
    today: ['arriving', 'Arrives today', ''],
    van: ['van', 'Out for delivery', 'Today'],
    collect: ['van', 'Ready to collect', ''],
    choice: ['problem', 'Needs a choice', ''],
    late: ['problem', 'Late', ''],
    delivered: ['arrived', 'Delivered', ''],
  });
});

test('the steps show only where the mails told the stage', () => {
  assert.deepEqual(lookOf(card('1')).steps.map(({ label, done, isNow }) => [label, done, isNow]), [
    ['Ordered', true, false], ['Shipped', true, true], ['Out for delivery', false, false], ['Delivered', false, false],
  ]);
  assert.equal(lookOf(card('2', { hasStages: false })).steps, null);

  // Without a card, from the mail alone: one names the stage, the other only a tracking number and a day.
  const mail = (id, title, body) => ({
    id, kind: 'mail', status: 'active', title, body, author: 'Tidewell Tools <orders@tidewell.example.com>', publishedAt: NOW - 3_600_000,
    mail: { box: 'inbox', account: 'mail:demo', conversation: id, kind: 'order', isAutomatedOrBulk: true },
  });
  const entries = buildTrackingModel(stateOf([], [
    mail('m1', 'Your chisel set has shipped', 'It is on its way to you.'),
    mail('m2', 'News about your garden bench', `Tracking number: ZX99887766. Expected ${dayOf(3)}.`),
  ]), NOW).onTheWay;
  const steps = Object.fromEntries(entries.map((entry) => [entry.id, parcelLook(entry, NOW).steps]));
  assert.equal(steps.m1.findLast(({ done }) => done).label, 'Shipped');
  assert.equal(steps.m2, null);
});

test('a known day comes first, soonest on top, then the newest news; a seller is named once', () => {
  const cards = [
    card('old', { age: 50 }), card('new', { age: 2 }), card('fri', { eta: dayOf(3) }), card('tomorrow', { eta: dayOf(1), age: 90 }),
    card('shop', { title: 'Harbour Knits', age: 60 }),
  ];
  const { onTheWay } = buildTrackingModel(stateOf(cards), NOW);
  assert.deepEqual(onTheWay.map(({ id }) => id), ['tomorrow', 'fri', 'new', 'old', 'shop']);
  assert.equal(parcelLook(onTheWay[4], NOW).detail, 'Order HK-SHOP');
  assert.equal(parcelLook(onTheWay[0], NOW).detail, 'Harbour Knits');

  const html = renderTrackingPanel(stateOf([card('a', { base: Date.now() })]));
  assert.match(html, /class="tr1-pill">Shipped</);
  assert.match(html, /data-step="Shipped" data-done data-now/);
});

test('browser: one line each at 320 px with the status under the title, beside it with room, AA in light and black', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const base = Date.now();
  const at = (offset) => dayOf(offset, base);
  const cards = [
    card('van', { base, status: 'Out for delivery', rank: 4, eta: at(0), title: 'Walnut desk lamp', merchant: 'Lumen & Oak' }),
    card('tomorrow', { base, eta: at(1), title: 'Blue wool jumper' }),
    card('later', { base, eta: at(3), title: 'Hardcover atlas of northern rivers', merchant: 'Corner Bookshop' }),
    card('ordered', { base, status: 'Ordered', rank: 2, eta: at(6), title: 'Enamel teapot, 1.2 litres', merchant: 'Kettle Lane' }),
    card('shipped', { base, title: 'Tidewell Tools', merchant: 'Tidewell Tools', age: 3 }),
    card('nostage', { base, title: 'Cork yoga mat', merchant: 'Stillwater', age: 9, hasStages: false }),
    card('late', { base, eta: at(-1), late: true, group: 'arriving', briefDay: 'late', etaPhrase: 'Was due yesterday', title: 'Bicycle bell', merchant: 'Spoke & Co' }),
    card('done', { base, status: 'Delivered', rank: 5, delivered: true, group: 'delivered', title: 'Ceramic mug set', merchant: 'Kiln Street' }),
  ];
  const tracking = { id: 'tracking', async start() { return { status: () => ({ cards, groups: [], dueToday: [], counts: {} }) }; } };
  const dataDir = await tempDir(t);
  await createConfigFile(dataDir).write({ format: CONFIG_FORMAT, ai: { type: 'none' }, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds: [] });
  const server = await startServer({
    dataDir, port: 0, fetchFn: async () => { throw new Error('Network disabled'); }, refreshInBackground: false, onWarning: () => {},
    modules: [choices, createAiModule({ detect: async () => ({ clis: [], local: [] }), checkKey: async () => {} }), layout, brief, tracking],
  });
  t.after(() => server.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(server.url, { width: 1440, height: 900, scale: 2 });
  await page.until(() => document.querySelector('.hd'));
  await openPanelTab(page, 'tracking');
  await page.until(() => document.querySelectorAll('.tr1-pill').length >= 7);
  await page.click('[data-action="tracking-toggle-delivered"]');
  await page.until(() => document.querySelector('.tr1-lines.is-arrived'));

  const measure = (width) => page.run(async (w) => {
    const panel = document.querySelector('.ask.panel');
    panel.style.setProperty('--pw', `${w}px`);
    panel.style.width = `${w}px`;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    const light = (colour, under) => {
      for (const one of [under, colour]) { canvas.fillStyle = one; canvas.fillRect(0, 0, 1, 1); }
      return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    };
    return [...document.querySelectorAll('.tr1-lines')].map((lines) => {
      const [title, sub, pill] = ['b', '.tr1-sub', '.tr1-pill'].map((css) => lines.querySelector(css));
      const box = (one) => one.getBoundingClientRect();
      const ground = getComputedStyle(lines.closest('.tcard')).backgroundColor;
      const [front, back] = [light(getComputedStyle(pill).color, ground), light(getComputedStyle(pill).backgroundColor, ground)].sort((a, b) => b - a);
      return {
        word: pill.textContent,
        isUnder: box(pill).top >= box(title).bottom - 1,
        lines: [box(title).height, box(sub).height, box(pill).height],
        row: box(lines.closest('.tr1')).height,
        overflow: lines.closest('.tcard').scrollWidth - lines.closest('.tcard').clientWidth,
        contrast: (front + 0.05) / (back + 0.05),
      };
    });
  }, width);

  const today = 57.3; // 9 + 20.3 + 18.9 + 9, a row before the pill and the steps
  for (const [width, isUnder] of [[320, true], [440, false]]) {
    for (const row of await measure(width)) {
      const about = `${width} ${JSON.stringify(row)}`;
      assert.equal(row.isUnder, isUnder, about);
      assert.ok(row.lines.every((height) => height < 24), about);
      assert.ok(row.row <= today + 8.5, about);
      assert.ok(row.overflow <= 0, about);
      assert.ok(row.contrast >= 4.5, about);
    }
  }
  if (SHOTS_DIR) {
    // The page's own grid makes room, as when the person drags the panel wider.
    await page.run(() => { document.querySelector('.ask.panel').removeAttribute('style'); document.querySelector('.app').style.setProperty('--pw', '440px'); });
    await page.picture(path.join(SHOTS_DIR, 'tracking-light.png'));
    await page.run(() => document.querySelector('.app').style.removeProperty('--pw'));
    await measure(320);
    await page.picture(path.join(SHOTS_DIR, 'tracking-light-320.png'));
  }
  await page.run(() => document.querySelectorAll('.app').forEach((one) => one.classList.add('dark')));
  for (const row of await measure(440)) assert.ok(row.contrast >= 4.5, `black ${JSON.stringify(row)}`);
  assert.deepEqual(page.problems, []);
});

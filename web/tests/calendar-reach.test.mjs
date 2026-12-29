/** The calendar with big text, with only the Tab key, and in colours that can be read. `reach.test.mjs` does this for the demo. */
import test from 'node:test';
import assert from 'node:assert/strict';

import layout from '../server/modules/layout/index.mjs';
import { currentLook } from '../src/shared/themes.js';
import { NO_BROWSER } from './browser.mjs';
import { chooseCalendarView, openCalendarPage, openCalendarServer } from './calendar-page-helpers.mjs';

const VIEWS = ['upcoming', 'day', 'week', 'month', 'year', 'agenda'];
const SIZES = [['laptop', 1440, 900], ['phone', 390, 844]];
const choose = chooseCalendarView;

/** Words that run out of their button, the page or over each other in the head. */
const broken = () => {
  const isShown = (one) => one.getClientRects().length && getComputedStyle(one).visibility !== 'hidden';
  const found = document.documentElement.scrollWidth > innerWidth ? ['the page is too wide'] : [];
  for (const one of document.querySelectorAll('.cal-head button, .cal-card button, .cal-card input, .cal-tile, .cal-row-open, .cal-strip button, .cal-grid-head button, .cal-year button')) {
    if (isShown(one) && one.scrollHeight > one.clientHeight + 4) found.push(`cut off: ${one.className || one.textContent}`);
    if (isShown(one) && one.getBoundingClientRect().right > innerWidth + 1) found.push(`out of the page: ${one.className || one.textContent}`);
  }
  const boxes = [...document.querySelector('.cal-head').children].filter(isShown).map((one) => [one, one.getBoundingClientRect()]);
  for (const [one, a] of boxes) for (const [two, b] of boxes) if (one !== two && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) found.push(`on top of each other: ${one.className}, ${two.className}`);
  return [...new Set(found)];
};

test('text at twice the size stays whole in every view', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const server = await openCalendarServer(t);
  for (const [size, width, height] of SIZES) {
    const page = await openCalendarPage(t, server, { width, height });
    await page.run(() => void (document.documentElement.style.fontSize = '200%'));
    for (const view of VIEWS) {
      await choose(page, view);
      assert.deepEqual(await page.run(broken), [], `${size}, ${view}`);
    }
    await page.click('.cal-add');
    await page.until(() => document.querySelector('.cal-card'));
    assert.deepEqual(await page.run(broken), [], `${size}, the card`);
  }
});

const focused = () => {
  const one = document.activeElement;
  const identities = window.calendarFocusIdentities ||= new WeakMap();
  if (!identities.has(one)) identities.set(one, (window.calendarFocusSequence = (window.calendarFocusSequence || 0) + 1));
  const style = getComputedStyle(one);
  const box = one.getBoundingClientRect();
  return {
    identity: identities.get(one),
    isBody: one === document.body, isCalendar: Boolean(one.closest('.cal')), name: one.getAttribute('aria-label') || one.textContent.trim().slice(0, 60),
    key: `${one.className}|${one.dataset.action}|${one.dataset.id || one.dataset.day || ''}|${one.textContent.trim().slice(0, 40)}`,
    isMarked: style.outlineStyle !== 'none' || style.boxShadow !== 'none', isInView: box.width > 0 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth,
  };
};

test('Tab goes through every view, marked and in view, and out again', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const server = await openCalendarServer(t);
  for (const [size, width, height] of SIZES) {
    const page = await openCalendarPage(t, server, { width, height });
    for (const view of VIEWS) {
      await choose(page, view);
      // Blurring preserves Chrome's sequential focus starting point near the view picker.
      await page.run(() => {
        const start = document.createElement('div');
        start.tabIndex = -1;
        document.body.prepend(start);
        start.focus();
        start.remove();
      });
      const seen = [];
      let exited = false;
      for (let step = 0; step < 250; step += 1) {
        await page.press('Tab');
        const now = await page.run(focused);
        if (process.env.CALENDAR_FOCUS_TRACE) t.diagnostic(JSON.stringify({ size, view, step, ...now, legacyRepeat: Boolean(seen.length && now.key === seen[0].key) }));
        if (now.isBody || (seen.length && now.identity === seen[0].identity)) {
          exited = true;
          break;
        }
        seen.push(now);
      }
      const mine = seen.filter(({ isCalendar }) => isCalendar);
      assert.ok(mine.length > 4 && exited, `${size}, ${view}: ${seen.length} stops`);
      for (const [what, wrong] of [['name', ({ name }) => !name], ['mark', ({ isMarked }) => !isMarked], ['place in view', ({ isInView }) => !isInView]]) {
        assert.deepEqual(mine.filter(wrong).map(({ key }) => key), [], `${size}, ${view}: stops without a ${what}`);
      }
    }
  }
});

test('the words can be read on every colour, in light and in black', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const server = await openCalendarServer(t, { modules: [layout] });
  for (const theme of ['light', 'black', 'paper', 'mocha', 'graphite']) {
    assert.equal((await server.person('/api/layout/change', { theme })).status, 200);
    const page = await openCalendarPage(t, server);
    await page.until(name => document.documentElement.dataset.theme === name, currentLook(theme));
    for (const view of VIEWS) {
      await choose(page, view);
      const weak = await page.run(() => {
        const canvas = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
        const paint = (colours) => {
          canvas.clearRect(0, 0, 1, 1);
          for (const colour of colours) { canvas.fillStyle = colour; canvas.fillRect(0, 0, 1, 1); }
          return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const light = (rgb) => rgb.map((one) => one / 255).map((one) => (one <= 0.04045 ? one / 12.92 : ((one + 0.055) / 1.055) ** 2.4)).reduce((sum, one, index) => sum + one * [0.2126, 0.7152, 0.0722][index], 0);
        const found = [];
        for (const one of document.querySelectorAll('.cal :is(b, i, span, strong, em, h1, h2, h3, p, button)')) {
          const own = [...one.childNodes].some((node) => node.nodeType === 3 && node.nodeValue.trim());
          // What is over may be quieter.
          if (!own || !one.getClientRects().length || one.closest('.is-past, .is-done, :disabled')) continue;
          const layers = [];
          for (let up = one; up; up = up.parentElement) layers.unshift(getComputedStyle(up).backgroundColor);
          const back = paint(layers);
          const [a, b] = [light(paint([...layers, getComputedStyle(one).color])), light(back)].sort((x, y) => y - x);
          const ratio = (a + 0.05) / (b + 0.05);
          if (ratio < 4.5) found.push(`${one.className || one.tagName} in ${one.parentElement.className}: ${ratio.toFixed(2)}`);
        }
        return [...new Set(found)];
      });
      assert.deepEqual(weak, [], `${theme}, ${view}`);
    }
    await page.close();
  }
});

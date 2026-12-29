import test from 'node:test';
import assert from 'node:assert/strict';

import { NO_BROWSER } from './browser.mjs';
import { openDemo } from './page-helpers.mjs';

const browser = { skip: NO_BROWSER, timeout: 120_000 };
const BIG_TEXT = "document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '200%'; });";
const PLACES = ['/', '/mail', '/feed', '/calendar', '/saved'];

/** Text that runs out of its button or field, and neighbours in a head that cover each other. */
const broken = () => {
  const isShown = (element) => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden';
  const name = (element) => element.id || element.className || element.textContent.trim();
  const found = document.documentElement.scrollWidth > innerWidth ? ['the page is too wide'] : [];
  for (const element of document.querySelectorAll('button, input, label')) {
    if (isShown(element) && element.scrollHeight > element.clientHeight + 4 && element.clientHeight > 8) found.push(`cut off: ${name(element)}`);
  }
  for (const head of document.querySelectorAll('.list-title, .brief-head, .commands')) {
    const boxes = [...head.children].filter(isShown).map((element) => [element, element.getBoundingClientRect()]);
    for (const [one, a] of boxes) for (const [two, b] of boxes) {
      if (one !== two && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) found.push(`on top of each other: ${name(one)}, ${name(two)}`);
    }
  }
  return [...new Set(found)];
};

for (const [size, width, height] of [['laptop', 1440, 900], ['phone', 390, 844]]) {
  test(`text at twice the size stays whole on a ${size}`, browser, async (t) => {
    const demo = await openDemo(t);
    const page = await demo.page('/', { width, height, before: BIG_TEXT });
    for (const place of PLACES) {
      await page.goTo(demo.origin + place);
      await page.until(() => document.querySelector('.item-card'));
      assert.deepEqual(await page.run(broken), [], place);
    }
    await page.goTo(`${demo.origin}/settings`);
    await page.until(() => document.querySelector('.setting'));
    assert.deepEqual(await page.run(broken), [], '/settings');
  });
}

const focused = () => {
  const element = document.activeElement;
  const style = getComputedStyle(element);
  const holder = element.closest('.field, .quick-note') || element;
  const box = element.getBoundingClientRect();
  return {
    isBody: element === document.body,
    name: element.getAttribute('aria-label') || document.getElementById(element.getAttribute('aria-labelledby'))?.textContent || element.textContent.trim().slice(0, 60) || element.placeholder || element.labels?.[0]?.textContent || '',
    key: `${element.id}|${element.className}|${element.dataset.action || ''}|${element.dataset.id || ''}|${element.textContent.trim().slice(0, 40)}`,
    isMarked: style.outlineStyle !== 'none' || style.boxShadow !== 'none' || getComputedStyle(holder).boxShadow !== 'none',
    isInView: box.width > 0 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth,
  };
};

for (const [size, width, height] of [['laptop', 1440, 900], ['phone', 390, 844]]) {
  test(`Tab goes through every place on a ${size}, marked and in view, and out again`, browser, async (t) => {
    const demo = await openDemo(t);
    const page = await demo.page('/', { width, height });
    for (const place of [...PLACES, '/settings#modules']) {
      await page.goTo('about:blank');
      await page.goTo(demo.origin + place);
      await page.until(() => document.querySelector('.item-card, .setting'));
      const seen = [];
      for (let step = 0; step < 250; step += 1) {
        await page.press('Tab');
        const now = await page.run(focused);
        if (now.isBody || (seen.length && now.key === seen[0].key)) break;
        seen.push(now);
      }
      assert.ok(seen.length > 8 && seen.length < 250, `${place}: ${seen.length} stops`);
      assert.deepEqual(seen.filter((stop) => !stop.name).map((stop) => stop.key), [], `${place}: stops without a name`);
      assert.deepEqual(seen.filter((stop) => !stop.isMarked).map((stop) => stop.key), [], `${place}: stops without a mark`);
      assert.deepEqual(seen.filter((stop) => !stop.isInView).map((stop) => stop.key), [], `${place}: stops out of view`);
    }
  });
}

test('Find Enter fails to focus .reader-in because store.notify defers render past focusReader()', browser, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/mail');
  const find = async (words) => {
    await page.press('g');
    await page.until(() => document.activeElement.id === 'find-input');
    await page.type(words);
    await page.until(() => document.querySelector('.find-row'));
    await page.press('Enter');
    await page.until(() => !document.querySelector('.find'));
  };
  await find('patient pour');
  assert.match(await page.run(() => document.activeElement.className), /reader-in/);
  await find('text size');
  assert.equal(await page.until(() => document.activeElement.closest('.setting')?.id), 'setting-modules.textSize');
});

test('on a phone the chosen section of Settings is in view', browser, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/', { width: 390, height: 844 });
  await page.goTo('about:blank');
  await page.goTo(`${demo.origin}/settings#you`);
  const box = await page.until(() => {
    const { left, right } = document.querySelector(".settings-sections [aria-current='page']").getBoundingClientRect();
    return { left, right };
  });
  assert.ok(box.left >= 0 && box.right <= 390, JSON.stringify(box));
});

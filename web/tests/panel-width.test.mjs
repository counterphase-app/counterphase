/** The side panel while the window changes its width. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { NO_BROWSER } from './browser.mjs';
import { openDemo } from './page-helpers.mjs';

const skip = NO_BROWSER;
const isPanel = (value) => document.querySelector('.app-root').dataset.panel === value;
const coversPage = () => document.elementFromPoint(innerWidth / 2, innerHeight / 2).closest('[data-part="panel"]') !== null;
/** The browser tells the page about its new width in the next frame. */
async function resize(page, width, height) {
  await page.resize(width, height);
  await page.run(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test('from laptop to phone the panel closes, and after widening it is as it was', { skip }, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page();
  await page.until(isPanel, 'closed');
  await page.click('.panel-rail [data-tab="glance"]');
  await page.until(isPanel, 'open');
  await resize(page, 390, 844);
  await page.until(isPanel, 'closed');
  assert.equal(await page.run(coversPage), false);
  await resize(page, 1440, 900);
  await page.until(isPanel, 'open');

  await page.press(']');
  await page.until(isPanel, 'closed');
  await resize(page, 390, 844);
  await page.click('[data-menu="phone-places"]');
  await page.press('End');
  await page.press('Enter');
  await page.until(isPanel, 'open');
  assert.ok(await page.run(() => document.querySelector('[data-part="list"]').inert));
  await page.press('Escape');
  await page.until(() => document.activeElement.dataset.menu === 'phone-places');
  await page.press('Enter');
  await page.press('End');
  await page.press('Enter');
  await page.until(isPanel, 'open');
  await resize(page, 1440, 900);
  await page.until(isPanel, 'closed');
  await page.run(() => location.reload());
  await page.until(() => document.querySelector('.item-card'));
  assert.ok(await page.run(isPanel, 'closed'), 'what was closed on the laptop stays closed');
});

test('a page loaded on a phone remembers the panel view after it is opened', { skip }, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/', { width: 390, height: 844 });
  assert.ok(await page.run(isPanel, 'closed'));
  await resize(page, 1000, 800);
  assert.ok(await page.run(isPanel, 'closed'), 'between a phone and a laptop it would push the list away');
  await resize(page, 1440, 900);
  await page.until(isPanel, 'closed');
  await page.click('.panel-rail [data-tab="summary"]');
  await page.until(() => document.querySelector('#panel-tab-summary')?.getAttribute('aria-selected') === 'true');
  await page.run(() => location.reload());
  await page.until(() => document.querySelector('#panel-tab-summary')?.getAttribute('aria-selected') === 'true');
});

test('in Settings on a phone the switch keeps the page in sight', { skip }, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/', { width: 390, height: 844 });
  await page.goTo(`${demo.origin}/settings#modules.panel`);
  await page.until(() => document.querySelector('#setting-modules\\.panel [role="switch"]'));
  const isOn = () => document.querySelector('#setting-modules\\.panel [role="switch"]').getAttribute('aria-checked');
  assert.equal(await page.run(isOn), 'false');
  await page.click('#setting-modules\\.panel [role="switch"]');
  await page.until(() => document.querySelector('#setting-modules\\.panel [role="switch"]').getAttribute('aria-checked') === 'true');
  assert.ok(await page.run(isPanel, 'closed'));
  await resize(page, 1440, 900);
  await page.until(isPanel, 'open');
});

import test from 'node:test';
import assert from 'node:assert/strict';

import { NO_BROWSER } from './browser.mjs';
import { openDemo, selectPanelMenuItem, showGlanceWidget } from './page-helpers.mjs';

const options = { skip: NO_BROWSER, timeout: 60_000 };
const value = (selector) => document.querySelector(selector)?.value;
async function openNotes(page) {
  await page.click('.menu [data-section="saved"]');
  await page.click('.switch-tabs [data-section="note"]');
}
const focused = () => document.activeElement.id;

test('typed text, the focus and the place in a list survive what changes around them', options, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/', { height: 700 });

  await page.click('.menu [data-section="feed"]');
  await page.click('.pills [data-section="podcast"]');
  await page.click('.podcast-player [data-action="pod-play"]');
  await openNotes(page);
  await page.click('[data-action="toggle-composer"]');
  assert.equal(await page.run(focused), 'note-composer-title');
  await page.type('Ferry check');
  await page.click('#note-composer-body');
  await page.type('Confirm the crossing');
  await page.click('#note-composer-pin');
  await page.click('#note-edit-body');
  await page.run(() => document.activeElement.setSelectionRange(6, 10));
  await page.run(() => document.querySelector('#note-edit-title').setAttribute('data-mark', 'same element'));

  // The episode plays on, and every second the page has something new to show.
  await new Promise((resolve) => setTimeout(resolve, 2300));
  assert.equal(await page.run(value, '#note-composer-title'), 'Ferry check');
  assert.equal(await page.run(value, '#note-composer-body'), 'Confirm the crossing');
  assert.equal(await page.run(() => document.querySelector('#note-composer-pin').checked), true);
  assert.deepEqual(await page.run(() => [document.activeElement.id, document.activeElement.selectionStart, document.activeElement.selectionEnd]), ['note-edit-body', 6, 10]);
  assert.equal(await page.run(() => document.querySelector('#note-edit-title').dataset.mark), 'same element', 'a field is not made again');

  // Another place and back.
  await page.click('.menu [data-section="mail"]');
  await openNotes(page);
  await page.click('[data-action="toggle-composer"]');
  assert.equal(await page.run(value, '#note-composer-title'), 'Ferry check');
  // Cancel ends it.
  await page.click('#note-composer-cancel');
  await page.click('[data-action="toggle-composer"]');
  assert.equal(await page.run(value, '#note-composer-title'), '');
  assert.doesNotMatch(await page.run(() => JSON.stringify({ ...localStorage })), /Ferry check/);
  assert.deepEqual(page.problems.filter((problem) => !problem.includes('favicon')), []);
});

test('a notice that goes away leaves the cursor in the text', options, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page();
  await page.click('.menu [data-section="mail"]');
  await showGlanceWidget(page, 'Quick note');
  await page.click('.commands [data-action="save"]');
  await page.until(() => document.querySelector('.toast'));
  await page.click('#quick-note');
  await page.type('Draft note');
  await page.click('[data-action="dismiss-toast"]');
  assert.deepEqual(await page.run(() => [document.querySelector('.toast'), document.activeElement.id, document.activeElement.value]), [null, 'quick-note', 'Draft note']);
});

test('starting the demo again discards an unfinished note', options, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page();
  await openNotes(page);
  await page.click('[data-action="toggle-composer"]');
  await page.type('Do not leak');
  assert.equal(await page.run(value, '#note-composer-title'), 'Do not leak');
  await page.run(() => (window.confirm = () => true));
  await page.click('.menu [data-menu="phone-places"]');
  await selectPanelMenuItem(page, 'Settings');
  await page.click('[data-action="open-section"][data-id="data"]');
  await page.click('[data-action="reset-demo"]');
  await page.until(() => document.querySelector('.toast')?.textContent.includes('Reset to clean synthetic demo fixtures'));
  await openNotes(page);
  await page.click('[data-action="toggle-composer"]');
  assert.equal(await page.run(value, '#note-composer-title'), '');
});

test('after the last control of a row is gone, the keyboard goes on from the open row', options, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/mail');
  await page.run(() => document.querySelector('.item-card [data-action="done"]').focus());
  await page.press('Enter');
  assert.equal(await page.run(() => document.activeElement !== document.body), true);
});

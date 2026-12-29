import test from 'node:test';
import assert from 'node:assert/strict';
import { NO_BROWSER } from './browser.mjs';
import { openDemo, openServerPage } from './page-helpers.mjs';
import { ARTICLES, startAsk } from './ask-helpers.mjs';

const grip = (name) => `.pane-handle[data-pane="${name}"]`;
const nav = (section) => `.hd [data-section="${section}"], .menu [data-section="${section}"]`;
const shown = (page) => page.run(() =>
  [...document.querySelectorAll('.pane-handle')].filter((handle) => handle.checkVisibility({ visibilityProperty: true })).map(({ dataset }) => dataset.pane),
);
const widthOf = (page, selector) => page.run((css) => Math.round(document.querySelector(css).getBoundingClientRect().width), selector);
// The Glance card has a gutter. The separator controls the entire grid track.
const panelWidth = (page) => page.run(() => {
  const panel = document.querySelector('.panel');
  return Math.round(panel.getBoundingClientRect().width + parseFloat(getComputedStyle(panel).marginRight));
});
const readerWidth = (page) => widthOf(page, '.detail-col');
const focusGrip = (page, name) => page.run((selector) => document.querySelector(selector).focus(), grip(name));

async function mouseOnGrip(page, name, delta, doubleClick = false) {
  const point = await page.run((selector) => {
    const handle = document.querySelector(selector);
    const rect = handle.getBoundingClientRect();
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    if (document.elementFromPoint(x, y) !== handle) throw new Error('Separator cannot be reached by the pointer');
    return { x, y };
  }, grip(name));
  const mouse = (type, x, buttons, clickCount) => page.call('Input.dispatchMouseEvent', {
    type, x, y: point.y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount,
  });
  await mouse('mouseMoved', point.x, 0, 0);
  await mouse('mousePressed', point.x, 1, 1);
  if (delta) await mouse('mouseMoved', point.x + delta, 1, 1);
  await mouse('mouseReleased', point.x + delta, 0, 1);
  if (doubleClick) {
    await mouse('mousePressed', point.x, 1, 2);
    await mouse('mouseReleased', point.x, 0, 2);
  }
}

test('desktop separators resize by pointer and keyboard, persist, and reset', { skip: NO_BROWSER }, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/', { width: 1680, height: 900 });
  await page.click(nav('mail'));
  assert.equal(await page.run(() => getComputedStyle(document.documentElement).colorScheme), 'light');
  assert.deepEqual(await shown(page), ['list']);
  await page.press(']');
  assert.deepEqual(await shown(page), ['list', 'panel']);

  const list = await widthOf(page, '.feed-col');
  await focusGrip(page, 'list');
  await page.press('ArrowRight');
  assert.equal(await widthOf(page, '.feed-col'), list + 12);
  await page.press('End');
  assert.ok(await readerWidth(page) >= 320);
  await page.press('Home');
  assert.equal(await widthOf(page, '.feed-col'), 300);

  const panel = await panelWidth(page);
  await mouseOnGrip(page, 'panel', -90);
  assert.equal(await panelWidth(page), panel + 90);
  await focusGrip(page, 'panel');
  await page.press('ArrowRight', { shift: true });
  assert.equal(await panelWidth(page), panel + 42);

  await page.reload();
  await page.until(() => document.querySelector('.menu [data-section="mail"]'));
  await page.click(nav('mail'));
  assert.deepEqual(await shown(page), ['list', 'panel']);
  assert.equal(await widthOf(page, '.feed-col'), 300);
  assert.equal(await panelWidth(page), panel + 42);
  assert.equal(await page.run((selector) => document.querySelector(selector).getAttribute('aria-valuenow'), grip('panel')), String(panel + 42));

  await focusGrip(page, 'panel');
  await page.press('Enter');
  assert.equal(await panelWidth(page), panel);
  await mouseOnGrip(page, 'list', 0, true);
  assert.equal(await widthOf(page, '.feed-col'), list);
  assert.deepEqual(page.problems, []);
});

test('separators adapt to narrower dark layouts and respect covered panes', { skip: NO_BROWSER }, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/brief', { width: 1920, height: 900, isDark: true });
  assert.equal(await page.run(() => getComputedStyle(document.documentElement).colorScheme), 'dark');
  assert.deepEqual(await shown(page), []);
  await page.press(']');
  assert.deepEqual(await shown(page), ['panel']); // Brief owns its internal layout.
  await page.click(nav('mail'));
  await focusGrip(page, 'panel');
  await page.press('End');
  const panel = await panelWidth(page);
  assert.equal(panel, 620);

  await page.resize(1220, 900);
  assert.deepEqual(await shown(page), ['list', 'panel']);
  assert.ok(await readerWidth(page) >= 320);
  assert.ok(await panelWidth(page) < panel);
  const gripStyle = await page.run((selector) => {
    const handle = document.querySelector(selector);
    return [getComputedStyle(handle).cursor, getComputedStyle(handle, '::before').backgroundColor];
  }, grip('panel'));
  assert.equal(gripStyle[0], 'col-resize');
  assert.notEqual(gripStyle[1], 'rgba(0, 0, 0, 0)');

  await page.resize(1080, 900);
  assert.deepEqual(await shown(page), ['list']);
  await page.click('.panel-rail [data-tab="glance"]');
  assert.deepEqual(await shown(page), ['list', 'panel']);
  await page.resize(900, 900);
  assert.deepEqual(await shown(page), ['panel']);
  await page.resize(390, 800);
  assert.deepEqual(await shown(page), []);
  await page.resize(1920, 900);
  assert.equal(await panelWidth(page), panel);

  await page.click('[data-action="toggle-panel"]');
  assert.deepEqual(await shown(page), ['list']);
  assert.deepEqual(page.problems, []);
});

test('expanded Ask and Focus suspend the separators and restore the saved layout', { skip: NO_BROWSER }, async (t) => {
  const server = await startAsk(t);
  const article = await server.idOf(ARTICLES[0].title);
  const page = await openServerPage(t, server, '/feed', { width: 1680, height: 900 });
  await page.click(nav('mail'));
  await page.press(']');
  await focusGrip(page, 'panel');
  await page.press('ArrowLeft', { shift: true });
  const panel = await panelWidth(page);
  await page.click('.panel [data-tab="ask"]');
  await page.click('[data-action="ask-grow"]');
  assert.deepEqual(await shown(page), []);
  await page.click('[data-action="ask-grow"]');
  assert.equal(await panelWidth(page), panel);

  await page.click(nav('feed'));
  const row = `.feed-col [data-id="${article}"][data-action="select-item"]`;
  await page.click(row);
  assert.deepEqual(await shown(page), ['list', 'panel']);
  await page.press('f');
  await page.until(() => document.querySelector('[data-action="leave-focus"]'));
  assert.deepEqual(await shown(page), []);
  await page.click('[data-action="leave-focus"]');
  assert.deepEqual(await shown(page), ['list', 'panel']);
  assert.equal(await panelWidth(page), panel);
  assert.deepEqual(page.problems, []);
});

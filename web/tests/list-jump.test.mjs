/** "Top" and "Bottom" over long lists, their keys, and the place's name. Invented items only. */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { handleKeydown } from '../src/frame/keyboard.js';
import { jumpButtons, jumpOf } from '../src/frame/listJump.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';

test('"Top" shows after two screens, "Bottom" beside it in a list longer than five', () => {
  assert.deepEqual(jumpButtons({ top: 1000, height: 600, full: 9000 }), { top: false, bottom: false });
  assert.deepEqual(jumpButtons({ top: 1300, height: 600, full: 2400 }), { top: true, bottom: false });
  assert.deepEqual(jumpButtons({ top: 1300, height: 600, full: 9000 }), { top: true, bottom: true });
  assert.deepEqual(jumpButtons({ top: 8400, height: 600, full: 9000 }), { top: true, bottom: false }, 'already at the end');
  assert.deepEqual(jumpButtons({ top: 0, height: 0, full: 0 }), { top: false, bottom: false });
});

test('Home and End everywhere, ⌘↑ ⌘↓ on a Mac, Ctrl+Home and Ctrl+End elsewhere', () => {
  assert.equal(jumpOf({ key: 'Home' }, true), 'top');
  assert.equal(jumpOf({ key: 'End' }, false), 'bottom');
  assert.equal(jumpOf({ key: 'ArrowUp', metaKey: true }, true), 'top');
  assert.equal(jumpOf({ key: 'ArrowDown', metaKey: true }, true), 'bottom');
  assert.equal(jumpOf({ key: 'ArrowUp', ctrlKey: true }, true), '', 'Ctrl+Up belongs to the Mac');
  assert.equal(jumpOf({ key: 'Home', ctrlKey: true }, false), 'top');
  assert.equal(jumpOf({ key: 'ArrowUp', metaKey: true }, false), '');
  assert.equal(jumpOf({ key: 'ArrowUp' }, true), '');
  assert.equal(jumpOf({ key: 'Home', shiftKey: true }, true), '');
});

test('the keys do nothing while the person types', () => {
  const asked = [];
  const state = { find: {}, panel: {}, focus: {}, places: [], shortcuts: {}, start: {} };
  const store = { peek: () => state, getState: () => state };
  const press = (event) => handleKeydown(event, store, { jump: (where) => asked.push(where) });
  assert.equal(press({ key: 'Home', target: { tagName: 'INPUT' } }), false);
  assert.equal(press({ key: 'ArrowUp', metaKey: true, target: { tagName: 'TEXTAREA' } }), false);
  assert.equal(press({ key: 'End', target: { isContentEditable: true } }), false);
  assert.deepEqual(asked, []);
  assert.equal(press({ key: 'End', target: { tagName: 'BODY' } }), true);
  assert.deepEqual(asked, ['bottom']);
});

test('in the page: the buttons, the keys and the name scroll the Feed, and nothing else moves', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const stories = Array.from({ length: 90 }, (_, n) => ({
    kind: 'reading', sourceLabel: `Invented Weekly ${n % 4}`, author: '', title: `Harbour report number ${n + 1}`, h: n + 1,
    body: 'The harbour office published its invented weekly figures, and nothing in them was surprising.',
  }));
  const seed = { id: 'jump-seed', async start(ctx) {
    await ctx.store.upsertItems('saved:list', stories.map(({ h, ...story }, n) => ({ ...story, externalId: `jump-${n}`, url: `https://paper.example/jump-${n}`, publishedAt: Date.now() - h * 600_000 })));
    return {};
  } };
  const app = await startMailPage({
    withOffice: false, draftsOnly: true, home: [], modules: [seed],
    fetchFn: async (url) => ({ status: 404, url: String(url), headers: {}, body: Buffer.alloc(0) }),
  });
  t.after(() => app.close());
  await app.call('refresh', {});
  await app.until(async () => (await app.call('items')).items.length >= 90);
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/feed`, {
    width: 1280, height: 720, isDark: true,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}'); localStorage.setItem('counterphase.web.view.v1', JSON.stringify({ feedLookDesktop: 'list', feedPresentation: 'list' }))`,
  });
  await page.until(() => document.querySelector('[data-action="show-whole"]'));
  await page.click('[data-action="show-whole"]');
  const at = () => page.run(() => {
    const list = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col');
    return { top: Math.round(list.scrollTop), left: Math.round(list.scrollHeight - list.scrollTop - list.clientHeight), height: list.clientHeight };
  });
  const shown = () => page.run(() => [...document.querySelectorAll('.list-jump[data-jump-for="list"]:not([hidden]) > :not([hidden])')].map((button) => button.textContent.slice(1)));
  const press = (key, meta = false) => page.run((key, meta) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: meta, bubbles: true })), key, meta);
  const chosen = () => page.run(() => document.querySelector('[data-action="select-item"][aria-current="true"]')?.dataset.id || '');
  // The press on "show the whole list" scrolled down to it: start again from the top.
  await page.run(() => { (document.querySelector('.feed-col .lst') || document.querySelector('.feed-col')).scrollTop = 0; });
  await page.until(() => document.querySelector('.list-jump').hidden);
  assert.deepEqual(await shown(), []);
  await page.run(() => { const list = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col'); list.scrollTop = list.clientHeight * 2.5; });
  await page.until(() => document.querySelector('.list-jump:not([hidden])'));
  assert.deepEqual(await shown(), ['Top', 'Bottom']);
  if (process.env.SHOTS) await page.picture(path.join(process.env.SHOTS, 'jump-feed-dark.png'));
  await press('End');
  await page.until(() => { const list = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col'); return list.scrollHeight - list.scrollTop - list.clientHeight < 3; });
  await page.until(() => document.querySelector('.list-jump [data-jump="bottom"]').hidden);
  await press('Home');
  assert.equal((await at()).top, 0);
  await page.until(() => document.querySelector('.list-jump').hidden);

  // End and at once Home, before a frame is drawn: the list stays at the top. The same for the wheel after End.
  for (const then of ['Home', 'wheel']) {
    assert.equal(await page.run(async (then) => {
      const list = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col');
      const press = (key) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      press('End');
      if (then === 'Home') press('Home');
      else {
        list.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -5000 }));
        list.scrollTop = 0;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
      return list.scrollTop;
    }, then), 0, then);
  }

  // A pointer press leaves the keyboard where it was.
  await page.run(() => { const list = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col'); list.scrollTop = list.clientHeight * 2.5; });
  await page.until(() => document.querySelector('.list-jump:not([hidden])'));
  const focused = await page.run(() => { document.querySelector('#search-input').focus(); return document.activeElement.id; });
  await page.click('.list-jump [data-jump="top"]');
  assert.equal((await at()).top, 0);
  assert.equal(await page.run(() => document.activeElement.id), focused);
  assert.equal(await page.run(() => (document.activeElement.value)), '');
  await page.run(() => document.activeElement.blur());

  // The name over the list, and the place's button in the header.
  for (const name of ['.list-title > h1', '[data-action="nav"][data-section="feed"][aria-current="page"]']) {
    await page.run(() => { const list = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col'); list.scrollTop = 900; });
    await page.click(name);
    await page.until(() => (document.querySelector('.feed-col .lst') || document.querySelector('.feed-col')).scrollTop === 0);
  }

  // After an item is done, keeping the place goes on as before.
  await press('End');
  await press('Home');
  await press('j');
  const before = await chosen();
  await press('e');
  await page.until((before) => !document.querySelector(`[data-action="select-item"][data-id="${before}"]`), before);
  // The next one is chosen, and the list stays where keeping the place put it.
  await page.until(() => document.querySelector('[data-action="select-item"][aria-current="true"]'));
  assert.ok((await at()).top < (await at()).height, 'the list did not move away');
});

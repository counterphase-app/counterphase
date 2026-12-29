import assert from 'node:assert/strict';
import test from 'node:test';

import layout from '../server/modules/layout/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { PASSWORD, USER, startImap } from './mail-server.mjs';
import { letter } from './mail-page-helpers.mjs';
import { rowOffsets, windowRange } from '../src/shared/listWindow.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPaper } from './server-reading-helpers.mjs';

test('list windows account for measured heights, unknown rows and complete grid rows', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const sizes = new Map([['b', 100], ['c', 30], ['d', 50]]);
  assert.deepEqual([...rowOffsets(ids, sizes, 60)], [0, 60, 160, 190, 240, 300]);
  const grid = rowOffsets(ids, sizes, 60, 2);
  assert.deepEqual([...grid], [0, 0, 100, 100, 150, 210]);
  assert.deepEqual(windowRange(grid, 101, 149, 2), [2, 4]);
  assert.deepEqual(windowRange(grid, 149, 151, 2), [2, 5]);
  assert.deepEqual(windowRange(grid, -100, 0, 2), [0, 0]);
  assert.deepEqual(windowRange(grid, 211, 400, 2), [5, 5]);
});

test('a long Feed keeps keyboard selection and finds rows outside the window', { skip: NO_BROWSER }, async t => {
  const entries = Array.from({ length: 170 }, (_, index) => ({
    externalId: `s${index}`, url: `https://paper.example/story-${index}`, kind: 'reading',
    title: `Fixture story ${index}`, author: 'Synthetic author', sourceLabel: 'Synthetic feed',
    publishedAt: Date.now() - index * 60_000,
    body: 'A synthetic body for the reader. '.repeat(15 + index % 10),
    excerpt: 'A synthetic excerpt. '.repeat(index % 8 + 1),
  }));
  const app = await openPaper(t, { entries: [], seed: store => store.upsertItems('saved:window-test', entries) });
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/feed`, {
    width: 1440, height: 900,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});`,
  });
  const row = '[data-part="list"] [data-action="select-item"]';
  const selector = title => page.until((selector, title) => [...document.querySelectorAll(selector)]
    .find(el => el.textContent.includes(title)), row, title);
  const settled = () => page.run(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const clickLabel = async (selector, label) => page.run((selector, label) =>
    [...document.querySelectorAll(selector)].find(el => el.textContent.trim().startsWith(label))?.click(), selector, label);
  await page.until(() => document.querySelector('.feed-head .feed-sort'));
  await page.click('.feed-head .feed-sort');
  await page.until(() => [...document.querySelectorAll('[role^="menuitem"]')].find(el => el.textContent.trim().startsWith('Newest')));
  await clickLabel('[role^="menuitem"]', 'Newest');
  await page.until(() => document.querySelector('[data-menu="feedSort"]')?.getAttribute('aria-label') === 'Sort: Newest');
  await page.click('[data-action="feed-presentation"][data-view="list"]');
  await page.until(() => document.querySelector('[data-action="feed-presentation"][data-view="list"]')?.getAttribute('aria-pressed') === 'true');
  const more = '[data-action="show-whole"][data-id="feed:list:feed:active"]';
  await page.until(css => document.querySelector(css), more);
  await page.run(css => document.querySelector(css).click(), more);
  await page.until(css => document.querySelector('.lst[data-windowed-list]') && !document.querySelector(css), more).catch(async error => {
    const observed = await page.run(css => ({
      sort: document.querySelector('[data-menu="feedSort"]')?.getAttribute('aria-label'),
      windowed: document.querySelector('.lst')?.hasAttribute('data-windowed-list'),
      more: document.querySelector(css)?.textContent,
      top: document.querySelector('.lst')?.scrollTop,
    }), more);
    throw new Error(`${error.message} ${JSON.stringify(observed)}`);
  });
  await settled();
  await page.run(() => { document.querySelector('.lst').scrollTop = 0; });
  await selector('Fixture story 0');
  assert.ok((await page.run(sel => document.querySelectorAll(sel).length, row)) < 42);

  await page.run(() => { const list = document.querySelector('.lst'); list.scrollTop = list.scrollHeight; });
  await selector('Fixture story 169').catch(async err => {
    const observed = await page.run(sel => {
      const list = document.querySelector('.lst');
      return { top: list.scrollTop, height: list.scrollHeight, view: list.clientHeight,
        start: list.querySelector('[data-window-start]')?.getAttribute('style'),
        end: list.querySelector('[data-window-end]')?.getAttribute('style'),
        rows: [...document.querySelectorAll(sel)].map(el => el.textContent.match(/Fixture story (\d+)/)?.[1]) };
    }, row);
    throw new Error(`${err.message} ${JSON.stringify(observed)} ${JSON.stringify(page.problems.slice(0, 2))}`);
  });
  assert.equal(await page.run(sel => [...document.querySelectorAll(sel)].some(el => el.textContent.trim() === 'Fixture story 0'), row), false);
  const firstDrawn = await page.run(sel => {
    const el = document.querySelector(sel);
    const index = Number(el.textContent.match(/Fixture story (\d+)/)?.[1]);
    el.click();
    return index;
  }, row);
  assert.ok(firstDrawn > 1);
  const expected = firstDrawn - 1;
  await page.press('k');
  const waitForSelection = () => page.until((sel, index) => [...document.querySelectorAll(sel)].some(el =>
    el.getAttribute('aria-current') === 'true' && Number(el.textContent.match(/Fixture story (\d+)/)?.[1]) === index),
  row, expected);
  await waitForSelection();
  await settled();
  const position = await page.run(() => document.querySelector('.lst').scrollTop);
  await page.run(() => { document.querySelector('.lst').scrollTop = 0; });
  await selector('Fixture story 0');
  assert.equal(await page.run(sel => [...document.querySelectorAll(sel)].some(el => el.getAttribute('aria-current') === 'true'), row), false);
  await page.run(top => { document.querySelector('.lst').scrollTop = top; }, position);
  await waitForSelection();
  await settled();

  const shownAt = () => page.run(css => {
    const list = document.querySelector('.lst');
    const top = list.getBoundingClientRect().top;
    const row = [...list.querySelectorAll(css)].find(el => el.getBoundingClientRect().bottom > top);
    return { id: row?.dataset.id, y: Math.round(row?.getBoundingClientRect().top - top) };
  }, row);
  const beforeLeaving = await shownAt();
  assert.ok(beforeLeaving.id);
  await page.click('.hd [data-action="nav"][data-section="event"]');
  await page.until(() => document.querySelector('.cal'));
  await page.click('.hd [data-action="nav"][data-section="feed"]');
  await settled();
  await page.until((css, before) => {
    const list = document.querySelector('.lst[data-windowed-list]');
    if (!list || document.querySelector('[data-action="show-whole"][data-id="feed:list:feed:active"]')) return false;
    const row = [...list.querySelectorAll(css)].find(el => el.dataset.id === before.id);
    return row && Math.abs(row.getBoundingClientRect().top - list.getBoundingClientRect().top - before.y) < 8;
  }, row, beforeLeaving).catch(async error => {
    const seen = await page.run((css, before) => {
      const list = document.querySelector('.lst');
      const found = [...list.querySelectorAll(css)].find(el => el.dataset.id === before.id);
      return { route: location.pathname, top: list.scrollTop, height: list.scrollHeight, limit: Boolean(list.querySelector('[data-action="show-whole"]')),
        windowed: list.hasAttribute('data-windowed-list'), target: found && found.getBoundingClientRect().top - list.getBoundingClientRect().top,
        first: list.querySelector(css)?.textContent.trim() };
    }, row, beforeLeaving);
    throw new Error(`${error.message} ${JSON.stringify({ beforeLeaving, position, seen })}`);
  });

  await page.press('x');
  const control = '[data-part="list"] [data-action="feed-select-row"]';
  await page.until(sel => document.querySelector(sel), control);
  await page.run(sel => document.querySelector(sel).click(), control);
  await page.until(() => document.querySelector('.feed-selection .mail-selection-count')?.textContent.trim() === '1 selected');
  await settled();
  await page.run(() => {
    const list = document.querySelector('.lst');
    list.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -list.scrollTop }));
    list.scrollTop = 0;
  });
  await selector('Fixture story 0');
  await page.run(sel => document.querySelector(sel).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })), control);
  const selected = await page.until(() => {
    const count = Number(document.querySelector('.feed-selection .mail-selection-count')?.textContent.split(' ')[0]);
    return count > 100 ? count : null;
  });
  assert.ok(selected > 100);
  await page.press('x');
  await page.press('/');
  await page.until(() => document.activeElement?.id === 'search-input');
  await page.type('Fixture story 123');
  await selector('Fixture story 123');

  const planned = await app.idOf('Fixture story 150');
  assert.equal((await app.person('/api/items/state', { changes: [{ id: planned, briefDay: 'today' }] })).status, 200);
  await page.goTo(`${app.origin}/brief`);
  const briefRow = `[data-action="brief-row-open"][data-id="${planned}"]`;
  await page.click(briefRow);
  assert.equal(await page.run(() => location.pathname), '/brief');
  await page.click(`.bo[data-id="${planned}"] [data-action="brief-row-go"]`);
  const target = `[data-part="list"] [data-action="select-item"][data-id="${planned}"]`;
  await page.until(css => {
    const row = document.querySelector(css);
    const list = document.querySelector('[data-part="list"] .lst');
    const box = row?.getBoundingClientRect();
    const viewport = list?.getBoundingClientRect();
    return row?.getAttribute('aria-current') === 'true' && viewport && box.top >= viewport.top && box.bottom <= viewport.bottom;
  }, target);
  await page.click('[data-action="back-to-brief"]');
  await page.until(() => location.pathname === '/brief');
  await page.close();
});

test('Mail keeps the selected older page through a Feed update', { skip: NO_BROWSER }, async t => {
  const messages = Array.from({ length: 130 }, (_, i) => letter({
    from: 'Quay Office <mail@example.org>', subject: `Synthetic letter ${i}`, ago: i / 2 + 1, text: 'The message can stay in its folder.',
  }, i));
  const mailbox = await startImap(t, { messages });
  const app = await openPaper(t, {
    entries: [],
    modules: [layout, createMailModule({ credentials: fakeCredentials(), imapOptions: { plainLoopback: true }, isIdle: () => false, tickMs: 30 })],
  });
  const linked = await app.person('/api/mail/accounts', {
    type: 'mail', ai: 'agent', address: USER, host: '127.0.0.1', port: mailbox.port, password: PASSWORD, label: 'Synthetic',
  });
  assert.equal(linked.status, 200);
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, {
    width: 1440, height: 900,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});`,
  });
  const hasSort = await page.run(() => Boolean(document.querySelector('[data-menu="mailSort"]')));
  if (!hasSort) {
    const mail = '.hd [data-action="nav"][data-section="mail"]';
    await page.until(sel => document.querySelector(sel), mail);
    await page.click(mail);
  }
  await page.until(() => document.querySelector('[data-menu="mailSort"]')).catch(async err => {
    const state = await page.run(() => ({
      route: location.pathname, place: document.querySelector('#app')?.dataset.place,
      design: document.querySelector('#app')?.hasAttribute('data-design-route'),
      buttons: [...document.querySelectorAll('[data-part="list"] [data-action]')].slice(0, 8).map(el => [el.dataset.action, el.dataset.menu]),
      heading: document.querySelector('[data-part="list"] h1')?.textContent,
    }));
    throw new Error(`${err.message} ${JSON.stringify(state)} ${JSON.stringify(page.problems.slice(0, 4))}`);
  });
  if (await page.run(() => document.querySelector('[data-menu="mailSort"]').getAttribute('aria-label') !== 'Sort: Newest')) {
    await page.click('[data-menu="mailSort"]');
    await page.run(() => [...document.querySelectorAll('.pop button')].find(el => el.querySelector('b')?.textContent === 'Newest')?.click());
  }
  const more = '[data-action="mail-more"]:not([disabled])';
  await page.until(sel => document.querySelector(sel), more);
  await page.click(more);
  await page.until(() => document.querySelector('.lst[data-windowed-list]'));
  const select = '[data-part="list"] [data-action="select-item"]';
  await page.run(() => {
    const list = document.querySelector('.lst');
    list.scrollTop = list.scrollHeight * 0.8;
  });
  await page.until(sel => [...document.querySelectorAll(sel)].some(el => /Synthetic letter [6-9][0-9]/.test(el.textContent)), select);
  const id = await page.run(sel => {
    const row = [...document.querySelectorAll(sel)].find(el => /Synthetic letter [6-9][0-9]/.test(el.textContent));
    row.click();
    return row.dataset.id;
  }, select);
  await page.until(id => document.querySelector(`[data-part="list"] [data-id="${CSS.escape(id)}"][aria-current="true"]`), id);
  await app.store.upsertItems('saved:window-test', [{
    externalId: 'arrived', kind: 'reading', itemType: 'article', title: 'Feed update while reading older Mail',
    excerpt: 'Synthetic Feed change.', body: 'Synthetic Feed change.', publishedAt: Date.now(),
  }]);
  await page.run(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.until(id => document.querySelector(`[data-part="list"] [data-id="${CSS.escape(id)}"][aria-current="true"]`), id);
  assert.ok(await page.run(() => document.querySelector('.lst').scrollTop > 100));
  assert.ok((await page.run(sel => document.querySelectorAll(sel).length, select)) < 42);
  await page.close();
});

test('Feed lists (All, Read, Listen & watch, Social, Saved) keep independent scroll positions', { skip: NO_BROWSER }, async t => {
  const now = Date.now();
  const entries = [
    ...Array.from({ length: 110 }, (_, i) => ({
      externalId: `art-${i}`, url: `https://paper.example/art-${i}`, kind: 'reading',
      title: `Article story ${i}`, author: 'Synthetic author', sourceLabel: `Paper ${i % 10}`,
      publishedAt: now - i * 60_000, body: 'A synthetic article body. '.repeat(12), excerpt: 'A synthetic excerpt.',
    })),
    ...Array.from({ length: 30 }, (_, i) => ({
      externalId: `pod-${i}`, url: `https://pod.example/ep-${i}`, kind: 'podcast',
      title: `Podcast episode ${i}`, author: 'Show host', sourceLabel: `Podcast ${i % 5}`,
      publishedAt: now - (200 + i) * 60_000, body: 'Show notes. '.repeat(8), excerpt: 'Episode excerpt.',
    })),
    ...Array.from({ length: 20 }, (_, i) => ({
      externalId: `soc-${i}`, url: `https://example.social/@ada/${1000 + i}`, kind: 'social',
      title: `Social post ${i}`, author: `Person ${i % 5}`, sourceLabel: `@person${i % 5}@example.social`,
      publishedAt: now - (250 + i) * 60_000, body: `Short social post ${i}.`, excerpt: `Short social post ${i}.`,
    })),
  ];
  const app = await openPaper(t, { entries: [], seed: store => store.upsertItems('saved:scroll-lists', entries) });
  // Save 15 articles so Saved is scrollable too.
  const all = (await app.person('/api/items')).body.items;
  const toSave = all.filter(one => one.kind === 'reading').slice(0, 15).map(one => ({ id: one.id, saved: true }));
  assert.equal((await app.person('/api/items/state', { changes: toSave })).status, 200);

  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/feed`, {
    width: 1440, height: 900,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});`,
  });
  const settled = () => page.run(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 80)))));
  const clickTab = async label => {
    await page.run(label => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === label)?.click(), label);
    await settled();
  };
  await page.until(() => document.querySelector('.feed-col .lst [data-id]'));
  await settled();
  // Open the full list if capped behind Show all, so All and Read both have overlapping windowed rows.
  await page.run(() => document.querySelector('[data-action="show-whole"]')?.click());
  await settled();

  // Scroll All down into article rows shared with Read
  const allTop = await page.run(() => {
    const sc = document.querySelector('.feed-col .lst');
    sc.scrollTop = 900;
    return sc.scrollTop;
  });
  await settled();
  assert.ok(allTop >= 500, `All should be scrolled (got ${allTop})`);

  // Switch to Read: must start at 0, not carry over All's scroll
  await clickTab('Read');
  const readInitial = await page.run(() => document.querySelector('.feed-col .lst').scrollTop);
  assert.equal(readInitial, 0, `Read should open at top, got ${readInitial}`);

  // Scroll Read down to 500
  const readScrolled = await page.run(() => {
    const sc = document.querySelector('.feed-col .lst');
    sc.scrollTop = 500;
    return sc.scrollTop;
  });
  await settled();
  assert.ok(readScrolled >= 300, `Read should be scrolled (got ${readScrolled})`);

  // Switch to Listen & watch, Social, Saved: each must open at 0
  await clickTab('Listen & watch');
  assert.equal(await page.run(() => document.querySelector('.feed-col .lst').scrollTop), 0, 'Listen & watch opens at top');
  await clickTab('Social');
  assert.equal(await page.run(() => document.querySelector('.feed-col .lst').scrollTop), 0, 'Social opens at top');
  await clickTab('Saved');
  assert.equal(await page.run(() => document.querySelector('.feed-col .lst').scrollTop), 0, 'Saved opens at top');

  // Returning to Read and All restores their own saved positions
  await clickTab('Read');
  const readBack = await page.run(() => document.querySelector('.feed-col .lst').scrollTop);
  assert.ok(readBack >= 300, `Returning to Read restores its scroll (got ${readBack})`);
  await clickTab('All');
  const allBack = await page.run(() => document.querySelector('.feed-col .lst').scrollTop);
  assert.ok(allBack >= 300, `Returning to All restores its scroll (got ${allBack})`);
  await page.close();
});

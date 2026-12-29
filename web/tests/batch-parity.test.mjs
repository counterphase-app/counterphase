import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startListWorld } from './list-presentation-fixture.mjs';

const shots = process.env.COUNTERPHASE_MAC_PARITY_SHOTS;
const inbox = '[data-mail-selectable]';
const feedRows = '[data-feed-selectable].open';
const size = [[1440, 900], [1100, 850], [390, 844]];
const selectCount = (page, place, count) => page.until((selector, n) => document.querySelector(selector)?.textContent.trim() === `${n} selected`, place, count);
const button = (place, kind) => `[data-action="${place}-act-selected"][data-id="${kind}"]`;
const undo = (page) => page.click('.toast [data-action="undo"]');

async function choose(page, label) {
  await page.until((text) => [...document.querySelectorAll('.pop button b')].some((node) => node.textContent === text), label);
  await page.run((text) => [...document.querySelectorAll('.pop button b')].find((node) => node.textContent === text).closest('button').click(), label);
}

async function waitForItems(app, ids, condition) {
  await app.until(async () => {
    const { items } = await app.call('items');
    return ids.every((id) => items.some((item) => item.id === id && condition(item)));
  });
}

const stories = ['Tidal chart', 'Harbour buoys', 'Winter crossing'].map((title, index) => ({
  title, kind: 'reading', h: index + 1, body: `News for this week. ${title}.`, score: 95 - index,
}));

test('Feed selection batches Done, Later and read changes, and confirms the size of a section archive', { skip: NO_BROWSER, timeout: 240_000 }, async (t) => {
  const app = await startListWorld(t, { stories });
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  if (shots) await mkdir(shots, { recursive: true });
  for (const [width, height] of size) {
    const page = await browser.page(`${app.origin}/feed`, { width, height, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});` });
    try {
      const ids = await page.until((selector) => {
        const found = [...document.querySelectorAll(selector)].filter((row) => row.getClientRects().length).map((row) => row.dataset.id);
        return found.length >= 3 ? found.slice(0, 2) : null;
      }, feedRows);
      const selectTwo = async () => {
        if (width === 390) {
          // Select is in the Feed's ··· menu now (design of 21 December).
          if (await page.run(() => Boolean(document.querySelector('[data-action="feed-select-mode"]')?.getClientRects().length))) await page.click('[data-action="feed-select-mode"]');
          else {
            await page.click('[data-part="list"] [data-menu="feedOptions"]');
            const index = await page.until(() => [...document.querySelectorAll('[role^="menuitem"]')].find((one) => one.textContent.trim() === 'Select')?.dataset.index);
            await page.click(`[role^="menuitem"][data-index="${index}"]`);
          }
          const boxes = '[data-action="feed-select-row"]';
          await page.click(boxes);
          await page.click(`${boxes}[aria-checked="false"]`);
        } else {
          await page.run((selector) => {
            const rows = [...document.querySelectorAll(selector)];
            rows[0].dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
            [...document.querySelectorAll(selector)][1].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
          }, feedRows);
        }
        await selectCount(page, '.feed-selection [role="status"]', 2);
      };
      await selectTwo();
      if (shots) await page.picture(path.join(shots, `feed-selection-${width}.png`));
      await page.click(button('feed', 'read'));
      await waitForItems(app, ids, ({ read }) => read);
      await selectTwo();
      await page.click(button('feed', 'unread'));
      await waitForItems(app, ids, ({ read }) => !read);
      await undo(page);
      await waitForItems(app, ids, ({ read }) => read);
      await undo(page);
      await waitForItems(app, ids, ({ read }) => !read);
      await selectTwo();
      await page.click(button('feed', 'later'));
      await waitForItems(app, ids, ({ status }) => status === 'later');
      await undo(page);
      await waitForItems(app, ids, ({ status }) => status === 'active');
      await selectTwo();
      await page.click(button('feed', 'done'));
      await waitForItems(app, ids, ({ status }) => status === 'done');
      await undo(page);
      await waitForItems(app, ids, ({ status }) => status === 'active');
      await page.press('x');
      const section = await page.until(() => {
        const items = JSON.parse(document.querySelector('[data-action="feed-archive-all"]')?.dataset.items || '[]');
        return items.length ? items : null;
      });
      const count = section.length;
      await page.click('[data-action="feed-archive-all"]');
      await page.until((n) => document.querySelector('.pop')?.textContent.includes(`Mark ${n} ${n === 1 ? 'item' : 'items'} done`), count);
      await page.press('Escape');
      await waitForItems(app, ids, ({ status }) => status === 'active');
      await page.click('[data-action="feed-archive-all"]');
      await choose(page, `Mark ${count} ${count === 1 ? 'item' : 'items'} done`);
      await waitForItems(app, section, ({ status }) => status === 'done');
      await undo(page);
      await waitForItems(app, section, ({ status }) => status === 'active');
    } finally {
      await page.close();
    }
  }
});

test('selected Mail conversations can be marked unread or snoozed together and undone', { skip: NO_BROWSER, timeout: 220_000 }, async (t) => {
  const app = await startListWorld(t, { stories });
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  if (shots) await mkdir(shots, { recursive: true });
  for (const [width, height] of size) {
    const page = await browser.page(`${app.origin}/mail`, { width, height, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});` });
    try {
      await page.until((selector) => document.querySelectorAll(selector).length >= 2, inbox);
      const selectTwo = async () => {
        await page.press('x');
        const checks = '[data-action="mail-select-row"]';
        await page.click(checks);
        await page.click(`${checks}[aria-checked="false"]`);
        await selectCount(page, '.mail-selection-count', 2);
        return page.run((selector) => [...document.querySelectorAll(selector)].map((row) => row.dataset.id), `${checks}[aria-checked="true"]`);
      };
      const ids = await selectTwo();
      const all = (await app.call('items')).items.filter(({ id }) => ids.includes(id));
      await app.call('mail/act', { ids, to: 'read' });
      await waitForItems(app, ids, ({ read }) => read);
      await page.until((selector) => document.querySelector(selector), button('mail', 'unread'));
      if (shots) await page.picture(path.join(shots, `mail-batch-${width}.png`));
      await page.click(button('mail', 'unread'));
      await waitForItems(app, ids, ({ read }) => !read);
      await undo(page);
      await waitForItems(app, ids, ({ read }) => read);
      const snoozed = await selectTwo();
      await page.click(button('mail', 'later'));
      await choose(page, 'Tomorrow');
      await waitForItems(app, snoozed, ({ status, mail }) => status === 'later' && Number.isFinite(mail?.until));
      await undo(page);
      await waitForItems(app, snoozed, ({ status }) => status === 'active');
      const archived = await selectTwo();
      await page.click(button('mail', 'archive'));
      if (await page.run(() => Boolean(document.querySelector('.pop')))) await choose(page, 'Archive');
      await app.until(async () => {
        const { items } = await app.call('mail/list?box=archive');
        return archived.every(id => items.some(item => item.id === id));
      });
      await undo(page);
      await waitForItems(app, archived, ({ status }) => status === 'active');
      const originallyUnread = all.filter(({ read }) => !read).map(({ id }) => id);
      if (originallyUnread.length) await app.call('mail/act', { ids: originallyUnread, to: 'unread' });
    } finally {
      await page.close();
    }
  }
});

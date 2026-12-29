import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createAskModule } from '../server/modules/ask/index.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { MAILS, startListWorld, STORIES } from './list-presentation-fixture.mjs';
import { sortFeed } from './page-helpers.mjs';

const article = STORIES[1].title;
const rowArticle = STORIES[5].title;
const video = STORIES[0].title;
const podcast = 'Spring on the estuary';
const newsletter = 'The Estuary newsletter';
const social = 'Tide gauge is working again';
const mail = 'Friday’s book stall';
const bar = '[data-reader-toolbar]';
const toast = '.toast';

async function openItem(page, title) {
  const id = await page.until((text) => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')]
    .find((node) => node.textContent.includes(text))?.dataset.id, title);
  await page.run((id) => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')]
    .find((node) => node.dataset.id === id && !node.hasAttribute('aria-label') && node.getClientRects().length)?.click(), id);
  return id;
}

async function menuItem(page, label, { isTouch = false } = {}) {
  // A submenu counts from nought again, so its level is named too.
  const selector = await page.until((text) => {
    const button = [...document.querySelectorAll('.pop [data-index]')].find((node) => node.querySelector('b')?.textContent === text);
    if (!button) return null;
    const level = button.closest('[data-menu-level]')?.dataset.menuLevel;
    return `.pop${level ? `[data-menu-level="${level}"]` : ''} [data-index="${button.dataset.index}"]`;
  }, label);
  if (isTouch) await tap(page, selector);
  else await page.click(selector);
}

async function tap(page, selector) {
  const point = await page.run((css) => {
    const element = document.querySelector(css);
    element.scrollIntoView({ block: 'nearest' });
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  }, selector);
  await page.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await page.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** More and Less like this are under Tune… in the menu of an item. */
async function tuneItem(page, label, how) {
  await menuItem(page, 'Tune…', how);
  await menuItem(page, label, how);
}

async function fits(page, selector) {
  // The toolbar folds what does not fit in the next animation frame, before anything is painted: measure after it.
  await page.run(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const bounds = await page.run((css) => {
    const el = document.querySelector(css);
    const box = el.getBoundingClientRect();
    return { width: box.width, overflow: document.documentElement.scrollWidth - innerWidth,
      items: [...el.children].filter((node) => node.getClientRects().length).map((node) => {
        const item = node.getBoundingClientRect();
        return { left: item.left - box.left, right: box.right - item.right, top: item.top - box.top };
      }) };
  }, selector);
  assert.ok(bounds.width > 0, JSON.stringify(bounds));
  assert.ok(bounds.overflow <= 1, JSON.stringify(bounds));
  const minTop = Math.min(...bounds.items.map(({ top }) => top));
  assert.ok(bounds.items.every(({ left, right, top }) => left >= -1 && right >= -1 && top - minTop < 8), JSON.stringify(bounds));
}

function picture(page, name) {
  const dir = process.env.COUNTERPHASE_ITEM_ACTIONS_SHOTS;
  return dir ? page.picture(path.join(dir, `${name}.png`)) : undefined;
}

test('Feed and Mail actions work with mouse, keyboard and touch, with Ask in the reader', { skip: NO_BROWSER, timeout: 235_000 }, async (t) => {
  const fixture = await startListWorld(t, {
    modules: [createAskModule()],
    mails: [...MAILS, { from: 'Harbour Journal <editions@harbour.example>', subject: 'Harbour newsletter', ago: 1, text: 'The quay opens on Friday.' }],
    stories: [
      ...STORIES.slice(0, 2).map((story) => ({ ...story, labels: { topic: 'Maritime', subjects: ['Estuary'], angle: 'announcement' } })),
      { kind: 'podcast', title: podcast, body: 'Show notes.', h: 2, score: 81 },
      { kind: 'reading', itemType: 'newsletter', title: newsletter, body: 'This week at the harbour.', h: 4, score: 78 },
      { kind: 'social', title: social, body: social, h: 3, score: 79 },
      ...STORIES.slice(2, 13),
    ],
  });
  assert.ok(new URL(fixture.origin).port > 4950);
  const browser = await openBrowser({ flags: [
    '--disable-background-networking',
    '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND',
    '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost',
  ] });
  t.after(() => browser.close());
  if (process.env.COUNTERPHASE_ITEM_ACTIONS_SHOTS) await fs.mkdir(process.env.COUNTERPHASE_ITEM_ACTIONS_SHOTS, { recursive: true });

  const withPage = async (width, route, work) => {
    const page = await browser.page(null, {
      width, height: width === 390 ? 844 : 900,
      before: `localStorage.clear(); sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(fixture.token)});`,
    });
    try {
      if (width === 390) await page.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      await page.goTo(fixture.origin + route);
      await work(page);
    } catch (error) {
      t.diagnostic(`${width} ${route}: ${error.stack}`);
      t.diagnostic(JSON.stringify(await page.run(() => ({
        toast: document.querySelector('.toast')?.innerText,
        view: document.querySelector('[data-feed-look]')?.dataset.feedLook,
        reader: document.querySelector('[data-part="reader"] h1')?.innerText,
        toolbar: [...document.querySelectorAll('[data-reader-toolbar] > *')].map((node) => [node.textContent.trim(), node.dataset.action, node.getClientRects().length]),
      }))));
      throw error;
    } finally {
      await page.close();
    }
  };
  await t.test('1440 Feed row and card controls, pressed state, Undo and shortcuts', async () => {
    await withPage(1440, '/feed', async (page) => {
      await sortFeed(page, 'list');
      const id = await openItem(page, rowArticle);
      const row = `[data-part="list"] [data-feed-type][data-id="${id}"]`;
      const geometry = () => page.run((selector) => {
        const node = document.querySelector(selector);
        return { height: node.offsetHeight, width: node.offsetWidth };
      }, row);
      const before = await geometry();
      const point = await page.run((selector) => {
        const { left, top } = document.querySelector(selector).getBoundingClientRect();
        return { x: left + 22, y: top + 12 };
      }, row);
      await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
      await page.until((selector) => getComputedStyle(document.querySelector(selector + ' .qa-row')).opacity === '1', row);
      assert.deepEqual(await geometry(), before);
      await picture(page, 'feed-row-1440');
      await page.click(`${row} .qa-wish[data-action="more"]`);
      await page.until(() => document.querySelector('.toast.is-said')?.textContent.includes('More of'));
      await page.until((selector) => document.querySelector(selector + ' [data-action="more"]')?.getAttribute('aria-pressed') === 'true', row);
      await page.click(`${toast} [data-action="undo"]`);
      await page.until((selector) => document.querySelector(selector + ' [data-action="more"]')?.getAttribute('aria-pressed') === 'false', row);
      await page.run((selector) => document.querySelector(selector + ' .open').focus(), row);
      await page.until((selector) => getComputedStyle(document.querySelector(selector + ' .qa-row')).opacity === '1', row);
      await page.press('+');
      await page.until(() => document.querySelector('.toast.is-said')?.textContent.includes('More of'));
      await page.press('-');
      await page.until(() => document.querySelector('.toast.is-said')?.textContent.includes('Less of'));
      await page.click(`${toast} [data-action="undo"]`);
      await page.until(() => document.querySelector('.toast')?.textContent.includes('Undid: Less of'));
      await page.click(`${toast} [data-action="undo"]`);
      await page.until(() => document.querySelector('.toast')?.textContent.includes('Undid: More of'));
      await page.run((selector) => document.querySelector(selector + ' .open').focus(), row);
      await page.press('e');
      await page.until(() => document.querySelector('.toast')?.textContent.includes('Marked done'));
      await page.click(`${toast} [data-action="undo"]`);
      await page.until((selector) => document.querySelector(selector), row);
      await sortFeed(page, 'priority');
      await page.until(() => document.querySelector('[data-part="list"] .pc .qa-row'));
      await page.run(() => document.querySelector('[data-part="list"] .pc .open').focus());
      await page.until(() => document.querySelectorAll('[data-part="list"] .pc:focus-within .qa-row > button').length === 3);
      await picture(page, 'feed-cards-1440');
    });
  });

  for (const width of [1440, 1024, 390]) await t.test(`${width} Feed readers fit with Ask`, async () => {
    await withPage(width, '/feed', async (page) => {
      if (width === 390) {
        await page.until(() => matchMedia('(hover: none)').matches);
        const selector = '[data-part="list"] [data-feed-type] .qa-menu';
        await page.until((selector) => document.querySelector(selector), selector);
        await tap(page, selector);
        await tuneItem(page, 'Choose what to see less of', { isTouch: true });
        await page.until(() => [...document.querySelectorAll('.pop [role="menuitem"]')].some((node) => node.textContent.includes('Less from')));
        await picture(page, 'feed-reasons-390');
        // Escape goes back one menu at a time: the reasons, Tune…, the menu.
        for (let level = 0; level < 3; level += 1) await page.press('Escape');
        assert.equal(await page.run(() => document.querySelector('.pop')), null);
        assert.equal(await page.run(() => document.activeElement?.classList.contains('qa-menu')), true);
      }
      for (const [type, title] of [['article', article], ['video', video], ['podcast', podcast], ['newsletter', newsletter], ['post', social]]) {
        const id = await openItem(page, title);
        const actions = `[data-part="reader"] [data-action="done"][data-id="${id}"]`;
        await page.until((selector) => document.querySelector(selector)?.getClientRects().length, actions);
        if (type !== 'post') {
          // The toolbar has no Ask button (design of 21 December): Ask is the bar at the foot and the panel.
          await page.until((selector) => document.querySelector(selector + ' [data-menu="item"]')?.getClientRects().length, bar);
          assert.equal(await page.run((selector) => [...document.querySelectorAll(selector + ' [data-action="open-ask"]')].some((node) => node.getClientRects().length), bar), false);
          await page.until(() => document.querySelector('.ask-pill, #reader-ask-form')?.getClientRects().length);
          await fits(page, bar);
          await picture(page, `${type}-reader-${width}`);
          if (width === 1024 && type === 'article') {
            const dots = bar + ' [data-menu="item"]';
            await page.click(dots);
            await tuneItem(page, 'Less like this');
            await page.until(() => document.querySelector('.toast.is-said')?.textContent.includes('Less of'));
            await page.until((selector) => document.querySelector(selector)?.hasAttribute('data-active-overflow'), dots);
            await page.click(dots);
            await menuItem(page, 'Tune…');
            await page.until(() => [...document.querySelectorAll('.pop [aria-checked="true"] b')]
              .some((node) => node.textContent === 'Less like this'));
            await picture(page, 'feed-overflow-1024');
            await menuItem(page, 'Less like this');
            await page.until(() => document.querySelector('.toast')?.textContent.includes('Choice removed'));
          }
        }
        if (width === 390) await page.click('[data-part="reader"] .back-pill');
      }
    });
  });

  for (const width of [1440, 1024, 390]) await t.test(`${width} Mail row and reader expose Archive and sender feedback`, async () => {
    await withPage(width, '/mail', async (page) => {
      const id = await openItem(page, mail);
      const row = `[data-part="list"] .item-card[data-id="${id}"]`;
      if (width === 390) await page.click('[data-part="reader"] .back-pill');
      if (width === 390) await page.click(`${row} > .dots`);
      else await page.run((selector) => document.querySelector(selector + ' .open').focus(), row);
      const rowArchive = `${row} .tray [data-action="done"]`;
      await page.until((selector) => {
        const button = document.querySelector(selector);
        return button?.textContent.trim() === 'Archive' && getComputedStyle(button).visibility === 'visible'
          && getComputedStyle(button.parentElement).opacity === '1';
      }, rowArchive);
      await page.click(`${row} .tray [data-action="more"]`);
      await page.until(() => document.querySelector('.toast.is-said')?.textContent.includes('Odile Farrow'));
      const learning = async () => JSON.parse(await fs.readFile(path.join(fixture.dataDir, 'modules', 'mail-learning.json'), 'utf8').catch(() => '{}')).senderFeedback?.[id];
      await fixture.until(async () => (await learning())?.wish === 'more');
      await page.click(`${toast} [data-action="undo"]`);
      await fixture.until(async () => !(await learning()));
      await openItem(page, mail);
      await page.until((selector) => document.querySelector(selector + ' [data-action="done"]')?.textContent.includes('Archive'), bar);
      await fits(page, bar);
      await picture(page, `mail-reader-${width}`);
      if (width === 1440) {
        await page.click(bar + ' [data-action="done"]');
        await page.until(() => document.querySelector('.toast')?.textContent.includes('Archived'));
        await page.click(`${toast} [data-action="undo"]`);
        // Before the archive has reached the server the mail is still in the Inbox there: wait for the Undo to be confirmed.
        await page.until(() => document.querySelector('.toast')?.textContent.includes('Back in Inbox'));
        await fixture.until(async () => (await fixture.call('items')).items.some((item) => item.id === id && item.mail?.box === 'inbox'));
      }
    });
  });

  await t.test('A newsletter in Mail can receive sender feedback from its reader', async () => {
    await withPage(390, '/mail', async (page) => {
      const id = await openItem(page, 'Harbour newsletter');
      await page.until((selector) => document.querySelector(selector)?.getClientRects().length, bar + ' [data-action="done"]');
      await page.click(bar + ' [data-menu="item"]');
      await tuneItem(page, 'More like this');
      await page.until(() => document.querySelector('.toast.is-said')?.textContent.includes('Harbour Journal'));
      await fixture.until(async () => {
        const json = await fs.readFile(path.join(fixture.dataDir, 'modules', 'mail-learning.json'), 'utf8').catch(() => '{}');
        return JSON.parse(json).senderFeedback?.[id]?.wish === 'more';
      });
      await page.click(`${toast} [data-action="undo"]`);
    });
  });
});

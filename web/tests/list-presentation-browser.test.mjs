// Feed and Mail lists in Priority with no stated interests, many items and some not sorted yet. Synthetic data only.
// Set COUNTERPHASE_LIST_SHOTS to a folder outside the repository to keep screenshots.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startListWorld, STORIES } from './list-presentation-fixture.mjs';

const sizes = [[1440, 900], [390, 844]];
const palettes = [['mist', 'paper', 'Mist'], ['ink', 'black', 'Ink']];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(page, check, ...args) {
  const end = Date.now() + 8000;
  for (;;) {
    const value = await page.run(check, ...args);
    if (value) return value;
    if (Date.now() > end) assert.fail(`Waited too long for ${check.toString().slice(0, 120)}`);
    await pause(80);
  }
}

async function choosePalette(page, theme, label) {
  if (await page.run(() => document.documentElement.dataset.theme) === theme) return;
  await until(page, () => { const menu = document.querySelector('.hd [data-menu="phone-places"]'); menu?.click(); return Boolean(menu); });
  await until(page, (name) => {
    const item = [...document.querySelectorAll('.route-design-profile [role="menuitemradio"]')].find((node) => node.textContent.includes(name));
    item?.click();
    return Boolean(item);
  }, label);
  await until(page, (expected) => document.documentElement.dataset.theme === expected, theme);
  await page.press('Escape');
}

/** What the list shows, read from the page. */
function readList() {
  const list = document.querySelector('[data-part="list"]');
  const headings = [...list.querySelectorAll('h2')].map((node) => node.textContent.replace(/\s+/g, ' ').trim());
  const feedRows = [...list.querySelectorAll('.priority-list > .it')];
  const mailRows = [...list.querySelectorAll('.mail-knowing > .item-list > .it')];
  const rows = feedRows.length ? feedRows : mailRows;
  const second = rows[1];
  const rule = second ? getComputedStyle(second, '::before') : null;
  const unsorted = list.querySelector('.priority-unsorted, .item-group[data-group="new"]');
  return {
    headings,
    knowing: rows.length,
    rule: rule ? { content: rule.content, height: rule.height, background: rule.backgroundColor, opacity: rule.opacity } : null,
    line: getComputedStyle(list.querySelector('.route-design')).getPropertyValue('--line').trim(),
    lower: list.querySelector('details[data-key$="lower-priority"] > summary')?.innerText.replace(/\s+/g, ' ').trim(),
    unsortedRows: unsorted ? [...unsorted.querySelectorAll('.it')].filter((row) => row.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })).length : 0,
    showAll: unsorted?.querySelector('.priority-unsorted-more > summary, button.more')?.textContent.trim(),
  };
}

const hex = (value) => {
  const [r, g, b] = value.match(/\d+/g).map(Number);
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
};

test('Priority lists end, keep unsorted items apart, and the reader pane is always drawn', { skip: NO_BROWSER, timeout: 300_000 }, async (t) => {
  const server = await startListWorld(t);
  const browser = await openBrowser();
  t.after(() => browser.close());
  const video = STORIES[0].title;
  const shots = process.env.COUNTERPHASE_LIST_SHOTS;

  for (const [width, height] of sizes) for (const [palette, theme, label] of palettes) {
    await t.test(`${width}x${height} ${palette}`, async () => {
      for (const route of ['feed', 'mail']) {
        const page = await browser.page(null, { width, height, isDark: theme === 'black', before: `
          localStorage.clear();
          sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});` });
        try {
          await page.goTo(`${server.origin}/${route}`);
          await until(page, () => document.querySelector('[data-part="list"] h2'));
          await choosePalette(page, theme, label);
          // All opens in Cards (design of 21 December); these are the row measures, so Feed shows List.
          if (route === 'feed') {
            await until(page, () => { const button = document.querySelector('[data-action="feed-presentation"][data-view="list"]'); if (button?.getAttribute('aria-pressed') !== 'true') button?.click(); return button?.getAttribute('aria-pressed') === 'true'; });
          }
          await until(page, () => [...document.querySelectorAll('[data-part="list"] h2')].some((node) => node.querySelector('.sort-now')));
          const list = await page.run(readList);
          const where = `${route} ${width} ${palette}`;
          if (route === 'feed') assert.ok(list.headings.includes('Don’t miss'), `${where}: Don’t miss without stated interests`);
          assert.ok(list.headings.includes('Worth knowing'), where);
          assert.ok(list.knowing > 1 && list.knowing <= 12, `${where}: Worth knowing has ${list.knowing} rows`);
          assert.match(list.lower, /Lower priority\s*\d+\s*Show$/, `${where}: Lower priority bar`);
          assert.ok(list.headings.some((heading) => /^(Sorting \d+ now|\d+ waiting to be sorted) · /.test(heading)), `${where}: the unsorted heading says what happens, with a count`);
          assert.equal(list.unsortedRows, 5, `${where}: five unsorted rows before Show all`);
          assert.match(list.showAll, /^Show all \d+$/, where);
          assert.equal(list.rule.height, '1px', `${where}: hairline between rows`);
          assert.equal(hex(list.rule.background), list.line.toUpperCase(), `${where}: hairline uses the border token`);
          if (shots) await page.picture(path.join(shots, `${route}-${width}-${palette}.png`));

          if (route === 'feed') {
            const pane = () => {
              const reader = document.querySelector('[data-part="reader"] .detail-col');
              const box = reader?.getBoundingClientRect();
              return reader && getComputedStyle(reader).display !== 'none' && getComputedStyle(reader).visibility === 'visible' && box.width > 200
                ? { title: reader.querySelector('.detail-title')?.textContent.trim(), video: reader.classList.contains('kind-video') } : null;
            };
            if (width > 760) {
              // The first row is selected on arrival, before anything is opened: the pane shows it at once.
              const shown = await until(page, pane);
              assert.deepEqual(shown, { title: video, video: true }, `${where}: reader pane with the selected video`);
            } else {
              await until(page, (title) => {
                const open = [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].find((node) => node.textContent.includes(title));
                open?.click();
                return Boolean(open);
              }, video);
              const shown = await until(page, pane);
              assert.deepEqual(shown, { title: video, video: true }, `${where}: reader with the selected video`);
            }
            if (shots) await page.picture(path.join(shots, `feed-reader-${width}-${palette}.png`));
          }
        } finally {
          await page.close();
        }
      }
    });
  }
});

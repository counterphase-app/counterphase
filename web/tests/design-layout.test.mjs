import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { chooseCalendarView, openCalendarPage, openCalendarServer } from './calendar-page-helpers.mjs';
import { startMailPage } from './mail-page-helpers.mjs';
import { openPaper } from './server-reading-helpers.mjs';

const proof = process.env.COUNTERPHASE_LAYOUT_PROOF;
const capture = (page, name) => proof && page.picture(path.join(proof, name + '.png'));

async function selectTheme(page, isDark) {
  await page.click('.hd [data-menu="phone-places"]');
  await page.click(`.route-design-profile [data-index="${isDark ? 5 : 3}"]`);
  await page.until(dark => document.querySelector('.route-design-header')?.classList.contains('dark') === dark, isDark);
}

test('Agenda keeps the calendar styles in Paper and Ink', { skip: NO_BROWSER }, async t => {
  const server = await openCalendarServer(t);
  for (const isDark of [false, true]) {
    const theme = isDark ? 'ink' : 'paper';
    const page = await openCalendarPage(t, server, { isDark, width: 1440, height: 900 });
    await selectTheme(page, isDark);
    for (const view of ['upcoming', 'day', 'week', 'month', 'year', 'agenda']) {
      await chooseCalendarView(page, view);
      await capture(page, theme + '-' + view);
      assert.deepEqual(await page.run(view => {
        const issues = [];
        const add = getComputedStyle(document.querySelector('.cal-add'));
        if (add.color === add.backgroundColor || parseFloat(add.paddingInlineStart) === 0) issues.push('Add');
        if (view === 'week' || view === 'month') {
          const today = document.querySelector('.is-today .cal-month-number, .cal-grid-head .is-today b');
          const style = today && getComputedStyle(today);
          if (!style || style.color === style.backgroundColor) issues.push('today');
        }
        if (view === 'month' && ![...document.querySelectorAll('.cal-chip:not(.is-reminder)')]
          .some(chip => getComputedStyle(chip).backgroundColor !== 'rgba(0, 0, 0, 0)')) issues.push('event colours');
        if (view === 'upcoming') {
          const tick = document.querySelector('.cal-tick');
          if (!tick || parseFloat(getComputedStyle(tick).borderTopWidth) + parseFloat(getComputedStyle(tick, '::after').borderTopWidth) === 0) issues.push('reminder ring');
          const headings = [...document.querySelectorAll('.cal-next-head b, .cal-sliver b')];
          if (!headings.length) issues.push('missing upcoming days');
          for (const heading of headings) {
            const text = document.createRange();
            text.selectNode(heading.firstChild);
            const box = text.getBoundingClientRect();
            const column = heading.closest('button').getBoundingClientRect();
            if (box.left < column.left || box.right > column.right) issues.push(heading.textContent.trim());
          }
        }
        return issues;
      }, view), [], theme + ' ' + view);
    }
    await page.click('.cal-pick');
    await capture(page, theme + '-view-menu');
    await page.press('Escape');
    await page.click('.cal-add');
    await page.until(() => document.querySelector('.cal-card'));
    await capture(page, theme + '-add-dialog');
  }
});

for (const route of ['feed', 'mail']) {
  test(route + ' list and reader stay inside their columns', { skip: NO_BROWSER, timeout: 120_000 }, async t => {
    const app = route === 'feed' ? await openPaper(t, {}) : await startMailPage();
    if (route === 'mail') t.after(app.close);
    const browser = await openBrowser();
    t.after(() => browser.close());
    for (const isDark of [false, true]) {
      for (const [width, height] of [[1100, 800], [1280, 800], [1440, 900], [2508, 1300], [390, 844]]) {
        const page = await browser.page(app.origin + '/' + route, {
          width, height, isDark,
          before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
        });
        const row = route === 'feed' ? '.lp [data-feed-type] .open' : '.lp .open[data-id]';
        await page.until(selector => document.querySelector(selector), row);
        await page.run(selector => document.querySelector(selector).click(), row);
        if (route === 'feed') {
          await page.until(() => document.querySelector('.route-feed-reader, .publisher-reader'));
          if (await page.run(() => Boolean(document.querySelector('.publisher-reader')))) {
            await page.click('.publisher-reader [data-action="toggle-publisher"]');
          }
        }
        await page.until(route => document.querySelector('.route-' + route + '-reader'), route);
        const label = [route, isDark ? 'ink' : 'paper', width].join('-');
        await capture(page, label);
        assert.deepEqual(await page.run(() => {
          const detail = document.querySelector('.detail-col');
          const reader = detail.getBoundingClientRect();
          const issues = [];
          if (document.documentElement.scrollWidth > innerWidth || reader.left < -1 || reader.right > innerWidth + 1) issues.push('viewport overflow');
          if (innerWidth > 760) {
            const list = document.querySelector('.feed-col .lp');
            for (const element of [list, ...list.querySelectorAll('.list-head, .it, .pc')]) {
              if (element.getBoundingClientRect().right > reader.left + 1) issues.push(element.className);
            }
            const hit = document.elementFromPoint(reader.left + 12, reader.top + 20);
            if (hit?.closest('.feed-col')) issues.push('list paints over reader');
          }
          return issues;
        }), [], label);
        await page.close();
      }
    }
  });
}

test('Brief reminder controls stay readable in Paper and Ink', { skip: NO_BROWSER }, async t => {
  const server = await openCalendarServer(t);
  const browser = await openBrowser();
  t.after(() => browser.close());
  for (const isDark of [false, true]) {
    const page = await browser.page(server.origin + '/brief', {
      isDark, width: 1440, height: 900,
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)})`,
    });
    await selectTheme(page, isDark);
    await page.until(() => document.querySelector('.memo [data-action="brief-done-reminder"]'));
    const ratio = await page.run(() => {
      const button = document.querySelector('.memo [data-action="brief-done-reminder"]');
      const { color } = getComputedStyle(button);
      let surface = button;
      while (surface.parentElement && getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') surface = surface.parentElement;
      const { backgroundColor } = getComputedStyle(surface);
      const luminosity = value => {
        const context = new OffscreenCanvas(1, 1).getContext('2d');
        context.fillStyle = value;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)
          .map(channel => channel / 255)
          .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
          .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
      };
      const values = [luminosity(color), luminosity(backgroundColor)];
      return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
    });
    await capture(page, isDark ? 'ink-brief' : 'paper-brief');
    assert.ok(ratio >= 4.5, `Mark done contrast: ${ratio}`);
    await page.close();
  }
});

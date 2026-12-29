import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { localLaterTime, parseLaterTime } from '../src/places/mail/laterDate.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';

test('a custom snooze is a future local time within the server range', () => {
  const now = new Date(2026, 11, 20, 10).getTime();
  const chosen = new Date(2027, 0, 6, 16, 35).getTime();
  assert.equal(localLaterTime(chosen), '2027-01-06T16:35');
  assert.equal(parseLaterTime('2027-01-06T16:35', now), chosen);
  assert.equal(parseLaterTime('2026-12-20T10:00', now), null);
  assert.equal(parseLaterTime('2028-01-06T16:35', now), null);
  assert.equal(parseLaterTime('2027-02-30T18:00', now), null);
  assert.equal(parseLaterTime('', now), null);
});

test('Mail postpones to a chosen date and time on desktop and phone, with Escape, persistence and Undo', { skip: NO_BROWSER, timeout: 95_000 }, async (t) => {
  const app = await startMailPage({ withOffice: false, draftsOnly: true });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const title = 'Friday’s book stall: can you take the afternoon?';
  const item = await app.until(async () => (await app.call('items')).items.find((item) => item.title === title));
  const current = async () => (await app.call('items')).items.find(({ id }) => id === item.id);
  const at = new Date();
  at.setDate(at.getDate() + 9);
  at.setHours(16, 35, 0, 0);
  const shots = process.env.COUNTERPHASE_MAC_PARITY_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });

  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.page(`${app.origin}/mail`, {
      width, height, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});`,
    });
    try {
      await page.until((id) => {
        const row = [...document.querySelectorAll('[data-action="select-item"]')].find((el) => el.dataset.id === id && el.checkVisibility());
        row?.click();
        return Boolean(row);
      }, item.id);
      const later = '[data-mail-toolbar] [data-menu="mailLater"]';
      await page.until(selector => document.querySelector(selector), later);
      const folded = await page.run(selector => document.querySelector(selector).hasAttribute('data-overflowed'), later);
      const anchor = folded ? '[data-mail-toolbar] [data-menu="item"]' : later;
      const menu = async (label) => {
        await page.until((text) => [...document.querySelectorAll('.pop button b')].some((el) => el.textContent === text), label);
        await page.run((text) => [...document.querySelectorAll('.pop button b')].find((el) => el.textContent === text).closest('button').click(), label);
      };
      const show = async () => {
        await page.click(anchor);
        if (folded) await menu('Later');
        await menu('Choose date and time…');
        await page.until(() => document.activeElement?.id === 'mail-later-time');
      };
      await page.until((selector) => document.querySelector(selector)?.checkVisibility(), anchor);
      await show();
      await page.press('Escape');
      await page.until((selector) => !document.querySelector('.mail-later-date') && document.activeElement?.matches(selector), anchor);
      assert.notEqual((await current()).status, 'later');
      await show();
      const fill = (value) => page.run((text) => {
        const input = document.querySelector('#mail-later-time');
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, value);
      await fill('2020-01-01T16:35');
      await page.click('.mail-later-date [type=submit]');
      await page.until(() => document.querySelector('#mail-later-time[aria-invalid=true]'));
      await fill(localLaterTime(at.getTime()));
      if (shots) await page.picture(path.join(shots, `mail-custom-later-${width}.png`));
      await page.click('.mail-later-date [type=submit]');
      await app.until(async () => (await current()).mail?.until === at.getTime());
      await page.until(() => document.querySelector('.toast')?.textContent.includes('16:35'));
      await page.click('.toast [data-action="undo"]');
      await app.until(async () => (await current()).status !== 'later');
    } finally {
      await page.close();
    }
  }
});

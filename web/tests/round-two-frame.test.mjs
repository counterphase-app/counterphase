import assert from 'node:assert/strict';
import test from 'node:test';
import { openBrowser, NO_BROWSER } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';
import { moreMenu } from '../src/frame/menus.js';

test('mail retry and first preparation appear in the profile menu', () => {
  let refreshed;
  const state = { isServerMode: true, sectionRefresh: { mail: { failed: true } },
    server: { checks: [{ state: 'checking' }] }, firstBriefPreparation: Date.now(), shortcuts: {}, looks: { light: 'light' } };
  const menu = moreMenu({ state, store: { refreshSection: section => { refreshed = section; } } });
  assert.ok(menu.text.includes('Connecting sources'));
  assert.ok(menu.text.includes('Mail refresh failed'));
  menu.entries.find(one => one?.label === 'Retry mail refresh').act();
  assert.equal(refreshed, 'mail');
});

test('header, panel rail and profile fit desktop and phone', { skip: NO_BROWSER }, async t => {
  const app = await startMailPage();
  t.after(() => app.close());
  await app.call('brief/choices', { name: 'Robin Arden' });
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(() => browser.close());
  const page = await browser.page(app.origin + '/mail', {
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`
  });
  // The top-right menu is a settings gear now: no initials, no filled circle (Marc, 21 December).
  await page.until(() => document.querySelector('.hd .hd-settings[aria-label="Settings and more"] svg') && !document.querySelector('.hd .hd-settings').textContent.trim());
  const captures = process.env.CP_FRAME_CAPTURE;
  for (const width of [1440, 1280, 1024, 900, 768, 390]) {
    await page.resize(width, width === 390 ? 844 : 900);
    const metrics = await page.run(async () => {
      await document.fonts.ready;
      const rect = s => document.querySelector(s).getBoundingClientRect();
      const nav = rect('.hd .nav'), tools = rect('.hd > .row'), brand = rect('.hd .brand');
      return { fits: tools.right <= innerWidth && (nav.width ? nav.right <= tools.left && nav.left >= brand.right : brand.right <= tools.left),
        duplicate: Boolean(document.querySelector('.agent-talk, .setup-menu-status')),
        avatar: rect('.hd .hd-settings').width };
    });
    assert.equal(metrics.duplicate, false);
    assert.equal(metrics.fits, true, String(width));
    assert.equal(metrics.avatar, 38);
    if (width === 390) {
      // Mail opens in List now (design of 21 December): the reply cards are in Cards.
      await page.run(() => document.querySelector('.list-view [data-view="cards"]')?.click());
      await page.until(() => document.querySelector('.mail-card-replies .mic'));
      assert.equal(await page.run(() => {
        const mic = document.querySelector('.mail-card-replies .mic');
        const { x, y, width, height } = mic.getBoundingClientRect();
        return mic.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }), true, 'The swipe menu must not intercept the reply microphone');
    }
    if (captures && (width === 1440 || width === 390)) await page.picture(`${captures}/${width}-mail.png`);
  }
  await page.resize(1440, 900);
  await page.click('.hd .hd-settings');
  await page.until(() => document.querySelector('[role=menu]'));
  if (captures) await page.picture(`${captures}/1440-profile.png`);
  assert.equal(await page.run(() => document.querySelectorAll('.route-design-profile .sw').length), 4);
  await page.run(() => document.querySelector('.route-design-profile .pals button').focus());
  await page.press('ArrowRight');
  await page.press('Enter');
  await page.until(() => document.documentElement.dataset.theme === 'paper');
  await page.press('a', { alt: true });
  await page.until(() => document.querySelector('#agent-input'));
});

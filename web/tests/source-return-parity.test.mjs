import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { sourceReturn } from '../src/frame/sourceReturn.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { HOME } from './mail-page-helpers.mjs';
import { startListWorld } from './list-presentation-fixture.mjs';

test('source recovery detects a missed heartbeat and reconnects once when back online', async () => {
  let now = 0;
  let online = true;
  let calls = 0;
  let hold = Promise.withResolvers();
  const check = sourceReturn({ now: () => now, online: () => online, check: () => { calls += 1; return hold.promise; } });
  now = 60_000;
  assert.equal(check(), null);
  now = 240_000;
  check({ visible: false });
  const wake = check();
  assert.ok(wake);
  assert.equal(check({ restored: true }), wake);
  hold.resolve();
  await wake;
  assert.equal(calls, 1);
  online = false;
  now += 180_000;
  assert.equal(check(), null);
  online = true;
  hold = Promise.withResolvers();
  const restored = check({ restored: true });
  hold.resolve();
  await restored;
  assert.equal(calls, 2);
});

test('Mail and Feed show check progress and network recovery on desktop and phone', { skip: NO_BROWSER, timeout: 210_000 }, async (t) => {
  const app = await startListWorld(t, {
    mails: HOME.slice(0, 5),
    stories: [{
      kind: 'reading', title: 'Harbour ferry timetable', h: 1, score: 90,
      url: 'https://journal.example/timetable', body: 'The harbour ferry runs every half hour after nine.',
    }],
  });
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const shots = process.env.COUNTERPHASE_MAC_PARITY_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  const before = `
    sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});
    window.requests = [];
    const originalFetch = window.fetch;
    window.fetch = async (input, ...rest) => {
      const name = new URL(input.url || input, location.href).pathname;
      window.requests.push(name);
      if (name === window.delayCheck) await new Promise(resolve => { window.finishCheck = resolve; });
      return originalFetch(input, ...rest);
    };
  `;
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.page(`${app.origin}/mail`, { width, height, before });
    try {
      // Checking lives in menus now (design of 21 December): Check mail now in the Inbox menu, Refresh Feed in Feed's ···.
      const choose = async (menu, label) => {
        await page.click(menu);
        const index = await page.until((text) => [...document.querySelectorAll('[role^="menuitem"]')].find((one) => one.textContent.trim() === text)?.dataset.index, label);
        await page.click(`[role^="menuitem"][data-index="${index}"]`);
      };
      for (const [area, menu, label, checking, checked] of [
        ['mail', '[data-menu="mailAccounts"]', 'Check mail now', 'Checking mail…', 'Mail checked'],
        ['feed', '[data-part="list"] [data-menu="feedOptions"]', 'Refresh Feed', 'Checking Feed sources…', 'Feed checked'],
      ]) {
        if (area === 'feed') await page.goTo(`${app.origin}/feed`);
        await page.run((name) => window.delayCheck = `/api/${name}/refresh`, area);
        await choose(menu, label);
        await page.until((text) => document.querySelector('.section-refresh-status')?.textContent === text, checking);
        if (area === 'mail') {
          // While it runs, the menu says so and the entry is dimmed.
          await page.click(menu);
          await page.until(() => [...document.querySelectorAll('[role^="menuitem"]')].some((one) => one.textContent.trim() === 'Checking mail…' && one.classList.contains('is-dim')));
          await page.press('Escape');
        }
        if (shots) await page.picture(path.join(shots, `${area}-check-now-${width}.png`));
        await page.run(() => { window.delayCheck = ''; window.finishCheck(); });
        await page.until((text) => document.querySelector('.section-refresh-status')?.textContent === text, checked);
      }
      await page.run(() => {
        window.requests = [];
        window.dispatchEvent(new Event('offline'));
        window.dispatchEvent(new Event('online'));
      });
      await page.until(() => window.requests.includes('/api/mail/recover') && window.requests.includes('/api/feed/refresh'));
      await page.until(() => document.querySelector('.section-refresh-status')?.textContent === 'Feed checked');
    } finally {
      await page.close();
    }
  }
});

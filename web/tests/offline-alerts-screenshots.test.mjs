/**
 * Opt-in browser screenshot script for feature/offline-alerts at 1280 and 390 (CDP 390x844, mobile: true, dpr: 2).
 * Enable with CP_OFFLINE_SHOTS=1 or CP_OFFLINE_SHOTS_DIR=/abs/path/to/out.
 * Synthetic data only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test, { after, before } from 'node:test';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { letter, startMailPage } from './mail-page-helpers.mjs';

const ENABLED = process.env.CP_OFFLINE_SHOTS === '1' || Boolean(process.env.CP_OFFLINE_SHOTS_DIR);
const OUT_DIR = process.env.CP_OFFLINE_SHOTS_DIR || '/tmp/counterphase-offline-shots';
const RUN_OPT = {
  skip: !ENABLED ? 'Opt-in screenshot script (set CP_OFFLINE_SHOTS=1 or CP_OFFLINE_SHOTS_DIR)' : NO_BROWSER,
  timeout: 180_000,
};

/** @type {Awaited<ReturnType<typeof openBrowser>>} */
let chrome;
before(async () => {
  if (ENABLED && !NO_BROWSER) chrome = await openBrowser();
});
after(() => chrome?.close());

async function openAt(origin, token, mode) {
  const opts = mode === '390'
    ? { width: 390, height: 844, isPhone: true, scale: 2 }
    : { width: 1280, height: 860, isPhone: false, scale: 1 };
  const page = await chrome.page(`${origin}/mail`, {
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${token}')`,
    ...opts,
  });
  await page.until(() => location.pathname === '/mail' && document.querySelectorAll('.item-card').length > 2);
  const metrics = await page.run(() => ({
    innerWidth: window.innerWidth,
    dpr: window.devicePixelRatio,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  assert.equal(metrics.innerWidth, mode === '390' ? 390 : 1280, `expected innerWidth for ${mode}`);
  if (mode === '390') assert.equal(metrics.dpr, 2, 'expected dpr 2 on 390');
  return page;
}

test('capture offline-alerts matrix screenshots at 1280 and 390', RUN_OPT, async (t) => {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const mail = await startMailPage({
    folders: {
      'Empty Box': { messages: [] },
      'Harbour Notes': {
        messages: [letter({ from: 'Bram <bram@harbour.example>', subject: 'Mooring list', ago: 12, text: 'Berths 4 and 5 are open.' }, 0)],
      },
    },
    writing: { undoMs: 500, queueRetryMs: [60_000, 120_000] },
  });
  t.after(() => mail.close());

  const { accounts } = await mail.call('mail/accounts');
  const home = accounts.find((a) => a.label === 'Home');
  const office = accounts.find((a) => a.label === 'Office');
  const homeSource = `mail:${home.id}`;

  // Pre-download Choir (cached folder with messages) and Empty Box (downloaded empty folder); keep Harbour Notes never downloaded.
  await mail.call(`mail/list?box=folder&account=${encodeURIComponent(homeSource)}&folder=Choir`);
  await mail.call(`mail/list?box=folder&account=${encodeURIComponent(homeSource)}&folder=${encodeURIComponent('Empty Box')}`);
  await mail.until(async () => {
    const c = await mail.call(`mail/list?box=folder&account=${encodeURIComponent(homeSource)}&folder=Choir&refresh=0`);
    const e = await mail.call(`mail/list?box=folder&account=${encodeURIComponent(homeSource)}&folder=${encodeURIComponent('Empty Box')}&refresh=0`);
    return c.downloaded && e.downloaded;
  }, 'cached folders synced');

  // Queue two synthetic messages in the outbox while SMTP is offline.
  mail.smtp.offline = true;
  const d1 = (await mail.call('mail/draft', { account: homeSource })).draft;
  const s1 = (await mail.call('mail/draft/save', { id: d1.id, version: d1.version, to: 'odile@farrow.example', subject: 'Book stall rota for Friday', text: 'I can take 13:00 to 16:00.' })).draft;
  await mail.call('mail/send', { id: s1.id, version: s1.version, whenOnline: true });
  const d2 = (await mail.call('mail/draft', { account: homeSource })).draft;
  const s2 = (await mail.call('mail/draft/save', { id: d2.id, version: d2.version, to: 'tomas@wrenfield.example', subject: 'Re: Kitchen plans, version 3', text: 'Oak on both sides looks great.' })).draft;
  await mail.call('mail/send', { id: s2.id, version: s2.version, whenOnline: true });

  const shot = async (page, name) => {
    const file = path.join(OUT_DIR, name);
    await page.picture(file);
    return file;
  };

  for (const mode of ['1280', '390']) {
    const page = await openAt(mail.origin, mail.token, mode);
    try {
      // 1. Outbox queue with Cancel.
      await page.until(() => document.querySelectorAll('.outbox-queue-row').length === 2);
      if (mode === '1280') {
        await page.click('.outbox-queue-open');
        await page.until(() => document.querySelector('.compose-state')?.innerText.includes('Will send when you’re back online'));
      }
      assert.ok(await page.run(() => document.documentElement.scrollWidth <= window.innerWidth), `overflow in 01 (${mode})`);
      await shot(page, `01-outbox-queue-${mode}.png`);

      // 2. Cached folder showing "Last checked".
      await page.click('[data-menu="mailAccounts"]');
      await page.until(() => [...document.querySelectorAll('.pop[role="menu"] button')].some((b) => b.textContent.includes('Choir')));
      await page.run(() => {
        const btn = [...document.querySelectorAll('.pop[role="menu"] button')].find((b) => b.textContent.includes('Choir'));
        btn.setAttribute('data-shot-choir', '1');
      });
      await page.click('[data-shot-choir="1"]');
      await page.until(() => document.querySelector('.folder-status')?.textContent.includes('Last checked'));
      await page.until(() => document.querySelector('.item-card')?.textContent.includes('Winter programme'));
      assert.ok(await page.run(() => document.documentElement.scrollWidth <= window.innerWidth), `overflow in 02 (${mode})`);
      await shot(page, `02-cached-folder-last-checked-${mode}.png`);

      // 3. "Not downloaded yet" next to "Empty" in the folder menu.
      await page.click('[data-menu="mailAccounts"]');
      await page.until(() => {
        const menuText = document.querySelector('.pop[role="menu"]')?.innerText || '';
        return menuText.includes('Not downloaded yet') && menuText.includes('Empty · Last checked');
      });
      await shot(page, `03-never-downloaded-vs-empty-${mode}.png`);
      await page.press('Escape');
      await page.until(() => !document.querySelector('.pop[role="menu"]'));

      // 4. Grouped offline line (simulated via browser offline event + queued outbox count).
      await page.run(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
        window.dispatchEvent(new Event('offline'));
      });
      await page.until(() => document.querySelector('[data-health="offline"]')?.innerText.includes('Offline. Showing what was saved.'));
      assert.ok(await page.run(() => document.documentElement.scrollWidth <= window.innerWidth), `overflow in 04 (${mode})`);
      await shot(page, `04-grouped-offline-line-${mode}.png`);

      // Restore online before next mode check.
      await page.run(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
        window.dispatchEvent(new Event('online'));
      });
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close().catch(() => {});
    }
  }

  // 5. Account reconnect action (confirmed sign-in failure on Office account, shown outside Brief in Mail).
  mail.office.password = 'wrong-secret';
  await mail.call('mail/check', { id: office.id });
  await mail.until(async () => {
    const list = (await mail.call('mail/accounts')).accounts;
    return list.find((a) => a.id === office.id)?.state === 'attention';
  }, 'Office enters attention state');

  for (const mode of ['1280', '390']) {
    const page = await openAt(mail.origin, mail.token, mode);
    try {
      await page.until(() => document.querySelector('[data-action="account-reconnect"]')?.textContent.includes('Reconnect'));
      const authBanner = await page.run(() => {
        const strip = document.querySelector('[data-health="account"]');
        const text = strip?.querySelector('.health-banner-text');
        const btn = strip?.querySelector('[data-action="account-reconnect"]');
        const s = strip?.getBoundingClientRect();
        const t = text?.getBoundingClientRect();
        const b = btn?.getBoundingClientRect();
        return {
          text: strip?.innerText || '',
          stripCount: document.querySelectorAll('.page-banner > section').length,
          stripHeight: s?.height || 0,
          textHeight: t?.height || 0,
          sameLine: Boolean(t && b && Math.abs((t.top + t.height / 2) - (b.top + b.height / 2)) <= 6),
        };
      });
      assert.equal(authBanner.stripCount, 1, `at most one top strip (${mode})`);
      assert.ok(authBanner.text.includes('Office: sign in again'), `sign-in strip text (${mode})`);
      assert.ok(!/app password/i.test(authBanner.text), `no app-password advice in strip (${mode})`);
      assert.ok(authBanner.sameLine && authBanner.textHeight <= 26, `sign-in strip must fit on one line (${mode}): ${JSON.stringify(authBanner)}`);
      assert.ok(await page.run(() => document.documentElement.scrollWidth <= window.innerWidth), `overflow in 05 (${mode})`);
      await shot(page, `05-account-reconnect-${mode}.png`);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close().catch(() => {});
    }
  }
});

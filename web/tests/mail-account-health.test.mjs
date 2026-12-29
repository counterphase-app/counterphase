import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { renderAccounts } from '../src/places/settings/mailSettings.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { PASSWORD, USER } from './mail-server.mjs';
import { startMailPage } from './mail-page-helpers.mjs';

test('Mail account health keeps its last successful date visible while checking or waiting', () => {
  const fixture = { id: 'home', type: 'mail', label: 'Home', ai: 'none', aiAnswered: true, items: 1, checkedAt: Date.UTC(2026, 10, 3, 21), choosesParts: true };
  for (const state of ['checking', 'waiting', 'ok']) {
    const html = renderAccounts({ canAdd: true, accounts: [{ ...fixture, state, message: 'The server took too long.' }] });
    assert.match(html, /Last checked successfully <time datetime="2026-11-03T21:00:00.000Z">/);
    assert.match(html, />Reconnect<\/button>/);
    assert.match(html, />Choose folders<\/button>/);
  }
  const untested = renderAccounts({ canAdd: true, accounts: [{ ...fixture, state: 'new', checkedAt: null }] });
  assert.match(untested, /Not checked yet/);
  assert.doesNotMatch(untested, /Last checked successfully/);
});

test('Mail accounts can check, reconnect and choose folders from Settings on desktop and phone', { skip: NO_BROWSER, timeout: 160_000 }, async (t) => {
  const app = await startMailPage({ withOffice: false, hasAgent: false });
  t.after(() => app.close());
  const { id } = (await app.call('mail/accounts')).accounts[0];
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const shots = process.env.COUNTERPHASE_MAC_PARITY_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  const before = `
    sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});
    const originalFetch = window.fetch;
    window.fetch = async (input, ...rest) => {
      if (new URL(input.url || input, location.href).pathname === '/api/mail/check') {
        await new Promise(resolve => { window.finishCheck = resolve; });
      }
      return originalFetch(input, ...rest);
    };
  `;
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.page(`${app.origin}/settings#mail.accounts`, { width, height, before });
    try {
      await page.click('[id="control-mail.accounts"]');
      await page.until(() => document.querySelector('.mail-account time[datetime]'));
      await page.click('.mail-account [data-mail="check"]');
      await page.until(() => document.querySelector('#mail-said').textContent === 'Checking…' && window.finishCheck);
      assert.equal(await page.run(() => document.querySelector('.mail-account [data-mail="check"]').disabled), true);
      await page.run(() => window.finishCheck());
      await page.until(() => document.querySelector('#mail-said').textContent === 'Connected');
      if (shots) await page.picture(path.join(shots, `mail-account-health-${width}.png`));
      await page.click('.mail-account [data-mail="again"]');
      await page.until(() => document.querySelector('#mail-form h3')?.textContent === 'Connect Home again');
      assert.equal(await page.run(() => document.activeElement.name), 'address');
      await page.click('#mail-form [data-mail="cancel"]');
      assert.equal(await page.run(() => document.activeElement.dataset.mail), 'again');
      await page.click('.mail-account [data-mail="choose"]');
      await page.until(() => document.querySelector('#mail-add form')?.textContent.includes('Choir'));
      await page.run(() => {
        const form = document.querySelector('#mail-form');
        form.querySelector('input[name="folders"][value="Choir"]').checked = false;
        form.requestSubmit();
      });
      await page.until(() => !document.querySelector('#mail-add form'));
      assert.equal(await page.run(() => document.activeElement.dataset.mail), 'choose');
      assert.deepEqual((await app.call('mail/look', { id })).mail.leftOut, ['Choir']);
      await page.click('.mail-account [data-mail="again"]');
      await page.run((details) => {
        const form = document.querySelector('#mail-form');
        for (const [name, value] of Object.entries(details)) form.elements[name].value = value;
      }, { address: USER, password: PASSWORD, host: '127.0.0.1', port: app.home.port, smtpHost: '127.0.0.1', smtpPort: app.smtp.port });
      await page.run(() => document.querySelector('#mail-form').requestSubmit());
      await page.until(() => !document.querySelector('#mail-form'));
      assert.equal(await page.run(() => document.activeElement.dataset.mail), 'again');
      const [account] = (await app.call('mail/accounts')).accounts;
      assert.deepEqual([account.id, account.label, account.ai], [id, 'Home', 'none']);
      assert.deepEqual((await app.call('mail/look', { id })).mail.leftOut, ['Choir']);
      await app.call('mail/leave-out', { id, leftOut: [] });
      await page.press('Escape');
      await page.until(() => !document.querySelector('.mail-dialog'));
    } finally {
      await page.close();
    }
  }
});

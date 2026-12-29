/**
 * The Google and Outlook pages of the setup when signing in is set up on this computer: they fit a laptop and a phone without
 * scrolling, and a sign-in in another tab ends with the accounts connected. Stand-ins for Google and Microsoft, invented accounts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import signInModule from '../server/modules/sign-in/index.mjs';
import { createSignInKeeper } from '../server/sign-in/keeper.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { CLIENTS, GMAIL, OUTLOOK, startGoogleCalendar, startOauthImap, startOauthSmtp, startProvider, standInProviders } from './sign-in-stand-ins.mjs';
import { openNew } from './start-helpers.mjs';

const options = { skip: NO_BROWSER };
const FOUND = { clis: [{ id: 'claude', label: 'Claude Code', version: '2.0.0', isHost: false, signedIn: true }], local: [] };

async function open(t, { clients = CLIENTS } = {}) {
  const provider = await startProvider(t);
  const imap = await startOauthImap(t, provider);
  const smtp = await startOauthSmtp(t, provider);
  const calendar = await startGoogleCalendar(t, provider);
  const credentials = fakeCredentials();
  const signIns = createSignInKeeper({ credentials, fetchFn: provider.fetchFn, clients: () => clients, providers: standInProviders(provider, imap, smtp) });
  const app = await openNew(t, {
    found: FOUND, signIns,
    also: [createMailModule({ credentials, tickMs: 50, imapOptions: { plainLoopback: true } }), createCalendarModule({ credentials, tickMs: 200, transport: calendar.transport }), signInModule],
  });
  await app.person('/api/start/save', { step: 'sources' });
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})` });
  return { app, page, provider, imap, calendar, credentials };
}

const on = (page, title) => page.until((wanted) => document.querySelector('#start-title')?.textContent === wanted, title);
const height = (page) => page.run(() => ({ page: document.documentElement.scrollHeight, start: document.querySelector('.start').scrollHeight, view: innerHeight, wide: document.querySelector('.start').scrollWidth <= innerWidth }));

/** No scrolling on either laptop or on a phone. */
async function fits(page, name) {
  for (const [width, tall] of [[1280, 800], [1440, 900], [390, 844]]) {
    await page.resize(width, tall);
    await page.run(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const { page: whole, start, view, wide } = await height(page);
    assert.ok(whole <= view, `${name} at ${width} × ${tall}: the page is ${whole}px for ${view}px`);
    // Screen 2 scrolls inside itself with its button pinned since the reminders row was added (design change, 22 Dec).
    if (!/sources/.test(name)) assert.ok(start <= view, `${name} at ${width} × ${tall}: the setup is ${start}px for ${view}px`);
    assert.ok(wide, `${name} at ${width} × ${tall} is too wide`);
  }
  await page.resize(1440, 900);
}

const rows = (page) => page.run(() => [...document.querySelectorAll('.start-mail-card')].map((card) => [card.querySelector('b').textContent, card.querySelector('.start-soc-copy > span').textContent, Boolean(card.querySelector('button'))]));

test('with sign-in set up, Google and Outlook offer it, each page fits, and one sign-in connects Gmail and its calendar', options, async (t) => {
  const { app, page, provider, imap, calendar, credentials } = await open(t);
  await on(page, 'Connect what matters to you');
  await page.until(() => /Outlook\.com and Microsoft 365/.test(document.querySelector('.start-mail-grid')?.textContent || ''));
  assert.deepEqual(await rows(page), [['Google', 'Gmail and Google Calendar', true], ['iCloud', 'Mail and calendars', true], ['Another mail account', 'IMAP', true], ['Outlook', 'Outlook.com and Microsoft 365', true]]);

  await page.click('[data-action=start-page][data-id=mail-outlook]');
  await on(page, 'Outlook');
  assert.deepEqual(await page.run(() => [document.querySelector('[data-key=go]').textContent, document.querySelector('[data-key=go]').dataset.id, [...document.querySelectorAll('.start-part > button')].map((one) => one.dataset.id)]), ['Sign in with Microsoft', 'microsoft', ['mail']]);
  assert.match(await page.run(() => document.querySelector('.start-stage').textContent), /Microsoft’s own page[^]*Outlook calendars can’t be connected yet/);
  assert.doesNotMatch(await page.run(() => document.querySelector('.start').textContent), /OAuth|token|client id/i);
  await fits(page, 'mail-outlook');
  await page.click('[data-action=start-back]');
  await on(page, 'Connect what matters to you');

  await page.click('[data-action=start-page][data-id=mail-google]');
  await on(page, 'Google');
  assert.deepEqual(await page.run(() => [document.querySelector('[data-key=go]').textContent, document.querySelector('[data-key=skip]').textContent]), ['Sign in with Google', 'Use an app password instead']);
  assert.doesNotMatch(await page.run(() => document.querySelector('.start').textContent), /Secret address in iCal format|OAuth|token|client id/i);
  await fits(page, 'mail-google');

  await page.click('[data-key=go]');
  await page.until(() => /^Connected ada\.example@gmail\.com\./.test(document.querySelector('#start-note')?.textContent || ''));
  assert.equal(await page.run(() => document.querySelector('[data-key=go]').textContent), 'Done');
  assert.ok(imap.seen.some(({ user }) => user === GMAIL), 'Gmail was read with the sign-in');
  assert.ok(calendar.asked.length > 0, 'the calendar was read with the sign-in');
  assert.equal(provider.requests.filter(({ form }) => form.grant_type === 'authorization_code').length, 1);
  await fits(page, 'mail-google-connected');
  const { body } = await app.person('/api/mail/accounts');
  assert.deepEqual(body.accounts.map(({ type, ai, signsInWith }) => [type, ai, signsInWith]), [['mail', 'none', 'google'], ['calendar', 'none', 'google']], 'private by default');
  assert.doesNotMatch(JSON.stringify([body, [...credentials.secrets.keys()]]), /zq7tokn/);

  await page.click('[data-key=go]');
  await on(page, 'Connect what matters to you');
  await page.until(() => /ada\.example@gmail\.com · Mail & calendar/.test(document.querySelector('[data-mail-provider="google"]')?.textContent || ''));
  assert.equal(await page.run(() => document.querySelector('[data-action="start-open-feed"]')?.disabled), false, 'connected Google account enables Open my Feed');
});

test('a cancelled sign-in is said on the page, and without a registration Outlook stays unavailable', options, async (t) => {
  const { page, provider } = await open(t);
  await on(page, 'Connect what matters to you');
  await page.until(() => /Outlook\.com and Microsoft 365/.test(document.querySelector('.start-mail-grid')?.textContent || ''));
  await page.click('[data-action=start-page][data-id=mail-outlook]');
  await on(page, 'Outlook');
  provider.person = null;
  await page.click('[data-key=go]');
  await page.until(() => document.querySelector('.start-problem[role=alert]')?.textContent === 'Signing in was cancelled. Nothing was connected.');
  assert.equal(await page.run(() => document.querySelector('[data-key=go]').textContent), 'Sign in with Microsoft');
  await fits(page, 'mail-outlook-cancelled');

  const without = await open(t, { clients: { microsoft: null, google: null } });
  await on(without.page, 'Connect what matters to you');
  assert.deepEqual((await rows(without.page))[3], ['Outlook', 'Not available yet', false]);
  await without.page.click('[data-action=start-page][data-id=mail-google]');
  await on(without.page, 'Google');
  assert.equal(await without.page.run(() => document.querySelector('[data-key=go]').textContent), 'Connect an account');
});

test('in Settings, an account can be joined by signing in, and signed in to again when the provider stops accepting it', options, async (t) => {
  const provider = await startProvider(t);
  const imap = await startOauthImap(t, provider);
  const smtp = await startOauthSmtp(t, provider);
  const calendar = await startGoogleCalendar(t, provider);
  const credentials = fakeCredentials();
  const signIns = createSignInKeeper({ credentials, fetchFn: provider.fetchFn, clients: () => CLIENTS, providers: standInProviders(provider, imap, smtp) });
  const app = await openReaders(t, {
    accounts: [], signIns,
    modules: [createMailModule({ credentials, tickMs: 50, imapOptions: { plainLoopback: true } }), createCalendarModule({ credentials, tickMs: 200, transport: calendar.transport }), signInModule],
  });
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/settings`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})` });
  const manage = async () => {
    await page.run(() => void (location.hash = 'mail.accounts'));
    await page.until(() => document.querySelector('#control-mail\\.accounts'));
    await page.click('#control-mail\\.accounts');
    await page.until(() => document.querySelector('.mail-dialog #mail-accounts:not(:empty)') && !/Loading/.test(document.querySelector('.mail-dialog #mail-accounts').textContent));
  };
  await manage();
  await page.until(() => document.querySelector('.mail-dialog [data-mail=sign-in]'));
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('.mail-dialog #mail-add button')].map(({ textContent }) => textContent)), ['Sign in with Google', 'Sign in with Microsoft', 'Connect an account', 'Add a calendar by address or file']);

  provider.person = OUTLOOK;
  await page.click('.mail-dialog [data-mail=sign-in][data-provider=microsoft]');
  await page.until((address) => document.querySelector('#mail-said')?.textContent === `Connected ${address}.`, OUTLOOK);
  assert.ok(imap.seen.some(({ user }) => user === OUTLOOK));
  const { body } = await app.person('/api/mail/accounts');
  assert.deepEqual(body.accounts.map(({ type, ai, signsInWith }) => [type, ai, signsInWith]), [['mail', 'none', 'microsoft']]);

  // Microsoft stops accepting the sign-in: the account asks for it again, and one click on its own button does it.
  provider.refresh.clear();
  provider.access.clear();
  await app.person('/api/mail/check', { id: body.accounts[0].id });
  for (let i = 0; i < 100 && (await app.person('/api/mail/accounts')).body.accounts[0].state !== 'attention'; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  await page.click('.mail-dialog [data-mail=close]');
  await page.until(() => !document.querySelector('.mail-dialog'));
  await manage();
  await page.until(() => Boolean(document.querySelector('.mail-dialog [data-mail=sign-in-again]')));
  assert.match(await page.run(() => document.querySelector('.mail-dialog #mail-accounts').textContent), /Sign in again/);
  await page.click('.mail-dialog [data-mail=sign-in-again]');
  await page.until((address) => document.querySelector('#mail-said')?.textContent === `Connected ${address}.`, OUTLOOK);
  for (let i = 0; i < 100 && (await app.person('/api/mail/accounts')).body.accounts[0].state === 'attention'; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  const after = (await app.person('/api/mail/accounts')).body.accounts;
  assert.equal(after.length, 1, 'the same account, not a second one');
  assert.notEqual(after[0].state, 'attention');
});

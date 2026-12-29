/** One account for mail and calendar: sign in once, choose folders and calendars, share or keep private. Invented servers on this computer. */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import choices from '../server/modules/choices/index.mjs';
import { iconSvg } from '../src/shared/icons.js';
import { renderConnected, fitSignIn, renderMailHelp, renderSignIn } from '../src/places/settings/accountForms.js';
import { calendarWayFor } from '../src/shared/mailHelp.js';
import { NO_BROWSER } from './browser.mjs';
import { openNewPage, openNewServer } from './new-server-helpers.mjs';
import { startCalendarServer, vcalendar, vevent } from './server-calendar-helpers.mjs';
import { fakeCredentials, message, PASSWORD, startImap, until, USER } from './server-mail-helpers.mjs';

const skip = NO_BROWSER;
const SHOTS = process.env.COUNTERPHASE_SHOTS;
const letter = (uid, subject) => ({ uid, raw: message({ From: 'Rowan <rowan@boats.example>', To: USER, Subject: subject, Date: new Date(Date.now() - uid * 3_600_000).toUTCString(), 'Message-ID': `<${uid}@boats.example>` }) });
const day = (at) => new Date(Date.now() + at * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
const event = (title) => ({ one: vcalendar(vevent(`UID:${title}`, `SUMMARY:${title}`, `DTSTART;VALUE=DATE:${day(1)}`)) });

async function open(t) {
  const imap = await startImap(t, { messages: [letter(1, 'The boat trip')], folders: { Sent: { mark: '\\Sent', messages: [] }, Choir: { messages: [letter(2, 'Choir practice')] }, Clutter: { messages: [letter(3, 'Old offers')] } } });
  const dav = await startCalendarServer(t, { calendars: [{ path: 'home', name: 'Home', events: event('Lemon tree') }, { path: 'club', name: 'Chess club', events: event('Chess evening') }] });
  dav.state.password = PASSWORD;
  const server = await openNewServer(t, { modules: [choices, createMailModule({ credentials: fakeCredentials(), tickMs: 50, imapOptions: { plainLoopback: true } }), createCalendarModule({ credentials: fakeCredentials(), tickMs: 100, transport: dav.transport })] });
  const mail = { address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD };
  const calendar = { kind: 'dav', url: 'caldav.example.org', user: USER, password: PASSWORD };
  return {
    imap, dav, server, mail, calendar, accounts: async () => (await server.person('/api/mail/accounts')).body.accounts,
    folders: async () => (await server.person('/api/mail/folders')).body.accounts.flatMap(({ folders }) => folders.map(({ name }) => name)).sort(),
    titles: () => server.titles(server.person), look: (body, as = server.person) => as('/api/mail/look', body),
  };
}

test('looking shows folders and calendars, keeps nothing, and is for the person alone', async (t) => {
  const { look, mail, calendar, server, accounts, imap } = await open(t);
  assert.equal((await look({ mail }, server.agent)).status, 403);
  assert.equal(imap.connections, 0);
  const { status, body } = await look({ mail, calendar });
  assert.equal(status, 200);
  assert.deepEqual(body.mail.folders.map(({ name }) => name), ['Choir', 'Clutter'], 'not those that always come along');
  assert.deepEqual(body.calendar.calendars.map(({ name }) => name), ['Home', 'Chess club']);
  assert.deepEqual(await accounts(), []);
  assert.doesNotMatch(JSON.stringify(body), /7421/);
  const half = await look({ mail, calendar: { ...calendar, password: 'wrong-one' } });
  assert.deepEqual([half.status, half.body.mail.folders.length, typeof half.body.calendar.problem], [200, 2, 'string'], 'one that fails does not take the other along');
  assert.doesNotMatch(JSON.stringify(half.body), /wrong-one/);
});

test('what is left out is never read, also when it is chosen later', async (t) => {
  const { look, mail, calendar, server, accounts, titles, folders, imap } = await open(t);
  const found = (await look({ mail, calendar })).body;
  const idOf = (list, wanted) => list.find(({ name }) => name === wanted).id;
  assert.equal((await server.person('/api/mail/accounts', { type: 'mail', ...mail, leftOut: [] })).status, 400, 'still not without an answer');
  imap.commands.length = 0;
  for (const [type, form, leftOut] of [['mail', mail, [idOf(found.mail.folders, 'Clutter')]], ['calendar', calendar, [idOf(found.calendar.calendars, 'Chess club')]]]) {
    assert.equal((await server.person('/api/mail/accounts', { type, ...form, label: 'Home', ai: 'none', leftOut })).status, 200);
  }
  await until(async () => (await titles()).includes('The boat trip') && (await titles()).includes('Lemon tree') && (await folders()).length > 0, 'what was chosen');
  assert.deepEqual([await titles(), await folders()], [['Lemon tree', 'The boat trip'], ['Choir']]);
  assert.ok(!imap.commands.some((command) => /(SELECT|EXAMINE).*Clutter/.test(command)), 'that folder is never opened');

  const [box, dates] = ['mail', 'calendar'].map((type) => accounts().then((all) => all.find((one) => one.type === type)));
  const { id, choosesParts } = await box;
  assert.equal(choosesParts, true);
  assert.deepEqual((await look({ id })).body.mail.leftOut, [idOf(found.mail.folders, 'Clutter')]);
  assert.equal((await server.agent('/api/mail/leave-out', { id, leftOut: [] })).status, 403);
  await server.person('/api/mail/leave-out', { id, leftOut: [idOf(found.mail.folders, 'Choir')] });
  await until(async () => (await folders()).join() === 'Clutter', 'the other folder');
  const all = found.calendar.calendars.map((one) => one.id);
  await server.person('/api/mail/leave-out', { id: (await dates).id, leftOut: [all[0]] });
  await until(async () => (await titles()).includes('Chess evening') && !(await titles()).includes('Lemon tree'), 'the other calendar');
});

test('same-name connections show distinct icons, types and sharing choices', () => {
  const rows = renderConnected([{ type: 'mail', label: 'iCloud', ai: 'agent' }, { type: 'calendar', label: 'iCloud' }], 'iCloud').match(/<li>[^]*?<\/li>/g);
  for (const [i, type] of ['mail', 'calendar'].entries()) {
    assert.ok(rows[i].includes(iconSvg(type, 17)));
    assert.ok(rows[i].includes(iconSvg('check', 15)));
  }
  assert.match(rows[0], /iCloud · Mail[^]*Shared with your agent/);
  assert.match(rows[1], /iCloud · Calendar[^]*Private/);
  const missing = renderConnected([], '', ['calendar']);
  assert.ok(missing.includes(iconSvg('calendar', 17)));
  assert.ok(!missing.includes(iconSvg('check', 15)));
  assert.match(missing, /Not connected/);
});

test('the form asks for what the provider needs, and an own password needs no link', () => {
  assert.deepEqual(calendarWayFor('a@iCloud.com '), { way: 'server', server: 'caldav.icloud.com' });
  assert.deepEqual([calendarWayFor('a@gmail.com'), calendarWayFor('a@example.org'), calendarWayFor('a@constructor')], [{ way: 'address' }, { way: 'ask' }, { way: 'ask' }]);
  assert.match(renderMailHelp('a@icloud.com'), /Paste one you already have/);
  assert.doesNotMatch(renderMailHelp('a@icloud.com'), /button/);
  assert.doesNotMatch(renderSignIn({ offers: ['mail'], wanted: ['mail'] }), /What would you like to connect/, 'one part is no question');
  assert.equal(typeof fitSignIn, 'function');
});

async function shoot(page, name) {
  if (!SHOTS) return;
  for (const [size, width, height] of /** @type {const} */ ([['laptop', 1440, 900], ['phone', 390, 844]])) {
    await page.resize(width, height);
    for (const look of ['light', 'dark']) {
      await page.media({ 'prefers-color-scheme': look, 'prefers-reduced-motion': 'reduce' });
      await new Promise((resolve) => setTimeout(resolve, 250));
      await page.picture(path.join(SHOTS, `account-${name}-${size}-${look}.png`));
    }
  }
  await page.resize(1440, 900);
}

test('one sign-in applies a single privacy choice to mail and calendar across retries', { skip }, async (t) => {
  const { server, mail, accounts, titles, folders, dav, imap } = await open(t);
  const page = await openNewPage(t, server, '/mail');
  await page.until(() => {
    const button = document.querySelector('.mail-status [data-action="connect-mail"]');
    if (!button || document.fonts.status !== 'loaded') return false;
    const { x, y, width, height } = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  });
  await page.click('.mail-status [data-action="connect-mail"]');
  await page.until(() => document.querySelector('[data-step="sign-in"]'));
  const type = (fields) => page.run((all) => {
    const { elements } = document.querySelector('#mail-form');
    for (const [name, value] of Object.entries(all)) {
      elements[name].value = value;
      elements[name].dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, fields);
  const seen = () => page.run(() => [...document.querySelectorAll('#mail-form input')].filter((one) => one.checkVisibility() && one.type !== 'checkbox').map(({ name }) => name));
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('[name="part"]')].map(({ checked }) => checked)), [true, true], 'both, because neither is there yet');

  await type({ address: 'ada@icloud.com' });
  assert.deepEqual(await seen(), ['address', 'password'], 'iCloud needs nothing more');
  await shoot(page, '1-icloud');
  await type({ address: 'ada@gmail.com' });
  assert.deepEqual(await seen(), ['address', 'password', 'calendarAddress']);
  await page.click('[name="part"][value="mail"]');
  assert.deepEqual(await seen(), ['address', 'calendarAddress'], 'no password for a calendar by its address');
  await page.click('[name="part"][value="mail"]');
  await shoot(page, '1-gmail');

  await type({ address: USER, password: PASSWORD, calendarServer: 'caldav.example.org', host: '127.0.0.1', port: String(mail.port) });
  dav.state.password = 'another';
  await page.click('#mail-form [type="submit"]');
  await page.until(() => /calendar isn’t connected yet/.test(document.querySelector('[data-step="choose"] .mail-failed')?.textContent));
  assert.equal(await page.run(() => document.querySelector('#mail-form [type="submit"]').textContent), 'Connect mail only');
  await shoot(page, '2-one-failed');
  dav.state.password = PASSWORD;
  assert.equal(await page.run(() => document.querySelector('#mail-form [name="ai"]').checked), false, 'a new account is used in the Brief unless made private');
  await page.click('[data-mail="retry"]');
  await page.until(() => document.querySelectorAll('[name="calendars"]').length === 2);
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('#mail-form [name="ai"]')].map(el => el.checked)), [false]);
  await page.click('[data-mail="back"]');
  assert.equal(await page.run(() => document.querySelector('[name="password"]').value), PASSWORD, 'nothing has to be typed again');
  await page.click('#mail-form [type="submit"]');
  await page.until(() => document.querySelectorAll('[name="calendars"]').length === 2);
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('#mail-form [name="ai"]')].map(el => el.checked)), [false]);
  assert.equal(await page.run(() => document.querySelector('#mail-form input[name="sentHeaders"]')?.checked), false, 'Sent headers choice stands unticked');
  await shoot(page, '2-choose');
  assert.equal(await page.run(() => document.querySelector('.mail-brought summary')?.textContent.replace(/\s+/g, ' ').trim()), 'Brings in 2 calendars and 2 more foldersChoose', 'everything comes in unless the person chooses');
  await page.click('.mail-brought summary');
  await page.click('[name="folders"]:not(:checked), [name="folders"][value="Clutter"]');
  for (const box of [0, 1]) await page.run((at) => document.querySelectorAll('[name="calendars"]')[at].click(), box);
  await page.click('#mail-form [type="submit"]');
  await page.until(() => /at least one calendar/.test(document.querySelector('dialog[open]').textContent));
  assert.deepEqual(await accounts(), []);
  await page.run(() => document.querySelector('[name="calendars"]').click());
  // The calendar goes away between the two steps. The mail stays, and is not connected twice.
  dav.state.isDown = true;
  await page.click('#mail-form [type="submit"]');
  await page.until(() => document.querySelectorAll('#mail-accounts li').length === 1 && document.querySelector('#mail-form [name=ai]')?.checked === false);
  dav.state.isDown = false;
  await page.click('#mail-form [type="submit"]');
  await page.until(() => document.querySelectorAll('#mail-accounts li').length === 2);
  assert.deepEqual((await accounts()).map(({ type: one, ai }) => [one, ai]).sort(), [['calendar', 'agent'], ['mail', 'agent']]);
  await until(async () => (await titles()).includes('Lemon tree') && (await folders()).length > 0, 'mail and events');
  assert.deepEqual([await titles(), await folders()], [['Lemon tree', 'The boat trip'], ['Choir']]);
  assert.ok(imap.connections > 0);
  await shoot(page, '3-connected');

  await page.click('[data-mail="choose"]');
  await page.until(() => document.querySelector('[data-step="again"]'));
  await shoot(page, '4-again');
  assert.deepEqual(page.problems.filter((problem) => !/status of (40[04]|503)/.test(problem)), []);
});

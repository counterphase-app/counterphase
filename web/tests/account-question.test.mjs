/** Connecting an account asks first: share with AI, or keep private. Nothing is contacted without an answer of the person. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { run as runMailCommand } from '../server/commands/mail.mjs';
import { NO_BROWSER } from './browser.mjs';
import { PASSWORD, startImap, USER } from './mail-server.mjs';
import { openNewPage, openNewServer } from './new-server-helpers.mjs';
import { DAV_USER } from './server-calendar-helpers.mjs';

const skip = NO_BROWSER;
const form = (port, more) => ({ type: 'mail', address: USER, host: '127.0.0.1', port, password: PASSWORD, label: 'Home', ...more });
const accountsOf = async (server) => (await server.person('/api/mail/accounts')).body.accounts;

test('without an answer nothing is contacted, kept or read, for mail and for every kind of calendar', async (t) => {
  const imap = await startImap(t);
  const server = await openNewServer(t);
  const calendars = [{ url: 'https://calendar.example/x.ics' }, { kind: 'dav', url: 'caldav.example.org', user: DAV_USER, password: 'x' }, { text: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR', name: 'a.ics' }];
  for (const ai of [undefined, '', 'yes', true, null]) {
    for (const body of [form(imap.port, { ai }), ...calendars.map((calendar) => ({ type: 'calendar', ...calendar, ai }))]) {
      const { status, body: answer } = await server.person('/api/mail/accounts', body);
      assert.deepEqual([status, answer.message], [400, 'Choose first: share with AI, or keep private. Nothing was connected.']);
    }
    assert.equal((await server.person('/api/calendar/accounts', { ...calendars[0], ai })).status, 400);
  }
  assert.equal(imap.connections, 0);
  assert.deepEqual(server.internet.requests, []);
  assert.deepEqual(await accountsOf(server), []);
});

test('an agent cannot connect an account, and so cannot answer for the person', async (t) => {
  const imap = await startImap(t);
  const server = await openNewServer(t);
  for (const ai of ['agent', 'none']) {
    assert.equal((await server.agent('/api/mail/accounts', form(imap.port, { ai }))).status, 403);
    assert.equal((await server.agent('/api/calendar/accounts', { url: 'https://calendar.example/x.ics', ai })).status, 403);
  }
  assert.equal(imap.connections, 0);
  assert.deepEqual(await accountsOf(server), []);
});

test('a new mail account is used in the Brief by default and can be made private and shared again', { skip }, async (t) => {
  const imap = await startImap(t);
  const server = await openNewServer(t);
  const page = await openNewPage(t, server, '/mail');
  await page.click('.mail-status [data-action="connect-mail"]');
  await page.until(() => document.querySelector('#mail-form'));
  const fill = (fields) => page.run((all) => {
    const { elements } = document.querySelector('#mail-form');
    for (const [name, value] of Object.entries(all)) elements[name].value = value;
  }, fields);
  const { type: _type, label: _label, ...fields } = form(imap.port);
  await fill(fields);
  await page.run(() => document.querySelector('[name="part"][value="calendar"]')?.checked && document.querySelector('[name="part"][value="calendar"]').click());
  await page.click('#mail-form [type="submit"]');
  await page.until(() => document.querySelector('#mail-form[data-step="choose"]'));
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('#mail-form [name="ai"]')].map(el => [el.type, el.checked])), [['checkbox', false]]);
  assert.deepEqual(await accountsOf(server), [], 'looking at what is there connects nothing');

  await fill({ label: 'Home' });
  await page.click('#mail-form [type="submit"]');
  await page.until(() => document.querySelector('#mail-accounts strong')?.textContent === 'Home');
  assert.deepEqual((await accountsOf(server)).map(({ ai, aiAnswered }) => [ai, aiAnswered]), [['agent', true]]);
  for (const expected of ['none', 'agent']) {
    await page.click('#mail-accounts [data-account]');
    await page.until(() => document.querySelector('#mail-accounts [data-account]:enabled'));
    assert.equal((await accountsOf(server))[0].ai, expected);
    assert.equal(await page.run(() => document.querySelector('#mail-accounts [data-account]').checked), expected === 'none');
  }
});

test('another way to connect a calendar keeps the answer', { skip }, async (t) => {
  const page = await openNewPage(t, await openNewServer(t), '/calendar');
  await page.until(() => document.querySelector('#first-source'));
  await page.click('#first-source');
  await page.until(() => document.querySelector('#mail-form'));
  await page.click('[data-mail="cancel"]');
  await page.click('[data-mail="add-calendar"]');
  await page.until(() => document.querySelector('#mail-form [name="ai"]'));
  const chosen = () => page.run(() => document.querySelector('#mail-form [name="ai"]:checked')?.value ?? null);
  assert.equal(await chosen(), null, 'a new calendar starts as used in the Brief');
  await page.run(() => document.querySelector('#mail-form [name="ai"]').click());
  await page.click('[data-way="dav"]');
  assert.equal(await chosen(), 'none', 'the private choice stays when the way changes');
  assert.equal(await page.run(() => document.querySelector('#mail-form [name=ai]').checked), true);
});

test('the terminal asks until there is an answer, and its token is for accounts only', async (t) => {
  const server = await openNewServer(t);
  const asked = [];
  const terminal = {
    isWindow: true, print: () => {}, askHidden: async () => { throw new Error('The question comes first.'); },
    ask: async (prompt) => {
      asked.push(prompt);
      if (asked.length === 6) throw new Error('enough');
      return '';
    },
  };
  await assert.rejects(runMailCommand({ argv: [], dataDir: server.dataDir, script: 'x', terminal, env: {} }), /enough/);
  assert.deepEqual(asked.slice(1), Array(5).fill('Type 1 or 2: '), 'Enter is not an answer');

  const { port, controlToken } = JSON.parse(await fs.readFile(path.join(server.dataDir, 'running.json'), 'utf8'));
  const origin = `http://127.0.0.1:${port}`;
  const token = async (headers) => fetch(`${origin}/api/control/accounts`, { method: 'POST', headers });
  assert.equal((await token({})).status, 403);
  const given = await (await token({ 'X-Counterphase-Control': controlToken })).json();
  const read = (route) => fetch(origin + route, { headers: { 'X-Counterphase-Token': given.token } }).then(({ status }) => status);
  assert.deepEqual([await read('/api/mail/accounts'), await read('/api/items'), await read('/api/calendar/accounts')], [200, 403, 403]);
});

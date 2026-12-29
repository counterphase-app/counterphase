/** Where the calendar meets the rest of the page: an open article, a suggestion of an agent, the accounts. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createKeepModule } from '../server/modules/keep/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { dayFrom, openCalendarPage, openCalendarServer } from './calendar-page-helpers.mjs';
import { DAV_PASSWORD, DAV_USER, vcalendar, vevent } from './server-calendar-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';

const skip = NO_BROWSER;
const toast = (page, words) => page.until((text) => document.querySelector('.toast')?.textContent.includes(text), words);
const FEED = { url: 'https://paper.example/feed', title: 'The Paper' };
const now = Date.now();

test('“Remind me” in an open article makes a reminder that leads back to it', { skip }, async (t) => {
  const server = await openCalendarServer(t, {
    hasAccount: false, hasReminders: false, feeds: [FEED],
    seed: (store) => store.recordFetch(FEED.url, [{ guid: 'a', url: 'https://paper.example/a', title: 'Gardens in winter', excerpt: 'Short', body: 'A text about gardens.', publishedAt: now - 60_000 }], { lastAttemptAt: now, lastSuccessAt: now, nextAttemptAt: now + 1, failures: 0, error: null }),
  });
  const id = await server.idOf('Gardens in winter');
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${server.origin}/feed?item=${encodeURIComponent(id)}`, {
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)})`,
  });
  await page.click('[data-reader-toolbar] [data-menu="item"]');
  const choose = async (words) => {
    await page.until((text) => [...document.querySelectorAll('.pop button')].some((one) => one.textContent.includes(text)), words);
    await page.run((text) => [...document.querySelectorAll('.pop button')].find((one) => one.textContent.includes(text)).click(), words);
  };
  await choose('Remind me');
  await choose('Tomorrow');
  await toast(page, 'Reminder: Gardens in winter');
  const { open: [reminder] } = (await server.person('/api/items')).body.modules.reminders;
  assert.deepEqual([reminder.title, reminder.day, reminder.items], ['Gardens in winter', dayFrom(1), [id]]);
});

test('what an agent suggests becomes an event only when the person saves it', { skip }, async (t) => {
  const server = await openCalendarServer(t, { hasReminders: false });
  const suggest = (body) => server.agent('/api/reminders/suggest', body);
  assert.equal((await suggest({ title: 'Choir practice', day: dayFrom(2), time: '19:30', place: 'Hall' })).status, 200);
  const page = await openCalendarPage(t, server);
  await page.until(() => document.querySelector('[data-action="take-suggestion"]'));
  const before = server.dav.state.files.size;
  await page.click('[data-action="take-suggestion"]');
  await page.until(() => document.querySelector('#cal-form')?.elements.title.value === 'Choir practice');
  assert.equal(server.dav.state.files.size, before, 'looking adds nothing');
  await page.click('#cal-form button[type="submit"]');
  await toast(page, 'Added Choir practice');
  assert.ok(server.dav.texts().some((text) => text.includes('SUMMARY:Choir practice') && text.includes('T193000')));
  await page.until(() => !document.querySelector('[data-action="take-suggestion"]'));

  assert.equal((await suggest({ title: 'Something else' })).status, 200);
  await page.goTo(`${server.origin}/calendar`);
  await page.until(() => document.querySelector('[data-action="drop-suggestion"]'));
  await page.click('[data-action="drop-suggestion"]');
  await page.until(() => !document.querySelector('[data-action="drop-suggestion"]'));
  assert.equal(server.dav.state.files.size, before + 1);
});

test('a calendar server and a file are connected in the accounts', { skip }, async (t) => {
  const server = await openCalendarServer(t, { hasAccount: false, modules: [createMailModule({ credentials: fakeCredentials(), tickMs: 200 })] });
  const page = await openCalendarPage(t, server, { path: '/settings#mail.accounts' });
  const manage = '[id="control-mail.accounts"]';
  await page.until((css) => document.querySelector(css), manage);
  await page.click(manage);
  const form = async (way) => {
    await page.until(() => document.querySelector('[data-mail="add-calendar"]'));
    await page.click('[data-mail="add-calendar"]');
    await page.click(`[data-way="${way}"]`);
    await page.until((id) => document.querySelector(`[data-way="${id}"][aria-pressed="true"]`), way);
  };
  await form('dav');
  await page.run((fields) => {
    const { elements } = document.querySelector('#mail-add form');
    for (const [name, value] of Object.entries(fields)) elements[name].value = value;
    elements.ai.checked = true;
    elements[0].form.requestSubmit();
  }, { url: 'caldav.example.org', user: DAV_USER, password: DAV_PASSWORD, label: 'Ada' });
  await page.until(() => document.querySelector('#mail-accounts').textContent.includes('Ada'));
  await form('file');
  await page.run((text) => {
    const { elements } = document.querySelector('#mail-add form');
    const files = new DataTransfer();
    files.items.add(new File([text], 'School.ics', { type: 'text/calendar' }));
    elements.file.files = files.files;
    elements.file.form.requestSubmit();
  }, vcalendar(vevent('UID:f', 'SUMMARY:School trip', `DTSTART;VALUE=DATE:${dayFrom(3).replaceAll('-', '')}`)));
  await page.until(() => document.querySelector('#mail-accounts').textContent.includes('School'));
  const { accounts } = (await server.person('/api/calendar/accounts')).body;
  assert.deepEqual(accounts.map(({ ai, aiAnswered }) => [ai, aiAnswered]), [['none', true], ['agent', true]]);
  assert.ok(!JSON.stringify(accounts).includes(DAV_PASSWORD));
});

test('a deleted reminder comes back from “Recently changed” in the settings', { skip }, async (t) => {
  const server = await openCalendarServer(t, { modules: [createKeepModule({ credentials: { has: async () => false, remove: async () => {} } })] });
  const titles = async () => (await server.person('/api/items')).body.modules.reminders.open.map(({ title }) => title);
  const { id } = (await server.person('/api/items')).body.modules.reminders.open.find(({ title }) => title === 'Return library books');
  await server.post('reminders/remove', { id });
  assert.ok(!(await titles()).includes('Return library books'));
  const { n } = (await server.person('/api/keep/changes')).body.changes[0];
  const page = await openCalendarPage(t, server, { path: '/settings#data.changes' });
  const row = `[data-action="undo-change"][data-n="${n}"]`;
  await page.until((css) => document.querySelector(css)?.closest('li').textContent.includes('Deleted a reminder Return library books'), row);
  await page.click(row);
  await page.until((css) => !document.querySelector(css), row);
  assert.ok((await titles()).includes('Return library books'));
});

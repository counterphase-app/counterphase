/** Archive, later, move and the rest, in the real page with a mailbox that really changes. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { laterHint, laterLabel, laterTimes } from '../src/places/mail/laterTimes.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';


test('the times for Later', () => {
  const at = (text) => new Date(text).getTime();
  const names = (now) => laterTimes(at(now)).map(({ label, at: time }) => `${label} ${new Date(time).toLocaleString('sv').slice(0, 16)}`);
  assert.deepEqual(names('2026-12-15T09:00'), ['This evening 2026-12-15 18:00', 'Tomorrow 2026-12-16 08:00', 'Saturday 2026-12-19 09:00', 'Monday 2026-12-21 08:00', 'In a month 2027-01-14 08:00']);
  assert.deepEqual(names('2026-12-18T22:00'), ['Tomorrow evening 2026-12-19 18:00', 'Tomorrow 2026-12-19 08:00', 'Monday 2026-12-21 08:00', 'In a month 2027-01-17 08:00']);
  assert.equal(laterLabel(at('2026-12-16T08:00'), at('2026-12-15T09:00')), 'tomorrow at 08:00');
  assert.equal(laterLabel(at('2026-12-19T09:00'), at('2026-12-15T09:00')), 'on Saturday at 09:00');
  assert.equal(laterHint(at('2027-01-14T08:00'), at('2026-12-15T09:00')), '14 January, 08:00');
});

test('the person works through their mail in the page', { skip: NO_BROWSER }, async (t) => {
  const app = await startMailPage();
  const browser = await openBrowser();
  t.after(async () => {
    await browser.close();
    await app.close();
  });
  const page = await browser.page(`${app.origin}/brief`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')` });
  const has = (title) => page.until((words) => [...document.querySelectorAll('.item')].some((row) => row.textContent.includes(words)), title);
  const hasNot = (title) => page.until((words) => ![...document.querySelectorAll('.item')].some((row) => row.textContent.includes(words)), title);
  const open = async (title) => {
    await has(title);
    await page.run((words) => [...document.querySelectorAll('.item')].find((row) => row.textContent.includes(words)).click(), title);
    await page.until((words) => document.querySelector('.detail-title')?.textContent.includes(words), title);
  };
  const choose = async (label) => {
    await page.until((name) => [...document.querySelectorAll('.pop button')].some((button) => button.textContent.includes(name)), label);
    await page.run((name) => [...document.querySelectorAll('.pop button')].find((button) => button.textContent.includes(name)).click(), label);
  };
  const toast = (words) => page.until((text) => document.querySelector('.toast')?.textContent.includes(text), words);
  const key = (name) => page.press(name);
  const at = (title, folder) => app.until(() => app.home.where(title).join() === folder);

  // From the Brief, with the same Undo.
  await page.until(() => [...document.querySelectorAll('.need')].some((one) => one.textContent.includes('Letter from the clinic') && one.textContent.includes('Nadia Corwell. Say if')));
  await page.run(() => [...document.querySelectorAll('.need')].find((one) => one.textContent.includes('Letter from the clinic')).querySelector('[data-action="do-need"]').click());
  await toast('Archived');
  await page.until(() => ![...document.querySelectorAll('.need')].some((one) => one.textContent.includes('Letter from the clinic')));
  await at('Letter from the clinic', 'Archive');
  await key('z');
  await at('Letter from the clinic', 'INBOX');
  await page.click('.menu [data-section="mail"]');
  await page.until(() => document.querySelectorAll('.group-title').length === 4);

  // Archive, with the next one in its place, and Undo.
  await open('Letter from the clinic');
  await key('e');
  await toast('Archived');
  await hasNot('Letter from the clinic');
  assert.ok(await page.run(() => document.querySelector('.detail-title')?.textContent), 'the next mail is open');
  await at('Letter from the clinic', 'Archive');
  await key('z');
  await has('Letter from the clinic');
  await at('Letter from the clinic', 'INBOX');

  // Later, with a time.
  await open('Today’s lesson moves');
  await page.click('[data-menu="mailLater"]');
  await choose('In a month');
  await toast('Back on ');
  await page.click('[data-status="later"]');
  await has('Today’s lesson moves');
  assert.match(await page.run(() => document.querySelector('.item-time.is-back').textContent), /^Back /);
  assert.deepEqual(app.home.where('Today’s lesson moves to lane 4'), ['INBOX']);
  await key('l');
  await hasNot('Today’s lesson moves');
  await page.click('[data-status="active"]');

  // Read, move and the bin.
  await open('Your reservation is ready');
  await key('m');
  await toast('Marked as read');
  await app.until(() => app.home.messages.find(({ raw }) => raw.includes('Your reservation')).flags.includes('\\Seen'));
  await page.click('.commands [data-menu="item"]');
  await choose('Move to…');
  await choose('Choir');
  await toast('Moved to Choir');
  await at('Your reservation is ready', 'Choir');
  await open('Letter from the clinic');
  await page.click('.commands [data-menu="item"]');
  await choose('Delete');
  await at('Letter from the clinic', 'Trash');

  // A whole part asks first when people wait for an answer.
  const archiveNeedsYou = '[data-action="mail-archive-all"][data-id="matters"]';
  await page.run((selector) => document.querySelector(selector).scrollIntoView({ block: 'center' }), archiveNeedsYou);
  await page.click(archiveNeedsYou);
  await choose('Archive 3');
  await toast('Archived 3 conversations');
  await page.until(() => document.querySelector('.mail-calm-empty')?.textContent.includes('No priority messages.'));
  await at('Please confirm your check-up', 'Archive');

  // Back from the archive.
  await page.click('[data-status="done"]');
  await open('Keys of the boat shed');
  await key('e');
  await at('Keys of the boat shed', 'INBOX');
  await hasNot('Keys of the boat shed');

  // A mailbox that says no.
  await page.click('[data-status="active"]');
  app.home.refuse = /^UID MOVE/;
  await open('Today’s lesson moves');
  await key('e');
  await toast('Your mailbox refused this.');
  await has('Today’s lesson moves');
  app.home.refuse = null;

  // A newsletter, only after a question that names the address.
  if (!(await page.run(() => [...document.querySelectorAll('.item')].some((row) => row.textContent.includes('On mending things'))))) await page.run(() => [...document.querySelectorAll('.group-fold')].find((one) => one.textContent.includes('Newsletters')).click());
  await open('On mending things');
  await page.until(() => document.querySelector('iframe.mail-frame')?.contentDocument?.querySelector('table'));
  await page.click('.commands [data-menu="item"]');
  await choose('Unsubscribe');
  await page.until(() => document.querySelector('.pop').textContent.includes('Sends one request to slowletter.example'));
  assert.equal((await app.call('mail/changes')).changes.some(({ label }) => label.startsWith('Unsubscribed')), false);
  await choose('Unsubscribe');
  await toast('Unsubscribed');
  assert.equal((await app.call('mail/changes')).changes[0].label, 'Unsubscribed from The Slow Letter');

  // Private, with the key, for always, and back.
  await open('Today’s lesson moves');
  await key('L');
  await toast('Private from now on.');
  await page.until(() => document.querySelector('.private-pill') && document.querySelector('.item-card.is-selected .lock'));
  assert.equal(await page.run(() => document.querySelector('.toast [data-action="always-private"]').textContent), 'Always for East Pool');
  await page.click('.toast [data-action="always-private"]');
  await toast('Mail from East Pool is always private.');
  await page.click('.private-pill');
  await page.until(() => document.querySelector('.pop')?.textContent.includes('One of your rules.'));
  await key('Escape');
  await key('z');
  await page.until(() => document.querySelector('.toast')?.textContent.includes('Undid'));
  await app.until(async () => (await app.call('choices/private')).rules.length === 0);
  await page.click('.private-pill');
  await choose('Remove the mark');
  await toast('Not private any more.');
  await page.until(() => !document.querySelector('.private-pill') && !document.querySelector('.item-card .lock'));

  // The log, with the way back.
  await page.click('.menu [data-menu="phone-places"]');
  await page.until(() => document.querySelector('.pop[aria-label="More"]'));
  await choose('Settings');
  await page.until(() => document.querySelector('.settings-sections'));
  await page.run(() => [...document.querySelectorAll('.settings-sections button')].find((one) => one.textContent.includes('Privacy')).click());
  await page.until(() => [...document.querySelectorAll('[id^="setting-"]')].some((one) => one.textContent.includes('Changes made to your mailbox')));
  await page.run(() => document.querySelector('[id="setting-privacy.mailChanges"] button').click());
  await page.until(() => document.querySelectorAll('.mail-log li').length >= 8);
  assert.match(await page.run(() => document.querySelector('.mail-log').textContent), /Not changed: “Today’s lesson moves to lane 4”/);
  await page.run(() => [...document.querySelectorAll('.mail-log li')].find((one) => one.textContent.includes('Letter from the clinic') && one.querySelector('button')).querySelector('button').click());
  await at('Letter from the clinic', 'INBOX');
  assert.deepEqual(app.home.removed, []);
  assert.deepEqual(page.problems, []);
});

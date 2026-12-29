/** An invitation in a mail is read here, without a model, also from an account without an AI. Synthetic mail only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { letter, startWriting } from './send-helpers.mjs';

const ics = (method, start) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Synthetic//EN', `METHOD:${method}`, 'BEGIN:VEVENT', 'UID:concert-1@choir.example',
  'DTSTAMP:20261220T100000Z', 'SUMMARY:Choir concert', `DTSTART:${start}`, 'LOCATION:St Olav\\, small hall', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
const invite = (subject, calendar) => letter(subject, { 'MIME-Version': '1.0', 'Content-Type': 'multipart/alternative; boundary=alt' }, [
  '--alt', 'Content-Type: text/plain; charset=utf-8', '', 'You are invited to our concert.', '',
  '--alt', 'Content-Type: text/calendar; charset=utf-8; method=REQUEST', 'Content-Transfer-Encoding: base64', '', Buffer.from(calendar).toString('base64'), '',
  '--alt--', ''].join('\r\n'));

test('the event of an invitation reaches the item, a cancellation does not, and the account has no AI', async (t) => {
  const start = new Date(Date.now() + 10 * 86_400_000).toISOString().replace(/[-:]/g, '').slice(0, 11) + '0000Z';
  const { mail } = await startWriting(t, { inbox: [invite('Concert invitation', ics('REQUEST', start)), invite('Concert cancelled', ics('CANCEL', start))] });
  const items = (await mail.call('list?box=inbox')).items;
  const of = (title) => items.find((item) => item.title === title)?.mail;
  assert.deepEqual(of('Concert invitation').invitation, { title: 'Choir concert', place: 'St Olav, small hall', allDay: false, start: Date.parse(`${start.slice(0, 4)}-${start.slice(4, 6)}-${start.slice(6, 8)}T${start.slice(9, 11)}:00:00Z`) });
  assert.equal(of('Concert cancelled').invitation, undefined);
});

test('the languages the person reads and the dismissed suggestions are kept, and nonsense is refused', async (t) => {
  const { mail } = await startWriting(t);
  const settings = async () => (await mail.call('settings')).settings;
  assert.deepEqual((await settings()).readLanguages, ['en']);
  assert.deepEqual((await settings()).dismissedActions, {});
  await mail.call('settings', { readLanguages: ['en', 'fr'], dismissedActions: { m1: ['translate', 'translate', 'ics'] } });
  assert.deepEqual((await settings()).readLanguages, ['en', 'fr']);
  assert.deepEqual((await settings()).dismissedActions, { m1: ['translate', 'ics'] });
  for (const readLanguages of [[], ['en', 'xx'], ['en', 'en'], 'en']) await assert.rejects(mail.call('settings', { readLanguages }), `refused: ${JSON.stringify(readLanguages)}`);
  assert.deepEqual((await settings()).readLanguages, ['en', 'fr']);
});

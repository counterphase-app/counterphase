import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import aiModule from '../server/modules/ai/index.mjs';
import { CounterphaseError } from '../server/errors.mjs';
import { describeTime } from '../server/modules/calendar/account.mjs';
import { listEvents, parseCalendar } from '../server/modules/calendar/ics.mjs';
import { startServer } from '../server/run-server.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { renderCalendarForm } from '../src/ui/mailSettings.js';
import { eventTime, renderEvent } from '../src/ui/mailViews.js';
import { fakeCredentials, startModule, tempDir, until } from './server-mail-helpers.mjs';

const BERLIN = 'Europe/Berlin';
const event = (...lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const calendar = (...blocks) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...blocks, 'END:VCALENDAR', ''].join('\r\n');
const list = (text, from, to, timeZone = BERLIN) => listEvents(parseCalendar(text), { from: Date.parse(from), to: Date.parse(to), timeZone });
const starts = (lines, from, to) => list(calendar(event('UID:a', 'SUMMARY:A', ...lines)), from, to).events.map(({ start }) => new Date(start).toISOString().replace(':00.000Z', 'Z'));

test('times: UTC, named zones, local time, whole days and the nights when the clocks change', () => {
  const at = (line, from = '2026-01-01T00:00Z', to = '2027-01-01T00:00Z') => starts([line], from, to)[0];
  assert.equal(at('DTSTART:20261214T090000Z'), '2026-12-14T09:00Z');
  assert.equal(at('DTSTART;TZID=America/New_York:20261214T090000'), '2026-12-14T14:00Z');
  assert.equal(at('DTSTART;TZID="/freeassociation.sourceforge.net/Europe/London":20260714T090000'), '2026-07-14T08:00Z');
  assert.equal(at('DTSTART:20261214T090000'), '2026-12-14T08:00Z');
  assert.equal(at('DTSTART;VALUE=DATE:20261214'), '2026-12-13T23:00Z');
  // Spring: 02:30 does not exist, and moves to 03:30. Autumn: 02:30 happens twice, and means the first.
  assert.equal(at(`DTSTART;TZID=${BERLIN}:20260329T023000`), '2026-03-29T01:30Z');
  assert.equal(at(`DTSTART;TZID=${BERLIN}:20261025T023000`), '2026-10-25T00:30Z');

  const [trip] = list(calendar(event('UID:t', 'DTSTART;VALUE=DATE:20261214', 'DTEND;VALUE=DATE:20261217')), '2026-12-16T12:00Z', '2026-12-20T00:00Z').events;
  assert.equal(describeTime(trip, BERLIN), 'Mon 14 Dec to Wed 16 Dec');
  const [late] = list(calendar(event('UID:t', 'DTSTART:20261214T210000Z', 'DURATION:PT3H30M')), '2026-12-14T00:00Z', '2026-12-20T00:00Z').events;
  assert.equal(describeTime(late, BERLIN), 'Mon 14 Dec, 22:00 to Tue 15 Dec, 01:30');
});

test('a time zone that only the calendar describes, as Outlook writes it', () => {
  const zone = ['BEGIN:VTIMEZONE', 'TZID:Customized Time Zone',
    'BEGIN:STANDARD', 'DTSTART:16010101T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10', 'END:STANDARD',
    'BEGIN:DAYLIGHT', 'DTSTART:16010101T020000', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3', 'END:DAYLIGHT', 'END:VTIMEZONE'].join('\r\n');
  const weekly = event('UID:w', 'DTSTART;TZID=Customized Time Zone:20260302T100000', 'DTEND;TZID=Customized Time Zone:20260302T110000', 'RRULE:FREQ=WEEKLY;BYDAY=MO');
  const { events } = list(calendar(zone, weekly), '2026-03-22T00:00Z', '2026-04-01T00:00Z', 'America/New_York');
  assert.deepEqual(events.map(({ start, end }) => [new Date(start).toISOString().slice(0, 16), end - start]), [['2026-03-23T09:00', 3_600_000], ['2026-03-30T08:00', 3_600_000]]);
  assert.equal(list(calendar(zone, event('UID:x', 'DTSTART;TZID=Customized Time Zone:20260101T100000')), '2026-01-01T00:00Z', '2026-02-01T00:00Z').events[0].start, Date.parse('2026-01-01T09:00Z'));
});

test('repeating events: the examples that matter from the standard', () => {
  const utc = (day, rule, from = '1997-09-01T00:00Z', to = '1999-01-01T00:00Z', ...more) => starts([`DTSTART:${day}T090000Z`, `RRULE:${rule}`, ...more], from, to).map((time) => time.slice(0, 10));
  assert.deepEqual(utc('19970902', 'FREQ=DAILY;COUNT=3'), ['1997-09-02', '1997-09-03', '1997-09-04']);
  assert.deepEqual(utc('19970902', 'FREQ=DAILY;INTERVAL=10;COUNT=5').at(-1), '1997-10-12');
  assert.deepEqual(utc('19970902', 'FREQ=WEEKLY;INTERVAL=2;COUNT=4;WKST=SU;BYDAY=TU,TH'), ['1997-09-02', '1997-09-04', '1997-09-16', '1997-09-18']);
  assert.deepEqual(utc('19970805', 'FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=MO', '1997-08-01T00:00Z'), ['1997-08-05', '1997-08-10', '1997-08-19', '1997-08-24']);
  assert.deepEqual(utc('19970805', 'FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=SU', '1997-08-01T00:00Z'), ['1997-08-05', '1997-08-17', '1997-08-19', '1997-08-31']);
  assert.deepEqual(utc('19970905', 'FREQ=MONTHLY;COUNT=3;BYDAY=1FR'), ['1997-09-05', '1997-10-03', '1997-11-07']);
  assert.deepEqual(utc('19970922', 'FREQ=MONTHLY;COUNT=3;BYDAY=-2MO'), ['1997-09-22', '1997-10-20', '1997-11-17']);
  assert.deepEqual(utc('19970928', 'FREQ=MONTHLY;COUNT=3;BYMONTHDAY=-3'), ['1997-09-28', '1997-10-29', '1997-11-28']);
  assert.deepEqual(utc('19980213', 'FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13', '1998-01-01T00:00Z'), ['1998-02-13', '1998-03-13', '1998-11-13']);
  assert.deepEqual(utc('19970929', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-2;COUNT=3'), ['1997-09-29', '1997-10-30', '1997-11-27']);
  assert.deepEqual(utc('19970131', 'FREQ=MONTHLY;COUNT=4', '1997-01-01T00:00Z'), ['1997-01-31', '1997-03-31', '1997-05-31', '1997-07-31']);
  assert.deepEqual(utc('19970519', 'FREQ=YEARLY;BYDAY=20MO', '1997-01-01T00:00Z', '2000-01-01T00:00Z'), ['1997-05-19', '1998-05-18', '1999-05-17']);
  assert.deepEqual(utc('20240229', 'FREQ=YEARLY', '2024-01-01T00:00Z', '2033-01-01T00:00Z'), ['2024-02-29', '2028-02-29', '2032-02-29']);
  assert.deepEqual(utc('19970902', 'FREQ=DAILY;UNTIL=19970904T090000Z'), ['1997-09-02', '1997-09-03', '1997-09-04']);
  assert.deepEqual(utc('19970902', 'FREQ=DAILY;UNTIL=19970903'), ['1997-09-02', '1997-09-03']);
  // Long-running series are found without counting every year, and keep their rhythm.
  assert.deepEqual(utc('19970902', 'FREQ=DAILY;INTERVAL=3', '2026-12-14T00:00Z', '2026-12-20T00:00Z'), ['2026-12-14', '2026-12-17']);
  // Added and removed days.
  assert.deepEqual(utc('19970902', 'FREQ=DAILY;COUNT=3', undefined, undefined, 'EXDATE:19970903T090000Z', 'RDATE:19970910T090000Z'), ['1997-09-02', '1997-09-04', '1997-09-10']);
  // The wall clock stays the same when summer time ends.
  assert.deepEqual(starts([`DTSTART;TZID=${BERLIN}:20261024T090000`, 'RRULE:FREQ=DAILY;COUNT=3'], '2026-10-01T00:00Z', '2026-12-01T00:00Z'), ['2026-10-24T07:00Z', '2026-10-25T08:00Z', '2026-10-26T08:00Z']);
});

test('exceptions: one moved, one cancelled, one renamed, and a cancelled series', () => {
  const text = calendar(
    event('UID:s', 'SUMMARY:Standup', `DTSTART;TZID=${BERLIN}:20261214T090000`, `DTEND;TZID=${BERLIN}:20261214T091500`, 'RRULE:FREQ=DAILY;COUNT=5', `EXDATE;TZID=${BERLIN}:20261218T090000`),
    event('UID:s', 'SUMMARY:Standup\\, moved', 'RECURRENCE-ID:20261215T080000Z', 'DTSTART:20261215T130000Z'),
    event('UID:s', `RECURRENCE-ID;TZID=${BERLIN}:20261216T090000`, 'STATUS:CANCELLED', 'DTSTART:20261216T080000Z'),
    event('UID:gone', 'SUMMARY:Gone', 'DTSTART:20261215T080000Z', 'STATUS:CANCELLED', 'RRULE:FREQ=DAILY'),
    // Two versions of one event. The newer one counts.
    event('UID:v', 'SUMMARY:New', 'SEQUENCE:2', 'DTSTART:20261219T080000Z'),
    event('UID:v', 'SUMMARY:Old', 'SEQUENCE:1', 'DTSTART:20261219T060000Z'),
  );
  const { events, unread } = list(text, '2026-12-13T00:00Z', '2026-12-30T00:00Z');
  assert.deepEqual(events.map(({ title, start }) => `${title} ${new Date(start).toISOString().slice(0, 16)}`), [
    'Standup 2026-12-14T08:00', 'Standup, moved 2026-12-15T13:00', 'Standup 2026-12-17T08:00', 'New 2026-12-19T08:00',
  ]);
  assert.equal(unread, 0);
  // A moved occurrence keeps its id, so "done" stays with it.
  const before = list(text.replace(/BEGIN:VEVENT\r\nUID:s\r\nSUMMARY:Standup\\, moved[\s\S]*?END:VEVENT\r\n/, ''), '2026-12-13T00:00Z', '2026-12-30T00:00Z').events;
  assert.equal(before[1].id, events[1].id);
});

test('broken and hostile calendars are limited, and unread events are counted', () => {
  for (const text of ['', '<html>Sign in</html>', 'BEGIN:VEVENT', 'x'.repeat(100_000)]) assert.equal(parseCalendar(text), null);
  const window = ['2026-12-13T00:00Z', '2026-12-27T00:00Z'];
  const odd = list(calendar(
    event('UID:1', 'DTSTART:garbage'), event('SUMMARY:No start'), event('UID:2', 'DTSTART:20261299T000000Z'),
    event('UID:3', 'SUMMARY:Hourly', 'DTSTART:20261214T080000Z', 'RRULE:FREQ=HOURLY'),
    event('UID:4', 'SUMMARY:<img src=x>', 'DTSTART;TZID=Nowhere/Made_Up:20261214T090000', 'DTEND:19990101T000000Z', 'DESCRIPTION:a<br>b<script>x()</script>', 'URL:javascript:alert(1)', 'LOCATION:Room\; 4\\nFloor 2'),
  ), ...window);
  assert.equal(odd.unread, 4);
  assert.deepEqual(odd.events.map(({ title, description, place, url, end, start }) => [title, description, place, url, end - start]), [['<img src=x>', 'a\nb', 'Room; 4 Floor 2', undefined, 0], ['Hourly', '', '', undefined, 0]]);

  const started = performance.now();
  const many = (count, ...lines) => calendar(...Array.from({ length: count }, (_, i) => event(`UID:${i}`, ...lines)));
  for (const text of [
    many(5000, 'DTSTART:16010101T000000Z', 'RRULE:FREQ=DAILY;COUNT=99999999'),
    many(5000, 'DTSTART:16010101T000000Z', 'RRULE:FREQ=YEARLY;COUNT=9999;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=400'),
    many(5000, 'DTSTART:20261214T000000Z', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=31;BYMONTH=2'),
    many(30_000, 'DTSTART;TZID=Asia/Kolkata:20261214T000000'),
    calendar(event('UID:a', 'DTSTART:20261214T000000Z', `EXDATE:${'20261214T000000Z,'.repeat(50_000)}`, `SUMMARY:${'x'.repeat(200_000)}`)),
    `BEGIN:VCALENDAR\r\n${'BEGIN:VEVENT\r\n'.repeat(100_000)}`,
    `BEGIN:VCALENDAR\r\n${' folded\r\n'.repeat(300_000)}`,
    `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nX${';A="'.repeat(200_000)}\r\nEND:VEVENT\r\nEND:VCALENDAR`,
  ]) {
    const result = list(text, ...window);
    assert.ok(result.events.length <= 20_000 && result.events.every(({ title }) => title.length <= 300));
  }
  assert.ok(performance.now() - started < 20_000, `took ${Math.round(performance.now() - started)} ms`);
  assert.equal(list(many(5000, 'DTSTART:16010101T000000Z', 'RRULE:FREQ=DAILY;COUNT=99999999'), ...window).unread > 0, true);
});

const SECRET = 'https://calendar.example/private-9c41f/basic.ics';
const DEC = (day, time) => `DTSTART:202612${day}T${time}00Z`;
const family = calendar(
  event('UID:later', 'SUMMARY:Dentist', DEC(16, '0900'), 'DURATION:PT1H', 'LOCATION:Main Street 1', 'DESCRIPTION:Bring the card', 'ORGANIZER;CN=Bo Example:mailto:bo@example.org', 'URL:https://dentist.example/'),
  event('UID:soon', 'SUMMARY:Call', DEC(13, '1300'), 'DURATION:PT1H'),
  event('UID:past', 'SUMMARY:Past', DEC(12, '1300'), 'DURATION:PT1H'),
  event('UID:far', 'SUMMARY:Far', 'DTSTART:20270301T090000Z'),
);

test('a calendar is subscribed to, kept up to date, ordered by day, and its address stays secret', async (t) => {
  const dataDir = await tempDir(t);
  const requests = [];
  let answer = { status: 200, headers: { etag: '"1"' }, body: Buffer.from(family) };
  const fetchFn = async (url, { headers }) => {
    requests.push({ url, headers });
    if (answer instanceof Error) throw answer;
    return { url, ...(headers['If-None-Match'] && headers['If-None-Match'] === answer.headers.etag ? { ...answer, status: 304, body: Buffer.alloc(0) } : answer) };
  };
  const app = await startModule(t, { dataDir, fetchFn });
  const connected = await app.call('accounts', { type: 'calendar', ai: 'none', url: SECRET.replace('https:', 'webcal:'), label: 'Family' });
  assert.deepEqual([requests[0].url, connected.accounts[0].items, connected.accounts[0].type], [SECRET, 2, 'calendar']);
  const items = app.items();
  assert.deepEqual(items.map(({ kind, title, priority, sourceUrl, author }) => [kind, title, priority, sourceUrl, author]), [
    ['event', 'Call', 'lifted', undefined, 'Family'], ['event', 'Dentist', 'normal', 'https://dentist.example/', 'Bo Example'],
  ]);
  assert.match(items[1].body, /^Wed 16 Dec, .*\nMain Street 1\n\nBring the card$/);
  assert.deepEqual([items[1].extra.startsAt, items[1].extra.allDay, items[1].extra.place], [Date.UTC(2026, 11, 16, 9), false, 'Main Street 1']);

  // Unchanged on the server, but an event that is over leaves.
  app.clock.at = Date.UTC(2026, 11, 13, 15);
  await until(() => app.items().length === 1, 'the event that is over');
  assert.equal(requests.at(-1).headers['If-None-Match'], '"1"');

  answer = new CounterphaseError('Could not reach the site (ENOTFOUND).', 'unreachable');
  app.clock.at += 3_600_000;
  await until(async () => (await app.call('accounts')).accounts[0].state === 'waiting');
  answer = { status: 404, headers: {}, body: Buffer.alloc(0) };
  app.clock.at += 5 * 3_600_000;
  await until(async () => (await app.call('accounts')).accounts[0].state === 'attention');
  const told = JSON.stringify([await app.call('accounts'), app.status()]);
  await app.store.flush();
  const files = (await Promise.all((await fs.readdir(dataDir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => fs.readFile(path.join(entry.parentPath, entry.name), 'utf8')))).join();
  for (const text of [told, files]) assert.doesNotMatch(text, /calendar\.example|private-9c41f/);

  const refused = (body, pattern, code = 'invalid_request') => assert.rejects(app.call('accounts', { type: 'calendar', ai: 'none', ...body }), (err) => err.code === code && pattern.test(err.message) && !err.message.includes('private-9c41f'));
  const before = requests.length;
  await refused({ url: SECRET.replace('https', 'http') }, /Only calendar addresses/);
  await refused({ url: 'private-9c41f' }, /Enter the address/);
  await refused({ url: 'https://me:private-9c41f@calendar.example/' }, /user name or password/);
  assert.equal(requests.length, before);
  await refused({ url: SECRET }, /Counterphase couldn’t open this calendar/);
  answer = { status: 200, headers: {}, body: Buffer.from('<html>Sign in</html>') };
  await refused({ url: SECRET }, /did not give a calendar/);
  answer = { status: 200, headers: {}, body: Buffer.from(family), url: 'http://calendar.example/x' };
  await refused({ url: SECRET }, /without encryption/);

  await app.call('remove', { id: connected.accounts[0].id });
  assert.deepEqual([app.items(), app.credentials.secrets.size], [[], 0]);
});

test('with the learning order on, near events come first and far ones do not crowd the day', async (t) => {
  const dataDir = await tempDir(t);
  const hour = 3_600_000;
  const stamp = (at) => new Date(at).toISOString().replace(/[-:]|\.\d+/g, '');
  const now = Date.now();
  const body = Buffer.from(calendar(...[30, 5, 200].map((hours) => event(`UID:${hours}`, `SUMMARY:In ${hours}`, `DTSTART:${stamp(now + hours * hour)}`))));
  const credentials = fakeCredentials();
  const running = await startServer({ dataDir, port: 0, refreshInBackground: false, modules: [createMailModule({ credentials }), createCalendarModule({ credentials }), aiModule, {
    id: 'other',
    start: async ({ store }) => {
      await store.upsertItems('social:x', [1, 20, 100].map((hours) => ({ externalId: `${hours}`, kind: 'reading', sourceLabel: 'X', title: `Post ${hours}`, publishedAt: now - hours * hour })));
      return {};
    },
  }], fetchFn: async (url) => ({ url, status: 200, headers: {}, body }) });
  t.after(() => running.close());
  const { origin, hash } = new URL(running.url);
  const { token } = await (await fetch(`${origin}/api/session`, { method: 'POST', headers: { [SERVER_API.launchHeader]: hash.slice('#cap='.length), Origin: origin } })).json();
  const headers = { 'X-Counterphase-Token': token, Origin: origin, 'Content-Type': 'application/json' };
  const connected = await fetch(`${origin}/api/mail/accounts`, { method: 'POST', headers, body: JSON.stringify({ type: 'calendar', ai: 'none', url: SECRET }) });
  assert.equal(connected.status, 200);
  const { items } = await (await fetch(`${origin}/api/items`, { headers })).json();
  assert.deepEqual(items.map(({ title }) => title), ['Post 1', 'In 5', 'Post 20', 'In 30', 'Post 100', 'In 200']);
});

test('the page shows when an event is, and the address field hides what is typed', () => {
  const now = new Date(2026, 11, 13, 12);
  const at = (day, hour, allDay = false) => ({ kind: 'event', extra: { startsAt: new Date(2026, 11, day, hour).getTime(), endsAt: new Date(2026, 11, day, hour + 1).getTime(), allDay } });
  assert.deepEqual([at(13, 14), at(14, 9), at(16, 9), at(14, 0, true), at(13, 12)].map((item) => eventTime(item, now)), ['Today 14:00', 'Tomorrow 09:00', 'Wed 16 Dec 09:00', 'Tomorrow', 'Now']);
  assert.equal(eventTime({ kind: 'mail' }, now), '');
  const html = renderEvent({ ...at(16, 9), extra: { when: 'Wed', place: '<b>Here</b>' }, body: 'Wed\n<b>Here</b>\n\n<i>Text</i>', sourceUrl: 'javascript:alert(1)' });
  assert.match(html, /&lt;b&gt;Here&lt;\/b&gt;[\s\S]*<p>&lt;i&gt;Text&lt;\/i&gt;<\/p>/);
  assert.doesNotMatch(html, /javascript:|<b>/);
  assert.match(renderCalendarForm({}), /name="url" type="password"/);
});

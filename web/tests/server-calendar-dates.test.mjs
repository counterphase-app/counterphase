/** The dates on which calendars go wrong, read and changed. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import https from 'node:https';

import { openDav, sendOnce } from '../server/modules/calendar/dav-request.mjs';
import { changeEvent, newEvent, removeOccurrence } from '../server/modules/calendar/ics-edit.mjs';
import { listEvents, parseCalendar } from '../server/modules/calendar/ics.mjs';
import { readCivil, readWanted } from '../server/modules/calendar/wanted.mjs';
import { startCalendars, startCalendarServer, vcalendar, vevent } from './server-calendar-helpers.mjs';
import { tempDir } from './server-mail-helpers.mjs';

const LONDON = 'Europe/London';
const NEW_YORK = 'America/New_York';
const now = Date.UTC(2026, 11, 13, 12);
const civil = (text) => Date.parse(`${text}Z`);
const make = (wanted, zone = LONDON) => newEvent({ uid: 'u', zone, now, title: 'T', allDay: false, ...wanted });
const list = (text, from, to, timeZone = LONDON) => listEvents(parseCalendar(text), { from: Date.parse(from), to: Date.parse(to), timeZone }).events;
const starts = (...args) => list(...args).map(({ start }) => new Date(start).toISOString().slice(0, 16));

test('29 February, and days that do not exist', () => {
  assert.equal(readCivil('2028-02-29', { isDay: true }), Date.UTC(2028, 1, 29));
  for (const [value, isDay] of [['2027-02-29', true], ['2026-02-30', true], ['2026-13-01', true], ['2026-12-14T24:30', false], ['2026-12-14', false], ['', true], [null, true]]) assert.throws(() => readCivil(value, { isDay }), { code: 'invalid_request' }, String(value));
  const birthday = make({ allDay: true, start: civil('2028-02-29T00:00'), end: civil('2028-03-01T00:00'), repeat: 'FREQ=YEARLY' });
  assert.deepEqual(list(birthday, '2028-01-01T00:00Z', '2036-12-31T00:00Z').map(({ key }) => key), ['2028-02-29', '2032-02-29', '2036-02-29']);
  const monthly = make({ start: civil('2027-01-31T09:00'), end: civil('2027-01-31T10:00'), repeat: 'FREQ=MONTHLY' });
  assert.deepEqual(starts(monthly, '2027-01-01T00:00Z', '2027-06-01T00:00Z'), ['2027-01-31T09:00', '2027-03-31T08:00', '2027-05-31T08:00']);
});

test('a series keeps its time through both changes of the clock, and one of it can be moved or removed there', () => {
  const daily = make({ start: civil('2027-03-26T01:30'), end: civil('2027-03-26T02:30'), repeat: 'FREQ=DAILY' });
  // 01:30 does not exist on 28 March 2027 in London, and becomes 02:30 summer time.
  assert.deepEqual(starts(daily, '2027-03-26T00:00Z', '2027-03-30T00:00Z'), ['2027-03-26T01:30', '2027-03-27T01:30', '2027-03-28T01:30', '2027-03-29T00:30']);
  const key = list(daily, '2027-03-28T00:00Z', '2027-03-28T12:00Z')[0].key;
  const moved = changeEvent(daily, { key, scope: 'one', wanted: { allDay: false, start: civil('2027-03-28T10:00'), end: civil('2027-03-28T11:00') }, timeZone: LONDON, now });
  assert.deepEqual(starts(moved, '2027-03-28T00:00Z', '2027-03-29T00:00Z'), ['2027-03-28T09:00']);
  // In autumn 01:30 comes twice, and the event takes place once.
  const autumn = make({ start: civil('2027-10-30T01:30'), end: civil('2027-10-30T02:00'), repeat: 'FREQ=DAILY' });
  assert.deepEqual(starts(autumn, '2027-10-30T00:00Z', '2027-11-02T00:00Z'), ['2027-10-30T00:30', '2027-10-31T00:30', '2027-11-01T01:30']);
  const removed = removeOccurrence(autumn, { key: '2027-10-31T00:30:00.000Z', timeZone: LONDON, now });
  assert.deepEqual(starts(removed, '2027-10-30T00:00Z', '2027-11-02T00:00Z'), ['2027-10-30T00:30', '2027-11-01T01:30']);
});

test('a zone that is written with an event says the same to a program that does not know its name', () => {
  for (const [zone, year] of [[LONDON, 2026], [NEW_YORK, 2026], ['Australia/Sydney', 2027], ['Asia/Kolkata', 2026], ['America/Sao_Paulo', 2026]]) {
    const text = make({ start: Date.UTC(year, 0, 5, 9), end: Date.UTC(year, 0, 5, 10), repeat: 'FREQ=WEEKLY' }, zone);
    const unknown = text.replaceAll(zone, 'Made up zone');
    const range = [`${year}-01-01T00:00Z`, `${year + 2}-06-01T00:00Z`];
    assert.deepEqual(starts(unknown, ...range), starts(text, ...range), zone);
  }
});

test('New Year: an event over midnight, a series into the next year, and a last day that counts', () => {
  const party = make({ start: civil('2026-12-31T21:00'), end: civil('2027-01-01T02:00') });
  assert.equal(list(party, '2027-01-01T00:00Z', '2027-01-02T00:00Z').length, 1);
  const series = make({ start: civil('2026-12-28T09:00'), end: civil('2026-12-28T10:00'), repeat: 'FREQ=DAILY;UNTIL=20270102T090000Z' });
  assert.equal(starts(series, '2026-12-01T00:00Z', '2027-02-01T00:00Z').at(-1), '2027-01-02T09:00');
  const later = changeEvent(series, { key: '2026-12-31T09:00:00.000Z', scope: 'all', wanted: { allDay: false, start: civil('2026-12-31T11:00'), end: civil('2026-12-31T12:00') }, timeZone: LONDON, now });
  assert.deepEqual(starts(later, '2026-12-01T00:00Z', '2027-02-01T00:00Z').filter((one, index, all) => !index || index === all.length - 1), ['2026-12-28T11:00', '2027-01-02T11:00']);
});

test('a series keeps its exceptions when it moves, and a rule that cannot be moved is refused', () => {
  const text = vcalendar(
    vevent('UID:s', 'SUMMARY:Class', `DTSTART;TZID=${LONDON}:20261207T090000`, 'DURATION:PT1H', 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6', `EXDATE;TZID=${LONDON}:20261209T090000`),
    vevent('UID:s', 'SUMMARY:Class, late', `RECURRENCE-ID;TZID=${LONDON}:20261214T090000`, `DTSTART;TZID=${LONDON}:20261214T150000`, `DTEND;TZID=${LONDON}:20261214T160000`),
  );
  const next = changeEvent(text, { key: '2026-12-07T09:00:00.000Z', scope: 'all', wanted: { allDay: false, start: civil('2026-12-08T10:00'), end: civil('2026-12-08T11:30') }, timeZone: LONDON, now });
  assert.deepEqual(starts(next, '2026-12-01T00:00Z', '2027-01-01T00:00Z'), ['2026-12-08T10:00', '2026-12-14T15:00', '2026-12-17T10:00', '2026-12-22T10:00', '2026-12-24T10:00']);
  // Only the words of a series change when no time is given, also from the one that was moved.
  const named = changeEvent(text, { key: '2026-12-14T09:00:00.000Z', scope: 'all', wanted: { title: 'Course' }, timeZone: LONDON, now });
  assert.deepEqual(starts(named, '2026-12-01T00:00Z', '2027-01-01T00:00Z'), starts(text, '2026-12-01T00:00Z', '2027-01-01T00:00Z'));
  const monthly = make({ start: civil('2026-12-14T09:00'), end: civil('2026-12-14T10:00'), repeat: 'FREQ=MONTHLY;BYDAY=2MO' });
  const wanted = { allDay: false, start: civil('2026-12-15T09:00'), end: civil('2026-12-15T10:00') };
  assert.throws(() => changeEvent(monthly, { key: '2026-12-14T09:00:00.000Z', scope: 'all', wanted, timeZone: LONDON, now }), /rule for its days/);
});

test('a person who flies: times move with the clock, whole days stay, and a change keeps the zone of the event', async (t) => {
  const server = await startCalendarServer(t, { calendars: [{ path: 'home', name: 'Home', events: {
    call: vcalendar(vevent('UID:call', 'SUMMARY:Call', `DTSTART;TZID=${LONDON}:20261216T090000`, `DTEND;TZID=${LONDON}:20261216T100000`)),
    trip: vcalendar(vevent('UID:trip', 'SUMMARY:Trip', 'DTSTART;VALUE=DATE:20261216', 'DTEND;VALUE=DATE:20261219')),
    alarm: vcalendar(vevent('UID:alarm', 'SUMMARY:Wake up', 'DTSTART:20261216T070000')),
  } }] });
  const app = await startCalendars(t, { server });
  await app.connect();
  const look = async (zone) => Object.fromEntries((await app.range('2026-12-10T00:00Z', '2026-12-30T00:00Z', zone)).events.map(({ title, start, day, lastDay }) => [title, [new Date(start).toISOString().slice(0, 16), day, lastDay]]));
  assert.deepEqual(await look(LONDON), { Trip: ['2026-12-16T00:00', '2026-12-16', '2026-12-18'], 'Wake up': ['2026-12-16T07:00', '2026-12-16', '2026-12-16'], Call: ['2026-12-16T09:00', '2026-12-16', '2026-12-16'] });
  assert.deepEqual(await look(NEW_YORK), { Trip: ['2026-12-16T05:00', '2026-12-16', '2026-12-18'], Call: ['2026-12-16T09:00', '2026-12-16', '2026-12-16'], 'Wake up': ['2026-12-16T12:00', '2026-12-16', '2026-12-16'] });
  assert.deepEqual((await look('Pacific/Kiritimati')).Trip.slice(1), ['2026-12-16', '2026-12-18']);

  const { events } = await app.range('2026-12-10T00:00Z', '2026-12-30T00:00Z', NEW_YORK);
  const call = events.find(({ title }) => title === 'Call');
  await app.call('calendar/change', { action: 'change', calendar: call.calendar, href: call.href, key: call.key, zone: NEW_YORK, wanted: { start: '2026-12-16T11:00', end: '2026-12-16T12:00' } });
  assert.match(server.state.files.get('/cal/home/call.ics').text, /DTSTART;TZID=Europe\/London:20261216T160000/);
  const trip = events.find(({ title }) => title === 'Trip');
  await app.call('calendar/change', { action: 'change', calendar: trip.calendar, href: trip.href, key: trip.key, zone: NEW_YORK, wanted: { allDay: true, start: '2026-12-17', end: '2026-12-19' } });
  assert.match(server.state.files.get('/cal/home/trip.ics').text, /DTSTART;VALUE=DATE:20261217\r\nDTEND;VALUE=DATE:20261220/);
});

test('an event that repeats since years ago is seen a year back and two years ahead, and no further', async (t) => {
  const server = await startCalendarServer(t, { calendars: [{ path: 'home', name: 'Home', events: { b: vcalendar(vevent('UID:b', 'SUMMARY:Birthday', 'DTSTART;VALUE=DATE:19870314', 'RRULE:FREQ=YEARLY')) } }] });
  const app = await startCalendars(t, { server });
  await app.connect();
  assert.deepEqual((await app.range('2000-01-01T00:00Z', '2050-01-01T00:00Z')).events.map(({ day }) => day), ['2026-03-14', '2027-03-14', '2028-03-14']);
});

test('what a person fills in is checked', () => {
  const read = (body) => readWanted(body, { isNew: true });
  assert.deepEqual(read({ title: ' Trip ', allDay: true, start: '2026-12-31' }), { title: 'Trip', allDay: true, start: Date.UTC(2026, 11, 31), end: Date.UTC(2027, 0, 1) });
  for (const body of [null, {}, { title: 'x' }, { title: 'x', start: '2026-12-14T10:00', end: '2026-12-14T09:00' }, { title: 'x', start: '2026-12-14T10:00', alert: 3 },
    { title: 'x', start: '2026-12-14T10:00', repeat: 'FREQ=DAILY\r\nATTENDEE:x' }, { title: 'x', start: '2026-12-14T10:00', repeat: 'FREQ=SOMETIMES' }]) assert.throws(() => read(body), { code: 'invalid_request' }, JSON.stringify(body));
});

test('the real connection checks the certificate and the address', { skip: !hasOpenssl() && 'needs openssl' }, async (t) => {
  const dir = await tempDir(t);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=dav.example.org', '-addext', 'subjectAltName=DNS:dav.example.org', '-keyout', `${dir}/key`, '-out', `${dir}/cert`], { stdio: 'ignore' });
  const [key, cert] = await Promise.all([fs.readFile(`${dir}/key`, 'utf8'), fs.readFile(`${dir}/cert`, 'utf8')]);
  const seen = [];
  const server = https.createServer({ key, cert }, (request, response) => {
    seen.push(request.headers.authorization);
    if (request.url === '/away') response.writeHead(301, { Location: 'https://evil.example.net/' }).end();
    else response.writeHead(207).end('<ok/>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const lookup = (_host, options, done) => (options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4));
  const ask = (path, options) => openDav({ url: `https://dav.example.org:${port}/`, user: 'ada', password: 'invented' }, { transport: (url, request) => sendOnce(url, { ...request, lookup, ...options }) })('PROPFIND', path);
  assert.equal((await ask('/', { ca: cert, isAllowedAddress: () => true })).body, '<ok/>');
  await assert.rejects(ask('/', { isAllowedAddress: () => true }), { kind: 'temporary' });
  await assert.rejects(ask('/', { ca: cert }), { kind: 'attention' });
  await assert.rejects(ask('/away', { ca: cert, isAllowedAddress: () => true }), /somebody else/);
  for (const url of ['http://dav.example.org/', 'https://127.0.0.1/', 'https://router.local/']) await assert.rejects(openDav({ url, user: 'a', password: 'b' })('GET', '/'), { kind: 'attention' });
});

function hasOpenssl() {
  try {
    return Boolean(execFileSync('openssl', ['version']));
  } catch {
    return false;
  }
}

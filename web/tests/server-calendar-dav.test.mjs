import test from 'node:test';
import assert from 'node:assert/strict';

import { isSameProvider } from '../server/modules/calendar/dav-request.mjs';
import { startCalendars, startCalendarServer, vcalendar, vevent } from './server-calendar-helpers.mjs';

const LONDON = 'Europe/London';
const lunch = (...more) => vcalendar(vevent('UID:lunch', 'SUMMARY:Lunch with Noor', `DTSTART;TZID=${LONDON}:20261215T120000`, `DTEND;TZID=${LONDON}:20261215T130000`, 'X-OTHER-APP:stays', ...more));
const rehearsal = vcalendar(vevent('UID:reh', 'SUMMARY:Rehearsal', `DTSTART;TZID=${LONDON}:20261214T190000`, `DTEND;TZID=${LONDON}:20261214T210000`, 'RRULE:FREQ=WEEKLY;BYDAY=MO'));
const DECEMBER = ['2026-12-01T00:00Z', '2027-01-01T00:00Z'];

async function open(t, options = {}) {
  const server = await startCalendarServer(t, {
    calendars: [
      { path: 'home', name: 'Home', color: '#34c759ff', events: { lunch: lunch(), rehearsal } },
      { path: 'team', name: 'Team', readOnly: true, events: { old: vcalendar(vevent('UID:old', 'SUMMARY:Long ago', 'DTSTART:20200101T090000Z')) } },
      { path: 'tasks', name: 'Tasks', kind: 'VTODO' },
    ], ...options,
  });
  const app = await startCalendars(t, { server });
  await app.connect();
  return { server, app, list: async (...range) => (await app.range(...(range.length ? range : DECEMBER))).events, find: async (title) => (await app.range(...DECEMBER)).events.find((event) => event.title === title) };
}
const at = ({ title, start }) => `${title} ${new Date(start).toISOString().slice(0, 16)}`;
const change = (event, action, more = {}) => ({ action, calendar: event.calendar, href: event.href, key: event.key, zone: LONDON, ...more });

test('calendars of a server are found with their rights, and only what changed is read again', async (t) => {
  const { server, app, list } = await open(t);
  const { calendars } = await app.range(...DECEMBER);
  assert.deepEqual(calendars.map(({ name, canWrite, kind, isShown }) => [name, canWrite, kind, isShown]), [['Home', true, 'dav', true], ['Team', false, 'dav', true]]);
  assert.deepEqual((await list()).map(at), ['Rehearsal 2026-12-14T19:00', 'Lunch with Noor 2026-12-15T12:00', 'Rehearsal 2026-12-21T19:00', 'Rehearsal 2026-12-28T19:00']);
  assert.deepEqual(app.items().map(({ title, sourceLabel }) => [title, sourceLabel]), [['Rehearsal', 'Home'], ['Lunch with Noor', 'Home'], ['Rehearsal', 'Home']], 'two weeks of it are items');

  server.put('home', 'new', vcalendar(vevent('UID:new', 'SUMMARY:Dentist', 'DTSTART:20261216T100000Z')));
  server.state.files.delete('/cal/home/lunch.ics');
  server.state.log.length = 0;
  await app.call('calendar/check', {});
  for (let i = 0; i < 200 && !(await list()).some(({ title }) => title === 'Dentist'); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual([...new Set((await list()).map(({ title }) => title))], ['Rehearsal', 'Dentist']);
  assert.equal(server.state.log.filter((line) => line === 'REPORT /cal/home/').length, 2, 'one list, and one request for the new event');
});

test('the password goes only to the same provider, and is not in any answer', async (t) => {
  assert.equal(isSameProvider('caldav.icloud.com', 'p42-caldav.icloud.com'), true);
  for (const [from, to] of [['caldav.icloud.com', 'icloud.com.evil.example'], ['dav.firm.co.uk', 'evil.co.uk'], ['firm.co.uk', 'evil.co.uk'], ['example.org', 'evil.org'], ['a.example.org', 'notexample.org']]) assert.equal(isSameProvider(from, to), false, `${from} to ${to}`);
  const { app } = await open(t);
  assert.doesNotMatch(JSON.stringify([await app.call('calendar/accounts'), await app.range(...DECEMBER), app.started.status(app.doors.person)]), /invented-7421/);
  await assert.rejects(app.call('calendar/accounts', { kind: 'dav', ai: 'none', url: 'caldav.example.org', user: 'ada', password: 'wrong' }), /did not accept/);
});

test('a new event is written once, with the usual alert, and Undo takes it away', async (t) => {
  const { server, app, find } = await open(t);
  const result = await app.call('calendar/change', { action: 'add', zone: LONDON, wanted: { title: 'Dinner; with, Noor', start: '2026-12-18T19:30', place: 'Café\\One\nBEGIN:VEVENT' } });
  assert.equal(result.state, 'done');
  const event = await find('Dinner; with, Noor');
  assert.equal(at(event), 'Dinner; with, Noor 2026-12-18T19:30');
  assert.deepEqual([event.end - event.start, event.alert, event.place], [3_600_000, 10, 'Café\\One BEGIN:VEVENT']);
  assert.equal(server.state.files.size, 4);
  await app.call('calendar/undo', { id: result.id });
  assert.equal(await find('Dinner; with, Noor'), undefined);
  assert.equal(server.state.files.size, 3);
  await assert.rejects(app.call('calendar/undo', { id: result.id }), /no longer be undone/);
});

test('a change of an event is in “Recently changed”, can be undone after a restart, and goes with its account', async (t) => {
  const { server, app, find } = await open(t);
  const rows = (from) => from.doors.person.listChanges().map(({ label, title, undone }) => [label, title, Boolean(undone)]);
  await app.call('calendar/change', change(await find('Lunch with Noor'), 'change', { wanted: { title: 'Lunch' } }));
  const removed = await app.call('calendar/change', change(await find('Lunch'), 'remove'));
  assert.deepEqual(rows(app), [['Deleted an event', 'Lunch', false], ['Changed an event', 'Lunch with Noor', false]]);
  await app.stop();
  const again = await startCalendars(t, { server, dataDir: app.dataDir, credentials: app.credentials, clock: app.clock });
  await again.call('calendar/undo', { id: removed.id });
  assert.deepEqual(rows(again).map(([, , isUndone]) => isUndone), [true, false]);
  assert.equal(server.state.files.size, 3);
  const { accounts: [{ id }] } = await again.call('calendar/accounts');
  await again.call('calendar/remove', { id });
  assert.deepEqual(rows(again), []);
});

test('changing and removing one of a series or all of it, with Undo', async (t) => {
  const { server, app, list } = await open(t);
  const titles = async () => (await list()).filter(({ title }) => title !== 'Lunch with Noor').map(at);
  const before = await titles();
  const [, second] = (await list()).filter(({ title }) => title === 'Rehearsal');
  const moved = await app.call('calendar/change', change(second, 'change', { scope: 'one', wanted: { title: 'Dress rehearsal', start: '2026-12-22T18:00', end: '2026-12-22T20:00' } }));
  assert.deepEqual(await titles(), ['Rehearsal 2026-12-14T19:00', 'Dress rehearsal 2026-12-22T18:00', 'Rehearsal 2026-12-28T19:00']);
  await app.call('calendar/undo', { id: moved.id });
  assert.deepEqual(await titles(), before);

  const one = await app.call('calendar/change', change(second, 'remove', { scope: 'one' }));
  assert.deepEqual(await titles(), [before[0], before[2]]);
  await app.call('calendar/undo', { id: one.id });
  await app.call('calendar/change', change(second, 'change', { scope: 'all', wanted: { start: '2026-12-22T18:00', end: '2026-12-22T20:00' } }));
  assert.deepEqual(await titles(), ['Rehearsal 2026-12-15T18:00', 'Rehearsal 2026-12-22T18:00', 'Rehearsal 2026-12-29T18:00']);
  const [first] = (await list()).filter(({ title }) => title === 'Rehearsal');
  const all = await app.call('calendar/change', change(first, 'remove', { scope: 'all' }));
  assert.deepEqual(await titles(), []);
  await app.call('calendar/undo', { id: all.id });
  assert.equal((await titles()).length, 3);
  assert.equal(server.state.files.size, 3);
  await assert.rejects(app.call('calendar/change', change(first, 'remove')), /this event or the whole series/i);
});

test('an event that somebody else changed first is never overwritten', async (t) => {
  const { server, app, find } = await open(t);
  const event = await find('Lunch with Noor');
  server.put('home', 'lunch', lunch('LOCATION:Moved by phone'));
  await assert.rejects(app.call('calendar/change', change(event, 'change', { wanted: { title: 'Lunch' } })), /changed somewhere else/);
  assert.equal((await find('Lunch with Noor')).place, 'Moved by phone');
  assert.equal(app.store.readRecords('calendar_changes') && Object.keys(app.store.readRecords('calendar_changes')).length, 0);
  const done = await app.call('calendar/change', change(event, 'change', { wanted: { title: 'Lunch' } }));
  assert.match(server.state.files.get('/cal/home/lunch.ics').text, /X-OTHER-APP:stays/);
  server.put('home', 'lunch', lunch('LOCATION:Again'));
  await assert.rejects(app.call('calendar/undo', { id: done.id }), /changed somewhere else/);
});

test('a lost connection never makes an event twice and never loses it, also after a restart', async (t) => {
  const { server, app, find } = await open(t);
  const add = (title) => app.call('calendar/change', { action: 'add', zone: LONDON, wanted: { title, start: '2026-12-17T10:00' } });
  const count = (title) => server.texts().filter((text) => text.includes(`SUMMARY:${title}`)).length;

  server.state.lose = 1;
  assert.equal((await add('Arrived')).state, 'waiting');
  assert.ok(await find('Arrived'), 'it shows at once');
  assert.equal(count('Arrived'), 1);
  server.state.isDown = true;
  const waiting = await add('Not arrived');
  assert.equal(waiting.state, 'waiting');
  await assert.rejects(app.call('calendar/undo', { id: waiting.id }), /cannot be undone yet/);
  assert.deepEqual((await app.range(...DECEMBER)).waiting.map(({ title }) => title), ['Arrived', 'Not arrived']);
  await app.stop();

  server.state.isDown = false;
  const clock = { at: app.clock.at + 5 * 60_000 };
  const again = await startCalendars(t, { server, dataDir: app.dataDir, credentials: app.credentials, clock, tickMs: 5 });
  const isEmpty = async () => (await again.range(...DECEMBER)).waiting.length === 0;
  for (let i = 0; i < 300 && !(await isEmpty()); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(await isEmpty());
  assert.deepEqual([count('Arrived'), count('Not arrived')], [1, 1]);
  assert.equal((await again.range(...DECEMBER)).events.filter(({ title }) => title.includes('rrived')).length, 2);

  // The same for a change and a removal of which the answer was lost.
  const event = (await again.range(...DECEMBER)).events.find(({ title }) => title === 'Arrived');
  server.state.lose = 1;
  assert.equal((await again.call('calendar/change', change(event, 'remove'))).state, 'waiting');
  clock.at += 5 * 60_000;
  for (let i = 0; i < 300 && !(await isEmpty()); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual([count('Arrived'), (await again.range(...DECEMBER)).waiting], [0, []]);
});

test('a waiting change that meets another one is not sent, and the person hears of it', async (t) => {
  const { server, app, find } = await open(t);
  const event = await find('Lunch with Noor');
  server.state.drop = 1;
  assert.equal((await app.call('calendar/change', change(event, 'change', { wanted: { title: 'Mine' } }))).state, 'waiting');
  await assert.rejects(app.call('calendar/change', change(event, 'change', { wanted: { title: 'Twice' } })), /still on its way/);
  server.put('home', 'lunch', lunch('LOCATION:Theirs'));
  await app.stop();
  const again = await startCalendars(t, { server, dataDir: app.dataDir, credentials: app.credentials, clock: { at: app.clock.at + 5 * 60_000 }, tickMs: 5 });
  const look = () => again.range(...DECEMBER);
  for (let i = 0; i < 300 && !(await look()).waiting[0]?.failed; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  const { waiting: [failed], events } = await look();
  assert.match(failed.failed, /changed somewhere else/);
  assert.equal(events.find(({ title }) => title === 'Lunch with Noor').place, 'Theirs');
  const needs = (door) => again.started.needs({ door, items: [], checks: [], at: again.clock.at });
  const [need] = needs(again.doors.person);
  assert.deepEqual([need.title, need.detail, need.actions[0].path, need.actions[0].body], ['Lunch with Noor', failed.failed, '/api/calendar/dismiss', { id: failed.id }]);
  assert.deepEqual(needs(again.doors.agents), []);
  await again.call('calendar/dismiss', { id: failed.id });
  assert.deepEqual(needs(again.doors.person), []);
  assert.deepEqual((await look()).waiting, []);
});

test('what can only be read says why, also an event with guests, a file and a web calendar', async (t) => {
  const { server, app, list } = await open(t);
  const [old] = await list('2019-01-01T00:00Z', '2027-01-01T00:00Z').then((events) => events.filter(({ title }) => title === 'Long ago'));
  assert.equal(old, undefined, 'older than a year');
  server.put('team', 'x', vcalendar(vevent('UID:x', 'SUMMARY:Team day', 'DTSTART;VALUE=DATE:20261218')));
  server.put('home', 'g', vcalendar(vevent('UID:g', 'SUMMARY:Invited', 'DTSTART:20261218T100000Z', 'ATTENDEE;CN=Noor:mailto:noor@example.org')));
  const text = vcalendar(vevent('UID:f', 'SUMMARY:From a file', 'DTSTART;VALUE=DATE:20261220'));
  await app.call('calendar/accounts', { ai: 'none', text, name: 'School.ics' });
  await app.call('calendar/check', {});
  for (let i = 0; i < 300 && (await list()).length < 7; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  const events = await list();
  const reason = async (title) => app.call('calendar/change', change(events.find((event) => event.title === title), 'remove')).catch((err) => err.message);
  assert.match(await reason('Team day'), /read this calendar, but not change/);
  assert.match(await reason('Invited'), /Other people are invited/);
  assert.match(await reason('From a file'), /comes from a file/);
  assert.equal(events.find(({ title }) => title === 'Team day').day, '2026-12-18');
  assert.doesNotMatch(JSON.stringify([...app.credentials.secrets]), /From a file/);
  await assert.rejects(app.call('calendar/accounts', { ai: 'none', text: 'hello', name: 'x.ics' }), /not a calendar/);
});

test('a calendar that is hidden leaves the page and the Brief at once, and new events go where the person chose', async (t) => {
  const { app, list } = await open(t);
  const { calendars } = await app.range(...DECEMBER);
  const home = calendars.find(({ name }) => name === 'Home').id;
  assert.ok(app.items().length > 0);
  await app.call('calendar/settings', { hide: home });
  assert.deepEqual([await list(), app.items()], [[], []]);
  await app.call('calendar/settings', { show: home });
  assert.ok((await list()).length > 0 && app.items().length > 0);
  await app.call('calendar/settings', { tone: { calendar: home, tone: 'coral' }, alert: null, weekStart: 'sunday', newIn: home });
  const status = app.started.status(app.doors.person).calendar;
  assert.deepEqual([status.calendars[0].tone, status.settings.alert, status.settings.weekStart, status.settings.newIn], ['coral', null, 'sunday', home]);
  for (const body of [{}, { alert: 7 }, { newIn: calendars.find(({ name }) => name === 'Team').id }, { hide: 'x' }, { other: 1 }]) await assert.rejects(app.call('calendar/settings', body), /does not exist/);
});

test('agents get no calendar before the yes of the person, and never the routes of the page', async (t) => {
  const { app } = await open(t);
  for (const route of ['range', 'settings', 'change', 'undo', 'dismiss']) await assert.rejects(app.call(`calendar/${route}`, {}, 'agent'), { code: 'not_allowed' });
  assert.deepEqual(app.doors.agents.listItems([]), []);
  const { calendar } = app.started.status(app.doors.agents);
  assert.deepEqual(calendar, { accounts: 0, needAttention: 0 });
});

test('an event added from an item links back to it, only to items that are there, and the link survives a restart', async (t) => {
  const { server, app, find } = await open(t);
  const [from] = app.items();
  await app.call('calendar/change', { action: 'add', zone: LONDON, wanted: { title: 'Choir concert', start: '2026-12-19T19:00' }, items: [from.id, 'no-such-item', 42] });
  assert.deepEqual((await find('Choir concert')).items, [from.id]);
  // Without items, nothing is linked.
  await app.call('calendar/change', { action: 'add', zone: LONDON, wanted: { title: 'Plain', start: '2026-12-19T09:00' } });
  assert.equal((await find('Plain')).items, undefined);
  await app.stop();
  const again = await startCalendars(t, { server, dataDir: app.dataDir, credentials: app.credentials, clock: app.clock });
  await again.connect();
  assert.deepEqual((await again.range(...DECEMBER)).events.find((event) => event.title === 'Choir concert')?.items, [from.id]);
});

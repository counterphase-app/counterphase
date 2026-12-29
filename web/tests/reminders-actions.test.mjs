/** A reminder with a time, where new ones go, and what can be done to one, wherever it lives. Todoist is a stand-in. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { plannedOf } from '../src/places/calendar/card.js';
import { guessKind, readPlainWords } from '../src/places/calendar/plainWords.js';
import { overdueIds, toNextWeek, toToday } from '../src/places/reminders/record.js';
import { dayFrom, openCalendarServer, ZONE } from './calendar-page-helpers.mjs';
import { PRETEND_TOKEN, startTodoist } from './task-apps-standins.mjs';

/** Wednesday 23 December 2026, 10:00 on the clock. */
const NOW = Date.parse('2026-12-23T10:00:00Z');
const EXAMPLES = [
  ['remind me to water the plants at 2pm', 'reminder', '2026-12-23', '14:00'],
  ['call the dentist tomorrow 9:00', 'reminder', '2026-12-24', '09:00'],
  ['renew the passport', 'reminder', null, null],
  ['buy wrapping paper today', 'reminder', '2026-12-23', null],
  ['pay the window cleaner Friday', 'reminder', '2026-12-25', null],
  ['Dentist Friday 14:00', 'event', '2026-12-25', '14:00'],
  ['lunch with Sam 1pm', 'event', '2026-12-23', '13:00'],
  ['Choir rehearsal at the Old Hall Monday 19:30', 'event', '2026-12-28', '19:30'],
  ['library books back', 'reminder', null, null],
  ['Book club tomorrow 19:00', 'event', '2026-12-24', '19:00'],
];

test('the guess between an event and a reminder, without a model', () => {
  for (const [line, kind, day, time] of EXAMPLES) {
    const meaning = readPlainWords(line, { now: NOW });
    assert.deepEqual([guessKind(line, meaning), meaning.day, meaning.time], [kind, day, time], line);
  }
});

test('the switch wins over the guess, and an event needs a calendar that takes it', () => {
  const state = { calendar: { calendars: [{ id: 'work', name: 'Work', canWrite: true }], settings: { newIn: null } } };
  const card = (text, more = {}) => ({ text, meaning: readPlainWords(text, { now: NOW }), ...more });
  assert.equal(plannedOf(state, card('lunch with Sam 1pm')).kind, 'event');
  const flipped = plannedOf(state, card('lunch with Sam 1pm', { chosenKind: 'reminder' }));
  assert.deepEqual([flipped.kind, flipped.time, flipped.endTime], ['reminder', '13:00', undefined]);
  assert.equal(plannedOf(state, card('renew the passport', { chosenKind: 'event' })).kind, 'event');
  assert.equal(plannedOf(state, card('remind me at 2pm')).title, 'Reminder');
  const none = plannedOf({ calendar: { calendars: [], settings: {} } }, card('lunch with Sam 1pm'));
  assert.deepEqual([none.kind, none.isWithoutHome], ['reminder', true]);
});

test('"Today" keeps only a time still to come, "Next week" is its Monday, and a repeating outside one is not moved with the rest', () => {
  const at = new Date(2026, 11, 23, 10, 0).getTime();
  assert.deepEqual(toToday({ time: '14:00' }, at), { day: '2026-12-23', time: '14:00' });
  assert.deepEqual(toToday({ time: '09:00' }, at), { day: '2026-12-23', time: null });
  assert.deepEqual(toNextWeek({ time: null }, at), { day: '2026-12-28', time: null });
  assert.deepEqual(overdueIds({
    reminders: { lists: [{ name: 'Away', isShown: false }], open: [{ id: 'a', isOverdue: true, list: 'Reminders' }, { id: 'b', isOverdue: true, list: 'Away' }, { id: 'c', list: 'Reminders' }] },
    taskApps: { tasks: [{ id: 'todoist:1', isOverdue: true }, { id: 'todoist:2', isOverdue: true, recurring: true }] },
  }), ['a', 'todoist:1']);
});

test('a new reminder goes where the person chose, and Todoist takes every change and its Undo', async (t) => {
  const todoist = await startTodoist(t, { tasks: [{ id: 't1', content: 'Order bulbs', due: { date: dayFrom(-2) } }] });
  const app = await openCalendarServer(t, { hasAccount: false, hasReminders: false, modules: [todoist.module] });
  const status = async () => (await app.person('/api/task-apps/status')).body;
  assert.equal((await status()).newIn.provider, 'counterphase');
  await app.post('task-apps/todoist/connect', { token: PRETEND_TOKEN, zone: ZONE });
  assert.deepEqual((({ provider, list, isChosen }) => [provider, list, isChosen])((await status()).newIn), ['todoist', 'Inbox', false]);

  const added = await app.post('reminders/add', { title: 'Post the card', time: '23:58', zone: ZONE });
  assert.deepEqual([added.external, added.where.label], [true, 'Todoist']);
  assert.match(todoist.tasks.find((one) => one.content === 'Post the card').due.date, /T\d\d:\d\d:00(?:\.000)?Z$/, 'a time goes with its date');
  const weekly = await app.post('reminders/add', { title: 'Bins out', day: dayFrom(1), repeat: 'FREQ=WEEKLY', zone: ZONE });
  assert.equal(weekly.where.provider, 'counterphase', 'only Counterphase keeps a repeat');

  const task = async (id) => (await status()).tasks.find((one) => one.id === id);
  const moved = await app.post('task-apps/change', { id: 'todoist:t1', dueDay: dayFrom(1), dueTime: '09:15', title: 'Order spring bulbs', zone: ZONE });
  assert.deepEqual([(await task('todoist:t1')).dueDay, (await task('todoist:t1')).dueTime, todoist.tasks[0].content], [dayFrom(1), '09:15', 'Order spring bulbs']);
  await app.post('task-apps/undo', { id: moved.undo });
  assert.deepEqual([(await task('todoist:t1')).dueDay, (await task('todoist:t1')).dueTime, todoist.tasks[0].content], [dayFrom(-2), null, 'Order bulbs']);

  const done = await app.post('task-apps/complete', { id: 'todoist:t1' });
  assert.equal(await task('todoist:t1'), undefined);
  await app.post('task-apps/undo', { id: done.undo });
  assert.equal((await task('todoist:t1')).title, 'Order bulbs');
  assert.equal((await app.person('/api/task-apps/undo', { id: done.undo })).status, 409, 'once');

  todoist.fails = true;
  assert.notEqual((await app.person('/api/task-apps/change', { id: 'todoist:t1', dueDay: dayFrom(2), zone: ZONE })).status, 200);
  assert.equal((await task('todoist:t1')).dueDay, dayFrom(-2), 'nothing changes here when the app refuses');
  todoist.fails = false;
  await app.post('task-apps/remove', { id: 'todoist:t1' });
  assert.equal(todoist.sent.at(-1).method, 'DELETE');
  assert.equal(await task('todoist:t1'), undefined);

  await app.post('task-apps/new-in', { provider: 'counterphase' });
  assert.equal((await app.post('reminders/add', { title: 'Stay here', zone: ZONE })).where.provider, 'counterphase');
  await app.post('task-apps/new-in', { provider: 'todoist', listId: 'p-garden' });
  assert.equal((await status()).newIn.list, 'Garden');
  assert.equal((await app.person('/api/task-apps/new-in', { provider: 'apple-reminders' })).status, 409, 'only a connected one');
});

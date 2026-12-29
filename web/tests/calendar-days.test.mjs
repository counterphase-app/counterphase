/** What the page makes of days, hours and alerts, on a computer in London. */
process.env.TZ = 'Europe/London';
import assert from 'node:assert/strict';
import test from 'node:test';

import { agendaOf } from '../src/places/calendar/agenda.js';
import { addDays, addMonths, civil, daysBetween, firstWeekday, momentOf, shortDay, startOfWeek, weeksOfMonth } from '../src/places/calendar/days.js';
import { dayOf, describeFree, entriesOf, hoursOf, knowsFree, layOut } from '../src/places/calendar/entries.js';
import { renderWeekList } from '../src/places/calendar/grid.js';
import { renderUpcoming } from '../src/places/calendar/upcoming.js';
import { noticesNow } from '../src/places/calendar/notices.js';

const at = (text) => Date.parse(text);
const event = (id, start, end, more = {}) => ({ id, calendar: 'c', title: id, start: at(start), end: at(end), allDay: false, ...more });
const stateWith = (events, reminders = null) => ({ calendar: { events, calendars: [{ id: 'c', tone: 'mail' }] }, reminders });

test('days go on over 29 February, New Year and the nights that the clocks change', () => {
  assert.deepEqual([addDays('2028-02-28', 1), addDays('2028-02-29', 1), addDays('2027-02-28', 1), addDays('2026-12-31', 1)], ['2028-02-29', '2028-03-01', '2027-03-01', '2027-01-01']);
  assert.deepEqual([addDays('2027-03-27', 1), addDays('2027-03-28', 1), addDays('2026-10-25', 1)], ['2027-03-28', '2027-03-29', '2026-10-26']);
  assert.deepEqual([addMonths('2028-01-31', 1), addMonths('2027-01-31', 1), addMonths('2026-12-31', 2), addMonths('2028-02-29', 12)], ['2028-02-29', '2027-02-28', '2027-02-28', '2029-02-28']);
  assert.equal(daysBetween('2027-03-27', '2027-03-29'), 2);
  assert.deepEqual([startOfWeek('2027-01-01', 1), startOfWeek('2027-01-01', 0)], ['2026-12-28', '2026-12-27']);
  const february = weeksOfMonth('2027-02-10', 1);
  assert.deepEqual([february[0], february.at(-1), february.length], ['2027-02-01', '2027-02-28', 28]);
  assert.deepEqual([shortDay('2027-01-01', '2026-12-31'), shortDay('2027-01-12', '2026-12-31')], ['Tomorrow', 'Tue, 12 Jan 2027']);
  assert.deepEqual([firstWeekday('monday'), firstWeekday('sunday'), firstWeekday('auto', 'en-US'), firstWeekday('auto', 'en-GB')], [1, 0, 0, 1]);
});

test('an hour keeps its place on the day that has 23 or 25 of them', () => {
  for (const day of ['2027-03-28', '2026-10-25', '2026-12-14']) {
    assert.deepEqual(civil(momentOf(day, 9 * 60)), { day, minute: 540 }, day);
    assert.equal(civil(momentOf(day)).minute, 0);
  }
  const [entry] = entriesOf(stateWith([event('Walk', '2027-03-28T09:00+01:00', '2027-03-28T10:30+01:00')]));
  assert.deepEqual([entry.day, entry.from, entry.to, hoursOf(entry)], ['2027-03-28', 540, 630, '09:00 to 10:30']);
});

test('an event until midnight is of one day, and a party into the new year of two', () => {
  const entries = entriesOf(stateWith([event('Party', '2026-12-31T21:00Z', '2027-01-01T02:00Z'), event('Dinner', '2026-12-31T19:00Z', '2027-01-01T00:00Z')]));
  assert.deepEqual(entries.map(({ title, day, lastDay, from, to }) => [title, day, lastDay, from, to]), [['Dinner', '2026-12-31', '2026-12-31', 1140, 1440], ['Party', '2026-12-31', '2027-01-01', 1260, 120]]);
});

test('what is late stands on today, and free time is between the events', () => {
  const late = { id: 'r', title: 'Late', list: 'Reminders', day: '2026-12-10', isOverdue: true };
  const state = stateWith([event('One', '2026-12-14T10:00Z', '2026-12-14T11:00Z')], { open: [late], done: [], lists: [{ name: 'Reminders', isShown: true }] });
  const { any, timed } = dayOf(state, '2026-12-14', '2026-12-14');
  assert.deepEqual([any.map(({ title }) => title), timed.map(({ title }) => title)], [['Late'], ['One']]);
  assert.equal(describeFree(timed, any, '2026-12-14'), 'Free after 11:00');
  assert.deepEqual(dayOf(state, '2026-12-15', '2026-12-14').any, []);
  assert.deepEqual(layOut([{ from: 0, to: 60 }, { from: 30, to: 90 }, { from: 60, to: 120 }, { from: 200, to: 210 }]), [{ lane: 0, lanes: 2 }, { lane: 1, lanes: 2 }, { lane: 0, lanes: 2 }, { lane: 0, lanes: 1 }]);
});

test('a notification comes at its time, not for what was missed, and says when the event is', () => {
  const now = at('2026-12-31T23:55:00Z');
  const events = [
    event('Fireworks', '2027-01-01T00:05Z', '2027-01-01T01:00Z', { alert: 10, place: 'Harbour' }),
    event('Sooner', '2027-01-01T00:20Z', '2027-01-01T01:00Z', { alert: 10 }), event('Missed', '2026-12-31T23:40Z', '2027-01-01T01:00Z', { alert: 10 }),
    event('Silent', '2026-12-31T23:55Z', '2027-01-01T01:00Z'), event('Whole day', '2026-12-31T23:55Z', '2027-01-01T01:00Z', { alert: 0, allDay: true }),
  ];
  const reminders = [{ id: 'a', title: 'Call', hasTime: true, dueAt: now - 60_000, note: 'First line\nSecond' }, { id: 'b', title: 'Some day', hasTime: false, dueAt: now }];
  assert.deepEqual(noticesNow({ events, reminders, now }).map(({ title, body }) => [title, body]), [['Fireworks', 'Friday at 00:05, Harbour'], ['Call', 'First line']]);
});

test('without a calendar nothing is said about being free, in any view', () => {
  const day = civil(Date.now()).day;
  const reminders = { open: [{ id: 'r', title: 'Call Ada', list: 'Reminders', day }], done: [], lists: [{ name: 'Reminders', isShown: true }] };
  const show = (calendars) => {
    const state = { calendar: { events: [], calendars, day, view: 'upcoming', settings: {}, waiting: [] }, reminders, items: [], server: {} };
    return renderUpcoming(state, { first: 1 }) + renderWeekList(state, [day, addDays(day, 1)]);
  };
  assert.match(show([{ id: 'c', tone: 'mail' }]), /Free all day/);
  for (const none of [[], [{ id: 'c', tone: 'mail', isShown: false }]]) {
    assert.equal(knowsFree({ calendar: { calendars: none } }), false);
    assert.doesNotMatch(show(none), /\bfree\b(?!")/i);
    assert.match(show(none), /Call Ada/);
  }
});

test('Agenda keeps a continuing event once and shows only active reminders from visible lists', () => {
  const today = '2026-12-18';
  const reminder = (id, day, more = {}) => ({ id, title: id, day, list: 'Reminders', ...more });
  const state = stateWith([
    event('Earlier', '2026-12-17T10:00Z', '2026-12-17T11:00Z'),
    event('Continuing', '2026-12-17T10:00Z', '2026-12-19T11:00Z'),
    event('Tomorrow', '2026-12-19T10:00Z', '2026-12-19T11:00Z'),
  ], {
    open: [
      reminder('Late', '2026-12-17', { isOverdue: true }),
      reminder('Timed', today, { hasTime: true, dueAt: at('2026-12-18T14:00Z') }),
      reminder('Any time', today),
      reminder('Hidden', today, { list: 'Hidden' }),
      reminder('Undated', null),
    ],
    done: [reminder('Completed', today, { doneAt: at('2026-12-18T13:00Z') })],
    lists: [{ name: 'Reminders', isShown: true }, { name: 'Hidden', isShown: false }],
  });
  state.calendar.day = today;
  state.server = { tracking: { cards: [{ id: 'delivery', title: 'Parcel', tracker: { kind: 'delivery', eta: today } }] } };
  const { current, overdue, upcoming, undated, spans } = agendaOf(state, today);
  const ids = (entries) => entries.map(({ id }) => id);
  assert.deepEqual(ids(spans), ['Continuing']);
  assert.deepEqual(ids(current), ['Any time', 'Timed']);
  assert.deepEqual(ids(overdue), ['Late']);
  assert.deepEqual(upcoming.map(([day, entries]) => [day, ids(entries)]), [['2026-12-19', ['Tomorrow']]]);
  assert.deepEqual(ids(undated), ['Undated']);
});

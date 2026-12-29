import test from 'node:test';
import assert from 'node:assert/strict';

import { readAnswer } from '../server/modules/calendar/understand.mjs';
import { describeDue, dueAt, isOverdue, nextWhen } from '../server/modules/reminders/due.mjs';
import { createRemindersModule } from '../server/modules/reminders/index.mjs';
import { startCalendars } from './server-calendar-helpers.mjs';

const LONDON = 'Europe/London';
const DAY = 86_400_000;
const at = (text) => Date.parse(text);
/** Sunday 13 December 2026, 12:00. */
async function open(t, options = {}) {
  const app = await startCalendars(t, { modules: [createRemindersModule({ tickMs: 5 })], clock: { at: at('2026-12-13T12:00Z') }, ...options });
  const say = (route, body, by) => app.call(`reminders/${route}`, { zone: LONDON, ...body }, by);
  const state = () => app.started.status(app.doors.person).reminders;
  return { ...app, say, state, titles: () => state().open.map(({ title, due }) => (due ? `${title}: ${due}` : title)) };
}
/** The host does not ask for `needs` yet on this branch, so the module is started by hand for it. */
async function openAlone(t, options) {
  let running;
  const inner = createRemindersModule({ tickMs: 5 });
  const spy = { id: 'reminders', start: async (ctx) => (running = await inner.start(ctx)) };
  const app = await open(t, { modules: [spy], ...options });
  return { ...app, needs: (door) => running.needs({ door, items: [], checks: [], at: app.clock.at }) };
}

test('a reminder is added, changed, ticked off, taken back and removed, and stays after a restart', async (t) => {
  const app = await open(t);
  const { id } = await app.say('add', { title: ' Pay the rent ', note: 'By bank', day: '2026-12-14', time: '09:00' });
  await app.say('add', { title: 'Buy paint', list: 'Home' });
  assert.deepEqual(app.titles(), ['Pay the rent: Due tomorrow at 09:00', 'Buy paint']);
  assert.deepEqual(app.state().lists.map(({ name }) => name), ['Reminders', 'Home']);
  await app.say('change', { id, title: 'Pay rent', day: '2026-12-15' });
  assert.deepEqual([app.titles()[0], app.state().open[0].note], ['Pay rent: Due on Tuesday 15 December', 'By bank']);
  const { undo } = await app.say('done', { id });
  assert.deepEqual([app.titles(), app.state().done.map(({ title }) => title)], [['Buy paint'], ['Pay rent']]);
  await app.say('undo', { id: undo });
  assert.equal(app.titles().length, 2);
  await app.say('done', { id });
  await app.say('done', { id, done: false });
  assert.equal(app.titles().length, 2);
  const removed = await app.say('remove', { id });
  assert.equal(app.titles().length, 1);
  await app.say('undo', { id: removed.undo });
  await assert.rejects(app.say('undo', { id: removed.undo }), /no longer be undone/);
  for (const [route, body] of [['add', {}], ['add', { title: 'x', day: '2026-02-30' }], ['add', { title: 'x', day: '2026-12-14', time: '9' }], ['add', { title: 'x', repeat: 'x' }], ['change', { id: 'x' }], ['done', {}], ['snooze', { id, to: {} }], ['add', { title: 'x', items: ['src-nothing'] }]]) {
    await assert.rejects(app.say(route, body), { name: 'CounterphaseError' }, `${route} ${JSON.stringify(body)}`);
  }
  await app.stop();
  const again = await open(t, { dataDir: app.dataDir });
  assert.deepEqual(again.titles(), ['Pay rent: Due on Tuesday 15 December', 'Buy paint']);
});

test('what is due asks for the person until it is done, also days later', async (t) => {
  const app = await openAlone(t);
  const { id } = await app.say('add', { title: 'Ring the plumber', day: '2026-12-13', time: '14:00' });
  await app.say('add', { title: 'Some day' });
  await app.say('add', { title: 'Bins out', day: '2026-12-13' });
  const lines = () => app.needs(app.doors.person).map(({ title, detail, dueAt: due }) => [title, detail, due <= app.clock.at]);
  assert.deepEqual(lines(), [['Bins out', 'Due today', true]]);
  app.clock.at = at('2026-12-13T14:00Z');
  assert.deepEqual(lines(), [['Bins out', 'Due today', true], ['Ring the plumber', 'Was due at 14:00', true]]);
  app.clock.at += 3 * DAY;
  assert.deepEqual(lines().map(([, detail]) => detail), ['Was due on Sunday', 'Was due on Sunday']);
  const [, line] = app.needs(app.doors.person);
  assert.deepEqual([line.kind, line.actions.map(({ label, path }) => [label, path])], ['reminder', [['Done', '/api/reminders/done'], ['Tomorrow', '/api/reminders/snooze']]]);
  await app.call('reminders/snooze', line.actions[1].body);
  assert.deepEqual(app.state().open.find((one) => one.id === id).due, 'Due tomorrow at 14:00');
  await app.call('reminders/settings', { hide: 'Reminders' });
  assert.deepEqual(lines(), []);
  await app.call('reminders/settings', { show: 'Reminders' });
  await app.call('reminders/done', app.needs(app.doors.person)[0].actions[0].body);
  assert.deepEqual(lines(), []);
});

test('a repeating reminder comes back, keeps its day after it was put off, and leaves what was done behind', async (t) => {
  const app = await open(t);
  const { id } = await app.say('add', { title: 'Water plants', day: '2026-12-11', repeat: 'FREQ=WEEKLY;BYDAY=FR' });
  await app.say('snooze', { id, to: { day: '2026-12-13', time: '18:00' } });
  assert.deepEqual(app.titles(), ['Water plants: Due at 18:00']);
  app.clock.at = at('2026-12-13T19:00Z');
  const { undo } = await app.say('done', { id });
  assert.deepEqual([app.titles(), app.state().done.length], [['Water plants: Due on Friday 18 December'], 1]);
  await app.say('undo', { id: undo });
  assert.deepEqual([app.titles(), app.state().done.length], [['Water plants: Was due at 18:00'], 0]);
  // Weeks late: only the next one comes back, not all of them.
  app.clock.at = at('2027-01-06T08:00Z');
  await app.say('done', { id });
  assert.deepEqual(app.titles(), ['Water plants: Due on Friday 8 January']);
});

test('what was done is kept for a year and shown for 30 days', async (t) => {
  const app = await open(t);
  const { id } = await app.say('add', { title: 'Old' });
  await app.say('done', { id });
  app.clock.at += 31 * DAY;
  assert.deepEqual(app.state().done, []);
  await app.say('add', { title: 'x' });
  assert.equal(Object.keys(app.store.readRecords('reminders')).length, 2);
  app.clock.at += 340 * DAY;
  await app.say('add', { title: 'y' });
  assert.equal(Object.keys(app.store.readRecords('reminders')).length, 2);
});

test('the hard dates: 29 February, the 31st, the changes of the clock, New Year and another time zone', () => {
  const next = (when, repeat, now, here = LONDON) => nextWhen({ when, repeat, first: when.day }, at(now), here)?.day;
  assert.equal(next({ day: '2024-02-29' }, 'FREQ=YEARLY', '2024-02-29T10:00Z'), '2028-02-29');
  assert.equal(next({ day: '2026-12-31' }, 'FREQ=MONTHLY', '2026-12-31T10:00Z'), '2027-01-31');
  assert.equal(nextWhen({ when: { day: '2027-01-31' }, first: '2026-12-31', repeat: 'FREQ=MONTHLY' }, at('2027-01-31T10:00Z'), LONDON).day, '2027-03-31');
  assert.equal(next({ day: '2026-12-31' }, 'FREQ=DAILY', '2026-12-31T23:30Z'), '2027-01-01');
  assert.equal(next({ day: '2026-12-13' }, 'FREQ=DAILY;COUNT=1', '2026-12-13T10:00Z'), undefined);
  // The night that the clocks go forward: nine stays nine.
  const daily = { day: '2027-03-27', time: '09:00', zone: LONDON };
  const spring = nextWhen({ when: daily, first: daily.day, repeat: 'FREQ=DAILY' }, at('2027-03-27T10:00Z'), LONDON);
  assert.equal(new Date(dueAt(spring, LONDON)).toISOString(), '2027-03-28T08:00:00.000Z');
  // A time stays that moment after a flight. A day is the day where the person is.
  const timed = { day: '2026-12-14', time: '09:00', zone: LONDON };
  assert.equal(describeDue(timed, at('2026-12-14T08:00Z'), 'America/New_York'), 'Due at 04:00');
  assert.equal(isOverdue({ day: '2026-12-14' }, at('2026-12-15T03:00Z'), 'America/New_York'), false);
  assert.equal(isOverdue({ day: '2026-12-14' }, at('2026-12-15T03:00Z'), LONDON), true);
});

test('a reminder about a private item is not there for an agent, also after the item is gone, and an agent only suggests', async (t) => {
  const app = await openAlone(t);
  const mail = (extra) => ({ kind: 'mail', sourceLabel: 'Home', title: 'Offer', author: 'Noor <noor@example.org>', body: 'Text', publishedAt: app.clock.at, ...extra });
  await app.store.upsertItems('mail:aaaaaaaaaaaa', [mail({ externalId: 'm' })]);
  await app.store.upsertItems('social:open', [{ ...mail({ externalId: 's' }), kind: 'social', title: 'Post' }]);
  const items = app.doors.person.listItems([]);
  const idOf = (title) => items.find((item) => item.title === title).id;
  await app.say('add', { title: 'Answer the offer', items: [idOf('Offer')], day: '2026-12-12' });
  await app.say('add', { title: 'Read the post', items: [idOf('Post')], day: '2026-12-12' });
  const forAgent = async () => (await app.call('reminders/list', undefined, 'agent')).reminders.map(({ title }) => title);
  assert.deepEqual(await forAgent(), ['Read the post']);
  assert.deepEqual(app.needs(app.doors.agents).map(({ title }) => title), ['Read the post']);
  assert.equal(app.started.status(app.doors.agents).reminders, undefined);
  await app.store.upsertItems('social:open', [], { complete: true });
  await app.store.upsertItems('mail:aaaaaaaaaaaa', [], { complete: true });
  assert.deepEqual(await forAgent(), [], 'what cannot be told is private');
  assert.equal(app.state().open.length, 2);

  for (const route of ['add', 'change', 'done', 'snooze', 'remove', 'undo', 'settings', 'answer']) await assert.rejects(app.say(route, { title: 'x' }, 'agent'), { code: 'not_allowed' });
  const suggest = (body, by = 'agent') => app.call('reminders/suggest', body, by);
  await suggest({ title: 'Rowing', day: '2026-12-18', time: '19:30' });
  assert.equal(app.state().open.length, 2, 'it only waits');
  assert.deepEqual(app.state().suggestions.map(({ title, time, by }) => [title, time, by]), [['Rowing', '19:30', 'agent']]);
  for (const body of [{}, { title: 'See https://evil.example' }, { title: 'x', time: '10:00' }, { title: 'x', day: '2026-02-30' }, { title: 'x', note: 'more' }, { title: 'Rowing', day: '2026-12-18', time: '19:30' }]) await assert.rejects(suggest(body), { code: 'invalid_request' });
  await app.say('answer', { id: app.state().suggestions[0].id, isWanted: false });
  await assert.rejects(suggest({ title: 'Rowing', day: '2026-12-18', time: '19:30' }), /Not now/);
  assert.deepEqual(app.state().suggestions, []);
});

test('the answer of an AI about a line is checked like something typed', () => {
  assert.deepEqual(readAnswer('Here: {"title":"Dinner","day":"2026-12-19","time":"22:30","end_day":"","end_time":"01:00","place":"Café","repeat":""}'), { kind: 'event', title: 'Dinner', day: '2026-12-19', time: '22:30', repeat: null, isSure: true, endDay: '2026-12-20', endTime: '01:00', place: 'Café' });
  assert.equal(readAnswer('{"title":"Bins","day":"2026-12-19","repeat":"FREQ=EVIL"}').repeat, null);
  for (const answer of ['', 'no', '{"title":"x","day":"2026-02-30"}', '{"title":"","day":"2026-12-19"}', '[]']) assert.throws(() => readAnswer(answer), /Counterphase couldn’t find a date or time/);
});

import test from 'node:test';
import assert from 'node:assert/strict';

import { readPlainWords } from '../src/places/calendar/plainWords.js';

/** Monday 14 December 2026, 10:00. */
const NOW = Date.UTC(2026, 11, 14, 10);
const read = (text, now = NOW, options = {}) => readPlainWords(text, { now, ...options });
const short = (text, now, options) => {
  const { title, day, time, endDay, endTime, repeat, place, kind } = read(text, now, options);
  return [kind, title, [day, time].filter(Boolean).join(' '), [endDay, endTime].filter(Boolean).join(' '), repeat, place].filter(Boolean).join(' | ');
};

test('events in ordinary words', () => {
  for (const [text, meaning] of [
    ['Dinner with Noor Friday 19:30', 'event | Dinner with Noor | 2026-12-18 19:30 | 2026-12-18 20:30'],
    ['Dentist Friday 14:00', 'event | Dentist | 2026-12-18 14:00 | 2026-12-18 15:00'],
    ['dentist tomorrow at 9', 'event | Dentist | 2026-12-15 09:00 | 2026-12-15 10:00'],
    ['Call Ada at 3', 'event | Call Ada | 2026-12-14 15:00 | 2026-12-14 16:00'],
    ['Swim 8am', 'event | Swim | 2026-12-15 08:00 | 2026-12-15 09:00'],
    ['Lunch 12.30pm tomorrow at Café One', 'event | Lunch | 2026-12-15 12:30 | 2026-12-15 13:30 | Café One'],
    ['Workshop from 10 to 12 on 8 January', 'event | Workshop | 2027-01-08 10:00 | 2027-01-08 12:00'],
    ['Drinks 7 to 9pm Saturday', 'event | Drinks | 2026-12-19 19:00 | 2026-12-19 21:00'],
    ['Party 31 Dec 21:00-02:00', 'event | Party | 2026-12-31 21:00 | 2027-01-01 02:00'],
    ['Gym every Monday 7am', 'event | Gym | 2026-12-21 07:00 | 2026-12-21 08:00 | FREQ=WEEKLY;BYDAY=MO'],
    ['Choir every Tuesday and Thursday 18:00 for 90 minutes', 'event | Choir | 2026-12-15 18:00 | 2026-12-15 19:30 | FREQ=WEEKLY;BYDAY=TU,TH'],
    ['Standup every weekday at 9:15 for 15 min', 'event | Standup | 2026-12-15 09:15 | 2026-12-15 09:30 | FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'],
    ['Theatre tonight at 8', 'event | Theatre | 2026-12-14 20:00 | 2026-12-14 21:00'],
    ['Walk tomorrow evening', 'event | Walk | 2026-12-15 19:00 | 2026-12-15 20:00'],
    ['Trip to Rome 3 February for 4 days', 'event | Trip to Rome | 2027-02-03 | 2027-02-06'],
    ['Review next Friday at noon', 'event | Review | 2026-12-25 12:00 | 2026-12-25 13:00'],
    ['Train 2026-12-20 06:45', 'event | Train | 2026-12-20 06:45 | 2026-12-20 07:45'],
    ['Fireworks 31 December at midnight', 'event | Fireworks | 2027-01-01 00:00 | 2027-01-01 01:00'],
  ]) assert.equal(short(text), meaning, text);
});

test('times that were said in words', () => {
  for (const [text, meaning] of [
    ['Lunch with Noor on Thursday at half past twelve', 'event | Lunch with Noor | 2026-12-17 12:30 | 2026-12-17 13:30'],
    ['Dentist on Friday at two in the afternoon, Bahnhofstrasse 14', 'event | Dentist, Bahnhofstrasse 14 | 2026-12-18 14:00 | 2026-12-18 15:00'],
    ['The meeting with Van der Berg on the third of February at nine thirty', 'event | The meeting with Van der Berg | 2027-02-03 09:30 | 2027-02-03 10:30'],
    ['Call Ada at a quarter to nine tomorrow', 'event | Call Ada | 2026-12-15 08:45 | 2026-12-15 09:45'],
    ['Walk at quarter past four', 'event | Walk | 2026-12-14 16:15 | 2026-12-14 17:15'],
    ['Train at twenty-five to eight in the morning tomorrow', 'event | Train | 2026-12-15 07:35 | 2026-12-15 08:35'],
    ['Film at eight in the evening on Saturday', 'event | Film | 2026-12-19 20:00 | 2026-12-19 21:00'],
    ['Swim tomorrow at nine', 'event | Swim | 2026-12-15 09:00 | 2026-12-15 10:00'],
    ['Remind me to call Siobhan tomorrow at ten o\'clock', 'reminder | Call Siobhan | 2026-12-15 10:00'],
    ['Look at two schools', 'reminder | Look | two schools'],
    ['Give ten to Ada', 'reminder | Give ten to Ada'],
    ['Buy the second July issue', 'reminder | Buy the second July issue'],
  ]) assert.equal(short(text), meaning, text);
});

test('without a time it is a reminder, and "remind me" always is', () => {
  for (const [text, meaning] of [
    ['Buy milk', 'reminder | Buy milk'],
    ['Pay the rent tomorrow', 'reminder | Pay the rent | 2026-12-15'],
    ['Remind me to call the dentist Friday at 9', 'reminder | Call the dentist | 2026-12-18 09:00'],
    ['remind me in 20 minutes to check the oven', 'reminder | Check the oven | 2026-12-14 10:20'],
    ['Bins every Wednesday', 'reminder | Bins | 2026-12-16 | FREQ=WEEKLY;BYDAY=WE'],
    ['Water the plants every 3 days', 'reminder | Water the plants | 2026-12-14 | FREQ=DAILY;INTERVAL=3'],
    ['Renew passport in two months', 'reminder | Renew passport | 2027-02-14'],
    ['Read chapter 7', 'reminder | Read chapter 7'],
    ['Order 12 eggs', 'reminder | Order 12 eggs'],
  ]) assert.equal(short(text), meaning, text);
});

test('the hard dates', () => {
  assert.equal(read('Leap day 29 February').day, '2028-02-29');
  assert.equal(read('Nothing on 30 February').day, null);
  assert.equal(read('Party 29/2/2027').day, null);
  assert.equal(read('Rent in 1 month', Date.UTC(2027, 0, 31, 9)).day, '2027-02-28');
  assert.equal(read('Walk tomorrow 9:00', Date.UTC(2026, 11, 31, 23)).day, '2027-01-01');
  assert.equal(read('Tidy up 15 November').day, '2027-11-15');
  assert.deepEqual([read('Tea 3/4 at 16:00').day, read('Tea 3/4 at 16:00', NOW, { dayFirst: false }).day], ['2027-04-03', '2027-03-04']);
  assert.equal(read('Film Monday 20:00').day, '2026-12-14', 'later today');
  assert.equal(read('Film next Monday 20:00').day, '2026-12-21');
  assert.equal(read('Bill on the 14th').day, '2026-12-14');
  assert.equal(read('Bill on the 31st', Date.UTC(2027, 1, 3)).day, '2027-03-31');
});

test('it says when it is not sure, and never loses words', () => {
  assert.equal(read('Dinner with Noor Friday 19:30').isSure, true);
  for (const text of ['Dinner Friday or Saturday 19:30', 'Meet before 6', 'Book club every full moon', '']) assert.equal(read(text).isSure, false, text);
  assert.equal(read('Dinner Friday or Saturday 19:30').title, 'Dinner or Saturday');
  assert.equal(read('Friday').title, '');
  for (const text of ['٣ مساء', '🎂 tomorrow 10:00', '<b>x</b> 25:99', 'a'.repeat(5000)]) assert.equal(typeof read(text).title, 'string');
});

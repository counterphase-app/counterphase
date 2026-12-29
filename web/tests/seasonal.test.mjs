/** The special days: their dates, what is ticked to start with, and how the Brief and the calendar draw them. Invented data only. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { countdownOf, defaultTicks, easterOf, greetedOn, OCCASIONS, occasionsOn, regionOf, ticksOf } from '../src/shared/occasions.js';
import { seasonCountdown, seasonGreeting, seasonLine, seasonMark, seasonRows } from '../src/shared/season.js';
import { renderBoardHeader } from '../src/places/brief/board.js';
import { openSaved } from '../server/modules/brief/saved.mjs';

const ALL = OCCASIONS.map(([id]) => id);
const datesOf = (name, year, region = 'GB') => {
  const found = [];
  for (let at = Date.UTC(year, 0, 1); at < Date.UTC(year + 1, 0, 1); at += 86_400_000) {
    const when = new Date(at).toISOString().slice(0, 10);
    if (occasionsOn(when, ALL, region).some((one) => one.name === name)) found.push(when.slice(5));
  }
  return found.join();
};

test('computed and tabled dates, 2026 to 2030', () => {
  const years = [2026, 2027, 2028, 2029, 2030];
  const known = {
    'Easter Sunday': ['04-05', '03-28', '04-16', '04-01', '04-21'],
    'Good Friday': ['04-03', '03-26', '04-14', '03-30', '04-19'],
    'Lunar New Year': ['02-17', '02-06', '01-26', '02-13', '02-03'],
    'Mid-Autumn Festival': ['09-25', '09-15', '10-03', '09-22', '09-12'],
    'Rosh Hashanah': ['09-12', '10-02', '09-21', '09-10', '09-28'],
    'First day of Hanukkah': ['12-05', '12-25', '12-13', '12-02', '12-21'],
    'Eid al-Fitr': ['03-20', '03-09', '02-26', '02-14', '02-04'],
    'Eid al-Adha': ['05-27', '05-16', '05-05', '04-24', '04-13'],
    Diwali: ['11-08', '10-29', '10-17', '11-05', '10-26'],
  };
  for (const [name, dates] of Object.entries(known)) assert.deepEqual(years.map((year) => datesOf(name, year)), dates, name);
  assert.deepEqual(years.map((year) => datesOf('Thanksgiving', year, 'US')), ['11-26', '11-25', '11-23', '11-22', '11-28']);
  assert.deepEqual(years.map((year) => datesOf('Thanksgiving', year, 'CA')), ['10-12', '10-11', '10-09', '10-08', '10-14']);
  assert.deepEqual(years.map((year) => datesOf('Mother’s Day', year, 'US')), ['05-10', '05-09', '05-14', '05-13', '05-12']);
  assert.deepEqual(years.map((year) => datesOf('Mother’s Day', year, 'GB')), ['03-15', '03-07', '03-26', '03-11', '03-31']);
  assert.deepEqual(years.map((year) => datesOf('Father’s Day', year, 'GB')), ['06-21', '06-20', '06-18', '06-17', '06-16']);
  assert.deepEqual(years.map((year) => datesOf('Father’s Day', year, 'AU')), ['09-06', '09-05', '09-03', '09-02', '09-01']);
  assert.equal(datesOf('Mother’s Day', 2027, 'FR'), '');
  assert.equal(easterOf(2035), '2035-03-25');
  assert.equal(datesOf('Eid al-Fitr', 2033), '01-03,12-23');
  // Past what is certain, nothing rather than a guess.
  assert.equal(datesOf('Diwali', 2031), '');
  assert.equal(datesOf('Lunar New Year', 2036), '');
});

test('the region is the weather place, else the browser language; no religion is ticked beyond public holidays', () => {
  assert.equal(regionOf({ name: 'Leeds', region: 'England, United Kingdom' }, 'en-US'), 'GB');
  assert.equal(regionOf({ name: 'Singapore', region: '' }, 'en-GB'), 'SG');
  assert.equal(regionOf({ name: 'Your area', region: '' }, 'en-CA'), 'CA');
  assert.equal(regionOf(null, 'en'), 'US');
  const usual = ['new-year', 'valentines', 'halloween'];
  const has = (region) => defaultTicks(region).filter((id) => !usual.includes(id));
  assert.deepEqual(has('GB'), ['easter', 'mothers-day', 'fathers-day', 'christmas', 'boxing-day']);
  assert.deepEqual(has('US'), ['mothers-day', 'fathers-day', 'thanksgiving', 'christmas']);
  assert.deepEqual(has('CN'), ['mothers-day', 'fathers-day', 'lunar-new-year', 'mid-autumn']);
  assert.deepEqual(has('AE'), []);
  assert.deepEqual(defaultTicks(null), usual);
  for (const region of ['GB', 'US', 'IN', 'IL', 'AE', 'MY']) {
    assert.ok(!defaultTicks(region).some((id) => ['eid', 'diwali', 'hanukkah', 'rosh-hashanah'].includes(id)), region);
  }
  assert.deepEqual(ticksOf({ days: ['eid'], daysChosen: true }, 'en-GB'), ['eid']);
});

test('a countdown names only a big day, at most three days before', () => {
  assert.equal(countdownOf('2026-12-23', ALL, 'GB', ALL), 'Christmas in 2 days');
  assert.equal(countdownOf('2026-12-24', ALL, 'GB', ALL), 'Christmas tomorrow');
  assert.equal(countdownOf('2026-12-21', ALL, 'GB', ALL), '');
  assert.equal(countdownOf('2026-10-29', ALL, 'GB', ALL), '', 'Halloween is not counted down to');
  assert.equal(countdownOf('2026-12-23', ALL, 'GB', []), 'The holidays in 2 days');
  assert.equal(countdownOf('2027-03-26', ALL, 'GB', []), '', 'no countdown to an Easter nobody ticked');
});

test('without the person’s own tick no religious day is greeted or counted down to, in any region', () => {
  const RELIGIOUS = /christmas|easter|good friday|eid|diwali|hanukkah|rosh|shanah|patrick/i;
  const regions = [null, 'GB', 'US', 'CA', 'IE', 'AU', 'IN', 'IL', 'AE', 'SA', 'PK', 'MY', 'SG', 'ID', 'CN', 'JP'];
  for (const region of regions) {
    const ticks = defaultTicks(region);
    assert.ok(!ticks.some((id) => ['eid', 'diwali', 'hanukkah', 'rosh-hashanah'].includes(id)), String(region));
    for (let at = Date.UTC(2026, 0, 1); at < Date.UTC(2031, 0, 1); at += 86_400_000) {
      const when = new Date(at).toISOString().slice(0, 10);
      // Also with everything on and nothing their own, as if a list reached us without the person's ticks.
      for (const on of [ticks, ALL]) {
        const one = greetedOn(when, on, region, []);
        assert.doesNotMatch(`${one?.name} ${one?.greeting} ${countdownOf(when, on, region, [])}`, RELIGIOUS, `${region} ${when}`);
      }
    }
  }
  // Their own tick is greeted by name, also when a default day falls with it.
  assert.equal(greetedOn('2027-12-25', ALL, 'GB', ['hanukkah']).greeting, 'Happy Hanukkah{name}');
  assert.equal(greetedOn('2027-12-25', ALL, 'GB', []).greeting, 'Happy Holidays{name}');
});

const choices = (more = {}) => ({ name: 'Robin', greeting: 'warm', seasonal: true, days: ['christmas', 'new-year'], ownDays: ['christmas'], daysChosen: true, birthday: '', place: null, ...more });
const stateOf = (more = {}, density = {}) => ({ isReadOnly: true, view: { density }, server: { brief: { choices: choices(more) } } });
const at = (day) => new Date(`${day}T10:00:00`).getTime();
const CHRISTMAS = at('2026-12-25');
const minimal = { brief: 'calm', mail: 'calm', feed: 'calm' };

test('the greeting follows the chosen style, the ticks and the switch', () => {
  assert.deepEqual(seasonGreeting(stateOf(), CHRISTMAS), { text: 'Merry Christmas, Robin', emoji: '🎄' });
  assert.deepEqual(seasonGreeting(stateOf({ greeting: 'plain', name: '' }), CHRISTMAS), { text: 'Christmas Day', emoji: '🎄' });
  assert.equal(seasonGreeting(stateOf({ greeting: 'off' }), CHRISTMAS), null);
  assert.equal(seasonGreeting(stateOf({ days: ['new-year'] }), CHRISTMAS), null);
  assert.equal(seasonGreeting(stateOf({ seasonal: false }), CHRISTMAS), null);
  assert.equal(seasonGreeting(stateOf({ seasonal: false, birthday: '12-25' }), CHRISTMAS).text, 'Happy birthday, Robin');
  assert.equal(seasonCountdown(stateOf(), at('2026-12-23')), 'Christmas in 2 days');
  assert.equal(seasonCountdown(stateOf({}, minimal), at('2026-12-23')), '');
  assert.match(seasonLine(stateOf({}, minimal), CHRISTMAS), /Merry Christmas, Robin <span aria-hidden="true">🎄/);
  assert.match(renderBoardHeader(stateOf(), CHRISTMAS), /class="season-line">Merry Christmas, Robin/);
  for (const greeting of ['warm', 'plain']) assert.equal(seasonGreeting(stateOf({ greeting, ownDays: [] }), CHRISTMAS).text, 'Happy Holidays, Robin');
  assert.equal(seasonCountdown(stateOf({ ownDays: [] }), at('2026-12-23')), 'The holidays in 2 days');
  assert.equal(seasonGreeting(stateOf({ days: ['easter'], ownDays: [] }), at('2027-03-28')), null);
  assert.match(seasonMark(stateOf({ ownDays: [] }), '2026-12-25'), /aria-label="Christmas Day"/);
});

test('the calendar mark names itself; Minimal keeps the mark and drops the row; off draws nothing', () => {
  assert.match(seasonMark(stateOf(), '2026-12-25'), /role="img" aria-label="Christmas Day" title="Christmas Day">🎄/);
  assert.match(seasonRows(stateOf(), '2026-12-25'), /<p class="season-row">.*🎄.* Christmas Day<\/p>/);
  assert.equal(seasonRows(stateOf({}, minimal), '2026-12-25'), '');
  assert.ok(seasonMark(stateOf({}, minimal), '2026-12-25'));
  assert.equal(seasonMark(stateOf({ seasonal: false }), '2026-12-25'), '');
});

test('saved choices: days follow the region until the person ticks, and an old untouched default is not a choice', async () => {
  const open = async (stored) => {
    let kept = stored;
    const saved = await openSaved({ settings: { read: async () => kept, write: async (value) => void (kept = value) }, onWarning: () => {} });
    return saved;
  };
  const fresh = await open(null);
  assert.equal(fresh.choices().daysChosen, false);
  assert.ok(fresh.choices().days.includes('new-year'));
  const old = await open({ format: 'counterphase-brief-1', days: ['new-year'] });
  assert.equal(old.choices().daysChosen, false);
  const picked = await open({ format: 'counterphase-brief-1', days: ['eid'] });
  assert.deepEqual([picked.choices().days, picked.choices().daysChosen], [['eid'], true]);
  assert.deepEqual([fresh.choices().ownDays, old.choices().ownDays, picked.choices().ownDays], [[], [], ['eid']]);
  // A list that comes without saying whose the ticks are: only what it adds is the person's own.
  await old.choose({ days: [...old.choices().days, 'diwali'] });
  assert.deepEqual(old.choices().ownDays, ['diwali']);
  await fresh.choose({ days: [], seasonal: false });
  assert.deepEqual([fresh.choices().days, fresh.choices().daysChosen, fresh.choices().seasonal], [[], true, false]);
});

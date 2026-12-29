import test from 'node:test';
import assert from 'node:assert/strict';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openCalendarServer } from './calendar-page-helpers.mjs';
import { calendarCoversDay, describeNow } from '../src/places/calendar/entries.js';
import { clockOf } from '../src/places/calendar/days.js';

test('Brief waits for today’s calendar and agrees with Agenda during a meeting', { skip: NO_BROWSER }, async t => {
  const { origin, token } = await openCalendarServer(t);
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(origin + '/brief', { before: `
    sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)});
    Date.now = () => new Date().setHours(13, 34, 0, 0);
    const send = window.fetch;
    const gate = new Promise(resolve => window.resumeCalendar = resolve);
    window.fetch = async (...args) => {
      if (String(args[0]?.url ?? args[0]).includes('/api/calendar/range')) {
        window.calendarRequested = true;
        await gate;
      }
      return send(...args);
    };
  ` });
  await page.until(() => window.calendarRequested && document.querySelector('[data-brief-board] .bh'));
  assert.doesNotMatch(await page.run(() => document.body.innerText), /Clear all day|Busy until/);
  await page.run(() => window.resumeCalendar());
  const expected = 'Busy until ' + clockOf(13 * 60 + 45);
  await page.until(text => document.body.innerText.includes(text), expected);
  await page.run(() => document.querySelector('.bd-today .bd-all[data-section="event"]').click());
  await page.until(text => document.body.innerText.includes('Leaflet proof') && document.body.innerText.includes(text), expected);
  const agenda = await page.run(() => document.body.innerText);
  assert.equal(await page.run(() => document.querySelector('.ag2 .ev.now b')?.textContent), 'Swimming lesson');
  assert.ok(agenda.indexOf('Leaflet proof') < agenda.indexOf(expected));
  assert.ok(agenda.indexOf(expected) < agenda.indexOf('Swimming lesson'));
});

test('stale ranges and the exclusive end day cannot establish availability', () => {
  const loaded = { from: '2026-12-19', to: '2026-12-20', zone: Intl.DateTimeFormat().resolvedOptions().timeZone, version: 1 };
  assert.equal(calendarCoversDay({ loaded, version: 1 }, loaded.to), false);
  assert.equal(calendarCoversDay({ loaded, version: 2 }, loaded.from), false);
  assert.equal(calendarCoversDay({ loaded: null, version: 1 }, loaded.from), false);
  assert.equal(calendarCoversDay({ loaded, version: 1 }, loaded.from), true);
});

test('a timed meeting takes precedence over an all-day event', () => {
  const day = '2026-12-20';
  const event = { kind: 'event', day, lastDay: day, from: null, to: null };
  assert.equal(describeNow([event, { ...event, from: 800, to: 854 }], day, 814), 'Busy until ' + clockOf(854));
});

test('a failed calendar load leaves availability unknown and can be retried', async () => {
  const { calendarSlice } = await import('../src/places/calendar/state.js');
  const state = { section: 'today' };
  let failures = 0;
  const core = {
    state, isServer: true, prefs: { get: (_, fallback) => fallback }, notify() {},
    showServerProblem() { failures++; },
    own: { activeAdapter: { async callFeature() {
      if (!failures) throw new Error('offline');
      return { events: [], calendars: [{ isShown: true }], waiting: [] };
    } } },
  };
  const actions = calendarSlice(core);
  state.calendar.version = 1;
  await actions.loadCalendar();
  assert.equal(failures, 1);
  assert.equal(state.calendar.loaded, null);
  await actions.loadCalendar();
  assert.equal(calendarCoversDay(state.calendar, state.calendar.day), true);
});

test('due reminders appear once in the Brief schedule and Agenda actions share one row', { skip: NO_BROWSER }, async t => {
  const { origin, token } = await openCalendarServer(t);
  const browser = await openBrowser();
  t.after(() => browser.close());
  const before = `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)})`;
  const title = 'Pay the chimney sweep';
  const page = await browser.page(origin + '/brief', { before });
  await page.until(() => document.querySelector('.memo .ck[data-action="brief-done-reminder"]'));
  const row = await page.run(title => {
    const reminder = [...document.querySelectorAll('.memo .ck')].find(el => el.textContent.includes(title));
    return {
      id: reminder?.dataset.id,
      count: document.querySelector('.memo').innerText.split(title).length - 1,
      section: reminder?.closest('section').querySelector('h2').textContent,
      font: reminder && getComputedStyle(reminder).fontFamily,
    };
  }, title);
  assert.equal(row.count, 1);
  assert.equal(row.section, 'Reminders');
  assert.match(row.font, /Geist/);
  assert.ok(row.id);
  await page.click(`[data-action="brief-done-reminder"][data-id="${row.id}"]`);
  await page.until(title => !document.querySelector('.memo').innerText.includes(title), title);
  for (const width of [1440, 390]) {
    const agenda = await browser.page(origin + '/calendar', { width, height: 844, before });
    await agenda.until(() => document.querySelector('.cal-agenda .ev .cal-later-btn'));
    assert.ok(await agenda.run(() => [...document.querySelectorAll('.cal-agenda .ev .cal-later-btn')].every(button => {
      const boxes = ['.cal-tick', '.cal-later-btn', '.agenda-entry'].map(selector =>
        button.closest('.ev').querySelector(selector).getBoundingClientRect());
      return Math.max(...boxes.map(box => box.top)) < Math.min(...boxes.map(box => box.bottom))
        && boxes.every(box => box.left >= 0 && box.right <= innerWidth);
    })));
    await agenda.close();
  }
});

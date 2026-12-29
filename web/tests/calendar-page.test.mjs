/** The calendar page in a real browser, with a real server and an invented calendar server. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { KEYS } from '../src/frame/keys.js';
import { NO_BROWSER } from './browser.mjs';
import { chooseCalendarView, dayFrom, openCalendarPage, openCalendarServer } from './calendar-page-helpers.mjs';

const skip = NO_BROWSER;
const texts = (page, css) => page.run((selector) => [...document.querySelectorAll(selector)].map((one) => one.textContent.replace(/\s+/g, ' ').trim()), css);
const toast = (page, words) => page.until((text) => document.querySelector('.toast')?.textContent.includes(text), words);
const view = chooseCalendarView;

test('every view shows the events and reminders, and the keys move as on a Mac', { skip }, async (t) => {
  const server = await openCalendarServer(t);
  const page = await openCalendarPage(t, server, { view: 'upcoming' });
  await page.until(() => document.querySelectorAll('.cal-focus .cal-row').length >= 6);
  assert.match((await texts(page, '.cal-focus')).join(), /Leaflet proof.*Any time.*Pay the chimney sweep.*Was due.*Some day.*Sort the draughty window/);
  await view(page, 'week');
  await page.until(() => document.querySelector('.cal-grid.is-week .cal-block'));
  const places = await page.run(() => [...document.querySelectorAll('.cal-block')].map((block) => ({ text: block.textContent, top: block.style.top, width: block.style.width })));
  assert.equal(places.find(({ text }) => text.includes('Kitchen plans')).top, '45.8333%', 'eleven o’clock stands at eleven o’clock');
  await page.press('t');
  await page.press('ArrowRight');
  await page.until((day) => document.querySelector('.cal-grid')?.textContent && location.pathname === '/calendar' && day, dayFrom(1));
  await page.press('v');
  await page.until(() => document.querySelector('.cal-month'));
  await page.press('v');
  await page.until(() => document.querySelectorAll('.cal-year section').length === 12);
  await page.press('v');
  await page.until(() => document.querySelector('.cal-agenda'));
  await page.press('v');
  await page.until(() => document.querySelector('.cal-run'));
  await page.press('t');
  await page.press('j');
  await page.until(() => document.querySelector('.cal-row.is-picked') && document.activeElement.matches('.cal-row-open'));
  await page.press('Enter');
  await page.until(() => document.querySelector('.cal-card.is-entry'));
  await page.press('Escape');
  await page.until(() => !document.querySelector('.cal-card'));
  assert.deepEqual(page.problems, []);
});

test('ordinary words add an event to the calendar server, and Undo takes it back', { skip }, async (t) => {
  const server = await openCalendarServer(t);
  const page = await openCalendarPage(t, server, { view: 'upcoming' });
  await page.until(() => document.querySelector('.cal-row'));
  const before = server.dav.state.files.size;
  await page.press('n');
  await page.until(() => document.activeElement?.id === 'cal-line');
  await page.type('Tea with Bram tomorrow 15:00');
  await page.until(() => /Tea with Bram.*Event · tomorrow 15:00–16:00.*In Work/s.test(document.querySelector('.cal-plan').textContent));
  await page.press('Enter');
  await toast(page, 'Added Tea with Bram');
  assert.equal(server.dav.state.files.size, before + 1);
  await page.until(() => [...document.querySelectorAll('.cal-next .cal-chip')].some((chip) => chip.textContent.includes('Tea with Bram')));
  await page.press('z');
  await toast(page, 'Undid');
  assert.equal(server.dav.state.files.size, before);
  await page.until(() => !document.querySelector('.cal-body').textContent.includes('Tea with Bram'));

  await page.press('n');
  await page.until(() => document.activeElement?.id === 'cal-line');
  await page.type('Buy stamps');
  await page.until(() => document.querySelector('.cal-plan').textContent.includes('Reminder · no date'));
  await page.press('Enter');
  await page.until(() => document.querySelector('.cal-focus').textContent.includes('Buy stamps'));
});

test('a form changes one of a series, a read-only calendar says why not, and a reminder is ticked off or put off', { skip }, async (t) => {
  const server = await openCalendarServer(t);
  const page = await openCalendarPage(t, server, { view: 'upcoming' });
  const open = async (title) => {
    await page.until((text) => document.querySelector('.cal-body').textContent.includes(text), title);
    const at = await page.run((text) => [...document.querySelectorAll('.cal-body [data-action="open-entry"]')].find((one) => one.textContent.includes(text)).dataset.id, title);
    await page.click(`.cal-body [data-action="open-entry"][data-id="${at}"]`);
    await page.until(() => document.querySelector('.cal-card.is-entry'));
  };
  await open('Weekly round');
  await page.click('[data-action="edit-entry"]');
  await page.until(() => document.activeElement?.name === 'title');
  await page.run(() => {
    const form = document.querySelector('#cal-form');
    form.elements.time.value = '14:00';
    form.elements.time.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.until(() => document.querySelector('#cal-form').elements.endTime.value === '14:45');
  await page.click('#cal-form button[type="submit"]');
  await toast(page, 'Changed Weekly round');
  assert.ok(server.dav.texts().some((text) => text.includes('RECURRENCE-ID') && text.includes('T140000')));

  await open('Birthday of Ines');
  assert.match((await texts(page, '.cal-card')).join(), /read-only/);
  assert.equal(await page.run(() => Boolean(document.querySelector('[data-action="edit-entry"], [data-action="remove-entry"]'))), false);
  await page.press('Escape');

  await page.click('.cal-row .cal-tick');
  await toast(page, 'Done: Pay the chimney sweep');
  await page.until(() => !document.querySelector('.cal-focus').textContent.includes('Pay the chimney sweep'));
  await open('Water the lemon tree');
  await page.click('.cal-card [data-action="put-off"]');
  await page.until(() => document.querySelector('.pop'));
  await page.run(() => [...document.querySelectorAll('.pop button')].find((one) => one.textContent.includes('Tomorrow')).click());
  await page.until(() => [...document.querySelectorAll('.cal-next')][0].textContent.includes('Water the lemon tree'));
});

test('on a phone the week is a list of days that can be read, and the card fits', { skip }, async (t) => {
  const server = await openCalendarServer(t);
  const page = await openCalendarPage(t, server, { width: 390, height: 844, view: 'upcoming' });
  await page.until(() => document.querySelector('.cal-focus .cal-row') && document.querySelector('.cal-pick'));
  await page.run(() => document.querySelector('.cal-pick').focus());
  await page.press('Enter');
  await page.until(() => document.activeElement.closest('.pop[aria-label="View"]'));
  await page.press('ArrowDown');
  await page.press('ArrowDown');
  await page.press('Enter');
  await page.until(() => document.querySelectorAll('.cal-week-days section').length === 7 && document.querySelector('.cal-week-days .cal-row'));
  const isWide = () => document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll('.cal *')].some((one) => one.getBoundingClientRect().right > innerWidth + 1);
  assert.equal(await page.run(isWide), false);
  await page.click('.cal-week-days .is-today .cal-week-add');
  await page.until(() => document.activeElement?.id === 'cal-line');
  const box = await page.run(() => document.querySelector('.cal-card').getBoundingClientRect().toJSON());
  assert.ok(box.left === 0 && box.right === 390 && box.bottom <= 844);
});

test('without an account there are own reminders, and the line says that it becomes one', { skip }, async (t) => {
  const server = await openCalendarServer(t, { hasAccount: false, hasReminders: false });
  const page = await openCalendarPage(t, server, { view: 'upcoming' });
  await page.press('n');
  await page.until(() => document.activeElement?.id === 'cal-line');
  await page.type('Dentist tomorrow 14:00');
  await page.until(() => document.querySelector('.cal-plan').textContent.includes('none of your calendars'));
  await page.press('Enter');
  await page.until(() => document.querySelector('.cal-next').textContent.includes('Dentist'));
});

test('every key of the calendar does what the overview says', { skip, timeout: 90_000 }, async (t) => {
  const server = await openCalendarServer(t);
  const page = await openCalendarPage(t, server, { view: 'upcoming' });
  const withTimeout = (promise, ms, what) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms waiting for ${what}`)), ms);
    timer.unref?.();
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
  const waitServer = async (check, what, ms = 10_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const snap = await withTimeout(server.person('/api/items'), 5_000, `server /api/items (${what})`);
      if (check(snap.body.items || [])) return snap;
      if (Date.now() > end) assert.fail(`Timed out after ${ms}ms waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  };
  const look = () => ({
    picked: document.querySelector('.is-picked')?.textContent || '', title: document.querySelector('.cal-focus h2')?.textContent || '', view: document.querySelector('.cal').className,
    card: document.querySelector('.cal-card')?.className || '', menu: document.querySelector('.pop')?.getAttribute('aria-label') || '', toast: document.querySelector('.toast')?.textContent || '',
  });
  const TRIED = {
    Next: [(_, after) => after.picked !== ''],
    Previous: [(before, after) => before.picked !== after.picked && after.picked !== '', ['j', 'j', 'j']],
    'A day back or forward': [(before, after) => before.title !== after.title],
    Today: [(before, after) => before.title !== 'Today' && after.title === 'Today', ['ArrowRight']],
    'Next view': [(before, after) => before.view !== after.view],
    Open: [(_, after) => after.card.includes('is-entry'), ['j']],
    // The first is the reminder for the day itself.
    'Tick off a reminder': [(_, after) => /Done: Water/.test(after.toast), ['j']],
    'Edit, or move to another day': [(_, after) => after.card.includes('is-form'), ['j']],
    Later: [(_, after) => after.menu === 'Later', ['j']],
    'Pin to Brief': [(_, after) => /Pinned to Brief: “/.test(after.toast), ['ArrowRight', 'j']],
    'Add to today’s Brief': [(_, after) => /Added to today’s Brief: “/.test(after.toast), ['ArrowRight', 'j']],
    'Remove from the calendar': [(_, after) => /Removed Water/.test(after.toast), ['j']],
    'Add an event or a reminder': [(_, after) => after.card.includes('is-add')],
  };
  const NAMES = { arrowdown: 'ArrowDown', arrowup: 'ArrowUp', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight', enter: 'Enter', backspace: 'Backspace', delete: 'Delete' };
  const rows = KEYS.filter(({ places, keys }) => places?.join() === 'calendar' && keys.length);
  for (const { label, keys } of rows) {
    assert.ok(TRIED[label], `“${label}” is tried here`);
    const [isRight, first = []] = TRIED[label];
    for (const key of keys) {
      const step = `${label} (${key})`;
      await withTimeout(page.goTo(`${server.origin}/feed`), 15_000, `${step}: navigate to /feed`);
      await withTimeout(page.goTo(`${server.origin}/calendar`), 15_000, `${step}: navigate to /calendar`);
      await withTimeout(view(page, 'upcoming'), 15_000, `${step}: choose Upcoming`);
      await withTimeout(page.until(() => document.querySelectorAll('.cal-focus .cal-row').length >= 6), 15_000, `${step}: calendar rows`);
      for (const one of first) await withTimeout(page.press(one), 5_000, `${step}: setup key ${one}`);
      const before = await withTimeout(page.run(look), 5_000, `${step}: read before`);
      await withTimeout(page.press(NAMES[key] || key, { shift: /^[A-Z]$/.test(key) }), 5_000, `${step}: press ${key}`);
      let after;
      for (let turn = 0; turn < 60; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        after = await withTimeout(page.run(look), 5_000, `${step}: read after`);
        if (isRight(before, after)) break;
      }
      assert.ok(isRight(before, after), `${step}: ${JSON.stringify({ before, after })}`);
      if (label === 'Pin to Brief') {
        await waitServer((items) => items.some((one) => one.kind === 'event' && one.pinned), `${step}: focused event pinned on server`);
      } else if (label === 'Add to today’s Brief') {
        await waitServer((items) => items.some((one) => one.kind === 'event' && one.briefDay), `${step}: focused event briefDay on server`);
      }
      // What was taken away comes back for the next key; wait for async state saves to settle so beforeunload never blocks navigation.
      if (/Done|Removed|Pinned to Brief|Added to today’s Brief/.test(after.toast)) {
        await withTimeout(page.press('z'), 5_000, `${step}: press undo`);
        await withTimeout(page.until(() => /Undid/.test(document.querySelector('.toast')?.textContent)), 15_000, `${step}: undo toast`);
        if (label === 'Pin to Brief') {
          await waitServer((items) => items.every((one) => one.kind !== 'event' || !one.pinned), `${step}: undo pin saved on server`);
        } else if (label === 'Add to today’s Brief') {
          await waitServer((items) => items.every((one) => one.kind !== 'event' || !one.briefDay), `${step}: undo briefDay saved on server`);
        }
        // Let the browser resolve the POST response and clear adapter.hasUnsavedChanges() before navigating.
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      await withTimeout(page.run(() => localStorage.clear()), 5_000, `${step}: clear localStorage`);
    }
  }
  assert.deepEqual(page.problems.filter((p) => /dialog/i.test(p)), [], 'no unexpected beforeunload/JS dialog');
});

test('the settings hide and colour a calendar, and an event of the Brief opens in the calendar', { skip }, async (t) => {
  const server = await openCalendarServer(t);
  const page = await openCalendarPage(t, server, { path: '/settings#brief.calendars' });
  await page.until(() => document.querySelector('[data-action="toggle-calendar"]'));
  assert.deepEqual(await texts(page, '.cal-colour'), ['Work', 'Home', 'Birthdays']);
  await page.run(() => [...document.querySelectorAll('[data-action="toggle-calendar"]')][0].click());
  await page.until(() => document.querySelector('[data-action="toggle-calendar"]').getAttribute('aria-checked') === 'false');
  await page.run(() => document.querySelector('[data-action="nav"][data-section="event"]').click());
  await page.until(() => document.querySelector('.cal-agenda')?.textContent.includes('Swimming lesson'));
  assert.equal(await page.run(() => document.querySelector('.cal').textContent.includes('Kitchen plans')), false);
  const { body } = await server.person('/api/items');
  const item = body.items.find(({ title }) => title === 'Lantern walk');
  await page.goTo(`${server.origin}/calendar?item=${item.id}`);
  await page.until(() => document.querySelector('.cal-card.is-entry')?.textContent.includes('Lantern walk'));
});

test('Year dates have one tab stop and restore focus after opening Day', { skip }, async (t) => {
  const server = await openCalendarServer(t);
  const page = await openCalendarPage(t, server, { view: 'upcoming' });
  await page.until(() => document.querySelector('.cal-focus .cal-row'));
  await view(page, 'year');
  await page.until(() => document.querySelector('.cal-year'));
  const current = () => page.run(() => document.activeElement.dataset.day);
  const dates = await page.run(() => [...document.querySelectorAll('[data-year-day]')].map((el) => el.dataset.day));
  assert.equal(await page.run(() => document.querySelectorAll('[data-year-day][tabindex="0"]').length), 1);
  await page.run(() => {
    const entry = document.querySelector('[data-year-day][tabindex="0"]');
    const months = [...document.querySelectorAll('.cal-year-name')];
    months.findLast((button) => button.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING).focus();
  });
  await page.press('Tab');
  assert.equal(await current(), dayFrom(0));

  const firstNextMonth = dates.findIndex((day, at) => at && day.endsWith('-01'));
  for (const [from, key, expected] of [
    [0, 'ArrowLeft', 0],
    [0, 'ArrowUp', 0],
    [firstNextMonth - 1, 'ArrowRight', firstNextMonth],
    [firstNextMonth, 'ArrowDown', firstNextMonth + 7],
    [firstNextMonth + 7, 'ArrowUp', firstNextMonth],
    [dates.length - 1, 'ArrowRight', dates.length - 1],
    [dates.length - 1, 'ArrowDown', dates.length - 1],
  ]) {
    await page.run((day) => document.querySelector(`[data-year-day][data-day="${day}"]`).focus(), dates[from]);
    await page.press(key);
    assert.equal(await current(), dates[expected], key);
  }

  await page.press('Enter');
  await page.until(() => document.querySelector('.cal.is-day') && document.activeElement.matches('.cal-head h1'));
  await view(page, 'year');
  assert.equal(await current(), dates.at(-1));
  assert.equal(await page.run(() => document.activeElement.tabIndex), 0);
  await page.press(' ');
  await page.until(() => document.querySelector('.cal.is-day') && document.activeElement.matches('.cal-head h1'));
});

test('Agenda opens on today and supports adding, postponing and completing reminders in place', { skip }, async (t) => {
  const server = await openCalendarServer(t);
  const page = await openCalendarPage(t, server);
  const hasRow = (section, title) => page.until(({ section, title }) =>
    [...document.querySelectorAll(`#agenda-${section} + div .cal-row-open`)].some((row) => row.textContent.includes(title)),
  { section, title });
  await hasRow('current', 'Leaflet proof with Pressroom');
  await hasRow('overdue', 'Pay the chimney sweep');
  await hasRow('upcoming', 'Return library books');
  await hasRow('undated', 'Sort the draughty window');
  const [today, ...sections] = await texts(page, '.cal-agenda h2');
  assert.match(today, /^Today /);
  assert.deepEqual(sections, ['Overdue', 'Upcoming', 'No date']);
  assert.equal(await page.run(() => {
    const titles = [...document.querySelectorAll('#agenda-current + div .cal-text b')].map((title) => title.textContent);
    return titles.indexOf('Leaflet proof with Pressroom') < titles.indexOf('Kitchen plans with Tomas');
  }), true);

  assert.deepEqual(page.problems, []);
  assert.equal(await page.run(() => Boolean(document.querySelector('.snapshot-error'))), false);
  if (process.env.AGENDA_CAPTURES) await page.picture(`${process.env.AGENDA_CAPTURES}/agenda-desktop.png`);
  await page.resize(390, 844);
  assert.equal(await page.run(() => document.documentElement.scrollWidth > innerWidth), false);
  if (process.env.AGENDA_CAPTURES) await page.picture(`${process.env.AGENDA_CAPTURES}/agenda-phone.png`);
  await page.click('.cal-add[data-kind="event"]');
  await page.until(() => document.querySelector('#cal-form [data-kind="event"][aria-pressed="true"]'));
  await page.press('Escape');
  await page.until(() => !document.querySelector('.cal-card'));
  await page.click('.cal-add');
  await page.click('#cal-form [data-kind="reminder"]');
  await page.click('#cal-form-title');
  await page.until(() => document.activeElement?.id === 'cal-form-title');
  await page.type('Collect the spare key');
  await page.click('#cal-form button[type="submit"]');
  await hasRow('current', 'Collect the spare key');
  await page.until(() => !document.querySelector('.cal-card'));
  await page.run(() => document.querySelector('[aria-label="Change Collect the spare key"]').scrollIntoView({ block: 'center' }));
  await page.click('[aria-label="Change Collect the spare key"]');
  await page.until(() => document.activeElement.closest('.pop[aria-label="Change reminder"]'));
  await page.run(() => [...document.querySelectorAll('.pop button')].find((one) => one.textContent.includes('Tomorrow')).click());
  await hasRow('upcoming', 'Collect the spare key');
  // At this width the notice about postponing can lie over the row, so it is scrolled clear first, as a person would.
  await page.run(() => document.querySelector('[aria-label="Done: Collect the spare key"]').scrollIntoView({ block: 'center' }));
  await page.click('[aria-label="Done: Collect the spare key"]');
  await toast(page, 'Done: Collect the spare key');
  await page.until(() => !document.querySelector('.cal-body').textContent.includes('Collect the spare key'));
  await page.press('z');
  await hasRow('upcoming', 'Collect the spare key');
  assert.equal(await page.run(() => location.pathname), '/calendar');
});

test('Glance shows the calendar and completes a reminder from the same store as Agenda', { skip }, async (t) => {
  const server = await openCalendarServer(t);
  const page = await openCalendarPage(t, server);
  await page.resize(1440, 900);
  await page.run(() => localStorage.setItem('counterphase.web.view.v1',
    JSON.stringify({ localGlance: { order: ['month', 'tasks', 'note'], folded: [] } })));
  await page.reload();
  // Closed, the panel leaves no rail on the designed pages: the top-bar Panel button opens it.
  if (await page.run(() => !document.querySelector('.panel-rail [data-tab="glance"]')?.getClientRects().length)) {
    await page.click('.route-design-header [data-action="toggle-panel"]');
    await page.until(() => document.querySelector('[data-tab="glance"]'));
  }
  await page.run(() => [...document.querySelectorAll('[data-tab="glance"]')].find(one => one.getClientRects().length)?.click());
  await page.until(() => document.querySelector('[data-widget="month"] .mc'));
  if (process.env.AGENDA_CAPTURES) await page.picture(`${process.env.AGENDA_CAPTURES}/glance-1440.png`);
  await page.resize(390, 844);
  if (!await page.run(() => document.querySelector('#panel-tab-glance[aria-selected="true"]'))) {
    await page.click('.route-design-tabs [data-action="toggle-panel"]');
    const glance = await page.until(() => [...document.querySelectorAll('[role="menuitem"]')]
      .find(button => button.textContent.trim() === 'Glance')?.dataset.index);
    await page.click(`[role="menuitem"][data-index="${glance}"]`);
    await page.until(() => document.querySelector('#panel-tab-glance[aria-selected="true"]'));
  }
  if (process.env.AGENDA_CAPTURES) await page.picture(`${process.env.AGENDA_CAPTURES}/glance-390.png`);
  const selector = '[data-widget="tasks"] [data-action="tick-reminder"]';
  const id = await page.run(selector => document.querySelector(selector)?.dataset.id, selector);
  assert.ok(id);
  await page.click(`${selector}[data-id="${id}"]`);
  await page.until(selector => !document.querySelector(selector), `${selector}[data-id="${id}"]`);
});

/** The reminders of the page in a real browser: the add box, the Glance card and the Agenda. Invented data only. */
import fs from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';

import { NO_BROWSER } from './browser.mjs';
import { dayFrom, openCalendarPage, openCalendarServer, ZONE } from './calendar-page-helpers.mjs';
import { PRETEND_TOKEN, startTodoist } from './task-apps-standins.mjs';

const skip = NO_BROWSER;
const shot = async (page, name) => {
  if (!process.env.SHOTS) return;
  await fs.mkdir(process.env.SHOTS, { recursive: true });
  await page.picture(`${process.env.SHOTS}/${name}.png`);
};
const textOf = (page, css) => page.run((selector) => document.querySelector(selector)?.textContent.replace(/\s+/g, ' ').trim() || '', css);
const says = (page, css, words) => page.until((selector, wanted) => [...document.querySelectorAll(selector)].some((one) => one.textContent.replace(/\s+/g, ' ').includes(wanted)), css, words);
const clear = (page) => page.run(() => { const field = document.querySelector('#cal-line'); field.value = ''; field.dispatchEvent(new Event('input', { bubbles: true })); field.focus(); });
const CARD = '[data-widget="tasks"]';
/** The row of the card with these words. */
const idOf = (page, words) => page.until((card, wanted) => [...document.querySelectorAll(`${card} .rm-row`)].find((row) => row.textContent.includes(wanted))?.querySelector('[data-action="reminder-menu"]')?.dataset.id, CARD, words);
const choose = async (page, id, label) => {
  await page.click(`${CARD} [data-action="reminder-menu"][data-id="${id}"]`);
  const at = await page.until((wanted) => [...document.querySelectorAll('[role="menuitem"]')].find((one) => one.querySelector('b')?.textContent === wanted)?.dataset.index, label);
  await page.click(`[role="menuitem"][data-index="${at}"]`);
};

async function openGlance(t, server) {
  const page = await openCalendarPage(t, server, { view: 'agenda' });
  if (await page.run(() => !document.querySelector('.panel-rail [data-tab="glance"]')?.getClientRects().length)) {
    await page.click('.route-design-header [data-action="toggle-panel"]');
    await page.until(() => document.querySelector('[data-tab="glance"]'));
  }
  await page.run(() => [...document.querySelectorAll('[data-tab="glance"]')].find((one) => one.getClientRects().length)?.click());
  await page.until((card) => document.querySelector(`${card} .wb`), CARD);
  return page;
}

test('the add box says what it understood, and the switch changes it', { skip }, async (t) => {
  const server = await openCalendarServer(t);
  const page = await openCalendarPage(t, server, { view: 'upcoming' });
  await page.until(() => document.querySelector('.cal-row'));
  await page.press('n');
  await page.until(() => document.activeElement?.id === 'cal-line');
  await says(page, '.cal-plan', 'Choose Event or Reminder. A reminder can have a time.');
  await page.type('Lunch with Sam tomorrow 13:00');
  await says(page, '.cal-understood', 'Event · tomorrow 13:00–14:00');
  await page.click('[data-action="line-kind"][data-kind="reminder"]');
  await says(page, '.cal-understood', 'Reminder · tomorrow 13:00');
  await page.run(() => document.querySelector('#cal-line').focus());
  await clear(page);
  await page.type('remind me to water the plants tomorrow 14:00');
  await says(page, '.cal-understood', 'Reminder · tomorrow 14:00');
  await shot(page, '1-add-box');
  await page.click('#cal-line-form button[type="submit"]');
  await page.until(() => !document.querySelector('.cal-card'));
  await page.until(() => document.querySelector('.cal-body')?.textContent.includes('Water the plants'));
  assert.deepEqual(page.problems, []);
});

test('the Glance card moves, ticks, deletes and adds, in Counterphase and in Todoist, and reverts what is refused', { skip }, async (t) => {
  const todoist = await startTodoist(t, { tasks: [{ id: 't1', content: 'Order spring bulbs', due: { date: dayFrom(-2) } }] });
  const server = await openCalendarServer(t, { modules: [todoist.module] });
  await server.post('task-apps/todoist/connect', { token: PRETEND_TOKEN, zone: ZONE });
  const page = await openGlance(t, server);
  const sweep = await idOf(page, 'Pay the chimney sweep');
  await idOf(page, 'Order spring bulbs');

  // Refused: the row says so and stays as it was.
  todoist.fails = true;
  await choose(page, 'todoist:t1', 'Tomorrow');
  await says(page, `${CARD} .rm-problem`, 'Not saved.');
  assert.match(await textOf(page, CARD), /Order spring bulbs/);
  assert.equal(todoist.tasks[0].due.date, dayFrom(-2));
  todoist.fails = false;

  // Two are late: one button moves both, and one Undo takes both back.
  await says(page, CARD, 'Move all to today');
  await shot(page, '2-glance-overdue');
  await page.click(`${CARD} [data-action="reminders-all-today"]`);
  await says(page, '.toast', 'Moved 2 to today');
  assert.equal(todoist.tasks[0].due.date, dayFrom(0));
  await page.press('z');
  await says(page, '.toast', 'Undid');
  await page.until(() => !document.querySelector('.toast')?.textContent.includes('Moved 2'));
  assert.equal(todoist.tasks[0].due.date, dayFrom(-2));

  await choose(page, sweep, 'Tomorrow');
  await says(page, '.toast', 'Moved to Tomorrow: Pay the chimney sweep');

  // Delete asks once.
  await choose(page, sweep, 'Delete');
  await says(page, '.rm-dialog', 'Delete this reminder?');
  await page.click('.rm-dialog button[type="submit"]');
  await page.until((card) => !document.querySelector(card).textContent.includes('Pay the chimney sweep'), CARD);

  await choose(page, 'todoist:t1', 'Edit');
  await page.until(() => document.querySelector('.rm-dialog input[name="title"]'));
  await page.run(() => { document.querySelector('.rm-dialog input[name="title"]').value = 'Order summer bulbs'; });
  await page.click('.rm-dialog button[type="submit"]');
  await says(page, CARD, 'Order summer bulbs');

  await page.click(`${CARD} [data-action="complete-task-app"][data-id="todoist:t1"]`);
  await says(page, '.toast', 'Completed “Order summer bulbs”.');
  await page.click('.toast [data-action="undo"]');
  await says(page, CARD, 'Order summer bulbs');

  // The line at the bottom: the new one goes to Todoist, and says so.
  await page.click('#glance-reminder');
  await page.type('Buy compost tomorrow 09:00');
  await page.press('Enter');
  await says(page, '.toast', 'Added to Todoist · Inbox: Buy compost');
  assert.ok(todoist.tasks.some((one) => one.content === 'Buy compost'));
  assert.equal(await page.run(() => document.querySelector('#glance-reminder').value), '');
  assert.deepEqual(page.problems.filter((one) => !/502|503|Failed to load resource/.test(one)), []);
});

test('a small card alone takes the whole width, and a city says its day and how far it is', { skip }, async (t) => {
  const server = await openCalendarServer(t);
  await server.post('brief/choices', { panel: { order: ['month', 'clocks', 'tasks'], folded: [] } });
  const page = await openGlance(t, server);
  for (const city of ['Auckland', 'Honolulu']) {
    const link = '[data-widget="clocks"] [data-action="widget-inline-open"]';
    if (await page.run((css) => Boolean(document.querySelector(css)), link)) await page.click(link);
    else {
      await page.click('[data-widget="clocks"] [data-action="open-menu"]');
      await page.until(() => document.querySelector('[role="menu"] button'));
      await page.run(() => [...document.querySelectorAll('[role="menu"] button')].find((one) => /add/i.test(one.textContent)).click());
    }
    await page.until(() => document.querySelector('#glance-clock-input'));
    await page.click('#glance-clock-input');
    await page.type(city);
    await page.until(() => document.querySelector('.widget-clock-match'));
    await page.click('.widget-clock-match');
    await page.until((name) => document.querySelector('[data-widget="clocks"]').textContent.includes(name), city);
  }
  const card = await page.run(() => {
    const one = document.querySelector('[data-widget="clocks"]');
    const all = one.parentElement;
    return {
      share: one.getBoundingClientRect().width / all.getBoundingClientRect().width,
      text: one.textContent.replace(/\s+/g, ' '),
      cut: [...one.querySelectorAll('.wh > span, .pair-row > span')].filter((name) => name.scrollWidth > name.clientWidth + 1).length,
      cross: getComputedStyle(one.querySelector('.widget-row-remove')).opacity,
    };
  });
  assert.ok(card.share > 0.95, `the lone card takes ${card.share}`);
  assert.equal(card.cut, 0);
  assert.match(card.text, /[+−]\d+ h/);
  assert.equal(card.cross, '0', 'the crosses wait for the pointer or the keyboard');
  await page.run(() => document.querySelector('[data-widget="clocks"]').scrollIntoView({ block: 'center' }));
  await shot(page, '3-glance-world-clock');
  await page.run(() => document.querySelector('[data-widget="clocks"] .widget-row-remove').focus());
  await page.until(() => getComputedStyle(document.querySelector('[data-widget="clocks"] .widget-row-remove')).opacity !== '0');
  assert.deepEqual(page.problems, []);
});

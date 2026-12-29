/** What the person says that needs no AI happens at once, through the rows of the keys. Everything else goes to the agent. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { addDays, civil, named } from '../src/places/calendar/days.js';
import { plainWords } from '../src/agent/quick.js';
import { openPage } from './agent-page-helpers.mjs';
import { NO_BROWSER } from './browser.mjs';

/** Waits here, in Node, and not in the page. */
async function waitFor(check) {
  for (const end = Date.now() + 10_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 50))) if (await check()) return;
  throw new Error(`Waited too long for ${String(check)}`);
}

test('the words: dictation punctuation and a please do not matter, nothing else is guessed', () => {
  assert.equal(plainWords('Archive this, please.'), 'archive this');
  assert.equal(plainWords('  Next!  '), 'next');
  assert.equal(plainWords('Don’t archive'), 'dont archive');
});

test('next, open the second one, archive this, undo, mark as read, go to the feed: at once and without the agent', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const asked = [];
  const { app, open } = await openPage(t, { async script({ text }) { asked.push(text); return 'Yes.'; } });
  const page = await open();
  const selected = () => page.run(() => new URLSearchParams(location.search).get('item') || document.querySelector('[data-action="select-item"][aria-current="true"], [data-action="select-item"].is-selected')?.dataset.id);
  const status = async () => (await app.items()).find((item) => item.title.startsWith('Kitchen plans'))?.status;

  await page.tell('Archive this, please.');
  await page.done();
  assert.match(await page.bar(), /Archived.*Undo/);
  // Wait for both the server and the page's own archive completion (which pushes the undo entry and shows the toast).
  await page.until(() => /Archived/.test(document.querySelector('.toast')?.textContent || ''));
  await waitFor(async () => (await status()) !== 'active');
  await page.click('.agent-box [data-do="undo"]');
  await waitFor(async () => (await status()) === 'active');
  await page.until(() => /Kitchen plans/.test(document.querySelector('.detail-title')?.textContent || ''));

  // Whichever it is now: first the other, then back. What it is already, it does not undo: that goes to the agent.
  const isRead = async () => Boolean((await app.items()).find((item) => item.title.startsWith('Kitchen plans'))?.read);
  const was = await isRead();
  for (const [said, shown] of was ? [['mark as unread', /Marked as unread/], ['mark it as read', /Marked as read/]] : [['mark it as read', /Marked as read/], ['mark as unread', /Marked as unread/]]) {
    const wantsRead = !/unread/.test(said);
    await page.tell(said);
    await page.done();
    assert.match(await page.bar(), shown);
    await waitFor(async () => (await isRead()) === wantsRead);
    await page.until((want) => {
      const row = [...document.querySelectorAll('[data-action="select-item"]')].find((el) => /Kitchen plans/.test(el.textContent || ''))?.closest('.item-card');
      return Boolean(row) && row.classList.contains('is-read') === want;
    }, wantsRead);
  }
  const again = was ? 'mark as read' : 'mark as unread';
  await page.tell(again);
  await waitFor(() => asked.length === 1);
  await page.done();

  const first = await selected();
  await page.tell('next');
  await waitFor(async () => (await selected()) !== first);
  await page.tell('open the second one');
  await page.done();
  assert.match(await page.bar(), /Opened/);

  await page.tell('go to the feed');
  await page.until(() => location.pathname === '/feed');
  await page.tell('back');
  await page.until(() => location.pathname === '/mail');

  // Not a plain command: the agent gets it.
  await page.tell('archive everything from Tomas');
  await waitFor(() => asked.length === 2);
  await page.done();
  assert.deepEqual(asked, [again, 'archive everything from Tomas']);

  const times = await page.run(() => performance.getEntriesByName('agent:quick').map(({ duration }) => Math.round(duration)));
  process.stdout.write(`# from the sentence to the change, without AI: ${times.join(', ')} ms\n`);
  assert.ok(times.length >= 6 && times.every((ms) => ms < 200), times.join(', '));
  assert.deepEqual(page.problems, []);
});

test('with no AI set up: the bar is there, plain commands work at once, and a question offers AI settings', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const { app, open } = await openPage(t, { ai: { detect: async () => ({ clis: [], local: [] }) }, config: { ai: null } });
  const page = await open('/feed', '');

  await page.tell('go to mail');
  await page.until(() => location.pathname === '/mail');
  await page.done();
  assert.match(await page.bar(), /Mail/);

  const firstId = await page.run(() => document.querySelector('[data-action="select-item"][aria-current="true"], [data-action="select-item"].is-selected')?.dataset.id || null);
  await page.tell('next');
  await page.done();
  assert.match(await page.bar(), /Next/);
  await waitFor(async () => (await page.run(() => document.querySelector('[data-action="select-item"][aria-current="true"], [data-action="select-item"].is-selected')?.dataset.id || null)) !== firstId);

  for (const destination of ['calendar', 'agenda']) {
    await page.tell(`go to the ${destination}`);
    await page.until(() => location.pathname === '/calendar');
    await page.done();
    assert.match(await page.bar(), /Agenda/);

    await page.tell('go to mail');
    await page.until(() => location.pathname === '/mail');
    await page.done();
  }
  const selectedId = await page.run(() => document.querySelector('[data-action="select-item"][aria-current="true"], [data-action="select-item"].is-selected')?.dataset.id);
  const selectedStatus = async () => (await app.items()).find((item) => item.id === selectedId)?.status;

  await page.tell('archive this');
  await page.done();
  assert.match(await page.bar(), /Archived/);
  await waitFor(async () => (await selectedStatus()) !== 'active');

  await page.tell('undo');
  await page.done();
  assert.match(await page.bar(), /Undone/);
  await waitFor(async () => (await selectedStatus()) === 'active');

  assert.equal(await page.said(), '', 'Plain commands did not ask the agent');
  await page.tell('summarise my unread mail');
  await page.done();
  assert.match(await page.bar(), /Counterphase needs an AI\. Choose one in Settings\./);
  await page.click('.agent-box [data-do="open-ai"]');
  await page.until(() => Boolean(document.querySelector('.ai-dialog[open]')));
  assert.deepEqual(page.problems, []);
});

test('calendar next, previous and back move the view, and no-op commands never show a tick', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const { open } = await openPage(t, { ai: { detect: async () => ({ clis: [], local: [] }) }, config: { ai: null }, modules: [createCalendarModule()] });
  const page = await open('/calendar', '');
  const focusTitle = () => page.run(() => document.querySelector('#agenda-current')?.firstChild?.textContent?.trim() || '');
  const today = civil(Date.now()).day;
  const dateLabel = (offset) => named(addDays(today, offset), { weekday: 'long', day: 'numeric', month: 'short' });
  const showDay = (title) => waitFor(async () => (await focusTitle()) === title);
  const pickView = async (view) => {
    await page.click('[data-action="pick-calendar-view"]');
    await page.until(label => [...document.querySelectorAll('[role="menuitemradio"]')].some(button => button.textContent.trim() === label), view);
    await page.run(label => [...document.querySelectorAll('[role="menuitemradio"]')].find(button => button.textContent.trim() === label).click(), view);
  };
  const headTitle = () => page.run(() => document.querySelector('.cal-head h1')?.textContent?.trim() || '');
  const hasTick = () => page.run(() => Boolean(document.querySelector('.agent-row > svg')));

  // Agenda view: next moves a day forward, back and previous move a day back.
  await showDay('Today');
  await page.tell('next');
  await page.done();
  assert.match(await page.bar(), /Next/);
  assert.equal(await hasTick(), true);
  await showDay(dateLabel(1));

  await page.tell('back');
  await page.done();
  assert.match(await page.bar(), /Back/);
  assert.equal(await hasTick(), true);
  await showDay('Today');

  await page.tell('previous');
  await page.done();
  assert.match(await page.bar(), /Previous/);
  assert.equal(await hasTick(), true);
  await showDay(dateLabel(-1));

  // Return to today and switch to Month view: next moves a month forward, back moves a month back.
  await page.click('[data-action="calendar-today"]');
  await showDay('Today');
  await pickView('Month');
  await page.until(() => Boolean(document.querySelector('.cal-month')));
  const firstMonth = await headTitle();

  await page.tell('next');
  await page.done();
  assert.match(await page.bar(), /Next/);
  assert.equal(await hasTick(), true);
  await waitFor(async () => (await headTitle()) !== firstMonth);

  await page.tell('back');
  await page.done();
  assert.match(await page.bar(), /Back/);
  assert.equal(await hasTick(), true);
  await waitFor(async () => (await headTitle()) === firstMonth);

  // Year view has no forward/back step: never show a tick when nothing happened.
  await pickView('Year');
  await page.until(() => Boolean(document.querySelector('.cal.is-year')));
  await page.tell('next');
  await page.done();
  assert.match(await page.bar(), /That doesn’t do anything here\./);
  assert.equal(await hasTick(), false);
  assert.equal(await focusTitle(), '');

  // Feed next still moves selection when items are present.
  await page.tell('go to the feed');
  await page.until(() => location.pathname === '/feed');
  const firstFeedId = await page.run(() => document.querySelector('[data-action="select-item"][aria-current="true"], [data-action="select-item"].is-selected')?.dataset.id || null);
  await page.tell('next');
  await page.done();
  assert.match(await page.bar(), /Next/);
  assert.equal(await hasTick(), true);
  await waitFor(async () => (await page.run(() => document.querySelector('[data-action="select-item"][aria-current="true"], [data-action="select-item"].is-selected')?.dataset.id || null)) !== firstFeedId);

  assert.deepEqual(page.problems, []);
});

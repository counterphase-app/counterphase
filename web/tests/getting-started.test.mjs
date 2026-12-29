/** Tests for the rebuilt live Getting started checklist (real-state ticks, closing, Hide, restore, reduced motion). */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import calendar from '../server/modules/calendar/index.mjs';
import { createProgressModule } from '../server/modules/progress/index.mjs';
import reminders from '../server/modules/reminders/index.mjs';
import work from '../server/modules/work/index.mjs';
import { PRESS } from '../src/agent/table.js';
import {
  countGettingStartedDone,
  gettingStartedSteps,
  gettingStartedView,
  hasAgentAddedTask,
  hasCounterphaseReminder,
  hasFollowedProjectFolder,
  hasShapedBrief,
} from '../src/places/brief/gettingStarted.js';
import { GETTING_STARTED_WORDS } from '../src/places/brief/gettingStartedWords.js';
import { renderBrief } from '../src/places/brief/views.js';
import { renderWhatItDoes } from '../src/places/whatItDoes/views.js';
import { startAsk } from './ask-helpers.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';

const BRIEF_CSS = path.join(import.meta.dirname, '..', 'src', 'places', 'brief', 'brief.css');
const NOTICE_CSS = path.join(import.meta.dirname, '..', 'src', 'shared', 'notice.css');

function syntheticState(overrides = {}) {
  return {
    isServerMode: true,
    isReadOnly: false,
    query: '',
    statusFilter: 'active',
    briefDateLabel: 'Tuesday, 15 December',
    greeting: 'Good morning',
    view: { density: {}, whole: [] },
    places: [],
    items: [],
    visibleItems: [],
    felt: {},
    rules: { list: [], felt: {}, proposals: [] },
    frontPage: null,
    page: null,
    nextPage: { newCount: 0, hasSorted: false },
    start: { asksAccounts: false },
    work: { unsent: {}, open: [], isAdding: false, error: '' },
    chosen: { modules: [{ id: 'reminders', on: true }, { id: 'progress', on: true }] },
    reminders: { open: [], done: [], lists: [], suggestions: [] },
    gettingStarted: { hidden: false, stayThisVisit: true },
    server: {
      work: { today: '2026-12-15', tasks: [], projects: [], isOn: true, hasTasks: false, hasAgentTask: false },
      progress: { on: true, folders: [], projects: [] },
      agents: { list: [] },
      needs: [],
      checks: [],
      brief: { isFirstBrief: true, choices: { gettingStartedHidden: false } },
      layout: { versions: [], suggestions: [] },
    },
    ...overrides,
  };
}

test('each step ticks only from real state and never from person-only tasks or Markdown lines', () => {
  const empty = syntheticState();
  assert.equal(countGettingStartedDone(empty), 0);
  assert.equal(hasAgentAddedTask(empty), false);
  assert.equal(hasCounterphaseReminder(empty), false);
  assert.equal(hasFollowedProjectFolder(empty), false);
  assert.equal(hasShapedBrief(empty), false);

  // Person-added task or Markdown list line does NOT tick step 1.
  const personTask = syntheticState({
    server: {
      ...empty.server,
      work: {
        ...empty.server.work,
        hasTasks: true,
        hasAgentTask: false,
        tasks: [
          { id: 't-person', title: 'Buy milk', state: 'todo' },
          { id: 't-line', title: 'File task', isLine: true, from: 'Your list', state: 'todo' },
        ],
      },
    },
  });
  assert.equal(hasAgentAddedTask(personTask), false);
  assert.equal(countGettingStartedDone(personTask), 0);

  // Agent-added task DOES tick step 1.
  const agentTask = syntheticState({
    server: {
      ...empty.server,
      work: {
        ...empty.server.work,
        hasTasks: true,
        hasAgentTask: true,
        tasks: [{ id: 't-agent', title: 'Draft notes', agent: 'claude', from: 'Claude', state: 'todo' }],
      },
    },
  });
  assert.equal(hasAgentAddedTask(agentTask), true);
  assert.equal(countGettingStartedDone(agentTask), 1);

  // Counterphase reminder (open or done) ticks step 2.
  const withOpenReminder = syntheticState({ reminders: { open: [{ id: 'r1', title: 'Call bank' }], done: [] } });
  const withDoneReminder = syntheticState({ reminders: { open: [], done: [{ id: 'r2', title: 'Paid bill', doneAt: Date.now() }] } });
  assert.equal(hasCounterphaseReminder(withOpenReminder), true);
  assert.equal(hasCounterphaseReminder(withDoneReminder), true);

  // Followed project folder ticks step 3.
  const withFolder = syntheticState({
    server: { ...empty.server, progress: { on: true, folders: [{ id: 'f1', folder: '/tmp/app' }], projects: [] } },
  });
  assert.equal(hasFollowedProjectFolder(withFolder), true);

  // More, Less, or This mattered ticks step 4.
  assert.equal(hasShapedBrief(syntheticState({ felt: { a1: 'more' } })), true);
  assert.equal(hasShapedBrief(syntheticState({ felt: { a1: 'less' } })), true);
  assert.equal(hasShapedBrief(syntheticState({ items: [{ id: 'a1', kind: 'reading', title: 'Story', mattered: true }] })), true);
});

test('markup uses Comms verbatim copy, keeps order when done, keeps setup below Needs you, and respects reduced motion', async () => {
  assert.equal(PRESS['brief-hide-getting-started'], 'person');
  assert.equal(PRESS['brief-dismiss-getting-started-step'], 'person');
  assert.equal(PRESS['brief-show-getting-started'], 'person');
  assert.equal(PRESS['brief-shape-try'], 'see');

  const twoDone = syntheticState({
    reminders: { open: [{ id: 'r1', title: 'Send form' }], done: [] },
    felt: { a1: 'more' },
    server: {
      ...syntheticState().server,
      needs: [{ id: 'reminder:r1', kind: 'reminder', title: 'Send form', detail: 'Due now' }],
    },
  });
  const html = renderBrief(twoDone);

  assert.ok(!html.includes('class="brief-shape"'), 'separate Shape your Brief card is removed');
  assert.ok(html.includes('class="gs-chip"'), 'neutral header chip is rendered');
  assert.ok(html.includes('aria-label="2 of 4 steps done">2 of 4</span>'));
  assert.ok(html.includes('aria-label="Hide Getting started" title="Hide Getting started">'));
  assert.ok(!html.includes('Goes away once you’re set up.'));
  assert.ok(html.indexOf('id="part-needs"') < html.indexOf('class="brief-getting-started"'), 'Needs you precedes Getting started');

  // Order stays fixed: task, reminder, shape, projects.
  const order = [...html.matchAll(/<li class="gs-row[^"]*" data-step="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['task', 'reminder', 'shape', 'projects']);

  // Done steps remove hint, action button and dismiss button; undone steps keep all three.
  assert.ok(html.includes('id="brief-setup-tasks"'));
  assert.ok(html.includes('data-action="brief-dismiss-getting-started-step" data-step="task"'));
  assert.ok(!html.includes('id="brief-add-reminder"'));
  assert.ok(!html.includes('data-action="brief-dismiss-getting-started-step" data-step="reminder"'));
  assert.ok(html.includes('id="brief-setup-projects"'));
  assert.ok(html.includes('data-action="brief-dismiss-getting-started-step" data-step="projects"'));
  assert.ok(!html.includes('id="brief-shape-try"'));

  // Dismissing a step removes it from the list and updates the counter to 2 of 3.
  const oneDismissed = syntheticState({
    reminders: { open: [{ id: 'r1', title: 'Send form' }], done: [] },
    felt: { a1: 'more' },
    gettingStarted: { hidden: false, dismissed: ['projects'], stayThisVisit: true },
    server: {
      ...twoDone.server,
      brief: { isFirstBrief: true, choices: { gettingStartedHidden: false, gettingStartedDismissed: ['projects'] } },
    },
  });
  const dismissedHtml = renderBrief(oneDismissed);
  assert.ok(dismissedHtml.includes('aria-label="2 of 3 steps done">2 of 3</span>'));
  assert.ok(!dismissedHtml.includes('data-step="projects"'));

  // Closing line appears and meta line hides when all remaining steps are done.
  const remainingDone = syntheticState({
    reminders: { open: [{ id: 'r1', title: 'Send form' }], done: [] },
    felt: { a1: 'more' },
    gettingStarted: { hidden: false, dismissed: ['task', 'projects'], stayThisVisit: true },
    server: {
      ...twoDone.server,
      brief: { isFirstBrief: true, choices: { gettingStartedHidden: false, gettingStartedDismissed: ['task', 'projects'] } },
    },
  });
  const remainingDoneHtml = renderBrief(remainingDone);
  assert.ok(remainingDoneHtml.includes('aria-label="2 of 2 steps done">2 of 2</span>'));
  assert.ok(remainingDoneHtml.includes(GETTING_STARTED_WORDS.closing));
  assert.ok(!remainingDoneHtml.includes('class="gs-meta"'));

  // Closing line appears when all 4 are done during this visit, and disappears on a fresh open.
  const allDoneSameVisit = syntheticState({
    gettingStarted: { hidden: false, stayThisVisit: true },
    reminders: { open: [{ id: 'r1', title: 'Send form' }], done: [] },
    felt: { a1: 'more' },
    server: {
      ...syntheticState().server,
      work: { ...syntheticState().server.work, hasAgentTask: true },
      progress: { on: true, folders: [{ id: 'f1', folder: '/tmp/app' }], projects: [] },
    },
  });
  const doneHtml = renderBrief(allDoneSameVisit);
  assert.ok(doneHtml.includes('4 of 4'));
  assert.ok(doneHtml.includes(GETTING_STARTED_WORDS.closing));
  assert.equal((doneHtml.match(/class="gs-row is-done"/g) || []).length, 4);

  const allDoneNextOpen = { ...allDoneSameVisit, gettingStarted: { hidden: false, stayThisVisit: false } };
  assert.equal(gettingStartedView(allDoneNextOpen), null);
  assert.equal(renderBrief(allDoneNextOpen).includes('brief-getting-started'), false);

  // What Counterphase can do has the restore line and button verbatim.
  const widHtml = renderWhatItDoes();
  assert.ok(widHtml.includes(GETTING_STARTED_WORDS.restoreLine));
  assert.ok(widHtml.includes(GETTING_STARTED_WORDS.restoreButton));
  assert.ok(widHtml.includes('data-action="brief-show-getting-started"'));

  // Reduced motion rule disables transitions on checklist controls.
  const css = await fs.readFile(BRIEF_CSS, 'utf8');
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.gs-ring[^}]*transition:\s*none/s);
  // Sunk ground uses --card2, 1px dashed border, no shadow, radius --r-card.
  assert.match(css, /\.brief-getting-started\s*\{[^}]*background:\s*var\(--card2\)/);
  assert.match(css, /\.brief-getting-started\s*\{[^}]*border:\s*1px dashed #c9d0da/);
  assert.match(css, /\.brief-getting-started\s*\{[^}]*box-shadow:\s*none/);
  assert.match(css, /\.brief-getting-started\s*\{[^}]*border-radius:\s*var\(--r-card\)/);
  // Toast Undo is plain, not violet.
  const noticeCss = await fs.readFile(NOTICE_CSS, 'utf8');
  assert.ok(!noticeCss.includes('#c9b6ff'), 'toast button must not be violet');
  // Fixed 4 steps exported cleanly.
  assert.equal(gettingStartedSteps(twoDone).length, 4);
});

test('browser flow: live ticks across all 4 steps, persistent Hide, restore link, gone when all are done', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-gs-live-'));
  const projDir = path.join(fakeHome, 'demo-project');
  await fs.mkdir(projDir, { recursive: true });
  await fs.writeFile(path.join(projDir, 'STATUS.md'), '# Demo Project\n\n- now: Ship live checklist\n', 'utf8');
  t.after(() => fs.rm(fakeHome, { recursive: true, force: true }));

  async function script({ text, use }) {
    if (text.includes('Write release notes')) {
      await use('list_work', {});
      await use('update_work', {
        tasks: [{ id: 'release-notes', title: 'Write release notes', doneLooksLike: 'Notes reviewed.', state: 'todo', when: 'today' }],
      });
      return 'Added to today.';
    }
    return 'Ready.';
  }

  const app = await startAsk(t, {
    script,
    modules: [work, createProgressModule({ projectsHome: fakeHome }), reminders, calendar],
  });
  await app.call('work/settings', { isOn: true });
  const { modules: mods } = await app.call('choices/modules');
  await app.call('choices/modules', {
    modules: mods.map(({ ready: _ready, ...one }) => (['progress', 'reminders'].includes(one.id) ? { ...one, on: true } : one)),
  });

  const browser = await openBrowser();
  t.after(() => browser.close());
  const before = `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`;
  const page = await browser.page(`${app.origin}/`, { before, width: 1440, height: 900 });

  // Starts at 0 of 4.
  await page.until(() => document.querySelector('#brief-setup-tasks') && document.querySelector('.brief-getting-started .gs-count')?.textContent?.trim() === '0 of 4');

  // On the one-page Brief the checklist is one closed row under the columns, which the person opens.
  const isOpen = () => document.querySelector('details[data-key="brief-setup"]')?.open;
  assert.equal(await page.run(isOpen), false, 'closed at rest');
  await page.click('details[data-key="brief-setup"] > summary > span');
  await page.until(isOpen);

  // Step 1: agent adds a task via Ask -> ticks live to 1 of 4 without reload.
  await page.click('#brief-setup-tasks');
  await page.until(() => document.querySelector('#ask-input'));
  await page.click('#ask-input');
  await page.type('Write release notes');
  await page.press('Enter');
  await page.until(() => document.querySelector('.brief-getting-started .gs-count')?.textContent?.trim() === '1 of 4');
  assert.equal(await page.run(() => document.querySelector('.gs-row[data-step="task"]')?.dataset.done), 'true');

  // Step 2: Try it drafts the reminder example in Ask without leaving Brief; adding a reminder ticks live to 2 of 4.
  await page.click('#brief-add-reminder');
  await page.until(() => document.querySelector('#ask-input')?.value === 'Remind me to buy eggs tomorrow');
  assert.equal(await page.run(() => Boolean(document.querySelector('.brief-getting-started'))), true);
  await page.click('#ask-input');
  await page.press('Enter');
  // Ask shows the reminder for review: nothing is added until the person presses Add reminder.
  const add = '.ask-conversation button[form^="ask-review-"]';
  await page.until((css) => document.querySelector(css)?.textContent === 'Add reminder', add);
  assert.equal(await page.run(() => document.querySelector('.brief-getting-started .gs-count')?.textContent?.trim()), '1 of 4');
  await page.click(add);
  await page.until(() => document.querySelector('.brief-getting-started .gs-count')?.textContent?.trim() === '2 of 4');
  assert.equal(await page.run(() => document.querySelector('.gs-row[data-step="reminder"]')?.dataset.done), 'true');

  // Per-step dismiss removes the row, updates count to 2 of 3, and Undo restores it.
  await page.click('.gs-step-dismiss[data-step="projects"]');
  await page.until(() => document.querySelector('.brief-getting-started .gs-count')?.textContent?.trim() === '2 of 3');
  assert.equal(await page.run(() => Boolean(document.querySelector('.gs-row[data-step="projects"]'))), false);
  const stepToast = await page.run(() => document.querySelector('.toast')?.textContent || '');
  assert.match(stepToast, /Step hidden/);
  await page.click('.toast [data-action="undo"]');
  await page.until(() => document.querySelector('.brief-getting-started .gs-count')?.textContent?.trim() === '2 of 4');
  assert.equal(await page.run(() => Boolean(document.querySelector('.gs-row[data-step="projects"]'))), true);

  // Step 3: choose a project folder via the local chooser -> ticks live to 3 of 4 without reload.
  await page.click('#brief-setup-projects');
  await page.until(() => document.querySelector('#project-chooser-form input[name="pick"]'));
  await page.run(() => {
    const first = document.querySelector('#project-chooser-form input[name="pick"]');
    first.checked = true;
  });
  await page.click('#project-chooser-form button[type="submit"]');
  await page.until(() => !document.querySelector('#project-chooser-form'));
  await page.until(() => document.querySelector('.brief-getting-started .gs-count')?.textContent?.trim() === '3 of 4');
  assert.equal(await page.run(() => document.querySelector('.gs-row[data-step="projects"]')?.dataset.done), 'true');

  // Hide closes it at once, shows toast with Undo, Undo restores it, then hiding again persists across reload.
  const hide = 'details[data-key="brief-setup"] > summary [data-action="brief-hide-getting-started"]';
  await page.click(hide);
  await page.until(() => !document.querySelector('.brief-getting-started'));
  const hideToast = await page.run(() => document.querySelector('.toast')?.textContent || '');
  assert.match(hideToast, /Getting started is hidden\./);
  await page.click('.toast [data-action="undo"]');
  await page.until(() => Boolean(document.querySelector('.brief-getting-started')));

  await page.click(hide);
  await page.until(() => !document.querySelector('.brief-getting-started'));
  let choices;
  for (let i = 0; i < 40; i += 1) {
    choices = await app.call('brief/choices');
    if (choices.choices.gettingStartedHidden === true) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(choices.choices.gettingStartedHidden, true);

  await page.goTo(`${app.origin}/`);
  await page.until(() => Boolean(document.querySelector('.bd')));
  assert.equal(await page.run(() => Boolean(document.querySelector('.brief-getting-started'))), false);

  // The button in What Counterphase can do restores it and shows the toast. The page's way in from the menu and
  // Settings was set aside on 21 December (docs/DEFERRED.md), so it is opened by its address.
  await page.goTo(`${app.origin}/what-it-does`);
  await page.until(() => Boolean(document.querySelector('#wid-show-getting-started')));
  await page.click('#wid-show-getting-started');
  await page.until(() => document.querySelector('.brief-getting-started .gs-count')?.textContent?.trim() === '3 of 4');
  const toast = await page.run(() => document.querySelector('.toast')?.textContent || '');
  assert.match(toast, /Getting started is back on your Brief\./);

  // Step 4: More like this on a row of the Brief is the last step. With all done the one-page Brief drops the row.
  const more = '.bd .br [data-action="brief-more"]';
  await page.until((css) => document.querySelector(css), more);
  await page.run((css) => document.querySelector(css).click(), more);
  await page.until(() => !document.querySelector('.brief-getting-started'));
  assert.equal(await page.run(() => document.querySelector('details[data-key="brief-setup"]')), null);

  // Next open (reload): panel is gone.
  await page.goTo(`${app.origin}/`);
  await page.until(() => Boolean(document.querySelector('.bd')));
  assert.equal(await page.run(() => Boolean(document.querySelector('.brief-getting-started'))), false);

  // Asked for again with every step done, it says so and doesn't claim that anything is back.
  await page.goTo(`${app.origin}/what-it-does`);
  await page.until(() => Boolean(document.querySelector('#wid-show-getting-started')));
  await page.click('#wid-show-getting-started');
  await page.until(() => document.querySelector('.toast')?.textContent.includes('All the Getting started steps are done.'));
  assert.deepEqual(page.problems, []);
});

/** Unit tests for Getting started in place (header line, order, Ask draft, Shape/Journal expand, result lines, no navigation). */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { briefActions, REMINDER_EXAMPLE, TASK_EXAMPLE } from '../src/places/brief/actions.js';
import { GETTING_STARTED_WORDS } from '../src/places/brief/gettingStartedWords.js';
import { renderGettingStarted } from '../src/places/brief/views.js';

const BRIEF_CSS = path.join(import.meta.dirname, '..', 'src', 'places', 'brief', 'brief.css');

const stripTags = (html) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

function makeState(overrides = {}) {
  return {
    isServerMode: true,
    isReadOnly: false,
    query: '',
    statusFilter: 'active',
    felt: {},
    rules: { list: [], felt: {}, proposals: [] },
    items: [],
    chosen: { modules: [{ id: 'reminders', on: true }, { id: 'progress', on: true }] },
    reminders: { open: [], done: [], lists: [], suggestions: [] },
    gettingStarted: { hidden: false, dismissed: [], stayThisVisit: true, shapeOpen: false, journalOpen: false, journalShare: false },
    server: {
      work: { today: '2026-12-16', tasks: [], projects: [], isOn: true, hasTasks: false, hasAgentTask: false },
      progress: { on: true, folders: [], projects: [] },
      journal: { enabled: false, inviteDeclined: false, shareWithAgent: false },
      agents: { list: [] },
      ask: { total: 0 },
      ai: { state: 'ready' },
      brief: { isFirstBrief: true, choices: { gettingStartedHidden: false, gettingStartedDismissed: [] } },
      layout: { versions: [], suggestions: [] },
    },
    ...overrides,
  };
}

test('header line renders both responsive variants and hides when all steps are done', () => {
  const html = renderGettingStarted(makeState());
  assert.ok(html.includes(`<span class="gs-wide-only">${GETTING_STARTED_WORDS.headerWide}</span>`));
  assert.ok(html.includes(`<span class="gs-narrow-only">${GETTING_STARTED_WORDS.headerNarrow}</span>`));
  assert.equal(GETTING_STARTED_WORDS.headerWide, 'Open Ask in the side panel to talk to your agent.');
  assert.equal(GETTING_STARTED_WORDS.headerNarrow, 'Open Ask to talk to your agent.');

  const allDone = makeState({
    felt: { a1: 'more' },
    reminders: { open: [{ id: 'r1', title: 'Buy eggs', due: 'Tomorrow' }], done: [] },
    server: {
      ...makeState().server,
      work: { ...makeState().server.work, hasAgentTask: true, tasks: [{ id: 't1', title: 'Renew passport', agent: 'ask', from: 'Ask' }] },
      progress: { on: true, folders: [{ id: 'f1', folder: '/tmp/app' }], projects: [] },
    },
  });
  const doneHtml = renderGettingStarted(allDone);
  assert.ok(doneHtml.includes(GETTING_STARTED_WORDS.closing));
  assert.ok(!doneHtml.includes(GETTING_STARTED_WORDS.headerWide));
  assert.ok(!doneHtml.includes(GETTING_STARTED_WORDS.headerNarrow));
});

test('step order and verbatim words match spec', () => {
  const html = renderGettingStarted(makeState());
  const order = [...html.matchAll(/<li class="gs-row[^"]*" data-step="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['task', 'reminder', 'shape', 'projects', 'journal']);

  const expected = [
    ['Add a task with your agent', 'Tell your agent what you want to finish today, and it appears in your Brief.', 'Try it'],
    ['Add a reminder', 'Tell your agent. The reminder shows in your Brief when it’s due.', 'Try it'],
    ['Shape your Brief', 'Use More or Less on an item to shape your Brief. You can also tell your agent what you want to see.', 'Show me'],
    ['Choose project folders', 'Follow progress from folders on this computer. Or ask your agent to find your projects.', 'Choose folders'],
    ['Start a journal', 'Keep a daily journal in your Brief. Sharing with your agent is off by default.', 'Start a journal'],
  ];
  for (const [title, hint, button] of expected) {
    assert.ok(html.includes(title), `missing title: ${title}`);
    assert.ok(html.includes(hint), `missing hint: ${hint}`);
    assert.ok(html.includes(`<span class="gs-action-label">${button}</span>`), `missing button: ${button}`);
  }
  assert.ok(html.includes('aria-label="0 of 4 steps done">0 of 4</span>'));
});

test('Try it for task and reminder calls openPanel("ask") and openAsk with draft, never prompt', () => {
  const calls = [];
  const store = {
    getState: () => ({ ask: { draft: '' }, server: { ask: { total: 0 }, ai: { state: 'ready' } } }),
    openPanel: (...args) => calls.push(['openPanel', args]),
    openAsk: (...args) => calls.push(['openAsk', args]),
    setSection: (...args) => calls.push(['setSection', args]),
  };

  briefActions['brief-setup-tasks']({ store });
  assert.deepEqual(calls, [
    ['openPanel', ['ask']],
    ['openAsk', [undefined, { isNew: true, draft: TASK_EXAMPLE, exampleLabel: true }]],
  ]);
  assert.equal('prompt' in calls[1][1][1], false);

  calls.length = 0;
  briefActions['brief-add-reminder']({ store });
  assert.deepEqual(calls, [
    ['openPanel', ['ask']],
    ['openAsk', [undefined, { isNew: true, draft: REMINDER_EXAMPLE, exampleLabel: true }]],
  ]);
  assert.equal('prompt' in calls[1][1][1], false);
});

test('Try it never overwrites an existing Ask draft', () => {
  const calls = [];
  const storeWithStateDraft = {
    getState: () => ({ ask: { draft: 'Already typing something' }, server: { ask: { total: 0 }, ai: { state: 'ready' } } }),
    openPanel: (...args) => calls.push(['openPanel', args]),
    openAsk: (...args) => calls.push(['openAsk', args]),
  };
  briefActions['brief-setup-tasks']({ store: storeWithStateDraft });
  assert.deepEqual(calls, [
    ['openPanel', ['ask']],
    ['openAsk', [undefined, { isNew: false }]],
  ]);
  assert.equal('draft' in calls[1][1][1], false);
  assert.equal('prompt' in calls[1][1][1], false);

  calls.length = 0;
  const storeWithInputDraft = {
    getState: () => ({ ask: { draft: '' }, server: { ask: { total: 0 }, ai: { state: 'ready' } } }),
    openPanel: (...args) => calls.push(['openPanel', args]),
    openAsk: (...args) => calls.push(['openAsk', args]),
  };
  const root = { querySelector: (sel) => (sel === '#ask-input' ? { value: 'Draft in textarea' } : null) };
  briefActions['brief-add-reminder']({ store: storeWithInputDraft, root });
  assert.deepEqual(calls, [
    ['openPanel', ['ask']],
    ['openAsk', [undefined, { isNew: false }]],
  ]);
  assert.equal('draft' in calls[1][1][1], false);
  assert.equal('prompt' in calls[1][1][1], false);
});

test('expanded Shape row contains .wishes with Less then More, no This mattered, and aria-hidden', () => {
  const state = makeState({
    gettingStarted: { hidden: false, dismissed: [], stayThisVisit: true, shapeOpen: true, journalOpen: false, journalShare: false },
  });
  const html = renderGettingStarted(state);
  const expandMatch = html.match(/<div class="gs-expand gs-shape-expand"[\s\S]*?<\/div>\s*<\/li>/);
  assert.ok(expandMatch, 'shape expand block renders');
  const expand = expandMatch[0];
  assert.ok(expand.includes('class="gs-shape-picture" aria-hidden="true" inert'));
  assert.ok(expand.includes('class="wishes"'));
  assert.ok(!expand.includes('This mattered'));
  const lessPos = expand.indexOf('data-action="less"');
  const morePos = expand.indexOf('data-action="more"');
  assert.ok(lessPos > 0 && morePos > 0 && lessPos < morePos, 'Less comes before More in .wishes');
});

test('expanded Journal row shows location, Less private switch (note only when on), and Start journal button', async () => {
  const offState = makeState({
    gettingStarted: { hidden: false, dismissed: [], stayThisVisit: true, shapeOpen: false, journalOpen: true, journalShare: false },
  });
  const offHtml = renderGettingStarted(offState);
  assert.ok(offHtml.includes('Where entries are saved'));
  assert.ok(offHtml.includes('On this computer.'));
  assert.ok(offHtml.includes('Let your agent read your journal'));
  assert.ok(offHtml.includes('Less private'));
  assert.ok(offHtml.includes('role="switch"'));
  assert.ok(offHtml.includes('aria-checked="false"'));
  assert.ok(!offHtml.includes(GETTING_STARTED_WORDS.journalShareNote), 'share note is hidden while switch is off');
  assert.ok(offHtml.includes('class="gs-action gs-journal-start" id="brief-journal-start" data-action="brief-journal-start">Start journal</button>'));

  const onState = makeState({
    gettingStarted: { hidden: false, dismissed: [], stayThisVisit: true, shapeOpen: false, journalOpen: true, journalShare: true },
  });
  const onHtml = renderGettingStarted(onState);
  assert.ok(onHtml.includes('aria-checked="true"'));
  assert.ok(onHtml.includes(GETTING_STARTED_WORDS.journalShareNote), 'share note appears when switch is on');

  const calls = [];
  const store = {
    getState: () => onState,
    async setJournalSettings(patch) {
      calls.push(['setJournalSettings', patch]);
      return { ok: true };
    },
    toggleGettingStartedJournal: (v) => calls.push(['toggleGettingStartedJournal', v]),
    toggleJournalFold: (v) => calls.push(['toggleJournalFold', v]),
    setSection: (...args) => calls.push(['setSection', args]),
  };
  await briefActions['brief-journal-start']({ store });
  assert.deepEqual(calls, [
    ['setJournalSettings', { enabled: true, shareWithAgent: true }],
    ['toggleGettingStartedJournal', false],
    ['toggleJournalFold', false],
  ]);
});

test('done result lines for task, reminder, folders (singular/plural), and journal, with and without due/when and title fallback', async () => {
  // With due / when and 1 folder
  const withDetails = makeState({
    reminders: { open: [{ id: 'r1', title: 'Buy eggs', due: 'Tomorrow' }], done: [] },
    server: {
      ...makeState().server,
      work: {
        ...makeState().server.work,
        hasAgentTask: true,
        tasks: [
          { id: 't1', title: 'Older task', agent: 'ask', from: 'Ask', changedAt: 100 },
          { id: 't2', title: 'Renew my passport', due: 'Before March', agent: 'ask', from: 'Ask', changedAt: 200 },
        ],
      },
      progress: { on: true, folders: [{ id: 'f1', folder: '/tmp/one' }], projects: [] },
      journal: { enabled: true, inviteDeclined: false, shareWithAgent: false },
    },
  });
  const html1 = renderGettingStarted(withDetails);
  assert.ok(html1.includes('<p class="gs-step-hint gs-result"><b>Added:</b> Renew my passport · Before March</p>'));
  assert.ok(html1.includes('<p class="gs-step-hint gs-result"><b>Reminder set:</b> Buy eggs · Tomorrow</p>'));
  assert.ok(html1.includes('<p class="gs-step-hint gs-result"><b>Following 1 folder</b> · <button type="button" class="gs-result-btn" data-action="brief-setup-projects">Change</button></p>'));
  assert.ok(html1.includes('<p class="gs-step-hint gs-result">Your journal is on. Today’s page is in your Brief.</p>'));
  assert.ok(!html1.includes('id="brief-setup-tasks"'));
  assert.ok(!html1.includes('id="brief-add-reminder"'));
  assert.ok(!html1.includes('id="brief-setup-projects"'));
  assert.ok(!html1.includes('id="brief-setup-journal"'));

  // Without due / when and multiple folders
  const withoutDue = makeState({
    reminders: { open: [{ id: 'r1', title: 'Call bank' }], done: [] },
    server: {
      ...makeState().server,
      work: {
        ...makeState().server.work,
        hasAgentTask: true,
        tasks: [{ id: 't1', title: 'Send slides', agent: 'ask', from: 'Ask' }],
      },
      progress: {
        on: true,
        folders: [{ id: 'f1', folder: '/tmp/a' }, { id: 'f2', folder: '/tmp/b' }, { id: 'f3', folder: '/tmp/c' }],
        projects: [],
      },
    },
  });
  const html2 = renderGettingStarted(withoutDue);
  assert.ok(html2.includes('<p class="gs-step-hint gs-result"><b>Added:</b> Send slides</p>'));
  assert.ok(!html2.includes('Send slides ·'));
  assert.ok(html2.includes('<p class="gs-step-hint gs-result"><b>Reminder set:</b> Call bank</p>'));
  assert.ok(!html2.includes('Call bank ·'));
  assert.ok(html2.includes('<p class="gs-step-hint gs-result"><b>Following 3 folders</b> · <button type="button" class="gs-result-btn" data-action="brief-setup-projects">Change</button></p>'));

  // Title unavailable fallback -> just the label part
  const noTitles = makeState({
    reminders: { open: [{ id: 'r1', title: '' }], done: [] },
    server: {
      ...makeState().server,
      work: { ...makeState().server.work, hasAgentTask: true, tasks: [] },
    },
  });
  const html3 = renderGettingStarted(noTitles);
  assert.ok(html3.includes('<p class="gs-step-hint gs-result"><b>Added</b></p>'));
  assert.ok(html3.includes('<p class="gs-step-hint gs-result"><b>Reminder set</b></p>'));
  assert.equal(stripTags('<p class="gs-step-hint gs-result"><b>Added</b></p>'), 'Added');

  // CSS overrides .is-done b so result labels stay ink weight 600 with no line-through
  const css = await fs.readFile(BRIEF_CSS, 'utf8');
  assert.match(css, /\.gs-row\.is-done\s+\.gs-result\s+b\s*\{[^}]*color:\s*var\(--ink\)[^}]*font-weight:\s*600[^}]*text-decoration:\s*none/s);
});

test('no step markup uses href and no step action calls setSection', async () => {
  const states = [
    makeState(),
    makeState({ gettingStarted: { hidden: false, dismissed: [], stayThisVisit: true, shapeOpen: true, journalOpen: true, journalShare: true } }),
    makeState({
      felt: { a1: 'more' },
      reminders: { open: [{ id: 'r1', title: 'Buy eggs', due: 'Tomorrow' }], done: [] },
      server: {
        ...makeState().server,
        work: { ...makeState().server.work, hasAgentTask: true, tasks: [{ id: 't1', title: 'Task', agent: 'ask', from: 'Ask' }] },
        progress: { on: true, folders: [{ id: 'f1', folder: '/tmp/a' }], projects: [] },
        journal: { enabled: true, inviteDeclined: false, shareWithAgent: false },
      },
    }),
  ];
  for (const state of states) {
    const html = renderGettingStarted(state);
    assert.ok(!/\bhref\s*=/.test(html), 'Getting started must never render href links');
  }

  const navCalls = [];
  const calls = [];
  const store = {
    getState: () => makeState(),
    setSection: (...args) => navCalls.push(args),
    openPanel: (...args) => calls.push(['openPanel', args]),
    openAsk: (...args) => calls.push(['openAsk', args]),
    openProjectChooser: (...args) => calls.push(['openProjectChooser', args]),
    toggleGettingStartedShape: (...args) => calls.push(['toggleGettingStartedShape', args]),
    toggleGettingStartedJournal: (...args) => calls.push(['toggleGettingStartedJournal', args]),
    toggleGettingStartedJournalShare: (...args) => calls.push(['toggleGettingStartedJournalShare', args]),
    setJournalSettings: async (...args) => {
      calls.push(['setJournalSettings', args]);
      return { ok: true };
    },
    toggleJournalFold: (...args) => calls.push(['toggleJournalFold', args]),
  };

  for (const action of [
    'brief-setup-tasks',
    'brief-add-reminder',
    'brief-shape-try',
    'brief-setup-projects',
    'brief-setup-journal',
    'brief-journal-share',
    'brief-journal-start',
  ]) {
    await briefActions[action]({ store });
  }
  assert.deepEqual(navCalls, [], 'no Getting started step action may call setSection');
  assert.ok(calls.some(([name]) => name === 'openProjectChooser'));
});

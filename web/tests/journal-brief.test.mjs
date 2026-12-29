/** The optional Journal: off by default, under the day on the one-page Brief when on. Its old setup step stays archived. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import journal from '../server/modules/journal/index.mjs';
import { newRecord } from '../server/modules/start/record.mjs';
import { renderBrief } from '../src/places/brief/views.js';
import { briefControls } from '../src/places/brief/settings.js';
import { hiddenPartNames } from '../src/places/brief/parts.js';
import { countGettingStartedDone, gettingStartedSteps, gettingStartedView } from '../src/places/brief/gettingStarted.js';
import { journalActions, journalChanges, journalForms } from '../src/places/journal/actions.js';
import { renderBriefJournal, renderStartJournalStep } from '../src/places/journal/views.js';
import { stepBeside, stepsOf } from '../src/places/start/model.js';
import { renderStart } from '../src/places/start/views.js';
import { CHOICES, PRESS } from '../src/agent/table.js';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';
import { openNew } from './start-helpers.mjs';

const ALL_USE = { mail: true, calendar: true, articles: true, podcasts: true, video: true, social: true, tasks: true };
const makeStart = (more = {}) => ({
  isOpen: true, isReady: true, isBusy: false, isLookingUp: false, problem: '', lookupProblem: '',
  hasNewer: false, showsAll: false, isAgain: false, hasBegun: false, way: 'steps', step: 'journal',
  use: ALL_USE, followed: [], topics: [], chosen: [], named: [], added: [], off: [], newest: {},
  missed: [], asks: [], asksAccounts: false, openedBy: null, ai: null, ...more,
});

function makeBriefState(journalState, { hidden = [], gsDismissed = [] } = {}) {
  return {
    isServerMode: true,
    isReadOnly: false,
    visibleSectionIds: ['today'],
    query: '',
    statusFilter: 'active',
    briefDateLabel: 'Tuesday, 15 December',
    items: [],
    visibleItems: [],
    places: [{ id: 'today', label: 'Brief', sections: ['today'] }, { id: 'saved', label: 'Saved', sections: ['saved'] }],
    frontPage: { preparing: false },
    page: null,
    start: { isOpen: false, asks: [], asksAccounts: false },
    gettingStarted: { hidden: false, dismissed: gsDismissed, stayThisVisit: true },
    journal: { isFolded: false, editingId: '', error: '', isBusy: false, draftPictures: [], draftAudio: [], draftLinks: [], mediaCache: {} },
    server: {
      ai: { state: 'ready', label: 'Codex' },
      checks: [],
      brief: { choices: { parts: { order: [], hidden }, greeting: 'warm', name: '', days: [], birthday: '', gettingStartedHidden: false, gettingStartedDismissed: gsDismissed } },
      journal: journalState,
    },
  };
}

test('the Journal stands on the one-page Brief only while it is on, with the way to earlier entries', async (t) => {
  const app = await openReaders(t, { accounts: [], modules: [journal] });

  // 1. Default state: off, inviteDeclined false, shareWithAgent false
  const initial = (await app.person('/api/journal/list')).body;
  assert.equal(initial.enabled, false);
  assert.equal(initial.inviteDeclined, false);
  assert.equal(initial.shareWithAgent, false);

  const head = () => '<header>Journal</header>';
  const offState = makeBriefState(initial);

  // No separate invite block in Brief when journal is off
  assert.equal(renderBriefJournal(offState, head, new Date('2026-12-15T10:00:00')), '');

  // Optional step appears inside Getting started with dim Optional tag, outline Start button, per-step ×, and does NOT count in "0 of 4"
  const gsView = gettingStartedView(offState);
  assert.equal(gsView.doneCount, 0);
  assert.equal(gsView.total, 3);
  assert.equal(countGettingStartedDone(offState), 0);
  assert.ok(gettingStartedSteps(offState).some((s) => s.id === 'journal' && s.optional === true));

  const briefHtml = renderBrief(offState);
  assert.match(briefHtml, /data-step="journal"/);
  assert.doesNotMatch(briefHtml, /id="part-journal"|id="brief-journal-input"/);

  // The Getting started row and the invite switch it on.
  let current = initial;
  let folded = true;
  const fakeStore = {
    getState: () => makeBriefState(current),
    async setJournalSettings(patch) {
      const res = await app.person('/api/journal/settings', patch);
      assert.equal(res.status, 200);
      current = res.body;
      return res.body;
    },
    toggleJournalFold(v) { folded = v; },
    chooseForBrief() {},
  };

  await journalActions['journal-invite-start']({ store: fakeStore });
  assert.equal(current.enabled, true);
  assert.equal(folded, false);

  const onState = makeBriefState(current);
  assert.equal(countGettingStartedDone(onState), 0, 'enabling optional journal still does not count toward x of 4');
  const onHtml = renderBriefJournal(onState, head, new Date('2026-12-15T10:00:00'));
  assert.match(onHtml, /<textarea rows="5" id="brief-journal-input" name="text" maxlength="10000"[^>]*><\/textarea>/);
  assert.match(onHtml, /class="journal-prompt"/);
  assert.match(briefControls.briefParts(onState), /id="brief-part-journal"/);
  const board = { ...onState, items: [], reminders: { open: [] }, panel: { order: [] } };
  assert.match(renderBrief(board, true), /id="part-journal"[\s\S]*id="brief-journal-input"/);
  assert.match(onHtml, /<section class="bd-journal"[^>]*data-closed/);
  assert.doesNotMatch(renderBrief({ ...board, server: { ...board.server, journal: initial } }, true), /journal-card|id="part-journal"/);
  const written = { ...current, entries: [{ id: 'jrn-1', day: '2026-12-10', at: 1, time: '21:00', prompt: '', text: 'Made up', pictures: [], audio: [], links: [] }] };
  const links = [];
  renderBriefJournal(makeBriefState(written), ({ link }) => { links.push(link); return ''; }, new Date('2026-12-15T10:00:00'));
  assert.deepEqual(links, ['Earlier entries']);

  const hiddenOnState = makeBriefState(current, { hidden: ['journal'] });
  assert.equal(hiddenPartNames(hiddenOnState), 'Hidden: Journal');
  assert.doesNotMatch(renderBrief({ ...board, ...hiddenOnState, reminders: { open: [] }, panel: { order: [] } }, true), /id="brief-journal-input"/);

  // 3. Declining via step × (inviteDeclined + gettingStartedDismissed) hides the optional step
  await fakeStore.setJournalSettings({ enabled: false, inviteDeclined: true });
  const declinedState = makeBriefState(current, { gsDismissed: ['journal'] });
  assert.equal(gettingStartedSteps(declinedState).some((s) => s.id === 'journal'), false);
  assert.doesNotMatch(renderBrief(declinedState), /data-step="journal"/);
  assert.equal(renderBriefJournal(declinedState, head, new Date('2026-12-15T10:00:00')), '');

  // 4. Agent cannot change inviteDeclined or touch journal invite actions
  assert.equal((await app.agent('/api/journal/settings', { inviteDeclined: false })).status, 403);
  assert.equal(PRESS['journal-invite-start'], 'person');
});

test('setup saved at the archived Journal step resumes on Screen 2 and keeps Journal private', async (t) => {
  const dataDir = await tempDir(t);
  const modulesDir = path.join(dataDir, 'modules');
  const setup = newRecord({ step: 'journal', chosen: ['Gardens'], seq: 7 });
  await fs.mkdir(modulesDir);
  await fs.writeFile(path.join(modulesDir, 'start.json'), JSON.stringify({ setup }));

  const { person, agent } = await openNew(t, { dataDir, also: [journal] });
  const enabled = await person('/api/journal/settings', { enabled: true });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.enabled, true);
  assert.equal(enabled.body.shareWithAgent, false);

  const { status, body: resumed } = await person('/api/start/state');
  assert.equal(status, 200);
  assert.deepEqual(
    [resumed.needed, resumed.step, resumed.chosen, resumed.seq],
    [true, 'sources', ['Gardens'], 7],
  );
  assert.deepEqual(stepsOf(), ['welcome', 'sources']);

  const state = { start: makeStart(resumed), server: { journal: enabled.body }, items: [] };
  const staleState = { ...state, start: { ...state.start, step: 'journal' } };
  const html = renderStart(staleState);
  assert.equal(html, renderStart(state));
  assert.match(html, /data-stage="sources"/);
  assert.match(html, /id="start-place">Step 2 of 2/);
  assert.match(html, /Connect what matters to you/);
  assert.doesNotMatch(html, /journal/i);
  assert.equal(stepBeside(staleState, -1), 'welcome');

  assert.equal((await person('/api/journal/list')).body.shareWithAgent, false);
  assert.equal((await agent('/api/journal/list')).status, 403);
});

test('archived Journal setup renderer and actions preserve explicit sharing consent', async (t) => {
  const app = await openReaders(t, { accounts: [], modules: [journal] });
  const initial = (await app.person('/api/journal/list')).body;
  assert.equal(initial.shareWithAgent, false);

  const htmlOff = renderStartJournalStep({ server: { journal: initial } });
  assert.match(htmlOff, /class="start-does start-does-dim"/);
  assert.match(htmlOff, /<b>Where entries are saved<\/b><span>On this computer\. You can also save them as Markdown files in a folder you choose\.<\/span>/);
  assert.match(htmlOff, /<b>Pictures, audio and links<\/b>/);
  assert.match(htmlOff, /<b>Private unless you choose<\/b>/);
  assert.match(htmlOff, /<span>Let your agent read your journal<\/span>/);
  assert.doesNotMatch(htmlOff, /id="start-journal-share"[^>]*checked/);
  assert.doesNotMatch(htmlOff, /Your agent can read journal text, links and transcripts/);

  // When a notes folder is configured, Comms verbatim notes-folder line is shown
  const withNotes = renderStartJournalStep({
    server: { journal: initial, knowledge: { folder: '/Users/example/NotesVault' } },
  });
  assert.match(withNotes, /On this computer\. You can also save them as Markdown files in your notes folder: \/Users\/example\/NotesVault\/Journal\./);

  // Clicking "Turn on journal" enables journal (keeping shareWithAgent off) and advances to next step
  let current = initial;
  let stepped = false;
  let pending = Promise.resolve();
  const fakeStore = {
    getState: () => ({ server: { journal: current } }),
    setJournalSettings(patch) {
      pending = app.person('/api/journal/settings', patch).then((res) => {
        assert.equal(res.status, 200);
        current = res.body;
        return res.body;
      });
      return pending;
    },
    nextStep() { stepped = true; },
  };

  await journalActions['start-journal-enable']({ store: fakeStore });
  assert.equal(current.enabled, true);
  assert.equal(current.shareWithAgent, false);
  assert.equal(stepped, true);

  // Toggling shareWithAgent shows Comms note and persists on server
  journalChanges['start-journal-share']({ store: fakeStore, el: { checked: true } });
  await pending;
  assert.equal((await app.person('/api/journal/list')).body.shareWithAgent, true);
  const htmlShared = renderStartJournalStep({ server: { journal: current } });
  assert.match(htmlShared, /id="start-journal-share"[^>]*checked/);
  assert.match(htmlShared, /Your agent can read journal text, links and transcripts\. If it uses a cloud model, those are sent to the cloud\. Counterphase leaves pictures and audio out of agent requests\./);

  assert.equal(PRESS['start-journal-enable'], 'person');
  assert.equal(CHOICES['start-journal-share'], 'person');
});

test('Journal saves line breaks and blank lines between paragraphs', async () => {
  const value = 'First line.\nNext line.\n\nAnother paragraph.';
  const field = { value };
  const store = {
    getState: () => ({ journal: {} }),
    addJournalEntry: async (text) => {
      assert.equal(text, value);
      return true;
    },
  };
  await journalForms['brief-journal-form']({ store, form: { elements: { text: field } } });
  assert.equal(field.value, '');
});

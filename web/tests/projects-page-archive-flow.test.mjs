/**
 * Projects page — Run 4/5 archive flow through the real store, action
 * registry, field bindings and rendered markup.
 *
 * Synthetic fixtures only. No network, browser, server or real data.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createStore } from '../src/state/store.js';
import { bindActions } from '../src/frame/actions.js';
import { bindFields } from '../src/frame/fields.js';
import { archivedProjects } from '../src/places/projects/archive.mjs';
import {
  ARCHIVE_COPY,
  renderArchiveSection,
} from '../src/places/projects/archive-view.mjs';
import { renderProjectsPageView } from '../src/places/projects/page-view.js';
import { PROJECTS_PAGE_PATH } from '../src/places/projects/store.js';

const NOW = '2026-01-01T00:00:00.000Z';

// bindFields also binds the Mail composer (6d0dc9b2), which watches the root for inline images.
// This fake root never gains nodes, so an observer that records nothing is faithful to it.
globalThis.MutationObserver ??= class { observe() {} disconnect() {} takeRecords() { return []; } };

// ---------------------------------------------------------------------------
// Synthetic version-2 runtime fixture (invented content, no real data)
// ---------------------------------------------------------------------------

function archivedRuntime() {
  return {
    ok: true,
    person: true,
    legacy: {
      progress: { on: false, shareWithAgent: false, needsCount: 0, projects: [] },
      work: { isOn: false, hasTasks: false, hasAgentTask: false, tasks: [], projects: [] },
    },
    projects: {
      inventory: {
        rows: [
          { kind: 'project', id: 'arch-1', title: 'Old Atlas', lifecycle: 'active' },
          { kind: 'goal', id: 'g1', projectId: 'arch-1', outcome: 'Retire the launch', doneLooksLike: '' },
          { kind: 'project', id: 'arch-2', title: 'Fresh Beta', lifecycle: 'active' },
          { kind: 'goal', id: 'g2', projectId: 'arch-2', outcome: 'Settle archive', doneLooksLike: '' },
        ],
      },
      counts: [],
      activity: [
        { projectId: 'arch-1', state: 'archived' },
        { projectId: 'arch-2', state: 'archived' },
      ],
      links: [],
      unmatched: [],
      coverage: null,
    },
    unavailable: { projects: false, goalCounts: false, coverage: false },
  };
}

function makeAdapter() {
  const info = { id: 'synthetic', mode: 'server', isLive: true, label: 'Synthetic', detail: '' };
  const snapshot = () => ({
    info,
    greeting: '',
    briefDateLabel: '',
    atAGlance: '',
    refreshing: false,
    ai: null,
    mail: null,
    layout: null,
    phone: null,
    checks: [],
    chosen: { modules: [{ id: 'progress', on: true }] },
    progress: { on: true, shareWithAgent: false, needsCount: 0, projects: [] },
    items: [],
  });

  const calls = [];
  const deferred = [];
  let result = archivedRuntime();
  let nextError = null;

  const adapter = {
    getInfo: () => info,
    async load() { return snapshot(); },
    async reset() { return snapshot(); },
    async saveItems() {},
    async sync() { return snapshot(); },
    hasUnsavedChanges: () => false,
    async callFeature(path, payload) {
      calls.push({ path, payload });
      if (path !== PROJECTS_PAGE_PATH) return { ok: true };
      if (nextError) {
        const error = nextError;
        nextError = null;
        throw error;
      }
      if (deferred.length) return deferred.shift().promise;
      return result;
    },
  };

  return {
    adapter,
    calls,
    setResult(next) { result = next; },
    failNext(error) { nextError = error; },
    deferNext() {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
      const entry = { promise, resolve, reject };
      deferred.push(entry);
      return entry;
    },
  };
}

async function openHarness() {
  const fake = makeAdapter();
  const store = createStore(fake.adapter, {
    themeStorage: null,
    interestStorage: null,
    customizationStorage: null,
    proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('progress');
  await store.refreshProjectsPage();
  return { ...fake, store, state: () => store.getState() };
}

// ---------------------------------------------------------------------------
// Rendered markup helpers — drive real controls by their rendered attributes
// ---------------------------------------------------------------------------

function mount(store) {
  const listeners = new Map();
  const root = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    // The Mail composer binding (6d0dc9b2) listens for selection changes on the owning document.
    ownerDocument: { addEventListener() {}, activeElement: null },
    contains: () => false,
  };
  bindActions(root, { store, hooks: {} });
  bindFields(root, { store, hooks: {} });

  const fire = (type, event) => {
    for (const fn of listeners.get(type) || []) fn(event);
  };

  return {
    fire,
    click(dataset) {
      const el = { dataset };
      fire('click', { target: { closest: (selector) => (selector === '[data-action]' ? el : null) } });
    },
    type(el, value) {
      const target = { id: el.id, dataset: { ...el.dataset }, value };
      fire('input', { target });
      fire('change', { target });
    },
    change(el, value) {
      fire('change', { target: { id: el.id, dataset: { ...el.dataset }, value } });
    },
  };
}

function buttonTags(html) {
  return [...html.matchAll(/<button\b[^>]*>/g)].map((match) => match[0]);
}

function tagDataset(tag) {
  const dataset = {};
  const action = tag.match(/\sdata-action="([^"]*)"/)?.[1];
  const id = tag.match(/\sdata-id="([^"]*)"/)?.[1];
  if (action !== undefined) dataset.action = action;
  if (id !== undefined) dataset.id = id;
  const confirm = tag.match(/\sdata-confirm(?:="([^"]*)")?/);
  if (confirm) dataset.confirm = confirm[1] ?? '';
  return dataset;
}

function rowHtml(html, projectId) {
  const marker = html.indexOf(`data-project-id="${projectId}"`);
  if (marker < 0) return '';
  const start = html.lastIndexOf('<article', marker);
  const end = html.indexOf('</article>', marker);
  if (start < 0 || end < 0) return '';
  return html.slice(start, end + '</article>'.length);
}

function restoreTags(html, projectId) {
  return buttonTags(html).filter(
    (tag) => tag.includes('data-action="projects-archive-restore"') && tag.includes(`data-id="${projectId}"`),
  );
}

function actionTag(html, action, projectId) {
  return buttonTags(html).find(
    (tag) => tag.includes(`data-action="${action}"`) && tag.includes(`data-id="${projectId}"`),
  ) || null;
}

function searchInput(html) {
  const tag = html.match(/<input\b[^>]*data-action="projects-archive-search"[^>]*>/)?.[0];
  if (!tag) return null;
  const id = tag.match(/\sid="([^"]*)"/)?.[1] ?? '';
  const action = tag.match(/\sdata-action="([^"]*)"/)?.[1] ?? '';
  const draft = tag.match(/\sdata-draft="([^"]*)"/)?.[1];
  const dataset = { action };
  if (draft !== undefined) dataset.draft = draft;
  return { tag, id, dataset };
}

// ---------------------------------------------------------------------------
// Search, begin/cancel/explicit confirm/Undo, refresh retention
// ---------------------------------------------------------------------------

test('archive search updates the real store through field binding and filters rendered rows', async () => {
  const h = await openHarness();
  const ui = mount(h.store);
  const callsBefore = h.calls.length;

  const initial = renderProjectsPageView(h.state());
  assert.ok(initial.includes('Old Atlas'));
  assert.ok(initial.includes('Fresh Beta'));

  const input = searchInput(initial);
  assert.ok(input, 'rendered page has the archive search input');
  assert.ok(input.id, 'search input has an id for field binding');

  ui.type(input, 'RETIRE');
  assert.equal(h.state().projectsPage.ui.archiveQuery, 'RETIRE');
  const byGoal = renderProjectsPageView(h.state());
  assert.ok(byGoal.includes('Old Atlas'), 'goal-text search keeps the matching row');
  assert.ok(!byGoal.includes('Fresh Beta'), 'goal-text search hides the non-matching row');
  assert.ok(byGoal.includes('value="RETIRE"'), 'search value is retained in the rendered input');

  ui.change(input, 'fresh');
  const byName = renderProjectsPageView(h.state());
  assert.ok(byName.includes('Fresh Beta'), 'name search is case-insensitive');
  assert.ok(!byName.includes('Old Atlas'), 'name search hides the non-matching row');

  ui.change(input, 'nothing-matches-this');
  const none = renderProjectsPageView(h.state());
  assert.ok(!rowHtml(none, 'arch-1'), 'no rows render when nothing matches');
  assert.ok(!rowHtml(none, 'arch-2'), 'no rows render when nothing matches');

  ui.change(input, '');
  const all = renderProjectsPageView(h.state());
  assert.ok(rowHtml(all, 'arch-1') && rowHtml(all, 'arch-2'), 'clearing the query shows all archived rows');
  assert.equal(h.calls.length, callsBefore, 'search performs no network/server call');
});

test('begin, Undo/cancel, explicit confirm and refresh retain archive controls without network writes', async () => {
  const h = await openHarness();
  const ui = mount(h.store);
  const callsAfterLoad = h.calls.length;

  ui.type(searchInput(renderProjectsPageView(h.state())), 'atlas');

  const initial = renderProjectsPageView(h.state());
  const beginTag = restoreTags(rowHtml(initial, 'arch-1'), 'arch-1')[0];
  assert.ok(beginTag, 'archived row renders a Restore control');
  ui.click(tagDataset(beginTag));

  assert.equal(h.state().projectsPage.ui.pendingRestoreId, 'arch-1', 'begin sets confirmation for the real project id');
  const pending = renderProjectsPageView(h.state());
  const pendingRow = rowHtml(pending, 'arch-1');
  assert.ok(pendingRow.includes(ARCHIVE_COPY.confirmRestore), 'confirm prompt renders');
  assert.ok(pendingRow.includes(ARCHIVE_COPY.undo), 'Undo renders on the confirm bar');
  assert.ok(pendingRow.includes('data-confirm'), 'confirm bar carries data-confirm');
  assert.ok(actionTag(pendingRow, 'projects-archive-cancel', 'arch-1'), 'Undo/cancel control is wired');

  const undoTag = actionTag(pendingRow, 'projects-archive-cancel', 'arch-1');
  ui.click(tagDataset(undoTag));
  assert.equal(h.state().projectsPage.ui.pendingRestoreId, null, 'Undo/cancel dismisses the confirmation');
  const cancelled = renderProjectsPageView(h.state());
  assert.ok(!rowHtml(cancelled, 'arch-1').includes(ARCHIVE_COPY.confirmRestore), 'confirm bar is removed after Undo');
  assert.equal(h.state().projectsPage.ui.archiveQuery, 'atlas', 'cancelling keeps the search query');
  assert.equal(h.state().projectsPage.readModel.projects.filter((p) => p.status === 'archived').length, 2, 'cancel does not alter archived data');

  // Begin again, then refresh: search and pending restore survive the refresh.
  const refreshedBegin = restoreTags(rowHtml(cancelled, 'arch-1'), 'arch-1')[0];
  ui.click(tagDataset(refreshedBegin));
  assert.equal(h.state().projectsPage.ui.pendingRestoreId, 'arch-1');
  await h.store.refreshProjectsPage();
  assert.equal(h.calls.length, callsAfterLoad + 1, 'refresh goes through the real adapter once');
  assert.equal(h.state().projectsPage.ui.pendingRestoreId, 'arch-1', 'pending restore is retained across refresh');
  assert.equal(h.state().projectsPage.ui.archiveQuery, 'atlas', 'archive search is retained across refresh');

  const afterRefresh = renderProjectsPageView(h.state());
  const confirmTags = restoreTags(rowHtml(afterRefresh, 'arch-1'), 'arch-1');
  assert.ok(confirmTags.length > 0, 'Restore control still renders after refresh');
  const confirmTag = confirmTags.at(-1);
  assert.ok(Object.hasOwn(tagDataset(confirmTag), 'confirm'), 'explicit confirm control carries data-confirm');

  const callsBeforeConfirm = h.calls.length;
  ui.click(tagDataset(confirmTag));
  assert.equal(h.state().projectsPage.ui.pendingRestoreId, null, 'explicit confirm closes the confirmation');
  assert.equal(h.calls.length, callsBeforeConfirm, 'confirm performs no network/server write in this slice');
  const confirmed = renderProjectsPageView(h.state());
  assert.ok(!rowHtml(confirmed, 'arch-1').includes(ARCHIVE_COPY.confirmRestore), 'confirm bar closes after explicit confirm');
  assert.equal(archivedProjects(h.state().projectsPage.readModel).length, 2, 'confirm does not fabricate removal before a server restore exists');
  assert.match(rowHtml(confirmed, 'arch-1'), /pr-project-summary/);
  await h.store.refreshProjectsPage();
  assert.match(rowHtml(renderProjectsPageView(h.state()), 'arch-1'), /pr-project-summary/);
  assert.equal(h.store.undo(), true);
  assert.match(rowHtml(renderProjectsPageView(h.state()), 'arch-1'), /pr-archive-restore/);
});

test('restore confirmation is scoped to a real archived project id', async () => {
  const h = await openHarness();
  const ui = mount(h.store);

  ui.click({ action: 'projects-archive-restore', id: 'not-a-real-project' });
  assert.equal(h.state().projectsPage.ui.pendingRestoreId, null, 'unknown id does not begin a stale restore confirmation');
});

test('real archive-view markup begins restore from its base Restore control', async () => {
  const h = await openHarness();
  const ui = mount(h.store);
  const state = h.state();
  const html = renderArchiveSection(state.projectsPage.readModel, {
    nowIso: NOW,
    state: state.projectsPage.ui,
  });

  const beginTag = restoreTags(rowHtml(html, 'arch-1'), 'arch-1')[0];
  assert.ok(beginTag, 'archive-view renders a base Restore control');
  assert.ok(
    !/\sdata-confirm(?:\s|=|>)/.test(beginTag),
    'the base Restore control must not be marked as already confirmed',
  );
  ui.click(tagDataset(beginTag));
  assert.equal(h.state().projectsPage.ui.pendingRestoreId, 'arch-1', 'archive-view Restore begins confirmation');
});

// ---------------------------------------------------------------------------
// Refresh and access loss
// ---------------------------------------------------------------------------

test('access loss clears stale archive data and a stale in-flight refresh cannot mutate state', async () => {
  const h = await openHarness();
  const ui = mount(h.store);
  const initial = renderProjectsPageView(h.state());
  ui.click(tagDataset(restoreTags(rowHtml(initial, 'arch-1'), 'arch-1')[0]));
  assert.equal(h.state().projectsPage.ui.pendingRestoreId, 'arch-1');

  const inFlight = h.deferNext();
  const pendingRefresh = h.store.refreshProjectsPage();
  h.store.clearProjectsPage();

  assert.equal(h.state().projectsPage.readModel, null, 'lost access clears the read model');
  assert.equal(h.state().projectsPage.ui.pendingRestoreId, null, 'lost access clears the stale restore confirmation');
  assert.ok(!renderProjectsPageView(h.state()).includes('Old Atlas'), 'cleared archive no longer renders');

  inFlight.resolve(archivedRuntime());
  await pendingRefresh;
  assert.equal(h.state().projectsPage.readModel, null, 'a stale response after access loss must not repopulate state');

  ui.click({ action: 'projects-archive-restore', id: 'arch-1' });
  assert.equal(h.state().projectsPage.ui.pendingRestoreId, null, 'a stale restore action after access loss must not mutate the store');
});

test('a denied refresh clears archive data and stale restore controls cannot mutate after it', async () => {
  const h = await openHarness();
  const ui = mount(h.store);
  const initial = renderProjectsPageView(h.state());
  ui.click(tagDataset(restoreTags(rowHtml(initial, 'arch-1'), 'arch-1')[0]));
  assert.equal(h.state().projectsPage.ui.pendingRestoreId, 'arch-1');

  h.failNext(Object.assign(new Error('This page no longer has access and needs a new link.'), { code: 'access_denied' }));
  await h.store.refreshProjectsPage();

  assert.equal(h.state().projectsPage.readModel, null, 'denied refresh clears archive data');
  assert.equal(h.state().projectsPage.ui.pendingRestoreId, null, 'denied refresh clears stale confirmation');
  const afterLoss = renderProjectsPageView(h.state());
  assert.ok(!afterLoss.includes('Old Atlas'), 'denied refresh removes stale archive rows');

  ui.click({ action: 'projects-archive-restore', id: 'arch-1' });
  assert.equal(h.state().projectsPage.ui.pendingRestoreId, null, 'stale restore cannot begin after denied refresh');
});

// ---------------------------------------------------------------------------
// Run 4 renderer wiring into the Projects page
// ---------------------------------------------------------------------------

test('the Projects page renders the real Run 4 archive-view search and confirm bar markup', async () => {
  const h = await openHarness();
  const ui = mount(h.store);

  const html = renderProjectsPageView(h.state());
  assert.ok(
    html.includes('id="pr-archive-search-input"'),
    'page-view must render archive-view.mjs search input, not the inline duplicate',
  );
  assert.ok(html.includes('data-draft="projects-archive-query"'), 'archive search input comes from archive-view.mjs');

  const beginTag = restoreTags(rowHtml(html, 'arch-1'), 'arch-1')[0];
  ui.click(tagDataset(beginTag));
  const pending = renderProjectsPageView(h.state());
  assert.ok(pending.includes('class="pr-confirm-bar"'), 'page-view must render archive-view.mjs confirm bar');
  assert.ok(pending.includes('role="alertdialog"'), 'confirm bar comes from archive-view.mjs');
});

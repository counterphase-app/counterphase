/** Projects page (slice 4) — Run 5 client store slice and action wiring. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createProjectsPageState } from '../src/places/projects/state.mjs';
import {
  PROJECTS_PAGE_PATH,
  projectsPageActions,
  projectsPageChanges,
  projectsPageSlice,
} from '../src/places/projects/store.js';

/**
 * A minimal stand-in for the `createStore` core: only the fields the slice
 * reads. `adaptRuntime` is injected so the slice is exercised without the
 * server, `page.mjs` or any network.
 */
function build({
  adapter = { callFeature: async () => ({}) },
  adaptRuntime = (result) => ({ readModel: result?.readModel ?? null, legacy: result?.legacy ?? null, unavailable: result?.unavailable ?? {} }),
  section = 'progress',
  prefs = { get: () => ({}), set: () => {} },
} = {}) {
  let notifies = 0;
  const state = { section, server: {}, items: [] };
  const core = {
    state,
    own: { activeAdapter: adapter },
    isServer: true,
    prefs,
    notify() {
      notifies += 1;
    },
    actions: {},
  };
  const slice = projectsPageSlice(core, { adaptRuntime });
  return { core, state, slice, notifies: () => notifies };
}

test('initialises state.projectsPage with readModel, legacy, unavailable and ui', () => {
  const { state } = build();
  assert.equal(state.projectsPage.readModel, null);
  assert.equal(state.projectsPage.legacy, null);
  assert.deepEqual(state.projectsPage.unavailable, {});
  assert.equal(state.projectsPage.loading, false);
  assert.equal(state.projectsPage.error, null);
  assert.deepEqual(state.projectsPage.ui, {
    ...createProjectsPageState(),
    archiveQuery: '',
    pendingRestoreId: null,
  });
});

test('refreshProjectsPage loads GET /api/projects/page through the adapter and adapts the result', async () => {
  const calls = [];
  const adapter = {
    callFeature: async (path) => {
      calls.push(path);
      return { projects: { inventory: [] }, legacy: { progress: 'rows' }, unavailable: { goalCounts: true } };
    },
  };
  const adaptRuntime = (result) => ({
    readModel: { projects: [{ id: 'p1', name: 'Alpha' }] },
    legacy: result.legacy,
    unavailable: result.unavailable,
  });
  const { state, slice } = build({ adapter, adaptRuntime });

  await slice.refreshProjectsPage();

  assert.deepEqual(calls, [PROJECTS_PAGE_PATH]);
  assert.deepEqual(state.projectsPage.readModel, { projects: [{ id: 'p1', name: 'Alpha' }] });
  assert.deepEqual(state.projectsPage.legacy, { progress: 'rows' });
  assert.deepEqual(state.projectsPage.unavailable, { goalCounts: true });
  assert.equal(state.projectsPage.loading, false);
  assert.equal(state.projectsPage.error, null);
});

test('a stale response is dropped after a newer refresh', async () => {
  let resolveStale;
  const stale = new Promise((resolve) => { resolveStale = resolve; });
  let calls = 0;
  const adapter = {
    callFeature: (path) => {
      calls += 1;
      if (calls === 1) return stale;
      return Promise.resolve({ marker: 'fresh' });
    },
  };
  const adaptRuntime = (result) => ({ readModel: { marker: result?.marker }, legacy: null, unavailable: {} });
  const { state, slice } = build({ adapter, adaptRuntime });

  const first = slice.refreshProjectsPage(); // hangs until `stale` resolves
  await slice.refreshProjectsPage(); // resolves immediately and wins
  resolveStale({ marker: 'stale' });
  await first;

  assert.equal(state.projectsPage.readModel.marker, 'fresh', 'the newer response must win');
});

test('clearProjectsPage clears server data and is idempotent', async () => {
  const adapter = { callFeature: async () => ({ readModel: { projects: [{ id: 'p1' }] }, unavailable: { goalCounts: true } }) };
  const { state, slice, notifies } = build({ adapter });

  await slice.refreshProjectsPage();
  assert.ok(state.projectsPage.readModel !== null);

  slice.clearProjectsPage();
  assert.equal(state.projectsPage.readModel, null);
  assert.equal(state.projectsPage.legacy, null);
  assert.deepEqual(state.projectsPage.unavailable, {});
  assert.equal(state.projectsPage.ui.expandedProjectId, null, 'ui is preserved, not reset');

  const before = notifies();
  slice.clearProjectsPage();
  assert.equal(notifies(), before, 'a second clear with nothing to clear does not notify');
});

test('loadProjectsPageIfShown only loads on Projects entry, once, and again on force', async () => {
  let calls = 0;
  const adapter = { callFeature: async () => { calls += 1; return { marker: 'loaded' }; } };
  const adaptRuntime = (result) => ({ readModel: { marker: result?.marker }, legacy: null, unavailable: {} });
  const { core, slice } = build({ adapter, adaptRuntime });

  core.state.section = 'today';
  assert.equal(slice.loadProjectsPageIfShown(), null);
  assert.equal(calls, 0);

  core.state.section = 'progress';
  await slice.loadProjectsPageIfShown();
  assert.equal(calls, 1);

  await slice.loadProjectsPageIfShown();
  assert.equal(calls, 1, 'already loaded: no second request');

  await slice.loadProjectsPageIfShown({ force: true });
  assert.equal(calls, 2, 'force reloads');
});

test('ui transitions are immutable, drive state.projectsPage.ui, and preserve archive fields', () => {
  const { state, slice } = build();
  const initial = state.projectsPage.ui;

  slice.setProjectsArchiveQuery('alpha');
  slice.toggleProjectsExpanded('p1');
  assert.equal(state.projectsPage.ui.expandedProjectId, 'p1');
  assert.equal(state.projectsPage.ui.archiveQuery, 'alpha', 'archive query preserved through expand');

  slice.toggleProjectsKeepActive('s1');
  assert.deepEqual(state.projectsPage.ui.keepActiveByStreamId, { s1: true });
  assert.equal(state.projectsPage.ui.archiveQuery, 'alpha', 'archive query preserved through Keep active');

  slice.showProjectsPrevious('p1');
  assert.deepEqual(state.projectsPage.ui.showPreviousByProjectId, { p1: true });

  slice.hideProjectsPrevious('p1');
  assert.deepEqual(state.projectsPage.ui.showPreviousByProjectId, {});
  assert.notEqual(state.projectsPage.ui, initial);
  assert.deepEqual(initial.keepActiveByStreamId, {}, 'initial ui never mutated');
});

test('archive search, begin, cancel and confirm transitions stay scoped to ui', () => {
  const { state, slice } = build();

  state.projectsPage.readModel = { projects: [{ id: 'p3', status: 'archived' }] };
  projectsPageChanges['projects-archive-search']({ store: slice, el: { value: 'beta' } });
  assert.equal(state.projectsPage.ui.archiveQuery, 'beta');

  projectsPageActions['projects-archive-restore']({ store: slice, el: { dataset: {} }, id: 'p3' });
  assert.equal(state.projectsPage.ui.pendingRestoreId, 'p3');

  projectsPageActions['projects-archive-cancel']({ store: slice });
  assert.equal(state.projectsPage.ui.pendingRestoreId, null);

  projectsPageActions['projects-archive-restore']({ store: slice, el: { dataset: {} }, id: 'p3' });
  projectsPageActions['projects-archive-restore']({ store: slice, el: { dataset: { confirm: '1' } }, id: 'p3' });
  assert.equal(state.projectsPage.ui.pendingRestoreId, null, 'confirmed restore closes the confirm bar without fabricating a restore');
});

test('toggleProjectsKeepActive persists only stream ids through prefs', () => {
  const saved = {};
  const prefs = {
    get: () => ({}),
    set: (key, value) => { saved[key] = value; },
  };
  const { state, slice } = build({ prefs });

  slice.toggleProjectsKeepActive('s1');
  assert.deepEqual(state.projectsPage.ui.keepActiveByStreamId, { s1: true });
  assert.deepEqual(saved, { projectsPageKeepActive: { s1: true } }, 'only control ids are persisted');

  slice.toggleProjectsKeepActive('s1');
  assert.deepEqual(saved, { projectsPageKeepActive: {} });
});

test('seeds Keep active from prefs on creation', () => {
  const prefs = {
    get: (key) => (key === 'projectsPageKeepActive' ? { s1: true, s2: false } : {}),
    set: () => {},
  };
  const { state } = build({ prefs });
  assert.deepEqual(state.projectsPage.ui.keepActiveByStreamId, { s1: true });
});

test('every renderer data-action and change resolves to a store method', () => {
  const { slice } = build();
  const methods = [
    'toggleProjectsExpanded', 'projectsAskStart', 'toggleProjectsKeepActive',
    'showProjectsPrevious', 'hideProjectsPrevious', 'setProjectsArchiveQuery',
    'beginProjectsRestore', 'cancelProjectsRestore', 'confirmProjectsRestore',
  ];
  for (const name of methods) assert.equal(typeof slice[name], 'function', `${name} must exist on the store`);

  for (const [action, run] of Object.entries(projectsPageActions)) {
    assert.equal(typeof run, 'function', `${action} must be a function`);
    assert.doesNotThrow(() => run({ store: slice, id: 'p1', el: { dataset: {} }, event: null, root: null }));
  }
  for (const [change, run] of Object.entries(projectsPageChanges)) {
    assert.equal(typeof run, 'function', `${change} must be a function`);
    assert.doesNotThrow(() => run({ store: slice, el: { value: '' }, event: null, root: null }));
  }
});

test('projectsAskStart copies a prompt without AI and is a no-op for unknown ids', () => {
  let copied = null;
  const adaptRuntime = () => ({ readModel: { projects: [{ id: 'p1', name: 'Alpha' }] }, legacy: null, unavailable: {} });
  const { core, slice } = build({ adaptRuntime });
  core.actions.copyProgressPrompt = (text) => { copied = text; };
  core.state.projectsPage.readModel = { projects: [{ id: 'p1', name: 'Alpha' }] };

  slice.projectsAskStart('p1');
  assert.ok(typeof copied === 'string' && copied.length > 0, 'copies a prompt');

  copied = null;
  slice.projectsAskStart('missing');
  assert.equal(copied, null, 'unknown project does nothing');
});

test('never calls fetch while loading or applying the page', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('no fetch');
  };
  try {
    const adapter = { callFeature: async () => ({ readModel: { projects: [] }, unavailable: {} }) };
    const { slice } = build({ adapter });
    await slice.refreshProjectsPage();
  } finally {
    if (original === undefined) delete globalThis.fetch;
    else globalThis.fetch = original;
  }
});

test('a denied page load waits for a deliberate refresh instead of retrying on every notification', async () => {
  let calls = 0;
  const { slice } = build({ adapter: { async callFeature() { calls++; throw new Error('denied'); } } });
  await slice.loadProjectsPageIfShown();
  await slice.loadProjectsPageIfShown();
  assert.equal(calls, 1);
  await slice.loadProjectsPageIfShown({ force: true });
  assert.equal(calls, 2);
});

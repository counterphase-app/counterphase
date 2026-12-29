/** Projects page (slice 4) — Run 4 searchable archive with restore. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { archivedProjects, searchArchived } from '../src/places/projects/archive.mjs';
import {
  ARCHIVE_COPY,
  renderArchiveRow,
  renderArchiveSection,
} from '../src/places/projects/archive-view.mjs';
import {
  beginRestore,
  cancelRestore,
  createProjectsPageState,
  setArchiveQuery,
} from '../src/places/projects/state.mjs';

const NOW = '2026-01-01T00:00:00.000Z';

function archivedProject(overrides = {}) {
  return {
    id: 'p1',
    name: 'Old Site',
    status: 'archived',
    goals: [{ id: 'g1', text: 'Launch the beta' }],
    ...overrides,
  };
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

test('archivedProjects returns only status archived projects', () => {
  const readModel = {
    projects: [
      { id: 'a', name: 'Archived', status: 'archived' },
      { id: 'b', name: 'Active', status: 'active' },
      { id: 'c', name: 'Done', status: 'done' },
      { id: 'd', name: 'No status' },
      null,
    ],
  };

  assert.deepEqual(archivedProjects(readModel).map((project) => project.id), ['a']);
  assert.deepEqual(archivedProjects(null), []);
  assert.deepEqual(archivedProjects({}), []);
  assert.deepEqual(archivedProjects({ projects: null }), []);
});

test('searchArchived matches name and goal text case-insensitively', () => {
  const readModel = {
    projects: [
      archivedProject({ id: 'p1', name: 'Alpha Site', goals: [{ id: 'g1', text: 'Launch the beta' }] }),
      archivedProject({ id: 'p2', name: 'Checkout rebuild', goals: [{ id: 'g2', text: 'Fix checkout' }] }),
      { id: 'p3', name: 'Alpha Active', status: 'active', goals: [{ id: 'g3', text: 'Launch the beta' }] },
    ],
  };

  assert.deepEqual(searchArchived(readModel, 'launch').map((project) => project.id), ['p1']);
  assert.deepEqual(searchArchived(readModel, 'ALPHA').map((project) => project.id), ['p1']);
  assert.deepEqual(searchArchived(readModel, 'checkout').map((project) => project.id), ['p2']);
  assert.deepEqual(searchArchived(readModel, 'zzz'), []);
});

test('searchArchived treats empty and whitespace queries as show-all', () => {
  const readModel = {
    projects: [
      archivedProject({ id: 'p1', name: 'Alpha Site' }),
      archivedProject({ id: 'p2', name: 'Checkout rebuild' }),
    ],
  };

  assert.deepEqual(searchArchived(readModel, '').map((project) => project.id), ['p1', 'p2']);
  assert.deepEqual(searchArchived(readModel, '   ').map((project) => project.id), ['p1', 'p2']);
  assert.deepEqual(searchArchived(readModel, null).map((project) => project.id), ['p1', 'p2']);
});

test('renderArchiveSection returns empty when there are no archived projects', () => {
  assert.equal(renderArchiveSection({ projects: [] }, { nowIso: NOW }), '');
  assert.equal(renderArchiveSection(null, { nowIso: NOW }), '');
  assert.equal(
    renderArchiveSection({ projects: [{ id: 'a', name: 'Active', status: 'active' }] }, { nowIso: NOW }),
    '',
  );
});

test('renderArchiveSection renders the searchable archive with archived rows', () => {
  const html = renderArchiveSection(
    { projects: [archivedProject()] },
    { nowIso: NOW, archiveQuery: '', pendingRestoreId: null, state: null },
  );

  assert.ok(html.includes(ARCHIVE_COPY.archive), 'archive heading renders');
  assert.ok(html.includes(ARCHIVE_COPY.search), 'search label renders');
  assert.ok(html.includes('data-action="projects-archive-search"'));
  assert.ok(html.includes('Old Site'));
  assert.ok(html.includes('Launch the beta'));
  assert.ok(html.includes(ARCHIVE_COPY.restore));
  assert.ok(html.includes('data-action="projects-archive-restore"'));
});

test('a search with no matches keeps the search box but shows no rows', () => {
  const html = renderArchiveSection(
    { projects: [archivedProject()] },
    { nowIso: NOW, archiveQuery: 'zzz' },
  );

  assert.ok(html.includes(ARCHIVE_COPY.archive));
  assert.ok(html.includes(ARCHIVE_COPY.search));
  assert.ok(!html.includes('Old Site'), 'no row renders for a query with no matches');
  assert.ok(!html.includes('<article'), 'no archive row renders for a query with no matches');
});

test('restore row renders the confirm bar and Undo and never calls fetch or a model', () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('no fetch');
  };
  try {
    const row = renderArchiveRow(
      archivedProject(),
      { nowIso: NOW, archiveQuery: '', pendingRestoreId: 'p1', state: null },
    );

    assert.ok(row.includes(ARCHIVE_COPY.confirmRestore));
    assert.ok(row.includes('Old Site'));
    assert.ok(row.includes('data-action="projects-archive-restore"'));
    assert.ok(row.includes('data-confirm'));
    assert.ok(row.includes(ARCHIVE_COPY.undo));
    assert.ok(row.includes('data-action="projects-archive-cancel"'));
  } finally {
    if (original === undefined) delete globalThis.fetch;
    else globalThis.fetch = original;
  }
});

test('archive rows escape ids, names, goal text and the search query', () => {
  const row = renderArchiveRow(
    archivedProject({
      id: '<p1>',
      name: '<script>alert(1)</script>',
      goals: [{ id: 'g1', text: '<img src=x onerror=1>' }],
    }),
    { pendingRestoreId: '<p1>' },
  );

  assert.ok(!row.includes('<script>'));
  assert.ok(row.includes('&lt;script&gt;'));
  assert.ok(!row.includes('<img'));
  assert.ok(row.includes('&lt;img'));
  assert.ok(row.includes('data-project-id="&lt;p1&gt;"'));

  const html = renderArchiveSection(
    { projects: [archivedProject()] },
    { archiveQuery: '<script>' },
  );
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('value="&lt;script&gt;"'));
});

test('archive/restore state transitions are immutable', () => {
  const initial = deepFreeze(createProjectsPageState());

  const queried = setArchiveQuery(initial, 'launch');
  assert.notEqual(queried, initial);
  assert.equal(queried.archiveQuery, 'launch');
  assert.equal(initial.archiveQuery, undefined);

  const restoring = beginRestore(queried, 'p1');
  assert.notEqual(restoring, queried);
  assert.equal(restoring.pendingRestoreId, 'p1');
  assert.equal(restoring.archiveQuery, 'launch');
  assert.equal(queried.pendingRestoreId, undefined);

  const cancelled = cancelRestore(restoring);
  assert.notEqual(cancelled, restoring);
  assert.equal(cancelled.pendingRestoreId, null);
  assert.equal(restoring.pendingRestoreId, 'p1');

  assert.equal(beginRestore(createProjectsPageState(), '').pendingRestoreId, null);
  assert.equal(beginRestore(createProjectsPageState(), '__proto__').pendingRestoreId, null);
  assert.equal(setArchiveQuery(createProjectsPageState(), null).archiveQuery, '');
});

test('archive state survives a refresh round-trip', () => {
  const state = createProjectsPageState({ archiveQuery: 'launch', pendingRestoreId: 'p1' });
  const rehydrated = createProjectsPageState(JSON.parse(JSON.stringify(state)));

  assert.equal(rehydrated.archiveQuery, 'launch');
  assert.equal(rehydrated.pendingRestoreId, 'p1');
});

test('renderArchiveSection falls back to state archive fields', () => {
  const state = createProjectsPageState({ archiveQuery: 'old', pendingRestoreId: 'p1' });
  const html = renderArchiveSection(
    { projects: [archivedProject()] },
    { nowIso: NOW, state },
  );

  assert.ok(html.includes('Old Site'));
  assert.ok(html.includes('value="old"'));
  assert.ok(html.includes('data-confirm'));
});

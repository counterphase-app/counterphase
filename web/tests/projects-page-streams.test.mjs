/** Projects page (slice 4) — Run 3 stream state, classification and rendering. */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyStream,
  createProjectsPageState,
  hidePreviousForProject,
  setExpandedProject,
  showPreviousForProject,
  toggleKeepActive,
} from '../src/places/projects/state.mjs';
import {
  renderStreamRow,
  renderStreamsForProject,
  STREAMS_COPY,
} from '../src/places/projects/streams-view.mjs';

const NOW = '2026-01-01T00:00:00.000Z';
const NOW_MS = Date.parse(NOW);

function stream(overrides = {}) {
  return {
    id: 's1',
    projectId: 'p1',
    latestChangeAt: NOW_MS - 5 * 60_000,
    checks: [],
    outputs: [],
    blockers: [],
    sourceLinks: [],
    ...overrides,
  };
}

function fullStream(overrides = {}) {
  return stream({
    id: 's1',
    checks: [{ id: 'c1', title: 'Wire the app', state: 'done', blocker: null }],
    outputs: [{ id: 'o1', taskId: 'c1', label: 'App bundle', done: true, confirmed: true }],
    blockers: [{ taskId: 'c2', text: 'Need DB access', at: null }],
    sourceLinks: ['src/docs.md', 'src/app.mjs'],
    ...overrides,
  });
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

test('classifyStream buckets recent, quiet, previous, kept-active and unknown', () => {
  const readModel = {
    streams: [
      { id: 'recent', latestChangeAt: NOW_MS - 5 * 60_000 },
      { id: 'quiet', latestChangeAt: NOW_MS - 301 * 60_000 },
      { id: 'previous', latestChangeAt: NOW_MS - 2881 * 60_000 },
      { id: 'noTime', latestChangeAt: null },
    ],
  };

  assert.deepEqual(classifyStream(readModel, 'recent', NOW, false), { state: 'active', reason: 'recent' });
  assert.deepEqual(classifyStream(readModel, 'quiet', NOW, false), { state: 'quiet', reason: '>5h' });
  assert.deepEqual(classifyStream(readModel, 'previous', NOW, false), { state: 'previous', reason: '>48h' });
  assert.deepEqual(classifyStream(readModel, 'noTime', NOW, false), { state: 'unknown', reason: 'no-activity' });
  assert.deepEqual(classifyStream(readModel, 'previous', NOW, true), { state: 'active', reason: 'kept-active' });
});

test('classifyStream uses whole minutes: 300 stays active, 2880 stays quiet', () => {
  const readModel = {
    streams: [
      { id: 'edge300', latestChangeAt: NOW_MS - 300 * 60_000 },
      { id: 'edge2880', latestChangeAt: NOW_MS - 2880 * 60_000 },
    ],
  };

  assert.deepEqual(classifyStream(readModel, 'edge300', NOW, false), { state: 'active', reason: 'recent' });
  assert.deepEqual(classifyStream(readModel, 'edge2880', NOW, false), { state: 'quiet', reason: '>5h' });
});

test('classifyStream accepts numeric and ISO timestamps and returns null for unknown streams', () => {
  const iso = new Date(NOW_MS - 301 * 60_000).toISOString();
  const readModel = { streams: [{ id: 'iso', latestChangeAt: iso }] };

  assert.deepEqual(classifyStream(readModel, 'iso', NOW, false), { state: 'quiet', reason: '>5h' });
  assert.equal(classifyStream(readModel, 'missing', NOW, false), null);
  assert.equal(classifyStream(null, 'iso', NOW, false), null);
});

test('createProjectsPageState returns the documented shape and reads initial flags', () => {
  const empty = createProjectsPageState();
  assert.deepEqual(empty, {
    expandedProjectId: null,
    keepActiveByStreamId: {},
    showPreviousByProjectId: {},
  });

  const seeded = createProjectsPageState({
    expandedProjectId: 'p1',
    keepActiveByStreamId: { s1: true, s2: false },
    showPreviousByProjectId: new Set(['p1']),
  });
  assert.equal(seeded.expandedProjectId, 'p1');
  assert.deepEqual(seeded.keepActiveByStreamId, { s1: true });
  assert.deepEqual(seeded.showPreviousByProjectId, { p1: true });
});

test('state helpers return new state and never mutate the previous one', () => {
  const initial = deepFreeze(createProjectsPageState());

  const expanded = setExpandedProject(initial, 'p1');
  assert.notEqual(expanded, initial);
  assert.equal(expanded.expandedProjectId, 'p1');
  assert.equal(initial.expandedProjectId, null);

  const kept = toggleKeepActive(expanded, 's1');
  assert.notEqual(kept, expanded);
  assert.deepEqual(kept.keepActiveByStreamId, { s1: true });
  assert.deepEqual(expanded.keepActiveByStreamId, {});

  const keptOff = toggleKeepActive(kept, 's1');
  assert.notEqual(keptOff, kept);
  assert.deepEqual(keptOff.keepActiveByStreamId, {});
  assert.deepEqual(kept.keepActiveByStreamId, { s1: true });

  const shown = showPreviousForProject(keptOff, 'p1');
  assert.notEqual(shown, keptOff);
  assert.deepEqual(shown.showPreviousByProjectId, { p1: true });
  assert.deepEqual(keptOff.showPreviousByProjectId, {});

  const hidden = hidePreviousForProject(shown, 'p1');
  assert.notEqual(hidden, shown);
  assert.deepEqual(hidden.showPreviousByProjectId, {});
  assert.deepEqual(shown.showPreviousByProjectId, { p1: true });
});

test('renderStreamsForProject shows checks, outputs, blockers and source links', () => {
  const html = renderStreamsForProject(
    { id: 'p1', streamIds: ['s1'] },
    { streams: [fullStream()] },
    createProjectsPageState(),
    { nowIso: NOW },
  );

  assert.ok(html.includes(STREAMS_COPY.checks));
  assert.ok(html.includes('Wire the app'));
  assert.ok(html.includes(STREAMS_COPY.outputs));
  assert.ok(html.includes('App bundle'));
  assert.ok(html.includes('Need DB access'));
  assert.ok(html.includes(STREAMS_COPY.sourceLinks));
  assert.ok(html.includes('src/docs.md'));
  assert.ok(html.includes('src/app.mjs'));
  assert.ok(html.includes(STREAMS_COPY.keepActive));
  assert.ok(html.includes('data-action="projects-keep-active-toggle"'));
});

test('an empty sub-field emits no label or heading (checks-only stream omits outputs and source links)', () => {
  const checksOnly = stream({
    id: 'co1',
    checks: [{ id: 'c1', title: 'Only check', state: 'todo', blocker: null }],
    outputs: [],
    blockers: [],
    sourceLinks: [],
  });
  const html = renderStreamsForProject(
    { id: 'p1', streamIds: ['co1'] },
    { streams: [checksOnly] },
    createProjectsPageState(),
    { nowIso: NOW },
  );

  assert.ok(html.includes(STREAMS_COPY.checks));
  assert.ok(html.includes('Only check'));
  assert.ok(!html.includes(STREAMS_COPY.outputs), 'empty outputs must not render its label');
  assert.ok(!html.includes(STREAMS_COPY.sourceLinks), 'empty source links must not render its label');
});

test('quiet streams render greyed but visible inside the expanded project', () => {
  const quiet = stream({
    id: 'q1',
    latestChangeAt: NOW_MS - 301 * 60_000,
    checks: [{ id: 'c1', title: 'Quiet check', state: 'todo', blocker: null }],
  });
  const html = renderStreamsForProject(
    { id: 'p1', streamIds: ['q1'] },
    { streams: [quiet] },
    createProjectsPageState(),
    { nowIso: NOW },
  );

  assert.ok(html.includes('pr-stream-quiet'));
  assert.ok(html.includes('Quiet check'));
  assert.ok(html.includes(STREAMS_COPY.quiet));
  assert.ok(html.includes('&gt;5h'), 'quiet reason renders escaped');
});

test('previous streams collapse behind a count and reason and expand on demand', () => {
  const project = { id: 'p1', streamIds: ['old1', 'none1'] };
  const readModel = {
    streams: [
      stream({
        id: 'old1',
        latestChangeAt: NOW_MS - 2881 * 60_000,
        checks: [{ id: 'c-old', title: 'Old check', state: 'done', blocker: null }],
      }),
      stream({
        id: 'none1',
        latestChangeAt: null,
        checks: [{ id: 'c-none', title: 'No time check', state: 'todo', blocker: null }],
      }),
    ],
  };

  const collapsed = renderStreamsForProject(project, readModel, createProjectsPageState(), { nowIso: NOW });
  assert.ok(collapsed.includes(`${STREAMS_COPY.previous} (2)`));
  assert.ok(!collapsed.includes('Old check'), 'previous row content is hidden while collapsed');
  assert.ok(!collapsed.includes('No time check'));
  assert.ok(collapsed.includes('&gt;48h'), 'previous reason renders escaped');
  assert.ok(collapsed.includes(STREAMS_COPY.noRecentUpdate));
  assert.ok(collapsed.includes('data-action="projects-previous-show"'));

  const expanded = renderStreamsForProject(project, readModel, showPreviousForProject(createProjectsPageState(), 'p1'), { nowIso: NOW });
  assert.ok(expanded.includes('Old check'));
  assert.ok(expanded.includes('No time check'));
  assert.ok(expanded.includes('is-open'));
  assert.ok(expanded.includes('data-action="projects-previous-hide"'));
});

test('keep active is per stream and renders the person-only toggle state', () => {
  const project = { id: 'p1', streamIds: ['s1', 's2'] };
  const readModel = {
    streams: [
      stream({
        id: 's1',
        latestChangeAt: NOW_MS - 2881 * 60_000,
        checks: [{ id: 'c1', title: 'Kept check', state: 'todo', blocker: null }],
      }),
      stream({
        id: 's2',
        latestChangeAt: NOW_MS - 5 * 60_000,
        checks: [{ id: 'c2', title: 'Fresh check', state: 'todo', blocker: null }],
      }),
    ],
  };
  const state = createProjectsPageState({ keepActiveByStreamId: { s1: true } });
  const html = renderStreamsForProject(project, readModel, state, { nowIso: NOW });

  assert.ok(html.includes('Kept check'), 'a kept-active stream stays visible instead of going to Previous');
  assert.ok(html.includes('Fresh check'));

  const keptRow = html.slice(html.indexOf('data-stream-id="s1"'), html.indexOf('data-stream-id="s2"'));
  assert.ok(keptRow.includes('aria-pressed="true"'));

  const freshRow = html.slice(html.indexOf('data-stream-id="s2"'));
  assert.ok(freshRow.includes('aria-pressed="false"'));
});

test('streams with nothing to show are omitted and an empty project renders no stream body', () => {
  const emptyStream = stream({ id: 'empty1' });
  assert.equal(
    renderStreamsForProject({ id: 'p1', streamIds: ['empty1'] }, { streams: [emptyStream] }, createProjectsPageState(), { nowIso: NOW }),
    '',
  );
  assert.equal(renderStreamRow(emptyStream, { state: 'active', reason: 'recent' }), '');
});

test('renderStreamRow renders one stream row with reason and keep active toggle', () => {
  const row = renderStreamRow(
    stream({
      id: 's1',
      latestChangeAt: null,
      checks: [{ id: 'c1', title: 'Lone check', state: 'todo', blocker: null }],
    }),
    { state: 'unknown', reason: 'no-activity' },
  );

  assert.ok(row.includes('Lone check'));
  assert.ok(row.includes('pr-stream-previous'));
  assert.ok(row.includes(STREAMS_COPY.noRecentUpdate));
  assert.ok(row.includes(STREAMS_COPY.keepActive));
  assert.ok(row.includes('data-action="projects-keep-active-toggle"'));
});

test('escapes stream data and ids', () => {
  const html = renderStreamsForProject(
    { id: '<p1>', streamIds: ['<s1>'] },
    {
      streams: [
        stream({
          id: '<s1>',
          projectId: '<p1>',
          checks: [{ id: 'c1', title: '<script>alert(1)</script>', state: 'todo', blocker: null }],
        }),
      ],
    },
    createProjectsPageState(),
    { nowIso: NOW },
  );

  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('never calls fetch or a model provider while rendering streams', () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('no fetch');
  };
  try {
    const html = renderStreamsForProject(
      { id: 'p1', streamIds: ['s1'] },
      { streams: [fullStream()] },
      createProjectsPageState(),
      { nowIso: NOW },
    );
    assert.ok(html.includes('Wire the app'));
  } finally {
    if (original === undefined) delete globalThis.fetch;
    else globalThis.fetch = original;
  }
});

test('Keep active toggles stale streams whose IDs match built-in object methods', () => {
  for (const id of ['toString', 'valueOf', 'hasOwnProperty']) {
    const project = { id: 'p1', streamIds: [id] };
    const model = { streams: [stream({ id, latestChangeAt: NOW_MS - 2881 * 60_000,
      checks: [{ id: 'c1', title: 'Visible when kept', state: 'todo', blocker: null }],
    })] };
    const visible = state => renderStreamsForProject(project, model, state, { nowIso: NOW })
      .includes('Visible when kept');
    const initial = createProjectsPageState();
    const kept = toggleKeepActive(initial, id);
    const cleared = toggleKeepActive(kept, id);
    assert.deepEqual(kept.keepActiveByStreamId, { [id]: true });
    assert.deepEqual(cleared.keepActiveByStreamId, {});
    assert.deepEqual([initial, kept, cleared].map(visible), [false, true, false]);
  }
});

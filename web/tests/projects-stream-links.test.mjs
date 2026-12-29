import { test } from 'node:test';
import assert from 'node:assert/strict';

import { streamLinks } from '../server/modules/projects/stream-links.mjs';
import { buildT3ThreadLink } from '../server/modules/sessions/attention.mjs';
import { threadKey } from '../server/modules/projects/t3-metadata.mjs';

const HOST = 'host-1';
const ENV = 'env-1';
const T3P = 't3p';

const LINK_FIELDS = ['key', 'projectId', 'streamId', 'parentStreamId', 'href'].sort();

function person() {
  return { kind: 'person', threadAccess: 'current' };
}

function key(threadId, environmentId = ENV) {
  return threadKey(HOST, environmentId, T3P, threadId);
}

function thread(threadId, { parentKey = null, environmentId = ENV } = {}) {
  return {
    key: key(threadId, environmentId),
    parentKey,
    environmentId,
    t3ProjectId: T3P,
    threadId,
    status: 'completed',
    updatedAt: 1,
    settledAt: null,
    archivedAt: null,
    completedAt: null,
  };
}

function project(id, title) {
  return { kind: 'project', id, title, lifecycle: 'active', bindingIds: [], changedAt: 1 };
}

function stream(id, projectId, parentId = null, latestUpdate = 'CANARY-UPDATE') {
  return { kind: 'stream', id, projectId, parentId, role: 'builder', goalIds: [], lifecycle: 'active', latestUpdate };
}

function binding(keyId, projectId, streamId, via, allowOpen, shared = false) {
  return { key: keyId, projectId, streamId, via, allowOpen, shared };
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Map) {
    for (const [k, v] of value) {
      deepFreeze(k);
      deepFreeze(v);
    }
    return value;
  }
  for (const name of Object.getOwnPropertyNames(value)) deepFreeze(value[name]);
  return Object.freeze(value);
}

test('binds two identically named products, separate advisers and a delegated builder to one correct child link', () => {
  const viewer = person();
  const rows = [
    project('p1', 'Atlas'),
    project('p2', 'Atlas'),
    stream('adv-1', 'p1'),
    stream('run-1', 'p1', 'adv-1'),
    stream('adv-2', 'p2'),
  ];
  const threads = [
    thread('t-adv-1'),
    thread('t-run-1', { parentKey: key('t-adv-1') }),
    thread('t-adv-2'),
  ];
  const bindings = [
    binding(key('t-adv-1'), 'p1', 'adv-1', 'assignment', true),
    binding(key('t-run-1'), 'p1', 'run-1', 'owner', true),
    binding(key('t-adv-2'), 'p2', 'adv-2', 'assignment', true),
  ];

  const res = streamLinks({ threads, rows, bindings, viewer });

  assert.deepEqual(res.unmatched, []);
  assert.deepEqual(res.links.map((l) => l.key), [key('t-adv-1'), key('t-adv-2'), key('t-run-1')].sort());

  const byKey = new Map(res.links.map((l) => [l.key, l]));
  assert.deepEqual(byKey.get(key('t-adv-1')), {
    key: key('t-adv-1'),
    projectId: 'p1',
    streamId: 'adv-1',
    parentStreamId: null,
    href: buildT3ThreadLink(ENV, 't-adv-1'),
  });
  assert.deepEqual(byKey.get(key('t-adv-2')), {
    key: key('t-adv-2'),
    projectId: 'p2',
    streamId: 'adv-2',
    parentStreamId: null,
    href: buildT3ThreadLink(ENV, 't-adv-2'),
  });

  // The delegated builder is the one correct child link: it lands on its own
  // run stream and keeps the adviser as parent because the bound parent
  // (t-adv-1 -> adv-1) agrees with run-1's existing parentId.
  const child = byKey.get(key('t-run-1'));
  assert.equal(child.projectId, 'p1');
  assert.equal(child.streamId, 'run-1');
  assert.equal(child.parentStreamId, 'adv-1');
  assert.equal(child.href, buildT3ThreadLink(ENV, 't-run-1'));

  // No extra project or stream beyond the visible rows.
  for (const link of res.links) {
    assert.ok(['p1', 'p2'].includes(link.projectId));
    assert.ok(['adv-1', 'run-1', 'adv-2'].includes(link.streamId));
    assert.deepEqual(Object.keys(link).sort(), LINK_FIELDS);
  }
});

test('missing, foreign and hidden parent stream yields null parentStreamId', () => {
  const viewer = person();
  const threads = [thread('t-run-1'), thread('t-adv-2')];
  const bindings = [
    binding(key('t-run-1'), 'p1', 'run-1', 'assignment', true),
    binding(key('t-adv-2'), 'p2', 'adv-2', 'assignment', true),
  ];

  // Missing (and, identically, hidden: a 2c-filtered parent is absent from
  // rows) parent stream -> null.
  const missing = streamLinks({
    threads,
    rows: [project('p1', 'Atlas'), project('p2', 'Atlas'), stream('run-1', 'p1', 'adv-1'), stream('adv-2', 'p2')],
    bindings,
    viewer,
  });
  const missingChild = missing.links.find((l) => l.streamId === 'run-1');
  assert.equal(missingChild.parentStreamId, null);

  // Foreign parent: run-1's parentId points at a stream in another project.
  const foreign = streamLinks({
    threads,
    rows: [project('p1', 'Atlas'), project('p2', 'Atlas'), stream('run-1', 'p1', 'adv-2'), stream('adv-2', 'p2')],
    bindings,
    viewer,
  });
  const foreignChild = foreign.links.find((l) => l.streamId === 'run-1');
  assert.equal(foreignChild.parentStreamId, null);

  // Hidden parent expressed explicitly: the parent stream row is simply not in
  // the visible set, which behaves exactly like missing.
  const hidden = streamLinks({
    threads,
    rows: [project('p1', 'Atlas'), project('p2', 'Atlas'), stream('run-1', 'p1', 'adv-1'), stream('adv-2', 'p2')],
    bindings,
    viewer,
  });
  const hiddenChild = hidden.links.find((l) => l.streamId === 'run-1');
  assert.equal(hiddenChild.parentStreamId, null);
});

test('split, undo and dismiss bindings resolve by precedence and replay identically in reverse', () => {
  const viewer = person();
  const rows = [project('p1', 'P'), stream('s-owner', 'p1'), stream('s-a', 'p1'), stream('s-b', 'p1')];
  const k = key('t1');
  const threads = [thread('t1')];

  // 1. Unique canonical owner binding.
  const ownerOnly = [binding(k, 'p1', 's-owner', 'owner', true)];
  let res = streamLinks({ threads, rows, bindings: ownerOnly, viewer });
  assert.deepEqual(res, {
    links: [{ key: k, projectId: 'p1', streamId: 's-owner', parentStreamId: null, href: buildT3ThreadLink(ENV, 't1') }],
    unmatched: [],
  });

  // 2. Split: two explicit assignments to different streams are ambiguous.
  const split = [ownerOnly[0], binding(k, 'p1', 's-a', 'assignment', true), binding(k, 'p1', 's-b', 'assignment', true)];
  res = streamLinks({ threads, rows, bindings: split, viewer });
  assert.deepEqual(res, { links: [], unmatched: [k] });

  // 3. Undo the split with a saved correction: the correction wins.
  const undone = [...split, binding(k, 'p1', 's-a', 'correction', true)];
  res = streamLinks({ threads, rows, bindings: undone, viewer });
  assert.deepEqual(res.unmatched, []);
  assert.equal(res.links.length, 1);
  assert.equal(res.links[0].streamId, 's-a');
  assert.equal(res.links[0].projectId, 'p1');

  // 4. Dismiss: nothing, not even an unmatched key.
  const dismissed = [...undone, binding(k, 'p1', 's-b', 'dismiss', true)];
  res = streamLinks({ threads, rows, bindings: dismissed, viewer });
  assert.deepEqual(res, { links: [], unmatched: [] });

  // Replay each stage with the binding array reversed -> identical result.
  const stages = [
    [ownerOnly, { links: ['s-owner'], unmatched: [] }],
    [split, { links: [], unmatched: [k] }],
    [undone, { links: ['s-a'], unmatched: [] }],
    [dismissed, { links: [], unmatched: [] }],
  ];
  for (const [bindings, expected] of stages) {
    const reversed = [...bindings].reverse();
    const r = streamLinks({ threads, rows, bindings: reversed, viewer });
    assert.deepEqual(r.unmatched, expected.unmatched);
    assert.deepEqual(r.links.map((l) => l.streamId), expected.links);
  }
});

test('a denied or invalid stronger match never falls through to a weaker tier', () => {
  const viewer = person();
  const rows = [project('p1', 'P'), stream('s-owner', 'p1'), stream('s-a', 'p1')];
  const k = key('t1');
  const threads = [thread('t1')];

  // Correction points at a stream that does not exist; the valid owner binding
  // must not be used instead.
  const res = streamLinks({
    threads,
    rows,
    bindings: [binding(k, 'p1', 's-owner', 'owner', true), binding(k, 'p1', 's-gone', 'correction', true)],
    viewer,
  });
  assert.deepEqual(res, { links: [], unmatched: [k] });

  // Correction points into a different project than the stream actually lives in.
  const res2 = streamLinks({
    threads,
    rows,
    bindings: [binding(k, 'p1', 's-a', 'owner', true), binding(k, 'p-other', 's-a', 'correction', true)],
    viewer,
  });
  assert.deepEqual(res2, { links: [], unmatched: [k] });
});

test('a shared adviser never fans out and yields neither links nor unmatched keys', () => {
  const viewer = person();
  const rows = [project('p1', 'P'), project('p2', 'P'), stream('s1', 'p1'), stream('s2', 'p2')];
  const k = key('t-adv');
  const threads = [thread('t-adv')];

  const shared = [
    binding(k, 'p1', 's1', 'owner', true, true),
    binding(k, 'p2', 's2', 'owner', true, true),
  ];
  const res = streamLinks({ threads, rows, bindings: shared, viewer });
  assert.deepEqual(res, { links: [], unmatched: [] });

  const single = streamLinks({ threads, rows, bindings: [binding(k, 'p1', 's1', 'owner', true, true)], viewer });
  assert.deepEqual(single, { links: [], unmatched: [] });
});

test('agent, Brief and revoked viewers see empty arrays before any input is read', () => {
  const hostileThreads = [{ get key() { throw new Error('read threads'); } }];
  const hostileRows = [{ get kind() { throw new Error('read rows'); } }];
  const hostileBindings = [{ get key() { throw new Error('read bindings'); } }];

  const deniedViewers = [
    { kind: 'agent', enabled: true, agentId: 'A' },
    { kind: 'brief' },
    { kind: 'person', threadAccess: 'revoked' },
    { kind: 'person', threadAccess: 'stale' },
    { kind: 'person' },
    { kind: 'nope' },
    null,
  ];

  for (const viewer of deniedViewers) {
    const res = streamLinks({
      threads: hostileThreads,
      rows: hostileRows,
      bindings: hostileBindings,
      viewer,
    });
    assert.deepEqual(res, { links: [], unmatched: [] });
  }
});

test('builds exact safe application links and null href for unsafe ids or denied opening', () => {
  const viewer = person();
  const rows = [project('p1', 'Atlas CANARY-TITLE'), stream('s1', 'p1', null, 'CANARY-UPDATE')];

  // Exact safe application link.
  const safeKey = key('thr-42', 'env-local');
  const safe = streamLinks({
    threads: [thread('thr-42', { environmentId: 'env-local' })],
    rows,
    bindings: [binding(safeKey, 'p1', 's1', 'assignment', true)],
    viewer,
  });
  assert.equal(safe.links.length, 1);
  assert.equal(safe.links[0].href, 't3code://threads/env-local/thr-42');
  assert.equal(safe.links[0].href, buildT3ThreadLink('env-local', 'thr-42'));

  // Unsafe ids: slash, backslash, percent, whitespace and dot segments.
  const unsafe = [
    ['env/local', 'thr-1'],
    ['env-1', 'th/r'],
    ['env-1', 'th\\r'],
    ['env-1', 'th%r'],
    ['env-1', 'th r'],
    ['env-1', 'thr\t42'],
    ['env-1', '.'],
    ['env-1', '..'],
  ];
  for (const [env, tid] of unsafe) {
    const r = streamLinks({
      threads: [thread(tid, { environmentId: env })],
      rows,
      bindings: [binding(threadKey(HOST, env, T3P, tid), 'p1', 's1', 'assignment', true)],
      viewer,
    });
    assert.equal(r.links.length, 1, `link still emitted for ${JSON.stringify([env, tid])}`);
    assert.equal(r.links[0].href, null, `href null for ${JSON.stringify([env, tid])}`);
  }

  // Denied opening: allowOpen false (and omitted).
  const denied = streamLinks({
    threads: [thread('t1')],
    rows,
    bindings: [binding(key('t1'), 'p1', 's1', 'assignment', false)],
    viewer,
  });
  assert.equal(denied.links.length, 1);
  assert.equal(denied.links[0].href, null);

  // No title or path leaks into the JSON output.
  const serialized = JSON.stringify([safe.links, denied.links]);
  assert.ok(!serialized.includes('CANARY-TITLE'));
  assert.ok(!serialized.includes('CANARY-UPDATE'));
  assert.ok(!serialized.includes('/srv'));
  assert.ok(!serialized.includes('Atlas'));
});

test('does not mutate frozen inputs and returns fresh arrays', () => {
  const viewer = deepFreeze({ kind: 'person', threadAccess: 'current' });
  const rows = deepFreeze([project('p1', 'P'), stream('s1', 'p1')]);
  const threads = deepFreeze([thread('t1')]);
  const bindings = deepFreeze([binding(key('t1'), 'p1', 's1', 'assignment', true)]);

  const res = streamLinks({ threads, rows, bindings, viewer });
  assert.equal(res.links.length, 1);
  assert.deepEqual(res.links, [{
    key: key('t1'),
    projectId: 'p1',
    streamId: 's1',
    parentStreamId: null,
    href: buildT3ThreadLink(ENV, 't1'),
  }]);
  assert.deepEqual(res.unmatched, []);

  // Mutating the returned arrays never affects a later call.
  res.links.push('x');
  res.unmatched.push('y');
  const again = streamLinks({ threads, rows, bindings, viewer });
  assert.deepEqual(again, {
    links: [{ key: key('t1'), projectId: 'p1', streamId: 's1', parentStreamId: null, href: buildT3ThreadLink(ENV, 't1') }],
    unmatched: [],
  });
});

test('a visible parent requires its own successful binding to the same project and stream', () => {
  const parent = thread('parent');
  const child = thread('child', { parentKey: parent.key });
  const rows = [stream('a', 'p'), stream('b', 'p', 'a')];
  const correct = binding(parent.key, 'p', 'a', 'correction', true);
  for (const parents of [[], [{ ...correct, via: 'dismiss' }], [{ ...correct, shared: true }],
    [{ ...correct, projectId: 'other' }], [correct, { ...correct, streamId: 'b' }]]) {
    const bindings = [binding(child.key, 'p', 'b', 'assignment', true), ...parents];
    const result = streamLinks({ viewer: person(), rows, threads: [parent, child], bindings });
    assert.equal(result.links.find(link => link.key === child.key).parentStreamId, null);
  }
});

test('duplicate bindings cannot override opening denial in either order', () => {
  for (const via of ['assignment', 'correction', 'owner']) {
    const bindings = [true, false].map(open => binding(key('t'), 'p', 's', via, open));
    const input = { viewer: person(), rows: [stream('s', 'p')], threads: [thread('t')], bindings };
    const result = streamLinks(input);
    assert.equal(result.links[0].href, null);
    assert.deepEqual(streamLinks({ ...input, bindings: bindings.reverse() }), result);
  }
});

test('Unicode whitespace cannot be trimmed or encoded into an approved link', () => {
  for (const id of ['\u00a0env', 'en\u3000v', 'th\u2028r', 'th\u0085r']) {
    for (const row of [thread('t', { environmentId: id }), thread(id)]) {
      const result = streamLinks({ viewer: person(), rows: [stream('s', 'p')], threads: [row],
        bindings: [binding(row.key, 'p', 's', 'assignment', true)] });
      assert.equal(result.links[0].href, null);
    }
  }
});

test('denied viewers never read input properties', () => {
  for (const viewer of [{ kind: 'agent' }, { kind: 'person', threadAccess: 'revoked' }, undefined]) {
    assert.deepEqual(streamLinks({ viewer, get threads() { assert.fail(); },
      get rows() { assert.fail(); }, get bindings() { assert.fail(); } }), { links: [], unmatched: [] });
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { logFacts } from '../server/modules/projects/log-facts.mjs';
import { sessionKey } from '../server/modules/projects/hook-facts.mjs';
import { MAX_CLAUDE_SESSIONS, MAX_CODEX_SESSIONS, TAIL_BYTES } from '../server/modules/sessions/attention.mjs';

const HOST = 'host-1';
const FOLDER = '/srv/app';
const OTHER = '/srv/other';
const FACT_FIELDS = ['at', 'kind', 'sessionKey'].sort();
const IGNORED_CONTENT_FIELDS = ['title', 'lastLine', 'question', 'branch', 'link', 'hostedBy'];

function makeGrant(overrides = {}) {
  return {
    enabled: true,
    authenticated: true,
    scope: 'public',
    personScope: 'local',
    hostId: HOST,
    provider: 'claude',
    approved: new Map([
      ['sess-1', FOLDER],
      ['sess-2', OTHER],
      ['sess-a', FOLDER],
      ['sess-b', FOLDER],
      ['sess-c', FOLDER],
    ]),
    ...overrides,
  };
}

function logRow(overrides = {}) {
  return {
    source: 'claude',
    sessionId: 'sess-1',
    folderPath: FOLDER,
    lastActiveAt: 1000,
    state: 'replied',
    ...overrides,
  };
}

function codexRow(overrides = {}) {
  return {
    source: 'codex',
    sessionId: 'sess-1',
    folderPath: FOLDER,
    lastActiveAt: 1000,
    state: 'replied',
    ...overrides,
  };
}

function bySessionKey(left, right) {
  return left.sessionKey < right.sessionKey ? -1 : left.sessionKey > right.sessionKey ? 1 : 0;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  for (const key of Object.getOwnPropertyNames(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

// ---------------------------------------------------------------------------

test('a fact is the latest {sessionKey,at,kind} per 3d sessionKey', () => {
  const grant = makeGrant();
  const rows = [
    logRow({ sessionId: 'sess-1', lastActiveAt: 1000, state: 'working' }),
    logRow({ sessionId: 'sess-1', lastActiveAt: 3000, state: 'needs_you' }),
    logRow({ sessionId: 'sess-1', lastActiveAt: 2000, state: 'replied' }),
  ];

  const result = logFacts(rows, grant);

  assert.deepEqual(result.gaps, []);
  assert.equal(result.facts.length, 1);
  assert.deepEqual(result.facts[0], {
    sessionKey: sessionKey(HOST, 'claude', 'sess-1'),
    at: 3000,
    kind: 'needs_you',
  });
  assert.deepEqual(Object.keys(result.facts[0]).sort(), FACT_FIELDS);
});

test('working, needs_you and replied are all valid kinds', () => {
  const grant = makeGrant();
  const rows = [
    logRow({ sessionId: 'sess-a', lastActiveAt: 100, state: 'working' }),
    logRow({ sessionId: 'sess-b', lastActiveAt: 200, state: 'needs_you' }),
    logRow({ sessionId: 'sess-c', lastActiveAt: 300, state: 'replied' }),
  ];
  const expected = [
    { sessionKey: sessionKey(HOST, 'claude', 'sess-a'), at: 100, kind: 'working' },
    { sessionKey: sessionKey(HOST, 'claude', 'sess-b'), at: 200, kind: 'needs_you' },
    { sessionKey: sessionKey(HOST, 'claude', 'sess-c'), at: 300, kind: 'replied' },
  ].sort(bySessionKey);

  const result = logFacts(rows, grant);

  assert.deepEqual(result.gaps, []);
  assert.deepEqual(result.facts, expected);
});

test('conflicting equal times yield unknown', () => {
  const grant = makeGrant();
  const rows = [
    logRow({ sessionId: 'sess-1', lastActiveAt: 1000, state: 'working' }),
    logRow({ sessionId: 'sess-1', lastActiveAt: 1000, state: 'replied' }),
  ];

  const result = logFacts(rows, grant);

  assert.deepEqual(result.gaps, []);
  assert.equal(result.facts.length, 1);
  assert.deepEqual(result.facts[0], {
    sessionKey: sessionKey(HOST, 'claude', 'sess-1'),
    at: 1000,
    kind: 'unknown',
  });
});

test('an equal-time tie below the latest time is ignored', () => {
  const grant = makeGrant();
  const rows = [
    logRow({ sessionId: 'sess-1', lastActiveAt: 2000, state: 'replied' }),
    logRow({ sessionId: 'sess-1', lastActiveAt: 500, state: 'working' }),
    logRow({ sessionId: 'sess-1', lastActiveAt: 500, state: 'needs_you' }),
  ];

  const result = logFacts(rows, grant);

  assert.deepEqual(result.gaps, []);
  assert.deepEqual(result.facts, [
    { sessionKey: sessionKey(HOST, 'claude', 'sess-1'), at: 2000, kind: 'replied' },
  ]);
});

test('facts are sorted by sessionKey', () => {
  const grant = makeGrant();
  const rows = [
    logRow({ sessionId: 'sess-c', lastActiveAt: 300 }),
    logRow({ sessionId: 'sess-a', lastActiveAt: 100 }),
    logRow({ sessionId: 'sess-b', lastActiveAt: 200 }),
  ];
  const expectedKeys = ['sess-a', 'sess-b', 'sess-c']
    .map((id) => sessionKey(HOST, 'claude', id))
    .sort();

  const result = logFacts(rows, grant);

  assert.deepEqual(result.gaps, []);
  assert.deepEqual(result.facts.map((fact) => fact.sessionKey), expectedKeys);
});

test('repeated and reversed rows give identical facts', () => {
  const grant = makeGrant();
  const a = logRow({ sessionId: 'sess-1', lastActiveAt: 1000, state: 'working' });
  const b = logRow({ sessionId: 'sess-2', folderPath: OTHER, lastActiveAt: 2000, state: 'replied' });
  const c = logRow({ sessionId: 'sess-1', lastActiveAt: 1500, state: 'needs_you' });
  const expected = [
    { sessionKey: sessionKey(HOST, 'claude', 'sess-1'), at: 1500, kind: 'needs_you' },
    { sessionKey: sessionKey(HOST, 'claude', 'sess-2'), at: 2000, kind: 'replied' },
  ].sort(bySessionKey);

  const forward = logFacts([a, b, c, a, b], grant);
  const reversed = logFacts([b, a, c, b, a], grant);

  assert.deepEqual(reversed.gaps, []);
  assert.deepEqual(forward.facts, expected);
  assert.deepEqual(reversed.facts, expected);
});

test('missing time gives the fixed invalid-log gap', () => {
  const grant = makeGrant();

  assert.deepEqual(logFacts([logRow({ lastActiveAt: undefined })], grant), { facts: [], gaps: ['invalid-log'] });
  assert.deepEqual(logFacts([logRow({ lastActiveAt: 0 })], grant), { facts: [], gaps: ['invalid-log'] });
  assert.deepEqual(logFacts([logRow({ lastActiveAt: -5 })], grant), { facts: [], gaps: ['invalid-log'] });
  assert.deepEqual(logFacts([logRow({ lastActiveAt: 1000.5 })], grant), { facts: [], gaps: ['invalid-log'] });
  assert.deepEqual(logFacts([logRow({ lastActiveAt: '1000' })], grant), { facts: [], gaps: ['invalid-log'] });
});

test('an unknown state gives the fixed invalid-log gap', () => {
  const grant = makeGrant();
  assert.deepEqual(logFacts([logRow({ state: 'busy' })], grant), { facts: [], gaps: ['invalid-log'] });
});

test('explicit truncated input is carried as partial-log and still yields a hint', () => {
  const grant = makeGrant();
  const result = logFacts([logRow({ truncated: true })], grant);

  assert.deepEqual(result.gaps, ['partial-log']);
  assert.equal(result.facts.length, 1);
  assert.deepEqual(result.facts[0], {
    sessionKey: sessionKey(HOST, 'claude', 'sess-1'),
    at: 1000,
    kind: 'replied',
  });
});

test('source mismatch, unapproved session and sibling folder are rejected', () => {
  const grant = makeGrant();

  // Source mismatch: a Codex row in a Claude batch.
  assert.deepEqual(logFacts([codexRow()], grant), { facts: [], gaps: ['invalid-log'] });

  // Session not in the approved map.
  assert.deepEqual(logFacts([logRow({ sessionId: 'sess-9' })], grant), { facts: [], gaps: ['invalid-log'] });

  // Same session in a sibling folder: approved /srv/app, row reports /srv/app2.
  assert.deepEqual(logFacts([logRow({ folderPath: '/srv/app2' })], grant), { facts: [], gaps: ['invalid-log'] });
});

test('enabling one provider never touches the other disabled provider\'s throwing iterator', () => {
  let codexTouched = false;
  const codexRows = {
    [Symbol.iterator]() {
      codexTouched = true;
      throw new Error('boom');
    },
  };

  const claudeGrant = makeGrant();
  const codexGrant = makeGrant({ provider: 'codex', enabled: false });

  const claudeResult = logFacts([logRow()], claudeGrant);
  const codexDenied = logFacts(codexRows, codexGrant);

  assert.equal(codexTouched, false);
  assert.equal(claudeResult.facts.length, 1);
  assert.deepEqual(codexDenied, { facts: [], gaps: ['revoked'] });

  // Reverse: Codex on, Claude off behind a throwing iterator.
  let claudeTouched = false;
  const claudeRows = {
    [Symbol.iterator]() {
      claudeTouched = true;
      throw new Error('boom');
    },
  };

  const codexGrantOn = makeGrant({ provider: 'codex' });
  const claudeGrantOff = makeGrant({ enabled: false });

  const codexResult = logFacts([codexRow()], codexGrantOn);
  const claudeDenied = logFacts(claudeRows, claudeGrantOff);

  assert.equal(claudeTouched, false);
  assert.equal(codexResult.facts.length, 1);
  assert.equal(codexResult.facts[0].sessionKey, sessionKey(HOST, 'codex', 'sess-1'));
  assert.deepEqual(claudeDenied, { facts: [], gaps: ['revoked'] });
});

test('denies missing, scope and revoked grants before reading data', () => {
  assert.deepEqual(logFacts([], null), { facts: [], gaps: ['missing'] });
  assert.deepEqual(logFacts([], makeGrant({ hostId: '' })), { facts: [], gaps: ['missing'] });
  assert.deepEqual(logFacts([], makeGrant({ provider: 't3' })), { facts: [], gaps: ['missing'] });
  assert.deepEqual(logFacts([], makeGrant({ approved: null })), { facts: [], gaps: ['missing'] });
  assert.deepEqual(logFacts([], makeGrant({ scope: 'private' })), { facts: [], gaps: ['scope'] });
  assert.deepEqual(logFacts([], makeGrant({ personScope: 'cloud' })), { facts: [], gaps: ['scope'] });
  assert.deepEqual(logFacts([], makeGrant({ enabled: false })), { facts: [], gaps: ['revoked'] });
  assert.deepEqual(logFacts([], makeGrant({ authenticated: false })), { facts: [], gaps: ['revoked'] });
});

test('non-iterable input gives the fixed invalid-log gap', () => {
  const grant = makeGrant();
  assert.deepEqual(logFacts(null, grant), { facts: [], gaps: ['invalid-log'] });
  assert.deepEqual(logFacts(undefined, grant), { facts: [], gaps: ['invalid-log'] });
  assert.deepEqual(logFacts({}, grant), { facts: [], gaps: ['invalid-log'] });
});

test('missing, empty and truncated batches are distinct via gaps', () => {
  const grant = makeGrant();

  const missing = logFacts(null, grant);
  const empty = logFacts([], grant);
  const truncated = logFacts([logRow({ truncated: true })], grant);

  assert.deepEqual(missing, { facts: [], gaps: ['invalid-log'] });
  assert.deepEqual(empty, { facts: [], gaps: [] });
  assert.equal(truncated.gaps.includes('partial-log'), true);
  assert.equal(truncated.facts.length, 1);
});

test('ignored content fields are never read (CANARY getters)', () => {
  const grant = makeGrant();
  const row = logRow();
  for (const field of IGNORED_CONTENT_FIELDS) {
    Object.defineProperty(row, field, {
      enumerable: true,
      get() {
        throw new Error(`CANARY read: ${field}`);
      },
    });
  }

  const result = logFacts([row], grant);

  assert.deepEqual(result.gaps, []);
  assert.deepEqual(result.facts, [
    { sessionKey: sessionKey(HOST, 'claude', 'sess-1'), at: 1000, kind: 'replied' },
  ]);
});

test('a T3-hosted row without a confirmed mapping remains a session hint', () => {
  const grant = makeGrant();
  const row = logRow({ hostedBy: 't3-code', state: 'needs_you' });

  const result = logFacts([row], grant);

  assert.deepEqual(result.gaps, []);
  assert.equal(result.facts.length, 1);
  assert.deepEqual(result.facts[0], {
    sessionKey: sessionKey(HOST, 'claude', 'sess-1'),
    at: 1000,
    kind: 'needs_you',
  });
});

test('a malformed row with a throwing property never hides later valid rows', () => {
  const grant = makeGrant();
  const good = logRow({ sessionId: 'sess-2', folderPath: OTHER, lastActiveAt: 2000 });
  const malformed = logRow({ sessionId: 'sess-1' });
  Object.defineProperty(malformed, 'lastActiveAt', {
    enumerable: true,
    get() {
      throw new Error('boom');
    },
  });

  const result = logFacts([malformed, good], grant);

  assert.deepEqual(result.gaps, ['invalid-log']);
  assert.equal(result.facts.length, 1);
  assert.deepEqual(result.facts[0], {
    sessionKey: sessionKey(HOST, 'claude', 'sess-2'),
    at: 2000,
    kind: 'replied',
  });
});

test('facts are sorted and inputs are not mutated', () => {
  const grant = makeGrant();
  const rows = [
    logRow({ sessionId: 'sess-c', lastActiveAt: 300 }),
    logRow({ sessionId: 'sess-a', lastActiveAt: 100 }),
    logRow({ sessionId: 'sess-b', lastActiveAt: 200 }),
  ];
  const expectedKeys = ['sess-a', 'sess-b', 'sess-c']
    .map((id) => sessionKey(HOST, 'claude', id))
    .sort();
  deepFreeze(rows);
  deepFreeze(grant);

  const result = logFacts(rows, grant);

  assert.deepEqual(result.gaps, []);
  assert.deepEqual(result.facts.map((fact) => fact.sessionKey), expectedKeys);
});

// ---------------------------------------------------------------------------
// Hardening: whole-grant validation (approved entries included) before rows.

function throwingRows() {
  return {
    get [Symbol.iterator]() {
      throw new Error('rows touched');
    },
  };
}

test('malformed approved entries deny the whole grant before rows are touched', () => {
  const badApproved = [
    new Map([['sess-1', 'relative/path']]),
    new Map([['sess-1', '/srv/app/']]),
    new Map([['sess-1', '/srv/../app']]),
    new Map([['sess-1', '/srv/app/../x']]),
    new Map([['sess-1', '/srv\\app']]),
    new Map([['sess-1', null]]),
    new Map([['sess-1', undefined]]),
    new Map([['sess-1', 123]]),
    new Map([['', FOLDER]]),
    new Map([['sess/1', FOLDER]]),
    new Map([['sess 1', FOLDER]]),
    new Map([['x'.repeat(129), FOLDER]]),
    new Map([['sess-1', FOLDER], ['sess-2', 'bad']]),
  ];

  for (const approved of badApproved) {
    const grant = makeGrant({ approved });
    // A malformed grant is denied before `rows[Symbol.iterator]` is accessed.
    assert.deepEqual(logFacts(throwingRows(), grant), { facts: [], gaps: ['missing'] });
  }
});

test('session ids in the read.mjs allow-list are accepted', () => {
  const grant = makeGrant({
    approved: new Map([['sess_1@host:2.v3', FOLDER]]),
  });
  const row = logRow({ sessionId: 'sess_1@host:2.v3' });

  const result = logFacts([row], grant);

  assert.deepEqual(result.gaps, []);
  assert.equal(result.facts.length, 1);
  assert.equal(result.facts[0].sessionKey, sessionKey(HOST, 'claude', 'sess_1@host:2.v3'));
});

test('row session ids outside the read.mjs allow-list are rejected', () => {
  const grant = makeGrant();
  const rows = [
    logRow({ sessionId: '' }),
    logRow({ sessionId: 'sess/1' }),
    logRow({ sessionId: 'sess 1' }),
    logRow({ sessionId: 'x'.repeat(129) }),
  ];

  for (const row of rows) {
    assert.deepEqual(logFacts([row], grant), { facts: [], gaps: ['invalid-log'] });
  }
});

test('invalid row paths (including undefined and null) are rejected', () => {
  const grant = makeGrant();
  const rows = [
    logRow({ folderPath: undefined }),
    logRow({ folderPath: null }),
    logRow({ folderPath: 'relative/path' }),
    logRow({ folderPath: '/srv/app/' }),
    logRow({ folderPath: '/srv/../app' }),
    logRow({ folderPath: '/srv\\app' }),
    logRow({ folderPath: '' }),
  ];

  for (const row of rows) {
    assert.deepEqual(logFacts([row], grant), { facts: [], gaps: ['invalid-log'] });
  }
});

test('an invalid path is rejected before state or time is read (CANARY getters)', () => {
  const grant = makeGrant();
  const row = logRow({ folderPath: null });
  for (const field of ['state', 'lastActiveAt']) {
    Object.defineProperty(row, field, {
      enumerable: true,
      get() {
        throw new Error(`CANARY read: ${field}`);
      },
    });
  }

  assert.deepEqual(logFacts([row], grant), { facts: [], gaps: ['invalid-log'] });
});

test('an invalid state is rejected before time is read (CANARY getter)', () => {
  const grant = makeGrant();
  const row = logRow({ state: 'busy' });
  Object.defineProperty(row, 'lastActiveAt', {
    enumerable: true,
    get() {
      throw new Error('CANARY read: lastActiveAt');
    },
  });

  assert.deepEqual(logFacts([row], grant), { facts: [], gaps: ['invalid-log'] });
});

test('gaps are sorted deterministically', () => {
  const grant = makeGrant();
  const rows = [
    logRow({ truncated: true, state: 'busy' }),
    logRow({ lastActiveAt: 0 }),
  ];

  assert.deepEqual(logFacts(rows, grant), { facts: [], gaps: ['invalid-log', 'partial-log'] });
});

test('explicit partial-log is preserved on an otherwise invalid row', () => {
  const grant = makeGrant();
  const expected = { facts: [], gaps: ['invalid-log', 'partial-log'] };

  assert.deepEqual(logFacts([logRow({ truncated: true, lastActiveAt: 0 })], grant), expected);
  assert.deepEqual(logFacts([logRow({ truncated: true, state: 'busy' })], grant), expected);
  assert.deepEqual(logFacts([logRow({ truncated: true, source: 'codex' })], grant), expected);
  assert.deepEqual(logFacts([logRow({ truncated: true, folderPath: '/srv/app2' })], grant), expected);
});

// ---------------------------------------------------------------------------
// Opt-in coverage plumbing for scanner session caps and bounded tail reads.

test('coverage corresponds to the scanner\'s real session caps and tail limit', () => {
  assert.equal(MAX_CLAUDE_SESSIONS, 100);
  assert.equal(MAX_CODEX_SESSIONS, 20);
  assert.equal(TAIL_BYTES, 64 * 1024);
});

test('opt-in batch coverage folds caps/tail truncation into partial-log', () => {
  const grant = makeGrant();
  const rows = [logRow()];

  // No coverage supplied: the normal {facts,gaps} shape is unchanged.
  const plain = logFacts(rows, grant);
  assert.deepEqual(Object.keys(plain).sort(), ['facts', 'gaps']);
  assert.deepEqual(plain.gaps, []);
  assert.equal(plain.facts.length, 1);

  // Explicit batch truncation (a session cap or bounded tail read was hit).
  const capped = logFacts(rows, grant, { truncated: true });
  assert.deepEqual(Object.keys(capped).sort(), ['facts', 'gaps']);
  assert.deepEqual(capped.gaps, ['partial-log']);
  assert.deepEqual(capped.facts, plain.facts);

  // An empty batch that was still truncated keeps the partial-log gap.
  assert.deepEqual(logFacts([], grant, { truncated: true }), { facts: [], gaps: ['partial-log'] });

  // Explicitly not truncated, or empty coverage, adds nothing.
  assert.deepEqual(logFacts([], grant, { truncated: false }), { facts: [], gaps: [] });
  assert.deepEqual(logFacts([], grant, {}), { facts: [], gaps: [] });
});

test('coverage never leaks counts, paths or ids and ignores malformed input', () => {
  const grant = makeGrant();
  const rows = [logRow({ truncated: true })];

  // Extra scanner fields are dropped; nothing sensitive is echoed back.
  const result = logFacts(rows, grant, {
    truncated: true,
    capped: 99,
    tailBytes: TAIL_BYTES,
    folderPath: '/srv/secret',
  });

  assert.deepEqual(Object.keys(result).sort(), ['facts', 'gaps']);
  assert.deepEqual(Object.keys(result.facts[0]).sort(), FACT_FIELDS);
  assert.deepEqual(result.gaps, ['partial-log']);
  const json = JSON.stringify(result);
  assert.equal(json.includes('/srv'), false);
  assert.equal(json.includes('sess-1'), false);
  assert.equal(json.includes('capped'), false);
  assert.equal(json.includes('tailBytes'), false);

  // Non-object coverage is ignored.
  const ignored = logFacts([logRow()], grant, 'truncated');
  assert.deepEqual(ignored.gaps, []);
  assert.equal(ignored.facts.length, 1);
});

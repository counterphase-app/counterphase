import { test } from 'node:test';
import assert from 'node:assert/strict';

import { hookFacts, sessionKey } from '../server/modules/projects/hook-facts.mjs';
import { sourceId } from '../server/modules/projects/records.mjs';
import { dedupeKeyOf } from '../server/modules/agent-events/book.mjs';

const HOST = 'host-1';
const CWD = '/srv/app';
const FACT_FIELDS = ['at', 'key', 'kind', 'sessionKey'].sort();

function makeGrant(overrides = {}) {
  return {
    enabled: true,
    authenticated: true,
    scope: 'public',
    personScope: 'local',
    hostId: HOST,
    provider: 'claude',
    approved: new Map([
      ['sess-1', CWD],
      ['sess-2', '/srv/other'],
    ]),
    ...overrides,
  };
}

function claudeStop(overrides = {}) {
  return {
    source: 'claude',
    sessionId: 'sess-1',
    turnId: 'turn-1',
    event: 'stop',
    cwd: CWD,
    at: 1000,
    ...overrides,
  };
}

function codexEvent(overrides = {}) {
  return {
    source: 'codex',
    sessionId: 'sess-1',
    event: 'session_start',
    cwd: CWD,
    at: 1000,
    ...overrides,
  };
}

function factKey(event) {
  return sourceId('hook', HOST, 'event', dedupeKeyOf(event));
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  for (const key of Object.getOwnPropertyNames(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

// ---------------------------------------------------------------------------

test('sessionKey is the sourceId session identity for a host, provider and session', () => {
  assert.equal(
    sessionKey('host-1', 'claude', 'sess-1'),
    sourceId('session', 'host-1', 'claude', 'sess-1'),
  );
  assert.notEqual(
    sessionKey('host-1', 'claude', 'sess-1'),
    sessionKey('host-1', 'codex', 'sess-1'),
  );
  assert.notEqual(
    sessionKey('host-1', 'claude', 'sess-1'),
    sessionKey('host-2', 'claude', 'sess-1'),
  );
});

test('Claude Stop forwards with one turn collapse to one fact keeping the earliest time', () => {
  const grant = makeGrant();
  const events = [
    claudeStop({ at: 2000 }),
    claudeStop({ at: 1000 }),
    claudeStop({ at: 1500 }), // loop-suppressed Stop forward of the same turn
  ];

  const result = hookFacts(events, grant);

  assert.deepEqual(result.gaps, []);
  assert.equal(result.facts.length, 1);
  assert.equal(result.facts[0].kind, 'stop');
  assert.equal(result.facts[0].at, 1000);
  assert.equal(
    result.facts[0].key,
    factKey({ source: 'claude', sessionId: 'sess-1', turnId: 'turn-1', event: 'stop' }),
  );
  assert.deepEqual(Object.keys(result.facts[0]).sort(), FACT_FIELDS);
});

test('a distinct turn survives and a missing turn uses the empty-turn dedupe key', () => {
  const grant = makeGrant();
  const events = [
    claudeStop({ at: 3000, turnId: 'turn-2' }),
    claudeStop({ at: 2000 }),
    claudeStop({ at: 1000, turnId: undefined }),
  ];

  const result = hookFacts(events, grant);

  assert.deepEqual(result.gaps, []);
  assert.equal(result.facts.length, 3);

  const byKind = result.facts.map((fact) => [fact.at, fact.kind]);
  assert.deepEqual(byKind, [
    [1000, 'stop'],
    [2000, 'stop'],
    [3000, 'stop'],
  ]);

  assert.equal(
    result.facts[1].key,
    factKey({ source: 'claude', sessionId: 'sess-1', turnId: 'turn-1', event: 'stop' }),
  );
  assert.equal(
    result.facts[2].key,
    factKey({ source: 'claude', sessionId: 'sess-1', turnId: 'turn-2', event: 'stop' }),
  );
  assert.equal(
    result.facts[0].key,
    factKey({ source: 'claude', sessionId: 'sess-1', turnId: '', event: 'stop' }),
  );
});

test('Claude notification is accepted while text and unknown fields fail closed', () => {
  const grant = makeGrant();
  const good = {
    source: 'claude',
    sessionId: 'sess-1',
    event: 'notification',
    cwd: CWD,
    at: 500,
    notificationType: 'idle_prompt',
  };
  const withText = {
    source: 'claude',
    sessionId: 'sess-1',
    event: 'notification',
    cwd: CWD,
    at: 600,
    text: 'hello',
  };
  const withUnknown = {
    source: 'claude',
    sessionId: 'sess-1',
    event: 'notification',
    cwd: CWD,
    at: 700,
    transcript_path: '/tmp/secret',
  };

  const result = hookFacts([good, withText, withUnknown], grant);

  assert.equal(result.facts.length, 1);
  assert.equal(result.facts[0].kind, 'notification');
  assert.equal(result.facts[0].at, 500);
  assert.deepEqual(result.gaps, ['invalid-hook']);
});

test('Codex start, permission and stop yield three facts; notification is denied', () => {
  const grant = makeGrant({ provider: 'codex' });
  const events = [
    { source: 'codex', sessionId: 'sess-1', event: 'session_start', cwd: CWD, at: 100 },
    { source: 'codex', sessionId: 'sess-1', event: 'permission_request', cwd: CWD, at: 200, notificationType: 'permission_prompt' },
    { source: 'codex', sessionId: 'sess-1', event: 'stop', cwd: CWD, at: 300 },
    { source: 'codex', sessionId: 'sess-1', event: 'notification', cwd: CWD, at: 400, notificationType: 'idle_prompt' },
  ];

  const result = hookFacts(events, grant);

  assert.deepEqual(result.gaps, ['invalid-hook']);
  assert.deepEqual(result.facts.map((fact) => [fact.kind, fact.at]), [
    ['session_start', 100],
    ['permission_request', 200],
    ['stop', 300],
  ]);
});

test('the same session on another host or provider has a different key', () => {
  const claudeGrant = makeGrant({ hostId: 'host-1', provider: 'claude' });
  const otherHostGrant = makeGrant({ hostId: 'host-2', provider: 'claude' });
  const codexGrant = makeGrant({ provider: 'codex' });

  const claudeFacts = hookFacts([claudeStop({ at: 1000 })], claudeGrant);
  const otherHostFacts = hookFacts([claudeStop({ at: 1000 })], otherHostGrant);
  const codexFacts = hookFacts([codexEvent({ event: 'stop', at: 1000 })], codexGrant);

  assert.equal(claudeFacts.facts.length, 1);
  assert.equal(otherHostFacts.facts.length, 1);
  assert.equal(codexFacts.facts.length, 1);

  assert.notEqual(claudeFacts.facts[0].sessionKey, otherHostFacts.facts[0].sessionKey);
  assert.notEqual(claudeFacts.facts[0].key, otherHostFacts.facts[0].key);
  assert.notEqual(claudeFacts.facts[0].sessionKey, codexFacts.facts[0].sessionKey);
  assert.notEqual(claudeFacts.facts[0].key, codexFacts.facts[0].key);
});

test('provider mismatch, cwd sibling and unauthenticated input are rejected', () => {
  // Provider mismatch: a Codex event in a Claude batch.
  assert.deepEqual(
    hookFacts([{ ...claudeStop(), source: 'codex' }], makeGrant()),
    { facts: [], gaps: ['invalid-hook'] },
  );

  // Cwd sibling: approved /srv/app, event reports /srv/app2 (no path resolution).
  assert.deepEqual(
    hookFacts([claudeStop({ cwd: '/srv/app2' })], makeGrant()),
    { facts: [], gaps: ['invalid-hook'] },
  );

  // Unauthenticated grant is denied before any event is read.
  assert.deepEqual(
    hookFacts([claudeStop()], makeGrant({ authenticated: false })),
    { facts: [], gaps: ['revoked'] },
  );
});

test('a disabled grant never touches a throwing iterator', () => {
  let touched = false;
  const events = {
    [Symbol.iterator]() {
      touched = true;
      throw new Error('boom');
    },
  };

  const result = hookFacts(events, makeGrant({ enabled: false }));

  assert.equal(touched, false);
  assert.deepEqual(result, { facts: [], gaps: ['revoked'] });
});

test('denies missing, scope and revoked grants before reading data', () => {
  assert.deepEqual(hookFacts([], null), { facts: [], gaps: ['missing'] });
  assert.deepEqual(hookFacts([], makeGrant({ hostId: '' })), { facts: [], gaps: ['missing'] });
  assert.deepEqual(hookFacts([], makeGrant({ provider: 't3' })), { facts: [], gaps: ['missing'] });
  assert.deepEqual(hookFacts([], makeGrant({ approved: null })), { facts: [], gaps: ['missing'] });
  assert.deepEqual(hookFacts([], makeGrant({ scope: 'private' })), { facts: [], gaps: ['scope'] });
  assert.deepEqual(hookFacts([], makeGrant({ personScope: 'cloud' })), { facts: [], gaps: ['scope'] });
  assert.deepEqual(hookFacts([], makeGrant({ enabled: false })), { facts: [], gaps: ['revoked'] });
  assert.deepEqual(hookFacts([], makeGrant({ authenticated: false })), { facts: [], gaps: ['revoked'] });
});

test('non-iterable and missing-at input give the fixed invalid-hook gap', () => {
  assert.deepEqual(hookFacts(null, makeGrant()), { facts: [], gaps: ['invalid-hook'] });
  assert.deepEqual(hookFacts({}, makeGrant()), { facts: [], gaps: ['invalid-hook'] });

  const missingAt = { source: 'claude', sessionId: 'sess-1', event: 'stop', cwd: CWD };
  assert.deepEqual(hookFacts([missingAt], makeGrant()), { facts: [], gaps: ['invalid-hook'] });
});

test('a malformed event with a throwing property never hides later valid events', () => {
  const grant = makeGrant();
  const good = claudeStop({ at: 2000, turnId: 'turn-2' });
  const malformed = {
    source: 'claude',
    sessionId: 'sess-1',
    event: 'stop',
    cwd: CWD,
  };
  Object.defineProperty(malformed, 'at', {
    enumerable: true,
    get() {
      throw new Error('boom');
    },
  });

  const result = hookFacts([malformed, good], grant);

  assert.deepEqual(result.gaps, ['invalid-hook']);
  assert.equal(result.facts.length, 1);
  assert.equal(result.facts[0].kind, 'stop');
  assert.equal(result.facts[0].at, 2000);
  assert.equal(result.facts[0].sessionKey, sessionKey(HOST, 'claude', 'sess-1'));
});

test('facts are sorted by at then key and inputs are not mutated', () => {
  const grant = makeGrant({ provider: 'claude' });
  const events = [
    claudeStop({ at: 3000, turnId: 'turn-c' }),
    claudeStop({ at: 1000, turnId: 'turn-a' }),
    claudeStop({ at: 2000, turnId: 'turn-b' }),
  ];
  deepFreeze(events);
  deepFreeze(grant);

  const result = hookFacts(events, grant);

  assert.deepEqual(result.gaps, []);
  assert.deepEqual(result.facts.map((fact) => fact.at), [1000, 2000, 3000]);
  assert.deepEqual(result.facts.map((fact) => fact.kind), ['stop', 'stop', 'stop']);
  assert.deepEqual(
    result.facts.map((fact) => fact.key),
    [
      factKey({ source: 'claude', sessionId: 'sess-1', turnId: 'turn-a', event: 'stop' }),
      factKey({ source: 'claude', sessionId: 'sess-1', turnId: 'turn-b', event: 'stop' }),
      factKey({ source: 'claude', sessionId: 'sess-1', turnId: 'turn-c', event: 'stop' }),
    ],
  );
});

test('a whitespace-padded cwd is rejected against the exact grant before normalization', () => {
  const grant = makeGrant(); // approved sess-1 -> /srv/app
  assert.deepEqual(
    hookFacts([claudeStop({ cwd: `${CWD} ` })], grant),
    { facts: [], gaps: ['invalid-hook'] },
  );
  assert.deepEqual(
    hookFacts([claudeStop({ cwd: `${CWD}\u00a0` })], grant),
    { facts: [], gaps: ['invalid-hook'] },
  );
  // The exact canonical cwd still passes.
  assert.equal(hookFacts([claudeStop({ cwd: CWD })], grant).facts.length, 1);
});

test('facts retain no private payload data', () => {
  const grant = makeGrant();
  const events = [
    claudeStop({ at: 1000 }),
    {
      source: 'claude',
      sessionId: 'sess-1',
      event: 'notification',
      cwd: CWD,
      at: 500,
      text: 'PRIVATE-TEXT',
      transcript_path: '/tmp/secret',
      last_assistant_message: 'PRIVATE-MSG',
    },
  ];

  const result = hookFacts(events, grant);
  const serialized = JSON.stringify(result);

  for (const leaked of ['PRIVATE-TEXT', '/tmp/secret', 'PRIVATE-MSG', 'transcript_path', 'last_assistant_message', 'text']) {
    assert.ok(!serialized.includes(leaked), `must not retain ${leaked}`);
  }
  assert.deepEqual(result.gaps, ['invalid-hook']);
  assert.equal(result.facts.length, 1);
  for (const fact of result.facts) {
    assert.deepEqual(Object.keys(fact).sort(), FACT_FIELDS, 'facts expose only the four approved fields');
  }
});

test('hook validation rejects changing accessors without invoking them', () => {
  for (const [field, first, second] of [['cwd', CWD, '/srv/app2'], ['at', 1000, undefined]]) {
    for (const extra of [{}, { unexpected: true }]) {
      let reads = 0;
      const raw = claudeStop(extra);
      Object.defineProperty(raw, field, {
        enumerable: true,
        get() { return reads++ === 0 ? first : second; },
      });
      assert.deepEqual(hookFacts([raw], makeGrant()), { facts: [], gaps: ['invalid-hook'] });
      assert.equal(reads, 0);
    }
  }
});

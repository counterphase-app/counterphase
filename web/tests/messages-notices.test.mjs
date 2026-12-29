/** Browser notices for agent messages: off by default, per-agent levels, privacy default, quiet hours (midnight & DST), 5/hour rate limit + grouping. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { isQuietNow, MAX_PER_AGENT_PER_HOUR, selectNotices } from '../src/places/messages/notices.js';

const HOUR_MS = 3_600_000;
const BASE = Date.UTC(2026, 11, 14, 14, 0, 0);

const msg = (id, overrides = {}) => ({
  id,
  agent: 'a1',
  from: 'Claude Code',
  kind: 'question',
  priority: 'normal',
  title: `Question ${id}`,
  state: 'new',
  expiresAt: BASE + 24 * HOUR_MS,
  createdAt: BASE,
  ...overrides,
});

test('notices stay off by default and respect per-agent levels (none, questions, alerts)', () => {
  const messages = [
    msg('m1', { agent: 'a1', kind: 'question' }),
    msg('m2', { agent: 'a1', kind: 'alert', priority: 'urgent' }),
    msg('m3', { agent: 'a1', kind: 'result' }),
    msg('m4', { agent: 'a2', kind: 'question' }),
  ];

  // Off by default.
  assert.deepEqual(selectNotices({
    messages,
    notices: { isOn: false, showDetail: false, perAgent: {} },
    handled: {},
    sentHistory: new Map(),
    now: BASE,
  }), []);

  // Switched on: a1 = alerts, a2 = none.
  const out = selectNotices({
    messages,
    notices: { isOn: true, showDetail: false, perAgent: { a1: 'alerts', a2: 'none' } },
    handled: {},
    sentHistory: new Map(),
    now: BASE,
  });
  assert.deepEqual(out.map((n) => [n.id, n.title, n.body]), [
    ['message:m1', 'Your agent has a question', ''],
    ['message:m2', 'Your agent sent an alert', ''],
  ]);

  // Default per-agent level is questions only (no alert, no result).
  const qOnly = selectNotices({
    messages,
    notices: { isOn: true, showDetail: true, perAgent: { a2: 'none' } },
    handled: {},
    sentHistory: new Map(),
    now: BASE,
  });
  assert.deepEqual(qOnly.map((n) => [n.id, n.title, n.body]), [
    ['message:m1', 'Question m1', 'Claude Code'],
  ]);
});

test('quiet hours work over midnight and across summer time (DST) in Europe/London', () => {
  const q = { quietStart: '22:00', quietEnd: '07:00', zone: 'Europe/London' };

  // Winter (GMT = UTC): crossing midnight.
  assert.equal(isQuietNow({ ...q, now: Date.UTC(2026, 11, 14, 21, 59) }), false);
  assert.equal(isQuietNow({ ...q, now: Date.UTC(2026, 11, 14, 22, 0) }), true);
  assert.equal(isQuietNow({ ...q, now: Date.UTC(2026, 11, 14, 23, 30) }), true);
  assert.equal(isQuietNow({ ...q, now: Date.UTC(2026, 11, 15, 0, 15) }), true);
  assert.equal(isQuietNow({ ...q, now: Date.UTC(2026, 11, 15, 6, 59) }), true);
  assert.equal(isQuietNow({ ...q, now: Date.UTC(2026, 11, 15, 7, 0) }), false);

  // Spring forward in Europe/London: Sunday 29 March 2026 (01:00 GMT -> 02:00 BST, UTC+1).
  // 05:30 UTC is 06:30 BST (still quiet); 06:05 UTC is 07:05 BST (no longer quiet!).
  assert.equal(isQuietNow({ ...q, now: Date.UTC(2026, 2, 29, 5, 30) }), true);
  assert.equal(isQuietNow({ ...q, now: Date.UTC(2026, 2, 29, 6, 5) }), false);

  // Fall back in Europe/London: Sunday 25 October 2026 (02:00 BST -> 01:00 GMT, UTC+0).
  // 06:30 UTC is 06:30 GMT (still quiet); 07:05 UTC is 07:05 GMT (no longer quiet!).
  assert.equal(isQuietNow({ ...q, now: Date.UTC(2026, 9, 25, 6, 30) }), true);
  assert.equal(isQuietNow({ ...q, now: Date.UTC(2026, 9, 25, 7, 5) }), false);

  // During quiet hours, selectNotices returns nothing.
  assert.deepEqual(selectNotices({
    messages: [msg('m1')],
    notices: { isOn: true, ...q, perAgent: {} },
    handled: {},
    sentHistory: new Map(),
    now: Date.UTC(2026, 11, 14, 23, 0),
  }), []);
});

test('at most 5 notices per agent per hour, the rest grouped together; independent per agent; resets after an hour', () => {
  const sentHistory = new Map();
  const shownIds = new Set();
  const notices = { isOn: true, showDetail: false, perAgent: {} };

  // 8 messages from agent a1 and 1 from agent a2.
  const messages = [
    ...Array.from({ length: 8 }, (_, i) => msg(`m${i + 1}`, { agent: 'a1', createdAt: BASE + i * 1000 })),
    msg('b1', { agent: 'a2', from: 'Codex', createdAt: BASE }),
  ];

  const batch1 = selectNotices({ messages, notices, handled: {}, sentHistory, shownIds, now: BASE });
  const a1Individual = batch1.filter((n) => n.agent === 'a1' && !n.isGroup);
  const a1Group = batch1.filter((n) => n.agent === 'a1' && n.isGroup);
  const a2Individual = batch1.filter((n) => n.agent === 'a2' && !n.isGroup);

  assert.equal(a1Individual.length, MAX_PER_AGENT_PER_HOUR);
  assert.equal(a1Group.length, 1);
  assert.equal(a1Group[0].count, 3);
  assert.match(a1Group[0].body, /3 more/);
  assert.equal(a2Individual.length, 1);

  // Over an hour later, agent a1 gets a fresh budget of 5.
  const laterMsg = msg('m9', { agent: 'a1', createdAt: BASE + HOUR_MS + 1000, expiresAt: BASE + 48 * HOUR_MS });
  const batch2 = selectNotices({
    messages: [laterMsg],
    notices,
    handled: {},
    sentHistory,
    shownIds,
    now: BASE + HOUR_MS + 2000,
  });
  assert.equal(batch2.length, 1);
  assert.equal(batch2[0].id, 'message:m9');
  assert.ok(!batch2[0].isGroup);
});

test('30 messages in one hour produce at most 5 individual notices and 1 grouped notice with fixed id; removed agent keeps no-notices', () => {
  const sentHistory = new Map();
  const shownIds = new Set();
  const notices = { isOn: true, showDetail: false, perAgent: { removed1: 'none' } };
  const emitted = [];
  const all = [];
  for (let i = 1; i <= 30; i += 1) {
    all.push(msg(`burst-${i}`, { agent: 'a1', createdAt: BASE + i * 1000 }));
    emitted.push(...selectNotices({ messages: all, notices, handled: {}, sentHistory, shownIds, now: BASE + i * 1000 }));
  }
  const individuals = emitted.filter((n) => !n.isGroup);
  const groups = emitted.filter((n) => n.isGroup);
  assert.equal(individuals.length, MAX_PER_AGENT_PER_HOUR);
  assert.equal(groups.length, 1, 'Must emit only one grouped notice per agent per hour');
  assert.equal(groups[0].id, `message-group:a1:${Math.floor(BASE / HOUR_MS)}`);

  // Removed agent (agent: null, formerAgent: 'removed1') still respects perAgent: 'none'.
  const fromRemoved = selectNotices({
    messages: [msg('rem-1', { agent: null, formerAgent: 'removed1' })],
    notices,
    handled: {},
    sentHistory: new Map(),
    shownIds: new Set(),
    now: BASE,
  });
  assert.deepEqual(fromRemoved, []);
});

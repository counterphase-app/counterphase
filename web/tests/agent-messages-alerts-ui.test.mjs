/** Person-only agent message UI and shared notification state acceptance tests (synthetic state, no network). */
import assert from 'node:assert/strict';
import test from 'node:test';

import { messageActions, messageForms } from '../src/places/messages/actions.js';
import {
  renderNeedMessage,
  renderAnsweredPending,
  renderMessageBody,
  renderMessageLink,
  findMatchingQuestion,
  renderUnmatchedResults,
  limitAgentNeeds,
} from '../src/places/messages/views.js';
import { selectNotices, isQuietNow, MAX_PER_AGENT_PER_HOUR } from '../src/places/messages/notices.js';
import { createNotificationSync } from '../src/places/messages/notifications.js';
import { splitPage } from '../src/places/brief/page.js';
import { buildAgentMessageItems } from '../server/modules/brief/needs.mjs';
import { renderBrief } from '../src/places/brief/views.js';

globalThis.fetch = () => { throw new Error('no fetch'); };

const NOW = Date.UTC(2026, 11, 14, 14, 0, 0);
const HOUR_MS = 3_600_000;

const questionLine = {
  id: 'message:msg-q1',
  kind: 'question',
  title: 'Pick a release theme',
  detail: 'Choose one option.',
  messageId: 'msg-q1',
  revision: 3,
  from: 'Claude Code',
  at: NOW - 120_000,
  project: 'Website',
  statusLine: 'Pick a theme',
  link: 'https://example.test/preview',
  priority: 'normal',
  actions: [
    { label: 'Light', path: '/api/messages/answer', body: { id: 'msg-q1', answer: 'Light', revision: 3 } },
    { label: 'Dark', path: '/api/messages/answer', body: { id: 'msg-q1', answer: 'Dark', revision: 3 } },
  ],
};

const alertLine = {
  id: 'message:msg-a1',
  kind: 'alert',
  title: 'Server disk at 92%',
  detail: 'Free space is running low.',
  messageId: 'msg-a1',
  revision: 2,
  from: 'Codex',
  at: NOW - 60_000,
  priority: 'urgent',
  actions: [{ label: 'Dismiss', path: '/api/messages/seen', body: { id: 'msg-a1' } }],
};

function makeStoreSpy() {
  const calls = [];
  const methods = [
    'answerMessage', 'dismissMessage', 'removeMessage', 'undoMessage',
    'setSection', 'setToast', 'showServerProblem', 'navigate', 'go',
    'toggleMessageResults', 'expandAgentMessages', 'setAgentUrgent', 'updateMessageNotices',
  ];
  const store = Object.fromEntries(methods.map((name) => [
    name,
    (...args) => {
      calls.push([name, ...args]);
      return Promise.resolve(true);
    },
  ]));
  return { store, calls, called: (name) => calls.filter(([called]) => called === name) };
}

function briefState({ needs = [], list = [], isReadOnly = false, undoById = {} } = {}) {
  return {
    query: '',
    statusFilter: 'active',
    isServerMode: true,
    isReadOnly,
    briefDateLabel: 'Monday 14 December',
    items: [],
    visibleItems: [],
    places: [],
    place: { id: 'brief' },
    view: { density: {}, whole: [] },
    layout: { density: {} },
    start: {},
    agentWork: {},
    interestMatchesById: new Map(),
    work: { open: [], error: '', isAdding: false },
    messages: { resultsOpen: true, busyId: '', error: '', undoById, expandedAgents: [] },
    server: {
      needs,
      messages: {
        list,
        noUrgent: [],
        notices: { isOn: false, showDetail: false, quietStart: '', quietEnd: '', perAgent: {} },
      },
      brief: { choices: {} },
      checks: [],
    },
  };
}

test('in-place answer controls render and invoke messageActions/messageForms with a store spy, no navigation', async () => {
  const line = { ...questionLine, allowFreeText: true };
  const state = {
    isReadOnly: false,
    messages: { busyId: '', error: '', undoById: { 'msg-ans': 'undo-1' } },
  };

  const questionHtml = renderNeedMessage(state, line);
  assert.equal((questionHtml.match(/data-action="msg-answer"/g) || []).length, 2);
  assert.ok(questionHtml.includes('data-answer="Light"'));
  assert.ok(questionHtml.includes('data-answer="Dark"'));
  assert.ok(questionHtml.includes('data-form="msg-reply-form"'));
  assert.ok(questionHtml.includes('data-draft="msg-reply:msg-q1"'));
  assert.ok(questionHtml.includes('data-action="msg-remove"'));
  assert.ok(questionHtml.includes('data-id="msg-q1"'));
  assert.ok(questionHtml.includes('data-revision="3"'));

  const alertHtml = renderNeedMessage(state, alertLine);
  assert.ok(alertHtml.includes('data-action="msg-dismiss"'));
  assert.ok(alertHtml.includes('>Dismiss</button>'));
  assert.ok(!alertHtml.includes('data-action="msg-answer"'));

  const { store, calls, called } = makeStoreSpy();
  messageActions['msg-answer']({
    store,
    el: { dataset: { answer: 'Light', revision: '3' } },
    id: 'msg-q1',
  });
  const firstAnswer = called('answerMessage');
  assert.equal(firstAnswer.length, 1);
  assert.deepEqual(firstAnswer[0], ['answerMessage', 'msg-q1', 'Light', 3]);
  assert.equal(typeof firstAnswer[0][3], 'number');

  const input = { value: '  Dark  ' };
  const form = { dataset: { id: 'msg-q1', revision: '3' }, elements: { answer: input } };
  messageForms['msg-reply-form']({ store, form });
  await new Promise((resolve) => setImmediate(resolve));
  const answers = called('answerMessage');
  assert.equal(answers.length, 2);
  assert.deepEqual(answers[1], ['answerMessage', 'msg-q1', 'Dark', 3]);
  assert.equal(typeof answers[1][3], 'number');
  assert.equal(input.value, '', 'form input clears after a successful answer');
  assert.deepEqual(calls.filter(([name]) => name !== 'answerMessage'), [], 'no other store method or navigation runs');
});

test('hostile text is escaped and message links are safe', () => {
  const hostileTitle = 'Use <script>alert(1)</script> theme?';
  const hostileDetail = '<img src=x onerror=alert(1)> & "quoted"';
  const hostileLine = {
    ...questionLine,
    title: hostileTitle,
    detail: hostileDetail,
    link: 'javascript:alert(1)',
    allowFreeText: true,
  };
  const state = {
    isReadOnly: false,
    messages: { busyId: '', error: '', undoById: {} },
  };
  const html = renderNeedMessage(state, hostileLine);
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!html.includes('href="javascript:'));
  assert.equal(
    renderMessageBody('<script>body()</script>'),
    '<span class="msg-body">&lt;script&gt;body()&lt;/script&gt;</span>',
  );

  const httpsLink = renderMessageLink('https://example.test/preview?a=1&b=2');
  assert.ok(httpsLink.includes('href="https://example.test/preview?a=1&amp;b=2"'));
  assert.ok(httpsLink.includes('target="_blank"'));
  assert.ok(httpsLink.includes('rel="noopener noreferrer"'));
  const httpLink = renderMessageLink('http://example.test/run');
  assert.ok(httpLink.includes('href="http://example.test/run"'));
  assert.ok(httpLink.includes('rel="noopener noreferrer"'));
  assert.equal(renderMessageLink('javascript:alert(1)'), '');
  assert.equal(renderMessageLink('JaVaScRiPt:alert(1)'), '');
  assert.equal(renderMessageLink('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(renderMessageLink(''), '');

  const questionRecord = {
    id: 'msg-q1', kind: 'question', priority: 'urgent', revision: 3, title: hostileTitle,
    text: hostileDetail, project: 'Website', statusLine: 'Pick a theme', state: 'new',
    from: 'Claude Code', createdAt: NOW - 120_000, answers: ['Light', 'Dark'],
    allowFreeText: true, link: 'javascript:alert(1)',
  };
  const { needsYouItems } = buildAgentMessageItems([questionRecord], NOW);
  const stateForBrief = { ...briefState({ needs: needsYouItems, list: [questionRecord] }), frontPage: { top: [], more: [] } };
  const groups = splitPage(stateForBrief, NOW);
  const briefHtml = renderBrief({ ...stateForBrief, page: { groups } }, true);
  assert.ok(!briefHtml.includes('<script>alert(1)</script>'));
  assert.ok(briefHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(briefHtml.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!briefHtml.includes('<img src=x'));
  assert.ok(!briefHtml.includes('href="javascript:'));
  assert.ok(briefHtml.includes('data-action="msg-answer"'));
  assert.ok(briefHtml.includes('data-id="msg-q1"'));
  const linkedGroups = { ...groups, needs: [{ ...groups.needs[0], link: 'https://example.test/preview?a=1&b=2' }] };
  const linkedBrief = renderBrief({ ...stateForBrief, page: { groups: linkedGroups } }, true);
  assert.ok(linkedBrief.includes(httpsLink));
  assert.equal(findMatchingQuestion(briefState({ list: [questionRecord] }), 'website', 'Pick a theme')?.id, 'msg-q1');
  assert.deepEqual(limitAgentNeeds({ messages: {} }, []), []);
});

test('renderAnsweredPending offers Undo only before the agent is told, and shows the right waiting wording', () => {
  const answered = {
    id: 'msg-ans', kind: 'question', priority: 'normal', title: 'Rename branch?',
    state: 'answered', from: 'Codex', createdAt: NOW - 600_000,
    reply: { n: 1, answer: 'Yes', at: NOW - 60_000 },
  };
  const renderOne = (message) => renderAnsweredPending({
    isReadOnly: false,
    messages: { undoById: { [message.id]: 'undo-ans' } },
    server: { messages: { list: [message] } },
  });

  const waiting = renderOne(answered);
  assert.ok(waiting.includes('data-action="msg-undo"'));
  assert.ok(waiting.includes('Waiting for Codex'));
  assert.ok(!waiting.includes('has read it'));
  assert.ok(!waiting.includes('was not told'));

  const read = renderOne({ ...answered, reply: { ...answered.reply, toldAt: NOW - 10_000 } });
  assert.ok(!read.includes('data-action="msg-undo"'));
  assert.ok(read.includes('Codex has read it'));
  assert.ok(!read.includes('Waiting for Codex'));
  assert.ok(!read.includes('was not told'));

  const notTold = renderOne({ ...answered, notToldAt: NOW - 10_000 });
  assert.ok(!notTold.includes('data-action="msg-undo"'));
  assert.ok(notTold.includes('Codex was not told'));
  assert.ok(!notTold.includes('Waiting for Codex'));
  assert.ok(!notTold.includes('has read it'));
});

test('empty states stay hidden and a read-only question with no actions/free text renders no controls', () => {
  assert.equal(renderUnmatchedResults({ server: { messages: { list: [] } } }, []), '');
  assert.equal(renderUnmatchedResults({
    server: {
      messages: {
        list: [{
          id: 'res-shown', kind: 'result', priority: 'normal', title: 'Build green',
          project: 'Website', state: 'new', from: 'Claude Code', createdAt: NOW,
        }],
      },
    },
  }, ['Website']), '');
  assert.equal(renderUnmatchedResults({}, []), '');
  assert.equal(renderAnsweredPending({ server: { messages: { list: [] } } }), '');
  assert.equal(renderAnsweredPending({
    server: {
      messages: {
        list: [{ id: 'q-new', kind: 'question', state: 'new', from: 'Codex', title: 'Still open', createdAt: NOW }],
      },
    },
  }), '');

  const emptyQuestion = {
    id: 'message:q-empty', kind: 'question', title: 'A question with no controls',
    messageId: 'q-empty', revision: 1, from: 'Codex', at: NOW, priority: 'normal',
    actions: [], allowFreeText: false,
  };
  const html = renderNeedMessage({ isReadOnly: true, messages: { undoById: {} } }, emptyQuestion);
  assert.ok(html.includes('A question with no controls'));
  assert.ok(!html.includes('data-action'));
  assert.ok(!html.includes('<button'));
  assert.ok(!html.includes('data-form'));
  assert.ok(!html.includes('msg-controls'));
});

test('notices are off by default, per-agent muted/levelled, private, quiet, and rate-limited', () => {
  const noticeMsg = (id, overrides = {}) => ({
    id,
    agent: 'a1',
    from: 'Claude Code',
    kind: 'question',
    priority: 'normal',
    title: `Question ${id}`,
    text: `Message text ${id}`,
    state: 'new',
    expiresAt: NOW + 24 * HOUR_MS,
    createdAt: NOW,
    ...overrides,
  });

  assert.deepEqual(selectNotices({
    messages: [
      noticeMsg('off-q'),
      noticeMsg('off-a', { kind: 'alert', priority: 'urgent' }),
    ],
    notices: { isOn: false, showDetail: false, perAgent: {} },
    handled: {},
    sentHistory: new Map(),
    now: NOW,
  }), []);

  const levelMessages = [
    noticeMsg('none-q', { agent: 'a-none', createdAt: NOW + 1 }),
    noticeMsg('none-a', { agent: 'a-none', kind: 'alert', priority: 'urgent', createdAt: NOW + 2 }),
    noticeMsg('q-q', { agent: 'a-questions', createdAt: NOW + 3 }),
    noticeMsg('q-a', { agent: 'a-questions', kind: 'alert', priority: 'urgent', createdAt: NOW + 4 }),
    noticeMsg('a-q', { agent: 'a-alerts', createdAt: NOW + 5 }),
    noticeMsg('a-a', { agent: 'a-alerts', kind: 'alert', priority: 'urgent', createdAt: NOW + 6 }),
    noticeMsg('a-r', { agent: 'a-alerts', kind: 'result', createdAt: NOW + 7 }),
  ];
  const levelOut = selectNotices({
    messages: levelMessages,
    notices: {
      isOn: true,
      showDetail: false,
      perAgent: { 'a-none': 'none', 'a-questions': 'questions', 'a-alerts': 'alerts' },
    },
    handled: {},
    sentHistory: new Map(),
    shownIds: new Set(),
    now: NOW + 100,
  });
  assert.deepEqual(levelOut.map((notice) => notice.id), [
    'message:q-q',
    'message:a-q',
    'message:a-a',
  ]);
  assert.ok(!levelOut.some((notice) => notice.agent === 'a-none'), 'muted agent gets no notice');
  assert.ok(!levelOut.some((notice) => notice.id === 'message:q-a'));
  assert.ok(!levelOut.some((notice) => notice.id === 'message:a-r'), 'results are never notified');

  const privateOut = selectNotices({
    messages: [
      noticeMsg('secret-q', { agent: 'a1', title: 'SECRET QUESTION TITLE', text: 'SECRET QUESTION TEXT' }),
      noticeMsg('secret-a', {
        agent: 'a2', from: 'Codex', kind: 'alert', priority: 'urgent',
        title: 'SECRET ALERT TITLE', text: 'SECRET ALERT TEXT',
      }),
    ],
    notices: { isOn: true, showDetail: false, perAgent: { a1: 'questions', a2: 'alerts' } },
    handled: {},
    sentHistory: new Map(),
    shownIds: new Set(),
    now: NOW,
  });
  assert.deepEqual(privateOut.map((notice) => [notice.id, notice.title, notice.body]), [
    ['message:secret-q', 'Your agent has a question', ''],
    ['message:secret-a', 'Your agent sent an alert', ''],
  ]);
  assert.ok(!JSON.stringify(privateOut).includes('SECRET'), 'no message text leaks into neutral notices');

  const quiet = { quietStart: '22:00', quietEnd: '07:00', zone: 'Europe/London' };
  assert.equal(isQuietNow({ ...quiet, now: Date.UTC(2026, 11, 14, 21, 59) }), false);
  assert.equal(isQuietNow({ ...quiet, now: Date.UTC(2026, 11, 14, 22, 0) }), true);
  assert.equal(isQuietNow({ ...quiet, now: Date.UTC(2026, 11, 14, 23, 30) }), true);
  assert.equal(isQuietNow({ ...quiet, now: Date.UTC(2026, 11, 15, 0, 15) }), true);
  assert.equal(isQuietNow({ ...quiet, now: Date.UTC(2026, 11, 15, 6, 59) }), true);
  assert.equal(isQuietNow({ ...quiet, now: Date.UTC(2026, 11, 15, 7, 0) }), false);
  // Europe/London spring forward: 05:30 UTC = 06:30 BST (quiet), 06:05 UTC = 07:05 BST (not quiet).
  assert.equal(isQuietNow({ ...quiet, now: Date.UTC(2026, 2, 29, 5, 30) }), true);
  assert.equal(isQuietNow({ ...quiet, now: Date.UTC(2026, 2, 29, 6, 5) }), false);
  // Europe/London fall back: 06:30 UTC = 06:30 GMT (quiet), 07:05 UTC = 07:05 GMT (not quiet).
  assert.equal(isQuietNow({ ...quiet, now: Date.UTC(2026, 9, 25, 6, 30) }), true);
  assert.equal(isQuietNow({ ...quiet, now: Date.UTC(2026, 9, 25, 7, 5) }), false);
  assert.deepEqual(selectNotices({
    messages: [noticeMsg('quiet-q')],
    notices: { isOn: true, showDetail: false, perAgent: {}, ...quiet },
    handled: {},
    sentHistory: new Map(),
    shownIds: new Set(),
    now: Date.UTC(2026, 11, 14, 23, 0),
  }), []);

  const sentHistory = new Map();
  const shownIds = new Set();
  const notices = { isOn: true, showDetail: false, perAgent: {} };
  const burst = [
    ...Array.from({ length: 8 }, (_, i) => noticeMsg(`burst-${i + 1}`, {
      agent: 'a1',
      createdAt: NOW + i * 1000,
    })),
    noticeMsg('other-1', { agent: 'a2', from: 'Codex', createdAt: NOW }),
  ];
  const batch = selectNotices({
    messages: burst,
    notices,
    handled: {},
    sentHistory,
    shownIds,
    now: NOW + 10_000,
  });
  const a1Individual = batch.filter((notice) => notice.agent === 'a1' && !notice.isGroup);
  const a1Group = batch.filter((notice) => notice.agent === 'a1' && notice.isGroup);
  const a2Individual = batch.filter((notice) => notice.agent === 'a2' && !notice.isGroup);
  assert.equal(a1Individual.length, MAX_PER_AGENT_PER_HOUR);
  assert.equal(a1Group.length, 1);
  assert.equal(a1Group[0].count, 8 - MAX_PER_AGENT_PER_HOUR);
  assert.equal(a1Group[0].id, `message-group:a1:${Math.floor((NOW + 10_000) / HOUR_MS)}`);
  assert.equal(a2Individual.length, 1, 'rate limit is independent per agent');
});

function makeFakeNotification() {
  const created = [];
  class FakeNotification {
    static permission = 'granted';
    constructor(title, opts = {}) {
      this.title = title;
      this.body = opts.body || '';
      this.tag = opts.tag || '';
      this.closed = false;
      created.push(this);
    }
    close() {
      this.closed = true;
      this.onclose?.();
    }
  }
  return { FakeNotification, created };
}

function makeFakeNotificationServer() {
  const RANK = { new: 0, read: 1, dismissed: 2, answered: 3 };
  const entries = new Map();
  const messages = [{ id: 'q-dismiss', kind: 'question', state: 'new', title: 'Approve migration?' }];
  const log = [];
  let seq = 0;
  let clock = 0;
  const handled = () => {
    const out = {};
    for (const entry of entries.values()) {
      if (entry.state !== 'new') out[entry.id] = { kind: entry.kind, state: entry.state, updatedAt: entry.updatedAt };
    }
    return out;
  };
  const apply = (updates) => {
    for (const update of updates) {
      const prev = entries.get(update.id);
      const nextRank = RANK[update.state] ?? 0;
      const prevRank = prev ? (RANK[prev.state] ?? 0) : -1;
      if (!prev || nextRank > prevRank) {
        entries.set(update.id, { id: update.id, kind: update.kind, state: update.state, updatedAt: ++clock });
        seq += 1;
      }
    }
  };
  const handleOne = (update) => {
    apply([update]);
    return { seq, handled: handled() };
  };
  const call = async (path, body) => {
    log.push({ path, body });
    if (path === '/api/messages/notifications') return { seq, handled: handled() };
    if (path === '/api/messages/notifications/handle') {
      const updates = Array.isArray(body?.updates) ? body.updates : [body];
      apply(updates);
      return { seq, handled: handled() };
    }
    throw new Error(`unexpected call ${path}`);
  };
  return { call, handleOne, handled, messages, log };
}

test('shared notification state: handled wins over new across browsers and closes open notices', async () => {
  const server = makeFakeNotificationServer();
  const fakeA = makeFakeNotification();
  const fakeB = makeFakeNotification();
  const browserA = createNotificationSync({ call: server.call, NotificationCtor: fakeA.FakeNotification });
  const browserB = createNotificationSync({ call: server.call, NotificationCtor: fakeB.FakeNotification });
  const id = 'message:q-dismiss';
  const notice = () => browserA.show({ id, kind: 'question', title: 'Your agent has a question', body: '' });

  assert.equal(notice(), null, 'no browser shows anything before reconcile');
  assert.equal(browserB.show({ id, kind: 'question', title: 'Your agent has a question', body: '' }), null);
  assert.equal(await browserA.reconcile(), true);
  assert.equal(await browserB.reconcile(), true);

  const shownA = browserA.show({ id, kind: 'question', title: 'Your agent has a question', body: '' });
  const shownB = browserB.show({ id, kind: 'question', title: 'Your agent has a question', body: '' });
  assert.ok(shownA && shownB);
  assert.deepEqual(browserA.openIds(), [id]);
  assert.deepEqual(browserB.openIds(), [id]);

  assert.equal(await browserA.report(id, 'question', 'dismissed'), true);
  assert.equal(shownA.closed, true);
  assert.deepEqual(browserA.openIds(), []);

  const snapshot = await server.call('/api/messages/notifications');
  assert.equal(snapshot.handled[id]?.state, 'dismissed');
  browserB.applyHandled(snapshot.handled, snapshot.seq);
  assert.equal(shownB.closed, true, 'server handled map closes the open notice in the other browser');
  assert.deepEqual(browserB.openIds(), []);
  assert.equal(browserB.isHandled(id), true);

  const createdA = fakeA.created.length;
  const createdB = fakeB.created.length;
  assert.equal(browserA.show({ id, kind: 'question', title: 'Your agent has a question', body: '' }), null);
  assert.equal(browserB.show({ id, kind: 'question', title: 'Your agent has a question', body: '' }), null);
  assert.equal(fakeA.created.length, createdA);
  assert.equal(fakeB.created.length, createdB);

  // Handled wins over a stale/new map from the server or snapshot.
  const downgraded = server.handleOne({ id, kind: 'question', state: 'new' });
  assert.equal(downgraded.handled[id]?.state, 'dismissed');
  browserB.applyHandled(downgraded.handled, downgraded.seq);
  assert.equal(browserB.isHandled(id), true);
  browserB.applyHandled({ [id]: { kind: 'question', state: 'new', updatedAt: 1 } }, snapshot.seq + 5);
  assert.equal(browserB.isHandled(id), true);
  assert.equal(browserB.show({ id, kind: 'question', title: 'Your agent has a question', body: '' }), null);

  // Dismiss ≠ answer: the underlying question stays new.
  assert.equal(server.messages.find((message) => message.id === 'q-dismiss').state, 'new');
  assert.ok(server.log.some((entry) =>
    entry.path === '/api/messages/notifications/handle'
    && entry.body?.id === id
    && entry.body?.state === 'dismissed'));
  assert.ok(!server.log.some((entry) => entry.body?.state === 'answered'));
});

test('offline report queues to pending and reconcile flushes it and applies the server handled map', async () => {
  const server = makeFakeNotificationServer();
  const fake = makeFakeNotification();
  let offline = false;
  const sync = createNotificationSync({
    call: (path, body) => (offline ? Promise.reject(new Error('offline')) : server.call(path, body)),
    NotificationCtor: fake.FakeNotification,
  });
  assert.equal(sync.show({ id: 'message:q-before', kind: 'question', title: 'Your agent has a question', body: '' }), null);
  assert.equal(await sync.reconcile(), true);
  assert.equal(sync.isReady(), true);

  const openId = 'message:q-offline';
  const open = sync.show({ id: openId, kind: 'question', title: 'Your agent has a question', body: '' });
  assert.ok(open);
  offline = true;
  const reported = await sync.report(openId, 'question', 'dismissed');
  assert.equal(reported, false);
  assert.equal(sync.pendingCount(), 1);
  assert.equal(sync.isReady(), false);
  assert.equal(open.closed, true);
  assert.deepEqual(sync.openIds(), []);

  const otherId = 'message:q-handled-elsewhere';
  server.handleOne({ id: otherId, kind: 'question', state: 'dismissed' });
  assert.equal(sync.show({ id: 'message:q-new', kind: 'question', title: 'Your agent has a question', body: '' }), null);

  offline = false;
  assert.equal(await sync.reconcile(), true);
  assert.equal(sync.pendingCount(), 0);
  assert.equal(sync.isReady(), true);
  const flushed = server.handled();
  assert.equal(flushed[openId]?.state, 'dismissed');
  assert.equal(flushed[otherId]?.state, 'dismissed');
  assert.equal(sync.isHandled(openId), true);
  assert.equal(sync.isHandled(otherId), true);
  assert.equal(sync.show({ id: openId, kind: 'question', title: 'Your agent has a question', body: '' }), null);
  assert.equal(sync.show({ id: otherId, kind: 'question', title: 'Your agent has a question', body: '' }), null);
  assert.ok(server.log.some((entry) =>
    entry.path === '/api/messages/notifications/handle'
    && Array.isArray(entry.body?.updates)
    && entry.body.updates.some((update) => update.id === openId && update.state === 'dismissed')));
});

test('reconnect discards a queued dismiss when the server already has the answer', async () => {
  const id = 'message:answered-while-offline';
  const calls = [];
  let offline = true;
  const sync = createNotificationSync({
    async call(path) {
      calls.push(path);
      if (offline) throw new Error('offline');
      assert.equal(path, '/api/messages/notifications');
      return { seq: 2, handled: { [id]: { kind: 'question', state: 'answered', updatedAt: 42 } } };
    },
  });
  assert.equal(await sync.report(id, 'question', 'dismissed'), false);
  offline = false;
  assert.equal(await sync.reconcile(), true);
  assert.equal(sync.pendingCount(), 0);
  assert.equal(sync.isHandled(id), true);
  assert.deepEqual(calls, ['/api/messages/notifications/handle', '/api/messages/notifications']);
});

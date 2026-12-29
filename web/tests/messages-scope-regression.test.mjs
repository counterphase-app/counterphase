/** Regression coverage for agent messages: agent/project/question isolation, expiry, and dedupe. Synthetic data only. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import { evaluateMissed } from '../server/modules/brief/missed-engine.mjs';
import { createMessagesModule } from '../server/modules/messages/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { renderBrief } from '../src/places/brief/views.js';
import { findMatchingQuestion, renderProjectResults, renderUnmatchedResults } from '../src/places/messages/views.js';
import { selectNotices } from '../src/places/messages/notices.js';
import { openReaders } from './server-readers-helpers.mjs';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const START = Date.now();

async function open(t, { tickMs = 60_000, startAt = START, modules = [] } = {}) {
  let clock = startAt;
  const now = () => clock;
  const app = await openReaders(t, {
    accounts: [],
    modules: [agents, keep, createMessagesModule({ tickMs, now }), ...modules],
  });
  const decide = (what, body) => app.person(`/api/agents/${what}`, body);
  async function add(program = 'Claude Code', { isApproved = true } = {}) {
    const key = crypto.randomBytes(32).toString('base64url');
    const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
    const { name } = await (await fetch(app.origin + CONTROL_AGENT_PATH, {
      method: 'POST',
      headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ program, place: `~/${program.toLowerCase().replace(/\s+/g, '-')}` }),
    })).json();
    const { id } = (await app.person(SERVER_API.items)).body.modules.agents.list.find((one) => one.name === name);
    if (isApproved) await decide('approve', { id });
    const ask = (pathname, body) => app.agent(pathname, body, { [AGENT_HEADER]: key });
    return {
      id, key, name, ask,
      send: (body) => ask('/api/messages/send', body),
      replies: () => ask('/api/messages/replies'),
      start: () => ask('/api/messages/start'),
      confirm: (confirm) => ask('/api/messages/send', { confirm }),
    };
  }
  const state = async () => (await app.person(SERVER_API.items)).body.modules.messages;
  const act = (what, body) => app.person(`/api/messages/${what}`, body);
  return { ...app, now, advance: (ms) => { clock += ms; }, add, decide, state, act };
}

test('agent isolation: two agents using the same ref, payload and project keep separate messages, answers and confirmations', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  const codex = await app.add('Codex');
  const payload = {
    id: 'shared-question', kind: 'question', title: 'Ship it?',
    project: 'Alpha', statusLine: 'Ship it', answers: ['Yes', 'No'],
  };

  const [first, second] = await Promise.all([claude.send(payload), codex.send(payload)]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const both = (await app.state()).list.filter((m) => m.ref === 'shared-question');
  assert.equal(both.length, 2, 'same ref from two agents must be two separate messages');
  const claudeMsg = both.find((m) => m.agent === claude.id);
  const codexMsg = both.find((m) => m.agent === codex.id);
  assert.ok(claudeMsg && codexMsg);
  assert.notEqual(claudeMsg.id, codexMsg.id);

  // Person answers only Claude's question.
  const answered = await app.act('answer', { id: claudeMsg.id, answer: 'Yes', revision: claudeMsg.revision });
  assert.equal(answered.status, 200);

  const claudeReplies = await claude.replies();
  assert.equal(claudeReplies.status, 200);
  assert.equal(claudeReplies.body.replies.length, 1);
  assert.equal(claudeReplies.body.replies[0].id, 'shared-question');
  assert.equal(claudeReplies.body.replies[0].answer, 'Yes');
  const replyNum = claudeReplies.body.replies[0].n;

  // Codex sees neither Claude's message nor the answer, and cannot confirm it.
  const codexReplies = await codex.replies();
  assert.equal(codexReplies.status, 200);
  assert.equal(codexReplies.body.replies.length, 0);
  assert.equal(codexReplies.body.messages.length, 1);
  assert.equal(codexReplies.body.messages[0].id, 'shared-question');
  assert.equal(codexReplies.body.messages[0].state, 'new');
  assert.equal(codexReplies.body.messages[0].reply, undefined);
  const steal = await codex.confirm([replyNum]);
  assert.equal(steal.status, 200);
  assert.deepEqual(steal.body.confirmed, []);
  assert.equal((await claude.replies()).body.replies.length, 1, 'another agent cannot collect the first agent reply');

  // Updating Codex's own ref changes only Codex's message.
  const ownUpdate = await codex.send({ id: 'shared-question', revision: 1, title: 'Codex own question?' });
  assert.equal(ownUpdate.status, 200);
  assert.equal(ownUpdate.body.stored.revision, 2);
  const afterUpdate = (await app.state()).list;
  assert.equal(afterUpdate.find((m) => m.agent === claude.id && m.ref === 'shared-question').title, 'Ship it?');
  assert.equal(afterUpdate.find((m) => m.agent === codex.id && m.ref === 'shared-question').title, 'Codex own question?');

  // Answering Codex's question does not alter Claude's answer.
  const codexAnswer = await app.act('answer', { id: codexMsg.id, answer: 'No', revision: 2 });
  assert.equal(codexAnswer.status, 200);
  assert.equal((await claude.replies()).body.replies[0].answer, 'Yes');
  assert.equal((await codex.replies()).body.replies[0].answer, 'No');
});

test('question/project isolation: STATUS needs match only the same project and line, and results stay with their normalized project', () => {
  const now = Date.UTC(2026, 11, 14, 12, 0, 0);
  const state = {
    messages: { resultsOpen: true },
    server: {
      messages: {
        list: [
          { id: 'qA', kind: 'question', state: 'new', project: 'Website', statusLine: 'Pick a theme', title: 'Theme?', revision: 1 },
          { id: 'qB', kind: 'question', state: 'new', project: 'Other Site', statusLine: 'Pick a theme', title: 'Other theme?', revision: 1 },
          { id: 'qAnswered', kind: 'question', state: 'answered', project: 'Website', statusLine: 'Pick a font', title: 'Font?', revision: 2 },
          { id: 'qTitle', kind: 'question', state: 'new', project: 'Website', title: 'Choose a layout', revision: 1 },
          { id: 'qAlert', kind: 'alert', state: 'new', project: 'Website', statusLine: 'Pick a colour', title: 'Colour?', revision: 1 },
          { id: 'rA', kind: 'result', state: 'new', project: 'Website', title: 'Website result', link: 'https://example.test/a', from: 'Claude Code', createdAt: now, priority: 'normal' },
          { id: 'rB', kind: 'result', state: 'new', project: 'Other Site', title: 'Other result', from: 'Codex', createdAt: now, priority: 'normal' },
          { id: 'rExpired', kind: 'result', state: 'expired', project: 'Website', title: 'Expired result', from: 'Claude Code', createdAt: now, priority: 'normal' },
          { id: 'rNone', kind: 'result', state: 'new', title: 'Unassigned result', from: 'Claude Code', createdAt: now, priority: 'normal' },
        ],
      },
    },
  };

  assert.equal(findMatchingQuestion(state, ' website ', 'pick a theme')?.id, 'qA');
  assert.equal(findMatchingQuestion(state, 'Other Site', 'Pick a theme')?.id, 'qB');
  assert.equal(findMatchingQuestion(state, 'Website', 'Pick a font'), null, 'answered question does not match');
  assert.equal(findMatchingQuestion(state, 'Website', 'Pick a colour'), null, 'non-question does not match');
  assert.equal(findMatchingQuestion(state, 'Unknown project', 'Pick a theme'), null);
  assert.equal(findMatchingQuestion(state, 'Website', 'Choose a layout')?.id, 'qTitle');

  const websiteResults = renderProjectResults(state, ' website ');
  assert.match(websiteResults, /Website result/);
  assert.doesNotMatch(websiteResults, /Other result|Expired result|Unassigned result/);

  const unmatched = renderUnmatchedResults(state, [' website ']);
  assert.doesNotMatch(unmatched, /Website result/);
  assert.match(unmatched, /Other result/);
  assert.match(unmatched, /Unassigned result/);
  assert.doesNotMatch(unmatched, /Expired result/);
});

test('project/question dedupe: a matching question hides the plain STATUS.md need line on a folder project with several needs', () => {
  const now = Date.UTC(2026, 11, 14, 12, 0, 0);
  const state = {
    query: '',
    statusFilter: 'active',
    isServerMode: true,
    isReadOnly: false,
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
    work: { open: [], tasks: [], projects: [], hasTasks: false, today: '2026-12-14', isOn: true, error: '', isAdding: false },
    messages: { resultsOpen: false, busyId: '', error: '', undoById: {}, expandedAgents: [] },
    server: {
      needs: [{
        id: 'message:msg-q1', kind: 'question', title: 'Pick paint', detail: '', messageId: 'msg-q1', revision: 1,
        agent: 'a1', from: 'Claude Code', at: now - 60_000, project: 'Garden Shed', statusLine: 'Pick paint',
        allowFreeText: false, priority: 'normal',
        actions: [{ label: 'Red', path: '/api/messages/answer', body: { id: 'msg-q1', answer: 'Red', revision: 1 } }],
      }],
      messages: {
        list: [{
          id: 'msg-q1', ref: 'q', kind: 'question', priority: 'normal', title: 'Pick paint',
          project: 'Garden Shed', statusLine: 'Pick paint', state: 'new', agent: 'a1', from: 'Claude Code',
          createdAt: now - 60_000, expiresAt: now + DAY_MS, answers: ['Red', 'Blue'], allowFreeText: false, revision: 1,
        }],
        noUrgent: [],
        notices: { isOn: false, showDetail: false, quietStart: '', quietEnd: '', zone: '', perAgent: {} },
      },
      progress: {
        on: true,
        projects: [{
          id: 'proj-1', title: 'Garden Shed', goal: 'Paint the shed', owner: 'Claude Code', updated: now,
          needs: [
            { title: 'Pick paint', blocks: '', due: '', how: '', on: '' },
            { title: 'Sand the door', blocks: '', due: '', how: '', on: '' },
          ],
          steps: [], doneLooksLike: '',
        }],
      },
      work: { today: '2026-12-14', tasks: [], projects: [], hasTasks: false, isOn: true, open: [] },
      brief: { choices: {} },
      checks: [],
    },
  };

  const html = renderBrief(state);
  assert.match(html, /data-action="msg-answer"/, 'question appears once in Needs you with its answer buttons');
  assert.ok(!html.includes('work-need'), 'plain STATUS.md need line must not repeat the matched question');
  assert.ok(!html.includes('Pick paint, and 1 more'), 'project row must not show the combined need text for a matched question');
});

test('project/question dedupe: a question naming its project and line stays visible with answer buttons even when the project need is older', () => {
  const now = Date.parse('2026-12-15T09:00:00Z');
  const gate = {
    privacy: { isPrivate: () => false, isAnyPrivate: () => false, isSourceOpen: () => true, aiOf: () => 'agent', causeOfMail: () => undefined },
    door: { name: 'agents', getItem: (id) => ({ id }), seesSource: () => true },
  };
  const msg = {
    id: 'msg-frost', kind: 'question', priority: 'normal', title: 'Which frost dates should it use?',
    project: 'Garden planner', statusLine: 'Frost dates', answers: ['Met Office', 'My own log'],
    state: 'new', revision: 1, createdAt: now - 3 * HOUR_MS, expiresAt: now + DAY_MS,
    agent: 'agent-1', agentName: 'Builder',
  };
  const project = {
    id: 'proj-garden', kind: 'project', title: 'Garden planner', state: 'waiting',
    needs: 'Frost dates', updatedAt: now - 2 * DAY_MS,
  };
  const res = evaluateMissed({ ...gate, messages: [msg], work: [project], now, zone: 'UTC' });
  const question = res.candidates.find((c) => c.kind === 'agent-question');
  assert.ok(question, 'the agent question must not be dropped behind an older project candidate');
  assert.equal(question.id, 'message:msg-frost');
  assert.deepEqual(question.actions.map((a) => a.label), ['Met Office', 'My own log']);
  assert.ok(!res.candidates.some((c) => c.kind === 'project'), 'the project need is shown once, as the answerable question');
  assert.equal(res.shown[0]?.kind, 'agent-question');
});

test('expiry: kind defaults, 30-day cap, expiry hides messages and refuses answers, and a new expiry reopens with revision', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  const start = app.now();

  assert.equal((await claude.send({ id: 'def-q', kind: 'question', title: 'Default question' })).status, 200);
  assert.equal((await claude.send({ id: 'def-a', kind: 'alert', title: 'Default alert' })).status, 200);
  assert.equal((await claude.send({ id: 'def-r', kind: 'result', title: 'Default result' })).status, 200);
  let list = (await app.state()).list;
  assert.equal(list.find((m) => m.ref === 'def-q').expiresAt, start + 7 * DAY_MS);
  assert.equal(list.find((m) => m.ref === 'def-a').expiresAt, start + 7 * DAY_MS);
  assert.equal(list.find((m) => m.ref === 'def-r').expiresAt, start + 30 * DAY_MS);

  const tooLong = await claude.send({ id: 'too-long', kind: 'question', title: 'Too long', expiresAt: new Date(start + 30 * DAY_MS + 1).toISOString() });
  assert.equal(tooLong.status, 400);
  const inPast = await claude.send({ id: 'past', kind: 'question', title: 'Past', expiresAt: new Date(start).toISOString() });
  assert.equal(inPast.status, 400);

  const soon = new Date(start + 10 * MINUTE_MS).toISOString();
  assert.equal((await claude.send({ id: 'short-q', kind: 'question', title: 'Quick question?', answers: ['Yes', 'No'], expiresAt: soon })).status, 200);
  assert.equal((await claude.send({ id: 'short-a', kind: 'alert', priority: 'urgent', title: 'Quick alert', expiresAt: soon })).status, 200);
  list = (await app.state()).list;
  const shortQ = list.find((m) => m.ref === 'short-q');
  const shortA = list.find((m) => m.ref === 'short-a');
  let snap = (await app.person(SERVER_API.items)).body;
  assert.ok(snap.needs.some((n) => n.messageId === shortQ.id));
  assert.ok(snap.needs.some((n) => n.messageId === shortA.id));

  app.advance(11 * MINUTE_MS);
  list = (await app.state()).list;
  assert.equal(list.find((m) => m.ref === 'short-q'), undefined, 'expired question is omitted from the page');
  assert.equal(list.find((m) => m.ref === 'short-a'), undefined, 'expired alert is omitted from the page');
  assert.ok(list.find((m) => m.ref === 'def-q'), 'seven-day question is still open');
  assert.ok(list.find((m) => m.ref === 'def-r'), 'thirty-day result is still open');
  snap = (await app.person(SERVER_API.items)).body;
  assert.ok(!snap.needs.some((n) => n.messageId === shortQ.id));
  assert.ok(!snap.needs.some((n) => n.messageId === shortA.id));

  const agentMessages = (await claude.replies()).body.messages;
  assert.equal(agentMessages.find((m) => m.id === 'short-q').state, 'expired');
  assert.equal(agentMessages.find((m) => m.id === 'short-a').state, 'expired');
  const lateAnswer = await app.act('answer', { id: shortQ.id, answer: 'Yes' });
  assert.equal(lateAnswer.status, 409);
  assert.match(lateAnswer.body.message, /expired/i);

  const reopened = await claude.send({
    id: 'short-q', revision: shortQ.revision, title: 'Reopened question?',
    expiresAt: new Date(app.now() + MINUTE_MS).toISOString(),
  });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.body.stored.revision, shortQ.revision + 1);
  assert.equal(reopened.body.stored.state, 'new');
  assert.equal((await app.state()).list.find((m) => m.id === shortQ.id).title, 'Reopened question?');
});

test('expiry: an answered question stops waiting after seven days even before any person snapshot or timer tick', async (t) => {
  const app = await open(t, { tickMs: 1_000_000_000 });
  const claude = await app.add('Claude Code');
  assert.equal((await claude.send({ id: 'wait-q', kind: 'question', title: 'Keep draft?', answers: ['Keep', 'Drop'] })).status, 200);
  const msg = (await app.state()).list.find((m) => m.ref === 'wait-q');
  assert.equal((await app.act('answer', { id: msg.id, answer: 'Keep' })).status, 200);

  app.advance(7 * DAY_MS);

  // No person snapshot/timer has run since the clock moved; the agent endpoint must still apply the seven-day limit.
  const replies = await claude.replies();
  assert.equal(replies.status, 200);
  assert.deepEqual(replies.body.replies, [], 'a seven-day-old unconfirmed answer must no longer wait for the agent');
  assert.ok(replies.body.messages.some((one) => one.id === 'wait-q'));
  assert.ok(replies.body.messages.every((one) => !Object.hasOwn(one, 'reply')),
    'message history must not return expired replies');
  const startLines = await claude.start();
  assert.deepEqual(startLines.body.lines, [], 'session-start must not announce a seven-day-old unconfirmed answer');
});

test('dedupe: retrying the exact same message with explicit empty answers is idempotent', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  const payload = { id: 'free-text-q', kind: 'question', title: 'Any preference?', answers: [] };

  const first = await claude.send(payload);
  assert.equal(first.status, 200);
  assert.equal(first.body.stored.revision, 1);
  assert.equal(first.body.refused, undefined);

  const retry = await claude.send(payload);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.refused, undefined, 'the same message with empty answers must not be refused as a changed revision');
  assert.equal(retry.body.stored.id, 'free-text-q');
  assert.equal(retry.body.stored.revision, 1);
  assert.equal(retry.body.stored.state, 'new');
  const list = (await app.state()).list;
  assert.equal(list.length, 1);
  assert.equal(list[0].allowFreeText, true, 'a question with no choices allows free text');
});

test('dedupe: changing project, line, answers or kind under the same id is refused without revision and leaves the original untouched', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  const base = {
    id: 'identity-q', kind: 'question', title: 'Original question',
    project: 'Alpha', statusLine: 'Line A', answers: ['Yes', 'No'],
  };
  assert.equal((await claude.send(base)).status, 200);

  const changed = await claude.send({ id: 'identity-q', project: 'Beta' });
  assert.ok(changed.body.refused);
  assert.equal(changed.body.refused.now.revision, 1);
  assert.equal(changed.body.refused.now.project, 'Alpha');
  assert.ok((await claude.send({ id: 'identity-q', statusLine: 'Line B' })).body.refused);
  assert.ok((await claude.send({ id: 'identity-q', answers: ['Only'] })).body.refused);
  assert.ok((await claude.send({ id: 'identity-q', kind: 'alert' })).body.refused);

  // An unchanged retry is still accepted once.
  const retry = await claude.send(base);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.stored.revision, 1);
  const list = (await app.state()).list;
  assert.equal(list.length, 1);
  assert.equal(list[0].project, 'Alpha');
  assert.equal(list[0].statusLine, 'Line A');
  assert.deepEqual(list[0].answers, ['Yes', 'No']);
});

test('browser notices ignore expired messages and results while keeping per-agent scope', () => {
  const now = Date.UTC(2026, 11, 14, 12, 0, 0);
  const base = { agent: 'a1', from: 'Claude Code', priority: 'normal', state: 'new', createdAt: now };
  const notices = selectNotices({
    messages: [
      { ...base, id: 'open-q', kind: 'question', title: 'Open question', expiresAt: now + MINUTE_MS },
      { ...base, id: 'expired-q', kind: 'question', title: 'Expired question', expiresAt: now },
      { ...base, id: 'expired-alert', kind: 'alert', title: 'Expired alert', expiresAt: now - 1 },
      { ...base, id: 'open-alert', kind: 'alert', title: 'Open alert', expiresAt: now + MINUTE_MS },
      { ...base, id: 'result', kind: 'result', title: 'Result', expiresAt: now + MINUTE_MS },
      { ...base, id: 'other-agent', kind: 'question', agent: 'a2', from: 'Codex', title: 'Other agent', expiresAt: now + MINUTE_MS },
    ],
    notices: { isOn: true, showDetail: false, quietStart: '', quietEnd: '', perAgent: { a1: 'alerts', a2: 'none' } },
    handled: {},
    sentHistory: new Map(),
    shownIds: new Set(),
    now,
  });
  assert.deepEqual(notices.map((n) => n.id), ['message:open-q', 'message:open-alert']);
});

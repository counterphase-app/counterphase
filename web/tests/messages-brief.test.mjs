/** Brief integration for agent messages: Needs you order, due reminders, buttons/free text, results, STATUS.md dedup, urgent switch, safe links. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import { createMessagesModule } from '../server/modules/messages/index.mjs';
import { createRemindersModule } from '../server/modules/reminders/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { renderBrief } from '../src/places/brief/views.js';
import { findMatchingQuestion, limitAgentNeeds, renderAnsweredPending, renderMessageLink, renderNeedMessage, renderUnmatchedResults } from '../src/places/messages/views.js';
import { renderProjects, visibleProjectsOf } from '../src/places/work/views.js';
import { openReaders } from './server-readers-helpers.mjs';

async function open(t) {
  const app = await openReaders(t, {
    accounts: [],
    modules: [agents, keep, createRemindersModule({ tickMs: 60_000 }), createMessagesModule({ tickMs: 60_000 })],
  });
  const add = async (program = 'Claude Code') => {
    const key = crypto.randomBytes(32).toString('base64url');
    const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
    const { name } = await (await fetch(app.origin + CONTROL_AGENT_PATH, {
      method: 'POST',
      headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ program, place: `~/${program}` }),
    })).json();
    const { id } = (await app.person(SERVER_API.items)).body.modules.agents.list.find((one) => one.name === name);
    await app.person('/api/agents/approve', { id });
    return {
      id, key, name,
      send: (body) => app.agent('/api/messages/send', body, { [AGENT_HEADER]: key }),
      replies: () => app.agent('/api/messages/replies', undefined, { [AGENT_HEADER]: key }),
    };
  };
  return { ...app, add };
}

test('an urgent alert is followed by the due reminder and ordinary question in Needs you; urgent switch per agent works', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');

  // Add a due reminder (past due).
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  await app.person('/api/reminders/add', { title: 'Post the parcel', day: yesterday, time: '09:00', zone: 'UTC' });

  // Send an urgent alert and a question with 4 buttons.
  await claude.send({ id: 'u1', kind: 'alert', priority: 'urgent', title: 'Server disk at 92%' });
  await claude.send({ id: 'q1', kind: 'question', title: 'Which release channel?', answers: ['Alpha', 'Beta', 'RC', 'Stable'] });

  const snap = (await app.person(SERVER_API.items)).body;
  const needs = snap.needs;
  assert.equal(needs.length, 3);
  assert.equal(needs[0].kind, 'alert', 'The urgent message is in the top agent block');
  assert.equal(needs[1].kind, 'reminder', 'The due reminder keeps its slot above ordinary questions');
  assert.equal(needs[2].kind, 'question');
  assert.equal(needs[2].actions.length, 4);

  // Switch off "Urgent" for this agent -> urgent alert leaves Needs you!
  await app.person('/api/messages/settings', { agentUrgent: { id: claude.id, allowUrgent: false } });
  const snap2 = (await app.person(SERVER_API.items)).body;
  assert.equal(snap2.needs.length, 2);
  assert.ok(!snap2.needs.some((n) => n.kind === 'alert'));
  assert.equal(snap2.modules.messages.list.find((m) => m.ref === 'u1').priority, 'normal');
});

function messageHtml(state) {
  return limitAgentNeeds(state, state.server.needs || []).map((line) => line.kind === 'more-agent'
    ? 'and ' + line.count + ' more'
    : renderNeedMessage(state, line)).join('') + renderAnsweredPending(state) + renderUnmatchedResults(state);
}

test('Message views render questions, urgent alerts, safe links, hostile text escaped, results folded, and STATUS.md dedup', () => {
  const now = Date.now();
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
    work: { open: [], error: '', isAdding: false },
    messages: { resultsOpen: true, busyId: '', error: '', undoById: { 'msg-ans': 'undo-1' } },
    server: {
      needs: [
        {
          id: 'message:msg-q1',
          kind: 'question',
          title: 'Use <script>alert(1)</script> theme?',
          detail: 'Line one\nLine two',
          messageId: 'msg-q1',
          from: 'Claude Code',
          at: now - 120_000,
          project: 'Website',
          statusLine: 'Pick a theme',
          link: 'https://example.test/preview',
          allowFreeText: true,
          priority: 'normal',
          actions: [
            { label: 'Light', path: '/api/messages/answer', body: { id: 'msg-q1', answer: 'Light' } },
            { label: 'Dark', path: '/api/messages/answer', body: { id: 'msg-q1', answer: 'Dark' } },
          ],
        },
      ],
      messages: {
        list: [
          {
            id: 'msg-q1', kind: 'question', priority: 'normal', revision: 3, title: 'Use <script>alert(1)</script> theme?',
            project: 'Website', statusLine: 'Pick a theme', state: 'new', from: 'Claude Code', createdAt: now - 120_000,
            answers: ['Light', 'Dark'], allowFreeText: true,
          },
          {
            id: 'msg-ans', kind: 'question', priority: 'normal', title: 'Rename branch?',
            state: 'answered', from: 'Codex', createdAt: now - 600_000,
            reply: { n: 1, answer: 'Yes', at: now - 60_000 },
          },
          {
            id: 'msg-res1', kind: 'result', priority: 'normal', title: 'Tests finished',
            text: 'All 42 checks passed.', link: 'https://example.test/run/42',
            state: 'new', from: 'Claude Code', createdAt: now - 300_000,
          },
        ],
        noUrgent: [],
        notices: { isOn: false, showDetail: false, quietStart: '', quietEnd: '', perAgent: {} },
      },
      brief: { choices: {} },
      checks: [],
    },
  };

  const html = messageHtml(state);
  // Hostile script tag is escaped, never raw HTML.
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  // Link shows its address and opens only on click.
  assert.ok(html.includes('href="https://example.test/preview" target="_blank" rel="noopener noreferrer"'));
  assert.ok(html.includes('>https://example.test/preview<'));
  // Bad link renders nothing.
  assert.equal(renderMessageLink('javascript:alert(1)'), '');
  // Answer buttons and free-text form present, with data-draft so half-typed answers survive navigation.
  assert.ok(html.includes('data-action="msg-answer"'));
  assert.ok(html.includes('data-form="msg-reply-form"'));
  assert.ok(html.includes('data-draft="msg-reply:msg-q1"'));
  // Answered question shows Undo while unread, and hides Undo once toldAt is set.
  assert.ok(html.includes('data-action="msg-undo"'));
  assert.ok(html.includes('Waiting for Codex'));
  const afterToldState = {
    ...state,
    server: {
      ...state.server,
      messages: {
        ...state.server.messages,
        list: state.server.messages.list.map((m) => (m.id === 'msg-ans' ? { ...m, reply: { ...m.reply, toldAt: now - 10_000 } } : m)),
      },
    },
  };
  assert.ok(!messageHtml(afterToldState).includes('data-action="msg-undo"'), 'Undo button must disappear after agent has read the answer');
  // Unmatched result renders in folded line.
  assert.ok(html.includes('From your agents'));
  assert.ok(html.includes('Tests finished'));
  // STATUS.md deduplication matches project + statusLine.
  const match = findMatchingQuestion(state, 'website', 'Pick a theme');
  assert.equal(match?.id, 'msg-q1');
  // Folded section hidden when results match a shown project.
  assert.equal(renderUnmatchedResults({ ...state, server: { messages: { list: [{ ...state.server.messages.list[2], project: 'Website' }] } } }, ['Website']), '');
});

test('Needs you preserves mail/events/sources alongside many agent questions, shows three per agent with "and N more", and folds long text', async () => {
  const { collectNeeds } = await import('../server/needs.mjs');
  const now = Date.UTC(2026, 11, 14, 14, 0, 0);
  const fakeQuestions = Array.from({ length: 60 }, (_, i) => ({
    id: `message:q-${i}`,
    kind: 'question',
    title: `Question ${i + 1}`,
    messageId: `q-${i}`,
    agent: 'a1',
    from: 'Claude Code',
    at: now + i,
    until: now + 86_400_000,
    actions: [{ label: 'Yes', path: '/api/messages/answer', body: { id: `q-${i}`, answer: 'Yes' } }],
  }));
  const started = [
    { id: 'messages', running: { needs: () => fakeQuestions } },
    { id: 'mail', running: { needs: () => [{ id: 'mail:1', kind: 'mail', title: 'Reply to Alex', actions: [] }] } },
    { id: 'calendar', running: { needs: () => [{ id: 'event:1', kind: 'event', title: 'Standup', actions: [] }] } },
    { id: 'sources', running: { needs: () => [{ id: 'source:1', kind: 'source', title: 'Feed broken', actions: [] }] } },
  ];
  const collected = collectNeeds(started, { door: { name: 'person', getItem: () => ({}) }, at: now, items: [] });
  assert.ok(collected.some((n) => n.kind === 'mail'), 'Mail must not be pushed out by agent questions');
  assert.ok(collected.some((n) => n.kind === 'event'), 'Events must not be pushed out by agent questions');
  assert.ok(collected.some((n) => n.kind === 'source'), 'Sources must not be pushed out by agent questions');

  // The Brief shows three per agent with "and N more" button, and expands when opened; folds long text.
  const longText = 'A'.repeat(350);
  const list15 = Array.from({ length: 15 }, (_, i) => ({
    id: `q-${i}`, kind: 'question', priority: 'normal', title: `Question ${i + 1}`,
    text: i === 0 ? longText : '', state: 'new', agent: 'a1', from: 'Claude Code', createdAt: now + i,
    answers: ['Yes'], allowFreeText: false,
  }));
  const needs15 = list15.map((m) => ({
    id: `message:${m.id}`, kind: 'question', title: m.title, detail: m.text, messageId: m.id,
    agent: m.agent, from: m.from, at: m.createdAt, priority: 'normal',
    actions: [{ label: 'Yes', path: '/api/messages/answer', body: { id: m.id, answer: 'Yes' } }],
  }));
  const baseState = {
    isServerMode: true, isReadOnly: false, query: '', statusFilter: 'active',
    items: [], visibleItems: [], interestMatchesById: new Map(), places: [],
    briefDateLabel: 'Monday 14 December', greeting: 'Good afternoon', atAGlance: [],
    frontPage: {}, restOpen: false, moreOpen: {}, start: {},
    view: { density: { brief: 'more' }, whole: ['brief:needs'] },
    layout: { density: { brief: 'more' } },
    messages: { resultsOpen: false, busyId: '', undoById: {}, expandedAgents: [] },
    server: { needs: needs15, messages: { list: list15, noUrgent: [], notices: { isOn: false } }, brief: { choices: {} }, checks: [] },
  };
  const collapsed = messageHtml(baseState);
  assert.match(collapsed, /and 12 more/i);
  assert.match(collapsed, /msg-body-fold/);
  assert.ok(!collapsed.includes('Question 4'), 'the 4th question should be hidden until expanded');

  const expanded = messageHtml({ ...baseState, messages: { ...baseState.messages, expandedAgents: ['a1'] } });
  assert.ok(expanded.includes('Question 15'), '15th question must be reachable once expanded');
  assert.doesNotMatch(renderBrief(baseState), /Question 1|msg-answer/);
});

test('questions and answered lines offer Remove, and answered lines after 7 days say "was not told"', () => {
  const now = Date.UTC(2026, 11, 14, 14, 0, 0);
  const state = {
    isServerMode: true, isReadOnly: false, query: '', statusFilter: 'active',
    items: [], visibleItems: [], interestMatchesById: new Map(), places: [],
    briefDateLabel: 'Monday 14 December', greeting: 'Good afternoon', atAGlance: [],
    frontPage: {}, restOpen: false, moreOpen: {}, start: {},
    place: { id: 'brief' },
    view: { density: {}, whole: [] },
    layout: { density: {} },
    messages: { resultsOpen: false, busyId: '', undoById: {}, expandedAgents: [] },
    server: {
      needs: [{
        id: 'message:q-rem', kind: 'question', title: 'Keep?', messageId: 'q-rem', revision: 1,
        from: 'Claude Code', at: now, priority: 'normal', allowFreeText: false,
        actions: [{ label: 'Yes', path: '/api/messages/answer', body: { id: 'q-rem', answer: 'Yes', revision: 1 } }],
      }],
      messages: {
        list: [{
          id: 'q-old', kind: 'question', priority: 'normal', title: 'Old answered?',
          state: 'answered', from: 'Codex', createdAt: now - 8 * 86_400_000,
          notToldAt: now - 86_400_000,
          reply: { n: 1, answer: 'Yes', at: now - 8 * 86_400_000 },
        }],
        noUrgent: [],
        notices: { isOn: false },
      },
      brief: { choices: {} },
      checks: [],
    },
  };
  const html = messageHtml(state);
  assert.ok(html.includes('data-action="msg-remove" data-id="q-rem"'), 'Question must offer Remove');
  assert.ok(html.includes('data-action="msg-remove" data-id="q-old"'), 'Answered line must offer Remove');
  assert.ok(html.includes('Codex was not told'), 'Stopped-waiting line must say "<agent> was not told"');
});

test('folder project result is rendered after the project button (never nested inside it), and results for projects under "N more" stay visible in the folded line', () => {
  const now = Date.UTC(2026, 11, 14, 14, 0, 0);
  const manyProjects = Array.from({ length: 8 }, (_, i) => ({
    id: `p-${i}`,
    title: `Project ${i + 1}`,
    state: 'running',
    isFolder: i === 0,
    from: 'STATUS.md',
    heardAt: now - 60_000,
    createdAt: now - 60_000,
  }));
  const state = {
    isServerMode: true, isReadOnly: false, query: '', statusFilter: 'active',
    items: [], visibleItems: [], interestMatchesById: new Map(), places: [],
    briefDateLabel: 'Monday 14 December', greeting: 'Good afternoon', atAGlance: [],
    frontPage: {}, restOpen: false, moreOpen: {}, start: {},
    place: { id: 'brief' },
    view: { density: {}, whole: [] },
    layout: { density: {} },
    work: { open: [], error: '', isAdding: false },
    messages: { resultsOpen: true, busyId: '', undoById: {}, expandedAgents: [] },
    server: {
      needs: [],
      work: { today: '2026-12-14', tasks: [], projects: manyProjects, hasTasks: false },
      progress: { on: true, projects: [{ id: 'p-0', name: 'Project 1', state: 'running', updatedAt: now - 60_000 }] },
      messages: {
        list: [
          {
            id: 'res-folder', kind: 'result', priority: 'normal', title: 'Build green',
            project: 'Project 1', link: 'https://example.test/build/1',
            state: 'new', from: 'Claude Code', createdAt: now - 30_000,
          },
          {
            id: 'res-hidden-proj', kind: 'result', priority: 'normal', title: 'Hidden project result',
            project: 'Project 8',
            state: 'new', from: 'Claude Code', createdAt: now - 20_000,
          },
        ],
        noUrgent: [],
        notices: { isOn: false },
      },
      brief: { choices: {} },
      checks: [],
    },
  };
  const html = renderProjects(state, () => '') + renderUnmatchedResults(state, visibleProjectsOf(state, now).map(({ title }) => title));
  assert.doesNotMatch(renderBrief(state), /Build green|Hidden project result/);
  // Extract the <button class="work-open" ...>...</button> for the folder project.
  const btnMatch = /<button[^>]*class="work-open"[^>]*>([\s\S]*?)<\/button>/.exec(html);
  assert.ok(btnMatch, 'Folder project button must exist');
  assert.ok(!btnMatch[1].includes('<a '), 'Result link must not be nested inside folder project <button>');
  assert.ok(!btnMatch[1].includes('<button'), 'Result Remove button must not be nested inside folder project <button>');
  assert.ok(html.includes('Build green'), 'Folder project result must still be rendered');
  // Project 8 is under "N more", so its result must appear in the folded "From your agents" section.
  assert.ok(html.includes('Hidden project result'), 'Result for a project hidden under "N more" must not disappear');
});

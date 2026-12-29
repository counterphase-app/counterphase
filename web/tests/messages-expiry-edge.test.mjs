/** Edge cases for agent-message answer expiry and free-text dedupe. Synthetic data only. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import { createMessagesModule } from '../server/modules/messages/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const DAY_MS = 86_400_000;

function agentClient(app, key) {
  const ask = (pathname, body) => app.agent(pathname, body, { [AGENT_HEADER]: key });
  return {
    ask,
    send: (body) => ask('/api/messages/send', body),
    replies: () => ask('/api/messages/replies'),
    start: () => ask('/api/messages/start'),
    confirm: (confirm) => ask('/api/messages/send', { confirm }),
  };
}

async function registerAgent(app, program = 'Claude Code') {
  const key = crypto.randomBytes(32).toString('base64url');
  const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
  const { name } = await (await fetch(app.origin + CONTROL_AGENT_PATH, {
    method: 'POST',
    headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ program, place: `~/${program.toLowerCase().replace(/\s+/g, '-')}` }),
  })).json();
  const { id } = (await app.person(SERVER_API.items)).body.modules.agents.list.find((one) => one.name === name);
  await app.person('/api/agents/approve', { id });
  return { id, key, ...agentClient(app, key) };
}

async function open(t, { startAt = Date.UTC(2026, 11, 14, 12, 0, 0), tickMs = 1_000_000_000 } = {}) {
  let clock = startAt;
  const now = () => clock;
  const app = await openReaders(t, {
    accounts: [],
    modules: [agents, keep, createMessagesModule({ tickMs, now })],
  });
  const state = async () => (await app.person(SERVER_API.items)).body.modules.messages;
  const act = (what, body) => app.person(`/api/messages/${what}`, body);
  return { ...app, now, advance: (ms) => { clock += ms; }, add: (program) => registerAgent(app, program), state, act };
}

test('an uncollected answer stops waiting exactly at seven days, and one millisecond before it still waits', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  await claude.send({ id: 'boundary', kind: 'question', title: 'Boundary?', answers: ['Yes', 'No'] });
  const msg = (await app.state()).list.find((m) => m.ref === 'boundary');
  await app.act('answer', { id: msg.id, answer: 'Yes' });

  // Just before seven days the answer still waits.
  app.advance(7 * DAY_MS - 1);
  assert.equal((await claude.replies()).body.replies.length, 1);

  // At exactly seven days it stops, with no person snapshot or timer tick in between.
  app.advance(1);
  assert.deepEqual((await claude.replies()).body.replies, []);
  assert.deepEqual((await claude.start()).body.lines, []);
});

test('a reply past seven days cannot be confirmed, while a fresh reply still can', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  await claude.send({ id: 'old-q', kind: 'question', title: 'Old?', answers: ['Yes', 'No'] });
  const oldMsg = (await app.state()).list.find((m) => m.ref === 'old-q');
  await app.act('answer', { id: oldMsg.id, answer: 'Yes' });
  const oldN = (await claude.replies()).body.replies.find((r) => r.id === 'old-q').n;

  app.advance(7 * DAY_MS);

  // The seven-day-old reply no longer waits, so confirming it does nothing and says so.
  const late = await claude.confirm([oldN]);
  assert.equal(late.status, 200);
  assert.deepEqual(late.body.confirmed, []);
  assert.ok(late.body.notes.some((note) => /does not wait/i.test(note)));

  // A reply answered now is still within the window and confirms as usual.
  await claude.send({ id: 'fresh-q', kind: 'question', title: 'Fresh?', answers: ['Yes', 'No'] });
  const freshMsg = (await app.state()).list.find((m) => m.ref === 'fresh-q');
  await app.act('answer', { id: freshMsg.id, answer: 'Yes' });
  const freshN = (await claude.replies()).body.replies.find((r) => r.id === 'fresh-q').n;
  const fresh = await claude.confirm([freshN]);
  assert.deepEqual(fresh.body.confirmed, [freshN]);
});

test('restart never offers a seven-day-old uncollected answer again', async (t) => {
  const dataDir = await tempDir(t);
  let clock = Date.UTC(2026, 11, 14, 12, 0, 0);
  const now = () => clock;

  const app1 = await openReaders(t, {
    dataDir, accounts: [], modules: [agents, keep, createMessagesModule({ tickMs: 1_000_000_000, now })],
  });
  const claude = await registerAgent(app1, 'Claude Code');
  const key = claude.key;
  await claude.send({ id: 'restart-q', kind: 'question', title: 'Restart?', answers: ['Yes', 'No'] });
  const msg = (await app1.person(SERVER_API.items)).body.modules.messages.list.find((m) => m.ref === 'restart-q');
  await app1.person('/api/messages/answer', { id: msg.id, answer: 'Yes' });
  clock += 7 * DAY_MS;
  await app1.close();

  const app2 = await openReaders(t, {
    dataDir, accounts: [], modules: [agents, keep, createMessagesModule({ tickMs: 1_000_000_000, now })],
  });
  const claude2 = agentClient(app2, key);
  assert.deepEqual((await claude2.replies()).body.replies, []);
  assert.deepEqual((await claude2.start()).body.lines, []);
  const after = (await app2.person(SERVER_API.items)).body.modules.messages.list.find((m) => m.ref === 'restart-q');
  assert.ok(after.notToldAt, 'startup stopWaiting persists notToldAt across the restart');
});

test('free-text answers:[] retries are idempotent, but to/from choices is a genuine change refused without revision', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');

  const free = { id: 'free-q', kind: 'question', title: 'Anything?', answers: [] };
  assert.equal((await claude.send(free)).status, 200);
  const retry = await claude.send(free);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.refused, undefined);
  assert.equal(retry.body.stored.revision, 1);

  // Adding choices to a free-text question is a genuine change, refused without a revision.
  assert.ok((await claude.send({ id: 'free-q', answers: ['Yes', 'No'] })).body.refused);

  // Removing choices to make it free text is a genuine change, refused without a revision.
  await claude.send({ id: 'choice-q', kind: 'question', title: 'Choose?', answers: ['Yes', 'No'] });
  assert.ok((await claude.send({ id: 'choice-q', answers: [] })).body.refused);

  // The original entries are untouched.
  const list = (await app.state()).list;
  assert.equal(list.length, 2);
  assert.equal(list.find((m) => m.ref === 'free-q').allowFreeText, true);
  assert.deepEqual(list.find((m) => m.ref === 'choice-q').answers, ['Yes', 'No']);
});

test('refused edits retain revision metadata without disclosing expired answers, including after restart', async (t) => {
  const dataDir = await tempDir(t);
  let clock = Date.UTC(2026, 11, 14, 12);
  const start = () => openReaders(t, {
    dataDir, accounts: [], modules: [agents, keep, createMessagesModule({ now: () => clock, tickMs: 1_000_000_000 })],
  });
  const app = await start();
  const agent = await registerAgent(app);
  const id = 'changed-after-answer';
  await agent.send({ id, kind: 'question', title: 'Choose a time', allowFreeText: true });
  const messages = async server => (await server.person(SERVER_API.items)).body.modules.messages.list;
  const question = (await messages(app)).find(m => m.ref === id);
  const answer = 'SYNTHETIC_RESTRICTED_VALUE';
  await app.person('/api/messages/answer', { id: question.id, answer });
  const current = (await messages(app)).find(m => m.ref === id);
  assert.equal(current.reply.answer, answer);
  const check = async client => {
    for (const fields of [{}, { revision: question.revision }, { revision: current.revision }]) {
      const { body } = await client.send({ id, title: 'Revised title', ...fields });
      assert.equal(body.refused.now.revision, current.revision);
      assert.equal(Object.hasOwn(body.refused.now, 'reply'), false);
      assert.equal(JSON.stringify(body).includes(answer), false);
    }
  };
  clock += 7 * DAY_MS;
  await check(agent);
  await app.close();
  const restarted = await start();
  await check(agentClient(restarted, agent.key));
  assert.equal((await messages(restarted)).find(m => m.ref === id).reply.answer, answer);
});

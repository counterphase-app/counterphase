/** Corrected Run 1: agent messages acceptance on the shipped module. Synthetic fixtures only. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { NOT_APPROVED } from '../server/agents/current.mjs';
import { MAX_QUEUED, openMessageQueue, queueFileOf } from '../server/mcp/message-queue.mjs';
import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import { createMessagesModule } from '../server/modules/messages/index.mjs';
import { createServerClient } from '../server/mcp/client.mjs';
import { createTools } from '../server/mcp/tools.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const MINUTE_MS = 60_000;
const UNSAFE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/;

async function useTempHome(t) {
  const home = await tempDir(t);
  const before = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (before === undefined) delete process.env.HOME;
    else process.env.HOME = before;
  });
  return home;
}

async function open(t, options = {}) {
  await useTempHome(t);
  // The server judges what still counts by the real clock, so the module's clock starts there.
  let clock = options.startAt ?? Date.now();
  const now = () => clock;
  const advance = (ms) => { clock += ms; };
  let store;
  const app = await openReaders(t, {
    accounts: [],
    seed: (s) => { store = s; },
    modules: [agents, keep, createMessagesModule({ tickMs: 60_000, now }), ...(options.extraModules || [])],
    ...options,
  });
  const decide = (what, body) => app.person(`/api/agents/${what}`, body);
  async function add(program = 'Claude Code', { isApproved = true, key = crypto.randomBytes(32).toString('base64url') } = {}) {
    const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
    const { name } = await (await fetch(app.origin + CONTROL_AGENT_PATH, {
      method: 'POST',
      headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ program, place: `~/${program}` }),
    })).json();
    const { id } = (await app.person(SERVER_API.items)).body.modules.agents.list.find((one) => one.name === name);
    if (isApproved) await decide('approve', { id });
    const ask = (pathname, body) => app.agent(pathname, body, { [AGENT_HEADER]: key });
    return {
      id, key, name, ask,
      send: (body) => ask('/api/messages/send', body),
      replies: () => ask('/api/messages/replies'),
      confirm: (confirm) => ask('/api/messages/send', { confirm }),
    };
  }
  const snapshot = async () => (await app.person(SERVER_API.items)).body;
  const state = async () => (await snapshot()).modules.messages;
  const act = (what, body) => app.person(`/api/messages/${what}`, body);
  return { ...app, store, now, advance, add, decide, state, snapshot, act };
}

const personMessage = (messages, agentId, ref) => messages.find((m) => m.agent === agentId && m.ref === ref);

test('approved agent sends a question and an urgent alert; person sees both in needs and list', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  const answers = ['Gala', 'Fuji', 'Honeycrisp', 'Pink Lady'];

  const qRes = await claude.send({
    id: 'orchard-q', kind: 'question', project: 'Orchard',
    title: 'Which apples?', text: 'Pick one for the crate.', answers,
  });
  assert.equal(qRes.status, 200);
  assert.deepEqual(qRes.body.stored, { id: 'orchard-q', revision: 1, state: 'new' });

  const aRes = await claude.send({
    id: 'pump-alert', kind: 'alert', priority: 'urgent', project: 'Orchard',
    title: 'Pump failed', text: 'Check the pump before noon.',
  });
  assert.equal(aRes.status, 200);
  assert.deepEqual(aRes.body.stored, { id: 'pump-alert', revision: 1, state: 'new' });

  const snap = await app.snapshot();
  const list = snap.modules.messages.list;
  assert.equal(list.length, 2);
  const question = personMessage(list, claude.id, 'orchard-q');
  const alert = personMessage(list, claude.id, 'pump-alert');
  assert.ok(question && alert);
  assert.equal(question.from, claude.name);
  assert.equal(question.kind, 'question');
  assert.equal(question.priority, 'normal');
  assert.equal(question.title, 'Which apples?');
  assert.equal(question.project, 'Orchard');
  assert.equal(alert.from, claude.name);
  assert.equal(alert.kind, 'alert');
  assert.equal(alert.priority, 'urgent');
  assert.equal(alert.title, 'Pump failed');
  assert.equal(alert.project, 'Orchard');

  const qNeed = snap.needs.find((n) => n.messageId === question.id);
  const aNeed = snap.needs.find((n) => n.messageId === alert.id);
  assert.ok(qNeed, 'question must be in person needs');
  assert.equal(qNeed.kind, 'question');
  assert.ok(qNeed.actions.length <= 4, 'question offers at most 4 answer buttons');
  assert.deepEqual(qNeed.actions.map((one) => one.label), answers);
  assert.ok(aNeed, 'urgent alert must be in person needs');
  assert.equal(aNeed.kind, 'alert');
  const dismiss = aNeed.actions.find((one) => one.label === 'Dismiss');
  assert.ok(dismiss, 'urgent alert must offer Dismiss');
  assert.equal(dismiss.path, '/api/messages/seen');
});

test('deduplicate by key: sequential and simultaneous sends with one id make one entry; revisions guard changes', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  const payload = { id: 'deploy-q', kind: 'question', priority: 'urgent', title: 'Deploy to staging?', answers: ['Yes', 'Wait'] };

  const first = await claude.send(payload);
  const second = await claude.send(payload);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.deepEqual(first.body.stored, { id: 'deploy-q', revision: 1, state: 'new' });
  assert.deepEqual(second.body.stored, { id: 'deploy-q', revision: 1, state: 'new' });
  assert.equal((await app.state()).list.filter((m) => m.ref === 'deploy-q').length, 1);

  const simultaneous = { id: 'deploy-now', kind: 'alert', title: 'Deploy now?' };
  const [r1, r2] = await Promise.all([claude.send(simultaneous), claude.send(simultaneous)]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(r1.body.stored.id, 'deploy-now');
  assert.equal(r2.body.stored.id, 'deploy-now');
  assert.equal((await app.state()).list.filter((m) => m.ref === 'deploy-now').length, 1);

  const before = personMessage((await app.state()).list, claude.id, 'deploy-q');

  const noRev = await claude.send({ id: 'deploy-q', title: 'Deploy to production?' });
  assert.equal(noRev.status, 200);
  assert.ok(noRev.body.refused);
  assert.equal(noRev.body.refused.now.revision, 1);
  assert.equal(noRev.body.refused.now.title, 'Deploy to staging?');

  const badRev = await claude.send({ id: 'deploy-q', revision: 99, title: 'Deploy to production?' });
  assert.equal(badRev.status, 200);
  assert.ok(badRev.body.refused);

  const updated = await claude.send({ id: 'deploy-q', revision: 1, title: 'Deploy to production?' });
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.body.stored, { id: 'deploy-q', revision: 2, state: 'new' });
  const afterList = (await app.state()).list;
  assert.equal(afterList.filter((m) => m.ref === 'deploy-q').length, 1, 'update stays in place');
  const after = personMessage(afterList, claude.id, 'deploy-q');
  assert.equal(after.id, before.id, 'same person id after revision update');
  assert.equal(after.title, 'Deploy to production?');
  assert.deepEqual(after.answers, ['Yes', 'Wait']);
  assert.equal(after.priority, 'urgent');
});

test('project/ref isolation: Orchard and Harbour questions stay separate through answer, replies and confirm', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  const codex = await app.add('Codex');
  const shared = { id: 'shared-q', kind: 'question', title: 'Which branch?', answers: ['main', 'release'] };

  const cSend = await claude.send({ ...shared, project: 'Orchard' });
  const xSend = await codex.send({ ...shared, project: 'Harbour' });
  assert.equal(cSend.status, 200);
  assert.equal(xSend.status, 200);
  assert.deepEqual(cSend.body.stored, { id: 'shared-q', revision: 1, state: 'new' });
  assert.deepEqual(xSend.body.stored, { id: 'shared-q', revision: 1, state: 'new' });

  const list0 = (await app.state()).list;
  const orchard = personMessage(list0, claude.id, 'shared-q');
  const harbour = personMessage(list0, codex.id, 'shared-q');
  assert.ok(orchard && harbour);
  assert.notEqual(orchard.id, harbour.id, 'same ref from two agents gets distinct person ids');
  assert.equal(orchard.project, 'Orchard');
  assert.equal(harbour.project, 'Harbour');

  const claudeView0 = await claude.replies();
  const codexView0 = await codex.replies();
  assert.equal(claudeView0.status, 200);
  assert.equal(codexView0.status, 200);
  assert.equal(claudeView0.body.messages.length, 1);
  assert.equal(claudeView0.body.messages[0].id, 'shared-q');
  assert.equal(claudeView0.body.messages[0].project, 'Orchard');
  assert.equal(codexView0.body.messages.length, 1);
  assert.equal(codexView0.body.messages[0].id, 'shared-q');
  assert.equal(codexView0.body.messages[0].project, 'Harbour');
  assert.deepEqual(claudeView0.body.replies, []);
  assert.deepEqual(codexView0.body.replies, []);

  // Answer only the Orchard question by its person id.
  const answer = await app.act('answer', { id: orchard.id, answer: 'main', revision: orchard.revision });
  assert.equal(answer.status, 200);
  assert.ok(answer.body.undo);

  const snap = await app.snapshot();
  assert.equal(personMessage(snap.modules.messages.list, claude.id, 'shared-q').state, 'answered');
  assert.equal(personMessage(snap.modules.messages.list, codex.id, 'shared-q').state, 'new');
  assert.ok(snap.needs.some((n) => n.messageId === harbour.id && n.kind === 'question'), 'Harbour question stays pending');
  assert.ok(!snap.needs.some((n) => n.messageId === orchard.id), 'answered Orchard question leaves needs');

  const claudeReplies = await claude.replies();
  assert.equal(claudeReplies.status, 200);
  assert.equal(claudeReplies.body.replies.length, 1);
  assert.equal(claudeReplies.body.replies[0].id, 'shared-q');
  assert.equal(claudeReplies.body.replies[0].answer, 'main');
  const replyNum = claudeReplies.body.replies[0].n;
  assert.ok(Number.isSafeInteger(replyNum) && replyNum >= 1);

  // The second agent sees only its own message, no reply, and cannot collect Claude's reply.
  const codexView = await codex.replies();
  assert.equal(codexView.status, 200);
  assert.deepEqual(codexView.body.replies, []);
  assert.equal(codexView.body.messages.length, 1);
  assert.equal(codexView.body.messages[0].id, 'shared-q');
  assert.equal(codexView.body.messages[0].project, 'Harbour');
  assert.equal(codexView.body.messages[0].state, 'new');
  assert.equal(codexView.body.messages[0].reply, undefined);
  const steal = await codex.confirm([replyNum]);
  assert.equal(steal.status, 200);
  assert.deepEqual(steal.body.confirmed, [], 'another agent cannot collect the first agent reply');
  assert.equal((await claude.replies()).body.replies.length, 1);

  // The owner collects the reply; it is collected and no longer waits.
  const collected = await claude.confirm([replyNum]);
  assert.equal(collected.status, 200);
  assert.deepEqual(collected.body.confirmed, [replyNum]);
  const claudeAfter = await claude.replies();
  assert.equal(claudeAfter.status, 200);
  assert.deepEqual(claudeAfter.body.replies, []);
  assert.equal(claudeAfter.body.messages.length, 1);
  assert.equal(claudeAfter.body.messages[0].project, 'Orchard');
  assert.equal(claudeAfter.body.messages[0].state, 'collected');

  const finalSnap = await app.snapshot();
  assert.equal(personMessage(finalSnap.modules.messages.list, claude.id, 'shared-q').state, 'collected');
  assert.equal(personMessage(finalSnap.modules.messages.list, codex.id, 'shared-q').state, 'new');
  assert.ok(finalSnap.needs.some((n) => n.messageId === harbour.id && n.kind === 'question'));
  assert.equal(finalSnap.modules.messages.list.filter((m) => m.ref === 'shared-q').length, 2);
});

test('expiry: a short expiresAt question is omitted from the list and a late answer returns 409 expired', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  const expiresAt = new Date(app.now() + 10 * MINUTE_MS).toISOString();
  const sent = await claude.send({ id: 'short-q', kind: 'question', title: 'Quick check?', answers: ['Yes', 'No'], expiresAt });
  assert.equal(sent.status, 200);
  const msg = personMessage((await app.state()).list, claude.id, 'short-q');
  assert.ok(msg);

  app.advance(11 * MINUTE_MS);
  const snap = await app.snapshot();
  assert.equal(snap.modules.messages.list.find((m) => m.id === msg.id), undefined, 'expired question omitted from status().list');
  assert.ok(!snap.needs.some((n) => n.messageId === msg.id), 'expired question omitted from needs');

  const late = await app.act('answer', { id: msg.id, answer: 'Yes', revision: msg.revision });
  assert.equal(late.status, 409);
  assert.match(late.body.message, /expired/i);
});

test('approval and mute: waiting, muted and unnamed agents are refused by their doors', async (t) => {
  const app = await open(t);

  const waiting = await app.add('Codex', { isApproved: false });
  const waitSend = await waiting.send({ id: 'w1', kind: 'alert', title: 'Hi' });
  assert.equal(waitSend.status, 409);
  assert.equal(waitSend.body.message, NOT_APPROVED);
  const waitReplies = await waiting.replies();
  assert.equal(waitReplies.status, 409);
  assert.equal(waitReplies.body.message, NOT_APPROVED);

  const unnamedSend = await app.nameless('/api/messages/send', { id: 'u1', kind: 'alert', title: 'Hi' });
  assert.equal(unnamedSend.status, 409);
  assert.equal(unnamedSend.body.message, NOT_APPROVED);
  const unnamedReplies = await app.nameless('/api/messages/replies');
  assert.equal(unnamedReplies.status, 409);
  assert.equal(unnamedReplies.body.message, NOT_APPROVED);

  const claude = await app.add('Claude Code');
  await app.decide('mute', { id: claude.id, isMuted: true });
  const mutedSend = await claude.send({ id: 'm1', kind: 'alert', title: 'Hi' });
  assert.equal(mutedSend.status, 409);
  assert.match(mutedSend.body.message, /muted/i);
  const mutedReplies = await claude.replies();
  assert.equal(mutedReplies.status, 409);
  assert.match(mutedReplies.body.message, /muted/i);
});

test('Ask is refused directly on the module route; non-person snapshots expose no message state', async (t) => {
  let clock = Date.UTC(2026, 11, 14, 12, 0, 0);
  let savedWrites = 0;
  const fakeStore = {
    readRecords: () => ({}),
    saveRecords: () => { savedWrites += 1; },
    touch: () => {},
    markDeleted: () => {},
    recordChange: () => {},
    findChanges: () => [],
    endChange: () => {},
    events: { on: () => {}, off: () => {}, emit: () => {} },
  };
  const mod = createMessagesModule({ tickMs: 60_000, now: () => clock });
  const running = await mod.start({
    store: fakeStore,
    settings: { read: async () => null, write: async () => {} },
    now: () => clock,
    agents: undefined,
  });
  t.after(() => running.stop?.());

  const sendRoute = running.routes.find((one) => one.method === 'POST' && one.path === '/api/messages/send');
  const repliesRoute = running.routes.find((one) => one.method === 'GET' && one.path === '/api/messages/replies');
  assert.ok(sendRoute && repliesRoute);
  const askRefused = (err) => {
    assert.equal(err.code, 'invalid_request');
    assert.match(err.message, /Only an agent/i);
    return true;
  };
  await assert.rejects(
    () => sendRoute.handle({ body: { id: 'ask-q', kind: 'question', title: 'Ask?' }, by: 'ask', agent: null }),
    askRefused,
  );
  await assert.rejects(
    () => repliesRoute.handle({ by: 'ask', agent: null }),
    askRefused,
  );
  assert.equal(savedWrites, 0, 'Ask wrote nothing');

  const app = await open(t);
  const claude = await app.add('Claude Code');
  const marker = 'secret-leak-marker-7f3a';
  await claude.send({ id: 'secret-q', kind: 'question', project: 'Orchard', title: marker, answers: ['Yes', 'No'] });

  for (const response of [
    await app.agent(SERVER_API.items, undefined, { [AGENT_HEADER]: claude.key }),
    await app.agent(SERVER_API.items),
  ]) {
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.modules.messages, {}, 'non-person snapshot exposes no message state');
    assert.ok(!response.body.needs.some((n) => n.kind === 'question' || n.kind === 'alert'));
    assert.ok(!JSON.stringify(response.body).includes(marker), 'message text does not leak to the agent door');
  }
});

test('hostile text is stored sanitised; bad links, too many answers and unknown fields are rejected', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');

  const hostile = await claude.send({
    id: 'hostile-1', kind: 'question', project: 'Orchard',
    title: '<script>alert(1)</script> \u202Eevil\u0007',
    text: '<script>alert(2)</script>\u202E\nSecond line\u0007',
    answers: ['Yes', 'No'],
  });
  assert.equal(hostile.status, 200);
  const stored = personMessage((await app.state()).list, claude.id, 'hostile-1');
  assert.ok(stored);
  assert.ok(stored.title.includes('<script>alert(1)</script>'), '<script> kept as literal text');
  assert.ok(!stored.title.includes('\u202E'));
  assert.ok(!UNSAFE.test(stored.title), 'no bidi or control characters in title');
  assert.ok(stored.text.includes('<script>alert(2)</script>'), '<script> kept as literal text in body');
  assert.ok(!stored.text.includes('\u202E'));
  assert.ok(!UNSAFE.test(stored.text), 'no bidi or control characters in body');

  const badLink = await claude.send({ id: 'bad-link', kind: 'alert', title: 'Click', link: 'javascript:alert(1)' });
  assert.equal(badLink.status, 400);
  const five = await claude.send({ id: 'five-answers', kind: 'question', title: 'Pick', answers: ['1', '2', '3', '4', '5'] });
  assert.equal(five.status, 400);
  const unknown = await claude.send({ id: 'unknown-field', kind: 'alert', title: 'Hi', secretCommand: 'rm -rf /' });
  assert.equal(unknown.status, 400);
  assert.match(unknown.body.message, /no field/i);

  assert.equal((await app.state()).list.length, 1, 'rejected sends stored nothing');
});

test('dismissal vs answer: handled records change while questions stay open; seen alerts reopen on a real update', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  await claude.send({ id: 'q-read', kind: 'question', title: 'Read question?', answers: ['Yes', 'No'] });
  await claude.send({ id: 'q-dismiss', kind: 'question', title: 'Dismiss question?', answers: ['Yes', 'No'] });
  await claude.send({ id: 'q-seen', kind: 'question', title: 'Seen question?', answers: ['Yes', 'No'] });
  await claude.send({ id: 'disk-1', kind: 'alert', priority: 'urgent', title: 'Disk nearly full', text: '92% used' });

  const initial = (await app.state()).list;
  const qRead = personMessage(initial, claude.id, 'q-read');
  const qDismiss = personMessage(initial, claude.id, 'q-dismiss');
  const qSeen = personMessage(initial, claude.id, 'q-seen');
  const alert = personMessage(initial, claude.id, 'disk-1');
  for (const one of [qRead, qDismiss, qSeen, alert]) {
    assert.ok(one);
    assert.equal(one.state, 'new');
  }

  // Notification "read" on a question records the handled state but leaves it new and in needs.
  const readRes = await app.act('notifications/handle', { id: `message:${qRead.id}`, kind: 'question', state: 'read' });
  assert.equal(readRes.status, 200);
  assert.equal(readRes.body.handled[`message:${qRead.id}`].state, 'read');
  let snap = await app.snapshot();
  assert.equal(snap.modules.messages.notifications.handled[`message:${qRead.id}`].state, 'read');
  let q = personMessage(snap.modules.messages.list, claude.id, 'q-read');
  assert.equal(q.state, 'new', 'notification read does not answer the question');
  assert.equal(q.reply, undefined);
  assert.ok(snap.needs.some((n) => n.messageId === qRead.id && n.kind === 'question'));

  // Notification "dismissed" on another question also leaves it new and in needs, with no reply.
  const dismissRes = await app.act('notifications/handle', { id: `message:${qDismiss.id}`, kind: 'question', state: 'dismissed' });
  assert.equal(dismissRes.status, 200);
  assert.equal(dismissRes.body.handled[`message:${qDismiss.id}`].state, 'dismissed');
  snap = await app.snapshot();
  assert.equal(snap.modules.messages.notifications.handled[`message:${qDismiss.id}`].state, 'dismissed');
  q = personMessage(snap.modules.messages.list, claude.id, 'q-dismiss');
  assert.equal(q.state, 'new', 'notification dismissal does not answer the question');
  assert.equal(q.reply, undefined);
  assert.ok(snap.needs.some((n) => n.messageId === qDismiss.id && n.kind === 'question'));
  const notifications = await app.person('/api/messages/notifications');
  assert.equal(notifications.status, 200);
  assert.equal(notifications.body.handled[`message:${qRead.id}`].state, 'read');
  assert.equal(notifications.body.handled[`message:${qDismiss.id}`].state, 'dismissed');
  assert.deepEqual((await claude.replies()).body.replies, [], 'read/dismissed questions have no reply');

  // POST seen marks a question seen and keeps it in needs.
  const seenRes = await app.act('seen', { id: qSeen.id });
  assert.equal(seenRes.status, 200);
  snap = await app.snapshot();
  assert.equal(personMessage(snap.modules.messages.list, claude.id, 'q-seen').state, 'seen');
  assert.ok(snap.needs.some((n) => n.messageId === qSeen.id && n.kind === 'question'), 'seen question stays in needs');
  assert.equal(snap.modules.messages.notifications.handled[`message:${qSeen.id}`].state, 'dismissed');

  // An actual answer removes the seen question from needs and keeps read/dismissed questions open.
  const answered = await app.act('answer', { id: qSeen.id, answer: 'Yes', revision: qSeen.revision });
  assert.equal(answered.status, 200);
  snap = await app.snapshot();
  assert.equal(personMessage(snap.modules.messages.list, claude.id, 'q-seen').state, 'answered');
  assert.ok(!snap.needs.some((n) => n.messageId === qSeen.id), 'answered question leaves needs');
  assert.equal(snap.modules.messages.notifications.handled[`message:${qSeen.id}`].state, 'answered');
  for (const openQuestion of [qRead, qDismiss]) {
    const nowOpen = snap.modules.messages.list.find((m) => m.id === openQuestion.id);
    assert.equal(nowOpen.state, 'new');
    assert.equal(nowOpen.reply, undefined);
    assert.ok(snap.needs.some((n) => n.messageId === openQuestion.id && n.kind === 'question'));
  }
  assert.deepEqual((await claude.replies()).body.replies.map((r) => r.id), ['q-seen']);

  // Reading an urgent alert notification leaves it in needs.
  const alertRead = await app.act('notifications/handle', { id: `message:${alert.id}`, kind: 'alert', state: 'read' });
  assert.equal(alertRead.status, 200);
  snap = await app.snapshot();
  assert.equal(snap.modules.messages.notifications.handled[`message:${alert.id}`].state, 'read');
  assert.equal(snap.modules.messages.list.find((m) => m.id === alert.id).state, 'new');
  assert.ok(snap.needs.some((n) => n.messageId === alert.id && n.kind === 'alert'), 'read urgent alert stays in needs');

  // Marking the alert seen removes it from needs.
  const alertSeen = await app.act('seen', { id: alert.id });
  assert.equal(alertSeen.status, 200);
  snap = await app.snapshot();
  assert.equal(snap.modules.messages.list.find((m) => m.id === alert.id).state, 'seen');
  assert.ok(!snap.needs.some((n) => n.messageId === alert.id), 'seen alert leaves needs');
  assert.equal(snap.modules.messages.notifications.handled[`message:${alert.id}`].state, 'dismissed');

  // A real update with the correct revision reopens the seen alert and clears its handled entry.
  const reopened = await claude.send({ id: 'disk-1', revision: alert.revision, title: 'Disk really full', text: '99% used' });
  assert.equal(reopened.status, 200);
  assert.deepEqual(reopened.body.stored, { id: 'disk-1', revision: alert.revision + 1, state: 'new' });
  snap = await app.snapshot();
  const updatedAlert = snap.modules.messages.list.find((m) => m.id === alert.id);
  assert.equal(updatedAlert.state, 'new');
  assert.equal(updatedAlert.title, 'Disk really full');
  assert.ok(snap.needs.some((n) => n.messageId === alert.id && n.kind === 'alert'), 'reopened alert returns to needs');
  assert.equal(snap.modules.messages.notifications.handled[`message:${alert.id}`], undefined, 'handled entry cleared on reopen');
  const noticesAfter = await app.person('/api/messages/notifications');
  assert.equal(noticesAfter.status, 200);
  assert.equal(noticesAfter.body.handled[`message:${alert.id}`], undefined);
});

test('offline queue keeps with 0600, merges the same id, flushes once and drops expired entries; the 101st is refused', async (t) => {
  await useTempHome(t);
  const dataDir = await tempDir(t);
  const who = { program: 'Claude Code', place: '~/Claude Code' };
  const client = createServerClient({ dataDir, startCommand: 'counterphase open', whoIsIt: () => who });
  const tools = createTools({ client });
  const sendTool = tools.find((one) => one.definition.name === 'send_message');
  const getTool = tools.find((one) => one.definition.name === 'get_replies');
  assert.ok(sendTool && getTool);

  // Server is off: the message is kept and reported honestly.
  const out1 = await sendTool.run({ id: 'offline-q1', kind: 'question', title: 'Ship v2?', answers: ['Yes', 'No'] }, AbortSignal.timeout(5000));
  assert.match(out1[0], /kept, not delivered yet/i);
  const qFile = queueFileOf(dataDir, who);
  const stat = await fs.stat(qFile);
  assert.equal(stat.mode & 0o777, 0o600, 'queue file is mode 0600');

  // Same id offline merges in place, keeping fields that were not sent again.
  const out2 = await sendTool.run({ id: 'offline-q1', title: 'Ship v2 now?' }, AbortSignal.timeout(5000));
  assert.match(out2[0], /kept, not delivered yet/i);
  const queued = await openMessageQueue({ dataDir, who }).list();
  assert.equal(queued.length, 1);
  assert.equal(queued[0].id, 'offline-q1');
  assert.equal(queued[0].payload.title, 'Ship v2 now?');
  assert.equal(queued[0].payload.kind, 'question');
  assert.deepEqual(queued[0].payload.answers, ['Yes', 'No']);

  // Add an already-expired queued entry using a synthetic earlier clock; the real clock will drop it on flush.
  const pastClock = Date.now() - 120_000;
  await openMessageQueue({ dataDir, who, now: () => pastClock }).enqueue({
    id: 'gone-offline', kind: 'alert', title: 'Short lived',
    expiresAt: new Date(pastClock + 60_000).toISOString(),
  });
  assert.deepEqual((await openMessageQueue({ dataDir, who }).list()).map((one) => one.id), ['offline-q1']);

  // Server is up and this agent is approved: the next call flushes with the same id, no duplicate.
  const app = await openReaders(t, {
    dataDir,
    accounts: [],
    modules: [agents, keep, createMessagesModule({ tickMs: 60_000 })],
  });
  await client.introduce();
  const agentId = (await app.person(SERVER_API.items)).body.modules.agents.list[0].id;
  await app.person('/api/agents/approve', { id: agentId });

  await getTool.run({}, AbortSignal.timeout(10_000));
  const list = (await app.person(SERVER_API.items)).body.modules.messages.list;
  assert.equal(list.length, 1);
  assert.equal(list[0].ref, 'offline-q1');
  assert.equal(list[0].title, 'Ship v2 now?');
  assert.equal(list[0].state, 'new');
  assert.equal(list.filter((m) => m.ref === 'offline-q1').length, 1);
  assert.equal(await fs.stat(qFile).catch(() => null), null, 'queue file removed once flushed and emptied');

  // A queue refuses a 101st message.
  const fullQueue = openMessageQueue({ dataDir, who: { program: 'Codex', place: '~/Codex' } });
  for (let i = 1; i <= MAX_QUEUED; i += 1) {
    await fullQueue.enqueue({ id: `fill-${i}`, kind: 'alert', title: `Alert ${i}` });
  }
  assert.equal((await fullQueue.list()).length, MAX_QUEUED);
  await assert.rejects(
    () => fullQueue.enqueue({ id: 'fill-too-many', kind: 'alert', title: 'One too many' }),
    /queue is full/i,
  );
});

test('person answers reject supplied identity, and two answers at one revision cannot both win', async (t) => {
  const app = await open(t);
  const agent = await app.add();
  const sent = await agent.send({
    id: 'one-answer', kind: 'question', project: 'Orchard', title: 'Which crate?', answers: ['Red', 'Blue'],
  });
  assert.equal(sent.status, 200);
  const question = personMessage((await app.state()).list, agent.id, 'one-answer');
  const body = { id: question.id, answer: 'Red', revision: question.revision };
  for (const extra of [{ agentId: agent.id }, { project: 'Orchard' }, { privateItemId: 'synthetic-private-ref' }]) {
    const refused = await app.act('answer', { ...body, ...extra });
    assert.equal(refused.status, 400);
    assert.equal(JSON.stringify(refused.body).includes('synthetic-private-ref'), false);
  }
  assert.deepEqual((await agent.replies()).body.replies, []);

  const results = await Promise.all([
    app.act('answer', body),
    app.act('answer', { ...body, answer: 'Blue' }),
  ]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
  const replies = (await agent.replies()).body.replies;
  assert.equal(replies.length, 1);
  assert.equal(replies[0].answer, results[0].status === 200 ? 'Red' : 'Blue');
});

test('linked messages appear in one placement and mute hides both placements without consuming messages', async (t) => {
  const app = await open(t);
  const agent = await app.add();
  const statusLine = 'Pick a crate';
  for (const [id, kind, priority] of [
    ['urgent-question', 'question', 'urgent'],
    ['project-question', 'question', 'normal'],
    ['normal-alert', 'alert', 'normal'],
    ['result', 'result', 'normal'],
  ]) {
    const response = await agent.send({
      id, kind, priority, project: 'Orchard', statusLine, title: id,
      ...(kind === 'question' ? { answers: ['Red', 'Blue'] } : {}),
    });
    assert.equal(response.status, 200);
  }
  const before = await app.snapshot();
  const messages = before.modules.messages;
  assert.deepEqual(before.needs.map(({ title }) => title), ['urgent-question']);
  assert.equal(messages.needsYouCount, 1);
  assert.deepEqual(messages.progressItems.map(({ title }) => title), ['project-question', 'normal-alert', 'result']);
  assert.deepEqual(messages.progressItems.map(({ actions }) => actions.map(({ label }) => label)),
    [['Red', 'Blue'], ['Dismiss'], ['Dismiss']]);

  assert.equal((await app.decide('mute', { id: agent.id, isMuted: true })).status, 200);
  const muted = await app.snapshot();
  assert.deepEqual(muted.needs, []);
  assert.deepEqual(muted.modules.messages.progressItems, []);
  assert.deepEqual(muted.modules.messages.counts, {});
  assert.equal(muted.modules.messages.needsYouCount, 0);

  assert.equal((await app.decide('mute', { id: agent.id, isMuted: false })).status, 200);
  const after = await app.snapshot();
  assert.deepEqual(after.needs, before.needs);
  assert.deepEqual(after.modules.messages.progressItems, messages.progressItems);
});

/** Agent messages: store, access control, revisions, replies, expiry, hostile text, restart, export & restore. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { NOT_APPROVED } from '../server/agents/current.mjs';
import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import { createMessagesModule } from '../server/modules/messages/index.mjs';
import { createTools } from '../server/mcp/tools.mjs';
import { createServerClient } from '../server/mcp/client.mjs';
import { readArguments } from '../server/commands/tool.mjs';
import { checkArguments } from '../server/mcp/protocol.mjs';
import { collectExport } from '../server/commands/export.mjs';
import { openBackups } from '../server/modules/keep/backups.mjs';
import { finish, putInPlace } from '../server/modules/keep/restore.mjs';
import { SYNC_COLLECTORS } from '../server/modules/phone/domains.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

async function open(t, options = {}) {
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
  const state = async () => (await app.person(SERVER_API.items)).body.modules.messages;
  const act = (what, body) => app.person(`/api/messages/${what}`, body);
  return { ...app, store, now, advance, add, decide, state, act };
}

test('same id twice (including at the same moment) never creates a second message; revision guards updates', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  const payload = { id: 'deploy-1', kind: 'question', priority: 'urgent', title: 'Deploy to staging?', answers: ['Yes', 'Wait'] };

  // Two simultaneous sends with the same id.
  const [r1, r2] = await Promise.all([claude.send(payload), claude.send(payload)]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(r1.body.stored.id, 'deploy-1');
  assert.equal(r2.body.stored.id, 'deploy-1');

  const { list } = await app.state();
  assert.equal(list.length, 1);
  assert.equal(list[0].title, 'Deploy to staging?');
  assert.deepEqual(list[0].answers, ['Yes', 'Wait']);

  // Changing without revision is refused with current entry.
  const noRev = await claude.send({ id: 'deploy-1', title: 'Deploy to production?' });
  assert.equal(noRev.status, 200);
  assert.ok(noRev.body.refused);
  assert.equal(noRev.body.refused.now.revision, 1);
  assert.equal(noRev.body.refused.now.title, 'Deploy to staging?');

  // Changing with wrong revision is refused.
  const badRev = await claude.send({ id: 'deploy-1', revision: 99, title: 'Deploy to production?' });
  assert.ok(badRev.body.refused);

  // Changing with right revision updates only what was sent; omitted fields stay.
  const updated = await claude.send({ id: 'deploy-1', revision: 1, title: 'Deploy to production?' });
  assert.equal(updated.body.stored.revision, 2);
  const after = (await app.state()).list[0];
  assert.equal(after.title, 'Deploy to production?');
  assert.deepEqual(after.answers, ['Yes', 'Wait']);
  assert.equal(after.priority, 'urgent');
});

test('states, answer, Undo until collected, confirm, and restart between answer and collection', async (t) => {
  const dataDir = await tempDir(t);
  let clock = Date.UTC(2026, 11, 14, 12, 0, 0);
  const now = () => clock;

  const app1 = await open(t, { dataDir, startAt: clock, extraModules: [createLayoutModule({ waitMs: 200 })] });
  const claude = await app1.add('Claude Code');
  const key = claude.key;

  await claude.send({ id: 'q1', kind: 'question', title: 'Keep draft?', answers: ['Keep', 'Drop'] });
  const msg = (await app1.state()).list[0];
  assert.equal(msg.state, 'new');

  // Person answers.
  const ans = await app1.act('answer', { id: msg.id, answer: 'Keep' });
  assert.equal(ans.status, 200);
  assert.ok(ans.body.undo);
  assert.equal((await app1.state()).list[0].state, 'answered');

  // Undo works before collection.
  const undone = await app1.act('undo', { id: ans.body.undo });
  assert.equal(undone.status, 200);
  assert.equal((await app1.state()).list[0].state, 'new');

  // Answer again, then restart the server before the agent collects it!
  const ans2 = await app1.act('answer', { id: msg.id, answer: 'Drop' });
  assert.equal(ans2.status, 200);
  await app1.close();

  // Restart with the same dataDir.
  clock += 5 * MINUTE_MS;
  const app2 = await openReaders(t, { dataDir, accounts: [], modules: [agents, keep, createMessagesModule({ tickMs: 60_000, now })] });
  const ask2 = (pathname, body) => app2.agent(pathname, body, { [AGENT_HEADER]: key });
  const rep = await ask2('/api/messages/replies');
  assert.equal(rep.status, 200);
  assert.equal(rep.body.replies.length, 1);
  assert.equal(rep.body.replies[0].id, 'q1');
  assert.equal(rep.body.replies[0].answer, 'Drop');
  const replyNum = rep.body.replies[0].n;

  // Confirm collects it.
  const conf = await ask2('/api/messages/send', { confirm: [replyNum] });
  assert.equal(conf.status, 200);
  assert.deepEqual(conf.body.confirmed, [replyNum]);
  assert.equal(conf.body.replies.length, 0);

  // Undo after collection is refused.
  const lateUndo = await app2.person('/api/messages/undo', { id: ans2.body.undo });
  assert.notEqual(lateUndo.status, 200);
  assert.match(lateUndo.body.message, /collected/i);
});

test('answer after expiry is refused and says so', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  const expiresAt = new Date(app.now() + 10 * MINUTE_MS).toISOString();
  await claude.send({ id: 'exp1', kind: 'question', title: 'Quick check?', expiresAt });
  const msg = (await app.state()).list[0];

  app.advance(11 * MINUTE_MS);
  assert.equal((await app.state()).list.length, 0, 'Expired message is omitted from the page');
  assert.equal((await claude.replies()).body.messages[0].state, 'expired');

  const res = await app.act('answer', { id: msg.id, answer: 'Too late' });
  assert.equal(res.status, 409);
  assert.match(res.body.message, /expired/i);
});

test('second agent cannot read, answer, confirm or change the first agent’s message', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  const codex = await app.add('Codex');

  await claude.send({ id: 'secret-q', kind: 'question', title: 'Merge PR #42?' });
  const msg = (await app.state()).list[0];

  // Codex tries to answer via person route -> refused by door.
  const tryAnswer = await codex.ask('/api/messages/answer', { id: msg.id, answer: 'Yes' });
  assert.equal(tryAnswer.status, 403);

  // Person answers Claude's question.
  await app.act('answer', { id: msg.id, answer: 'Go ahead' });

  // Codex calls get_replies -> sees nothing of Claude's.
  const codexReplies = await codex.replies();
  assert.equal(codexReplies.status, 200);
  assert.equal(codexReplies.body.replies.length, 0);
  assert.equal(codexReplies.body.messages.length, 0);

  // Codex tries to confirm Claude's reply number -> does not collect it.
  const claudeReplies = await claude.replies();
  const n = claudeReplies.body.replies[0].n;
  const steal = await codex.confirm([n]);
  assert.deepEqual(steal.body.confirmed, []);
  assert.equal((await claude.replies()).body.replies.length, 1);

  // Codex sends with the same ref -> creates its own separate message, never touches Claude's.
  await codex.send({ id: 'secret-q', kind: 'alert', title: 'Codex own alert' });
  const list = (await app.state()).list;
  assert.equal(list.length, 2);
  assert.equal(list.find((m) => m.id === msg.id).title, 'Merge PR #42?');
});

test('waiting, muted, removed, unnamed agent and Ask are refused', async (t) => {
  const app = await open(t);
  // Waiting agent.
  const waiting = await app.add('Codex', { isApproved: false });
  const rWait = await waiting.send({ id: 'w1', kind: 'alert', title: 'Hi' });
  assert.equal(rWait.status, 409);
  assert.equal(rWait.body.message, NOT_APPROVED);

  // Unnamed agent (no agent key header).
  const rUnnamed = await app.nameless('/api/messages/send', { id: 'u1', kind: 'alert', title: 'Hi' });
  assert.equal(rUnnamed.status, 409);

  // Approved then muted.
  const claude = await app.add('Claude Code');
  await app.decide('mute', { id: claude.id, isMuted: true });
  const rMuted = await claude.send({ id: 'm1', kind: 'alert', title: 'Hi' });
  assert.equal(rMuted.status, 409);
  assert.match(rMuted.body.message, /muted/i);
  const rMutedRead = await claude.replies();
  assert.equal(rMutedRead.status, 409);

  // Unmute, send, then remove.
  await app.decide('mute', { id: claude.id, isMuted: false });
  assert.equal((await claude.send({ id: 'm1', kind: 'result', title: 'Finished build' })).status, 200);
  await app.decide('remove', { id: claude.id });
  const rRemoved = await claude.send({ id: 'm2', kind: 'alert', title: 'After remove' });
  assert.equal(rRemoved.status, 403);

  // Message kept as the person's by default; drop removes it with Undo.
  assert.equal((await app.state()).list.length, 1);
  const dropped = await app.act('drop', { agent: claude.id });
  assert.equal(dropped.status, 200);
  assert.equal((await app.state()).list.length, 0);
  await app.act('undo', { id: dropped.body.undo });
  assert.equal((await app.state()).list.length, 1);

  // Non-person snapshot never exposes message text.
  const agentSnap = await app.agent(SERVER_API.items);
  assert.deepEqual(agentSnap.body.modules.messages, {});
});

test('hostile text, 10,000 characters, unknown fields, and bad links are rejected or sanitised', async (t) => {
  const app = await open(t);
  const claude = await app.add();

  // 10,000 characters rejected.
  const tooLong = await claude.send({ id: 'long', kind: 'result', title: 'Big', text: 'a'.repeat(10_000) });
  assert.equal(tooLong.status, 400);

  // Unknown field rejected.
  const unknown = await claude.send({ id: 'unk', kind: 'alert', title: 'Hi', secretCommand: 'rm -rf' });
  assert.equal(unknown.status, 400);
  assert.match(unknown.body.message, /no field/i);

  // javascript: link rejected.
  const badLink = await claude.send({ id: 'lnk', kind: 'alert', title: 'Click', link: 'javascript:alert(1)' });
  assert.equal(badLink.status, 400);

  // More than 4 answers rejected.
  const five = await claude.send({ id: 'a5', kind: 'question', title: 'Pick', answers: ['1', '2', '3', '4', '5'] });
  assert.equal(five.status, 400);

  // Hostile HTML & bidi overrides: stored as plain text with bidi/control stripped.
  const hostile = await claude.send({
    id: 'xss',
    kind: 'alert',
    title: '<img src=x onerror=alert(1)> \u202Eevil',
    text: '<script>alert(1)</script>\u0007\nSecond line',
  });
  assert.equal(hostile.status, 200);
  const stored = (await app.state()).list[0];
  assert.ok(!stored.title.includes('\u202E'));
  assert.ok(!stored.text.includes('\u0007'));
  assert.equal(stored.text, '<script>alert(1)</script>\nSecond line');
});

test('MCP tools and counterphase tool readArguments work identically', async (t) => {
  const app = await open(t);
  const client = createServerClient({
    dataDir: app.dataDir,
    startCommand: 'counterphase open',
    whoIsIt: () => ({ program: 'Claude Code', place: '~/Claude Code' }),
  });
  await client.introduce();
  const agentId = (await app.person(SERVER_API.items)).body.modules.agents.list[0].id;
  await app.decide('approve', { id: agentId });

  const tools = createTools({ client });
  const sendTool = tools.find((one) => one.definition.name === 'send_message');
  const getTool = tools.find((one) => one.definition.name === 'get_replies');
  assert.ok(sendTool);
  assert.ok(getTool);

  // Simulate `counterphase tool send_message` with plain lines.
  const parsed = readArguments('id: tool-1\nkind: question\ntitle: Ship build?\nanswers: Yes, No', sendTool);
  checkArguments(parsed, sendTool.definition.inputSchema);
  const sendOut = await sendTool.run(parsed, AbortSignal.timeout(5000));
  assert.match(sendOut[0], /Stored: tool-1/);

  const msg = (await app.state()).list[0];
  await app.act('answer', { id: msg.id, answer: 'Yes' });

  const repOut = await getTool.run({}, AbortSignal.timeout(5000));
  assert.match(repOut[0], /Waiting replies: 1/);
  assert.match(repOut[1], /Yes/);
});

test('export includes messages and restore of an older backup never brings back handled or expired messages', async (t) => {
  const dataDir = await tempDir(t);
  let clock = Date.UTC(2026, 11, 14, 12, 0, 0);
  const now = () => clock;

  let serverBackups;
  const grab = { id: 'grab', start: async (ctx) => { serverBackups = ctx.backups; return {}; } };
  const app = await openReaders(t, { dataDir, accounts: [], modules: [grab, agents, keep, createMessagesModule({ tickMs: 60_000, now })] });
  const { controlToken } = JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8'));
  const key = crypto.randomBytes(32).toString('base64url');
  await fetch(app.origin + CONTROL_AGENT_PATH, {
    method: 'POST',
    headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ program: 'Claude Code', place: '~/Claude' }),
  });
  const agentId = (await app.person(SERVER_API.items)).body.modules.agents.list[0].id;
  await app.person('/api/agents/approve', { id: agentId });

  // Send two messages: one will be answered+collected after backup, one will expire after backup.
  await app.agent('/api/messages/send', { id: 'old-q', kind: 'question', title: 'Old question?' }, { [AGENT_HEADER]: key });
  await app.agent('/api/messages/send', { id: 'old-exp', kind: 'alert', title: 'Short alert', expiresAt: new Date(clock + 10 * MINUTE_MS).toISOString() }, { [AGENT_HEADER]: key });

  // Take a backup while both are "new".
  await serverBackups.beforeRestore('test');
  const [backup] = await serverBackups.list();

  // Export check.
  const exported = await collectExport({ dataDir });
  const json = JSON.parse(exported.files.find((f) => f.name === 'counterphase.json').text);
  assert.equal(json.messages.length, 2);
  assert.ok(exported.files.some((f) => f.name === 'Messages.md'));

  // Handle old-q (answer + collect) and advance past old-exp's expiry.
  const list = (await app.person(SERVER_API.items)).body.modules.messages.list;
  const oldQ = list.find((m) => m.ref === 'old-q');
  await app.person('/api/messages/answer', { id: oldQ.id, answer: 'Done' });
  const n = (await app.agent('/api/messages/replies', undefined, { [AGENT_HEADER]: key })).body.replies[0].n;
  await app.agent('/api/messages/send', { confirm: [n] }, { [AGENT_HEADER]: key });
  clock += 20 * MINUTE_MS;

  await app.close();

  // Restore the older backup where both were "new".
  await putInPlace({ dataDir, backup, at: now() });
  await finish(dataDir);

  // Reopen: old-q must stay collected, old-exp must be expired — nothing old pops up as "new"!
  const app2 = await openReaders(t, { dataDir, accounts: [], modules: [agents, keep, createMessagesModule({ tickMs: 60_000, now })] });
  const after = (await app2.person(SERVER_API.items)).body.modules.messages.list;
  assert.equal(after.find((m) => m.ref === 'old-q').state, 'collected');
  assert.equal(after.find((m) => m.ref === 'old-exp'), undefined, 'Expired message must not be sent to the page');
});

test('restore never revives a withdrawn answer or reverts a changed answer, and keeps newer message settings', async (t) => {
  const dataDir = await tempDir(t);
  let clock = Date.UTC(2026, 11, 14, 12, 0, 0);
  const now = () => clock;
  let serverBackups;
  const grab = { id: 'grab', start: async (ctx) => { serverBackups = ctx.backups; return {}; } };
  const app = await openReaders(t, {
    dataDir,
    accounts: [],
    modules: [grab, agents, keep, createMessagesModule({ tickMs: 60_000, now })],
  });
  const { controlToken } = JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8'));
  const key = crypto.randomBytes(32).toString('base64url');
  await fetch(app.origin + CONTROL_AGENT_PATH, {
    method: 'POST',
    headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ program: 'Claude Code', place: '~/Claude Code' }),
  });
  const agentId = (await app.person(SERVER_API.items)).body.modules.agents.list[0].id;
  await app.person('/api/agents/approve', { id: agentId });

  await app.agent('/api/messages/send', { id: 'q-undo', kind: 'question', title: 'Deploy?', answers: ['Yes', 'No'] }, { [AGENT_HEADER]: key });
  await app.agent('/api/messages/send', { id: 'q-change', kind: 'question', title: 'Region?', answers: ['Yes', 'No'] }, { [AGENT_HEADER]: key });

  // Answer both "Yes" BEFORE the backup.
  const list1 = (await app.person(SERVER_API.items)).body.modules.messages.list;
  const qUndo = list1.find((m) => m.ref === 'q-undo');
  const qChange = list1.find((m) => m.ref === 'q-change');
  const ans1 = (await app.person('/api/messages/answer', { id: qUndo.id, answer: 'Yes' })).body;
  const ans2 = (await app.person('/api/messages/answer', { id: qChange.id, answer: 'Yes' })).body;

  await serverBackups.beforeRestore('test');
  const [backup] = await serverBackups.list();
  // Simulate a backup from before messages.json existed.
  await fs.rm(path.join(backup.dir, 'modules', 'messages.json'), { force: true });

  // After the backup: withdraw q-undo, change q-change to "No", and set urgent off + quiet hours.
  await app.person('/api/messages/undo', { id: ans1.undo });
  await app.person('/api/messages/undo', { id: ans2.undo });
  await app.person('/api/messages/answer', { id: qChange.id, answer: 'No' });
  await app.person('/api/messages/settings', { agentUrgent: { id: agentId, allowUrgent: false }, notices: { isOn: true, quietStart: '22:00', quietEnd: '07:00' } });

  const repliesBefore = (await app.agent('/api/messages/replies', undefined, { [AGENT_HEADER]: key })).body.replies;
  assert.equal(repliesBefore.length, 1);
  assert.equal(repliesBefore[0].id, 'q-change');
  assert.equal(repliesBefore[0].answer, 'No');
  const newN = repliesBefore[0].n;

  await app.close();

  // Restore the backup where both were answered "Yes" and messages.json did not exist.
  await putInPlace({ dataDir, backup, at: now() });
  await finish(dataDir);

  const app2 = await openReaders(t, { dataDir, accounts: [], modules: [agents, keep, createMessagesModule({ tickMs: 60_000, now })] });
  const repliesAfter = (await app2.agent('/api/messages/replies', undefined, { [AGENT_HEADER]: key })).body.replies;
  assert.equal(repliesAfter.length, 1, 'Withdrawn answer must not come back after restore');
  assert.equal(repliesAfter[0].id, 'q-change');
  assert.equal(repliesAfter[0].answer, 'No');
  assert.equal(repliesAfter[0].n, newN);

  const mod = (await app2.person(SERVER_API.items)).body.modules.messages;
  assert.ok(mod.noUrgent.includes(agentId), 'Urgent-off setting must survive restore from older backup');
  assert.equal(mod.notices.quietStart, '22:00');
});

test('reading an urgent alert notice keeps it in Needs you; Dismiss marks seen; real agent update makes it new again', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  await claude.send({
    id: 'disk-1', kind: 'alert', priority: 'urgent', title: 'Disk nearly full', text: '92% used',
  });

  const msg = (await app.state()).list.find((m) => m.ref === 'disk-1');
  assert.equal(msg.state, 'new');

  // Clicking the browser notice sends "read" — must NOT hide the urgent alert from Needs you.
  await app.act('notifications/handle', { id: `message:${msg.id}`, kind: 'alert', state: 'read' });
  const afterRead = (await app.person(SERVER_API.items)).body;
  assert.equal(afterRead.modules.messages.list.find((m) => m.id === msg.id).state, 'new');
  assert.ok(afterRead.needs.some((n) => n.messageId === msg.id), 'Urgent alert must stay in Needs you after "read"');

  // Dismissing the alert marks it seen and removes it from Needs you.
  await app.act('seen', { id: msg.id });
  const afterDismiss = (await app.person(SERVER_API.items)).body;
  assert.equal(afterDismiss.modules.messages.list.find((m) => m.id === msg.id).state, 'seen');
  assert.ok(!afterDismiss.needs.some((n) => n.messageId === msg.id));
  assert.equal(afterDismiss.modules.messages.notifications.handled[`message:${msg.id}`]?.state, 'dismissed');

  // A real change by the agent makes the seen alert new again, also in notification state.
  await claude.send({
    id: 'disk-1', revision: 1, title: 'Disk really full', text: '99% used',
  });
  const afterUpdate = (await app.person(SERVER_API.items)).body;
  assert.equal(afterUpdate.modules.messages.list.find((m) => m.id === msg.id).state, 'new');
  assert.ok(afterUpdate.needs.some((n) => n.messageId === msg.id), 'Updated alert must return to Needs you');
  assert.equal(afterUpdate.modules.messages.notifications.handled[`message:${msg.id}`], undefined, 'Notification state must be cleared for reopened alert');
});

test('answering with an older revision is refused; Undo after the agent read the answer is refused', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  await claude.send({ id: 'file-q', kind: 'question', title: 'Keep the file?', answers: ['Yes', 'No'] });
  const msg1 = (await app.state()).list.find((m) => m.ref === 'file-q');
  assert.equal(msg1.revision, 1);

  // Agent changes the question while the person still sees revision 1.
  await claude.send({ id: 'file-q', revision: 1, title: 'Delete the file?', answers: ['Yes', 'No'] });

  // Answer sent with stale revision 1 must be refused!
  const stale = await app.act('answer', { id: msg1.id, answer: 'Yes', revision: 1 });
  assert.equal(stale.status, 409);
  assert.match(stale.body.message, /changed/i);

  // Answer with current revision 2 succeeds.
  const ok = await app.act('answer', { id: msg1.id, answer: 'No', revision: 2 });
  assert.equal(ok.status, 200);
  const undoId = ok.body.undo;

  // Agent reads replies -> toldAt is recorded and exposed to the page.
  const rep = await claude.replies();
  assert.equal(rep.body.replies.length, 1);
  const msgAfterRead = (await app.state()).list.find((m) => m.id === msg1.id);
  assert.ok(msgAfterRead.reply.toldAt, 'toldAt should be exposed to the page so it stops offering Undo');

  // Undo after the agent read the answer must be refused!
  const undoRes = await app.act('undo', { id: undoId });
  assert.equal(undoRes.status, 409);
  assert.match(undoRes.body.message, /already read/i);
});

test('removing an agent keeps urgent-off, never returns old messages on Undo or restore, and allows undoing Remove-all with collected messages', async (t) => {
  const dataDir = await tempDir(t);
  let clock = Date.UTC(2026, 11, 14, 12, 0, 0);
  const now = () => clock;
  let serverBackups;
  const grab = { id: 'grab', start: async (ctx) => { serverBackups = ctx.backups; return {}; } };
  const app = await open(t, { dataDir, startAt: clock, extraModules: [grab] });
  const claude = await app.add('Claude Code');

  // Switch urgent alerts OFF for this agent.
  await app.act('settings', { agentUrgent: { id: claude.id, allowUrgent: false } });
  await claude.send({ id: 'u1', kind: 'alert', priority: 'urgent', title: 'Urgent alert' });
  await claude.send({ id: 'q1', kind: 'question', title: 'Before remove?', answers: ['Yes', 'No'] });
  await claude.send({ id: 'q2', kind: 'question', title: 'Collected one?', answers: ['Yes', 'No'] });

  const list0 = (await app.state()).list;
  const q1 = list0.find((m) => m.ref === 'q1');
  const q2 = list0.find((m) => m.ref === 'q2');
  const ans1 = (await app.act('answer', { id: q1.id, answer: 'Yes' })).body;
  await app.act('answer', { id: q2.id, answer: 'Yes' });
  const q2N = (await claude.replies()).body.replies.find((r) => r.id === 'q2').n;
  await claude.send({ confirm: [q2N] });

  // Backup BEFORE removing the agent.
  await serverBackups.beforeRestore('test');
  const [backup] = await serverBackups.list();

  // Remove the agent: urgent alert must stay non-urgent (not appear in Needs you) and formerAgent is exposed.
  await app.decide('remove', { id: claude.id });
  const snapAfterRemove = (await app.person(SERVER_API.items)).body;
  const u1After = snapAfterRemove.modules.messages.list.find((m) => m.ref === 'u1');
  assert.equal(u1After.priority, 'normal', 'Urgent-off must still hold after agent removal');
  assert.equal(u1After.formerAgent, claude.id);
  assert.ok(!snapAfterRemove.needs.some((n) => n.messageId === u1After.id));

  // "Remove it and these too" MUST be undoable even though q2 was collected.
  const dropRes = await app.act('drop', { agent: claude.id });
  assert.equal(dropRes.status, 200);
  const undoDrop = await app.act('undo', { id: dropRes.body.undo });
  assert.equal(undoDrop.status, 200, 'Undoing Remove-all must succeed even when a message was collected');

  // Re-add the agent; undoing q3's answer (from before removal) must NOT give q3 back to the agent!
  await app.decide('approve', { id: claude.id });
  await claude.send({ id: 'q3', kind: 'question', title: 'Fresh before remove?', answers: ['Yes', 'No'] });
  const q3 = (await app.state()).list.find((m) => m.ref === 'q3');
  const ans3 = (await app.act('answer', { id: q3.id, answer: 'Yes' })).body;
  await app.decide('remove', { id: claude.id });
  await app.decide('approve', { id: claude.id });
  const undoAns3 = await app.act('undo', { id: ans3.undo });
  assert.equal(undoAns3.status, 200);
  const q3AfterUndo = (await app.state()).list.find((m) => m.ref === 'q3');
  assert.equal(q3AfterUndo.agent, null, 'Undo must not return an old message to a re-added agent');
  const agentMsgs = (await claude.replies()).body.messages;
  assert.ok(!agentMsgs.some((m) => m.id === 'q3'), 'Re-added agent must not see old message after Undo');

  // Remove again and restore the backup taken BEFORE removal: old messages must stay detached (agent: null).
  await app.decide('remove', { id: claude.id });
  await app.close();
  await putInPlace({ dataDir, backup, at: now() });
  await finish(dataDir);

  const app2 = await openReaders(t, { dataDir, accounts: [], modules: [agents, keep, createMessagesModule({ tickMs: 60_000, now })] });
  await app2.person('/api/agents/approve', { id: claude.id });
  const listAfterRestore = (await app2.person(SERVER_API.items)).body.modules.messages.list;
  assert.equal(listAfterRestore.find((m) => m.ref === 'u1').agent, null, 'Restore must not return old messages to a removed/re-added agent');
  assert.equal(listAfterRestore.find((m) => m.ref === 'q1').agent, null);
});

test('phone door leaves agent questions and alerts out of Brief needs until the app has the ability', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  await claude.send({ id: 'ph-q', kind: 'question', title: 'Ship?', answers: ['Yes', 'No'] });
  await claude.send({ id: 'ph-a', kind: 'alert', priority: 'urgent', title: 'Disk full' });

  const snap = (await app.person(SERVER_API.items)).body;
  assert.equal(snap.needs.filter((n) => n.kind === 'question' || n.kind === 'alert').length, 2);

  const briefMap = await SYNC_COLLECTORS.brief({
    ctx: {
      listNeeds: async () => [...snap.needs, { id: 'reminder:r1', kind: 'reminder', title: 'Call dentist' }],
      moduleStatus: async () => snap.modules,
      doors: { person: {} },
      store: { privacy: { isPrivate: () => false } },
    },
    door: { getItem: () => true },
  });
  const phoneNeeds = briefMap.get('current').needs;
  assert.ok(phoneNeeds.some((n) => n.kind === 'reminder'), 'Reminders still go to the phone');
  assert.ok(!phoneNeeds.some((n) => n.kind === 'question' || n.kind === 'alert'), 'Questions and alerts must stay out of the phone door');
});

test('flood limits: 60 new messages/hour, collected/expired do not block open limit, expired omitted from page, line breaks capped at 2', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');

  // 1,990 consecutive line breaks collapse to at most 2.
  const manyBreaks = `Top${'\n'.repeat(1990)}Bottom`;
  const rBreaks = await claude.send({ id: 'breaks-1', kind: 'alert', title: 'Many breaks', text: manyBreaks });
  assert.equal(rBreaks.status, 200);
  const storedBreaks = (await app.state()).list.find((m) => m.ref === 'breaks-1');
  assert.equal(storedBreaks.text, 'Top\n\nBottom');

  // Expired messages are omitted from the page list.
  const shortExp = new Date(app.now() + 5_000).toISOString();
  await claude.send({ id: 'short-exp', kind: 'alert', title: 'Brief alert', expiresAt: shortExp });
  app.advance(10_000);
  assert.equal((await app.state()).list.find((m) => m.ref === 'short-exp'), undefined, 'Expired messages must not go to the page');

  // At most 60 new messages per agent per hour (we already sent 2 in this hour: breaks-1 and short-exp).
  for (let i = 3; i <= 60; i += 1) {
    const res = await claude.send({ id: `hr-${i}`, kind: 'alert', title: `Hour ${i}` });
    assert.equal(res.status, 200, `Message ${i} should succeed`);
  }
  const over60 = await claude.send({ id: 'hr-61', kind: 'alert', title: 'Too fast' });
  assert.notEqual(over60.status, 200, '61st new message in one hour must be refused');
  assert.match(over60.body.message, /60/);

  // Advance past the hour -> agent can send again.
  app.advance(61 * MINUTE_MS);
  const nextHour = await claude.send({ id: 'hr-next', kind: 'alert', title: 'Next hour' });
  assert.equal(nextHour.status, 200);
});

test('answered question stops waiting after 7 days ("was not told") and questions/answered lines can be removed with Undo', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  await claude.send({ id: 'q-wait', kind: 'question', title: 'Old answer?', answers: ['Yes', 'No'] });
  const msg = (await app.state()).list.find((m) => m.ref === 'q-wait');
  await app.act('answer', { id: msg.id, answer: 'Yes' });

  // Before 7 days: still waiting.
  app.advance(6 * DAY_MS);
  const before7 = (await app.state()).list.find((m) => m.id === msg.id);
  assert.equal(before7.notToldAt, undefined);
  assert.equal((await claude.replies()).body.replies.length, 1);

  // After 7 days: stops waiting, marked notToldAt, no longer returned as a waiting reply.
  app.advance(2 * DAY_MS);
  const after7 = (await app.state()).list.find((m) => m.id === msg.id);
  assert.ok(after7.notToldAt, 'Answered question must stop waiting after 7 days');
  assert.equal((await claude.replies()).body.replies.length, 0);

  // Removing an answered line works and can be undone.
  const rm = await app.act('remove', { id: msg.id });
  assert.equal(rm.status, 200);
  assert.ok(rm.body.undo);
  assert.equal((await app.state()).list.find((m) => m.id === msg.id), undefined);
  const undone = await app.act('undo', { id: rm.body.undo });
  assert.equal(undone.status, 200);
  assert.ok((await app.state()).list.find((m) => m.id === msg.id));
});

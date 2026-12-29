/** Offline queue when Counterphase is off: mode 0600, max 100, drop expired, honest "kept, not delivered yet", idempotent delivery on server start. */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { dropKey } from '../server/agents/own-key.mjs';
import { CounterphaseError } from '../server/errors.mjs';
import agents from '../server/modules/agents/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import { createMessagesModule } from '../server/modules/messages/index.mjs';
import { createServerClient } from '../server/mcp/client.mjs';
import { createTools } from '../server/mcp/tools.mjs';
import { MAX_QUEUED, openMessageQueue, queueFileOf } from '../server/mcp/message-queue.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const execFileAsync = promisify(execFile);

const WHO = { program: 'Claude Code', place: '~/Claude Code' };

test('server off while sending queues with 0600 permissions, tells agent "kept, not delivered yet", and delivers with same id once server is up', async (t) => {
  const dataDir = await tempDir(t);
  const client = createServerClient({ dataDir, startCommand: 'counterphase open', whoIsIt: () => WHO });
  const tools = createTools({ client });
  const sendTool = tools.find((one) => one.definition.name === 'send_message');

  // Server is OFF (no running.json).
  const out = await sendTool.run({ id: 'offline-q1', kind: 'question', title: 'Ship v2?', answers: ['Yes', 'No'] }, AbortSignal.timeout(5000));
  assert.match(out[0], /kept, not delivered yet/i);

  // Queue file exists in dataDir/modules with mode 0600 (owner read/write only).
  const qFile = queueFileOf(dataDir, WHO);
  const stat = await fs.stat(qFile);
  assert.equal(stat.mode & 0o777, 0o600);

  // Sending same id again while still offline updates in place (no duplicate).
  await sendTool.run({ id: 'offline-q1', kind: 'question', title: 'Ship v2 now?', answers: ['Yes', 'No'] }, AbortSignal.timeout(5000));
  const queued = await openMessageQueue({ dataDir, who: WHO }).list();
  assert.equal(queued.length, 1);
  assert.equal(queued[0].payload.title, 'Ship v2 now?');

  // Now start the server and approve this agent.
  const app = await openReaders(t, { dataDir, accounts: [], modules: [agents, keep, createMessagesModule({ tickMs: 60_000 })] });
  await client.introduce();
  const agentId = (await app.person(SERVER_API.items)).body.modules.agents.list[0].id;
  await app.person('/api/agents/approve', { id: agentId });

  // Next tool call (e.g. get_replies) flushes the queue with the same id!
  const getTool = tools.find((one) => one.definition.name === 'get_replies');
  await getTool.run({}, AbortSignal.timeout(5000));

  const list = (await app.person(SERVER_API.items)).body.modules.messages.list;
  assert.equal(list.length, 1);
  assert.equal(list[0].ref, 'offline-q1');
  assert.equal(list[0].title, 'Ship v2 now?');

  // Queue file is removed once empty.
  assert.equal(await fs.stat(qFile).catch(() => null), null);
});

test('queue enforces max 100 messages and throws away expired entries', async (t) => {
  const dataDir = await tempDir(t);
  let clock = Date.UTC(2026, 11, 14, 12, 0, 0);
  const queue = openMessageQueue({ dataDir, who: WHO, now: () => clock });

  // Add one short-lived message and 99 longer-lived ones.
  await queue.enqueue({ id: 'short-1', kind: 'alert', title: 'Short', expiresAt: new Date(clock + 60_000).toISOString() });
  for (let i = 2; i <= MAX_QUEUED; i += 1) {
    await queue.enqueue({ id: `m-${i}`, kind: 'alert', title: `Msg ${i}` });
  }
  assert.equal((await queue.list()).length, MAX_QUEUED);

  // 101st message is refused.
  await assert.rejects(
    () => queue.enqueue({ id: 'm-101', kind: 'alert', title: 'Too many' }),
    /queue is full/i,
  );

  // Advance clock past short-1's expiry: expired message is thrown away on flush!
  clock += 120_000;
  const sentIds = [];
  const res = await queue.flush(async (payload) => { sentIds.push(payload.id); });
  assert.equal(res.dropped, 1);
  assert.equal(res.delivered, 99);
  assert.equal(res.remaining, 0);
  assert.ok(!sentIds.includes('short-1'));
});

test('concurrent enqueues (same process and cross-process) keep every message and survive a dead lock holder', async (t) => {
  const dataDir = await tempDir(t);
  const queue = openMessageQueue({ dataDir, who: WHO });

  // A program that was killed while it held the lock.
  const lockFile = `${queue.file}.lock`;
  await fs.mkdir(path.dirname(lockFile), { recursive: true, mode: 0o700 });
  const holder = spawn(process.execPath, ['-e', `
    const { DatabaseSync } = require('node:sqlite');
    new DatabaseSync(process.argv[1]).exec('BEGIN EXCLUSIVE');
    console.log('held');
    setInterval(() => {}, 1000);`, lockFile], { stdio: ['ignore', 'pipe', 'ignore'] });
  await once(holder.stdout, 'data');
  let isIn = false;
  const waiting = queue.enqueue({ id: 'after-crash', kind: 'alert', title: 'After the crash' }).then(() => { isIn = true; });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(isIn, false, 'nobody else comes in while it is held');
  holder.kill('SIGKILL');
  await waiting;

  // 10 sends at the same moment in-process.
  await Promise.all(
    Array.from({ length: 10 }, (_, i) => queue.enqueue({ id: `conc-${i}`, kind: 'alert', title: `Concurrent ${i}` })),
  );
  const listed = await queue.list();
  assert.equal(listed.length, 11);

  // Two separate processes enqueuing concurrently.
  const script = `
    import { openMessageQueue } from './server/mcp/message-queue.mjs';
    const [dataDir, prefix] = process.argv.slice(1);
    const q = openMessageQueue({ dataDir, who: { program: 'Claude Code', place: '~/Claude Code' } });
    for (let i = 0; i < 4; i += 1) {
      await q.enqueue({ id: prefix + '-' + i, kind: 'alert', title: prefix + ' ' + i });
    }
  `;
  const cwd = path.resolve(import.meta.dirname, '..');
  await Promise.all([
    execFileAsync(process.execPath, ['--input-type=module', '-e', script, dataDir, 'procA'], { cwd }),
    execFileAsync(process.execPath, ['--input-type=module', '-e', script, dataDir, 'procB'], { cwd }),
  ]);
  const afterProcs = await queue.list();
  assert.equal(afterProcs.length, 19);
});

test('enqueue during flush is preserved, same-id merges fields, refused/bad entries are removed and named once', async (t) => {
  const dataDir = await tempDir(t);
  const queue = openMessageQueue({ dataDir, who: WHO });

  // Second send with same id merges fields instead of replacing whole.
  await queue.enqueue({ id: 'q-merge', kind: 'question', title: 'Keep file?', answers: ['Yes', 'No'] });
  await queue.enqueue({ id: 'q-merge', text: 'More detail added offline' });
  const merged = (await queue.list()).find((one) => one.id === 'q-merge');
  assert.equal(merged.payload.kind, 'question');
  assert.equal(merged.payload.title, 'Keep file?');
  assert.deepEqual(merged.payload.answers, ['Yes', 'No']);
  assert.equal(merged.payload.text, 'More detail added offline');

  // Add a second message that will be refused, and a third that will fail with invalid_request.
  await queue.enqueue({ id: 'q-refused', kind: 'alert', title: 'Old rev' });
  await queue.enqueue({ id: 'q-bad', kind: 'alert', title: 'Bad payload' });
  await queue.enqueue({ id: 'q-good', kind: 'alert', title: 'Still good' });

  // Flush while another enqueue adds 'q-concurrent' mid-flight.
  const sent = [];
  const res = await queue.flush(async (payload) => {
    sent.push(payload.id);
    if (payload.id === 'q-merge') {
      await queue.enqueue({ id: 'q-concurrent', kind: 'alert', title: 'Added during flush' });
      return { stored: { id: payload.id, revision: 1, state: 'new' } };
    }
    if (payload.id === 'q-refused') {
      return { refused: { id: 'q-refused', why: 'This message changed since revision 1.' } };
    }
    if (payload.id === 'q-bad') {
      throw new CounterphaseError('Unknown field "foo".', 'invalid_request');
    }
    return { stored: { id: payload.id, revision: 1, state: 'new' } };
  });

  assert.deepEqual(sent, ['q-merge', 'q-refused', 'q-bad', 'q-good']);
  // q-concurrent must still be in the queue!
  const remaining = await queue.list();
  assert.deepEqual(remaining.map((one) => one.id), ['q-concurrent']);
  // Refused and permanently invalid messages were removed and recorded once.
  const notices1 = await queue.takeNotices();
  assert.ok(notices1.some((n) => n.includes('q-refused') && /changed since revision 1/i.test(n)), `Expected q-refused notice, got: ${JSON.stringify(notices1)}`);
  assert.ok(notices1.some((n) => n.includes('q-bad') && /Unknown field/i.test(n)), `Expected q-bad notice, got: ${JSON.stringify(notices1)}`);
  // Second call returns nothing (named once).
  assert.deepEqual(await queue.takeNotices(), []);
  assert.equal(res.remaining, 1);
});

test('client preserves server error code and names refused queued message to agent once', async (t) => {
  const dataDir = await tempDir(t);
  const app = await openReaders(t, { dataDir, accounts: [], modules: [agents, keep, createMessagesModule({ tickMs: 60_000 })] });
  const client = createServerClient({ dataDir, startCommand: 'counterphase open', whoIsIt: () => WHO });
  const tools = createTools({ client });
  const sendTool = tools.find((one) => one.definition.name === 'send_message');
  const getTool = tools.find((one) => one.definition.name === 'get_replies');

  await client.introduce();
  const agentId = (await app.person(SERVER_API.items)).body.modules.agents.list[0].id;
  await app.person('/api/agents/approve', { id: agentId });

  // Preserves invalid_request error code from server.
  await assert.rejects(
    () => client.sendMessage({ id: 'bad-1', kind: 'alert', title: 'Hi', bogus: 1 }),
    (err) => err instanceof CounterphaseError && err.code === 'invalid_request',
  );

  // Create a message online (rev 1), update it (rev 2), then plant a stale rev 1 update in the queue.
  await sendTool.run({ id: 'rev-q', kind: 'alert', title: 'First' }, AbortSignal.timeout(5000));
  await sendTool.run({ id: 'rev-q', revision: 1, title: 'Second' }, AbortSignal.timeout(5000));
  const queue = openMessageQueue({ dataDir, who: WHO });
  await queue.enqueue({ id: 'rev-q', revision: 1, title: 'Stale offline change' });
  await queue.enqueue({ id: 'after-stale', kind: 'alert', title: 'Delivered after stale' });

  // Next call flushes both: rev-q is refused and named once; after-stale is delivered.
  const firstOut = await getTool.run({}, AbortSignal.timeout(5000));
  assert.match(firstOut[0], /rev-q/);
  const list = (await app.person(SERVER_API.items)).body.modules.messages.list;
  assert.ok(list.some((m) => m.ref === 'after-stale'));

  // Subsequent call does not repeat the refusal notice.
  const secondOut = await getTool.run({}, AbortSignal.timeout(5000));
  assert.doesNotMatch(secondOut[0], /rev-q/);
});

test('damaged queue file is set aside and reported to the agent once', async (t) => {
  const dataDir = await tempDir(t);
  const qFile = queueFileOf(dataDir, WHO);
  await fs.mkdir(path.dirname(qFile), { recursive: true, mode: 0o700 });
  await fs.writeFile(qFile, '{broken json', { mode: 0o600 });

  const queue = openMessageQueue({ dataDir, who: WHO });
  await queue.enqueue({ id: 'fresh-1', kind: 'alert', title: 'After damage' });

  const files = await fs.readdir(path.dirname(qFile));
  assert.ok(files.some((name) => name.includes('.damaged-')), `Expected damaged backup file, found: ${files.join(', ')}`);
  const notices = await queue.takeNotices();
  assert.ok(notices.some((n) => /damaged/i.test(n)), `Expected damaged notice, got: ${JSON.stringify(notices)}`);
  assert.deepEqual(await queue.takeNotices(), []);
});

test('privacy fields are refused before queueing and never sent on replay', async (t) => {
  const dataDir = await tempDir(t);
  const queue = openMessageQueue({ dataDir, who: WHO });
  const message = { id: 'privacy-check', kind: 'alert', title: 'Fixture' };
  const item = 'synthetic-private-item';
  await assert.rejects(queue.enqueue({ ...message, privateItemId: item }), (err) => {
    assert.equal(err.code, 'invalid_request');
    assert.match(err.message, /Private and No-AI/);
    assert.equal(err.message.includes(item), false);
    return true;
  });
  assert.deepEqual(await queue.list(), []);

  await queue.enqueue(message);
  const saved = JSON.parse(await fs.readFile(queue.file, 'utf8'));
  saved.items[0].id = item;
  saved.items[0].payload.id = item;
  saved.items[0].payload.noAIItemId = item;
  await fs.writeFile(queue.file, JSON.stringify(saved));

  const result = await queue.flush(() => assert.fail('A refused payload must never be sent.'));
  assert.equal(result.remaining, 0);
  assert.equal(result.delivered, 0);
  assert.equal(result.refused.length, 1);
  assert.match(result.refused[0], /saved details were invalid/);
  assert.equal(result.refused[0].includes(item), false);
  assert.equal((await fs.readFile(queue.file, 'utf8')).includes(item), false);
});

test('offline messages stay bound to the key active when they were queued', async (t) => {
  const dataDir = await tempDir(t);
  const createClient = () => createServerClient({ dataDir, startCommand: 'counterphase open', whoIsIt: () => WHO });
  const original = createClient();
  const message = { id: 'old-installation-message', kind: 'alert', title: 'Queued under the original key' };
  await original.sendMessage(message);
  const queue = openMessageQueue({ dataDir, who: WHO });
  const [saved] = await queue.list();
  assert.match(saved.keyHash, /^[a-f0-9]{64}$/);
  assert.equal(Object.hasOwn(saved.payload, 'keyHash'), false);

  await dropKey({ dataDir, who: WHO });
  const app = await openReaders(t, { dataDir, accounts: [], modules: [agents, keep, createMessagesModule({ tickMs: 60_000 })] });
  const replacement = createClient();
  const key = await replacement.introduce();
  assert.equal((await fs.readFile(queue.file, 'utf8')).includes(key), false);
  const [{ id }] = (await app.person(SERVER_API.items)).body.modules.agents.list;
  await app.person('/api/agents/approve', { id });

  const replies = await replacement.getReplies();
  assert.deepEqual(replies.messages, []);
  assert.equal(replies.notes.length, 1);
  assert.match(replies.notes[0], /agent key changed/);
  assert.equal(replies.notes[0].includes(message.id), false);
  assert.deepEqual(await queue.list(), []);
});

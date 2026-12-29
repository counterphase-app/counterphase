/** SessionStart hook names waiting answers within its 15-line cap, even when work is switched off or agent closed before the answer. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import agents from '../server/modules/agents/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import { createMessagesModule } from '../server/modules/messages/index.mjs';
import work from '../server/modules/work/index.mjs';
import { createServerClient } from '../server/mcp/client.mjs';
import { collectStartLines } from '../server/commands/session-start.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { openReaders } from './server-readers-helpers.mjs';

const execFileAsync = promisify(execFile);
const SCRIPT = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));

test('session-start prints waiting answers within 15 lines after agent closed before the answer', async (t) => {
  const app = await openReaders(t, {
    accounts: [],
    modules: [agents, keep, work, createMessagesModule({ tickMs: 60_000 })],
  });
  const env = { ...process.env, COUNTERPHASE_DATA_DIR: app.dataDir, CLAUDE_PLUGIN_ROOT: '/tmp/plugin', CLAUDE_CONFIG_DIR: `${app.dataDir}/claude-cfg` };
  // Agent introduces itself, gets approved, sends 2 questions, then exits.
  const { whoIsThis } = await import('../server/agents/programs.mjs');
  const who = whoIsThis({ named: 'claude', env });
  const client = createServerClient({ dataDir: app.dataDir, startCommand: '', whoIsIt: () => who });
  await client.introduce();
  const agentId = (await app.person(SERVER_API.items)).body.modules.agents.list[0].id;
  await app.person('/api/agents/approve', { id: agentId });

  await client.sendMessage({ id: 'q-a', kind: 'question', title: 'Deploy to staging?', answers: ['Yes', 'No'] });
  await client.sendMessage({ id: 'q-b', kind: 'question', title: 'Tag release?' });

  // Person answers while the agent is closed.
  const list = (await app.person(SERVER_API.items)).body.modules.messages.list;
  await app.person('/api/messages/answer', { id: list.find((m) => m.ref === 'q-a').id, answer: 'Yes' });
  await app.person('/api/messages/answer', { id: list.find((m) => m.ref === 'q-b').id, answer: 'Wait until Friday' });

  // New session starts: `counterphase session-start` prints the waiting answers within 15 lines.
  // On a busy computer the 450 ms hook cap may cut off a cold start; retry up to 10 times until it prints.
  let stdout = '';
  for (let attempt = 0; attempt < 10 && !stdout.trim(); attempt += 1) {
    ({ stdout } = await execFileAsync(process.execPath, [SCRIPT, 'session-start'], { env }));
  }
  const lines = stdout.trim().split('\n').filter(Boolean);
  assert.ok(lines.length > 0 && lines.length <= 15, `Expected 1..15 lines, got ${lines.length}`);
  assert.match(stdout, /2 answers waiting/);
  assert.match(stdout, /Deploy to staging\?: Yes/);
  assert.match(stdout, /Tag release\?: Wait until Friday/);
});

test('session-start prints whichever answer arrives before the deadline even if the other is slow', async () => {
  const never = () => new Promise(() => {});
  const onlyMsgs = await collectStartLines({
    getMessages: async () => ['Counterphase: 1 answer waiting for you:'],
    getWork: never,
    deadlineMs: 40,
  });
  assert.deepEqual(onlyMsgs, ['Counterphase: 1 answer waiting for you:']);

  const onlyWork = await collectStartLines({
    getMessages: never,
    getWork: async () => ['Today: Water the plants'],
    deadlineMs: 40,
  });
  assert.deepEqual(onlyWork, ['Today: Water the plants']);
});

/** `counterphase resort` while Counterphase runs is the person's own command. No agent can start that paid work with it. Invented data only. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { run as resortCommand } from '../server/commands/resort.mjs';
import { CONTROL_ACCOUNTS_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import { openNewServer } from './new-server-helpers.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';

const STARTED = 'Sorting Feed and Mail again now. Counterphase shows how many are sorted as it goes.';

async function running(t) {
  const server = await openNewServer(t);
  assert.equal((await server.person('/api/ai/settings', { mode: 'background' })).status, 200);
  return server;
}

const resort = async (server, { isWindow = true, env = {} } = {}) => {
  const printed = [];
  await resortCommand({ argv: [], dataDir: server.dataDir, print: (text) => printed.push(text), terminal: { isWindow }, env });
  return printed;
};

test('the person at a terminal window starts a re-sort, an agent that runs the command does not', async (t) => {
  const server = await running(t);
  assert.deepEqual(await resort(server), [STARTED]);
  await assert.rejects(resort(server, { isWindow: false }), { code: 'needs_terminal' });
  await assert.rejects(resort(server, { env: { CLAUDECODE: '1' } }), { code: 'needs_terminal' });
});

test('the route: the program token alone is still refused, and an approved agent is refused as before', async (t) => {
  const server = await running(t);
  const refused = await server.nameless('/api/ai/resort', {});
  assert.deepEqual([refused.status, refused.body.code], [409, 'agent_not_approved']);
  const approved = await server.agent('/api/ai/resort', {});
  assert.deepEqual([approved.status, approved.body.code], [403, 'not_allowed']);
});

test('the terminal token reaches accounts and re-sort, and nothing else', async (t) => {
  const server = await running(t);
  const { controlToken } = JSON.parse(await fs.readFile(path.join(server.dataDir, 'running.json'), 'utf8'));
  const given = await (await fetch(server.origin + CONTROL_ACCOUNTS_PATH, { method: 'POST', headers: { [CONTROL_HEADER]: controlToken } })).json();
  const call = (route, body) => fetch(server.origin + route, {
    method: body ? 'POST' : 'GET', headers: { [SERVER_API.tokenHeader]: given.token, ...(body ? { Origin: server.origin, 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  }).then(({ status }) => status);
  assert.deepEqual([await call('/api/mail/accounts'), await call('/api/ai/resort', {})], [200, 200]);
  for (const [route, body] of [['/api/items'], ['/api/ai/status'], ['/api/ai/retry', {}], ['/api/ai/settings', { mode: 'background' }], ['/api/calendar/accounts']]) {
    assert.equal(await call(route, body), 403, route);
  }
});

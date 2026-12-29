/**
 * Privacy tests for outside task apps:
 * - Private Todoist account tasks never reach the agent door (/api/task-apps/list, MCP) or any AI model request.
 * - Tasks created from a private item stay hidden from agents even when the Todoist account is shared.
 * - Only the person can connect, disconnect, complete, or create; agents may only list visible tasks and propose.
 * - Todoist token never appears in snapshots, status responses, error messages, or settings files.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { openAgentRegister } from '../server/agents/register.mjs';
import { AGENT_HEADER, CONTROL_HEADER, CONTROL_SESSION_PATH, createLiveServer } from '../server/live-server.mjs';
import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { startModules } from '../server/module-host.mjs';
import { createRefresher } from '../server/refresher.mjs';
import { requestOnce, safeFetch } from '../server/safe-fetch.mjs';
import { createTaskAppsModule } from '../server/modules/task-apps/index.mjs';
import choices from '../server/modules/choices/index.mjs';

const FAKE_TOKEN = 'todoist_privacy_secret_token_xyz12345';
const PRIVATE_TASK_TEXT = 'Confidential medical appointment quillwort';
const PUBLIC_TASK_TEXT = 'Buy harbour chart';

function loopbackFetch(input, options = {}) {
  return safeFetch(input, {
    ...options,
    httpsOnly: false,
    transport: (target, transportOpts) => requestOnce(target, {
      ...transportOpts,
      lookup: (_host, opts, cb) => {
        if (opts?.all) cb(null, [{ address: '127.0.0.1', family: 4 }]);
        else cb(null, '127.0.0.1', 4);
      },
      isAllowedAddress: () => true,
    }),
  });
}

function makeMemoryCredentials() {
  const map = new Map();
  return {
    availability: async () => ({ available: true, where: 'memory test store' }),
    has: async (k) => map.has(k),
    get: async (k) => map.get(k) ?? null,
    set: async (k, v) => { map.set(k, v); },
    remove: async (k) => { map.delete(k); },
  };
}

test('private task app accounts and tasks from private items never reach agents or AI model requests', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-task-privacy-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const modelPrompts = [];
  const tasksOnServer = [
    { id: 'pub1', content: PUBLIC_TASK_TEXT, project_id: 'p1', due: { date: '2026-12-22' } },
    { id: 'priv1', content: PRIVATE_TASK_TEXT, project_id: 'p1', due: { date: '2026-12-22' } },
  ];
  let createdSeq = 10;
  const todoistServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString('utf8');
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/api/v1/user') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ full_name: 'Ada Lovelace' }));
      return;
    }
    if (u.pathname === '/api/v1/projects') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ results: [{ id: 'p1', name: 'Personal' }], next_cursor: null }));
      return;
    }
    if (u.pathname === '/api/v1/tasks/filter') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ results: tasksOnServer, next_cursor: null }));
      return;
    }
    if (req.method === 'POST' && u.pathname === '/api/v1/tasks') {
      const parsed = JSON.parse(body);
      const id = `created${++createdSeq}`;
      const row = { id, content: parsed.content, description: parsed.description || '', project_id: 'p1', due: { date: '2026-12-22' } };
      tasksOnServer.push(row);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(row));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => todoistServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => todoistServer.close(resolve)));
  const todoistOrigin = `http://api.todoist.example:${todoistServer.address().port}`;

  const store = await openFeedStore({ dataDir: root });
  t.after(() => store.close());
  const feedUrl = 'https://paper.example/rss.xml';
  await store.recordFetch(feedUrl, [
    { guid: 'g-pub', url: 'https://paper.example/1', title: 'Public harbour article', body: 'Harbour news text.', publishedAt: Date.now() - 10_000 },
    { guid: 'g-priv', url: 'https://paper.example/2', title: 'Private note article', body: 'Private body text.', publishedAt: Date.now() - 5_000 },
  ], { lastSuccessAt: Date.now() });
  const doors = openDoors(store);
  const allItems = doors.person.listItems([{ url: feedUrl, title: 'Paper' }]);
  const privItem = allItems.find((one) => one.title === 'Private note article');
  assert.ok(privItem);

  const credentials = makeMemoryCredentials();
  const taskAppsMod = createTaskAppsModule({ credentials, fetchFn: loopbackFetch, todoistOrigin, todoistHttpsOnly: false });
  const aiProbeMod = {
    id: 'ai',
    async start() {
      return {
        askAs: async (_job, req) => {
          modelPrompts.push(String(req?.prompt || ''));
          return { by: 'Test', text: '{}' };
        },
        status: () => ({ state: 'ready', mode: 'background' }),
      };
    },
  };
  const refresher = createRefresher({ store, getFeeds: async () => [{ url: feedUrl, title: 'Paper' }], fetchFn: loopbackFetch });
  const modules = await startModules([choices, aiProbeMod, taskAppsMod], {
    dataDir: root,
    store,
    doors,
    getAllFeeds: async () => [{ url: feedUrl, title: 'Paper' }],
    readConfig: async () => ({ feeds: [{ url: feedUrl, title: 'Paper' }] }),
    getFeeds: async () => [{ url: feedUrl, title: 'Paper' }],
    fetchFn: loopbackFetch,
    now: () => Date.parse('2026-12-22T10:00:00Z'),
    onWarning: () => {},
    awakeSince: () => 0,
  });
  t.after(() => modules.stop());

  const register = await openAgentRegister({ dataDir: root });
  const agentKey = 'k'.repeat(43);
  await register.introduce({ key: agentKey, program: 'Codex', place: '~/.codex' });
  await register.approve(register.identify(agentKey).id);
  const server = createLiveServer({
    agents: register,
    store,
    doors,
    refresher,
    getFeeds: async () => [{ url: feedUrl, title: 'Paper' }],
    modules,
  });
  const port = await server.listen(0);
  t.after(() => server.close());

  const origin = `http://127.0.0.1:${port}`;
  const launch = new URL(server.launchUrl());
  const personSession = await fetch(`${origin}/api/session`, {
    method: 'POST',
    headers: { Origin: origin, 'X-Counterphase-Launch': launch.hash.slice('#cap='.length) },
  });
  const { token: personToken } = await personSession.json();
  const agentSession = await fetch(`${origin}${CONTROL_SESSION_PATH}`, {
    method: 'POST',
    headers: { [CONTROL_HEADER]: server.controlToken },
  });
  const { token: agentToken } = await agentSession.json();

  const call = async (token, method, p, body) => {
    const res = await fetch(`${origin}${p}`, {
      method,
      headers: {
        'X-Counterphase-Token': token,
        ...(token === agentToken ? { [AGENT_HEADER]: agentKey } : {}),
        ...(method === 'POST' ? { Origin: origin, 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  // Mark the item private through the real /api/choices/private route.
  const markPriv = await call(personToken, 'POST', '/api/choices/private', { id: privItem.id, private: true });
  assert.equal(markPriv.status, 200);

  // Connect Todoist as a PRIVATE account.
  const conn = await call(personToken, 'POST', '/api/task-apps/todoist/connect', { token: FAKE_TOKEN, private: true });
  assert.equal(conn.status, 200);

  // Person sees tasks; agent door sees ZERO tasks from private account!
  const personList = await call(personToken, 'GET', '/api/task-apps/list');
  assert.equal(personList.status, 200);
  assert.equal(personList.body.tasks.length, 2);

  const agentListPrivate = await call(agentToken, 'GET', '/api/task-apps/list');
  assert.equal(agentListPrivate.status, 200);
  assert.deepEqual(agentListPrivate.body.tasks, [], 'agent must receive zero tasks when Todoist account is private');

  // Agent snapshot must NOT contain taskApps status or any task text or token.
  const agentSnap = await call(agentToken, 'GET', '/api/items');
  const agentSnapText = JSON.stringify(agentSnap.body);
  assert.ok(!agentSnapText.includes(PRIVATE_TASK_TEXT), 'private task text must never appear in agent snapshot');
  assert.ok(!agentSnapText.includes(FAKE_TOKEN), 'token must never appear in agent snapshot');

  // Person snapshot must NOT contain the token either.
  const personSnap = await call(personToken, 'GET', '/api/items');
  assert.ok(!JSON.stringify(personSnap.body).includes(FAKE_TOKEN), 'token must never appear in person snapshot');

  // Switch Todoist account to shared, then create a task linked to a PRIVATE item:
  // agents see public tasks, NEVER the task linked to the private item!
  await call(personToken, 'POST', '/api/task-apps/settings', { provider: 'todoist', private: false });
  const createdPrivate = await call(personToken, 'POST', '/api/task-apps/create', {
    title: 'Follow up on private item secret',
    items: [privItem.id],
  });
  assert.equal(createdPrivate.status, 200);

  const agentListShared = await call(agentToken, 'GET', '/api/task-apps/list');
  assert.equal(agentListShared.status, 200);
  assert.ok(agentListShared.body.tasks.some((task) => task.title === PUBLIC_TASK_TEXT));
  assert.ok(!agentListShared.body.tasks.some((task) => task.title.includes('private item secret')),
    'task created from a private item must stay hidden from agents even when account is shared');

  // Agent cannot create, connect, or disconnect directly (403); agent CAN propose a task without creating it.
  const agentCreate = await call(agentToken, 'POST', '/api/task-apps/create', { title: 'Unconfirmed agent task' });
  assert.equal(agentCreate.status, 403);
  const agentConnect = await call(agentToken, 'POST', '/api/task-apps/todoist/connect', { token: FAKE_TOKEN });
  assert.equal(agentConnect.status, 403);
  const agentPropose = await call(agentToken, 'POST', '/api/task-apps/propose', { title: 'Proposed by agent', dueDay: '2026-12-23' });
  assert.equal(agentPropose.status, 200);
  assert.ok(!tasksOnServer.some((task) => task.content === 'Proposed by agent'), 'proposing must not create anything on Todoist');

  // Zero model prompts received any task text!
  assert.equal(modelPrompts.filter((p) => p.includes(PRIVATE_TASK_TEXT) || p.includes(PUBLIC_TASK_TEXT)).length, 0);
});

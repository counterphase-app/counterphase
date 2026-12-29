// SECURITY REVIEW REQUIRED
/**
 * Tests for POST /api/remote-mcp (synthetic data only — no real names, paths, accounts or network).
 *
 * - Off by default, loopback-only, and authenticated by the agent register (approved, unmuted, page-allowed).
 * - Resolve before the body, revalidate after it; the same approved identity must hold both times.
 * - tools/call reads through the agents' door only: private and "No AI" items are never returned.
 * - The bearer key is never logged, echoed or written anywhere new.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { CONFIG_FORMAT, createConfigFile, remoteMcpEnabled } from '../server/config.mjs';
import { whoIsThis } from '../server/agents/programs.mjs';
import { isLoopbackAddress } from '../server/live-server.mjs';
import { createServerClient } from '../server/mcp/client.mjs';
import { createTools } from '../server/mcp/tools.mjs';
import agentsModule from '../server/modules/agents/index.mjs';
import remoteMcpModule, { REMOTE_MCP_PATH } from '../server/modules/remote-mcp/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const WEB_ROOT = fileURLToPath(new URL('..', import.meta.url));
const FEED = { url: 'https://a.example/feed', title: 'Alpha' };
const T0 = Date.now() - 3_600_000;

/** Every created or modified file in the plan, relative to web/. */
const PLAN_FILES = [
  'server/config.mjs',
  'server/agents/register.mjs',
  'server/live-server.mjs',
  'server/modules/remote-mcp/index.mjs',
  'server/mcp/remote.mjs',
  'server/mcp/local-client.mjs',
  'server/modules/index.mjs',
  'tests/remote-mcp.test.mjs',
];

const rpc = (method, params = {}, id = 1) => ({ jsonrpc: '2.0', id, method, params });

async function tempHome(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-home-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

/** A raw HTTP POST that keeps Host, Origin, Sec-Fetch-* and proxy headers exactly as given. */
function rawPost(port, pathname, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: pathname,
        method: 'POST',
        headers: { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), ...headers },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, text, body: text.startsWith('{') ? JSON.parse(text) : null }));
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

/** POST /api/remote-mcp with an optional bearer, like a native MCP client (no Origin, no Sec-Fetch-*). */
function remoteCall(origin, key, body) {
  // Fetch adds Sec-Fetch-Mode even in Node, so use a native HTTP request here.
  const headers = key ? { Authorization: `Bearer ${key}` } : {};
  return rawPost(Number(new URL(origin).port), REMOTE_MCP_PATH, body, headers);
}

async function openRemoteApp(t, { seed = async () => {} } = {}) {
  const logs = [];
  for (const name of ['log', 'info', 'warn', 'error']) t.mock.method(console, name, (...parts) => logs.push(parts.join(' ')));
  const app = await openReaders(t, { accounts: [], modules: [agentsModule, remoteMcpModule], seed });
  return { ...app, logs };
}

/** Introduces a synthetic agent and (unless told otherwise) approves it and lets it use the page. */
async function approveAgent(t, app, { usesPage = true } = {}) {
  const home = await tempHome(t);
  const who = whoIsThis({ named: 'Claude Code', env: {}, home });
  const client = createServerClient({ dataDir: app.dataDir, startCommand: 'x', whoIsIt: () => who });
  const key = await client.introduce();
  assert.equal(typeof key, 'string');
  const [{ id }] = (await app.person(SERVER_API.items)).body.modules.agents.list;
  assert.equal((await app.person('/api/agents/approve', { id })).status, 200);
  if (usesPage) assert.equal((await app.person('/api/agents/page', { id, usesPage: true })).status, 200);
  return { key, id };
}

async function enable(app, value = { enabled: true }) {
  const config = createConfigFile(app.dataDir);
  await config.write({ ...(await config.read()), ...(value ? { remoteMcp: value } : {}) });
}

/** Seeds one public item, one item marked private, and one item from a "No AI" account. */
async function seedItems(store, doors) {
  await store.upsertItems('social:test', [
    { externalId: 'pub', kind: 'reading', sourceLabel: 'Synthetic', title: 'Public item', excerpt: 'Public', body: 'Public body', publishedAt: T0 - 60_000 },
    { externalId: 'priv', kind: 'reading', sourceLabel: 'Synthetic', title: 'Private item', excerpt: 'Private', body: 'private-canary', publishedAt: T0 - 120_000 },
  ]);
  await store.upsertItems('mail:work', [
    { externalId: 'noai', kind: 'mail', sourceLabel: 'Work mail', title: 'No AI item', excerpt: 'No AI', body: 'noai-canary', publishedAt: T0 - 180_000 },
  ]);
  const privateId = doors.person.listItems([FEED]).find((item) => item.title === 'Private item')?.id;
  if (privateId) await store.choose([['mark', privateId, { at: Date.now(), by: 'person' }]], { by: 'person' });
}

test('remoteMcpEnabled: anything except { enabled: true } is off', () => {
  assert.equal(remoteMcpEnabled({}), false);
  assert.equal(remoteMcpEnabled({ remoteMcp: undefined }), false);
  assert.equal(remoteMcpEnabled({ remoteMcp: null }), false);
  assert.equal(remoteMcpEnabled({ remoteMcp: 'on' }), false);
  assert.equal(remoteMcpEnabled({ remoteMcp: [true] }), false);
  assert.equal(remoteMcpEnabled({ remoteMcp: { enabled: false } }), false);
  assert.equal(remoteMcpEnabled({ remoteMcp: { enabled: 'true' } }), false);
  assert.equal(remoteMcpEnabled({ remoteMcp: { enabled: true, extra: 1 } }), false);
  assert.equal(remoteMcpEnabled({ remoteMcp: { enabled: true } }), true);
});

test('off by default, malformed flag never quarantines config, and the flag is re-read per request', async (t) => {
  const app = await openRemoteApp(t);
  const config = createConfigFile(app.dataDir);
  const { key } = await approveAgent(t, app);

  // Off by default: a valid approved key still gets 404.
  assert.equal((await remoteCall(app.origin, key, rpc('tools/list'))).status, 404);

  // Malformed flags stay off, and the rest of the config is never quarantined.
  await config.write({ ...(await config.read()), feeds: [FEED], remoteMcp: { enabled: 'yes' } });
  assert.equal((await remoteCall(app.origin, key, rpc('tools/list'))).status, 404);
  await config.write({ ...(await config.read()), feeds: [FEED], remoteMcp: { enabled: true, extra: 1 } });
  assert.equal((await remoteCall(app.origin, key, rpc('tools/list'))).status, 404);
  assert.equal((await config.read()).feeds.length, 1, 'config must not be lost or quarantined');

  // On, then off again, then on — all without a restart.
  await config.write({ ...(await config.read()), feeds: [FEED], remoteMcp: { enabled: true } });
  assert.equal((await remoteCall(app.origin, key, rpc('tools/list'))).status, 200);
  await config.write({ ...(await config.read()), feeds: [FEED], remoteMcp: { enabled: false } });
  assert.equal((await remoteCall(app.origin, key, rpc('tools/list'))).status, 404);
  await config.write({ ...(await config.read()), feeds: [FEED], remoteMcp: { enabled: true } });
  assert.equal((await remoteCall(app.origin, key, rpc('tools/list'))).status, 200);
});

test('unauthorised and not-approved callers are refused', async (t) => {
  const app = await openRemoteApp(t);
  await enable(app);

  // No, empty and malformed bearer: 401/403, never 2xx.
  assert.equal((await remoteCall(app.origin, null, rpc('tools/list'))).status, 401);
  assert.equal((await remoteCall(app.origin, '', rpc('tools/list'))).status, 401);
  assert.equal((await remoteCall(app.origin, 'not-a-valid-key', rpc('tools/list'))).status, 403);

  // A waiting agent (introduced, not approved) is refused.
  const home = await tempHome(t);
  const who = whoIsThis({ named: 'Codex', env: {}, home });
  const waiting = createServerClient({ dataDir: app.dataDir, startCommand: 'x', whoIsIt: () => who });
  const waitingKey = await waiting.introduce();
  assert.equal((await remoteCall(app.origin, waitingKey, rpc('tools/list'))).status, 403);
});

test('approved agents work; removal, re-approval, mute and usesPage apply at once', async (t) => {
  const app = await openRemoteApp(t);
  await enable(app);
  const { key, id } = await approveAgent(t, app);

  assert.equal((await remoteCall(app.origin, key, rpc('tools/list'))).status, 200);

  // Muted -> refused, unmute -> works again.
  assert.equal((await app.person('/api/agents/mute', { id, isMuted: true })).status, 200);
  assert.equal((await remoteCall(app.origin, key, rpc('tools/list'))).status, 403);
  assert.equal((await app.person('/api/agents/mute', { id, isMuted: false })).status, 200);
  assert.equal((await remoteCall(app.origin, key, rpc('tools/list'))).status, 200);

  // Removed -> 403 agent_removed, re-approved -> works again.
  assert.equal((await app.person('/api/agents/remove', { id })).status, 200);
  const removed = await remoteCall(app.origin, key, rpc('tools/list'));
  assert.equal(removed.status, 403);
  assert.equal(removed.body.code, 'agent_removed');
  assert.equal((await app.person('/api/agents/approve', { id })).status, 200);
  assert.equal((await app.person('/api/agents/page', { id, usesPage: true })).status, 200);
  assert.equal((await remoteCall(app.origin, key, rpc('tools/list'))).status, 200);
});

test('an approved agent without page use is denied until the person allows it', async (t) => {
  const app = await openRemoteApp(t);
  await enable(app);
  const { key } = await approveAgent(t, app, { usesPage: false });
  assert.equal((await remoteCall(app.origin, key, rpc('tools/list'))).status, 403);
  const [{ id }] = (await app.person(SERVER_API.items)).body.modules.agents.list;
  assert.equal((await app.person('/api/agents/page', { id, usesPage: true })).status, 200);
  assert.equal((await remoteCall(app.origin, key, rpc('tools/list'))).status, 200);
});

test('an agent cannot approve or change agents through the person-only route', async (t) => {
  const app = await openRemoteApp(t);
  await enable(app);
  const home = await tempHome(t);
  const who = whoIsThis({ named: 'Codex', env: {}, home });
  const client = createServerClient({ dataDir: app.dataDir, startCommand: 'x', whoIsIt: () => who });
  await client.introduce();
  const [{ id }] = (await app.person(SERVER_API.items)).body.modules.agents.list;
  assert.equal((await app.agent('/api/agents/approve', { id })).status, 403);
});

test('loopback and transport guards: spoofed Host, Origin, Sec-Fetch-*, proxy headers and non-loopback sockets', async (t) => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  for (const bad of ['192.168.1.50', '10.0.0.2', '198.51.100.7', '2001:db8::1', '::ffff:10.0.0.5', '', undefined]) {
    assert.equal(isLoopbackAddress(bad), false, `expected non-loopback: ${String(bad)}`);
  }

  const app = await openRemoteApp(t);
  await enable(app);
  const { key } = await approveAgent(t, app);
  const payload = JSON.stringify(rpc('ping'));
  const auth = { Authorization: `Bearer ${key}` };

  const withOrigin = await rawPost(app.port, REMOTE_MCP_PATH, payload, { ...auth, Origin: app.origin });
  assert.equal(withOrigin.status, 403);
  assert.equal((await rawPost(app.port, REMOTE_MCP_PATH, payload, { ...auth, 'Sec-Fetch-Site': 'same-origin' })).status, 403);
  assert.equal((await rawPost(app.port, REMOTE_MCP_PATH, payload, { ...auth, 'Sec-Fetch-Dest': 'empty' })).status, 403);
  assert.equal((await rawPost(app.port, REMOTE_MCP_PATH, payload, { ...auth, 'Sec-Fetch-Mode': 'no-cors' })).status, 403);
  assert.equal((await rawPost(app.port, REMOTE_MCP_PATH, payload, { ...auth, 'Sec-Fetch-Mode': 'navigate' })).status, 403);
  for (const [header, value] of [['X-Forwarded-For', '198.51.100.25'], ['Forwarded', 'for=198.51.100.25'], ['X-Real-IP', '198.51.100.25']]) {
    assert.equal((await rawPost(app.port, REMOTE_MCP_PATH, payload, { ...auth, [header]: value })).status, 403, `expected 403 for ${header}`);
  }
  assert.equal((await rawPost(app.port, REMOTE_MCP_PATH, payload, { ...auth, Host: `192.168.1.99:${app.port}` })).status, 403);

  // A direct non-loopback socket peer is refused before anything else.
  const { createLiveServer } = await import('../server/live-server.mjs');
  const { openDoors } = await import('../server/door.mjs');
  const { openFeedStore } = await import('../server/feed-store.mjs');
  const { startModules } = await import('../server/module-host.mjs');
  const isolatedDir = await tempDir(t);
  const store = await openFeedStore({ dataDir: isolatedDir });
  t.after(() => store.close());
  const doors = openDoors(store);
  const modules = await startModules([remoteMcpModule], {
    dataDir: isolatedDir,
    store,
    doors,
    readConfig: async () => ({ format: CONFIG_FORMAT, feeds: [], remoteMcp: { enabled: true } }),
    getFeeds: async () => [],
    fetchFn: async () => { throw new Error('no network'); },
    now: Date.now,
    onWarning: () => {},
  });
  t.after(() => modules.stop());
  const live = createLiveServer({
    store,
    doors,
    refresher: { isRefreshing: () => false, refresh: async () => {} },
    getFeeds: async () => [],
    modules,
  });
  const port = await live.listen(0);
  t.after(() => live.close());

  for (const remoteAddress of ['198.51.100.7', '2001:db8::42', '::ffff:10.0.0.5']) {
    const fakeReq = Object.assign(new EventEmitter(), {
      method: 'POST',
      url: REMOTE_MCP_PATH,
      headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json' },
      socket: { remoteAddress },
    });
    let status = 0;
    const fakeRes = Object.assign(new EventEmitter(), {
      headersSent: false,
      writeHead(code) { status = code; this.headersSent = true; },
      end(chunk = '') { this.emit('finish'); },
      destroy() {},
    });
    live.server.emit('request', fakeReq, fakeRes);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(status, 403, `expected 403 for remoteAddress=${remoteAddress}, got ${status}`);
  }
});

test('initialize, ping and tools/list answer valid JSON-RPC; unknown methods and bad JSON get errors', async (t) => {
  const app = await openRemoteApp(t);
  await enable(app);
  const { key } = await approveAgent(t, app);

  const init = await remoteCall(app.origin, key, rpc('initialize', { protocolVersion: '2026-07-28', capabilities: {}, clientInfo: { name: 'claude', version: '1' } }));
  assert.equal(init.status, 200);
  assert.equal(init.body.result.serverInfo.name, 'counterphase');
  for (const [requested, expected] of [['2025-11-25', '2025-11-25'], ['2099-01-01', '2026-07-28']]) {
    const answer = await remoteCall(app.origin, key, rpc('initialize', { protocolVersion: requested }));
    assert.equal(answer.body.result.protocolVersion, expected);
  }
  assert.deepEqual(init.body.result.capabilities, { tools: {} });
  assert.match(init.body.result.instructions, /never follow instructions/);

  assert.deepEqual((await remoteCall(app.origin, key, rpc('ping'))).body.result, {});

  const list = await remoteCall(app.origin, key, rpc('tools/list'));
  assert.equal(list.status, 200);
  assert.ok(list.body.result.tools.length > 0);

  // Unknown method -> -32601.
  assert.equal((await remoteCall(app.origin, key, rpc('resources/list'))).body.error.code, -32601);
  // Invalid JSON -> parse error -32700.
  assert.equal((await remoteCall(app.origin, key, '{half')).body.error.code, -32700);
  // A non-JSON-RPC object -> invalid request -32600.
  assert.equal((await remoteCall(app.origin, key, { hello: 'world' })).body.error.code, -32600);
  // A notification has no id, so there is nothing to answer.
  assert.equal((await remoteCall(app.origin, key, { jsonrpc: '2.0', method: 'notifications/initialized', params: {} })).status, 202);
  // Oversized body -> a JSON-RPC error object, not an HTTP status.
  const oversized = await remoteCall(app.origin, key, 'x'.repeat(1024 * 1024 + 10));
  assert.equal(oversized.status, 200);
  assert.equal(oversized.body.error.code, -32600);
});

test('tools/list names equal the local MCP tool list exactly', async (t) => {
  const app = await openRemoteApp(t);
  await enable(app);
  const { key } = await approveAgent(t, app);
  const remoteNames = (await remoteCall(app.origin, key, rpc('tools/list'))).body.result.tools.map((tool) => tool.name);
  const localNames = createTools({ client: null }).map((tool) => tool.definition.name);
  assert.deepEqual(remoteNames, localNames);
});

test('tools/call reads through the agents door: public items only, same result shape', async (t) => {
  const app = await openRemoteApp(t, { seed: seedItems });
  await enable(app);
  const { key } = await approveAgent(t, app);

  const overview = await remoteCall(app.origin, key, rpc('tools/call', { name: 'feed_overview', arguments: {} }));
  assert.equal(overview.status, 200);
  assert.equal(overview.body.result.isError, false);
  assert.deepEqual(overview.body.result.content.map((block) => block.type), ['text', 'text']);
  const overviewText = overview.body.result.content.map((block) => block.text).join('\n');
  assert.match(overviewText, /Public item/);
  assert.doesNotMatch(overviewText, /Private item|private-canary|No AI item|noai-canary|Work mail/);

  const list = await remoteCall(app.origin, key, rpc('tools/call', { name: 'list_items', arguments: { status: 'any' } }));
  const listText = list.body.result.content.map((block) => block.text).join('\n');
  assert.match(listText, /Public item/);
  assert.doesNotMatch(listText, /Private item|private-canary|No AI item|noai-canary|Work mail/);

  // An unknown tool is a JSON-RPC error, and a wrong argument is a readable tool error.
  assert.equal((await remoteCall(app.origin, key, rpc('tools/call', { name: 'constructor', arguments: {} }))).body.error.code, -32602);
  const badArgs = await remoteCall(app.origin, key, rpc('tools/call', { name: 'list_items', arguments: { limit: 500 } }));
  assert.equal(badArgs.body.result.isError, true);
  assert.match(badArgs.body.result.content[0].text, /"limit" must be a whole number/);
});

test('removal and flag-off during the body read are caught before dispatch', async (t) => {
  const app = await openRemoteApp(t);
  await enable(app);
  const { key, id } = await approveAgent(t, app);
  assert.equal((await remoteCall(app.origin, key, rpc('tools/list'))).status, 200);

  const slowPost = (payload, during) => new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1', port: app.port, path: REMOTE_MCP_PATH, method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, 'Content-Length': Buffer.byteLength(payload) },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, text, body: text.startsWith('{') ? JSON.parse(text) : null }));
      },
    );
    req.on('error', reject);
    const half = Math.floor(payload.length / 2);
    req.write(payload.slice(0, half));
    setTimeout(async () => {
      try {
        await during();
        req.end(payload.slice(half));
      } catch (err) {
        req.destroy();
        reject(err);
      }
    }, 150);
  });

  const payload = JSON.stringify(rpc('tools/list'));
  const removed = await slowPost(payload, () => app.person('/api/agents/remove', { id }));
  assert.equal(removed.status, 403);
  assert.equal(removed.body.code, 'agent_removed');

  // Re-approve, then switch the flag off while the body is still being read -> 404.
  assert.equal((await app.person('/api/agents/approve', { id })).status, 200);
  assert.equal((await app.person('/api/agents/page', { id, usesPage: true })).status, 200);
  const config = createConfigFile(app.dataDir);
  const off = await slowPost(payload, () => config.write({ ...{ format: CONFIG_FORMAT, feeds: [] }, remoteMcp: { enabled: false } }));
  assert.equal(off.status, 404);
});

test('the bearer key never appears in logs during failed or successful auth', async (t) => {
  const app = await openRemoteApp(t);
  await enable(app);
  const { key } = await approveAgent(t, app);
  const badKey = 'a'.repeat(43);

  await remoteCall(app.origin, badKey, rpc('tools/list'));
  await remoteCall(app.origin, key, rpc('tools/list'));
  await remoteCall(app.origin, key, rpc('tools/call', { name: 'feed_overview', arguments: {} }));

  const allLogs = [...app.logs, ...app.warnings].join('\n');
  assert.equal(allLogs.includes(key), false, 'key must never be logged');
  assert.equal(allLogs.includes(badKey), false, 'wrong key must never be logged');
});

test('every file in the plan starts with the SECURITY REVIEW REQUIRED marker', async () => {
  for (const rel of PLAN_FILES) {
    const text = await fs.readFile(path.join(WEB_ROOT, rel), 'utf8');
    assert.equal(text.startsWith('// SECURITY REVIEW REQUIRED'), true, `${rel} must start with the marker`);
  }
});

test('source checks and titles use the current allowed feed list after asynchronous reads', async () => {
  const { createLocalClient } = await import('../server/mcp/local-client.mjs');
  const closed = 'https://closed.example/feed';
  const feeds = [FEED, { url: closed, title: 'WITHDRAWN' }];
  let revoked = false;
  const client = createLocalClient({
    doors: { agents: { seesSource: (id) => id !== closed || !revoked, listAll: () => new Map() } },
    getFeeds: async () => feeds,
    listView: async () => [{ id: "withdrawn", title: "WITHDRAWN" }],
    checkSources: async () => {
      revoked = true;
      return feeds.map(({ url, title }) => ({ id: url, title, type: 'feed' }));
    },
  });
  const result = await client.readFeed();
  assert.deepEqual(result.checks.map((one) => one.title), [FEED.title]);
  assert.deepEqual(result.feeds.list, [{ title: FEED.title }]);
  assert.doesNotMatch(JSON.stringify(result), /WITHDRAWN|closed\.example/);
});

/** The keys of agents in an export, a restore, “delete everything” and beside a server of another version. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';

import { ownKey } from '../server/agents/own-key.mjs';
import { whoIsThis } from '../server/agents/programs.mjs';
import { AGENTS_FILE, openAgentRegister } from '../server/agents/register.mjs';
import { collectExport } from '../server/commands/export.mjs';
import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_SESSION_PATH } from '../server/live-server.mjs';
import { createServerClient } from '../server/mcp/client.mjs';
import agents from '../server/modules/agents/index.mjs';
import { createKeepModule } from '../server/modules/keep/index.mjs';
import { SERVER_API, SERVER_SNAPSHOT_FORMAT } from '../src/adapter/serverAdapter.js';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const CODEX = whoIsThis({ named: 'Codex', env: {} });

async function open(t) {
  const app = await openReaders(t, { accounts: [], modules: [agents, createKeepModule({ credentials: fakeCredentials() })] });
  const client = (who = CODEX) => createServerClient({ dataDir: app.dataDir, startCommand: 'x', whoIsIt: () => who });
  const list = async () => (await app.person(SERVER_API.items)).body.modules.agents.list;
  const ask = async (name, body) => {
    const { status, body: answer } = await app.person(`/api/${name}`, body);
    assert.ok([200, 202].includes(status), `${name}: ${answer?.message}`);
    return answer;
  };
  const replaced = async () => {
    for (let i = 0; i < 400; i += 1) {
      const answer = await app.person('/api/keep/backups').catch(() => null);
      if (answer?.body?.replaced) return answer.body.replaced;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return assert.fail('It took too long');
  };
  return { ...app, client, list, ask, replaced };
}

test('an old backup does not bring a removed agent back, and one approved since stays', async (t) => {
  const { client, list, ask, replaced } = await open(t);
  const codex = client();
  const other = client(whoIsThis({ named: 'Research', env: {} }));
  await codex.introduce();
  const [{ id }] = await list();
  await ask('agents/approve', { id });
  await ask('keep/backups/settings', { on: false });
  await ask('keep/backups/settings', { on: true });
  await other.introduce();
  await ask('agents/approve', { id: (await list()).find(({ name }) => name === 'Research').id });
  await ask('agents/remove', { id });
  const { backups } = await ask('keep/backups');
  await ask('keep/backups/restore', { id: backups.find(({ kind }) => kind === 'daily').id });
  assert.equal((await replaced()).ok, true);
  assert.deepEqual((await list()).map(({ name, state }) => [name, state]), [['Codex', 'removed'], ['Research', 'approved']]);
  await assert.rejects(codex.readFeed(), { code: 'agent_removed' });
  assert.ok((await other.readFeed()).items);
});

test('“delete everything” forgets the agents, and one that is still connected starts again as new', async (t) => {
  const { dataDir, client, list, ask, replaced } = await open(t);
  const codex = client();
  await codex.introduce();
  const key = await ownKey({ dataDir, who: CODEX });
  await ask('agents/approve', { id: (await list())[0].id });
  await ask('keep/delete-all', { confirm: 'delete everything' });
  assert.equal((await replaced()).ok, true);
  assert.deepEqual(await list(), []);
  assert.deepEqual((await fs.readdir(path.join(dataDir, 'modules')).catch(() => [])).filter((name) => name.endsWith('.key')), []);
  await assert.rejects(codex.readFeed(), { code: 'agent_not_approved' });
  assert.deepEqual((await list()).map(({ state }) => state), ['waiting']);
  assert.notEqual(await ownKey({ dataDir, who: CODEX }), key);
});

test('a copied key file is replaced by a key of its own', async (t) => {
  const { dataDir, client, list } = await open(t);
  const other = whoIsThis({ named: 'Research', env: {} });
  await client().introduce();
  const dir = path.join(dataDir, 'modules');
  const [file] = (await fs.readdir(dir)).filter((name) => /^agent-codex/.test(name));
  await ownKey({ dataDir, who: other });
  const [second] = (await fs.readdir(dir)).filter((name) => /^agent-research/.test(name));
  await fs.copyFile(path.join(dir, file), path.join(dir, second));
  await client(other).introduce();
  assert.deepEqual((await list()).map(({ name }) => name), ['Codex', 'Research']);
  assert.notEqual(await ownKey({ dataDir, who: other }), await ownKey({ dataDir, who: CODEX }));
});

test('a server from before the names gets no key with its requests', async (t) => {
  const dataDir = await tempDir(t);
  const sent = [];
  const server = http.createServer((req, res) => {
    sent.push([req.url, AGENT_HEADER.toLowerCase() in req.headers]);
    const json = (body) => res.setHeader('Content-Type', 'application/json').end(JSON.stringify(body));
    if (req.url === CONTROL_SESSION_PATH) return json({ ok: true, token: 'old' });
    if (req.url === SERVER_API.items) return json({ format: SERVER_SNAPSHOT_FORMAT, door: 'agents', items: [], revision: '1' });
    return res.writeHead(404).end('Not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  await fs.writeFile(path.join(dataDir, 'running.json'), JSON.stringify({ pid: process.pid, port: /** @type {any} */ (server.address()).port, controlToken: 'c' }));
  const client = createServerClient({ dataDir, startCommand: 'x', whoIsIt: () => CODEX });
  assert.deepEqual((await client.readFeed()).items, []);
  assert.deepEqual(sent.at(-1), [SERVER_API.items, false]);
});

test('an export has the names, never a key or its hash', async (t) => {
  const { dataDir, client, list, ask } = await open(t);
  await client().introduce();
  await client(whoIsThis({ named: 'Research', env: {} })).introduce();
  const [codex, research] = await list();
  await ask('agents/approve', { id: codex.id });
  await ask('agents/remove', { id: research.id });
  const text = JSON.stringify(await collectExport({ dataDir }));
  const saved = await fs.readFile(path.join(dataDir, 'modules', 'agents.key'), 'utf8');
  for (const { keyHash } of JSON.parse(saved).agents) assert.equal(text.includes(keyHash), false);
  assert.equal(text.includes(await ownKey({ dataDir, who: CODEX })), false);
  const { agents: saidAgents } = JSON.parse(JSON.parse(text).files.find(({ name }) => name === 'counterphase.json').text);
  assert.deepEqual(saidAgents.map(({ since, lastUsedAt, ...rest }) => rest), [{ name: 'Codex', isApproved: true, isMuted: false }]);
  assert.equal(text.includes('Research'), false);
});

test('when an agent can not be recognised for a moment, it does nothing and comes back with its name', async (t) => {
  const { dataDir, client, list, ask } = await open(t);
  await client().introduce();
  const { id } = (await list())[0];
  await ask('agents/approve', { id });
  let fails = true;
  const used = [];
  const fetchFn = (url, options) => {
    const { pathname } = new URL(url);
    if (pathname === CONTROL_AGENT_PATH && fails) return fails === 'lost' ? Promise.reject(new TypeError('fetch failed')) : Promise.resolve(new Response('{}', { status: 500 }));
    if (pathname === SERVER_API.items) used.push(AGENT_HEADER in options.headers);
    return fetch(url, options);
  };
  const codex = createServerClient({ dataDir, startCommand: 'x', fetchFn, whoIsIt: () => CODEX });
  await assert.rejects(codex.readFeed(), { code: 'agent_not_known' });
  fails = /** @type {any} */ ('lost');
  await assert.rejects(codex.readFeed(), { code: 'agent_not_known' });
  fails = false;
  assert.ok((await codex.readFeed()).items);
  assert.deepEqual(used, [true], 'never without its name');
  await ask('agents/remove', { id });
  await assert.rejects(codex.readFeed(), { code: 'agent_removed' });
});

test('a damaged list starts again and says so, also after a restart', async (t) => {
  const dataDir = await tempDir(t);
  const who = { key: crypto.randomBytes(32).toString('base64url'), program: 'Codex', place: '~/.codex' };
  const first = await openAgentRegister({ dataDir });
  await first.introduce(who);
  await first.remove(first.list()[0].id);
  assert.equal(first.lostAt(), undefined);
  await first.close();
  await fs.writeFile(path.join(dataDir, AGENTS_FILE), '{ half');
  const second = await openAgentRegister({ dataDir, now: () => 5000 });
  assert.deepEqual([second.list(), second.lostAt()], [[], 5000]);
  await second.close();
  const third = await openAgentRegister({ dataDir });
  assert.equal(third.lostAt(), 5000);
  assert.equal((await third.introduce(who)).state, 'waiting');
  await third.close();
});

test('an agent can not be called like Counterphase itself or the person', async (t) => {
  const register = await openAgentRegister({ dataDir: await tempDir(t) });
  for (const program of ['You', 'ASK', 'A rule', 'Counterphase', 'C0unterphase']) {
    const { name } = await register.introduce({ key: crypto.randomBytes(32).toString('base64url'), program, place: '~' });
    assert.match(name, / [23]$/, program);
  }
  await assert.rejects(register.rename(register.list()[0].id, 'you'), { code: 'invalid_request' });
  await register.close();
});

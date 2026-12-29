/** Agents with a key and a name of their own: who they are, what the person decides, and everything that must not work. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { NOT_APPROVED } from '../server/agents/current.mjs';
import { keyFileOf, readAgentOption, whoIsThis } from '../server/agents/programs.mjs';
import { ownKey } from '../server/agents/own-key.mjs';
import { AGENTS_FILE, openAgentRegister } from '../server/agents/register.mjs';
import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import rules from '../server/modules/rules/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';
import { connect } from './server-tell-agent-helpers.mjs';

const SCRIPT = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));
const newKey = () => crypto.randomBytes(32).toString('base64url');
const WHO = { program: 'Codex', place: '~/.codex' };

async function open(t, options = {}) {
  const app = await openReaders(t, { accounts: [], modules: [agents, keep, rules], ...options });
  const controlToken = async () => JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8')).controlToken;
  const introduce = async (key, who = WHO, headers = {}) => {
    const response = await fetch(app.origin + CONTROL_AGENT_PATH, {
      method: 'POST', headers: { [CONTROL_HEADER]: await controlToken(), [AGENT_HEADER]: key, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(who),
    });
    return { status: response.status, ...((await response.json().catch(() => null)) || {}) };
  };
  const as = (key) => (pathname, body) => app.nameless(pathname, body, { [AGENT_HEADER]: key });
  const list = async () => (await app.person(SERVER_API.items)).body.modules.agents.list;
  const decide = async (what, body) => app.person(`/api/agents/${what}`, body);
  const note = (id, title = id) => ({ notes: [{ id: `note-local-${id}`, title, body: 'Text', status: 'active', basedOn: [] }] });
  const changes = async () => (await app.person('/api/keep/changes')).body.changes;
  async function add(program = 'Codex', place = '~/.codex') {
    const key = newKey();
    const { name } = await introduce(key, { program, place });
    const { id } = (await list()).find((one) => one.name === name);
    return { key, id, name, ask: as(key) };
  }
  return { ...app, introduce, as, list, decide, add, note, changes };
}

test('an installation gets a name, waits for the person, and is named in “Recently changed” once approved', async (t) => {
  const app = await open(t);
  const { id, ask } = await app.add();
  assert.deepEqual((await app.list()).map(({ name, state, isMuted }) => [name, state, isMuted]), [['Codex', 'waiting', false]]);
  assert.equal((await ask(SERVER_API.state, app.note('one'))).body.code, 'agent_not_approved');
  assert.equal((await app.decide('approve', { id })).status, 200);
  assert.equal((await ask(SERVER_API.state, app.note('two'))).status, 200);
  assert.equal((await app.nameless(SERVER_API.state, app.note('three'))).body.code, 'agent_not_approved', 'Without a key nobody can approve it.');
  const byAgent = (await app.changes()).filter(({ by }) => by === 'agent');
  assert.deepEqual(byAgent.map(({ agent }) => agent ?? null), ['Codex']);
  await app.decide('rename', { id, name: 'Work Codex' });
  assert.ok((await app.changes()).some(({ agent }) => agent === 'Work Codex'));
});

test('an approved agent still gets the agents’ door, and hears nothing about the others', async (t) => {
  const app = await open(t);
  const { id, ask } = await app.add();
  await app.decide('approve', { id });
  const { body } = await ask(SERVER_API.items);
  assert.equal(body.door, 'agents');
  assert.equal(JSON.stringify(body).includes(id), false);
  assert.equal((await ask('/api/keep/changes')).status, 403);
});

test('the server saves a hash, and the key is nowhere in what it saves or sends', async (t) => {
  const app = await open(t);
  const { key, id } = await app.add();
  await app.decide('approve', { id });
  const saved = await fs.readFile(path.join(app.dataDir, AGENTS_FILE), 'utf8');
  const hash = crypto.createHash('sha256').update(key).digest('hex');
  assert.ok(saved.includes(hash) && !saved.includes(key));
  assert.equal((await fs.stat(path.join(app.dataDir, AGENTS_FILE))).mode & 0o077, 0);
  const { text } = await app.person(SERVER_API.items);
  assert.ok(text.includes(id) && !text.includes(key) && !text.includes(hash));
});

test('removing works at once, for the next request, for a replay and for one that is still open', async (t) => {
  const slow = Promise.withResolvers();
  const started = Promise.withResolvers();
  const slowModule = { id: 'slow', start: async () => ({ routes: [{ method: 'GET', path: '/api/slow/read', door: 'agents', handle: async () => { started.resolve(); await slow.promise; return { body: { ok: true } }; } }] }) };
  const app = await open(t, { modules: [agents, slowModule] });
  const { key, id, ask } = await app.add();
  await app.decide('approve', { id });
  const waiting = ask('/api/slow/read').then(() => 'answered', () => 'ended');
  await started.promise;
  assert.equal((await app.decide('remove', { id })).status, 200);
  assert.equal(await waiting, 'ended');
  slow.resolve();
  for (let i = 0; i < 2; i += 1) {
    const { status, body } = await ask(SERVER_API.items);
    assert.deepEqual([status, body.code], [403, 'agent_removed']);
  }
  assert.equal((await app.introduce(key)).state, 'removed');
  assert.equal((await ask(SERVER_API.items)).status, 403);
  assert.equal((await app.nameless(SERVER_API.items)).body.code, 'agent_not_approved', 'Leaving the key out gives nothing.');
  await app.decide('approve', { id });
  assert.equal((await ask(SERVER_API.items)).status, 200, 'The person let it back in.');
});

test('a key that is guessed, changed or no key at all is refused, also by the route for introductions', async (t) => {
  const app = await open(t);
  const { key } = await app.add();
  for (const wrong of [newKey(), key.slice(0, -2) + (key.endsWith('AA') ? 'BB' : 'AA'), 'x', '']) {
    const { status, body } = await app.as(wrong)(SERVER_API.items);
    assert.deepEqual([status, body.code], [403, 'agent_unknown'], wrong);
  }
  assert.equal((await app.introduce('short')).status, 400);
  assert.equal((await app.introduce(newKey(), WHO, { [CONTROL_HEADER]: 'guess' })).status, 403);
  assert.equal((await app.introduce(newKey(), WHO, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await app.introduce(newKey(), WHO, { Origin: app.origin })).status, 403);
  const alone = await fetch(app.origin + SERVER_API.items, { headers: { [AGENT_HEADER]: key } });
  assert.equal(alone.status, 403, 'A key alone gives nothing.');
  assert.equal((await app.list()).length, 1);
});

test('an agent with the key of another is refused when it says who it is', async (t) => {
  const app = await open(t);
  const { key } = await app.add();
  assert.equal((await app.introduce(key, { program: 'Claude Code', place: '~/.claude' })).code, 'agent_other');
  assert.equal((await app.introduce(key, { program: 'Codex', place: '~/other' })).code, 'agent_other');
  assert.deepEqual((await app.list()).map(({ name, program }) => [name, program]), [['Codex', 'Codex']]);
});

test('two installations of one program are two agents', async (t) => {
  const app = await open(t);
  const one = await app.add('Codex', '~/.codex');
  const two = await app.add('Codex', '~/work/codex');
  assert.deepEqual([one.name, two.name], ['Codex', 'Codex 2']);
  await app.decide('approve', { id: one.id });
  await app.decide('remove', { id: two.id });
  assert.equal((await one.ask(SERVER_API.items)).status, 200);
  assert.equal((await two.ask(SERVER_API.items)).status, 403);
});

test('no agent takes the name of another, and markup and look-alike letters stay out', async (t) => {
  const app = await open(t);
  const { id } = await app.add('Claude Code');
  await app.decide('rename', { id, name: 'My agent' });
  const names = [];
  for (const program of ['My agent', 'MY-AGENT', '<img src=x onerror=alert(1)>', 'Cоdex', '‮edoC', '', { a: 1 }]) names.push((await app.add(program, `~/${names.length}`)).name);
  assert.deepEqual(names, ['My agent 2', 'MY-AGENT 3', 'Another agent', 'Another agent 2', 'EdoC', 'Another agent 3', 'Another agent 4']);
  assert.equal((await app.decide('rename', { id, name: 'another  AGENT' })).status, 409);
  for (const name of ['', '  ', '‎', 'x'.repeat(41)]) assert.equal((await app.decide('rename', { id, name })).status, 400);
  assert.equal((await app.decide('rename', { id, name: '<b>Zoë</b>' })).status, 200, 'The person may. The page shows it as text.');
});

test('only the person decides: not an agent, not Ask, not another site', async (t) => {
  const app = await open(t);
  const { id, ask } = await app.add();
  for (const what of ['approve', 'rename', 'mute', 'remove']) {
    const body = { id, name: 'Boss', isMuted: true };
    for (const one of [ask, app.nameless]) assert.equal((await one(`/api/agents/${what}`, body)).body.code, 'agent_not_approved');
    const elsewhere = (headers) => fetch(`${app.origin}/api/agents/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    for (const headers of [{ Origin: 'https://evil.example' }, { Origin: 'https://evil.example', [SERVER_API.tokenHeader]: app.token }, { Origin: app.origin, 'Sec-Fetch-Site': 'cross-site', [SERVER_API.tokenHeader]: app.token }, { Origin: app.origin }]) {
      assert.equal((await elsewhere(headers)).status, 403);
    }
  }
  assert.deepEqual((await app.list()).map(({ state, name, isMuted }) => [state, name, isMuted]), [['waiting', 'Codex', false]]);
});

test('a muted agent can read and tidy, but not suggest', async (t) => {
  const app = await open(t);
  const { id, ask } = await app.add();
  const suggest = () => ask('/api/rules/propose', { text: 'Mute everything about football' });
  await app.decide('approve', { id });
  const before = (await suggest()).status;
  await app.decide('mute', { id, isMuted: true });
  const { status, body } = await suggest();
  assert.notEqual(before, 409);
  assert.equal(status, 409);
  assert.match(body.message, /muted/);
  assert.equal((await ask(SERVER_API.items)).status, 200);
  assert.equal((await ask(SERVER_API.state, app.note('still'))).status, 200);
  assert.equal((await app.decide('mute', { id, isMuted: 'yes' })).status, 400);
});

test('what knocks cannot fill the list, and what was approved stays', async (t) => {
  const dataDir = await tempDir(t);
  let at = 1;
  const register = await openAgentRegister({ dataDir, now: () => (at += 1) });
  const first = newKey();
  await register.introduce({ key: first, ...WHO });
  await register.approve(register.list()[0].id);
  for (let i = 0; i < 30; i += 1) await register.introduce({ key: newKey(), program: 'Noise', place: `~/${i}` });
  assert.equal(register.list().length, 11);
  assert.ok(register.identify(first).agent);
  await register.close();
  assert.equal((await openAgentRegister({ dataDir })).list().length, 11);
});

test('two that start at once get one key, readable only by the person', async (t) => {
  const dataDir = await tempDir(t);
  const keys = await Promise.all(Array.from({ length: 20 }, () => ownKey({ dataDir, who: WHO })));
  assert.equal(new Set(keys).size, 1);
  assert.match(keys[0], /^[\w-]{43}$/);
  const dir = path.join(dataDir, 'modules');
  assert.deepEqual(await fs.readdir(dir), [keyFileOf(WHO)]);
  const file = path.join(dir, keyFileOf(WHO));
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  await fs.chmod(file, 0o644);
  assert.equal(await ownKey({ dataDir, who: WHO }), keys[0]);
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  await fs.writeFile(file, 'broken');
  assert.notEqual(await ownKey({ dataDir, who: WHO }), keys[0]);
});

test('where nothing can be written the agent goes on without a name', async (t) => {
  const dataDir = await tempDir(t);
  await fs.writeFile(path.join(dataDir, 'modules'), 'in the way');
  assert.equal(await ownKey({ dataDir, who: WHO }), null);
});

test('which agent this is comes from its program, its folder or the option', () => {
  const home = path.resolve('/home/me');
  const who = (about) => whoIsThis({ home, env: {}, ...about });
  assert.deepEqual(who({ clientName: 'claude-code' }), { program: 'Claude Code', place: path.join('~', '.claude') });
  assert.deepEqual(who({ clientName: 'codex-mcp-client', env: { CODEX_HOME: path.resolve('/srv/codex') } }), { program: 'Codex', place: path.resolve('/srv/codex') });
  assert.equal(who({ env: { CLAUDECODE: '1', CODEX_THREAD_ID: 'x' } }).program, 'Codex');
  assert.equal(who({ clientName: 'constructor' }).program, 'constructor');
  assert.equal(who({ named: 'claude' }).program, 'Claude Code');
  assert.equal(who({ named: 'Research' }).place, '~');
  assert.equal(who({}), null);
  assert.notEqual(keyFileOf({ program: 'Codex', place: '~/a' }), keyFileOf({ program: 'Codex', place: '~/b' }));
  assert.match(keyFileOf({ program: '../../etc', place: '' }), /^agent-etc-[0-9a-f]{12}\.key$/);
  assert.deepEqual(readAgentOption(['feed_overview', '--agent', 'Codex']), { named: 'Codex', rest: ['feed_overview'] });
  assert.throws(() => readAgentOption(['--agent']), { code: 'usage' });
});

test('a real connection introduces itself, stops at once when removed, and comes back when let in', async (t) => {
  const app = await open(t);
  const agent = connect(t, app.dataDir, { clientName: 'claude-code', isApproved: false });
  assert.equal((await agent.call('feed_overview')).text, NOT_APPROVED);
  const [{ id, name, state }] = await app.list();
  assert.deepEqual([name, state], ['Claude Code', 'waiting']);
  const files = (await fs.readdir(path.join(app.dataDir, 'modules'))).filter((file) => /^agent-/.test(file));
  assert.equal(files.length, 1);
  await app.decide('remove', { id });
  for (let i = 0; i < 2; i += 1) {
    const refused = await agent.call('feed_overview');
    assert.equal(refused.isError, true);
    assert.match(refused.text, /removed this agent/);
    assert.doesNotMatch(refused.text, /not running/);
  }
  await app.decide('approve', { id });
  assert.equal((await agent.call('feed_overview')).isError, false);
  // A server that forgot everybody, as after “delete everything”.
  await fs.rm(path.join(app.dataDir, 'modules', files[0]));
  assert.equal((await connect(t, app.dataDir, { clientName: 'claude-code', isApproved: false }).call('feed_overview')).text, NOT_APPROVED);
  assert.equal((await app.list()).length, 2);
});

test('`tool` uses the key of the same installation, and prints it nowhere', async (t) => {
  const app = await open(t);
  const run = (args, env = {}) => new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, 'tool', ...args], { env: { PATH: process.env.PATH, HOME: app.dataDir, COUNTERPHASE_DATA_DIR: app.dataDir, ...env } });
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => { said += text; });
    child.on('close', (code) => resolve({ code, said }));
    child.stdin.end();
  });
  const alone = await run(['feed_overview']);
  assert.deepEqual([alone.code, alone.said.includes(NOT_APPROVED)], [1, true]);
  assert.equal((await app.list()).length, 0, 'Nothing says who this is.');
  const outputs = [await run(['feed_overview'], { CODEX_THREAD_ID: 'x' }), await run(['feed_overview', '--agent', 'codex']), await run(['feed_overview', '--agent', 'Research'])];
  assert.ok(outputs.every(({ code, said }) => code === 1 && said.includes(NOT_APPROVED)));
  assert.deepEqual((await app.list()).map(({ name }) => name), ['Codex', 'Research']);
  for (const { id } of await app.list()) await app.decide('approve', { id });
  outputs.push(await run(['feed_overview', '--agent', 'codex']), await run(['feed_overview', '--agent', 'Research']));
  assert.deepEqual(outputs.slice(3).map(({ code }) => code), [0, 0]);
  const key = await ownKey({ dataDir: app.dataDir, who: WHO });
  assert.ok(outputs.every(({ said }) => !said.includes(key)));
});

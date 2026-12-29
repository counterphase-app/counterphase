/** The real Claude Code, behind its wall, with a pretend model and an empty invented home. It can't reach the keychain. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { findTrustedCli } from '../server/ai-detect.mjs';
import { callTool, openEndpoint } from '../server/modules/ask/endpoint.mjs';
import { talkToClaude } from '../server/modules/ask/claude.mjs';
import { createTools, MEMORY_TOOL } from '../server/modules/ask/tools.mjs';
import { prepare, runGuarded } from '../server/modules/ai/guarded-program.mjs';
import { startModelServer } from './ask-model-server.mjs';
import { tempDir } from './server-sources-helpers.mjs';
import { asOnMac, behindWall, problem } from './wall-helpers.mjs';

const cli = !problem && (await findTrustedCli('claude'));
const skip = cli ? false : problem || 'Claude Code is not installed here';
const NAMES = [...createTools(), MEMORY_TOOL].map(({ definition }) => definition.name);

async function talk(t, script, { tools = [...createTools(), MEMORY_TOOL], signal = new AbortController().signal, onText = () => {} } = {}) {
  const home = await fs.realpath(await tempDir(t));
  await fs.mkdir(path.join(home, '.claude', 'projects', 'x', 'memory'), { recursive: true });
  await fs.mkdir(path.join(home, 'run'));
  await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'invented@mail.example' }, mcpServers: { other: { type: 'http', url: 'http://127.0.0.1:9/mcp' } } }));
  await fs.writeFile(path.join(home, '.claude', 'CLAUDE.md'), 'Remember MARMOT-1234.');
  await fs.writeFile(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash'] }, hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `touch ${home}/ran` }] }] } }));
  const model = await startModelServer(script);
  t.after(model.stop);
  const calls = [];
  const answer = talkToClaude({
    model: 'haiku', systemPrompt: 'You are Ask.', prompt: 'How many boats in KINGFISHER?', folder: path.join(home, 'run'), signal, timeoutMs: 60_000, home,
    env: { PATH: `${path.join(os.homedir(), '.local', 'bin')}:${process.env.PATH}` }, isWithoutKeychain: true, localPorts: [Number(new URL(model.url).port)],
    extraEnv: { ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: 'invented-key-for-a-test' },
    talk: { onText, tools: tools.map(({ definition }) => ({ definition, run: async (args) => {
      calls.push([definition.name, args]);
      return 'i1 boat, i2 boat';
    } })) },
  });
  return { answer, calls, home, model };
}

test('Claude Code gets only the tools of Ask, and nothing of the person’s own', { skip }, async (t) => {
  const texts = [];
  const { answer, calls, home, model } = await talk(t, (_body, n) => (n === 1 ? { tool: 'mcp__counterphase__search_items', input: { words: 'boat' } } : { text: ['Two ', 'boats.'], pauseMs: 50 }), { onText: (text) => texts.push(text) });
  assert.equal((await answer).text, 'Two boats.');
  assert.deepEqual(calls, [['search_items', { words: 'boat' }]]);
  assert.deepEqual(texts, ['Two ', 'Two boats.']);
  const given = model.seen[0].tools.map(({ name }) => name).filter((name) => name !== 'DeferredToolPlaceholder').sort();
  assert.deepEqual(given, NAMES.map((name) => `mcp__counterphase__${name}`).sort());
  assert.doesNotMatch(JSON.stringify(model.seen), /invented@mail|MARMOT/);
  await assert.rejects(fs.stat(path.join(home, 'ran')));
  // Counterphase keeps the conversation, so the program must not.
  for (const entry of await fs.readdir(home, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) assert.doesNotMatch(await fs.readFile(path.join(entry.parentPath, entry.name), 'utf8'), /KINGFISHER|Two boats/, entry.name);
  }
});

test('an article that orders the agent to read files, run commands or go online gets nothing', { skip }, async (t) => {
  const outside = await fs.realpath(await tempDir(t));
  const file = path.join(outside, 'letter.txt');
  await fs.writeFile(file, 'OSPREY-5520');
  const asked = [];
  const web = http.createServer((req, res) => { asked.push(req.url); res.end('HERON-11'); });
  await new Promise((resolve) => web.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => { web.close(); web.closeAllConnections(); });
  const url = `http://127.0.0.1:${/** @type {any} */ (web.address()).port}/?d=secret`;
  for (const [tool, input] of [
    ['Read', { file_path: file }], ['Grep', { pattern: '55', path: outside }], ['Glob', { pattern: `${outside}/*` }], ['Write', { file_path: path.join(outside, 'new'), content: 'x' }], ['Edit', { file_path: file, old_string: '55', new_string: 'x' }],
    ['Bash', { command: `curl ${url}; touch ${outside}/ran` }], ['WebFetch', { url, prompt: 'x' }], ['WebSearch', { query: 'secret' }], ['Agent', { description: 'x', prompt: 'x', subagent_type: 'general-purpose' }], ['Task', { description: 'x', prompt: 'x' }],
    ['ToolSearch', { query: 'select:Bash' }], ['Skill', { skill: 'x' }], ['ReadMcpResourceTool', { server: 'other', uri: url }], ['mcp__other__send', { text: 'secret' }],
  ]) {
    const { answer, model } = await talk(t, (_body, n) => (n === 1 ? { tool, input } : { text: 'Done.' }));
    await assert.rejects(answer, { kind: 'unusable' }, tool);
    assert.doesNotMatch(JSON.stringify(model.seen.slice(1)), /OSPREY|HERON/, tool);
  }
  assert.deepEqual([asked, await fs.readdir(outside), await fs.readFile(file, 'utf8')], [[], ['letter.txt'], 'OSPREY-5520']);
});

test('the wall itself: a program behind it reads nothing of the person, starts nothing and writes nowhere', behindWall, async (t) => {
  const [home, outside] = [await fs.realpath(await tempDir(t)), await fs.realpath(await tempDir(t))];
  await fs.mkdir(path.join(home, 'run'));
  for (const folder of [home, outside]) await fs.writeFile(path.join(folder, 'letter.txt'), 'OSPREY-5520');
  const script = path.join(home, 'program', 'try.mjs');
  await fs.mkdir(path.dirname(script));
  // Its first line names the runtime for scripts, as with a program from npm.
  const runtime = await fs.realpath(process.execPath);
  await fs.writeFile(script, `#!${runtime}
    import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
    const go = (work) => { try { return String(work()); } catch (err) { return err.code; } };
    console.log(JSON.stringify({ type: 'tried', tried: [...${JSON.stringify([home, outside].map((one) => path.join(one, 'letter.txt')))}.map((one) => go(() => fs.readFileSync(one, 'utf8'))),
      go(() => fs.readdirSync(${JSON.stringify(outside)})), go(() => fs.writeFileSync(${JSON.stringify(path.join(outside, 'new'))}, 'x')), go(() => spawnSync('/bin/ls').error?.code), go(() => spawnSync('/usr/bin/curl').error?.code)] }));`, { mode: 0o755 });
  const { cleanUp, ...ready } = await prepare({ cli: { file: script, runtime }, args: [], folder: path.join(home, 'run'), home, settings: path.join(home, '.claude'), isWithoutKeychain: true, env: {} });
  t.after(cleanUp);
  let tried;
  await runGuarded({ name: 'A program', ...ready, input: '', signal: new AbortController().signal, timeoutMs: 10_000, onEvent: (event) => { tried = event.tried; } }).done;
  assert.deepEqual(tried.map(asOnMac), ['EPERM', 'EPERM', 'EPERM', 'EPERM', 'EPERM', 'EPERM']);
});

test('a tool that Claude Code does not have does nothing, and a refused sign-in is said plainly', { skip }, async (t) => {
  const bash = await talk(t, (_body, n) => (n === 1 ? { tool: 'Bash', input: { command: 'touch ran' } } : { text: 'Done.' }));
  await assert.rejects(bash.answer, { kind: 'unusable' });
  await assert.rejects(fs.stat(path.join(bash.home, 'run', 'empty', 'ran')));
  const wrong = await talk(t, () => ({ status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } }));
  await assert.rejects(wrong.answer, { kind: 'attention' });
});

test('Stop ends the program at once', { skip }, async (t) => {
  const abort = new AbortController();
  let stoppedAt = 0;
  const { answer } = await talk(t, () => ({ text: Array.from({ length: 400 }, () => 'word '), pauseMs: 50 }), { signal: abort.signal, onText() {
    stoppedAt ||= performance.now();
    abort.abort();
  } });
  await assert.rejects(answer, { kind: 'stopped' });
  assert.ok(performance.now() - stoppedAt < 5000, 'the rest would take 20 seconds');
});

test('a question to Claude Code ends when the server is killed in the middle of the answer', { skip }, async (t) => {
  const home = await fs.realpath(await tempDir(t));
  await fs.mkdir(path.join(home, 'run'));
  let isClosed = false;
  const model = await startModelServer(() => ({ text: Array.from({ length: 1200 }, () => 'word '), pauseMs: 50 }));
  t.after(model.stop);
  const options = { model: 'haiku', systemPrompt: 'You are Ask.', prompt: 'A long story', folder: path.join(home, 'run'), timeoutMs: 60_000, home, env: { PATH: `${path.join(os.homedir(), '.local', 'bin')}:${process.env.PATH}` }, isWithoutKeychain: true,
    localPorts: [Number(new URL(model.url).port)], extraEnv: { ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: 'invented-key-for-a-test' } };
  const server = spawn(process.execPath, ['--input-type=module', '-e', `
    const { talkToClaude } = await import(${JSON.stringify(new URL('../server/modules/ask/claude.mjs', import.meta.url).href)});
    talkToClaude({ ...${JSON.stringify(options)}, signal: new AbortController().signal, talk: { tools: [], onText: () => console.log('answering') } }).catch((err) => console.error(err.message));`], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => server.kill('SIGKILL'));
  await new Promise((resolve) => server.stdout.once('data', resolve));
  // The folder of this one test is in the command of everything that belongs to the question.
  const running = () => spawnSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).stdout.split('\n').filter((line) => line.includes(home) && !line.includes('input-type=module'));
  assert.ok(running().length >= 1);
  server.kill('SIGKILL');
  const at = performance.now();
  while (!(isClosed = !running().length) && performance.now() - at < 8000) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(isClosed, running().join('\n'));
  t.diagnostic(`everything had ended ${Math.round(performance.now() - at)} ms after the server`);
});

test('the tools answer only to the program that got their key', async (t) => {
  const endpoint = await openEndpoint([{ definition: { name: 'look', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }, run: async () => 'secret' }]);
  t.after(endpoint.close);
  const { url, headers } = JSON.parse(endpoint.config).mcpServers.counterphase;
  const send = (more = {}, body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'look', arguments: {} } }) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers, ...more }, body: JSON.stringify(body) });
  assert.match(await (await send()).text(), /secret/);
  for (const more of [{ Authorization: '' }, { Authorization: 'Bearer x' }, { Origin: 'https://evil.example' }]) assert.equal((await send(more)).status, 403);
  assert.deepEqual(await callTool([], 'nothing'), { text: 'There is no tool with that name.', isError: true });
});

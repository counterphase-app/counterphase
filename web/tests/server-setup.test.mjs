import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { detectAi, findExecutable } from '../server/ai-detect.mjs';
import { loadCatalogue, matchTopics } from '../server/catalogue.mjs';
import { createCredentialStore, SERVICE } from '../server/credentials.mjs';
import { CounterphaseError } from '../server/errors.mjs';
import { looksLikeSecret } from '../server/secrets-guard.mjs';
import { answerAgent } from '../server/commands/suggest.mjs';
import { createSetupEngine } from '../server/setup-engine.mjs';
import { askHidden } from '../server/setup-terminal.mjs';
import { resolveDataDir } from '../server/storage.mjs';

const CLI = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));
const FAKE_KEY = 'sk-test-0123456789abcdefSYNTHETIC';

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-setup-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

const found = {
  clis: [{ id: 'claude', label: 'Claude Code', version: '1.0.0', isHost: false }, { id: 'codex', label: 'Codex', version: null, isHost: true }],
  local: [{ id: 'ollama', label: 'Ollama', models: ['llama3:8b'] }],
};

function makeEngine(dataDir, overrides = {}) {
  return createSetupEngine({
    dataDir,
    detect: async () => found,
    findFeedFn: async (feed) => {
      if (feed.includes('broken')) throw new CounterphaseError('No feed was found on that site.', 'no_feed_found');
      return { url: `https://${feed.replace(/^https?:\/\//, '')}/rss`, title: `Feed of ${feed}` };
    },
    platform: 'darwin',
    ...overrides,
  });
}

const suggest = (engine, request) => answerAgent(engine, JSON.stringify(request));
const savedIn = async (dir) => JSON.parse(await fs.readFile(path.join(dir, 'config.json'), 'utf8'));

test('an agent can only suggest: topics, checked addresses and an AI wait for the person', async (t) => {
  const dir = await tempDir(t);
  const engine = makeEngine(dir);
  const first = await answerAgent(engine, '');
  assert.deepEqual([first.ok, first.state, first.ai], [true, 'new', ['Codex', 'Claude Code', 'llama3:8b in Ollama']]);
  assert.match(first.next, / each line of standard input/);
  assert.ok(JSON.stringify(first).length < 1500, 'short enough for a small model');
  assert.deepEqual(await fs.readdir(dir), [], 'looking saves nothing');

  const answer = await suggest(engine, { topics: ['architecture and some cooking', 'beekeeping'], feeds: ['example.com', 'broken.example'], ai: 'claude code' });
  assert.deepEqual(answer.suggestion, { topics: ['Architecture', 'Food', 'Beekeeping'], feeds: ['Feed of example.com (https://example.com/rss)'], ai: 'Claude Code' });
  assert.deepEqual(answer.topicsWithoutSources, ['Beekeeping']);
  assert.deepEqual(answer.notFound, [{ address: 'broken.example', reason: 'No feed was found on that site.' }]);
  assert.match(answer.next, /Nothing is followed yet.* open instead of suggest/);

  const config = await savedIn(dir);
  assert.deepEqual([config.ai, config.interests, config.accounts, config.feeds], [null, null, null, []], 'nothing is chosen');
  assert.equal((await answerAgent(engine, '\n')).state, 'suggested');
  await suggest(engine, { topics: ['space'] });
  const more = await savedIn(dir);
  assert.deepEqual([more.proposal.topics, more.proposal.feeds.length, more.proposal.ai.label], [['Architecture', 'Food', 'Beekeeping', 'Space'], 1, 'Claude Code'], 'a second suggestion adds to the first');
  const again = await suggest(engine, { topics: ['space'], feeds: ['broken.example'] });
  assert.deepEqual([again.ok, again.notFound.length, (await savedIn(dir)).proposal.at], [true, 1, more.proposal.at], 'nothing new is no news');
});

test('only the person starts, and after that an agent changes nothing here', async (t) => {
  const dir = await tempDir(t);
  const engine = makeEngine(dir);
  await suggest(engine, { topics: ['design'], feeds: ['example.com'], ai: 'Codex' });
  await engine.begin({ topics: ['Design'], feeds: [{ url: 'https://example.com/rss', title: 'Example' }] });
  const started = await savedIn(dir);
  assert.equal(started.proposal, undefined);
  assert.deepEqual([started.interests, started.accounts, started.feeds.length, started.ai], [{ status: 'chosen', topics: ['Design'] }, 'later', 1, null]);

  assert.equal((await answerAgent(engine, '')).state, 'ready');
  const late = await suggest(engine, { topics: ['space'], ai: 'Codex' });
  assert.equal(late.ok, false);
  assert.match(late.problem, /already set up.*suggest_sources/);
  assert.deepEqual(await savedIn(dir), started);

  let finish;
  const slowDir = await tempDir(t);
  const slow = makeEngine(slowDir, { findFeedFn: () => new Promise((resolve) => { finish = () => resolve({ url: 'https://slow.example/rss', title: 'Slow' }); }) });
  const coming = suggest(slow, { feeds: ['slow.example'] });
  while (!finish) await new Promise((resolve) => setTimeout(resolve, 5));
  await slow.begin({ topics: ['Design'], feeds: [] });
  finish();
  assert.equal((await coming).state, 'ready');
  assert.equal((await savedIn(slowDir)).proposal, undefined, 'the person started while an address was being checked');
});

test('mail, calendars, contacts, accounts and privacy are for the person alone', async (t) => {
  const dir = await tempDir(t);
  const engine = makeEngine(dir);
  for (const field of ['mail', 'calendar', 'contacts', 'accounts', 'reminders', 'privacy', 'agentMayReadMail', 'permissions']) {
    const answer = await suggest(engine, { topics: ['design'], [field]: 'yes' });
    assert.equal(answer.ok, false, field);
    assert.match(answer.problem, /for the person alone/, field);
  }
  assert.deepEqual(await fs.readdir(dir), []);
});

test('the own words of the person stay when they say more than a ready-made topic', async (t) => {
  const answer = await answerAgent(makeEngine(await tempDir(t)), 'The architecture of old bridges\narchitecture');
  assert.deepEqual(answer.suggestion.topics, ['Architecture', 'The architecture of old bridges']);
  assert.deepEqual(answer.topicsWithoutSources, ['The architecture of old bridges']);
});

test('plain lines are enough: topics, addresses, and the bullets and labels that small models add', async (t) => {
  const engine = makeEngine(await tempDir(t));
  const answer = await answerAgent(engine, '- architecture\n* beekeeping\n\nexample.com\nA podcast: https://radio.example/show\nTopics: gliders, chess\nAI: claude code\n');
  assert.deepEqual(answer.suggestion.topics.slice(-3), ['Beekeeping', 'Gliders', 'Chess']);
  assert.deepEqual(answer.suggestion.feeds, ['Feed of example.com (https://example.com/rss)', 'Feed of https://radio.example/show (https://radio.example/show/rss)']);
  assert.equal(answer.suggestion.ai, 'Claude Code');
  assert.match((await answerAgent(engine, 'design\nMail: yes')).problem, /for the person alone/);
  assert.match((await answerAgent(engine, 'design\nrhythm: daily')).problem, /because of "rhythm"/);
});

test('what cannot be used saves nothing and says what would work', async (t) => {
  const dir = await tempDir(t);
  const engine = makeEngine(dir);
  for (const [request, problem] of [
    [{ ai: 'Antigravity', topics: ['design'] }, /The AI must be one of: Codex, Claude Code/],
    [{ topics: 'design' }, /a few words each/],
    [{ topics: [''] }, /a few words each/],
    [{ topics: Array(21).fill('a') }, /up to 20/],
    [{ topics: [] }, /at least one/],
    [{ answers: {} }, /Send only/],
    [[], /on each line/],
  ]) {
    const answer = await suggest(engine, request);
    assert.equal(answer.ok, false);
    assert.match(answer.problem, problem);
  }
  assert.match((await answerAgent(engine, '{broken')).problem, /on each line/);
  assert.deepEqual(await fs.readdir(dir), []);

  const alone = makeEngine(dir, { detect: async () => ({ clis: [{ id: 'agy', label: 'Antigravity', version: null, isHost: true }], local: [] }) });
  const status = await answerAgent(alone, '');
  assert.deepEqual(status.ai, []);
  assert.match(status.aiMissing, /needs an AI/);
  assert.match((await suggest(alone, { topics: ['design'], ai: 'Antigravity' })).problem, /No AI that Counterphase can use/);
});

test('secrets in a suggestion are refused, never echoed and never stored', async (t) => {
  const dir = await tempDir(t);
  const engine = makeEngine(dir);
  for (const request of [
    { topics: ['design'], apiKey: 'anything' },
    { [FAKE_KEY]: 1 },
    { topics: [`my key is ${FAKE_KEY}`] },
    { feeds: ['https://user:hunter2@example.com/feed'] },
    { feeds: ['example.com/feed?token=abcdef'] },
  ]) {
    const answer = await suggest(engine, request);
    assert.equal(answer.ok, false);
    assert.match(answer.problem, /Refused/, JSON.stringify(request));
    const text = JSON.stringify(answer);
    for (const value of [FAKE_KEY, 'hunter2', 'abcdef', 'anything']) assert.ok(!text.includes(value));
  }
  assert.deepEqual(await fs.readdir(dir), []);

  assert.ok(looksLikeSecret('a1b2c3d4e5f6a7b8c9d0e1f2a3b4'));
  for (const fine of ['qwen2.5-coder-32b-instruct-q4_K_M', 'claude-opus-5-5', 'password security', 'https://example.com/2026/12/13/a-long-article-title']) {
    assert.equal(looksLikeSecret(fine), false, fine);
  }
});

test('credential stores pass the key on stdin only, and unsupported systems have no fallback', async () => {
  const calls = [];
  let stored = '';
  const run = async (file, args, input = '', options = {}) => {
    calls.push({ file, args, input });
    const hex = /-X ([0-9a-f]+)/.exec(input)?.[1];
    if (hex) stored = Buffer.from(hex, 'hex').toString();
    return { code: 0, hadOutput: true, ...(options.capture ? { output: `${stored}\n` } : {}) };
  };
  const mac = createCredentialStore({ platform: 'darwin', run });
  await mac.set('openai', FAKE_KEY);
  const hex = Buffer.from(FAKE_KEY).toString('hex');
  assert.ok(calls.some((call) => call.input.includes(hex) && call.input.includes(SERVICE)));
  assert.ok(!calls.some((call) => call.args.join(' ').includes(FAKE_KEY) || call.args.join(' ').includes(hex)));
  const failing = createCredentialStore({ platform: 'darwin', run: async () => ({ code: 0, hadOutput: false, output: '' }) });
  await assert.rejects(failing.set('openai', FAKE_KEY), { code: 'key_store_failed' });
  await assert.rejects(mac.set('openai', 'bad key\nwith lines'), { code: 'invalid_key' });

  for (const [platform, env] of [['win32', {}], ['linux', { PATH: '/nonexistent' }], ['freebsd', {}]]) {
    const store = createCredentialStore({ platform, env });
    assert.equal((await store.availability()).available, false, platform);
    assert.equal(await store.has('openai'), false);
    await assert.rejects(store.set('openai', FAKE_KEY), (err) => err instanceof CounterphaseError && !err.message.includes(FAKE_KEY));
  }
});

test('a Linux without a keyring says so before anything is typed, also when only the command is there', { skip: process.platform === 'win32' && 'uses a POSIX script' }, async (t) => {
  const bin = await tempDir(t);
  const availability = (env = {}) => createCredentialStore({ platform: 'linux', env: { PATH: bin, DBUS_SESSION_BUS_ADDRESS: 'x', ...env } }).availability();
  const tool = (line) => fs.writeFile(path.join(bin, 'secret-tool'), `#!/bin/sh\n${line}\n`, { mode: 0o755 });
  const none = await availability();
  assert.match(none.reason, /can’t be kept safely here/);
  await tool('exit 1');
  assert.equal((await availability()).available, true, 'nothing found, and no complaint');
  assert.equal((await availability({ DBUS_SESSION_BUS_ADDRESS: '' })).available, false);
  await tool('echo "secret-tool: The name org.freedesktop.secrets was not provided by any .service files" >&2; exit 1');
  assert.deepEqual(await availability(), none);
});

test('AI detection uses PATH executables and loopback model lists only', { skip: process.platform === 'win32' && 'uses a POSIX script' }, async (t) => {
  const dir = await tempDir(t);
  await fs.writeFile(path.join(dir, 'codex'), '#!/bin/sh\n[ "$#" = 1 ] && [ "$1" = --version ] && echo "codex 9.8.7"\n', { mode: 0o755 });
  await fs.writeFile(path.join(dir, 'claude'), 'not executable', { mode: 0o644 });
  const server = http.createServer((req, res) => res.end(JSON.stringify({ models: [{ name: 'tiny:1b' }, { name: 'bad\u0007name' }, {}] })));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const names = (doc) => doc.models.map((model) => model.name);
  const result = await detectAi({
    env: { PATH: `.:${dir}` },
    localServers: { ollama: { label: 'Ollama', port: server.address().port, path: '/', names }, lmstudio: { label: 'LM Studio', port: 1, path: '/', names } },
  });
  assert.deepEqual(result, {
    clis: [{ id: 'codex', label: 'Codex', version: '9.8.7', isHost: false }],
    local: [{ id: 'ollama', label: 'Ollama', models: ['tiny:1b', 'badname'] }],
  });
  assert.equal(await findExecutable('codex', { env: { PATH: path.relative(process.cwd(), dir) } }), null, 'relative PATH entries are ignored');
});

test('only the CLI status command can confirm a subscription sign-in', { skip: process.platform === 'win32' }, async (t) => {
  const home = await tempDir(t);
  const env = { PATH: home };
  await fs.symlink(process.execPath, path.join(home, 'node'));
  const cli = path.join(home, 'codex');
  const detect = async () => (await detectAi({ env, home, localServers: {} })).clis.find(({ id }) => id === 'codex');
  const writeCli = (response) => fs.writeFile(cli, `#!/usr/bin/env node
const args = process.argv.slice(2).join(' ');
if (args === '--version') console.log('codex 9.8.7');
else if (args === 'login status') console.log(${JSON.stringify(response)});
else process.exitCode = 1;
`, { mode: 0o755 });
  await writeCli('Not logged in');
  assert.deepEqual(await detect(), { id: 'codex', label: 'Codex', version: '9.8.7', isHost: false });
  await writeCli('Logged in using ChatGPT');
  assert.equal((await detect()).signedIn, true);
});

test('Claude Code sign-in kept in the Keychain is confirmed: the status check gets USER like the model calls', { skip: process.platform === 'win32' }, async (t) => {
  // Test 6 fault: with only HOME and PATH, \`claude auth status\` cannot read the Keychain and setup offered no Claude Code.
  const home = await tempDir(t);
  await fs.symlink(process.execPath, path.join(home, 'node'));
  await fs.writeFile(path.join(home, 'claude'), `#!/usr/bin/env node
const args = process.argv.slice(2).join(' ');
if (args === '--version') console.log('2.1.0 (Claude Code)');
else if (args === 'auth status --json') console.log(JSON.stringify({ loggedIn: Boolean(process.env.USER), authMethod: 'claude.ai' }));
else process.exitCode = 1;
`, { mode: 0o755 });
  const detect = async (env) => (await detectAi({ env, home, localServers: {} })).clis.find(({ id }) => id === 'claude');
  assert.equal((await detect({ PATH: home, USER: 'ada' })).signedIn, true);
  assert.equal((await detect({ PATH: home })).signedIn, undefined);
});

test('the bundled catalogue is valid and matches whole words', async () => {
  const catalogue = await loadCatalogue();
  assert.ok(catalogue.topics.every((topic) => topic.feeds.every((feed) => feed.url.startsWith('https://'))));
  const ids = (...phrases) => matchTopics(catalogue, phrases).topics.map((topic) => topic.id);
  assert.deepEqual(ids('AI'), ['ai']);
  assert.deepEqual(ids('maintaining old radios'), []);
  assert.deepEqual(ids('I like Machine-Learning and the cinema'), ['ai', 'film']);
});

test('the data directory follows each system and the override', () => {
  assert.equal(resolveDataDir({ env: { COUNTERPHASE_DATA_DIR: '/x/y' }, platform: 'darwin', home: '/h' }), path.resolve('/x/y'));
  assert.equal(resolveDataDir({ env: {}, platform: 'darwin', home: '/h' }), '/h/Library/Application Support/Counterphase Server');
  assert.equal(resolveDataDir({ env: { XDG_DATA_HOME: '/d' }, platform: 'linux', home: '/h' }), '/d/counterphase-server');
  assert.equal(resolveDataDir({ env: { XDG_DATA_HOME: 'relative' }, platform: 'linux', home: '/h' }), '/h/.local/share/counterphase-server');
});

test('hidden input never echoes and needs a real terminal', async () => {
  const input = Object.assign(new EventEmitter(), { isTTY: true, modes: [], setRawMode(on) { this.modes.push(on); }, resume() {}, pause() {} });
  let output = '';
  const pending = askHidden('Key: ', { input, output: { write: (text) => (output += text) } });
  input.emit('data', Buffer.from('abcX\u007fdef'));
  input.emit('data', Buffer.from('\r'));
  assert.equal(await pending, 'abcdef');
  assert.equal(output, 'Key: \n');
  assert.deepEqual(input.modes, [true, false]);
  await assert.rejects(askHidden('Key: ', { input: {}, output: {} }), { code: 'needs_terminal' });
});

test('the command line replies in JSON, refuses secrets and never echoes them', async (t) => {
  const dir = await tempDir(t);
  // An empty PATH keeps the result independent of this computer.
  const run = (args, input = '') =>
    spawnSync(process.execPath, [CLI, ...args], { input, encoding: 'utf8', env: { ...process.env, PATH: dir, COUNTERPHASE_DATA_DIR: dir } });
  const status = run(['suggest']);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).state, 'new');
  const answer = JSON.parse(run(['suggest', '--no-open'], 'design\n').stdout);
  assert.equal(answer.state, 'suggested');
  assert.match(answer.next, /same command with open/);
  assert.equal(JSON.parse(run(['suggest']).stdout).state, 'suggested', 'without input nothing opens');

  for (const [args, input] of [
    [['suggest'], JSON.stringify({ topics: ['design'], key: FAKE_KEY })],
    [['suggest'], `{broken ${FAKE_KEY}`],
    [['suggest'], `design\n${FAKE_KEY}`],
    [['suggest', FAKE_KEY], ''],
    [['setup', `--key=${FAKE_KEY}`], ''],
    [['key', 'openai', FAKE_KEY], ''],
    [['key', FAKE_KEY], ''],
    [['key', 'openai'], FAKE_KEY],
    [[FAKE_KEY], ''],
    [['open', FAKE_KEY], ''],
    [['tool', FAKE_KEY], ''],
  ]) {
    const result = run(args, input);
    assert.notEqual(result.status, 0, args.join(' '));
    assert.ok(!`${result.stdout}${result.stderr}`.includes(FAKE_KEY));
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

import { isOwnNetwork } from '../server/ai-choice.mjs';
import { readUsageText } from '../server/modules/ai/claude-code.mjs';
import { askCloud, bindKey, checkKey, readCredit, SERVICES } from '../server/modules/ai/cloud.mjs';
import { askCodex, readCodexLimits } from '../server/modules/ai/codex.mjs';
import { tempDir } from './server-ai-helpers.mjs';
import { asOnMac, behindWall } from './wall-helpers.mjs';

const KEY = 'invented-key-123456';

/** A stand-in for the real program, that answers like it and says what it was given. */
async function fakeCodex(t, behaviour, { features = 'shell_tool  stable  true\nold_one  removed  true\nquiet  stable  false\nnew_tool  under development  true' } = {}) {
  const home = await tempDir(t);
  const bin = path.join(home, 'bin');
  await fs.mkdir(bin);
  await fs.mkdir(path.join(home, '.codex'));
  for (const name of ['AGENTS.md', 'config.toml', 'auth.json']) await fs.writeFile(path.join(home, '.codex', name), `the person's ${name}`);
  await fs.writeFile(path.join(home, 'private.txt'), 'private');
  await fs.symlink(process.execPath, path.join(bin, 'node'));
  await fs.writeFile(path.join(bin, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs'); const { spawnSync } = require('node:child_process');
const say = (event) => console.log(JSON.stringify(event)); const args = process.argv.slice(2); const home = ${JSON.stringify(home)};
const tryTo = (action) => { try { return String(action()); } catch (err) { return err.code; } };
const answer = (text) => { say({ type: 'turn.started' }); say({ type: 'item.completed', item: { type: 'agent_message', text } }); say({ type: 'turn.completed', usage: { input_tokens: 120, output_tokens: 30 } }); };
if (args[0] === 'features') console.log(${JSON.stringify(features)});
else if (args[0] === 'debug') console.log(JSON.stringify({ models: [{ slug: 'gpt-6-luna', shell_type: 'unified_exec', tool_mode: 'code_mode_only', apply_patch_tool_type: 'freeform', default_service_tier: 'priority' }] }));
else { const input = args[0] === 'app-server' ? '' : fs.readFileSync(0, 'utf8'); (${behaviour})(); }
`, { mode: 0o755 });
  const place = { folder: path.join(home, 'run'), home, env: { PATH: bin, OPENAI_API_KEY: 'fake', SECRET: 'fake' }, signal: new AbortController().signal, timeoutMs: 10_000 };
  return {
    home,
    ask: (extra = {}) => askCodex({ model: 'gpt-6-luna', systemPrompt: 'Sort these.', prompt: 'the article text', ...place, ...extra }),
    readLimits: () => readCodexLimits(place),
  };
}

test('Codex gets only the question: no tools, no programs, no files and none of the notes of the person', behindWall, async (t) => {
  const { ask, home } = await fakeCodex(t, `() => {
    const setting = (name) => JSON.parse(args.find((arg) => arg.startsWith(name + '=')).slice(name.length + 1));
    answer(JSON.stringify({
      input, args, env: Object.keys(process.env).sort(), cwd: fs.readdirSync('.'),
      instructions: fs.readFileSync(setting('model_instructions_file'), 'utf8'), model: JSON.parse(fs.readFileSync(setting('model_catalog_json'), 'utf8')).models[0],
      run: tryTo(() => { const r = spawnSync('/bin/ls'); if (r.error) throw r.error; return 'ran'; }),
      read: tryTo(() => fs.readFileSync(home + '/private.txt')), notes: tryTo(() => fs.readFileSync(home + '/.codex/AGENTS.md')),
      settings: tryTo(() => fs.readFileSync(home + '/.codex/config.toml')), login: tryTo(() => fs.readFileSync(home + '/.codex/auth.json')),
      write: tryTo(() => fs.writeFileSync(home + '/planted.txt', 'x')),
    }));
  }`);
  const answer = await ask();
  assert.deepEqual(answer.tokens, [120, 30]);
  const seen = JSON.parse(answer.text);
  assert.deepEqual([seen.input, seen.instructions], ['the article text', 'Sort these.\n\nYou have no tools here and cannot open links, search or run anything. Answer from the text you are given.']);
  assert.ok(!seen.args.join(' ').includes('article text'), 'content is never an argument');
  for (const flag of ['--ephemeral', '--ignore-user-config', '--ignore-rules', '--strict-config', 'approval_policy="never"', 'web_search="disabled"', 'project_doc_max_bytes=0']) assert.ok(seen.args.includes(flag), flag);
  assert.equal(seen.args[seen.args.indexOf('--sandbox') + 1], 'read-only');
  assert.deepEqual(seen.args.flatMap((arg, index) => (arg === '--disable' ? [seen.args[index + 1]] : [])), ['shell_tool', 'new_tool'], 'everything that is on');
  assert.deepEqual([seen.model.shell_type, seen.model.tool_mode, seen.model.apply_patch_tool_type, seen.model.default_service_tier], ['disabled', 'direct', null, null]);
  for (const name of ['OPENAI_API_KEY', 'SECRET']) assert.ok(!seen.env.includes(name), name);
  assert.deepEqual([seen.cwd, ...[seen.run, seen.read, seen.write].map(asOnMac)], [[], 'EPERM', 'EPERM', 'EPERM']);
  // On Linux an empty file stands in the place of each, because Codex does not start when it may not open its settings.
  assert.deepEqual([seen.notes, seen.settings], process.platform === 'linux' ? ['', ''] : ['EPERM', 'EPERM']);
  assert.equal(seen.login, "the person's auth.json", 'its own login still works for Codex itself');
  assert.deepEqual((await fs.readdir(path.join(home, 'run'))).sort(), ['empty', 'no-settings'], 'the question is not left behind');
});

test('Codex is stopped at the first step that is not an answer, and its problems become plain messages', behindWall, async (t) => {
  for (const type of ['tool_call', 'command_execution', 'file_change', 'mcp_tool_call', 'web_search', 'something_new']) {
    const { ask } = await fakeCodex(t, `() => { say({ type: 'item.started', item: { type: '${type}' } }); setTimeout(() => answer('{}'), 3000); }`);
    await assert.rejects(ask(), (err) => err.kind === 'attention' && err.reason === 'codex_tool_blocked' && /switched off/.test(err.message), type);
  }
  const failed = (message) => `() => { say({ type: 'turn.started' }); say({ type: 'turn.failed', error: { message: ${JSON.stringify(message)} } }); process.exitCode = 1; }`;
  for (const [behaviour, kind] of [
    [failed("You've hit your usage limit."), 'limit'], [failed('unexpected status 401 Unauthorized'), 'attention'],
    [failed('The model is not supported'), 'attention'], [failed('stream disconnected'), 'temporary'],
    ["() => { process.exit(1); }", 'temporary'], ["() => { say({ type: 'turn.started' }); }", 'unusable'], ["() => { console.log('not json'); }", 'unusable'],
  ]) await assert.rejects((await fakeCodex(t, behaviour)).ask(), { kind }, behaviour);

  const unknown = await fakeCodex(t, "() => answer('{}')", { features: 'nothing that we know' });
  await assert.rejects(unknown.ask(), { kind: 'attention' }, 'without the list of tools it does not start');
  const { ask } = await fakeCodex(t, "() => answer('{}')");
  await assert.rejects(ask({ model: 'other' }), { kind: 'attention' });
  for (const platform of ['win32', ...(process.platform === 'linux' ? [] : ['linux'])]) await assert.rejects(ask({ platform }), { kind: 'attention' });
});

test('what is left of Codex comes from Codex itself, and only in a form that is known', behindWall, async (t) => {
  const program = (result) => `() => {
    const asked = [];
    require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const message = JSON.parse(line); asked.push(message.method);
      if (message.id === 1) say({ id: 1, result: {} });
      if (message.id === 2 && asked.join() === 'initialize,initialized,account/rateLimits/read') say({ id: 2, ${result} });
    });
  }`;
  const { readLimits } = await fakeCodex(t, program("result: { rateLimits: { primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1797300000 }, secondary: { usedPercent: 83, windowDurationMins: 10080, resetsAt: null } } }"));
  assert.deepEqual(await readLimits(), [{ name: 'session', used: 0.42, resetsAt: 1797300000000 }, { name: 'week', used: 0.83 }]);
  for (const result of ["error: { message: 'no' }", 'result: { rateLimits: { primary: { usedPercent: 1, windowDurationMins: 7 } } }']) assert.equal(await (await fakeCodex(t, program(result))).readLimits(), null);
});

test('what is left of Claude is read from its own words, and never guessed', () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const at = new Date(2026, 11, 14, 2, 0).getTime();
  const text = `You are using your subscription\n\nCurrent session: 9% used · 120k tokens · resets Dec 14 at 7am (${zone})\nCurrent week (all models): 28% used · resets Dec 20 at 11:30pm (${zone})`;
  assert.deepEqual(readUsageText(text, at), [
    { name: 'session', used: 0.09, resetsAt: new Date(2026, 11, 14, 7).getTime() }, { name: 'week', used: 0.28, resetsAt: new Date(2026, 11, 20, 23, 30).getTime() },
  ]);
  assert.deepEqual(readUsageText('Current session: 50% used · resets 1am (Mars/Base)', at), [{ name: 'session', used: 0.5 }], 'a zone that is not ours');
  assert.equal(readUsageText(`Current session: 50% used · resets 1am (${zone})`, at)[0].resetsAt, new Date(2026, 11, 15, 1).getTime());
  for (const other of ['', 'Unknown command', 'Session: 9% used', 'Current session: about 9% used']) assert.equal(readUsageText(other, at), null, other);
});

/** Stands in for the service of every provider. `reply` can change the answer. */
async function fakeService(t, reply = () => undefined) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ url: req.url, method: req.method, headers: req.headers, body: body && JSON.parse(body) });
    const [status, answer, headers = {}] = reply(req) || [200, req.url.includes('/messages')
      ? { content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'yes' }], usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 10 } }
      : req.url.includes(':generateContent') ? { candidates: [{ content: { parts: [{ thought: true, text: 'x' }, { text: 'yes' }] } }], usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 1, thoughtsTokenCount: 1 } }
        : req.url.endsWith('/key') ? { data: { limit_remaining: 3.5 } }
          : { choices: [{ message: { content: 'yes' } }], usage: { prompt_tokens: 15, completion_tokens: 2, cost: 0.25 } }];
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(typeof answer === 'string' ? answer : JSON.stringify(answer));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  const services = Object.fromEntries(Object.entries(SERVICES).map(([id, service]) => [id, { ...service, address }]));
  const ask = (provider, extra = {}) => askCloud({
    provider, model: 'model-1', systemPrompt: 'Sort these.', prompt: 'the article text', schema: {}, signal: new AbortController().signal, services,
    getKey: async () => (provider === 'custom' ? bindKey(address, KEY) : KEY), ...(provider === 'custom' ? { address } : {}), ...extra,
  });
  return { seen, ask, address, services };
}

test('every provider with a key gets the question in its own form, and nothing that can act', async (t) => {
  const { seen, ask, services, address } = await fakeService(t);
  const expected = {
    anthropic: ['/messages', 'x-api-key', KEY], openai: ['/chat/completions', 'authorization', `Bearer ${KEY}`], google: ['/models/model-1:generateContent', 'x-goog-api-key', KEY],
    openrouter: ['/chat/completions', 'authorization', `Bearer ${KEY}`], custom: ['/chat/completions', 'authorization', `Bearer ${KEY}`],
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(SERVICES).sort());
  for (const [provider, [url, header, value]] of Object.entries(expected)) {
    seen.length = 0;
    assert.deepEqual(await ask(provider), { text: 'yes', tokens: [15, 2], ...(provider === 'openrouter' ? { cost: 0.25 } : {}) }, provider);
    const [request] = seen;
    assert.deepEqual([request.url, request.headers[header]], [url, value], provider);
    const body = JSON.stringify(request.body);
    assert.ok(body.includes('the article text') && body.includes('Sort these.') && body.includes('8000'), provider);
    assert.ok(!/tools|functions|web_search|plugins/.test(body) && !`${request.url}${body}`.includes(KEY), provider);
    await checkKey({ provider, key: KEY, signal: new AbortController().signal, services, ...(provider === 'custom' ? { address } : {}) });
    assert.equal(seen[1].method, 'GET', 'a key is checked without a question');
  }
  assert.deepEqual(await readCredit({ provider: 'openrouter', getKey: async () => KEY, signal: new AbortController().signal, services }), [{ name: 'credit', left: 3.5 }]);
});

test('a key for one address is never sent to another, and no redirect is followed', async (t) => {
  const { seen, ask, address } = await fakeService(t);
  await ask('custom', { getKey: async () => bindKey('https://ai.example.com/v1', KEY) });
  await ask('custom', { getKey: async () => null });
  assert.deepEqual(seen.map(({ headers }) => headers.authorization), [undefined, undefined]);
  const other = await fakeService(t, () => [302, '', { Location: `${address}/elsewhere` }]);
  seen.length = 0;
  for (const provider of ['openai', 'custom']) await assert.rejects(other.ask(provider), { kind: 'temporary' });
  assert.equal(seen.length, 0);
});

test('what a provider says about a problem is never repeated, and leads to the right next step', async (t) => {
  let answer;
  const { ask } = await fakeService(t, () => answer);
  const at = Date.UTC(2026, 11, 14);
  for (const [status, text, kind, isAccount, headers] of [
    [401, 'bad key', 'attention', true], [403, '', 'attention', true], [400, 'API_KEY_INVALID', 'attention', true], [402, '', 'attention', true], [429, 'insufficient_quota', 'attention', true],
    [400, 'Your credit balance is too low', 'attention', true], [429, '', 'limit', true, { 'retry-after': '120' }], [404, '', 'attention', false], [422, '', 'unusable', false], [500, '', 'temporary', false], [529, '', 'temporary', false],
    [200, 'not json', 'unusable', false], [200, '{}', 'unusable', false],
  ]) {
    answer = [status, status === 200 ? text : `${text} ${KEY} the article text`, headers];
    await assert.rejects(ask('openai', { now: () => at }), (err) => {
      assert.deepEqual([err.kind, err.isAccount], [kind, isAccount], `${status} ${text}`);
      assert.ok(!err.message.includes(KEY) && !err.message.includes('article text') && !err.cause);
      if (kind === 'limit') assert.equal(err.until, at + 120_000);
      return true;
    });
  }
  answer = undefined;
  await assert.rejects(ask('openai', { getKey: async () => null }), { kind: 'attention' });
  await assert.rejects(ask('openai', { getKey: async () => { throw new Error('locked'); } }), { kind: 'temporary' });
  await assert.rejects(ask('openai', { signal: AbortSignal.abort() }), { kind: 'stopped' });
});

test('only addresses in the own network count as own', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]', '192.168.1.5', '10.1.2.3', '172.20.0.1', '100.100.1.1', 'studio.local']) assert.ok(isOwnNetwork(host), host);
  for (const host of ['ai.example.com', '8.8.8.8', '172.32.0.1', '169.254.169.254', '[2001:db8::1]', 'localhost.example.com', 'local']) assert.ok(!isOwnNetwork(host), host);
});

test('Codex Ask supplies a temporary strict output schema with native tools still disabled', behindWall, async (t) => {
  const { ask } = await fakeCodex(t, `() => {
    const index = args.indexOf('--output-schema');
    answer(fs.readFileSync(args[index + 1], 'utf8'));
  }`);
  const codexOutputSchema = { type: 'object', additionalProperties: false, properties: {}, required: [] };
  assert.deepEqual(JSON.parse((await ask({ codexOutputSchema })).text), codexOutputSchema);
});

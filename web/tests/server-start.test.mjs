/** First use on the server: an agent suggests, only the person starts. Invented sites, no network and no AI. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { NOT_APPROVED } from '../server/agents/current.mjs';
import { createConfigFile } from '../server/config.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { approveByLink } from './approved-agent.mjs';
import { tempDir } from './server-sources-helpers.mjs';
import { CATALOGUE, FOUND, openNew } from './start-helpers.mjs';

const CLI = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));
const CLAUDE = { type: 'cli', cli: 'claude', model: 'default' };
const GARDEN = 'https://garden.example/feed';

test('the person sees the suggestion, starts with their own choice, and can do that once', async (t) => {
  const { person, agent, suggest, dataDir, asked, internet, refresh, titles } = await openNew(t);
  const config = createConfigFile(dataDir);
  assert.equal((await person(SERVER_API.items)).body.modules.start.needed, true);
  await suggest({ topics: ['plants', 'bridges'], feeds: ['bridges.example'], ai: 'Codex' });
  const { body } = await person('/api/start/state');
  assert.deepEqual([body.needed, body.way, body.chosen, body.added, body.ai.cli], [true, 'one', ['Gardens', 'Bridges'], [{ url: 'https://bridges.example/feed', title: 'Bridge Notes', module: 'feeds' }], 'codex']);
  assert.equal(body.topics.length, CATALOGUE.topics.length);
  assert.equal(internet.requests.length, 0, 'looking at a suggestion asks no site');

  for (const [method, route] of [['GET', 'state'], ['POST', 'find'], ['POST', 'newest'], ['POST', 'save'], ['POST', 'take'], ['POST', 'begin'], ['POST', 'import'], ['POST', 'finish'], ['POST', 'again']]) {
    const { status } = await agent(`/api/start/${route}`, method === 'GET' ? undefined : { topics: ['Gardens'], feeds: [GARDEN], ai: CLAUDE, text: 'x' });
    assert.equal(status, 403, `${route} is not for agents`);
  }
  assert.deepEqual((await agent(SERVER_API.items)).body.modules.start, {});
  assert.equal((await config.read()).interests, null);

  const { body: { newest } } = await person('/api/start/newest', { feeds: [GARDEN, 'https://hedge.example/feed', 'https://elsewhere.example/private'] });
  assert.equal(newest[GARDEN][0].title, 'Garden Post number 1');
  assert.equal(newest['https://hedge.example/feed'], null, 'a site that does not answer');
  assert.ok(!internet.requests.some(({ url }) => url.includes('elsewhere')), 'only what the page offers is looked at');

  assert.equal(asked.length, 0, 'no AI before the start');
  const both = await Promise.all([1, 2].map(() => person('/api/start/begin', { topics: ['Gardens', 'Bridges'], feeds: [GARDEN], ai: CLAUDE })));
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409], 'a double click starts once');
  const saved = await config.read();
  assert.deepEqual([saved.interests.topics, saved.feeds, saved.ai, saved.proposal], [['Gardens', 'Bridges'], [{ title: 'Garden Post', url: GARDEN, topic: 'Gardens' }], CLAUDE, undefined]);
  await refresh();
  assert.equal((await titles(person)).length, 3);
  assert.equal((await person('/api/start/state')).body.step, 'sources');
  assert.equal((await person('/api/start/finish', {})).status, 200);
  assert.equal((await person('/api/start/state')).body.needed, false);
  assert.equal((await suggest({ topics: ['trains'] })).ok, false);
  assert.equal((await agent('/api/ai/choices', { use: 'main', choice: CLAUDE })).status, 403);
});

test('the person adds what they typed: a topic by any of its names, an own topic, or an address', async (t) => {
  const { person } = await openNew(t);
  const find = async (text) => (await person('/api/start/find', { text })).body;
  assert.deepEqual((await find('I like plants')).topics, ['Gardens']);
  assert.deepEqual((await find('old lighthouses')).topics, ['Old lighthouses']);
  assert.deepEqual((await find('bridges.example')).source, { url: 'https://bridges.example/', title: 'Bridge Notes', module: 'feeds' });
  for (const [text, problem] of [['nothing.example', /The site|That site/], ['@rowan', /Add the network to that name/], ['https://x.com/rowan', /Set up X/], ['  ', /Type a topic/], ['https://u:p@bridges.example/feed', /private key or password/], ['http://127.0.0.1/feed', /./]]) {
    const { status, body } = await person('/api/start/find', { text });
    assert.ok(status >= 400, text);
    assert.match(body.message, problem);
    assert.doesNotMatch(body.message, /E[A-Z]{5,}/, 'no code of the system');
  }
  const { status, body } = await person('/api/start/begin', { topics: [], feeds: ['https://bridges.example/'], ai: CLAUDE });
  assert.deepEqual([status, body.started], [200, 1]);
});

test('a start that cannot work changes nothing', async (t) => {
  const { person, dataDir } = await openNew(t);
  for (const [body, problem] of [
    [{ topics: ['Gardens'], feeds: [GARDEN] }, /not valid/],
    [{ topics: ['Gardens'], feeds: [GARDEN], ai: CLAUDE, use: { mail: true } }, /not valid/],
    [{ topics: ['Gardens'], feeds: [GARDEN], ai: CLAUDE, agent: 'nobody' }, /did not open this page/],
    [{ topics: ['Gardens'], feeds: ['https://unknown.example/feed'], ai: CLAUDE }, /no longer known/],
    [{ topics: ['Gardens'], feeds: [GARDEN], ai: { type: 'cli', cli: 'agy', model: 'default' } }, /./],
    [{ topics: ['Gardens'], feeds: [GARDEN], ai: { type: 'api', provider: 'openai', model: 'default' } }, /key first/],
    [{ ai: CLAUDE, assistantAi: { type: 'api', provider: 'openai', model: 'default' } }, /key first/],
    [{ ai: CLAUDE, usageLevel: { preset: 'invalid' } }, /not valid/],
    [{ topics: 'Gardens', feeds: [GARDEN], ai: CLAUDE }, /not valid/],
  ]) {
    const answer = await person('/api/start/begin', body);
    assert.ok(answer.status >= 400);
    assert.match(answer.body.message, problem);
  }
  const { interests, feeds, ai } = await createConfigFile(dataDir).read();
  assert.deepEqual([interests, feeds, ai], [null, [], null]);
});

test('someone who already follows something never sees the page of first use', async (t) => {
  const { person } = await openNew(t, { isNew: false, feeds: [{ url: GARDEN, title: 'Garden Post' }] });
  assert.equal((await person(SERVER_API.items)).body.modules.start.needed, false);
  assert.equal((await person('/api/start/begin', { topics: ['Baking'], feeds: [], ai: CLAUDE })).status, 409);
});

test('open starts Counterphase in the background, ends, and gives a new link each time', { skip: process.platform === 'win32' && 'uses process signals' }, async (t) => {
  const dataDir = await tempDir(t);
  const env = { ...process.env, COUNTERPHASE_DATA_DIR: dataDir, COUNTERPHASE_PORT: '0' };
  const run = (...args) => runWith('', ...args);
  const runWith = (input, ...args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { text += chunk; });
    child.stdin.end(input);
    child.once('close', (code) => resolve({ code, text }));
  });
  const link = ({ text }) => /http:\/\/127\.0\.0\.1:\d+\/#cap=[\w-]+/.exec(text)?.[0];
  const before = await run('tool', 'feed_overview');
  assert.deepEqual([before.code, /not running.*open/.test(before.text)], [1, true]);

  const first = await run('open', '--no-open');
  assert.equal(first.code, 0, first.text);
  const { pid } = JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8'));
  t.after(async () => {
    try { process.kill(pid, 'SIGTERM'); } catch { /* Already gone. */ }
    for (let i = 0; i < 100 && spawnSync('kill', ['-0', String(pid)]).status === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  });
  const second = await run('setup', '--no-open');
  assert.ok(link(first) && link(second));
  assert.notEqual(link(first), link(second));
  assert.equal(new URL(link(first)).port, new URL(link(second)).port, 'the same server');
  assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8')).pid, pid);

  const asAgent = ['--agent', 'Test agent'];
  const refused = await run('tool', 'feed_overview', ...asAgent);
  assert.deepEqual([refused.code, refused.text.trim()], [1, NOT_APPROVED]);
  await approveByLink(link(second));
  const overview = await run('tool', 'feed_overview', ...asAgent);
  assert.deepEqual([overview.code, /Active items: 0/.test(overview.text)], [0, true], overview.text);
  const search = await runWith('query: bridges\nkind: podcast\nread: false\nlimit: 5\n', 'tool', 'search_items', ...asAgent);
  assert.equal(search.code, 0, search.text);
  assert.match((await runWith('limit: many', 'tool', 'search_items', ...asAgent)).text, /limit|query/);
  assert.match((await runWith('bridges', 'tool', 'search_items', ...asAgent)).text, /"name: value" on each line/);
  assert.match((await run('tool')).text, /^suggest_sources: /m);
  assert.equal((await run('tool', 'nothing_like_this')).code, 2);
});

test('open says in plain words why it could not start', async (t) => {
  const dataDir = path.join(await tempDir(t), 'a-file');
  await fs.writeFile(dataDir, 'not a folder');
  const { status, stderr } = spawnSync(process.execPath, [CLI, 'open', '--no-open'], { encoding: 'utf8', env: { ...process.env, COUNTERPHASE_DATA_DIR: dataDir, COUNTERPHASE_PORT: '0' } });
  assert.equal(status, 1);
  assert.match(stderr, /could not make its data folder/);
  assert.doesNotMatch(stderr, /\bat .*\.mjs:/);
});

test('in a closed-off area every command says in plain words what to do', { skip: process.platform === 'win32' && 'uses folder rights' }, async (t) => {
  const closed = path.join(await tempDir(t), 'closed');
  await fs.mkdir(closed, { mode: 0o500 });
  for (const dataDir of [closed, path.join(closed, 'data')]) {
    for (const command of ['suggest', 'open']) {
      const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, command], { input: 'design', encoding: 'utf8', env: { ...process.env, COUNTERPHASE_DATA_DIR: dataDir, COUNTERPHASE_PORT: '0' } });
      assert.equal(status, 1, `${command} ${stdout}`);
      assert.match(stdout + stderr, /closed-off area \(sandbox\), it has to run it outside/, command);
      assert.doesNotMatch(stdout + stderr, /EACCES|unexpectedly/, command);
    }
  }
});

test('a suggestion opens the page with it at once, and only the first time', { skip: process.platform !== 'darwin' && 'uses open' }, async (t) => {
  const dir = await tempDir(t);
  const opened = path.join(dir, 'opened.txt');
  await fs.writeFile(path.join(dir, 'open'), `#!/bin/sh\necho "$1" >> '${opened}'\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${dir}:/usr/bin:/bin`, COUNTERPHASE_DATA_DIR: path.join(dir, 'data'), COUNTERPHASE_PORT: '0' };
  const suggest = (input) => JSON.parse(spawnSync(process.execPath, [CLI, 'suggest'], { input, encoding: 'utf8', env }).stdout);
  const first = suggest('design');
  const { pid } = JSON.parse(await fs.readFile(path.join(dir, 'data', 'running.json'), 'utf8'));
  t.after(() => process.kill(pid, 'SIGTERM'));
  assert.deepEqual([first.state, /in the browser/.test(first.next), first.link], ['suggested', true, undefined]);
  assert.deepEqual(suggest('space').suggestion.topics, ['Design', 'Space']);
  // The browser is opened by a detached process, so its line can arrive a moment after the command returns.
  for (let n = 0; n < 50 && !(await fs.readFile(opened, 'utf8').catch(() => '')); n += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.match(await fs.readFile(opened, 'utf8'), /^http:\/\/127\.0\.0\.1:\d+\/#cap=[\w-]+\n$/);
});

test('the AI that the agent itself is, is chosen for the person, unless the agent names another one', async (t) => {
  const hosted = { ...FOUND, clis: FOUND.clis.map((one) => ({ ...one, isHost: one.id === 'codex' })) };
  const suggestedBy = async (request) => {
    const { person, suggest } = await openNew(t, { found: hosted });
    await suggest(request);
    return (await person('/api/start/state')).body.ai;
  };
  assert.equal((await suggestedBy({ topics: ['plants'] })).cli, 'codex');
  assert.equal((await suggestedBy({ topics: ['plants'], ai: 'Claude Code' })).cli, 'claude');
  // Without a mark nothing is chosen, and a program that can't be used is not named.
  const { person, suggest } = await openNew(t, { found: { clis: [{ id: 'agy', label: 'Antigravity', version: '1', isHost: true }], local: [] } });
  await suggest({ topics: ['plants'] });
  assert.equal((await person('/api/start/state')).body.ai, null);
});

test('the question about what was skipped stays until the person answers, and is for the person alone', async (t) => {
  const { person, agent } = await openNew(t);
  const asks = async () => (await person(SERVER_API.items)).body.modules.start.asks;
  await person('/api/start/begin', { topics: ['Gardens'], feeds: [GARDEN], ai: CLAUDE });
  assert.deepEqual(await asks(), [], 'not before the setup is over');
  await person('/api/start/finish', {});
  assert.deepEqual(await asks(), ['mail', 'calendar']);
  assert.equal((await agent('/api/start/accounts-later', {})).status, 403);
  assert.equal((await asks()).length, 2);
  assert.equal((await person('/api/start/accounts-later', {})).status, 200);
  assert.deepEqual(await asks(), []);
});

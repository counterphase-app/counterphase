import test from 'node:test';
import assert from 'node:assert/strict';
import { NOT_APPROVED } from '../server/agents/current.mjs';
import agents from '../server/modules/agents/index.mjs';
import { dayOf } from '../server/modules/ai/limits.mjs';
import { firstThreadBrief } from '../server/modules/start/agent-setup.mjs';
import { run, waitForSetup } from '../server/commands/agent-setup.mjs';
import { openNew } from './start-helpers.mjs';

test('thread and browser share persisted selections and probe only on explicit consent', async (t) => {
  const app = await openNew(t, { webOnly: true, reply: () => ({ text: 'COUNTERPHASE_READY' }) });
  const person = async (route, body) => (await (route.startsWith('agent-') ? app.agent : app.person)(`/api/start/${route}`, body)).body;
  assert.equal((await person('agent-state')).state, 'choose_sources');
  assert.equal(app.asked.length, 0);
  const prepare = { sources: ['mail', 'articles'], host: 'codex', allowIntelligence: true };
  assert.equal((await app.agent('/api/start/agent-prepare', prepare)).status, 400);
  assert.equal(app.asked.length, 0);
  const result = await person('agent-prepare', { ...prepare, confirmed: true });
  assert.equal(result.state, 'waiting_for_browser');
  assert.equal(result.intelligence, 'Codex');
  assert.deepEqual([result.step, result.stepName], ['sources', 'Connect what matters to you'], 'the agent repeats the name the person sees');
  assert.deepEqual(result.waiting, ['mail']);
  assert.deepEqual(app.asked.map(({ prompt }) => prompt), ['Reply with exactly COUNTERPHASE_READY.']);
  const state = await person('state');
  assert.equal(state.step, 'sources');
  assert.equal(state.ai.cli, 'codex');
  assert.equal(state.agentSuggested, true);
  assert.equal(state.use.mail, true);
  assert.equal(state.use.calendar, false);
  assert.deepEqual(await person('agent-prepare', { ...prepare, confirmed: true }), result);
  assert.equal(app.asked.length, 1);
});

test('failed probe leaves intelligence for the person to choose', async (t) => {
  const app = await openNew(t, { webOnly: true, reply: () => ({ text: 'unexpected' }) });
  const { body } = await app.agent('/api/start/agent-prepare', { sources: [], host: 'claude', allowIntelligence: true, confirmed: true });
  assert.equal(body.step, 'welcome');
  assert.equal(body.stepName, 'Welcome');
  assert.equal(body.intelligence, 'unavailable');
});

test('bounded wait follows progress and returns when the Brief is available', async () => {
  const next = ['waiting_for_browser', 'waiting_for_finish', 'waiting_for_items', 'first_brief'];
  const result = await waitForSetup(async () => ({ state: next.shift() }), { interval: 1 });
  assert.equal(result.state, 'first_brief');
  assert.deepEqual(await waitForSetup(async () => ({ state: 'waiting_for_browser' }), { timeout: 0 }),
    { state: 'waiting_for_browser', timedOut: true });
});

test('thread Brief exposes only aggregates of current shared material', () => {
  const listAll = () => new Map([
    ['one', { isHere: true, status: 'active', module: 'mail', title: 'Fixture private identity' }],
    ['two', { isHere: true, status: 'active', module: 'notes', title: 'Fixture private note' }],
    ['three', { isHere: false, status: 'active', module: 'feeds' }],
    ['four', { isHere: true, status: 'dismissed', module: 'feeds' }],
    ['five', { id: 'five', isHere: true, status: 'active', module: 'feeds', title: 'Fixture confidential headline' }],
  ]);
  const brief = firstThreadBrief({ listAll }, { top: ['five'] });
  assert.deepEqual(brief.lines, [
    '1 shared mail message is available.',
    'Your Brief has 1 shared pick.',
    '1 shared feed item is available.',
  ]);
  assert.equal(JSON.stringify(brief).includes('Fixture'), false);
  assert.equal(firstThreadBrief({ listAll: () => new Map() }), null);
});

test('CLI reconnects after a restart, says nothing about the person before approval, and returns real fixture feed counts after it', async (t) => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { fileURLToPath } = await import('node:url');
  const script = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));
  let app = await openNew(t, { webOnly: true, also: [agents] });
  const cli = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath, [script, 'agent-setup', ...args], {
      env: { PATH: process.env.PATH, CODEX_THREAD_ID: 'x', COUNTERPHASE_DATA_DIR: app.dataDir },
    });
    return JSON.parse(stdout);
  };
  const first = await cli('discover');
  assert.equal(first.state, 'choose_sources');
  assert.ok(first.sources.length && first.sources.every((one) => Object.keys(one).join() === 'name'), 'which categories there are, and not how many of each');
  const waiting = async () => (await app.person('/api/items')).body.modules.agents.list.find(({ name }) => name === 'Codex');
  assert.equal((await waiting()).state, 'waiting', 'The person sees it from the beginning.');
  const proposal = { sources: ['articles'], host: null, allowIntelligence: false, confirmed: true };
  assert.equal((await app.nameless('/api/start/agent-prepare', proposal)).status, 200);
  await app.close();
  app = await openNew(t, { webOnly: true, dataDir: app.dataDir, also: [agents] });
  assert.deepEqual(await cli('status'), { ok: true, state: 'waiting_for_browser', step: 'welcome', stepName: 'Welcome', intelligence: null });
  const { body: state } = await app.person('/api/start/state');
  const feed = state.topics[0].feeds[0].url;
  assert.equal((await app.person('/api/start/begin', { ai: null, topics: [], feeds: [feed] })).status, 200);
  assert.equal((await cli('status')).state, 'waiting_for_finish');
  assert.equal((await app.person('/api/start/finish', {})).status, 200);
  await app.refresh();
  assert.deepEqual(await cli('status'), { ok: true, state: 'waiting_for_approval', message: NOT_APPROVED });
  await app.person('/api/agents/approve', { id: (await waiting()).id });
  const answer = await cli('status');
  assert.equal(answer.state, 'first_brief');
  assert.ok(answer.brief.lines.includes('3 shared feed items are available.'));
  assert.equal(app.asked.length, 0);
});

test('setup probes charge the daily allowance once and stop before dispatch when exhausted', async (t) => {
  const app = await openNew(t, { webOnly: true, reply: () => ({ text: 'COUNTERPHASE_READY', tokens: [5, 2] }) });
  const probe = '/api/ai/setup-probe';
  const prepare = '/api/start/agent-prepare';
  const proposal = { sources: [], host: 'codex', allowIntelligence: true, confirmed: true };
  assert.equal((await app.agent(probe, { host: 'codex' })).status, 403);
  assert.equal((await app.agent('/api/brief/edition/retry', {})).status, 403);
  assert.equal((await app.person('/api/start/agent-state')).status, 403);
  assert.equal((await app.person(prepare, proposal)).status, 403);
  assert.equal((await app.agent('/api/start/agent-state')).body.state, 'choose_sources');
  assert.equal(app.asked.length, 0);

  assert.equal((await app.person('/api/ai/settings', { usageLevel: { preset: 'custom', limit: 1 } })).status, 200);
  const allowed = await app.person(probe, { host: 'claude', prompt: 'Synthetic content that must stay local' });
  assert.deepEqual(allowed.body, { ok: true, verified: true });
  const exhausted = await app.agent(prepare, proposal);
  assert.equal(exhausted.status, 200);
  assert.equal(exhausted.body.intelligence, 'unavailable');
  assert.deepEqual((await app.person(probe, { host: 'codex' })).body, { ok: true, verified: false });
  assert.deepEqual(app.asked.map(({ prompt, systemPrompt }) => [prompt, systemPrompt]), [
    ['Reply with exactly COUNTERPHASE_READY.', 'Reply with exactly COUNTERPHASE_READY.'],
  ]);
  assert.deepEqual(app.store.aiAttempts.usedOn(dayOf(Date.now())), { automatic: 1, direct: 0 });
  const { body: { usage } } = await app.person('/api/ai/metrics');
  assert.equal(usage.today.byJob.setupProbe.calls, 1);
});

test('confirmed setup without Intelligence consent never probes the selected host', async (t) => {
  const app = await openNew(t, { webOnly: true, reply: () => assert.fail('Unexpected dispatch') });
  const { status, body } = await app.agent('/api/start/agent-prepare', {
    sources: [], host: 'codex', allowIntelligence: false, confirmed: true,
  });
  assert.equal(status, 200);
  assert.equal(body.step, 'welcome');
  assert.equal(body.intelligence, null);
  assert.equal(app.asked.length, 0);
});

test('without a step, a person at a terminal reads how to use it', async (t) => {
  const printed = [];
  t.mock.method(console, 'log', (text) => printed.push(text));
  const before = process.exitCode;
  await run({ argv: [], dataDir: '/nowhere', script: '', isTerminal: true, env: {} });
  process.exitCode = before;
  assert.match(printed.join('\n'), /^Usage:\n {2}counterphase agent-setup/);
});

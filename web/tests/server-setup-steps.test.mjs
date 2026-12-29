/** The setup step by step, on the server: what is kept, what counts when, and who never sees it. No network, no AI, invented sites. */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { createConfigFile } from '../server/config.mjs';
import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER, CONTROL_LAUNCH_PATH } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import work from '../server/modules/work/index.mjs';
import { startSlice } from '../src/places/start/state.js';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { answerAgent } from '../server/commands/suggest.mjs';
import { createSetupEngine } from '../server/setup-engine.mjs';
import { tempDir } from './server-sources-helpers.mjs';
import { openNew } from './start-helpers.mjs';

const CLAUDE = { type: 'cli', cli: 'claude', model: 'default' };
const GARDEN = 'https://garden.example/feed';
const PLATFORM = 'https://platform.example/feed';
const ALL = { mail: true, calendar: true, articles: true, podcasts: true, video: true, social: true, tasks: true };
const ACCOUNT = { id: 'a1b2c3d4e5f6', type: 'mail', label: 'Home' };

/** @param {any} t @param {any} [options] */
async function open(t, options) {
  const app = await openNew(t, { also: [agents, work], ...options });
  const must = async (route, body) => {
    const answer = await app.person(`/api/start/${route}`, body);
    assert.equal(answer.status, 200, `${route}: ${answer.text}`);
    return answer.body;
  };
  return {
    ...app, must, state: () => must('state'), save: (patch) => must('save', patch), config: () => createConfigFile(app.dataDir).read(),
    modules: async () => (await app.person(SERVER_API.items)).body.modules,
    isOn: async () => Object.fromEntries((await app.person('/api/choices/modules')).body.modules.map(({ id, on }) => [id, on])),
    connect: (account = ACCOUNT) => app.inside.accounts.update((list) => [...list, account]),
    async meet(program = 'Claude Code') {
      const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
      const key = crypto.randomBytes(32).toString('base64url');
      await fetch(app.origin + CONTROL_AGENT_PATH, { method: 'POST', headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ program, place: '~/.example' }) });
      const { id } = (await app.person(SERVER_API.items)).body.modules.agents.list.find(({ name }) => name === program);
      return { id, key };
    },
    /** As `counterphase open` does it, and then the browser of the person. */
    async openLink(key) {
      const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
      const { url } = await (await fetch(app.origin + CONTROL_LAUNCH_PATH, { method: 'POST', headers: { [CONTROL_HEADER]: controlToken, ...(key ? { [AGENT_HEADER]: key } : {}) } })).json();
      const { status } = await fetch(app.origin + SERVER_API.session, { method: 'POST', headers: { Origin: app.origin, [SERVER_API.launchHeader]: new URL(url).hash.slice('#cap='.length) } });
      assert.equal(status, 200);
    },
  };
}

test('an account that the person connects on the way counts at once and does not end the setup, also after a restart', async (t) => {
  const app = await open(t);
  await app.save({ step: 'sources' });
  await app.connect();
  assert.deepEqual([(await app.state()).needed, (await app.state()).step, (await app.modules()).start.needed], [true, 'sources', true]);
  await app.close();
  const later = await open(t, { dataDir: app.dataDir });
  assert.deepEqual([(await later.state()).needed, (await later.state()).step], [true, 'sources']);
  await later.must('begin', { topics: [], feeds: [], ai: CLAUDE });
  await later.must('finish', {});
  assert.deepEqual((await later.modules()).start.asks, ['calendar'], 'only the disconnected calendar is offered');
});

test('setup keeps choices and restores current and legacy steps after a server restart', async (t) => {
  let app = await open(t);
  assert.equal((await app.state()).step, 'welcome', 'fresh setup starts with Welcome');
  const { source } = await app.must('find', { text: 'bridges.example' });
  const use = { ...ALL, podcasts: false };
  const chosen = { use, chosen: ['Gardens', 'Old lighthouses'], named: ['Old lighthouses'], added: [source.url], off: [GARDEN], ai: CLAUDE };
  await app.save(chosen);
  for (const [step, restored] of [['ai', 'welcome'], ['connect', 'sources'], ['sources', 'sources'], ['interests', 'sources'], ['personalise', 'sources'], ['welcome', 'welcome'], ['journal', 'sources']]) {
    await app.save({ step });
    await app.close();
    app = await open(t, { dataDir: app.dataDir });
    const { step: at, use: wanted, chosen: topics, named, added, off, ai } = await app.state();
    assert.deepEqual({ at, use: wanted, chosen: topics, named, added, off, ai }, { at: restored, ...chosen, added: [source] }, step);
  }
  assert.equal((await app.person('/api/start/begin', { topics: [], feeds: [source.url], ai: CLAUDE })).status, 200, 'what was looked up before the restart can still start');
  await app.save({ step: 'ready' });
  await app.close();
  app = await open(t, { dataDir: app.dataDir });
  assert.equal((await app.state()).step, 'sources');
});

test('nothing is followed, switched or asked of an AI before the person starts', async (t) => {
  const app = await open(t);
  await app.save({ use: { ...ALL, social: false, mail: false }, chosen: ['Gardens'], ai: CLAUDE, step: 'welcome' });
  assert.equal((await app.person('/api/start/finish', {})).status, 409);
  // The person can enter a key on this page. That chooses the AI, and still nothing may begin.
  await app.person('/api/ai/choices', { use: 'main', choice: CLAUDE });
  await app.connect();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const { ai } = await app.modules();
  assert.deepEqual([ai.state, app.asked.length, (await app.config()).feeds, (await app.config()).interests], ['none', 0, [], null]);
  assert.deepEqual([(await app.isOn()).mail, (await app.isOn()).social], [true, true]);
  await app.must('begin', { topics: ['Gardens'], feeds: [GARDEN], ai: CLAUDE });
  assert.deepEqual([(await app.isOn()).mail, (await app.isOn()).social, (await app.isOn()).feeds], [false, false, true], 'what was switched off counts now');
  await app.refresh();
  for (let i = 0; i < 200 && !app.asked.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(app.asked.length, 'and now the AI works');
});

test('going back after the start changes what was started, and takes out only that', async (t) => {
  const app = await open(t);
  await app.must('begin', { topics: ['Gardens'], feeds: [GARDEN], ai: CLAUDE });
  await app.refresh();
  assert.equal((await app.titles(app.person)).length, 3);
  assert.equal((await app.person('/api/start/begin', { topics: [], feeds: [], ai: CLAUDE })).status, 409, 'a second click does nothing');
  await app.save({ step: 'ai' });
  const { started } = await app.must('begin', { topics: ['Slow travel'], feeds: [PLATFORM], ai: null });
  const { feeds, interests, ai } = await app.config();
  assert.deepEqual([started, feeds.map(({ url }) => url), interests.topics, ai], [1, [PLATFORM], ['Slow travel'], null]);
  await app.refresh();
  assert.deepEqual((await app.titles(app.person)).filter((title) => title.startsWith('Garden')), []);
});

test('everything can be skipped, and the Brief then asks once for what was left on', async (t) => {
  const app = await open(t);
  await app.must('begin', { topics: [], feeds: [], ai: null });
  await app.must('finish', {});
  const { interests, feeds, ai } = await app.config();
  assert.deepEqual([interests, feeds, ai], [{ status: 'skipped', topics: [] }, [], null]);
  assert.deepEqual([(await app.modules()).start.needed, (await app.modules()).start.asks, (await app.modules()).work.isOn], [false, ['mail', 'calendar'], false]);
  await app.close();
  const later = await open(t, { dataDir: app.dataDir });
  assert.equal((await later.modules()).start.needed, false);
  await later.close();

  const less = await open(t);
  await less.save({ use: { ...ALL, mail: false, tasks: false } });
  await less.must('begin', { topics: [], feeds: [], ai: null });
  await less.must('finish', {});
  assert.deepEqual((await less.modules()).start.asks, ['calendar'], 'what was switched off is not asked about');
});

test('the start lets in the agent whose link the person opened, and nobody else', async (t) => {
  const app = await open(t);
  const claude = await app.meet();
  const codex = await app.meet('Codex');
  const states = async (one = app) => Object.fromEntries((await one.modules()).agents.list.map(({ name, state }) => [name, state]));
  assert.equal((await app.state()).openedBy, null, 'knocking is not enough');
  assert.equal((await app.person('/api/start/begin', { topics: [], feeds: [], ai: null, agent: claude.id })).status, 409);
  await app.openLink(claude.key);
  const { openedBy, ai } = await app.state();
  assert.deepEqual([openedBy, ai], [{ id: claude.id, name: 'Claude Code' }, { type: 'cli', cli: 'claude' }], 'it is also the AI that stands ready');
  assert.deepEqual(await states(), { 'Claude Code': 'waiting', Codex: 'waiting' }, 'opening the page lets nobody in');
  assert.equal((await app.person('/api/start/begin', { topics: [], feeds: [], ai: null, agent: codex.id })).status, 409);
  assert.deepEqual([await states(), (await app.state()).hasBegun], [{ 'Claude Code': 'waiting', Codex: 'waiting' }, false], 'and nothing is half done');
  await app.save({ use: ALL, workScope: 'new_chats', agentConsent: true, consentAgent: claude.id });
  const before = (await app.modules()).work;
  assert.deepEqual([await states(), before.isOn, before.scope], [{ 'Claude Code': 'waiting', Codex: 'waiting' }, false, 'off']);
  await app.must('begin', { use: ALL, workScope: 'new_chats', topics: [], feeds: [], ai: null, agent: claude.id });
  const after = (await app.modules()).work;
  assert.deepEqual([await states(), after.isOn, after.scope], [{ 'Claude Code': 'approved', Codex: 'waiting' }, true, 'new_chats']);
  await app.must('finish', {});
  assert.deepEqual((await app.modules()).start.asks, ['mail', 'calendar']);
  await app.must('again', {});
  await app.openLink(codex.key);
  assert.equal((await app.state()).openedBy, null, 'only the first time');
  assert.equal((await app.person('/api/start/begin', { topics: [], feeds: [], ai: null, agent: codex.id })).status, 409);
});

test('who opens the page without an agent, or switches tasks off, lets in no more than that', async (t) => {
  const app = await open(t);
  const { id, key } = await app.meet();
  await app.openLink(key);
  await app.openLink();
  assert.equal((await app.state()).openedBy, null, 'the last link counts');
  await app.openLink('not-a-key');
  assert.equal((await app.state()).openedBy, null);
  await app.openLink(key);
  await app.save({ agentConsent: true, consentAgent: id });
  await app.must('begin', { use: { ...ALL, tasks: false }, topics: [], feeds: [], ai: null, agent: id });
  assert.deepEqual([(await app.modules()).agents.list[0].state, (await app.modules()).work.isOn], ['approved', false]);

  const shy = await open(t);
  const other = await shy.meet();
  await shy.openLink(other.key);
  await shy.person('/api/agents/remove', { id: other.id });
  assert.equal((await shy.state()).openedBy, null, 'a removed agent stays out');
});

test('a suggestion fills in a setup that nobody touched, and waits in one that the person is in', async (t) => {
  const app = await open(t);
  await app.suggest({ use: ['mail', 'podcasts', 'tasks'], topics: ['plants'] });
  const first = await app.state();
  assert.deepEqual([first.way, first.chosen, first.use, first.hasNewer], ['one', ['Gardens'], { ...ALL, calendar: false, articles: false, video: false, social: false }, false]);
  await app.save({ chosen: ['Baking'], way: 'steps', step: 'interests' });
  await app.suggest({ topics: ['trains'] });
  const before = (await app.modules()).start.seq;
  assert.equal((await app.agent('/api/start/suggested', {})).status, 200);
  assert.ok((await app.modules()).start.seq > before, 'an open page hears of it');
  const now = await app.state();
  assert.deepEqual([now.way, now.step, now.chosen, now.hasNewer], ['steps', 'sources', ['Baking'], true]);
  const taken = await app.must('take', {});
  assert.deepEqual([taken.way, taken.chosen, taken.hasNewer], ['one', ['Gardens', 'Slow travel'], false]);
  assert.deepEqual([(await app.config()).interests, (await app.isOn()).calendar], [null, true], 'it only suggests');
});

test('a suggestion with a part that does not exist, or that decides something, saves nothing', async (t) => {
  const engine = createSetupEngine({ dataDir: await tempDir(t), detect: async () => ({ clis: [], local: [] }), platform: 'darwin' });
  for (const [text, problem] of [
    ['use: mail, wallet', /no part with the name "wallet".*mail, calendar, articles, podcasts, video, social, tasks/], ['use: ', /Name what the person wants/], ['use: mail\napprove: yes', /because of "approve"/], ['use: mail\nagent: Claude', /for the person alone/],
    ['use: mail\npassword: hunter2hunter2', /for the person alone|key|password/i],
  ]) {
    const answer = await answerAgent(engine, text);
    assert.equal(answer.ok, false, text);
    assert.match(answer.problem, problem);
    assert.equal((await engine.read()).proposal, undefined);
  }
  const answer = await answerAgent(engine, 'Use: Mail, calendar, feed, tasks and projects');
  assert.deepEqual(answer.suggestion.use, Object.keys(ALL));
});

test('a suggested public account starts as an account, and only after the click', async (t) => {
  const app = await open(t);
  const engine = createSetupEngine({ dataDir: app.dataDir, detect: async () => app.what.found, platform: 'darwin', findFeedFn: async (address) => ({ url: 'social:mastodon:social.example:1', title: 'Ferry pictures', module: 'social', account: address }) });
  const answer = await answerAgent(engine, 'use: social\n@ferries@social.example');
  assert.match(answer.suggestion.feeds[0], /^Ferry pictures/);
  const { added } = await app.state();
  assert.deepEqual(added, [{ url: 'social:mastodon:social.example:1', title: 'Ferry pictures', module: 'social' }]);
  assert.equal(app.internet.requests.length, 0);
  const { missed } = await app.must('begin', { topics: [], feeds: [added[0].url], ai: null });
  assert.deepEqual(missed, ['Ferry pictures'], 'that server does not answer here, and that is said');
  assert.ok(app.internet.requests.some(({ url }) => url.includes('social.example')));
});

test('who used Counterphase before never sees the setup by itself', async (t) => {
  for (const [name, files] of /** @type {const} */ ([
    ['interests, and sources', { 'config.json': { format: 'counterphase-server-config-1', ai: CLAUDE, interests: { status: 'chosen', topics: ['Gardens'] }, accounts: 'later', feeds: [{ url: GARDEN, title: 'Garden Post' }] }, 'modules/start.json': { asksAccounts: true } }],
    ['only mail', { 'modules/mail.json': { format: 'counterphase-mail-1', accounts: [ACCOUNT] } }],
    ['only a public account', { 'modules/sources.json': { format: 'counterphase-sources-1', accounts: [{ id: 'social:mastodon:social.example:1', type: 'mastodon', server: 'social.example', accountId: '1', title: 'Ferry pictures', address: '@ferries@social.example' }], feeds: [], removedFeeds: [] } }],
  ])) {
    const dataDir = await tempDir(t);
    await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
    for (const [file, value] of Object.entries(files)) await fs.writeFile(path.join(dataDir, file), JSON.stringify(value));
    const app = await open(t, { dataDir });
    assert.equal((await app.state()).needed, false, name);
    const { start } = await app.modules();
    assert.deepEqual([start.needed, start.asks], [false, files['modules/start.json'] ? ['mail', 'calendar', 'work'] : []], name);
    assert.equal((await app.config()).isSettingUp, undefined, name);
    await app.close();
  }
});

test('going through it again begins with what is there, and closing it changes nothing', async (t) => {
  const app = await open(t);
  const { source } = await app.must('find', { text: 'bridges.example' });
  await app.save({ use: { ...ALL, video: false } });
  await app.must('begin', { topics: ['Gardens'], feeds: [GARDEN, source.url], ai: CLAUDE });
  await app.must('finish', {});
  await app.person('/api/start/accounts-later', {});
  const before = [await app.config(), await app.isOn()];
  assert.equal((await app.agent('/api/start/again', {})).status, 403);
  await app.must('again', {});
  const state = await app.state();
  assert.deepEqual([state.needed, state.isAgain, state.step, state.chosen, state.use.video, state.ai, state.followed.sort(), state.off], [true, true, 'welcome', ['Gardens'], false, CLAUDE, [source.url, GARDEN].sort(), []]);
  await app.must('finish', {});
  assert.deepEqual([await app.config(), await app.isOn()], before);
  assert.deepEqual([(await app.modules()).start.needed, (await app.modules()).start.asks], [false, []]);

  await app.must('again', {});
  await app.must('begin', { topics: ['Gardens', 'Slow travel'], feeds: [PLATFORM], ai: null });
  await app.must('finish', {});
  const after = await app.config();
  assert.deepEqual([after.feeds.map(({ url }) => url).sort(), after.ai, after.interests.topics], [[source.url, GARDEN, PLATFORM].sort(), CLAUDE, ['Gardens', 'Slow travel']], 'it adds, and removes nothing');
  assert.deepEqual((await app.modules()).start.asks, []);
});

test('a damaged record starts again, and a finished one stays finished', async (t) => {
  for (const [setup, needed] of [[{ step: 'nowhere', use: 5 }, true], [{ isDone: true, use: 5 }, false]]) {
    const dataDir = await tempDir(t);
    await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'modules', 'start.json'), JSON.stringify({ asksAccounts: false, setup }));
    const app = await open(t, { dataDir });
    assert.equal((await app.state()).needed, needed);
    await app.close();
  }
});

test('an AI that was chosen without any source is there as soon as Counterphase starts', async (t) => {
  const app = await open(t, { tickMs: 600_000 });
  const label = async () => (await app.modules()).ai?.state;
  assert.equal(await label(), 'none');
  await app.must('begin', { topics: [], feeds: [], ai: CLAUDE });
  assert.notEqual(await label(), 'none', 'the last page and the Brief would ask for an AI that the person just chose');
});

async function setupClient(app) {
  const core = {
    state: {}, prefs: { get: (_key, fallback) => fallback, set() {} }, notify() {}, applyServerSnapshot() {},
    own: { activeAdapter: {
      async callFeature(path, body) {
        const answer = await app.person(path, body);
        if (answer.status !== 200) throw new Error(answer.body.message);
        return answer.body;
      },
      async sync() {},
    } },
  };
  const client = startSlice(core);
  core.applyStart({ needed: true });
  await client.readStart();
  return { client, state: core.state };
}

test('setup client applies only the selected permissions for a waiting opener', async (t) => {
  for (const [shared, tasks, fromChat] of [[false, false], [true, false], [false, true], [true, true], [false, true, true], [true, true, true]]) {
    await t.test(JSON.stringify({ shared, tasks, fromChat }), async (t) => {
      const app = await open(t);
      const { id, key } = await app.meet();
      await app.openLink(key);
      if (fromChat) await app.suggest({ use: 'tasks', workScope: 'when_asked' });
      else await app.save({ use: ALL });
      const { client, state } = await setupClient(app);
      if (shared) await client.setStartAgentConsent(true);
      if (tasks && !fromChat) client.setStartWorkConsent(true);
      const blocked = tasks && !shared;
      assert.equal(await client.beginStart({ isWithoutAi: true }), !blocked);
      if (blocked) {
        assert.match(state.start.problem, /Task updates require access/);
        for (const agent of [undefined, id]) {
          const { status } = await app.person('/api/start/begin', { use: ALL, ai: null, workScope: 'new_chats', agent });
          assert.equal(status, 409, 'the server also rejects missing affirmative consent');
        }
        assert.equal((await app.state()).hasBegun, false);
      }
      const { agents, work } = await app.modules();
      const opener = agents.list.find((one) => one.id === id);
      assert.deepEqual([opener.state, Boolean(opener.usesPage), work.isOn], [shared ? 'approved' : 'waiting', shared, tasks && shared]);
      if (fromChat && shared) assert.equal(work.scope, 'when_asked');
      if (fromChat && !shared) {
        client.setStartWorkConsent(false);
        assert.equal(await client.beginStart({ isWithoutAi: true }), true);
        assert.equal((await app.modules()).work.isOn, false);
      }
    });
  }
});

test('setup preserves existing approval and page revocation, including when reopened', async (t) => {
  const app = await open(t);
  const { id, key } = await app.meet();
  await app.openLink(key);
  await app.save({ use: ALL, agentConsent: true, consentAgent: id });
  await app.person('/api/agents/approve', { id });
  await app.person('/api/agents/page', { id, usesPage: false });
  const { client, state } = await setupClient(app);
  assert.equal(state.start.agentConsent, false);
  client.setStartWorkConsent(true);
  assert.equal(await client.beginStart({ isWithoutAi: true }), true);
  assert.equal((await app.modules()).work.isOn, true);
  await app.must('finish', {});
  await app.must('again', {});
  await app.must('begin', { ai: null });
  assert.equal((await app.modules()).work.isOn, true);
  assert.equal((await app.modules()).agents.list[0].usesPage, false);
  await app.must('finish', {});
  await app.must('again', {});
  await app.person('/api/work/settings', { isOn: false });
  await app.must('begin', { ai: null });
  const { agents, work } = await app.modules();
  assert.deepEqual([agents.list[0].state, agents.list[0].usesPage, work.isOn], ['approved', false, false]);
});

test('unchecking shared access or removing the opener invalidates a stale start request', async (t) => {
  const app = await open(t);
  const { id, key } = await app.meet();
  await app.openLink(key);
  await app.save({ agentConsent: true, consentAgent: id });
  await app.save({ agentConsent: false, consentAgent: id });
  assert.equal((await app.person('/api/start/begin', { ai: null, agent: id })).status, 409);
  await app.save({ agentConsent: true, consentAgent: id });
  await app.person('/api/agents/remove', { id });
  assert.equal((await app.person('/api/start/begin', { ai: null, agent: id })).status, 409);
  assert.equal((await app.modules()).agents.list[0].state, 'removed');
});

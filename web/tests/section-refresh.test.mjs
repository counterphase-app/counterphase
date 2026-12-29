import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { startServer } from '../server/run-server.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { createSessionsModule } from '../server/modules/sessions/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { PRESS } from '../src/agent/table.js';
import { createServerAdapter, openServerSession, SERVER_API } from '../src/adapter/serverAdapter.js';
import { readAddress } from '../src/frame/address.js';
import { renderMain } from '../src/frame/list.js';
import { renderProjectsPage } from '../src/places/projects/page-view.js';
import { createStore } from '../src/state/store.js';
import { fakeCredentials, message, PASSWORD, startImap, tempDir, until, USER } from './server-mail-helpers.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { imapTime } from './mail-server.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { rss } from './server-sources-helpers.mjs';

async function openStore({ origin, token }) {
  const store = createStore(createServerAdapter({
    token,
    fetchFn: (url, init) => fetch(origin + url, { ...init, headers: { ...init.headers, Origin: origin } }),
  }), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.syncServer();
  return store;
}

const main = (store) => renderMain(store.getState());

test('Feed waits for source fetching, rejects duplicate clicks and retains failure until a real retry succeeds', async (t) => {
  const address = 'https://feed.example/rss';
  const social = 'https://community.example/api/v1/accounts/7/statuses';
  const held = Promise.withResolvers();
  t.after(() => held.resolve());
  let fail = true;
  const server = await openReaders(t, {
    accounts: [], modules: [sources], feeds: [{ url: address, title: 'Example feed' }],
    pages: {
      [address]: async () => {
        await held.promise;
        return fail ? { status: 503 } : rss('Example feed', '<guid>new</guid><title>New synthetic article</title>');
      },
      'https://community.example/api/v1/accounts/lookup': { id: '7', username: 'ada' },
      [social]: [],
    },
  });
  await server.person('/api/sources/add', { address: '@ada@community.example' });
  const socialID = 'social:mastodon:community.example:ada';
  server.store.recordCheck(socialID, { lastAttemptAt: Date.now() - 120_000, nextAttemptAt: Date.now() + 120_000 });
  const priorSocialCalls = server.internet.requests.filter(({ url }) => url.startsWith(social)).length;
  const store = await openStore(server);
  store.setSection('feed');
  store.setQuery('synthetic');
  // Checking Feed lives in the Feed's ··· menu now (design of 21 December): offered to the person, not when read-only.
  const { MENUS } = await import('../src/frame/menus.js');
  const refreshEntry = (state) => MENUS.feedOptions({ store, state }).entries.find((entry) => entry?.label === 'Refresh Feed');
  assert.match(main(store), /data-menu="feedOptions"/);
  assert.ok(refreshEntry(store.getState()));
  assert.equal(PRESS['section-refresh'], 'person');
  assert.equal(refreshEntry({ ...store.getState(), isReadOnly: true }), undefined);
  assert.doesNotMatch(renderMain({ ...store.getState(), isReadOnly: true }), /data-action="section-refresh"/);
  assert.equal((await server.agent('/api/feed/refresh', {})).status, 403);

  const first = store.refreshSection('feed');
  await until(() => server.internet.requests.some(({ url }) => url === address));
  // The refresh lives in Feed ··· now (design of 21 December): ··· is busy and the entry says what is happening.
  assert.match(main(store), /aria-busy="true"/);
  assert.match(main(store), /Checking Feed sources/);
  assert.equal(refreshEntry(store.getState()), undefined);
  assert.ok(MENUS.feedOptions({ store, state: store.getState() }).entries.find((entry) => entry?.label === 'Checking Feed sources…')?.isDim);
  assert.equal(await store.refreshSection('feed'), false);
  held.resolve();
  assert.equal(await first, false);
  assert.equal(server.internet.requests.filter(({ url }) => url === address).length, 1);
  assert.equal(server.internet.requests.filter(({ url }) => url.startsWith(social)).length, priorSocialCalls + 1);
  // Feed ··· offers the retry, since the Feed head has no refresh button of its own now (design of 21 December).
  const entryNamed = (label) => MENUS.feedOptions({ store, state: store.getState() }).entries.find((entry) => entry?.label === label);
  assert.ok(entryNamed('Retry Feed refresh'));
  // Test 6 (Marc's D32): the message says which source could not be refreshed.
  assert.match(main(store), /Couldn’t refresh Example feed\. Check Sources or try again in a moment\./);
  assert.doesNotMatch(main(store), /aria-busy="true"/);
  assert.equal(await store.refreshSection('feed'), false, 'a cooldown does not erase the failure');

  fail = false;
  const failedStatus = server.store.getFeedStatus(address);
  assert.match(failedStatus.error, /HTTP 503/);
  assert.ok(failedStatus.nextAttemptAt > Date.now() + 120_000);
  await server.store.recordFetch(address, null, { lastAttemptAt: Date.now() - 120_000 });
  assert.equal(await store.refreshSection('feed'), true);
  assert.equal(server.internet.requests.filter(({ url }) => url === address).length, 2);
  assert.equal(store.getState().query, 'synthetic');
  assert.match(main(store), /New synthetic article/);
  assert.doesNotMatch(main(store), /aria-busy="true"/);
  assert.equal(entryNamed('Retry Feed refresh'), undefined);
  assert.ok(refreshEntry(store.getState()));
});

test('Mail checks its account or open folder, adds fresh mail, and recovers from an IMAP failure', async t => {
  const letter = (uid, title) => ({ uid, at: imapTime(Date.now()), raw: message({ From: 'Synthetic <test@example.org>', Subject: title }) });
  const imap = await startImap(t, { messages: [letter(1, 'Original letter')], folders: { Samples: {} } });
  const server = await openReaders(t, {
    accounts: [],
    modules: [createMailModule({ credentials: fakeCredentials(), imapOptions: { plainLoopback: true } })],
  });
  const { status, body } = await server.person('/api/mail/accounts', {
    type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Example mail',
  });
  assert.equal(status, 200, JSON.stringify(body));
  const { id } = body.accounts[0];
  const store = await openStore(server);
  store.setSection('mail');
  store.setQuery('letter');
  const selectedId = store.getState().selectedId;
  assert.ok(selectedId);
  assert.match(main(store), /aria-label="Check mail now"/);
  assert.equal((await server.agent('/api/mail/refresh', { ids: [id] })).status, 403);

  imap.breakAt = { on: /^EXAMINE INBOX/, when: 'before' };
  assert.equal(await store.refreshSection('mail'), false);
  assert.match(main(store), /Retry mail refresh/);
  assert.equal(store.getState().selectedId, selectedId);

  imap.messages.push(letter(2, 'New letter'));
  assert.equal(await store.refreshSection('mail'), true);
  assert.equal(store.getState().query, 'letter');
  assert.equal(store.getState().selectedId, selectedId);
  assert.ok(store.getState().items.some(({ title }) => title === 'New letter'));
  assert.doesNotMatch(main(store), /Retry mail refresh|aria-busy="true"/);

  await store.writeMail();
  const draft = store.getState().mail.writing;
  assert.ok(draft);
  store.changeDraft(draft, { text: 'Unsent synthetic text' });
  assert.equal(await store.refreshSection('mail'), true);
  assert.equal(store.getState().mail.writing, draft);
  assert.equal(store.getState().mail.drafts[draft].fields.text, 'Unsent synthetic text');
  store.saveDrafts();
  await until(() => store.getState().mail.drafts[draft].save === '', 'draft save before fixture teardown');

  const { body: folders } = await server.person('/api/mail/folders');
  const account = folders.accounts[0].account;
  imap.folders.Samples.messages.push(letter(3, 'Custom folder letter'));
  assert.equal((await server.person('/api/mail/refresh', { folder: { account, path: 'Samples' } })).body.ok, true);
  const { body: list } = await server.person(`/api/mail/list?${new URLSearchParams({ box: 'folder', account, folder: 'Samples', refresh: '0' })}`);
  assert.deepEqual(list.items.map(({ title }) => title), ['Custom folder letter']);
  assert.ok(imap.commands.includes('EXAMINE "Samples"'));
});

test('the core Draft leaves Projects preferences on disk and routes old project addresses to Brief', async t => {
  const dataDir = await tempDir(t);
  const modulesDir = path.join(dataDir, 'modules');
  const settingsFile = path.join(modulesDir, 'sessions.json');
  const settings = JSON.stringify({ codexIndex: true });
  await fs.mkdir(modulesDir);
  await fs.writeFile(settingsFile, settings);
  await createConfigFile(dataDir).write({
    format: CONFIG_FORMAT, ai: { type: 'none' }, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds: [],
  });
  const server = await startServer({
    dataDir, port: 0, refreshInBackground: false,
    fetchFn: async () => assert.fail('This fixture needs no external network.'),
  });
  t.after(() => server.close());
  const { origin, hash } = new URL(server.url);
  const fetchFn = (url, init) => fetch(origin + url, { ...init, headers: { ...init.headers, Origin: origin } });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn });
  const headers = { [SERVER_API.tokenHeader]: token, 'Content-Type': 'application/json' };
  assert.equal((await fetchFn('/api/sessions/refresh', { method: 'POST', headers, body: '{}' })).status, 404);

  const store = await openStore({ origin, token });
  assert.equal(store.getState().server.sessions, null);
  assert.ok(store.getState().places.every(({ id }) => id !== 'progress'));
  for (const pathname of ['/projects', '/agents']) {
    store.setSection('feed');
    store.goTo(readAddress({ pathname, search: '', hash: '' }));
    assert.equal(store.getState().section, 'today');
    assert.match(main(store), /aria-label="Brief"/);
  }
  assert.equal(await store.refreshSection('agents'), false);
  assert.equal(await fs.readFile(settingsFile, 'utf8'), settings);
});

test('the archived Projects view rescans enabled sessions and retries an unavailable index when mounted explicitly', async t => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'state_5.sqlite');
  const write = (sql) => {
    const db = new DatabaseSync(file);
    try { db.exec(sql); } finally { db.close(); }
  };
  write(`CREATE TABLE threads(id TEXT, cwd TEXT, title TEXT, archived INTEGER, updated_at INTEGER);
    INSERT INTO threads VALUES ('one', '/synthetic/sample', 'First thread', 0, 1700000000);`);
  const server = await openReaders(t, {
    accounts: [], modules: [createSessionsModule({ t3Dir: dir, codexDir: dir, claudeDir: dir })],
  });
  assert.equal((await server.person('/api/sessions/settings', { codexIndex: true })).status, 200);
  const store = await openStore(server);
  const projects = () => renderProjectsPage(store.getState());
  assert.match(projects(), /First thread/);
  assert.equal((await server.agent('/api/sessions/refresh', {})).status, 403);

  await fs.rename(file, file + '.saved');
  assert.equal(await store.refreshSection('agents'), false);
  assert.match(projects(), /Retry project source refresh/);
  assert.doesNotMatch(projects(), /aria-busy="true"/);

  await fs.rename(file + '.saved', file);
  write("INSERT INTO threads VALUES ('two', '/synthetic/sample', 'New thread', 0, 1700000001)");
  assert.equal(await store.refreshSection('agents'), true);
  assert.match(projects(), /New thread/);
  assert.doesNotMatch(projects(), /Retry project source refresh|aria-busy="true"/);
  assert.deepEqual(Object.keys(store.getState().server.sessions.indexes), ['codexIndex']);
  assert.deepEqual(store.getState().server.sessions.sessions, []);

  const logs = path.join(dir, 'sessions');
  await fs.mkdir(logs);
  assert.equal((await server.person('/api/sessions/settings', { codex: true })).status, 200);
  await store.syncServer();
  await fs.writeFile(path.join(logs, 'rollout-manual.jsonl'), [
    { type: 'session_meta', payload: { id: 'manual-session', originator: 'codex-tui', source: 'cli' } },
    { type: 'event_msg', payload: { type: 'agent_message', message: 'Synthetic session updated.' } },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n');
  assert.equal(await store.refreshSection('agents'), true);
  assert.equal(store.getState().server.sessions.sessions.length, 1);
  assert.equal(store.getState().server.sessions.sessions[0].lastLine, 'Synthetic session updated.');
});


test('Feed header button dispatches a real refresh in the browser', { skip: NO_BROWSER }, async t => {
  const address = 'https://browser-fixture.example/rss';
  const server = await openReaders(t, {
    accounts: [], feeds: [{ url: address, title: 'Example feed' }],
    pages: { [address]: rss('Example feed', '<guid>clicked</guid><title>Fetched from the header</title>') },
  });
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND'] });
  try {
    const page = await browser.page(server.origin, {
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});`,
    });
    try {
      await page.click('nav [data-action="nav"][data-section="feed"]');
      // The Feed's ··· menu has Refresh Feed (design of 21 December); the header has no refresh button of its own.
      await page.until(() => document.querySelector('[data-part="list"] [data-menu="feedOptions"]'));
      assert.equal(server.internet.requests.length, 0);
      await page.click('[data-part="list"] [data-menu="feedOptions"]');
      const index = await page.until(() => [...document.querySelectorAll('[role^="menuitem"]')].find((one) => one.textContent.trim() === 'Refresh Feed')?.dataset.index);
      await page.click(`[role^="menuitem"][data-index="${index}"]`);
      await page.until(() => document.querySelector('[data-part="list"]').textContent.includes('Fetched from the header'));
      assert.equal(server.internet.requests.filter(({ url }) => url === address).length, 1);
    } catch (error) {
      throw new Error(await page.run(() => document.body.innerText.slice(0, 500)) + '\n' + page.problems.join('\n'), { cause: error });
    }
  } finally {
    await browser.close();
  }
});

test('Keep sorting today asks before lifting the cap for a billed sorter', async (t) => {
  const { sectionRefreshSlice } = await import('../src/frame/sectionRefresh.js');
  const sent = [];
  let agreed = false;
  const confirmations = [];
  const previous = globalThis.window;
  globalThis.window = { confirm: message => { confirmations.push(message); return agreed; } };
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  const feed = { state: 'limit', allowance: { isBilled: true } };
  const state = { server: { ai: { sortingJobs: { feed } } } };
  const actions = sectionRefreshSlice({
    state, isServer: true, isReadOnly: () => false,
    own: { activeAdapter: { callFeature: async (...args) => sent.push(args) } },
    actions: { syncServer: async () => {} },
  });
  await actions.retrySorting('feed', true);
  assert.deepEqual(sent, []);
  assert.match(confirmations[0], /Your API key may be charged for the extra requests/);
  agreed = true;
  await actions.retrySorting('feed', true);
  assert.deepEqual(sent, [['/api/ai/retry', { scope: 'read', today: true }]]);
  feed.allowance.isBilled = false;
  await actions.retrySorting('feed', true);
  assert.equal(sent.length, 2);
  assert.equal(confirmations.length, 2);
});

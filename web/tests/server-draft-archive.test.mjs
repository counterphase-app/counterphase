import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { EVENTS } from '../server/contract.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { DRAFT_MODULES } from '../server/modules/index.mjs';
import { createTrackingModule } from '../server/modules/tracking/index.mjs';
import { startServer } from '../server/run-server.mjs';
import { openServerSession, SERVER_API } from '../src/adapter/serverAdapter.js';
import { tempDir } from './server-sources-helpers.mjs';

test('the default Draft keeps archived preferences and serves the core API and plugin folder check', async (t) => {
  const dataDir = await tempDir(t);
  const settingsDir = path.join(dataDir, 'modules');
  const folder = path.join(dataDir, 'example-project');
  await fs.mkdir(settingsDir);
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, 'STATUS.md'), '# Synthetic project\n');
  const settings = {
    'sessions.json': { sources: { claude: true, codex: true }, claudeIndex: true, codexIndex: true, t3: true },
    'progress.json': { folders: [{ id: 'example', folder }], shareWithAgent: true },
    'journal.json': { enabled: true, showPrompt: true, entries: [{ text: 'Synthetic journal entry' }] },
    'tracking.json': { zone: 'Europe/London' },
  };
  for (const [file, value] of Object.entries(settings)) {
    await fs.writeFile(path.join(settingsDir, file), JSON.stringify(value));
  }
  await createConfigFile(dataDir).write({
    format: CONFIG_FORMAT, ai: { type: 'none' }, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds: [],
  });
  const store = await openFeedStore({ dataDir });
  try {
    const choices = store.choices.modules().map((choice) => choice.id === 'progress' ? { ...choice, on: true } : choice);
    await store.choose([['modules', 'list', choices]]);
  } finally {
    await store.close();
  }
  const warnings = [];
  const server = await startServer({
    dataDir, port: 0, refreshInBackground: false,
    fetchFn: async () => assert.fail('The synthetic server needs no external network.'),
    onWarning: (message) => warnings.push(message),
  });
  t.after(() => server.close());
  const { origin, hash } = new URL(server.url);
  const send = (url, options = {}) => fetch(origin + url, {
    ...options, headers: { ...options.headers, ...(options.method === 'POST' ? { Origin: origin } : {}) },
  });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: send });
  const get = (url) => send(url, { headers: { [SERVER_API.tokenHeader]: token } });

  const snapshot = await (await get(SERVER_API.items)).json();
  assert.equal(snapshot.chosen.modules.find(({ id }) => id === 'progress').on, true);
  assert.equal(snapshot.modules.ask.working, 0);
  for (const id of ['sessions', 'progress', 'projects']) {
    assert.equal(Object.hasOwn(snapshot.modules, id), false, id);
  }
  assert.equal(Object.hasOwn(snapshot.modules, 'tracking'), true, 'tracking is live in default Draft');
  for (const url of ['/api/sessions/list', '/api/progress/discover', '/api/projects/page']) {
    assert.equal((await get(url)).status, 404, url);
  }
  assert.equal((await get('/api/tracking/list')).status, 200, '/api/tracking/list');
  // The optional Journal is live again, with the person's earlier choice.
  assert.equal((await (await get('/api/journal/list')).json()).enabled, true);
  assert.deepEqual(await (await get('/api/progress/check-folder?cwd=' + encodeURIComponent(folder))).json(), {
    ok: true, followed: false,
  });
  for (const url of ['/api/mail/settings', '/api/calendar/settings', '/api/brief/choices', '/api/sources/list', '/api/ai/status', '/api/keep/backups']) {
    assert.equal((await get(url)).status, 200, url);
  }
  await server.close();
  assert.deepEqual(warnings, []);
  for (const [file, value] of Object.entries(settings)) {
    assert.equal(await fs.readFile(path.join(settingsDir, file), 'utf8'), JSON.stringify(value), file);
  }
});

test('archived Tracking mounts only privacy listeners and preserves manual marks during revocation', async () => {
  const events = new EventEmitter();
  const mark = { state: 'received', at: 1 };
  let records = { 'agent|sample': { state: 'found', at: 1 }, 'parcel-example': mark };
  let mailboxReads = 0;
  const tracking = createTrackingModule({ archived: true });
  const running = await tracking.start({
    now: () => 1000,
    store: {
      events,
      readRecords: () => records,
      saveRecords: (next) => { records = next.tracker_state; },
      touch: () => {},
    },
    mailbox: { all: () => { mailboxReads++; return []; } },
    settings: { read: () => assert.fail('Tracking preferences should stay on disk.') },
    askAi: () => assert.fail('Archived Tracking cannot ask AI.'),
  });
  assert.deepEqual(Object.keys(running), ['stop']);
  events.emit(EVENTS.itemsAdded, {});
  assert.equal(mailboxReads, 0);
  events.emit(EVENTS.madePrivate, { ids: ['sample'] });
  assert.deepEqual(records, { 'parcel-example': mark });
  assert.equal(mailboxReads, 1);
  events.emit(EVENTS.choicesChanged, {});
  assert.equal(mailboxReads, 1);
  await running.stop();
  assert.equal(events.listenerCount(EVENTS.madePrivate), 0);
});

test('live Tracking in DRAFT_MODULES keeps privacy revocation listeners and preserves manual marks', async () => {
  const events = new EventEmitter();
  const mark = { state: 'received', at: 1 };
  let records = { 'agent|sample': { state: 'found', at: 1 }, 'parcel-example': mark };
  const tracking = DRAFT_MODULES.find(({ id }) => id === 'tracking');
  const running = await tracking.start({
    now: () => 1000,
    store: {
      events,
      readRecords: () => records,
      saveRecords: (next) => { records = next.tracker_state; },
      touch: () => {},
    },
    mailbox: { all: () => [] },
    settings: { read: async () => ({ zone: 'UTC' }), write: async () => {} },
    askAi: () => assert.fail('No AI call expected during revocation test.'),
  });
  assert.ok(Array.isArray(running.routes) && running.routes.length > 0);
  events.emit(EVENTS.madePrivate, { ids: ['sample'] });
  assert.deepEqual(records, { 'parcel-example': mark });
  await running.stop();
  assert.equal(events.listenerCount(EVENTS.madePrivate), 0);
});

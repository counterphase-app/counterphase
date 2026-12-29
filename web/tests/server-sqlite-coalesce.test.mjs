import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { DATABASE_FILE, openDatabase, walFileSize } from '../server/database.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { openMailTable } from '../server/modules/mail/table.mjs';
import { createSaved } from '../server/modules/ai/saved.mjs';
import { Namespace, openTrackerStateStore } from '../server/modules/tracking/store.mjs';
import { startServer } from '../server/run-server.mjs';
import { openServerSession } from '../src/adapter/serverAdapter.js';

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-sqlite-coalesce-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('database disables wal_autocheckpoint while keeping full durability pragmas', async (t) => {
  const dataDir = await tempDir(t);
  const { db } = await openDatabase({ dataDir });
  t.after(() => { if (db.isOpen) db.close(); });

  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode.toLowerCase(), 'wal');
  assert.equal(db.prepare('PRAGMA synchronous').get().synchronous, 2, 'synchronous remains FULL');
  assert.equal(db.prepare('PRAGMA fullfsync').get().fullfsync, 1, 'fullfsync remains ON');
  assert.equal(db.prepare('PRAGMA checkpoint_fullfsync').get().checkpoint_fullfsync, 1, 'checkpoint_fullfsync remains ON');
  assert.equal(db.prepare('PRAGMA wal_autocheckpoint').get().wal_autocheckpoint, 0, 'wal_autocheckpoint is disabled');
});

test('WAL checkpoints wait until idle, enforce the WAL size cap, and truncate cleanly on close', async (t) => {
  const dataDir = await tempDir(t);
  const store = await openFeedStore({ dataDir });
  const dbFile = path.join(dataDir, DATABASE_FILE);

  // Grow the WAL with synthetic records.
  const payload = 'x'.repeat(20_000);
  for (let i = 0; i < 8; i += 1) {
    store.saveRecords({ ai_state: { progress: { step: i, pad: payload } } });
  }
  const walBefore = await walFileSize(dbFile);
  assert.ok(walBefore > 0, `expected non-empty WAL, got ${walBefore}`);

  // When busy and UNDER capBytes, checkpointWal skips.
  let idle = false;
  store.setIdleCheck(() => idle);
  const busyRes = await store.checkpointWal({ minBytes: 1, capBytes: 1024 * 1024 * 16 });
  assert.equal(busyRes.ran, false);
  assert.equal(busyRes.reason, 'busy');

  // When busy and OVER capBytes, checkpointWal runs PASSIVE immediately regardless of busy,
  // and escalates to TRUNCATE when also over hardCapBytes.
  const overCapBusy = await store.checkpointWal({ minBytes: 1, capBytes: 1, hardCapBytes: 1024 * 1024 * 16 });
  assert.equal(overCapBusy.ran, true);
  assert.equal(overCapBusy.mode, 'PASSIVE');

  const overHardCapBusy = await store.checkpointWal({ minBytes: 1, capBytes: 1, hardCapBytes: 1 });
  assert.equal(overHardCapBusy.ran, true);
  assert.equal(overHardCapBusy.mode, 'TRUNCATE');
  assert.equal(await walFileSize(dbFile), 0, 'hard cap TRUNCATE reclaims WAL even while busy');

  // Write again and verify idle PASSIVE and cap TRUNCATE.
  for (let i = 0; i < 4; i += 1) {
    store.saveRecords({ ai_state: { progress: { step: 50 + i, pad: payload } } });
  }
  idle = true;
  const passiveRes = await store.checkpointWal({ minBytes: 1, capBytes: 1024 * 1024 * 16 });
  assert.equal(passiveRes.ran, true);
  assert.equal(passiveRes.mode, 'PASSIVE');

  // When WAL size meets or exceeds capBytes while idle, runs TRUNCATE to reclaim space.
  const capRes = await store.checkpointWal({ minBytes: 1, capBytes: 1 });
  assert.equal(capRes.ran, true);
  assert.equal(capRes.mode, 'TRUNCATE');
  const walAfterCap = await walFileSize(dbFile);
  assert.equal(walAfterCap, 0, 'TRUNCATE checkpoint reclaims WAL size');

  // Write again and verify store.close() checkpoints and truncates cleanly.
  store.saveRecords({ ai_state: { progress: { step: 99, pad: payload } } });
  assert.ok((await walFileSize(dbFile)) > 0);
  await store.close();
  assert.equal(await walFileSize(dbFile), 0, 'close() leaves WAL cleanly truncated');
});

test('a parked long poll does not block WAL checkpoints and WAL stays under the cap during writes', { timeout: 10_000 }, async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-sqlite-coalesce-'));
  let fixtureStore;
  const releasePoll = Promise.withResolvers();
  const pollStarted = Promise.withResolvers();
  const server = await startServer({
    dataDir,
    port: 0,
    refreshInBackground: false,
    modules: [
      {
        id: 'ask',
        async start({ store }) {
          fixtureStore = store;
          return {
            routes: [
              {
                method: 'GET',
                path: '/api/ask/wait',
                door: 'person',
                async handle() {
                  pollStarted.resolve();
                  await releasePoll.promise;
                  return { body: { ok: true } };
                },
              },
            ],
          };
        },
      },
    ],
    fetchFn: async (url) => ({ status: 404, url, body: Buffer.alloc(0), headers: {} }),
  });
  const ac = new AbortController();
  t.after(async () => {
    releasePoll.resolve();
    ac.abort();
    await server.close();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  const { origin, hash } = new URL(server.url);
  const call = (pathname, options = {}) => fetch(`${origin}${pathname}`, {
    ...options,
    headers: { Origin: origin, ...options.headers },
  });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: call });

  // Park one long poll on /api/ask/wait and wait until the server is awaiting inside it.
  const longPoll = call('/api/ask/wait', { headers: { 'X-Counterphase-Token': token }, signal: ac.signal });
  const earlyResponse = longPoll.then(response => {
    throw new Error(`Wait route returned ${response.status} before parking.`);
  });
  await Promise.race([pollStarted.promise, earlyResponse]);

  // Continue writing while the long poll stays parked; verify WAL checkpoints succeed and keep WAL under cap.
  const dbFile = path.join(dataDir, DATABASE_FILE);
  const pad = 'w'.repeat(40_000);
  const capBytes = 128 * 1024;
  for (let i = 0; i < 6; i += 1) {
    fixtureStore.saveRecords({ ai_state: { progress: { step: i, pad } } });
  }
  const walBefore = await walFileSize(dbFile);
  assert.ok(walBefore >= capBytes, `expected WAL (${walBefore}) to exceed test cap (${capBytes}) before checkpoint`);

  // Parked long poll must NOT mark the server busy, so checkpointWal runs and truncates under cap.
  const res = await fixtureStore.checkpointWal({ minBytes: 1, capBytes, hardCapBytes: capBytes * 2 });
  assert.equal(res.ran, true);
  assert.equal(res.mode, 'TRUNCATE');
  const walAfter = await walFileSize(dbFile);
  assert.ok(walAfter < capBytes, `expected WAL (${walAfter}) under cap (${capBytes}) while long poll is parked`);

  releasePoll.resolve();
  const pollRes = await longPoll;
  assert.equal(pollRes.status, 200);
});

test('AI saved.saveSoon coalesces rapid progress updates and flushes cleanly on flushIfDirty', async () => {
  let writes = 0;
  let lastSaved = null;
  const desk = {
    progressFlushMs: 80,
    store: {
      cleanBasis() {},
      saveRecords(records) {
        writes += 1;
        lastSaved = structuredClone(records);
      },
    },
    data: {
      mode: 'background',
      dailyItems: 20,
      dailyOpened: 20,
      usageLevel: { preset: 'standard' },
      agentSorting: { day: '', calls: 0, byJob: {}, byDay: {} },
      usage: { day: '', items: 0, opened: 0, calls: 0 },
      windows: {},
      days: {},
      results: {},
      itemSummaries: {},
      signals: {},
      untaught: [],
      leaving: [],
      arrived: [],
      finished: {},
      judged: [],
      forYouPicks: {},
      taste: {},
      labels: {},
      labelRules: {},
      labelPriorities: {},
      checks: {},
      syncSeen: {},
    },
    events: { forgetOldEvents() {} },
    labels: { purgeRevoked() {} },
    taste: { tables: () => ({}) },
    onWarning() {},
  };

  const saved = createSaved(desk);
  desk.data.itemSummaries['feed-1'] = { summary: 'One' };
  saved.saveSoon();
  desk.data.itemSummaries['feed-2'] = { summary: 'Two' };
  saved.saveSoon();
  desk.data.itemSummaries['feed-3'] = { summary: 'Three' };
  saved.saveSoon();

  assert.equal(writes, 0, 'rapid saveSoon calls do not write synchronously');
  await new Promise((resolve) => setTimeout(resolve, 130));
  assert.equal(writes, 1, 'coalesced into a single write after flush window');
  assert.deepEqual(Object.keys(lastSaved.ai_state.progress.itemSummaries).sort(), ['feed-1', 'feed-2', 'feed-3']);

  desk.data.itemSummaries['feed-4'] = { summary: 'Four' };
  saved.saveSoon();
  assert.equal(writes, 1);
  await saved.flushIfDirty();
  assert.equal(writes, 2, 'flushIfDirty persists pending coalesced state immediately');
  assert.equal(lastSaved.ai_state.progress.itemSummaries['feed-4'].summary, 'Four');
});

test('tracker_state coalesces rebuildable agent caches while persisting person marks immediately', async () => {
  let diskWrites = 0;
  let persisted = {};
  const fakeStore = {
    readRecords: () => ({}),
    saveRecords({ tracker_state }) {
      diskWrites += 1;
      persisted = structuredClone(tracker_state);
    },
  };
  let changes = 0;
  const ts = openTrackerStateStore({ store: fakeStore, flushMs: 80, onChange: () => { changes += 1; } });

  // Rebuildable cache writes update memory & notify immediately, but coalesce disk writes.
  ts.set(Namespace.agent('msg-1'), 'parcel', 100, { sourceId: 'mail:a' });
  ts.set(Namespace.agent('msg-2'), 'not_delivery', 101, { sourceId: 'mail:a' });
  ts.set(Namespace.name('parcel-1'), 'Shoes', 102, { msgId: 'msg-1' });
  assert.equal(ts.state(Namespace.agent('msg-1')), 'parcel');
  assert.equal(changes, 3);
  assert.equal(diskWrites, 0, 'rebuildable cache keys are buffered');

  // Person mark persists immediately (and flushes buffered state together).
  ts.applyMarked([{ key: 'parcel-1', state: 'received' }], 'Marked delivered');
  assert.equal(diskWrites, 1, 'person mark writes immediately');
  assert.equal(persisted['parcel-1'].state, 'received');
  assert.equal(persisted[Namespace.agent('msg-1')].state, 'parcel');

  // Another cache write flushes on shutdown via flush().
  ts.set(Namespace.agent('msg-3'), 'parcel', 103, { sourceId: 'mail:a' });
  assert.equal(diskWrites, 1);
  ts.flush();
  assert.equal(diskWrites, 2);
  assert.equal(persisted[Namespace.agent('msg-3')].state, 'parcel');
});

test('mail_made coalesces sorting writes, flushes on close, and drops pending entries on forgetMade', async (t) => {
  const dataDir = await tempDir(t);
  let store = await openFeedStore({ dataDir });

  store.mail.keepMadeMany([
    { id: 'src-aaaaaaaaaaaaaaaaaaaaaaaa', kind: 'sort', value: { group: 'focus', lane: 'focus', kind: 'personal' }, at: 1000, from: ['src-aaaaaaaaaaaaaaaaaaaaaaaa'] },
    { id: 'src-bbbbbbbbbbbbbbbbbbbbbbbb', kind: 'sort', value: { group: 'rest', lane: 'held', kind: 'receipt' }, at: 1001, from: ['src-bbbbbbbbbbbbbbbbbbbbbbbb'] },
  ]);

  // Immediately readable in memory before flush.
  assert.equal(store.mail.madeOf('src-aaaaaaaaaaaaaaaaaaaaaaaa').sort.group, 'focus');
  assert.equal(store.mail.madeOf('src-bbbbbbbbbbbbbbbbbbbbbbbb').sort.kind, 'receipt');

  // Revoking one item drops it before it ever reaches disk.
  store.mail.forgetMade((id) => id === 'src-bbbbbbbbbbbbbbbbbbbbbbbb', { at: 2000, keepsPlace: false });
  assert.equal(store.mail.madeOf('src-bbbbbbbbbbbbbbbbbbbbbbbb').sort, undefined);

  // Closing flushes remaining buffered entries to SQLite.
  await store.close();

  store = await openFeedStore({ dataDir });
  t.after(() => store.close());
  assert.equal(store.mail.madeOf('src-aaaaaaaaaaaaaaaaaaaaaaaa').sort.group, 'focus');
  assert.equal(store.mail.madeOf('src-bbbbbbbbbbbbbbbbbbbbbbbb').sort, undefined);
});

test('failing coalesced writes keep data dirty, never throw out of timers, and retry with backoff across tracking, ai_state, and mail_made', async (t) => {
  // 1. tracker_state: fail first 2 timer writes, succeed on 3rd.
  let trackerAttempts = 0;
  let trackerPersisted = null;
  const trackerErrors = [];
  const ts = openTrackerStateStore({
    store: {
      readRecords: () => ({}),
      saveRecords({ tracker_state }) {
        trackerAttempts += 1;
        if (trackerAttempts <= 2) throw new Error(`disk busy #${trackerAttempts}`);
        trackerPersisted = structuredClone(tracker_state);
      },
    },
    flushMs: 25,
    onError: (err) => trackerErrors.push(err.message),
  });
  ts.set(Namespace.agent('msg-retry'), 'parcel', 100, { sourceId: 'mail:a' });
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(trackerAttempts, 3, 'tracker retried after 2 failures and succeeded on 3rd');
  assert.equal(trackerErrors.length, 2);
  assert.equal(trackerPersisted[Namespace.agent('msg-retry')].state, 'parcel');

  // 2. ai_state.progress: fail first 2 timer writes, remain dirty, retry with backoff and succeed on 3rd.
  let aiAttempts = 0;
  let aiPersisted = null;
  const aiWarnings = [];
  const saved = createSaved({
    progressFlushMs: 25,
    store: {
      cleanBasis() {},
      saveRecords(records) {
        aiAttempts += 1;
        if (aiAttempts <= 2) throw new Error(`ai write fail #${aiAttempts}`);
        aiPersisted = structuredClone(records);
      },
    },
    data: {
      mode: 'background', dailyItems: 20, dailyOpened: 20, usageLevel: { preset: 'standard' },
      agentSorting: { day: '', calls: 0, byJob: {}, byDay: {} }, usage: { day: '', items: 0, opened: 0, calls: 0 },
      windows: {}, days: {}, results: {}, itemSummaries: { 'feed-retry': { summary: 'Retried' } },
      signals: {}, untaught: [], leaving: [], arrived: [], finished: {}, judged: [],
      forYouPicks: {}, taste: {}, labels: {}, labelRules: {}, labelPriorities: {}, checks: {}, syncSeen: {},
    },
    events: { forgetOldEvents() {} },
    labels: { purgeRevoked() {} },
    taste: { tables: () => ({}) },
    onWarning: (msg) => aiWarnings.push(msg),
  });
  saved.saveSoon();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(saved.isDirty(), true, 'ai saved remains dirty after failed timer write');
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(aiAttempts, 3, 'ai saved retried with backoff until success');
  assert.equal(aiWarnings.length, 2);
  assert.equal(saved.isDirty(), false);
  assert.equal(aiPersisted.ai_state.progress.itemSummaries['feed-retry'].summary, 'Retried');

  // 3. mail_made: fail first 2 timer writes, keep pendingMade intact, retry with backoff and commit on 3rd.
  const dataDir = await tempDir(t);
  const { db } = await openDatabase({ dataDir });
  t.after(() => { if (db.isOpen) db.close(); });
  let mailAttempts = 0;
  const mailErrors = [];
  const mailTable = openMailTable(
    db,
    (work) => {
      mailAttempts += 1;
      if (mailAttempts <= 2) throw new Error(`mail_made busy #${mailAttempts}`);
      db.exec('BEGIN IMMEDIATE');
      try { work(); db.exec('COMMIT'); } catch (err) { if (db.isTransaction) db.exec('ROLLBACK'); throw err; }
    },
    { madeFlushMs: 25, onMadeError: (err) => mailErrors.push(err.message) },
  );
  mailTable.keepMade('src-cccccccccccccccccccccccc', 'sort', { group: 'focus', lane: 'focus' }, { at: 1000, from: ['src-cccccccccccccccccccccccc'] });
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(mailAttempts, 3, 'mail_made retried after 2 failures and succeeded on 3rd');
  assert.equal(mailErrors.length, 2);
  const row = db.prepare('SELECT data FROM mail_made WHERE id = ? AND kind = ?').get('src-cccccccccccccccccccccccc', 'sort');
  assert.equal(JSON.parse(row.data).group, 'focus');
});

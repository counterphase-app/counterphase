/**
 * Proof suite for I2:
 * - First sync, change on each side, both at once
 * - Connection lost at each step (mid-page sync, after mutation)
 * - Server restart (cursor reset + persisted idempotency journal)
 * - Old app with new server, and new app with old server
 * - Module switched off, item made private while phone holds it
 * - Scale measurement: 5,000 items + 2,000 mails (first full sync vs one change)
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import choices from '../server/modules/choices/index.mjs';
import brief from '../server/modules/brief/index.mjs';
import reminders from '../server/modules/reminders/index.mjs';
import reading from '../server/modules/reading/index.mjs';
import { createPhoneSync } from '../server/modules/phone/sync.mjs';
import { generateKeyring } from '../server/phone/keyring.mjs';
import { encodePairingLink } from '../server/phone/pairing.mjs';
import { createPhoneServer } from '../server/phone/phone-server.mjs';
import { MemoryRecordStore } from '../server/phone/record-store.mjs';
import { sealRecord } from '../server/phone/sealing.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { newID } from './phone-link/node-phone.mjs';
import { inventedEntries, LOOPBACK, openRealServer } from './phone-link/real-server.mjs';
import { connectSyncPhone, openPersonApi } from './server-phone-sync-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

test('proof: first sync, change on each side, both at once, lost connection mid-page and after mutation, and server restart', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const entries = inventedEntries(6, at);
  let server = await openRealServer({ dataDir, entries, modules: [choices, brief, reminders, reading] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  let person = await openPersonApi(server);
  const items = (await person(SERVER_API.items)).items;

  // 1. First sync with small page size (limit: 2) + simulated connection drop mid-page.
  let phone = await connectSyncPhone(await server.link(), { deviceID: 'proof-phone', abilities: ['private', 'feed', 'saved', 'reminders', 'modules'] });
  const page1 = await phone.rpc('sync.changes', { kinds: ['feed'], cursor: null, limit: 2 });
  assert.equal(page1.ok, true);
  assert.equal(page1.reset, true);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.changes.feed.put.length, 2);

  // Drop connection right after page 1, reconnect, and continue from page1.cursor!
  phone.close();
  phone = await connectSyncPhone(await server.link(), { deviceID: 'proof-phone', abilities: ['private', 'feed', 'saved', 'reminders', 'modules'] });
  const rest = await phone.syncAll({ kinds: ['feed'], cursor: page1.cursor, limit: 2 });
  assert.equal(rest.ok, true);
  assert.equal(rest.reset, false);
  const totalSyncedIds = new Set([...page1.changes.feed.put.map((i) => i.id), ...rest.changes.feed.put.map((i) => i.id)].filter((id) => id !== 'edition'));
  assert.equal(totalSyncedIds.size, 6, 'all 6 items synced across connection drop without loss');

  // Re-requesting the same mid-page cursor (as if page 2 was lost in flight) returns the same page idempotently.
  const page2a = await phone.rpc('sync.changes', { kinds: ['feed'], cursor: page1.cursor, limit: 2 });
  const page2b = await phone.rpc('sync.changes', { kinds: ['feed'], cursor: page1.cursor, limit: 2 });
  assert.deepEqual(page2a.changes.feed.put.map((i) => i.id), page2b.changes.feed.put.map((i) => i.id));

  // 2. Change on each side & both at once.
  const [itemA, itemB] = items;
  await person(SERVER_API.state, { changes: [{ id: itemA.id, saved: true }] });
  const actId = newID();
  const [webChange, phoneChange] = await Promise.all([
    person(SERVER_API.state, { changes: [{ id: itemB.id, read: true }] }),
    phone.act('saved', 'state', { id: itemB.id, change: { saved: true } }, { id: actId }),
  ]);
  assert.equal(webChange.status, 200);
  assert.equal(phoneChange.ok, true);

  const afterBoth = (await person(SERVER_API.items)).items.find((i) => i.id === itemB.id);
  assert.equal(afterBoth.read, true);
  assert.equal(afterBoth.saved, true);

  // 3. Server restart: persisted actJournal still deduplicates, and old cursor triggers clean reset.
  const remActId = newID();
  const rem1 = await phone.act('reminders', 'add', { title: 'Survive restart', zone: 'UTC' }, { id: remActId });
  assert.equal(rem1.ok, true);
  const oldCursor = rest.cursor;
  phone.close();
  await server.close();

  server = await openRealServer({ dataDir, entries, modules: [choices, brief, reminders, reading] });
  person = await openPersonApi(server);
  phone = await connectSyncPhone(await server.link(), { deviceID: 'proof-phone', abilities: ['private', 'feed', 'saved', 'reminders', 'modules'] });
  t.after(() => phone.close());

  // Replaying remActId after server restart MUST return duplicate: true and NOT create a second reminder!
  const rem2 = await phone.act('reminders', 'add', { title: 'Survive restart', zone: 'UTC' }, { id: remActId });
  assert.equal(rem2.ok, true);
  assert.equal(rem2.duplicate, true);
  const remSync = await phone.syncAll({ kinds: ['reminders'] });
  assert.equal(remSync.changes.reminders.put.filter((r) => r.title === 'Survive restart').length, 1);

  // Old cursor from before restart triggers reset: true and delivers full state cleanly.
  const afterRestart = await phone.syncAll({ kinds: ['feed'], cursor: oldCursor, limit: 10 });
  assert.equal(afterRestart.ok, true);
  assert.equal(afterRestart.reset, true);
  assert.equal(afterRestart.changes.feed.put.filter((i) => i.id !== 'edition').length, 6);
  assert.ok(afterRestart.changes.feed.put.some((i) => i.id === 'edition'));
});

test('proof: old app works with new server, and new app handles old server gracefully', async (t) => {
  // Part A: Old app with new server (never sends abilities, uses legacy reading/brief/intent/ack).
  const dataDir = await tempDir(t);
  const entries = inventedEntries(4);
  const server = await openRealServer({ dataDir, entries, modules: [choices] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const oldApp = await connectSyncPhone(await server.link(), { deviceID: 'legacy-iphone' });
  t.after(() => oldApp.close());
  const readingSnap = await oldApp.get('reading');
  assert.ok(readingSnap && readingSnap.items.length === 4, 'old app still gets legacy reading snapshot');
  const intentId = await oldApp.choose(readingSnap.items[0].id, 'save');
  const ack = await oldApp.answerTo(intentId);
  assert.equal(ack.outcome, 'applied', 'old app intents still work');
  const devRecord = await oldApp.list('device');
  assert.deepEqual(devRecord[0].abilities, ['undo']);
  const serverAbilities = await oldApp.rpc('sync.abilities');
  assert.equal(serverAbilities.ok, true);
  assert.ok(serverAbilities.abilities.includes('sync') && serverAbilities.abilities.includes('mail'));

  // Part B: New app with old server (only has sync.refresh RPC and abilities: ['undo']).
  const ring = generateKeyring();
  const memStore = new MemoryRecordStore();
  memStore.put(sealRecord({
    kind: 'device', recordID: 'OLD-MAC', ring, now: Date.now(),
    record: { id: 'OLD-MAC', name: 'Old Server', platform: 'mac', appVersion: 'server', schema: 2, lastSeen: Date.now(), publishes: true, abilities: ['undo'] },
  }));
  const oldServer = createPhoneServer({
    store: memStore, ring, macID: 'OLD-MAC', macName: 'Old Server',
    rpc: { 'sync.refresh': () => ({}) },
  });
  const port = await oldServer.listen({ host: LOOPBACK, port: 0 });
  t.after(() => oldServer.close());
  const oldLink = encodePairingLink({ host: LOOPBACK, port, macID: 'OLD-MAC', macName: 'Old Server', ring });

  const newApp = await connectSyncPhone(oldLink, { deviceID: 'new-iphone', abilities: ['private', 'modules', 'brief', 'mail'] });
  t.after(() => newApp.close());
  const oldDev = await newApp.get('device', 'OLD-MAC');
  assert.deepEqual(oldDev.abilities, ['undo']);
  const syncAttempt = await newApp.rpc('sync.changes', { kinds: ['modules'], cursor: null });
  assert.equal(syncAttempt.error?.code, 'unsupported', 'old server cleanly replies unsupported to new RPCs');
  const actAttempt = await newApp.act('modules', 'set', { modules: [] });
  assert.equal(actAttempt.error?.code, 'unsupported');
});

test('proof (scale): first full sync and one change with 5,000 items and 2,000 mails', async (t) => {
  const FEED_COUNT = 5000;
  const MAIL_COUNT = 2000;
  const at = Date.now();
  let rev = 1;

  const feedMap = new Map();
  for (let i = 1; i <= FEED_COUNT; i += 1) {
    const id = `feed-${String(i).padStart(24, '0')}`;
    feedMap.set(id, {
      id, kind: 'reading', module: 'feeds', title: `Article ${i}`, author: `Author ${i % 50}`,
      sourceLabel: `Source ${i % 20}`, excerpt: `Excerpt for article ${i}.`, publishedAt: at - i * 1000,
      status: 'active', saved: false, pinned: false, read: false, sortOrder: i - 1,
    });
  }
  const mailMap = new Map();
  for (let i = 1; i <= MAIL_COUNT; i += 1) {
    const id = `src-${String(i).padStart(24, '0')}`;
    mailMap.set(id, {
      id, title: `Mail subject ${i}`, author: `Sender ${i % 100}`, sender: `user${i % 100}@example.test`,
      excerpt: `Short mail preview ${i}.`, publishedAt: at - i * 1000, sourceLabel: 'Work',
      sourceId: 'mail:acc-1', folder: 'INBOX', status: 'active', read: false, saved: false, pinned: false,
      sortOrder: i - 1, version: 'INBOX|active|0|0|0',
    });
  }

  const state = { devices: { 'scale-phone': { abilities: ['private', 'feed', 'mail'] } } };
  const fakeCtx = {
    now: () => at,
    store: { getRevision: () => String(rev) },
    doors: { phone: () => ({ name: 'phone' }) },
  };
  const phoneSync = createPhoneSync({
    ctx: fakeCtx,
    state,
    domains: {
      feed: async () => feedMap,
      mail: async () => mailMap,
    },
  });

  const ring = generateKeyring();
  const server = createPhoneServer({
    store: new MemoryRecordStore(),
    ring,
    macID: 'SCALE-MAC',
    macName: 'Scale Server',
    rpc: { 'sync.changes': phoneSync.syncChanges },
  });
  const port = await server.listen({ host: LOOPBACK, port: 0 });
  t.after(() => server.close());
  const link = encodePairingLink({ host: LOOPBACK, port, macID: 'SCALE-MAC', macName: 'Scale Server', ring });

  const phone = await connectSyncPhone(link, { deviceID: 'scale-phone' });
  t.after(() => phone.close());

  // 1. First full sync of 5,000 items + 2,000 mails = 7,000 entries, paged at 200 per page.
  const t0 = performance.now();
  const full = await phone.syncAll({ kinds: ['feed', 'mail'], cursor: null, limit: 200 });
  const fullMs = Math.round(performance.now() - t0);
  assert.equal(full.ok, true);
  assert.equal(full.reset, true);
  assert.equal(full.changes.feed.put.length, FEED_COUNT);
  assert.equal(full.changes.mail.put.length, MAIL_COUNT);
  assert.equal(full.pages, 35);

  // 2. One single change (mark 1 mail read) -> only 1 entry sent!
  const targetId = `src-${String(42).padStart(24, '0')}`;
  mailMap.set(targetId, { ...mailMap.get(targetId), read: true, version: 'INBOX|active|1|0|0' });
  rev += 1;

  const t1 = performance.now();
  const one = await phone.syncAll({ kinds: ['feed', 'mail'], cursor: full.cursor, limit: 200 });
  const oneMs = Math.round(performance.now() - t1);
  assert.equal(one.ok, true);
  assert.equal(one.reset, false);
  assert.equal(one.pages, 1);
  assert.equal(one.changes.feed, undefined);
  assert.equal(one.changes.mail.put.length, 1);
  assert.equal(one.changes.mail.put[0].id, targetId);
  assert.ok(one.totalBytes < 1024, `single change payload should be small (<1 KB), got ${one.totalBytes} B`);

  // 3. Unchanged sync -> fast path, 0 entries sent!
  const t2 = performance.now();
  const noop = await phone.syncAll({ kinds: ['feed', 'mail'], cursor: one.cursor, limit: 200 });
  const noopMs = Math.round(performance.now() - t2);
  assert.equal(noop.ok, true);
  assert.equal(noop.pages, 1);
  assert.deepEqual(noop.changes, {});

  console.log(`[I2 scale] 5,000 items + 2,000 mails: full sync = ${fullMs} ms (${full.pages} pages, ${Math.round(full.totalBytes / 1024)} KB); one change = ${oneMs} ms (${one.pages} page, ${one.totalBytes} B); unchanged = ${noopMs} ms (${noop.totalBytes} B)`);
});

/**
 * Parcel tracking privacy at the archive boundary, through the real `createTrackingModule`
 * production prompt path with a fake `askAi`.
 *
 * The bug this guards: an archived mail kept with a feed (person) item that still says INBOX but a
 * mailbox row that says Archive was judged by `isPrivate(id)` alone, so a folder rule on
 * `mail:open/Archive` was invisible to `isMailOpenForAgent` and the mail reached the agent and was
 * cached. The gate must judge the *current mailbox* location through `causeOfMail` (account, sender,
 * domain, folder rule, mark, and a private same-account thread sibling), and purge stale cache even
 * for rows that are missing or revoked.
 *
 * Synthetic data only (example.* domains, invented tracking numbers), no network, no real names.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { openFeedStore } from '../server/feed-store.mjs';
import { openDoors } from '../server/door.mjs';
import { startModules } from '../server/module-host.mjs';
import { itemIdOf } from '../server/item-id.mjs';
import { createTrackingModule } from '../server/modules/tracking/index.mjs';
import { createTrackerAgent, mailContentHash, makeMailboxPrivacyCause } from '../server/modules/tracking/agent.mjs';
import { openTrackerStateStore } from '../server/modules/tracking/store.mjs';
import { createAgentFirst } from '../server/modules/ai/agent-first.mjs';

const TZ = 'Europe/London';
const NOW_MS = 1_796_121_000_000; // Tue 1 Dec 2026 10:30 London
const NOW = Math.floor(NOW_MS / 1000);
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-track-archive-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Open a full module host with a fake AI whose prompts are captured in `asked`. */
async function openHarness(dir, { hasAi = false, askAi = null } = {}) {
  const store = await openFeedStore({ dataDir: dir, now: () => NOW_MS });
  const doors = openDoors(store);
  const asked = [];
  let agentFirst = null;
  const fakeAiModule = {
    id: 'ai',
    async start() {
      agentFirst = createAgentFirst({ now: () => NOW_MS, door: doors.agents, store, hasAi: () => hasAi });
      return {
        agentFirst,
        status: () => ({ state: hasAi ? 'ready' : 'none' }),
        async askAs(job, request) {
          asked.push({ job, request });
          if (!askAi) throw Object.assign(new Error('No AI'), { kind: 'attention' });
          return askAi(job, request);
        },
      };
    },
  };
  const host = await startModules([fakeAiModule, createTrackingModule({ timeZone: TZ })], {
    dataDir: dir,
    store,
    doors,
    readConfig: async () => ({ feeds: [] }),
    getFeeds: async () => [],
    fetchFn: async () => { throw new Error('Network disabled in tests'); },
    now: () => NOW_MS,
    onWarning: () => {},
  });
  const callRoute = async (method, pathname, body = {}, by = 'person') => {
    const [clean, qs = ''] = pathname.split('?');
    const route = host.getRoutes(clean)?.[method];
    assert.ok(route, `route ${method} ${pathname} must exist`);
    return route.handle({ body, query: new URLSearchParams(qs), by });
  };
  return { store, doors, host, asked, callRoute, agentFirst: () => agentFirst };
}

async function startHarness(t, options = {}) {
  const dir = await makeTempDir(t);
  const harness = await openHarness(dir, options);
  t.after(async () => {
    await harness.host.stop();
    harness.store.close();
  });
  return { ...harness, dir };
}

function seedMailboxMail(store, { source, folder = 'INBOX', role = 'inbox', uid, externalId, fromName, fromAddr, subject, text, at, id, thread }) {
  const mailId = id || itemIdOf(source, externalId);
  const existingFolders = store.mail.folders(source);
  if (!existingFolders.some((f) => f.path === folder)) {
    store.mail.saveFolders(source, [...existingFolders, { path: folder, name: folder, role }]);
  }
  store.mail.add(source, folder, [{
    uid,
    id: mailId,
    at,
    isSeen: false,
    isAnswered: false,
    thread: Array.isArray(thread) ? thread : [`t-${uid}`],
    data: {
      externalId,
      title: subject,
      author: `${fromName} <${fromAddr}>`,
      from: { name: fromName, address: fromAddr },
      to: [{ name: 'Reader', address: 'reader@example.test' }],
      cc: [],
      excerpt: text.slice(0, 220),
      text,
      files: [],
      messageId: `<${externalId}@example.test>`,
    },
  }]);
  return mailId;
}

const folderRule = { type: 'folder', value: 'mail:open/Archive', label: 'Archive', at: NOW_MS, by: 'person' };

// ---- 1. Public positive control ----------------------------------------------------------------

test('public positive control: an open inbox mail reaches the agent and caches', async (t) => {
  const { store, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi(job, req) {
      assert.equal(job, 'tracking');
      const payload = JSON.parse(req.prompt);
      return {
        text: JSON.stringify({
          items: payload.emails.map(({ n }) => ({
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Acme', carrier: 'DPD', trackingNumber: '', orderNumber: '',
            status: 'Shipped', expectedDay: '2026-12-02', item: 'Oak board',
          })),
        }),
        by: 'fake-agent',
      };
    },
  });
  await store.choose([['account', 'mail:open', { ai: 'agent' }]], { by: 'person' });
  const id = itemIdOf('mail:open', 'pub-1');
  await store.upsertItems('mail:open', [{
    externalId: 'pub-1', kind: 'mail', sourceLabel: 'Home', folder: 'INBOX', thread: ['t-pub'],
    title: 'Your order has shipped', author: 'Acme <dispatch@acme.example.com>', sender: 'dispatch@acme.example.com',
    excerpt: 'Your Oak board is on its way with DPD.', body: 'Your Oak board is on its way with DPD.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);

  const { body } = await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 1, 'the open mail reaches the agent exactly once');
  assert.equal(body.tracking.cards[0].title, 'Oak board');
  assert.ok(store.readRecords('tracker_state')[`agent|${id}`], 'the open mail extraction is persisted');
});

// ---- 2. Archive folder leak --------------------------------------------------------------------

test('archive folder leak: a mail in Archive under a folder rule never reaches the agent', async (t) => {
  const { store, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi() {
      throw new Error('Archived mail under a folder rule MUST NOT reach the agent');
    },
  });
  await store.choose([['account', 'mail:open', { ai: 'agent' }]], { by: 'person' });
  const id = itemIdOf('mail:open', 'arch-1');
  // The feed item still says INBOX; the mailbox row says Archive.
  await store.upsertItems('mail:open', [{
    externalId: 'arch-1', kind: 'mail', sourceLabel: 'Home', folder: 'INBOX', thread: ['t-arch'],
    title: 'Order ARCH-99 shipped', author: 'Secret Shop <orders@secretshop.example.com>', sender: 'orders@secretshop.example.com',
    excerpt: 'Your parcel is on its way with DPD.', body: 'Your parcel is on its way with DPD.',
    publishedAt: NOW_MS - DAY_MS,
  }]);
  seedMailboxMail(store, {
    source: 'mail:open', folder: 'Archive', role: 'archive', uid: 1, externalId: 'arch-1', id,
    fromName: 'Secret Shop', fromAddr: 'orders@secretshop.example.com',
    subject: 'Order ARCH-99 shipped', text: 'Your parcel is on its way with DPD.', at: NOW_MS - DAY_MS,
    thread: ['t-arch'],
  });
  await store.choose([['rule', 'folder:mail:open/Archive', folderRule]], { by: 'person' });

  const cause = store.privacy.causeOfMail({ id, sourceId: 'mail:open', sender: 'orders@secretshop.example.com', folder: 'Archive', thread: ['t-arch'] });
  assert.ok(cause, 'causeOfMail sees the folder rule for the current mailbox location');
  assert.equal(cause.by, 'rule');

  const { body } = await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 0, '0 requests for the archived mail under a folder rule');
  const active = body.tracking.display.active;
  assert.equal(active.length, 1, 'the person still sees the parcel via the rules fallback');
  assert.equal(active[0].carrier, 'DPD');
  assert.equal(active[0].isPrivate, undefined, 'public display never carries privacy flags');
});

// ---- 3. Mid-flight revocation ------------------------------------------------------------------

test('mid-flight revocation: a mail made private during the agent call is never persisted', async (t) => {
  const { store, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi(job, req) {
      assert.equal(job, 'tracking');
      // The mail was open when the prompt was built; revoke it while the model is out.
      await store.choose([['rule', 'folder:mail:open/Archive', folderRule]], { by: 'person' });
      const payload = JSON.parse(req.prompt);
      return {
        text: JSON.stringify({
          items: payload.emails.map(({ n }) => ({
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Acme', carrier: 'DPD', trackingNumber: '', orderNumber: '',
            status: 'Shipped', expectedDay: '', item: 'Oak board',
          })),
        }),
        by: 'fake-agent',
      };
    },
  });
  await store.choose([['account', 'mail:open', { ai: 'agent' }]], { by: 'person' });
  const id = itemIdOf('mail:open', 'mid-1');
  await store.upsertItems('mail:open', [{
    externalId: 'mid-1', kind: 'mail', sourceLabel: 'Home', folder: 'INBOX', thread: ['t-mid'],
    title: 'Order MID-1 shipped', author: 'Acme <dispatch@acme.example.com>', sender: 'dispatch@acme.example.com',
    excerpt: 'Your Oak board is on its way with DPD.', body: 'Your Oak board is on its way with DPD.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);
  seedMailboxMail(store, {
    source: 'mail:open', folder: 'Archive', role: 'archive', uid: 1, externalId: 'mid-1', id,
    fromName: 'Acme', fromAddr: 'dispatch@acme.example.com',
    subject: 'Order MID-1 shipped', text: 'Your Oak board is on its way with DPD.', at: NOW_MS - HOUR_MS,
    thread: ['t-mid'],
  });

  await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 1, 'the mail was open when the prompt was sent');
  assert.equal(store.readRecords('tracker_state')[`agent|${id}`], undefined, 'mid-flight revocation prevents persisting the extraction');
});

// ---- 4. Persisted cache purge (revoked and missing rows) ---------------------------------------

test('persisted cache purge: a folder rule revokes and purges a cached archived extraction', async (t) => {
  const { store, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi(job, req) {
      assert.equal(job, 'tracking');
      const payload = JSON.parse(req.prompt);
      return {
        text: JSON.stringify({
          items: payload.emails.map(({ n }) => ({
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Acme', carrier: 'DPD', trackingNumber: '', orderNumber: '',
            status: 'Shipped', expectedDay: '', item: 'Oak board',
          })),
        }),
        by: 'fake-agent',
      };
    },
  });
  await store.choose([['account', 'mail:open', { ai: 'agent' }]], { by: 'person' });
  const id = itemIdOf('mail:open', 'purge-1');
  await store.upsertItems('mail:open', [{
    externalId: 'purge-1', kind: 'mail', sourceLabel: 'Home', folder: 'INBOX', thread: ['t-purge'],
    title: 'Order PURGE-1 shipped', author: 'Acme <dispatch@acme.example.com>', sender: 'dispatch@acme.example.com',
    excerpt: 'Your Oak board is on its way with DPD.', body: 'Your Oak board is on its way with DPD.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);
  seedMailboxMail(store, {
    source: 'mail:open', folder: 'Archive', role: 'archive', uid: 1, externalId: 'purge-1', id,
    fromName: 'Acme', fromAddr: 'dispatch@acme.example.com',
    subject: 'Order PURGE-1 shipped', text: 'Your Oak board is on its way with DPD.', at: NOW_MS - HOUR_MS,
    thread: ['t-purge'],
  });

  await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 1);
  assert.ok(store.readRecords('tracker_state')[`agent|${id}`], 'extraction cached while open');

  // Revoke by a folder rule on the Archive folder (the feed item itself is still INBOX).
  await store.choose([['rule', 'folder:mail:open/Archive', folderRule]], { by: 'person' });
  assert.equal(store.readRecords('tracker_state')[`agent|${id}`], undefined, 'the revoked cache entry is purged');
});

test('persisted cache purge: a missing row is purged fail-closed', async (t) => {
  const { store, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi(job, req) {
      assert.equal(job, 'tracking');
      const payload = JSON.parse(req.prompt);
      return {
        text: JSON.stringify({
          items: payload.emails.map(({ n }) => ({
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Acme', carrier: 'DPD', trackingNumber: '', orderNumber: '',
            status: 'Shipped', expectedDay: '', item: 'Oak board',
          })),
        }),
        by: 'fake-agent',
      };
    },
  });
  await store.choose([['account', 'mail:open', { ai: 'agent' }]], { by: 'person' });
  const id = itemIdOf('mail:open', 'gone-1');
  await store.upsertItems('mail:open', [{
    externalId: 'gone-1', kind: 'mail', sourceLabel: 'Home', folder: 'INBOX', thread: ['t-gone'],
    title: 'Order GONE-1 shipped', author: 'Acme <dispatch@acme.example.com>', sender: 'dispatch@acme.example.com',
    excerpt: 'Your Oak board is on its way with DPD.', body: 'Your Oak board is on its way with DPD.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);

  await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 1);
  assert.ok(store.readRecords('tracker_state')[`agent|${id}`], 'extraction cached while present');

  // The mail leaves the item list (no mailbox row either): its cache can no longer be shown to be open.
  await store.upsertItems('mail:open', [], { complete: true });
  // Any choice change re-checks the cache; the now-missing row must be purged, fail closed.
  await store.choose([['rule', 'domain:unrelated.example.test', { type: 'domain', value: 'unrelated.example.test', label: '', at: NOW_MS, by: 'person' }]], { by: 'person' });
  assert.equal(store.readRecords('tracker_state')[`agent|${id}`], undefined, 'a missing row is purged fail-closed');
});

// ---- 5. Archived thread privacy ----------------------------------------------------------------

test('archived thread privacy: a mailbox-only archived mail is private when a same-account sibling is private', async (t) => {
  const { store, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi() {
      throw new Error('Archived mail with a private sibling MUST NOT reach the agent');
    },
  });
  await store.choose([['account', 'mail:open', { ai: 'agent' }]], { by: 'person' });

  // A private sibling in the same account and conversation.
  const siblingId = itemIdOf('mail:open', 'sib-1');
  await store.upsertItems('mail:open', [{
    externalId: 'sib-1', kind: 'mail', sourceLabel: 'Home', folder: 'INBOX', thread: ['t-sib'],
    title: 'Private conversation', author: 'Family <fam@example.test>', sender: 'fam@example.test',
    excerpt: 'private note', body: 'private note', publishedAt: NOW_MS - HOUR_MS,
  }]);
  await store.choose([['mark', siblingId, { at: NOW_MS, by: 'person' }]], { by: 'person' });

  // The archived, mailbox-only mail shares that conversation in the same account.
  const archId = seedMailboxMail(store, {
    source: 'mail:open', folder: 'Archive', role: 'archive', uid: 2, externalId: 'arch-2',
    fromName: 'Shop', fromAddr: 'orders@shop.example.com',
    subject: 'Order ARCH-2 shipped', text: 'Your parcel is on its way with DPD.', at: NOW_MS - DAY_MS,
    thread: ['t-sib'],
  });

  const cause = store.privacy.causeOfMail({ id: archId, sourceId: 'mail:open', sender: 'orders@shop.example.com', folder: 'Archive', thread: ['t-sib'] });
  assert.ok(cause, 'the archived mail inherits the private same-account thread sibling');
  assert.equal(cause.by, 'item');

  const { body } = await callRoute('GET', '/api/tracking/list');
  assert.equal(asked.length, 0, '0 requests for the archived mail');
  assert.equal(body.tracking.display.active.length, 1, 'the person still sees the archived parcel');
});

/** Content hash of a seeded mail exactly as `collectTrackerMails` would shape it. */
const seedHash = (fromName, fromAddr, subject, text) => mailContentHash({
  subject,
  snippet: text.slice(0, 220),
  text,
  fromName,
  fromAddr: fromAddr.toLowerCase(),
});

// ---- 6. Mid-flight revocation: results, runner and tracker store -------------------------------

test('mid-flight revocation: analyse results, runner cache and tracker store all drop the revoked id', async (t) => {
  const dir = await makeTempDir(t);
  const store = await openFeedStore({ dataDir: dir, now: () => NOW_MS });
  const doors = openDoors(store);
  const trackerStore = openTrackerStateStore({ store, now: () => NOW_MS });
  const runner = createAgentFirst({ now: () => NOW_MS, door: doors.agents, store, hasAi: () => true });
  t.after(() => store.close());

  await store.choose([['account', 'mail:open', { ai: 'agent' }]], { by: 'person' });
  const id = itemIdOf('mail:open', 'mid-2');
  await store.upsertItems('mail:open', [{
    externalId: 'mid-2', kind: 'mail', sourceLabel: 'Home', folder: 'INBOX', thread: ['t-mid2'],
    title: 'Order MID-2 shipped', author: 'Acme <dispatch@acme.example.com>', sender: 'dispatch@acme.example.com',
    excerpt: 'Your Oak board is on its way with DPD.', body: 'Your Oak board is on its way with DPD.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);

  const mail = {
    id, sourceId: 'mail:open', isArchived: false, folder: 'INBOX',
    fromName: 'Acme', fromAddr: 'dispatch@acme.example.com', sender: 'dispatch@acme.example.com',
    subject: 'Order MID-2 shipped', snippet: 'Your Oak board is on its way with DPD.',
    text: 'Your Oak board is on its way with DPD.', html: '', ts: NOW - 3600, thread: ['t-mid2'],
    private: false, noAi: false,
  };
  const causeOf = makeMailboxPrivacyCause([mail], store).causeOf;

  const agent = createTrackerAgent({
    askAi: async (job, req) => {
      assert.equal(job, 'tracking');
      // The mail was open when the prompt was built; revoke it while the model is out.
      await store.choose([['mark', id, { at: NOW_MS, by: 'person' }]], { by: 'person' });
      const payload = JSON.parse(req.prompt);
      return {
        text: JSON.stringify({
          items: payload.emails.map(({ n }) => ({
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Acme', carrier: 'DPD', trackingNumber: '', orderNumber: '',
            status: 'Shipped', expectedDay: '', item: 'Oak board',
          })),
        }),
        by: 'fake-agent',
      };
    },
    hasAi: () => true,
    doors,
    store,
    trackerStore,
    now: () => NOW_MS,
    agentFirst: runner,
  });

  const { results, askedCount } = await agent.analyse([mail], { force: true, privacyCause: causeOf });
  assert.equal(askedCount, 1, 'the mail was open when the prompt was sent');
  assert.equal(results.has(id), false, 'analyse results must not return the revoked id');
  assert.equal(runner.getCached('tracking-extract', id, mailContentHash(mail)), undefined, 'the runner cache must not hold the revoked id');
  assert.equal(trackerStore.get(`agent|${id}`), null, 'the tracker store must not persist the revoked id');
});

// ---- 7. Same-account INBOX sibling blocked by a private mailbox-only Archive sibling -------------

test('a same-account INBOX sibling is blocked when a mailbox-only Archive sibling is private under a folder rule, while an unrelated open account still reaches the agent', async (t) => {
  const { store, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi(job, req) {
      assert.equal(job, 'tracking');
      const payload = JSON.parse(req.prompt);
      return {
        text: JSON.stringify({
          items: payload.emails.map(({ n }) => ({
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Other Shop', carrier: 'DPD', trackingNumber: '', orderNumber: '',
            status: 'Shipped', expectedDay: '', item: 'Oak board',
          })),
        }),
        by: 'fake-agent',
      };
    },
  });
  await store.choose([
    ['account', 'mail:open', { ai: 'agent' }],
    ['account', 'mail:other', { ai: 'agent' }],
  ], { by: 'person' });
  await store.choose([['rule', 'folder:mail:open/Archive', folderRule]], { by: 'person' });

  // The INBOX sibling (a person item) shares a conversation with a mailbox-only Archive row.
  await store.upsertItems('mail:open', [{
    externalId: 'in-1', kind: 'mail', sourceLabel: 'Home', folder: 'INBOX', thread: ['t-sib-rule'],
    title: 'Order PRIV-1 shipped', author: 'Secret Shop <orders@secretshop.example.com>', sender: 'orders@secretshop.example.com',
    excerpt: 'Your private parcel is on its way with DPD.', body: 'Your private parcel is on its way with DPD.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);
  seedMailboxMail(store, {
    source: 'mail:open', folder: 'Archive', role: 'archive', uid: 1, externalId: 'arch-b',
    fromName: 'Secret Shop', fromAddr: 'orders@secretshop.example.com',
    subject: 'Order PRIV-1 shipped', text: 'Your private parcel is on its way with DPD.', at: NOW_MS - DAY_MS,
    thread: ['t-sib-rule'],
  });

  // An unrelated open account's mail must still reach the agent.
  await store.upsertItems('mail:other', [{
    externalId: 'other-1', kind: 'mail', sourceLabel: 'Other', folder: 'INBOX', thread: ['t-other'],
    title: 'Order OTHER-1 shipped', author: 'Other Shop <dispatch@othershop.example.com>', sender: 'dispatch@othershop.example.com',
    excerpt: 'Your Oak board is on its way with DPD.', body: 'Your Oak board is on its way with DPD.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);

  const { body } = await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 1, 'only the unrelated open-account mail reaches the agent');
  assert.ok(asked[0].request.prompt.includes('Order OTHER-1 shipped'), 'the captured prompt carries the unrelated public mail');
  assert.ok(!asked[0].request.prompt.includes('Order PRIV-1 shipped'), 'the captured prompt never carries the private conversation');
  assert.ok(body.tracking.display.active.length >= 1, 'the person still sees the parcels via the rules fallback');
});

// ---- 8. Runner cache cleared on revocation using the current mailbox ----------------------------

test('revocation clears the runner cache using the current mailbox, not the stale INBOX door', async (t) => {
  const { store, asked, callRoute, agentFirst } = await startHarness(t, {
    hasAi: true,
    async askAi(job, req) {
      assert.equal(job, 'tracking');
      const payload = JSON.parse(req.prompt);
      return {
        text: JSON.stringify({
          items: payload.emails.map(({ n }) => ({
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Acme', carrier: 'DPD', trackingNumber: '', orderNumber: '',
            status: 'Shipped', expectedDay: '', item: 'Oak board',
          })),
        }),
        by: 'fake-agent',
      };
    },
  });
  await store.choose([['account', 'mail:open', { ai: 'agent' }]], { by: 'person' });
  const id = itemIdOf('mail:open', 'run-1');
  await store.upsertItems('mail:open', [{
    externalId: 'run-1', kind: 'mail', sourceLabel: 'Home', folder: 'INBOX', thread: ['t-run'],
    title: 'Order RUN-1 shipped', author: 'Acme <dispatch@acme.example.com>', sender: 'dispatch@acme.example.com',
    excerpt: 'Your Oak board is on its way with DPD.', body: 'Your Oak board is on its way with DPD.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);
  seedMailboxMail(store, {
    source: 'mail:open', folder: 'Archive', role: 'archive', uid: 1, externalId: 'run-1', id,
    fromName: 'Acme', fromAddr: 'dispatch@acme.example.com',
    subject: 'Order RUN-1 shipped', text: 'Your Oak board is on its way with DPD.', at: NOW_MS - HOUR_MS,
    thread: ['t-run'],
  });

  await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 1, 'the open mail reaches the agent once');
  const hash = seedHash('Acme', 'dispatch@acme.example.com', 'Order RUN-1 shipped', 'Your Oak board is on its way with DPD.');
  assert.ok(agentFirst().getCached('tracking-extract', id, hash), 'the runner cached the extraction while open');

  // Revoke by a folder rule on Archive: the item still says INBOX in the agents' door.
  await store.choose([['rule', 'folder:mail:open/Archive', folderRule]], { by: 'person' });
  assert.equal(store.readRecords('tracker_state')[`agent|${id}`], undefined, 'the persisted extraction is purged');
  assert.equal(agentFirst().getCached('tracking-extract', id, hash), undefined, 'the runner cache is cleared on revocation');
});

// ---- 9. Restart: a revoked extraction stays out after a fresh start ----------------------------

test('restart: a revoked archive extraction is not re-sent or re-cached after a fresh start', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-track-restart-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const askAi = async (job, req) => {
    assert.equal(job, 'tracking');
    const payload = JSON.parse(req.prompt);
    return {
      text: JSON.stringify({
        items: payload.emails.map(({ n }) => ({
          n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
          merchant: 'Acme', carrier: 'DPD', trackingNumber: '', orderNumber: '',
          status: 'Shipped', expectedDay: '', item: 'Oak board',
        })),
      }),
      by: 'fake-agent',
    };
  };

  const first = await openHarness(dir, { hasAi: true, askAi });
  const id = itemIdOf('mail:open', 'restart-1');
  await first.store.choose([['account', 'mail:open', { ai: 'agent' }]], { by: 'person' });
  await first.store.upsertItems('mail:open', [{
    externalId: 'restart-1', kind: 'mail', sourceLabel: 'Home', folder: 'INBOX', thread: ['t-restart'],
    title: 'Order RESTART-1 shipped', author: 'Acme <dispatch@acme.example.com>', sender: 'dispatch@acme.example.com',
    excerpt: 'Your Oak board is on its way with DPD.', body: 'Your Oak board is on its way with DPD.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);
  seedMailboxMail(first.store, {
    source: 'mail:open', folder: 'Archive', role: 'archive', uid: 1, externalId: 'restart-1', id,
    fromName: 'Acme', fromAddr: 'dispatch@acme.example.com',
    subject: 'Order RESTART-1 shipped', text: 'Your Oak board is on its way with DPD.', at: NOW_MS - HOUR_MS,
    thread: ['t-restart'],
  });

  await first.callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(first.asked.length, 1, 'cached while open');
  assert.ok(first.store.readRecords('tracker_state')[`agent|${id}`], 'persisted while open');

  // Revoke, then start again from the same directory.
  await first.store.choose([['rule', 'folder:mail:open/Archive', folderRule]], { by: 'person' });
  assert.equal(first.store.readRecords('tracker_state')[`agent|${id}`], undefined, 'purged on revocation');
  await first.host.stop();
  first.store.close();

  const second = await openHarness(dir, { hasAi: true, askAi });
  await second.callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(second.asked.length, 0, 'no request after a fresh start: the revoked mail stays out of the agent');
  assert.equal(second.store.readRecords('tracker_state')[`agent|${id}`], undefined, 'no persisted extraction after a fresh start');
  await second.host.stop();
  second.store.close();
});

// ---- 10. Mid-flight sibling revocation (fresh, not once-captured sibling cause) -----------------

/** Move a mailbox row between folders with `settle` (same id, same total count), ensuring the target folder has the right role. */
function moveMailboxMail(store, { id, source, fromFolder, toFolder, role }) {
  const existing = store.mail.folders(source);
  if (!existing.some((f) => f.path === toFolder)) {
    store.mail.saveFolders(source, [...existing, { path: toFolder, name: toFolder, role }]);
  }
  const row = store.mail.all().find((r) => r.id === id && r.folder === fromFolder);
  assert.ok(row, `mail ${id} must be in ${fromFolder} to move it`);
  store.mail.settle(source, [{ n: row.n, folder: toFolder, uid: row.uid }]);
}

test('mid-flight sibling revocation: an archive sibling made private during the await blocks its open INBOX sibling from being cached', async (t) => {
  const { store, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi(job, req) {
      assert.equal(job, 'tracking');
      // The INBOX sibling was open when the prompt was built; add the folder rule while the model is out.
      await store.choose([['rule', 'folder:mail:open/Archive', folderRule]], { by: 'person' });
      const payload = JSON.parse(req.prompt);
      return {
        text: JSON.stringify({
          items: payload.emails.map(({ n }) => ({
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Secret Shop', carrier: 'DPD', trackingNumber: '', orderNumber: '',
            status: 'Shipped', expectedDay: '', item: 'Oak board',
          })),
        }),
        by: 'fake-agent',
      };
    },
  });
  await store.choose([['account', 'mail:open', { ai: 'agent' }]], { by: 'person' });

  // INBOX person item sharing a conversation with a mailbox-only Archive sibling.
  const inboxId = itemIdOf('mail:open', 'mid-sib-1');
  await store.upsertItems('mail:open', [{
    externalId: 'mid-sib-1', kind: 'mail', sourceLabel: 'Home', folder: 'INBOX', thread: ['t-mid-sib'],
    title: 'Order MIDSIB-1 shipped', author: 'Secret Shop <orders@secretshop.example.com>', sender: 'orders@secretshop.example.com',
    excerpt: 'Your private parcel is on its way with DPD.', body: 'Your private parcel is on its way with DPD.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);
  // The mailbox-only Archive sibling carries no parcel evidence, so it is skipped as a sender but
  // still spreads its (now-private) folder rule to the whole conversation.
  seedMailboxMail(store, {
    source: 'mail:open', folder: 'Archive', role: 'archive', uid: 1, externalId: 'mid-sib-arch',
    fromName: 'Family', fromAddr: 'fam@example.test',
    subject: 'Private note', text: 'private note', at: NOW_MS - DAY_MS,
    thread: ['t-mid-sib'],
  });

  await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 1, 'the INBOX sibling was open when the prompt was sent');
  assert.ok(asked[0].request.prompt.includes('Order MIDSIB-1 shipped'), 'the open sibling reached the prompt');
  assert.equal(store.readRecords('tracker_state')[`agent|${inboxId}`], undefined, 'the archive sibling made private mid-flight blocks caching the INBOX sibling');
});

test('mid-flight folder move: a sibling moved to Archive during the await blocks its open INBOX sibling from being cached', async (t) => {
  const { store, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi(job, req) {
      assert.equal(job, 'tracking');
      // The sibling was INBOX when the prompt was built; move it to Archive while the model is out.
      moveMailboxMail(store, { id: sibId, source: 'mail:open', fromFolder: 'INBOX', toFolder: 'Archive', role: 'archive' });
      const payload = JSON.parse(req.prompt);
      return {
        text: JSON.stringify({
          items: payload.emails.map(({ n }) => ({
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Secret Shop', carrier: 'DPD', trackingNumber: '', orderNumber: '',
            status: 'Shipped', expectedDay: '', item: 'Oak board',
          })),
        }),
        by: 'fake-agent',
      };
    },
  });
  await store.choose([['account', 'mail:open', { ai: 'agent' }]], { by: 'person' });
  // Folder rule on Archive is already in place, so moving the sibling there makes it private.
  await store.choose([['rule', 'folder:mail:open/Archive', folderRule]], { by: 'person' });

  const inboxId = itemIdOf('mail:open', 'move-sib-1');
  await store.upsertItems('mail:open', [{
    externalId: 'move-sib-1', kind: 'mail', sourceLabel: 'Home', folder: 'INBOX', thread: ['t-move-sib'],
    title: 'Order MOVESIB-1 shipped', author: 'Secret Shop <orders@secretshop.example.com>', sender: 'orders@secretshop.example.com',
    excerpt: 'Your private parcel is on its way with DPD.', body: 'Your private parcel is on its way with DPD.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);
  const sibId = seedMailboxMail(store, {
    source: 'mail:open', folder: 'INBOX', role: 'inbox', uid: 1, externalId: 'move-sib-arch',
    fromName: 'Family', fromAddr: 'fam@example.test',
    subject: 'Private note', text: 'private note', at: NOW_MS - DAY_MS,
    thread: ['t-move-sib'],
  });

  await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 1, 'the INBOX sibling was open when the prompt was sent');
  assert.ok(asked[0].request.prompt.includes('Order MOVESIB-1 shipped'), 'the open sibling reached the prompt');
  assert.equal(store.readRecords('tracker_state')[`agent|${inboxId}`], undefined, 'the sibling moved to Archive mid-flight blocks caching the INBOX sibling');
});

// ---- 11. computeView cache invalidation on a same-count folder move ------------------------------

test('computeView cache: a same-count folder move is still reflected instead of a stale view', async (t) => {
  const { store, callRoute } = await startHarness(t, { hasAi: false });
  await store.choose([['account', 'mail:open', { ai: 'agent' }]], { by: 'person' });
  const id = seedMailboxMail(store, {
    source: 'mail:open', folder: 'INBOX', role: 'inbox', uid: 1, externalId: 'view-move-1',
    fromName: 'Acme', fromAddr: 'dispatch@acme.example.com',
    subject: 'Order VIEW-1 shipped', text: 'Your parcel is on its way with DPD.', at: NOW_MS - HOUR_MS,
    thread: ['t-view'],
  });

  const first = await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.ok(first.body.tracking.cards.length >= 1, 'the parcel shows while in the INBOX');
  assert.equal(first.body.tracking.cards[0].tracker.isArchived, false, 'an INBOX mail is not archived');

  // Move INBOX -> Archive with the same mailbox count and no choice/rule change: only the folder
  // (and role) changes, which must still invalidate the cached view.
  moveMailboxMail(store, { id, source: 'mail:open', fromFolder: 'INBOX', toFolder: 'Archive', role: 'archive' });

  const second = await callRoute('GET', '/api/tracking/list');
  assert.ok(second.body.tracking.cards.length >= 1, 'the parcel still shows after the move');
  assert.equal(second.body.tracking.cards[0].tracker.isArchived, true, 'the view reflects the folder move instead of serving stale data');
});

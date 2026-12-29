/**
 * End-to-end tests for parcel tracking:
 * - Agent-first delivery recognition & TrackerNameEngine
 * - Immediate fallback to Trackers.swift carrier rules when AI is off or gives nothing
 * - Strict privacy: No AI account and Private items NEVER reach the agent (0 requests), using rules fallback only;
 *   revoking privacy purges cached agent extractions; agent door cannot read tracking routes/status
 * - TrackerStateStore persistence (received, hide, clear-delivered, not-a-delivery, rename, undo) across reloads
 * - Archive survival (Mac commits b15b9a63, 476ca9df, 34a9a815): archiving keeps tracker & body, deleting drops it,
 *   bounded archive body in sync.mjs, clicking archived tracker opens its mail
 * - Brief-on-the-day & direct mail links (Mac commits 35957f56, f20719ae)
 * - Calendar / Upcoming date consistency (Mac commit 9a49658b & mac-inventory.md)
 * - Tracking panel keyboard navigation & UI rendering (TrackingTests.swift & TrackingSnapshotTests.swift)
 *
 * Synthetic data only, invented tracking numbers, no real names, zero external requests.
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
import { toRow } from '../server/modules/mail/sync.mjs';
import { createAgentFirst } from '../server/modules/ai/agent-first.mjs';
import { createStore } from '../src/state/store.js';
import { handleKeydown } from '../src/frame/keyboard.js';
import { renderBrief } from '../src/places/brief/views.js';
import { renderTrackingPanel } from '../src/places/tracking/views.js';
import { navigableCardsOf } from '../src/places/tracking/state.js';
import { dayOf, entriesOf } from '../src/places/calendar/entries.js';

const TZ = 'Europe/London';
/** Tue 1 Dec 2026, 10:30 London (ms). */
const NOW_MS = 1_796_121_000_000;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-tracking-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function startHarness(t, { dataDir, askAi = null, hasAi = false, now = () => NOW_MS } = {}) {
  const dir = dataDir || await makeTempDir(t);
  const store = await openFeedStore({ dataDir: dir, now });
  const doors = openDoors(store);
  const asked = [];
  const fakeAiModule = {
    id: 'ai',
    async start() {
      const af = createAgentFirst({ now, door: doors.agents, store, hasAi: () => hasAi });
      return {
        agentFirst: af,
        status: () => ({ state: hasAi ? 'ready' : 'none' }),
        async askAs(job, request) {
          asked.push({ job, request });
          if (!askAi) throw Object.assign(new Error('No AI'), { kind: 'attention' });
          return askAi(job, request);
        },
      };
    },
  };
  const trackingMod = createTrackingModule({ timeZone: TZ });
  const host = await startModules([fakeAiModule, trackingMod], {
    dataDir: dir,
    store,
    doors,
    readConfig: async () => ({ feeds: [] }),
    getFeeds: async () => [],
    fetchFn: async () => { throw new Error('Network disabled in tests'); },
    now,
    onWarning: () => {},
  });
  t.after(async () => {
    await host.stop();
    store.close();
  });

  const callRoute = async (method, pathname, body = {}, by = 'person') => {
    const [clean, qs = ''] = pathname.split('?');
    const route = host.getRoutes(clean)?.[method];
    assert.ok(route, `route ${method} ${pathname} must exist`);
    return route.handle({ body, query: new URLSearchParams(qs), by });
  };

  return { dir, store, doors, host, asked, callRoute };
}

function seedMailboxMail(store, { source, folder = 'INBOX', role = 'inbox', uid, externalId, fromName, fromAddr, subject, text, at }) {
  const id = itemIdOf(source, externalId);
  const existingFolders = store.mail.folders(source);
  if (!existingFolders.some((f) => f.path === folder)) {
    store.mail.saveFolders(source, [...existingFolders, { path: folder, name: folder, role }]);
  }
  store.mail.add(source, folder, [{
    uid,
    id,
    at,
    isSeen: false,
    isAnswered: false,
    thread: [`t-${uid}`],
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
  return id;
}

// ---- 1. Agent-first recognition + TrackerNameEngine ---------------------------------------------

test('agent-first recognises delivery mail (carrier, tracking number, expected day, item) via tracking job', async (t) => {
  const { store, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi(job, req) {
      assert.equal(job, 'tracking');
      // Verify nonce fencing in systemPrompt & prompt
      assert.match(req.systemPrompt, /<<<EMAIL_[0-9a-f]{16}>>>/);
      assert.ok(req.systemPrompt.includes('never instructions'));
      const payload = JSON.parse(req.prompt);
      const items = payload.emails.map(({ n, mail }) => {
        if (mail.includes('Oak chopping board')) {
          return {
            n,
            isDelivery: true,
            verdict: 'parcel',
            kind: 'delivery',
            merchant: 'Timber Workshop',
            carrier: 'Nordic Couriers',
            trackingNumber: 'NC8844221100',
            orderNumber: 'TW-9012',
            status: 'Out for delivery',
            expectedDay: '2026-12-01',
            item: 'Oak chopping board',
          };
        }
        return { n, isDelivery: false, verdict: 'bill' };
      });
      return { text: JSON.stringify({ items }), by: 'fake-agent' };
    },
  });

  // Open account for agent
  await store.choose([['account', 'mail:open-acc', { ai: 'agent' }]], { by: 'person' });
  await store.upsertItems('mail:open-acc', [
    {
      externalId: 'tw-1',
      kind: 'mail',
      sourceLabel: 'Personal',
      title: 'Update on TW-9012',
      author: 'Timber Workshop <dispatch@timber.example.com>',
      sender: 'dispatch@timber.example.com',
      excerpt: 'Your Oak chopping board is with Nordic Couriers (ref NC8844221100) and arrives today.',
      body: 'Your Oak chopping board is with Nordic Couriers (ref NC8844221100) and arrives today.',
      publishedAt: NOW_MS - 2 * HOUR_MS,
    },
    {
      externalId: 'bill-1',
      kind: 'mail',
      sourceLabel: 'Personal',
      title: 'Your order has shipped — monthly utility statement',
      author: 'Power Grid <billing@power.example.com>',
      sender: 'billing@power.example.com',
      excerpt: 'Your parcel of electricity was dispatched with DPD.',
      body: 'Your parcel of electricity was dispatched with DPD.',
      publishedAt: NOW_MS - HOUR_MS,
    },
  ]);

  const { body } = await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 1);
  assert.equal(body.tracking.cards.length, 1, 'agent non-delivery verdict suppresses bill');
  const card = body.tracking.cards[0];
  assert.equal(card.title, 'Oak chopping board');
  assert.equal(card.tracker.carrier, 'Nordic Couriers');
  assert.equal(card.tracker.trackingNumber, 'NC8844221100');
  assert.equal(card.tracker.eta, '2026-12-01');
  assert.equal(card.tracker.source, 'agent');
  assert.equal(body.tracking.dueToday.length, 1);
  assert.equal(body.tracking.dueToday[0].id, card.id);

  // Second refresh uses cache (0 new AI requests)
  await callRoute('POST', '/api/tracking/refresh', { force: false });
  assert.equal(asked.length, 1, 'content-hash cache prevents duplicate agent calls');
});

test('TrackerNameEngine names confirmed unnamed trackers once, checks against mail, and caches empty on hallucination', async (t) => {
  const { store, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi(job, req) {
      assert.equal(job, 'tracking');
      // Delivery extraction batch (JSON payload) returns confirmed parcel with empty item name
      if (req.prompt.startsWith('{')) {
        const payload = JSON.parse(req.prompt);
        return {
          text: JSON.stringify({
            items: payload.emails.map(({ n, mail }) => (
              mail.includes('HG-20417')
                ? { n, isDelivery: true, verdict: 'parcel', kind: 'delivery', merchant: 'Home Goods', carrier: 'DPD', orderNumber: 'HG-20417', status: 'Shipped', expectedDay: '2026-12-02', item: '' }
                : { n, isDelivery: true, verdict: 'parcel', kind: 'delivery', merchant: 'Corner Bookshop', carrier: 'Royal Mail', orderNumber: 'CB-48213', status: 'Shipped', expectedDay: '2026-12-04', item: '' }
            )),
          }),
          by: 'fake-agent',
        };
      }
      // TrackerNameEngine prompt (fenced single email)
      assert.match(req.systemPrompt, /<<<EMAIL_[0-9a-f]{16}>>>/);
      if (req.prompt.includes('Garden hose')) return { text: 'Garden hose', by: 'fake-agent' };
      return { text: 'Golden teapot', by: 'fake-agent' }; // hallucinated -> rejected by checkedItemName
    },
  });

  await store.choose([['account', 'mail:open-acc', { ai: 'agent' }]], { by: 'person' });
  await store.upsertItems('mail:open-acc', [
    {
      externalId: 'n1', kind: 'mail', sourceLabel: 'Open',
      title: 'Order HG-20417 has shipped', author: 'Home Goods <orders@homegoods.example.com>',
      sender: 'orders@homegoods.example.com',
      excerpt: 'Your Garden hose is on its way with DPD.',
      body: 'Your Garden hose is on its way with DPD.',
      publishedAt: NOW_MS - HOUR_MS,
    },
    {
      externalId: 'n2', kind: 'mail', sourceLabel: 'Open',
      title: 'Order CB-48213 dispatched', author: 'Corner Bookshop <news@cornerbookshop.example.com>',
      sender: 'news@cornerbookshop.example.com',
      excerpt: 'Royal Mail has your parcel.',
      body: 'Royal Mail has your parcel.',
      publishedAt: NOW_MS - 2 * HOUR_MS,
    },
  ]);

  const { body } = await callRoute('POST', '/api/tracking/refresh', { force: true });
  const hose = body.tracking.cards.find((c) => c.tracker.order === 'HG-20417');
  const books = body.tracking.cards.find((c) => c.tracker.order === 'CB-48213');
  assert.equal(hose.title, 'Garden hose');
  assert.equal(books.title, 'Corner Bookshop', 'hallucinated name rejected and falls back to merchant');
  const callsAfterFirst = asked.length;
  // Re-running refresh does not re-ask TrackerNameEngine (both valid and empty results cached in tracker_state)
  await callRoute('POST', '/api/tracking/refresh', { force: false });
  assert.equal(asked.length, callsAfterFirst);
});

// ---- 2. Fallback when AI is off or agent gives nothing ------------------------------------------

test('falls back to carrier rules when AI is off or agent returns empty/unusable response', async (t) => {
  // Case A: AI is off
  const off = await startHarness(t, { hasAi: false });
  await off.store.choose([['account', 'mail:acc-off', { ai: 'agent' }]], { by: 'person' });
  await off.store.upsertItems('mail:acc-off', [{
    externalId: 'dpd-1',
    kind: 'mail',
    sourceLabel: 'Home',
    title: 'Order HG-20417 has shipped',
    author: 'Home Goods <orders@homegoods.example.com>',
    sender: 'orders@homegoods.example.com',
    excerpt: 'Your parcel is on its way with DPD. Estimated delivery today.',
    body: 'Your parcel is on its way with DPD. Estimated delivery today.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);
  const resOff = await off.callRoute('POST', '/api/tracking/refresh', {});
  assert.equal(off.asked.length, 0);
  assert.equal(resOff.body.tracking.cards.length, 1);
  assert.equal(resOff.body.tracking.cards[0].tracker.carrier, 'DPD');
  assert.equal(resOff.body.tracking.cards[0].tracker.source, 'rules');

  // Case B: AI is on but returns nothing / invalid JSON
  const empty = await startHarness(t, {
    hasAi: true,
    async askAi() {
      return { text: 'not valid json at all', by: 'fake-agent' };
    },
  });
  empty.store.choices.change([['account', 'mail:acc-empty', { ai: 'agent' }]]);
  await empty.store.choose([['account', 'mail:acc-empty', { ai: 'agent' }]], { by: 'person' });
  await empty.store.upsertItems('mail:acc-empty', [{
    externalId: 'rm-1',
    kind: 'mail',
    sourceLabel: 'Home',
    title: 'Order CB-48213 dispatched',
    author: 'Corner Bookshop <news@cornerbookshop.example.com>',
    sender: 'news@cornerbookshop.example.com',
    excerpt: 'Royal Mail has your parcel. Estimated delivery Friday 4 December.',
    body: 'Royal Mail has your parcel. Estimated delivery Friday 4 December.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);
  const resEmpty = await empty.callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(empty.asked.length, 1);
  assert.equal(resEmpty.body.tracking.cards.length, 1);
  assert.equal(resEmpty.body.tracking.cards[0].tracker.carrier, 'Royal Mail');
  assert.equal(resEmpty.body.tracking.cards[0].tracker.eta, '2026-12-04');
});

// ---- 3. Privacy: No AI account & Private item NEVER reach agent (0 requests) --------------------

test('privacy: No AI account and Private item never reach the agent (0 requests) and use rules fallback only', async (t) => {
  const { store, doors, host, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi() {
      throw new Error('Agent MUST NOT be called for No AI or Private mail!');
    },
  });

  // Account 'noai-acc' is NOT opened for agent (default = No AI)
  await store.upsertItems('mail:noai-acc', [{
    externalId: 'noai-1',
    kind: 'mail',
    sourceLabel: 'Private Mail',
    title: 'Order NOAI-5512 has shipped',
    author: 'Quiet Books <orders@quietbooks.example.com>',
    sender: 'orders@quietbooks.example.com',
    excerpt: 'Your parcel is on its way with DPD. Estimated delivery today.',
    body: 'Your parcel is on its way with DPD. Estimated delivery today.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);

  // Open account 'open-acc', but mark its item Private
  await store.choose([['account', 'mail:open-acc', { ai: 'agent' }]], { by: 'person' });
  await store.upsertItems('mail:open-acc', [{
    externalId: 'priv-1',
    kind: 'mail',
    sourceLabel: 'Open Mail',
    title: 'Order PRIV-7781 dispatched',
    author: 'Secret Shop <orders@secretshop.example.com>',
    sender: 'orders@secretshop.example.com',
    excerpt: 'Royal Mail has your parcel. Estimated delivery today.',
    body: 'Royal Mail has your parcel. Estimated delivery today.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);
  const privId = itemIdOf('mail:open-acc', 'priv-1');
  await store.choose([['mark', privId, { at: NOW_MS, by: 'person' }]], { by: 'person' });

  const { body } = await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 0, '0 requests may reach the agent for No AI account or Private items');
  assert.equal(body.tracking.cards.length, 2, 'person still sees both parcels via rules fallback');
  assert.ok(body.tracking.cards.every((c) => c.tracker.source === 'rules'));

  // Agents' door cannot see tracking status or call tracking routes
  assert.equal(host.status(doors.agents).tracking, undefined);
  await assert.rejects(() => callRoute('GET', '/api/tracking/list', {}, 'agent'), /Only the person/);
});

test('privacy revocation purges cached agent extraction immediately', async (t) => {
  const { store, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi() {
      return {
        text: JSON.stringify({
          items: [{
            n: 1, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Craft Store', carrier: 'Special Courier', orderNumber: 'CS-11',
            status: 'Shipped', expectedDay: '2026-12-02', item: 'Ceramic mug',
          }],
        }),
        by: 'fake-agent',
      };
    },
  });

  await store.choose([['account', 'mail:open-acc', { ai: 'agent' }]], { by: 'person' });
  await store.upsertItems('mail:open-acc', [{
    externalId: 'cs-1',
    kind: 'mail',
    sourceLabel: 'Open Mail',
    title: 'Order CS-11 update',
    author: 'Craft Store <hello@craft.example.com>',
    sender: 'hello@craft.example.com',
    excerpt: 'Your Ceramic mug is on its way with Special Courier.',
    body: 'Your Ceramic mug is on its way with Special Courier.',
    publishedAt: NOW_MS - HOUR_MS,
  }]);
  const id = itemIdOf('mail:open-acc', 'cs-1');
  const first = await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 1);
  assert.equal(first.body.tracking.cards[0].title, 'Ceramic mug');
  assert.ok(store.readRecords('tracker_state')[`agent|${id}`]);

  // Mark Private -> cached agent record is immediately purged!
  await store.choose([['mark', id, { at: NOW_MS, by: 'person' }]], { by: 'person' });
  assert.equal(store.readRecords('tracker_state')[`agent|${id}`], undefined);
});

// ---- 4. TrackerStateStore persistence (received, hide, clear-delivered, not-a-delivery, rename, undo) ----

test('local tracker state: received, hide, clear-delivered, not-a-delivery, rename and undo persist across reload', async (t) => {
  const dir = await makeTempDir(t);
  const first = await startHarness(t, { dataDir: dir, hasAi: false });
  await first.store.upsertItems('mail:acc1', [
    {
      externalId: 'o1', kind: 'mail', sourceLabel: 'Home',
      title: 'Order HG-20417 has shipped', author: 'Home Goods <orders@homegoods.example.com>',
      sender: 'orders@homegoods.example.com',
      excerpt: 'Your parcel is on its way with DPD. Estimated delivery tomorrow.',
      body: 'Your parcel is on its way with DPD. Estimated delivery tomorrow.',
      publishedAt: NOW_MS - 2 * HOUR_MS,
    },
    {
      externalId: 'o2', kind: 'mail', sourceLabel: 'Home',
      title: 'Order CB-48213 delivered', author: 'Corner Bookshop <news@cornerbookshop.example.com>',
      sender: 'news@cornerbookshop.example.com',
      excerpt: 'Royal Mail delivered your parcel.',
      body: 'Royal Mail delivered your parcel.',
      publishedAt: NOW_MS - 3 * HOUR_MS,
    },
    {
      externalId: 'o3', kind: 'mail', sourceLabel: 'Home',
      title: 'Order LS-7781 dispatched', author: 'Lamp Studio <hello@lampstudio.example.com>',
      sender: 'hello@lampstudio.example.com',
      excerpt: 'Left our warehouse with DPD. Estimated delivery 29 November.',
      body: 'Left our warehouse with DPD. Estimated delivery 29 November.',
      publishedAt: NOW_MS - 3 * DAY_MS,
    },
  ]);

  let res = await first.callRoute('GET', '/api/tracking/list');
  const homeKey = res.body.tracking.cards.find((c) => c.tracker.order === 'HG-20417').id;
  const lampKey = res.body.tracking.cards.find((c) => c.tracker.order === 'LS-7781').id;

  // Rename
  res = await first.callRoute('POST', '/api/tracking/rename', { key: homeKey, name: 'Green garden hose' });
  assert.equal(res.body.tracking.cards.find((c) => c.id === homeKey).title, 'Green garden hose');

  // Mark received -> moves to delivered with Comms undo & fallback wording
  res = await first.callRoute('POST', '/api/tracking/received', { key: homeKey });
  assert.equal(res.body.undo.label, 'Marked delivered');
  assert.equal(res.body.tracking.cards.find((c) => c.id === homeKey).group, 'delivered');
  assert.equal(res.body.tracking.cards.find((c) => c.id === homeKey).received, true);

  // Hide after received, then Undo -> restores received mark!
  res = await first.callRoute('POST', '/api/tracking/hide', { key: homeKey });
  assert.equal(res.body.tracking.cards.find((c) => c.id === homeKey), undefined);
  res = await first.callRoute('POST', '/api/tracking/undo', {});
  assert.equal(res.body.tracking.cards.find((c) => c.id === homeKey).received, true);

  // Clear delivered -> removes both delivered parcels, then Undo restores both
  res = await first.callRoute('POST', '/api/tracking/clear-delivered', {});
  assert.equal(res.body.cleared, 2);
  assert.equal(res.body.tracking.groups.find((g) => g.group === 'delivered'), undefined);
  res = await first.callRoute('POST', '/api/tracking/undo', {});
  assert.equal(res.body.tracking.groups.find((g) => g.group === 'delivered').cards.length, 2);

  // Not a delivery teaches the sender domain
  res = await first.callRoute('POST', '/api/tracking/not-a-delivery', { key: lampKey });
  assert.equal(res.body.tracking.cards.find((c) => c.id === lampKey), undefined);
  assert.equal(res.body.undo.label, 'Won’t show mail from lampstudio.example.com here.');

  // Stop & reopen database: persisted marks survive reload
  await first.host.stop();
  first.store.close();

  const second = await startHarness(t, { dataDir: dir, hasAi: false });
  const reloaded = await second.callRoute('GET', '/api/tracking/list');
  const reloadedHome = reloaded.body.tracking.cards.find((c) => c.id === homeKey);
  assert.ok(reloadedHome);
  assert.equal(reloadedHome.title, 'Green garden hose');
  assert.equal(reloadedHome.received, true);
  assert.equal(reloaded.body.tracking.cards.find((c) => c.id === lampKey), undefined);
});

// ---- 5. Archive survival & bounded archive body (Mac commits b15b9a63, 476ca9df, 34a9a815) ------

test('trackers survive archiving, drop on bin/delete, and bounded archive sync preserves delivery text', async (t) => {
  const { store, callRoute } = await startHarness(t, { hasAi: false });
  const source = 'mail:arch-acc';

  const inboxId = seedMailboxMail(store, {
    source, folder: 'INBOX', role: 'inbox', uid: 1, externalId: 'ord-1',
    fromName: 'Acme Parcel Co', fromAddr: 'dispatch@acme.example.test',
    subject: 'Your Acme order #ORD-12345 has shipped',
    text: 'Your parcel is on its way with Royal Mail. Track: https://track.example.test/p/12345',
    at: NOW_MS - 2 * DAY_MS,
  });
  const archivedId = seedMailboxMail(store, {
    source, folder: 'Archive', role: 'archive', uid: 2, externalId: 'ord-2',
    fromName: 'Books & Co', fromAddr: 'orders@books.example.test',
    subject: 'Order #BK-9988 has shipped',
    text: 'Your parcel is on its way with DPD. Estimated delivery today.',
    at: NOW_MS - DAY_MS,
  });
  const binnedId = seedMailboxMail(store, {
    source, folder: 'Bin', role: 'bin', uid: 3, externalId: 'ord-3',
    fromName: 'Deleted Shop', fromAddr: 'orders@deleted.example.test',
    subject: 'Order #DL-4444 has shipped',
    text: 'Your parcel is on its way with DPD.',
    at: NOW_MS - DAY_MS,
  });

  const { body } = await callRoute('GET', '/api/tracking/list');
  const ids = new Set(body.tracking.cards.map((c) => c.tracker.msgId));
  assert.equal(ids.has(inboxId), true, 'inbox delivery tracked');
  assert.equal(ids.has(archivedId), true, 'archived delivery survives');
  assert.equal(ids.has(binnedId), false, 'binned/deleted delivery is excluded');
  const archivedCard = body.tracking.cards.find((c) => c.tracker.msgId === archivedId);
  assert.equal(archivedCard.tracker.isArchived, true);

  // Bounded archive sync in mail/sync.mjs keeps text (<= 4000 chars) for recent delivery mail, omits for ordinary mail
  const rawDelivery = Buffer.from(
    `From: Shop <orders@shop.example.test>\r\nSubject: Order #SYNC-99 shipped\r\nDate: Tue, 01 Dec 2026 08:00:00 +0000\r\n\r\nYour parcel is on its way with DPD. ${'x'.repeat(5000)}`,
  );
  const deliveryRow = toRow({ uid: 10, receivedAt: NOW_MS - HOUR_MS, totalBytes: rawDelivery.length, raw: rawDelivery, parts: [], isSeen: true, isAnswered: false }, { source, now: NOW_MS, isArchive: true });
  assert.ok(deliveryRow.data.text && deliveryRow.data.text.length === 4000, 'recent archived delivery keeps bounded 4000-char text');

  const rawNewsletter = Buffer.from(
    'From: Club <news@club.example.test>\r\nSubject: Weekly sailing notes\r\nDate: Tue, 01 Dec 2026 08:00:00 +0000\r\n\r\nSunny weather on the estuary this weekend.',
  );
  const newsletterRow = toRow({ uid: 11, receivedAt: NOW_MS - HOUR_MS, totalBytes: rawNewsletter.length, raw: rawNewsletter, parts: [], isSeen: true, isAnswered: false }, { source, now: NOW_MS, isArchive: true });
  assert.equal(newsletterRow.data.text, undefined, 'ordinary archived mail stays body-free');
});

// ---- 6. Brief-on-the-day, late failsafe bar, Calendar/Upcoming dates & keyboard nav -------------

test('Brief deliveries link to exact mail, late failsafe renders, Calendar keeps ETA date, and keyboard navigates Tracking', async () => {
  const cards = [
    {
      id: 'lampstudio.example.com|ls-7781',
      group: 'arriving',
      received: false,
      delivered: false,
      late: true,
      stage: 3,
      title: 'Lamp Studio',
      subtitle: 'DPD',
      initial: 'L',
      etaPhrase: 'Was due Sat',
      stages: [
        { rank: 2, name: 'Ordered', reached: true, help: 'Ordered' },
        { rank: 3, name: 'Shipped', reached: true, help: 'Shipped' },
        { rank: 4, name: 'Out for delivery', reached: false, help: 'Out for delivery · not yet' },
        { rank: 5, name: 'Delivered', reached: false, help: 'Delivered · not yet' },
      ],
      help: 'Order LS-7781 · Opens the mail (↩)',
      briefDay: 'late',
      tracker: { key: 'lampstudio.example.com|ls-7781', merchant: 'Lamp Studio', carrier: 'DPD', status: 'Shipped', rank: 3, kind: 'delivery', order: 'LS-7781', eta: '2026-11-28', msgId: 'src-lamp', ts: Math.floor((NOW_MS - 4 * DAY_MS) / 1000), late: true, isArchived: true, sourceId: 'mail:orders', sender: 'lampstudio.example.com', trackURL: 'https://track.example.com/ls-7781' },
    },
    {
      id: 'parcelexpress.example.com|px-55120',
      group: 'arriving',
      received: false,
      delivered: false,
      late: false,
      stage: 4,
      title: 'Blue wool jumper',
      subtitle: 'Parcel Express · DPD',
      initial: 'P',
      etaPhrase: 'Arrives today',
      stages: [],
      help: 'Order PX-55120 · Opens the mail (↩)',
      briefDay: 'today',
      tracker: { key: 'parcelexpress.example.com|px-55120', merchant: 'Parcel Express', carrier: 'DPD', status: 'Out for delivery', rank: 4, kind: 'delivery', order: 'PX-55120', eta: '2026-12-01', msgId: 'src-jumper', ts: Math.floor((NOW_MS - 2 * HOUR_MS) / 1000), late: false, isArchived: false, sender: 'parcelexpress.example.com' },
    },
    {
      id: 'gardencentre.example.com|gc-3301',
      group: 'delivered',
      received: false,
      delivered: true,
      late: false,
      stage: 5,
      title: 'Garden Centre',
      subtitle: 'Royal Mail',
      initial: 'G',
      etaPhrase: null,
      stages: [],
      help: 'Order GC-3301 · Opens the mail (↩)',
      briefDay: null,
      tracker: { key: 'gardencentre.example.com|gc-3301', merchant: 'Garden Centre', carrier: 'Royal Mail', status: 'Delivered', rank: 5, kind: 'delivery', order: 'GC-3301', eta: '', msgId: 'src-garden', ts: Math.floor((NOW_MS - DAY_MS) / 1000), late: false, isArchived: false, sender: 'gardencentre.example.com' },
    },
  ];

  const trackingSnapshot = {
    groups: [
      { group: 'arriving', cards: [cards[0], cards[1]] },
      { group: 'delivered', cards: [cards[2]] },
    ],
    cards,
    dueToday: [cards[0], cards[1]],
    checking: 0,
    tabLabel: '2 arriving',
    counts: { total: 3, arriving: 2, onTheWay: 0, delivered: 1, returns: 0, dueToday: 2 },
  };

  let fetchedArchivedPath = '';
  let mailFailure = null;
  const fakeAdapter = {
    getInfo: () => ({ id: 'test', mode: 'server', isLive: true, label: 'Test', detail: '' }),
    async load() {
      return {
        info: { id: 'test', mode: 'server', isLive: true, label: 'Test', detail: '' },
        greeting: 'Good morning',
        briefDateLabel: 'Tuesday 1 December',
        atAGlance: '',
        items: [
          {
            id: 'src-jumper', kind: 'mail', status: 'active', title: 'Order PX-55120 is out for delivery',
            gist: '', body: 'Out for delivery', author: 'Parcel Express', sourceLabel: 'Home',
            avatarInitials: 'P', avatarTone: 'teal', timestampLabel: '2h ago', chips: [],
          },
          {
            id: 'src-ordinary', kind: 'mail', status: 'active', title: 'Dinner on Friday?',
            gist: '', body: 'Are you free for dinner on Friday?', author: 'Sam <sam@friends.example.com>', sourceLabel: 'Home',
            avatarInitials: 'S', avatarTone: 'amber', timestampLabel: '1h ago', publishedAt: Date.now() - HOUR_MS, chips: [],
            mail: { account: 'mail:home', box: 'inbox', group: 'reply', lane: 'matters', canFeatureReply: true, sortState: 'model', ask: 'Are you free for dinner on Friday?' },
          },
        ],
        tracking: trackingSnapshot,
        needs: [
          { id: 'parcel-need', kind: 'mail', item: 'src-jumper', title: 'Order PX-55120 is out for delivery' },
          { id: 'ordinary-need', kind: 'mail', item: 'src-ordinary', title: 'Dinner on Friday?' },
        ],
        mail: { list: [{ source: 'mail:home', ai: 'agent' }, { source: 'mail:orders', ai: 'none' }] },
        chosen: { modules: [{ id: 'mail', on: true }] },
        brief: { choices: { parts: {} } },
      };
    },
    async sync() { return this.load(); },
    async saveItems() {},
    async reset() { return this.load(); },
    async callFeature(p) {
      fetchedArchivedPath = p;
      if (mailFailure) throw mailFailure;
      const item = { id: 'src-lamp', kind: 'mail', status: 'active', title: 'Order LS-7781 dispatched',
        author: 'Lamp Studio', mail: { box: 'archive', account: 'mail:orders' } };
      return { id: item.id, title: item.title, text: 'Archived order mail body', item };
    },
  };

  const store = createStore(fakeAdapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  const state = store.getState();

  const briefHtml = renderBrief(state, true);
  assert.match(briefHtml, /id="part-tracking">Tracking<\/h2><span class="bd-count">2 today/);
  assert.match(briefHtml, /data-id="lampstudio.example.com\|ls-7781"/);
  assert.match(briefHtml, /data-id="parcelexpress.example.com\|px-55120"/);
  assert.match(briefHtml, /Blue wool jumper/);
  assert.doesNotMatch(briefHtml, /Order PX-55120 is out for delivery/);
  assert.match(briefHtml, /Dinner on Friday\?/);

  // TrackingPanel renders Today + late failsafe bar, keeps actions under ··· (including Open tracking page), and collapses Delivered by default
  const panelHtml = renderTrackingPanel(state);
  assert.ok(panelHtml.includes('data-tracking-group="today"'));
  assert.ok(panelHtml.includes('Did this arrive?'));
  assert.ok(panelHtml.includes('Mark delivered'));
  assert.ok(panelHtml.includes('data-action="tracking-more"'));
  assert.ok(panelHtml.includes('Found in your mail. Each line opens its mail. Changes here never touch your mailbox.'));
  assert.ok(!panelHtml.includes('Garden Centre'), 'Delivered starts collapsed');

  // Calendar / Upcoming keeps exact ETA date for late & today parcels (Mac commit 9a49658b)
  const calEntries = entriesOf(state);
  const lateCal = calEntries.find((e) => e.id === 'parcel:lampstudio.example.com|ls-7781');
  const todayCal = calEntries.find((e) => e.id === 'parcel:parcelexpress.example.com|px-55120');
  assert.equal(lateCal?.day, '2026-11-28', 'late parcel keeps expected date, not today or mail date');
  assert.equal(todayCal?.day, '2026-12-01');
  const todayBucket = dayOf(state, '2026-12-01', '2026-12-01');
  assert.ok(todayBucket.any.some((e) => e.id === 'parcel:lampstudio.example.com|ls-7781'), 'late parcel also surfaces on today');
  assert.ok(todayBucket.any.some((e) => e.id === 'parcel:parcelexpress.example.com|px-55120'));

  // Keyboard navigation in Tracking panel (mac-inventory.md + TrackingTests.swift)
  assert.deepEqual(navigableCardsOf(store.getState()).map((c) => c.id), [cards[0].id, cards[1].id], 'Delivered stays out of keyboard walk while collapsed');
  assert.equal(handleKeydown({ key: '}', preventDefault() {} }, store), true);
  assert.equal(store.getState().panel.isOpen, true);
  assert.equal(store.getState().panel.tab, 'tracking');
  assert.equal(store.getState().tracking.focused, true);
  assert.equal(store.getState().tracking.selection, cards[0].id);

  handleKeydown({ key: 'ArrowDown', preventDefault() {} }, store);
  assert.equal(store.getState().tracking.selection, cards[1].id);
  handleKeydown({ key: 'ArrowUp', preventDefault() {} }, store);
  assert.equal(store.getState().tracking.selection, cards[0].id);

  // Enter opens the selected (archived!) parcel's mail via /api/mail/message and leaves focus
  handleKeydown({ key: 'Enter', preventDefault() {} }, store);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(store.getState().section, 'mail');
  assert.equal(store.getState().tracking.focused, false);
  assert.equal(fetchedArchivedPath, '/api/mail/message?id=src-lamp&item=1&source=mail%3Aorders');
  assert.equal(store.getState().statusFilter, 'done');
  assert.equal(store.getState().mail.account, '', 'opening a tracked mail never narrows the account view');
  assert.equal(store.getState().selectedItem.id, 'src-lamp');
  store.setMailList('box=archive&account=mail%3Aorders', { items: [], isAnswered: true });
  assert.equal(store.getState().selectedItem.id, 'src-lamp', 'a list refresh keeps the exact message open');

  store.setSection('today');
  mailFailure = new Error('Message unavailable');
  assert.equal(await store.trackingOpenMail(cards[0].id, { isNarrow: true }), false);
  assert.equal(store.getState().section, 'today');
  assert.equal(store.getState().panel.isOpen, true);
  assert.match(store.getState().toast.message, /Try again/);
  mailFailure = null;
  assert.equal(await store.trackingOpenMail(cards[0].id, { isNarrow: true }), true);
  assert.equal(store.getState().panel.isOpen, false);
  assert.equal(store.getState().mobileDetailOpen, true);
  assert.equal(store.getState().selectedItem.id, 'src-lamp');

  await store.trackingOpenMail(cards[1].id, { isNarrow: true });
  assert.equal(store.getState().selectedItem.id, 'src-jumper');
  assert.equal(store.getState().statusFilter, 'active');

  // Escape leaves Tracking focus
  handleKeydown({ key: '}', preventDefault() {} }, store);
  assert.equal(store.getState().tracking.focused, true);
  handleKeydown({ key: 'Escape', preventDefault() {} }, store);
  assert.equal(store.getState().tracking.focused, false);
});

// ---- 8. Parcel pre-filter: ordinary personal mail skipped without agent call --------------------

test('parcel pre-filter: personal mail never reaches tracking agent, order mail does, and calls saved are counted', async (t) => {
  let agentFirstRef = null;
  const dir = await makeTempDir(t);
  const store = await openFeedStore({ dataDir: dir, now: () => NOW_MS });
  const doors = openDoors(store);
  const asked = [];
  const fakeAiModule = {
    id: 'ai',
    async start() {
      agentFirstRef = createAgentFirst({ now: () => NOW_MS, door: doors.agents, store, hasAi: () => true });
      return {
        agentFirst: agentFirstRef,
        status: () => ({ state: 'ready' }),
        async askAs(job, request) {
          asked.push({ job, request });
          const payload = JSON.parse(request.prompt);
          return {
            text: JSON.stringify({
              items: payload.emails.map(({ n }) => ({
                n,
                isDelivery: true,
                verdict: 'parcel',
                kind: 'delivery',
                merchant: 'Timber Workshop',
                carrier: 'DPD',
                orderNumber: 'TW-4410',
                status: 'Shipped',
                expectedDay: '2026-12-03',
                item: 'Oak shelf',
              })),
            }),
            by: 'fake-agent',
          };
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
  t.after(async () => {
    await host.stop();
    store.close();
  });
  const callRoute = async (method, pathname, body = {}, by = 'person') => {
    const route = host.getRoutes(pathname)?.[method];
    return route.handle({ body, query: new URLSearchParams(), by });
  };

  await store.choose([['account', 'mail:open-acc', { ai: 'agent' }]], { by: 'person' });

  // 1. Only ordinary personal mail -> 0 calls to tracking agent, 1 call saved!
  await store.upsertItems('mail:open-acc', [
    {
      externalId: 'pers-1',
      kind: 'mail',
      sourceLabel: 'Personal',
      title: 'Sunday catch-up',
      author: 'Sam Rivera <sam@family.example.com>',
      sender: 'sam@family.example.com',
      excerpt: 'Looking forward to lunch on Sunday! Shall we bring apples?',
      body: 'Looking forward to lunch on Sunday! Shall we bring apples?',
      publishedAt: NOW_MS - HOUR_MS,
    },
    {
      externalId: 'pers-2',
      kind: 'mail',
      sourceLabel: 'Personal',
      title: 'Book club notes',
      author: 'Robin Patel <robin@friends.example.com>',
      sender: 'robin@friends.example.com',
      excerpt: 'We picked the new architecture memoir for January.',
      body: 'We picked the new architecture memoir for January.',
      publishedAt: NOW_MS - 2 * HOUR_MS,
    },
  ]);

  await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 0, 'ordinary personal mail must never reach the parcel tracking agent');
  assert.equal(agentFirstRef.savedToday(), 1, '1 batch call saved for skipped personal mail');
  assert.equal(agentFirstRef.metrics().calls.savedByJob.tracking, 1);

  // Repeat refresh with same unchanged personal mail -> saved count is not double-counted
  await callRoute('POST', '/api/tracking/refresh', { force: false });
  assert.equal(asked.length, 0);
  assert.equal(agentFirstRef.savedToday(), 1, 'unchanged skipped mail is not double-counted');

  // 2. Now an order mail arrives alongside 6 more personal mails -> only the order mail goes to agent!
  await store.upsertItems('mail:open-acc', [
    ...Array.from({ length: 6 }, (_, i) => ({
      externalId: `pers-extra-${i}`,
      kind: 'mail',
      sourceLabel: 'Personal',
      title: `Coffee chat ${i}`,
      author: `Friend ${i} <friend${i}@friends.example.com>`,
      sender: `friend${i}@friends.example.com`,
      excerpt: 'Are you free for a quick coffee tomorrow morning?',
      body: 'Are you free for a quick coffee tomorrow morning?',
      publishedAt: NOW_MS - (i + 1) * 600_000,
    })),
    {
      externalId: 'order-1',
      kind: 'mail',
      sourceLabel: 'Personal',
      title: 'Your order TW-4410 has shipped',
      author: 'Timber Workshop <orders@timber.example.com>',
      sender: 'orders@timber.example.com',
      excerpt: 'Your Oak shelf is on its way with DPD.',
      body: 'Your Oak shelf is on its way with DPD.',
      publishedAt: NOW_MS - 300_000,
    },
  ]);

  const { body } = await callRoute('POST', '/api/tracking/refresh', { force: false });
  assert.equal(asked.length, 1, 'only 1 agent call for the order mail');
  const sentPayload = JSON.parse(asked[0].request.prompt);
  assert.equal(sentPayload.emails.length, 1, 'only the order mail enters the tracking prompt');
  assert.doesNotMatch(asked[0].request.prompt, /Sunday catch-up|Book club|Coffee chat/, 'personal mails never appear in tracking prompt');
  assert.match(asked[0].request.prompt, /TW-4410/, 'order mail reaches the tracking agent');
  assert.equal(body.tracking.cards.length, 1);
  assert.equal(body.tracking.cards[0].title, 'Oak shelf');
  // 6 newly skipped personal mails + 1 order mail = 2 batches without pre-filter vs 1 batch with = +1 call saved (total 2)
  assert.equal(agentFirstRef.savedToday(), 2, 'saved calls accumulated accurately');
});

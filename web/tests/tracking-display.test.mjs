/**
 * Parcel tracking display projection (Brief + mail) regression tests.
 *
 * The display projection (`server/modules/tracking/display.mjs`) turns tracking cards into small
 * row entries carrying carrier, status, expected day, delivery window and locker/pickup code. These
 * tests cover, with synthetic data only:
 * - active filtering: delivered and stale parcels drop off, active ones stay
 * - privacy: private/No-AI entries never reach a model prompt (`partitionForModel` / `modelPromptLinesFor`),
 *   and the No-AI gate is fail-closed
 * - mail matching by `accountId` + message id, never message id alone
 * - the Brief delivery row and mail row rendering show carrier, status and expected day
 * - end-to-end: active parcels appear in `tracking.display` and join mail items via `decorate`
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  activeParcelsByMail,
  attachActiveParcelFromMap,
  attachActiveParcelToMail,
  displayEntryOf,
  filterActiveForDisplay,
  isNoAiMail,
  modelPromptLinesFor,
  partitionForModel,
  publicEntry,
} from '../server/modules/tracking/display.mjs';

import { openFeedStore } from '../server/feed-store.mjs';
import { openDoors } from '../server/door.mjs';
import { startModules } from '../server/module-host.mjs';
import { createTrackingModule } from '../server/modules/tracking/index.mjs';
import { renderMailCard, renderMailCompact } from '../src/places/mail/rows.js';
import { renderBrief } from '../src/places/brief/views.js';
import { createStore } from '../src/state/store.js';

const TZ = 'Europe/London';
const NOW_MS = 1_796_121_000_000; // Tue 1 Dec 2026 10:30 London
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);

/** A minimal tracking card of the shape `rules.mjs` builds, with a tracker underneath. */
function cardOf(overrides = {}) {
  const { tracker: trackerOverrides = {}, ...cardOverrides } = overrides;
  const tracker = {
    key: 'acme.example.com|ord-1',
    merchant: 'Acme',
    carrier: 'DPD',
    status: 'Out for delivery',
    rank: 4,
    kind: 'delivery',
    order: 'ORD-1',
    eta: '2026-12-01',
    msgId: 'mail-a',
    msgIds: ['mail-a'],
    sourceId: 'mail:acc-a',
    ts: NOW_SEC - HOUR_MS,
    late: null,
    item: 'Oak chopping board',
    trackURL: 'https://track.example.com/1',
    deliveryWindow: '10:00–12:00',
    pickupCode: '884422',
    sender: 'acme.example.com',
    ...trackerOverrides,
  };
  return {
    id: tracker.key,
    title: 'Oak chopping board',
    tracker,
    group: 'arriving',
    received: false,
    delivered: false,
    late: false,
    needsCheck: false,
    stage: 4,
    etaPhrase: 'Arrives today',
    briefDay: 'today',
    ...cardOverrides,
  };
}

function entryOf(overrides = {}, { privacyOf = null } = {}) {
  return displayEntryOf(cardOf(overrides), { nowSec: NOW_SEC, timeZone: TZ, privacyOf });
}

// ---- 1. Active filtering: delivered and stale drop off -------------------------------------------

test('filterActiveForDisplay keeps active entries and drops delivered and stale ones', () => {
  const active = entryOf();
  const delivered = entryOf({ delivered: true, briefDay: null, etaPhrase: null });
  const stale = entryOf({ needsCheck: true, briefDay: null, etaPhrase: null });

  assert.equal(active.isDelivered, false);
  assert.equal(active.isStale, false);
  assert.equal(delivered.isDelivered, true);
  assert.equal(stale.isStale, true);

  const kept = filterActiveForDisplay([active, delivered, stale]);
  assert.deepEqual(kept.map((e) => e.id), ['acme.example.com|ord-1'], 'only the active parcel stays');
});

test('displayEntryOf exposes carrier, status, expected day, window and pickup code', () => {
  const entry = entryOf();
  assert.equal(entry.carrier, 'DPD');
  assert.equal(entry.status, 'Out for delivery');
  assert.equal(entry.expectedDay, 'Today');
  assert.equal(entry.deliveryWindow, '10:00–12:00');
  assert.equal(entry.pickupCode, '884422');
  assert.deepEqual(entry.mailRefs, [{ accountId: 'mail:acc-a', messageId: 'mail-a' }]);
});

// ---- 2. Privacy: private/No-AI stay out of model input, fail-closed No-AI gate -------------------

test('partitionForModel puts private and No-AI entries in display-only, never model-safe', () => {
  const normal = entryOf();
  const privateEntry = entryOf({ tracker: { isPrivate: true } });
  const noAi = entryOf({ tracker: { isNoAI: true } });
  const { modelSafe, allActive } = partitionForModel([normal, privateEntry, noAi]);

  assert.equal(allActive.length, 3, 'display payload keeps every active entry for the person');
  assert.deepEqual(modelSafe.map((e) => e.id), ['acme.example.com|ord-1'], 'only the open entry reaches a model');
});

test('modelPromptLinesFor compacts only the model-safe projection', () => {
  const normal = entryOf();
  const privateEntry = entryOf({ tracker: { isPrivate: true, carrier: 'Hidden Courier', status: 'Secret', pickupCode: 'SECRET' } });
  const lines = modelPromptLinesFor(partitionForModel([normal, privateEntry]).modelSafe);

  assert.equal(lines.length, 1);
  assert.match(lines[0], /DPD/);
  assert.match(lines[0], /Out for delivery/);
  assert.match(lines[0], /Today/);
  assert.doesNotMatch(lines.join('\n'), /Hidden Courier|Secret|SECRET/, 'private fields never appear in a prompt');
});

test('isNoAiMail fails closed: unknown source, missing gate and closed account are all No AI', () => {
  const open = (sourceId) => sourceId === 'mail:open';
  assert.equal(isNoAiMail({}, 'mail:open', open), false, 'an open account is not No AI');
  assert.equal(isNoAiMail({}, 'mail:closed', open), true, 'a closed account is No AI');
  assert.equal(isNoAiMail({}, '', open), true, 'an unknown source is No AI (fail closed)');
  assert.equal(isNoAiMail({}, 'mail:open', undefined), true, 'a missing isSourceOpen is No AI (fail closed)');
  assert.equal(isNoAiMail({ noAi: true }, 'mail:open', open), true, 'a per-message No AI mark is No AI');
  assert.equal(isNoAiMail({ ai: 'none' }, 'mail:open', open), true, 'ai "none" is No AI');
});

test('publicEntry strips privacy flags and internal mail refs', () => {
  const entry = entryOf({ tracker: { isPrivate: true } }, { privacyOf: () => ({ isPrivate: true, isNoAI: false }) });
  const out = publicEntry(entry);
  assert.equal(out.isPrivate, undefined);
  assert.equal(out.isNoAI, undefined);
  assert.equal(out.mailRefs, undefined);
  assert.equal(out.carrier, 'DPD');
  assert.equal(out.pickupCode, '884422');
});

// ---- 3. Mail matching by accountId + message id --------------------------------------------------

const mailItem = (id, account, kind = 'mail') => ({ id, kind, account, mail: { account } });

test('attachActiveParcelToMail matches accountId + messageId, never messageId alone', () => {
  const entries = [
    { ...entryOf({ tracker: { msgId: 'same-id', msgIds: ['same-id'], sourceId: 'mail:acc-a' } }), mailRefs: [{ accountId: 'mail:acc-a', messageId: 'same-id' }] },
  ];
  const items = [mailItem('same-id', 'mail:acc-a'), mailItem('same-id', 'mail:acc-b'), mailItem('other', 'mail:acc-a')];

  const out = attachActiveParcelToMail({ mailItems: items, activeDisplayEntries: entries });
  assert.equal(out[0].activeParcel?.carrier, 'DPD', 'same account + message id matches');
  assert.equal(out[1].activeParcel, null, 'same message id in another account does not match');
  assert.equal(out[2].activeParcel, null, 'unrelated mail does not match');
});

test('activeParcelsByMail keys by accountId + messageId', () => {
  const entry = entryOf({ tracker: { msgId: 'dup', msgIds: ['dup'], sourceId: 'mail:acc-a' } });
  const byMail = activeParcelsByMail([entry]);
  assert.ok(byMail['mail:acc-a\u0000dup']);
  assert.equal(byMail['mail:acc-b\u0000dup'], undefined, 'no entry under a different account key');
});

test('attachActiveParcelFromMap joins a serialised byMail map onto mail rows only', () => {
  const byMail = { 'mail:acc-a\u0000m1': { carrier: 'Royal Mail', status: 'Shipped', expectedDay: 'Fri 4 Dec' } };
  const items = [mailItem('m1', 'mail:acc-a'), mailItem('m1', 'mail:acc-b'), { id: 'feed-1', kind: 'reading', account: 'mail:acc-a' }];
  const out = attachActiveParcelFromMap({ mailItems: items, byMail });
  assert.equal(out[0].activeParcel?.carrier, 'Royal Mail');
  assert.equal(out[1].activeParcel, null);
  assert.equal(out[2].activeParcel, undefined, 'non-mail items are left untouched');
});

// ---- 4. Rendering: mail strip and Brief delivery row ---------------------------------------------

const mailState = () => ({ isServerMode: false, selectedItem: null, items: [], felt: {}, shortcuts: {}, mail: { drafts: {}, details: {} } });

test('mail cards show the parcel strip and compact rows show the current delivery window', () => {
  const item = {
    id: 'm1', kind: 'mail', status: 'active', title: 'Your order is out for delivery',
    author: 'Acme <dispatch@acme.example.com>', sourceLabel: 'Home',
    avatarInitials: 'A', avatarTone: 'teal', gist: 'Out for delivery', body: '', chips: [],
    mail: { account: 'mail:acc-a', box: 'inbox' },
    activeParcel: { carrier: 'DPD', status: 'Out for delivery', expectedDay: 'Today', deliveryWindow: '10:00–12:00', pickupCode: '884422' },
  };
  const card = renderMailCard(mailState(), item);
  assert.match(card, /data-active-parcel/);
  assert.match(card, /DPD · Out for delivery · Today · 10:00–12:00 · 884422/);

  const compact = renderMailCompact(mailState(), item);
  assert.match(compact, /Out for delivery[\s\S]*mail-one-fact[^>]*>10:00–12:00/);

  const noParcel = { ...item, activeParcel: null };
  assert.doesNotMatch(renderMailCard(mailState(), noParcel), /data-active-parcel/);
});

test('Brief deliveries show carrier, status and expected day', async () => {
  const cards = [{
    id: 'acme.example.com|ord-1',
    group: 'arriving',
    received: false,
    delivered: false,
    late: false,
    stage: 4,
    title: 'Oak chopping board',
    subtitle: 'Acme · DPD',
    initial: 'O',
    etaPhrase: 'Arrives today',
    stages: [],
    help: 'Order ORD-1 · Opens the mail (↩)',
    briefDay: 'today',
    tracker: { key: 'acme.example.com|ord-1', merchant: 'Acme', carrier: 'DPD', status: 'Out for delivery', rank: 4, kind: 'delivery', order: 'ORD-1', eta: '2026-12-01', msgId: 'src-acme', ts: NOW_SEC - 2 * HOUR_MS, late: false, sender: 'acme.example.com' },
  }];
  const fakeAdapter = {
    getInfo: () => ({ id: 'test', mode: 'server', isLive: true, label: 'Test', detail: '' }),
    async load() {
      return {
        info: { id: 'test', mode: 'server', isLive: true, label: 'Test', detail: '' },
        greeting: 'Good morning',
        briefDateLabel: 'Tuesday 1 December',
        atAGlance: '',
        items: [],
        tracking: { groups: [{ group: 'arriving', cards }], cards, dueToday: cards, checking: 0, tabLabel: '1 arriving', counts: { total: 1, arriving: 1, onTheWay: 0, delivered: 0, returns: 0, dueToday: 1 } },
        brief: { choices: { parts: {} } },
      };
    },
    async sync() { return this.load(); },
    async saveItems() {},
    async reset() { return this.load(); },
    async callFeature() { return {}; },
  };
  const store = createStore(fakeAdapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  const state = store.getState();

  const html = renderBrief(state);
  assert.match(html, /data-brief-deliveries/);
  assert.match(html, /DPD/);
  assert.match(html, /Out for delivery/);
  assert.match(html, /Arrives today/);
  assert.match(html, /data-msg-id="src-acme"/);
});

// ---- 5. End-to-end: active parcels join the Brief display and mail items --------------------------

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-display-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function startHarness(t) {
  const dir = await makeTempDir(t);
  const store = await openFeedStore({ dataDir: dir, now: () => NOW_MS });
  const doors = openDoors(store);
  const fakeAiModule = {
    id: 'ai',
    async start() {
      return { agentFirst: null, status: () => ({ state: 'none' }), async askAs() { throw Object.assign(new Error('No AI'), { kind: 'attention' }); } };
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
    const [clean, qs = ''] = pathname.split('?');
    const route = host.getRoutes(clean)?.[method];
    assert.ok(route, `route ${method} ${pathname} must exist`);
    return route.handle({ body, query: new URLSearchParams(qs), by });
  };
  return { store, doors, host, callRoute };
}

test('active parcels show carrier/status/expected day in display and join mail rows; delivered drops', async (t) => {
  const { store, doors, host, callRoute } = await startHarness(t);
  await store.choose([['account', 'mail:open-acc', { ai: 'agent' }]], { by: 'person' });
  await store.upsertItems('mail:open-acc', [
    {
      externalId: 'active-1',
      kind: 'mail',
      sourceLabel: 'Home',
      title: 'Order ORD-1 has shipped',
      author: 'Acme <dispatch@acme.example.com>',
      sender: 'dispatch@acme.example.com',
      excerpt: 'Your parcel is on its way with DPD. Estimated delivery today.',
      body: 'Your parcel is on its way with DPD. Estimated delivery today.',
      publishedAt: NOW_MS - HOUR_MS,
    },
    {
      externalId: 'done-1',
      kind: 'mail',
      sourceLabel: 'Home',
      title: 'Order ORD-2 delivered',
      author: 'Books & Co <orders@books.example.com>',
      sender: 'orders@books.example.com',
      excerpt: 'Royal Mail delivered your parcel.',
      body: 'Royal Mail delivered your parcel.',
      publishedAt: NOW_MS - 2 * HOUR_MS,
    },
  ]);

  const { body } = await callRoute('GET', '/api/tracking/list');
  const active = body.tracking.display.active;
  assert.equal(active.length, 1, 'delivered parcel drops out of the display projection');
  assert.equal(active[0].carrier, 'DPD');
  assert.equal(active[0].status, 'Shipped');
  assert.equal(active[0].expectedDay, 'Today');
  assert.equal(active[0].isPrivate, undefined, 'display projection never carries privacy flags');

  // decorate joins activeParcel onto the matching mail item only (accountId + messageId).
  const mails = doors.person.listItems([]).filter((item) => item.kind === 'mail');
  const decorated = host.decorate(mails, doors.person);
  const activeMail = decorated.find((item) => item.title.includes('ORD-1'));
  const doneMail = decorated.find((item) => item.title.includes('ORD-2'));
  assert.ok(activeMail?.activeParcel, 'active delivery mail carries its parcel');
  assert.equal(activeMail.activeParcel.carrier, 'DPD');
  assert.equal(activeMail.activeParcel.expectedDay, 'Today');
  assert.equal(doneMail?.activeParcel, null, 'delivered mail carries no parcel');
});

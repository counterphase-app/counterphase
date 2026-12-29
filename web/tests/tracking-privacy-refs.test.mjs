/**
 * Parcel tracking: per-message accountId+messageId through merges, fail-closed privacy at the
 * model boundary, and archived/mailbox-only row privacy via causeOfMail + source openness.
 *
 * Synthetic data only (example.* domains, invented tracking numbers, no real names), no network.
 * These run through the real `createTrackingModule` production prompt boundary with a fake `askAi`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  collectTrackers,
  foldSameTrackingNumberDuplicates,
  mergeRefs,
  refsOf,
} from '../server/modules/tracking/rules.mjs';
import {
  activeParcelsByMail,
  attachActiveParcelToMail,
  displayEntryOf,
  isNoAiMail,
  modelPromptLinesFor,
  partitionForModel,
} from '../server/modules/tracking/display.mjs';

import { openFeedStore } from '../server/feed-store.mjs';
import { openDoors } from '../server/door.mjs';
import { startModules } from '../server/module-host.mjs';
import { itemIdOf } from '../server/item-id.mjs';
import { createTrackingModule } from '../server/modules/tracking/index.mjs';
import { createAgentFirst } from '../server/modules/ai/agent-first.mjs';

const TZ = 'Europe/London';
const NOW_MS = 1_796_121_000_000; // Tue 1 Dec 2026 10:30 London
const NOW = Math.floor(NOW_MS / 1000);
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const HOUR = 3_600;

// ---- 1. Pure rules: per-message accountId+messageId survive every merge -------------------------

function trackerOf(overrides = {}) {
  return {
    key: 'shop.example.com|same-1',
    merchant: 'Shop Example',
    carrier: 'DPD',
    status: 'Shipped',
    rank: 3,
    kind: 'delivery',
    order: 'SAME-1',
    trackingNumber: 'SAME123456789',
    eta: '',
    msgId: 'm-a',
    sourceId: 'mail:acc-a',
    refs: [{ accountId: 'mail:acc-a', messageId: 'm-a' }],
    msgIds: ['m-a'],
    ts: NOW - HOUR,
    late: null,
    item: null,
    trackURL: null,
    stageTimes: { 3: NOW - HOUR },
    check: null,
    sender: 'shop.example.com',
    ...overrides,
  };
}

test('refsOf falls back to legacy msgIds+sourceId and mergeRefs unions by accountId+messageId', () => {
  assert.deepEqual(refsOf({ msgId: 'm1', sourceId: 'mail:a' }), [{ accountId: 'mail:a', messageId: 'm1' }]);
  assert.deepEqual(refsOf({ msgIds: ['m1', 'm2'], sourceId: 'mail:a' }), [
    { accountId: 'mail:a', messageId: 'm1' },
    { accountId: 'mail:a', messageId: 'm2' },
  ]);
  // Same messageId in two accounts stays two distinct references.
  const merged = mergeRefs(
    { refs: [{ accountId: 'mail:a', messageId: 'same-id' }] },
    { refs: [{ accountId: 'mail:b', messageId: 'same-id' }] },
  );
  assert.deepEqual(merged, [
    { accountId: 'mail:a', messageId: 'same-id' },
    { accountId: 'mail:b', messageId: 'same-id' },
  ]);
  // Exact duplicates collapse.
  assert.equal(mergeRefs({ refs: [{ accountId: 'mail:a', messageId: 'x' }] }, { refs: [{ accountId: 'mail:a', messageId: 'x' }] }).length, 1);
});

test('collectTrackers keeps each account with its own message id when two accounts share a key', () => {
  const mailA = {
    id: 'm-a', sourceId: 'mail:acc-a', fromName: 'Shop Example', fromAddr: 'orders@shop.example.com',
    subject: 'Order SAME-1 shipped', snippet: 'On its way with DPD.', text: 'On its way with DPD.',
    ts: NOW - 2 * HOUR, category: 'delivery',
  };
  const mailB = {
    id: 'm-b', sourceId: 'mail:acc-b', fromName: 'Shop Example', fromAddr: 'orders@shop.example.com',
    subject: 'Order SAME-1 is out for delivery', snippet: 'Out for delivery with DPD.', text: 'Out for delivery with DPD.',
    ts: NOW - HOUR, category: 'delivery',
  };
  const trackers = collectTrackers([mailA, mailB], NOW, TZ);
  assert.equal(trackers.length, 1, 'same key folds into one parcel');
  const t = trackers[0];
  assert.deepEqual(new Set(t.refs.map((r) => `${r.accountId}\u0000${r.messageId}`)), new Set([
    'mail:acc-a\u0000m-a',
    'mail:acc-b\u0000m-b',
  ]), 'each source message keeps its own accountId, never one shared source');
  assert.deepEqual(new Set(t.msgIds), new Set(['m-a', 'm-b']));
});

test('foldSameTrackingNumberDuplicates does not assign merged IDs to one source', () => {
  const merchant = trackerOf({ key: 'shop.example.com|same-1', msgId: 'm-a', sourceId: 'mail:acc-a', refs: [{ accountId: 'mail:acc-a', messageId: 'm-a' }], rank: 2, status: 'Ordered' });
  const carrier = trackerOf({
    key: 'ups.example.com|out for delivery', merchant: 'UPS', carrier: 'UPS', msgId: 'm-b', sourceId: 'mail:acc-b',
    refs: [{ accountId: 'mail:acc-b', messageId: 'm-b' }], msgIds: ['m-b'], rank: 4, status: 'Out for delivery',
  });
  const folded = foldSameTrackingNumberDuplicates([merchant, carrier]);
  assert.equal(folded.length, 1);
  const t = folded[0];
  // The primary advances to the higher-rank source, and both references keep their own account.
  assert.equal(t.msgId, 'm-b');
  assert.equal(t.sourceId, 'mail:acc-b');
  assert.deepEqual(new Set(t.refs.map((r) => `${r.accountId}\u0000${r.messageId}`)), new Set([
    'mail:acc-a\u0000m-a',
    'mail:acc-b\u0000m-b',
  ]));
});

// ---- 2. Display: mailRefs use per-message refs; denied/unknown never reach a model --------------

function cardOf(tracker = {}) {
  const t = {
    key: 'shop.example.com|same-1',
    merchant: 'Shop Example',
    carrier: 'DPD',
    status: 'Out for delivery',
    rank: 4,
    kind: 'delivery',
    order: 'SAME-1',
    eta: '2026-12-01',
    msgId: 'm-a',
    sourceId: 'mail:acc-a',
    ts: NOW - HOUR,
    late: null,
    item: 'Oak board',
    trackURL: 'https://track.example.com/1',
    deliveryWindow: '10:00–12:00',
    pickupCode: '884422',
    sender: 'shop.example.com',
    ...tracker,
  };
  return {
    id: t.key, title: 'Oak board', tracker: t, group: 'arriving', received: false, delivered: false,
    late: false, needsCheck: false, stage: 4, etaPhrase: 'Arrives today', briefDay: 'today',
  };
}

test('mailRefs carry the same message id under two accounts and join both mail rows', () => {
  const card = cardOf({ refs: [{ accountId: 'mail:acc-a', messageId: 'same-id' }, { accountId: 'mail:acc-b', messageId: 'same-id' }] });
  const entry = displayEntryOf(card, { nowSec: NOW, timeZone: TZ });
  assert.deepEqual(entry.mailRefs, [
    { accountId: 'mail:acc-a', messageId: 'same-id' },
    { accountId: 'mail:acc-b', messageId: 'same-id' },
  ]);
  const byMail = activeParcelsByMail([entry]);
  assert.ok(byMail['mail:acc-a\u0000same-id'], 'account A key present');
  assert.ok(byMail['mail:acc-b\u0000same-id'], 'account B key present');

  const items = [
    { id: 'same-id', kind: 'mail', account: 'mail:acc-a', mail: { account: 'mail:acc-a' } },
    { id: 'same-id', kind: 'mail', account: 'mail:acc-b', mail: { account: 'mail:acc-b' } },
  ];
  const attached = attachActiveParcelToMail({ mailItems: items, activeDisplayEntries: [entry] });
  assert.ok(attached[0].activeParcel, 'account A row gets the parcel');
  assert.ok(attached[1].activeParcel, 'account B row gets the parcel');
});

function entryWith(privacyOf, tracker = {}) {
  return displayEntryOf(cardOf(tracker), { nowSec: NOW, timeZone: TZ, privacyOf });
}

test('a reference whose openness is denied or unknown is excluded from the model', () => {
  const open = entryWith(() => ({ isPrivate: false, isNoAI: false }));
  const denied = entryWith(() => ({ denied: true }), { key: 'x|denied', carrier: 'Secret Courier', pickupCode: 'SECRET1' });
  const unknown = entryWith(() => ({ unknown: true }), { key: 'x|unknown', carrier: 'Mystery Post', pickupCode: 'SECRET2' });
  const missing = entryWith(() => undefined, { key: 'x|missing', carrier: 'Unknown Post', pickupCode: 'SECRET3' });

  const { modelSafe, allActive } = partitionForModel([open, denied, unknown, missing]);
  assert.equal(allActive.length, 4, 'the person still sees every active parcel');
  assert.deepEqual(modelSafe.map((e) => e.id), ['shop.example.com|same-1'], 'only the provably-open parcel reaches a model');
  assert.doesNotMatch(modelPromptLinesFor(modelSafe).join('\n'), /Secret Courier|Mystery Post|Unknown Post|SECRET/, 'no denied/unknown parcel detail leaks');
});

test('isNoAiMail fails closed for a missing source, and a closed account is both private and No-AI', () => {
  const open = (sourceId) => sourceId === 'mail:open';
  assert.equal(isNoAiMail({}, 'mail:open', open), false);
  assert.equal(isNoAiMail({}, 'mail:closed', open), true);
  assert.equal(isNoAiMail({}, '', open), true);
  assert.equal(isNoAiMail({ ai: 'none' }, 'mail:open', open), true);
});

// ---- 3. Module boundary: production prompt boundary through a fake askAi ------------------------

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-tracking-refs-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function startHarness(t, { hasAi = false, askAi = null } = {}) {
  const dir = await makeTempDir(t);
  const store = await openFeedStore({ dataDir: dir, now: () => NOW_MS });
  const doors = openDoors(store);
  const asked = [];
  const fakeAiModule = {
    id: 'ai',
    async start() {
      const af = createAgentFirst({ now: () => NOW_MS, door: doors.agents, store, hasAi: () => hasAi });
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
  const host = await startModules([fakeAiModule, createTrackingModule({ timeZone: TZ })], {
    dataDir: dir, store, doors, readConfig: async () => ({ feeds: [] }), getFeeds: async () => [],
    fetchFn: async () => { throw new Error('Network disabled in tests'); }, now: () => NOW_MS, onWarning: () => {},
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
  return { store, doors, host, asked, callRoute };
}

function seedMailboxMail(store, { source, folder = 'INBOX', role = 'inbox', uid, externalId, fromName, fromAddr, subject, text, at, id }) {
  const mailId = id || itemIdOf(source, externalId);
  const existingFolders = store.mail.folders(source);
  if (!existingFolders.some((f) => f.path === folder)) {
    store.mail.saveFolders(source, [...existingFolders, { path: folder, name: folder, role }]);
  }
  store.mail.add(source, folder, [{
    uid, id: mailId, at, isSeen: false, isAnswered: false, thread: [`t-${uid}`],
    data: {
      externalId, title: subject, author: `${fromName} <${fromAddr}>`,
      from: { name: fromName, address: fromAddr }, to: [{ name: 'Reader', address: 'reader@example.test' }], cc: [],
      excerpt: text.slice(0, 220), text, files: [], messageId: `<${externalId}@example.test>`,
    },
  }]);
  return mailId;
}

test('one parcel across two accounts keeps both account/message refs and joins both mail rows', async (t) => {
  const { store, doors, host, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi(job, req) {
      assert.equal(job, 'tracking');
      const payload = JSON.parse(req.prompt);
      return {
        text: JSON.stringify({
          items: payload.emails.map(({ n }) => ({
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Shop Example', carrier: 'DPD', trackingNumber: 'SAME123456789', orderNumber: '',
            status: 'Shipped', expectedDay: '2026-12-02', item: 'Oak board',
          })),
        }),
        by: 'fake-agent',
      };
    },
  });

  await store.choose([['account', 'mail:acc-a', { ai: 'agent' }], ['account', 'mail:acc-b', { ai: 'agent' }]], { by: 'person' });
  await store.upsertItems('mail:acc-a', [{
    externalId: 'a-1', kind: 'mail', sourceLabel: 'Home',
    title: 'Your order has shipped', author: 'Shop Example <orders@shop.example.com>', sender: 'orders@shop.example.com',
    excerpt: 'Your Oak board is on its way.', body: 'Your Oak board is on its way.', publishedAt: NOW_MS - 2 * HOUR_MS,
  }]);
  await store.upsertItems('mail:acc-b', [{
    externalId: 'b-1', kind: 'mail', sourceLabel: 'Work',
    title: 'Your order has shipped', author: 'Shop Example <orders@shop.example.com>', sender: 'orders@shop.example.com',
    excerpt: 'Your Oak board is on its way.', body: 'Your Oak board is on its way.', publishedAt: NOW_MS - HOUR_MS,
  }]);

  const { body } = await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 1, 'one batch prompt for both open mails');
  assert.equal(body.tracking.cards.length, 1, 'the two mails fold into one parcel');

  const byMail = body.tracking.display.byMail;
  const idA = itemIdOf('mail:acc-a', 'a-1');
  const idB = itemIdOf('mail:acc-b', 'b-1');
  assert.ok(byMail[`mail:acc-a\u0000${idA}`], 'account A key present');
  assert.ok(byMail[`mail:acc-b\u0000${idB}`], 'account B key present');

  const mails = doors.person.listItems([]).filter((item) => item.kind === 'mail');
  const decorated = host.decorate(mails, doors.person);
  assert.equal(decorated.filter((m) => m.activeParcel).length, 2, 'both accounts’ mail rows carry the shared parcel');
});

test('archived private mail (closed account) never reaches the agent and is not model-safe', async (t) => {
  const { store, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi() {
      throw new Error('Archived private mail MUST NOT reach the agent');
    },
  });

  // Archived, mailbox-only row under an account that was never opened for the agent.
  seedMailboxMail(store, {
    source: 'mail:arch-closed', folder: 'Archive', role: 'archive', uid: 1, externalId: 'arch-1',
    fromName: 'Secret Shop', fromAddr: 'orders@secretshop.example.com',
    subject: 'Your order ARCH-99 has shipped', text: 'Your parcel is on its way with DPD.',
    at: NOW_MS - DAY_MS,
  });

  const { body } = await callRoute('GET', '/api/tracking/list');
  assert.equal(asked.length, 0, '0 requests for archived private mail');
  const active = body.tracking.display.active;
  assert.equal(active.length, 1, 'the person still sees the archived parcel');
  assert.equal(active[0].carrier, 'DPD');
  assert.equal(active[0].isPrivate, undefined, 'public display never carries privacy flags');

  // The same projection must fail closed at the model boundary: with the account closed, the
  // parcel is private and No-AI, so nothing is model-safe.
  const mail = { id: 'arch-1', sourceId: 'mail:arch-closed', sender: 'orders@secretshop.example.com', folder: 'Archive', thread: [] };
  const cause = store.privacy.causeOfMail({ id: mail.id, sourceId: mail.sourceId, sender: mail.sender, folder: mail.folder, thread: mail.thread });
  assert.ok(cause, 'archived mail has a real privacy cause');
  assert.equal(cause.by, 'account');
});

test('pickup code survives the agent boundary and reaches the display projection', async (t) => {
  const { store, asked, callRoute } = await startHarness(t, {
    hasAi: true,
    async askAi(job, req) {
      assert.equal(job, 'tracking');
      const payload = JSON.parse(req.prompt);
      return {
        text: JSON.stringify({
          items: payload.emails.map(({ n }) => ({
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Locker Shop', carrier: 'InPost', trackingNumber: '', orderNumber: 'LS-1',
            status: 'Ready to collect', expectedDay: '2026-12-01', item: 'Blue wool jumper',
          })),
        }),
        by: 'fake-agent',
      };
    },
  });

  await store.choose([['account', 'mail:open-acc', { ai: 'agent' }]], { by: 'person' });
  await store.upsertItems('mail:open-acc', [{
    externalId: 'pk-1', kind: 'mail', sourceLabel: 'Home',
    title: 'Your parcel is ready to collect', author: 'Locker Shop <orders@lockershop.example.com>', sender: 'orders@lockershop.example.com',
    excerpt: 'Your Blue wool jumper is ready in your locker. Pickup code: 884422', body: 'Your Blue wool jumper is ready in your locker. Pickup code: 884422',
    publishedAt: NOW_MS - HOUR_MS,
  }]);

  const { body } = await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 1);
  const active = body.tracking.display.active;
  assert.equal(active.length, 1);
  assert.equal(active[0].pickupCode, '884422', 'pickup code preserved on the display entry');
  assert.equal(active[0].status, 'Ready to collect');

  // The same pickup code must not be sent to a model when the parcel is private/No-AI.
  const card = {
    id: 'lockershop.example.com|ls-1',
    title: 'Blue wool jumper',
    tracker: { key: 'lockershop.example.com|ls-1', merchant: 'Locker Shop', carrier: 'InPost', status: 'Ready to collect', rank: 4, kind: 'delivery', order: 'LS-1', eta: '2026-12-01', msgId: 'pk-1', sourceId: 'mail:open-acc', refs: [{ accountId: 'mail:open-acc', messageId: 'pk-1' }], ts: NOW - HOUR_MS, late: null, item: 'Blue wool jumper', trackURL: '', deliveryWindow: '', pickupCode: '884422', sender: 'lockershop.example.com' },
    group: 'arriving', received: false, delivered: false, late: false, needsCheck: false, stage: 4, etaPhrase: 'Arrives today', briefDay: 'today',
  };
  const privateEntry = displayEntryOf(card, { nowSec: NOW, timeZone: TZ, privacyOf: () => ({ isPrivate: true }) });
  assert.doesNotMatch(modelPromptLinesFor(partitionForModel([privateEntry]).modelSafe).join('\n'), /884422/, 'private pickup code never reaches a model');
});

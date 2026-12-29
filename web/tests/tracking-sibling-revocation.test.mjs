/**
 * Parcel tracking sibling revocation during the first delivery extraction, through the real
 * `createTrackingModule` production prompt path with a fake `askAi`.
 *
 * Synthetic regression: an Inbox person item A and a mailbox-only Archive sibling B share the same
 * account and conversation. While the first delivery prompt is out, a folder rule on
 * `mail:open/Archive` is added via `store.choose` (emitting the normal choicesChanged), making B
 * private and therefore A private too. The model then returns a valid delivery response with no
 * item name. The follow-up TrackerNameEngine prompt must not contain A, and no runner or persisted
 * agent/name cache may be left for A. An open control proves the item-name path still works.
 *
 * Synthetic data only (example.* domains, invented order number), no network, no real names.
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
import { mailContentHash } from '../server/modules/tracking/agent.mjs';
import { createAgentFirst } from '../server/modules/ai/agent-first.mjs';

const TZ = 'Europe/London';
const NOW_MS = 1_796_121_000_000; // Tue 1 Dec 2026 10:30 London
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const SOURCE = 'mail:open';
const FROM_NAME = 'Example Shop';
const FROM_ADDR = 'orders@shop.example.com';
const SUBJECT = 'Order SN-7331 shipped';
const TEXT_A = 'Your Ceramic kettle is on its way with DPD. Ref A-INBOX-41.';
const TEXT_B = 'Your Ceramic kettle is on its way with DPD. Ref B-ARCHIVE-77.';
const THREAD = ['t-sibling-revocation'];
const ITEM_NAME = 'Ceramic kettle';

const folderRule = { type: 'folder', value: 'mail:open/Archive', label: 'Archive', at: NOW_MS, by: 'person' };

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-track-sibling-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Open a full module host with a fake AI whose prompts are captured in `asked`. */
async function openHarness(dir, { askAi = null } = {}) {
  const store = await openFeedStore({ dataDir: dir, now: () => NOW_MS });
  const doors = openDoors(store);
  const asked = [];
  let agentFirst = null;
  const fakeAiModule = {
    id: 'ai',
    async start() {
      agentFirst = createAgentFirst({ now: () => NOW_MS, door: doors.agents, store, hasAi: () => true });
      return {
        agentFirst,
        status: () => ({ state: 'ready' }),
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

function seedMailboxMail(store, { source, folder, role, uid, externalId, fromName, fromAddr, subject, text, at, id, thread }) {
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

/** Seed Inbox person item A and mailbox-only Archive sibling B sharing account and thread. */
async function seedSiblingPair(store) {
  const idA = itemIdOf(SOURCE, 'sibling-inbox-a');
  await store.upsertItems(SOURCE, [{
    externalId: 'sibling-inbox-a',
    kind: 'mail',
    sourceLabel: 'Home',
    folder: 'INBOX',
    thread: THREAD,
    title: SUBJECT,
    author: `${FROM_NAME} <${FROM_ADDR}>`,
    sender: FROM_ADDR,
    excerpt: TEXT_A,
    body: TEXT_A,
    publishedAt: NOW_MS - HOUR_MS,
  }]);
  const idB = seedMailboxMail(store, {
    source: SOURCE,
    folder: 'Archive',
    role: 'archive',
    uid: 2,
    externalId: 'sibling-archive-b',
    fromName: FROM_NAME,
    fromAddr: FROM_ADDR,
    subject: SUBJECT,
    text: TEXT_B,
    at: NOW_MS - DAY_MS,
    thread: THREAD,
  });
  return { idA, idB };
}

const hashA = mailContentHash({
  subject: SUBJECT,
  snippet: TEXT_A.slice(0, 220),
  text: TEXT_A,
  fromName: FROM_NAME,
  fromAddr: FROM_ADDR.toLowerCase(),
});

function deliveryResponseFor(req) {
  const payload = JSON.parse(req.prompt);
  return {
    text: JSON.stringify({
      items: payload.emails.map(({ n }) => ({
        n,
        isDelivery: true,
        verdict: 'parcel',
        kind: 'delivery',
        merchant: FROM_NAME,
        carrier: 'DPD',
        trackingNumber: '',
        orderNumber: 'SN-7331',
        status: 'Shipped',
        expectedDay: '2026-12-02',
        item: '',
      })),
    }),
    by: 'fake-agent',
  };
}

test('mid-flight sibling revocation: no name prompt or cache leaks Inbox item A after its Archive sibling becomes private', async (t) => {
  const { store, asked, callRoute, agentFirst } = await startHarness(t, {
    askAi: async (job, req) => {
      assert.equal(job, 'tracking');
      if (req.systemPrompt.includes('Name the thing')) {
        return { text: ITEM_NAME, by: 'fake-agent' };
      }
      // The first delivery prompt carries A while it is still open. Add the Archive folder rule
      // through the normal choice path (which emits choicesChanged) before answering.
      await store.choose([['rule', 'folder:mail:open/Archive', folderRule]], { by: 'person' });
      return deliveryResponseFor(req);
    },
  });
  await store.choose([['account', SOURCE, { ai: 'agent' }]], { by: 'person' });
  const { idA } = await seedSiblingPair(store);

  await callRoute('POST', '/api/tracking/refresh', { force: true });

  assert.ok(asked.length >= 1, 'the first delivery prompt was sent');
  assert.ok(asked[0].request.prompt.includes('A-INBOX-41'), 'the first prompt includes Inbox item A');

  const namePrompts = asked.slice(1).filter(({ request }) => request.systemPrompt.includes('Name the thing'));
  assert.equal(
    namePrompts.some(({ request }) => request.prompt.includes('A-INBOX-41')),
    false,
    'no subsequent name prompt may contain revoked Inbox item A',
  );
  assert.equal(namePrompts.length, 0, 'no TrackerNameEngine prompt is sent for the revoked conversation');

  const runner = agentFirst();
  assert.ok(runner, 'the agent-first runner is available');
  assert.equal(runner.getCached('tracking-extract', idA, hashA), undefined, 'runner delivery cache remains empty for A');
  assert.equal(runner.getCached('tracking-name', idA, hashA), undefined, 'runner name cache remains empty for A');

  const records = store.readRecords('tracker_state') || {};
  assert.equal(records[`agent|${idA}`], undefined, 'persisted agent|A remains empty');
  const nameKeys = Object.keys(records).filter((key) => key.startsWith('name|'));
  assert.deepEqual(nameKeys, [], 'no related name cache is persisted after revocation');
});

test('open control: an unnamed delivery in the same sibling setup still gets a name prompt and caches it', async (t) => {
  const { store, asked, callRoute, agentFirst } = await startHarness(t, {
    askAi: async (job, req) => {
      assert.equal(job, 'tracking');
      if (req.systemPrompt.includes('Name the thing')) {
        return { text: ITEM_NAME, by: 'fake-agent' };
      }
      return deliveryResponseFor(req);
    },
  });
  await store.choose([['account', SOURCE, { ai: 'agent' }]], { by: 'person' });
  const { idA } = await seedSiblingPair(store);

  const { body } = await callRoute('POST', '/api/tracking/refresh', { force: true });

  assert.equal(asked.length, 2, 'delivery prompt then name prompt');
  assert.ok(asked[0].request.prompt.includes('A-INBOX-41'), 'the delivery prompt includes Inbox item A');
  assert.ok(asked[1].request.systemPrompt.includes('Name the thing'), 'the second prompt is the TrackerNameEngine prompt');
  assert.ok(asked[1].request.prompt.includes('A-INBOX-41'), 'the name prompt includes open Inbox item A');
  assert.ok(body.tracking.cards.some((card) => card.title === ITEM_NAME), 'the named item appears on the card');

  const runner = agentFirst();
  assert.ok(runner.getCached('tracking-extract', idA, hashA), 'the runner caches the delivery extraction for A');
  const records = store.readRecords('tracker_state') || {};
  assert.ok(records[`agent|${idA}`], 'the delivery extraction is persisted for A');
  const nameEntries = Object.entries(records).filter(([key]) => key.startsWith('name|'));
  assert.equal(nameEntries.length, 1, 'the item name is cached once');
  assert.equal(nameEntries[0][1].state, ITEM_NAME);
  assert.equal(nameEntries[0][1].meta?.msgId, idA, 'the name cache points at A');
});

test('revocation during the name request removes the earlier extraction and drops the returned name', async (t) => {
  const { store, asked, callRoute, agentFirst } = await startHarness(t, {
    askAi: async (_, req) => {
      if (!req.systemPrompt.includes('Name the thing')) return deliveryResponseFor(req);
      await store.choose([['rule', 'folder:mail:open/Archive', folderRule]], { by: 'person' });
      return { text: ITEM_NAME, by: 'fake-agent' };
    },
  });
  await store.choose([['account', SOURCE, { ai: 'agent' }]], { by: 'person' });
  const { idA } = await seedSiblingPair(store);
  await callRoute('POST', '/api/tracking/refresh', { force: true });
  assert.equal(asked.length, 2);
  assert.match(asked[1].request.systemPrompt, /Name the thing/);
  const records = store.readRecords('tracker_state') || {};
  assert.equal(records[`agent|${idA}`], undefined);
  assert.equal(Object.keys(records).some(key => key.startsWith('name|')), false);
  for (const scope of ['tracking-extract', 'tracking-name']) {
    assert.equal(agentFirst().getCached(scope, idA, hashA), undefined);
  }
});

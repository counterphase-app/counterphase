import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { startServer } from '../server/run-server.mjs';
import { createServerAdapter, openServerSession, SERVER_API, SERVER_PROTOCOL_VERSION, SERVER_SNAPSHOT_FORMAT } from '../src/adapter/serverAdapter.js';
import { createBuildReloadController, hasActiveDraftOrSend } from '../src/frame/buildReload.js';
import { followMail } from '../src/places/mail/follow.js';
import { listQuery } from '../src/places/mail/list.js';
import { createStore } from '../src/state/store.js';

const AT = Date.UTC(2026, 11, 21, 12, 0, 0);

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-delta-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

async function startDeltaServer(t, dataDir, { initialItems = [], now = () => AT } = {}) {
  let fixtureStore;
  const server = await startServer({
    dataDir,
    port: 0,
    now,
    refreshInBackground: false,
    modules: [{
      id: 'delta-fixture',
      async start({ store }) {
        fixtureStore = store;
        return {};
      },
    }],
    fetchFn: async (url) => ({ status: 404, url, body: Buffer.alloc(0), headers: {} }),
  });
  t.after(() => server.close());
  if (initialItems.length) {
    await fixtureStore.upsertItems('saved:delta-test', initialItems, { complete: true });
  }
  const url = new URL(server.url);
  const call = (pathname, options = {}) => fetch(url.origin + pathname, {
    ...options,
    headers: { Origin: url.origin, ...options.headers },
  });
  const token = await openServerSession({ launchCode: url.hash.slice('#cap='.length), fetchFn: call });
  return { server, fixtureStore, call, token };
}

const makeEntry = (id, title, publishedAt, extra = {}) => ({
  externalId: id,
  kind: 'reading',
  title,
  body: `Body for ${title}.`,
  url: `https://example.test/${id}`,
  publishedAt,
  ...extra,
});

test('server sends exact item deltas for add, change and remove, and falls back after too many revisions', async (t) => {
  const dataDir = await tempDir(t);
  const { fixtureStore, call, token } = await startDeltaServer(t, dataDir, {
    initialItems: [
      makeEntry('a', 'Alpha', AT - 1000),
      makeEntry('b', 'Beta', AT - 2000),
      makeEntry('c', 'Gamma', AT - 3000),
    ],
  });
  const answers = [];
  const adapter = createServerAdapter({
    token,
    fetchFn: async (pathname, options) => {
      const res = await call(pathname, options);
      if (pathname.startsWith(SERVER_API.items)) answers.push(await res.clone().json());
      return res;
    },
  });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();

  assert.equal(answers.length, 1);
  assert.equal(answers[0].items.length, 3);
  assert.equal(answers[0].itemsDelta, undefined);
  const firstItemsRev = answers[0].itemsRevision;

  // 1. Change one item in place: only that item is sent, no order array needed.
  await fixtureStore.upsertItems('saved:delta-test', [
    makeEntry('a', 'Alpha', AT - 1000),
    makeEntry('b', 'Beta updated', AT - 2000),
    makeEntry('c', 'Gamma', AT - 3000),
  ], { complete: true });
  assert.equal((await store.syncServer()).ok, true);
  const changeAns = answers.at(-1);
  assert.equal(changeAns.items, undefined);
  assert.equal(changeAns.itemsDelta.upserted.length, 1);
  assert.equal(changeAns.itemsDelta.upserted[0].title, 'Beta updated');
  assert.deepEqual(changeAns.itemsDelta.removed, []);
  assert.equal(changeAns.itemsDelta.order, undefined);
  assert.deepEqual(store.peek().items.map((item) => item.title), ['Alpha', 'Beta updated', 'Gamma']);

  // 2. Add a new newest item: upserted has only the new item, order places it first.
  await fixtureStore.upsertItems('saved:delta-test', [
    makeEntry('d', 'Delta new', AT),
    makeEntry('a', 'Alpha', AT - 1000),
    makeEntry('b', 'Beta updated', AT - 2000),
    makeEntry('c', 'Gamma', AT - 3000),
  ], { complete: true });
  assert.equal((await store.syncServer()).ok, true);
  const addAns = answers.at(-1);
  assert.equal(addAns.items, undefined);
  // The mark for a source's latest item moves to the new one, so the one that had it is sent again, and no other (300dec5a).
  assert.deepEqual(addAns.itemsDelta.upserted.map((item) => [item.title, Boolean(item.series?.latest)]), [['Delta new', true], ['Alpha', false]]);
  assert.deepEqual(addAns.itemsDelta.removed, []);
  assert.equal(addAns.itemsDelta.order.length, 4);
  assert.deepEqual(store.peek().items.map((item) => item.title), ['Delta new', 'Alpha', 'Beta updated', 'Gamma']);
  assert.deepEqual(store.peek().items.map((item) => item.sortOrder), [0, 1, 2, 3]);

  // 3. Remove an item (and modify another at the same time): sortOrder stays exact 0..N-1 with no ties.
  await fixtureStore.upsertItems('saved:delta-test', [
    makeEntry('a', 'Alpha', AT - 1000),
    makeEntry('b', 'Beta again', AT - 2000),
    makeEntry('c', 'Gamma', AT - 3000),
  ], { complete: true });
  assert.equal((await store.syncServer()).ok, true);
  const removeAns = answers.at(-1);
  assert.equal(removeAns.items, undefined);
  assert.equal(removeAns.itemsDelta.removed.length, 1);
  // With the newest gone, the mark goes back to Alpha, which is sent for that alone.
  assert.deepEqual(removeAns.itemsDelta.upserted.map((item) => [item.title, Boolean(item.series?.latest)]), [['Alpha', true], ['Beta again', false]]);
  assert.equal(removeAns.itemsDelta.order.length, 3, 'membership change sends full canonical order');
  assert.equal(removeAns.itemsDelta.orderMoves, undefined);
  assert.deepEqual(store.peek().items.map((item) => item.title), ['Alpha', 'Beta again', 'Gamma']);
  assert.deepEqual(store.peek().items.map((item) => item.sortOrder), [0, 1, 2]);

  // 4. Advance beyond history limit (64) and ask from the stale first revision: server falls back to full items.
  for (let i = 0; i < 66; i += 1) {
    await fixtureStore.upsertItems('saved:delta-test', [
      makeEntry('a', `Alpha ${i}`, AT - 1000),
      makeEntry('b', 'Beta again', AT - 2000),
      makeEntry('c', 'Gamma', AT - 3000),
    ], { complete: true });
    // Trigger server snapshot recording for each revision.
    const r = await call(SERVER_API.items, { headers: { [SERVER_API.tokenHeader]: token } });
    await r.json();
  }
  const staleRes = await call(`${SERVER_API.items}?itemsRevision=${encodeURIComponent(firstItemsRev)}&delta=1`, {
    headers: { [SERVER_API.tokenHeader]: token },
  });
  const staleBody = await staleRes.json();
  assert.equal(staleBody.itemsDelta, undefined);
  assert.equal(staleBody.items.length, 3);
  assert.equal(staleBody.items[0].title, 'Alpha 65');
});

test('server restart falls back cleanly to a full snapshot', async (t) => {
  const dataDir = await tempDir(t);
  const first = await startDeltaServer(t, dataDir, {
    initialItems: [makeEntry('a', 'Alpha', AT - 1000), makeEntry('b', 'Beta', AT - 2000)],
  });
  let activeCall = first.call;
  let activeToken = first.token;
  const answers = [];
  const adapter = createServerAdapter({
    token: activeToken,
    resume: async () => activeToken,
    fetchFn: async (pathname, options) => {
      const res = await activeCall(pathname, options);
      if (pathname.startsWith(SERVER_API.items) && res.ok) answers.push(await res.clone().json());
      return res;
    },
  });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  assert.equal(answers.at(-1).items.length, 2);
  await first.server.close();

  const second = await startDeltaServer(t, dataDir);
  await second.fixtureStore.upsertItems('saved:delta-test', [
    makeEntry('a', 'Alpha after restart', AT - 1000),
    makeEntry('b', 'Beta', AT - 2000),
    makeEntry('c', 'Gamma new', AT),
  ], { complete: true });
  activeCall = second.call;
  activeToken = second.token;
  assert.equal((await store.syncServer()).ok, true);
  assert.equal(answers.at(-1).itemsDelta, undefined, 'restart falls back to a full snapshot');
  assert.equal(answers.at(-1).items.length, 3);
  assert.deepEqual(store.peek().items.map((item) => item.title), ['Gamma new', 'Alpha after restart', 'Beta']);
});

test('Undo works across item deltas and preserves changes that arrived since the action', async (t) => {
  const dataDir = await tempDir(t);
  const { fixtureStore, call, token } = await startDeltaServer(t, dataDir, {
    initialItems: [
      makeEntry('a', 'Alpha', AT - 1000),
      makeEntry('b', 'Beta', AT - 2000),
      makeEntry('c', 'Gamma', AT - 3000),
    ],
  });
  const answers = [];
  const adapter = createServerAdapter({
    token,
    fetchFn: async (pathname, options) => {
      const res = await call(pathname, options);
      if (pathname.startsWith(SERVER_API.items)) answers.push(await res.clone().json());
      return res;
    },
  });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  const [alpha, beta] = store.peek().items;

  store.toggleSave(alpha.id);
  await store.syncServer();
  assert.equal(store.peek().items.find((i) => i.id === alpha.id).saved, true);

  // Another item changes while Alpha is saved -> arrives as a delta.
  await fixtureStore.upsertItems('saved:delta-test', [
    makeEntry('a', 'Alpha', AT - 1000),
    makeEntry('b', 'Beta with summary', AT - 2000),
    makeEntry('c', 'Gamma', AT - 3000),
  ], { complete: true });
  await store.syncServer();
  assert.equal(answers.at(-1).items, undefined);
  assert.equal(answers.at(-1).itemsDelta.upserted.length, 1);

  // Undo restores Alpha's saved state without losing Beta's delta update.
  store.undo();
  await store.syncServer();
  assert.equal(store.peek().items.find((i) => i.id === alpha.id).saved, false);
  assert.equal(store.peek().items.find((i) => i.id === beta.id).title, 'Beta with summary');
});

test('an archived mail is never undone by a late delta and Mail page two survives Feed deltas', async (t) => {
  const feed = {
    id: 'feed-1', kind: 'reading', status: 'active', title: 'Story', gist: '', body: 'Text.', author: 'A',
    sourceLabel: 'S', avatarInitials: 'A', avatarTone: 'blue', timestampLabel: '1h', chips: [], publishedAt: AT, sortOrder: 0,
  };
  const mailItem = (id, more = {}) => ({
    id, kind: 'mail', status: 'active', title: id, gist: '', body: 'Mail text.', author: 'M',
    sourceLabel: 'Home', avatarInitials: 'M', avatarTone: 'teal', timestampLabel: '1h', chips: [],
    publishedAt: AT - 500, sortOrder: 1, mail: { account: 'home', box: 'inbox', folder: 'INBOX', conversation: id }, ...more,
  });
  const m1 = mailItem('m1', { pinned: true, sortOrder: 1 });
  const m2 = mailItem('m2', { pinned: true, publishedAt: AT - 1000, sortOrder: 2 });
  const m3 = mailItem('m3', { publishedAt: AT - 2000, sortOrder: 3 });

  let nextAnswer = {
    format: SERVER_SNAPSHOT_FORMAT,
    revision: 'r1',
    itemsRevision: 'ir1',
    items: [feed, m1, m2],
    modules: { mail: { accounts: 1, contentRevision: '1.0', list: [{ source: 'home', ai: 'agent', state: 'ok', checkedAt: AT }] } },
  };
  let holdPoll = null;
  let holdArchive = null;
  const fetchFn = async (pathname) => {
    if (pathname === '/api/mail/act' && holdArchive) {
      await holdArchive;
      return {
        ok: true, status: 200,
        json: async () => ({
          state: 'done', batch: 1,
          archived: [{ id: m1.id, kept: false, status: 'done', pinned: false, private: false, box: 'archive', folder: 'Archive' }],
        }),
      };
    }
    if (pathname.startsWith(SERVER_API.items)) {
      if (holdPoll) await holdPoll;
      return { ok: true, status: 200, json: async () => structuredClone(nextAnswer) };
    }
    return { ok: true, status: 200, json: async () => ({ items: [], accounts: [], followUps: [] }) };
  };

  const store = createStore(createServerAdapter({ token: 't', fetchFn }), {
    themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null,
  });
  await store.init();

  // Set up Mail page two and select m3.
  const follower = followMail({
    store,
    isCover: () => false,
    call: async (p) => {
      if (!p.startsWith('/api/mail/list?')) return { accounts: [] };
      const isSecond = p.includes('cursor=p2');
      return { items: isSecond ? [m3] : [m1, m2], hasMore: !isSecond, nextCursor: isSecond ? null : 'p2' };
    },
  });
  t.after(() => follower.stop());
  store.setSection('mail');
  store.setInboxLook('newest');
  await new Promise((resolve) => setImmediate(resolve));
  const key = listQuery(store.getState());
  await follower.more(key);
  store.selectItem(m3.id);
  const stampBefore = store.getState().mail.stamp;

  // A Feed delta arrives: Mail page two, selection and stamp stay completely intact.
  nextAnswer = {
    format: SERVER_SNAPSHOT_FORMAT,
    revision: 'r2',
    itemsRevision: 'ir2',
    itemsDelta: { upserted: [{ ...feed, summary: 'Arrived via delta.' }], removed: [] },
    modules: nextAnswer.modules,
  };
  await store.syncServer();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.getState().mail.stamp, stampBefore);
  assert.equal(store.getState().selectedItem?.id, m3.id);
  assert.deepEqual(store.getState().mail.lists[key].items.map((i) => i.id), [m1.id, m2.id, m3.id]);
  assert.equal(store.peek().items.find((i) => i.id === feed.id).summary, 'Arrived via delta.');

  // Start a poll that returns a late delta updating m1 while m1 is being archived.
  let releasePoll;
  holdPoll = new Promise((resolve) => { releasePoll = resolve; });
  nextAnswer = {
    format: SERVER_SNAPSHOT_FORMAT,
    revision: 'r3',
    itemsRevision: 'ir3',
    itemsDelta: { upserted: [{ ...m1, summary: 'Late summary on archived mail.' }], removed: [] },
    modules: nextAnswer.modules,
  };
  const stalePoll = store.syncServer();
  await new Promise((resolve) => setImmediate(resolve));

  let releaseArchive;
  holdArchive = new Promise((resolve) => { releaseArchive = resolve; });
  const archiving = store.putMail(m1.id, 'archive');
  releaseArchive();
  await archiving;

  // Now the late delta resolves: it must NOT resurrect m1.
  releasePoll();
  await stalePoll;
  assert.ok(!store.peek().items.some((i) => i.id === m1.id), 'late delta did not resurrect archived mail');
});

test('force sync and mid-sync saves still use item deltas instead of redownloading everything', async (t) => {
  const dataDir = await tempDir(t);
  const { fixtureStore, call, token } = await startDeltaServer(t, dataDir, {
    initialItems: [
      makeEntry('a', 'Alpha', AT - 1000),
      makeEntry('b', 'Beta', AT - 2000),
      makeEntry('c', 'Gamma', AT - 3000),
    ],
  });
  const answers = [];
  let onFetch = null;
  const adapter = createServerAdapter({
    token,
    fetchFn: async (pathname, options) => {
      if (pathname.startsWith(SERVER_API.items) && onFetch) {
        const fn = onFetch;
        onFetch = null;
        fn();
      }
      const res = await call(pathname, options);
      if (pathname.startsWith(SERVER_API.items)) answers.push(await res.clone().json());
      return res;
    },
  });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  assert.equal(answers.at(-1).items.length, 3);

  // sync({ force: true }) refreshes status without redownloading unchanged items.
  await adapter.sync({ force: true });
  assert.equal(answers.at(-1).items, undefined);
  assert.equal(answers.at(-1).itemsDelta, undefined);

  // A local change made mid-sync retries with a delta, not a full snapshot.
  const [alpha] = store.peek().items;
  await fixtureStore.upsertItems('saved:delta-test', [
    makeEntry('a', 'Alpha', AT - 1000),
    makeEntry('b', 'Beta changed', AT - 2000),
    makeEntry('c', 'Gamma', AT - 3000),
  ], { complete: true });
  onFetch = () => store.toggleSave(alpha.id);
  await store.syncServer();
  assert.equal(answers.at(-1).items, undefined, 'retry after concurrent save used a delta');
  assert.ok(answers.at(-1).itemsDelta.upserted.length <= 2);
  assert.equal(store.peek().items.find((i) => i.id === alpha.id).saved, true);
  assert.equal(store.peek().items.find((i) => i.id === store.peek().items[1].id).title, 'Beta changed');
});

test('deltas omit unchanged module status blobs and merge changed modules accurately', async (t) => {
  const dataDir = await tempDir(t);
  let fixtureStore;
  let counter = 1;
  const server = await startServer({
    dataDir,
    port: 0,
    now: () => AT,
    refreshInBackground: false,
    modules: [
      {
        id: 'ai',
        async start({ store }) {
          fixtureStore = store;
          return { status: () => ({ step: counter }) };
        },
      },
      {
        id: 'tracking',
        async start() {
          return { status: () => ({ cards: Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, carrier: 'Royal Mail' })) }) };
        },
      },
    ],
    fetchFn: async (url) => ({ status: 404, url, body: Buffer.alloc(0), headers: {} }),
  });
  t.after(() => server.close());
  const { origin, hash } = new URL(server.url);
  const call = (pathname, options = {}) => fetch(`${origin}${pathname}`, {
    ...options,
    headers: { Origin: origin, ...options.headers },
  });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: call });
  await fixtureStore.upsertItems('saved:mod-delta', [makeEntry('a', 'Alpha', AT - 1000)], { complete: true });

  const answers = [];
  const adapter = createServerAdapter({
    token,
    fetchFn: async (pathname, options) => {
      const res = await call(pathname, options);
      if (pathname.startsWith(SERVER_API.items)) answers.push(await res.clone().json());
      return res;
    },
  });
  const first = await adapter.load();
  assert.equal(answers.at(-1).modules.ai.step, 1);
  assert.equal(answers.at(-1).modules.tracking.cards.length, 40);
  assert.ok(answers.at(-1).modulesRevision);
  assert.equal(first.ai.step, 1);
  assert.equal(first.tracking.cards.length, 40);

  // When items change but modules do not, modulesDelta.changed is empty while merged snapshot keeps tracking & ai.
  await fixtureStore.upsertItems('saved:mod-delta', [makeEntry('a', 'Alpha 2', AT - 1000)], { complete: true });
  const second = await adapter.sync();
  assert.equal(answers.at(-1).modules, undefined);
  assert.deepEqual(answers.at(-1).modulesDelta, { changed: {}, removed: [] });
  assert.equal(second.tracking.cards.length, 40);
  assert.equal(second.ai.step, 1);

  // When only `ai` changes, `tracking` is omitted from the wire payload and preserved in the merged snapshot.
  counter = 2;
  fixtureStore.touch();
  const third = await adapter.sync();
  assert.equal(answers.at(-1).modules, undefined);
  assert.deepEqual(Object.keys(answers.at(-1).modulesDelta.changed), ['ai']);
  assert.equal(answers.at(-1).modulesDelta.changed.ai.step, 2);
  assert.equal(third.ai.step, 2);
  assert.equal(third.tracking.cards.length, 40);
});

test('overlapping sync deltas from the same base A->B and A->C retry from B instead of leaving stale B changes, removals or Undo state', async (t) => {
  const dataDir = await tempDir(t);
  let fixtureStore;
  let aiStep = 1;
  const server = await startServer({
    dataDir,
    port: 0,
    now: () => AT,
    refreshInBackground: false,
    modules: [{
      id: 'ai',
      async start({ store }) {
        fixtureStore = store;
        return { status: () => ({ step: aiStep }) };
      },
    }],
    fetchFn: async (url) => ({ status: 404, url, body: Buffer.alloc(0), headers: {} }),
  });
  t.after(() => server.close());

  const { origin, hash } = new URL(server.url);
  const rawCall = (pathname, options = {}) => fetch(`${origin}${pathname}`, {
    ...options,
    headers: { Origin: origin, ...options.headers },
  });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: rawCall });

  // Server state A: Alpha, Beta, Gamma; ai.step = 1.
  await fixtureStore.upsertItems('saved:overlap-test', [
    makeEntry('a', 'Alpha', AT - 1000),
    makeEntry('b', 'Beta', AT - 2000),
    makeEntry('c', 'Gamma', AT - 3000),
  ], { complete: true });

  // Gate the two overlapping /api/items calls so both are sent from base A,
  // first observes B on the server, second observes C on the server, and both arrive in request order.
  const gates = [];
  let interceptOverlap = false;
  const adapter = createServerAdapter({
    token,
    fetchFn: async (pathname, options) => {
      if (interceptOverlap && pathname.startsWith(SERVER_API.items)) {
        const idx = gates.length;
        if (idx < 2) {
          const sent = Promise.withResolvers();
          const releaseFetch = Promise.withResolvers();
          const releaseAnswer = Promise.withResolvers();
          gates.push({ pathname, sent, releaseFetch, releaseAnswer });
          sent.resolve();
          await releaseFetch.promise;
          const res = await rawCall(pathname, options);
          await releaseAnswer.promise;
          return res;
        }
      }
      return rawCall(pathname, options);
    },
  });

  // Wrap adapter so we can drive two overlapping adapter.sync() calls from base A while feeding
  // both answers in order through the real store (applyItemDelta + Undo).
  const queuedSyncs = [];
  const wrappedAdapter = {
    ...adapter,
    sync: (options) => (queuedSyncs.length ? queuedSyncs.shift() : adapter.sync(options)),
  };
  const store = createStore(wrappedAdapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  const [alpha, beta, gamma] = store.peek().items;
  assert.equal(store.peek().server.ai.step, 1);

  // User saves Alpha (creating an Undo entry) before the overlapping syncs.
  store.toggleSave(alpha.id);
  await store.syncServer();
  assert.equal(store.peek().items.find((i) => i.id === alpha.id).saved, true);

  // Start two overlapping adapter.sync() calls from base A (both capture base A revisions before either resolves).
  interceptOverlap = true;
  const p1 = adapter.sync();
  const p2 = adapter.sync();
  await new Promise((resolve) => {
    const check = () => (gates.length === 2 ? resolve() : setTimeout(check, 5));
    check();
  });
  assert.equal(gates[0].pathname, gates[1].pathname, 'both overlapping requests sent the same base A revisions');

  // Move server to state B: Alpha title changed, B-only item added, Gamma removed, ai.step = 2.
  aiStep = 2;
  await fixtureStore.upsertItems('saved:overlap-test', [
    makeEntry('a', 'Alpha (B only)', AT - 1000),
    makeEntry('b', 'Beta', AT - 2000),
    makeEntry('d', 'B-only ghost', AT - 500),
  ], { complete: true });
  gates[0].releaseFetch.resolve();
  gates[0].releaseAnswer.resolve();
  queuedSyncs.push(p1);
  await store.syncServer();
  assert.equal(store.peek().items.find((i) => i.id === alpha.id).title, 'Alpha (B only)');
  assert.equal(store.peek().items.some((i) => i.title === 'B-only ghost'), true);
  assert.equal(store.peek().items.some((i) => i.id === gamma.id), false);
  assert.equal(store.peek().server.ai.step, 2);

  // Move server to state C: Alpha reverted to A ('Alpha'), B-only ghost removed, Gamma back,
  // Beta updated to 'Beta (C)', ai.step reverted to 1.
  aiStep = 1;
  await fixtureStore.upsertItems('saved:overlap-test', [
    makeEntry('a', 'Alpha', AT - 1000),
    makeEntry('b', 'Beta (C)', AT - 2000),
    makeEntry('c', 'Gamma', AT - 3000),
  ], { complete: true });
  gates[1].releaseFetch.resolve();
  gates[1].releaseAnswer.resolve();
  queuedSyncs.push(p2);
  await store.syncServer();

  // Browser must equal server state C exactly — no stale B title, no ghost B item, Gamma restored, ai.step === 1.
  const atC = store.peek();
  assert.deepEqual(atC.items.map((i) => i.title), ['Alpha', 'Beta (C)', 'Gamma']);
  assert.equal(atC.items.find((i) => i.id === alpha.id).saved, true);
  assert.equal(atC.items.find((i) => i.id === beta.id).title, 'Beta (C)');
  assert.equal(atC.items.find((i) => i.id === gamma.id).title, 'Gamma');
  assert.equal(atC.server.ai.step, 1);

  // Undo still restores Alpha cleanly without resurrecting B or losing C.
  interceptOverlap = false;
  store.undo();
  await store.syncServer();
  const afterUndo = store.peek();
  assert.deepEqual(afterUndo.items.map((i) => i.title), ['Alpha', 'Beta (C)', 'Gamma']);
  assert.equal(afterUndo.items.find((i) => i.id === alpha.id).saved, false);
  assert.equal(afterUndo.server.ai.step, 1);
});

test('deltas send compact orderMoves for small reorders and omit unchanged needs', async (t) => {
  const dataDir = await tempDir(t);
  let fixtureStore;
  let needsList = Array.from({ length: 10 }, (_, i) => ({ id: `need-${i}`, kind: 'reminder', title: `Need ${i}` }));
  let step = 1;
  let swapOrder = false;
  const server = await startServer({
    dataDir,
    port: 0,
    now: () => AT,
    refreshInBackground: false,
    modules: [
      {
        id: 'ai',
        async start({ store }) {
          fixtureStore = store;
          return {
            status: () => ({ step }),
            needs: () => needsList,
            decorate: (items) => {
              if (!swapOrder || items.length < 25) return items;
              const copy = items.slice();
              const [moved] = copy.splice(22, 1);
              copy.splice(2, 0, moved);
              return copy;
            },
          };
        },
      },
    ],
    fetchFn: async (url) => ({ status: 404, url, body: Buffer.alloc(0), headers: {} }),
  });
  t.after(() => server.close());
  const { origin, hash } = new URL(server.url);
  const rawCall = (pathname, options = {}) => fetch(`${origin}${pathname}`, {
    ...options,
    headers: { Origin: origin, ...options.headers },
  });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: rawCall });
  const initialEntries = Array.from({ length: 40 }, (_, i) => makeEntry(`ord-${i}`, `Item ${i}`, AT - i * 1000));
  await fixtureStore.upsertItems('saved:order-moves', initialEntries, { complete: true });

  const responses = [];
  const adapter = createServerAdapter({
    token,
    fetchFn: async (pathname, options) => {
      const res = await rawCall(pathname, options);
      if (pathname.startsWith(SERVER_API.items)) responses.push(await res.clone().json());
      return res;
    },
  });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  assert.equal(responses.at(-1).needs.length, 10);
  const beforeIds = store.peek().items.map((i) => i.id);
  const expectedMovedId = beforeIds[22];

  // Move 1 item out of 40 and change module status without changing `needs`.
  swapOrder = true;
  step = 2;
  fixtureStore.touch();
  await store.syncServer();
  const deltaBody = responses.at(-1);
  assert.equal(deltaBody.items, undefined);
  assert.equal(deltaBody.itemsDelta.order, undefined, 'small reorder uses orderMoves instead of full order');
  assert.deepEqual(deltaBody.itemsDelta.orderMoves, [[expectedMovedId, 2]]);
  assert.equal(deltaBody.needs, undefined, 'unchanged needs array is omitted from delta');

  // Client item order and needs match the server exactly.
  const expectedAfter = beforeIds.slice();
  expectedAfter.splice(22, 1);
  expectedAfter.splice(2, 0, expectedMovedId);
  assert.deepEqual(store.peek().items.map((i) => i.id), expectedAfter);
  assert.deepEqual(store.peek().items.map((i) => i.sortOrder), expectedAfter.map((_, i) => i));
  assert.equal(store.peek().server.needs.length, 10);

  // Changing `needs` sends the updated array in the next delta.
  needsList = [{ id: 'need-updated', kind: 'reminder', title: 'Updated need' }];
  fixtureStore.touch();
  await store.syncServer();
  assert.deepEqual(responses.at(-1).needs, needsList);
  assert.deepEqual(store.peek().server.needs, needsList);
});

test('optimistic inserts (createNote unshift, deleteNote splice, mail push) converge to exact server snapshot order', async (t) => {
  const dataDir = await tempDir(t);
  let fixtureStore;
  let noteAtEnd = true;
  const server = await startServer({
    dataDir,
    port: 0,
    now: () => AT - 60_000,
    refreshInBackground: false,
    modules: [
      {
        id: 'ai',
        async start({ store }) {
          fixtureStore = store;
          return {
            // Place notes at the end (opposite of createNote's optimistic unshift to index 0).
            decorate: (items) => {
              if (!noteAtEnd) return items;
              return [...items.filter((i) => i.kind !== 'note'), ...items.filter((i) => i.kind === 'note')];
            },
          };
        },
      },
    ],
    fetchFn: async (url) => ({ status: 404, url, body: Buffer.alloc(0), headers: {} }),
  });
  t.after(() => server.close());
  const { origin, hash } = new URL(server.url);
  const rawCall = (pathname, options = {}) => fetch(`${origin}${pathname}`, {
    ...options,
    headers: { Origin: origin, ...options.headers },
  });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: rawCall });
  const initialEntries = Array.from({ length: 30 }, (_, i) => makeEntry(`opt-${i}`, `Item ${i}`, AT - i * 1000));
  await fixtureStore.upsertItems('saved:optimistic-order', initialEntries, { complete: true });

  const responses = [];
  const adapter = createServerAdapter({
    token,
    fetchFn: async (pathname, options) => {
      const res = await rawCall(pathname, options);
      if (pathname.startsWith(SERVER_API.items)) responses.push(await res.clone().json());
      return res;
    },
  });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();

  async function freshFullIds() {
    const res = await rawCall(SERVER_API.items, {
      headers: { 'X-Counterphase-Token': token, [SERVER_API.bodiesHeader]: 'omitted' },
    });
    return (await res.json()).items.map((item) => item.id);
  }

  // 1. Optimistic createNote unshifts to index 0, whereas the server places the note at the end.
  const noteId = store.createNote({ title: 'Optimistic note', body: 'Hello from client' });
  assert.equal(store.peek().items[0].id, noteId, 'optimistic note is unshifted to front');
  await store.syncServer();
  const noteAck = responses.at(-1);
  assert.ok(Array.isArray(noteAck.itemsDelta?.order), 'membership change sends full order, not orderMoves');
  assert.equal(noteAck.itemsDelta?.orderMoves, undefined);
  assert.deepEqual(store.peek().items.map((i) => i.id), await freshFullIds(), 'browser matches server order after createNote');
  assert.equal(store.peek().items.at(-1).id, noteId, 'note is placed at server canonical position');

  // 2. Optimistic deleteNote splices out the note; server sends full order on removal.
  store.deleteNote(noteId);
  await store.syncServer();
  const delAck = responses.at(-1);
  assert.ok(Array.isArray(delAck.itemsDelta?.order), 'removal sends full order');
  assert.equal(delAck.itemsDelta?.orderMoves, undefined);
  assert.deepEqual(store.peek().items.map((i) => i.id), await freshFullIds(), 'browser matches server order after deleteNote');

  // 3. Simulate optimistic push to end (as in mail/doing.js applyArchiveReceipt / giveBack) followed by an identical-set delta.
  const target = store.peek().items[0];
  store.toggleSave(target.id);
  // Also simulate a local push reorder of an existing item while ID set is unchanged.
  const reordered = store.peek().items.filter((i) => i.id !== target.id);
  reordered.push(store.peek().items.find((i) => i.id === target.id));
  store.peek().items.splice(0, store.peek().items.length, ...reordered);
  await store.syncServer();
  assert.deepEqual(store.peek().items.map((i) => i.id), await freshFullIds(), 'browser restores exact server order even after local push reorder');
});

test('property check: random sequence of adds, removes, moves, archives and Undos via deltas matches fresh full snapshot', async (t) => {
  const dataDir = await tempDir(t);
  let fixtureStore;
  let rankOverride = new Map();
  const server = await startServer({
    dataDir,
    port: 0,
    now: () => AT,
    refreshInBackground: false,
    modules: [
      {
        id: 'ai',
        async start({ store }) {
          fixtureStore = store;
          return {
            decorate: (items) => {
              if (!rankOverride.size) return items;
              return items.slice().sort((a, b) => {
                const ra = rankOverride.get(a.id) ?? 0;
                const rb = rankOverride.get(b.id) ?? 0;
                if (ra !== rb) return rb - ra;
                return b.publishedAt - a.publishedAt || a.id.localeCompare(b.id);
              });
            },
          };
        },
      },
    ],
    fetchFn: async (url) => ({ status: 404, url, body: Buffer.alloc(0), headers: {} }),
  });
  t.after(() => server.close());
  const { origin, hash } = new URL(server.url);
  const rawCall = (pathname, options = {}) => fetch(`${origin}${pathname}`, {
    ...options,
    headers: { Origin: origin, ...options.headers },
  });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: rawCall });

  // Deterministic PRNG (mulberry32) so failures are 100% reproducible.
  let seed = 0x51f15e3d;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];

  let nextEntryId = 1;
  let feedEntries = Array.from({ length: 28 }, (_, i) => makeEntry(`p-${nextEntryId++}`, `Story ${i}`, AT - i * 1000));
  await fixtureStore.upsertItems('saved:prop-delta', feedEntries, { complete: true });

  const adapter = createServerAdapter({ token, fetchFn: rawCall });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();

  const normalize = (items) => items.map(({ id, title, status, saved, pinned, read, sortOrder }) => ({ id, title, status, saved, pinned, read, sortOrder }));

  async function assertMatchesFullSnapshot(stepLabel) {
    const res = await rawCall(SERVER_API.items, {
      headers: { 'X-Counterphase-Token': token, [SERVER_API.bodiesHeader]: 'omitted' },
    });
    const full = await res.json();
    assert.deepEqual(
      normalize(store.peek().items),
      normalize(full.items),
      `browser diverged from full snapshot at ${stepLabel}`,
    );
  }

  await assertMatchesFullSnapshot('init');

  for (let step = 0; step < 35; step += 1) {
    const op = Math.floor(rand() * 7);
    if (op === 0) {
      // Add 1-2 feed items on server.
      const count = 1 + Math.floor(rand() * 2);
      for (let k = 0; k < count; k += 1) {
        const n = nextEntryId++;
        feedEntries.push(makeEntry(`p-${n}`, `Story ${n}`, AT - Math.floor(rand() * 30_000)));
      }
      await fixtureStore.upsertItems('saved:prop-delta', feedEntries, { complete: true });
    } else if (op === 1 && feedEntries.length > 22) {
      // Remove 1-2 feed items on server.
      const removeIdx = Math.floor(rand() * feedEntries.length);
      feedEntries.splice(removeIdx, 1);
      await fixtureStore.upsertItems('saved:prop-delta', feedEntries, { complete: true });
    } else if (op === 2) {
      // Small reorder (1-3 items change rank, identical ID set -> exercises orderMoves).
      const current = store.peek().items;
      const moveCount = 1 + Math.floor(rand() * 3);
      for (let k = 0; k < moveCount; k += 1) {
        const item = pick(current);
        rankOverride.set(item.id, Math.floor((rand() - 0.5) * 200));
      }
      fixtureStore.touch();
    } else if (op === 3) {
      // Major reorder (>30% items change rank -> falls back to full order).
      rankOverride = new Map();
      for (const item of store.peek().items) {
        rankOverride.set(item.id, Math.floor(rand() * 1000));
      }
      fixtureStore.touch();
    } else if (op === 4) {
      // Client archive or save on an item.
      const item = pick(store.peek().items.filter((i) => i.kind !== 'note'));
      if (item) {
        if (rand() < 0.5) store.toggleDone(item.id);
        else store.toggleSave(item.id);
      }
    } else if (op === 5) {
      // Optimistic note create (unshift) or delete (splice).
      const notes = store.peek().items.filter((i) => i.kind === 'note');
      if (!notes.length || rand() < 0.6) {
        store.createNote({ title: `Note ${step}`, body: `Body ${step}` });
      } else {
        store.deleteNote(pick(notes).id);
      }
    } else if (op === 6 && store.peek().undoStack.length > 0) {
      // Undo last client action.
      store.undo();
    }

    await store.syncServer();
    await assertMatchesFullSnapshot(`step-${step}-op-${op}`);
  }
});

test('wire protocol version gates orderMoves and omitted needs for old vs new clients', async (t) => {
  const dataDir = await tempDir(t);
  let fixtureStore;
  let swapOrder = false;
  let step = 1;
  const needsList = [{ id: 'need-1', kind: 'reminder', title: 'Stay visible' }];
  const server = await startServer({
    dataDir,
    port: 0,
    now: () => AT,
    refreshInBackground: false,
    buildId: 'build-v2-test',
    modules: [
      {
        id: 'ai',
        async start({ store }) {
          fixtureStore = store;
          return {
            status: () => ({ step }),
            needs: () => needsList,
            decorate: (items) => {
              if (!swapOrder || items.length < 25) return items;
              const copy = items.slice();
              const [moved] = copy.splice(20, 1);
              copy.splice(1, 0, moved);
              return copy;
            },
          };
        },
      },
    ],
    fetchFn: async (url) => ({ status: 404, url, body: Buffer.alloc(0), headers: {} }),
  });
  t.after(() => server.close());
  const { origin, hash } = new URL(server.url);
  const rawCall = (pathname, options = {}) => fetch(`${origin}${pathname}`, {
    ...options,
    headers: { Origin: origin, ...options.headers },
  });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: rawCall });
  const initialEntries = Array.from({ length: 30 }, (_, i) => makeEntry(`proto-${i}`, `Item ${i}`, AT - i * 1000));
  await fixtureStore.upsertItems('saved:proto-test', initialEntries, { complete: true });

  // 1. Old client (no X-Counterphase-Protocol header, like merged 039668b5):
  const oldInit = await (await rawCall(SERVER_API.items, {
    headers: { 'X-Counterphase-Token': token, [SERVER_API.bodiesHeader]: 'omitted' },
  })).json();
  assert.equal(oldInit.buildId, 'build-v2-test');
  assert.equal(oldInit.needs.length, 1);

  // 2. New client (X-Counterphase-Protocol: 2):
  const newInit = await (await rawCall(SERVER_API.items, {
    headers: {
      'X-Counterphase-Token': token,
      [SERVER_API.bodiesHeader]: 'omitted',
      [SERVER_API.protocolHeader]: String(SERVER_PROTOCOL_VERSION),
    },
  })).json();
  assert.equal(newInit.buildId, 'build-v2-test');
  assert.equal(newInit.needs.length, 1);

  // Trigger a 1-item reorder (identical ID set) + module status bump while `needs` is unchanged.
  swapOrder = true;
  step = 2;
  fixtureStore.touch();

  const qs = `itemsRevision=${encodeURIComponent(oldInit.itemsRevision)}&delta=1&modulesRevision=${encodeURIComponent(oldInit.modulesRevision)}`;
  const oldDelta = await (await rawCall(`${SERVER_API.items}?${qs}`, {
    headers: { 'X-Counterphase-Token': token, [SERVER_API.bodiesHeader]: 'omitted' },
  })).json();
  assert.equal(oldDelta.itemsDelta.orderMoves, undefined, 'old client never receives orderMoves');
  assert.equal(oldDelta.itemsDelta.order.length, 30, 'old client receives full order');
  assert.deepEqual(oldDelta.needs, needsList, 'old client always receives needs');

  const newDelta = await (await rawCall(`${SERVER_API.items}?${qs}`, {
    headers: {
      'X-Counterphase-Token': token,
      [SERVER_API.bodiesHeader]: 'omitted',
      [SERVER_API.protocolHeader]: String(SERVER_PROTOCOL_VERSION),
    },
  })).json();
  assert.equal(newDelta.itemsDelta.order, undefined, 'new client uses orderMoves');
  assert.equal(newDelta.itemsDelta.orderMoves.length, 1);
  assert.equal(newDelta.needs, undefined, 'new client omits unchanged needs');
});

test('buildId change reloads once when idle after flushing writes and defers while a draft is open', async () => {
  const storageMap = new Map();
  const storage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
  };
  let flushed = 0;
  let reloads = 0;
  let currentBuildId = 'build-1';
  const baseItems = [
    {
      id: 'feed-111111111111111111111111',
      kind: 'reading',
      title: 'Alpha',
      gist: 'Gist',
      body: 'Body',
      author: 'Author',
      sourceLabel: 'Source',
      avatarInitials: 'AU',
      avatarTone: 'teal',
      timestampLabel: 'Just now',
      sortOrder: 0,
      priority: 'normal',
      status: 'active',
      saved: false,
      pinned: false,
      read: false,
      userNote: '',
      chips: [],
    },
  ];
  let rev = 0;
  let buildReload = null;
  const adapter = createServerAdapter({
    token: 'test-tok',
    onBuildId: (id) => void buildReload?.observe(id),
    fetchFn: async (pathname, options) => {
      if (pathname === SERVER_API.state) {
        flushed += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      rev += 1;
      const body = {
        format: SERVER_SNAPSHOT_FORMAT,
        door: 'person',
        revision: `rev-${rev}`,
        buildId: currentBuildId,
        itemsRevision: `ir-${rev}`,
        modulesRevision: `mr-${rev}`,
        greeting: 'Hello',
        briefDateLabel: 'Today',
        atAGlance: '1 unread',
        refreshing: false,
        checks: [],
        feeds: { total: 0, list: [] },
        chosen: { modules: [] },
        modules: {},
        needs: [],
        items: baseItems,
      };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  buildReload = createBuildReloadController({
    store,
    adapter,
    isBusy: () => hasActiveDraftOrSend(null, store.peek()),
    reload: () => { reloads += 1; },
    storage,
  });

  // Initial sync captures build-1 -> no reload.
  await store.init();
  assert.equal(reloads, 0);
  assert.equal(store.peek().server.buildUpdateAvailable, false);

  // Open a draft (composerOpen = true) and change server buildId to build-2: MUST NOT reload while draft is open!
  store.toggleComposer(true);
  assert.equal(hasActiveDraftOrSend(null, store.peek()), true);
  currentBuildId = 'build-2';
  await store.syncServer();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(reloads, 0, 'does not reload while a draft is open');
  assert.equal(await buildReload.reloadNow(), false, 'the reload button also preserves an open draft');
  assert.equal(store.peek().server.buildUpdateAvailable, true, 'shows deferred update notice');

  // Queue a pending write (toggleSave), then close the draft -> becomes idle -> flushes pending write and reloads ONCE!
  store.toggleSave(baseItems[0].id);
  store.toggleComposer(false);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(flushed >= 1, 'flushed pending write before reloading');
  assert.equal(reloads, 1, 'reloads once after becoming idle');

  // Another poll with the same new buildId does not trigger a second reload.
  await store.syncServer();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(reloads, 1, 'never reloads more than once for the same buildId');
});

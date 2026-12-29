/** Cached custom folders return stored rows immediately, refresh in the background, distinguish never-downloaded from empty, and preserve selection. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { followMail } from '../src/places/mail/follow.js';
import { createStore } from '../src/state/store.js';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const mail = (uid, subject, at = T0 - uid * 60_000) => ({
  uid,
  at: imapTime(at),
  raw: message({ From: 'Bo <bo@example.org>', To: USER, Subject: subject, 'Message-ID': `<${subject.replace(/\W/g, '')}-${uid}@example.org>` }, `Body of ${subject}.`),
});

async function connect(t, imap) {
  const app = await startModule(t, { dataDir: await tempDir(t) });
  const { accounts: [account] } = await app.call('accounts', {
    type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home',
  });
  await until(async () => (await app.call('accounts')).accounts.every(({ state }) => state === 'ok'), 'initial sync');
  return { ...app, source: `mail:${account.id}` };
}

test('cached folder returns stored rows immediately while IMAP is blocked, then updates in place', async (t) => {
  const imap = await startImap(t, {
    messages: [mail(1, 'Inbox hello')],
    folders: {
      Projects: { messages: [mail(1, 'Initial project note', T0 - 120_000)] },
    },
  });
  const app = await connect(t, imap);

  // First open starts background download and returns immediately with downloaded: false.
  const first = await app.call(`list?box=folder&account=${app.source}&folder=Projects`);
  assert.deepEqual([first.items.length, first.downloaded, first.checkedAt, first.refreshing], [0, false, null, true]);

  await until(async () => (await app.call(`list?box=folder&account=${app.source}&folder=Projects&refresh=0`)).downloaded, 'initial folder sync');
  const cached = await app.call(`list?box=folder&account=${app.source}&folder=Projects&refresh=0`);
  assert.equal(cached.downloaded, true);
  assert.ok(Number.isFinite(cached.checkedAt));
  assert.deepEqual(cached.items.map((i) => i.title), ['Initial project note']);
  const firstCheckedAt = cached.checkedAt;

  // Now stall IMAP on LIST so any synchronous wait would block, and add a new message on the server.
  let releaseImap;
  let listSeen = false;
  const blocked = new Promise((resolve) => { releaseImap = resolve; });
  t.after(() => releaseImap?.());
  imap.folders.Projects.messages.push(mail(2, 'New arrival', T0 - 10_000));
  const origAnswer = imap.answer;
  imap.answer = (command, socket, tag) => {
    if (command.startsWith('LIST ')) {
      listSeen = true;
      blocked.then(() => {
        if (!socket.destroyed) {
          for (const [name, { mark = '' }] of Object.entries(imap.folders)) {
            socket.write(`* LIST (${mark}) "/" "${name}"\r\n`);
          }
          socket.write(`${tag} OK done\r\n`);
        }
      });
      return true;
    }
    return origAnswer?.(command, socket, tag) ?? null;
  };
  app.clock.at += 30_000;

  // Opening the cached folder returns stored rows in <500ms even while IMAP is stalled!
  const started = performance.now();
  const immediate = await app.call(`list?box=folder&account=${app.source}&folder=Projects&refresh=1`);
  const elapsedMs = performance.now() - started;
  assert.ok(elapsedMs < 500, `expected immediate response, took ${elapsedMs}ms`);
  assert.deepEqual(immediate.items.map((i) => i.title), ['Initial project note']);
  assert.equal(immediate.checkedAt, firstCheckedAt);
  assert.equal(immediate.downloaded, true);
  assert.equal(immediate.refreshing, true);

  // Wait until IMAP actually hit the blocked LIST command, then release it.
  await until(() => listSeen, 'IMAP reached LIST');
  imap.answer = origAnswer;
  releaseImap();
  await until(async () => {
    const after = await app.call(`list?box=folder&account=${app.source}&folder=Projects&refresh=0`);
    return !after.refreshing && after.items.length === 2;
  }, 'background refresh finishes');

  const updated = await app.call(`list?box=folder&account=${app.source}&folder=Projects&refresh=0`);
  assert.deepEqual(updated.items.map((i) => i.title), ['New arrival', 'Initial project note']);
  assert.ok(updated.checkedAt > firstCheckedAt);
});

test('never downloaded folder and empty downloaded folder are distinct in list and folders metadata', async (t) => {
  const imap = await startImap(t, {
    messages: [mail(1, 'Inbox hello')],
    folders: {
      EmptyBox: { messages: [] },
      NeverOpened: { messages: [mail(1, 'Hidden mail')] },
    },
  });
  const app = await connect(t, imap);

  // Download EmptyBox, leave NeverOpened untouched.
  await app.call(`list?box=folder&account=${app.source}&folder=EmptyBox`);
  await until(async () => (await app.call(`list?box=folder&account=${app.source}&folder=EmptyBox&refresh=0`)).downloaded, 'EmptyBox synced');

  // Verify folder menu metadata distinguishes them.
  const { accounts: [{ folders }] } = await app.call('folders');
  const emptyMeta = folders.find((f) => f.path === 'EmptyBox');
  const neverMeta = folders.find((f) => f.path === 'NeverOpened');
  assert.ok(Number.isFinite(emptyMeta.checkedAt) && emptyMeta.count === 0);
  assert.equal(neverMeta.checkedAt, null);

  // If IMAP fails when opening NeverOpened, it still reports downloaded: false (never falsely empty).
  imap.answer = (_cmd, socket) => { socket.destroy(); return true; };
  await app.call(`list?box=folder&account=${app.source}&folder=NeverOpened&refresh=1`);
  await until(async () => !(await app.call(`list?box=folder&account=${app.source}&folder=NeverOpened&refresh=0`)).refreshing, 'failed refresh finishes');
  const failedNever = await app.call(`list?box=folder&account=${app.source}&folder=NeverOpened&refresh=0`);
  assert.equal(failedNever.downloaded, false);
  assert.equal(failedNever.checkedAt, null);
  assert.equal(failedNever.items.length, 0);
  assert.ok(failedNever.message);

  // Meanwhile EmptyBox still shows downloaded: true and its last checked time!
  const cachedEmpty = await app.call(`list?box=folder&account=${app.source}&folder=EmptyBox&refresh=0`);
  assert.equal(cachedEmpty.downloaded, true);
  assert.ok(Number.isFinite(cachedEmpty.checkedAt));
  assert.equal(cachedEmpty.items.length, 0);
});

test('selection stays on the same message when a background folder refresh prepends new rows', async () => {
  const responses = [
    {
      items: [
        { id: 'm-old-1', kind: 'mail', title: 'Older One', publishedAt: 1000, status: 'active', mail: { account: 'mail:1', box: 'folder', folder: 'Projects', conversation: 'c1' } },
        { id: 'm-old-2', kind: 'mail', title: 'Older Two', publishedAt: 900, status: 'active', mail: { account: 'mail:1', box: 'folder', folder: 'Projects', conversation: 'c2' } },
      ],
      hasMore: false,
      checkedAt: 1000,
      downloaded: true,
      refreshing: true,
    },
    {
      items: [
        { id: 'm-new-0', kind: 'mail', title: 'Brand New', publishedAt: 2000, status: 'active', mail: { account: 'mail:1', box: 'folder', folder: 'Projects', conversation: 'c0' } },
        { id: 'm-old-1', kind: 'mail', title: 'Older One', publishedAt: 1000, status: 'active', mail: { account: 'mail:1', box: 'folder', folder: 'Projects', conversation: 'c1' } },
        { id: 'm-old-2', kind: 'mail', title: 'Older Two', publishedAt: 900, status: 'active', mail: { account: 'mail:1', box: 'folder', folder: 'Projects', conversation: 'c2' } },
      ],
      hasMore: false,
      checkedAt: 2000,
      downloaded: true,
      refreshing: false,
    },
  ];
  let listCalls = 0;
  const call = async (url) => {
    if (url.startsWith('/api/mail/folders')) return { accounts: [] };
    if (url.startsWith('/api/mail/message')) return { id: 'm-old-2', title: 'Older Two', text: 'Body', files: [], pictures: 0, conversation: [] };
    const answer = responses[Math.min(listCalls, responses.length - 1)];
    listCalls += 1;
    return answer;
  };
  const snapshot = {
    info: { mode: 'server', label: 'Server' },
    greeting: 'Hello', briefDateLabel: 'Tue', atAGlance: '', refreshing: false, checks: [], needs: [],
    mail: { accounts: 1, needAttention: 0, list: [{ source: 'mail:1', label: 'Home', ai: 'none', aiAnswered: true, state: 'ok' }] },
    items: [],
  };
  const adapter = {
    mode: 'server',
    isServer: true,
    getInfo: () => snapshot.info,
    load: async () => snapshot,
    saveItems: async () => {},
    reset: async () => snapshot,
    sync: async () => snapshot,
    callFeature: call,
    commitChanges: async () => ({}),
    requestRefresh: async () => ({}),
  };
  const store = createStore(adapter, { storage: null });
  await store.init();
  const follower = followMail({ store, call, isCover: () => false, stayMs: 5 });
  store.openMailFolder({ account: 'mail:1', path: 'Projects', name: 'Projects' });
  await until(() => store.getState().visibleItems.length === 2, 'initial cached rows loaded');

  // Person selects the second message.
  store.selectItem('m-old-2');
  assert.equal(store.getState().selectedId, 'm-old-2');

  // Background refresh arrives with a brand new message at index 0.
  await until(() => store.getState().visibleItems.length === 3, 'background refresh applied');
  assert.equal(store.getState().visibleItems[0].id, 'm-new-0');
  assert.equal(store.getState().selectedId, 'm-old-2', 'selection must stay on m-old-2');
  follower.stop();
});

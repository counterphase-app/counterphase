// Work the page must not do for nothing (Test 7 performance): scrolling reads no derived state, a Feed update leaves
// Mail alone, syncs asked for together share one request, and one action does not copy the library.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createServerAdapter, SERVER_SNAPSHOT_FORMAT } from '../src/adapter/serverAdapter.js';
import { markReading } from '../src/frame/reading.js';
import { followMail } from '../src/places/mail/follow.js';
import { followBrief, tickClock } from '../src/places/brief/clock.js';
import { listQuery } from '../src/places/mail/list.js';
import { splitLive, liveLine } from '../src/shared/liveLine.js';
import { createStore } from '../src/state/store.js';

const AT = Date.now() - 1000;
const item = (id, more = {}) => ({
  id, kind: 'reading', status: 'active', title: id, gist: '', body: 'Text.', author: 'A', sourceLabel: 'S', avatarInitials: 'A',
  avatarTone: 'blue', timestampLabel: '1h', chips: [], publishedAt: AT, ...more,
});
const mail = (id, more = {}) => item(id, { kind: 'mail', mail: { account: 'home', box: 'inbox', folder: 'INBOX', conversation: id }, ...more });

function world(items) {
  const asked = [];
  let next = { format: SERVER_SNAPSHOT_FORMAT, revision: 'r1', items, modules: { mail: { accounts: 1, list: [{ source: 'home', ai: 'agent' }] } } };
  let gate = null;
  let archive = null;
  let archiveAnswer = { state: 'applied' };
  const fetchFn = async (path, options = {}) => {
    asked.push(path);
    if (path === '/api/mail/act' && archive) {
      await archive;
      return { ok: true, status: 200, json: async () => archiveAnswer };
    }
    if (path === '/api/items') {
      if (gate) await gate;
      const known = options.headers?.['X-Counterphase-Revision'];
      const answer = known === next.revision ? { format: SERVER_SNAPSHOT_FORMAT, revision: known, unchanged: true } : structuredClone(next);
      return { ok: true, status: 200, json: async () => answer };
    }
    return { ok: true, status: 200, json: async () => ({ items: [], followUps: [], accounts: [] }) };
  };
  const store = createStore(createServerAdapter({ token: 't', fetchFn }), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  return {
    store, asked,
    serve(items, revision, modules = next.modules) { next = { ...next, revision, items, modules }; },
    hold() { let open; gate = new Promise((resolve) => { open = resolve; }); return () => { gate = null; open(); }; },
    holdArchive(answer = archiveAnswer) {
      let finish;
      archiveAnswer = answer;
      archive = new Promise((resolve) => { finish = resolve; });
      return finish;
    },
  };
}

test('marking a list as being read works out nothing', async () => {
  const { store } = world([item('a')]);
  await store.init();
  store.setSection('feed');
  let derived = 0;
  const getState = store.getState;
  store.getState = () => { derived += 1; return getState(); };
  for (let i = 0; i < 10; i += 1) markReading(store);
  assert.equal(derived, 0);
});

test('a Feed summary leaves the mail stamp alone, new mail moves it, and what was put away stays away', async () => {
  const feed = [item('a'), item('b')];
  const { store, serve } = world([...feed, mail('m1', { sortOrder: 2 })]);
  await store.init();
  const stamp = store.getState().mail.stamp;
  serve([item('a', { summary: 'Now summarised.' }), item('b'), mail('m1', { sortOrder: 3 })], 'r2');
  await store.syncServer();
  assert.equal(store.getState().items.find(({ id }) => id === 'a').summary, 'Now summarised.');
  assert.equal(store.getState().mail.stamp, stamp, 'a Feed change does not refresh Mail');
  serve([item('a', { summary: 'Now summarised.' }), item('b'), mail('m1', { sortOrder: 3 }), mail('m2')], 'r3');
  await store.syncServer();
  assert.equal(store.getState().mail.stamp, stamp + 1, 'new mail does');
});

test('the second Mail page survives a Feed update and a mailbox check with no new mail', async (t) => {
  const feed = item('story');
  const first = mail('page-one', { sortOrder: 2 });
  const second = mail('page-two', { publishedAt: AT - 1000 });
  const { store, serve } = world([feed, first]);
  const account = { source: 'home', ai: 'agent', state: 'ok', checkedAt: AT };
  const modules = { mail: { accounts: 1, contentRevision: '4.0', list: [account] } };
  serve([feed, first], 'first-page', modules);
  await store.init();
  let view;
  t.after(store.subscribe(state => { view = state; }));
  const queries = [];
  let waitForPage;
  const follower = followMail({
    store, isCover: state => {
      assert.equal(state, view, 'Mail uses the published view to tell whether the reader covers the list');
      return false;
    },
    call: async (path) => {
      if (!path.startsWith('/api/mail/list?')) return { accounts: [] };
      queries.push(path);
      const isSecond = path.includes('cursor=second');
      if (isSecond && waitForPage) await waitForPage;
      return { items: isSecond ? [second] : [first], hasMore: !isSecond, nextCursor: isSecond ? null : 'second' };
    },
  });
  t.after(() => follower.stop());
  store.setSection('mail');
  store.setInboxLook('newest');
  await new Promise(resolve => setImmediate(resolve));
  const key = listQuery(store.getState());
  await follower.more(key);
  store.selectItem(second.id);
  const stamp = store.getState().mail.stamp;
  const ids = () => store.getState().mail.lists[key].items.map(({ id }) => id);
  assert.deepEqual(ids(), [first.id, second.id]);
  assert.equal(store.getState().selectedItem?.id, second.id);

  const then = AT + 1000;
  const updated = { mail: { ...modules.mail, list: [{ ...account, checkedAt: then }] } };
  serve([{ ...feed, summary: 'New.' }, { ...first, sortOrder: 3 }], 'feed-update', updated);
  await store.syncServer();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ids(), [first.id, second.id]);
  assert.equal(store.getState().selectedItem?.id, second.id);
  assert.equal(store.getState().mail.stamp, stamp);
  assert.equal(store.getState().server.mail.list[0].checkedAt, then, 'the health timestamp still updates');
  assert.equal(queries.length, 2, 'the first and second page are each requested once');

  let release;
  waitForPage = new Promise(resolve => { release = resolve; });
  serve([{ ...feed, summary: 'New.' }, first], 'archive-arrival', { mail: { ...updated.mail, contentRevision: '5.0' } });
  await store.syncServer();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(queries.length, 4, 'changed mailbox content refreshes both loaded pages');
  assert.deepEqual(ids(), [first.id, second.id]);
  assert.equal(store.getState().selectedItem?.id, second.id);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ids(), [first.id, second.id]);
  assert.equal(store.getState().selectedItem?.id, second.id);
});

test('nearby inbox bodies are fetched once, stay out of the drawn view until opened and do not mark mail read', async (t) => {
  const items = Array.from({ length: 7 }, (_, i) => mail(`m${i}`, { publishedAt: AT - i * 1000 }));
  const { store } = world(items);
  await store.init();
  const details = [];
  const follower = followMail({
    store,
    isCover: () => false,
    call: async (path) => {
      if (!path.startsWith('/api/mail/message?')) return {};
      const id = new URLSearchParams(path.split('?')[1]).get('id');
      details.push(id);
      return { text: `Full message ${id}` };
    },
  });
  t.after(() => follower.stop());
  store.setSection('mail');
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(details, ['m0', 'm1', 'm2']);
  assert.equal(store.peek().mail.details.m1, undefined);
  assert.equal(Boolean(store.peek().items.find(({ id }) => id === 'm1').read), false);

  store.selectItem('m1');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.peek().mail.details.m1?.text, 'Full message m1');
  assert.equal(details.filter(id => id === 'm1').length, 1);
  assert.ok(details.includes('m3'), 'the new selection warms its nearby rows');
  assert.ok(!details.includes('m6'), 'distant rows stay unloaded');
});

test('syncs asked for while one is on its way share one more request after it', async () => {
  const { store, asked, serve, hold } = world([item('a')]);
  await store.init();
  serve([item('a'), item('b')], 'r2');
  const release = hold();
  const before = asked.filter((path) => path === '/api/items').length;
  const all = Promise.all([store.syncServer(), store.syncServer(), store.syncServer(), store.syncServer()]);
  release();
  const answers = await all;
  assert.ok(answers.every(({ ok }) => ok));
  assert.equal(asked.filter((path) => path === '/api/items').length - before, 2);
  assert.ok(store.getState().items.some(({ id }) => id === 'b'));
});

test('Done changes only the item it touched, and Undo still brings it back after a snapshot', async () => {
  const items = Array.from({ length: 50 }, (_, n) => item(`i${n}`));
  const { store, serve } = world(items);
  await store.init();
  store.setSection('feed');
  const before = store.getState().items;
  store.toggleDone('i3');
  const after = store.getState().items;
  assert.equal(after.filter((one, index) => one !== before[index]).length, 1);
  assert.equal(after.find(({ id }) => id === 'i3').status, 'done');
  // The server agrees, and a summary arrives for another item.
  serve(items.map((one) => (one.id === 'i3' ? { ...one, status: 'done' } : one.id === 'i7' ? { ...one, summary: 'New.' } : one)), 'r2');
  await store.syncServer();
  store.undo();
  const restored = store.getState().items;
  assert.equal(restored.find(({ id }) => id === 'i3').status, 'active');
  assert.equal(restored.find(({ id }) => id === 'i7').summary, 'New.', 'Undo keeps what arrived after the action');
});

test('a list in which only a live line changed is told apart from one whose rows changed', () => {
  const page = (count, rows) => `<div>${liveLine(`<div data-sorting-line="feed">${count} of 900</div>`)}${rows}</div>`;
  assert.equal(splitLive(page(10, '<p>a</p>')).frame, splitLive(page(11, '<p>a</p>')).frame);
  assert.notEqual(splitLive(page(10, '<p>a</p>')).frame, splitLive(page(10, '<p>b</p>')).frame);
  assert.deepEqual(splitLive(page(11, '')).lines, ['<div data-sorting-line="feed">11 of 900</div>']);
});

test('an archived row stays out of the published inbox while the action is pending', async () => {
  const archived = mail('file-me', { pinned: true });
  const next = mail('keep-me', { pinned: true });
  const { store, serve, holdArchive } = world([archived, next]);
  await store.init();
  store.setSection('mail');
  store.selectItem(archived.id);
  await Promise.resolve();
  const ids = () => store.getState().visibleItems.map(({ id }) => id);
  assert.ok(ids().includes(archived.id));
  const finish = holdArchive();
  const stop = store.subscribe((published) => {
    assert.equal(store.getState(), published);
    assert.ok(!published.visibleItems.some(({ id }) => id === archived.id));
    assert.equal(published.selectedItem?.id, next.id);
  });
  const filing = store.putMail(archived.id, 'archive');
  serve([archived, next], 'while-archive-is-pending');
  await store.syncServer();
  assert.deepEqual(ids(), [next.id]);
  serve([next], 'after-archive');
  finish();
  await filing;
  stop();
  assert.deepEqual(ids(), [next.id]);
});

test('a new reply in a conversation being archived still reaches the inbox', async () => {
  const original = mail('thread-head', { pinned: true });
  const { store, serve, holdArchive } = world([original]);
  await store.init();
  store.setSection('mail');
  const finish = holdArchive();
  const filing = store.putMail(original.id, 'archive');
  const reply = mail('new-reply', {
    publishedAt: AT + 500,
    mail: { ...original.mail, isReply: true, answersYou: true },
  });
  serve([original, reply], 'new-reply');
  await store.syncServer();
  store.showInboxArrivals();
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), [reply.id]);
  serve([reply], 'after-archive');
  finish();
  await filing;
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), [reply.id]);
});

function mockFrames(t) {
  const frames = new Map();
  let nextFrame = 0;
  const document = Object.assign(new EventTarget(), { hidden: false });
  Object.assign(globalThis, {
    document,
    requestAnimationFrame(run) {
      frames.set(++nextFrame, run);
      return nextFrame;
    },
    cancelAnimationFrame: (id) => frames.delete(id),
  });
  t.after(() => {
    delete globalThis.document;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  const frame = async () => {
    const jobs = [...frames.values()];
    frames.clear();
    jobs.forEach((run) => run());
    await Promise.resolve();
  };
  return { document, frame, frames };
}

test('opening a visible Inbox row uses the current order and counts for its first frame', async (t) => {
  const { frame } = mockFrames(t);
  const next = mail('keep-me', { pinned: true });
  const opening = world([mail('file-me', { pinned: true }), next]).store;
  await opening.init();
  opening.setSection('mail');
  await Promise.resolve();
  const inbox = opening.getState();
  let opened;
  opening.subscribe((state) => { opened = state; });
  opening.selectItem(next.id);
  await Promise.resolve();
  assert.equal(opened.selectedItem?.id, next.id);
  assert.equal(opened.visibleItems, inbox.visibleItems);
  assert.equal(opened.counts, inbox.counts);
  await frame();
  await frame();
  assert.notEqual(opened.counts, inbox.counts);
});

test('Mail draws the Archive and next selection before refreshing the counts and asking the mailbox', async (t) => {
  const target = mail('file-me', { pinned: true });
  const archived = { ...target, mail: { ...target.mail, group: 'reply', canFeatureReply: true } };
  const next = mail('keep-me', { pinned: true });
  const { document, frame, frames } = mockFrames(t);
  for (const hide of [false, true]) {
    const { store, asked, holdArchive } = world([archived, next]);
    await store.init();
    store.setSection('mail');
    store.selectItem(archived.id);
    await Promise.resolve();
    assert.equal(store.getState().counts.mail, 1);
    const finish = holdArchive({ state: 'done', archived: [{ id: archived.id, kept: false }] });
    let drawn;
    store.subscribe((state) => { drawn = state; });
    const filing = store.putMail(archived.id, 'archive');

    await Promise.resolve();
    await frame();
    assert.deepEqual(drawn.visibleItems.map(({ id }) => id), [next.id]);
    assert.equal(drawn.selectedItem?.id, next.id);
    assert.equal(drawn.counts.mail, 1);
    assert.ok(drawn.trackingBeforeArchive);
    assert.ok(!asked.includes('/api/mail/act'));
    store.getState();
    if (hide) {
      document.hidden = true;
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    } else await frame();
    await Promise.resolve();
    assert.equal(drawn.counts.mail, 0);
    assert.equal(drawn.trackingBeforeArchive, undefined);
    assert.equal(asked.filter((path) => path === '/api/mail/act').length, 1);
    assert.equal(frames.size, 0);
    finish();
    await filing;
  }
});

test('an inbox keeps its rows and selection when sorting completes under the reader', async () => {
  const first = mail('opened', { publishedAt: AT, pinned: true });
  const second = mail('waiting', { publishedAt: AT - 1000 });
  const { store, serve } = world([first, second]);
  await store.init();
  store.setSection('mail');
  store.selectItem(first.id);
  markReading(store);
  const before = store.getState().visibleItems.map(({ id }) => id);
  const sorted = { ...second, mail: { ...second.mail, group: 'reply', canFeatureReply: true, sourceQuestion: 'Can you call?' } };
  serve([first, sorted], 'newly-sorted');
  await store.syncServer();
  const shown = store.getState();
  assert.deepEqual(shown.visibleItems.map(({ id }) => id), before);
  assert.equal(shown.selectedItem?.id, first.id);
});

test('an acknowledged archive does not fetch the whole list or accept a stale poll', async () => {
  const archived = mail('archive', { pinned: true });
  const retained = mail('stays', { pinned: true });
  const { store, serve, asked, hold, holdArchive } = world([archived, retained]);
  await store.init();
  store.setSection('mail');
  serve([archived, retained], 'old-inbox-during-archive');
  const releasePoll = hold();
  const pending = store.syncServer();
  await new Promise(resolve => setImmediate(resolve));
  const requests = asked.filter(path => path === '/api/items').length;
  const confirm = holdArchive({ state: 'done', batch: 1, archived: [
    { id: archived.id, kept: true, status: 'done', pinned: false, private: false, box: 'archive', folder: 'Archive' },
  ] });
  const filing = store.putMail(archived.id, 'archive');
  confirm();
  await filing;
  assert.equal(asked.filter(path => path === '/api/items').length, requests);
  releasePoll();
  await pending;
  assert.deepEqual(store.getState().visibleItems.map(({ id }) => id), [retained.id]);
  assert.equal(store.peek().items.find(({ id }) => id === archived.id).mail.box, 'archive');
  store.undo();
  assert.ok(store.getState().visibleItems.some(({ id }) => id === archived.id));
});

test('undoing Archive confirms the return to Inbox without offering another Undo', async () => {
  const { store, holdArchive } = world([mail('one', { pinned: true }), mail('two', { pinned: true })]);
  await store.init();
  store.setSection('mail');
  for (const id of ['one', 'two']) {
    const finish = holdArchive({ state: 'done', batch: id, archived: [{ id, kept: false }] });
    const archived = store.putMail(id, 'archive');
    finish();
    await archived;
  }
  store.undo();
  await new Promise(resolve => setImmediate(resolve));
  const { toast, canUndo, visibleItems } = store.getState();
  assert.deepEqual([toast.message, toast.canUndo, toast.undoAction], ['Back in Inbox', false, null]);
  assert.equal(canUndo, true, 'the earlier action remains in Undo history');
  assert.deepEqual(visibleItems.map(({ id }) => id), ['two']);
});

/** A page root that keeps its listeners, and a key that comes from inside or outside a Brief row. */
function briefRoot() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener: (type, fn, capture) => listeners.set(`${type}:${Boolean(capture)}`, fn),
    removeEventListener: (type, fn, capture) => listeners.get(`${type}:${Boolean(capture)}`) === fn && listeners.delete(`${type}:${Boolean(capture)}`),
    querySelectorAll: () => [],
    querySelector: () => null,
  };
}
const keyOn = (row, key) => ({
  key, defaultPrevented: false, metaKey: false, ctrlKey: false, altKey: false, prevented: false,
  preventDefault() { this.prevented = true; }, stopPropagation() {},
  target: { closest: (css) => (row && /\.br\b/.test(css) ? row : null) },
});

test('a key outside the Brief, and one inside it, work out nothing; the clock neither', async (t) => {
  // The clock also looks again when the window comes back (300dec5a).
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => { delete globalThis.document; delete globalThis.cancelAnimationFrame; });
  const { store } = world([item('a'), mail('m')]);
  await store.init();
  const root = briefRoot();
  const stop = followBrief(root, store);
  const onKey = root.listeners.get('keydown:true');
  assert.equal(typeof onKey, 'function');
  let derived = 0;
  const getState = store.getState;
  store.getState = () => { derived += 1; return getState(); };
  try {
    store.setSection('feed');
    derived = 0;
    for (const key of ['e', 'j', 'Escape', '-']) onKey(keyOn({ dataset: { id: 'a', kind: 'feed' }, matches: () => false }, key));
    assert.equal(derived, 0, 'outside the Brief');
    store.setSection('today');
    derived = 0;
    const row = { dataset: { id: 'a', kind: 'feed' }, matches: () => false, querySelector: () => null };
    const keys = ['x', 'Escape', 'q', 'Tab', 'ArrowDown'].map((key) => keyOn(row, key));
    for (const event of keys) onKey(event);
    onKey(keyOn(null, 'e'));
    assert.equal(derived, 0, 'inside the Brief');
    assert.deepEqual(keys.map((event) => event.prevented), [false, false, false, false, false], 'keys it does not use pass on');
    tickClock(root);
    assert.equal(derived, 0, 'the clock');
  } finally {
    store.getState = getState;
    stop();
  }
  assert.equal(root.listeners.size, 0, 'the cleanup takes the listener away');
});

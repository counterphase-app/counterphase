// Test 8 run 4: after Undo of an archive the reader opened another mail, once in three tries. A mailbox poll that was
// already on its way still saw the mail archived, and moved the selection off it.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createServerAdapter, SERVER_SNAPSHOT_FORMAT } from '../src/adapter/serverAdapter.js';
import { createStore } from '../src/state/store.js';

const AT = Date.now() - 60_000;
const mail = (id, n, box = 'inbox') => ({
  id, kind: 'mail', status: box === 'inbox' ? 'active' : 'done', title: `Mail ${id}`, gist: '', body: 'Text.', author: 'A <a@example.org>', sourceLabel: 'Home',
  avatarInitials: 'A', avatarTone: 'blue', timestampLabel: '1h', chips: [], publishedAt: AT - n * 60_000,
  mail: { account: 'home', box, folder: box === 'inbox' ? 'INBOX' : 'Archive', conversation: id },
});

/** A server whose snapshot is taken when a poll is asked, and answered when the test lets it go. */
function world() {
  let revision = 1;
  let inbox = { a: 'inbox', b: 'inbox', c: 'inbox' };
  // As the real server: archived mail is not in the snapshot.
  const items = () => Object.entries(inbox).map(([id, box], n) => mail(id, n, box)).filter(({ mail: { box } }) => box === 'inbox');
  const held = [];
  let holdPolls = false;
  let undoGate = null;
  let actGate = null;
  // As the real server: an Undo that names the archive by its key waits until that archive is there.
  const acts = new Map();
  const fetchFn = async (path, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : {};
    if (path === '/api/items') {
      const answer = { format: SERVER_SNAPSHOT_FORMAT, revision: `r${revision}`, items: items(), modules: { mail: { accounts: 1, list: [{ source: 'home', ai: 'agent' }] } } };
      if (holdPolls) await new Promise((resolve) => held.push(resolve));
      return { ok: true, status: 200, json: async () => answer };
    }
    if (path === '/api/mail/act') {
      let done;
      if (body.key) acts.set(body.key, new Promise((resolve) => { done = resolve; }));
      if (actGate) await actGate;
      for (const id of body.ids) inbox[id] = 'archive';
      revision += 1;
      done?.();
      return { ok: true, status: 200, json: async () => ({ state: 'done', batch: 'b1', archived: body.ids.map((id) => ({ id, kept: true, status: 'done', pinned: false, private: false, box: 'archive', folder: 'Archive' })) }) };
    }
    if (path === '/api/mail/undo') {
      if (body.key) await acts.get(body.key);
      if (undoGate) await undoGate;
      inbox = { ...inbox, b: 'inbox' };
      revision += 1;
      return { ok: true, status: 200, json: async () => ({ state: 'done' }) };
    }
    return { ok: true, status: 200, json: async () => ({ items: [], followUps: [], accounts: [] }) };
  };
  const store = createStore(createServerAdapter({ token: 't', fetchFn }), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  return {
    store,
    holdPolls(on = true) { holdPolls = on; },
    releasePolls() { for (const resolve of held.splice(0)) resolve(); },
    holdAct() { let open; actGate = new Promise((resolve) => { open = resolve; }); return () => { actGate = null; open(); }; },
    holdUndo() { let open; undoGate = new Promise((resolve) => { open = resolve; }); return () => { undoGate = null; open(); }; },
  };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

for (const order of ['poll before undo, back after', 'poll during undo, back after', 'poll during undo, back before sync']) {
  test(`after Undo of an archive the reader keeps the mail that came back: ${order}`, async () => {
    const { store, holdPolls, releasePolls, holdUndo } = world();
    await store.init();
    store.setSection('mail');
    store.selectItem('b');
    assert.equal(store.getState().selectedItem?.id, 'b');
    await store.putMail('b', 'archive');
    assert.notEqual(store.getState().selectedItem?.id, 'b', 'archive moves on');
    const openUndo = holdUndo();
    let poll;
    if (order.startsWith('poll before')) { holdPolls(); poll = store.syncServer(); await tick(); holdPolls(false); }
    store.undo();
    await tick();
    assert.equal(store.getState().selectedItem?.id, 'b', 'Undo opens it again at once');
    if (order.startsWith('poll during')) { holdPolls(); poll = store.syncServer(); await tick(); holdPolls(false); }
    if (order.endsWith('before sync')) { releasePolls(); await poll; }
    openUndo();
    await tick(); await tick();
    releasePolls();
    await poll;
    await store.syncServer({ force: true });
    await tick();
    const state = store.getState();
    assert.equal(state.selectedItem?.id, 'b', `the reader shows the mail that came back (${order})`);
    assert.ok(state.visibleItems.some(({ id }) => id === 'b'), 'and it is in the list');
  });
}

for (const order of ['undo before the archive is acknowledged', 'undo at once, acknowledged after the undo answer', 'undo in the same task']) {
  test(`after Undo of an archive the reader keeps the mail that came back: ${order}`, async () => {
    const { store, holdAct, releasePolls, holdPolls } = world();
    await store.init();
    store.setSection('mail');
    store.selectItem('b');
    await tick();
    assert.equal(store.getState().selectedItem?.id, 'b');
    const openAct = holdAct();
    const filing = store.putMail('b', 'archive');
    if (order !== 'undo in the same task') await tick();
    store.undo();
    if (order.includes('after the undo answer')) { await tick(); }
    openAct();
    await filing;
    for (let i = 0; i < 6; i++) await tick();
    await store.syncServer({ force: true });
    await tick();
    const state = store.getState();
    assert.equal(state.selectedItem?.id, 'b', `the reader shows the mail that came back (${order}): ${state.selectedId}`);
    assert.ok(state.visibleItems.some(({ id }) => id === 'b'), 'and it is in the list');
  });
}

test('a mail the person opens while Undo is on its way stays open', async () => {
  const { store, holdUndo } = world();
  await store.init();
  store.setSection('mail');
  store.selectItem('b');
  await tick();
  assert.equal(store.getState().selectedItem?.id, 'b');
  await store.putMail('b', 'archive');
  const openUndo = holdUndo();
  store.undo();
  await tick();
  store.selectItem('c');
  openUndo();
  for (let i = 0; i < 6; i++) await tick();
  assert.equal(store.getState().selectedItem?.id, 'c');
});

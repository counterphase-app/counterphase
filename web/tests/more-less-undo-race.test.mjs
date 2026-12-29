// Test 8.1: right after Undo of “More of”, + took the choice away instead of saying it again, and the server answered
// “There is nothing to undo.” A poll asked before the Undo still had the item as “More of”, and landed after it.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createServerAdapter, SERVER_SNAPSHOT_FORMAT } from '../src/adapter/serverAdapter.js';
import { createStore } from '../src/state/store.js';

const story = {
  id: 's1', kind: 'reading', status: 'active', title: 'On the estuary', gist: '', body: 'Text.', author: 'Rosa Bell', sourceLabel: 'Harbour',
  avatarInitials: 'RB', avatarTone: 'blue', timestampLabel: '1h', chips: [], publishedAt: Date.now() - 3_600_000,
};

function world() {
  let revision = 1;
  let felt = {};
  const held = [];
  let holdPolls = false;
  const calls = [];
  const rules = () => ({ list: [], felt: { ...felt }, proposals: [] });
  const fetchFn = async (path, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : {};
    if (path === '/api/items') {
      // The snapshot is what the server had when the poll was asked.
      const answer = { format: SERVER_SNAPSHOT_FORMAT, revision: `r${revision}`, items: [story], modules: { rules: rules() } };
      if (holdPolls) await new Promise((resolve) => held.push(resolve));
      return { ok: true, status: 200, json: async () => answer };
    }
    if (path.startsWith('/api/rules/')) {
      const name = path.slice('/api/rules/'.length);
      calls.push(name);
      if (name === 'feel') felt = { ...felt, [body.id]: body.wish };
      if (name === 'undo' || name === 'forget') {
        if (!felt.s1) return { ok: false, status: 409, json: async () => ({ ok: false, code: 'conflict', message: 'There is nothing to undo.' }) };
        felt = {};
      }
      revision += 1;
      const said = name === 'feel' ? { said: { id: body.id, wish: body.wish, label: 'More of Rosa Bell', change: `c${revision}` } } : {};
      return { ok: true, status: 200, json: async () => ({ ok: true, ...said, rules: rules() }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const store = createStore(createServerAdapter({ token: 't', fetchFn }), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  return {
    store, calls,
    holdPolls(on = true) { holdPolls = on; },
    releasePolls(count = held.length) { for (const resolve of held.splice(0, count)) resolve(); },
  };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test('a poll that was on its way during Undo of “More of” does not bring the choice back', async () => {
  const { store, calls, holdPolls, releasePolls } = world();
  await store.init();
  store.setSection('feed');
  store.selectItem('s1');
  await store.feel('s1', 'more');
  assert.equal(store.getState().rules?.felt.s1, 'more');
  // A poll leaves while the item is “More of”, and comes back after the Undo.
  // The poll after the Undo is held too: the old one lands first.
  holdPolls();
  const poll = store.syncServer();
  await tick();
  store.undo();
  for (let i = 0; i < 4; i += 1) await tick();
  assert.equal(store.getState().rules?.felt.s1, undefined, 'Undo took it back');
  releasePolls(1);
  await poll;
  await tick();
  assert.equal(store.getState().rules?.felt.s1, undefined, 'the old poll does not bring it back');
  holdPolls(false);
  releasePolls();
  for (let i = 0; i < 4; i += 1) await tick();
  calls.length = 0;
  await store.feel('s1', 'more');
  assert.deepEqual(calls, ['feel'], '+ says “More of” again');
  assert.equal(store.getState().rules?.felt.s1, 'more');
  assert.notEqual(store.getState().toast?.message, 'There is nothing to undo.');
});

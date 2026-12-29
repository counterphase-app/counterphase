import test from 'node:test';
import assert from 'node:assert/strict';

import { renderSuggestions } from '../src/places/algorithm/suggestions.js';
import { renderSourceList } from '../src/places/settings/sourcesDialog.js';
import { renderAppHtml } from '../src/frame/app.js';
import { createStore } from '../src/state/store.js';

const info = { mode: 'server', label: 'Server', readOnly: false, canImportSnapshot: false, capabilities: {} };
const letter = (id, author, more = {}) => ({
  id, kind: 'mail', module: 'mail', title: `Letter ${id}`, author, authorHandle: '', avatarInitials: 'A', avatarTone: 'mail', sourceLabel: 'Home', timestampLabel: '10:00', publishedAt: 1, gist: '', body: 'Text', tags: [], status: 'active', saved: false, read: false, pinned: false, priority: 'normal', ...more,
});

/** A server that remembers what is private, and answers like the real one. */
async function openPage({ chosen = {} } = {}) {
  let items = [letter('one', 'Ada'), letter('two', 'Ada'), letter('three', 'Bo')];
  let rules = [];
  const asked = [];
  const modules = [{ id: 'mail', on: true }, { id: 'reminders', on: false, ready: false }, { id: 'notes', on: true }, { id: 'progress', on: false, ready: false }];
  const snapshot = () => ({ info, greeting: 'Hello', briefDateLabel: '', atAGlance: '', refreshing: false, ai: null, mail: { accounts: 1, needAttention: 0 }, layout: null, phone: null, checks: [], chosen: { modules, ...chosen }, items: structuredClone(items) });
  const adapter = {
    getInfo: () => info, async saveItems() {}, async load() { return snapshot(); }, async reset() { return snapshot(); }, async sync() { return snapshot(); }, hasUnsavedChanges: () => false,
    async callFeature(path, body) {
      asked.push([path, body]);
      if (path !== '/api/choices/private') return { ok: true };
      if (body === undefined) return { ok: true, rules, items: [] };
      const before = items.filter((item) => item.private).map(({ id }) => id);
      if (body.rule) rules = [];
      else if (body.alwaysFor) rules = [{ id: 'sender:ada', type: 'sender', value: 'ada@one.example', label: 'Ada' }];
      items = items.map((item) => ({ ...item, private: rules.length && item.author === 'Ada' ? { by: 'rule' } : undefined }));
      const after = items.filter((item) => item.private).map(({ id }) => id);
      return { ok: true, item: items.find(({ id }) => id === body.id) || null, changed: [...new Set([...before, ...after])], ...(after.length > before.length && { message: 'Already read.' }) };
    },
  };
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  return { store, asked, html: () => renderAppHtml(store.getState()), privateIds: () => store.getState().items.filter((item) => item.private).map(({ id }) => id) };
}

test('a rule makes every letter of the sender private, is listed in Settings and can be removed', async () => {
  const { store, html, privateIds } = await openPage();
  await store.setPrivate('one', true, 'sender');
  assert.deepEqual(privateIds(), ['one', 'two'], 'also what the person did not point at');
  assert.equal(store.getState().toast.note, 'What an AI read before can’t be taken back.', 'the page says what can no longer be undone');
  store.openSetting('privacy.items');
  assert.match(html(), /Everything from Ada[\s\S]*data-action="remove-private-rule" data-id="sender:ada"/);
  await store.removePrivateRule('sender:ada');
  assert.deepEqual(privateIds(), []);
  assert.doesNotMatch(html(), /Everything from Ada/);
});

test('the page says once that an agent left private items alone', async () => {
  const { store, html } = await openPage({ chosen: { leftAlone: { count: 2, at: 50 } } });
  assert.equal(store.getState().toast.message, '2 private items were left alone.');
  store.dismissToast();
  await store.syncServer();
  assert.equal(store.getState().toast, null);
  store.openSetting('privacy.items');
  assert.match(html(), /2 private items were left alone\./);
});

test('an agent can suggest parts of Counterphase, and only our own names are shown', () => {
  const html = renderSuggestions({ suggestions: [{ id: 4, modules: { youtube: false, social: false, podcasts: true, '<script>': true } }] });
  assert.match(html, /Your agent suggested to switch on Podcasts and switch off YouTube and Social\./);
  assert.doesNotMatch(html, /script|undefined/);
  assert.match(renderSuggestions({ suggestions: [{ id: 5, address: 'https://a.example/' }] }), /https:\/\/a\.example\//);
});

test('a source that is switched off says so instead of a problem', () => {
  const html = renderSourceList([{ id: 'a', type: 'youtube', title: 'A', address: 'https://a.example', off: true, problem: 'Old trouble' }]);
  assert.match(html, /Switched off in Settings/);
  assert.doesNotMatch(html, /Old trouble/);
});

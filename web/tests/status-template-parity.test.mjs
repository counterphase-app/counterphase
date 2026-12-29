/**
 * Template parity tests for "How this works" -> "Copy instructions" (P2 fields: Done looks like & Latest update).
 * Verifies format.mjs, server API, UI rendering, clipboard copy, and rules-file block stay in sync.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { AGENT_PROMPT, DONE_LOOKS_LIKE_LABEL } from '../server/modules/progress/format.mjs';
import { createProgressModule } from '../server/modules/progress/index.mjs';
import { RULES_BLOCK } from '../server/modules/progress/rules-file.mjs';
import { renderProgressSection } from '../src/places/progress/views.js';
import { createStore } from '../src/state/store.js';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { openReaders } from './server-readers-helpers.mjs';

test('AGENT_PROMPT and RULES_BLOCK include P2 fields (## Done when and Latest update:)', () => {
  assert.ok(AGENT_PROMPT.includes(`## ${DONE_LOOKS_LIKE_LABEL}`), 'AGENT_PROMPT must include ## Done when');
  assert.ok(AGENT_PROMPT.includes('Latest update:'), 'AGENT_PROMPT must include Latest update:');
  assert.ok(RULES_BLOCK.includes(`## ${DONE_LOOKS_LIKE_LABEL}`), 'RULES_BLOCK must include ## Done when');
  assert.ok(RULES_BLOCK.includes('Latest update:'), 'RULES_BLOCK must include Latest update:');
});

test('How this works UI and Copy instructions match AGENT_PROMPT from server verbatim', async (t) => {
  const app = await openReaders(t, {
    accounts: [],
    modules: [createProgressModule({ pollMs: 500, waitTimeoutMs: 2000 })],
  });
  const { body: { modules } } = await app.person('/api/choices/modules');
  await app.person('/api/choices/modules', {
    modules: modules.map((m) => (m.id === 'progress' ? { ...m, on: true } : m)),
  });

  const listed = (await app.person('/api/progress/list')).body;
  assert.equal(listed.prompt, AGENT_PROMPT);

  const itemsSnap = (await app.person(SERVER_API.items)).body;
  assert.equal(itemsSnap.modules.progress.prompt, AGENT_PROMPT);

  // Render UI with How this works open and verify parity + clipboard copy
  const snapshot = {
    info: { mode: 'server', label: 'Server', readOnly: false, canImportSnapshot: false, capabilities: {} },
    greeting: 'Hello',
    briefDateLabel: '',
    atAGlance: '',
    refreshing: false,
    ai: null,
    mail: null,
    layout: null,
    phone: null,
    checks: [],
    chosen: { modules: [{ id: 'progress', on: true }] },
    items: [],
    progress: listed,
  };
  const adapter = {
    getInfo: () => snapshot.info,
    async saveItems() {},
    async load() { return snapshot; },
    async reset() { return snapshot; },
    async sync() { return snapshot; },
    hasUnsavedChanges: () => false,
    async callFeature() { return { ok: true }; },
  };
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  store.toggleProgressHelp(true);

  const html = renderProgressSection(store.getState());
  const match = /<pre class="pr-prompt"><code>([\s\S]*?)<\/code><\/pre>/.exec(html);
  assert.ok(match, 'How this works renders .pr-prompt');
  const decoded = match[1]
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
  assert.equal(decoded, AGENT_PROMPT);
  assert.ok(decoded.includes('## Done when'));
  assert.ok(decoded.includes('Latest update:'));

  // Verify copyProgressPrompt copies exact AGENT_PROMPT
  let copied = '';
  const origNav = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async (text) => { copied = text; } } },
  });
  t.after(() => Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav }));
  await store.copyProgressPrompt();
  assert.equal(copied, AGENT_PROMPT);
});

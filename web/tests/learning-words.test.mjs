/** Learning explanations and controls in Settings, Brief, feedback actions and README. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openFeedStore } from '../server/feed-store.mjs';
import { createBriefModule } from '../server/modules/brief/index.mjs';
import { JsonFile } from '../server/storage.mjs';
import { renderBrief } from '../src/places/brief/views.js';
import { renderFeedCard } from '../src/places/feed/cards.js';
import { renderSettings } from '../src/places/settings/views.js';
import { renderTaste } from '../src/places/algorithm/tasteViews.js';
import { renderCommands } from '../src/reader/commands.js';
import { renderWishes } from '../src/shared/moreLess/views.js';
import { renderItemRow } from '../src/shared/row.js';
import { createStore } from '../src/state/store.js';
import { startFeature } from './server-door-helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function makeClientStore({ items = [], brief = {}, ai = { state: 'ready', mode: 'background', explorePlaces: 2, learningOff: false } } = {}) {
  const snapshot = () => ({
    greeting: 'Good morning',
    briefDateLabel: 'Tuesday 15 December',
    atAGlance: '',
    items,
    brief,
    ai,
  });
  const adapter = {
    getInfo: () => ({ mode: 'server', label: 'Test', capabilities: { writable: true } }),
    load: async () => snapshot(),
    sync: async () => snapshot(),
    saveItems: async () => {},
    reset: async () => snapshot(),
    callFeature: async () => ({ ok: true }),
  };
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  return store;
}

test('Learning Settings explain how Feed activity is used and what turning learning off preserves', async () => {
  const store = await makeClientStore();
  store.openSetting('you');
  const html = renderSettings(store.getState());
  assert.match(html, /id="setting-you\.learning"[\s\S]*What Counterphase has learnt/);
  assert.ok(html.includes('Counterphase uses your activity in Feed to learn what to show you. If your agent uses a cloud model, the learning details it uses are sent to the cloud.'));
  assert.match(html, /id="setting-you\.learningOff"[\s\S]*Turn learning off[\s\S]*data-action="switch-setting"/);
  assert.ok(html.includes('Stops learning and stops using what Counterphase has learnt to rank items. Your topics, rules and More/Less stay.'));
});

test('First Brief offers More and Less on a real Feed pick and advances its greeting', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-l1c-brief-'));
  const now = () => new Date(2026, 11, 15, 10).getTime();
  const feedStore = await openFeedStore({ dataDir, now });
  const running = await startFeature(createBriefModule(), {
    dataDir,
    store: feedStore,
    settings: new JsonFile(path.join(dataDir, 'brief.json'), { now }),
    now,
    getFeeds: async () => [],
    readConfig: async () => ({}),
    onWarning: () => {},
  });
  t.after(async () => {
    await running.stop();
    await feedStore.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const call = (route, body) => running.routes.find((one) => `${one.method} ${one.path}` === route).handle({ body, by: 'person' }).then((res) => res.body);

  const firstStatus = running.status({ name: 'person' });
  assert.equal(firstStatus.isFirstBrief, true, 'brand-new Brief has isFirstBrief true');

  const items = [{ id: 'r1', kind: 'reading', title: 'Design Systems', source: 'Studio', status: 'active', timestampLabel: '10:00', body: 'Notes on systems.', publishedAt: now() }];
  const firstStore = await makeClientStore({
    items,
    brief: firstStatus,
    ai: {
      state: 'ready', mode: 'background', explorePlaces: 2, learningOff: false,
      frontPage: { id: 'first-edition', preparing: false, top: ['r1'], more: [] },
    },
  });
  const firstHtml = renderBrief(firstStore.getState());
  assert.match(firstHtml, /From your feed[\s\S]*Design Systems/);
  assert.match(firstHtml, /data-action="more" data-id="r1"[^>]*>[\s\S]*?<span>More<\/span>/);
  assert.match(firstHtml, /data-action="less" data-id="r1"[^>]*>[\s\S]*?<span>Less<\/span>/);
  assert.doesNotMatch(firstHtml, /Getting started|Shape your Brief/);

  // Advancing greeting ends the first Brief flag on the server.
  await call('POST /api/brief/greeting', {});
  const nextStatus = running.status({ name: 'person' });
  assert.equal(nextStatus.isFirstBrief, false, 'next greeting clears isFirstBrief');

  // Calling /api/brief/greeting with { first: true } restores first Brief state.
  await call('POST /api/brief/greeting', { first: true });
  assert.equal(running.status({ name: 'person' }).isFirstBrief, true, '{ first: true } sets isFirstBrief');
});

test('README contains the approved What “organised by your agent” means passage verbatim', async () => {
  const readme = await fs.readFile(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.ok(readme.includes('## What “organised by your agent” means'), 'README has the approved heading');
  assert.ok(
    readme.includes('Counterphase learns from what you read, finish, save, dismiss or mark as “This mattered” in Feed. Your rules, topics and More or Less choices take priority. You can pause, reset or turn off learning in Settings. If your agent uses a cloud model, the learning details it uses are sent to the cloud.'),
    'README has the approved passage verbatim',
  );
});

test('Feedback labels, discovery, reset and learning-off wording render verbatim', async () => {
  const item = { id: 'a1', kind: 'reading', title: 'Harbour Notes', source: 'Port', status: 'active', mattered: true, timestampLabel: '10:00', body: 'Harbour engineering notes.', publishedAt: Date.now() };
  const store = await makeClientStore({ items: [item], ai: { state: 'ready', mode: 'background', explorePlaces: 2, learningOff: true } });
  const state = store.getState();

  for (const [name, html] of [
    ['reader commands', renderCommands(state, item)],
    ['feed card', renderFeedCard(state, item)],
    ['flow wishes', renderWishes(state, item, true, { withMattered: true })],
    ['row tray', renderItemRow(state, item, { showSource: true })],
  ]) {
    assert.ok(html.includes('title="Remove “This mattered”"'), `${name}: pressed tooltip`);
    assert.ok(html.includes('aria-label="Remove This mattered"'), `${name}: pressed aria-label`);
    assert.ok(html.includes('Mattered'), `${name}: pressed label`);
  }

  const settingsHtml = renderSettings({ ...state, settings: { ...state.settings, section: 'you' } });
  assert.ok(settingsHtml.includes('How many of the 15 places in the Brief stay open for new sources and topics.'));
  assert.ok(settingsHtml.includes('Clears everything Counterphase has learnt. Your topics, rules, More/Less and saved items stay.'));

  const tasteHtml = renderTaste({ taste: { data: { lines: [], about: [], corrected: [], paused: null, off: true }, problem: '', whole: [], open: null, evidence: {}, busy: {} } });
  assert.ok(tasteHtml.includes('Learning is off. Nothing is recorded and past learning isn’t used to rank items. Your topics and rules still apply.'));
});

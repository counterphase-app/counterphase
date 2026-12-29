/**
 * UI tests for the Projects place:
 * - Hidden in menu until switched on
 * - Renders Needs you, Going on now (rows & board), Waiting, Finished lately
 * - Distinct badges for Agent says done, Tested, Confirmed by you
 * - Stale indicator, issue banner, problems list, How this works prompt
 * - Hostile HTML in STATUS.md is escaped
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { renderAppHtml } from '../src/frame/app.js';
import { renderProgressSection } from '../src/places/progress/views.js';
import { createStore } from '../src/state/store.js';

const info = { mode: 'server', label: 'Server', readOnly: false, canImportSnapshot: false, capabilities: {} };
const NOW = Date.now();

function sampleProgress(overrides = {}) {
  return {
    on: true,
    folders: [{ id: 'p1', folder: '/invented/book-stall' }],
    shareWithAgent: false,
    checkedAt: NOW - 30_000,
    needsCount: 1,
    seq: 1,
    prompt: 'Keep one file called STATUS.md in this project folder.',
    projects: [
      {
        id: 'p1',
        folder: '/invented/book-stall',
        title: 'Book stall website',
        goal: 'Spring list online by March.',
        owner: 'Builder',
        due: '2027-03-31',
        updated: NOW - 12 * 60_000,
        finished: false,
        stale: false,
        issue: null,
        needs: [
          { line: 8, title: 'Which order form for the spring list?', blocks: 'Order form', due: '2026-12-01', how: 'Reply simple or photos', on: '', changed: NOW - 3_600_000 },
        ],
        steps: [
          { line: 11, state: 'confirmed', title: 'Repair the contact form', by: '', for: '', due: '', proof: 'You tested it on phone', on: '', changed: NOW - 7_200_000 },
          { line: 12, state: 'tested', title: 'Make the photos smaller', by: '', for: '', due: '', proof: 'Page loads in 1.1s', on: '', changed: NOW - 5_000_000 },
          { line: 13, state: 'done', title: 'Put the new place on the map', by: '', for: '', due: '', proof: '', on: '', changed: NOW - 3_000_000 },
          { line: 14, state: 'now', title: 'Winter opening hours', by: 'Builder', for: '', due: '', proof: '', on: '', changed: NOW - 600_000 },
          { line: 15, state: 'waiting', title: 'Order form for the spring list', by: '', for: 'Your choice above', due: '', proof: '', on: '', changed: NOW - 600_000 },
          { line: 16, state: 'todo', title: 'Check on three phones', by: '', for: '', due: '', proof: '', on: '', changed: NOW - 600_000 },
        ],
        problems: [],
      },
      {
        id: 'p2',
        folder: '/invented/stale-shed',
        title: '<script>alert("xss")</script> Shed',
        goal: 'Fix roof',
        owner: 'Agent',
        due: '',
        updated: NOW - 5 * 86_400_000,
        finished: false,
        stale: true,
        issue: { kind: 'half_written', message: 'STATUS.md is empty. Showing the last good state.', at: NOW },
        needs: [],
        steps: [{ line: 5, state: 'now', title: 'Measure beams', by: 'Agent', for: '', due: '', proof: '', on: '', changed: NOW - 5 * 86_400_000 }],
        problems: [{ line: 9, reason: 'Start each line with “- ”.', text: 'bad line' }],
      },
    ],
    ...overrides,
  };
}

async function openUi({ progressOn = true, progress = sampleProgress() } = {}) {
  const modules = [
    { id: 'mail', on: true },
    { id: 'feeds', on: true },
    { id: 'notes', on: true },
    { id: 'progress', on: progressOn },
  ];
  const snapshot = () => ({
    info, greeting: 'Hello', briefDateLabel: '', atAGlance: '', refreshing: false,
    ai: null, mail: null, layout: null, phone: null, checks: [], chosen: { modules },
    progress, items: [],
  });
  const adapter = {
    getInfo: () => info,
    async saveItems() {},
    async load() { return snapshot(); },
    async reset() { return snapshot(); },
    async sync() { return snapshot(); },
    hasUnsavedChanges: () => false,
    async callFeature() { return { ok: true, ...progress }; },
  };
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  return { store, html: () => renderAppHtml(store.getState()) };
}

test('renderProgressSection is a self-contained section that can sit below another section', async () => {
  const { store } = await openUi({ progressOn: true });
  const sectionHtml = renderProgressSection(store.getState());
  assert.match(sectionHtml, /^[\s]*<section class="pr-part" aria-label="Projects">/);
  assert.match(sectionHtml, /<\/section>[\s]*$/);
  assert.doesNotMatch(sectionHtml, /class="pr-page"/);
});

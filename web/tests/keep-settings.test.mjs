import assert from 'node:assert/strict';
import test from 'node:test';

import { createDemoAdapter } from '../src/adapter/demoAdapter.js';
import { renderBackups, renderKept, renderLook, renderRecentChanges, renderSpace } from '../src/places/keep/views.js';
import { DAY_CHOICES, KEPT, sizeOf } from '../src/places/keep/words.js';
import { findSettings } from '../src/places/settings/search.js';
import { SETTINGS } from '../src/places/settings/table.js';
import { DAY_CHOICES as SERVER_CHOICES } from '../server/modules/keep/limits.mjs';
import { createStore } from '../src/state/store.js';

const LIMITS = { mailDays: 14, feedDays: 5 };

async function serverState() {
  const store = createStore(createDemoAdapter(), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  const state = store.getState();
  return { ...state, isServerMode: true, server: { ...state.server, mail: { accounts: 1, needAttention: 0 } }, keep: { ...state.keep, limits: LIMITS } };
}

/** Each row of section 3 of the plan that exists by now, as a person would ask for it. */
const QUESTIONS = {
  'data.kept': [
    'how long is mail kept', 'what happens when i archive', 'get archived items back', 'feed items', 'old episodes', 'saved items', 'deleted note', 'highlights',
    'events', 'summaries', 'learning', 'backup', 'where did it go', 'bin', 'trash', 'archive', 'how long',
  ],
  'data.changes': ['undo', 'bin', 'where did it go', 'trash'],
  'data.history': ['clear history', 'how long'],
  'mail.listDays': ['how long', 'archive', 'older'],
  'feed.keepDays': ['how long', 'delete after', 'older'],
  'data.storage': ['storage', 'clear cache'],
  'data.restore': ['restore', 'lost'],
  'data.export': ['download', 'markdown'],
  'data.deleteAll': ['erase', 'start over'],
};

test('what is kept, and where it went, is found with the words of a person', async () => {
  const state = await serverState();
  for (const [id, questions] of Object.entries(QUESTIONS)) {
    for (const words of questions) assert.ok(findSettings(state, words).some((result) => result.id === id || result.setting.within === id), `${id} is not found by “${words}”`);
  }
  // The answer is in the result itself.
  assert.equal(findSettings(state, 'how long is mail kept')[0].value, 'Read mail shows for 14 days');
  assert.equal(findSettings(state, 'keep items for').find(({ id }) => id === 'feed.keepDays').value, '5 days');
});

test('the page offers the days that the server knows, and every row leads to a setting that exists', () => {
  assert.deepEqual(DAY_CHOICES, [...SERVER_CHOICES]);
  const html = renderKept({ keep: { limits: LIMITS } });
  assert.match(html, /Read mail shows for 14 days/);
  for (const { setting, words } of KEPT) {
    assert.ok(!setting || SETTINGS.some(({ id }) => id === setting), setting);
    assert.ok(words.length);
  }
});

test('“Recently changed” says who did it, and offers only what is possible', () => {
  const row = { n: 1, at: Date.UTC(2026, 11, 13, 12), by: 'agent', kind: 'note', label: 'Deleted a note', title: '<b>Plan</b>' };
  const show = (change) => renderRecentChanges({ keep: { changes: [{ ...row, ...change }] } });
  assert.match(show({}), /An agent without a name/);
  assert.match(show({ agent: '<i>Codex</i>' }), /<em>&lt;i&gt;Codex&lt;\/i&gt; ·/);
  assert.match(show({}), /data-action="undo-change"/);
  assert.equal(show({}).includes('<b>Plan</b>'), false);
  assert.match(show({ canForget: true }), /Delete permanently/);
  assert.equal(/undo-change/.test(show({ undone: 5 })), false);
  assert.match(show({ isBlocked: true }), /Undo the later change first/);
  assert.equal(/undo-change/.test(show({ isBlocked: true })), false);
  assert.match(show({ by: 'rule', because: 'No <i>sport</i>' }), /A rule · .* · No &lt;i&gt;sport/);
  const many = Array.from({ length: 40 }, (_, n) => ({ ...row, n }));
  assert.equal(renderRecentChanges({ keep: { changes: many } }).match(/undo-change/g).length, 12);
  assert.match(renderRecentChanges({ keep: { changes: many } }), /Show all 40/);
  assert.equal(renderRecentChanges({ keep: { changes: many, showsAllChanges: true } }).match(/undo-change/g).length, 40);
});

test('clearing what can be made again stands apart from what can not', () => {
  const html = renderSpace({ keep: { space: { kinds: [{ id: 'saved', bytes: 5e6, count: 3 }, { id: 'new-kind', bytes: 5 }], caches: [{ id: 'ai.results', name: 'Summaries <x>', bytes: 2000 }] } } });
  const [again, never] = [html.indexOf('Can be made again'), html.indexOf('Cannot be made again')];
  assert.ok(again < html.indexOf('clear-cache') && html.indexOf('clear-cache') < never && never < html.indexOf('clear-saved'));
  assert.equal(html.includes('<x>'), false);
  assert.equal(html.includes('style='), false, 'the page allows no styles in its HTML');
  assert.deepEqual([0, 10, 45_600, 5_300_000, 2e9].map(sizeOf), ['Nothing', 'Under 1 kB', '46 kB', '5.3 MB', '2.0 GB']);
});

test('a backup says what it is, and a look inside says what goes', () => {
  const backup = { id: '1-daily', at: Date.UTC(2026, 11, 13, 12), kind: 'daily', bytes: 1e6 };
  const html = renderBackups({ keep: { backups: { on: true, backups: [backup, { ...backup, id: '2-before-1.2.0', kind: 'update', version: '1.2.0' }], problem: { at: 1, isFull: true } } } });
  assert.match(html, /Before the update to 1\.2\.0/);
  assert.match(html, /did not fit on this disk/);
  const none = { count: 0, titles: [] };
  const look = renderLook({ backup, holds: { saved: 2, notes: 1, highlights: 0, sources: 0, opened: 0 }, goes: { notes: { count: 7, titles: ['A <b>', 'B'] }, saved: none, sources: none, rules: { count: 1, titles: ['Never golf'] }, reminders: { count: 1, titles: ['Pay rent'] }, changedNotes: none }, staysDeleted: { notes: 1, reminders: 2, sources: 0 } });
  const withHighlights = renderLook({ backup, holds: { highlights: 3 }, goes: { notes: none, reminders: none, saved: none, sources: none, rules: none, changedNotes: none, highlights: { count: 1, titles: ['<i>'] }, changedHighlights: { count: 1, titles: ['C'] } }, staysDeleted: { highlights: 2 } });
  for (const text of ['3 highlights', '1 newer highlight: “&lt;i&gt;”', '1 note on a highlight: “C”', 'What you deleted since: 2 highlights']) assert.ok(withHighlights.includes(text), text);
  assert.match(look, /2 saved items, 1 note/);
  assert.match(look, /7 newer notes: “A &lt;b&gt;”, “B” and 5 more/);
  assert.match(look, /1 newer rule: “Never golf”/);
  assert.match(look, /1 newer reminder: “Pay rent”/);
  assert.match(look, /What you deleted since: 1 note and 2 reminders/);
  assert.equal(look.includes('Goes back to the older text'), false);
});

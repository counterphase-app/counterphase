/**
 * Decision 8: Favourites — bounded within-group ranking lift, never enters Don't miss by itself,
 * never brings back items filtered out by the sorter, "Favourites rank higher" switch (default on),
 * local profile persistence, ink star on rows/cards/opened items, ··· menu wording, Undo toast.
 * Synthetic data only.
 */
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import sourcesModule from '../server/modules/sources/index.mjs';
import { MENUS } from '../src/frame/menus.js';
import { renderDesignFeedRow } from '../src/places/feed/design-row.js';
import { priorityTiers } from '../src/places/feed/priority-tiers.js';
import { renderSettings } from '../src/places/settings/views.js';
import { renderReader } from '../src/reader/views.js';
import { decideFeed, FAVOURITE_LIFT, GOOD_LINE } from '../src/shared/feed-decision.js';
import { createStore } from '../src/state/store.js';
import { memoryStorage } from './server-tell-agent-helpers.mjs';
import { allEntries } from './menu-helpers.mjs';

const NOW = new Date(2026, 11, 21, 12, 0).getTime();

let seq = 0;
const story = (overrides = {}) => ({
  id: `item-${++seq}`,
  kind: 'reading',
  itemType: 'article',
  status: 'active',
  pinned: false,
  read: false,
  saved: false,
  title: `Story ${seq}`,
  gist: `Summary ${seq}`,
  body: `Body for story ${seq}.`,
  sourceLabel: `Source ${seq}`,
  author: `Author ${seq}`,
  avatarInitials: 'ST',
  avatarTone: 'world',
  timestampLabel: '2 h',
  publishedAt: NOW - seq * 60_000,
  sortOrder: seq,
  sortState: 'model',
  sortedByAgentAt: NOW,
  priority: 'normal',
  why: 'A concrete reason.',
  ...overrides,
});

test('favourite lift is bounded within its own group and never enters Don’t miss by itself', () => {
  // Three leads (scores 80, 78, 76), and several picks (scores 72, 70, 68, 56).
  // Favourite has score 74: 74 + 8 = 82 > 76, yet it must STAY in Worth knowing (pick), NEVER Don't miss (lead)!
  const lead1 = story({ id: 'lead-1', sourceLabel: 'Paper A', score: 80 });
  const lead2 = story({ id: 'lead-2', sourceLabel: 'Paper B', score: 78 });
  const lead3 = story({ id: 'lead-3', sourceLabel: 'Paper C', score: 76 });
  const favNearLead = story({ id: 'fav-near', sourceLabel: 'Harbour Journal', score: 74 });
  const pickHigh = story({ id: 'pick-high', sourceLabel: 'Paper D', score: 72 });
  const pickMid = story({ id: 'pick-mid', sourceLabel: 'Paper E', score: 66 });
  const favSmall = story({ id: 'fav-small', sourceLabel: 'The Long Tide', score: 62 }); // 62 + 8 = 70 > 66, < 72
  const favWeakInPick = story({ id: 'fav-weak', sourceLabel: 'Bench & Vice', score: 50 }); // 50 + 8 = 58 < 66

  const all = [lead1, lead2, lead3, favNearLead, pickHigh, pickMid, favSmall, favWeakInPick];
  const favourites = ['Harbour Journal', 'The Long Tide', 'Bench & Vice'];

  const decisions = decideFeed(all, { amount: 'balanced', favourites, favouritesRankHigher: true });
  // Don't miss holds ONLY the 3 non-favourite leads
  const leads = all.filter((i) => decisions.get(i.id).place === 'lead').map(({ id }) => id);
  assert.deepEqual(leads, ['lead-1', 'lead-2', 'lead-3'], 'favourite alone never moves into Don’t miss');

  // Inside Worth knowing (pick), fav-small (62 + 8 = 70) beats pick-mid (66),
  // but stays behind pick-high (72), and fav-weak (50 + 8 = 58) stays behind pick-mid (66).
  const picks = all
    .filter((i) => decisions.get(i.id).place === 'pick')
    .sort((a, b) => decisions.get(a.id).rank - decisions.get(b.id).rank)
    .map(({ id }) => id);
  assert.deepEqual(picks, ['fav-near', 'pick-high', 'fav-small', 'pick-mid', 'fav-weak']);
  assert.equal(FAVOURITE_LIFT, 8);
});

test('favourite never brings back items filtered out by the sorter (below GOOD_LINE, lowered, lowPriority)', () => {
  const lead = story({ id: 'l1', sourceLabel: 'Paper A', score: 80 });
  // Score 36 is below GOOD_LINE.balanced (40); 36 + FAVOURITE_LIFT (44) >= 40, yet it MUST stay in lower!
  const favBelowLine = story({ id: 'fav-low-score', sourceLabel: 'Harbour Journal', score: GOOD_LINE.balanced - 4 });
  const favLowered = story({ id: 'fav-lowered', sourceLabel: 'Harbour Journal', score: 90, lowered: true });
  const favLowPriority = story({ id: 'fav-low-flag', sourceLabel: 'Harbour Journal', score: 75, lowPriority: true });
  const favPrivate = story({ id: 'fav-private', sourceLabel: 'Harbour Journal', score: 90, private: true });

  const all = [lead, favBelowLine, favLowered, favLowPriority, favPrivate];
  const tiers = priorityTiers(all, [], { amount: 'balanced', favourites: ['Harbour Journal'], favouritesRankHigher: true });
  const lowerIds = new Set(tiers.lower.map(({ id }) => id));
  for (const item of [favBelowLine, favLowered, favLowPriority, favPrivate]) {
    assert.ok(lowerIds.has(item.id), `${item.id} stays in Lower priority`);
  }
  assert.deepEqual(tiers.first.map(({ item }) => item.id), ['l1']);
  assert.deepEqual(tiers.knowing, []);
});

test('turning "Favourites rank higher" off stops the ranking lift while keeping stars', () => {
  const lead1 = story({ id: 'l1', sourceLabel: 'Paper A', score: 85 });
  const lead2 = story({ id: 'l2', sourceLabel: 'Paper B', score: 83 });
  const lead3 = story({ id: 'l3', sourceLabel: 'Paper C', score: 81 });
  const nonFav = story({ id: 'p-nonfav', sourceLabel: 'Paper D', score: 68 });
  const fav = story({ id: 'p-fav', sourceLabel: 'Harbour Journal', score: 63 }); // 63 + 8 = 71 > 68 when on
  const all = [lead1, lead2, lead3, nonFav, fav];

  const onTiers = priorityTiers(all, [], { amount: 'balanced', favourites: ['Harbour Journal'], favouritesRankHigher: true });
  assert.deepEqual(onTiers.knowing.map(({ id }) => id), ['p-fav', 'p-nonfav'], 'favourite moves up within Worth knowing when on');

  const offTiers = priorityTiers(all, [], { amount: 'balanced', favourites: ['Harbour Journal'], favouritesRankHigher: false });
  assert.deepEqual(offTiers.knowing.map(({ id }) => id), ['p-nonfav', 'p-fav'], 'ranking lift stops when switch is off');
});

test('rows, cards, opened reader, ··· menu, Undo toast, and Settings › Feed render favourites as specified', async () => {
  const a1 = story({ id: 'a1', sourceLabel: 'Harbour Journal', author: 'Rosa Bell', title: 'The new harbour clock' });
  const a2 = story({ id: 'a2', sourceLabel: 'Workshop Notes', author: 'Tomas Wrenfield', title: 'Oak or ash' });
  const load = async () => ({
    info: { mode: 'server', label: 'Server', readOnly: false },
    items: [a1, a2],
    chosen: { modules: [{ id: 'feeds', on: true }], sources: { feeds: 2 } },
    sources: { favourites: ['Harbour Journal', 'Tomas Wrenfield'], networks: [] },
  });
  const adapter = {
    getInfo: () => ({ mode: 'server', label: 'Server', readOnly: false }),
    load, sync: load, saveItems: async () => {}, reset: load,
    callFeature: async (path, body) => {
      if (path === '/api/sources/favourites' && typeof body?.rankHigher === 'boolean') {
        return { ok: true, favourites: ['Harbour Journal', 'Tomas Wrenfield'], favouritesRankHigher: body.rankHigher };
      }
      return { ok: true };
    },
  };
  const storage = memoryStorage();
  const store = createStore(adapter, {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('feed');
  store.setFeedPresentation('list');
  store.selectItem('a1');

  const state = store.getState();

  // Row 1: source is favourite -> star directly after source name
  const row1 = renderDesignFeedRow(state, a1);
  assert.match(row1, /<b class="nm">Harbour Journal<\/b><span class="fav" title="Favourite">/);

  // Row 2: author is favourite, source is not -> muted author name + star after source name
  const row2 = renderDesignFeedRow(state, a2);
  assert.match(row2, /<b class="nm">Workshop Notes<\/b><span class="au">Tomas Wrenfield<span class="fav" title="Favourite">/);

  // Opened reader: source line shows filled star + "Favourite", author line shows quiet star outline button
  const readerHtml = renderReader(state);
  assert.match(readerHtml, /class="fvb on"[^>]*title="Remove Harbour Journal from favourites"[^>]*>[\s\S]*Favourite<\/span><\/button>/);
  assert.match(readerHtml, /class="fvb"[^>]*title="Add Rosa Bell to favourites"/);

  // Row ··· menu: exact Add/Remove wording
  const menu2 = MENUS.item({ store, state, el: { closest: () => null }, id: 'a2' });
  assert.ok(allEntries(menu2.entries).some((e) => e.label === 'Add Workshop Notes to favourites'));
  assert.ok(allEntries(menu2.entries).some((e) => e.label === 'Remove Tomas Wrenfield from favourites'));

  // Toggle favourite produces standing confirmation toast with Undo, and undo() reverts it
  await store.toggleFavourite('Workshop Notes', true);
  assert.equal(store.getState().toast.message, 'Workshop Notes is a favourite.');
  assert.equal(store.getState().toast.canUndo, true);
  assert.ok(store.getState().feed.favourites.includes('Workshop Notes'));
  store.undo();
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(!store.getState().feed.favourites.includes('Workshop Notes'));

  // Settings › Feed renders "Favourites rank higher" (on by default) and "Your favourites"
  store.openSetting('feed');
  const settingsHtml = renderSettings(store.getState());
  assert.match(settingsHtml, /Favourites rank higher/);
  assert.match(settingsHtml, /Items from your favourites move up when they are about things you care about\. They are still sorted, and never all shown\./);
  assert.match(settingsHtml, /id="control-feed\.favouritesRankHigher"[^>]*aria-checked="true"/);
  assert.match(settingsHtml, /Your favourites/);
  assert.match(settingsHtml, /Harbour Journal/);
  assert.match(settingsHtml, /data-action="edit-favourites"/);
});

test('server sources module persists favouritesRankHigher locally with the profile (default on)', async () => {
  let saved = null;
  const ctx = {
    settings: {
      read: async () => saved,
      write: async (next) => { saved = structuredClone(next); },
    },
    config: { feeds: [] },
    doors: { person: { listItems: () => [], getItem: () => null }, agent: { listItems: () => [], getItem: () => null } },
    store: { events: new EventEmitter(), touch() {}, choices: { isOn: () => false }, getFeedStatus: () => null },
    events: { emit() {}, on() {} },
    now: () => NOW,
    // The sources module keeps made transcripts in the data folder.
    dataDir: mkdtempSync(path.join(os.tmpdir(), 'cp-favourites-')),
  };
  const mod = await sourcesModule.start(ctx);
  try {
    assert.equal(mod.favouritesRankHigher(), true);
    const postFavs = mod.routes.find((r) => r.method === 'POST' && r.path === '/api/sources/favourites');
    const resOff = await postFavs.handle({ body: { rankHigher: false } });
    assert.equal(resOff.body.favouritesRankHigher, false);
    assert.equal(mod.favouritesRankHigher(), false);
    assert.equal(saved.favouritesRankHigher, false);
    assert.equal(mod.status({ name: 'person' }).favouritesRankHigher, false);

    const resOn = await postFavs.handle({ body: { rankHigher: true } });
    assert.equal(resOn.body.favouritesRankHigher, true);
    assert.equal(mod.favouritesRankHigher(), true);
    assert.equal(saved.favouritesRankHigher, true);
  } finally {
    mod.stop?.();
  }
});

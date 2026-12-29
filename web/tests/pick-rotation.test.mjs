/** Top picks of the Feed that the person keeps scrolling past give way to others. Invented data and a stand-in model only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { countFeedSignals } from '../server/modules/ai/learning-stage.mjs';
import { NOT_NOW, notNowPoints, topBand } from '../server/modules/ai/rotation.mjs';
import { createVisits } from '../src/places/algorithm/visits.js';
import { briefSlice } from '../src/places/brief/state.js';
import { feedSlice } from '../src/places/feed/state.js';
import { priorityTiers } from '../src/places/feed/priority-tiers.js';
import { holdFeedOrder, newHold } from '../src/shared/listHold.js';
import { CLAUDE, ok, setUp, T0, until } from './server-ai-helpers.mjs';

const HOUR = 3_600_000;
const FEEDS = Array.from({ length: 20 }, (_, n) => ({ url: `https://paper${n}.example/feed`, title: `Paper ${n}` }));

/** Twenty papers with one report each, rated 66, 65, 64 and so on: more good ones than the top has places. */
async function profile(t, { favourites = [], perFeed = 1 } = {}) {
  const clock = { at: T0 };
  const h = await setUp(t, {
    clock, config: { ai: CLAUDE, feeds: FEEDS }, options: { labelTickMs: 60_000, summaryTickMs: 60_000 },
    context: { getFeeds: async () => FEEDS, favourites: () => favourites },
    replies: { claude: ({ prompt }) => ({ text: JSON.stringify({ items: (JSON.parse(prompt).items || []).map(({ n, title }) => ({ n, importance: 66 - Number(title.match(/\d+/)[0]), why: 'A concrete new development.' })) }) }) },
  });
  const app = await h.start();
  for (const [n, feed] of FEEDS.entries()) {
    await h.store.recordFetch(feed.url, Array.from({ length: perFeed }, (_, k) => ({ guid: `${n}-${k}`, url: `https://paper${n}.example/${k}`, title: `Report ${n} part ${'abcdefgh'[k]}`, author: '', excerpt: '', body: `The harbour of town ${n} opened a new pier ${k} this week, with details.`, publishedAt: T0 - n * 60_000 - k * HOUR })), ok);
  }
  await until(() => Object.values(h.store.readRecords('ai_results')).filter(({ state }) => state === 'ok').length === FEEDS.length * perFeed, 'everything sorted');
  const shown = () => app.decorate(h.store.listItems(FEEDS), app.doors.person);
  const top = () => { const { first, knowing } = priorityTiers(shown()); return [...first.map(({ item }) => item), ...knowing].map(({ id }) => id); };
  const visit = async (exposed, gap = HOUR) => { clock.at += gap; return app.call('POST /api/ai/visit', { exposed, idle: 0 }); };
  const idOf = (title) => shown().find((item) => item.title === title).id;
  return { ...h, app, clock, shown, top, visit, idOf };
}

test('three visits make an ordinary pick give way; the next best comes, and the old one waits where its score puts it', { timeout: 60_000 }, async (t) => {
  const { top, visit, idOf, shown, app, store } = await profile(t);
  const before = top();
  assert.equal(before.length, 12);
  const pick = idOf('Report 1 part a');
  const newcomer = idOf('Report 12 part a');
  assert.ok(before.includes(pick) && !before.includes(newcomer));
  await visit([pick]);
  await visit([pick], 60_000);
  await visit([pick], 60_000);
  assert.ok(top().includes(pick), 'three reports of one visit are one');
  await visit([pick]);
  assert.deepEqual(top(), before, 'after two visits nothing moved');
  const answer = await visit([pick]);
  assert.equal(answer.learnt, true, 'the page asks again');
  assert.deepEqual(top().filter((id) => !before.includes(id)), [newcomer]);
  assert.ok(!top().includes(pick));
  const tiers = priorityTiers(shown());
  assert.equal(tiers.more[0].id, pick, 'first of Other good choices, by its score');
  const item = shown().find(({ id }) => id === pick);
  assert.equal(item.status, 'active');
  assert.equal(item.why, 'A concrete new development.', 'its own reason, and no other');
  assert.ok(app.decorate(store.listItems(FEEDS), app.doors.agents).every((one) => !JSON.stringify(one).includes('rested') && !JSON.stringify(one).includes('exposed')));
});

test('a favourite stays until six visits or 48 hours, a pinned one always, and the switch turns it off', { timeout: 60_000 }, async (t) => {
  const { top, visit, idOf, store, app, clock } = await profile(t, { favourites: ['Paper 1', 'Paper 2'] });
  const [six, days, pinned, plain] = [1, 2, 3, 4].map((n) => idOf(`Report ${n} part a`));
  await store.applyChanges({ changes: [{ id: pinned, pinned: true }] });
  for (let n = 0; n < 5; n += 1) await visit([six, pinned, ...(n < 3 ? [days, plain] : [])]);
  assert.ok([six, days, pinned].every((id) => top().includes(id)));
  assert.ok(!top().includes(plain));
  await app.call('POST /api/ai/settings', { replacesSeen: false });
  assert.ok(top().includes(plain), 'switched off, it is back');
  await visit([six]);
  await app.call('POST /api/ai/settings', { replacesSeen: true });
  assert.ok(top().includes(six), 'and nothing was counted meanwhile');
  await visit([six]);
  assert.ok(!top().includes(six), 'the sixth visit');
  assert.ok(top().includes(days));
  clock.at += 48 * HOUR;
  assert.ok(!top().includes(days), 'two days after it was first seen');
  assert.ok(top().includes(pinned));
});

test('with nothing to take its place a pick stays', () => {
  const items = [1, 2, 3].map((n) => ({ id: `n${n}`, kind: 'reading', status: 'active', sortState: 'model', sourceLabel: `S${n}`, score: 60 - n, why: 'A development.', rested: n === 1 }));
  const { first, more } = priorityTiers(items);
  assert.deepEqual(first.map(({ item }) => item.id), ['n2', 'n3', 'n1']);
  assert.equal(more.length, 0);
});

test('the weak "not now" says nothing of a source before five of its items, weighs a tenth of a dismissal, and opening takes it back', { timeout: 60_000 }, async (t) => {
  const weights = { habits: { sourcePoints: 40, doubt: 4 }, links: { subjectPoints: 5 } };
  const passed = (count, more = {}) => Object.fromEntries(Array.from({ length: count }, (_, n) => [`i${n}`, { did: 'exposed', sourceKey: 'https://a.example/feed', subjects: ['Piers'], exposed: { count: 3, first: T0, last: T0, out: T0 }, ...more }]));
  const points = (signals, at = T0) => notNowPoints(signals, at, weights)('https://a.example/feed', ['piers']);
  assert.equal(points(passed(4)), 0);
  assert.ok(points(passed(5)) < -2 && points(passed(5)) > -3, `${points(passed(5))}`);
  assert.equal(points(passed(500)), -NOT_NOW.most);
  assert.equal(points(passed(5), T0 + NOT_NOW.windowMs + 1), 0, 'within two weeks');
  assert.equal(points({ ...passed(5), i0: { ...passed(1).i0, did: 'opened' } }), 0, 'one was opened after all');
  assert.equal(points(passed(5, { exposed: { count: 2, first: T0, last: T0 } })), 0, 'only what really left the top');
  assert.equal(countFeedSignals(passed(5)), 0, 'the indicator in Glance does not count it');

  const { app, top, visit, idOf, store, clock } = await profile(t);
  const pick = idOf('Report 1 part a');
  for (let n = 0; n < 3; n += 1) await visit([pick]);
  assert.ok(!top().includes(pick));
  const saved = async () => { await app.call('POST /api/ai/settings', { replacesSeen: true }); return store.readRecords('ai_signals')[pick]; };
  assert.equal((await saved()).did, 'exposed');
  assert.equal((await saved()).exposed.out, clock.at);
  assert.equal(app.status(app.doors.person).learningStage.count, 0);
  assert.equal((await app.call('POST /api/ai/visit', { id: pick, opened: true })).ok, true);
  assert.equal((await saved()).did, 'glanced', 'opened later, from anywhere');
});

test('the top band is the best twentieth of the week, never below 70', () => {
  assert.equal(topBand([]), 70);
  assert.equal(topBand([40, 50, 60]), 70);
  assert.equal(topBand(Array.from({ length: 100 }, (_, n) => n)), 95);
});

/** The page: a Feed with three cards on top, a clock, and which of the cards are in view. */
function openPage(t) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const clock = { at: 1_000_000 };
  const items = ['a', 'b', 'c'].map((id) => ({ id, kind: 'reading', status: 'active' }));
  const state = {
    server: { ai: { replacesSeen: true, measure: { idleSeconds: 60, seenShare: 0.5, seenSeconds: 1 } } }, items, section: 'feed', statusFilter: 'active',
    feed: { sortHold: { rendered: { tiers: { first: [items[0]], knowing: items.slice(1) } } } }, podcast: {}, focus: {}, selectedItem: null, openedId: null,
  };
  const shown = { ids: [], isVisible: true };
  const sent = [];
  let newVisits = 0;
  let notify;
  let page;
  const visits = createVisits({
    store: { getState: () => state, subscribe: (fn) => { notify = fn; return () => {}; } }, send: (report) => sent.push(report), now: () => clock.at, time: () => clock.at, onNewVisit: () => { newVisits += 1; },
    view: { isNarrow: () => false, isInUse: () => shown.isVisible, seenRange: () => null, cards: () => [], topCards: (ids) => ids.filter((id) => shown.ids.includes(id)), listen: (handlers) => { page = handlers; }, stopListening() {} },
  });
  t.after(() => visits.stop());
  notify(state);
  const wait = (seconds) => { for (let n = 0; n < seconds; n += 1) { clock.at += 1000; t.mock.timers.tick(1000); } };
  return {
    state, sent, shown, wait, page, clock,
    look: (ids, seconds) => { shown.ids = ids; page.onInput(); page.onScroll(); wait(seconds); },
    leave: () => { state.section = 'mail'; notify(state); wait(1); },
    enter: () => { state.section = 'feed'; page.onInput(); notify(state); wait(1); },
    open: (id) => { state.openedId = id; notify(state); state.openedId = null; notify(state); },
    newVisits: () => newVisits,
  };
}

test('many passes in one visit are one exposure; a flick past, an opened card and a page nobody uses are none', (t) => {
  const { look, leave, enter, open, sent, wait, state, shown, page } = openPage(t);
  look(['a'], 3);
  look(['b'], 1);
  look(['c'], 3);
  look(['a'], 3);
  assert.deepEqual(sent, [], 'nothing is told while they look, so nothing can move');
  open('c');
  leave();
  assert.deepEqual(sent.map(({ exposed }) => exposed), [['a']]);
  enter();
  look(['a'], 5);
  leave();
  assert.equal(sent.length, 1, 'the same visit');

  wait(31 * 60);
  enter();
  look(['a', 'b'], 3);
  state.items = state.items.map((item) => (item.id === 'b' ? { ...item, saved: true } : item));
  page.onHide();
  assert.deepEqual(sent.map(({ exposed }) => exposed), [['a'], ['a']], 'the next visit, without what was saved');
  shown.isVisible = false;
  wait(70);
  shown.isVisible = true;
  shown.ids = ['b', 'c'];
  wait(60);
  leave();
  assert.equal(sent.length, 2, 'in view, but nobody did anything');
});

test('an open Feed begins a new visit after half an hour without activity, and tells when the last one ended', (t) => {
  const { look, sent, wait, newVisits } = openPage(t);
  look(['a'], 3);
  wait(29 * 60);
  assert.deepEqual([sent.length, newVisits()], [0, 0]);
  wait(2 * 60);
  assert.deepEqual([sent[0].exposed, sent[0].idle >= 1800, newVisits()], [['a'], true, 1]);
  wait(60 * 60);
  assert.equal(newVisits(), 1);
});

test('nothing moves while the person scrolls; a new visit or Refresh puts the list in order', async () => {
  const list = (ids, out) => [...ids].map((id, rank) => ({ id, status: 'active', sortState: 'model', score: 60, feedPlace: id === out ? { place: 'more', rested: true, rank: 9 } : { place: 'pick', rank } }));
  const hold = newHold();
  const show = (items) => holdFeedOrder(hold, items, (all) => priorityTiers(all), () => true, { visible: true }).tiers.knowing.map(({ id }) => id).join('');
  assert.equal(show(list('abcd')), 'abcd');
  hold.reading = true;
  const rotated = list('bcda', 'a');
  assert.equal(show(rotated), 'abcd');

  const state = { items: [], section: 'feed', statusFilter: 'active', query: '', server: {} };
  const core = { state, own: {}, isServer: true, prefs: { get: (_, value) => value, set() {} }, notify() {} };
  const actions = feedSlice(core);
  state.feed.sortHold = hold;
  await actions.renewFeedOrder(async () => { hold.reading = true; });
  assert.equal(show(rotated), 'abcd', 'they had begun to scroll before the answer came');
  await actions.renewFeedOrder(async () => {});
  assert.equal(show(rotated), 'bcd');
});

test('in the Brief it gives way too: what is on the screen at the next edition, the rest at once', () => {
  const state = { server: { ai: { jobs: {} }, brief: { edition: { slot: 1 } } }, items: [], section: 'today' };
  const core = { state, own: {}, isServer: true, prefs: { get: (_, value) => value }, withParts: (value) => value, notify() {} };
  const slice = briefSlice(core);
  let seen = [];
  slice.setBriefSight(() => ({ rows: seen, tiles: [] }));
  const show = (out = '') => {
    state.items = [...'abcd'].map((id, rank) => ({ id, kind: 'reading', status: 'active', feedPlace: out.includes(id) ? { place: 'more', rested: true, rank: 9 } : { place: 'pick', rank } }));
    core.syncBriefActivity();
    return [...state.briefPicks.ids].sort().join('');
  };
  assert.equal(show(), 'abcd');
  seen = ['a'];
  slice.holdBrief();
  assert.equal(show('ad'), 'abc');
  state.server.brief.edition = { slot: 2 };
  assert.equal(show('ad'), 'bc');
});

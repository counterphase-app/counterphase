import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import sourcesModule from '../server/modules/sources/index.mjs';
import { catchUpRound, catchUpRows, finishOf, isNewSince, layoutCatchUp } from '../src/places/feed/catchUpRound.js';
import { catchUpText } from '../src/places/feed/catchUpView.js';
import { DAY, FEED, letter, openKeep, T0 } from './server-keep-helpers.mjs';

/* Invented sources, people and headlines only. */
const HOUR = 3_600_000;
const NOW = Date.now();

const item = (id, source, hoursAgo, extra = {}) => ({
  id, kind: 'reading', status: 'active', saved: false, title: `Title ${id}`, sourceLabel: source, author: '', body: '', excerpt: '',
  publishedAt: NOW - hoursAgo * HOUR, ...extra,
});
const stateOf = (items, { mark = null, favourites = ['Tideline', 'The Harbour Hour', 'Junia Park'], queue = [] } = {}) => ({
  items, feedParts: ['reading', 'video', 'podcast', 'social'], feed: { favourites }, podcast: { queue },
  server: { sources: mark ? { catchUp: mark } : {} }, chosen: { modules: [] },
});
const ids = (round) => round.groups.map((group) => [group.name, group.items.map(({ id }) => id)]);

async function startSources(t, saved) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-catch-up-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const file = { value: saved };
  const events = new EventEmitter();
  let touched = 0;
  const feature = await sourcesModule.start({
    dataDir,
    settings: { read: async () => file.value, write: async (value) => { file.value = structuredClone(value); } },
    fetchFn: async () => { throw new Error('No network in this test'); },
    store: { events, touch: () => { touched += 1; }, getFeedStatus: () => null, privacy: { isSourceOpen: () => true }, listItems: () => [], choices: { isOn: () => false } },
    doors: { person: {}, agents: { getItem: () => null } },
    addModuleSource() {}, onWarning() {}, events, now: () => Date.now(),
  });
  const route = feature.routes.find((one) => one.path === '/api/sources/catch-up');
  return { feature, file, events, route, send: async (body) => (await route.handle({ body })).body, touched: () => touched };
}

test('the mark is kept for the person, survives a restart, and only the last finish is taken back', async (t) => {
  const first = await startSources(t, null);
  t.after(() => first.feature.stop());
  assert.equal(first.route.door, 'person');
  assert.equal(first.route.method, 'POST');
  assert.equal(first.feature.status({ name: 'person', seesSource: () => true }).catchUp, undefined, 'nothing before the first finish');

  const one = await first.send({ from: 0, known: ['a', 7, ''], tally: { items: 2, sources: 1, done: 2, quiet: ['Field Hours'], title: 'not kept' } });
  assert.equal(one.changed, true);
  assert.deepEqual(one.catchUp.known, ['a'], 'only ids are kept');
  assert.equal(one.catchUp.tally.title, undefined);
  assert.equal(first.touched(), 1, 'other windows fetch it');

  const stale = await first.send({ from: 0, known: ['b'] });
  assert.equal(stale.changed, false, 'a window that counted from an older mark finishes nothing');
  assert.equal(stale.catchUp.at, one.catchUp.at);

  const two = await first.send({ from: one.catchUp.at, known: ['b'], tally: null });
  assert.ok(two.catchUp.at > one.catchUp.at);

  const again = await startSources(t, first.file.value);
  t.after(() => again.feature.stop());
  assert.deepEqual(again.feature.status({ name: 'person', seesSource: () => true }).catchUp, two.catchUp);
  assert.deepEqual(again.feature.status({ name: 'agent' }), {}, 'an agent is not told');

  assert.equal((await again.send({ reopen: one.catchUp.at })).changed, false, 'an older finish is not taken back');
  assert.deepEqual((await again.send({ reopen: two.catchUp.at })).catchUp.known, ['a']);
  assert.equal((await again.send({ reopen: one.catchUp.at })).catchUp, null);
  await assert.rejects(() => again.send({ known: [] }), /mark/);
});

test('a removed source or account leaves no name and no item id in the mark, also in the earlier marks', async (t) => {
  const tally = { quiet: ['Junia Park'], upNextIds: ['gone', 'stays'], savedIds: ['kept-on', 'stays'], items: 2 };
  const point = (at) => ({ at, known: ['gone', 'kept-on', 'stays'], tally });
  const sources = await startSources(t, { catchUp: { ...point(2000), before: [point(1000)] } });
  t.after(() => sources.feature.stop());
  sources.events.emit('source-removed', { sourceId: 'account-1', ids: ['gone'], kept: ['kept-on'], own: [], basedOn: [] });
  // Written behind the event, as playback positions are.
  while (!sources.touched()) await new Promise((done) => setImmediate(done));
  const { at, known, tally: now, before } = sources.file.value.catchUp;
  assert.equal(at, 2000);
  for (const mark of [{ known, tally: now }, ...before]) {
    assert.deepEqual([mark.known, mark.tally.quiet, mark.tally.upNextIds, mark.tally.savedIds], [['stays'], [], ['stays'], ['stays']]);
  }
  assert.equal(before.length, 1);
});

test('only favourites, every new item, in the order of the favourites with the newest first', () => {
  const items = [
    item('h-old', 'The Harbour Hour', 30), item('h-new', 'The Harbour Hour', 2),
    item('t1', 'Tideline', 5), item('t-copy', 'Tideline', 6, { storyLead: 'other' }), item('t-private', 'Tideline', 7, { private: true, lowered: true }),
    item('post', 'Junia Park', 1, { kind: 'social', author: 'Junia Park' }),
    item('stranger', 'Harbour Journal', 1), item('by-person', 'Harbour Journal', 3, { author: 'Bram Alder', personFavourite: true }),
    item('too-old', 'Tideline', 80), item('hidden', 'Tideline', 1, { hiddenBy: 'rule' }),
  ];
  const round = catchUpRound(stateOf(items), { now: NOW });
  assert.deepEqual(ids(round), [
    ['Tideline', ['t1', 't-copy', 't-private']], ['The Harbour Hour', ['h-new', 'h-old']], ['Junia Park', ['post']], ['Harbour Journal', ['by-person']],
  ]);
  assert.equal(round.remaining, 7);
});

test('after a finish: what it saw is not new again, a late arrival still is, and a choice leaves the list', () => {
  const mark = { at: NOW - 4 * HOUR, known: ['seen'] };
  const items = [
    item('seen', 'Tideline', 5), item('late', 'Tideline', 6), item('long-ago', 'Tideline', 40), item('fresh', 'Tideline', 1),
    item('done', 'Tideline', 2, { status: 'done' }), item('saved', 'Tideline', 2, { saved: true }), item('queued', 'The Harbour Hour', 2, { kind: 'podcast' }),
  ];
  const state = stateOf(items, { mark, queue: ['queued'] });
  const round = catchUpRound(state, { now: NOW });
  assert.deepEqual(ids(round), [['Tideline', ['fresh', 'late']]]);
  assert.equal(round.total, 5);
  assert.deepEqual(Object.fromEntries(Object.entries(round.chosen).map(([how, list]) => [how, list.length])), { done: 1, saved: 1, queued: 1 });

  const finish = finishOf(state, { now: NOW });
  assert.equal(finish.from, mark.at);
  assert.deepEqual(finish.known.toSorted(), ['done', 'fresh', 'late', 'queued', 'saved', 'seen']);
  assert.deepEqual([finish.tally.items, finish.tally.done, finish.tally.saved, finish.tally.queued], [5, 3, 1, 1]);
  assert.deepEqual(finish.tally.quiet, ['Junia Park']);
});

test('an item that arrives after the mark is new however long ago it was published, but not a backlog', () => {
  const mark = { at: NOW - 4 * HOUR };
  const isNew = (hoursAgo, seenHoursAgo) => isNewSince(item('a', 'Tideline', hoursAgo, seenHoursAgo === undefined ? {} : { firstSeenAt: NOW - seenHoursAgo * HOUR }), mark, new Set(), NOW);
  assert.equal(isNew(72, 1), true, 'fetched late');
  assert.equal(isNew(72), false, 'without an arrival time, the 24 hours before the finish hold');
  assert.equal(isNew(72, 5), false, 'it was there at the finish');
  assert.equal(isNew(6, 5), true, 'published shortly before the finish, and not in what the window saw');
  assert.equal(isNew(7 * 24 + 2, 1), false, 'published more than 7 days before it was first seen');
  assert.equal(isNew(7 * 24, 1), true);
});

test('the arrival time is set once by both writers, survives a restart, and only the person’s lists carry it', async (t) => {
  const app = await openKeep(t);
  const post = { guid: 'one', url: 'https://site.example/one', title: 'Article one', author: 'Ada', excerpt: 'About it', body: 'Text.', publishedAt: T0 - DAY };
  const check = async () => {
    await app.feed([post]);
    await app.mail([letter('two', T0 - DAY)]);
  };
  await check();
  app.clock.at += DAY;
  await check();
  await app.restart();
  const listed = (door) => app.doors[door].listItems([FEED]).map(({ id, firstSeenAt }) => [id, firstSeenAt]);
  assert.deepEqual(listed('person').map(([, seen]) => seen), [T0, T0]);
  // The mail account has no yes for agents, so their door has the article alone.
  const forAgents = app.doors.agents.listItems([FEED]);
  assert.equal(forAgents.length, 1);
  for (const one of [...forAgents, app.doors.agents.getItem(forAgents[0].id), ...listed('person').map(([id]) => app.doors.person.getItem(id))]) {
    assert.equal('firstSeenAt' in one, false);
  }
});

test('a busy morning folds by publish time only; Minimal shows the newest, Show more everything', () => {
  const items = [
    ...Array.from({ length: 8 }, (_, n) => item(`t${n}`, 'Tideline', n + 1)),
    ...Array.from({ length: 5 }, (_, n) => item(`h${n}`, 'The Harbour Hour', n + 1)),
  ];
  const round = catchUpRound(stateOf(items), { now: NOW });
  const shape = (options) => layoutCatchUp(round, options).map(({ full, lines, hidden }) => [full.length, lines.length, hidden.length]);
  assert.deepEqual(shape({}), [[1, 1, 6], [1, 1, 3]]);
  assert.deepEqual(shape({ expanded: ['tideline'] }), [[8, 0, 0], [1, 1, 3]]);
  assert.deepEqual(shape({ density: 'calm' }), [[1, 0, 7], [1, 0, 4]]);
  assert.deepEqual(shape({ density: 'more' }), [[8, 0, 0], [5, 0, 0]]);
  assert.deepEqual(catchUpRows(layoutCatchUp(round, {})).map(({ id }) => id), ['t0', 't1', 'h0', 'h1']);
  const twelve = catchUpRound(stateOf(items.slice(0, 12)), { now: NOW });
  assert.deepEqual(layoutCatchUp(twelve, {}).map(({ full }) => full.length), [8, 4], 'about twelve is not yet busy');
});

test('what a row says: the app’s summary with its mark, else the publisher’s words without it', () => {
  const body = 'Three broken ribs are replaced with new steamed wood, and the hull is checked for cracks.';
  const video = item('v', 'Workshop Notes', 1, { kind: 'video', itemType: 'video', excerpt: body, body });
  assert.deepEqual(catchUpText(video), { post: '', text: body, isAi: false, basis: '' });
  const written = { ...video, overview: 'Ribs are replaced and cracks checked.', contextSummary: { text: 'A longer account of the repair.' } };
  assert.deepEqual(catchUpText(written), { post: '', text: written.overview, isAi: true, basis: 'From description' });
  assert.equal(catchUpText(written, { longer: true }).text, 'A longer account of the repair.');
  assert.equal(catchUpText({ ...written, itemType: 'podcast', kind: 'podcast' }).basis, 'From show notes');
  assert.equal(catchUpText({ ...written, overviewWriter: { from: 'transcript' } }).basis, '');
  const secret = catchUpText({ ...written, private: true });
  assert.equal(secret.isAi, false, 'nothing written by an AI for a private item');
  assert.equal(catchUpText({ ...written, private: true, summaryBy: 'x', overview: '' }).text, '');
  const post = catchUpText(item('p', 'Junia Park', 1, { kind: 'social', body: 'The tide gauge is back.' }));
  assert.deepEqual([post.post, post.text, post.isAi], ['The tide gauge is back.', '', false]);
});

test('a folded section is kept for the person across a restart, and shows no rows', async (t) => {
  const first = await startSources(t, { favourites: ['Tideline', 'The Harbour Hour'] });
  t.after(() => first.feature.stop());
  assert.deepEqual((await first.send({ fold: ['tideline', 'junia park', 7] })).folded, ['tideline', 'junia park']);
  assert.equal((await first.send({ fold: ['tideline'] })).changed, false);
  await assert.rejects(() => first.send({ fold: 'tideline' }), /fold or open/);

  const again = await startSources(t, first.file.value);
  t.after(() => again.feature.stop());
  const folded = again.feature.status({ name: 'person', seesSource: () => true }).catchUpFolded;
  assert.deepEqual(folded.toSorted(), ['junia park', 'tideline']);
  assert.deepEqual(again.feature.status({ name: 'agent' }), {}, 'an agent is not told');

  const state = stateOf([item('a', 'Tideline', 1), item('b', 'The Harbour Hour', 2)]);
  const layout = layoutCatchUp(catchUpRound(state, { now: NOW }), { folded });
  assert.deepEqual(layout.map(({ name, isFolded }) => [name, isFolded]), [['Tideline', true], ['The Harbour Hour', false]]);
  assert.deepEqual(catchUpRows(layout).map(({ id }) => id), ['b'], 'no key reaches a folded row');

  // A removed source takes the folded names that no favourite has. Favourites keep theirs.
  again.events.emit('source-removed', { sourceId: 'x', ids: ['a'], kept: [], own: [], basedOn: [] });
  while (!again.touched()) await new Promise((done) => setImmediate(done));
  assert.deepEqual(again.file.value.catchUpFolded, ['tideline']);
  assert.deepEqual((await again.send({ open: ['tideline'] })).folded, []);
});

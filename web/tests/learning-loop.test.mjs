/** What the person does shapes the next list at once: the signal, the order after it, and undo. Invented data and a stand-in model only. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { CONFIG_FORMAT } from '../server/config.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import ai, { createAiModule } from '../server/modules/ai/index.mjs';
import { learn } from '../server/modules/ai/habits.mjs';
import { evidenceOf } from '../server/modules/ai/learning.mjs';
import reading from '../server/modules/reading/index.mjs';
import { JsonFile } from '../server/storage.mjs';
import { createServerAdapter } from '../src/adapter/serverAdapter.js';
import { createVisits } from '../src/places/algorithm/visits.js';
import { keepSeen } from '../src/places/brief/picks.js';
import { briefSlice } from '../src/places/brief/state.js';
import { decideFeed } from '../src/shared/feed-decision.js';
import { holdFeedOrder, newHold, renderHeldUpdate } from '../src/shared/listHold.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { CLAUDE, ok as fetched, tempDir, until } from './server-ai-helpers.mjs';
import { startFeature } from './server-door-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const T0 = new Date(2026, 11, 20, 12).getTime();
const ok = { ...fetched, lastAttemptAt: T0, lastSuccessAt: T0, nextAttemptAt: T0 + 1 };
const TOPICS = ['Lighthouses', 'Orchards', 'Tramways', 'Pottery', 'Beekeeping', 'Kites'];
const FEEDS = ['North', 'East', 'South', 'West'].map((name) => ({ url: `https://${name.toLowerCase()}.example/feed`, title: `${name} Paper` }));
const [NORTH, EAST, SOUTH, WEST] = FEEDS;
const words = (n) => 'word '.repeat(n).trim();

/** A fresh profile: 32 items, eight per source, that the stand-in model sorted with the same importance. */
async function freshProfile(t) {
  const dataDir = await tempDir(t);
  const now = () => T0;
  const store = await openFeedStore({ dataDir, now });
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  let asked = 0;
  const askClaude = async ({ prompt }) => {
    asked += 1;
    return { text: JSON.stringify({ items: (JSON.parse(prompt).items || []).map(({ n, title }) => ({ n, importance: 55, why: 'A concrete new development.', topic: TOPICS.find((topic) => title.includes(topic)) })) }) };
  };
  const config = { format: CONFIG_FORMAT, ai: CLAUDE, interests: { status: 'chosen', topics: TOPICS }, accounts: null, feeds: FEEDS };
  const running = await startFeature(createAiModule({ askClaude, tickMs: 5, quietMs: 0, minBatch: 1, settleMs: 0 }), {
    dataDir, store, readConfig: async () => structuredClone(config), getFeeds: async () => FEEDS, now,
    settings: new JsonFile(path.join(dataDir, 'modules', 'ai.json'), { now }), onWarning: assert.fail,
  });
  t.after(async () => {
    await running.stop();
    await store.close?.();
  });
  for (const [f, feed] of FEEDS.entries()) {
    await store.recordFetch(feed.url, Array.from({ length: 8 }, (_, n) => ({
      guid: `${feed.title}-${n}`, url: `${new URL(feed.url).origin}/${n}`, title: `${TOPICS[(n + f) % TOPICS.length]}: report ${f}${n}`, author: '', excerpt: '', body: words(300),
      publishedAt: T0 - (n * 4 + f) * 60_000,
      ...(feed === EAST ? { kind: 'video', media: { url: `https://east.example/${n}.mp4`, mimeType: 'video/mp4', durationSec: 600 } } : {}),
    })), ok);
  }
  const list = () => running.decorate(store.listItems(FEEDS), { name: 'person' });
  await until(() => list().length === 32 && list().every((item) => item.sortState === 'model'), 'every item is sorted');
  // Let what follows the sorting end, so that later calls can only come from what the person does.
  await running.drain?.();
  const call = (route, body) => running.routes.find((one) => `${one.method} ${one.path}` === route).handle({ body, by: 'person', query: new URLSearchParams() }).then((answer) => answer.body);
  return {
    store, list, call, asked: () => asked,
    order: () => list().map(({ id }) => id),
    finish: (id) => call('POST /api/ai/visit', { id, opened: true, original: false, reader: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true }),
    glance: (id) => call('POST /api/ai/visit', { id, opened: true, original: false, reader: true, fullText: true, readRatio: 0.02, seenRatio: 0.2, endReached: false }),
    set: (ids, change) => store.applyChanges({ changes: ids.map((id) => ({ id, ...change })) }),
  };
}

const meanPlace = (order, ids) => ids.reduce((sum, id) => sum + order.indexOf(id), 0) / ids.length;

test('finishing three items on a topic and dismissing three of a source changes the next list, without a model call', { timeout: 60_000 }, async (t) => {
  const app = await freshProfile(t);
  const items = app.list();
  const before = app.order();
  const calls = app.asked();

  const about = items.filter(({ title, sourceLabel }) => title.startsWith('Lighthouses') && sourceLabel !== WEST.title && sourceLabel !== EAST.title);
  const read = about.slice(0, 3);
  const west = items.filter(({ sourceLabel, title }) => sourceLabel === WEST.title && !title.startsWith('Lighthouses'));
  // One dismissed from the list, two opened first: the same signal.
  const dismissed = west.slice(0, 3).map(({ id }) => id);
  const westLeft = west.slice(3).map(({ id }) => id);
  const others = items.filter(({ sourceLabel, title }) => [NORTH.title, SOUTH.title].includes(sourceLabel) && !title.startsWith('Lighthouses')).map(({ id }) => id);

  await app.glance(dismissed[1]);
  await app.set([dismissed[0]], { status: 'done' });
  assert.deepEqual(app.order().filter((id) => westLeft.includes(id) || others.includes(id)), before.filter((id) => westLeft.includes(id) || others.includes(id)), 'one dismissal moves nothing');
  await app.set(dismissed.slice(1), { status: 'done' });
  // The reader reports only after the item is archived.
  await app.glance(dismissed[2]);
  const lowered = app.order();
  assert.ok(meanPlace(lowered, westLeft) > meanPlace(before, westLeft) + 3, `the rest of the source is lower: ${meanPlace(before, westLeft)} to ${meanPlace(lowered, westLeft)}`);
  assert.ok(app.list().filter(({ id }) => westLeft.includes(id)).every((item) => !item.lowPriority), 'and three dismissals do not bury it');

  await app.set(dismissed, { status: 'active' });
  assert.deepEqual(app.order(), before, 'undo gives the order back');

  const revision = app.store.getRevision();
  const answers = [];
  for (const { id } of read) answers.push(await app.finish(id));
  assert.ok(answers.every(({ learnt }) => learnt), 'the page hears that something was learnt');
  assert.notEqual(app.store.getRevision(), revision, 'a page that asks again gets the new order');
  assert.equal((await app.finish(read[0].id)).learnt, undefined, 'the same again teaches nothing');
  const topicLeft = items.filter(({ id, title }) => title.startsWith('Lighthouses') && !read.some((one) => one.id === id)).map(({ id }) => id);
  const raised = app.order();
  assert.ok(topicLeft.length >= 2);
  assert.ok(meanPlace(raised, topicLeft) < meanPlace(before, topicLeft) - 3, `the rest of the topic is higher: ${meanPlace(before, topicLeft)} to ${meanPlace(raised, topicLeft)}`);
  assert.equal(app.asked(), calls, 'no model was asked');
});

test('a video counts while it plays, before it is paused or closed', { timeout: 60_000 }, async (t) => {
  const app = await freshProfile(t);
  const before = app.order();
  const east = app.list().filter(({ sourceLabel }) => sourceLabel === EAST.title).map(({ id }) => id);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const clock = { at: 0 };
  const sent = [];
  const items = east.map((id) => ({ id, kind: 'video', status: 'active', media: { url: 'https://east.example/v.mp4', durationSec: 600 } }));
  const state = { server: { ai: { measure: { idleSeconds: 60, seenShare: 0.5, seenSeconds: 1 } } }, items, podcast: {}, focus: {}, selectedItem: null, openedId: null };
  let notify;
  const visits = createVisits({
    store: { getState: () => state, subscribe: (fn) => { notify = fn; return () => {}; } }, send: (report) => sent.push(report), now: () => clock.at,
    // The player goes on in the background, also when nobody looks at the page.
    view: { isNarrow: () => false, isInUse: () => false, seenRange: () => null, cards: () => [], listen() {}, stopListening() {} },
  });
  t.after(() => visits.stop());
  for (const id of east.slice(0, 3)) {
    state.podcast = { playingId: id, playOrigin: 'person', seekSeq: 0, speed: 1 };
    notify(state);
    for (let second = 1; second <= 200; second += 1) {
      clock.at += 1000;
      visits.onProgress(id, second, { durationSec: 600, rate: 1 });
      t.mock.timers.tick(1000);
    }
    assert.ok(sent.filter((report) => report.id === id).at(-1).playedRatio >= 0.3, 'reported while it still plays');
  }
  assert.ok(sent.length <= 12, `${sent.length} reports, not one for every second`);
  t.mock.timers.reset();
  for (const report of sent) await app.call('POST /api/ai/visit', report);
  const left = east.slice(3);
  assert.ok(meanPlace(app.order(), left) < meanPlace(before, left) - 3, 'the rest of the channel is higher');
});

test('archiving after a glance is a dismissal; after real reading, the original or half-way to "read" it is not', () => {
  const item = { kind: 'reading', body: words(300), state: { status: 'done', read: true } };
  const visit = (more) => ({ opened: true, focus: true, fullText: true, readRatio: 0.02, seenRatio: 0.2, ...more });
  assert.equal(evidenceOf(item, { visit: visit() }), 'dismissed');
  assert.equal(evidenceOf(item, { visit: visit({ left: true }) }), 'dismissed');
  assert.equal(evidenceOf(item, { visit: visit({ original: true }) }), 'glanced');
  assert.equal(evidenceOf(item, { visit: visit({ readRatio: 0.2 }) }), 'glanced');
  assert.equal(evidenceOf(item, { visit: visit({ readRatio: 0.5, seenRatio: 0.9 }) }), 'read');
  assert.equal(evidenceOf(item, {}), 'opened', 'opened elsewhere, and nobody knows how far');
  assert.equal(evidenceOf({ ...item, state: { ...item.state, saved: true } }, { visit: visit() }), 'saved');
  assert.equal(evidenceOf({ ...item, state: { ...item.state, byAgent: ['status'] } }, { visit: visit() }), 'glanced', 'an agent tidied up');
});

test('a new order waits while the person looks at the list, and is offered only when it matters and not often', () => {
  const list = (ids) => [...ids].map((id, rank) => ({ id, status: 'active', sortState: 'model', score: 50 - rank, feedPlace: { place: 'pick', rank } }));
  const arrange = (items) => ({ knowing: [...items].sort((a, b) => a.feedPlace.rank - b.feedPlace.rank) });
  const hold = newHold();
  let now = 1_000_000;
  const show = (ids) => holdFeedOrder(hold, list(ids), arrange, () => true, { visible: true, now }).tiers.knowing.map(({ id }) => id).join('');
  const pill = () => renderHeldUpdate(hold, 'feed');
  assert.equal(show('abcdefghijklmnop'), 'abcdefghijklmnop');

  assert.equal(show('cabdefghijklmnop'), 'abcdefghijklmnop', 'nothing moves under the cursor');
  assert.equal(pill(), '', 'two places are not worth a word');
  assert.ok(hold.waiting, 'and it still applies at the top of the list');
  show('abcdefghijponmlk');
  assert.equal(pill(), '', 'nor is what moves below the first ten');

  show('dabcefghijklmnop');
  assert.match(pill(), />Order updated · Show</);
  now += 1000;
  show('dabcefghijklmnop');
  assert.match(pill(), />Order updated · Show</, 'it stays until it is used');
  hold.apply = true;
  assert.equal(show('dabcefghijklmnop'), 'dabcefghijklmnop');
  assert.equal(pill(), '');

  now += 4 * 60_000;
  assert.equal(show('abcdefghijklmnop'), 'dabcefghijklmnop');
  assert.equal(pill(), '', 'not again within five minutes');
  now += 60_000;
  show('abcdefghijklmnop');
  assert.match(pill(), />Order updated · Show</);

  show('zabcdefghijklmnop');
  assert.match(pill(), />1 new · Show</, 'what is new is offered as before, and moves are not counted with it');
});

test('three items about a subject on one day order a group, and nothing more', () => {
  const at = T0;
  const signal = (n, day = 0) => ({ at: at - day * 86_400_000 - n * 60_000, did: 'finished', sourceKey: `https://s${n % 3}.example/feed`, source: `S${n % 3}`, subjects: ['Tidal mills'] });
  const other = (n) => ({ at: at - n * 60_000, did: 'left', sourceKey: `https://s${n % 3}.example/feed`, source: `S${n % 3}`, subjects: [`Other ${n}`] });
  const lessonsOf = (signals) => learn(Object.fromEntries([...signals, ...[0, 1, 2, 3, 4, 5].map(other)].map((one, n) => [`i${n}`, one])), at);
  const parts = { subjects: ['Tidal mills'] };
  const pointsOf = (lessons) => lessons.points('https://s0.example/feed', undefined, parts) - lessons.points('https://s0.example/feed', undefined, {});

  assert.equal(lessonsOf([0, 1].map((n) => signal(n))).earlyPoints(parts.subjects), 0, 'two are not enough');
  const early = lessonsOf([0, 1, 2].map((n) => signal(n)));
  assert.ok(early.earlyPoints(parts.subjects) > 0);
  assert.equal(pointsOf(early), 0, 'the score does not change');
  assert.equal(early.likesSubject('Tidal mills'), false);
  assert.ok(!early.all().some(({ type }) => type === 'subject'), 'no visible interest');
  const known = lessonsOf([0, 1, 2, 3, 4].map((n) => signal(n, n % 3)));
  assert.equal(known.earlyPoints(parts.subjects), 0);
  assert.ok(pointsOf(known) > 0);
  assert.equal(known.likesSubject('Tidal mills'), true);

  const items = Array.from({ length: 14 }, (_, n) => ({ id: `n${n}`, kind: 'reading', status: 'active', sortState: 'model', sourceLabel: `S${n}`, score: 65, why: 'A concrete new development.', sortOrder: n, publishedAt: at - n }));
  const placesOf = (list) => [...decideFeed(list)].map(([id, { place }]) => `${id} ${place}`);
  const before = placesOf(items);
  const after = placesOf(items.map((item) => (item.id === 'n8' ? { ...item, orderLift: 1 } : item)));
  assert.equal(after.findIndex((line) => line === 'n8 pick'), 3, 'first of its group, below Don’t miss');
  assert.deepEqual([...after].sort(), [...before].sort(), 'every item stays in its group');
});

test('what was read is reported while reading goes on, and again when the page is hidden, by a request that outlives it', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const clock = { at: 0 };
  const item = { id: 'long', kind: 'reading', status: 'active', body: words(230 * 2) };
  const state = { server: { ai: { measure: { idleSeconds: 600, seenShare: 0.5, seenSeconds: 1 } } }, items: [item], podcast: {}, focus: { isOpen: true }, selectedItem: item, openedId: item.id };
  const requests = [];
  const adapter = createServerAdapter({ token: 'x'.repeat(43), fetchFn: async (path, options) => { requests.push({ path, options }); return new Response(JSON.stringify({ ok: true })); } });
  let notify;
  let page;
  const visits = createVisits({
    store: { getState: () => state, subscribe: (fn) => { notify = fn; return () => {}; } }, now: () => clock.at,
    send: (report) => void adapter.callFeature('/api/ai/visit', report),
    view: { isNarrow: () => false, isInUse: () => true, seenRange: () => ({ start: 0, end: Math.min(1, clock.at / 100_000) }), cards: () => [], listen: (handlers) => { page = handlers; }, stopListening() {} },
  });
  t.after(() => visits.stop());
  notify(state);
  page.onInput();
  const read = (seconds) => { for (let n = 0; n < seconds; n += 1) { clock.at += 1000; t.mock.timers.tick(1000); } };
  const sent = () => requests.map(({ options }) => JSON.parse(options.body));
  read(30);
  assert.equal(sent().length, 0);
  read(20);
  assert.equal(sent().length, 1, 'once, when it is "read"');
  assert.ok(sent()[0].readRatio >= 0.3 && sent()[0].seenRatio >= 0.3);
  read(20);
  page.onHide();
  assert.equal(sent().length, 2, 'sent before the page is gone, not after an answer');
  assert.ok(sent()[1].readRatio > 0.5);
  assert.ok(requests.every(({ path, options }) => path === '/api/ai/visit' && options.keepalive === true));
  page.onHide();
  assert.equal(sent().length, 2, 'pagehide after visibilitychange says nothing new');
});

test('Brief picks that were never on screen follow the new order, and the others stay', () => {
  const state = { server: { ai: { jobs: {} } }, items: [], section: 'today' };
  const core = { state, own: {}, isServer: true, prefs: { get: (_, value) => value }, withParts: (value) => value, notify() {} };
  const slice = briefSlice(core);
  let seen = [];
  slice.setBriefSight(() => ({ rows: seen, tiles: [] }));
  const order = (ids) => {
    state.items = [...ids].map((id, rank) => ({ id, kind: 'reading', status: 'active', feedPlace: { place: 'pick', rank } }));
    core.syncBriefActivity();
    return keepSeen(state.briefPicks.ids.map((id) => ({ id })), state.briefHold?.rows).map(({ id }) => id).join('');
  };
  assert.equal(order('abcdef'), 'abcdef');
  assert.equal(order('fabcde'), 'fabcde', 'nothing was on screen, so all follow');
  seen = ['f', 'a', 'b'];
  slice.holdBrief();
  assert.equal(order('edcbaf'), 'fabedc', 'what was seen stays, the rest follows');
  seen = [];
  assert.equal(order('gedcba'), 'abgedc', 'one that leaves the top of the Feed leaves here');
});

test('reading to the end in Focus writes a read signal, and posts with a link can be measured', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const url = 'https://harbour.example/rss';
  const link = 'https://harbour.example/bell';
  const title = 'The harbour bell';
  const paragraphs = Array.from({ length: 5 }, (_, n) => `<p>Part ${n} says that the keepers rang the old bell again this morning.</p>`).join('');
  const fixture = await openReaders(t, {
    accounts: [], modules: [ai, reading], feeds: [{ url, title: 'Harbour Notes' }],
    pages: {
      [url]: `<rss version="2.0"><channel><title>Harbour Notes</title><item><guid>bell</guid><title>${title}</title><link>${link}</link><pubDate>${new Date().toUTCString()}</pubDate><description>${paragraphs.replace(/<\/?p>/g, ' ')}</description></item></channel></rss>`,
      [link]: `<html><head><title>${title}</title></head><body><article>${paragraphs}</article></body></html>`,
    },
  });
  await fixture.refresh();
  const id = await fixture.idOf(title);
  assert.ok(id);
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND'] });
  t.after(() => browser.close());
  const page = await browser.page(`${fixture.origin}/feed?item=${id}`, { width: 1440, height: 420, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(fixture.token)});` });
  try {
    await page.until(() => document.querySelector('.detail-col:not(.feed-preview) .article-text'));
    await page.press('f');
    await page.until(() => document.querySelector('.focus-scroll .article-text'));
    // Slowly down to the end, with a real key now and then.
    for (let step = 0; step < 24; step += 1) {
      await page.press('ArrowDown');
      await page.run((part) => { const el = document.querySelector('.focus-scroll'); el.scrollTop = el.scrollHeight * part; }, step / 20);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    await page.press('Escape');
    // Entering Focus ended the short visit in the pane, which is a glance. What counts is what follows it.
    let did;
    for (let i = 0; i < 60 && !['read', 'finished'].includes(did); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      did = fixture.store.readRecords('ai_signals')[id]?.did;
    }
    assert.ok(['read', 'finished'].includes(did), `the signal is ${JSON.stringify(fixture.store.readRecords('ai_signals')[id])}`);
    const ranges = await page.run(async () => {
      const { watchPage } = await import('/src/places/algorithm/visits.js');
      return ['post-words', 'x-post-text'].map((name) => {
        const root = document.createElement('div');
        root.style.cssText = 'position: fixed; inset: 0;';
        root.innerHTML = `<div class="detail-col"><section class="post-card"><div class="${name}">A few words about a kite.</div></section></div>`;
        document.body.append(root);
        const range = watchPage(root, () => false).seenRange();
        root.remove();
        return range?.end;
      });
    });
    assert.deepEqual(ranges, [1, 1]);
  } finally {
    await page.close();
  }
});

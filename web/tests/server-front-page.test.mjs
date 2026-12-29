import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CONFIG_FORMAT } from '../server/config.mjs';
import { allow, startFeature } from './server-door-helpers.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { choosePage, pickVaried } from '../server/modules/ai/front-page.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { composeLists } from '../server/modules/phone/snapshot.mjs';
import { JsonFile } from '../server/storage.mjs';
import { createServerAdapter, SERVER_API } from '../src/adapter/serverAdapter.js';
import { browserTimeZone, createStore } from '../src/state/store.js';
import { createOpenedSummaries } from '../src/ui/openedSummary.js';
import { handleKeydown } from '../src/ui/keyboard.js';
import { renderAppHtml } from '../src/ui/render.js';

const HOUR = 3_600_000;
/** Local time, because the daily limit follows the person's day. */
const NOON = new Date(2026, 11, 13, 12).getTime();
const CLAUDE = { type: 'cli', cli: 'claude', model: 'default' };
const LONG = 'A long enough paragraph about something that really happened in a town by the sea last week.';
const FEEDS = ['Busy', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta'].map((title) => ({ url: `https://${title.toLowerCase()}.example/feed`, title }));
const ok = { lastAttemptAt: NOON, lastSuccessAt: NOON, nextAttemptAt: NOON + 1, failures: 0, error: null };
const good = (items) => items.map(({ n }) => ({ n, importance: 50, summary: `Summary ${n}.` }));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = () => pause(60);
const started = [];
let serial = 0;

async function until(check, message = 'condition') {
  for (let i = 0; i < 600; i += 1) {
    if (await check()) return;
    await pause(5);
  }
  assert.fail(`Timed out: ${message}`);
}

const post = (feed, at, extra = {}) => {
  serial += 1;
  return { guid: `g${serial}`, url: `${new URL(feed.url).origin}/${serial}`, title: `N${serial}`, author: '', excerpt: LONG, body: `${LONG} Number ${serial}.`, publishedAt: at, ...extra };
};

/** The module with a fake model. `reply(items, request, callNumber)` returns the answer items. */
async function setUp(t, { ai = CLAUDE, reply = good, feeds = FEEDS, clock = { at: NOON }, options = {}, saved } = {}) {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-page-')));
  t.after(async () => {
    for (const running of started.splice(0)) await running.stop();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const config = { format: CONFIG_FORMAT, ai, interests: null, accounts: null, feeds };
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  const calls = [];
  let active = 0;
  const ask = async (request) => {
    const { items } = JSON.parse(request.prompt);
    calls.push(items.map(({ title }) => title));
    active += 1;
    assert.equal(active, 1, 'one request at a time');
    try {
      const stopped = new Promise((_, reject) => { request.signal.addEventListener('abort', () => reject(new AiError('stopped', 'Closing.'))); });
      stopped.catch(() => {});
      return { text: JSON.stringify({ items: await Promise.race([reply(items, request, calls.length), stopped]) }) };
    } finally {
      active -= 1;
    }
  };
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  const file = path.join(dataDir, 'modules', 'ai.json');
  if (saved) await fs.writeFile(file, JSON.stringify(saved));
  const start = async () => {
    const running = await startFeature(createAiModule({ askClaude: ask, askLocal: ask, tickMs: 5, quietMs: 0, minBatch: 1, settleMs: 0, ...options }), {
      dataDir, store, readConfig: async () => structuredClone(config), getFeeds: async () => feeds, now, settings: new JsonFile(file, { now }), onWarning() {},
    });
    started.push(running);
    const call = (route, body) => running.routes.find((entry) => `${entry.method} ${entry.path}` === route).handle({ body, by: 'person' }).then((result) => result.body);
    const items = () => running.decorate(store.listItems(feeds));
    return {
      ...running, items, call,
      page() {
        items();
        return running.status().frontPage;
      },
      titles(ids) {
        const byId = new Map(items().map((item) => [item.id, item.title]));
        return ids.map((id) => byId.get(id));
      },
      open: (id, viewer = 'tab-number-1') => call('POST /api/ai/summary', { id, viewer }),
    };
  };
  /** @param {number} feed */
  const publish = (feed, entries) => store.recordFetch(feeds[feed].url, entries, ok);
  const fill = async (count, at = clock.at) => {
    // The first feed publishes as much as all others together.
    const lists = feeds.map(() => []);
    for (let i = 0; i < count; i += 1) lists[i % 2 ? 1 + ((i >> 1) % (feeds.length - 1)) : 0].push(post(feeds[i % 2 ? 1 + ((i >> 1) % (feeds.length - 1)) : 0], at - i * 60_000));
    // The first fetch of a feed takes only its 25 latest entries.
    for (const [index, list] of lists.entries()) for (let i = 0; i < list.length; i += 20) await publish(index, list.slice(i, i + 20));
  };
  return { store, calls, config, clock, start, publish, fill, file };
}

// ---- Choosing ------------------------------------------------------------------------------------

const candidate = (id, extra = {}) => ({ id, title: id, kind: 'reading', source: 'a', rank: 0, publishedAt: NOON, sources: 1, isActive: true, isOpen: true, ...extra });

test('a busy site and a busy topic cannot fill the page', () => {
  const entries = [
    ...Array.from({ length: 80 }, (_, n) => candidate(`busy${n}`, { source: 'busy', rank: 40 - n / 10 })),
    ...Array.from({ length: 40 }, (_, n) => candidate(`s${n}`, { source: `s${n % 10}`, topic: n % 2 ? 'Tech' : 'Art', rank: 10 - n })),
  ];
  const page = choosePage(entries, NOON);
  const ids = [...page.top, ...page.more];
  assert.equal(ids.length, 15);
  assert.equal(page.top.length, 3);
  assert.ok(ids.filter((id) => id.startsWith('busy')).length <= 2);
  assert.equal(new Set(page.top.map((id) => entries.find((entry) => entry.id === id).source)).size, 3);

  // One source alone may fill its own page.
  assert.equal(pickVaried(entries.slice(0, 80), 15, NOON).length, 15);
});

test('signals without AI: several publishers, rare sources, topics, and appointments', () => {
  const plain = Array.from({ length: 6 }, (_, n) => candidate(`p${n}`, { rank: 20 - n }));
  const first = (extra) => choosePage([...plain, candidate('x', { source: 'b', rank: 0, ...extra })], NOON).top[0];
  assert.equal(first({}), 'p0');
  assert.equal(first({ sources: 3 }), 'x');
  assert.equal(first({ isWanted: true }), 'x');
  assert.equal(first({ kind: 'event', startsAt: NOON + 2 * HOUR, endsAt: NOON + 3 * HOUR }), 'x');
  const judged = choosePage(Array.from({ length: 12 }, (_, n) => candidate(`j${n}`, { source: `j${n}`, rank: 12 - n, score: n < 9 ? 85 : 20 })), NOON);
  assert.equal(judged.top.length, 5, 'never more than five matter now');
});

test('the page ends, later arrivals wait, and nothing passed over comes back by itself', async (t) => {
  const { store, start, fill, publish, clock } = await setUp(t, { ai: { type: 'none' } });
  await fill(128);
  let running = await start();
  const first = running.page();
  assert.equal(first.preparing, false);
  assert.equal(first.top.length + first.more.length, 15);
  assert.equal(running.items().length, 128, 'every item is still there');
  const sources = running.items().filter((item) => [...first.top, ...first.more].includes(item.id)).map((item) => item.sourceLabel);
  assert.ok(sources.filter((source) => source === 'Busy').length <= 2 && new Set(sources).size === 8, sources.join());

  await publish(1, [post(FEEDS[1], clock.at, { title: 'Later arrival' })]);
  assert.deepEqual(running.page(), { ...first, newCount: 1 });
  // A reload soon after keeps the page. So does another browser that asks with an old page.
  await running.call('POST /api/ai/front-page', { reason: 'open' });
  await running.call('POST /api/ai/front-page', { reason: 'new', from: 'other' });
  assert.equal(running.page().id, first.id);

  // Finish the whole page: it stays finished, also after a restart and for days without news.
  await store.applyChanges({ changes: [...first.top, ...first.more].map((id) => ({ id, status: 'done' })) });
  await running.call('POST /api/ai/front-page', { reason: 'new', from: first.id });
  const second = running.page();
  assert.deepEqual(running.titles([...second.top, ...second.more]), ['Later arrival']);
  await store.applyChanges({ changes: [{ id: second.top[0], status: 'done' }] });
  await running.stop();
  running = await start();
  clock.at += 5 * HOUR;
  await running.call('POST /api/ai/front-page', { reason: 'open' });
  assert.equal(running.page().id, second.id);
  assert.equal(running.page().newCount, 0);

  // Opening it again later shows what arrived, without asking.
  await publish(2, [post(FEEDS[2], clock.at, { title: 'Next morning' })]);
  await running.call('POST /api/ai/front-page', { reason: 'open' });
  assert.deepEqual(running.titles(running.page().top), ['Next morning']);
  for (const bad of [null, {}, { reason: 'x' }]) await assert.rejects(running.call('POST /api/ai/front-page', bad), { code: 'invalid_request' });
});

test('the first page waits for the feeds, and stops changing once the person starts', async (t) => {
  const { store, start, publish, clock } = await setUp(t, { ai: { type: 'none' }, options: { settleMs: 3000 } });
  const running = await start();
  await publish(0, [post(FEEDS[0], NOON)]);
  clock.at += 5000;
  assert.equal(running.page().preparing, true, 'other feeds have not answered yet');
  await publish(1, [post(FEEDS[1], NOON)]);
  assert.equal(running.page().top.length, 2);
  await store.applyChanges({ changes: [{ id: running.page().top[0], read: true }] });
  const held = running.page();
  assert.equal(held.preparing, false);
  await publish(2, [post(FEEDS[2], NOON)]);
  assert.deepEqual([running.page().id, running.page().newCount], [held.id, 1]);
});

test('a topic set in Today brings matching items onto the page', async (t) => {
  const { start, fill, publish, store } = await setUp(t, { ai: { type: 'none' } });
  await publish(3, [post(FEEDS[3], NOON - 90 * HOUR, { title: 'A harpsichord workshop' })]);
  await fill(60);
  const running = await start();
  const has = () => running.titles([...running.page().top, ...running.page().more]).includes('A harpsichord workshop');
  assert.equal(has(), false);
  const before = running.page();
  store.events.emit('topics-changed', { by: 'person', interests: ['nothing like this'], less: [] });
  assert.equal(running.page().hasTopics, false, 'nothing to offer');
  store.events.emit('topics-changed', { by: 'person', interests: ['harpsichord'], less: [] });
  assert.deepEqual([running.page().id, running.page().hasTopics, has()], [before.id, true, false], 'an agent changed the topics, so it waits');
  await running.call('POST /api/ai/front-page', { reason: 'topics' });
  assert.deepEqual([running.page().hasTopics, has()], [false, true]);
  const { id } = running.page();
  await running.call('POST /api/ai/front-page', { reason: 'topics' });
  assert.equal(running.page().id, id, 'the same topics choose nothing new');
});

test('what the person wants less of leaves the page, is never read in the background, and can be summarised on opening', async (t) => {
  const { start, fill, publish, store, calls } = await setUp(t);
  await publish(0, [post(FEEDS[0], NOON, { title: 'Football tonight' })]);
  await fill(20);
  const running = await start();
  store.events.emit('topics-changed', { by: 'person', interests: ['football'], less: ['football'] });
  const onPage = () => Object.values(running.page()).flat();
  const idOf = (title) => running.items().find((item) => item.title === title).id;
  assert.equal(onPage().includes(idOf('Football tonight')), false, 'less wins over more');
  await until(() => calls.flat().length >= 15);
  await publish(1, [post(FEEDS[1], NOON, { title: 'Football again' })]);
  assert.equal(running.page().newCount, 0, 'it is not announced either');
  await settle();
  assert.equal(calls.flat().some((title) => /Football/.test(title)), false);
  const { top, more } = running.page();
  assert.deepEqual(running.items().filter(({ pagePlace }) => pagePlace !== undefined).sort((a, b) => a.pagePlace - b.pagePlace).map(({ id }) => id), [...top, ...more]);

  await running.open(idOf('Football again'));
  await until(() => calls.flat().includes('Football again'));

  const gone = running.page().top[0];
  store.events.emit('topics-changed', { by: 'person', interests: [], less: running.titles([gone]) });
  assert.equal(onPage().includes(gone), false, 'a page that was already chosen follows at once');
  assert.equal(running.items().find(({ id }) => id === gone).pagePlace, undefined);
});

test("the phone's Brief picks are the first unread items of the front page", async (t) => {
  const { start, fill, store } = await setUp(t, { ai: { type: 'none' } });
  await fill(60);
  const running = await start();
  const { top, more } = running.page();
  const picks = () => composeLists(running.items(), { phoneID: (id) => id, bodyOf: () => '' });
  assert.deepEqual(picks().picks, [...top, ...more].slice(0, 3));
  const forYou = picks().items.filter(({ shelf }) => shelf === 'forYou').map(({ id }) => id);
  assert.deepEqual(forYou.slice(0, 15), [...top, ...more]);
  assert.equal(new Set(forYou).size, 30, 'and then the rest of the list');
  await store.applyChanges({ changes: [{ id: top[0], status: 'done' }] });
  assert.deepEqual(picks().picks, [...top, ...more].slice(1, 4));
});

// ---- How AI is used --------------------------------------------------------------------------------

test('background work reads what the front page needs, never the whole feed, and offers the sorted page', async (t) => {
  const { calls, start, fill } = await setUp(t, {
    reply: (items) => items.map(({ n, title }) => ({ n, importance: Number(title.slice(1)) % 7 === 0 ? 90 : 45, summary: `About ${title}.` })),
  });
  await fill(128);
  const running = await start();
  const first = running.page();
  await until(() => running.status().state === 'ready' && running.status().waiting === 0 && calls.length > 1);
  await settle();
  const read = calls.flat();
  assert.ok(read.length >= 15 && read.length <= 80 && read.length < 128, `${read.length} of 128`);
  assert.ok(calls.every((batch) => batch.length <= 8), 'batches of at most 8');
  assert.equal(new Set(read).size, read.length);
  for (const title of running.titles([...first.top, ...first.more])) assert.ok(read.includes(title), 'the whole page has summaries');
  assert.deepEqual([...running.page().top, ...running.page().more], [...first.top, ...first.more], 'the page did not move');
  assert.equal(running.page().hasSorted, true);
  await running.call('POST /api/ai/front-page', { reason: 'new', from: first.id });
  const sorted = running.page();
  assert.notEqual(sorted.id, first.id);
  const known = running.titles(sorted.top).map((title) => Number(title.slice(1)) % 7 === 0);
  assert.ok(known.includes(true) && !first.top.every((id) => sorted.top.includes(id)), 'what the AI found important is at the top');
  assert.equal(sorted.hasSorted, false);
});

test('part of the daily limit is kept for what arrives later in the day', async (t) => {
  const clock = { at: new Date(2026, 11, 13, 7).getTime() };
  const { calls, start, fill, publish, store } = await setUp(t, {
    clock,
    saved: { format: 'counterphase-ai-1', usageLevel: { version: 1, preset: 'custom', limit: 8 } },
  });
  await fill(128);
  const running = await start();
  await until(() => calls.length >= 6 && running.status().state === 'ready' && running.status().waiting === 0);
  await settle();
  assert.equal(calls.length, 6, `${calls.length} calls at seven in the morning (4 fresh + 2 catch-up, 2 fresh kept)`);
  assert.ok(calls.every((batch) => batch.length <= 8), 'batches of at most 8');
  assert.equal(running.status().state, 'ready');
  const morningShares = store.aiAttempts.usedByShare(new Date(clock.at).toLocaleDateString('en-CA'));
  assert.deepEqual(morningShares, { automatic: 6, fresh: 4, catchUp: 2, direct: 0 });
  clock.at += 13 * HOUR;
  await publish(4, [post(FEEDS[4], clock.at, { title: 'Evening news' })]);
  await until(() => calls.flat().includes('Evening news'));
  clock.at += 2 * HOUR;
  for (let f = 1; f < FEEDS.length; f += 1) {
    await publish(f, [post(FEEDS[f], clock.at, { title: `Late ${f}a` }), post(FEEDS[f], clock.at - 1000, { title: `Late ${f}b` })]);
  }
  await until(() => running.status().state === 'limit');
  assert.equal(calls.length, 8);
});

test('"Only when I open something" and "Off" hold, and earlier settings keep working', async (t) => {
  const { calls, start, fill, store } = await setUp(t, { saved: { format: 'counterphase-ai-1', enabled: false, dailyItems: 120 } });
  await fill(20);
  const running = await start();
  const { id } = running.items().at(-1);
  await settle();
  assert.deepEqual([running.status().mode, running.status().dailyItems, running.status().dailyOpened], ['off', 120, 100]);
  assert.equal((await running.open(id)).state, 'off');
  await running.call('POST /api/ai/settings', { mode: 'open' });
  await settle();
  assert.equal(calls.length, 0);
  assert.equal((await running.open(id)).state, 'waiting');
  await until(() => calls.length === 1 && running.status().state === 'ready');
  assert.equal((await running.open(id)).state, 'done');
  assert.equal(running.items().find((item) => item.id === id).summaryBy, 'Claude Code');
  await settle();
  assert.deepEqual([calls.length, running.status().usedToday, running.status().openedToday], [1, 0, 1]);
  assert.equal(store.readRecords('ai_state').settings.mode, 'open');

  const older = await setUp(t, { saved: { format: 'counterphase-ai-1', enabled: true, dailyItems: 20, usage: { day: '', items: 0, calls: 0 } } });
  assert.deepEqual([(await older.start()).status().mode], ['background']);
});

test('opening works when the background limit is reached, up to its own cap', async (t) => {
  const { calls, start, fill } = await setUp(t, {
    clock: { at: new Date(2026, 11, 13, 21).getTime() },
    saved: { format: 'counterphase-ai-1', usageLevel: { version: 1, preset: 'custom', limit: 2 }, dailyOpened: 2 },
  });
  await fill(40);
  const running = await start();
  await until(() => running.status().state === 'limit');
  assert.match(running.status().message, /Today’s limit for automatic requests has been reached/);
  const backgroundRead = running.status().usedToday;
  assert.equal(calls.length, 2);
  assert.ok(calls.every((batch) => batch.length <= 8));
  const rest = running.items().filter((item) => !item.summaryBy).map((item) => item.id);
  for (const id of rest.slice(0, 2)) {
    await running.open(id);
    await until(async () => (await running.open(id)).state === 'done');
  }
  const capped = await running.open(rest[2]);
  assert.equal(capped.state, 'limit');
  assert.match(capped.message, /Today's 2 summaries for opened items are used/);
  assert.deepEqual([running.status().usedToday, running.status().openedToday, calls.flat().length], [backgroundRead, 2, backgroundRead + 2]);
  assert.equal((await running.open(rest[0])).state, 'done', 'what was made stays available');
});

test('two tabs, a restart and a running background call make one summary', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { calls, start, fill } = await setUp(t, { reply: async (items) => { await gate; return good(items); } });
  await fill(30);
  let running = await start();
  await running.call('POST /api/ai/settings', { mode: 'open' });
  const id = running.items().at(-1).id;
  const states = await Promise.all([running.open(id, 'first-tab'), running.open(id, 'second-tab')]);
  assert.deepEqual(states.map(({ state }) => state), ['waiting', 'waiting']);
  await until(() => calls.length === 1);
  assert.equal((await running.open(id, 'second-tab')).state, 'working');
  release();
  await until(async () => (await running.open(id, 'second-tab')).state === 'done');
  await settle();
  await running.stop();
  running = await start();
  assert.equal((await running.open(id)).state, 'done');
  await settle();
  assert.equal(calls.length, 1);
});

test('opened items go before background work, and a question the person left is dropped', async (t) => {
  const gates = [];
  const { calls, clock, start, fill } = await setUp(t, { reply: (items) => new Promise((resolve) => gates.push(() => resolve(good(items)))) });
  await fill(60);
  const running = await start();
  await until(() => gates.length === 1);
  const unread = running.items().filter((item) => !calls.flat().includes(item.title)).slice(-4);
  const [left, replaced, closed, wanted] = unread;
  await running.open(left.id, 'tab-left-it');
  await running.open(null, 'tab-left-it');
  await running.open(closed.id, 'tab-was-closed');
  clock.at += 16_000;
  await running.open(replaced.id);
  await running.open(wanted.id);
  gates[0]();
  await until(() => gates.length === 2);
  assert.deepEqual(calls[1], [wanted.title]);
  gates[1]();
  await until(() => gates.length === 3);
  assert.ok(calls[2].length > 1, 'background work continues');
  assert.deepEqual(calls.filter((titles) => titles.length === 1), [[wanted.title]], 'nothing else was asked on its own');
  gates[2]();
  await running.call('POST /api/ai/settings', { mode: 'off' });
  // A call that was already paid for is saved.
  await until(() => running.status().state === 'off' && running.items().filter((item) => item.summaryBy).length >= calls.flat().length - 1);
  for (const gate of gates) gate();
});

test('mail, events and notes are refused on the server, also on opening', async (t) => {
  const { store, calls, start } = await setUp(t);
  await store.upsertItems('mail:work', [{ externalId: '1', kind: 'mail', sourceLabel: 'Work', title: 'Secret mail', body: LONG, publishedAt: NOON }]);
  await store.upsertItems('calendar:home', [{ externalId: '1', kind: 'event', sourceLabel: 'Home', title: 'Secret event', body: LONG, publishedAt: NOON, extra: { startsAt: NOON + HOUR, endsAt: NOON + 2 * HOUR } }]);
  await store.applyChanges({ notes: [{ id: 'note-local-1', title: 'Secret note', body: LONG, status: 'active' }] });
  const running = await start();
  assert.equal(running.items().length, 3);
  await allow(store, 'mail:work', 'calendar:home');
  for (const { id } of running.items()) await assert.rejects(running.open(id), { code: 'invalid_request' });
  await assert.rejects(running.open('feed-000000000000000000000000'), { code: 'not_found' });
  for (const body of [null, {}, { id: 'x' }, { id: 'x', viewer: '../x' }]) await assert.rejects(running.call('POST /api/ai/summary', body), { code: 'invalid_request' });
  await settle();
  assert.equal(calls.length, 0);
  // Events can still be on the page; mail stays out of the front page.
  assert.deepEqual(running.titles(running.page().top), ['Secret event']);
});

test('mail never enters the front page or gets pagePlace, even when saved from an earlier page', async (t) => {
  const { store, start, publish } = await setUp(t, { ai: { type: 'none' } });
  await publish(0, [
    post(FEEDS[0], NOON - 2 * HOUR, { title: 'Tidal turbines in winter' }),
    post(FEEDS[0], NOON - 3 * HOUR, { kind: 'video', title: 'Restoring 70mm film' }),
    post(FEEDS[0], NOON - 4 * HOUR, { kind: 'podcast', title: 'Concert hall acoustics' }),
    post(FEEDS[0], NOON - 5 * HOUR, { kind: 'social', title: 'Field notes from Orkney' }),
  ]);
  await store.upsertItems('mail:personal', [
    { externalId: 'm-reply', kind: 'mail', sourceLabel: 'Personal', author: 'Nadia Khan <nadia@example.com>', title: 'Can you confirm Thursday?', body: LONG, publishedAt: NOON - 60_000 },
    { externalId: 'm-self', kind: 'mail', sourceLabel: 'Personal', author: 'Alex Mercer <alex@example.com>', title: 'Note to self: renew card', body: LONG, publishedAt: NOON - 120_000 },
    { externalId: 'm-shop', kind: 'mail', sourceLabel: 'Northfield Hardware', author: 'Northfield <service@shop.example.com>', title: 'Service notice for your order', body: LONG, publishedAt: NOON - 180_000 },
    { externalId: 'm-news', kind: 'mail', sourceLabel: 'Harbour Hotels', author: 'Harbour Hotels <news@hotels.example.com>', title: 'Harbour Hotels newsletter', body: LONG, publishedAt: NOON - 240_000 },
  ]);
  await allow(store, 'mail:personal');
  const running = await start();
  const page = running.page();
  const onPage = [...page.top, ...page.more];
  const byId = new Map(running.items().map((item) => [item.id, item]));
  assert.equal(onPage.length, 4);
  assert.ok(onPage.every((id) => ['reading', 'video', 'podcast', 'social'].includes(byId.get(id).kind)));
  assert.deepEqual(running.items().filter((item) => item.kind === 'mail' && item.pagePlace !== undefined), []);

  // A previously saved front page that still lists a mail ID drops it from the view.
  const mailId = running.items().find((item) => item.kind === 'mail').id;
  const saved = { format: 'counterphase-ai-1', page: { id: 'old', at: NOON, top: [mailId, onPage[0]], more: [onPage[1]], topics: [], less: [], frozen: {}, held: {}, pool: [mailId, ...onPage], isSorted: true } };
  const second = await setUp(t, { ai: { type: 'none' }, saved });
  await second.publish(0, [post(FEEDS[0], NOON - 2 * HOUR, { title: 'Fresh article' })]);
  await second.store.upsertItems('mail:personal', [{ externalId: 'm-old', kind: 'mail', sourceLabel: 'Personal', author: 'Offers <offers@travel.example.com>', title: 'Spring rail offer', body: LONG, publishedAt: NOON }]);
  await allow(second.store, 'mail:personal');
  const running2 = await second.start();
  const oldMail = running2.items().find((item) => item.kind === 'mail');
  assert.equal(oldMail.pagePlace, undefined);
  assert.ok(![...running2.page().top, ...running2.page().more].includes(oldMail.id));
});

test('an unusable answer, a headline and a pause are said and never repeated', async (t) => {
  let reply = () => [];
  const { calls, clock, start, publish } = await setUp(t, { saved: { format: 'counterphase-ai-1', mode: 'open' }, reply: (items) => reply(items) });
  await publish(0, [post(FEEDS[0], NOON), post(FEEDS[0], NOON - 1), post(FEEDS[0], NOON - 2, { excerpt: '', body: 'Short.' })]);
  const running = await start();
  const [a, b, headline] = running.items().map((item) => item.id);
  assert.equal((await running.open(headline)).state, 'none');
  await running.open(a);
  await until(async () => (await running.open(a)).state === 'none');
  assert.deepEqual(await running.open(b), { ok: true, state: 'paused', message: 'Summaries are paused for now.' });
  clock.at += HOUR;
  reply = () => { throw new AiError('attention', 'Claude Code is not signed in.'); };
  await running.open(b);
  await until(() => running.status().state === 'attention');
  assert.equal((await running.open(b)).message, 'Claude Code is not signed in.');
  assert.equal(running.status().openedToday, 1, 'the refused call was not counted');
  await settle();
  assert.equal(calls.length, 2);
});

// ---- The page in the browser --------------------------------------------------------------------------

const clientItem = (id, extra = {}) => ({
  id, kind: 'reading', sourceLabel: 'S', author: 'A', avatarInitials: 'A', avatarTone: 'teal', title: `Title ${id}`, gist: 'Excerpt', body: LONG, timestampLabel: 'now',
  sortOrder: Number(id.slice(1)) || 0, priority: 'normal', status: 'active', saved: false, pinned: false, read: false, userNote: '', chips: [], ...extra,
});

async function openClient(count, ai = {}) {
  const server = {
    revision: 1, requests: [],
    items: Array.from({ length: count }, (_, n) => clientItem(`i${n}`)),
    ai: {
      state: 'ready', mode: 'background', label: 'Claude Code', message: '',
      frontPage: { id: 'one', preparing: false, top: ['i0', 'i1', 'i2'].slice(0, count), more: Array.from({ length: Math.max(0, Math.min(12, count - 3)) }, (_, n) => `i${n + 3}`), newCount: 0, hasSorted: false },
      ...ai,
    },
  };
  const fetchFn = async (pathname, options) => {
    const body = options.body && JSON.parse(options.body);
    if (body) server.requests.push([pathname, body]);
    if (pathname === '/api/ai/front-page') server.onRenew?.();
    if (pathname === SERVER_API.refresh) await server.onRefresh?.();
    for (const change of body?.changes || []) Object.assign(server.items.find((item) => item.id === change.id), change);
    return new Response(JSON.stringify(pathname === SERVER_API.items
      ? { format: 'counterphase-server-snapshot-1', checks: server.checks, revision: `r${server.revision}`, atAGlance: '', refreshing: Boolean(server.refreshing), modules: { ai: server.ai, brief: server.brief }, items: server.items }
      : { ok: true, id: server.ai.frontPage?.id }));
  };
  const store = createStore(createServerAdapter({ token: 't', fetchFn }), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  // These tests are about the whole page. How much of it a person sees is in brief.test.mjs.
  store.setDensity('brief', 'more');
  return { server, store, html: () => renderAppHtml(store.getState()) };
}

test('the end of the page says when the sources were checked, also while something is wrong', async () => {
  const { server, store, html } = await openClient(2);
  assert.doesNotMatch(html(), /id="checked"/, 'without sources there is nothing to say');
  for (const [state, text] of [['failed', /could not be checked: A &amp; B\./], ['outdated', /could not be checked/], ['waiting', /waits for its first check/], ['ok', /Checked 1 source at/]]) {
    server.checks = [{ id: 'a', title: 'A & B', type: 'feed', state, checkedAt: NOON, succeededAt: NOON }];
    server.revision += 1;
    await store.syncServer();
    assert.match(html(), /That's it for now/);
    assert.match(html().split('id="checked"')[1].split('</p>')[0], text);
  }
});
const shown = (html) => (html.match(/id="item-/g) || []).length;

test('Today shows a short page with an end, and everything else stays in reach', async () => {
  for (const count of [5, 40, 300]) {
    const { store, html } = await openClient(count);
    const size = Math.min(15, count);
    assert.equal(shown(html()), size);
    assert.match(html(), /That's it for now/);
    assert.ok(html().includes(`${size} items on this page.`));
    assert.equal(html().includes('Show everything else'), count > 15);
    assert.equal(store.getState().counts.today, size);
    assert.equal(store.getState().counts.reading, count);
    if (count === 5) continue;

    // The keyboard stops at the end and can go on.
    const press = (key) => handleKeydown({ key, preventDefault() {} }, store);
    for (let i = 0; i < count + 5; i += 1) press('j');
    assert.equal(store.getState().selectedId, 'i14');
    press('a');
    assert.equal(shown(html()), count);
    for (let i = 0; i < count; i += 1) press('j');
    assert.equal(store.getState().selectedId, `i${count - 1}`);
    press('a');
    assert.equal(store.getState().selectedId, `i${count - 1}`, 'what is open stays open');

    store.setQuery(`Title i${count - 1}`);
    assert.equal(shown(html()), 1, 'search looks at everything');
    store.setQuery('');
    store.setStatusFilter('all');
    assert.equal(shown(html()), count);
    store.setStatusFilter('active');
    store.setSection('reading');
    assert.equal(shown(html()), count);
  }
});

test('finishing the page says so and does not refill it, and new items wait behind one button', async () => {
  const { server, store, html } = await openClient(40);
  assert.doesNotMatch(html(), /Matters now/, 'no claim without an AI that judged');
  server.items.push(clientItem('i90', { title: 'Fresh <b>' }));
  server.ai = { ...server.ai, frontPage: { ...server.ai.frontPage, newCount: 1 } };
  server.revision += 1;
  await store.syncServer();
  assert.equal(shown(html()), 15);
  assert.match(html(), /id="next-page"[\s\S]{0,80}1 new/);
  store.selectItem('i4');
  store.toggleDone();
  assert.equal(store.getState().selectedId, 'i5', 'the next one follows');
  store.undo();
  for (const id of [...server.ai.frontPage.top, ...server.ai.frontPage.more]) store.toggleDone(id);
  assert.equal(shown(html()), 0);
  assert.match(html(), /You finished all 15 items on this page/);
  assert.equal(store.getState().counts.today, 0);
  store.undo();
  assert.equal(shown(html()), 1);
  assert.match(html(), /1 item left, 14 finished/);

  server.onRenew = () => { server.ai = { ...server.ai, frontPage: { id: 'two', preparing: false, top: ['i90'], more: [], newCount: 0, hasSorted: false } }; };
  assert.equal(await store.showNextPage(), true);
  assert.deepEqual(server.requests.find(([pathname]) => pathname === '/api/ai/front-page'), ['/api/ai/front-page', { reason: 'new', from: 'one', timeZone: browserTimeZone() }]);
  assert.equal(shown(html()), 1);
  assert.ok(html().includes('Fresh &lt;b&gt;') && !html().includes('id="next-page"'));

  // Another browser takes the next page. This one does not move.
  server.ai = { ...server.ai, frontPage: { id: 'three', preparing: false, top: ['i20'], more: ['i21'], newCount: 0, hasSorted: false } };
  server.revision += 1;
  await store.syncServer();
  assert.equal(store.getState().frontPage.id, 'two');
  assert.match(html(), /2 new/);
});

test('limits stay off the page, and only something to do is shown there', async () => {
  for (const [state, isShown] of [['limit', false], ['paused', false], ['working', false], ['ready', false], ['attention', true]]) {
    const { html } = await openClient(5, { state, message: 'SAY THIS' });
    assert.equal(html().includes('SAY THIS'), isShown, state);
  }
});

test('opening asks once after a short stay, and moving quickly asks nothing', async () => {
  const { server, store, html } = await openClient(20);
  const asked = [];
  let answer = { state: 'waiting' };
  let narrow = false;
  let refreshed = 0;
  const stop = createOpenedSummaries({
    store, stayMs: 25, repeatMs: 10, viewer: 'tab-number-1', isNarrow: () => narrow,
    call: async (pathname, { id }) => { asked.push(id); return answer; },
    refresh: async () => {
      refreshed += 1;
      Object.assign(server.items.find((item) => item.id === 'i5'), { gist: 'The summary.', summaryBy: 'Claude Code' });
      server.revision += 1;
      await store.syncServer();
    },
  });
  store.toggleRest(true);
  await pause(50);
  assert.deepEqual(asked, [], 'the item that is selected by itself was not opened');
  for (let i = 0; i < 5; i += 1) store.moveSelection(1);
  assert.equal(store.getState().selectedId, 'i5');
  assert.match(html(), /voice-box has-place[\s\S]*Summarising…/, 'the space is there from the start');
  await until(() => asked.length >= 3);
  assert.deepEqual([...new Set(asked)], ['i5']);
  answer = { state: 'done' };
  await until(() => refreshed === 1);
  assert.match(html(), /voice-box has-place[\s\S]*The summary\./);
  const count = asked.length;
  await pause(40);
  assert.equal(asked.length, count, 'nothing more to ask');

  answer = { state: 'limit', message: 'Used <up>.' };
  store.selectItem('i6');
  await until(() => asked.at(-1) === 'i6');
  await until(() => html().includes('Used &lt;up&gt;.'));
  assert.match(html(), /voice-wait[\s\S]{0,200}data-action="open-ai"/);
  answer = { state: 'waiting' };
  store.selectItem('i7');
  await until(() => asked.at(-1) === 'i7');
  store.selectItem('i8');
  await until(() => asked.includes(null));
  // On a phone an item is open only when it fills the screen.
  store.selectItem('i7');
  narrow = true;
  store.selectItem('i9');
  const before = asked.filter(Boolean).length;
  await pause(50);
  assert.equal(asked.filter(Boolean).length, before);
  store.openMobileDetail();
  await until(() => asked.at(-1) === 'i9');
  stop();
  store.selectItem('i1');
});

test('on the open page a change by an agent is marked and stays in place, and one through Ask takes over', async () => {
  const { server, store, html } = await openClient(20);
  const sync = async () => {
    server.revision += 1;
    await store.syncServer();
  };
  const places = () => Object.fromEntries(Object.entries(store.getState().page.groups).map(([name, items]) => [name, items.map(({ id }) => id)]));
  const before = places();
  Object.assign(server.items[1], { status: 'done', pageView: { status: 'active' } });
  Object.assign(server.items[4], { pinned: true, pageView: { pinned: false } });
  Object.assign(server.items[18], { pinned: true, pageView: { pinned: false } });
  await sync();
  assert.deepEqual(places(), before);
  assert.deepEqual([store.getState().page.left, store.getState().page.finished], [14, 1]);
  assert.match(html(), /is-done/);

  // What the person does themselves shows at once.
  store.togglePin('i4');
  assert.deepEqual(places().pinned, []);
  store.togglePin('i4');
  assert.deepEqual(places().pinned, ['i4']);
  store.toggleDone('i1');
  store.toggleDone('i1');
  assert.ok(!places().top.includes('i1'));

  server.ai.frontPage = { ...server.ai.frontPage, id: 'two', top: ['i18'], more: ['i19'] };
  await sync();
  assert.equal(store.getState().frontPage.id, 'one', 'another browser asked for that one');
  server.ai.frontPage = { ...server.ai.frontPage, id: 'three', replaces: ['one', 'two'] };
  await sync();
  assert.equal(store.getState().frontPage.id, 'three');
});

test('a tab that someone returns to shows what the server answers', async () => {
  const { server, store } = await openClient(20);
  server.onRenew = () => {
    server.ai.frontPage = { ...server.ai.frontPage, id: 'two', top: ['i18'], more: ['i19'] };
    server.revision += 1;
  };
  await store.returnToPage();
  assert.deepEqual(server.requests.at(-1), ['/api/ai/front-page', { reason: 'return', from: 'one', timeZone: browserTimeZone() }]);
  assert.equal(store.getState().frontPage.id, 'two');
});

test('the Brief indicator waits for sustained preparation and clears when work ends', async () => {
  const { server, store, html } = await openClient(4);
  const sync = async () => { server.revision++; await store.syncServer(); };
  const activity = () => html().includes('class="brief-activity"');
  await sync();
  assert.equal(activity(), false);
  server.ai.frontPage.renewing = true;
  await sync();
  assert.equal(activity(), false);
  server.ai.frontPage.renewing = false;
  await sync();
  await pause(400);
  assert.equal(activity(), false, 'quick refresh does not flash');

  server.ai.frontPage.renewing = true;
  await sync();
  await until(activity);
  assert.match(html(), /Refreshing your Brief…/);
  server.ai.frontPage.renewing = false;
  await sync();
  assert.equal(activity(), false);

  server.ai.frontPage = { ...server.ai.frontPage, id: 'one', preparing: true };
  await sync();
  await until(activity);
  assert.match(html(), /Preparing your Brief…/);
  server.ai.frontPage.preparing = false;
  await sync();
  assert.equal(activity(), false);
});

test('a manual Brief refresh shows activity and an unrelated feed poll does not', async () => {
  const { server, store, html } = await openClient(4);
  const sync = async () => { server.revision++; await store.syncServer(); };
  const activity = () => html().includes('class="brief-activity"');
  server.refreshing = true;
  await sync();
  await pause(400);
  assert.equal(activity(), false);

  const held = server.ai.frontPage;
  server.ai.frontPage = null;
  server.brief = { isFirstBrief: true };
  await sync();
  await until(activity);
  assert.match(html(), /Preparing your Brief…/);
  server.refreshing = false;
  server.ai.frontPage = held;
  server.brief = null;
  await sync();
  assert.equal(activity(), false);

  server.refreshing = true;
  const pending = Promise.withResolvers();
  server.onRefresh = () => pending.promise;
  const refresh = store.syncServer({ requestRefresh: true, manualBriefRefresh: true });
  try {
    await until(activity);
    assert.match(html(), /Refreshing your Brief…/);
  } finally {
    pending.resolve();
    await refresh;
  }
  assert.equal(activity(), true, 'the server is still fetching');
  server.refreshing = false;
  await sync();
  assert.equal(activity(), false);

  const failing = Promise.withResolvers();
  server.onRefresh = () => failing.promise;
  const failure = store.syncServer({ requestRefresh: true, manualBriefRefresh: true });
  try {
    await until(activity);
  } finally {
    failing.reject(new Error('Failed to refresh'));
    await failure;
  }
  assert.equal(activity(), false);
});

test('returning after a long absence reports only dispatched Brief curation', async (t) => {
  const dispatched = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const { clock, start, fill, publish } = await setUp(t, {
    options: { quietMs: 48 * HOUR },
    async reply(items, { schema }) {
      if (!schema?.properties?.top) return good(items);
      dispatched.resolve();
      await finish.promise;
      throw new AiError('temporary', 'The model stopped.');
    },
  });
  t.after(() => finish.resolve());
  await fill(32);
  const running = await start();
  const first = running.page();
  assert.equal(first.preparing, false);
  assert.equal(first.renewing, undefined);
  await running.call('POST /api/ai/front-page', { reason: 'return', from: first.id });
  assert.equal(running.page().renewing, undefined, 'a short return keeps the page idle');

  clock.at += 13 * HOUR;
  await publish(1, [post(FEEDS[1], clock.at, { title: 'New story' })]);
  const renewing = running.call('POST /api/ai/front-page', { reason: 'return', from: first.id });
  try {
    await until(() => running.page().renewing, 'dispatched curation');
    await dispatched.promise;
    assert.equal(running.page().id, first.id);
  } finally {
    finish.resolve();
    await renewing;
  }
  assert.equal(running.page().renewing, undefined);
  assert.notEqual(running.page().id, first.id, 'local selection finishes after the model fails');
});

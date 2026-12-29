/** Learning from visits: what the browser measures, what the server makes of it, and that it stays private. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { run as showLearning } from '../server/commands/learning.mjs';
import { exportData } from '../server/commands/export.mjs';
import { readRunningServer } from '../server/commands/running-server.mjs';
import { AGENT_HEADER } from '../server/live-server.mjs';
import { approveAgent, registerKeeper } from './approved-agent.mjs';
import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { allow, startFeature } from './server-door-helpers.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { algorithm, parseAlgorithm } from '../server/modules/ai/algorithm.mjs';
import { pickChecks } from '../server/modules/ai/daily-check.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { addVisit, judgeVisit, learn } from '../server/modules/ai/learning.mjs';
import { evaluateMissed } from '../server/modules/brief/missed-engine.mjs';
import { startServer } from '../server/run-server.mjs';
import { JsonFile } from '../server/storage.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { renderAiSettings } from '../src/ui/aiSettings.js';
import { createVisits } from '../src/ui/visits.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = new Date(2026, 11, 13, 12).getTime();
const ALPHA = { url: 'https://a.example/feed', title: 'Alpha', topic: 'Design' };
const BETA = { url: 'https://b.example/feed', title: 'Beta' };
const words = (count) => 'word '.repeat(count).trim();
const ok = { lastAttemptAt: T0, lastSuccessAt: T0, nextAttemptAt: T0 + 1, failures: 0, error: null };
const NAMES = ['amber', 'birch', 'cedar', 'dune', 'ember', 'fjord', 'grove', 'heron', 'inlet', 'jetty', 'knoll', 'lagoon'];
const entry = (feed, n, extra = {}) => ({
  guid: `g${n}`, url: `${new URL(feed.url).origin}/${n}`, title: `${NAMES[n % 12]} ${feed.title}${n}`, author: '', excerpt: '', body: words(460), publishedAt: T0 - n * HOUR, ...extra,
});
const entries = (feed, count, extra) => Array.from({ length: count }, (_, n) => entry(feed, n, extra));

async function tempDir(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-learn-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

async function setUp(t, { feeds = [ALPHA, BETA], clock = { at: T0 } } = {}) {
  const dataDir = await tempDir(t);
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  const config = { format: CONFIG_FORMAT, ai: { type: 'none' }, interests: null, accounts: null, feeds };
  const open = [];
  t.after(async () => {
    for (const running of open) await running.stop();
    await store.close();
  });
  const start = async () => {
    const running = await startFeature(createAiModule({ tickMs: 5, settleMs: 0, progressFlushMs: 0 }), {
      dataDir, store, readConfig: async () => config, getFeeds: async () => [...feeds], now, settings: new JsonFile(path.join(dataDir, 'ai.json')), onWarning: assert.fail,
    });
    open.push(running);
    const call = (route, body, by = 'person') => running.routes.find((one) => `${one.method} ${one.path}` === route).handle({ body, by }).then((result) => result.body);
    return {
      ...running, call,
      items: () => running.decorate(store.listItems(feeds)),
      learnt: async () => Object.fromEntries((await call('GET /api/ai/status')).learnt.map(({ name, text }) => [name, text.split('. ')[0]])),
      visit: (id, report = {}, by) => call('POST /api/ai/visit', { id, opened: true, original: false, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true, ...report }, by),
    };
  };
  const ids = (feed) => store.listItems(feeds).filter(({ sourceLabel }) => sourceLabel === feed.title).map(({ id }) => id);
  /** Signals as they are saved. */
  const signals = async (running) => {
    await running.stop();
    return store.readRecords('ai_signals');
  };
  return { dataDir, store, start, feeds, clock, ids, signals };
}

// ---- The weights ---------------------------------------------------------------------------------

test('the file with weights is complete, explained and checked', async () => {
  const text = await fs.readFile(new URL('../server/standard/algorithm.jsonc', import.meta.url), 'utf8');
  assert.deepEqual(parseAlgorithm(text), algorithm());
  for (const line of text.split('\n').filter((one) => /^\s+"\w+": -?[\d.]+/.test(one) && !one.includes('"counterphase"'))) assert.match(line, /\/\/ +\S.{10,}/, line.trim());
  assert.deepEqual(Object.values(algorithm().evidence), [6, -6, 3, 3, 2.5, 0, 1.5, 2, 2, 1, -0.3, -0.3, -0.5, -1], 'the trial values');

  const change = (from, to) => () => parseAlgorithm(text.replace(from, to));
  assert.throws(change('"opened": 0,', '"opened": "0",'), /"evidence.opened" must be a number from -10 to 10/);
  assert.throws(change('"halfLifeDays": 30', '"halfLifeDays": 0'), /habits.halfLifeDays/);
  assert.throws(change('"halfLifeDays"', '"halfLiveDays"'), /"habits.halfLiveDays" is not known/);
  assert.throws(change('"later": 1,', ''), /"evidence.later" must be/);
  assert.throws(change('"counterphase": 1', '"counterphase": 2'), /counterphase/);
  assert.throws(change('"visit": {', '"visits": {'), /"visits" is not known/);
  assert.throws(() => parseAlgorithm('{'), { code: 'invalid_algorithm' });
  assert.doesNotThrow(change('"idleSeconds"', '/* "x": 1 // */ "idleSeconds"'));
});

// ---- What a visit means ---------------------------------------------------------------------------

test('a visit is judged by Focus ratios, short-post expansion, teaser caps and playback ratios', () => {
  const judge = (report, item) => judgeVisit(addVisit(undefined, { opened: true, ...report }, item), item);
  const article = (count) => ({ kind: 'reading', body: words(count) });
  // Reading in Focus: 29/30/79/80% thresholds with corresponding text seen and end reached.
  assert.deepEqual(
    [0.29, 0.3, 0.79, 0.8].map((readRatio) => judge({ focus: true, fullText: true, readRatio, seenRatio: 1, endReached: true }, article(460))),
    ['glanced', 'read', 'read', 'finished'],
  );
  assert.equal(judge({ focus: true, fullText: true, readRatio: 0.9, seenRatio: 0.5, endReached: false }, article(460)), 'read', 'without the end it is not finished');
  assert.equal(judge({ focus: true, fullText: true, readRatio: 0.9, seenRatio: 0.25, endReached: false }, article(460)), 'glanced', 'time without seeing the text is not reading');
  assert.equal(judge({ focus: true, fullText: true, readRatio: 0.1, seenRatio: 1, endReached: true }, article(460)), 'glanced', 'scrolling to the end is not reading');
  assert.equal(judge({ readRatio: 1, seenRatio: 1, endReached: true }, article(460)), 'glanced', 'the pane alone earns nothing positive');
  assert.equal(judge({ left: true }, article(460)), 'left');
  assert.equal(judge({ left: true, original: true }, article(460)), 'glanced', 'it was read at the publisher, so not punished as left');

  // A teaser/excerpt cannot prove completion.
  for (const teaser of [article(20), { kind: 'reading', body: `${words(200)}…` }]) {
    assert.equal(judge({ focus: true, readRatio: 1, seenRatio: 1, endReached: true }, teaser), 'read');
  }
  assert.equal(judge({ focus: true, readRatio: 1, seenRatio: 1, endReached: true }, { kind: 'reading', body: '' }), 'glanced', 'empty teaser earns nothing');

  // Short posts need deliberate expansion plus time to read.
  const shortPost = { kind: 'social', body: words(25) };
  assert.equal(judge({ readRatio: 1, seenRatio: 1, endReached: true }, shortPost), 'glanced', 'pane alone earns nothing for a short post');
  assert.equal(judge({ expanded: true, readRatio: 0.29, seenRatio: 1, endReached: true }, shortPost), 'glanced');
  assert.equal(judge({ expanded: true, readRatio: 0.3, seenRatio: 1, endReached: true }, shortPost), 'read');
  assert.equal(judge({ expanded: true, readRatio: 0.8, seenRatio: 1, endReached: true }, shortPost), 'finished');

  // Audio/video: distinct playback ratio, person-initiated, known duration.
  const episode = { kind: 'podcast', body: words(2000), media: { durationSec: 3600 } };
  assert.equal(judge({ focus: true, readRatio: 1, seenRatio: 1, endReached: true }, episode), 'glanced', 'reading the notes is not listening');
  assert.deepEqual(
    [0.29, 0.3, 0.79, 0.8].map((playedRatio) => judge({ playedRatio, userInitiated: true }, episode)),
    ['glanced', 'read', 'read', 'finished'],
  );
  assert.equal(judge({ playedRatio: 0.9, userInitiated: false }, episode), 'glanced', 'autoplay earns zero');
  assert.equal(judge({ playedRatio: 0.9, userInitiated: true, durationKnown: false }, episode), 'glanced', 'unknown duration earns zero');

  // Repeated reports merge by max, never summing.
  const repeated = [0.35, 0.35, 0.35].reduce((visit, playedRatio) => addVisit(visit, { playedRatio, userInitiated: true }, episode), undefined);
  assert.equal(judgeVisit(repeated, episode), 'read', 'replaying or repeating reports never inflates read to finished');
  const next = addVisit(undefined, { opened: false });
  assert.equal(judgeVisit(next, article(460)), null, 'shown after finishing the one before, and not read');
});

test('one item is one signal, the strongest. Coming back does not add up, and undo takes back', async (t) => {
  const { store, start, ids, signals } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 5), ok);
  const running = await start();
  const [a, b, c, d] = ids(ALPHA);
  await store.applyChanges({ changes: [a, b, c].map((id) => ({ id, read: true })) });
  assert.deepEqual(await running.learnt(), {}, 'plain pane opens earn nothing');
  for (const id of [a, b, c]) await running.visit(id);
  assert.equal((await running.learnt()).Alpha, 'You finished 3');
  const order = JSON.stringify(running.items());
  for (let n = 0; n < 20; n += 1) await running.visit(a);
  assert.equal((await running.learnt()).Alpha, 'You finished 3');
  assert.equal(JSON.stringify(running.items()), order, 'twenty visits more change nothing');

  await running.visit(d, { focus: true, readRatio: 0.02, seenRatio: 0.1, endReached: false, left: true });
  assert.equal((await running.learnt()).Alpha, 'You finished 3 of 4 and left 1 at once');
  await store.applyChanges({ changes: [{ id: d, saved: true }] });
  assert.equal((await running.learnt()).Alpha, 'You finished 3 of 4 and saved 1');
  await store.applyChanges({ changes: [{ id: d, saved: false }] });
  assert.equal((await running.learnt()).Alpha, 'You finished 3 of 4 and left 1 at once', 'undo');
  await store.applyChanges({ changes: [{ id: a, read: false }] });
  assert.equal((await running.learnt()).Alpha, 'You finished 2 of 3 and left 1 at once', 'unread again, as if it was never opened');

  const saved = await signals(running);
  assert.deepEqual([saved[b].did, saved[b].visit], ['finished', {
    opened: true, original: false, left: false, focus: true, expanded: true, fullText: true, teaser: false,
    readRatio: 0.9, seenRatio: 1, endReached: true, playedRatio: 0,
  }]);
  const again = await start();
  assert.equal((await again.learnt()).Alpha, 'You finished 2 of 3 and left 1 at once', 'kept after a restart');
});

test('reading changes future server order, survives restart, and stale tabs cannot undo a learning reset', async (t) => {
  const { store, start, ids } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 8), ok);
  await store.recordFetch(BETA.url, entries(BETA, 8), ok);
  const running = await start();
  const [sample, ...training] = ids(BETA);
  const pos = (worker) => worker.items().findIndex(({ id }) => id === sample);
  const before = pos(running);
  const page = running.status().frontPage;
  const generation = running.status().measure.generation;
  for (const id of training.slice(0, 5)) await running.visit(id, { focus: false, reader: true, generation });
  const after = pos(running);
  assert.ok(after < before, `new ranking moved an unread item from ${before} to ${after}`);
  assert.deepEqual(running.status().frontPage.top, page.top, 'the existing edition stays stable');
  await running.stop();
  const restarted = await start();
  assert.equal(pos(restarted), after);
  await restarted.call('POST /api/ai/learning/reset', {});
  for (const id of training.slice(0, 5)) await restarted.visit(id, { focus: false, reader: true, generation });
  assert.deepEqual(await restarted.learnt(), {});
  assert.equal(pos(restarted), before);
});

test('Brief raises an eligible unanswered request over time and leaves routine correspondence alone', () => {
  const request = {
    id: 'request', kind: 'mail', status: 'active', sourceId: 'mail:home', folder: 'INBOX',
    sender: 'garden@example.org', title: 'Spring planting', body: 'Can you confirm Saturday?',
    publishedAt: T0 - 6 * HOUR, mail: { box: 'inbox', group: 'reply', isAnswered: false },
  };
  const rank = (item, now) => evaluateMissed({
    items: [item], now, zone: 'UTC',
    privacy: { isPrivate: () => false, isSourceOpen: () => true, aiOf: () => 'agent' },
    door: { name: 'agents', getItem: () => item, seesSource: () => true },
    people: { scoreIdentity: () => ({ choices: {}, mail: { score: 12 } }) },
  }).shown;
  const [before] = rank(request, T0);
  const [after] = rank(request, T0 + 2 * DAY);
  assert.ok(after.score > before.score);
  assert.match(after.title, /has not heard back/);
  assert.deepEqual(rank({ ...request, mail: { ...request.mail, isAnswered: true } }, T0 + 2 * DAY), []);
  assert.deepEqual(rank({
    ...request, title: 'Workshop minutes', body: 'The notes are attached for reference.',
    mail: { ...request.mail, group: 'rest' },
  }, T0 + 2 * DAY), []);
});

test('reading on after finishing an item counts, although the next one was not opened', async (t) => {
  const { store, start, ids } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 4), ok);
  const running = await start();
  for (const id of ids(ALPHA).slice(0, 3)) {
    await store.applyChanges({ changes: [{ id, status: 'done' }] });
    await running.visit(id, { opened: false });
  }
  assert.equal((await running.learnt()).Alpha, 'You finished 3');
});

// ---- The order ------------------------------------------------------------------------------------

test('what was skipped counts by share, one day counts for little, and the limits hold', () => {
  let serial = 0;
  const many = (count, did, { source = 'S', topic, day = 0 } = {}) => Array.from({ length: count }, () => [`i${(serial += 1)}`, { sourceKey: source, source, ...(topic ? { topic } : {}), did, at: T0 - day * DAY }]);
  const points = (...lists) => {
    const lessons = learn(Object.fromEntries(lists.flat()), T0);
    return (source = 'S', topic) => lessons.points(source, topic);
  };
  const week = (count, did, extra) => Array.from({ length: 7 }, (_, day) => many(count, did, { ...extra, day })).flat();

  assert.equal(points(many(2, 'finished'))(), 0, 'three items at least');
  assert.ok(points(many(3, 'finished'))() > 0);
  assert.ok(points(week(3, 'finished'), week(30, 'passed'))() > 0, 'most of a busy source is passed over, and it is still liked');
  const few = points(week(1, 'finished'), week(2, 'passed'))();
  const busy = points(week(5, 'finished'), week(40, 'passed'))();
  assert.ok(few > 0 && busy > 0);
  assert.ok(Math.abs(points(week(3, 'passed'))() - points(week(60, 'passed'))()) < 3, 'sending more is not disliked more');
  assert.ok(points(many(50, 'finished'))() < 25, 'one evening');
  assert.ok(points(week(50, 'finished'))() <= 40);
  const both = points(week(50, 'finished', { topic: 'T' }), week(50, 'dismissed', { source: 'N', topic: 'U' }));
  assert.ok(both('S', 'T') <= 50 && both('S', 'T') > both('S'));
  assert.ok(both('N', 'U') >= -50 && both('N', 'U') < 0);
  const old = Object.fromEntries(many(5, 'finished', { day: 30 }));
  assert.ok(learn(old, T0).points('S') < learn(old, T0 - 30 * DAY).points('S'), 'habits fade');
  // Signals of an earlier version have only an act. Plain opens earn nothing; saved still counts.
  assert.deepEqual(learn(Object.fromEntries(many(3, undefined).map(([id, signal]) => [id, { ...signal, act: 'read', value: 1 }])), T0).list(), []);
  assert.ok(learn(Object.fromEntries(many(3, undefined).map(([id, signal]) => [id, { ...signal, act: 'saved', value: 2 }])), T0).list()[0].text.startsWith('You saved 3.'));
});

test('passed over: only what was seen on a page that the person replaced, once, and never by an agent', async (t) => {
  const { store, start, ids, clock } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 6), ok);
  await store.upsertItems('mail:home', [1, 2, 3].map((n) => ({ externalId: `m${n}`, kind: 'mail', sourceLabel: 'Home', title: `Letter ${NAMES[n]}`, publishedAt: T0 - n })));
  await allow(store, 'mail:home');
  const running = await start();
  running.items();
  const page = () => {
    running.items();
    return running.status().frontPage;
  };
  const next = (from, seen, by) => running.call('POST /api/ai/front-page', { reason: 'new', from, seen }, by);
  const first = page();
  const onPage = [...first.top, ...first.more];
  const seen = onPage.filter((id) => ids(ALPHA).includes(id));
  assert.ok(seen.length >= 4);
  await store.applyChanges({ changes: [{ id: seen[0], read: true }] });

  await next(first.id, onPage);
  assert.deepEqual(await running.learnt(), {}, 'nothing new came, so the page was not replaced');
  clock.at += HOUR;
  await store.recordFetch(BETA.url, [entry(BETA, 0)], ok);
  await next('another', onPage);
  assert.deepEqual(await running.learnt(), {}, 'another browser was first');
  await assert.rejects(next(first.id, onPage, 'agent'), { code: 'not_allowed' });
  await next(first.id, onPage, 'ask');
  assert.deepEqual(await running.learnt(), {}, 'a program saw nothing');

  const second = page();
  clock.at += HOUR;
  await store.recordFetch(BETA.url, [entry(BETA, 0), entry(BETA, 1)], ok);
  await next(second.id, [...onPage, ...onPage, 'feed-unknown', `feed-${'0'.repeat(24)}`]);
  const passed = [...second.top, ...second.more].filter((id) => seen.slice(1).includes(id)).length;
  assert.ok(passed >= 3);
  assert.equal((await running.learnt()).Alpha, `You passed over ${passed}`);
  assert.ok(!Object.keys(await running.learnt()).includes('Home'), 'mail is not measured');

  const third = page();
  clock.at += HOUR;
  await store.recordFetch(BETA.url, [entry(BETA, 0), entry(BETA, 1), entry(BETA, 2)], ok);
  await next(third.id, onPage.filter((id) => seen.includes(id)));
  assert.equal((await running.learnt()).Alpha, `You passed over ${passed}`, 'an opened item is not counted as passed');
  for (const bad of [{ seen: 'x' }, { seen: [1] }, { seen: Array(201).fill('x') }]) await assert.rejects(running.call('POST /api/ai/front-page', { reason: 'new', ...bad }), { code: 'invalid_request' });
});

test('topics the person set win over what was learnt', async (t) => {
  const { store, start, ids } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 8), ok);
  await store.recordFetch(BETA.url, entries(BETA, 8), ok);
  const running = await start();
  await store.applyChanges({ changes: ids(ALPHA).slice(0, 5).map((id) => ({ id, status: 'done' })) });
  const first = () => running.items().filter(({ status }) => status === 'active')[0].sourceLabel;
  assert.equal(first(), 'Beta');
  store.events.emit('topics-changed', { by: 'person', interests: ['Design'], less: [] });
  const place = (n) => running.items().filter(({ status }) => status === 'active').findIndex(({ id }) => id === ids(ALPHA)[n]);
  assert.ok(place(5) < 11, 'the dislike no longer counts');

  // And the other way round: what was finished often goes off the page when the person asked for less of it.
  for (const id of ids(BETA).slice(0, 5)) await running.visit(id);
  assert.ok((await running.learnt()).Beta);
  const fjord = ids(BETA)[5];
  const isOnPage = () => {
    running.items();
    const { top, more } = running.status().frontPage;
    return [...top, ...more].includes(fjord);
  };
  store.events.emit('topics-changed', { by: 'person', interests: [], less: [] });
  assert.ok(isOnPage());
  store.events.emit('topics-changed', { by: 'person', interests: [], less: ['fjord'] });
  assert.ok(!isOnPage());
});

test('one line can be forgotten and starts again from zero', async (t) => {
  const { store, start, ids } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 9), ok);
  let running = await start();
  for (const id of ids(ALPHA).slice(0, 4)) await running.visit(id);
  const { learnt } = await running.call('GET /api/ai/status');
  const alpha = learnt.find(({ type }) => type === 'source');
  assert.ok(!JSON.stringify(learnt).includes('a.example'), 'the address of a source can be private');
  await assert.rejects(running.call('POST /api/ai/learning/forget', { id: alpha.id }, 'agent'), { code: 'not_allowed' });
  await assert.rejects(running.call('POST /api/ai/learning/forget', {}), { code: 'invalid_request' });
  assert.deepEqual((await running.call('POST /api/ai/learning/forget', { id: alpha.id })).learnt.map(({ name }) => name), ['Design'], 'the topic stays');
  await running.stop();
  running = await start();
  for (const id of ids(ALPHA).slice(0, 2)) await running.visit(id);
  for (const id of ids(ALPHA).slice(4, 6)) await running.visit(id);
  assert.ok(!('Alpha' in (await running.learnt())), 'two new items are not enough');
  await running.visit(ids(ALPHA)[6]);
  assert.equal((await running.learnt()).Alpha, 'You finished 3');
  assert.equal((await running.learnt()).Design, 'You finished 7');
  assert.match(renderAiSettings(await running.call('GET /api/ai/status')), /2 sources and topics count in your order now/);
});

// ---- The connection -------------------------------------------------------------------------------

test('hostile numbers, private items and programs are refused by the real server', async (t) => {
  const dataDir = await tempDir(t);
  const config = createConfigFile(dataDir);
  await config.write({ ...(await config.read()), ai: { type: 'none' }, feeds: [ALPHA] });
  let store;
  let items;
  const seed = { id: 'sources', start: async (ctx) => {
    ({ store } = ctx);
    items = () => ctx.doors.person.listItems([ALPHA]);
    await store.recordFetch(ALPHA.url, entries(ALPHA, 4).map((entry) => ({ ...entry, publishedAt: Date.now() })), ok);
    await store.upsertItems('mail:home', [{ externalId: 'm', kind: 'mail', sourceLabel: 'Home', title: 'Letter', publishedAt: T0 }, { externalId: 'e', kind: 'event', sourceLabel: 'Home', title: 'Dentist', publishedAt: T0 }]);
    return {};
  } };
  const server = await startServer({ dataDir, port: 0, modules: [registerKeeper, seed, createAiModule({ progressFlushMs: 0 })], refreshInBackground: false, fetchFn: async () => assert.fail('no network') });
  t.after(() => server.close());
  const { origin, hash } = new URL(server.url);
  const post = async (route, payload, headers) => {
    const response = await fetch(origin + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body: typeof payload === 'string' ? payload : JSON.stringify(payload) });
    return { status: response.status, ...(await response.json()) };
  };
  const { token } = await post('/api/session', {}, { [SERVER_API.launchHeader]: hash.slice('#cap='.length) });
  const person = { [SERVER_API.tokenHeader]: token };
  const program = { [SERVER_API.tokenHeader]: (await readRunningServer(dataDir)).token, [AGENT_HEADER]: await approveAgent(dataDir) };
  const [item] = items().filter(({ kind }) => kind === 'reading');
  const private_ = items().filter(({ kind }) => ['mail', 'event'].includes(kind));
  assert.equal(private_.length, 2);
  const visit = (report, who = person) => post('/api/ai/visit', { id: item.id, opened: true, ...report }, who);

  for (const bad of [
    { readRatio: -0.1 }, { readRatio: 1.1 }, { readRatio: '0.5' }, { readRatio: null }, { readRatio: [0.5] },
    { seenRatio: 2 }, { seenRatio: -0.1 }, { playedRatio: 1.5 }, { playedRatio: -0.5 },
    { seconds: 10 }, { minutes: 5 }, { played: 10 }, { position: 10 }, { depth: 0.5 },
    { opened: 1 }, { original: 'yes' }, { focus: 1 }, { score: 100 }, { did: 'finished' }, { value: 99 }, { __proto__x: 1 },
    { id: 5 }, { id: 'note-local-1' }, { id: `feed-${'0'.repeat(24)}` },
  ]) {
    const { status } = await visit(bad);
    assert.ok([400, 404].includes(status), `${JSON.stringify(bad)} ${status}`);
  }
  for (const { id } of private_) assert.equal((await visit({ id })).status, 200, 'the page may say it, and nothing is kept');
  assert.equal((await post('/api/ai/visit', `{"id":"${item.id}","readRatio":1e999}`, person)).status, 400, 'too large for a number');
  assert.equal((await post('/api/ai/visit', '[]', person)).status, 400);
  const okReport = { focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true };
  assert.equal((await visit(okReport, {})).status, 403, 'without access');
  assert.deepEqual((({ status, code }) => ({ status, code }))(await visit(okReport, program)), { status: 403, code: 'not_allowed' });
  assert.equal((await post('/api/ai/learning/forget', { id: 'x' }, program)).status, 403);
  assert.equal((await post('/api/ai/learning/reset', {}, program)).status, 403);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.deepEqual(store.readRecords('ai_signals'), {}, 'nothing of all that was kept');
  assert.equal((await visit(okReport)).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal(store.readRecords('ai_signals')[item.id].did, 'finished');
});

// ---- The daily check, and deleting ------------------------------------------------------------------

test('the daily check keeps numbers and ids, sees an improvement, and can be read by the person', async (t) => {
  const { dataDir, store, start, ids, clock } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 20), ok);
  await store.recordFetch(BETA.url, entries(BETA, 20), ok);
  const said = [];
  const summary = async () => {
    await showLearning({ argv: [], dataDir, print: (text) => said.push(text) });
    return said.at(-1);
  };
  assert.match(await summary(), /no daily check yet/);
  let running = await start();
  for (let day = 0; day < 4; day += 1) {
    running.items();
    running.items();
    for (const id of ids(ALPHA).slice(day * 4, day * 4 + 4)) await running.visit(id, { focus: false, reader: true });
    if (day === 3) {
      const [, beta] = ids(BETA);
      await store.applyChanges({ changes: [{ id: beta, read: true }] });
      await store.applyChanges({ changes: [{ id: beta, read: false }, { id: ids(BETA)[2], read: true }] }, { by: 'agent' });
      await store.applyChanges({ changes: [{ id: beta, read: false }] });
    }
    clock.at += DAY;
  }
  await running.stop();
  const checks = pickChecks(store.readRecords('ai_state'));
  assert.equal(Object.keys(checks).length, 4, 'once a day');
  for (const check of Object.values(checks)) {
    assert.deepEqual(Object.keys(check).filter((key) => key !== 'editions'), ['at', 'places']);
    for (const [id, numbers] of Object.entries(check.places)) assert.ok(/^feed-[0-9a-f]{24}$/.test(id) && numbers.length === 4 && numbers.every(Number.isInteger));
  }
  assert.ok(Object.values(checks)[0] && Object.values(Object.values(checks)[0].places).every(([place, without]) => place === without), 'nothing was learnt yet');
  const outcomes = Object.values(checks).flatMap(({ places }) => Object.values(places)).filter(([, , outcome]) => outcome);
  assert.ok(outcomes.length >= 12 && outcomes.every(([, , outcome]) => outcome === 2), 'undone and agent changes are not in it');
  const text = await summary();
  t.diagnostic(text.split('\n').slice(0, 5).join(' | '));
  const [, place, without] = /^Finished +\d+ +([\d.]+) +([\d.]+)/m.exec(text);
  assert.ok(Number(place) < Number(without));
  assert.ok(!/Alpha|Beta|feed-/.test(text));
  const { folder } = await exportData({ dataDir, folder: path.join(dataDir, 'out') });
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(folder, 'counterphase.json'), 'utf8')).dailyChecks, checks);

  clock.at += 58 * DAY;
  running = await start();
  running.items();
  await running.stop();
  const left = Object.values(pickChecks(store.readRecords('ai_state')));
  assert.ok(left.length < 5 && left.every(({ at }) => clock.at - at <= 60 * DAY), 'sixty days');
  running = await start();
  await running.call('POST /api/ai/learning/reset', {});
  assert.deepEqual([store.readRecords('ai_signals'), pickChecks(store.readRecords('ai_state'))], [{}, {}], 'forget all');
});

test('removing a source removes its visits and places, also from the copies', async (t) => {
  const { dataDir, store, start, feeds, ids } = await setUp(t);
  await store.recordFetch(ALPHA.url, entries(ALPHA, 4), ok);
  await store.recordFetch(BETA.url, entries(BETA, 4), ok);
  const social = 'social:bluesky:did:plc:abc';
  await store.upsertItems(social, [1, 2, 3].map((n) => ({ externalId: `p${n}`, kind: 'social', sourceLabel: 'Ada', title: `Post ${NAMES[n]}`, body: words(20), publishedAt: T0 - n })));
  const running = await start();
  running.items();
  const posts = store.listItems(feeds).filter(({ kind }) => kind === 'social').map(({ id }) => id);
  await store.applyChanges({ changes: [{ id: posts[0], saved: true }, { id: ids(ALPHA)[0], saved: true }] });
  for (const id of [...posts, ...ids(ALPHA), ...ids(BETA)]) await running.visit(id);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const copy = path.join(dataDir, 'backups', 'before-update');
  await fs.mkdir(copy, { recursive: true });
  await store.maintain();
  await fs.copyFile(path.join(dataDir, 'counterphase.backup.db'), path.join(copy, 'counterphase.db'));
  const mentions = (file, id) => {
    const db = new DatabaseSync(file, { readOnly: true });
    const found = ['ai_signals', 'ai_state'].map((name) => db.prepare(`SELECT count(*) AS n FROM ${name} WHERE (id = ? OR data LIKE ?) AND id NOT IN ('progress', 'settings')`).get(id, `%${id}%`).n);
    db.close();
    return found;
  };
  const files = [path.join(dataDir, 'counterphase.db'), path.join(copy, 'counterphase.db')];
  for (const file of files) assert.deepEqual(mentions(file, posts[1]), [1, 1]);
  await store.removeSource(social);
  for (const file of files) for (const id of posts) assert.deepEqual(mentions(file, id), [0, 0], file);
  assert.deepEqual(mentions(path.join(dataDir, 'counterphase.backup.db'), posts[1]), [0, 0]);

  // A plain feed sends no event. Its items and choices stay, so that removing it can be undone.
  const [kept, other] = ids(ALPHA);
  feeds.splice(feeds.indexOf(ALPHA), 1);
  await new Promise((resolve) => setTimeout(resolve, 1300));
  const records = store.readRecords('ai_signals');
  assert.deepEqual([records[kept].did, records[kept].visit, records[other]], ['saved', undefined, undefined]);
  assert.ok(records[ids(BETA)[0]].visit, 'the others stay');
  assert.ok(Object.values(pickChecks(store.readRecords('ai_state'))).every(({ places }) => !places[kept] && !places[other]));
});

// ---- The browser ------------------------------------------------------------------------------------

/** One tab with a clock. `view` is what it shows. */
function openTab(t, { items, clock = { at: 0 }, focus = false, ...extra } = {}) {
  const state = {
    server: { ai: { measure: { idleSeconds: 60, seenShare: 0.5, seenSeconds: 1 } } },
    frontPage: null,
    podcast: { playingId: null, playOrigin: null, seekSeq: 0 },
    focus: { isOpen: focus },
    articles: {},
    mobileDetailOpen: false,
    items,
    selectedItem: items?.[0],
    openedId: null,
  };
  let notify;
  let on;
  const view = {
    inUse: true, read: 0, shown: [], narrow: false,
    isNarrow: () => view.narrow, isInUse: () => view.inUse, depth: () => view.read, cards: () => view.shown, listen: (handlers) => { on = handlers; }, stopListening() {}, ...extra,
  };
  const sent = [];
  const visits = createVisits({ store: { getState: () => state, subscribe: (listener) => { notify = listener; return () => {}; } }, send: (report) => sent.push(report), view, now: () => clock.at });
  t.after(() => visits.stop());
  return {
    sent, view, state, visits, on: () => on,
    /** Seconds pass, with the pointer moving or not. */
    pass(seconds, { isActive = true } = {}) {
      for (let n = 0; n < seconds; n += 1) {
        clock.at += 1000;
        if (isActive) on.onInput();
        t.mock.timers.tick(1000);
      }
    },
    show(id, { isOpened = true, inFocus } = {}) {
      on.onInput();
      state.selectedItem = items.find((item) => item.id === id) || null;
      if (isOpened) state.openedId = id;
      if (inFocus !== undefined) state.focus = { isOpen: inFocus };
      notify(state);
    },
    notify: () => notify(state),
  };
}
const ITEMS = () => ['a', 'b', 'c'].map((id) => ({ id, kind: 'reading', status: 'active', body: words(460) })).concat({ id: 'm', kind: 'mail', status: 'active' });
const near = (actual, expected, tol = 0.02) => assert.ok(Math.abs(actual - expected) <= tol, `${actual} is about ${expected}`);

test('the browser counts only Focus time in use, and sends bounded ratios when a visit ends', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const tab = openTab(t, { items: ITEMS(), focus: true });
  tab.pass(20);
  assert.deepEqual(tab.sent, [], 'the first item is shown by itself, not opened');
  tab.show('a', { inFocus: true });
  tab.view.read = 0.4;
  tab.pass(30);
  tab.view.read = 0.2;
  tab.pass(2);
  assert.deepEqual(tab.sent, [], 'nothing is sent while someone reads');
  // Nobody is there for five minutes: one of them counts (92 / 120 = 0.7667).
  tab.pass(300, { isActive: false });
  // The app can be quit without a last word, so it says once that this got to "read": at 0.3 (7d5c21c6).
  assert.equal(tab.sent.length, 1);
  tab.show('b', { inFocus: true });
  assert.equal(tab.sent.length, 2);
  near(tab.sent[0].readRatio, 36 / 120);
  near(tab.sent[1].readRatio, 92 / 120);
  for (const report of tab.sent) assert.deepEqual({ ...report, readRatio: 0, idle: undefined }, { id: 'a', opened: true, original: false, focus: true, fullText: true, readRatio: 0, seenRatio: 0.4, endReached: false, idle: undefined });

  // Another window is in front, then the tab is hidden, then closed.
  tab.pass(10);
  tab.view.inUse = false;
  tab.on().onFocus();
  tab.pass(100);
  tab.view.inUse = true;
  tab.on().onFocus();
  tab.pass(5);
  tab.view.inUse = false;
  tab.on().onHide();
  assert.equal(tab.sent.length, 3);
  near(tab.sent[2].readRatio, 15 / 120);
  tab.pass(100);
  tab.on().onHide();
  assert.equal(tab.sent.length, 3, 'a closed tab that was hidden has nothing more to say');
  tab.view.inUse = true;
  tab.on().onFocus();
  tab.pass(4);
  tab.on().onHide();
  near(tab.sent[3].readRatio, 19 / 120);

  tab.show('m', { inFocus: true });
  tab.pass(50);
  tab.show('c', { inFocus: false });
  assert.ok(!tab.sent.some(({ id }) => id === 'm'), 'mail is not measured');
  tab.on().onOriginal();
  tab.show('a', { inFocus: false });
  assert.deepEqual([tab.sent.at(-1).id, tab.sent.at(-1).original, tab.sent.at(-1).readRatio], ['c', true, 0]);
});

test('a sleeping computer, and two tabs', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const clock = { at: 0 };
  const items = ITEMS();
  const first = openTab(t, { items, clock, focus: true });
  const second = openTab(t, { items: ITEMS(), clock, inUse: false, focus: true });
  first.show('a', { inFocus: true });
  second.show('a', { inFocus: true });
  first.pass(10);
  clock.at += 8 * HOUR;
  first.pass(5);
  first.show('b', { inFocus: true });
  near(first.sent[0].readRatio, 15 / 120);
  second.show('b', { inFocus: true });
  assert.deepEqual([second.sent[0].readRatio, second.sent[0].opened], [0, true], 'only the tab in front counts');
});

test('after finishing an item in Focus the next one is measured, and pane alone sends no ratio', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const items = ITEMS();
  const tab = openTab(t, { items, focus: true });
  tab.show('a', { inFocus: true });
  tab.pass(10);
  items[0].status = 'done';
  tab.show('b', { isOpened: false, inFocus: true });
  tab.pass(40);
  items[1].status = 'done';
  tab.show('c', { isOpened: false, inFocus: true });
  assert.deepEqual(tab.sent.map(({ id, opened }) => [id, opened]), [['a', true], ['b', false]]);
  near(tab.sent[1].readRatio, 40 / 120);
  // Leaving Focus and on a phone, the list hides the text.
  tab.state.focus = { isOpen: false };
  tab.view.narrow = true;
  tab.notify();
  const { length } = tab.sent;
  tab.pass(30);
  tab.show('a', { isOpened: false, inFocus: false });
  assert.equal(tab.sent.length, length);
});

test('playing counts distinct intervals without input, in the background too, and a jump does not', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const clock = { at: 0 };
  const items = [{ id: 'p', kind: 'podcast', status: 'active', durationSec: 1200 }, ...ITEMS()];
  const tab = openTab(t, { items, clock });
  tab.show('p');
  tab.state.podcast = { playingId: 'p', playOrigin: 'person', seekSeq: 0 };
  tab.notify();
  const play = (from, seconds, speed = 1) => {
    for (let n = 1; n <= seconds; n += 1) {
      clock.at += 1000;
      tab.visits.onProgress('p', from + n * speed, { durationSec: 1200, rate: speed });
    }
  };
  tab.visits.onProgress('p', 0, { durationSec: 1200, rate: 1 });
  play(0, 120);
  tab.view.inUse = false;
  play(120, 100, 2);
  tab.visits.onProgress('p', 1000, { durationSec: 1200, rate: 1 });
  play(1000, 40);
  tab.state.podcast = { playingId: null, playOrigin: null, seekSeq: 0 };
  tab.notify();
  // Distinct seconds: [0, 320] + [1000, 1040] = 360 / 1200 = 0.3
  assert.deepEqual(tab.sent, [{ id: 'p', playedRatio: 0.3, userInitiated: true }]);
});

test('an item on the front page was seen after a second in view', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const tab = openTab(t, { items: ITEMS() });
  tab.state.frontPage = { id: 'one', top: ['a', 'b'], more: ['c'] };
  tab.view.shown = ['a'];
  tab.pass(1);
  tab.view.shown = ['b'];
  tab.pass(1);
  assert.deepEqual(tab.visits.seen(), [], 'only scrolled past');
  tab.pass(2);
  assert.deepEqual(tab.visits.seen(), ['b']);
  tab.view.shown = ['b', 'c'];
  tab.view.inUse = false;
  tab.pass(5);
  assert.deepEqual(tab.visits.seen(), ['b'], 'nobody looked');
  tab.state.frontPage = { id: 'two', top: ['c'], more: [] };
  tab.view.inUse = true;
  tab.pass(1);
  assert.deepEqual(tab.visits.seen(), [], 'a new page starts again');
});

test('a report that comes long after the last key or click says so', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const tab = openTab(t, { items: ITEMS(), focus: true });
  tab.show('a', { inFocus: true });
  tab.pass(20);
  t.mock.timers.setTime(Date.now() + 8 * HOUR);
  tab.on().onHide();
  near(tab.sent[0].idle, 8 * 3600, 2);
});

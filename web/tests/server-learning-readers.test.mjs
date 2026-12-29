/** Simulated readers use the real server feature for some weeks. Run this file alone to see the order before and after. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CONFIG_FORMAT } from '../server/config.mjs';
import { startFeature } from './server-door-helpers.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { pickChecks } from '../server/modules/ai/daily-check.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { JsonFile } from '../server/storage.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = new Date(2026, 10, 2, 8).getTime();
/** Eleven sources with a few items a day, and one that sends a lot. Essays are long and Briefs are short. */
const SOURCES = [
  ['Garden', 'Nature'], ['Rivers', 'Nature'], ['Rails', 'Travel'], ['Harbour', 'Travel'], ['Essays', 'Culture', 4, 3000], ['Briefs', 'Culture', 4, 200],
  ['Gossip', 'People'], ['Portraits', 'People'], ['Budget', 'Money'], ['Kitchen', 'Food'], ['Stars', 'Science'], ['Wire', 'World', 25],
].map(([name, topic, perDay = 4, words = 400]) => ({ name, topic, perDay, words }));
/** Different words in every title, so that no two items report the same event. */
let serial = 0;
const title = () => {
  serial += 1;
  return Array.from({ length: 5 }, (_, n) => [...createHash('md5').update(`${serial} ${n}`).digest('hex').slice(0, 7)].map((digit) => 'bcdfghklmnprstvz'[Number.parseInt(digit, 16)] + 'aeiou'[n]).join('')).join(' ');
};
const FEEDS = SOURCES.map(({ name, topic }) => ({ url: `https://${name.toLowerCase()}.example/feed`, title: name, topic }));

/** @param {(item: any, day: number) => 'finish' | 'leave' | 'dismiss' | 'ignore'} act   What this reader does with an item in view */
async function simulate(t, act, { days, onDay = () => {}, topics } = {}) {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-readers-')));
  const clock = { at: START };
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  const config = { format: CONFIG_FORMAT, ai: { type: 'none' }, interests: null, accounts: null, feeds: FEEDS };
  const running = await startFeature(createAiModule({ tickMs: 3_600_000, settleMs: 0 }), {
    dataDir, store, readConfig: async () => config, getFeeds: async () => FEEDS, now, settings: new JsonFile(path.join(dataDir, 'ai.json')), onWarning: assert.fail,
  });
  t.after(async () => {
    await running.stop();
    await store.close();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const call = (route, body) => running.routes.find((entry) => `${entry.method} ${entry.path}` === route).handle({ body, by: 'person' }).then((result) => result.body);
  const list = () => running.decorate(store.listItems(FEEDS));
  if (topics) store.events.emit('topics-changed', topics);

  const publish = async (day) => {
    for (const [index, { perDay, words, name }] of SOURCES.entries()) {
      await store.recordFetch(FEEDS[index].url, Array.from({ length: perDay }, (_, n) => ({
        guid: `${name}-${day}-${n}`, url: `https://${name.toLowerCase()}.example/${day}/${n}`, title: title(), author: '', excerpt: '',
        body: 'word '.repeat(words), publishedAt: clock.at - (n * DAY) / perDay - index * 60_000,
      })), { lastAttemptAt: clock.at, lastSuccessAt: clock.at, nextAttemptAt: clock.at + 1, failures: 0, error: null });
    }
  };
  const pages = [];
  /** For each day, where the new items of a source are in the whole list: their middle place. */
  const today = [];
  for (let day = 0; day < days; day += 1) {
    clock.at = START + day * DAY;
    await publish(day);
    list();
    await call('POST /api/ai/front-page', { reason: 'open' });
    const items = list();
    today.push(places(items.filter(({ publishedAt }) => publishedAt > clock.at - DAY)));
    const { top, more } = running.status().frontPage;
    const byId = new Map(items.map((item) => [item.id, item]));
    const page = [...top, ...more].map((id) => byId.get(id));
    pages.push(page.map(({ sourceLabel }) => sourceLabel));
    const seen = [];
    for (const item of page) {
      const { words } = SOURCES.find(({ name }) => name === item.sourceLabel);
      const what = act(item, day);
      if (what === 'dismiss') await store.applyChanges({ changes: [{ id: item.id, status: 'done' }] });
      if (what === 'ignore') seen.push(item.id);
      if (!['finish', 'leave'].includes(what)) continue;
      await store.applyChanges({ changes: [{ id: item.id, read: true }] });
      const report = what === 'finish'
        ? { id: item.id, opened: true, original: false, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true }
        : { id: item.id, opened: true, original: false, focus: true, readRatio: 0.05, seenRatio: 0.1, endReached: false, left: true };
      await call('POST /api/ai/visit', report);
    }
    // The last ones of the day come, and the reader asks for the next page.
    clock.at += 12 * HOUR;
    await store.recordFetch(FEEDS[1].url, [{ guid: `late-${day}`, url: `https://rails.example/late/${day}`, title: title(), author: '', excerpt: '', body: 'word', publishedAt: clock.at - DAY }], { lastAttemptAt: clock.at, lastSuccessAt: clock.at, nextAttemptAt: clock.at + 1, failures: 0, error: null });
    await call('POST /api/ai/front-page', { reason: 'new', from: running.status().frontPage.id, seen });
    await onDay({ day, learnt: await learnt(), list, call });
  }
  async function learnt() {
    return Object.fromEntries((await call('GET /api/ai/status')).learnt.filter(({ type }) => type === 'source').map(({ name, effect, text }) => [name, { effect, text }]));
  }
  return { pages, today, list, call, store, running, learnt, checks: () => pickChecks(store.readRecords('ai_state')), clock };
}

const share = (pages, name) => pages.flat().filter((source) => source === name).length / pages.flat().length;
/** The middle place of the unread items of each source. */
function places(items) {
  const open = items.filter(({ status, read }) => status === 'active' && !read);
  return Object.fromEntries(SOURCES.map(({ name }) => {
    const found = open.flatMap(({ sourceLabel }, index) => (sourceLabel === name ? [index + 1] : []));
    return [name, found[Math.floor(found.length / 2)]];
  }));
}
function table(t, title, columns) {
  t.diagnostic(title);
  t.diagnostic(['Source'.padEnd(8), ...Object.keys(columns).map((name) => name.padStart(12))].join(''));
  for (const { name } of SOURCES) t.diagnostic([name.padEnd(8), ...Object.values(columns).map((column) => String(column[name] ?? '-').padStart(12))].join(''));
}
const firstPage = (page) => Object.fromEntries(SOURCES.map(({ name }) => [name, page.filter((source) => source === name).length]));

test('reader 1: finishes nature and travel, passes over gossip. The order follows, and nothing disappears', async (t) => {
  const likes = ['Garden', 'Rails'];
  const run = await simulate(t, (item) => (likes.includes(item.sourceLabel) ? 'finish' : 'ignore'), { days: 14 });
  const items = run.list();
  table(t, 'Places on the page of day 1 and day 14, and the middle place of the new items of that day (of 69)', { 'page day 1': firstPage(run.pages[0]), 'page day 14': firstPage(run.pages.at(-1)), 'new day 1': run.today[0], 'new day 14': run.today.at(-1) });
  const learnt = await run.learnt();
  assert.equal(learnt.Garden.effect, 'higher');
  assert.match(learnt.Garden.text, /^You finished \d+/);
  assert.equal(learnt.Gossip.effect, 'lower');
  const before = share(run.pages.slice(0, 3), 'Garden') + share(run.pages.slice(0, 3), 'Rails');
  const after = share(run.pages.slice(-3), 'Garden') + share(run.pages.slice(-3), 'Rails');
  assert.ok(after >= before, `${before} -> ${after}`);
  for (const { name } of SOURCES) {
    assert.ok(items.some(({ sourceLabel }) => sourceLabel === name), `${name} is in the list`);
    assert.ok(run.pages.slice(-7).flat().includes(name), `${name} still gets a place on the page within a week`);
  }
  // The daily check sees the difference.
  const outcomes = Object.values(run.checks()).slice(5).flatMap(({ places: all }) => Object.values(all)).filter(([, , outcome]) => outcome === 2);
  const average = (index) => outcomes.reduce((sum, place) => sum + place[index], 0) / outcomes.length;
  t.diagnostic(`Finished items, average place: ${average(0).toFixed(1)} with learning, ${average(1).toFixed(1)} without`);
  assert.ok(average(0) < average(1));
});

test('reader 2: one evening with one topic does not turn the page into that topic', async (t) => {
  const topic = ['Garden', 'Rivers'];
  const next = await simulate(t, (item, day) => (day === 1 && topic.includes(item.sourceLabel) ? 'finish' : 'none'), {
    days: 4,
    async onDay({ day, list, call }) {
      // Not only what is on the page, but everything there is.
      if (day === 1) for (const { id, sourceLabel } of list()) if (topic.includes(sourceLabel)) await call('POST /api/ai/visit', { id, opened: true, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true });
    },
  });
  table(t, 'Places on the page before and after one evening', { before: firstPage(next.pages[1]), after: firstPage(next.pages[2]), 'a day later': firstPage(next.pages[3]) });
  for (const page of next.pages) {
    const { Garden, Rivers } = firstPage(page);
    assert.ok(Garden <= 2 && Rivers <= 2 && Garden + Rivers <= 4, 'the limits for a source and a topic hold');
    assert.ok(Object.values(firstPage(page)).filter(Boolean).length >= 8, 'and the page stays varied');
  }
});

test('reader 3: long and short articles that are finished alike count alike', async (t) => {
  const run = await simulate(t, (item) => (['Essays', 'Briefs'].includes(item.sourceLabel) ? 'finish' : 'none'), { days: 10 });
  const learnt = await run.learnt();
  table(t, 'Essays have 3000 words, Briefs 200', { 'page day 1': firstPage(run.pages[0]), 'page day 10': firstPage(run.pages.at(-1)), 'new day 1': run.today[0], 'new day 10': run.today.at(-1) });
  const signals = Object.values(run.store.readRecords('ai_signals'));
  assert.ok(signals.filter(({ source }) => source === 'Essays').every(({ did }) => did === 'finished'));
  assert.equal(learnt.Essays.effect, learnt.Briefs.effect);
  const gained = share(run.pages.slice(-3), 'Essays') - share(run.pages.slice(-3), 'Briefs');
  assert.ok(Math.abs(gained) <= 0.1, String(gained));
});

test('reader 4: a wrong habit is corrected within a few days', async (t) => {
  const effects = [];
  const run = await simulate(t, (item, day) => (item.sourceLabel !== 'Gossip' ? 'none' : day < 3 ? 'finish' : 'dismiss'), {
    days: 9, onDay: ({ learnt }) => effects.push(learnt.Gossip?.effect || 'none'),
  });
  t.diagnostic(`Finishes everything from Gossip for 3 days, then dismisses it. Effect by day: ${effects.join(', ')}`);
  assert.equal(effects[2], 'higher');
  assert.ok(effects.slice(3, 8).some((effect) => effect !== 'higher'), effects.join());
  assert.equal(effects.at(-1), 'lower');
  // Or at once, with one click.
  const { learnt } = await run.call('GET /api/ai/status');
  const { learnt: after } = await run.call('POST /api/ai/learning/forget', { id: learnt.find(({ name, type }) => name === 'Gossip' && type === 'source').id });
  assert.ok(!after.some(({ name, type }) => name === 'Gossip' && type === 'source'));
});

test('reader 5: a source that sends a lot is not disliked for it, and a topic the person asked for wins', async (t) => {
  let turn = 0;
  const taste = (item) => (item.sourceLabel === 'Wire' ? ((turn += 1) % 3 ? 'ignore' : 'finish') : 'none');
  const run = await simulate(t, taste, { days: 14 });
  const { Wire } = await run.learnt();
  t.diagnostic(`Wire, one of three finished: ${Wire?.text}`);
  assert.equal(Wire?.effect, 'higher');

  const all = (item) => (item.sourceLabel === 'Gossip' ? 'dismiss' : 'finish');
  const asked = await simulate(t, all, { days: 10, topics: { interests: ['People'], less: [] } });
  assert.equal((await asked.learnt()).Gossip.effect, 'lower');
  assert.ok(firstPage(asked.pages.at(-1)).Gossip >= 2, 'it was asked for');
});

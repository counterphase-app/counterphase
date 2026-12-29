/** Shared by the tests of an edition: the AI feature on its own, with a clock, invented feeds and a fake model. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CONFIG_FORMAT } from '../server/config.mjs';
import { EVENTS } from '../server/contract.mjs';
import { startFeature } from './server-door-helpers.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { JsonFile } from '../server/storage.mjs';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const T0 = new Date(2026, 11, 13, 12).getTime();
const NAMES = ['amber', 'birch', 'cedar', 'dune', 'ember', 'fjord', 'grove', 'heron', 'inlet', 'jetty', 'knoll', 'lagoon', 'meadow', 'nectar', 'orchid', 'poplar', 'quarry', 'raven', 'spruce', 'tundra', 'umber', 'valley', 'willow', 'yarrow', 'zephyr'];
export const feedNamed = (title, extra = {}) => ({ url: `https://${title.toLowerCase()}.example/feed`, title, ...extra });

/** One post, `hours` old. Every title has its own words, so that no two are taken for one event. */
export const post = (feed, n, hours = n, extra = {}) => ({
  guid: `g${n}`, url: `${new URL(feed.url).origin}/${n}`, title: `${NAMES[n % 25]} ${feed.title}${n}`, author: '', excerpt: '', body: `About the ${NAMES[n % 25]} report, the council approved a new public garden.\n\n${'word '.repeat(460).trim()}`, publishedAt: T0 - hours * HOUR, ...extra,
});

export async function tempDir(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-edition-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

/** @param {any} t @param {{ feeds?: any[], clock?: { at: number }, ai?: any, score?: (title: string) => number, dataDir?: string, flushMs?: number }} [options]   `flushMs`: how long what the AI made waits in memory before it is written */
export async function setUp(t, { feeds = [feedNamed('Alpha'), feedNamed('Beta')], clock = { at: T0 }, ai = { type: 'none' }, score = () => 50, dataDir, flushMs } = {}) {
  dataDir ||= await tempDir(t);
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  const config = { format: CONFIG_FORMAT, ai, interests: null, accounts: null, feeds };
  const open = new Set();
  t.after(async () => {
    for (const running of open) await running.stop();
    await store.close();
  });
  const model = { isOn: true, reading: new Set() };
  const askClaude = async ({ prompt }) => {
    const { items = [] } = JSON.parse(prompt);
    model.reading = new Set(items.map(({ title }) => title));
    while (!model.isOn) await new Promise((resolve) => setTimeout(resolve, 5));
    return { text: JSON.stringify({ items: items.map(({ n, title, text }) => ({ n, importance: score(title), summary: text?.match(/^About [^.]+\./)?.[0] })) }) };
  };
  const start = async (more = {}) => {
    const running = await startFeature(createAiModule({ askClaude, tickMs: 5, quietMs: 0, minBatch: 1, settleMs: 0, ...(flushMs === undefined ? {} : { progressFlushMs: flushMs }) }), {
      dataDir, store, readConfig: async () => config, getFeeds: async () => [...feeds], now, settings: new JsonFile(path.join(dataDir, 'ai.json')), onWarning: assert.fail, ...more,
    });
    open.add(running);
    const call = (route, body, by = 'person', query = '') => running.routes.find((one) => `${one.method} ${one.path}` === route).handle({ body, by, query: new URLSearchParams(query) }).then((result) => result.body);
    const items = () => running.decorate(store.listItems(feeds));
    return {
      ...running, call, items,
      /** What a client has after it loads. */
      page() {
        items();
        return running.status().frontPage;
      },
      shown() {
        const { top, more } = this.page();
        return [...top, ...more];
      },
      open: (details = {}) => call('POST /api/ai/front-page', { reason: 'open', ...details }),
      learnt: async () => Object.fromEntries((await call('GET /api/ai/status')).learnt.map(({ name, text }) => [name, text])),
      async stop() {
        open.delete(running);
        await running.stop();
      },
    };
  };
  const publish = (feed, entries) => store.recordFetch(feed.url, entries, { lastAttemptAt: clock.at, lastSuccessAt: clock.at, nextAttemptAt: clock.at + 1, failures: 0, error: null });
  const setTopics = (topics, by = 'person') => store.events.emit(EVENTS.topicsChanged, { interests: [], less: [], by, ...topics });
  const idOf = (title) => store.listItems(feeds).find((item) => item.title === title)?.id;
  return { dataDir, store, feeds, clock, model, start, publish, setTopics, idOf };
}

export async function until(check, what = 'condition') {
  for (let i = 0; i < 600; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`Timed out: ${what}`);
}

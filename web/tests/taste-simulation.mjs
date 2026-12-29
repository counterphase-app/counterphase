/**
 * Simulated readers for the taste graph, on the real server feature with a stand-in for the AI. A reader acts only on what
 * the front page shows, like a person, and there is a true answer for every item: whether this reader wants it. So the
 * figures also say something about items that were never shown. The same file runs on an older version, without subjects.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CONFIG_FORMAT } from '../server/config.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { JsonFile } from '../server/storage.mjs';
import { startFeature } from './server-door-helpers.mjs';

const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const START = new Date(2026, 10, 2, 8).getTime();
const WITHOUT_SUBJECTS = process.env.TASTE_WITHOUT_SUBJECTS === '1';
const TOPICS = ['Sport', 'Science', 'World', 'Culture', 'Woodworking'];
const PEOPLE = ['Anna Example', 'Ben Example', 'Cleo Example', 'Dan Example', 'Eve Example'];

/** The same every time, and different for every item. */
export const chance = (text) => Number.parseInt(createHash('md5').update(text).digest('hex').slice(0, 8), 16) / 2 ** 32;
const pick = (list, text) => list[Math.floor(chance(text) * list.length)];
const word = (text, n) => [...createHash('md5').update(`${text} ${n}`).digest('hex').slice(0, 7)].map((digit) => 'bcdfghklmnprstvz'[Number.parseInt(digit, 16)] + 'aeiou'[n]).join('');

/** One paper with many writers and topics, a weekly about one thing, and others beside them. */
export const SOURCES = [
  { name: 'Daily World', perDay: 12, people: PEOPLE, topics: ['Sport', 'Science', 'World', 'Culture'] },
  { name: 'Workshop Weekly', perDay: 4, people: ['Finn Example', 'Gil Example', 'Hana Example'], topics: ['Woodworking'], subjects: ['oak', 'hand plane', 'kitchen', 'varnish'] },
  { name: 'Timber Notes', perDay: 4, people: [''], topics: ['Woodworking'], subjects: ['oak', 'sawmill', 'varnish', 'pine'] },
  ...['Garden', 'Rails', 'Harbour', 'Stars', 'Essays', 'Wire'].map((name) => ({ name, perDay: 4, people: [''], topics: [''], subjects: [`${name} today`, `${name} history`, 'oak'].map((one) => one.toLowerCase()) })),
].map((source) => ({ ...source, url: `https://${source.name.toLowerCase().replace(' ', '')}.example/feed` }));
const FEEDS = SOURCES.map(({ name, url }) => ({ url, title: name }));

/**
 * @param {any} t
 * @param {{ days: number, wants: (item: { source: string, author: string, topic: string, subject: string, key: string }, day: number) => boolean,
 *   act?: 'dismiss' | 'ignore', seed?: number, onDay?: (run: any) => void | Promise<void>, onPrompt?: (prompt: any) => void }} reader   `act` is what happens to what is not wanted
 */
export async function simulate(t, { days, wants, act = 'dismiss', seed = 1, onDay = () => {}, onPrompt = () => {}, ai = { type: 'cli', cli: 'claude', model: 'default' } }) {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-taste-')));
  const clock = { at: START };
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  /** By title: what the item really is. */
  const truth = new Map();
  const ask = async ({ prompt }) => {
    const asked = JSON.parse(prompt);
    onPrompt(asked);
    const often = new Set(asked.habits?.often || []);
    const seldom = new Set(asked.habits?.seldom || []);
    return { text: JSON.stringify({ items: asked.items.map(({ n, title, source, personSignal }) => {
      const { topic, subject } = truth.get(title);
      const base = 40 + Math.floor(chance(title) * 20);
      const creatorBoost = personSignal?.engagement === 'high' ? 18 : personSignal?.engagement === 'medium' ? 8 : personSignal?.engagement === 'low' ? -8 : 0;
      const sourceBoost = personSignal?.engagement === 'high' || personSignal?.engagement === 'medium'
        ? 0
        : (often.has(source) ? 8 : seldom.has(source) ? -8 : 0);
      const importance = Math.max(0, Math.min(100, base + creatorBoost + sourceBoost));
      return { n, importance, summary: `About ${title}.`, ...(topic ? { topic } : {}), ...(subject && !WITHOUT_SUBJECTS ? { subjects: [subject] } : {}) };
    }) }) };
  };
  const config = { format: CONFIG_FORMAT, ai, interests: { status: 'chosen', topics: TOPICS }, accounts: null, feeds: FEEDS };
  const running = await startFeature(createAiModule({ tickMs: 3, quietMs: 0, minBatch: 1, settleMs: 0, askClaude: ask, askLocal: ask }), {
    dataDir, store, readConfig: async () => config, getFeeds: async () => FEEDS, now, settings: new JsonFile(path.join(dataDir, 'ai.json')), onWarning: assert.fail,
  });
  t.after(async () => {
    await running.stop();
    await store.close();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const call = (route, body, by = 'person') => running.routes.find((one) => `${one.method} ${one.path}` === route).handle({ body, by, query: new URLSearchParams() }).then((result) => result.body);
  const list = () => running.decorate(store.listItems(FEEDS));
  await call('POST /api/ai/settings', { dailyItems: 100 });

  async function untilRead() {
    for (let quiet = 0, tries = 0; quiet < 4 && tries < 400; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 4));
      const { state, waiting } = running.status();
      quiet = state === 'working' || waiting ? 0 : quiet + 1;
    }
  }
  async function publish(day) {
    for (const { name, url, perDay, people, topics, subjects = [''] } of SOURCES) {
      await store.recordFetch(url, Array.from({ length: perDay }, (_, n) => {
        const key = `${seed} ${name} ${day} ${n}`;
        const title = [0, 1, 2, 3, 4].map((one) => word(key, one)).join(' ');
        const item = { source: name, author: pick(people, `${key} by`), topic: pick(topics, `${key} about`), subject: pick(subjects, `${key} on`), key };
        truth.set(title, item);
        return { guid: key, url: `${new URL(url).origin}/${day}/${n}`, title, author: item.author, excerpt: '', body: 'word '.repeat(400), publishedAt: clock.at - Math.floor(chance(`${key} at`) * 20) * HOUR };
      }), { lastAttemptAt: clock.at, lastSuccessAt: clock.at, nextAttemptAt: clock.at + 1, failures: 0, error: null });
    }
  }

  const results = [];
  for (let day = 0; day < days; day += 1) {
    clock.at = START + day * DAY;
    await publish(day);
    list();
    await call('POST /api/ai/front-page', { reason: 'open' });
    await untilRead();
    clock.at += HOUR;
    await call('POST /api/ai/front-page', { reason: 'open' });
    const items = list();
    const of = (item) => truth.get(item.title);
    const { top, more } = running.status().frontPage;
    const page = [...top, ...more].map((id) => items.find((item) => item.id === id));
    const fresh = items.filter(({ publishedAt, status }) => status === 'active' && publishedAt > clock.at - DAY);
    const places = fresh.flatMap((item, index) => (wants(of(item), day) ? [index + 1] : []));
    results.push({
      page: page.map(of), wantedOnPage: page.filter((item) => wants(of(item), day)).length, size: page.length, fresh: fresh.map(of),
      places, of: fresh.length,
    });
    const seen = [];
    for (const item of page) {
      if (wants(of(item), day)) {
        await store.applyChanges({ changes: [{ id: item.id, read: true }] });
        await call('POST /api/ai/visit', { id: item.id, opened: true, original: false, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true });
      } else if (act === 'dismiss') await store.applyChanges({ changes: [{ id: item.id, status: 'done' }] });
      else seen.push(item.id);
    }
    clock.at += HOUR;
    await call('POST /api/ai/front-page', { reason: 'new', from: running.status().frontPage.id, seen });
    await onDay({ day, call, list, store, running });
  }
  const mean = (numbers) => numbers.reduce((sum, one) => sum + one, 0) / numbers.length;
  /** Over the last days, when there was something to learn from. */
  const late = results.slice(Math.floor(days / 2));
  return {
    results, call, list, store, running, clock, dataDir, truth,
    figures: { place: mean(late.flatMap(({ places }) => places)), of: mean(late.map(({ of }) => of)), onPage: mean(late.map(({ wantedOnPage }) => wantedOnPage)), size: mean(late.map(({ size }) => size)), sources: mean(late.map(({ page }) => new Set(page.map(({ source }) => source)).size)) },
  };
}

/** What each reader wants. The last three are those for whom links could do harm. */
export const READERS = {
  'likes one writer of a mixed paper': { wants: ({ author, source }) => source === 'Daily World' && author === 'Anna Example' },
  'likes a paper, but not its sport': { wants: ({ source, topic }) => source === 'Daily World' && topic !== 'Sport' },
  'likes one subject in many places': { wants: ({ subject }) => subject === 'oak' },
  'likes all of one source': { wants: ({ source }) => source === 'Workshop Weekly' },
  'chooses at random': { wants: ({ key }) => chance(`${key} random`) < 0.3 },
  'likes short spells: another writer every 4 days': { wants: ({ source, author }, day) => source === 'Daily World' && author === PEOPLE[Math.floor(day / 4) % PEOPLE.length] },
  'passes over instead of dismissing, one writer': { act: 'ignore', wants: ({ author, source }) => source === 'Daily World' && author === 'Anna Example' },
};

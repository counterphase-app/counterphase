/** The AI feature on its own, with stand-ins for every model and a real settings file. */
import { LABEL_SYSTEM_PROMPT } from '../server/modules/ai/prompt.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { JsonFile } from '../server/storage.mjs';
import { startFeature } from './server-door-helpers.mjs';
import { fakeCredentials, until } from './server-mail-helpers.mjs';

export { until };
export const T0 = new Date(2026, 11, 13, 21).getTime();
export const FEED = { url: 'https://a.example/feed', title: 'Alpha' };
export const CLAUDE = { type: 'cli', cli: 'claude', model: 'default' };
export const CODEX = { type: 'cli', cli: 'codex', model: 'default' };
export const OLLAMA = { type: 'local', server: 'ollama', model: 'small:1b' };
export const OPENAI = { type: 'api', provider: 'openai', model: 'default' };
export const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
export const ok = { lastAttemptAt: T0, lastSuccessAt: T0, nextAttemptAt: T0 + 1, failures: 0, error: null };
export const entry = (n) => ({ guid: `g${n}`, url: `https://x.example/${n}`, title: `Post ${n}`, author: '', excerpt: '', body: `Something really happened in a town by the sea last week, says report number ${n} of many.`, publishedAt: T0 - n * 60_000 });
// With a reason, as the sorting prompt asks for every importance of 40 or more: the Feed's top needs one (shared/feed-decision.js).
export const good = ({ prompt }) => ({ text: JSON.stringify({ items: JSON.parse(prompt).items.map(({ n, text }) => ({ n, importance: 50, summary: text, why: 'A concrete new development.' })) }) });

export async function tempDir(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-ai-jobs-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

/** `replies` by name of the AI: claude, codex, ollama or the provider of a key. Each gets the request and can throw. */
/** `context`: more of what other features give, such as `selectivity` or `favourites`. */
export async function setUp(t, { config = {}, replies = {}, clock = { at: T0 }, dataDir, options = {}, context = {} } = {}) {
  dataDir ||= await tempDir(t);
  const file = createConfigFile(dataDir);
  await file.write({ format: CONFIG_FORMAT, interests: null, accounts: null, feeds: [FEED], ...(await file.read().then(({ ai }) => (ai ? { ai } : {}))), ...config });
  const asked = [];
  const answer = (name) => async (request) => {
    asked.push({ by: name, model: request.model, isLabels: request.systemPrompt === LABEL_SYSTEM_PROMPT, isReview: /^Review which items deserve attention/.test(request.systemPrompt), titles: request.prompt.startsWith('{') ? JSON.parse(request.prompt).items?.map(({ title }) => title) : undefined });
    return (await replies[name]?.(request)) || good(request);
  };
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  const credentials = fakeCredentials();
  const start = async () => {
    const running = await startFeature(createAiModule({
      askClaude: answer('claude'), askCodex: answer('codex'), askLocal: (request) => answer(request.server)(request), askCloud: (request) => answer(request.provider)(request),
      checkKey: async () => {}, detect: async () => ({ clis: [], local: [] }), platform: 'darwin', credentials, tickMs: 5, quietMs: 0, minBatch: 1, ...options,
    }), { dataDir, store, readConfig: file.read, getFeeds: async () => [FEED], now, settings: new JsonFile(path.join(dataDir, 'modules', 'ai.json'), { now }), onWarning: (message) => { throw new Error(message); }, ...context });
    t.after(() => running.stop());
    return {
      ...running,
      call: (route, body, by = 'person') => running.routes.find(({ method, path: where }) => `${method} ${where}` === route).handle({ body, by, query: new URLSearchParams() }).then((result) => result.body),
      add: (...numbers) => store.recordFetch(FEED.url, numbers.map(entry), ok),
      summaries: () => running.decorate(store.listItems([FEED])).filter(({ summaryBy }) => summaryBy).map(({ title, summaryBy }) => [title, summaryBy]),
    };
  };
  return { asked, replies, clock, store, credentials, start, dataDir, file, change: async (changes) => file.write({ ...(await file.read()), ...changes }) };
}

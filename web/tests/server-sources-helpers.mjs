/** Shared by the sources tests. A whole server on a temporary folder, with a pretend internet. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createConfigFile, CONFIG_FORMAT } from '../server/config.mjs';
import { startServer } from '../server/run-server.mjs';
import sources from '../server/modules/sources/index.mjs';
import { createServerAdapter, openServerSession } from '../src/adapter/serverAdapter.js';
import { createStore } from '../src/state/store.js';

/** For servers with the real clock, whose lists only have what is recent. */
export const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString();

export async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-sources-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

/**
 * @param {Record<string, string | object | ((url: string, options: any) => any)>} pages   Address without its query -> body, or an answer
 */
export function pretendInternet(pages) {
  const requests = [];
  const fetchFn = async (input, options = {}) => {
    const url = new URL(input).href;
    requests.push({ url, options });
    const page = pages[url] ?? pages[url.split('?')[0]];
    const answer = typeof page === 'function' ? await page(url, options) : page;
    const { status = 200, headers = {}, body = answer, url: finalUrl = url } = answer?.status || answer?.headers || typeof answer?.body === 'string' ? answer : {};
    if (answer === undefined) return { status: 404, url, headers: {}, body: Buffer.alloc(0) };
    return { status, url: finalUrl, headers, body: Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body ?? '')) };
  };
  return { pages, requests, fetchFn };
}

export async function launch(t, { pages = {}, feeds = [], dataDir, modules = [sources] } = {}) {
  dataDir ||= await tempDir(t);
  const config = createConfigFile(dataDir);
  await config.write({ format: CONFIG_FORMAT, ai: { type: 'none' }, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds });
  const internet = pretendInternet(pages);
  const warnings = [];
  const running = await startServer({ dataDir, port: 0, fetchFn: internet.fetchFn, modules, refreshInBackground: false, onWarning: (message) => warnings.push(message) });
  const close = () => running.close();
  t.after(close);
  const { origin, hash } = new URL(running.url);
  const call = (pathname, options = {}) =>
    fetch(`${origin}${pathname}`, { ...options, headers: { ...options.headers, ...(options.method === 'POST' ? { Origin: origin } : {}) } });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: call });
  const adapter = createServerAdapter({ token, fetchFn: call });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  async function refresh() {
    await store.syncServer({ requestRefresh: true });
    for (let i = 0; i < 200 && store.getState().server.refreshing; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await store.syncServer();
    }
    return store.getState();
  }
  return { dataDir, config, internet, warnings, adapter, store, refresh, close, ask: adapter.callFeature };
}

export const rss = (title, ...items) =>
  `<rss version="2.0" xmlns:itunes="i" xmlns:psc="p" xmlns:podcast="q"><channel><title>${title}</title><link>https://site.example/</link>${items.map((item) => `<item>${item}</item>`).join('')}</channel></rss>`;

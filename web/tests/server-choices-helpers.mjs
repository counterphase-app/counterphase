/** A store with the choices feature, mail in two accounts, an article and a note. Synthetic data only. */
import fs from 'node:fs/promises';
import path from 'node:path';

import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { startModules } from '../server/module-host.mjs';
import choices from '../server/modules/choices/index.mjs';
import { T0, tempDir } from './server-mail-helpers.mjs';

export const HOME = { id: 'a'.repeat(12), type: 'mail', label: 'Home' };
export const WORK = { id: 'b'.repeat(12), type: 'mail', label: 'Work' };
export const FEED = { url: 'https://site.example/feed', title: 'Site' };

export const mail = (externalId, { sender = 'ada@one.example', thread = [externalId], ...more } = {}) => ({
  externalId, kind: 'mail', sourceLabel: 'Mail', title: `Letter ${externalId}`, author: `Someone <${sender}>`, sender, folder: 'INBOX', thread, body: 'Text', publishedAt: T0, ...more,
});

export async function openChoices(t, { dataDir, modules = [], accounts = [HOME, WORK], feeds = [FEED], by = 'person' } = {}) {
  dataDir ||= await tempDir(t);
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  const book = path.join(dataDir, 'modules', 'mail.json');
  await fs.writeFile(book, JSON.stringify({ format: 'counterphase-mail-1', accounts }), { flag: 'wx' }).catch(() => {});
  const store = await openFeedStore({ dataDir, now: () => T0 });
  const features = await startModules([choices, ...modules], {
    dataDir, store, doors: openDoors(store), now: () => T0, readConfig: async () => ({ feeds }), getFeeds: async () => feeds, fetchFn: assertNoFetch, onWarning: (message) => { throw new Error(message); },
  });
  const stop = async () => {
    await features.stop();
    await store.close();
  };
  t.after(stop);
  const call = (route, body, who = by) => {
    const method = body === undefined ? 'GET' : 'POST';
    return features.getRoutes(`/api/choices/${route}`)[method].handle({ body, by: who, query: new URLSearchParams() }).then((answer) => answer.body);
  };
  return {
    dataDir, store, features, stop, call,
    add: (account, entries) => store.upsertItems(`mail:${account.id}`, entries, { complete: true }),
    /** Why each item is private, by title. */
    reasons: () => Object.fromEntries(store.listItems(feeds).filter((item) => item.private).map(({ title, private: { by: reason } }) => [title, reason])),
    idOf: (title) => store.listItems(feeds).find((item) => item.title === title)?.id,
    openAll: async () => {
      for (const { id } of accounts) await call('account', { account: id, ai: 'agent' });
    },
  };
}

const assertNoFetch = () => {
  throw new Error('Nothing may be fetched here.');
};

export const article = (number, more = {}) => ({ guid: `g${number}`, url: `https://site.example/${number}`, title: `Article ${number}`, author: 'Someone', excerpt: 'Short', body: 'Text', publishedAt: T0 - number, ...more });
export const ok = { lastAttemptAt: T0, lastSuccessAt: T0, nextAttemptAt: T0 + 1, failures: 0, error: null };

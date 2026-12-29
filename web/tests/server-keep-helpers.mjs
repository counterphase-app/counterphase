/** A store with a clock that the test moves, and one feed, one podcast and one mailbox. */
import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { tempDir } from './server-mail-helpers.mjs';

export const DAY = 86_400_000;
export const T0 = Date.UTC(2026, 11, 13, 12);
export const FEED = { url: 'https://site.example/feed', title: 'Site' };
export const CAST = { url: 'https://cast.example/feed', title: 'Cast', module: 'podcasts' };
export const FEEDS = [FEED, CAST];
const WORK = 'a'.repeat(12);

export const article = (name, publishedAt, more = {}) => ({ guid: name, url: `https://site.example/${name}`, title: `Article ${name}`, author: 'Ada', excerpt: `About ${name}`, body: `The long text of ${name}.`, publishedAt, ...more });
export const episode = (name, publishedAt, more = {}) => article(name, publishedAt, { kind: 'podcast', url: `https://cast.example/${name}`, title: `Episode ${name}`, media: { url: `https://cast.example/${name}.mp3`, mimeType: 'audio/mpeg', durationSec: 1000 }, ...more });
export const letter = (externalId, publishedAt, more = {}) => ({ externalId, kind: 'mail', sourceLabel: 'Work', title: `Letter ${externalId}`, author: 'Bo <bo@mail.example>', sender: 'bo@mail.example', folder: 'INBOX', thread: [externalId], body: `The text of ${externalId}.`, publishedAt, ...more });

/** @param {any} t @param {{ dataDir?: string, at?: number }} [options] */
export async function openKeep(t, { dataDir, at = T0 } = {}) {
  const clock = { at };
  const dir = dataDir || (await tempDir(t));
  let store = await openFeedStore({ dataDir: dir, now: () => clock.at });
  t.after(() => store.close());
  const status = () => ({ lastAttemptAt: clock.at, lastSuccessAt: clock.at, nextAttemptAt: clock.at + 1, failures: 0, error: null });
  const app = {
    dataDir: dir,
    clock,
    get store() {
      return store;
    },
    get doors() {
      return openDoors(store);
    },
    async restart() {
      await store.close();
      store = await openFeedStore({ dataDir: dir, now: () => clock.at });
    },
    /** One hour after the other, as the server does, so that the clock is trusted. */
    async live(days) {
      for (let day = 1; day <= days; day += 1) {
        clock.at += DAY;
        await store.maintain();
      }
    },
    feed: (entries, source = FEED) => store.recordFetch(source.url, entries, { ...status(), ...(source.module ? { module: source.module } : {}) }),
    mail: (entries, options) => store.upsertItems(`mail:${WORK}`, entries, options),
    list: () => store.listItems(FEEDS),
    titles: () => store.listItems(FEEDS).map(({ title }) => title.split(' ').at(-1)).sort(),
    find: (name) => store.listItems(FEEDS).find(({ title }) => title.endsWith(` ${name}`)),
    change: (id, patch, by = 'person') => store.applyChanges({ changes: [{ id, ...patch }] }, { by }),
  };
  return app;
}

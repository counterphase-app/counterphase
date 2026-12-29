/** The invented things of search-set.mjs, lived through day by day, so that what is left of them is what a person has. */
import fs from 'node:fs/promises';
import path from 'node:path';

import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { itemIdOf } from '../server/item-id.mjs';
import { startModules } from '../server/module-host.mjs';
import choices from '../server/modules/choices/index.mjs';
import { createFinding } from '../server/modules/mail/finding.mjs';
import reading from '../server/modules/reading/index.mjs';
import reminders from '../server/modules/reminders/index.mjs';
import search from '../server/modules/search/index.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { tempDir } from './server-mail-helpers.mjs';

const DAY = 86_400_000;
export const T0 = new Date(2026, 11, 14, 12).getTime();
export const ACCOUNTS = { Home: 'a'.repeat(12), Work: 'b'.repeat(12), Family: 'c'.repeat(12) };
const dayOf = (at) => new Date(at).toLocaleDateString('sv');
const slug = (text) => text.toLowerCase().replace(/[^a-z]+/g, '-');
const feedOf = ({ kind, source }) => (kind === 'video' ? `https://www.youtube.com/feeds/videos.xml?channel_id=${slug(source)}` : `https://${slug(source)}.example/feed`);

/** Finding in mail as the mail feature does it, without a mailbox to connect to. */
const mailFeature = (accounts) => ({
  id: 'mail',
  async start({ mailbox: table, store, now }) {
    const isMarked = ({ id, source, role, data, thread }) => Boolean(store.privacy.causeOfMail({ id, sourceId: source, sender: data.from.address, folder: role === 'inbox' ? 'INBOX' : 'Archive', thread }));
    const finding = createFinding({ table, now, accounts: () => accounts.map(({ id, label }) => ({ source: `mail:${id}`, label })), isMarked, asItem: (row) => row, withBox: async () => {}, alone: async () => {} });
    return { findable: finding.findable };
  },
});

/**
 * @param {any} t
 * @param {{ things?: import('./search-set.mjs').Thing[], askAi?: Function, modules?: any[], closed?: string[], dataDir?: string }} [options]   `closed` are the accounts that no agent may read
 */
export async function openWorld(t, { things = [], askAi, modules = [], closed = [], dataDir } = {}) {
  dataDir ||= await tempDir(t);
  const clock = { at: T0 - 95 * DAY };
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  const doors = openDoors(store);
  const accounts = Object.entries(ACCOUNTS).map(([label, id]) => ({ id, label }));
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'modules', 'mail.json'), JSON.stringify({ format: 'counterphase-mail-1', accounts: accounts.flatMap(({ id, label }) => [{ id, type: 'mail', label }]) }));
  const feeds = [...new Map(things.filter(({ kind }) => ['reading', 'video', 'podcast', 'social'].includes(kind)).map((one) => [feedOf(one), { url: feedOf(one), title: one.source }])).values()];
  const asked = [];
  const ai = { id: 'ai', start: async () => ({ askAs: async (job, request, options) => {
    asked.push({ job, ...request });
    if (!askAi) throw new AiError('attention', 'Counterphase needs an AI. Choose one in Settings.');
    if (!request.ids.every((id) => doors.agents.getItem(id) || doors.agents.getGone(id))) throw new AiError('withdrawn', 'An item is no longer there.');
    return { by: 'Test', ...(await askAi(request, job, options)) };
  } }) };
  const started = await startModules([choices, mailFeature(accounts), reading, reminders, ai, search, ...modules], {
    dataDir, store, doors, now, readConfig: async () => ({ feeds }), getFeeds: async () => feeds, fetchFn: /** @type {any} */ (() => { throw new Error('Nothing may be fetched here.'); }), onWarning: (message) => { throw new Error(message); },
  });
  t.after(async () => {
    await started.stop();
    await store.close();
  });
  const call = (route, body, by = /** @type {const} */ ('person')) => started.getRoutes(route)[body === undefined ? 'GET' : 'POST'].handle({ body, by, query: new URLSearchParams() }).then((result) => result.body);
  for (const { id } of accounts) await store.choose([['account', `mail:${id}`, { ai: 'agent' }], ['account', `calendar:${id}`, { ai: 'agent' }]].map(([kind, key, value]) => [kind, key, closed.includes(id) ? { ai: 'none' } : value]), { by: 'person' });

  const ids = new Map();
  for (const { id } of accounts) store.mail.saveFolders(`mail:${id}`, [{ path: 'INBOX', name: 'Inbox', role: 'inbox' }, { path: 'Archive', name: 'Archive', role: 'archive' }]);
  const status = () => ({ lastAttemptAt: now(), lastSuccessAt: now(), nextAttemptAt: now() + 1, failures: 0, error: null });

  const add = {
    /** The things of one source, as it is read once a day. */
    async feed(list) {
      const [one] = list;
      await store.recordFetch(feedOf(one), list.map(({ n, title, author, source, text, kind }) => {
        const url = `https://${slug(source)}.example/${n}`;
        return { guid: `g${n}`, url, title, author: author === source ? '' : author, excerpt: text, body: text, publishedAt: now(), kind, ...(kind === 'podcast' || kind === 'video' ? { media: { url: `${url}.mp3`, mimeType: 'audio/mpeg', durationSec: 1000 } } : {}) };
      }), { ...status(), ...(one.kind === 'podcast' ? { module: 'podcasts' } : {}) });
    },
    async mail({ n, source, title, author, text, days }) {
      const account = `mail:${ACCOUNTS[source] || ACCOUNTS.Home}`;
      const externalId = `m${n}`;
      const id = itemIdOf(account, externalId);
      const from = { name: author, address: `${slug(author)}@mail.example` };
      const isNew = days <= 30;
      if (isNew) await store.upsertItems(account, [{ externalId, kind: 'mail', sourceLabel: source, title, author: `${author} <${from.address}>`, sender: from.address, folder: 'INBOX', thread: [externalId], excerpt: text, body: text, publishedAt: now() }]);
      store.mail.add(account, isNew ? 'INBOX' : 'Archive', [{ uid: n + 1, id, at: now(), isSeen: true, isAnswered: false, thread: [externalId], data: { externalId, title, author, from, to: [], cc: [], excerpt: text, text, files: [], messageId: '' } }]);
      return id;
    },
    async event({ n, source, title, author, text, days }) {
      const account = `calendar:${ACCOUNTS[source] || ACCOUNTS.Home}`;
      const startsAt = T0 - days * DAY;
      await store.upsertItems(account, [{ externalId: `e${n}`, kind: 'event', sourceLabel: source, title, author, excerpt: text, body: text, publishedAt: startsAt, extra: { when: new Date(startsAt).toDateString(), startsAt, endsAt: startsAt + 3_600_000, allDay: false } }]);
      return itemIdOf(account, `e${n}`);
    },
    async note({ n, title, text }) {
      await doors.person.applyChanges({ notes: [{ id: `note-local-${n}`, title, body: text, status: 'active' }] }, { by: 'person' });
      return `note-local-${n}`;
    },
    reminder: async ({ title, text, days }) => (await call('/api/reminders/add', { title, note: text, day: dayOf(T0 - days * DAY) })).id,
    async highlight({ n, title, author, text }) {
      const id = `hl-${String(n).padStart(16, '0')}`;
      await call('/api/reading/highlight', { id, item: `feed-${String(n).padStart(24, '0')}`, quote: title, note: text, title: author, source: 'A book' });
      return id;
    },
  };
  async function use({ did, title }, id) {
    if (did === 'opened') await doors.person.applyChanges({ changes: [{ id, read: true }] }, { by: 'person' });
    if (did === 'saved') await doors.person.applyChanges({ changes: [{ id, saved: true }] }, { by: 'person' });
    if (did === 'answered') store.noteUse(id, 'answered');
    if (did === 'played' || did === 'unfinished') store.noteUse(id, 'played', { positionSec: did === 'played' ? 1000 : 400 });
    if (!id) throw new Error(`“${title}” did not arrive.`);
  }
  /** Adds things at the time of each, and lets the days pass as the server does. */
  async function live(list) {
    const days = Map.groupBy(list, ({ days: ago }) => Math.max(0, ago));
    for (let ago = Math.max(0, ...days.keys()); ago >= 0; ago -= 1) {
      clock.at = T0 - ago * DAY;
      const today = days.get(ago) || [];
      const fromFeeds = today.filter(({ kind }) => !add[kind]);
      for (const part of Map.groupBy(fromFeeds, feedOf).values()) await add.feed(part);
      if (fromFeeds.length) for (const { id, title } of doors.person.listAll().values()) ids.set(title, id);
      for (const one of today) {
        if (add[one.kind]) ids.set(one.title, await add[one.kind](one));
        if (one.did) await use(one, ids.get(one.title));
      }
      if (today.length || !(ago % 5)) await store.maintain();
    }
    clock.at = T0;
  }
  await live(things);
  // As the page does when it opens. The store then knows the names of the feeds.
  doors.person.listItems(feeds);
  return { dataDir, status: started.status, store, doors, asked, clock, ids, call, live, feeds, find: (query, more = {}) => call('/api/search/find', { query, ...more }), help: (query, more = {}) => call('/api/search/help', { query, run: 'page-1', ...more }) };
}

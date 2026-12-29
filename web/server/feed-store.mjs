/**
 * Feed items and what the person did with them.
 *
 * Everything is in memory, and in the database. Each change writes only the records that changed.
 */
import { indexSeries } from './series.mjs';
import { linkKey } from '../src/shared/linkKey.js';
import { INITIAL_FEED_DAYS, INTAKE_TRANCHE_SIZE, MIN_INITIAL_FEED_ENTRIES } from '../src/shared/intake.js';
import { isSocialPostAddress, itemType } from '../src/shared/itemType.js';
import { withoutQuoteFallback } from '../src/shared/quoteFallback.js';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { BASIS_TYPES, MAX_BASIS, openBasis } from './based-on.mjs';
import { openChoices } from './choices.mjs';
import { EVENTS, ITEM_KINDS } from './contract.mjs';
import { BACKUP_FILE, DATABASE_FILE, copyDatabase, emptyLog, eraseFromCopies, hasDailyBackup, openDatabase, openSearch, openTable, openWords, passiveCheckpoint, saveAll, walFileSize, writeBackup } from './database.mjs';
import { CounterphaseError } from './errors.mjs';
import { itemIdOf } from './item-id.mjs';
import { ACTIVE_PLACE_LIMIT, FEED_MODULES, isPublication, moduleForFeed, moduleOfItem } from './item-modules.mjs';
import { openAttempts } from './modules/ai/attempts.mjs';
import { dayOf } from './modules/ai/day.mjs';
import { describeChoices, describeItems, describeNote } from './modules/keep/describe.mjs';
import { createUndo } from './modules/keep/undo.mjs';
import { openJournal } from './modules/keep/journal.mjs';
import { openKeeping } from './modules/keep/keeping.mjs';
import { giveBack, measure } from './modules/keep/space.mjs';
import { sourceMark, openDeleted } from './modules/keep/tables.mjs';
import { isFeedItem, isKept } from './modules/keep/limits.mjs';
import { openMailTable } from './modules/mail/table.mjs';
import { createOldFiles, eraseFromFiles } from './old-files.mjs';
import { createStoryCopies, preferStory } from './modules/stories/copies.mjs';
import { createPrivacy, isPublicSource } from './privacy.mjs';
import { clip } from './text.mjs';
import { initialsOf } from '../src/shared/initials.js';

export const MAX_NOTE_CHARS = 100_000;
const MAX_SERVED_ACTIVE = 300;
const MAX_SERVED_DONE = 100;
const MAX_NOTES = 1000;
const MAX_CHANGES = 1000;
const MAX_DROPPED_OWN = 40;
const LEGACY_UNDATED_FEED_ENTRIES = 25;
const DAY_MS = 86_400_000;
const STATE_MAX_AGE_MS = 90 * DAY_MS;
const BACKUP_EVERY_MS = DAY_MS;
const WAL_CHECKPOINT_INTERVAL_MS = 15_000;
const WAL_PASSIVE_THRESHOLD_BYTES = 256 * 1024;
const WAL_CAP_BYTES = 16 * 1024 * 1024;
const WAL_HARD_CAP_BYTES = 32 * 1024 * 1024;
/** What a feature may keep here, besides items and states. */
const FEATURE_TABLES = ['ai_results', 'ai_signals', 'ai_state', 'rules', 'rule_changes', 'rule_verdicts', 'calendars', 'calendar_objects', 'calendar_changes', 'reminders', 'tracker_state', 'work', 'messages', 'notifications', 'agent_events', 'ask_conversations', 'taste_things', 'taste_links', 'taste_choices', 'local_labels', 'label_rules', 'label_priorities'];

const ITEM_ID_RE = /^(?:feed|src)-[0-9a-f]{24}$/;
const SOURCE_ID_RE = /^[a-z][\w:.-]{0,199}$/i;
const NOTE_ID_RE = /^note-local-[\w-]{1,60}$/;
const STATUSES = ['active', 'later', 'done'];
const SAVED_BUCKETS = ['top-picks', 'coming-up', 'someday', 'read-later'];
const TONES = ['amber', 'teal', 'violet', 'blue', 'coral', 'green', 'rose'];

/**
 * @typedef {Object} StoredItem
 * @property {string} id
 * @property {string} feedUrl
 * @property {string} guid
 * @property {string} linkKey
 * @property {string} [url]
 * @property {string} title
 * @property {string} author
 * @property {string} excerpt
 * @property {string} body
 * @property {number} publishedAt
 * @property {number} lastSeenAt
 * @property {number} [firstSeenAt]   When it was first stored. Set once; older items have none. Only the person's lists carry it
 * @property {string[]} [alsoIn]    Other feeds that carried the same article
 * @property {string} [sourceId]    Set for items from a source module instead of a plain feed
 * @property {string} [sourceLabel]
 * @property {string} [kind]        'reading' when missing
 * @property {string} [module]      Of the feed, when it came from one. See item-modules.mjs
 * @property {import('./contract.mjs').ItemMedia} [media]
 * @property {string} [picture]     Its address on the site of the publisher. The page gets it only in what Ask wrote, as a link for the exported file, and never uses it as the source of an image
 * @property {Record<string, string | number | boolean>} [extra]
 * @property {string} [sender]      These three only of a mail
 * @property {string} [folder]
 * @property {string[]} [thread]
 * @property {number} [awayUntil]   Stays in the lists until then, because the person was away
 *
 * @typedef {{ id: string, kind: string, module: string, title: string, author: string, source: string, at: number, url?: string, status: string, saved?: boolean,
 *   did?: any, usedAt?: number, when?: string, event?: string, summary?: string, isHere: boolean, private?: { by: string } }} Entry   One line of `listAll`
 *
 * @typedef {{ status?: string, saved?: boolean, pinned?: boolean, read?: boolean, savedBucket?: string,
 *   userNote?: string, updatedAt: number }} ItemState
 */

const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);

export { linkKey };

/**
 * @param {{ dataDir: string, now?: () => number }} options
 */
export async function openFeedStore({ dataDir, now = Date.now }) {
  const { db, quarantined, restoredAt } = await openDatabase({ dataDir, now });
  const dbFile = path.join(dataDir, DATABASE_FILE);
  let isIdle = () => true;
  let walCheckpointing = false;
  async function checkpointWal({ force = false, capBytes = WAL_CAP_BYTES, hardCapBytes = WAL_HARD_CAP_BYTES, minBytes = WAL_PASSIVE_THRESHOLD_BYTES } = {}) {
    if (!db.isOpen || walCheckpointing) return { ran: false, reason: 'unavailable' };
    walCheckpointing = true;
    try {
      const size = await walFileSize(dbFile);
      if (!force && size < minBytes) return { ran: false, reason: 'small', size };
      const overCap = size >= capBytes;
      if (!force && !overCap && !isIdle()) return { ran: false, reason: 'busy', size };
      if (overCap) {
        // Always attempt a non-blocking PASSIVE checkpoint once the WAL crosses the cap, even while busy.
        const passive = passiveCheckpoint(db);
        const afterPassive = await walFileSize(dbFile);
        if (isIdle() || afterPassive >= hardCapBytes) {
          const result = emptyLog(db);
          return { ran: true, mode: 'TRUNCATE', size, afterPassive, passive, result };
        }
        return { ran: true, mode: 'PASSIVE', size, afterPassive, result: passive };
      }
      const result = passiveCheckpoint(db);
      return { ran: true, mode: 'PASSIVE', size, result };
    } finally {
      walCheckpointing = false;
    }
  }
  const walTimer = setInterval(() => void checkpointWal().catch(() => {}), WAL_CHECKPOINT_INTERVAL_MS);
  walTimer.unref();
  const tables = Object.fromEntries(['items', 'feeds', 'states', 'notes', 'brief_added', 'kept_own', ...FEATURE_TABLES].map((name) => [name, openTable(db, name)]));
  const search = openSearch(db);
  const words = openWords(db, 'search', { title: 'title', author: 'author', note: 'note', text: 'text' });
  const basis = openBasis(db);
  const deletedOnPurpose = openDeleted(db);
  const mail = openMailTable(db, (work) => saveAll(db, work));
  const aiAttempts = openAttempts(db, (work) => saveAll(db, work));
  const readMeta = db.prepare('SELECT value FROM meta WHERE key = ?');
  const writeMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  const meta = {
    read: (key) => JSON.parse(readMeta.get(key)?.value ?? 'null'),
    write: (key, value) => writeMeta.run(key, JSON.stringify(value)),
  };

  /** @type {Map<string, StoredItem>} */
  let items = tables.items.read();
  /** @type {Map<string, any>} */
  const feedStatus = tables.feeds.read();
  /** @type {Map<string, ItemState>} */
  let states = tables.states.read();
  /** @type {Map<string, any>} */
  let notes = tables.notes.read();
  /** @type {Map<string, { day: string, addedAt: number }>} */
  let briefAdded = tables.brief_added.read();
  /** Browser time zone when known, so today's Brief day matches the person's clock. */
  let briefTimeZone;

  /** The records as they are in the database. A changed record is another object, except for the two fields kept here. */
  const stored = {
    items: new Map([...items].map(([id, item]) => [id, asStored(item)])),
    feeds: new Map(feedStatus),
    states: new Map(states),
    notes: new Map(notes),
    brief_added: new Map(briefAdded),
  };

  const todayBriefDay = (at = now()) => dayOf(at, briefTimeZone);
  const activeBriefDay = (id, at = now()) => {
    const entry = briefAdded.get(id);
    return entry?.day && entry.day >= todayBriefDay(at) ? entry.day : '';
  };
  const stateWithBrief = (id, state, at = now()) => {
    const day = activeBriefDay(id, at);
    return day ? { ...state, briefDay: day } : state;
  };

  const oldFiles = createOldFiles({ dataDir, now });
  const old = await oldFiles.read(meta.read('old_files')?.checksums || {}).catch((err) => {
    db.close();
    throw err;
  });
  if (old) quarantined.push(...old.quarantined);
  if (old?.isNew) {
    try {
      addOldFiles(old);
    } catch (err) {
      db.close();
      throw err;
    }
  }

  // Lets a browser skip an unchanged download. The random part separates server runs.
  const runId = crypto.randomBytes(6).toString('hex');
  let revision = 1;
  /** What the person just took out of what they kept of a removed source, for its Undo. */
  const droppedOwn = new Map();
  /** Items that stay on the open page although an agent removed their source: id -> the name of it. */
  let held = {};
  /** @type {{ count: number, at: number } | null} */
  let leftAlone = null;
  const events = new EventEmitter();
  events.setMaxListeners(50);

  const choices = openChoices(db);
  /** The names of feeds, as they were last listed. */
  const feedTitles = new Map();
  const journal = openJournal(db);
  const keeping = openKeeping({ db, meta, items: () => items, states: () => states, basis, titleOf: ({ feedUrl }) => feedTitles.get(feedUrl), held: () => journal.held() });
  const { history } = keeping;
  /** What is gone and still in the history is judged like everything else. @type {Map<string, any> | null} */
  let judged = null;
  const privacy = createPrivacy({ items: () => (judged ||= new Map([...history.all, ...items])), notes: () => notes, choices, basis });

  const stories = createStoryCopies();
  const storyArticles = new Map();
  const storySorters = new Map();
  let storyInputs = new Map();
  let rescanStories = true;
  let correspondents = new Set();
  let favourites = () => [];
  /** A better name for a source than its feed's title, from the reading feature. Empty keeps the title. */
  let sourceNames = () => '';
  let linkedCorrespondents = () => false;
  events.on('story-correspondents', (check) => {
    linkedCorrespondents = check;
    rescanStories = true;
    revision += 1;
  });

  function refreshStories() {
    const addresses = mail.correspondents();
    if (correspondents !== addresses) {
      if (addresses.size !== correspondents.size || [...addresses].some((address) => !correspondents.has(address))) rescanStories = true;
      correspondents = addresses;
    }
    if (!rescanStories) return;
    rescanStories = false;
    const allowed = (item) => !privacy.isPrivate(item.id) && !linkedCorrespondents(item, correspondents)
      && ![item.sender || item.author?.toLowerCase(), ...(item.storyMail?.replyTo || [])].some((address) => correspondents.has(address));
    const next = new Map();
    for (const [id, item] of items) {
      if (!['reading', 'social', 'mail'].includes(item.kind || 'reading') || item.kind === 'mail' && !item.storyMail) continue;
      next.set(id, { item, article: storyArticles.get(id)?.url === item.url ? storyArticles.get(id) : undefined, allowed: allowed(item) });
    }
    const same = (a, b) => a?.allowed === b.allowed && a.article === b.article && isSameItem(a.item, b.item);
    for (const [id, before] of storyInputs) {
      if (next.has(id) && same(before, next.get(id))) continue;
      stories.remove(id);
      storyInputs.delete(id);
    }
    for (const [id, value] of next) {
      if (!storyInputs.has(id)) stories.add(value.item, value.article, () => value.allowed);
    }
    storyInputs = next;
  }

  function storyOf(id) {
    refreshStories();
    return stories.groupFor(id);
  }

  function storyMembers(id) {
    return storyOf(id)?.members.map((one) => one.id) || [id];
  }

  function storyRepresentative(members) {
    const stars = new Set(favourites().map((name) => name.trim().toLowerCase()));
    const favourite = ({ author, feedUrl, sourceLabel, publisherName }) =>
      [author, feedTitles.get(feedUrl), sourceLabel, publisherName].some((name) => stars.has(name?.trim().toLowerCase()));
    return members.slice().sort((a, b) => preferStory(a, b, favourite))[0]?.id;
  }

  function sharedState(id) {
    const own = states.get(id);
    const group = storyOf(id);
    if (!group || group.members.length < 2) return own;
    const done = group.members.some(({ id }) => states.get(id)?.status === 'done');
    const read = group.members.some(({ id, item }) => states.get(id)?.read ?? item.storyMail?.seen);
    return { ...own, ...(done ? { status: 'done' } : {}), read };
  }

  /** The newest of each show, channel, source and account. Made again on the next question after a change. */
  let series = null;

  function judgeAgain() {
    series = null;
    judged = null;
    privacy.changed();
  }

  /** Items and notes that agents could read until now. */
  let open = listOpen();

  const saveItems = async () => save(['items', 'feeds', 'states']);
  /** Records of features as last saved, as text. */
  const storedRecords = {};
  let mailInputs = [];
  let lastMailCheck = 0;
  let mailDisplayRevision = 0;
  /** Copies and clean-up, one after the other. */
  let chores = Promise.resolve();

  function indexItems() {
    const byGuid = new Map();
    const byLink = new Map();
    const byFeedLink = new Map();
    for (const item of items.values()) {
      if (item.guid) byGuid.set(`${item.feedUrl}\n${item.guid}`, item);
      if (item.linkKey) {
        byLink.set(item.linkKey, item);
        byFeedLink.set(`${item.feedUrl}\n${item.linkKey}`, item);
      }
    }
    return { byGuid, byLink, byFeedLink };
  }

  const store = {
    /** Set when an unreadable file was moved aside at start. */
    recoveredFiles: quarantined,
    /** The time of the copy that took the place of a damaged database, or null. */
    restoredAt,

    /** See EVENTS in contract.mjs. */
    events,

    storyMembers,
    registerStorySorter(kinds, read) {
      for (const kind of kinds) storySorters.set(kind, read);
    },
    storyCopySort(id, sees) {
      const group = storyOf(id);
      for (const { id: other, kind } of group?.members || []) {
        if (other === id || !sees(other)) continue;
        const sorted = storySorters.get(kind)?.(items.get(other));
        if (sorted) return sorted;
      }
      return null;
    },
    setStoryFavourites(get) { favourites = get; },
    setSourceNames(get = () => '') {
      sourceNames = get;
      revision += 1;
    },
    storyLead(id, sees = () => true) {
      return storyRepresentative((storyOf(id)?.members || []).filter((one) => sees(one.id))) || id;
    },
    rememberStoryArticle(id, value) {
      if (value) storyArticles.set(id, value);
      else storyArticles.delete(id);
      rescanStories = true;
    },
    /** Says of each item whether it is the newest of its series. For the person's snapshot only. */
    withSeries(list) {
      series ||= indexSeries({ items, isPrivate: (id) => privacy.isPrivate(id) });
      return series.mark(list);
    },
    /**
     * When the person saved it, from the history: `states.updatedAt` moves with every reading and pin. Without a time
     * when an agent saved it, or when the history was cleared. For the person's snapshot only.
     */
    withSavedTimes(list) {
      return list.map((item) => {
        const savedAt = item.saved && !states.get(item.id)?.byAgent?.includes('saved') ? history.get(item.id)?.did.saved : 0;
        return Number.isFinite(savedAt) && savedAt > 0 ? { ...item, savedAt } : item;
      });
    },
    storyCopies(list) {
      const byId = new Map(list.map((item) => [item.id, item]));
      const made = new Set();
      for (const item of list) {
        if (made.has(item.id)) continue;
        const group = storyOf(item.id);
        if (!group) continue;
        const members = group.members.filter(({ id }) => byId.has(id));
        const lead = storyRepresentative(members);
        if (!lead) continue;
        const alternate = [...members.filter(({ id }) => id !== lead), ...group.mentions.filter(({ id }) => byId.has(id))]
          .map(({ id }) => {
            const { kind, title, author, sourceLabel } = byId.get(id);
            return { id, title, source: kind === 'mail' ? author.replace(/\s+<[^>]+>$/, '') : sourceLabel };
          });
        if (alternate.length) Object.assign(byId.get(lead), { storyCopies: alternate });
        for (const { id } of members) {
          made.add(id);
          if (id !== lead) Object.assign(byId.get(id), { storyLead: lead });
        }
      }
      return list;
    },

    getRevision: () => `${runId}-${revision}`,

    /** Inputs to the browser's parcel display. Sorting and extraction still use the live doors. */
    getMailDisplayRevision() {
      if (lastMailCheck === revision) return mailDisplayRevision;
      const next = [];
      const sources = new Map();
      for (const item of items.values()) {
        if (item.kind !== 'mail') continue;
        if (!sources.has(item.sourceId)) sources.set(item.sourceId, privacy.isSourceOpen(item.sourceId));
        next.push(item, states.get(item.id), briefAdded.get(item.id), held[item.id],
          privacy.causeOf(item.id)?.by, sources.get(item.sourceId));
      }
      if (next.length !== mailInputs.length || next.some((input, index) => input !== mailInputs[index])) {
        mailDisplayRevision += 1;
        mailInputs = next;
      }
      lastMailCheck = revision;
      return mailDisplayRevision;
    },

    /** Only whether it is there, also when no door shows it. @param {string} id   Of an item or a note */
    hasItem: (id) => items.has(id) || notes.has(id),
    /** True if the id still belongs to any visible feed/saved item, note, or stored mail row. */
    hasStoredItem: (id) => items.has(id) || notes.has(id) || mail.hasId(id),

    /** What is in the mailboxes. Only for the mail feature. See modules/mail/table.mjs. */
    mail,

    /** Durable daily reservations and settlement for AI requests. See modules/ai/attempts.mjs. */
    aiAttempts,

    /** What is private, and why. See privacy.mjs. */
    privacy,

    /** What the person chose. Read here, and change it with `choose`. @type {Pick<import('./choices.mjs').Choices, 'get' | 'all' | 'modules' | 'isOn'>} */
    choices,

    /**
     * Counts at once. Wait for it to know that what an AI made from newly private items is gone from the copies too.
     * @param {Parameters<import('./choices.mjs').Choices['change']>[0]} changes
     * @param {{ by?: string, title?: string, undoes?: number, isFollowing?: boolean }} [options]   Who chose it, and for what, for “Recently changed”. Without it nothing is written there. `isFollowing` is for what only follows another change, which is already there
     */
    async choose(changes, { by, title, undoes, isFollowing = false } = {}) {
      const rows = by && !undoes ? describeChoices(changes, choices.get, (id) => title || titleOf(id)) : [];
      write(() => {
        choices.change(changes);
        for (const row of rows) journal.record({ ...row, by }, now());
        // Not the person's doing, such as an account that is gone. Undo must not bring that back.
        if (!by && !undoes && !isFollowing) journal.forget(changes.map(([kind, id]) => `choice:${kind}:${id}`));
        if (undoes) journal.setUndone(undoes, now());
      });
      judgeAgain();
      rescanStories = true;
      revision += 1;
      const erased = noticePrivate();
      emit(EVENTS.choicesChanged, {});
      await erased;
    },

    /** Take what an AI made from these items, which stay, out of every copy. @param {string[]} ids */
    eraseMade,

    /** The person let go of something that was learnt, so no copy may keep it either. @param {string[]} marks   See `forgetLearnt` in modules/ai/forget.mjs */
    eraseLearnt: (marks) => eraseTraces({ learning: marks }),

    /** A command of an agent named private items. Only the person hears how many were left alone. @param {number} count */
    noteLeftAlone(count) {
      leftAlone = { count, at: now() };
      revision += 1;
    },
    getLeftAlone: () => leftAlone,

    /** Something outside the store changed what clients see. */
    touch() {
      revision += 1;
    },

    /** Remember the browser time zone so today's Brief expiry matches the person's clock. */
    setBriefTimeZone(tz) {
      if (typeof tz === 'string' && tz) briefTimeZone = tz;
    },

    /** Current Brief day string (YYYY-MM-DD), using the 4am day boundary. */
    briefDay: (at = now()) => todayBriefDay(at),

    /** The stored item with its state, or null. This, and everything else here that gives items, is for the doors alone. See door.mjs. */
    getItem(id) {
      const item = items.get(id);
      const st = item && sharedState(id);
      return item ? { ...withoutArrival(item), state: { ...clientState(st, activeBriefDay(id)), byAgent: st?.byAgent || [], ...(st?.updatedAt ? { updatedAt: st.updatedAt } : {}) } } : null;
    },

    /** Whether the person saved it, or wrote a note or a highlight on it. No content. @param {string} id */
    isHeldByPerson(id) {
      const state = sharedState(id);
      return Boolean(state?.saved || state?.userNote) || [...basis.list('highlight').values()].some((ids) => ids.includes(id));
    },

    /** The stored item with this web address, or null. Parameters for tracking do not matter. */
    findByLink(url) {
      const key = linkKey(url);
      const item = key && [...items.values()].find((one) => one.linkKey === key || (one.url && linkKey(one.url) === key));
      return item ? this.getItem(item.id) : null;
    },

    /**
     * Replace or add items from a source module. With `complete`, items the source no longer lists are
     * removed unless the person kept them.
     *
     * @param {string} sourceId   For example `mail:work` or `social:@name@example.social`
     * @param {import('./contract.mjs').SourceEntry[]} entries
     */
    async upsertItems(sourceId, entries, { complete = false } = {}) {
      if (!SOURCE_ID_RE.test(sourceId)) throw new CounterphaseError('Invalid source id.', 'invalid_source');
      const at = now();
      const added = [];
      const listed = new Set();
      const bases = [];
      const seenChanges = new Map();
      const idOf = ({ externalId }) => `src-${hash(`${sourceId}\n${externalId}`)}`;
      const refused = keeping.refuse(entries.filter((entry) => isFeedItem({ ...entry, sourceId })).map((entry) => ({ id: idOf(entry), publishedAt: entry.publishedAt, kind: entry.kind, isNew: !items.has(idOf(entry)) })), at);
      for (const given of entries) {
        const entry = withoutQuoteFallback(given);
        if (!entry.externalId || !ITEM_KINDS.includes(entry.kind) || entry.kind === 'note' || !Number.isFinite(entry.publishedAt)) {
          throw new CounterphaseError('A source sent an invalid item.', 'invalid_source');
        }
        const id = idOf(entry);
        listed.add(id);
        if (!items.has(id) && refused.has(id)) continue;
        const { awayUntil, storyMail } = items.get(id) || {};
        const firstSeenAt = items.has(id) ? items.get(id).firstSeenAt : at;
        if (storyMail && entry.storyMail && storyMail.seen !== entry.storyMail.seen) seenChanges.set(id, entry.storyMail.seen);
        if (!items.has(id)) added.push(id);
        if (entry.basedOn) bases.push([id, validateBasis(entry.basedOn)]);
        items.set(id, {
          id,
          feedUrl: `source:${sourceId}`,
          sourceId,
          sourceLabel: entry.sourceLabel,
          guid: entry.externalId,
          linkKey: '',
          kind: entry.kind,
          itemType: itemType(entry),
          ...(/^https?:\/\//i.test(entry.url || '') ? { url: entry.url } : {}),
          title: entry.title,
          author: entry.author || '',
          excerpt: entry.excerpt || '',
          body: entry.body || '',
          publishedAt: entry.publishedAt,
          lastSeenAt: at,
          ...(firstSeenAt ? { firstSeenAt } : {}),
          ...(entry.media ? { media: entry.media } : {}),
          ...(entry.picture ? { picture: entry.picture } : {}),
          ...(entry.extra ? { extra: entry.extra } : {}),
          ...pickFields(entry, [...MAIL_FIELDS, 'storyMail']),
          ...(awayUntil ? { awayUntil } : {}),
        });
      }
      if (complete) {
        leave([...items.values()].filter((item) => item.sourceId === sourceId && !listed.has(item.id) && !isKept(stateWithBrief(item.id, states.get(item.id), at))).map(({ id }) => id));
      }
      prune(at);
      revision += 1;
      rescanStories = true;
      judgeAgain();
      for (const [id, read] of seenChanges) {
        const members = storyMembers(id);
        if (members.length < 2) continue;
        for (const member of members) states.set(member, { ...states.get(member), read, updatedAt: at });
      }
      save(['items', 'feeds', 'states'], () => bases.forEach(([id, from]) => basis.set('event', id, from)));
      emit(EVENTS.itemsAdded, { ids: added.filter((id) => items.has(id)) });
    },

    /**
     * What a source module stored before, as it sent it, so that it only has to fetch what is new.
     * @returns {import('./contract.mjs').SourceEntry[]}
     */
    listSource: (sourceId) =>
      [...items.values()].filter((item) => item.sourceId === sourceId).map((item) => ({
        externalId: item.guid, kind: item.kind, sourceLabel: item.sourceLabel, title: item.title, author: item.author,
        excerpt: item.excerpt, body: item.body, publishedAt: item.publishedAt,
        ...pickFields(item, ['url', 'media', 'picture', 'extra', 'storyMail', ...MAIL_FIELDS]),
      })),

    /** @param {Record<string, { title: string, topic?: string }>} next */
    setHeld(next) {
      held = { ...next };
      revision += 1;
    },

    /**
     * Write down which items something was made from, in place of what was there. An empty list forgets it.
     * @param {string} type   See BASIS_TYPES in based-on.mjs
     * @param {string} id
     * @param {string[]} itemIds   Items and notes
     */
    setBasis(type, id, itemIds) {
      if (!BASIS_TYPES.includes(type) || typeof id !== 'string' || !id || id.length > 100) throw invalid('That cannot be based on items.');
      const checked = validateBasis(itemIds);
      write(() => basis.set(type, id, checked));
    },
    /** One more, beside what was there. @param {string} type @param {string} id @param {string[]} itemIds */
    addBasis(type, id, itemIds) {
      if (!BASIS_TYPES.includes(type)) throw invalid('That cannot be based on items.');
      const checked = validateBasis(itemIds).filter((one) => one !== id);
      write(() => checked.forEach((one) => basis.add(type, id, one)));
    },

    /** Forget the basis of everything of this type that is no longer there. @param {string} type @param {(id: string) => boolean} isThere */
    cleanBasis(type, isThere) {
      const gone = [...basis.list(type).keys()].filter((id) => !isThere(id));
      if (gone.length) write(() => gone.forEach((id) => basis.set(type, id, [])));
    },

    /** Everything that was made from this item or note. @returns {import('./based-on.mjs').Made[]} */
    findBasedOn: (itemId) => basis.find(itemId),

    /** What removing a source or an account would take, for the question before it. @param {string} sourceId @param {{ followed?: Iterable<string> }} [options] */
    countSource(sourceId, { followed = [] } = {}) {
      const { ids, mails, own } = listLeaving(sourceId, { stays: new Set(followed) });
      const count = (field) => own.filter((one) => one[field]).length;
      return { items: ids.length + mails.length, saved: count('saved'), noted: count('note'), highlighted: count('isHighlighted'), own: own.length };
    },

    /**
     * Forget a source, an account or a feed that was removed.
     *
     * `keepSaved` leaves the items that they kept as they are, for when it can come back: paused, or removed by an agent.
     * The person removing it themselves takes everything. With `keepOwn` what they saved or wrote stays in the Library,
     * as only the title and their own words. Without `fromBackups` the backups keep it until they are replaced.
     *
     * @param {string} sourceId   Or the address of a feed
     * @param {{ keepSaved?: boolean, keepOwn?: boolean, fromBackups?: boolean, followed?: Iterable<string>, only?: (item: any) => boolean }} [options]
     *   `followed` are the feeds that stay: an item that one of them lists too stays. `only` is a part of the source, which itself stays
     * @returns {Promise<{ basedOn: import('./based-on.mjs').Made[], ids: string[] }>}   What was made from the items that are gone. It stays
     */
    async removeSource(sourceId, { keepSaved = true, keepOwn = false, fromBackups = true, followed = [], only } = {}) {
      const isWhole = !keepSaved && !only;
      if (isWhole) store.markDeleted('source', sourceId);
      const stays = new Set(followed);
      stays.delete(sourceId);
      const { ids: here, mails, own, past, moves } = listLeaving(sourceId, { keepSaved, stays, only });
      for (const [id, item] of moves) items.set(id, item);
      const ids = [...here, ...mails];
      const basedOn = findMade(here);
      // Of older mail that is in no list. Only what is mentioned somewhere has to be looked for in the copies too.
      const mentioned = mails.length ? journal.mentions() : new Set();
      const used = mails.filter((id) => states.has(id) || mentioned.has(id) || basis.find(id).length);
      leave(here);
      for (const id of ids) {
        states.delete(id);
        briefAdded.delete(id);
      }
      if (!only) feedStatus.delete(sourceId);
      revision += 1;
      const at = now();
      save(['items', 'feeds', 'states', 'brief_added'], () => {
        // In the same step, so that a crash never loses what the person wrote.
        if (keepOwn) for (const { id, isHighlighted: _isHighlighted, ...one } of own) tables.kept_own.put(id, { ...one, removedAt: at });
        forgetBasis(here);
        // What was made from them stays as private as it was.
        for (const id of used) basis.forgetClosed(id);
        if (!only) mail.removeSource(sourceId);
        history.forget(past);
        journal.forget([...ids, ...past, ...(isWhole ? [`source:${sourceId}`, `choice:account:${sourceId}`, `choice:rule:sender:${sourceId}`] : [])]);
        if (isWhole) choices.change([['account', sourceId, null]]);
        if (!keepSaved) meta.write('removed_at', at);
      });
      judgeAgain();
      const keptIds = keepOwn ? own.map(({ id }) => id) : [];
      emit(EVENTS.sourceRemoved, { sourceId: only ? '' : sourceId, ids, kept: only ? [] : [...items.values()].filter((item) => isOf(item, sourceId)).map(({ id }) => id), own: keptIds, basedOn });
      const traces = { ids: [...new Set([...here, ...used, ...past])], sources: only ? [] : [sourceId], whole: isWhole ? [sourceId] : [] };
      await (fromBackups ? eraseTraces(traces) : eraseHere(traces));
      return { basedOn, ids };
    },

    /** The cached tasks of a task app that was disconnected, in the copies. @param {'todoist' | 'appleReminders'} provider */
    eraseTaskApp: (provider) => eraseTraces({ taskApps: [provider] }),

    // ---- What the person saved or wrote on items of an account that is gone. Only for the person ----

    /** Whether the person used it in the last year. @param {string} id */
    isInHistory: (id) => Boolean(history.get(id)),
    /** Newest first. @returns {{ id: string, title: string, kind: string, source?: string, url?: string, note?: string, noteUpdatedAt?: number, saved?: boolean, publishedAt: number, removedAt: number }[]} */
    listOwn: () => [...tables.kept_own.read()].map(([id, one]) => ({ id, ...one })).sort((a, b) => b.removedAt - a.removedAt || b.publishedAt - a.publishedAt),
    /** When something was last removed, so that a page can drop what it remembers itself. */
    getRemovedAt: () => meta.read('removed_at') || 0,
    /** With nothing of theirs left on it, it goes. Until a restart, `saved: true` takes that back. @param {string} id @param {{ note?: string, saved?: boolean }} [change] */
    changeOwn(id, { note, saved } = {}) {
      const before = tables.kept_own.get(id) || (saved === true && droppedOwn.get(id));
      if (!before) return false;
      const next = { ...before, ...(note === undefined ? {} : { note, noteUpdatedAt: now() }), ...(saved === undefined ? {} : { saved }) };
      const isNeeded = next.note || next.saved || basis.find(id).some(({ type }) => type === 'highlight');
      write(() => (isNeeded ? tables.kept_own.put(id, next) : tables.kept_own.remove(id)));
      if (!isNeeded || note !== undefined) store.scrubDeleted();
      droppedOwn.delete(id);
      if (!isNeeded) droppedOwn.set(id, before);
      if (droppedOwn.size > MAX_DROPPED_OWN) droppedOwn.delete(droppedOwn.keys().next().value);
      revision += 1;
      return true;
    },

    /**
     * Find items and notes by their words. Accents and capitals don't matter, and the last word may be unfinished.
     * @returns {{ id: string, snippet: string }[]} Best first
     */
    search: (text, { limit = 50 } = {}) => search.find(text, Math.max(1, Math.min(200, limit))),

    /** The same with other forms of each word and with typing errors, for the search over everything. Only for the doors. */
    words: {
      warm: words.warm, isName: words.isName,
      /** @returns {Map<string, number>}   How much the word says about each item and note */
      lookup: (word, isLast) => new Map([...words.lookup(word, isLast)].map(([n, weight]) => [search.idOf(n), weight])),
    },

    /**
     * Every item, every note, and what is gone and still in the history, without their text. Only for the doors.
     * @param {(item: any) => string | null} place   The module to show it in, or null to leave it out
     * @returns {Entry[]}
     */
    listAll(place) {
      const nameOf = ({ sourceLabel, feedUrl, alsoIn = [] }) => [...new Set([sourceLabel, feedTitles.get(feedUrl), ...alsoIn.map((url) => feedTitles.get(url))])].filter(Boolean).join(', ');
      const about = (item, module) => ({
        id: item.id, kind: item.kind || 'reading', module, title: item.title, author: item.author || '', source: nameOf(item), at: item.publishedAt,
        ...(item.url ? { url: item.url } : {}), ...(history.get(item.id) ? { did: history.get(item.id).did, usedAt: history.get(item.id).at } : {}), ...markOf(item.id),
      });
      const list = [];
      for (const item of items.values()) {
        const module = place(item);
        const { status = 'active', saved } = sharedState(item.id) || {};
        if (module) list.push({ ...about(item, module), status, ...(saved ? { saved: true } : {}), ...(item.extra?.when ? { when: item.extra.when } : {}), ...(item.extra?.event ? { event: item.extra.event } : {}), isHere: true });
      }
      for (const one of history.all.values()) {
        const module = !items.has(one.id) && place(one);
        if (module) list.push({ ...about(one, module), status: 'active', ...(one.summary ? { summary: one.summary } : {}), isHere: false });
      }
      for (const note of notes.values()) {
        const module = place({ id: note.id, kind: 'note' });
        if (module) list.push({ id: note.id, kind: 'note', module, title: note.title, author: '', source: '', at: note.updatedAt ?? note.createdAt, status: note.status || 'active', ...(note.saved ? { saved: true } : {}), ...markOf(note.id), isHere: true });
      }
      return list;
    },

    /** What is left of something that the person used, or null. Only for the doors. @param {string} id */
    getHistory: (id) => (items.has(id) ? null : history.get(id) || null),

    /**
     * Records of a feature, such as results of an AI, by id.
     * @param {string} name   One of FEATURE_TABLES
     * @returns {Record<string, any>}
     */
    readRecords: (name) => Object.fromEntries(tables[name].read()),

    /** Single-row indexed lookup without loading or cloning the whole feature table. */
    readRecord: (name, id) => tables[name].get(id),

    /**
     * Writes what changed since the last time, and removes what is missing. Several tables are saved together.
     * @param {Record<string, Record<string, unknown>>} all   By table
     */
    saveRecords,

    /** How the checks of a feed or another source went, by its address or source id. */
    getFeedStatus(feedUrl) {
      const status = feedStatus.get(feedUrl);
      if (!status?.backlog) return status || null;
      const { backlog, ...publicStatus } = status;
      return publicStatus;
    },

    /** True when this feed still holds items stored as podcasts with no media enclosure, so conditional 304s should not skip re-parsing. */
    hasPodcastWithoutMedia(feedUrl) {
      for (const item of items.values()) {
        if (item.feedUrl === feedUrl && item.kind === 'podcast' && !item.media) return true;
      }
      return false;
    },

    /** Only the links of what this source stored, '' for an item without one: no words, so nothing here can reach a model. @param {string} sourceId @returns {string[]} */
    linksOfSource: (sourceId) => [...items.values()].filter((item) => item.sourceId === sourceId).map(({ url }) => url || ''),

    /** Import at most one batch per idle tick, starting at the newest pending publication. */
    async backfillFeed(urls) {
      let url;
      let newest = -Infinity;
      for (const candidate of urls) {
        const first = feedStatus.get(candidate)?.backlog?.[0];
        if (!first) continue;
        const at = first.publishedAt ?? 0;
        if (at > newest) {
          newest = at;
          url = candidate;
        }
      }
      if (!url) return;
      const pending = feedStatus.get(url).backlog;
      const entries = pending.slice(0, INTAKE_TRANCHE_SIZE);
      await this.recordFetch(url, entries, {}, { backfill: true });
    },

    /**
     * Record a check of a source module. Feeds do this with `recordFetch`.
     * @param {string} sourceId
     * @param {import('./source-checks.mjs').CheckStatus} status
     */
    recordCheck(sourceId, status) {
      const before = feedStatus.get(sourceId);
      feedStatus.set(sourceId, { ...before, ...status });
      if ((before?.error || null) !== (status.error || null)) revision += 1;
      try {
        save(['feeds']);
      } catch {
        // It is in memory, and is written with the next change.
      }
    },

    /**
     * Record the result of one fetch. `entries` is null when nothing new arrived.
     *
     * @param {string} feedUrl
     * @param {import('./feed-parser.mjs').FeedEntry[] | null} entries
     * @param {Record<string, unknown>} status
     */
    async recordFetch(feedUrl, entries, status, { backfill = false } = {}) {
      const at = now();
      const before = feedStatus.get(feedUrl) || {};
      const next = { ...before, ...status };
      feedStatus.set(feedUrl, next);
      if (!entries && status.lastSuccessAt && before.lastSuccessAt) {
        // "Not modified" means the publisher still lists the same entries.
        for (const item of items.values()) {
          if (item.feedUrl === feedUrl && item.lastSeenAt >= before.lastSuccessAt) item.lastSeenAt = at;
        }
      }
      const { byGuid, byLink, byFeedLink } = indexItems();
      const added = [];
      const list = entries || [];
      const itemsBefore = items.size;
      let isChanged = backfill || !before.lastSuccessAt || (before.error || null) !== (next.error || null);
      const first = entries && !before.lastSuccessAt && before.startsAt === undefined;
      const minimum = new Set();
      if (first) {
        next.startsAt = at - INITIAL_FEED_DAYS * DAY_MS;
        next.isRecentIntake = true;
        const ranked = [...list].sort((a, b) => (b.publishedAt ?? -Infinity) - (a.publishedAt ?? -Infinity));
        for (const entry of ranked.slice(0, MIN_INITIAL_FEED_ENTRIES)) minimum.add(entry);
        next.backlog = ranked.filter((entry) => !minimum.has(entry) && (entry.publishedAt ?? -Infinity) < next.startsAt);
      }
      if (backfill) next.backlog = before.backlog.slice(list.length);
      if (!next.backlog?.length) delete next.backlog;
      const found = [];
      const seenIds = new Set();
      list.forEach((entry, position) => {
        const isArchive = !backfill && !minimum.has(entry) && (
          entry.publishedAt === null
            ? first || position >= (next.isRecentIntake ? MIN_INITIAL_FEED_ENTRIES : LEGACY_UNDATED_FEED_ENTRIES)
            : entry.publishedAt < (next.startsAt || 0));
        const guid = /^https?:/i.test(entry.guid) ? linkKey(entry.guid) || entry.guid : entry.guid;
        const link = linkKey(entry.url);
        const guidKey = `${feedUrl}\n${guid}`;
        let existing = guid ? byGuid.get(guidKey) : link ? byFeedLink.get(`${feedUrl}\n${link}`) : undefined;
        let sharedLink = false;
        if (!existing && link && (entry.kind || 'reading') !== 'reading') {
          const other = byLink.get(link);
          // Some feeds point every entry at one page. Different identifiers in one feed stay separate.
          if (other && other.feedUrl === feedUrl && guid && other.guid && other.guid !== guid) sharedLink = true;
          else existing = other;
        }
        if (existing && existing.feedUrl !== feedUrl) {
          existing.lastSeenAt = at;
          isChanged ||= !existing.alsoIn?.includes(feedUrl);
          existing.alsoIn = [...new Set([...(existing.alsoIn || []), feedUrl])];
          return;
        }
        if (!existing && isArchive) return;
        const key = link && !sharedLink && !byLink.has(link) ? link : `${guidKey}\n${guid ? '' : entry.title}`;
        const id = existing?.id || `feed-${hash(key)}`;
        const kept = existing || items.get(id);
        const firstSeenAt = kept ? kept.firstSeenAt : at;
        const isBackfilled = existing?.extra?.intakeBackfill === true || (backfill && !existing);
        const keepForIntake = !existing && (backfill || (minimum.has(entry) && entry.publishedAt < next.startsAt));
        const item = withoutQuoteFallback({
          id,
          feedUrl,
          guid,
          linkKey: link,
          ...(entry.url ? { url: entry.url } : {}),
          title: entry.title,
          author: entry.author,
          excerpt: entry.excerpt,
          body: entry.body,
          ...(entry.storyBody ? { storyBody: true } : {}),
          // Undated entries keep their feed order.
          publishedAt: entry.publishedAt ?? existing?.publishedAt ?? at - position * 1000,
          lastSeenAt: at,
          ...(firstSeenAt ? { firstSeenAt } : {}),
          ...(existing?.alsoIn ? { alsoIn: existing.alsoIn } : {}),
          kind: entry.kind || 'reading',
          itemType: itemType(entry),
          ...(entry.publisher ? { publisher: entry.publisher } : {}),
          ...(entry.publisherName ? { publisherName: entry.publisherName } : {}),
          ...(next.module ? { module: next.module } : {}),
          ...(entry.media ? { media: entry.media } : {}),
          ...(entry.picture ? { picture: entry.picture } : {}),
          ...(isBackfilled ? { extra: { ...entry.extra, intakeBackfill: true } } : entry.extra ? { extra: entry.extra } : {}),
          ...(keepForIntake ? { awayUntil: at + keeping.limits.feedDays * DAY_MS } : existing?.awayUntil ? { awayUntil: existing.awayUntil } : {}),
        });
        isChanged ||= Boolean(existing) && !isSameItem(existing, item);
        found.push({ id, publishedAt: entry.publishedAt, kind: entry.kind, isNew: !existing, keepForIntake });
        seenIds.add(id);
        items.set(id, item);
        if (guid) byGuid.set(guidKey, item);
        if (link) {
          byLink.set(link, item);
          byFeedLink.set(`${feedUrl}\n${link}`, item);
        }
      });
      const refused = keeping.refuse(found.filter((entry) => !entry.keepForIntake), at);
      for (const id of refused) items.delete(id);
      if (entries && entries.length > 0 && !entries.some(({ kind, media }) => kind === 'podcast' && !media)) {
        for (const [id, existing] of items) {
          if (seenIds.has(id) || existing.feedUrl !== feedUrl || !isSilentEpisode(existing)) continue;
          const repaired = {
            ...asArticle(existing),
            ...(existing.module === 'podcasts' && next.module ? { module: next.module } : {}),
          };
          items.set(id, repaired);
          isChanged = true;
        }
      }
      added.push(...found.filter(({ id, isNew }) => isNew && !refused.has(id)).map(({ id }) => id));
      prune(at);
      // Most checks bring nothing new. Then the page keeps its list, which would take a quarter of a second to make again.
      if (isChanged || added.length || items.size !== itemsBefore) revision += 1;
      await saveItems();
      emit(EVENTS.itemsAdded, { ids: added.filter((id) => items.has(id)) });
    },

    /**
     * Apply changes from the browser. Everything is checked before anything is stored.
     * Resolves after the change is on disk.
     *
     * @param {unknown} input
     * @param {{ by?: import('./contract.mjs').Origin, sees?: (id: string) => boolean, because?: string, undoes?: number, isRecorded?: boolean }} [options]   What an
     *   agent did says nothing about the taste of the person. What the door in use does not see is left alone. `because` is the
     *   rule that did it, in words. Without `isRecorded` a feature writes it in “Recently changed” itself
     * @returns {Promise<{ ignored: string[], basedOn?: import('./based-on.mjs').Made[], leftAlone?: number }>}
     */
    async applyChanges(input, { by = 'person', sees = () => true, because, undoes, isRecorded = true } = {}) {
      const asked = validateChanges(input);
      if (by !== 'person' && asked.changes.some(({ sectionChoice }) => sectionChoice !== undefined)) throw invalid('Only you can move items between sections.');
      const isHidden = (id) => (items.has(id) || notes.has(id)) && !sees(id);
      // An agent can only name what it sees. It gets the same answer for something private as for something unknown.
      const isBasisOpen = ({ id, basedOn = [] }) => by === 'person' || basedOn.every((one) => sees(one) || basis.list('note').get(id)?.includes(one));
      const hidden = new Set([...asked.changes.map(({ id }) => id), ...asked.savedNotes.map(({ id }) => id), ...asked.deletedNotes].filter(isHidden));
      for (const one of asked.savedNotes) if (!isBasisOpen(one)) hidden.add(one.id);
      const changes = asked.changes.filter(({ id }) => !hidden.has(id));
      const originalChanges = new Set(changes.map(({ id }) => id));
      const additions = new Map();
      for (const { id, status, read } of changes) {
        if (status !== 'done' && status !== 'active' && read === undefined) continue;
        for (const other of storyMembers(id)) {
          if (originalChanges.has(other) || !sees(other)) continue;
          additions.set(other, { id: other, ...additions.get(other),
            ...(status === 'done' || status === 'active' ? { status } : {}), ...(read === undefined ? {} : { read }) });
        }
      }
      changes.push(...additions.values());
      const savedNotes = asked.savedNotes.filter(({ id }) => !hidden.has(id));
      const deletedNotes = asked.deletedNotes.filter((id) => !hidden.has(id));
      const left = [...hidden].filter((id) => privacy.isPrivate(id)).length;
      const at = now();
      const today = todayBriefDay(at);
      const deleted = deletedNotes.filter((id) => notes.has(id));
      const basedOn = findMade(deleted);
      const nextStates = new Map(states);
      const nextNotes = new Map(notes);
      const nextBriefAdded = new Map(briefAdded);
      const ignored = [...hidden];
      const resolvedChanges = [];
      for (const { id, ...rawPatch } of changes) {
        const patch = rawPatch.briefDay === 'today' ? { ...rawPatch, briefDay: today } : rawPatch;
        const { briefDay, ...restPatch } = patch;
        if (patch.sectionChoice !== undefined) {
          const item = items.get(id);
          const allowed = item?.kind === 'mail' ? MAIL_SECTION_CHOICES : item && isFeedItem(item) ? FEED_SECTION_CHOICES : null;
          if (!allowed || !allowed.includes(patch.sectionChoice)) throw invalid('That section is unavailable for this item.');
        }
        if (nextNotes.has(id)) {
          const note = { ...nextNotes.get(id), ...restPatch };
          nextNotes.set(id, note);
          if (briefDay !== undefined) {
            if (briefDay) nextBriefAdded.set(id, { day: briefDay, addedAt: at });
            else nextBriefAdded.delete(id);
          }
          resolvedChanges.push({ id, ...patch });
        } else if (items.has(id)) {
          const before = nextStates.get(id);
          const nextNoteUpdatedAt = restPatch.userNote !== undefined
            ? (restPatch.userNote ? (before?.userNote !== restPatch.userNote ? at : before?.noteUpdatedAt ?? at) : undefined)
            : before?.noteUpdatedAt;
          const nextState = { ...withoutAgent(before), ...restPatch, ...agentFields(before, patch, by), updatedAt: at };
          if (nextNoteUpdatedAt) nextState.noteUpdatedAt = nextNoteUpdatedAt;
          else delete nextState.noteUpdatedAt;
          nextStates.set(id, nextState);
          if (briefDay !== undefined) {
            if (briefDay) nextBriefAdded.set(id, { day: briefDay, addedAt: at });
            else nextBriefAdded.delete(id);
          }
          resolvedChanges.push({ id, ...patch });
        } else {
          ignored.push(id);
        }
      }
      for (const { basedOn: _from, briefDay: rawNoteDay, ...note } of savedNotes) {
        const previous = nextNotes.get(note.id);
        const deletedBefore = previous ? undefined : journal.lastWith(`note:${note.id}`)?.deletedNote;
        // A deleted note that comes back with its own words was not written again.
        const isBroughtBack = deletedBefore && deletedBefore.title === note.title && deletedBefore.body === note.body;
        nextNotes.set(note.id, { ...previous, ...note, createdAt: (previous || deletedBefore)?.createdAt ?? at, updatedAt: (isBroughtBack && deletedBefore.updatedAt) || at });
        if (rawNoteDay !== undefined) {
          const day = rawNoteDay === 'today' ? today : rawNoteDay;
          if (day) nextBriefAdded.set(note.id, { day, addedAt: at });
          else nextBriefAdded.delete(note.id);
        }
      }
      for (const id of deletedNotes) {
        nextNotes.delete(id);
        nextBriefAdded.delete(id);
      }
      if (nextNotes.size > MAX_NOTES) throw invalid(`Up to ${MAX_NOTES} notes are supported.`);
      if (deleted.length) choices.change(privacy.beforeLeaving(deleted));
      const previous = { states, notes, briefAdded };
      const rows = undoes || !isRecorded ? [] : describe({ changes: resolvedChanges, savedNotes, deleted }, { states: nextStates, notes: nextNotes, briefAdded: nextBriefAdded, at });
      states = nextStates;
      notes = nextNotes;
      briefAdded = nextBriefAdded;
      revision += 1;
      try {
        save(['states', 'notes', 'brief_added'], () => {
          for (const { id, basedOn: from } of savedNotes) if (from && nextNotes.has(id)) basis.set('note', id, from);
          forgetBasis(deleted);
          for (const id of deleted) deletedOnPurpose.add('note', id, at);
          for (const { id } of savedNotes) if (!previous.notes.has(id)) deletedOnPurpose.remove('note', id);
          if (undoes) journal.setUndone(undoes, at);
          else for (const row of rows) journal.record({ ...row, by, ...(because ? { because } : {}) }, at);
          if (['person', 'ask'].includes(by)) for (const { id, ...patch } of resolvedChanges) if (items.has(id)) keeping.noteState(items.get(id), patch, at);
        });
      } catch (err) {
        ({ states, notes, briefAdded } = previous);
        judgeAgain();
        throw err;
      }
      if (deleted.length && ['person', 'ask'].includes(by)) store.scrubDeleted();
      const applied = resolvedChanges.filter(({ id }) => !ignored.includes(id));
      const before = Object.fromEntries(applied.map(({ id }) => {
        const prevDay = previous.briefAdded.get(id)?.day;
        const { status, pinned, briefDay } = clientState(previous.states.get(id) || previous.notes.get(id), prevDay && prevDay >= today ? prevDay : '');
        return [id, { status, pinned, briefDay: briefDay || '' }];
      }));
      if (applied.length) emit(EVENTS.stateChanged, { changes: applied, by, before, ...(undoes ? { isUndo: true } : {}) });
      return { ignored, ...(basedOn.length ? { basedOn } : {}), ...(left ? { leftAlone: left } : {}) };
    },

    /**
     * Items in the shape the web client renders.
     * @param {import('./config.mjs').FeedConfig[]} feeds
     * @param {{ expandStories?: boolean, forPerson?: boolean, place?: (item: { id: string, kind?: string }) => string | null }} [options]   The module to show an item in, or null to leave it out
     */
    listItems(feeds, { place = (item) => moduleOfItem(item) || 'feeds', expandStories = false, forPerson = false, also = new Set() } = {}) {
      const at = now();
      const byUrl = new Map(feeds.map((feed) => [feed.url, feed]));
      refreshStories();
      const sorted = [...items.values()].sort((a, b) => b.publishedAt - a.publishedAt || a.id.localeCompare(b.id));
      // Private items have their own limits. Otherwise the others would show how many there are.
      const counts = new Map();
      for (const { url, title } of feeds) feedTitles.set(url, title);
      const isShown = keeping.viewer(sorted, at);
      const list = [];
      const included = new Set();
      function display(item, { countsTowardsLimit }) {
        if (included.has(item.id)) return false;
        const module = place(item);
        // `also`: asked for by id, so neither its age nor how many others there are leaves it out.
        const isAsked = also.has(item.id);
        if (!module || (!isAsked && !isShown(item))) return false;
        const state = sharedState(item.id);
        const briefDay = activeBriefDay(item.id, at);
        const mark = markOf(item.id);
        const feed = [item.feedUrl, ...(item.alsoIn || [])].map((url) => byUrl.get(url)).find(Boolean) || held[item.id];
        if (!isKept(briefDay ? { ...state, briefDay } : state) && !keeping.isShownAgain(item.id, at)) {
          if (!feed && !item.sourceId) return false;
          if (countsTowardsLimit && !isAsked) {
            const isDone = state?.status === 'done';
            const bucket = !forPerson ? 'all' : module === 'mail' ? 'mail' : FEED_MODULES.includes(module) ? 'feed' : 'other';
            const key = `${bucket}:${Boolean(mark.private)}:${isDone}`;
            const count = (counts.get(key) || 0) + 1;
            const limit = isDone ? MAX_SERVED_DONE : bucket === 'feed' || bucket === 'mail' ? ACTIVE_PLACE_LIMIT : MAX_SERVED_ACTIVE;
            if (count > limit) return false;
            counts.set(key, count);
          }
        }
        included.add(item.id);
        // For Catch up on the person's own page. No agent has had arrival times, and none gets this one.
        const arrival = forPerson && item.firstSeenAt ? { firstSeenAt: item.firstSeenAt } : {};
        list.push({ time: item.publishedAt, item: { ...toClientItem(item, state, feed, at, briefDay, sourceNames), module, ...mark, ...arrival } });
        return true;
      }
      for (const item of sorted) {
        if (!display(item, { countsTowardsLimit: true }) || !expandStories) continue;
        const group = storyOf(item.id);
        for (const { id } of group?.members || []) display(items.get(id), { countsTowardsLimit: false });
      }
      const bases = basis.list('note');
      for (const note of notes.values()) if (place({ id: note.id, kind: 'note' })) list.push({ time: note.createdAt, item: { ...toClientNote(note, at, bases.get(note.id), activeBriefDay(note.id, at)), ...markOf(note.id) } });
      return dedupeBlueskyList(list).map(({ item }, index) => ({ ...item, sortOrder: index }));
    },

    /** Async version of `listItems` that yields between chunks so other requests stay responsive. */
    async listItemsAsync(feeds, { place = (item) => moduleOfItem(item) || 'feeds', expandStories = false, forPerson = false, also = new Set() } = {}) {
      const yieldTick = () => new Promise((resolve) => setImmediate(resolve));
      const at = now();
      const byUrl = new Map(feeds.map((feed) => [feed.url, feed]));
      refreshStories();
      const sorted = [...items.values()].sort((a, b) => b.publishedAt - a.publishedAt || a.id.localeCompare(b.id));
      const counts = new Map();
      for (const { url, title } of feeds) feedTitles.set(url, title);
      const isShown = keeping.viewer(sorted, at);
      const list = [];
      const included = new Set();
      function display(item, { countsTowardsLimit }) {
        if (included.has(item.id)) return false;
        const module = place(item);
        // `also`: asked for by id, so neither its age nor how many others there are leaves it out.
        const isAsked = also.has(item.id);
        if (!module || (!isAsked && !isShown(item))) return false;
        const state = sharedState(item.id);
        const briefDay = activeBriefDay(item.id, at);
        const mark = markOf(item.id);
        const feed = [item.feedUrl, ...(item.alsoIn || [])].map((url) => byUrl.get(url)).find(Boolean) || held[item.id];
        if (!isKept(briefDay ? { ...state, briefDay } : state) && !keeping.isShownAgain(item.id, at)) {
          if (!feed && !item.sourceId) return false;
          if (countsTowardsLimit && !isAsked) {
            const isDone = state?.status === 'done';
            const bucket = !forPerson ? 'all' : module === 'mail' ? 'mail' : FEED_MODULES.includes(module) ? 'feed' : 'other';
            const key = `${bucket}:${Boolean(mark.private)}:${isDone}`;
            const count = (counts.get(key) || 0) + 1;
            const limit = isDone ? MAX_SERVED_DONE : bucket === 'feed' || bucket === 'mail' ? ACTIVE_PLACE_LIMIT : MAX_SERVED_ACTIVE;
            if (count > limit) return false;
            counts.set(key, count);
          }
        }
        included.add(item.id);
        // For Catch up on the person's own page. No agent has had arrival times, and none gets this one.
        const arrival = forPerson && item.firstSeenAt ? { firstSeenAt: item.firstSeenAt } : {};
        list.push({ time: item.publishedAt, item: { ...toClientItem(item, state, feed, at, briefDay, sourceNames), module, ...mark, ...arrival } });
        return true;
      }
      for (let i = 0; i < sorted.length; i += 1) {
        if (i > 0 && i % 200 === 0) await yieldTick();
        const item = sorted[i];
        if (!display(item, { countsTowardsLimit: true }) || !expandStories) continue;
        const group = storyOf(item.id);
        for (const { id } of group?.members || []) display(items.get(id), { countsTowardsLimit: false });
      }
      const bases = basis.list('note');
      for (const note of notes.values()) if (place({ id: note.id, kind: 'note' })) list.push({ time: note.createdAt, item: { ...toClientNote(note, at, bases.get(note.id), activeBriefDay(note.id, at)), ...markOf(note.id) } });
      return dedupeBlueskyList(list).map(({ item }, index) => ({ ...item, sortOrder: index }));
    },

    /** The daily copy, and the old files once they are no longer needed. Call it now and then. */
    maintain: () => inTurn(async () => {
      await eraseNow();
      cleanUp();
      giveBack(db);
      const info = meta.read('old_files');
      if (info && !info.removedAt && (await oldFiles.removeAfterTwoWeeks(info.movedAt))) {
        write(() => meta.write('old_files', { ...info, removedAt: now() }));
      }
      if (await hasDailyBackup(dataDir)) {
        // Daily compressed backups cover both user restore and automatic corruption recovery on boot,
        // so keeping a second full uncompressed copy in dataDir is redundant.
        await fs.rm(path.join(dataDir, BACKUP_FILE), { force: true }).catch(() => {});
      } else {
        const copy = await fs.stat(path.join(dataDir, BACKUP_FILE)).catch(() => null);
        if (!copy || now() - copy.mtimeMs >= BACKUP_EVERY_MS) {
          mail.flushMade?.();
          await writeBackup(db, dataDir);
        }
      }
    }),

    // ---- How long things stay, see modules/keep --------------------------------------------------

    getLimits: () => keeping.limits,
    /** Begun and not finished. */
    isUnfinished: (id) => keeping.history.isUnfinished(id),
    /** @param {Partial<import('./modules/keep/limits.mjs').Limits>} limits */
    setLimits(limits) {
      const before = keeping.limits;
      write(() => keeping.setLimits(limits));
      revision += 1;
      if (keeping.limits.feedDays <= before.feedDays) return;
      // The next check brings what each feed still lists.
      for (const [key, { etag, lastModified, ...status }] of feedStatus) feedStatus.set(key, { ...status, nextAttemptAt: 0 });
      save(['feeds']);
    },

    /** Everything as it is now, in one new file. @param {string} file */
    copyTo: (file) => inTurn(() => {
      mail.flushMade?.();
      return copyDatabase(db, file);
    }),

    /** Conversations that were deleted go from every copy too. @param {string[]} ids */
    eraseConversations: (ids) => eraseTraces({ ids }),

    /**
     * The person deleted this on purpose, so a restored backup must not bring it back. Without `isDeleted` it is here again.
     * Deleted notes and a cleared history are noted by themselves.
     * @param {'source' | 'learning' | 'rule' | 'reminder' | 'highlight'} kind @param {string} id   An address or source id, the id of a lesson, rule, reminder or highlight, or `all` @param {boolean} [isDeleted]
     */
    markDeleted(kind, id, isDeleted = true) {
      const mark = kind === 'source' ? sourceMark(id) : id;
      write(() => (isDeleted ? deletedOnPurpose.add(kind, mark, now()) : deletedOnPurpose.remove(kind, mark)));
    },

    /** What takes how much, see modules/keep/space.mjs. */
    measure: () => measure({ db, items, states, notes }),

    /** Everything goes out of Saved at once. It is one change that can be undone, and nothing is deleted before that ends. */
    async clearSaved() {
      const changes = [...states, ...notes].filter(([, state]) => state.saved).map(([id]) => ({ id, saved: false }));
      for (let at = 0; at < changes.length; at += MAX_CHANGES) await store.applyChanges({ changes: changes.slice(at, at + MAX_CHANGES) });
      store.scrubDeleted();
      return changes.length;
    },

    /**
     * Call after a delete that the person asked for. The write-ahead log still holds the old bytes: it is emptied after the
     * answer has gone, and `secure_delete` overwrites them in the file. Not for routine pruning. `flush` waits for it.
     */
    scrubDeleted() {
      void inTurn(async () => {
        await new Promise(setImmediate);
        if (db.isOpen) emptyLog(db);
      }).catch(() => {});
    },

    // ---- Recently changed ------------------------------------------------------------------------

    /**
     * For what a feature keeps itself: rules, sources, the layout. Items, notes and choices are recorded by the store.
     * `undo` is a request that the person can make. See `Change` in modules/keep/journal.mjs.
     * @param {import('./modules/keep/journal.mjs').Change} change
     */
    recordChange(change) {
      if (change.undo && !change.undo.path.startsWith('/api/')) throw new CounterphaseError('Undo is a request of a feature.', 'invalid_request');
      write(() => journal.record(change, now()));
      revision += 1;
    },
    listChanges: () => journal.list(now()),
    /** Of one kind, with only their keys, for the feature that wrote them. @param {string} kind @param {{ withUndone?: boolean }} [options] */
    findChanges: (kind, options) => journal.find(kind, options),
    /** Undone in another way, or nothing that could still be undone. @param {number} n @param {{ isUndone: boolean }} how */
    endChange(n, { isUndone }) {
      write(() => void (isUndone ? journal.setUndone(n, now()) : journal.remove(n)));
      revision += 1;
    },
    /** @param {number} n @param {(undo: { path: string, body: object }) => Promise<any>} request */
    undoChange: (n, request) => createUndo({
      journal, write, now, basis, hasItem: (id) => items.has(id), getNote: (id) => notes.get(id),
      choose: (changes, options) => store.choose(changes, options), applyChanges: (input, options) => store.applyChanges(input, options),
    }).undoChange(n, request),
    /** A deleted note goes for good now, from the copies too. @param {number} n */
    async forgetChange(n) {
      const row = journal.get(n);
      if (!row?.deletedNote || row.undone) throw new CounterphaseError('That is no longer here.', 'not_found');
      await forgetNotes([row]);
    },

    /** The person is looking at their page. */
    welcome() {
      const missed = keeping.welcome(now());
      if (!missed.length) return;
      for (const item of missed) items.set(item.id, item);
      revision += 1;
      save(['items']);
    },

    /**
     * The person did this with an item. Opening and saving are noted by themselves. Say `played` with each new position, and
     * `answered` when an answer was sent. Never call it for something an agent did.
     * @param {string} id @param {'played' | 'answered'} use @param {{ positionSec?: number }} [details]
     */
    noteUse(id, use, details = {}) {
      if (items.has(id)) write(() => keeping.noteUse(items.get(id), use, details, now()));
    },

    /** Older items that the lists leave out, and what is gone and still in the history. For the doors. @param {string} text */
    findKept(text) {
      const isShown = keeping.viewer([...items.values()], now());
      const ids = text.trim() ? search.find(text, 200).map(({ id }) => id) : history.find('').map(({ id }) => id);
      const here = ids.map((id) => items.get(id)).filter((item) => item && !isShown(item));
      const past = history.find(text).filter(({ id }) => !items.has(id));
      return [...here.map((item) => ({ ...history.get(item.id), ...withoutArrival(item), sourceLabel: item.sourceLabel || feedTitles.get(item.feedUrl), isHere: true })), ...past.map((one) => ({ ...one, isHere: false }))];
    },
    /** Everything about what the person did with items, also in the copies. What is kept, and learning, stays. */
    async clearHistory() {
      const ids = [...new Set([...history.all.keys(), ...states.keys()])].filter((id) => !items.has(id));
      choices.change(privacy.beforeLeaving(ids));
      states = new Map([...states].filter(([id]) => items.has(id)));
      save(['states'], () => {
        history.forget([...history.all.keys()]);
        deletedOnPurpose.add('history', 'all', now());
      });
      revision += 1;
      emit(EVENTS.historyCleared, { ids });
      await eraseTraces({ ids, history: true });
    },

    /** In the lists again, for a day. @param {string} id */
    showAgain(id) {
      keeping.show(id, now() + DAY_MS);
      revision += 1;
    },

    /** Registers a predicate indicating whether the server is idle for background WAL checkpoints. */
    setIdleCheck(fn) {
      isIdle = typeof fn === 'function' ? fn : () => true;
    },

    /** Runs a controlled WAL checkpoint (passive normally, truncate when over the WAL size cap). */
    checkpointWal,

    /** Wait for copies and clean-up. */
    flush() {
      mail.flushMade?.();
      return chores;
    },

    async close() {
      clearInterval(walTimer);
      try { mail.flushMade?.(); } catch (err) { console.warn(`Counterphase mail_made flush on close failed: ${err?.code || err?.message || err}`); }
      await chores;
      if (db.isOpen) {
        try { emptyLog(db); } catch {}
        db.close();
      }
    },
  };
  repairKinds();
  repairQuotes();
  return store;

  /** Posts that were kept before the "RE:" line of a quote was taken out. */
  function repairQuotes() {
    let isChanged = false;
    for (const [id, item] of items) {
      const next = withoutQuoteFallback(item);
      if (next === item) continue;
      items.set(id, next);
      isChanged = true;
    }
    if (!isChanged) return;
    try {
      save(['items']);
    } catch {
      // It is right in memory, and is written with the next change.
    }
  }

  /**
   * Older versions called every entry of a feed with iTunes tags an episode. What has no sound is an article, also when its
   * feed no longer lists it, or when it is still waiting to be imported. Goes by what is stored, so it needs no network.
   */
  function repairKinds() {
    const byFeed = new Map();
    const wrong = new Set();
    for (const [id, item] of items) {
      if (item.sourceId || !item.feedUrl) continue;
      const next = isSilentEpisode(item) ? asArticle(item) : item;
      if (next !== item) {
        wrong.add(item.feedUrl);
        items.set(id, next);
      }
      if (!byFeed.has(item.feedUrl)) byFeed.set(item.feedUrl, []);
      byFeed.get(item.feedUrl).push(next);
    }
    let isChanged = wrong.size > 0;
    for (const [url, status] of feedStatus) {
      const next = { ...status };
      if (status.backlog?.some(isSilentEpisode)) {
        wrong.add(url);
        next.backlog = status.backlog.map((entry) => (isSilentEpisode(entry) ? asArticle(entry) : entry));
      }
      // The next check has to read it all again, for the text and the pictures that were left out.
      if (wrong.has(url)) {
        delete next.etag;
        delete next.lastModified;
      }
      const listed = byFeed.get(url) || [];
      if (status.module === 'podcasts' && isPublication([...listed, ...(next.backlog || [])])) next.module = moduleForFeed(url);
      if (!wrong.has(url) && next.module === status.module) continue;
      feedStatus.set(url, next);
      isChanged = true;
    }
    for (const [id, item] of items) {
      const module = feedStatus.get(item.feedUrl)?.module;
      if (!item.sourceId && item.module === 'podcasts' && module && module !== 'podcasts') {
        items.set(id, { ...item, module });
        isChanged = true;
      }
    }
    if (!isChanged) return;
    try {
      save(['items', 'feeds']);
    } catch {
      // It is right in memory, and is written with the next change.
    }
  }

  function titleOf(id) {
    return (items.get(id) || notes.get(id) || history.get(id))?.title || feedTitles.get(id);
  }

  /**
   * Deduplicates Bluesky entries sharing the same post URL (author post + followed reposts, multiple reposts,
   * and discovery search duplicates) into one row carrying `extra.repostedBy`, keeping the original post's id stable.
   */
  function dedupeBlueskyList(list) {
    const ordered = list.sort((a, b) => b.time - a.time);
    const groups = new Map();
    for (const entry of ordered) {
      const { item } = entry;
      if (item.extra?.network !== 'Bluesky' || !item.sourceUrl) continue;
      const bucket = groups.get(item.sourceUrl);
      if (bucket) bucket.push(entry);
      else groups.set(item.sourceUrl, [entry]);
    }
    const winners = new Map();
    const mergedByWinner = new Map();
    for (const [url, bucket] of groups) {
      if (bucket.length < 2) continue;
      const isDiscovery = (entry) => Boolean(entry.item.extra?.discoveryProvider && !entry.item.saved && !entry.item.pinned);
      const followed = bucket.filter((entry) => !isDiscovery(entry));
      const pool = followed.length ? followed : bucket;
      const rank = (entry) => (
        (entry.item.saved || entry.item.pinned ? 0 : 2)
        + (entry.item.extra?.repostedBy ? 1 : 0)
      );
      let winner = pool[0];
      for (const entry of pool.slice(1)) {
        if (rank(entry) < rank(winner)) winner = entry;
      }
      winners.set(url, winner);
      if (pool.length > 1) {
        const reposters = [];
        for (const { item } of pool) {
          const name = item.extra?.repostedBy;
          if (name && !reposters.includes(name)) reposters.push(name);
        }
        const saved = pool.some(({ item }) => item.saved);
        const pinned = pool.some(({ item }) => item.pinned);
        const read = pool.some(({ item }) => item.read);
        const status = pool.some(({ item }) => item.status === 'done') ? 'done' : winner.item.status;
        mergedByWinner.set(winner, {
          ...winner,
          item: {
            ...winner.item,
            saved,
            pinned,
            read,
            status,
            ...(reposters.length ? { extra: { ...winner.item.extra, repostedBy: reposters.join(', ') } } : {}),
          },
        });
      }
    }
    if (!winners.size) return ordered;
    const out = [];
    for (const entry of ordered) {
      const { item } = entry;
      if (item.extra?.network === 'Bluesky' && item.sourceUrl && winners.has(item.sourceUrl)) {
        if (winners.get(item.sourceUrl) !== entry) continue;
        out.push(mergedByWinner.get(entry) || entry);
      } else {
        out.push(entry);
      }
    }
    return out;
  }

  /** Rows for “Recently changed”. A deleted note is kept whole for as long as it can be brought back. */
  function describe({ changes, savedNotes, deleted }, next) {
    const dayOfMap = (map, id) => {
      const d = map.get(id)?.day;
      return d && d >= todayBriefDay(next.at) ? d : '';
    };
    const withDay = (map, id, state) => {
      const briefDay = dayOfMap(map, id);
      return state || briefDay ? { ...(state || {}), briefDay } : undefined;
    };
    const changed = changes.filter(({ id }) => items.has(id)).map(({ id }) => ({
      id, title: titleOf(id), before: withDay(briefAdded, id, states.get(id)), after: withDay(next.briefAdded, id, next.states.get(id)),
    }));
    const noteIds = [...new Set([...changes.map(({ id }) => id).filter((id) => notes.has(id)), ...savedNotes.map(({ id }) => id)])].filter((id) => next.notes.has(id));
    return [
      ...describeItems(changed),
      ...noteIds.flatMap((id) => describeNote({ id, before: withDay(briefAdded, id, notes.get(id)), after: withDay(next.briefAdded, id, next.notes.get(id)) })),
      ...deleted.flatMap((id) => describeNote({ id, before: withDay(briefAdded, id, notes.get(id)) }).map((row) => ({ ...row, deletedNote: notes.get(id), basedOn: basis.list('note').get(id) || [], made: basis.find(id) }))),
    ];
  }

  /** What clients are told about a private item. */
  function markOf(id) {
    const cause = privacy.causeOf(id);
    return cause ? { private: { by: cause.by } } : {};
  }

  /** Items go. What was made from a private one stays private, and so does its conversation. */
  function leave(ids) {
    if (!ids.length) return;
    judgeAgain();
    choices.change(privacy.beforeLeaving(ids));
    for (const id of ids) {
      items.delete(id);
      storyArticles.delete(id);
    }
    rescanStories = true;
    judgeAgain();
  }

  /** What was made from a private item keeps its basis, so that it stays private. Only the id is left of it. */
  function forgetBasis(ids) {
    for (const id of ids) {
      const left = choices.get('left', id);
      if (left && !left.by) choices.change([['left', id, null]]);
      if (!left?.by) basis.forget(id);
      else for (const type of ['note', 'event']) basis.set(type, id, []);
    }
  }

  /** @param {any[]} rows   Of deleted notes */
  async function forgetNotes(rows) {
    const ids = rows.map(({ deletedNote }) => deletedNote.id).filter((id) => !notes.has(id));
    write(() => {
      for (const { n } of rows) journal.remove(n);
      journal.forget(ids);
    });
    revision += 1;
    if (ids.length) await eraseTraces({ ids });
  }

  /** After 30 days a change can't be undone, and a deleted note is gone for good. */
  function expire(at) {
    const old = journal.listOld(at);
    if (!old.length) return;
    const deletedNotes = old.filter(({ deletedNote, undone }) => deletedNote && !undone);
    write(() => old.filter((row) => !deletedNotes.includes(row)).forEach(({ n }) => journal.remove(n)));
    if (deletedNotes.length) void forgetNotes(deletedNotes);
    const ids = old.filter(({ undone }) => !undone).flatMap(({ undo }) => undo?.gone || []);
    if (ids.length) void eraseTraces({ ids });
  }

  /** What became too old leaves, also when no source has anything new. */
  function cleanUp() {
    const before = items.size;
    expire(now());
    const time = prune(now());
    if (items.size !== before) revision += 1;
    choices.change(privacy.beforeLeaving(history.listOld(time).filter((id) => !items.has(id))));
    save(['items', 'states', 'brief_added'], () => keeping.forgetOld(time));
  }

  // ---- Saving -----------------------------------------------------------------------------------

  /** All of it or nothing. What is in memory follows the database when that fails. */
  function write(work) {
    try {
      return saveAll(db, work);
    } catch (err) {
      journal.reload();
      history.reload();
      throw err;
    }
  }

  /** What was made from these and is not going with them. */
  function findMade(ids) {
    const all = new Map(ids.flatMap((id) => basis.find(id)).map((made) => [`${made.type} ${made.id}`, made]));
    return [...all.values()].filter(({ id }) => !ids.includes(id));
  }

  /** Write what changed in these tables, and `also`, all of it or nothing. */
  function save(names, also = () => {}) {
    judgeAgain();
    if (names.includes('items')) {
      rescanStories = true;
      refreshStories();
      for (const [id] of storyInputs) {
        const before = states.get(id);
        const value = sharedState(id);
        if (value?.status === 'done' && before?.status !== 'done' || value?.read && !before?.read) {
          states.set(id, { ...before, ...(value.status === 'done' ? { status: 'done' } : {}), ...(value.read ? { read: true } : {}), updatedAt: now() });
        }
      }
    }
    const done = [];
    write(() => {
      for (const name of names) {
        const current = { items, feeds: feedStatus, states, notes, brief_added: briefAdded }[name];
        const before = stored[name];
        for (const [id, value] of current) {
          const known = before.get(id);
          if (name === 'items') {
            const hasSameText = known && isSameItem(known.item, value);
            if (hasSameText && known.lastSeenAt === value.lastSeenAt && isDeepStrictEqual(known.alsoIn, value.alsoIn)) continue;
            // Feeds send the same entries again and again.
            if (hasSameText) tables.items.patch(id, value, ['last_seen_at', 'more']);
            else tables.items.put(id, value);
            if (!hasSameText) index(id);
          } else {
            if (known === value) continue;
            tables[name].put(id, value);
            if (name === 'notes' || (name === 'states' && known?.userNote !== value.userNote)) index(id);
          }
          done.push(() => before.set(id, name === 'items' ? asStored(value) : value));
        }
        for (const [id, known] of before) {
          if (current.has(id)) continue;
          tables[name].remove(id);
          if (name === 'items' || name === 'notes' || known.userNote) index(id);
          done.push(() => before.delete(id));
        }
      }
      also();
    });
    judgeAgain();
    // Only now, so that a failed write is tried again with the next one.
    for (const finish of done) finish();
    if (!names.every((name) => name === 'feeds')) void noticePrivate().catch(() => {});
  }

  function listOpen() {
    const hidden = privacy.ids();
    return new Set([...items.keys(), ...history.all.keys(), ...notes.keys()].filter((id) => !hidden.has(id)));
  }

  /**
   * What goes with a source, and what of it is the person's own.
   * @param {string} sourceId @param {{ keepSaved?: boolean, stays?: Set<string>, only?: (item: any) => boolean }} [options]
   */
  function listLeaving(sourceId, { keepSaved = false, stays = new Set(), only } = {}) {
    const ids = [];
    /** Another feed that stays lists it too, so from now on it is from that one. @type {[string, any][]} */
    const moves = [];
    for (const item of items.values()) {
      if (!isOf(item, sourceId) && !(item.alsoIn || []).includes(sourceId)) continue;
      if (only && !only(item)) continue;
      if (keepSaved && (isKept(stateWithBrief(item.id, states.get(item.id))) || held[item.id])) continue;
      const others = (item.alsoIn || []).filter((url) => url !== sourceId);
      const next = isOf(item, sourceId) ? others.find((url) => stays.has(url)) : item.feedUrl;
      if (!next) ids.push(item.id);
      // Its new feed gives it its own identifier with the next check.
      else moves.push([item.id, { ...item, feedUrl: next, alsoIn: others.length > (next === item.feedUrl ? 0 : 1) ? others.filter((url) => url !== next) : undefined, ...(next !== item.feedUrl ? { guid: '' } : {}) }]);
    }
    /** Mail that is in no list any more. */
    const mails = only ? [] : mail.idsOf(sourceId).filter((id) => !items.has(id));
    const leaving = new Set(ids);
    const past = [...history.all.values()].filter((one) => leaving.has(one.id) || (isOf(one, sourceId) && !items.has(one.id) && (!only || only(one)))).map(({ id }) => id);
    return { ids, mails, own: listOwnOf([...ids, ...mails]), past, moves };
  }

  function listOwnOf(ids) {
    const highlighted = new Set([...basis.list('highlight').values()].flat());
    const later = new Set(mail.readLaterRefs().map(({ id }) => id));
    return ids.flatMap((id) => {
      const { saved, userNote, noteUpdatedAt } = states.get(id) || {};
      const isSaved = Boolean(saved || later.has(id));
      if (!isSaved && !userNote && !highlighted.has(id)) return [];
      const item = items.get(id) || mail.titleOf(id);
      if (!item) return [];
      const isPublic = isPublicSource(item.sourceId || item.feedUrl);
      const source = isPublic && (item.sourceLabel || feedTitles.get(item.feedUrl));
      return [{
        id, title: item.title, kind: item.kind || 'reading', publishedAt: item.publishedAt,
        // Where a public item was is no secret, and the way back to it. Of an account only the title stays.
        ...(source ? { source } : {}), ...(isPublic && /^https?:/i.test(item.url || '') ? { url: item.url } : {}),
        ...(userNote ? { note: userNote, ...(noteUpdatedAt ? { noteUpdatedAt } : {}) } : {}), ...(isSaved ? { saved: true } : {}),
        ...(highlighted.has(id) ? { isHighlighted: true } : {}),
      }];
    });
  }

  /** Something that agents could read has become private: by a choice, or by what it is part of or made from. */
  async function noticePrivate() {
    const hidden = privacy.ids();
    const ids = [...open].filter((id) => hidden.has(id));
    open = listOpen();
    if (!ids.length) return;
    emit(EVENTS.madePrivate, { ids, basedOn: findMade(ids) });
    await eraseMade(ids);
  }

  async function eraseMade(ids) {
    if (!ids.length) return;
    const ofItem = ({ sourceId, feedUrl, alsoIn = [] }) => (sourceId ? [sourceId] : [feedUrl, ...alsoIn]);
    const closed = [...new Set(ids.flatMap((id) => (items.has(id) ? ofItem(items.get(id)) : history.get(id) ? ofItem(history.get(id)) : [])))].filter((key) => !privacy.isSourceOpen(key));
    write(() => ids.forEach((id) => {
      basis.forgetMade(id);
      const record = history.get(id);
      if (!record?.summaryByAi) return;
      const { summary, summaryByAi, ...rest } = record;
      history.write(rest);
    }));
    await eraseTraces({ made: ids, closed });
  }

  function index(id) {
    const item = items.get(id);
    const note = notes.get(id);
    if (item) {
      search.put(id, {
        title: item.title, author: [item.author, item.sourceLabel].filter(Boolean).join(' · '),
        text: item.body?.includes(item.excerpt) ? item.body : [item.excerpt, item.body].filter(Boolean).join('\n'), note: states.get(id)?.userNote,
      });
    } else if (note) search.put(id, { title: note.title, text: note.body, note: note.userNote });
    else search.remove(id);
  }

  function saveRecords(all) {
    const changed = [];
    for (const [name, records] of Object.entries(all)) {
      const before = (storedRecords[name] ||= tables[name].readRaw
        ? tables[name].readRaw()
        : new Map([...tables[name].read()].map(([id, value]) => [id, JSON.stringify(value)])));
      const puts = [];
      const removes = [];
      for (const [id, value] of Object.entries(records)) {
        const text = JSON.stringify(value);
        if (before.get(id) !== text) puts.push({ id, value, text });
      }
      for (const id of before.keys()) if (!Object.hasOwn(records, id)) removes.push(id);
      if (puts.length || removes.length) changed.push({ name, before, puts, removes });
    }
    if (!changed.length) return;
    write(() => {
      for (const { name, puts, removes } of changed) {
        for (const { id, value } of puts) tables[name].put(id, value);
        for (const id of removes) tables[name].remove(id);
      }
    });
    for (const { name, before, puts, removes } of changed) {
      for (const { id, text } of puts) before.set(id, text);
      for (const id of removes) before.delete(id);
    }
  }

  /** First start with a database, or an older version ran in between: the newest change wins. */
  function addOldFiles({ checksums, items: oldItems, feeds, states: oldStates, notes: oldNotes }) {
    const deletedAt = new Map(deletedOnPurpose.all().filter(({ kind }) => kind === 'note').map(({ id, at }) => [id, at]));
    const isFirst = !meta.read('old_files');
    const added = { items: [], feeds: [], states: [], notes: [] };
    const add = (name, target, id, value, isNewer) => {
      if (target.has(id) && !isNewer(target.get(id))) return;
      target.set(id, value);
      added[name].push([id, value]);
    };
    for (const item of oldItems) add('items', items, item.id, item, ({ lastSeenAt }) => item.lastSeenAt > lastSeenAt);
    for (const [url, value] of Object.entries(feeds)) add('feeds', feedStatus, url, value, ({ lastAttemptAt = 0 }) => value.lastAttemptAt > lastAttemptAt);
    for (const [id, value] of Object.entries(oldStates)) add('states', states, id, value, ({ updatedAt = 0 }) => value.updatedAt > updatedAt);
    for (const [id, value] of Object.entries(oldNotes)) if (!(deletedAt.get(id) >= (value.updatedAt ?? 0))) add('notes', notes, id, value, ({ updatedAt = 0 }) => value.updatedAt > updatedAt);
    saveAll(db, () => {
      for (const [name, list] of Object.entries(added)) {
        for (const [id, value] of list) tables[name].put(id, value);
        if (!list.every(([id, value]) => tables[name].holds(id, value))) {
          throw new CounterphaseError('Your data could not be moved to the new storage. Nothing was changed. Go back to the previous version and report this.', 'storage_move');
        }
      }
      for (const [id] of [...added.items, ...added.states, ...added.notes]) index(id);
      meta.write('old_files', { movedAt: isFirst ? now() : meta.read('old_files').movedAt, checksums });
    });
    for (const [name, list] of Object.entries(added)) for (const [id, value] of list) stored[name].set(id, name === 'items' ? asStored(value) : value);
  }

  function inTurn(work) {
    const run = chores.then(work);
    chores = run.catch(() => {});
    return run;
  }

  /**
   * Deleted means gone: also from the write-ahead log, the daily copy, the old files and the copies made before updates.
   * What fails is tried again by `maintain`.
   * `made` and `closed` are items that stay and their sources: only what an AI made or learnt from them goes.
   * @param {Partial<import('./old-files.mjs').Deleted>} deleted
   */
  async function eraseTraces(deleted) {
    const before = meta.read('erase') || {};
    const together = (name) => [...new Set([...(before[name] || []), ...(deleted[name] || [])])];
    write(() => meta.write('erase', { ids: together('ids'), sources: together('sources'), made: together('made'), closed: together('closed'), learning: together('learning'), whole: together('whole'), taskApps: together('taskApps'), history: Boolean(before.history || deleted.history) }));
    await inTurn(eraseNow).catch(() => {});
  }

  /** Without the backups. The files that the server itself falls back on still lose it, or it would come back. */
  function eraseHere(traces) {
    const run = inTurn(async () => {
      emptyLog(db);
      await eraseFromFiles(dataDir, traces);
      await refreshCopy();
    });
    return run.catch(() => {});
  }

  async function refreshCopy() {
    const copy = path.join(dataDir, BACKUP_FILE);
    const hasCopy = await fs.stat(copy).catch(() => null);
    await fs.rm(copy, { force: true });
    const info = meta.read('old_files');
    const checksums = await oldFiles.checksums();
    if (info) write(() => meta.write('old_files', { ...info, checksums: { ...info.checksums, ...checksums } }));
    if (hasCopy) await writeBackup(db, dataDir);
  }

  async function eraseNow() {
    const asked = meta.read('erase');
    if (!asked) return;
    const deleted = { ...asked, highlights: [...basis.list('highlight').keys()] };
    emptyLog(db);
    await eraseFromFiles(dataDir, deleted);
    await eraseFromCopies(dataDir, deleted);
    const copy = path.join(dataDir, BACKUP_FILE);
    const hasCopy = await fs.stat(copy).catch(() => null);
    await fs.rm(copy, { force: true });
    const info = meta.read('old_files');
    const checksums = await oldFiles.checksums();
    const isDone = isDeepStrictEqual(meta.read('erase'), asked);
    write(() => {
      if (info) meta.write('old_files', { ...info, checksums: { ...info.checksums, ...checksums } });
      if (isDone) meta.write('erase', null);
    });
    emptyLog(db);
    if (hasCopy) await writeBackup(db, dataDir);
  }

  function emit(name, detail) {
    if (name === EVENTS.itemsAdded && !detail.ids.length) return;
    try {
      events.emit(name, detail);
    } catch {
      // A listener must never undo a saved change.
    }
  }

  function prune(at) {
    const { time, stays, leaves } = keeping.sort(at);
    if (leaves.length) {
      write(() => keeping.letGo(leaves, at));
      leave(leaves.map(({ id }) => id));
    }
    items = new Map(stays.map((item) => [item.id, item]));
    // Written with the next change. A lingering "done" mark is harmless until then.
    states = new Map([...states].filter(([id, state]) => items.has(id) || time - state.updatedAt < STATE_MAX_AGE_MS));
    briefAdded = new Map([...briefAdded].filter(([id, entry]) => (items.has(id) || notes.has(id)) && time - entry.addedAt < 7 * DAY_MS));
    return time;
  }
}

/** Called an episode, with nothing to play. @param {any} entry   An item of a feed, or an entry that waits */
const isSilentEpisode = (entry) => (entry.kind === 'podcast' || entry.itemType === 'podcast') && !entry.media?.url;
const asArticle = ({ media: _media, ...entry }) => ({
  ...entry, kind: 'reading', itemType: itemType({ ...entry, kind: 'reading', itemType: undefined }),
  ...(entry.body === 'This episode has no show notes.' ? { body: entry.excerpt || '' } : {}),
});

const MAIL_FIELDS = ['sender', 'folder', 'thread'];
const arrivalLess = new WeakMap();
/** Asked for thousands of times each time the list is made, so it is copied once. Only these two change in place. */
function withoutArrival(item) {
  const known = arrivalLess.get(item);
  if (known && known.lastSeenAt === item.lastSeenAt && known.alsoIn === item.alsoIn) return known;
  const { firstSeenAt: _firstSeenAt, ...rest } = item;
  arrivalLess.set(item, rest);
  return rest;
}
const pickFields = (record, names) => Object.fromEntries(names.filter((name) => record[name] !== undefined).map((name) => [name, record[name]]));

const asStored = (item) => ({ item, lastSeenAt: item.lastSeenAt, alsoIn: item.alsoIn });

/** Apart from when and where it was seen. */
function isSameItem(a, b) {
  return a === b || isDeepStrictEqual({ ...a, lastSeenAt: 0, alsoIn: null }, { ...b, lastSeenAt: 0, alsoIn: null });
}

/** Whether it came from this account or feed. */
const isOf = ({ sourceId, feedUrl }, source) => (sourceId ? sourceId === source : feedUrl === source);

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function invalid(message) {
  return new CounterphaseError(message, 'invalid_change');
}

const MAIL_SECTION_CHOICES = ['', 'matters', 'recent', 'earlier'];
const FEED_SECTION_CHOICES = ['', 'for-you', 'more'];
const BOOLEAN_FIELDS = ['saved', 'pinned', 'read'];

function validateState(input, extraFields = []) {
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'id' || extraFields.includes(key)) continue;
    if (BOOLEAN_FIELDS.includes(key) && typeof value === 'boolean') out[key] = value;
    else if (key === 'status' && STATUSES.includes(value)) out.status = value;
    else if (key === 'sectionChoice' && (MAIL_SECTION_CHOICES.includes(value) || FEED_SECTION_CHOICES.includes(value))) out.sectionChoice = value;
    else if (key === 'savedBucket' && (value === '' || SAVED_BUCKETS.includes(value))) out.savedBucket = value;
    else if (key === 'briefDay' && (value === '' || value === null || value === 'today' || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00Z`).toJSON()?.startsWith(value)))) {
      out.briefDay = value === null ? '' : value;
    } else if (key === 'userNote' && typeof value === 'string') {
      if (value.length > MAX_NOTE_CHARS) throw invalid('That note is too long to save.');
      out.userNote = value;
    } else throw invalid('The change contains an unsupported field or value.');
  }
  return out;
}

function validateChanges(input) {
  if (!isRecord(input)) throw invalid('Expected a JSON object.');
  const { changes = [], notes: savedNotes = [], deletedNotes = [], ...rest } = input;
  if (Object.keys(rest).length || ![changes, savedNotes, deletedNotes].every(Array.isArray)) {
    throw invalid('Expected changes, notes and deletedNotes lists.');
  }
  if (changes.length > MAX_CHANGES || savedNotes.length > 100 || deletedNotes.length > 1000) throw invalid('Too many changes at once.');
  const isId = (id, ...patterns) => typeof id === 'string' && patterns.some((pattern) => pattern.test(id));
  return {
    changes: changes.map((change) => {
      if (!isRecord(change) || !isId(change.id, ITEM_ID_RE, NOTE_ID_RE)) throw invalid('A change has an invalid item id.');
      return { id: change.id, ...validateState(change) };
    }),
    savedNotes: savedNotes.map((note) => {
      if (!isRecord(note) || !isId(note.id, NOTE_ID_RE) || typeof note.title !== 'string' || typeof note.body !== 'string') {
        throw invalid('A note is missing its id, title or text.');
      }
      if (note.title.length > 500 || note.body.length > MAX_NOTE_CHARS) throw invalid('That note is too long to save.');
      if (note.sectionChoice !== undefined) throw invalid('Notes cannot be moved between these sections.');
      return {
        id: note.id, title: note.title, body: note.body, ...validateState(note, ['title', 'body', 'basedOn']),
        ...(note.basedOn === undefined ? {} : { basedOn: validateBasis(note.basedOn) }),
      };
    }),
    deletedNotes: deletedNotes.map((id) => {
      if (!isId(id, NOTE_ID_RE)) throw invalid('A deleted note has an invalid id.');
      return id;
    }),
  };
}

/** They need not be here any more: a note can be restored long after its items are gone. */
function validateBasis(ids) {
  const isValid = Array.isArray(ids) && ids.length <= MAX_BASIS && ids.every((id) => typeof id === 'string' && (ITEM_ID_RE.test(id) || NOTE_ID_RE.test(id)));
  if (!isValid) throw invalid(`Name up to ${MAX_BASIS} items that it is based on, by their ids.`);
  return [...new Set(ids)];
}

function withoutAgent(state = {}) {
  const { byAgent, ...rest } = state;
  return rest;
}

/** Which fields were last set by an agent. Adding to a note of the person leaves it theirs. */
function agentFields(before, patch, by) {
  const changed = Object.keys(patch);
  const byAgent = (before?.byAgent || []).filter((field) => !changed.includes(field));
  if (by !== 'person') byAgent.push(...changed.filter((field) => field !== 'userNote' || !before?.userNote || before.byAgent?.includes(field)));
  return byAgent.length ? { byAgent } : {};
}

function clientState(state, briefDay = '') {
  const noteUpdatedAt = state?.userNote ? (state.noteUpdatedAt || state.updatedAt || null) : null;
  return {
    status: state?.status || 'active',
    saved: Boolean(state?.saved),
    pinned: Boolean(state?.pinned),
    ...(briefDay ? { briefDay } : {}),
    read: Boolean(state?.read),
    userNote: state?.userNote || '',
    ...(Number.isFinite(noteUpdatedAt) && noteUpdatedAt > 0 ? { noteUpdatedAt } : {}),
    ...(state?.sectionChoice ? { sectionChoice: state.sectionChoice } : {}),
    ...(state?.savedBucket ? { savedBucket: state.savedBucket } : {}),
  };
}

const feedToneCache = new Map();
function toneOfFeed(feedUrl) {
  let tone = feedToneCache.get(feedUrl);
  if (!tone) {
    tone = TONES[Number.parseInt(hash(feedUrl).slice(0, 4), 16) % TONES.length];
    if (feedToneCache.size > 2000) feedToneCache.clear();
    feedToneCache.set(feedUrl, tone);
  }
  return tone;
}

const initialsCache = new Map();
function cachedInitials(name, handle = '') {
  const key = `${name}\0${handle}`;
  let value = initialsCache.get(key);
  if (!value) {
    value = initialsOf(name, handle) || '?';
    if (initialsCache.size > 2000) initialsCache.clear();
    initialsCache.set(key, value);
  }
  return value;
}

function sameFeedHost(a, b) {
  try {
    return new URL(a).hostname.replace(/^www\./, '').toLowerCase() === new URL(b).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return false;
  }
}

/** The parts of a social post, for the page. It asks this server for the pictures, so it only hears which there are. */
function withoutPictureAddresses({ images, quote, linkPicture, ...post }) {
  const { avatar, picture, ...quoted } = quote || {};
  return {
    ...post,
    ...(images ? { images: images.map(({ kind, alt }) => ({ kind, ...(alt ? { alt } : {}) })) } : {}),
    ...(quote ? { quote: { ...quoted, ...(avatar ? { hasAvatar: true } : {}), ...(picture ? { hasPicture: true } : {}) } } : {}),
    ...(linkPicture ? { hasLinkPicture: true } : {}),
  };
}

function toClientItem(item, state, feed, at, briefDay = '', sourceNames = () => '') {
  const publisherName = item.publisherName && !/^(?:©|\(c\)|copyright\b|photo\b|credit\b)/i.test(item.publisherName) ? item.publisherName : '';
  const given = publisherName || feed?.title || item.sourceLabel || new URL(item.feedUrl).hostname || 'Counterphase';
  // One name for the source: what is shown, its initials and its tile all come from it.
  const source = ((item.kind || 'reading') === 'reading' && sourceNames(item, given)) || given;
  const { transcript, ...media } = item.media || {};
  const { avatar, post, ...extra } = item.extra || {};
  const isSocialFeedPost = (item.kind || 'reading') === 'reading' && isSocialPostAddress(item.url) && sameFeedHost(item.url, item.feedUrl);
  const kind = isSocialFeedPost ? 'social' : (item.kind || 'reading');
  return {
    id: item.id,
    kind,
    // A Mastodon or Bluesky account followed by its feed gives posts, also when they were stored as articles.
    itemType: isSocialFeedPost ? 'post' : item.itemType || itemType(item),
    ...((!item.kind || item.kind === 'reading') && !isSocialFeedPost && /^https?:\/\//i.test(item.feedUrl) ? { isRss: true } : {}),
    sourceLabel: source,
    ...(feed?.title && feed.title !== source ? { configuredFeedTitle: feed.title } : {}),
    author: item.author || source,
    // A post is by a person: "Ada Example (@ada)" is AE, not the letters of the source.
    avatarInitials: kind === 'social' || item.extra?.xHandle
      ? cachedInitials(item.author || '', item.extra?.xHandle || item.extra?.handle || source)
      : cachedInitials(source),
    avatarTone: toneOfFeed(item.feedUrl),
    title: item.title,
    gist: item.excerpt || source,
    body: item.body || 'This feed only sends the headline. Open the original to read it.',
    timestampLabel: timeLabel(item.publishedAt, at),
    priority: 'normal',
    chips: feed?.topic ? [{ label: feed.topic, tone: 'grey' }] : [],
    ...(item.url ? { sourceUrl: item.url } : {}),
    ...(item.kind === 'mail' ? { account: item.sourceId } : {}),
    ...(item.media ? { media } : {}),
    ...(transcript && !item.sourceId ? { transcriptRevision: transcript.revision } : {}),
    ...(item.media?.durationSec ? { durationSec: item.media.durationSec } : {}),
    ...(item.extra ? { extra: { ...extra, ...(avatar ? { avatar: true } : {}) } } : {}),
    ...(post ? { post: withoutPictureAddresses(post) } : {}),
    // Not its address: the page asks this server for the picture.
    ...(item.picture ? { hasPicture: true } : {}),
    publishedAt: item.publishedAt,
    ...clientState(state, briefDay),
  };
}

function toClientNote(note, at, basedOn, briefDay = '') {
  const firstLine = note.body.split('\n').map((line) => line.replace(/^[-*#>\s]+/, '').trim()).find(Boolean);
  return {
    id: note.id,
    kind: 'note',
    module: 'notes',
    sourceLabel: 'Notes · Quick note',
    author: 'Local Note',
    avatarInitials: 'QN',
    avatarTone: 'teal',
    title: note.title,
    gist: firstLine ? clip(firstLine, 110) : 'Local note.',
    body: note.body,
    timestampLabel: `Updated ${timeLabel(note.updatedAt, at)}`,
    ...(Number.isFinite(note.updatedAt) ? { writtenAt: note.updatedAt } : {}),
    priority: 'normal',
    chips: [{ label: 'Local note', tone: 'teal' }],
    // So that the browser can restore a note that was deleted by mistake.
    ...(basedOn ? { basedOn } : {}),
    ...clientState(note, briefDay),
  };
}

const itemDateLabel = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export function timeLabel(time, at) {
  const minutes = Math.floor((at - time) / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  const date = new Date(time);
  const sameYear = date.getFullYear() === new Date(at).getFullYear();
  if (!Number.isFinite(date.getTime())) return 'Invalid Date';
  // Use the local day even if the system time zone changes after the formatter is created.
  const label = itemDateLabel.format(date.getTime() - date.getTimezoneOffset() * 60_000);
  return sameYear ? label.slice(0, label.lastIndexOf(' ')) : label;
}

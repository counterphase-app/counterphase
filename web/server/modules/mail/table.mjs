/**
 * What is known about the mailboxes: the messages of the last months in every folder that is followed. Only the person
 * gets to see this. An AI or an agent sees a mail as an item, through a door, and only the recent ones from the inbox
 * are items (see sync.mjs).
 *
 * One row for each place of a message. `uid` is its number in that folder, and `id` is that of the item, which stays the
 * same when a message moves to another folder and back.
 */
import { openWords } from '../../database.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { CHANGE_TABLES, openChangeTable } from './change-table.mjs';
import { FOLLOW_UP_TABLES, openFollowUpTable } from './follow-ups.mjs';
import { groupThreads } from './conversations.mjs';
import { openOutgoingTable, OUTGOING_TABLES } from './outgoing-table.mjs';
import { unfinished } from './outgoing-view.mjs';

const MAX_CACHED_FOLDERS = 100;

/** Strict newest-first order by (timestamp DESC, unique id DESC). */
export function compareMailCursor(a, b) {
  if (a.at !== b.at) return b.at - a.at;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** Encodes a stable paging cursor for a mail row or draft. */
export function encodeMailCursor(at, id) {
  return `${Math.trunc(at)}:${id}`;
}

/** Parses `<timestamp>:<id>` or returns null when malformed. @returns {{ at: number, id: string } | null} */
export function parseMailCursor(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 240) return null;
  const sep = raw.indexOf(':');
  if (sep <= 0 || sep === raw.length - 1) return null;
  const timeText = raw.slice(0, sep);
  if (!/^-?\d+$/.test(timeText)) return null;
  const at = Number(timeText);
  const id = raw.slice(sep + 1);
  if (!Number.isSafeInteger(at) || !id) return null;
  return { at, id };
}

/**
 * First index in `ordered` (sorted by `compareMailCursor`) that comes strictly after `cursor`.
 * Supports both composite `{ at, id }` cursors and legacy timestamp-only `{ at }` cursors.
 */
export function findAfterCursor(ordered, cursor) {
  if (!cursor) return 0;
  let lo = 0;
  let hi = ordered.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const entry = ordered[mid];
    const isAfter = cursor.id !== undefined
      ? entry.at < cursor.at || (entry.at === cursor.at && entry.id < cursor.id)
      : entry.at < cursor.at;
    if (isAfter) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Not one of the numbered steps of the database: it changes no other table. */
export const MAIL_TABLES = `
  CREATE TABLE IF NOT EXISTS mail_folders (
    source TEXT NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, uid_validity TEXT, checked_at INTEGER, PRIMARY KEY (source, path)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS mail_messages (
    n INTEGER PRIMARY KEY, source TEXT NOT NULL, folder TEXT NOT NULL, uid INTEGER NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL,
    seen INTEGER NOT NULL, answered INTEGER NOT NULL, thread TEXT NOT NULL, data TEXT NOT NULL, UNIQUE (source, folder, uid)
  );
  CREATE INDEX IF NOT EXISTS mail_messages_id ON mail_messages (id);
  CREATE INDEX IF NOT EXISTS mail_messages_folder_at ON mail_messages (source, folder, at DESC, n DESC, id, answered);
  CREATE INDEX IF NOT EXISTS mail_messages_at ON mail_messages (at DESC, n DESC);
  CREATE TABLE IF NOT EXISTS mail_threads (
    source TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL,
    PRIMARY KEY (source, key, n)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS mail_threads_n ON mail_threads (n);
  CREATE TABLE IF NOT EXISTS mail_sent_recipients (
    n INTEGER NOT NULL, address TEXT NOT NULL, PRIMARY KEY (n, address)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS mail_sent_recipients_address ON mail_sent_recipients (address);
  CREATE TABLE IF NOT EXISTS mail_read_later (
    id TEXT PRIMARY KEY, source TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS mail_made (
    id TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, made_from TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (id, kind)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS mail_made_with_from ON mail_made (id) WHERE made_from <> '[]';
  CREATE VIRTUAL TABLE IF NOT EXISTS mail_search USING fts5(title, people, text, tokenize = "unicode61 remove_diacritics 2");
  INSERT INTO mail_search(mail_search, rank) VALUES ('secure-delete', 1);
  ${CHANGE_TABLES}${OUTGOING_TABLES}${FOLLOW_UP_TABLES}`;

/**
 * @typedef {{ name: string, bytes: number, mime: string, path?: string, encoding?: string, cid?: string, isEstimate?: boolean }} MailFile
 * @typedef {{ externalId: string, title: string, author: string, from: import('./mime.mjs').Person, to: import('./mime.mjs').Person[], cc: import('./mime.mjs').Person[],
 *   excerpt: string, intakePriority?: boolean, intakeBackfill?: boolean, text?: string, foundAt?: number, rich?: object[], files: MailFile[], messageId: string, isCut?: boolean, isBulk?: boolean, isAutomated?: boolean, isFutureDate?: boolean, inReplyTo?: string, replyTo?: import('./mime.mjs').Person[], refs?: string[], unsubscribe?: { url: string } }} MailData
 * @typedef {{ n: number, source: string, folder: string, uid: number, id: string, at: number, isSeen: boolean, isAnswered: boolean, thread: string[], data: MailData }} MailRow
 * @typedef {{ path: string, name: string, role: string, uidValidity: string | null, checkedAt: number | null }} Folder
 */

const LIGHT_SELECT = `SELECT n, source, folder, uid, id, at, seen, answered, thread,
      data ->> '$.title' AS title, data ->> '$.author' AS author, data ->> '$.from.address' AS fromAddr,
      data ->> '$.inReplyTo' AS replyToId, data ->> '$.isAutomated' AS automated, data ->> '$.intakePriority' AS intakePriority,
      data -> '$.invitation' AS invitation,
      data ->> '$.unsubscribe' IS NOT NULL AS hasUnsubscribe,
      COALESCE(data ->> '$.isBulk', 0) OR data ->> '$.unsubscribe' IS NOT NULL AS bulk,
      CASE WHEN json_array_length(data, '$.files') > 0 THEN EXISTS (SELECT 1 FROM json_each(data, '$.files') WHERE value ->> '$.name' <> '') ELSE 0 END AS files
      FROM mail_messages`;

/** @param {import('node:sqlite').DatabaseSync} db @param {(work: () => void) => void} inOne   All of it or nothing @param {{ madeFlushMs?: number, onMadeError?: (err: any) => void }} [options] */
export function openMailTable(db, inOne, { madeFlushMs = 6000, onMadeError = (err) => console.warn(`Counterphase mail_made cache write failed: ${err?.code || err?.message || err}`) } = {}) {
  const sql = Object.fromEntries(Object.entries({
    folders: 'SELECT * FROM mail_folders WHERE source = ?',
    allFolders: 'SELECT source, path, role FROM mail_folders',
    foldersByRole: 'SELECT source, path, role FROM mail_folders WHERE role = ?',
    folderRole: 'SELECT role FROM mail_folders WHERE source = ? AND path = ?',
    folderSources: 'SELECT DISTINCT source FROM mail_folders',
    putFolder: `INSERT INTO mail_folders (source, path, name, role) VALUES (?, ?, ?, ?)
      ON CONFLICT (source, path) DO UPDATE SET name = excluded.name, role = excluded.role`,
    checkFolder: 'UPDATE mail_folders SET uid_validity = ?, checked_at = ? WHERE source = ? AND path = ?',
    dropFolder: 'DELETE FROM mail_folders WHERE source = ? AND path = ?',
    ofFolder: 'SELECT n, uid, id, seen, answered, data ->> \'$.foundAt\' AS found FROM mail_messages WHERE source = ? AND folder = ?',
    add: 'INSERT OR REPLACE INTO mail_messages (source, folder, uid, id, at, seen, answered, thread, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING n',
    addThread: 'INSERT OR IGNORE INTO mail_threads (source, key, n) VALUES (?, ?, ?)',
    dropThreads: 'DELETE FROM mail_threads WHERE n = ?',
    threadNs: 'SELECT n FROM mail_threads WHERE source = ? AND key = ?',
    addSentRecipient: 'INSERT OR IGNORE INTO mail_sent_recipients (n, address) VALUES (?, ?)',
    dropSentRecipients: 'DELETE FROM mail_sent_recipients WHERE n = ?',
    sentRecipientAddresses: 'SELECT DISTINCT address FROM mail_sent_recipients',
    sentNameOf: `SELECT data ->> '$.from.name' AS name
      FROM mail_messages JOIN mail_folders ON mail_folders.source = mail_messages.source AND path = folder
      WHERE role = 'sent' AND lower(data ->> '$.from.address') = ? AND COALESCE(data ->> '$.from.name', '') <> ''
      ORDER BY at DESC LIMIT 1`,
    find: 'SELECT n FROM mail_messages WHERE source = ? AND folder = ? AND uid = ?',
    idOfN: 'SELECT id FROM mail_messages WHERE n = ?',
    countAll: 'SELECT COUNT(*) AS c FROM mail_messages',
    folderCounts: 'SELECT source, folder, COUNT(*) AS cnt FROM mail_messages GROUP BY source, folder',
    folderHasAny: 'SELECT 1 FROM mail_messages WHERE source = ? AND folder = ? LIMIT 1',
    folderHasMade: `SELECT 1 FROM mail_messages m
      WHERE m.source = ? AND m.folder = ?
        AND EXISTS (SELECT 1 FROM mail_made mm WHERE mm.id = m.id AND mm.kind IN ('sort', 'place'))
      LIMIT 1`,
    madeTodayIds: "SELECT DISTINCT id FROM mail_made WHERE kind = 'sort' AND at >= ?",
    answeredFlagInbox: `SELECT m.id FROM mail_folders f
      JOIN mail_messages m ON m.source = f.source AND m.folder = f.path
      WHERE f.role = 'inbox' AND m.answered = 1`,
    answeredSentInbox: `SELECT DISTINCT m.id
      FROM mail_folders fs
      JOIN mail_messages s ON s.source = fs.source AND s.folder = fs.path
      JOIN mail_threads ts ON ts.n = s.n
      JOIN mail_threads tm ON tm.source = ts.source AND tm.key = ts.key
      JOIN mail_messages m ON m.n = tm.n
      JOIN mail_folders fm ON fm.source = m.source AND fm.path = m.folder
      WHERE fs.role = 'sent' AND fm.role = 'inbox' AND s.at >= m.at`,
    mark: 'UPDATE mail_messages SET seen = ?, answered = ? WHERE source = ? AND folder = ? AND uid = ?',
    place: 'UPDATE mail_messages SET folder = ?, uid = ? WHERE n = ?',
    seen: 'UPDATE mail_messages SET seen = ? WHERE n = ?',
    drop: 'DELETE FROM mail_messages WHERE n = ?',
    byId: 'SELECT * FROM mail_messages WHERE id = ? ORDER BY n',
    hasId: 'SELECT 1 FROM mail_messages WHERE id = ? LIMIT 1',
    byNumber: 'SELECT * FROM mail_messages WHERE n = ?',
    light: LIGHT_SELECT,
    lightById: `${LIGHT_SELECT} WHERE id = ? ORDER BY n`,
    lightByN: `${LIGHT_SELECT} WHERE n = ?`,
    lightFolderSince: `${LIGHT_SELECT} WHERE source = ? AND folder = ? AND at >= ? ORDER BY at DESC, n DESC`,
    lightFolderSinceLimit: `${LIGHT_SELECT} WHERE source = ? AND folder = ? AND at >= ? ORDER BY at DESC, n DESC LIMIT ?`,
    idsFolderSince: 'SELECT n, id, at FROM mail_messages WHERE source = ? AND folder = ? AND at >= ? ORDER BY at DESC, n DESC',
    trackFolderSince: 'SELECT n, id, source, folder, at, thread FROM mail_messages WHERE source = ? AND folder = ? AND at >= ? ORDER BY at DESC, n DESC',
    trackFolderSinceLimit: 'SELECT n, id, source, folder, at, thread FROM mail_messages WHERE source = ? AND folder = ? AND at >= ? ORDER BY at DESC, n DESC LIMIT ?',
    trackByN: 'SELECT n, id, source, folder, at, thread FROM mail_messages WHERE n = ?',
    lightFolderLimit: `${LIGHT_SELECT} WHERE source = ? AND folder = ? ORDER BY at DESC, n DESC LIMIT ?`,
    lightFolderAfter: `${LIGHT_SELECT} WHERE source = ? AND folder = ? AND (at < ? OR (at = ? AND n < ?)) ORDER BY at DESC, n DESC LIMIT ?`,
    lightFolderAtExact: `${LIGHT_SELECT} WHERE source = ? AND folder = ? AND at = ? AND n < ? ORDER BY n DESC`,
    addWords: 'INSERT INTO mail_search (rowid, title, people, text) VALUES (?, ?, ?, ?)',
    dropWords: 'DELETE FROM mail_search WHERE rowid = ?',
    madeById: 'SELECT kind, at, made_from, data FROM mail_made WHERE id = ?',
    madeOne: 'SELECT data FROM mail_made WHERE id = ? AND kind = ?',
    madeForForget: "SELECT id, kind, made_from FROM mail_made WHERE kind <> 'place'",
    madeByIdForForget: "SELECT id, kind, data FROM mail_made WHERE id = ? AND kind <> 'place'",
    madeWithFromForForget: "SELECT id, kind, made_from FROM mail_made WHERE kind <> 'place' AND made_from <> '[]'",
    tidyMade: 'DELETE FROM mail_made WHERE NOT EXISTS (SELECT 1 FROM mail_messages WHERE mail_messages.id = mail_made.id)',
    putMade: 'INSERT OR REPLACE INTO mail_made (id, kind, at, made_from, data) VALUES (?, ?, ?, ?, ?)',
    dropMade: 'DELETE FROM mail_made WHERE id = ? AND kind = ?',
    sent: 'SELECT 1 FROM mail_messages JOIN mail_folders ON mail_folders.source = mail_messages.source AND path = folder WHERE mail_messages.source = ? AND role = \'sent\' AND data ->> \'$.messageId\' = ? LIMIT 1',
    people: `SELECT mail_messages.source, id, at, role, data ->> '$.from' AS sender, data ->> '$.to' AS receivers, data ->> '$.cc' AS others, data ->> '$.isBulk' AS bulk
      FROM mail_messages JOIN mail_folders ON mail_folders.source = mail_messages.source AND path = folder WHERE role IN ('inbox', 'sent', 'archive') ORDER BY at DESC`,
    words: 'SELECT rowid AS n FROM mail_search WHERE mail_search MATCH ? ORDER BY rowid DESC LIMIT ?',
  }).map(([name, text]) => [name, db.prepare(text)]));
  const words = openWords(db, 'mail_search', { title: 'title', author: 'people', text: 'text' });
  /** Base rows from `mail_messages` without `mail_changes` overlaid, sorted newest first. @type {Light[] | null} */
  let baseLight = null;
  /** Every place without its text, with its conversation and pending `mail_changes` applied. @type {Light[] | null} */
  let light = null;
  /** Row number `n` -> index in `baseLight` / `light`. @type {Map<number, number> | null} */
  let indexByN = null;
  /** Snapshot of `changes.shown()` currently overlaid onto `light`. @type {Map<number, { to?: any, isSeen?: boolean }> | null} */
  let appliedShown = null;
  /** @type {Map<string, Light[]> | null} */
  let ids = null;
  /** @type {Map<string, Light[]> | null} */
  let threads = null;
  /** Cached folder roles (`source\npath` -> role), invalidated when folders change. @type {Map<string, string> | null} */
  let rolesCache = null;
  /** Cached snapshot of `changes.shown()` for SQL-backed reads without `table.all()`. @type {Map<number, any> | null} */
  let shownCache = null;
  /** Bounded LRU caches for targeted SQL-backed light lookups without loading all 492k rows. */
  const MAX_LIGHT_LRU = 16000;
  const lightByIdCache = new Map();
  const convCache = new Map();
  const inboxHeadsCache = new Map();
  const pageStreamCache = new Map();
  let sortedSourcesCache = null;
  /** Ordered thread heads (and unfinished drafts/sent) per folder/box, reused across pages until mail changes. */
  const headsCache = new Map();
  const sortStats = { lightSorts: 0, headSorts: 0 };
  const forgetHeads = () => {
    headsCache.clear();
    pageStreamCache.clear();
    inboxHeadsCache.clear();
    sortedSourcesCache = null;
  };
  let contentRevision = 0;
  const contentChanged = () => { contentRevision += 1; };
  let sentAddresses;
  const forget = ({ sent = true } = {}) => {
    contentChanged();
    if (sent) sentAddresses = undefined;
    baseLight = light = indexByN = appliedShown = ids = threads = null;
    rolesCache = null;
    shownCache = null;
    lightByIdCache.clear();
    convCache.clear();
    forgetHeads();
  };
  function invalidateCachedIds(dirtyIds) {
    for (const id of dirtyIds) {
      const cached = lightByIdCache.get(id);
      if (cached) {
        const conv = cached[0]?.conversation;
        if (conv) {
          const members = convCache.get(conv);
          if (members) for (const m of members) lightByIdCache.delete(m.id);
          convCache.delete(conv);
        }
        lightByIdCache.delete(id);
      }
      const members = convCache.get(id);
      if (members) {
        for (const m of members) lightByIdCache.delete(m.id);
        convCache.delete(id);
      }
    }
  }
  function invalidateCachedNs(dirtyNs) {
    const dirtyIds = new Set();
    for (const n of dirtyNs) {
      if (light && indexByN) {
        const idx = indexByN.get(n);
        if (idx !== undefined) { dirtyIds.add(light[idx].id); continue; }
      }
      const row = sql.idOfN.get(n);
      if (row) dirtyIds.add(row.id);
    }
    invalidateCachedIds(dirtyIds);
  }
  const sameMove = (a, b) => a === b || (Boolean(a && b) && a.isSeen === b.isSeen && a.to?.path === b.to?.path && a.to?.role === b.to?.role);
  function patchRowAt(idx, nextRow) {
    light[idx] = nextRow;
    if (ids) {
      const bucket = ids.get(nextRow.id);
      if (bucket) {
        const pos = bucket.findIndex((one) => one.n === nextRow.n);
        if (pos >= 0) {
          bucket[pos] = nextRow;
          if (bucket.length > 1) bucket.sort((a, b) => Number(b.role === 'inbox') - Number(a.role === 'inbox') || b.at - a.at || b.n - a.n);
        }
      }
    }
    if (threads) {
      const bucket = threads.get(nextRow.conversation);
      if (bucket) {
        const pos = bucket.findIndex((one) => one.n === nextRow.n);
        if (pos >= 0) bucket[pos] = nextRow;
      }
    }
  }
  function onChangesChanged() {
    contentChanged();
    const prevShown = shownCache;
    const nextShown = changes.shown();
    shownCache = nextShown;
    const dirtyNs = new Set();
    if (prevShown) {
      for (const [n, prev] of prevShown) if (!sameMove(prev, nextShown.get(n))) dirtyNs.add(n);
      for (const [n, next] of nextShown) if (!sameMove(prevShown.get(n), next)) dirtyNs.add(n);
    } else if (appliedShown) {
      for (const [n, prev] of appliedShown) if (!sameMove(prev, nextShown.get(n))) dirtyNs.add(n);
      for (const [n, next] of nextShown) if (!sameMove(appliedShown.get(n), next)) dirtyNs.add(n);
    } else {
      for (const n of nextShown.keys()) dirtyNs.add(n);
    }
    if (dirtyNs.size) {
      invalidateCachedNs(dirtyNs);
      forgetHeads();
    } else if (!prevShown && !appliedShown) {
      forgetHeads();
    }
    // Pending `mail_changes` never affect sent mail (`OWN_FOLDERS`), so `sentAddresses` stays valid.
    if (!light || !baseLight || !indexByN || !appliedShown) return;
    if (!dirtyNs.size) return;
    appliedShown = nextShown;
    for (const n of dirtyNs) {
      const idx = indexByN.get(n);
      if (idx === undefined) continue;
      patchRowAt(idx, asShown(baseLight[idx], nextShown.get(n)));
    }
  }
  const followUps = openFollowUpTable(db, contentChanged);
  const changes = openChangeTable(db, inOne, onChangesChanged);
  /** The mail a reply written here was sent to, before the Sent folder or the mailbox's flag says so. @type {Set<string> | null} */
  let repliedHere = null;
  const outgoing = openOutgoingTable(db, inOne, () => {
    contentChanged();
    sentAddresses = undefined;
    repliedHere = null;
    forgetHeads();
  });
  /** Bounded LRU cache of `mail_made` rows by id (`sort`, `summary`, `place`), loaded on demand instead of all at once. @type {Map<string, Record<string, any>>} */
  const MAX_MADE_CACHE = 8000;
  const madeCache = new Map();
  let madeRevision = 0;
  const MAX_MADE_RETRY_BACKOFF_MS = 60_000;
  /** Coalesced rebuildable `mail_made` rows waiting to be written in one transaction. */
  const pendingMade = new Map();
  /** Pending `mail_made` entries grouped by message id for O(1) overlay in `madeOf(id)`. @type {Map<string, Map<string, any>>} */
  const pendingMadeById = new Map();
  let madeFlushTimer = null;
  let madeRetryFailures = 0;
  const forgetMadeCache = () => { madeCache.clear(); madeRevision += 1; };
  /** Mail of an account that was removed. An answer about it can still be on its way. */
  const removedIds = new Set();
  function setPendingMade(id, kind, entry) {
    if (removedIds.has(id) && !sql.hasId.get(id)) return;
    pendingMade.set(`${id}\u0000${kind}`, entry);
    let byKind = pendingMadeById.get(id);
    if (!byKind) {
      byKind = new Map();
      pendingMadeById.set(id, byKind);
    }
    byKind.set(kind, entry);
  }
  function deletePendingMade(id, kind, expected) {
    const key = `${id}\u0000${kind}`;
    if (expected !== undefined && pendingMade.get(key) !== expected) return;
    pendingMade.delete(key);
    const byKind = pendingMadeById.get(id);
    if (byKind) {
      if (expected === undefined || byKind.get(kind) === expected) byKind.delete(kind);
      if (!byKind.size) pendingMadeById.delete(id);
    }
  }
  function cacheMade(id, record) {
    if (madeCache.has(id)) madeCache.delete(id);
    else if (madeCache.size >= MAX_MADE_CACHE) madeCache.delete(madeCache.keys().next().value);
    madeCache.set(id, record);
    return record;
  }
  function readMade(id) {
    if (typeof id !== 'string' || !id) return {};
    const hit = madeCache.get(id);
    if (hit !== undefined) {
      madeCache.delete(id);
      madeCache.set(id, hit);
      return hit;
    }
    const record = {};
    for (const { kind, at, made_from: from, data } of sql.madeById.all(id)) {
      record[kind] = { ...JSON.parse(data), at, from: JSON.parse(from) };
    }
    const pending = pendingMadeById.get(id);
    if (pending) {
      for (const [kind, { parsed }] of pending) record[kind] = parsed;
    }
    return cacheMade(id, record);
  }
  function flushMade() {
    clearTimeout(madeFlushTimer);
    madeFlushTimer = null;
    if (!pendingMade.size || !db.isOpen) return true;
    const entries = [...pendingMade.entries()];
    inOne(() => {
      for (const [, { id, kind, at, cleanFrom, cleanValue }] of entries) {
        sql.putMade.run(id, kind, at, cleanFrom, cleanValue);
      }
    });
    for (const [, entry] of entries) {
      deletePendingMade(entry.id, entry.kind, entry);
    }
    madeRetryFailures = 0;
    return true;
  }
  function scheduleMadeFlush(delayMs = madeFlushMs) {
    if (madeFlushTimer) return;
    madeFlushTimer = setTimeout(() => {
      madeFlushTimer = null;
      if (!pendingMade.size || !db.isOpen) return;
      try {
        flushMade();
      } catch (err) {
        madeRetryFailures += 1;
        try { onMadeError(err); } catch {}
        const base = Math.max(10, madeFlushMs);
        const backoff = Math.min(MAX_MADE_RETRY_BACKOFF_MS, base * (2 ** Math.min(madeRetryFailures - 1, 6)));
        scheduleMadeFlush(backoff);
      }
    }, delayMs);
    madeFlushTimer.unref?.();
  }
  function groupBy(rows, keyOf) {
    const groups = new Map();
    for (const row of rows) {
      const group = groups.get(keyOf(row));
      if (group) group.push(row);
      else groups.set(keyOf(row), [row]);
    }
    return groups;
  }

  const toRow = (row) => ({
    n: row.n, source: row.source, folder: row.folder, uid: row.uid, id: row.id, at: row.at, isSeen: Boolean(row.seen), isAnswered: Boolean(row.answered),
    thread: row.thread ? row.thread.split(' ') : [], ...(row.data ? { data: JSON.parse(row.data) } : {}),
  });
  /** The same row where the person put it, when the mailbox does not have that change yet. */
  function asShown(row, moved = changes.shown().get(row.n)) {
    if (!moved) return row;
    const { to, isSeen = row.isSeen } = moved;
    return { ...row, isSeen, ...(to ? { folder: to.path, ...(row.role === undefined ? {} : { role: to.role }) } : {}) };
  }
  function change(work, options) {
    forget(options);
    try {
      inOne(work);
    } finally {
      forget(options);
    }
  }
  function recordSentRecipients(n, data) {
    for (const person of [...(data?.to || []), ...(data?.cc || [])]) {
      if (typeof person?.address === 'string' && person.address.includes('@')) {
        sql.addSentRecipient.run(n, person.address.toLowerCase());
      }
    }
  }
  function rebuildSentRecipientsForSource(source) {
    db.prepare('DELETE FROM mail_sent_recipients WHERE n IN (SELECT n FROM mail_messages WHERE source = ?)').run(source);
    db.prepare(`
      INSERT OR IGNORE INTO mail_sent_recipients (n, address)
        SELECT m.n, lower(e.value ->> '$.address')
        FROM mail_messages m
        JOIN mail_folders f ON f.source = m.source AND f.path = m.folder
        JOIN json_each(m.data, '$.to') e
        WHERE m.source = ? AND f.role = 'sent' AND typeof(e.value ->> '$.address') = 'text' AND instr(e.value ->> '$.address', '@') > 0
    `).run(source);
    db.prepare(`
      INSERT OR IGNORE INTO mail_sent_recipients (n, address)
        SELECT m.n, lower(e.value ->> '$.address')
        FROM mail_messages m
        JOIN mail_folders f ON f.source = m.source AND f.path = m.folder
        JOIN json_each(m.data, '$.cc') e
        WHERE m.source = ? AND f.role = 'sent' AND typeof(e.value ->> '$.address') = 'text' AND instr(e.value ->> '$.address', '@') > 0
    `).run(source);
  }
  function dropNumbers(numbers) {
    for (const n of numbers) {
      sql.drop.run(n);
      sql.dropWords.run(n);
      sql.dropThreads.run(n);
      sql.dropSentRecipients.run(n);
    }
  }
  function rolesMap() {
    if (!rolesCache) {
      rolesCache = new Map(sql.allFolders.all().map(({ source, path, role }) => [`${source}\n${path}`, role]));
    }
    return rolesCache;
  }
  function shownMap() {
    if (!shownCache) shownCache = changes.shown();
    return shownCache;
  }
  function rawToLight(row, roles = rolesMap()) {
    return {
      ...toRow(row), title: row.title, author: row.author, fromAddr: row.fromAddr || '',
      intakePriority: Boolean(row.intakePriority), isReply: Boolean(row.replyToId), isBulk: Boolean(row.bulk), isAutomated: Boolean(row.automated),
      hasUnsubscribe: Boolean(row.hasUnsubscribe),
      hasFiles: Boolean(row.files), role: roles.get(`${row.source}\n${row.folder}`) || '',
      // The event of an invitation in the mail, read when it came (invitation.mjs).
      ...(row.invitation ? { invitation: JSON.parse(row.invitation) } : {}),
    };
  }
  function lruSet(map, key, value, max = MAX_LIGHT_LRU) {
    if (map.has(key)) map.delete(key);
    else if (map.size >= max) map.delete(map.keys().next().value);
    map.set(key, value);
    return value;
  }
  function lruGet(map, key) {
    const value = map.get(key);
    if (value !== undefined) {
      map.delete(key);
      map.set(key, value);
    }
    return value;
  }
  /** Resolve the full conversation component of `seedRows` (all in one source) via `mail_threads` + `id` indexes. */
  function resolveComponent(seedRows, queriedId = null) {
    const source = seedRows[0].source;
    const roles = rolesMap();
    const byN = new Map();
    const seenKeys = new Set();
    const seenIds = new Set(queriedId ? [queriedId] : []);
    const keyQueue = [];
    const idQueue = [];
    const visit = (base) => {
      if (byN.has(base.n)) return;
      byN.set(base.n, base);
      if (!seenIds.has(base.id)) {
        seenIds.add(base.id);
        idQueue.push(base.id);
      }
      for (const key of base.thread) {
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          keyQueue.push(key);
        }
      }
    };
    for (const row of seedRows) visit(row);
    while (keyQueue.length || idQueue.length) {
      while (keyQueue.length) {
        const key = keyQueue.pop();
        for (const { n } of sql.threadNs.all(source, key)) {
          if (byN.has(n)) continue;
          const raw = sql.lightByN.get(n);
          if (raw) visit(rawToLight(raw, roles));
        }
      }
      while (idQueue.length) {
        const id = idQueue.pop();
        for (const raw of sql.lightById.all(id)) {
          if (raw.source === source && !byN.has(raw.n)) visit(rawToLight(raw, roles));
        }
      }
    }
    const baseRows = [...byN.values()];
    let oldest = baseRows[0];
    for (const row of baseRows) {
      if (row.at < oldest.at || (row.at === oldest.at && row.id < oldest.id)) oldest = row;
    }
    const conversation = oldest.id;
    const moved = shownMap();
    const resolved = baseRows
      .map((row) => asShown({ ...row, conversation }, moved.get(row.n)))
      .sort((a, b) => b.at - a.at || b.n - a.n);
    lruSet(convCache, conversation, resolved);
    const grouped = groupBy(resolved, ({ id }) => id);
    for (const [id, bucket] of grouped) {
      bucket.sort((a, b) => Number(b.role === 'inbox') - Number(a.role === 'inbox') || b.at - a.at || b.n - a.n);
      lruSet(lightByIdCache, id, bucket);
    }
    return { conversation, rows: resolved };
  }
  function lightById(id) {
    if (typeof id !== 'string' || !id) return undefined;
    if (light) return byId().get(id);
    const hit = lruGet(lightByIdCache, id);
    if (hit !== undefined) return hit || undefined;
    const rawRows = sql.lightById.all(id);
    if (!rawRows.length) {
      lruSet(lightByIdCache, id, null);
      return undefined;
    }
    const roles = rolesMap();
    const baseRows = rawRows.map((raw) => rawToLight(raw, roles));
    // Group by source (normally one source) and resolve each component.
    const bySource = groupBy(baseRows, ({ source }) => source);
    const combined = [];
    for (const group of bySource.values()) {
      const { rows } = resolveComponent(group, id);
      for (const row of rows) if (row.id === id) combined.push(row);
    }
    combined.sort((a, b) => Number(b.role === 'inbox') - Number(a.role === 'inbox') || b.at - a.at || b.n - a.n);
    lruSet(lightByIdCache, id, combined);
    return combined;
  }
  function conversationOf(row) {
    if (!row) return [];
    if (light) return (row.conversation && (threads ||= groupBy(all(), ({ conversation }) => conversation)).get(row.conversation)) || [row];
    if (row.conversation) {
      const hit = lruGet(convCache, row.conversation);
      if (hit) return hit;
    }
    const cachedById = lruGet(lightByIdCache, row.id);
    if (cachedById?.[0]?.conversation) {
      const hit = lruGet(convCache, cachedById[0].conversation);
      if (hit) return hit;
    }
    const raw = sql.lightByN.get(row.n);
    if (!raw) return [row];
    return resolveComponent([rawToLight(raw)]).rows;
  }
  function rowsByNumbers(numbers) {
    const list = [...numbers];
    if (!list.length) return [];
    if (light && indexByN) {
      const out = [];
      for (const n of list) {
        const idx = indexByN.get(n);
        if (idx !== undefined) out.push(light[idx]);
      }
      return out;
    }
    const roles = rolesMap();
    const moved = shownMap();
    const out = [];
    const CHUNK = 500;
    for (let i = 0; i < list.length; i += CHUNK) {
      const slice = list.slice(i, i + CHUNK);
      const placeholders = slice.map(() => '?').join(',');
      const stmt = db.prepare(`${LIGHT_SELECT} WHERE n IN (${placeholders})`);
      for (const raw of stmt.all(...slice)) {
        out.push(asShown(rawToLight(raw, roles), moved.get(raw.n)));
      }
    }
    return out;
  }
  function inboxHeadsSince(cutoffAt = 0) {
    const key = cutoffAt;
    const hit = inboxHeadsCache.get(key);
    if (hit) return hit;
    if (light) {
      const seen = new Set();
      const rows = [];
      for (const row of light) {
        if (row.at < cutoffAt) break;
        if (row.role === 'inbox' && !seen.has(row.conversation) && seen.add(row.conversation)) rows.push(row);
      }
      inboxHeadsCache.set(key, rows);
      return rows;
    }
    const roles = rolesMap();
    const moved = shownMap();
    const candidates = [];
    const seenNs = new Set();
    const since = cutoffAt > 0 ? cutoffAt : -Number.MAX_SAFE_INTEGER;
    for (const { source, path } of sql.foldersByRole.all('inbox')) {
      for (const { n, id } of sql.idsFolderSince.all(source, path, since)) {
        const move = moved.get(n);
        if (move?.to && move.to.role !== 'inbox') continue;
        const rows = lightById(id);
        const row = rows?.find((one) => one.n === n);
        if (!row || row.role !== 'inbox') continue;
        seenNs.add(row.n);
        candidates.push(row);
      }
    }
    for (const [n, move] of moved) {
      if (move.to?.role !== 'inbox' || seenNs.has(n)) continue;
      const raw = sql.lightByN.get(n);
      if (!raw || raw.at < cutoffAt) continue;
      const rows = lightById(raw.id);
      const row = rows?.find((one) => one.n === n) || asShown(rawToLight(raw, roles), move);
      candidates.push(row);
    }
    candidates.sort((a, b) => b.at - a.at || b.n - a.n);
    const seenConv = new Set();
    const heads = [];
    for (const row of candidates) {
      const convId = row.conversation || lightById(row.id)?.[0]?.conversation || row.id;
      if (!seenConv.has(convId)) {
        seenConv.add(convId);
        heads.push(row.conversation === convId ? row : { ...row, conversation: convId });
      }
    }
    if (inboxHeadsCache.size >= 16) inboxHeadsCache.delete(inboxHeadsCache.keys().next().value);
    inboxHeadsCache.set(key, heads);
    return heads;
  }
  /** @typedef {Omit<MailRow, 'data'> & { title: string, author: string, conversation: string, role: string, hasFiles: boolean, intakePriority: boolean }} Light */
  function all() {
    if (light) return light;
    const roles = rolesMap();
    const moved = shownMap();
    const raw = sql.light.all().map((row) => rawToLight(row, roles));
    const groups = groupThreads(raw);
    sortStats.lightSorts += 1;
    baseLight = raw.map((row) => ({ ...row, conversation: groups.get(row.id) })).sort((a, b) => b.at - a.at || b.n - a.n);
    indexByN = new Map(baseLight.map((row, idx) => [row.n, idx]));
    appliedShown = moved;
    light = baseLight.map((row) => asShown(row, moved.get(row.n)));
    return light;
  }

  function byId() {
    ids ||= groupBy([...all()].sort((a, b) => Number(b.role === 'inbox') - Number(a.role === 'inbox')), ({ id }) => id);
    return ids;
  }

  /** An archive that has all mail, as at Gmail, also has what is still in the inbox and what was sent. */
  const isElsewhere = (id) => lightById(id)?.some(({ role }) => ['inbox', 'sent', 'drafts'].includes(role));

  /**
   * Incremental SQL-backed cursor paging for a single box or folder without loading `table.all()`.
   * Reuses cached ordered heads across pages until mail or outgoing drafts change.
   */
  function folderPage({ box, account = '', path = '', cursor = null, limit = 50 }) {
    if (light) {
      const ordered = folderHeads({ box, account, path });
      const start = findAfterCursor(ordered, cursor);
      const slice = ordered.slice(start, start + limit);
      return { slice, hasMore: start + limit < ordered.length };
    }
    const key = `${box}\0${account}\0${path}`;
    let state = pageStreamCache.get(key);
    if (!state) {
      const roles = rolesMap();
      const moved = shownMap();
      const targets = box === 'folder'
        ? (account && path ? [{ source: account, path }] : [])
        : sql.foldersByRole.all(box).filter(({ source }) => !account || source === account);
      const cursors = targets.map(({ source, path: fpath }) => ({
        source,
        path: fpath,
        lastAt: Number.MAX_SAFE_INTEGER,
        lastN: Number.MAX_SAFE_INTEGER,
        done: false,
        buffer: [],
      }));
      // Include any pending moved rows whose target matches this box/folder, plus outgoing rows for drafts/sent.
      const extra = [];
      for (const [n, move] of moved) {
        if (!move.to) continue;
        const raw = sql.lightByN.get(n);
        if (!raw) continue;
        if (account && raw.source !== account) continue;
        const matches = box === 'folder' ? move.to.path === path : move.to.role === box;
        if (!matches) continue;
        extra.push({ kind: 'mail', row: asShown(rawToLight(raw, roles), move) });
      }
      if (box === 'drafts' || box === 'sent') {
        for (const row of outgoing.all()) {
          if (!unfinished(row)) continue;
          if ((row.state === 'sent' ? 'sent' : 'drafts') !== box) continue;
          if (account && row.source !== account) continue;
          extra.push({ kind: 'outgoing', at: row.changedAt, id: row.id, row });
        }
      }
      extra.sort((a, b) => compareMailCursor(
        a.kind === 'outgoing' ? a : { at: a.row.at, id: a.row.id },
        b.kind === 'outgoing' ? b : { at: b.row.at, id: b.row.id },
      ));
      sortStats.headSorts += 1;
      state = {
        entries: [],
        seenThreads: new Set(),
        cursors,
        extra,
        extraIdx: 0,
        exhausted: false,
        roles,
        moved,
      };
      if (pageStreamCache.size >= MAX_CACHED_FOLDERS) pageStreamCache.delete(pageStreamCache.keys().next().value);
      pageStreamCache.set(key, state);
    }

    const refillCursor = (c, batchSize = 150) => {
      if (c.done || c.buffer.length > 0) return;
      const rows = c.lastAt === Number.MAX_SAFE_INTEGER
        ? sql.lightFolderLimit.all(c.source, c.path, batchSize)
        : sql.lightFolderAfter.all(c.source, c.path, c.lastAt, c.lastAt, c.lastN, batchSize);
      if (rows.length < batchSize) {
        c.done = true;
      } else {
        // Pull any remaining rows sharing the boundary timestamp so equal-timestamp ties stay in exact compareMailCursor order.
        const last = rows.at(-1);
        const tied = sql.lightFolderAtExact.all(c.source, c.path, last.at, last.n);
        if (tied.length) rows.push(...tied);
        const tail = rows.at(-1);
        c.lastAt = tail.at;
        c.lastN = tail.n;
      }
      const mapped = [];
      for (const raw of rows) {
        const shown = asShown(rawToLight(raw, state.roles), state.moved.get(raw.n));
        if (box === 'folder' ? shown.folder !== path : shown.role !== box) continue;
        mapped.push(shown);
      }
      mapped.sort(compareMailCursor);
      c.buffer = mapped;
    };

    const ensureUpTo = (needed) => {
      while (!state.exhausted && state.entries.length < needed) {
        for (const c of state.cursors) refillCursor(c);
        // Pick the newest item across all cursor buffers and `extra` in exact compareMailCursor order.
        let bestType = null;
        let bestCursor = null;
        let bestKey = null;
        for (const c of state.cursors) {
          if (!c.buffer.length) continue;
          const head = c.buffer[0];
          if (!bestKey || compareMailCursor(head, bestKey) < 0) {
            bestType = 'cursor';
            bestCursor = c;
            bestKey = head;
          }
        }
        if (state.extraIdx < state.extra.length) {
          const ex = state.extra[state.extraIdx];
          const exKey = ex.kind === 'outgoing' ? ex : ex.row;
          if (!bestKey || compareMailCursor(exKey, bestKey) < 0) {
            bestType = 'extra';
            bestKey = exKey;
          }
        }
        if (!bestType) {
          state.exhausted = true;
          break;
        }
        if (bestType === 'extra') {
          const ex = state.extra[state.extraIdx++];
          if (ex.kind === 'outgoing') {
            state.entries.push({ kind: 'outgoing', id: ex.id, at: ex.at, row: ex.row });
            continue;
          }
          const row = ex.row;
          if (box === 'archive' && isElsewhere(row.id)) continue;
          const convId = box === 'drafts' ? row.id : (lightById(row.id)?.[0]?.conversation || row.id);
          if (state.seenThreads.has(convId)) continue;
          state.seenThreads.add(convId);
          state.entries.push({ kind: 'mail', id: row.id, at: row.at, n: row.n, role: row.role });
          continue;
        }
        const row = bestCursor.buffer.shift();
        if (box === 'archive' && isElsewhere(row.id)) continue;
        const convId = box === 'drafts' ? row.id : (lightById(row.id)?.[0]?.conversation || row.id);
        if (state.seenThreads.has(convId)) continue;
        state.seenThreads.add(convId);
        state.entries.push({ kind: 'mail', id: row.id, at: row.at, n: row.n, role: row.role });
      }
    };

    // Advance stream until cursor position + limit + 1 entries are materialized (or exhausted).
    if (!cursor) {
      ensureUpTo(limit + 1);
      const slice = state.entries.slice(0, limit);
      return { slice, hasMore: state.entries.length > limit };
    }
    let start = findAfterCursor(state.entries, cursor);
    while (!state.exhausted && start + limit + 1 > state.entries.length) {
      ensureUpTo(Math.max(state.entries.length + limit + 1, start + limit + 1));
      start = findAfterCursor(state.entries, cursor);
    }
    const slice = state.entries.slice(start, start + limit);
    return { slice, hasMore: start + limit < state.entries.length };
  }

  /**
   * Ordered thread heads (plus unfinished outgoing drafts/sent for drafts/sent boxes) for one folder or box.
   * Cached and reused across pages until mail or outgoing drafts change.
   * @param {{ box: string, account?: string, path?: string }} scope
   */
  function folderHeads({ box, account = '', path = '' }) {
    const key = `${box}\0${account}\0${path}`;
    const cached = headsCache.get(key);
    if (cached) return cached;
    const heads = new Map();
    for (const row of all()) {
      if (account && row.source !== account) continue;
      if (box === 'folder' ? row.folder !== path : row.role !== box || (box === 'archive' && isElsewhere(row.id))) continue;
      const headKey = box === 'drafts' ? row.id : row.conversation;
      if (!heads.has(headKey)) heads.set(headKey, row);
    }
    const entries = [...heads.values()].map((row) => ({ kind: 'mail', id: row.id, at: row.at, n: row.n, role: row.role }));
    if (box === 'drafts' || box === 'sent') {
      for (const row of outgoing.all()) {
        if (!unfinished(row)) continue;
        if ((row.state === 'sent' ? 'sent' : 'drafts') !== box) continue;
        if (account && row.source !== account) continue;
        entries.push({ kind: 'outgoing', id: row.id, at: row.changedAt, row });
      }
    }
    sortStats.headSorts += 1;
    entries.sort(compareMailCursor);
    if (headsCache.size >= MAX_CACHED_FOLDERS) headsCache.delete(headsCache.keys().next().value);
    headsCache.set(key, entries);
    return entries;
  }

  return {
    folderSources: () => sql.folderSources.all().map(({ source }) => String(source)),

    /** @param {string} source @returns {Folder[]} */
    folders: (source) => sql.folders.all(source).map(({ path, name, role, uid_validity: uidValidity, checked_at: checkedAt }) => ({ path, name, role, uidValidity, checkedAt })),

    /** Takes the place of the list that was there. Messages in a folder that is gone go too. @param {string} source @param {{ path: string, name: string, role: string }[]} folders */
    saveFolders(source, folders) {
      const before = this.folders(source);
      const isSame = before.length === folders.length && folders.every(({ path, name, role }) => before.some((one) => one.path === path && one.name === name && one.role === role));
      if (isSame) return;
      const sentRoleChanged = before.some(({ path, role }) => role === 'sent' && !folders.some((one) => one.path === path && one.role === 'sent'))
        || folders.some(({ path, role }) => role === 'sent' && !before.some((one) => one.path === path && one.role === 'sent'));
      change(() => {
        for (const { path } of before.filter((one) => !folders.some(({ path: now }) => now === one.path))) {
          dropNumbers(sql.ofFolder.all(source, path).map(({ n }) => n));
          sql.dropFolder.run(source, path);
        }
        for (const { path, name, role } of folders) sql.putFolder.run(source, path, name, role);
        if (sentRoleChanged) rebuildSentRecipientsForSource(source);
      }, { sent: sentRoleChanged });
    },

    /** When the server numbers its messages anew, the known places mean nothing any more. `at` is when all of it was read. */
    openFolder(source, path, { uidValidity, at }) {
      const before = this.folders(source).find((one) => one.path === path);
      const isNew = before?.uidValidity && before.uidValidity !== uidValidity;
      const write = () => {
        if (isNew) dropNumbers(sql.ofFolder.all(source, path).map(({ n }) => n));
        sql.checkFolder.run(uidValidity, at ?? before?.checkedAt ?? null, source, path);
      };
      if (isNew) change(write, { sent: before?.role === 'sent' });
      else inOne(write);
    },

    /** @returns {Map<number, { id: string, isSeen: boolean, isAnswered: boolean, foundAt: number }>}   By their number in the folder. `foundAt` is when a search found it */
    known: (source, path) => new Map(sql.ofFolder.all(source, path).map(({ uid, id, seen, answered, found }) => [uid, { id, isSeen: Boolean(seen), isAnswered: Boolean(answered), foundAt: found || 0 }])),

    /** @param {string} source @param {string} path @param {(Omit<MailRow, 'n' | 'source' | 'folder'> & { words?: string })[]} rows   `words` are only to be found by */
    add(source, path, rows) {
      if (!rows.length) return;
      const isSentFolder = sql.folderRole.get(source, path)?.role === 'sent';
      change(() => {
        for (const { uid, id, at, isSeen, isAnswered, thread, data, words } of rows) {
          const before = sql.find.get(source, path, uid);
          if (before) dropNumbers([before.n]);
          const { n } = sql.add.get(source, path, uid, id, at, Number(isSeen), Number(isAnswered), thread.join(' '), JSON.stringify(data).toWellFormed());
          for (const key of thread) if (key) sql.addThread.run(source, key, n);
          const people = [data.from, ...data.to, ...data.cc].map(({ name, address }) => `${name} ${address}`).join(' ');
          sql.addWords.run(n, data.title.toWellFormed(), people.toWellFormed(), `${words || data.text || data.excerpt} ${data.files.map(({ name }) => name).join(' ')}`.toWellFormed());
          if (isSentFolder) recordSentRecipients(n, data);
        }
      }, { sent: isSentFolder });
    },

    /** @param {string} source @param {string} path @param {Map<number, { isSeen: boolean, isAnswered: boolean }>} flags */
    mark(source, path, flags) {
      if (!flags.size) return;
      const updated = [];
      inOne(() => flags.forEach(({ isSeen, isAnswered }, uid) => {
        const found = sql.find.get(source, path, uid);
        if (found) updated.push({ n: found.n, isSeen: Boolean(isSeen), isAnswered: Boolean(isAnswered) });
        sql.mark.run(Number(isSeen), Number(isAnswered), source, path, uid);
      }));
      invalidateCachedNs(updated.map(({ n }) => n));
      if (baseLight && light && indexByN && appliedShown) {
        for (const { n, isSeen, isAnswered } of updated) {
          const idx = indexByN.get(n);
          if (idx === undefined) continue;
          baseLight[idx] = { ...baseLight[idx], isSeen, isAnswered };
          patchRowAt(idx, asShown(baseLight[idx], appliedShown.get(n)));
        }
        forgetHeads();
        contentChanged();
      } else {
        forgetHeads();
        contentChanged();
      }
    },

    /** @param {string} source @param {string} path @param {number[]} uids */
    drop(source, path, uids) {
      if (!uids.length) return;
      const isSentFolder = sql.folderRole.get(source, path)?.role === 'sent';
      change(() => dropNumbers(uids.map((uid) => sql.find.get(source, path, uid)?.n).filter(Boolean)), { sent: isSentFolder });
    },

    /** Every place of a message in the mailbox itself. @param {string} id @returns {MailRow[]} */
    places: (id) => (typeof id === 'string' ? sql.byId.all(id).map(toRow) : []),

    /** One place in the mailbox itself. @param {number} n @returns {MailRow | null} */
    placeOf: (n) => (sql.byNumber.get(n) ? toRow(sql.byNumber.get(n)) : null),

    /** Where the person sees it. @param {number} n @returns {MailRow} */
    read: (n) => asShown(toRow(sql.byNumber.get(n))),

    changes,
    followUps,
    /** What the person writes here. */
    outgoing,
    /** Ids of incoming mail answered by a reply sent from here (Test 8.1, tester run 6: the Brief still said it waited). */
    repliedHere: () => (repliedHere ??= new Set(outgoing.all().filter(({ state, data }) => state === 'sent' && data.reply?.id).map(({ data }) => data.reply.id))),

    /** Whether the folder for sent mail has this, as far as it was read. @param {string} source @param {string} messageId */
    isSent: (source, messageId) => Boolean(sql.sent.get(source, messageId)),

    /** Who wrote and who was written to, newest first. */
    correspondents() {
      sentAddresses ||= new Set([
        ...sql.sentRecipientAddresses.all().map(({ address }) => String(address)),
        ...outgoing.all().filter(({ state }) => state === 'sent').flatMap(({ data }) => data.recipients || []),
      ].filter((address) => typeof address === 'string' && address.includes('@')).map((address) => address.toLowerCase()));
      return sentAddresses;
    },
    people: () => sql.people.all().map(({ source, id, at, role, sender, receivers, others, bulk }) => ({ source: String(source), id: String(id), at: Number(at), role, isBulk: Boolean(bulk), from: JSON.parse(String(sender)), to: JSON.parse(String(receivers)), cc: JSON.parse(String(others)) })),

    /** The name that this address had on the last mail that went out from it. @param {string} address */
    nameOf(address) {
      if (typeof address !== 'string' || !address) return '';
      return String(sql.sentNameOf.get(address.toLowerCase())?.name || '');
    },

    /**
     * The mailbox has a change: each row is where it is now. Without a `uid` nobody knows where, so the row goes, and the
     * next time the folder is read it comes back. Inside a change of the caller.
     * @param {string} source @param {{ n: number, folder?: string, uid?: number, isSeen?: boolean }[]} rows
     */
    settle(source, rows) {
      let dropped = false;
      let touchedSent = false;
      const roles = new Map(sql.folders.all(source).map(({ path, role }) => [path, role]));
      const patched = [];
      for (const { n, folder, uid, isSeen } of rows) {
        const other = uid ? sql.find.get(source, folder, uid) : null;
        if (isSeen !== undefined) {
          sql.seen.run(Number(isSeen), n);
          patched.push({ n, isSeen: Boolean(isSeen) });
        } else if (!uid || (other && other.n !== n)) {
          const prev = sql.byNumber.get(n);
          if (prev && roles.get(prev.folder) === 'sent') touchedSent = true;
          dropNumbers([n]);
          dropped = true;
        } else {
          const prev = sql.byNumber.get(n);
          const prevSent = Boolean(prev && roles.get(prev.folder) === 'sent');
          const nextSent = roles.get(folder) === 'sent';
          sql.place.run(folder, uid, n);
          if (prevSent || nextSent) {
            touchedSent = true;
            sql.dropSentRecipients.run(n);
            if (nextSent && prev?.data) recordSentRecipients(n, JSON.parse(prev.data));
          }
          patched.push({ n, folder, uid, role: roles.get(folder) || '' });
        }
      }
      if (!dropped) {
        if (touchedSent) sentAddresses = undefined;
        invalidateCachedNs(patched.map(({ n }) => n));
        if (baseLight && light && indexByN && appliedShown) {
          for (const item of patched) {
            const idx = indexByN.get(item.n);
            if (idx === undefined) continue;
            baseLight[idx] = { ...baseLight[idx], ...item };
            patchRowAt(idx, asShown(baseLight[idx], appliedShown.get(item.n)));
          }
        }
        forgetHeads();
        contentChanged();
      } else {
        forget({ sent: touchedSent });
      }
    },

    /** Everything without its text, newest first. Do not change what is in it. */
    all,

    /** Total count of rows in `mail_messages` without loading them into memory. */
    count: () => (light ? light.length : Number(sql.countAll.get().c)),

    /** Targeted lookup of light rows for one message id (inbox-first, with conversation & pending changes), without loading `all()`. */
    lightById,

    /** Conversation rows for one light row (newest-first, with pending changes), via `mail_threads` without loading `all()`. */
    conversationOf,

    /** Targeted lookup of light rows for a set of row numbers `n` (with pending changes), without loading `all()`. */
    rowsByNumbers,

    /** Minimal `(n, id, source, folder, role)` lookup for FTS row numbers (zero JSON extraction), without loading `all()`. */
    shownIdsByNumbers(numbers) {
      const list = [...numbers];
      if (!list.length) return [];
      if (light && indexByN) {
        const out = [];
        for (const n of list) {
          const idx = indexByN.get(n);
          if (idx !== undefined) out.push(light[idx]);
        }
        return out;
      }
      const roles = rolesMap();
      const moved = shownMap();
      const out = [];
      const CHUNK = 500;
      const pushRows = (rows) => {
        for (const raw of rows) {
          const move = moved.get(raw.n);
          const folder = move?.to ? move.to.path : raw.folder;
          const role = move?.to ? move.to.role : (roles.get(`${raw.source}\n${raw.folder}`) || '');
          out.push({ n: raw.n, id: raw.id, source: raw.source, folder, role });
        }
      };
      for (let i = 0; i < list.length; i += CHUNK) {
        const slice = list.slice(i, i + CHUNK);
        const stmt = slice.length === CHUNK
          ? (sql.shownIds500 ||= db.prepare(`SELECT n, id, source, folder FROM mail_messages WHERE n IN (${Array(CHUNK).fill('?').join(',')})`))
          : db.prepare(`SELECT n, id, source, folder FROM mail_messages WHERE n IN (${slice.map(() => '?').join(',')})`);
        pushRows(stmt.all(...slice));
      }
      return out;
    },

    /** Deduplicated newest-first inbox conversation heads since `cutoffAt` using `mail_messages_folder_at`, without loading `all()`. */
    inboxHeadsSince,

    /** Accounts that currently have at least one inbox message, without loading `all()`. */
    inboxSources() {
      const sources = new Set();
      for (const { source, path } of sql.foldersByRole.all('inbox')) {
        if (sql.folderHasAny.get(source, path)) sources.add(source);
      }
      for (const [n, move] of shownMap()) {
        if (move.to?.role !== 'inbox') continue;
        const raw = sql.lightByN.get(n);
        if (raw) sources.add(raw.source);
      }
      return sources;
    },

    /** Accounts that have at least one sorted/placed inbox message, without scanning all inbox rows. */
    sortedSources() {
      const ver = `${contentRevision}.${madeRevision}`;
      if (sortedSourcesCache?.ver === ver) return sortedSourcesCache.sources;
      const sources = new Set();
      for (const { source, path } of sql.foldersByRole.all('inbox')) {
        if (sql.folderHasMade.get(source, path)) sources.add(source);
      }
      for (const [, entry] of pendingMade) {
        if (entry.kind !== 'sort' && entry.kind !== 'place') continue;
        const rows = lightById(entry.id);
        for (const row of rows || []) if (row.role === 'inbox') sources.add(row.source);
      }
      sortedSourcesCache = { ver, sources };
      return sources;
    },

    /** Count of distinct inbox messages sorted by AI today (`sameDay(at)`), without loading `all()`. */
    madeTodayCount(sinceAt, matches) {
      const seen = new Set();
      for (const { id } of sql.madeTodayIds.all(sinceAt)) {
        const sort = readMade(id).sort;
        if (matches(sort) && lightById(id)?.some((row) => row.role === 'inbox')) seen.add(id);
      }
      for (const [, entry] of pendingMade) {
        if (entry.kind === 'sort' && entry.at >= sinceAt && matches(entry.parsed) && lightById(entry.id)?.some((row) => row.role === 'inbox')) seen.add(entry.id);
      }
      return seen.size;
    },

    /** Recent inbox, bounded archive, and excluded (bin/junk) rows since `cutoffMs` for parcel tracking, without JSON extraction or `all()`. */
    recentForTracking(cutoffMs, archiveLimit = 200) {
      const roles = rolesMap();
      const moved = shownMap();
      const toTrackRow = (raw, move = moved.get(raw.n)) => {
        const baseRole = roles.get(`${raw.source}\n${raw.folder}`) || '';
        return {
          n: raw.n,
          id: raw.id,
          source: raw.source,
          folder: move?.to ? move.to.path : raw.folder,
          role: move?.to ? move.to.role : baseRole,
          at: raw.at,
          thread: raw.thread ? raw.thread.split(' ') : [],
        };
      };
      const inbox = [];
      const archive = [];
      const excluded = [];
      const seenNs = new Set();
      for (const { source, path, role } of sql.allFolders.all()) {
        if (role === 'inbox') {
          for (const raw of sql.trackFolderSince.all(source, path, cutoffMs)) {
            seenNs.add(raw.n);
            const row = toTrackRow(raw);
            if (row.role === 'inbox') inbox.push(row);
            else if (row.role === 'archive') archive.push(row);
            else if (['bin', 'trash', 'junk', 'spam'].includes(row.role)) excluded.push(row);
          }
        } else if (role === 'archive') {
          for (const raw of sql.trackFolderSinceLimit.all(source, path, cutoffMs, archiveLimit)) {
            seenNs.add(raw.n);
            const row = toTrackRow(raw);
            if (row.role === 'archive') archive.push(row);
            else if (row.role === 'inbox') inbox.push(row);
            else if (['bin', 'trash', 'junk', 'spam'].includes(row.role)) excluded.push(row);
          }
        } else if (['bin', 'trash', 'junk', 'spam'].includes(role)) {
          for (const raw of sql.trackFolderSince.all(source, path, -Number.MAX_SAFE_INTEGER)) {
            seenNs.add(raw.n);
            const row = toTrackRow(raw);
            if (['bin', 'trash', 'junk', 'spam'].includes(row.role)) excluded.push(row);
            else if (row.at >= cutoffMs && row.role === 'inbox') inbox.push(row);
            else if (row.at >= cutoffMs && row.role === 'archive') archive.push(row);
          }
        }
      }
      for (const [n, move] of moved) {
        if (seenNs.has(n) || !move.to) continue;
        const raw = sql.trackByN.get(n);
        if (!raw || raw.at < cutoffMs) continue;
        const row = toTrackRow(raw, move);
        if (row.role === 'inbox') inbox.push(row);
        else if (row.role === 'archive') archive.push(row);
        else if (['bin', 'trash', 'junk', 'spam'].includes(row.role)) excluded.push(row);
      }
      inbox.sort((a, b) => b.at - a.at || b.n - a.n);
      archive.sort((a, b) => b.at - a.at || b.n - a.n);
      return [...excluded, ...inbox, ...archive.slice(0, archiveLimit)];
    },

    /** Inbox message IDs answered by mailbox flag, a newer Sent message in the same thread, or a local outgoing reply, without loading `all()`. */
    answeredInboxIds(onlyIds = null) {
      if (light) {
        const filter = onlyIds ? (onlyIds instanceof Set ? onlyIds : new Set(onlyIds)) : null;
        const convs = threads ||= groupBy(light, ({ conversation }) => conversation);
        const replied = this.repliedHere();
        return light
          .filter((row) => (!filter || filter.has(row.id)) && row.role === 'inbox' && (row.isAnswered || replied.has(row.id) || (convs.get(row.conversation) || []).some(({ role, at }) => role === 'sent' && at >= row.at)))
          .map(({ id }) => id);
      }
      if (onlyIds) {
        const replied = this.repliedHere();
        const found = [];
        for (const id of new Set(onlyIds)) {
          const rows = lightById(id);
          if (!rows) continue;
          const inboxRows = rows.filter((row) => row.role === 'inbox');
          if (!inboxRows.length) continue;
          if (replied.has(id) || inboxRows.some((row) => row.isAnswered || conversationOf(row).some(({ role, at }) => role === 'sent' && at >= row.at))) {
            found.push(id);
          }
        }
        return found;
      }
      const found = new Set();
      for (const { id } of sql.answeredFlagInbox.all()) found.add(id);
      for (const { id } of sql.answeredSentInbox.all()) found.add(id);
      for (const id of this.repliedHere()) {
        if (lightById(id)?.some((row) => row.role === 'inbox')) found.add(id);
      }
      const moved = shownMap();
      if (moved.size) {
        const roles = rolesMap();
        for (const [n, move] of moved) {
          if (!move.to) continue;
          const raw = sql.lightByN.get(n);
          if (!raw) continue;
          const prevRole = roles.get(`${raw.source}\n${raw.folder}`) || '';
          if (prevRole === 'inbox' && move.to.role !== 'inbox' && found.has(raw.id)) {
            if (!lightById(raw.id)?.some((r) => r.role === 'inbox')) found.delete(raw.id);
          } else if (move.to.role === 'inbox') {
            const row = asShown(rawToLight(raw, roles), move);
            const conv = conversationOf(row);
            if (row.isAnswered || this.repliedHere().has(row.id) || conv.some(({ role, at }) => role === 'sent' && at >= row.at)) found.add(row.id);
          }
        }
      }
      return [...found];
    },

    /** Message counts per `(source, folder)` adjusted for pending moves, without loading `all()`. */
    folderCounts() {
      const counts = new Map();
      for (const { source, folder, cnt } of sql.folderCounts.all()) {
        counts.set(`${source}\0${folder}`, Number(cnt));
      }
      const moved = shownMap();
      if (moved.size) {
        for (const [n, move] of moved) {
          if (!move.to) continue;
          const raw = sql.lightByN.get(n);
          if (!raw || raw.folder === move.to.path) continue;
          const fromKey = `${raw.source}\0${raw.folder}`;
          const toKey = `${raw.source}\0${move.to.path}`;
          counts.set(fromKey, Math.max(0, (counts.get(fromKey) || 0) - 1));
          counts.set(toKey, (counts.get(toKey) || 0) + 1);
        }
      }
      return counts;
    },

    /** Newest `limit` rows of one role for one account, without loading `all()`. */
    recentByRole(source, role, limit = 30) {
      if (light) return light.filter((row) => row.source === source && row.role === role).slice(0, limit);
      const roles = rolesMap();
      const moved = shownMap();
      const rows = [];
      for (const { path } of sql.folders.all(source).filter((f) => f.role === role)) {
        for (const raw of sql.lightFolderLimit.all(source, path, limit)) {
          const row = asShown(rawToLight(raw, roles), moved.get(raw.n));
          if (row.role === role) rows.push(row);
        }
      }
      return rows.sort((a, b) => b.at - a.at || b.n - a.n).slice(0, limit);
    },

    /** Recent inbox rows of one account matching `itemsOf` criteria (recent, back, intakePriority, or unread), without loading `all()`. */
    recentInboxForItems(source, cutoffAt, extraIds = new Set()) {
      if (light) {
        return light.filter((row) => row.source === source && row.role === 'inbox' && (row.at >= cutoffAt || extraIds.has(row.id) || row.intakePriority || !row.isSeen));
      }
      const roles = rolesMap();
      const moved = shownMap();
      const byN = new Map();
      for (const { path } of sql.folders.all(source).filter((f) => f.role === 'inbox')) {
        for (const raw of db.prepare(`${LIGHT_SELECT} WHERE source = ? AND folder = ? AND (at >= ? OR seen = 0 OR COALESCE(data ->> '$.intakePriority', 0) <> 0) ORDER BY at DESC, n DESC`).all(source, path, cutoffAt)) {
          const row = asShown(rawToLight(raw, roles), moved.get(raw.n));
          if (row.role === 'inbox') byN.set(row.n, row);
        }
      }
      for (const id of extraIds) {
        for (const row of lightById(id) || []) {
          if (row.source === source && row.role === 'inbox') byN.set(row.n, row);
        }
      }
      for (const [n, move] of moved) {
        if (move.to?.role !== 'inbox' || byN.has(n)) continue;
        const raw = sql.lightByN.get(n);
        if (!raw || raw.source !== source) continue;
        const row = asShown(rawToLight(raw, roles), move);
        if (row.at >= cutoffAt || extraIds.has(row.id) || row.intakePriority || !row.isSeen) byN.set(row.n, row);
      }
      return [...byN.values()].sort((a, b) => b.at - a.at || b.n - a.n);
    },

    /** Ordered thread heads per folder/box, reused across pages until mail changes. */
    folderHeads,

    /** Incremental single-page cursor slice for a folder/box without loading `all()`. */
    folderPage,

    /** Diagnostic counts of mailbox and folder-head sorts. */
    sortCounts: () => ({ ...sortStats, total: sortStats.lightSorts + sortStats.headSorts }),

    /** The same by id, with the place in the inbox first. */
    byId,

    /** Fast indexed check for whether any copy of this mail id is still stored. @param {string} id */
    hasId: (id) => Boolean(typeof id === 'string' && sql.hasId.get(id)),

    /** And by conversation, newest first. */
    conversations() {
      threads ||= groupBy(all(), ({ conversation }) => conversation);
      return threads;
    },

    /** What an AI made of this mail. @param {string} id */
    madeOf: readMade,
    /** The data of the mailbox and its lists, independent of the most recent check time. */
    contentVersion: () => `${contentRevision}.${madeRevision}`,

    /** Changes when generated mail records are written. */
    madeVersion: () => madeRevision,

    /** @param {string} id @param {'sort' | 'summary'} kind @param {object} value @param {{ at: number, from: string[] }} about   `from` are the ids of every mail that was sent */
    keepMade(id, kind, value, { at, from }) {
      const cleanFrom = JSON.stringify(from);
      const cleanValue = JSON.stringify(value).toWellFormed();
      const parsed = { ...JSON.parse(cleanValue), at, from: JSON.parse(cleanFrom) };
      setPendingMade(id, kind, { id, kind, at, cleanFrom, cleanValue, parsed });
      if (madeCache.has(id)) cacheMade(id, { ...madeCache.get(id), [kind]: parsed });
      madeRevision += 1;
      scheduleMadeFlush();
    },

    /** Buffers a batch of generated mail records in memory and flushes them together periodically or on shutdown. */
    keepMadeMany(entries) {
      if (!entries.length) return;
      for (const { id, kind, value, at, from } of entries) {
        const cleanFrom = JSON.stringify(from);
        const cleanValue = JSON.stringify(value).toWellFormed();
        const parsed = { ...JSON.parse(cleanValue), at, from: JSON.parse(cleanFrom) };
        setPendingMade(id, kind, { id, kind, at, cleanFrom, cleanValue, parsed });
        if (madeCache.has(id)) cacheMade(id, { ...madeCache.get(id), [kind]: parsed });
      }
      madeRevision += 1;
      scheduleMadeFlush();
    },

    /** Writes any buffered generated mail records to SQLite immediately. */
    flushMade,

    /**
     * Takes away everything that an AI wrote about these mails, and about others with their help. Where a mail stands in the
     * list is not text of theirs, so that stays, and the list does not jump when the person marks a mail as private.
     * @param {(id: string) => boolean} isGone
     */
    forgetMade(isGone, { at = 0, keepsPlace = true, ids = null } = {}) {
      const gone = [];
      const seen = new Set();
      for (const [, entry] of pendingMade) {
        if (entry.kind === 'place') continue;
        seen.add(`${entry.id}\u0000${entry.kind}`);
        if (isGone(entry.id) || entry.parsed.from.some(isGone)) {
          gone.push({ id: entry.id, kind: entry.kind, group: entry.parsed.group });
        }
      }
      if (ids) {
        for (const id of ids) {
          for (const row of sql.madeByIdForForget.all(id)) {
            const key = `${row.id}\u0000${row.kind}`;
            if (seen.has(key)) continue;
            seen.add(key);
            gone.push({ id: row.id, kind: row.kind, group: keepsPlace && row.kind === 'sort' ? JSON.parse(row.data).group : undefined });
          }
        }
        for (const { id, kind, made_from: rawFrom } of sql.madeWithFromForForget.iterate()) {
          const key = `${id}\u0000${kind}`;
          if (seen.has(key)) continue;
          if (!JSON.parse(rawFrom).some(isGone)) continue;
          seen.add(key);
          let group;
          if (keepsPlace && kind === 'sort') {
            const row = sql.madeOne.get(id, kind);
            if (row) group = JSON.parse(row.data).group;
          }
          gone.push({ id, kind, group });
        }
      } else {
        for (const { id, kind, made_from: rawFrom } of sql.madeForForget.iterate()) {
          if (seen.has(`${id}\u0000${kind}`)) continue;
          const matched = isGone(id) || (rawFrom !== '[]' && JSON.parse(rawFrom).some(isGone));
          if (!matched) continue;
          let group;
          if (keepsPlace && kind === 'sort') {
            const row = sql.madeOne.get(id, kind);
            if (row) group = JSON.parse(row.data).group;
          }
          gone.push({ id, kind, group });
        }
      }
      if (!gone.length) return 0;
      for (const { id, kind } of gone) {
        deletePendingMade(id, kind);
        madeCache.delete(id);
      }
      madeRevision += 1;
      const applyDeletes = () => {
        for (const { id, kind, group } of gone) {
          sql.dropMade.run(id, kind);
          if (keepsPlace && kind === 'sort' && group) sql.putMade.run(id, 'place', at, '[]', JSON.stringify({ group }));
        }
      };
      if (db.isTransaction) applyDeletes();
      else inOne(applyDeletes);
      return gone.length;
    },

    /** Of mail that is no longer here at all. */
    tidyMade() {
      let removed = 0;
      for (const [, entry] of [...pendingMade.entries()]) {
        if (!sql.hasId.get(entry.id)) {
          deletePendingMade(entry.id, entry.kind, entry);
          madeCache.delete(entry.id);
          removed += 1;
        }
      }
      const res = sql.tidyMade.run();
      if (removed > 0 || Number(res.changes) > 0) forgetMadeCache();
    },

    /** Numbers (`n`) of what has all of these words. The last one may be unfinished. @param {string} text */
    search(text, limit = 5000) {
      const words = wordsOf(text);
      return words.length ? sql.words.all(`${words.map((word) => `"${word}"`).join(' ')}*`, limit).map(({ n }) => n) : [];
    },

    /** How much a word says about each place, by its number. Also for other forms of the word, and with a typing error. */
    words,

    // Only references live here. Folder mail never enters the agents' feed.
    readLaterRefs: () => db.prepare('SELECT id, source FROM mail_read_later').all(),
    setReadLater(id, source, saved) {
      if (saved) db.prepare('INSERT OR IGNORE INTO mail_read_later (id,source) VALUES (?,?)').run(id, source);
      else db.prepare('DELETE FROM mail_read_later WHERE id = ? AND source = ?').run(id, source);
    },
    /** @param {string} source @returns {string[]} */
    idsOf: (source) => (source.startsWith('mail:') ? db.prepare('SELECT DISTINCT id FROM mail_messages WHERE source = ?').all(source).map(({ id }) => String(id)) : []),
    /** Everybody that some mail here is from. @returns {Set<string>} */
    senders: () => new Set(db.prepare("SELECT DISTINCT lower(data ->> '$.from.address') AS address FROM mail_messages").all().map(({ address }) => String(address))),
    /** What a mail is called, for what the person keeps when its account goes. @param {string} id */
    titleOf(id) {
      const row = sql.byId.get(id);
      return row ? { id, kind: 'mail', sourceId: row.source, title: JSON.parse(row.data).title || '', publishedAt: row.at } : null;
    },
    /** The same as below, on its own. @param {string} source */
    forgetSource(source) {
      inOne(() => this.removeSource(source));
    },

    /** Inside a change of the caller. @param {string} source */
    removeSource(source) {
      forget();
      const sourceIds = new Set(db.prepare('SELECT id FROM mail_messages WHERE source = ?').all(source).map(({ id }) => id));
      for (const id of sourceIds) removedIds.add(id);
      for (const [, entry] of [...pendingMade.entries()]) {
        if (sourceIds.has(entry.id)) deletePendingMade(entry.id, entry.kind, entry);
      }
      forgetMadeCache();
      followUps.forget(source);
      db.prepare('DELETE FROM mail_read_later WHERE source = ?').run(source);
      db.prepare('DELETE FROM mail_made WHERE id IN (SELECT id FROM mail_messages WHERE source = ?)').run(source);
      dropNumbers(db.prepare('SELECT n FROM mail_messages WHERE source = ?').all(source).map(({ n }) => n));
      db.prepare('DELETE FROM mail_folders WHERE source = ?').run(source);
      changes.removeSource(source);
      outgoing.removeSource(source);
    },
  };
}

/** Letters and figures only, so that no sign in it means something to a search. @param {string} text */
export const wordsOf = (text) => String(text).toWellFormed().normalize('NFC').match(/[\p{L}\p{N}\p{M}]+/gu)?.slice(0, 12) || [];

/** The folder with this task, such as "archive". @param {Folder[]} folders @param {string} role */
export function folderFor(folders, role) {
  const folder = folders.find((one) => one.role === role);
  if (!folder) throw new CounterphaseError('This mailbox has no folder for that.', 'not_found');
  return folder;
}

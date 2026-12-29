/**
 * One private SQLite file with everything the person reads, keeps and writes. Uses the SQLite inside Node.
 *
 * Readable by other programs of the same user while the server runs (open it read-only). Writing is for the server alone.
 */
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { isDeepStrictEqual } from 'node:util';
import { createGunzip, createGzip } from 'node:zlib';

import { BASIS_TABLE, openBasis } from './based-on.mjs';
import { CHOICES_TABLE } from './choices.mjs';
import { CounterphaseError } from './errors.mjs';
import { AI_ATTEMPTS_TABLE } from './modules/ai/attempts.mjs';
import { pickChecks } from './modules/ai/daily-check.mjs';
import { forgetLearnt, forgetMade } from './modules/ai/forget.mjs';
import { ASK_TABLES, forgetConversations } from './modules/ask/tables.mjs';
import { CALENDAR_TABLES, forgetCalendars } from './modules/calendar/tables.mjs';
import { REMINDER_TABLES } from './modules/reminders/tables.mjs';
import { TRACKING_TABLES } from './modules/tracking/tables.mjs';
import { WORK_TABLES } from './modules/work/tables.mjs';
import { MESSAGES_TABLES } from './modules/messages/tables.mjs';
import { AGENT_EVENTS_TABLES } from './modules/agent-events/tables.mjs';
import { KEEP_TABLES } from './modules/keep/tables.mjs';
import { MAIL_TABLES, openMailTable } from './modules/mail/table.mjs';
import { forgetInRules, RULE_TABLES } from './modules/rules/tables.mjs';
import { LABEL_ROWS, LABEL_TABLES, TASTE_ROWS, TASTE_TABLES } from './modules/ai/tables.mjs';
import { eraseFromFiles } from './old-files.mjs';
import { ensureDataDir } from './storage.mjs';
import { FIELDS, keepBest } from '../src/shared/find/engine.js';
import { isForm, isNear, QUALITY, UNSPACED_RE } from '../src/shared/find/words.js';

export const DATABASE_FILE = 'counterphase.db';
export const DATABASE_GZ_FILE = `${DATABASE_FILE}.gz`;
export const BACKUP_FILE = 'counterphase.backup.db';
/** The version our installer ships. Older ones print a warning at every start and lack SQLite's defensive mode. */
export const MIN_NODE = [24, 24];

export const BRIEF_ADDED_TABLE = `
  CREATE TABLE IF NOT EXISTS brief_added (
    id TEXT PRIMARY KEY,
    day TEXT NOT NULL,
    added_at INTEGER NOT NULL
  ) WITHOUT ROWID;
`;

/** One step per change of the tables. Never edit a step that people already have; add one. */
const STEPS = [`
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE items (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, kind TEXT, title TEXT NOT NULL, author TEXT, url TEXT, excerpt TEXT, body TEXT,
    published_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, more TEXT NOT NULL
  );
  CREATE TABLE states (
    id TEXT PRIMARY KEY, status TEXT, saved INTEGER, pinned INTEGER, read INTEGER, saved_bucket TEXT, note TEXT, updated_at INTEGER,
    by_agent TEXT
  );
  CREATE TABLE notes (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER, updated_at INTEGER,
    status TEXT, saved INTEGER, pinned INTEGER, read INTEGER, saved_bucket TEXT, note TEXT
  );
  CREATE TABLE feeds (url TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE ai_results (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE ai_signals (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE ai_state (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE search_ids (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE);
  CREATE VIRTUAL TABLE search USING fts5(title, author, text, note, tokenize = "unicode61 remove_diacritics 2");
  INSERT INTO search(search, rank) VALUES ('secure-delete', 1);
`, `ALTER TABLE states ADD COLUMN section_choice TEXT;`, `
  CREATE TABLE IF NOT EXISTS mail_sent_recipients (
    n INTEGER NOT NULL, address TEXT NOT NULL, PRIMARY KEY (n, address)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS mail_sent_recipients_address ON mail_sent_recipients (address);
`, `
  CREATE INDEX IF NOT EXISTS mail_messages_folder_at ON mail_messages (source, folder, at DESC, n DESC, id, answered);
  CREATE INDEX IF NOT EXISTS mail_messages_at ON mail_messages (at DESC, n DESC);
  CREATE TABLE IF NOT EXISTS mail_threads (
    source TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL,
    PRIMARY KEY (source, key, n)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS mail_threads_n ON mail_threads (n);
`, `
  CREATE INDEX IF NOT EXISTS mail_made_with_from ON mail_made (id) WHERE made_from <> '[]';
`, `ALTER TABLE states ADD COLUMN note_updated_at INTEGER;`];

/** The opposite of each step after the first, by its place in STEPS. Each only takes away what can be calculated again, or what the copy never had. */
export const UNDO_STEPS = [null,
  'ALTER TABLE states DROP COLUMN section_choice;',
  'DROP TABLE IF EXISTS mail_sent_recipients;',
  'DROP TABLE IF EXISTS mail_threads; DROP INDEX IF EXISTS mail_messages_folder_at; DROP INDEX IF EXISTS mail_messages_at;',
  'DROP INDEX IF EXISTS mail_made_with_from;',
  'ALTER TABLE states DROP COLUMN note_updated_at;',
];
/** The version of a database that this Counterphase has made or upgraded. */
export const SCHEMA_VERSION = STEPS.length;

export function checkNode(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  if (major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1])) return;
  throw new CounterphaseError(`Counterphase needs Node ${MIN_NODE.join('.')} or newer, and this is ${version}. The installed version of Counterphase brings its own.`, 'node_too_old');
}

/** Loaded late, so that an older Node gets the message above and not an import error. */
const sqlite = () => process.getBuiltinModule('node:sqlite');

/**
 * Open the database of a data folder, or make it. A damaged one is moved aside, never overwritten, and the last copy
 * takes its place.
 *
 * @param {{ dataDir: string, now?: () => number }} options
 * @returns {Promise<{ db: import('node:sqlite').DatabaseSync, quarantined: string[], restoredAt: number | null }>}
 */
export async function openDatabase({ dataDir, now = Date.now }) {
  checkNode();
  await ensureDataDir(dataDir);
  const file = path.join(dataDir, DATABASE_FILE);
  const backupFile = path.join(dataDir, BACKUP_FILE);
  const quarantined = [];
  let restoredAt = null;
  for (let attempt = 0; ; attempt += 1) {
    try {
      // Created here, so that nobody else can read it, also not for a moment. SQLite gives its helper files the same rights.
      await (await fs.open(file, 'a', 0o600)).close();
      const dbSize = (await fs.stat(file).catch(() => null))?.size || 0;
      // Before anything else opens it: a log that is left says that the last close was not a clean one.
      const walSize = await walFileSize(file);
      // What was just put back from a copy is not overwriting that copy.
      if (!attempt) await backupBeforeMigration(file, backupFile);
      return { db: prepare(file, { fullCheck: attempt > 0 || dbSize <= FULL_CHECK_MAX_BYTES || walSize > 0 }), quarantined, restoredAt };
    } catch (err) {
      if (err instanceof CounterphaseError) throw err;
      if (!isDamaged(err) || attempt > 1) throw readFailed(err);
    }
    const aside = `${file}.unreadable-${now()}${attempt ? `-${attempt}` : ''}`;
    await fs.rename(file, aside);
    quarantined.push(aside);
    for (const end of ['-wal', '-shm']) await fs.rename(file + end, aside + end).catch(ignoreMissing);
    if (attempt) {
      // The copy is damaged as well.
      restoredAt = null;
      continue;
    }
    try {
      const { mtimeMs } = await fs.stat(backupFile);
      await fs.copyFile(backupFile, file);
      await fs.chmod(file, 0o600);
      restoredAt = mtimeMs;
    } catch (err) {
      ignoreMissing(err);
      const latest = await latestDailyBackup(dataDir);
      if (latest) {
        await extractBackupDatabase(latest.dir, file).catch(() => {});
        const recovered = await fs.stat(file).catch(() => null);
        if (recovered?.size) restoredAt = latest.at;
      }
    }
  }
}

/** For other commands, also while the server runs. Null when there is no database yet. */
export async function openDatabaseForReading(dataDir) {
  checkNode();
  const file = path.join(dataDir, DATABASE_FILE);
  if (!(await fs.stat(file).catch(() => null))?.size) return null;
  const db = new (sqlite().DatabaseSync)(file, { readOnly: true, timeout: 5000 });
  if (userVersion(db) > STEPS.length) {
    db.close();
    throw tooNew();
  }
  return db;
}

/**
 * Takes a backup before any schema-version migration runs on an existing database. Checked in full first: a damaged file
 * must never take the place of the last good copy.
 */
async function backupBeforeMigration(file, backupFile) {
  if (!(await fs.stat(file).catch(() => null))?.size) return;
  const db = new (sqlite().DatabaseSync)(file, { readOnly: true, timeout: 5000 });
  try {
    const version = userVersion(db);
    if (!version || version >= STEPS.length) return;
    checkAll(db);
    await copyDatabase(db, backupFile);
  } finally {
    db.close();
  }
}

/** Above this size, a cleanly closed database checks its schema and core tables at start; full B-tree quick_check runs after unclean shutdowns and on smaller databases. */
const FULL_CHECK_MAX_BYTES = 64 * 1024 * 1024;
const CORE_CHECK_TABLES = ['meta', 'items', 'states', 'notes', 'feeds', 'mail_folders'];
const damaged = () => Object.assign(new Error('Damaged'), { errcode: 11 });
function checkAll(db) {
  if (db.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok') throw damaged();
}

/**
 * @param {string} file
 * @param {{ check?: boolean, fullCheck?: boolean, migrate?: boolean }} [options]   Without `check` a damaged file shows only when it is used;
 *   without `migrate` the file keeps its own schema version and tables (for rollback across schema changes).
 */
function prepare(file, { check = true, fullCheck = true, migrate = true } = {}) {
  const db = new (sqlite().DatabaseSync)(file, { timeout: 5000, allowExtension: false });
  try {
    const version = userVersion(db);
    if (version > STEPS.length) throw tooNew();
    db.enableDefensive(true);
    // Some network drives cannot do this. SQLite then keeps its ordinary journal, which is as safe.
    // Autocheckpoint is disabled so WAL checkpoints run on an idle timer rather than stalling a person's action.
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA fullfsync = ON; PRAGMA checkpoint_fullfsync = ON; PRAGMA wal_autocheckpoint = 0; PRAGMA secure_delete = ON; PRAGMA trusted_schema = OFF;');
    if (version && check) {
      if (fullCheck) checkAll(db);
      else {
        for (const table of CORE_CHECK_TABLES) {
          if (hasTable(db, table) && db.prepare(`PRAGMA quick_check("${table}")`).get().quick_check !== 'ok') throw damaged();
        }
      }
    }
    if (migrate) {
      for (let step = version; step < STEPS.length; step += 1) inTransaction(db, () => runStep(db, step));
      db.exec(BASIS_TABLE + BRIEF_ADDED_TABLE + CHOICES_TABLE + KEEP_TABLES + RULE_TABLES + CALENDAR_TABLES + REMINDER_TABLES + TRACKING_TABLES + WORK_TABLES + MESSAGES_TABLES + AGENT_EVENTS_TABLES + ASK_TABLES + TASTE_TABLES + LABEL_TABLES + AI_ATTEMPTS_TABLE);
      db.exec(MAIL_TABLES);
    }
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

/** From version `step` to `step + 1`. The tables of mail are not numbered, so without them there is nothing to index yet: MAIL_TABLES makes all of it. */
function runStep(db, step) {
  const needs = { 3: 'mail_messages', 4: 'mail_made' }[step];
  if (!needs || hasTable(db, needs)) db.exec(STEPS[step]);
  if (step === 2 && hasTable(db, 'mail_messages') && hasTable(db, 'mail_folders')) backfillSentRecipients(db);
  if (step === 3 && hasTable(db, 'mail_messages')) backfillMailThreads(db);
  db.exec(`PRAGMA user_version = ${step + 1};`);
}

/**
 * Back to the version that a copy had, once this version is done with it: the older Counterphase that made the copy must
 * still be able to open it (`rollback --restore-data`). A step without its opposite here leaves the copy where it is.
 */
function undoSteps(db, version) {
  inTransaction(db, () => {
    for (let step = userVersion(db) - 1; step >= Math.max(version, 1) && UNDO_STEPS[step]; step -= 1) {
      db.exec(`${UNDO_STEPS[step]} PRAGMA user_version = ${step};`);
    }
  });
}

const hasTable = (db, name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

function backfillSentRecipients(db) {
  db.exec(`
    INSERT OR IGNORE INTO mail_sent_recipients (n, address)
      SELECT m.n, lower(e.value ->> '$.address')
      FROM mail_messages m
      JOIN mail_folders f ON f.source = m.source AND f.path = m.folder
      JOIN json_each(m.data, '$.to') e
      WHERE f.role = 'sent' AND typeof(e.value ->> '$.address') = 'text' AND instr(e.value ->> '$.address', '@') > 0;
    INSERT OR IGNORE INTO mail_sent_recipients (n, address)
      SELECT m.n, lower(e.value ->> '$.address')
      FROM mail_messages m
      JOIN mail_folders f ON f.source = m.source AND f.path = m.folder
      JOIN json_each(m.data, '$.cc') e
      WHERE f.role = 'sent' AND typeof(e.value ->> '$.address') = 'text' AND instr(e.value ->> '$.address', '@') > 0;
  `);
}

function backfillMailThreads(db) {
  const insert = db.prepare('INSERT OR IGNORE INTO mail_threads (source, key, n) VALUES (?, ?, ?)');
  for (const { n, source, thread } of db.prepare("SELECT n, source, thread FROM mail_messages WHERE thread <> ''").iterate()) {
    for (const key of String(thread).split(' ')) {
      if (key) insert.run(source, key, n);
    }
  }
}

const userVersion = (db) => Number(db.prepare('PRAGMA user_version').get().user_version);
function versionOf(file) {
  const db = new (sqlite().DatabaseSync)(file, { timeout: 5000 });
  try {
    return userVersion(db);
  } finally {
    db.close();
  }
}
/** SQLITE_CORRUPT and SQLITE_NOTADB, also with extra detail. */
const isDamaged = (err) => [11, 26].includes(Number(err?.errcode) & 0xff);
const tooNew = () => new CounterphaseError('Your data was saved by a newer version of Counterphase. Update this one to open it.', 'storage_too_new');
function readFailed(err) {
  console.warn(`Counterphase storage read failed: ${err.code || err.name}`);
  return new CounterphaseError('Counterphase couldn’t open your data. Check disk space and permissions.', 'storage_read');
}
function writeFailed(err) {
  console.warn(`Counterphase storage write failed: ${err.code || err.name}`);
  return new CounterphaseError('Counterphase couldn’t save your data. Check disk space and permissions.', 'storage_write');
}
function ignoreMissing(err) {
  if (err.code !== 'ENOENT') throw err;
}

/** All of it or nothing. */
export function inTransaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    // A full disk can already have ended it.
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  }
}

/** Like `inTransaction`, with an error the person understands. */
export function saveAll(db, work) {
  try {
    return inTransaction(db, work);
  } catch (err) {
    throw err instanceof CounterphaseError ? err : writeFailed(err);
  }
}

/** A full copy in one step. The old copy stays until the new one is complete. */
export const writeBackup = (db, dataDir) => copyDatabase(db, path.join(dataDir, BACKUP_FILE));

/** @param {string} file   Where the copy goes */
export async function copyDatabase(db, file) {
  const part = `${file}.part`;
  await fs.rm(part, { force: true });
  try {
    await (await fs.open(part, 'wx', 0o600)).close();
    await sqlite().backup(db, part);
    const handle = await fs.open(part, 'r+');
    await handle.sync().finally(() => handle.close());
    await fs.rename(part, file);
  } finally {
    await fs.rm(part, { force: true });
  }
}

/** Compress `src` to `dst` via atomic rename (mode 0600). */
export async function compressFile(src, dst) {
  const part = `${dst}.part`;
  await fs.rm(part, { force: true }).catch(() => {});
  try {
    await pipeline(createReadStream(src), createGzip({ level: 6 }), createWriteStream(part, { mode: 0o600 }));
    await fs.chmod(part, 0o600);
    await fs.rename(part, dst);
  } finally {
    await fs.rm(part, { force: true }).catch(() => {});
  }
}

/** Decompress gzip `src` to `dst` via atomic rename (mode 0600). */
export async function decompressFile(src, dst) {
  const part = `${dst}.part`;
  await fs.rm(part, { force: true }).catch(() => {});
  try {
    await pipeline(createReadStream(src), createGunzip(), createWriteStream(part, { mode: 0o600 }));
    await fs.chmod(part, 0o600);
    await fs.rename(part, dst);
  } finally {
    await fs.rm(part, { force: true }).catch(() => {});
  }
}

/** Whether `dir` holds a compressed or uncompressed backup database. */
export async function hasBackupDatabase(dir) {
  for (const name of [DATABASE_GZ_FILE, DATABASE_FILE]) {
    if ((await fs.stat(path.join(dir, name)).catch(() => null))?.size) return true;
  }
  return false;
}

/** Copy or decompress the database in backup folder `dir` into `destFile` (mode 0600). */
export async function extractBackupDatabase(dir, destFile) {
  const gz = path.join(dir, DATABASE_GZ_FILE);
  if ((await fs.stat(gz).catch(() => null))?.size) {
    await decompressFile(gz, destFile);
    return;
  }
  await fs.copyFile(path.join(dir, DATABASE_FILE), destFile);
  await fs.chmod(destFile, 0o600);
}

const DAILY_DIR_RE = /^(\d{13})-daily$/;

/** Newest valid daily backup folder in `backups/daily/`, or null when none exists. */
async function latestDailyBackup(dataDir) {
  const dailyRoot = path.join(dataDir, 'backups', 'daily');
  const entries = (await fs.readdir(dailyRoot).catch(() => []))
    .map((name) => {
      const match = DAILY_DIR_RE.exec(name);
      return match ? { at: Number(match[1]), dir: path.join(dailyRoot, name) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.at - a.at);
  for (const entry of entries) {
    if (await hasBackupDatabase(entry.dir)) return entry;
  }
  return null;
}

/** True when at least one valid daily backup exists in `backups/daily/`. */
export const hasDailyBackup = async (dataDir) => Boolean(await latestDailyBackup(dataDir));

/** The folders with copies of the data: those from before updates, and the daily ones of modules/keep/backups.mjs. */
export async function listCopies(dataDir) {
  const folder = path.join(dataDir, 'backups');
  const inside = async (dir) => (await fs.readdir(dir).catch(() => [])).filter((name) => !name.startsWith('.')).map((name) => path.join(dir, name));
  const daily = path.join(folder, 'daily');
  return [...(await inside(folder)).filter((dir) => dir !== daily), ...(await inside(daily))];
}

/** What goes with a source that the person removed: all of an account, and what was not kept of a public one. @returns {string[]} */
export const listOfSource = (db, source) => db.prepare(`SELECT id FROM items WHERE source = ? ${/^(?:mail|calendar):/.test(source) ? '' : "AND id NOT IN (SELECT id FROM states WHERE saved = 1 OR pinned = 1 OR status = 'later' OR note <> '')"}`).all(`source:${source}`).map(({ id }) => id);

/** One of those copies, made ready for this version (or kept at its own schema version when `migrate: false`). */
export const openCopy = (dir, options) => prepare(path.join(dir, DATABASE_FILE), options);

/** Takes deleted text out of the write-ahead log too. */
export const emptyLog = (db) => db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();

/** Moves committed WAL frames into the main file without blocking active readers or writers. */
export const passiveCheckpoint = (db) => db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get();

/** Current size in bytes of the write-ahead log file for a database, or 0 when absent. */
export async function walFileSize(file) {
  return (await fs.stat(`${file}-wal`).catch(() => null))?.size || 0;
}

/**
 * Deleted items go from every copy as well.
 *
 * @param {string} dataDir
 * @param {import('./old-files.mjs').Deleted} deleted
 */
export async function eraseFromCopies(dataDir, deleted) {
  for (const dir of await listCopies(dataDir)) {
    await eraseFromFiles(dir, deleted, { isCopy: true });
    // Copies of what sites sent. They are fetched again when they are needed.
    for (const cache of ['pictures', 'site-icons', 'articles']) await fs.rm(path.join(dir, cache), { recursive: true, force: true });
    const gzFile = path.join(dir, DATABASE_GZ_FILE);
    const plainFile = path.join(dir, DATABASE_FILE);
    const isCompressed = Boolean((await fs.stat(gzFile).catch(() => null))?.size);
    if (!isCompressed && !(await fs.stat(plainFile).catch(() => null))?.size) continue;
    await fs.rm(path.join(dir, BACKUP_FILE), { force: true });
    const file = isCompressed ? path.join(dir, '.erase.db') : plainFile;
    // What an interrupted run left behind is readable text, and its log must never be read with another database.
    const removeScratch = async () => {
      if (isCompressed) for (const end of ['', '-wal', '-shm']) await fs.rm(`${file}${end}`, { force: true });
    };
    await removeScratch();
    let db;
    try {
      if (isCompressed) await decompressFile(gzFile, file);
      const version = versionOf(file);
      db = prepare(file, { check: false });
      const search = openSearch(db);
      const basis = openBasis(db);
      inTransaction(db, () => {
        const ofSource = db.prepare('SELECT id FROM items WHERE source IN (?, ?)');
        // Of these the person wanted everything gone, also what they saved. An item that another feed lists too stays.
        const whole = deleted.whole || [];
        const listWhole = db.prepare("SELECT id FROM items WHERE source IN (?, ?) AND coalesce(json_array_length(more, '$.alsoIn'), 0) = 0");
        const ofWhole = whole.flatMap((source) => listWhole.all(source, `source:${source}`).map(({ id }) => id));
        const withoutSummary = db.prepare("UPDATE history SET data = json_remove(data, '$.summary', '$.summaryByAi') WHERE id = ? AND data ->> '$.summaryByAi'");
        const fromHistory = db.prepare('DELETE FROM history WHERE id = ?');
        const fromChanges = db.prepare('DELETE FROM changes WHERE instr(data, ?)');
        const gone = new Set([...deleted.ids, ...deleted.sources.flatMap((source) => (whole.includes(source) ? [] : ofSource.all(source, `source:${source}`)).map(({ id }) => id)), ...ofWhole]);
        const { made = [], closed = [], learning = [] } = deleted;
        const state = openTable(db, 'ai_state');
        const records = Object.fromEntries(state.read());
        const checks = pickChecks(records);
        const isGone = (id) => gone.has(id) || made.includes(id);
        const kept = { ...records.progress, checks };
        forgetMade(kept, { isGone });
        for (const [id, check] of Object.entries(checks)) state.put(id, check);
        const { checks: _checks, ...progress } = kept;
        if (records.progress) state.put('progress', progress);
        for (const id of made) {
          for (const one of [id, ...basis.find(id).filter(({ type }) => type === 'summary').map((other) => other.id)]) openTable(db, 'ai_results').remove(one);
          openTable(db, 'ai_signals').remove(id);
          openTable(db, 'local_labels').remove(id);
          openTable(db, 'label_priorities').remove(id);
          openTable(db, 'tracker_state').remove(`agent|${id}`);
          basis.forgetMade(id);
          withoutSummary.run(id);
        }
        // Also what had left by age here, and was still in this copy. What was kept of a public source stays.
        const isPublic = db.prepare("SELECT 1 FROM items WHERE id = ? AND source NOT LIKE 'source:mail:%' AND source NOT LIKE 'source:calendar:%'");
        for (const id of new Set([...deleted.ids, ...deleted.sources.flatMap((source) => listOfSource(db, source)), ...ofWhole])) {
          if (id.startsWith('note-') || isPublic.get(id)) basis.forget(id);
          else basis.forgetClosed(id);
          for (const table of ['items', 'states', 'notes', 'brief_added', 'ai_results', 'ai_signals', 'local_labels', 'label_priorities', 'reminders', 'work', 'messages', 'notifications', 'ask_conversations']) openTable(db, table).remove(id);
          basis.set('conversation', id, []);
          search.remove(id);
          fromHistory.run(id);
          fromChanges.run(id);
        }
        if (deleted.history) db.exec('DELETE FROM history');
        const historyOfSource = db.prepare("DELETE FROM history WHERE data ->> '$.feedUrl' IN (?, ?)");
        for (const source of deleted.sources) historyOfSource.run(source, `source:${source}`);
        forgetRules(db, isGone, (id) => gone.has(id));
        forgetConversations(db, isGone);
        for (const source of deleted.sources) openTable(db, 'feeds').remove(source);
        forgetCalendars(db, deleted.sources);
        const mail = openMailTable(db, (work) => work());
        for (const source of deleted.sources) mail.removeSource(source);
        mail.forgetMade(isGone);
        const removeSignals = db.prepare("DELETE FROM ai_signals WHERE data ->> '$.sourceKey' = ?");
        for (const source of [...deleted.sources, ...closed]) removeSignals.run(source);
        const removeParcels = db.prepare("DELETE FROM tracker_state WHERE data ->> '$.meta.sourceId' = ?");
        for (const source of deleted.sources) removeParcels.run(source);
        forgetLearning(db, learning);
        // Calculated again after a restore, and what the person corrected stays as it is now. See ON_RESTORE.
        for (const name of ['taste_things', 'taste_links', 'taste_choices']) db.exec(`DELETE FROM ${name}`);
      });
      undoSteps(db, version);
      emptyLog(db);
      db.close();
      // When this fails the copy still has what was deleted, so it must fail here too: then it is tried again.
      if (isCompressed) await compressFile(file, gzFile);
    } finally {
      if (db?.isOpen) db.close();
      await removeScratch();
    }
  }
}

/** @param {string[]} marks   See `forgetLearnt` */
export function forgetLearning(db, marks) {
  if (!marks.length) return;
  if (marks.includes('all')) return void db.exec("DELETE FROM ai_signals; DELETE FROM local_labels; DELETE FROM label_priorities; DELETE FROM ai_state WHERE id NOT IN ('settings', 'progress')");
  if (marks.includes('labels')) db.exec('DELETE FROM local_labels; DELETE FROM label_priorities');
  const other = marks.filter((mark) => mark !== 'labels');
  if (!other.length) return;
  const [signals, state] = ['ai_signals', 'ai_state'].map((name) => openTable(db, name));
  const found = { signals: Object.fromEntries(signals.read()), checks: pickChecks(Object.fromEntries(state.read())) };
  const before = structuredClone(found);
  forgetLearnt(found, other);
  for (const [table, all, left] of [[signals, before.signals, found.signals], [state, before.checks, found.checks]]) {
    for (const id of Object.keys(all)) {
      if (!left[id]) table.remove(id);
      else if (!isDeepStrictEqual(left[id], all[id])) table.put(id, left[id]);
    }
  }
}

function forgetRules(db, isGone, isDeleted) {
  const tables = { rules: 'rules', changes: 'rule_changes', verdicts: 'rule_verdicts' };
  const before = Object.fromEntries(Object.entries(tables).map(([key, name]) => [key, Object.fromEntries(openTable(db, name).read())]));
  const after = forgetInRules(before, { isGone, isDeleted });
  for (const [key, name] of Object.entries(tables)) {
    const table = openTable(db, name);
    for (const [id, record] of Object.entries(before[key])) {
      if (!after[key][id]) table.remove(id);
      else if (after[key][id] !== record) table.put(id, after[key][id]);
    }
  }
}

// ---- Rows ----------------------------------------------------------------------------------------

/** SQLite stores UTF-8, which has no place for half an emoji. */
const clean = (value) => (typeof value === 'string' ? value.toWellFormed() : value ?? null);
const flag = (value) => (value === undefined || value === null ? null : Number(Boolean(value)));
/** Without the fields that are not set. */
const filled = (record) => Object.fromEntries(Object.entries(record).filter(([, value]) => value !== null && value !== undefined));
const isSet = (value) => (value === null ? null : Boolean(value));

const stateColumns = (state) => ({
  status: clean(state.status), saved: flag(state.saved), pinned: flag(state.pinned), read: flag(state.read),
  saved_bucket: clean(state.savedBucket), note: clean(state.userNote),
});
const stateFields = (row) => ({
  status: row.status, saved: isSet(row.saved), pinned: isSet(row.pinned), read: isSet(row.read), savedBucket: row.saved_bucket, userNote: row.note,
});

/** How each kind of record becomes a row, and back. */
export const TABLES = {
  items: {
    toRow({ id, feedUrl, kind, title, author, url, excerpt, body, publishedAt, lastSeenAt, ...more }) {
      return {
        id, source: clean(feedUrl), kind: clean(kind), title: clean(title), author: clean(author), url: clean(url), excerpt: clean(excerpt),
        body: clean(body), published_at: publishedAt, last_seen_at: lastSeenAt, more: JSON.stringify(more),
      };
    },
    fromRow: (row) => filled({
      id: row.id, feedUrl: row.source, kind: row.kind, title: row.title, author: row.author, url: row.url, excerpt: row.excerpt, body: row.body,
      publishedAt: row.published_at, lastSeenAt: row.last_seen_at, ...JSON.parse(row.more),
    }),
  },
  states: {
    toRow: (state, id) => ({ id, ...stateColumns(state), section_choice: clean(state.sectionChoice), note_updated_at: state.noteUpdatedAt ?? null, updated_at: state.updatedAt ?? null, by_agent: state.byAgent?.join(',') || null }),
    fromRow: (row) => filled({ ...stateFields(row), sectionChoice: row.section_choice, noteUpdatedAt: row.note_updated_at, updatedAt: row.updated_at, byAgent: row.by_agent?.split(',') }),
  },
  notes: {
    toRow: (note, id) => ({ id, title: clean(note.title), body: clean(note.body), created_at: note.createdAt ?? null, updated_at: note.updatedAt ?? null, ...stateColumns(note) }),
    fromRow: (row) => filled({ id: row.id, title: row.title, body: row.body, createdAt: row.created_at, updatedAt: row.updated_at, ...stateFields(row) }),
  },
  brief_added: {
    toRow: (entry, id) => ({ id, day: clean(entry.day), added_at: entry.addedAt }),
    fromRow: (row) => ({ day: row.day, addedAt: row.added_at }),
  },
  feeds: { key: 'url', ...jsonRows('url') },
  ai_results: jsonRows('id'),
  ai_signals: jsonRows('id'),
  ai_state: jsonRows('id'),
  rules: jsonRows('id'),
  rule_changes: jsonRows('id'),
  rule_verdicts: jsonRows('id'),
  calendars: jsonRows('id'),
  calendar_objects: jsonRows('id'),
  calendar_changes: jsonRows('id'),
  reminders: jsonRows('id'),
  tracker_state: jsonRows('id'),
  work: jsonRows('id'),
  messages: jsonRows('id'),
  notifications: jsonRows('id'),
  agent_events: jsonRows('id'),
  taste_choices: jsonRows('id'),
  ...TASTE_ROWS,
  label_rules: jsonRows('id'),
  ...LABEL_ROWS,
  ask_conversations: jsonRows('id'),
  kept_own: jsonRows('id'),
};

function jsonRows(key) {
  return { isJson: true, toRow: (value, id) => ({ [key]: id, data: JSON.stringify(value) }), fromRow: (row) => JSON.parse(row.data) };
}

/** @param {keyof typeof TABLES} name */
export function openTable(db, name) {
  const { key = 'id', isJson = false, toRow, fromRow } = TABLES[name];
  const statements = new Map();
  const prepared = (sql) => {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
  };
  return {
    /** @returns {Map<string, any>} */
    read: () => new Map(prepared(`SELECT * FROM ${name}`).all().map((row) => [row[key], fromRow(row)])),
    /** Single-row indexed lookup without scanning or cloning the rest of the table. */
    get(id) {
      const row = prepared(`SELECT * FROM ${name} WHERE ${key} = ?`).get(id);
      return row ? fromRow(row) : undefined;
    },
    ...(isJson ? {
      /** Raw JSON text per key for diffing in `saveRecords` without a parse/stringify round-trip. */
      readRaw: () => new Map(prepared(`SELECT ${key}, data FROM ${name}`).all().map((row) => [row[key], row.data])),
    } : {}),
    put(id, value) {
      const row = toRow(value, id);
      const columns = Object.keys(row);
      prepared(`INSERT INTO ${name} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')}) ON CONFLICT (${key}) DO UPDATE SET ${
        columns.filter((column) => column !== key).map((column) => `${column} = excluded.${column}`).join(', ')}`).run(...Object.values(row));
    },
    /** Write only some columns. */
    patch(id, value, columns) {
      const row = toRow(value, id);
      prepared(`UPDATE ${name} SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE ${key} = ?`).run(...columns.map((column) => row[column]), id);
    },
    remove: (id) => prepared(`DELETE FROM ${name} WHERE ${key} = ?`).run(id),
    /** Whether a record comes back as it went in, apart from broken characters and fields without a value. */
    holds(id, value) {
      const row = prepared(`SELECT * FROM ${name} WHERE ${key} = ?`).get(id);
      return Boolean(row) && isDeepStrictEqual(fromRow(row), fromRow(toRow(value, id)))
        && isDeepStrictEqual(wellFormed(fromRow(row)), wellFormed(value));
    },
  };
}

const wellFormed = (value) => {
  if (typeof value === 'string') return value.toWellFormed();
  if (Array.isArray(value)) return value.map(wellFormed);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(filled(value)).map(([key, entry]) => [key, wellFormed(entry)]));
  return value;
};

// ---- Search --------------------------------------------------------------------------------------

export function openSearch(db) {
  const addId = db.prepare('INSERT INTO search_ids (id) VALUES (?) ON CONFLICT (id) DO UPDATE SET id = excluded.id RETURNING n');
  const findId = db.prepare('SELECT n FROM search_ids WHERE id = ?');
  const dropId = db.prepare('DELETE FROM search_ids WHERE n = ?');
  const readId = db.prepare('SELECT id FROM search_ids WHERE n = ?');
  /** Asked for thousands of rows at a time. @type {Map<number, string>} */
  const ids = new Map();
  const drop = db.prepare('DELETE FROM search WHERE rowid = ?');
  const add = db.prepare('INSERT INTO search (rowid, title, author, text, note) VALUES (?, ?, ?, ?, ?)');
  const find = db.prepare(`
    SELECT search_ids.id, snippet(search, -1, '', '', '…', 16) AS snippet FROM search JOIN search_ids ON search_ids.n = search.rowid
    WHERE search MATCH ? ORDER BY bm25(search, 8, 4, 1, 4), search.rowid LIMIT ?`);
  return {
    put(id, { title, author, text, note }) {
      const { n } = addId.get(id);
      drop.run(n);
      add.run(n, clean(title), clean(author), clean(text), clean(note));
    },
    remove(id) {
      const row = findId.get(id);
      if (!row) return;
      drop.run(row.n);
      dropId.run(row.n);
      ids.delete(Number(row.n));
    },
    /** The item of a row. @param {number} n */
    idOf(n) {
      if (!ids.has(n)) ids.set(n, String(readId.get(n)?.id ?? ''));
      return ids.get(n);
    },
    /** Every word must be there. The last one may be unfinished. Anything typed is safe. */
    find(text, limit) {
      const words = String(text).toWellFormed().normalize('NFC').match(/[\p{L}\p{N}\p{M}]+/gu)?.slice(0, 12) || [];
      if (!words.length) return [];
      return find.all(`${words.map((word) => `"${word}"`).join(' ')}*`, limit).map(({ id, snippet }) => ({ id, snippet }));
    },
  };
}

/** New words of the last moments may be missing among the other forms. The word itself is always looked up. */
const WORDS_FRESH_MS = 20_000;
/** More forms than this and the word is too short to mean something. */
const MAX_FORMS = 60;

/** Upper exclusive bound for an ASCII/Unicode prefix range scan on fts5vocab `term`. */
function nextPrefix(prefix) {
  if (!prefix) return null;
  const last = prefix.charCodeAt(prefix.length - 1);
  if (last === 0xffff) return null;
  return prefix.slice(0, -1) + String.fromCharCode(last + 1);
}

/**
 * Looks words up in a table of full text, with their other forms and with typing errors. See src/shared/find/engine.js.
 * Queries `fts5vocab` by prefix range on demand instead of loading the entire vocabulary into memory.
 * Nothing here knows who asks: only a door, or the feature that owns the table, may use it.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} table   An FTS5 table @param {Partial<Record<keyof typeof FIELDS, string>>} columns   Which column is which field
 */
export function openWords(db, table, columns) {
  const names = /** @type {(keyof typeof FIELDS)[]} */ (Object.keys(columns)).sort((a, b) => FIELDS[b] - FIELDS[a]);
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS temp.${table}_words USING fts5vocab(main, ${table}, 'row')`);
  const all = db.prepare(`SELECT term FROM temp.${table}_words`);
  const byRange = db.prepare(`SELECT term FROM temp.${table}_words WHERE term >= ? AND term < ?`);
  const byRangeLen = db.prepare(`SELECT term FROM temp.${table}_words WHERE term >= ? AND term < ? AND length(term) BETWEEN ? AND ?`);
  const changes = db.prepare('SELECT total_changes() AS n');
  const match = db.prepare(`SELECT rowid AS n FROM ${table} WHERE ${table} MATCH ?`);
  const quote = (word) => `"${word.replaceAll('"', '')}"`;
  const MAX_PREFIX_CACHE = 256;
  let cacheState = { count: -1, at: 0, prefixes: new Map(), unspaced: null };

  function freshCache() {
    const count = Number(changes.get().n);
    const at = performance.now();
    if (cacheState.count < 0 || (count !== cacheState.count && at - cacheState.at > WORDS_FRESH_MS)) {
      cacheState = { count, at, prefixes: new Map(), unspaced: null };
    }
    return cacheState;
  }

  function termsForPrefix(prefix) {
    const state = freshCache();
    const hit = state.prefixes.get(prefix);
    if (hit) {
      state.prefixes.delete(prefix);
      state.prefixes.set(prefix, hit);
      return hit;
    }
    const hi = nextPrefix(prefix);
    const list = hi
      ? byRange.all(prefix, hi).map(({ term }) => String(term))
      : all.all().map(({ term }) => String(term)).filter((t) => t.startsWith(prefix));
    if (state.prefixes.size >= MAX_PREFIX_CACHE) state.prefixes.delete(state.prefixes.keys().next().value);
    state.prefixes.set(prefix, list);
    return list;
  }

  function unspacedTerms() {
    const state = freshCache();
    if (!state.unspaced) {
      state.unspaced = all.all().map(({ term }) => String(term)).filter((term) => UNSPACED_RE.test(term));
    }
    return state.unspaced;
  }

  function formsOf(word) {
    if (UNSPACED_RE.test(word)) {
      return unspacedTerms().filter((other) => other !== word && other.includes(word));
    }
    if (word.length < 3) return [];
    return termsForPrefix(word.slice(0, 3)).filter((other) => other !== word && isForm(word, other));
  }

  function nearOf(word) {
    if (word.length < 4 || /\p{N}/u.test(word)) return [];
    const most = word.length < 8 ? 1 : 2;
    const minLen = Math.max(4, word.length - most);
    const maxLen = word.length + most;
    const prefixes = word.length >= 2 && word[1] !== word[0] ? [word[0], word[1] + word[0]] : [word[0]];
    const out = [];
    for (const prefix of prefixes) {
      const hi = nextPrefix(prefix);
      const rows = hi
        ? byRangeLen.all(prefix, hi, minLen, maxLen)
        : all.all().filter(({ term }) => String(term).length >= minLen && String(term).length <= maxLen);
      for (const { term } of rows) {
        const other = String(term);
        if (isNear(word, other)) {
          out.push(other);
          if (out.length >= MAX_FORMS) return out;
        }
      }
    }
    return out;
  }

  return {
    /** Prefix range queries are instant on demand, so warming needs no full vocabulary scan. */
    warm: () => {},
    /** Whether a person or a source has this name. @param {string} word */
    isName: (word) => Boolean(columns.author && match.get(`${columns.author} : ${quote(word)}`)),
    /** @param {string} word @param {boolean} isLast @returns {Map<number, number>}   Row -> how much it says */
    lookup(word, isLast) {
      const found = new Map();
      const add = (terms, quality) => {
        if (!terms.length) return;
        for (const name of names) for (const { n } of match.all(`${columns[name]} : (${terms.join(' OR ')})`)) keepBest(found, Number(n), FIELDS[name] * quality);
      };
      const forms = formsOf(word).slice(0, MAX_FORMS);
      add([quote(word)], QUALITY.exact);
      add(forms.map(quote), QUALITY.form);
      if (isLast || word.length >= 4) {
        const seen = new Set([word, ...forms]);
        if (word.length >= 3 && !UNSPACED_RE.test(word)) {
          const extras = termsForPrefix(word).filter((term) => !seen.has(term)).slice(0, MAX_FORMS);
          add(extras.map(quote), isLast ? QUALITY.form : QUALITY.start);
        } else {
          add([`${quote(word)} *`], isLast ? QUALITY.form : QUALITY.start);
        }
      }
      if (!found.size) add(nearOf(word).slice(0, MAX_FORMS).map(quote), QUALITY.near);
      return found;
    },
  };
}

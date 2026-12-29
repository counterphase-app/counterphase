/**
 * Going back to a backup, with a look at what is inside first.
 *
 * Some things stay as they are now, whatever the backup says: what the person deleted or made private since, their
 * accounts, their AI and its limits, the iPhone, and the list of what changed. The strictest choice about privacy wins.
 *
 * Nothing is written over. The files in use are set aside, and come back when the server can't start with the others or
 * was stopped halfway. See `putBack`.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { openBasis } from '../../based-on.mjs';
import { ACCOUNTS_FILE } from '../../account-book.mjs';
import { describeRule } from '../../../src/shared/moreLess/match.js';
import { BACKUP_FILE, DATABASE_FILE, emptyLog, extractBackupDatabase, forgetLearning, inTransaction, listOfSource, openCopy, openDatabaseForReading, openSearch, openTable } from '../../database.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { isPublicSource } from '../../privacy.mjs';
import { JsonFile } from '../../storage.mjs';
import { pickDays } from '../ai/meter.mjs';
import { mergeMarks } from '../reading/marks.mjs';
import { copyAttachments, copySettings, isCopied } from './backups.mjs';
import { openDeleted, sourceMark } from './tables.mjs';
import { keepMailNow } from '../mail/restore.mjs';
import { mergeWork, shownWork } from '../work/restore.mjs';
import { mergeMessages, shownMessages } from '../messages/restore.mjs';
import { mergeNotifications } from '../messages/notifications.mjs';

/**
 * What a restore does with each table: all of it from the `backup`, all of it as it is `now`, or a `merge` of both, below.
 * A test fails when a table is missing here, so that whoever adds one thinks about it. What the person can delete in a
 * table from the backup needs a line in `deleted`, or it would come back.
 */
export const ON_RESTORE = Object.freeze({
  items: 'backup', states: 'backup', brief_added: 'backup', feeds: 'backup', ai_results: 'backup', search: 'backup', search_ids: 'backup',
  notes: 'merge', based_on: 'merge', choices: 'merge', history: 'merge', deleted: 'merge', gone: 'merge', ai_signals: 'merge', ai_state: 'merge', meta: 'merge',
  rules: 'merge', rule_verdicts: 'backup',
  reminders: 'merge',
  work: 'merge',
  messages: 'merge',
  notifications: 'merge',
  agent_events: 'now',
  ask_conversations: 'merge',
  changes: 'now', rule_changes: 'now',
  // The first two are calculated. The third is what the person corrected in them, which a backup knows less about.
  taste_things: 'now', taste_links: 'now', taste_choices: 'now',
  // Local labels and the person's explicit label rules stay as they are now, so revoked or cleared labels never come back.
  local_labels: 'now', label_rules: 'now', label_priorities: 'now',
  // What the calendars said last, and changes that are still on their way: an older one must not be sent again.
  calendars: 'now', calendar_objects: 'now', calendar_changes: 'now',
  mail_folders: 'now', mail_messages: 'now', mail_threads: 'now', mail_sent_recipients: 'now', mail_search: 'now', mail_read_later: 'now', mail_made: 'now', mail_changes: 'now', mail_follow_ups: 'now', mail_later: 'merge', mail_outgoing: 'merge',
  // What the person did with parcels (renamed, hidden, marked delivered) stays as it is now, so a hidden parcel never comes back.
  tracker_state: 'now',
  // Of accounts and sources that were removed. A backup from before still has the items, and those do not come back.
  kept_own: 'now',
  // An older backup must never give back used requests.
  ai_attempts: 'now', ai_attempt_days: 'now',
});
const SOURCES_FILE = path.join('modules', 'sources.json');
const READING_FILE = path.join('modules', 'reading.json');
const PROGRESS_FILE = path.join('modules', 'progress.json');
const WORK_FILE = path.join('modules', 'work.json');
const MESSAGES_FILE = path.join('modules', 'messages.json');
/** Also what is used up, and what waits: going back must not spend it again. */
const AI_CHOICES = ['ai', 'aiFor', 'aiBackup', 'aiBudget'];
const IS_PERSON = ['person', 'ask'];
const MAX_TITLES = 5;

const readJson = async (file) => fs.readFile(file, 'utf8').then((text) => JSON.parse(text), () => null);
const hasTable = (db, table) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
const tableColumns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map(({ name }) => name);
const rowsOf = (db, table) => (hasTable(db, table) ? db.prepare(`SELECT * FROM ${table}`).all() : []);

/** What was deleted on purpose after the backup was made: the backup does not know about it yet. Not by the time, because a clock can be wrong. */
function deletedSince(now, then) {
  const known = new Set(then.map(({ kind, id, at }) => `${kind} ${id} ${at}`));
  const since = now.filter(({ kind, id, at }) => !known.has(`${kind} ${id} ${at}`));
  const has = (kind, id) => since.some((one) => one.kind === kind && one.id === id);
  return { note: (id) => has('note', id), source: (id) => has('source', sourceMark(id)), rule: (id) => has('rule', id), reminder: (id) => has('reminder', id), work: (id) => has('work', id), message: (id) => has('message', id), highlight: (id) => has('highlight', id), conversation: (id) => has('conversation', id), history: has('history', 'all'), learning: since.filter(({ kind }) => kind === 'learning').map(({ id }) => id) };
}

/** Notes that an agent deleted come back. @returns {Map<string, any>} By the id of the note, its row in “Recently changed” */
const deletedByAgents = (changes) => new Map(changes.filter(({ by, deletedNote, undone }) => deletedNote && !undone && !IS_PERSON.includes(by)).map((row) => [row.deletedNote.id, row]));
const readChanges = (db) => rowsOf(db, 'changes').map(({ n, at, data }) => ({ n, at, ...JSON.parse(data) }));

/** Without what an agent only suggested. @returns {Map<string, any>} */
const readRules = (db) => new Map([...openTable(db, 'rules').read()].filter(([, { what }]) => what));

/** Without what an agent only suggested, and what is done. @returns {Map<string, any>} */
const readReminders = (db) => new Map([...openTable(db, 'reminders').read()].filter(([, { title, doneAt }]) => title && !doneAt));

/** The sources of a folder: those chosen in setup, and those from the page. */
async function readSources(dir) {
  const config = await readJson(path.join(dir, 'config.json'));
  const own = await readJson(path.join(dir, SOURCES_FILE));
  const removed = own?.removedFeeds || [];
  return [...new Map([...(config?.feeds || []).filter(({ url }) => !removed.includes(url)), ...(own?.feeds || []), ...(own?.accounts || [])].map((one) => [one.url || one.id, one.title])).entries()];
}

/** @returns {Promise<Map<string, any>>} */
const readHighlights = async (dir) => new Map(((await readJson(path.join(dir, READING_FILE)))?.highlights || []).map((one) => [one.id, one]));
const shorten = (text) => (text.length > 60 ? `${text.slice(0, 60).trimEnd()}…` : text);

/**
 * What is in a backup, and what would go when it takes the place of what is here.
 * @param {{ dataDir: string, backup: import('./backups.mjs').Backup }} options
 */
export async function look({ dataDir, backup }) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-look-'));
  let then;
  let now;
  try {
    await extractBackupDatabase(backup.dir, path.join(scratch, DATABASE_FILE));
    then = openCopy(scratch);
    now = await openDatabaseForReading(dataDir);
    const since = deletedSince(openDeleted(now).all(), openDeleted(then).all());
    const back = deletedByAgents(readChanges(now));
    const isOut = (id) => since.note(id) && !back.has(id);
    const savedOf = (db) => new Map([...db.prepare('SELECT id, title FROM items WHERE id IN (SELECT id FROM states WHERE saved = 1)').all(), ...db.prepare('SELECT id, title FROM notes WHERE saved = 1').all()].map(({ id, title }) => [id, title]));
    const notes = { now: openTable(now, 'notes').read(), then: openTable(then, 'notes').read() };
    const saved = { now: savedOf(now), then: savedOf(then) };
    const rules = { now: readRules(now), then: readRules(then) };
    const reminders = { now: readReminders(now), then: readReminders(then) };
    const work = { now: shownWork(openTable(now, 'work').read()), then: shownWork(openTable(then, 'work').read()) };
    const messages = { now: shownMessages(openTable(now, 'messages').read()), then: shownMessages(openTable(then, 'messages').read()) };
    const sources = { now: await readSources(dataDir), then: await readSources(backup.dir) };
    const highlights = { now: await readHighlights(dataDir), then: await readHighlights(backup.dir) };
    const count = (db, sql) => Number(db.prepare(sql).get().n);
    const some = (titles) => ({ count: titles.length, titles: titles.slice(0, MAX_TITLES) });
    const isChanged = ([id, note]) => notes.then.has(id) && ['title', 'body', 'userNote'].some((field) => (notes.then.get(id)[field] || '') !== (note[field] || ''));
    const { dir: _dir, ...about } = backup;
    return {
      backup: about,
      holds: {
        saved: saved.then.size, notes: [...notes.then.keys()].filter((id) => !isOut(id)).length,
        highlights: [...highlights.then.keys()].filter((id) => !since.highlight(id)).length,
        sources: sources.then.filter(([id]) => !since.source(id)).length, rules: [...rules.then.keys()].filter((id) => !since.rule(id)).length,
        reminders: [...reminders.then.keys()].filter((id) => !since.reminder(id)).length, work: [...work.then.keys()].filter((id) => !since.work(id)).length, messages: [...messages.then.keys()].filter((id) => !since.message(id)).length, opened: since.history ? 0 : count(then, 'SELECT COUNT(*) AS n FROM history'),
      },
      goes: {
        notes: some([...notes.now].filter(([id]) => !notes.then.has(id)).map(([, { title }]) => title)),
        changedNotes: some([...notes.now].filter(isChanged).map(([, { title }]) => title)),
        saved: some([...saved.now].filter(([id]) => !saved.then.has(id)).map(([, title]) => title)),
        rules: some([...rules.now].filter(([id]) => !rules.then.has(id)).map(([, rule]) => describeRule(rule))),
        reminders: some([...reminders.now].filter(([id]) => !reminders.then.has(id)).map(([, { title }]) => title)),
        work: some([...work.now].filter(([id]) => !work.then.has(id)).map(([, { title }]) => title)),
        messages: some([...messages.now].filter(([id]) => !messages.then.has(id)).map(([, { title }]) => title)),
        highlights: some([...highlights.now].filter(([id]) => !highlights.then.has(id)).map(([, { quote }]) => shorten(quote))),
        changedHighlights: some([...highlights.now].filter(([id, { note }]) => highlights.then.has(id) && highlights.then.get(id).note !== note).map(([, { quote }]) => shorten(quote))),
        sources: some(sources.now.filter(([id]) => !sources.then.some(([other]) => other === id)).map(([, title]) => title)),
      },
      staysDeleted: { notes: [...notes.then.keys()].filter(isOut).length, rules: [...rules.then.keys()].filter(since.rule).length, reminders: [...reminders.then.keys()].filter(since.reminder).length, work: [...work.then.keys()].filter(since.work).length, messages: [...messages.then.keys()].filter(since.message).length, highlights: [...highlights.then.keys()].filter(since.highlight).length, sources: sources.then.filter(([id]) => since.source(id)).length },
    };
  } finally {
    then?.close();
    now?.close();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

// ---- Both together -------------------------------------------------------------------------------

/** @param {any} then   The database that is going to be used @param {any} now   The one in use until now */
function merge(then, now, { at, accounts }) {
  const since = deletedSince(openDeleted(now).all(), openDeleted(then).all());
  const changes = readChanges(now);
  const back = deletedByAgents(changes);
  const isOut = (id) => since.note(id) && !back.has(id);
  const colsCache = new Map();
  const colsOf = (table) => {
    if (!colsCache.has(table)) colsCache.set(table, new Set(tableColumns(then, table)));
    return colsCache.get(table);
  };
  const replace = (table, rows) => {
    if (!hasTable(then, table)) return;
    const allowed = colsOf(table);
    for (const row of rows) {
      const columns = Object.keys(row).filter((col) => allowed.has(col));
      if (!columns.length) continue;
      then.prepare(`INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...columns.map((col) => row[col]));
    }
  };
  const isOutAccount = (source) => /^(?:mail|calendar):[0-9a-f]{12}$/.test(source) && !accounts.includes(source);

  forgetItems(then, openTable(then, 'notes').read().keys().filter(isOut));
  for (const { source } of then.prepare("SELECT DISTINCT source FROM items WHERE source LIKE 'source:%'").all()) {
    const id = source.slice('source:'.length);
    if (!since.source(id) && !isOutAccount(id)) continue;
    forgetItems(then, listOfSource(then, id));
    then.prepare("DELETE FROM history WHERE data ->> '$.sourceId' = ?").run(id);
    openTable(then, 'feeds').remove(id);
  }
  // Feeds have their address as the source. An item that another feed lists too stays, as it did here.
  for (const { source } of then.prepare("SELECT DISTINCT source FROM items WHERE source NOT LIKE 'source:%'").all()) {
    if (!since.source(source)) continue;
    forgetItems(then, then.prepare("SELECT id FROM items WHERE source = ? AND coalesce(json_array_length(more, '$.alsoIn'), 0) = 0").all(source).map(({ id }) => id));
    then.prepare("DELETE FROM history WHERE data ->> '$.feedUrl' = ? AND id NOT IN (SELECT id FROM items)").run(source);
    openTable(then, 'feeds').remove(source);
  }

  if (since.history) then.exec('DELETE FROM history; DELETE FROM states WHERE id NOT IN (SELECT id FROM items);');
  replace('history', rowsOf(now, 'history'));
  replace('gone', rowsOf(now, 'gone'));
  then.exec('DELETE FROM changes');
  replace('changes', changes.map(({ n, at: when, ...row }) => ({ n, at: when, data: JSON.stringify(back.has(row.deletedNote?.id) && back.get(row.deletedNote.id).n === n ? { ...row, undone: at } : row) })));
  replace('deleted', rowsOf(now, 'deleted').filter(({ kind, id }) => !(kind === 'note' && back.has(id))));
  // Also into a copy of an older version, which leaves the table alone.
  if (hasTable(now, 'kept_own')) {
    then.exec('CREATE TABLE IF NOT EXISTS kept_own (id TEXT PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID; DELETE FROM kept_own;');
    replace('kept_own', rowsOf(now, 'kept_own'));
  }
  mergeChoices(then, now);
  if (hasTable(then, 'rules') && hasTable(now, 'rules')) mergeRules(then, now, since);
  if (hasTable(then, 'reminders') && hasTable(now, 'reminders')) mergeReminders(then, now, since);
  if (hasTable(then, 'work') && hasTable(now, 'work')) mergeWork(openTable(then, 'work'), openTable(now, 'work').read(), since.work);
  if (hasTable(then, 'messages') && hasTable(now, 'messages')) mergeMessages(openTable(then, 'messages'), openTable(now, 'messages').read(), since.message, at);
  if (hasTable(then, 'notifications') && hasTable(now, 'notifications')) mergeNotifications(openTable(then, 'notifications'), openTable(now, 'notifications').read());
  if (hasTable(then, 'ask_conversations') && hasTable(now, 'ask_conversations')) mergeConversations(then, now, since);
  for (const table of ['calendars', 'calendar_objects', 'calendar_changes', 'agent_events', 'taste_things', 'taste_links', 'taste_choices', 'local_labels', 'label_rules', 'label_priorities']) {
    if (!hasTable(then, table)) continue;
    then.exec(`DELETE FROM ${table}`);
    replace(table, rowsOf(now, table));
  }
  if (hasTable(then, 'mail_messages')) keepMailNow(then, now, isOutAccount);
  // A note can say less about this than it does now, when what it was made from is gone from the backup.
  replace('based_on', rowsOf(now, 'based_on').filter(({ type }) => ['note', 'event'].includes(type)));
  const basis = openBasis(then);
  for (const id of basis.list('highlight').keys()) if (since.highlight(id)) basis.set('highlight', id, []);
  forgetLearning(then, since.learning);
  keepLimits(then, now);
  replace('meta', rowsOf(now, 'meta').filter(({ key }) => ['clean_up', 'here', 'erase', 'removed_at'].includes(key)));
}

/** @param {Iterable<string>} ids   Of items and notes */
function forgetItems(db, ids) {
  const search = openSearch(db);
  const basis = openBasis(db);
  for (const id of [...ids]) {
    for (const table of ['items', 'states', 'notes', 'brief_added', 'ai_results', 'ai_signals']) openTable(db, table).remove(id);
    search.remove(id);
    basis.forgetClosed(id);
  }
}

/** Private in one of the two is private. */
function mergeChoices(then, now) {
  const read = (db) => new Map(rowsOf(db, 'choices').map(({ kind, id, data }) => [`${kind} ${id}`, { kind, id, value: JSON.parse(data) }]));
  const ours = read(now);
  const theirs = read(then);
  const put = then.prepare('INSERT OR REPLACE INTO choices (kind, id, data) VALUES (?, ?, ?)');
  for (const { kind, id, value } of ours.values()) {
    const other = theirs.get(`${kind} ${id}`)?.value;
    if (kind === 'modules' && other) continue;
    if (kind === 'account' && other && other.ai !== 'agent') continue;
    if (kind === 'left' && other?.by && !value.by) continue;
    put.run(kind, id, JSON.stringify(value));
  }
  const close = then.prepare("DELETE FROM choices WHERE kind = 'account' AND id = ?");
  for (const { kind, id, value } of theirs.values()) if (kind === 'account' && value.ai === 'agent' && !isPublicSource(id) && ours.get(`account ${id}`)?.value.ai !== 'agent') close.run(id);
}

/** What an agent suggested stays as it is now, also that the person declined it, and so does what Undo can take back. */
function mergeRules(then, now, since) {
  const rules = openTable(then, 'rules');
  for (const [id, rule] of rules.read()) if (!rule.what || since.rule(id)) rules.remove(id);
  for (const [id, record] of openTable(now, 'rules').read()) if (!record.what) rules.put(id, record);
  then.exec('DELETE FROM rule_changes');
  for (const [id, change] of openTable(now, 'rule_changes').read()) openTable(then, 'rule_changes').put(id, change);
}

/** What an agent suggested, and the answer, stay as they are now. */
function mergeReminders(then, now, since) {
  const reminders = openTable(then, 'reminders');
  for (const [id, one] of reminders.read()) if (!one.title || since.reminder(id)) reminders.remove(id);
  for (const [id, one] of openTable(now, 'reminders').read()) if (!one.title) reminders.put(id, one);
}

/** Both, and of two that are the same the one of now. Ask itself leaves out those about something private when it starts. */
function mergeConversations(then, now, since) {
  const table = openTable(then, 'ask_conversations');
  for (const [id, { refs = [] }] of table.read()) if (since.conversation(id) || refs.some(since.note)) table.remove(id);
  for (const [id, one] of openTable(now, 'ask_conversations').read()) table.put(id, one);
  const basis = openBasis(then);
  for (const id of basis.list('conversation').keys()) basis.set('conversation', id, []);
  for (const [id, { refs = [] }] of table.read()) basis.set('conversation', id, refs);
}

/** Whether and how much an AI reads, and what it used today. Going back must not spend it again. */
function keepLimits(then, now) {
  const [ours, theirs] = [now, then].map((db) => openTable(db, 'ai_state').read());
  for (const day of Object.keys(pickDays(Object.fromEntries(theirs)))) openTable(then, 'ai_state').remove(day);
  for (const [day, used] of Object.entries(pickDays(Object.fromEntries(ours)))) openTable(then, 'ai_state').put(day, used);
  if (!ours.has('settings') || !theirs.has('settings')) return;
  const { usage, pauses, windows, untaught } = ours.get('progress') || {};
  openTable(then, 'ai_state').put('settings', ours.get('settings'));
  openTable(then, 'ai_state').put('progress', { ...theirs.get('progress'), usage, pauses, windows, untaught });
}

/** @param {string} dir   The folder that is going to be used @param {string} dataDir */
async function mergeSettings(dir, dataDir, since) {
  const write = (name, value) => new JsonFile(path.join(dir, name)).write(value);
  const config = await readJson(path.join(dir, 'config.json'));
  const ours = await readJson(path.join(dataDir, 'config.json'));
  // The key of an AI belongs to the one that is used now, and none that the person took away may read again.
  if (config && ours) await write('config.json', { ...config, ...Object.fromEntries([...AI_CHOICES, 'accounts'].map((name) => [name, ours[name]])) });
  const marks = { then: await readJson(path.join(dir, READING_FILE)), now: await readJson(path.join(dataDir, READING_FILE)) };
  if (marks.then || marks.now) await write(READING_FILE, mergeMarks(marks.then, marks.now, since));
  // Projects stay private if either the backup or the current state keeps them private.
  const progThen = await readJson(path.join(dir, PROGRESS_FILE));
  const progNow = await readJson(path.join(dataDir, PROGRESS_FILE));
  if (progThen) await write(PROGRESS_FILE, { ...progThen, shareWithAgent: Boolean(progThen.shareWithAgent && progNow?.shareWithAgent) });
  const work = { then: await readJson(path.join(dir, WORK_FILE)), now: await readJson(path.join(dataDir, WORK_FILE)) };
  // What an agent may do, and which list is read, stay as the person has them now.
  const { file, closed, listAgent, salt } = work.now || {};
  if (work.then) await write(WORK_FILE, { ...work.then, file, closed, listAgent, salt, isOn: Boolean(work.then.isOn && work.now?.isOn), isShared: Boolean(work.then.isShared && work.now?.isShared) });
  // Message notice and urgent preferences keep any stricter current choices, even if the backup predates them.
  const msgThen = await readJson(path.join(dir, MESSAGES_FILE));
  const msgNow = await readJson(path.join(dataDir, MESSAGES_FILE));
  if (msgThen || msgNow) {
    const noUrgent = [...new Set([...(msgThen?.noUrgent || []), ...(msgNow?.noUrgent || [])])];
    const notices = msgNow?.notices || msgThen?.notices;
    await write(MESSAGES_FILE, { ...(msgThen || {}), noUrgent, ...(notices ? { notices } : {}) });
  }
  const sources = await readJson(path.join(dir, SOURCES_FILE));
  const { positions = {}, positionsAt = {} } = (await readJson(path.join(dataDir, SOURCES_FILE))) || {};
  const gone = (config?.feeds || []).map(({ url }) => url).filter(since.source);
  if (!sources && !gone.length) return;
  await write(SOURCES_FILE, {
    ...sources, feeds: (sources?.feeds || []).filter(({ url }) => !since.source(url)), accounts: (sources?.accounts || []).filter(({ id }) => !since.source(id)),
    removedFeeds: [...new Set([...(sources?.removedFeeds || []), ...gone])], positions: since.history ? positions : { ...sources?.positions, ...positions },
    positionsAt: since.history ? positionsAt : { ...sources?.positionsAt, ...positionsAt },
  });
}

// ---- In its place --------------------------------------------------------------------------------

const places = (dataDir) => {
  const root = path.join(dataDir, 'backups', 'daily');
  return { ready: path.join(root, '.ready'), aside: path.join(root, '.aside'), old: path.join(root, '.old') };
};
/** The files that a restore replaces. Everything else in the folder stays where it is. */
async function listReplaced(dir) {
  const isData = (name) => name.startsWith(DATABASE_FILE) && !name.includes('.unreadable-');
  const names = await fs.readdir(dir).catch(() => []);
  const modules = await fs.readdir(path.join(dir, 'modules')).catch(() => []);
  return [...names.filter((name) => isData(name) || [BACKUP_FILE, 'items.json', 'state.json', 'config.json'].includes(name)), ...modules.filter(isCopied).map((name) => path.join('modules', name))];
}
async function move(from, to) {
  await fs.mkdir(path.join(to, 'modules'), { recursive: true, mode: 0o700 });
  for (const name of await listReplaced(from)) await fs.rename(path.join(from, name), path.join(to, name));
}

/**
 * Call it while no server uses the folder. It can fail without harm: then everything is as it was.
 * @param {{ dataDir: string, backup: import('./backups.mjs').Backup, at: number, preserveVersion?: boolean }} options
 */
export async function putInPlace({ dataDir, backup, at, preserveVersion = false }) {
  const { ready, aside } = places(dataDir);
  await fs.rm(ready, { recursive: true, force: true });
  try {
    await fs.mkdir(ready, { recursive: true, mode: 0o700 });
    await extractBackupDatabase(backup.dir, path.join(ready, DATABASE_FILE));
    await copySettings(backup.dir, ready);
    await copyAttachments(backup.dir, dataDir);
    const now = await openDatabaseForReading(dataDir);
    const then = openCopy(ready, { migrate: !preserveVersion });
    let since;
    try {
      since = deletedSince(openDeleted(now).all(), openDeleted(then).all());
      const book = await readJson(path.join(dataDir, 'modules', ACCOUNTS_FILE));
      const accounts = (book?.accounts || []).map(({ id, type }) => `${type}:${id}`);
      inTransaction(then, () => merge(then, now, { at, accounts }));
      emptyLog(then);
    } finally {
      then.close();
      now.close();
    }
    await mergeSettings(ready, dataDir, since);
    await move(dataDir, aside);
    await move(ready, dataDir);
  } catch (err) {
    await putBack(dataDir);
    throw err instanceof CounterphaseError ? err : new CounterphaseError('The backup could not be put in place. Check disk space and permissions.', 'storage_write');
  } finally {
    await fs.rm(ready, { recursive: true, force: true });
  }
}

/** What was set aside is used again. Also at the start, when a restore was cut off. @param {string} dataDir */
export async function putBack(dataDir) {
  const { aside } = places(dataDir);
  const names = await listReplaced(aside);
  if (!names.length) return void (await fs.rm(aside, { recursive: true, force: true }));
  // The log of one database must never be read with another.
  if (names.includes(DATABASE_FILE)) for (const end of ['-wal', '-shm']) await fs.rm(path.join(dataDir, DATABASE_FILE + end), { force: true });
  // The database last: while it is here, this is not finished.
  names.sort((a, b) => Number(a === DATABASE_FILE) - Number(b === DATABASE_FILE));
  for (const name of names) await fs.rename(path.join(aside, name), path.join(dataDir, name));
  await fs.rm(aside, { recursive: true, force: true });
}

/** It works, so what was set aside can go. There is a backup of it. @param {string} dataDir */
export async function finish(dataDir) {
  const { aside, old } = places(dataDir);
  await fs.rm(old, { recursive: true, force: true });
  await fs.rename(aside, old).catch((err) => {
    if (err.code !== 'ENOENT') throw err;
  });
  await fs.rm(old, { recursive: true, force: true });
}

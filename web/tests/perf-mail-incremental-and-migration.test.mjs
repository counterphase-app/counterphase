// Fix 1: Schema v2 -> v3 migration takes a pre-migration backup and backfills mail_sent_recipients;
// mail_changes / mark / settle update light/byId/conversations incrementally without rebuilding or rescanning correspondents.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

import { BACKUP_FILE, DATABASE_FILE, openDatabase, SCHEMA_VERSION } from '../server/database.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { MAIL_TABLES } from '../server/modules/mail/table.mjs';

function makeMailData({ id, subject, from, to = [], cc = [], messageId = `<${id}@mail.example>` }) {
  return {
    externalId: `ext-${id}`,
    title: subject,
    author: `${from.name} <${from.address}>`,
    from,
    to,
    cc,
    excerpt: `Body of ${subject}`,
    text: `Body of ${subject}`,
    messageId,
    files: [],
  };
}

test('old user_version 2 profile is backed up before upgrading to v3 and backfills mail_sent_recipients', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-v2-mig-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const dbFile = path.join(dataDir, DATABASE_FILE);
  const backupFile = path.join(dataDir, BACKUP_FILE);

  // Create a genuine user_version = 2 database WITHOUT mail_sent_recipients.
  const legacy = new DatabaseSync(dbFile);
  legacy.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
    CREATE TABLE items (
      id TEXT PRIMARY KEY, source TEXT NOT NULL, kind TEXT, title TEXT NOT NULL, author TEXT, url TEXT, excerpt TEXT, body TEXT,
      published_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, more TEXT NOT NULL
    );
    CREATE TABLE states (
      id TEXT PRIMARY KEY, status TEXT, saved INTEGER, pinned INTEGER, read INTEGER, saved_bucket TEXT, note TEXT, updated_at INTEGER,
      by_agent TEXT, section_choice TEXT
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
    CREATE TABLE mail_folders (
      source TEXT NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, uid_validity TEXT, checked_at INTEGER, PRIMARY KEY (source, path)
    ) WITHOUT ROWID;
    CREATE TABLE mail_messages (
      n INTEGER PRIMARY KEY, source TEXT NOT NULL, folder TEXT NOT NULL, uid INTEGER NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL,
      seen INTEGER NOT NULL, answered INTEGER NOT NULL, thread TEXT NOT NULL, data TEXT NOT NULL, UNIQUE (source, folder, uid)
    );
    CREATE INDEX mail_messages_id ON mail_messages (id);
    INSERT INTO mail_folders (source, path, name, role) VALUES ('mail:aaa111222333', 'INBOX', 'Inbox', 'inbox');
    INSERT INTO mail_folders (source, path, name, role) VALUES ('mail:aaa111222333', 'Sent', 'Sent', 'sent');
    INSERT INTO mail_folders (source, path, name, role) VALUES ('mail:aaa111222333', 'Archive', 'Archive', 'archive');
  `);
  const sentData = makeMailData({
    id: 'sent-1',
    subject: 'Project kickoff',
    from: { name: 'Alex Reader', address: 'alex@user.example' },
    to: [{ name: 'Clara Lind', address: 'Clara@Northbank.Example' }],
    cc: [{ name: 'Tomas Wren', address: 'tomas@wrenfield.example' }],
  });
  const inboxData = makeMailData({
    id: 'inbox-1',
    subject: 'Hello',
    from: { name: 'Nadia Corwell', address: 'nadia@corwell.example' },
    to: [{ name: 'Alex Reader', address: 'alex@user.example' }],
  });
  legacy.prepare('INSERT INTO mail_messages (source, folder, uid, id, at, seen, answered, thread, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('mail:aaa111222333', 'Sent', 1, 'src-000000000000000000000001', 1_700_000_000_000, 1, 0, 't1', JSON.stringify(sentData));
  legacy.prepare('INSERT INTO mail_messages (source, folder, uid, id, at, seen, answered, thread, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('mail:aaa111222333', 'INBOX', 2, 'src-000000000000000000000002', 1_700_000_010_000, 0, 0, 't2', JSON.stringify(inboxData));
  legacy.exec('PRAGMA user_version = 2;');
  legacy.close();

  // Open through the real feed store -> must back up v2 first, then migrate to v3 and backfill sent recipients.
  const store = await openFeedStore({ dataDir });
  t.after(() => store.close());

  const mainDb = new DatabaseSync(dbFile, { readOnly: true });
  const bakDb = new DatabaseSync(backupFile, { readOnly: true });
  try {
    assert.equal(mainDb.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION, 'main DB upgraded to the newest version');
    assert.equal(bakDb.prepare('PRAGMA user_version').get().user_version, 2, 'pre-migration backup kept at v2');
    assert.equal(bakDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mail_sent_recipients'").get(), undefined, 'backup predates v3 table');
    assert.equal(bakDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mail_threads'").get(), undefined, 'backup predates v4 table');
    assert.ok(mainDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mail_threads'").get(), 'v4 mail_threads table exists');
    assert.ok(mainDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'mail_messages_folder_at'").get(), 'v4 covering folder index exists');
    assert.ok(mainDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'mail_made_with_from'").get(), 'v5 partial index on mail_made exists');
    const hasNoteTime = (db) => db.prepare('PRAGMA table_info(states)').all().some(({ name }) => name === 'note_updated_at');
    assert.deepEqual([hasNoteTime(mainDb), hasNoteTime(bakDb)], [true, false], 'v6 time of a note exists, and the backup predates it');
  } finally {
    mainDb.close();
    bakDb.close();
  }

  assert.deepEqual([...store.mail.correspondents()].sort(), ['clara@northbank.example', 'tomas@wrenfield.example']);
  assert.equal(store.mail.nameOf('alex@user.example'), 'Alex Reader');
  assert.equal(store.mail.lightById('src-000000000000000000000002')?.[0]?.role, 'inbox');
  assert.equal(store.mail.sortCounts().lightSorts, 0, 'targeted v4 lookup does not load table.all()');
});

test('archiving, marking and settling inbox mail updates caches incrementally with zero full rebuilds and keeps correspondents cached', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-mail-inc-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const store = await openFeedStore({ dataDir });
  t.after(() => store.close());

  const { mail } = store;
  const source = 'mail:bbb111222333';
  mail.saveFolders(source, [
    { path: 'INBOX', name: 'Inbox', role: 'inbox' },
    { path: 'Archive', name: 'Archive', role: 'archive' },
    { path: 'Sent', name: 'Sent', role: 'sent' },
  ]);
  mail.add(source, 'INBOX', [
    {
      uid: 10, id: 'src-000000000000000000000010', at: 1_700_000_010_000, isSeen: false, isAnswered: false, thread: ['th-1'],
      data: makeMailData({ id: '10', subject: 'First', from: { name: 'Clara', address: 'clara@northbank.example' }, to: [{ name: 'Alex', address: 'alex@user.example' }] }),
    },
    {
      uid: 11, id: 'src-000000000000000000000011', at: 1_700_000_020_000, isSeen: false, isAnswered: false, thread: ['th-1'],
      data: makeMailData({ id: '11', subject: 'Re: First', from: { name: 'Clara', address: 'clara@northbank.example' }, to: [{ name: 'Alex', address: 'alex@user.example' }] }),
    },
  ]);
  mail.add(source, 'Sent', [
    {
      uid: 20, id: 'src-000000000000000000000020', at: 1_700_000_015_000, isSeen: true, isAnswered: false, thread: ['th-2'],
      data: makeMailData({ id: '20', subject: 'Sent note', from: { name: 'Alex Reader', address: 'alex@user.example' }, to: [{ name: 'Bram', address: 'bram@harbour.example' }] }),
    },
  ]);

  // Warm all caches once.
  const corrBefore = mail.correspondents();
  assert.deepEqual([...corrBefore], ['bram@harbour.example']);
  assert.equal(mail.all().length, 3);
  assert.equal(mail.byId().get('src-000000000000000000000011')[0].role, 'inbox');
  assert.equal(mail.conversations().get('src-000000000000000000000010').length, 2);
  assert.equal(mail.sortCounts().lightSorts, 1);

  const row11 = mail.byId().get('src-000000000000000000000011')[0];
  // 1. Archive via mail_changes -> updates light/byId/conversations incrementally, ZERO new lightSorts, SAME correspondents Set!
  const [change] = mail.changes.add([{
    source, at: 1_700_000_030_000, kind: 'archive', title: 'Re: First', count: 1, account: 'Home',
    from: { path: 'INBOX', name: 'Inbox', role: 'inbox' },
    to: { path: 'Archive', name: 'Archive', role: 'archive' },
    mails: [{ n: row11.n, id: row11.id, at: row11.at, externalId: 'ext-11', messageId: '<11@mail.example>' }],
  }]);
  assert.equal(mail.sortCounts().lightSorts, 1, 'no light rebuild on archive');
  assert.equal(mail.correspondents(), corrBefore, 'correspondents Set stays cached on archive');
  assert.equal(mail.byId().get(row11.id)[0].role, 'archive');
  assert.equal(mail.all().find((r) => r.n === row11.n).role, 'archive');
  assert.equal(mail.conversations().get(row11.conversation).find((r) => r.n === row11.n).role, 'archive');
  assert.equal(mail.folderHeads({ box: 'archive' }).length, 1);

  // 2. State transition waiting -> sending does not even clear headsCache!
  const headsBeforeSending = mail.sortCounts().headSorts;
  mail.changes.update(change.n, { state: 'sending' });
  mail.folderHeads({ box: 'archive' });
  assert.equal(mail.sortCounts().headSorts, headsBeforeSending, 'sending state change does not clear headsCache');
  assert.equal(mail.sortCounts().lightSorts, 1);

  // 3. Settle move to Archive -> still zero full lightSorts!
  mail.changes.update(change.n, { state: 'done' }, () => mail.settle(source, [{ n: row11.n, folder: 'Archive', uid: 99 }]));
  assert.equal(mail.sortCounts().lightSorts, 1, 'settle updates light incrementally');
  assert.equal(mail.byId().get(row11.id)[0].role, 'archive');
  assert.equal(mail.byId().get(row11.id)[0].uid, 99);
  assert.equal(mail.correspondents(), corrBefore);

  // 4. Mark seen/answered -> still zero full lightSorts!
  mail.mark(source, 'INBOX', new Map([[10, { isSeen: true, isAnswered: true }]]));
  assert.equal(mail.sortCounts().lightSorts, 1, 'mark updates light incrementally');
  assert.equal(mail.byId().get('src-000000000000000000000010')[0].isSeen, true);
  assert.equal(mail.byId().get('src-000000000000000000000010')[0].isAnswered, true);

  // 5. Adding and dropping a Sent mail DOES update correspondents accurately!
  mail.add(source, 'Sent', [{
    uid: 21, id: 'src-000000000000000000000021', at: 1_700_000_040_000, isSeen: true, isAnswered: false, thread: ['th-3'],
    data: makeMailData({ id: '21', subject: 'Second sent', from: { name: 'Alex', address: 'alex@user.example' }, to: [{ name: 'Soren', address: 'soren@tidal.example' }] }),
  }]);
  assert.deepEqual([...mail.correspondents()].sort(), ['bram@harbour.example', 'soren@tidal.example']);
  mail.drop(source, 'Sent', [21]);
  assert.deepEqual([...mail.correspondents()].sort(), ['bram@harbour.example']);
});

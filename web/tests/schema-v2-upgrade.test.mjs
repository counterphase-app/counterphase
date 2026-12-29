/**
 * A database as Counterphase made it before the mail indexes (version 2, see fixtures/schema-v2.sql) opens in this one with
 * the same mail, conversations and people written to. The copy from before the update stays readable by the older version,
 * also after something was erased from every copy.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { bringBack } from '../server/commands/go-back.mjs';
import { compressFile, DATABASE_FILE, DATABASE_GZ_FILE, decompressFile, openDatabase, SCHEMA_VERSION, UNDO_STEPS } from '../server/database.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { groupThreads } from '../server/modules/mail/conversations.mjs';

const HERE = import.meta.dirname;
const SOURCE = 'mail:aaa111222333';
const OTHER = 'mail:bbb444555666';
const AT = Date.now() - 3_600_000;
const ME = { name: 'Alex Reader', address: 'alex@user.example' };
const CLARA = { name: 'Clara Lind', address: 'Clara@Northbank.Example' };
const TOMAS = { name: 'Tomas Wren', address: 'tomas@wrenfield.example' };
/** Three mails of one conversation, joined only through the one in the middle, one alone, and one of another account. */
const MAILS = [
  { n: 1, folder: 'INBOX', id: 'src-000000000000000000000001', at: AT, thread: 'k1', from: CLARA, to: [ME], cc: [] },
  { n: 2, folder: 'Sent', id: 'src-000000000000000000000002', at: AT + 1000, thread: 'k1 k2', from: ME, to: [CLARA], cc: [TOMAS] },
  { n: 3, folder: 'INBOX', id: 'src-000000000000000000000003', at: AT + 2000, thread: 'k2', from: CLARA, to: [ME], cc: [] },
  { n: 4, folder: 'INBOX', id: 'src-000000000000000000000004', at: AT + 3000, thread: 'k3', from: TOMAS, to: [ME], cc: [] },
  { n: 5, source: OTHER, folder: 'INBOX', id: 'src-000000000000000000000005', at: AT + 4000, thread: 'k1', from: TOMAS, to: [ME], cc: [] },
];
const DERIVED = ['mail_threads', 'mail_sent_recipients', 'mail_messages_folder_at', 'mail_messages_at', 'mail_made_with_from'];

async function makeV2(file) {
  const db = new DatabaseSync(file);
  db.exec(await fs.readFile(path.join(HERE, 'fixtures', 'schema-v2.sql'), 'utf8'));
  const folder = db.prepare('INSERT INTO mail_folders (source, path, name, role) VALUES (?, ?, ?, ?)');
  for (const source of [SOURCE, OTHER]) for (const [name, role] of [['INBOX', 'inbox'], ['Sent', 'sent']]) folder.run(source, name, name, role);
  const mail = db.prepare('INSERT INTO mail_messages (n, source, folder, uid, id, at, seen, answered, thread, data) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?)');
  const words = db.prepare('INSERT INTO mail_search (rowid, title, people, text) VALUES (?, ?, ?, ?)');
  for (const { n, source = SOURCE, folder: at, id, at: when, thread, from, to, cc } of MAILS) {
    const data = { externalId: `ext-${n}`, title: `Subject ${n}`, author: `${from.name} <${from.address}>`, from, to, cc, excerpt: `Text ${n}`, text: `Text ${n}`, messageId: `<m${n}@mail.example>`, files: [] };
    mail.run(n, source, at, n, id, when, thread, JSON.stringify(data));
    words.run(n, data.title, from.name, data.text);
  }
  db.prepare('INSERT INTO mail_made (id, kind, at, made_from, data) VALUES (?, ?, ?, ?, ?)').run(MAILS[0].id, 'sort', AT, '[]', JSON.stringify({ group: 'good' }));
  db.exec("INSERT INTO notes (id, title, body) VALUES ('note-local-a', 'Kept', 'Invented note')");
  const rows = rowsOf(db);
  db.close();
  return rows;
}
const rowsOf = (db) => db.prepare('SELECT * FROM mail_messages ORDER BY n').all().map((row) => ({ ...row }));
const versionOf = (db) => db.prepare('PRAGMA user_version').get().user_version;
const namesOf = (db) => db.prepare('SELECT name FROM sqlite_master').all().map(({ name }) => name);
function look(file, work) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return work(db);
  } finally {
    db.close();
  }
}
async function folderFor(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-v2-up-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function assertSame(mail, before, db) {
  assert.deepEqual(rowsOf(db), before);
  // The conversations of the index are those of the calculation over all mail that version 2 made at every start.
  const groups = groupThreads(before.map((row) => ({ ...row, thread: row.thread.split(' ') })));
  for (const { id } of before) assert.equal(mail.lightById(id)[0].conversation, groups.get(id), id);
  assert.deepEqual(mail.conversationOf(mail.lightById(MAILS[0].id)[0]).map(({ n }) => n), [3, 2, 1]);
  assert.deepEqual([...mail.correspondents()].sort(), ['clara@northbank.example', 'tomas@wrenfield.example']);
  assert.equal(mail.madeOf(MAILS[0].id).sort.group, 'good');
}

test('version 2 upgrades with the same mail, conversations and people written to, and opens again unchanged', async (t) => {
  const dataDir = await folderFor(t);
  const before = await makeV2(path.join(dataDir, DATABASE_FILE));
  let indexed;
  for (const round of [1, 2]) {
    const store = await openFeedStore({ dataDir });
    try {
      look(path.join(dataDir, DATABASE_FILE), (db) => {
        assert.equal(versionOf(db), SCHEMA_VERSION);
        for (const name of DERIVED) assert.ok(namesOf(db).includes(name), name);
        assertSame(store.mail, before, db);
        const now = JSON.stringify(['mail_threads', 'mail_sent_recipients'].map((name) => db.prepare(`SELECT * FROM ${name}`).all()));
        if (round === 2) assert.equal(now, indexed);
        indexed = now;
      });
    } finally {
      await store.close();
    }
  }
});

test('every version in between upgrades to the same database', async (t) => {
  assert.equal(UNDO_STEPS.length, SCHEMA_VERSION, 'a new step needs its opposite, or null when a copy may not go back past it');
  const outcomes = [];
  for (let from = 1; from <= SCHEMA_VERSION; from += 1) {
    const dataDir = await folderFor(t);
    const file = path.join(dataDir, DATABASE_FILE);
    const before = await makeV2(file);
    if (from !== 2) {
      (await openDatabase({ dataDir })).db.close();
      const db = new DatabaseSync(file);
      for (let step = SCHEMA_VERSION - 1; step >= from; step -= 1) db.exec(UNDO_STEPS[step]);
      db.exec(`PRAGMA user_version = ${from}`);
      db.close();
    }
    const store = await openFeedStore({ dataDir });
    try {
      outcomes.push(look(file, (db) => {
        assertSame(store.mail, before, db);
        return JSON.stringify([versionOf(db), namesOf(db).sort(), db.prepare('SELECT * FROM mail_threads').all(), db.prepare('SELECT * FROM mail_sent_recipients').all()]);
      }));
    } finally {
      await store.close();
    }
  }
  assert.equal(new Set(outcomes).size, 1);
});

test('the copy from before the update stays at version 2 when an account is erased from it, and comes back that way', async (t) => {
  const dataDir = await folderFor(t);
  const file = path.join(dataDir, DATABASE_FILE);
  await makeV2(file);
  const folder = path.join(dataDir, 'backups', `${Date.now()}-before-9.9.9`);
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  await compressFile(file, path.join(folder, DATABASE_GZ_FILE));

  const store = await openFeedStore({ dataDir });
  try {
    store.mail.forgetSource(OTHER);
    await store.eraseConversations(['ask-none']);
  } finally {
    await store.close();
  }
  const copy = path.join(dataDir, 'copy.db');
  await decompressFile(path.join(folder, DATABASE_GZ_FILE), copy);
  look(copy, (db) => {
    assert.equal(versionOf(db), 2);
    assert.deepEqual(namesOf(db).filter((name) => DERIVED.includes(name)), []);
    assert.equal(rowsOf(db).length, MAILS.length);
  });
  await fs.rm(copy);

  assert.equal(await bringBack({ dataDir, folder, versionDir: path.join(HERE, '..', '..') }), true);
  look(file, (db) => {
    assert.equal(versionOf(db), 2);
    assert.deepEqual(namesOf(db).filter((name) => DERIVED.includes(name)), []);
    // The mailbox stays as it is now.
    assert.deepEqual(rowsOf(db).map(({ n }) => n), [1, 2, 3, 4]);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM notes').get().c, 1);
  });
});

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { dayOf, KEPT_BEFORE_RESTORE, KEPT_DAILY, MIN_FREE_BYTES, openBackups } from '../server/modules/keep/backups.mjs';
import { finish, look, ON_RESTORE, putBack, putInPlace } from '../server/modules/keep/restore.mjs';
import { BACKUP_FILE, compressFile, DATABASE_FILE, DATABASE_GZ_FILE, openDatabase, openDatabaseForReading } from '../server/database.mjs';
import { renderBackups } from '../src/places/keep/views.js';
import { article, CAST, DAY, episode, FEED, letter, openKeep, T0 } from './server-keep-helpers.mjs';

const MAILBOX = 'mail:aaaaaaaaaaaa';
const note = (name, body = `The words of ${name}`) => ({ id: `note-local-${name}`, title: `Note ${name}`, body });

/** A store with backups, and a way to go back to one as the server does. */
async function open(t, options = {}) {
  const app = await openKeep(t, options);
  const write = async (name, value) => {
    await fs.mkdir(path.join(app.dataDir, path.dirname(name)), { recursive: true });
    await fs.writeFile(path.join(app.dataDir, name), JSON.stringify(value));
  };
  const read = async (name) => JSON.parse(await fs.readFile(path.join(app.dataDir, name), 'utf8'));
  let backups;
  const openThem = async (more = {}) => {
    backups = await openBackups({ dataDir: app.dataDir, store: { copyTo: (file) => app.store.copyTo(file) }, now: () => app.clock.at, ...more });
    return backups;
  };
  await openThem();
  return {
    app, write, read, openThem,
    get backups() {
      return backups;
    },
    async back(backup) {
      backup ||= (await backups.list())[0];
      const { dataDir } = app;
      await app.store.close();
      await putInPlace({ dataDir, backup, at: app.clock.at });
      await app.restart();
      await finish(dataDir);
      return app;
    },
    look: async (backup) => look({ dataDir: app.dataDir, backup: backup || (await backups.list())[0] }),
  };
}

/** For the tests that only count days. A real copy waits for the disk. */
const quick = { store: { copyTo: (file) => fs.writeFile(file, '') } };
const filesIn = async (dir) => (await fs.readdir(dir, { recursive: true, withFileTypes: true })).filter((one) => one.isFile()).map((one) => path.join(one.parentPath, one.name));

test('one backup a day, also when the server is off for a month, and the 7 newest stay', async (t) => {
  assert.equal(KEPT_DAILY, 7);
  assert.equal(KEPT_BEFORE_RESTORE, 1);
  const { app, openThem } = await open(t);
  const backups = await openThem(quick);
  assert.equal(await backups.daily(), true);
  app.clock.at += 3_600_000;
  assert.equal(await backups.daily(), false);
  for (let day = 0; day < 20; day += 1) {
    app.clock.at += DAY;
    assert.equal(await backups.daily(), true);
  }
  assert.equal((await backups.list()).length, KEPT_DAILY);
  const [newest, ...older] = await backups.list();
  assert.equal(newest.at, app.clock.at);
  app.clock.at += 31 * DAY;
  await backups.daily();
  // It goes by how many there are, not by their age.
  assert.deepEqual((await backups.list()).slice(1).map(({ id }) => id), [newest, ...older].slice(0, KEPT_DAILY - 1).map(({ id }) => id));
});

test('a day that is an hour shorter or longer is one day', async (t) => {
  const before = process.env.TZ;
  process.env.TZ = 'Europe/Amsterdam';
  t.after(() => (before === undefined ? delete process.env.TZ : (process.env.TZ = before)));
  // Summer time ends on 25 October 2026 at 03:00, and begins on 28 March 2027 at 02:00.
  for (const [from, hours] of [[Date.parse('2026-10-24T23:30:00+02:00'), 50], [Date.parse('2027-03-27T23:30:00+01:00'), 48]]) {
    const { app, openThem } = await open(t, { at: from });
    const backups = await openThem(quick);
    const made = [];
    for (let hour = 0; hour < hours; hour += 1) {
      if (await backups.daily()) made.push(dayOf(app.clock.at));
      app.clock.at += 3_600_000;
    }
    assert.equal(new Set(made).size, made.length);
    assert.equal(made.length, 3);
  }
});

test('a clock that was ahead does not cost the new backup', async (t) => {
  const { app, openThem } = await open(t);
  const backups = await openThem(quick);
  app.clock.at += 400 * DAY;
  for (let day = 0; day < KEPT_DAILY; day += 1, app.clock.at += DAY) await backups.daily();
  app.clock.at = T0;
  assert.equal(await backups.daily(), true);
  assert.ok((await backups.list()).some(({ at }) => at === T0));
  assert.equal(await backups.daily(), false);
});

test('a full disk leaves the older backups, nothing half, and says so', async (t) => {
  const { app, backups, openThem } = await open(t);
  await backups.daily();
  const before = await backups.list();
  app.clock.at += DAY;
  const copyTo = async (file) => {
    await fs.writeFile(file, 'half');
    throw Object.assign(new Error('database or disk is full'), { errcode: 13 });
  };
  for (const more of [{ store: { copyTo } }, { freeBytes: async () => 1000 }]) {
    const full = await openThem(more);
    await assert.rejects(full.daily(), /no room for a backup.*earlier backups are still there/i);
    assert.deepEqual((await full.list()).map(({ id }) => id), before.map(({ id }) => id));
    assert.deepEqual(await fs.readdir(path.join(app.dataDir, 'backups', 'daily')), [before[0].id]);
    assert.equal((await full.describe()).problem.isFull, true);
  }
  const again = await openThem();
  assert.equal(await again.daily(), true);
  assert.equal((await again.describe()).problem, undefined);
});

test('an update from before there was data is not offered', async (t) => {
  const { app, backups } = await open(t);
  await app.feed([article('one', T0)]);
  for (const name of [`${T0}-before-0.5.0`, `${T0 + 1}-before-0.6.0`]) await fs.mkdir(path.join(app.dataDir, 'backups', name), { recursive: true });
  await app.store.copyTo(path.join(app.dataDir, 'backups', `${T0 + 1}-before-0.6.0`, 'counterphase.db'));
  assert.deepEqual((await backups.list()).map(({ kind, version }) => [kind, version]), [['update', '0.6.0']]);
});

test('it can be switched off, and stays off', async (t) => {
  const { backups, openThem, app } = await open(t);
  await backups.setOn(false);
  assert.equal(await (await openThem()).daily(), false);
  await (await openThem()).setOn(true);
  assert.equal(await (await openThem()).daily(), true);
  assert.equal((await fs.stat((await (await openThem()).list())[0].dir)).mode & 0o077, 0);
  assert.ok(app);
});

test('a backup has no password, key or way in', async (t) => {
  const { app, backups, write } = await open(t);
  const SECRET = 'plugh-xyzzy-4711';
  for (const name of ['remembered.json', 'running.json', 'modules/phone.key', 'modules/phone.json', 'modules/mail.json', 'modules/mail-preferences.json', 'modules/keep.json', 'modules/trending.json', 'modules/other.key', 'modules/sources.json.unreadable-1', 'other.txt']) await write(name, { value: SECRET });
  await write('modules/layout.json', { layout: 'mine' });
  await write('config.json', { feeds: [] });
  await backups.daily();
  const [{ dir }] = await backups.list();
  const files = await filesIn(dir);
  assert.deepEqual(files.map((file) => path.relative(dir, file)).sort(), ['config.json', DATABASE_GZ_FILE, path.join('modules', 'layout.json')]);
  for (const file of files) assert.equal((await fs.readFile(file)).includes(SECRET), false, file);
  assert.ok(app);
});

test('every table says what a restore does with it', async (t) => {
  const { app } = await open(t);
  const db = await openDatabaseForReading(app.dataDir);
  t.after(() => db.close());
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_%' AND name NOT LIKE 'mail_search_%'").all().map(({ name }) => name);
  assert.deepEqual(tables.filter((name) => !Object.hasOwn(ON_RESTORE, name)), [], 'Add the new table to ON_RESTORE in modules/keep/restore.mjs');
});

test('a look inside says what is there and what would go, and changes nothing', async (t) => {
  const { app, backups, look: lookInside } = await open(t);
  await app.feed([article('one', T0), article('two', T0)]);
  await app.change(app.find('one').id, { saved: true });
  await app.store.applyChanges({ notes: [note('first'), note('second')] }, { by: 'person' });
  await backups.daily();
  app.clock.at += 3_600_000;
  await app.store.applyChanges({ notes: [note('third'), note('first', 'Other words')] }, { by: 'person' });
  await app.store.applyChanges({ deletedNotes: [note('second').id] }, { by: 'person' });
  await app.change(app.find('two').id, { saved: true });
  const before = JSON.stringify(app.list());
  const { backup, holds, goes, staysDeleted } = await lookInside();
  assert.equal(backup.kind, 'daily');
  assert.equal(JSON.stringify(backup).includes(app.dataDir), false);
  assert.deepEqual([holds.saved, holds.notes], [1, 1]);
  assert.deepEqual([goes.notes.titles, goes.changedNotes.titles, goes.saved.titles], [['Note third'], ['Note first'], ['Article two']]);
  assert.equal(staysDeleted.notes, 1);
  assert.equal(JSON.stringify(app.list()), before);
});

test('going back brings back what was there, and the way back is kept', async (t) => {
  const keep = await open(t);
  const { app, backups } = keep;
  await app.feed([article('one', T0), article('two', T0)]);
  await app.change(app.find('one').id, { saved: true });
  await app.store.applyChanges({ notes: [note('first')] }, { by: 'person' });
  await backups.daily();
  const [daily] = await backups.list();
  app.clock.at += 60_000;
  await app.change(app.find('one').id, { saved: false, status: 'done' });
  await app.store.applyChanges({ notes: [note('first', 'Spoilt'), note('later')] }, { by: 'agent' });
  app.clock.at += 60_000;
  await backups.beforeRestore(daily.id);
  await keep.back(daily);
  assert.equal(app.find('one').saved, true);
  assert.equal(app.find('one').status, 'active');
  assert.equal(app.find('first').body, 'The words of first');
  assert.equal(app.find('later'), undefined);
  assert.equal(app.store.search('spoilt').length, 0);
  assert.equal(app.store.search('words').length, 1);
  // And forward again.
  await keep.back((await backups.list()).find(({ kind }) => kind === 'restore'));
  assert.equal(app.find('later').title, 'Note later');
  assert.equal(app.find('first').body, 'Spoilt');
  assert.deepEqual((await fs.readdir(path.join(app.dataDir, 'backups', 'daily'))).filter((name) => name.startsWith('.')), []);
});

test('what the person deleted stays deleted, and what an agent deleted comes back', async (t) => {
  const keep = await open(t);
  const { app, backups, write, read } = keep;
  const social = { externalId: 'p', kind: 'social', sourceLabel: 'Ada', title: 'Post p', publishedAt: T0 };
  await write('config.json', { format: 'x', ai: { type: 'cli', cli: 'old' }, feeds: [FEED, CAST] });
  await write('modules/sources.json', { feeds: [{ url: 'https://other.example/feed', title: 'Other' }], accounts: [{ id: 'social:ada', title: 'Ada' }, { id: 'social:bo', title: 'Bo' }], removedFeeds: [], positions: { x: 5 } });
  await write('modules/mail.json', { accounts: [{ id: 'aaaaaaaaaaaa', type: 'mail', label: 'Work' }] });
  await app.store.upsertItems('social:ada', [social]);
  await app.store.upsertItems('social:bo', [{ ...social, externalId: 'q', title: 'Post q' }]);
  await app.store.choose([['account', MAILBOX, { ai: 'agent' }]]);
  await app.mail([letter('m', T0)]);
  await app.store.applyChanges({ notes: [note('mine'), note('theirs')] }, { by: 'person' });
  await backups.daily();

  app.clock.at += 1000;
  await app.store.applyChanges({ deletedNotes: [note('mine').id] }, { by: 'person' });
  await app.store.applyChanges({ deletedNotes: [note('theirs').id] }, { by: 'agent' });
  app.store.markDeleted('source', 'social:ada');
  app.store.markDeleted('source', FEED.url);
  app.store.markDeleted('source', 'https://other.example/feed');
  await app.store.removeSource(MAILBOX, { keepSaved: false });
  await write('modules/mail.json', { accounts: [] });
  await write('config.json', { format: 'x', ai: { type: 'cli', cli: 'new' }, feeds: [FEED, CAST] });

  await keep.back();
  assert.deepEqual(app.titles(), ['q', 'theirs']);
  const sources = await read('modules/sources.json');
  assert.deepEqual([sources.feeds, sources.accounts.map(({ id }) => id), sources.removedFeeds], [[], ['social:bo'], [FEED.url]]);
  // The AI and the accounts are those of now.
  assert.equal((await read('config.json')).ai.cli, 'new');
  assert.deepEqual((await read('modules/mail.json')).accounts, []);
  // Undo for the person's own deletion still works, and the agent's is settled.
  const changes = app.doors.person.listChanges();
  const mine = changes.find(({ deletedNote, by }) => deletedNote && by === 'person');
  assert.ok(changes.find(({ deletedNote, by }) => deletedNote && by === 'agent').undone);
  await app.store.undoChange(mine.n, async () => assert.fail('no request'));
  assert.ok(app.find('mine'));
});

test('what was made private since stays private, for every way in which it was', async (t) => {
  const keep = await open(t);
  const { app, backups, write } = keep;
  await write('modules/mail.json', { accounts: [{ id: 'aaaaaaaaaaaa', type: 'mail', label: 'Work' }] });
  await app.store.choose([['account', MAILBOX, { ai: 'agent' }]]);
  await app.mail([letter('marked', T0), letter('ruled', T0, { sender: 'cy@other.example', author: 'Cy <cy@other.example>' }), letter('open', T0)]);
  await app.feed([article('plain', T0)]);
  await app.store.applyChanges({ notes: [{ ...note('made'), basedOn: [app.find('marked').id] }] }, { by: 'person' });
  const agentTitles = () => app.doors.agents.listItems([FEED]).map(({ title }) => title).sort();
  assert.equal(agentTitles().length, 5);
  await backups.daily();
  await app.store.choose([['mark', app.find('marked').id, { at: 1, by: 'person' }], ['rule', 'r1', { type: 'sender', value: 'cy@other.example', label: 'Cy', at: 1, by: 'person' }]]);
  await keep.back();
  assert.deepEqual(agentTitles(), ['Article plain', 'Letter open']);
  assert.equal(app.titles().length, 5);
  // The whole account, and a search by an agent.
  await app.store.choose([['account', MAILBOX, { ai: 'none' }]]);
  await keep.back();
  assert.deepEqual(agentTitles(), ['Article plain']);
  assert.deepEqual(app.doors.agents.search('text'), app.doors.agents.search('plain'));
});

for (const isInCopies of [true, false]) {
  test(`a note from the mail of an account that is gone is not open to agents${isInCopies ? '' : ', also when the copies were not reached'}`, async (t) => {
    const keep = await open(t);
    const { app, backups } = keep;
    await app.store.choose([['account', MAILBOX, { ai: 'agent' }]]);
    await app.mail([letter('m', T0)]);
    await app.store.applyChanges({ notes: [{ ...note('made'), basedOn: [app.find('m').id] }] }, { by: 'person' });
    await backups.daily();
    await app.store.choose([['account', MAILBOX, null]]);
    if (isInCopies) await app.store.removeSource(MAILBOX, { keepSaved: false });
    await app.store.flush();
    await keep.back();
    assert.deepEqual(app.titles(), ['made']);
    assert.deepEqual(app.doors.agents.listItems([]), []);
  });
}

test('what was private in the backup is private again, also when it was opened since', async (t) => {
  const keep = await open(t);
  const { app, backups } = keep;
  await app.feed([article('one', T0)]);
  const { id } = app.find('one');
  await app.store.choose([['mark', id, { at: 1, by: 'person' }]]);
  await backups.daily();
  await app.store.choose([['mark', id, null]]);
  await keep.back();
  assert.equal(app.doors.agents.getItem(id), null);
});

test('a cleared history and forgotten learning do not come back', async (t) => {
  const keep = await open(t);
  const { app, backups, write, read } = keep;
  await app.feed([article('one', T0)]);
  const { id } = app.find('one');
  await app.change(id, { read: true });
  await write('modules/sources.json', { feeds: [], accounts: [], removedFeeds: [], positions: { [id]: 50, gone: 9 } });
  app.store.saveRecords({ ai_signals: { [id]: { at: T0, did: 'read', sourceKey: FEED.url } }, ai_state: { settings: { mode: 'background' }, progress: { usage: { items: 1 } }, 'check:2026-12-13': { a: 1 } } });
  await backups.daily();
  app.clock.at += 1000;
  await app.store.clearHistory();
  app.store.markDeleted('learning', 'all');
  await write('modules/sources.json', { feeds: [], accounts: [], removedFeeds: [], positions: {} });
  app.store.saveRecords({ ai_signals: {}, ai_state: { settings: { mode: 'off' }, progress: { usage: { items: 40 } } } });
  await keep.back();
  assert.deepEqual(app.doors.person.findKept('', { used: 'opened' }), []);
  assert.deepEqual((await read('modules/sources.json')).positions, {});
  assert.deepEqual(app.store.readRecords('ai_signals'), {});
  const state = app.store.readRecords('ai_state');
  assert.deepEqual([Object.keys(state).sort(), state.settings.mode, state.progress.usage.items], [['progress', 'settings'], 'off', 40]);
});

test('a note that is gone for good goes from the backups too, and so does the mail of a removed account', async (t) => {
  const { app, backups } = await open(t);
  await app.mail([letter('old', T0 - 2 * DAY, { body: 'Frobnicate the widget.' })]);
  await app.store.applyChanges({ notes: [note('secret', 'Xyzzy words')] }, { by: 'person' });
  await backups.daily();
  await app.store.applyChanges({ deletedNotes: [note('secret').id] }, { by: 'person' });
  await app.store.forgetChange(app.doors.person.listChanges()[0].n);
  // It left by itself before the account was removed.
  await app.mail([], { complete: true });
  await app.store.removeSource(MAILBOX, { keepSaved: false });
  await app.store.flush();
  const [{ dir }] = await backups.list();
  for (const file of await filesIn(dir)) {
    const bytes = await fs.readFile(file);
    for (const word of ['Xyzzy', 'Frobnicate']) assert.equal(bytes.includes(word), false, `${word} in ${path.basename(file)}`);
  }
});

test('a restore that fails or is cut off leaves everything as it was', async (t) => {
  const keep = await open(t);
  const { app, backups, write, read } = keep;
  await app.store.applyChanges({ notes: [note('then')] }, { by: 'person' });
  await write('modules/layout.json', { layout: 'then' });
  await backups.daily();
  await app.store.applyChanges({ notes: [note('now')] }, { by: 'person' });
  await write('modules/layout.json', { layout: 'now' });
  const [backup] = await backups.list();
  const { dataDir } = app;
  // Stopped after everything was moved, before the server was open again.
  await app.store.close();
  await putInPlace({ dataDir, backup, at: app.clock.at });
  assert.equal((await read('modules/layout.json')).layout, 'then');
  await putBack(dataDir);
  await app.restart();
  assert.deepEqual([app.titles(), (await read('modules/layout.json')).layout], [['now', 'then'], 'now']);
  // Stopped halfway through moving.
  await app.store.close();
  const aside = path.join(dataDir, 'backups', 'daily', '.aside');
  await fs.mkdir(path.join(aside, 'modules'), { recursive: true });
  await fs.rename(path.join(dataDir, 'counterphase.db'), path.join(aside, 'counterphase.db'));
  await putBack(dataDir);
  await app.restart();
  assert.deepEqual(app.titles(), ['now', 'then']);
  // A damaged backup.
  await fs.writeFile(path.join(backup.dir, DATABASE_GZ_FILE), 'This is not a database, and it is long enough to look at.'.repeat(100));
  await app.store.close();
  await assert.rejects(putInPlace({ dataDir, backup, at: app.clock.at }));
  await app.restart();
  assert.deepEqual([app.titles(), (await read('modules/layout.json')).layout], [['now', 'then'], 'now']);
});

test('compressed backups shrink on disk, keep 1 pre-restore copy, drop redundant backup DB, recover corrupt DB, and warn on low disk', async (t) => {
  const keep = await open(t);
  const { app, backups, openThem } = keep;
  for (let i = 0; i < 40; i += 1) {
    await app.store.applyChanges({ notes: [note(`pad-${i}`, 'Repeated technical note text for compression testing. '.repeat(40))] }, { by: 'person' });
  }
  // Standalone maintain before any daily backup creates counterphase.backup.db.
  await app.store.maintain();
  assert.ok((await fs.stat(path.join(app.dataDir, BACKUP_FILE))).size > 0);

  // Daily backup compresses DB to counterphase.db.gz; subsequent maintain drops redundant counterphase.backup.db.
  assert.equal(await backups.daily(), true);
  const [daily] = await backups.list();
  const gzStat = await fs.stat(path.join(daily.dir, DATABASE_GZ_FILE));
  const rawProbe = path.join(app.dataDir, '.raw-probe.db');
  await app.store.copyTo(rawProbe);
  const rawStat = await fs.stat(rawProbe);
  await fs.rm(rawProbe, { force: true });
  assert.ok(gzStat.size > 0 && gzStat.size < rawStat.size / 2, `Expected compressed backup (${gzStat.size}) < half of raw DB (${rawStat.size})`);

  await app.store.maintain();
  await assert.rejects(fs.stat(path.join(app.dataDir, BACKUP_FILE)), /ENOENT/, 'Redundant counterphase.backup.db should be removed once a daily copy exists');

  // Corrupting counterphase.db recovers automatically from the compressed daily backup on boot.
  await app.store.close();
  await fs.writeFile(path.join(app.dataDir, DATABASE_FILE), 'corrupt-database-header-bytes'.repeat(200));
  const recovered = await openDatabase({ dataDir: app.dataDir, now: () => app.clock.at });
  try {
    assert.equal(recovered.quarantined.length, 1);
    assert.equal(recovered.restoredAt, daily.at);
    const count = recovered.db.prepare('SELECT COUNT(*) AS n FROM notes').get().n;
    assert.equal(count, 40, 'All 40 notes should recover from the compressed daily backup');
  } finally {
    recovered.db.close();
  }
  await app.restart();

  // Pre-restore backups keep at most 1 copy and restore works from pre-restore & compressed pre-update copies too.
  app.clock.at += 60_000;
  await backups.beforeRestore(daily.id);
  app.clock.at += 60_000;
  await backups.beforeRestore(daily.id);
  const restores = (await backups.list()).filter(({ kind }) => kind === 'restore');
  assert.equal(restores.length, 1, 'Only 1 pre-restore copy should be kept');

  // Also test restoring from a compressed pre-update backup folder.
  const updDir = path.join(app.dataDir, 'backups', `${app.clock.at + 1000}-before-9.9.0`);
  await fs.mkdir(updDir, { recursive: true });
  const rawTmp = path.join(updDir, DATABASE_FILE);
  await app.store.copyTo(rawTmp);
  await compressFile(rawTmp, path.join(updDir, DATABASE_GZ_FILE));
  await fs.rm(rawTmp, { force: true });
  const updBackup = (await backups.list()).find(({ kind }) => kind === 'update');
  assert.ok(updBackup, 'Compressed pre-update backup should be listed');
  await app.store.applyChanges({ notes: [note('after-update', 'Added later')] }, { by: 'person' });
  await keep.back(updBackup);
  assert.ok(!app.titles().includes('after-update'));
  assert.ok(app.titles().includes('pad-0'));

  // Low disk warning stops daily copies and shows clearly in Settings.
  const low = await openThem({ freeBytes: async () => MIN_FREE_BYTES - 1 });
  const desc = await low.describe();
  assert.equal(desc.lowDisk, true);
  assert.match(renderBackups({ keep: { backups: desc } }), /Backups are paused because disk space is low/);
  app.clock.at += DAY;
  await assert.rejects(low.daily(), /no room for a backup/i);
});

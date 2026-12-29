/** Reminders and calendars, together with Recently changed, a restore, the backups and the export. */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { collectExport } from '../server/commands/export.mjs';
import { DATABASE_FILE, extractBackupDatabase, openCopy, openDatabaseForReading, openTable } from '../server/database.mjs';
import { openDoors } from '../server/door.mjs';
import { openBackups } from '../server/modules/keep/backups.mjs';
import { finish, look, putInPlace } from '../server/modules/keep/restore.mjs';
import { openReminders } from '../server/modules/reminders/book.mjs';
import { openKeep } from './server-keep-helpers.mjs';
import { tempDir, until } from './server-mail-helpers.mjs';

async function open(t) {
  const app = await openKeep(t);
  const openBook = () => openReminders({ store: app.store, now: () => app.clock.at, here: () => 'Europe/London', onChange: () => {} });
  let book = openBook();
  const backups = await openBackups({ dataDir: app.dataDir, store: { copyTo: (file) => app.store.copyTo(file) }, now: () => app.clock.at });
  const rows = () => openDoors(app.store).person.listChanges();
  return {
    app, backups, rows,
    get book() { return book; },
    titles: () => book.open().map(({ title }) => title).sort(),
    async restart() { await app.restart(); book = openBook(); },
    /** As a click on Undo in “Recently changed”. */
    undo: (label) => openDoors(app.store).person.undoChange(rows().find((row) => row.label === label && !row.undone).n, async ({ path, body }) => {
      assert.equal(path, '/api/reminders/undo');
      book.undo(body.id);
    }),
    async back() {
      const [backup] = await backups.list();
      await app.store.close();
      await putInPlace({ dataDir: app.dataDir, backup, at: app.clock.at });
      await app.restart();
      await finish(app.dataDir);
      book = openBook();
    },
  };
}

test('what was done with a reminder is in “Recently changed”, and can be undone there, also after a restart', async (t) => {
  const keep = await open(t);
  const { id } = keep.book.add({ title: 'Pay rent' }, []);
  keep.book.change(id, { title: 'Pay the rent' });
  keep.book.remove(id);
  assert.deepEqual(keep.rows().map(({ label, title, by }) => [label, title, by]), [['Deleted a reminder', 'Pay the rent', 'person'], ['Changed a reminder', 'Pay the rent', 'person'], ['Added a reminder', 'Pay rent', 'person']]);
  await keep.restart();
  await assert.rejects(keep.undo('Added a reminder'), /Undo that one first/);
  await keep.undo('Deleted a reminder');
  assert.deepEqual(keep.titles(), ['Pay the rent']);
  await keep.undo('Changed a reminder');
  assert.deepEqual(keep.titles(), ['Pay rent']);
  await keep.undo('Added a reminder');
  assert.deepEqual([keep.titles(), keep.rows().every(({ undone }) => undone)], [[], true]);
});

test('an earlier change of the same reminder waits for the later one, and that of another does not', async (t) => {
  const { book, titles } = await open(t);
  const one = book.add({ title: 'One' }, []);
  const two = book.add({ title: 'Two' }, []);
  book.change(one.id, { title: 'First' });
  assert.throws(() => book.undo(one.undo), /changed again since/);
  book.undo(two.undo);
  assert.deepEqual(titles(), ['First']);
});

test('a repeating one that is ticked off goes back in one step', async (t) => {
  const keep = await open(t);
  keep.book.add({ title: 'Bins', day: '2026-12-13', repeat: 'FREQ=WEEKLY' }, []);
  const [before] = keep.book.open();
  keep.book.tick(before.id);
  assert.equal(keep.book.done().length, 1);
  await keep.undo('Ticked off a reminder');
  assert.deepEqual([keep.book.open(), keep.book.done()], [[before], []]);
});

test('a restore brings back a reminder as it was, but not one that was deleted since', async (t) => {
  const keep = await open(t);
  const { app, book, backups } = keep;
  const spoilt = book.add({ title: 'Water the plants' }, []);
  const deleted = book.add({ title: 'Private matter' }, []);
  const back = book.add({ title: 'Deleted by mistake' }, []);
  await backups.daily();
  app.clock.at += 60_000;
  book.change(spoilt.id, { title: 'Spoilt' });
  book.remove(deleted.id);
  book.undo(book.remove(back.id).undo);
  book.add({ title: 'Newer' }, []);
  book.setSuggestions({ s1: { id: 's1', at: 1, by: 'agent', suggested: { title: 'Suggested' } } });
  const { holds, goes, staysDeleted } = await look({ dataDir: app.dataDir, backup: (await backups.list())[0] });
  assert.deepEqual([holds.reminders, goes.reminders.titles, staysDeleted.reminders], [2, ['Newer'], 1]);
  await keep.back();
  assert.deepEqual(keep.titles(), ['Deleted by mistake', 'Water the plants']);
  assert.equal(keep.book.suggestions().length, 1);
  // Undo is the person's own way back.
  await keep.undo('Deleted a reminder');
  assert.ok(keep.titles().includes('Private matter'));
});

test('after 30 days a deleted reminder is gone from the backups too', async (t) => {
  const keep = await open(t);
  const { id } = keep.book.add({ title: 'Private matter' }, []);
  const { id: stays } = keep.book.add({ title: 'Stays' }, []);
  await keep.backups.daily();
  const [{ dir }] = await keep.backups.list();
  const inBackup = async () => {
    const copy = await tempDir(t);
    await extractBackupDatabase(dir, path.join(copy, DATABASE_FILE));
    const db = openCopy(copy);
    const ids = [...openTable(db, 'reminders').read().keys()];
    db.close();
    return ids.sort();
  };
  keep.book.remove(id);
  await keep.app.live(29);
  assert.deepEqual(await inBackup(), [id, stays].sort());
  await keep.app.live(2);
  await until(async () => !(await inBackup()).includes(id), 'the copy without it');
  assert.deepEqual(await inBackup(), [stays]);
  assert.deepEqual([keep.rows(), keep.titles()], [[], ['Stays']]);
});

test('calendars stay as they are now after a restore, so that no change is sent twice', async (t) => {
  const keep = await open(t);
  const names = ['calendars', 'calendar_objects', 'calendar_changes'];
  const save = (text) => keep.app.store.saveRecords(Object.fromEntries(names.map((name) => [name, { [text]: { id: text } }])));
  save('old');
  await keep.backups.daily();
  save('new');
  await keep.back();
  const db = await openDatabaseForReading(keep.app.dataDir);
  t.after(() => db.close());
  for (const name of names) assert.deepEqual([...openTable(db, name).read().keys()], ['new'], name);
});

test('reminders are in the export, for programs and to read', async (t) => {
  const { app, book } = await open(t);
  book.add({ title: 'Pay *rent*', note: 'By bank', day: '2026-12-14', time: '09:00' }, []);
  book.tick(book.add({ title: 'Buy paint', list: 'Home' }, []).id);
  book.setSuggestions({ s1: { id: 's1', suggested: { title: 'Only suggested' } } });
  app.store.saveRecords({
    calendars: { c1: { id: 'c1', account: 'a', kind: 'dav', name: 'Home', href: 'https://dav.example/home/', canWrite: true } },
    calendar_objects: { 'c1 x': { calendar: 'c1', account: 'a', href: 'x', etag: '1', text: 'BEGIN:VCALENDAR' } }, calendar_changes: {},
  });
  const { files } = await collectExport({ dataDir: app.dataDir });
  const data = JSON.parse(files.find(({ name }) => name === 'counterphase.json').text);
  assert.deepEqual(data.reminders.map(({ title }) => title).sort(), ['Buy paint', 'Pay *rent*']);
  assert.deepEqual([data.calendars, data.more], [[{ name: 'Home', kind: 'dav', events: ['BEGIN:VCALENDAR'], waiting: [] }], {}]);
  assert.equal(files.find(({ name }) => name === 'Reminders.md').text, '# Reminders\n\n## Reminders\n\n- [ ] Pay \\*rent\\* · 14 December 2026 09:00 · By bank\n\n## Done\n\n- [x] Buy paint\n');
  assert.ok(!files.some(({ text }) => text.includes('Only suggested')));
});

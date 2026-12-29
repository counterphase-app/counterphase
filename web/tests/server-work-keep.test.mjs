/** Tasks and projects over time: midnight, summer time, a week of waiting, a restore, the backups, the export and deleting everything. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { collectExport } from '../server/commands/export.mjs';
import { DATABASE_FILE, extractBackupDatabase, openCopy, openTable } from '../server/database.mjs';
import { openBackups } from '../server/modules/keep/backups.mjs';
import keepModule from '../server/modules/keep/index.mjs';
import { finish, look, putInPlace } from '../server/modules/keep/restore.mjs';
import { openWork } from '../server/modules/work/book.mjs';
import { groupOf, mondayOf } from '../server/modules/work/days.mjs';
import work from '../server/modules/work/index.mjs';
import { DAY, openKeep, T0 } from './server-keep-helpers.mjs';
import { tempDir, until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const CLAUDE = { id: 'c1', name: 'Claude Code' };
async function open(t, { at = T0, zone = 'Europe/London' } = {}) {
  const app = await openKeep(t, { at });
  const openBook = () => openWork({ store: app.store, now: () => app.clock.at, here: () => zone, onChange: () => {} });
  let book = openBook();
  const backups = await openBackups({ dataDir: app.dataDir, store: { copyTo: (file) => app.store.copyTo(file) }, now: () => app.clock.at });
  return {
    app, backups,
    get book() { return book; },
    send: (body) => book.update(CLAUDE, body),
    one: (title) => book.list().find((entry) => entry.title === title),
    group: (title) => groupOf(book.list().find((entry) => entry.title === title).when, book.today()),
    async restart() { await app.restart(); book = openBook(); },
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

test('a backup switches nothing on again, opens no list and closes no section less', async (t) => {
  const keep = await open(t);
  const file = path.join(keep.app.dataDir, 'modules', 'work.json');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ isOn: true, isShared: true, zone: 'UTC', closed: ['Work'], file: '/tmp/old.md', listAgent: 'old' }));
  await keep.backups.daily();
  await fs.writeFile(file, JSON.stringify({ isOn: false, isShared: false, zone: 'UTC', closed: ['Work', 'Garden'], file: '', listAgent: '' }));
  await keep.back();
  const { isOn, isShared, closed, file: list, listAgent } = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepEqual([isOn, isShared, closed, list, listAgent], [false, false, ['Work', 'Garden'], '', '']);
});
const task = (id, more = {}) => ({ id, title: id, doneLooksLike: `Done when ${id} is finished.`, when: 'today', ...more });

test('after midnight of the person the rest is left over, and moves only when they want it', async (t) => {
  // 23:30 in Amsterdam is still 22:30 in London.
  const keep = await open(t, { at: Date.parse('2026-12-13T22:30Z'), zone: 'Europe/Amsterdam' });
  keep.send({ tasks: [task('plants'), task('shed', { when: 'week' })] });
  assert.equal(keep.book.today(), '2026-12-13');
  keep.app.clock.at += 3_600_000;
  assert.deepEqual([keep.book.today(), keep.group('plants'), keep.group('shed')], ['2026-12-14', 'left', 'left'], 'It is also a new week.');
  const { refused } = keep.send({ tasks: [{ id: 'plants', revision: 1, when: 'today' }] });
  assert.match(refused[0].why, /left over from 2026-12-13.*"day": "2026-12-14"/);
  assert.equal(keep.group('plants'), 'left');
  keep.send({ tasks: [{ id: 'plants', revision: 1, when: 'today', day: '2026-12-14' }] });
  assert.equal(keep.group('plants'), 'today');
});

test('a day of 23 or 25 hours is one day, and a week begins on Monday', async (t) => {
  for (const [from, hours, day] of /** @type {const} */ ([['2026-03-28T23:30Z', 23, '2026-03-30'], ['2026-10-24T22:30Z', 25, '2026-10-26']])) {
    const keep = await open(t, { at: Date.parse(from), zone: 'Europe/Amsterdam' });
    const first = keep.book.today();
    keep.send({ tasks: [task('plants')] });
    keep.app.clock.at += (hours - 1) * 3_600_000;
    assert.equal(keep.group('plants'), 'today', from);
    keep.app.clock.at += 3_600_000;
    assert.deepEqual([keep.group('plants'), keep.book.today()], ['left', day], first);
  }
  assert.deepEqual(['2026-12-13', '2026-12-14', '2027-01-01'].map(mondayOf), ['2026-12-07', '2026-12-14', '2026-12-28']);
  assert.equal(groupOf({ span: 'today', day: '2026-12-16' }, '2026-12-14'), 'week');
});

test('a change waits a week for an agent that is closed, and then stops without changing anything', async (t) => {
  const keep = await open(t);
  keep.send({ tasks: [task('plants'), task('shed')] });
  keep.book.change('Ticked off a task', { [keep.one('plants').id]: { state: 'done' } });
  keep.app.clock.at += 6 * DAY;
  keep.book.stopWaiting();
  assert.deepEqual([keep.book.changesFor('c1').length, keep.one('plants').isWaiting], [1, true]);
  keep.app.clock.at += DAY;
  keep.book.stopWaiting();
  const { state, doneBy, isWaiting, notToldAt } = keep.one('plants');
  assert.deepEqual([state, doneBy, isWaiting, notToldAt, keep.book.changesFor('c1')], ['done', 'person', undefined, keep.app.clock.at, []]);
  // When it comes after all, it hears how everything stands, and its old version still counts for nothing.
  assert.equal(keep.send({ tasks: [{ id: 'plants', revision: 1, state: 'doing' }] }).refused[0].entry.state, 'done');
  keep.book.told('c1', [], [{ id: 'shed' }]);
  assert.ok(keep.one('plants').notToldAt, 'It was not in what the agent got.');
  keep.book.told('c1', [], [{ id: 'plants' }]);
  assert.equal(keep.one('plants').notToldAt, undefined);
});

test('taking a change back before the agent heard of it leaves nothing to tell, and after that it hears both', async (t) => {
  const keep = await open(t);
  keep.send({ tasks: [task('plants')] });
  const { id } = keep.one('plants');
  keep.book.undo(keep.book.change('Ticked off a task', { [id]: { state: 'done' } }));
  assert.deepEqual([keep.book.changesFor('c1'), keep.one('plants').state], [[], 'todo']);
  const undo = keep.book.change('Ticked off a task', { [id]: { state: 'done' } });
  keep.book.told('c1', keep.book.changesFor('c1'));
  keep.book.undo(undo);
  assert.deepEqual(keep.book.changesFor('c1').map(({ field, value }) => [field, value]), [['state', 'todo']]);
  assert.throws(() => keep.book.undo(undo), /no longer be undone/);
});

test('what is done stays a year, and of what was dropped only the id stays after 30 days', async (t) => {
  const keep = await open(t);
  keep.send({ tasks: [task('plants', { state: 'done' }), task('secret plan', { state: 'proposed' })] });
  keep.book.change('Dropped', { [keep.one('secret plan').id]: { removed: true } });
  keep.send({ confirm: [keep.book.changesFor('c1')[0].n] });
  keep.app.clock.at += 31 * DAY;
  keep.send({ tasks: [task('new')] });
  assert.equal(JSON.stringify(keep.app.store.readRecords('work')).includes('"title":"secret plan"'), false);
  assert.match(keep.send({ tasks: [task('secret plan', { state: 'proposed' })] }).refused[0].why, /dropped/);
  assert.ok(keep.one('plants'));
  keep.app.clock.at += 335 * DAY;
  keep.send({ tasks: [task('newer')] });
  assert.equal(keep.one('plants'), undefined);
});

test('a restore brings entries back, but nothing removed since and no change that was confirmed', async (t) => {
  const keep = await open(t);
  keep.send({ tasks: [task('plants'), task('shed'), task('gate')] });
  keep.book.add({ title: 'My own' });
  keep.book.change('Ticked off a task', { [keep.one('plants').id]: { state: 'done' } });
  keep.book.change('Ticked off a task', { [keep.one('gate').id]: { state: 'done' } });
  await keep.backups.daily();
  keep.app.clock.at += 60_000;
  const [first] = keep.book.changesFor('c1');
  keep.send({ confirm: [first.n] });
  keep.book.change('Removed a task', { [keep.one('shed').id]: { removed: true } });
  keep.send({ tasks: [task('newer')] });
  const { holds, goes, staysDeleted } = await look({ dataDir: keep.app.dataDir, backup: (await keep.backups.list())[0] });
  assert.deepEqual([holds.work, goes.work, staysDeleted.work], [3, { count: 1, titles: ['newer'] }, 1]);
  await keep.back();
  assert.deepEqual(keep.book.list().map(({ title, state }) => [title, state]).sort(), [['My own', 'todo'], ['gate', 'done'], ['plants', 'done']]);
  assert.deepEqual(keep.book.changesFor('c1').map(({ id, field }) => [id, field]), [['gate', 'state'], ['shed', 'removed']]);
  keep.book.change('Changed', { [keep.one('gate').id]: { state: 'doing' } });
  assert.ok(keep.book.changesFor('c1').at(-1).n > first.n + 2, 'No number comes twice.');
});

test('after a restore no revision from before counts, also not for an entry that is made again', async (t) => {
  const keep = await open(t);
  keep.send({ tasks: [task('plants')] });
  await keep.backups.daily();
  for (let revision = 1; revision < 4; revision += 1) keep.send({ tasks: [{ id: 'plants', revision, title: `Plants ${revision}` }] });
  keep.send({ tasks: [task('newer')] });
  keep.send({ tasks: [{ id: 'newer', revision: 1, title: 'Newer 2' }] });
  await keep.back();
  const [{ revision: now }] = keep.book.list();
  assert.ok(now > 4, `${now}`);
  const tryAll = (id) => { for (let revision = 1; revision <= 4; revision += 1) assert.equal(keep.send({ tasks: [{ id, revision, title: 'Old words' }] }).refused.length, 1, `${id} ${revision}`); };
  tryAll('plants');
  tryAll('newer');
  keep.send({ tasks: [task('newer')] });
  tryAll('newer');
  assert.deepEqual(keep.send({ tasks: [{ id: 'plants', revision: now, title: 'New words' }] }).refused, []);
  // Also with a second restore of the same backup.
  const { revision } = keep.book.list().find(({ ref }) => ref === 'plants');
  await keep.back();
  assert.equal(keep.send({ tasks: [{ id: 'plants', revision, title: 'Old words' }] }).refused.length, 1);
});

test('a removed task leaves the backups after 30 days', async (t) => {
  const keep = await open(t);
  const { id } = keep.book.add({ title: 'Surprise' });
  await keep.backups.daily();
  const [{ dir }] = await keep.backups.list();
  const isInBackup = async () => {
    const copy = await tempDir(t);
    await extractBackupDatabase(dir, path.join(copy, DATABASE_FILE));
    const db = openCopy(copy);
    const has = openTable(db, 'work').read().has(id);
    db.close();
    return has;
  };
  keep.book.change('Removed a task', { [id]: { removed: true } });
  await keep.app.live(29);
  assert.equal(await isInBackup(), true);
  await keep.app.live(2);
  await until(async () => !(await isInBackup()), 'the copy without it');
});

test('tasks and projects are in the export, for programs and to read, without what was removed', async (t) => {
  const keep = await open(t);
  keep.send({ tasks: [task('all', { title: 'Water *all* plants', link: 'https://site.example/1' }), task('Gone')], projects: [{ id: 'garden', title: 'Garden', doneLooksLike: 'Beds planted.', next: 'Buy seeds' }] });
  keep.book.change('Removed a task', { [keep.one('Gone').id]: { removed: true } });
  keep.book.change('Ticked', { [keep.book.add({ title: 'My own' }).id]: { state: 'done' } });
  const { files } = await collectExport({ dataDir: keep.app.dataDir });
  const data = JSON.parse(files.find(({ name }) => name === 'counterphase.json').text);
  assert.deepEqual([data.work.map(({ title }) => title).sort(), data.more], [['Garden', 'My own', 'Water *all* plants'], {}]);
  assert.equal(files.find(({ name }) => name === 'Tasks and projects.md').text, '# Tasks and projects\n\n## Tasks\n\n- [ ] Water \\*all\\* plants · 2026-12-13 · https://site.example/1 · from Claude Code\n\n## Projects\n\n- [ ] Garden · next: Buy seeds · from Claude Code\n\n## Done\n\n- [x] My own · 2026-12-13\n');
});

test('“delete everything” takes tasks, projects and what was chosen about them', async (t) => {
  const app = await openReaders(t, { accounts: [], modules: [keepModule, work] });
  await app.person('/api/work/add', { title: 'Surprise' });
  await app.person('/api/work/settings', { isShared: true });
  assert.ok((await fs.readdir(path.join(app.dataDir, 'modules'))).includes('work.json'));
  assert.equal((await app.person('/api/keep/delete-all', { confirm: 'delete everything' })).status, 202);
  const all = async () => (await Promise.all((await fs.readdir(app.dataDir, { recursive: true, withFileTypes: true }).catch(() => [])).filter((one) => one.isFile()).map((one) => fs.readFile(path.join(one.parentPath, one.name)).catch(() => Buffer.alloc(0))))).map(String).join();
  // Only once the server says so. While it closes, a word can be in no file for a moment, and then in the database again.
  const replaced = async () => (await app.person('/api/keep/backups').catch(() => null))?.body?.replaced;
  for (let i = 0; i < 400 && !(await replaced()); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await replaced())?.ok, true);
  assert.doesNotMatch(await all(), /Surprise|isShared/);
});

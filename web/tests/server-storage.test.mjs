import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { run as deleteData } from '../server/commands/delete-data.mjs';
import { exportData } from '../server/commands/export.mjs';
import { checkNode, openDatabaseForReading } from '../server/database.mjs';
import { EVENTS } from '../server/contract.mjs';
import { openFeedStore } from '../server/feed-store.mjs';

const T0 = Date.UTC(2026, 11, 13, 12);
const DAY = 86_400_000;
const FEED = { url: 'https://a.example/feed', title: 'Alpha' };
const ok = (at = T0) => ({ lastAttemptAt: at, lastSuccessAt: at, nextAttemptAt: at + 1, failures: 0, error: null });
const entry = (n, extra = {}) => ({ guid: `g${n}`, url: `https://a.example/${n}`, title: `Post ${n}`, author: '', excerpt: `Intro ${n}`, body: `Text of number ${n}.`, publishedAt: T0 - n * 60_000, ...extra });
const mail = (n) => ({ externalId: `m${n}`, kind: 'mail', sourceLabel: 'Home', title: `Letter ${n}`, author: 'Zora', body: `quokkamail ${n}`, publishedAt: T0 - n });
const note = (n, body) => ({ id: `note-local-${n}`, title: `Note ${n}`, body, status: 'active' });

async function tempDir(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-db-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}
async function open(t, dataDir, now = () => T0) {
  const store = await openFeedStore({ dataDir, now });
  t.after(() => store.close());
  return store;
}
async function filesWith(dir, text) {
  const found = [];
  for (const name of await fs.readdir(dir, { recursive: true })) {
    const file = path.join(dir, name);
    if ((await fs.stat(file)).isFile() && (await fs.readFile(file)).includes(text)) found.push(name);
  }
  return found.sort();
}

/** What the version before this one wrote. */
const OLD = {
  items: {
    format: 'counterphase-server-items-1',
    feeds: { [FEED.url]: { ...ok(), startsAt: 0, etag: '"x"' } },
    items: [
      { id: `feed-${'a'.repeat(24)}`, feedUrl: FEED.url, guid: 'g1', linkKey: 'a.example/1', url: 'https://a.example/1', title: 'Café broken \ud83d', author: '', excerpt: '', body: 'One\u0000two 👩‍👩‍👧', publishedAt: T0, lastSeenAt: T0, alsoIn: ['https://b.example/feed'] },
      { id: `src-${'b'.repeat(24)}`, feedUrl: 'source:mail:home', sourceId: 'mail:home', sourceLabel: 'Home', guid: 'm1', linkKey: '', kind: 'mail', title: '', author: 'Zora', excerpt: 'x', body: 'y', publishedAt: T0 - 1, lastSeenAt: T0, media: { url: 'https://a.example/x.mp3', mimeType: 'audio/mpeg' }, extra: { answered: false } },
    ],
  },
  state: {
    format: 'counterphase-server-state-1',
    items: { [`feed-${'a'.repeat(24)}`]: { saved: true, read: false, userNote: 'my thought', savedBucket: 'someday', updatedAt: T0 }, [`feed-${'c'.repeat(24)}`]: { status: 'done', updatedAt: T0 } },
    notes: { 'note-local-1': { ...note(1, 'Buy milk'), createdAt: T0 - 5, updatedAt: T0 } },
  },
};
const writeOld = async (dir, { items = OLD.items, state = OLD.state } = {}) => {
  await fs.writeFile(path.join(dir, 'items.json'), JSON.stringify(items));
  await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify(state));
};

test('storage: data from the JSON files moves completely, the files stay for two weeks, and an older version in between loses nothing', async (t) => {
  const dataDir = await tempDir(t);
  await writeOld(dataDir);
  let at = T0;
  let store = await openFeedStore({ dataDir, now: () => at });
  const [first, second, ...rest] = store.listItems([FEED]);
  assert.deepEqual(rest.map(({ title }) => title), ['Note 1']);
  assert.deepEqual([first.title.toWellFormed(), first.body, first.saved, first.read, first.userNote, first.savedBucket], ['Café broken �', 'One\u0000two 👩‍👩‍👧', true, false, 'my thought', 'someday']);
  assert.deepEqual([second.kind, second.title, second.extra, second.media.mimeType], ['mail', '', { answered: false }, 'audio/mpeg']);
  assert.equal(store.getItem(OLD.items.items[0].id).alsoIn[0], 'https://b.example/feed');
  assert.equal(store.getFeedStatus(FEED.url).etag, '"x"');
  assert.equal(await fs.readFile(path.join(dataDir, 'state.json'), 'utf8'), JSON.stringify(OLD.state), 'the old file is untouched');
  const before = JSON.parse(JSON.stringify(store.listItems([FEED])).replace('\\ud83d', '\ufffd'));
  await store.close();
  store = await openFeedStore({ dataDir, now: () => at });
  assert.deepEqual(store.listItems([FEED]), before);

  // Changed here, then the person goes back for a moment and changes other things there.
  at += 1000;
  await store.applyChanges({ changes: [{ id: first.id, pinned: true }], notes: [note(2, 'New here')] });
  await store.close();
  const state = structuredClone(OLD.state);
  state.items[second.id] = { saved: true, updatedAt: at };
  state.items[first.id].userNote = 'older, so it loses';
  state.notes['note-local-1'] = { ...state.notes['note-local-1'], body: 'Buy oat milk', updatedAt: at };
  await writeOld(dataDir, { state });
  store = await openFeedStore({ dataDir, now: () => at });
  const merged = new Map(store.listItems([FEED]).map((item) => [item.id, item]));
  assert.deepEqual([merged.get(first.id).pinned, merged.get(first.id).userNote, merged.get(second.id).saved], [true, 'my thought', true]);
  assert.deepEqual([merged.get('note-local-1').body, merged.get('note-local-2').body], ['Buy oat milk', 'New here']);
  await store.maintain();
  assert.ok((await fs.readdir(dataDir)).includes('items.json'));
  at += 15 * DAY;
  await store.maintain();
  assert.deepEqual((await fs.readdir(dataDir)).filter((name) => name.endsWith('.json')), []);
  await store.close();
});

test('storage: a move that is stopped at any moment starts again, and nothing is lost', async (t) => {
  const items = Array.from({ length: 1500 }, (_, n) => ({ ...OLD.items.items[0], id: `feed-${n.toString(16).padStart(24, '0')}`, guid: `g${n}`, linkKey: `a/${n}`, title: `T${n}`, body: `word${n} `.repeat(400) }));
  const script = `import { openFeedStore } from ${JSON.stringify(new URL('../server/feed-store.mjs', import.meta.url).href)};
    process.stdout.write('go'); await openFeedStore({ dataDir: process.argv[1], now: () => ${T0} }); process.stdout.write('done'); setInterval(() => {}, 1000);`;
  let early = 0;
  for (const wait of [5, 25, 60, 110, 180, 300]) {
    const dataDir = await tempDir(t);
    await writeOld(dataDir, { items: { ...OLD.items, items } });
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, dataDir], { stdio: ['ignore', 'pipe', 'inherit'] });
    let text = '';
    child.stdout.on('data', (chunk) => {
      text += chunk;
      if (text === 'go') setTimeout(() => child.kill('SIGKILL'), wait);
    });
    await new Promise((resolve) => child.once('exit', resolve));
    if (!text.includes('done')) early += 1;
    const store = await openFeedStore({ dataDir, now: () => T0 });
    assert.deepEqual(store.recoveredFiles, []);
    assert.equal(store.search('word1499').length, 1);
    assert.ok(store.getItem(items[1499].id) && store.getItem(items[0].id));
    assert.equal(store.listItems([FEED]).find(({ id }) => id === 'note-local-1').body, 'Buy milk');
    await store.close();
  }
  assert.ok(early > 0, 'at least one was stopped during the move');
});

test('storage: a damaged database is kept aside and the daily copy takes its place', async (t) => {
  const dataDir = await tempDir(t);
  let store = await openFeedStore({ dataDir, now: () => T0 });
  await store.applyChanges({ notes: [note(1, 'In the copy')] });
  await store.maintain();
  await store.applyChanges({ notes: [note(2, 'Later')] });
  await store.close();
  const file = path.join(dataDir, 'counterphase.db');
  for (const name of ['counterphase.db', 'counterphase.backup.db']) assert.equal((await fs.stat(path.join(dataDir, name))).mode & 0o077, process.platform === 'win32' ? 0o066 : 0);

  const damage = async (name) => {
    const bytes = await fs.readFile(name);
    bytes.fill(0x55, 100, 9000);
    await fs.writeFile(name, bytes);
  };
  await damage(file);
  store = await openFeedStore({ dataDir, now: () => T0 });
  assert.equal(store.recoveredFiles.length, 1);
  assert.ok(store.restoredAt > 0);
  assert.deepEqual(store.listItems([]).map(({ body }) => body), ['In the copy']);
  await store.close();

  await damage(file);
  await fs.writeFile(path.join(dataDir, 'counterphase.backup.db'), 'not a database at all, but long enough to look at');
  store = await openFeedStore({ dataDir, now: () => T0 + 1 });
  assert.deepEqual([store.recoveredFiles.length, store.restoredAt, store.listItems([]).length], [2, null, 0]);
  await store.applyChanges({ notes: [note(3, 'Works')] });
  await store.close();

  const db = new DatabaseSync(file);
  db.exec('PRAGMA user_version = 99');
  db.close();
  await assert.rejects(openFeedStore({ dataDir }), { code: 'storage_too_new' });
  assert.throws(() => checkNode('22.18.0'), { code: 'node_too_old' });
  checkNode('26.1.0');
});

test('storage: what is deleted is in no file any more', async (t) => {
  const dataDir = await tempDir(t);
  const state = structuredClone(OLD.state);
  state.notes['note-local-9'] = { ...note(9, 'quokkanote'), createdAt: T0, updatedAt: T0 };
  await writeOld(dataDir, { state });
  const store = await open(t, dataDir);
  await store.upsertItems('mail:work', [mail(1), mail(2)]);
  const [kept, gone] = store.listItems([]).filter(({ title }) => title.startsWith('Letter')).map(({ id }) => id);
  store.saveRecords({ ai_signals: { [gone]: { sourceKey: 'mail:work', source: 'quokkamail' } } });
  await store.applyChanges({ changes: [{ id: kept, saved: true }] });
  await store.maintain();
  // As the installer copies it before an update.
  const names = await fs.readdir(dataDir);
  await fs.mkdir(path.join(dataDir, 'backups', '1-before-2'), { recursive: true });
  for (const name of names) await fs.copyFile(path.join(dataDir, name), path.join(dataDir, 'backups', '1-before-2', name));
  await fs.mkdir(path.join(dataDir, 'modules'));
  await fs.writeFile(path.join(dataDir, 'modules', 'ai.json'), JSON.stringify({ format: 'counterphase-ai-1', results: {}, signals: { x: { sourceKey: 'mail:work', source: 'quokkamail' } } }));
  assert.ok((await filesWith(dataDir, 'quokkanote')).length >= 5, 'it was everywhere');

  await store.applyChanges({ deletedNotes: ['note-local-9'] });
  // It can be brought back for 30 days, unless the person wants it gone now. See server-keep-changes.test.mjs.
  await store.forgetChange(store.listChanges()[0].n);
  assert.deepEqual(await filesWith(dataDir, 'quokkanote'), []);
  assert.deepEqual(store.search('quokkanote'), []);
  store.events.on(EVENTS.sourceRemoved, () => store.saveRecords({ ai_signals: {} }));
  await store.removeSource('mail:work', { keepSaved: false });
  assert.deepEqual(await filesWith(dataDir, 'quokkamail'), []);

  const copies = await openDatabaseForReading(path.join(dataDir, 'backups', '1-before-2'));
  assert.equal(copies.prepare('SELECT count(*) AS n FROM notes').get().n, 1, 'the rest of the copy is still there');
  copies.close();
  assert.ok((await fs.readdir(dataDir)).includes('counterphase.backup.db'));
  const old = JSON.parse(await fs.readFile(path.join(dataDir, 'state.json'), 'utf8'));
  assert.deepEqual(Object.keys(old.notes), ['note-local-1']);
  await store.close();
  // The shorter old file is not mistaken for news.
  assert.equal((await open(t, dataDir)).listItems([]).some(({ id }) => id === 'note-local-9'), false);
});

test('storage: search finds words in titles, texts, names and notes, whatever is typed', async (t) => {
  const store = await open(t, await tempDir(t));
  await store.recordFetch(FEED.url, [entry(1, { title: 'Crème brûlée at home' }), entry(2, { body: 'A long text about sailing to Zürich.' }), entry(3)], ok());
  await store.upsertItems('mail:work', [mail(1)]);
  await store.applyChanges({ notes: [note(1, 'Sailing boots')], changes: [{ id: store.listItems([FEED]).find(({ title }) => title === 'Post 3').id, userNote: 'ask Ödön' }] });
  const titles = (text) => store.search(text).map(({ id }) => (store.getItem(id) || { title: 'Note 1' }).title);
  assert.deepEqual(titles('creme brul'), ['Crème brûlée at home']);
  assert.deepEqual(titles('ZURICH sail'), ['Post 2']);
  assert.deepEqual(titles('sailing').sort(), ['Note 1', 'Post 2']);
  assert.deepEqual([titles('zora'), titles('odon')], [['Letter 1'], ['Post 3']]);
  for (const text of ['', '   ', '"', '*', 'a" OR title:x', 'NEAR(', '-x', '\ud83d', 'x'.repeat(5000), null]) assert.ok(Array.isArray(store.search(text)), String(text));
  await store.applyChanges({ changes: [{ id: store.search('odon')[0].id, userNote: '' }], deletedNotes: ['note-local-1'] });
  assert.deepEqual([titles('odon'), titles('boots')], [[], []]);
});

test('storage: one click writes little, the same feed again writes no text, and a failed write changes nothing', async (t) => {
  const dataDir = await tempDir(t);
  const store = await open(t, dataDir);
  const entries = Array.from({ length: 25 }, (_, n) => entry(n, { body: `${n} ${'long text '.repeat(2000)}` }));
  await store.recordFetch(FEED.url, entries, ok());
  const log = path.join(dataDir, 'counterphase.db-wal');
  const written = async (work) => {
    const db = new DatabaseSync(path.join(dataDir, 'counterphase.db'));
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    await work();
    return (await fs.stat(log)).size;
  };
  const { id } = store.listItems([FEED])[0];
  assert.ok((await written(() => store.applyChanges({ changes: [{ id, read: true }] }))) < 40_000);
  assert.ok((await written(() => store.recordFetch(FEED.url, entries, ok(T0 + 1)))) < 150_000, 'the text alone is 500 KB');

  const other = new DatabaseSync(path.join(dataDir, 'counterphase.db'));
  other.exec('CREATE TRIGGER refuse BEFORE UPDATE ON states BEGIN SELECT RAISE(ABORT, \'full\'); END');
  await assert.rejects(store.applyChanges({ changes: [{ id, saved: true }] }), { code: 'storage_write' });
  assert.equal(store.getItem(id).state.saved, false);
  other.exec('DROP TRIGGER refuse');
  other.close();
  await store.applyChanges({ changes: [{ id, saved: true }] });
  assert.equal(store.getItem(id).state.saved, true);
});

test('storage: export has everything except secrets, and deleting all data leaves other files alone', async (t) => {
  const dataDir = await tempDir(t);
  await assert.rejects(exportData({ dataDir, folder: path.join(dataDir, 'out') }), { code: 'nothing_to_export' });
  const store = await open(t, dataDir);
  await store.recordFetch(FEED.url, [entry(1, { title: 'Post: "one"?' })], ok());
  const { id } = store.listItems([FEED])[0];
  await store.applyChanges({ changes: [{ id, saved: true, userNote: 'Nice' }], notes: [note(1, 'First'), { ...note(2, 'Second'), title: 'NOTE 1' }, { ...note(3, 'Third'), title: '../../up' }] });
  await fs.mkdir(path.join(dataDir, 'modules'));
  await fs.writeFile(path.join(dataDir, 'modules', 'mail.json'), JSON.stringify({ accounts: [{ id: '0123456789ab', type: 'mail', label: 'Home', secret: 'hush' }] }));
  await fs.writeFile(path.join(dataDir, 'modules', 'phone.key'), '"hush"');
  const folder = path.join(dataDir, 'my export');
  assert.deepEqual(await exportData({ dataDir, folder }), { folder, items: 1, notes: 4 });
  const data = JSON.parse(await fs.readFile(path.join(folder, 'counterphase.json'), 'utf8'));
  assert.deepEqual([data.items[0].state.userNote, data.notes.length, data.accounts], ['Nice', 3, [{ type: 'mail', label: 'Home' }]]);
  assert.deepEqual((await fs.readdir(path.join(folder, 'notes'))).sort(), ['NOTE 1 2.md', 'Note 1.md', 'Post one.md', 'up.md']);
  assert.equal(await fs.readFile(path.join(folder, 'notes', 'Post one.md'), 'utf8'), '# Post: "one"?\n\nhttps://a.example/1\n\nNice\n');
  assert.deepEqual(await filesWith(folder, 'hush'), []);
  await assert.rejects(exportData({ dataDir, folder }), { code: 'invalid_folder' });
  await store.close();

  const said = [];
  const removed = [];
  const credentials = { has: async () => true, remove: async (name) => removed.push(name) };
  const answer = (text) => ({ argv: [], dataDir, credentials, isTerminal: true, terminal: { print: (line) => said.push(line), ask: async () => text } });
  await assert.rejects(deleteData({ ...answer('delete everything'), isTerminal: false }), { code: 'needs_terminal' });
  await deleteData(answer('yes'));
  assert.deepEqual([said.at(-1), removed], ['Nothing was changed.', []]);
  await deleteData(answer('delete everything'));
  assert.deepEqual(removed, ['account-0123456789ab'], 'API keys belong to the usual folder only');
  assert.deepEqual(await fs.readdir(dataDir), ['my export']);
});

test('who made a change is kept, until the person changes it', async (t) => {
  const dataDir = await tempDir(t);
  let store = await open(t, dataDir);
  await store.recordFetch(FEED.url, [entry(1)], ok());
  const [{ id }] = store.listItems([FEED]);
  await store.applyChanges({ changes: [{ id, status: 'done', read: true }] }, { by: 'agent' });
  await store.close();
  store = await open(t, dataDir);
  assert.deepEqual(store.getItem(id).state.byAgent, ['status', 'read']);
  await store.applyChanges({ changes: [{ id, status: 'active' }] });
  assert.deepEqual(store.getItem(id).state.byAgent, ['read']);
});

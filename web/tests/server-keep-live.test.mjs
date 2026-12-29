/** Restoring while the server runs and a page is open. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { crc32, inflateRawSync } from 'node:zlib';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { DATABASE_GZ_FILE } from '../server/database.mjs';
import choices from '../server/modules/choices/index.mjs';
import { createKeepModule } from '../server/modules/keep/index.mjs';
import layout from '../server/modules/layout/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { startServer } from '../server/run-server.mjs';
import { createServerAdapter, openServerSession, SERVER_API } from '../src/adapter/serverAdapter.js';
import { tempDir } from './server-mail-helpers.mjs';

const note = (name) => ({ id: `note-local-${name}`, title: `Note ${name}`, body: `Words of ${name}` });

async function launch(t, { modules = [choices, sources, layout] } = {}) {
  const dataDir = await tempDir(t);
  await createConfigFile(dataDir).write({ format: CONFIG_FORMAT, ai: { type: 'none' }, interests: null, accounts: null, feeds: [] });
  const warnings = [];
  const removed = [];
  const keep = createKeepModule({ credentials: /** @type {any} */ ({ has: async () => true, remove: async (name) => void removed.push(name) }) });
  const running = await startServer({ dataDir, port: 0, modules: [...modules, keep], refreshInBackground: false, fetchFn: async () => assert.fail('no network'), onWarning: (text) => warnings.push(text) });
  t.after(() => running.close());
  const { origin, hash } = new URL(running.url);
  const call = (pathname, options = {}) => fetch(`${origin}${pathname}`, { ...options, headers: { ...options.headers, ...(options.method === 'POST' ? { Origin: origin } : {}) } });
  const adapter = createServerAdapter({ token: await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: call }), fetchFn: call });
  const ask = (name, body) => adapter.callFeature(`/api/keep/${name}`, body);
  /** The list, once the server says that the data was replaced. */
  const read = async () => {
    const { replaced } = await ask('backups');
    return { ...(await adapter.callFeature(SERVER_API.items)), replaced };
  };
  async function waitUntil(isDone) {
    for (let tries = 0; tries < 400; tries += 1) {
      const answer = await read().catch(() => null);
      if (answer && isDone(answer)) return answer;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return assert.fail('It took too long');
  }
  return { dataDir, adapter, ask, waitUntil, warnings, removed };
}

test('a restore from the open page keeps its access, and says how it went', async (t) => {
  const { dataDir, adapter, ask, waitUntil, warnings } = await launch(t);
  const save = (input) => adapter.callFeature(SERVER_API.state, input);
  const notes = ({ items }) => items.filter(({ kind }) => kind === 'note').map(({ title }) => title).sort();
  await save({ changes: [], notes: [note('then')], deletedNotes: [] });
  // The first backup is made at the start, so wait for it and make the next one hold the note.
  await ask('backups/settings', { on: false });
  for (const { id } of (await ask('backups')).backups) await fs.rm(path.join(dataDir, 'backups', 'daily', id), { recursive: true });
  const { backups: [daily], on } = await ask('backups/settings', { on: true });
  assert.equal(on, true);
  assert.equal(daily.kind, 'daily');
  assert.ok(daily.bytes > 0);

  await save({ changes: [], notes: [note('now')], deletedNotes: [] });
  const inside = await ask(`backups/look?id=${daily.id}`);
  assert.deepEqual([inside.holds.notes, inside.goes.notes.titles], [1, ['Note now']]);
  await ask('backups/restore', { id: daily.id });
  const after = await waitUntil(({ replaced }) => replaced);
  assert.deepEqual(notes(after), ['Note then']);
  assert.deepEqual([after.replaced.kind, after.replaced.ok], ['restore', true]);

  // It all works on the new data, and the way back is there.
  await save({ changes: [], notes: [note('after')], deletedNotes: [] });
  const { backups } = await ask('backups');
  const before = backups.find(({ kind }) => kind === 'restore');
  await ask('backups/restore', { id: before.id });
  const back = await waitUntil(({ replaced }) => replaced.at > after.replaced.at);
  assert.deepEqual(notes(back), ['Note now', 'Note then']);
  assert.deepEqual(warnings, []);
  await assert.rejects(ask('backups/restore', { id: '../../..' }), /no longer there/);
});

test('a damaged backup is refused before anything stops', async (t) => {
  const { dataDir, ask, adapter } = await launch(t);
  const { backups: [daily] } = await ask('backups/settings', { on: true });
  await fs.writeFile(path.join(dataDir, 'backups', 'daily', daily.id, DATABASE_GZ_FILE), 'Not a database. '.repeat(500));
  await assert.rejects(ask('backups/restore', { id: daily.id }));
  assert.equal((await ask('backups')).replaced, undefined);
});

/** The files of a ZIP, by name. Enough for our own: no comments and nothing larger than 4 GB. */
function unzip(bytes) {
  const files = {};
  const end = bytes.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  let at = bytes.readUInt32LE(end + 16);
  for (let left = bytes.readUInt16LE(end + 10); left > 0; left -= 1) {
    const [packed, size, nameLength] = [bytes.readUInt32LE(at + 20), bytes.readUInt32LE(at + 24), bytes.readUInt16LE(at + 28)];
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    const start = bytes.readUInt32LE(at + 42) + 30 + nameLength;
    const content = inflateRawSync(bytes.subarray(start, start + packed));
    assert.equal(content.length, size);
    assert.equal(crc32(content), bytes.readUInt32LE(at + 16));
    files[name] = content.toString('utf8');
    at += 46 + nameLength;
  }
  return files;
}

test('the export has everything that the person made, for programs and to read', async (t) => {
  const other = { id: 'other', async start({ store }) {
    await store.upsertItems('social:ada', [1, 2].map((n) => ({ externalId: String(n), kind: 'social', sourceLabel: 'Ada', title: `Post ${n} [x](javascript:1)`, body: `Long words ${n}`, url: `https://social.example/${n}`, publishedAt: Date.now() })));
    return {};
  } };
  const { ask, adapter, dataDir } = await launch(t, { modules: [choices, sources, layout, other] });
  const { items } = await adapter.callFeature(SERVER_API.items);
  const [post] = items.filter(({ kind }) => kind === 'social');
  await adapter.callFeature(SERVER_API.state, { changes: [{ id: post.id, saved: true, read: true, userNote: 'Mine' }], notes: [note('one'), note('two')] });
  await adapter.callFeature('/api/choices/private', { id: post.id, private: true, alwaysFor: 'sender' });
  await adapter.callFeature('/api/layout/change', { interests: ['boats'] });
  await ask('limits', { feedDays: 14 });
  // A table of another feature, which this one knows nothing about.
  const db = new DatabaseSync(path.join(dataDir, 'counterphase.db'));
  db.exec(`CREATE TABLE errands (id TEXT PRIMARY KEY, data TEXT); INSERT INTO errands VALUES ('r1', '{"title":"Call Bo"}')`);
  db.close();

  const answer = await ask('export');
  assert.match(answer.name, /^Counterphase \d{4}-\d\d-\d\d\.zip$/);
  const files = unzip(Buffer.from(answer.file, 'base64'));
  const data = JSON.parse(files['counterphase.json']);
  assert.deepEqual(data.notes.map(({ title, body }) => [title, body]).sort(), [['Note one', 'Words of one'], ['Note two', 'Words of two']]);
  const exported = data.items.find(({ id }) => id === post.id);
  assert.deepEqual([exported.state.saved, exported.state.userNote, exported.body], [true, 'Mine', post.body]);
  assert.ok(data.history.find(({ id }) => id === post.id).did.opened);
  assert.deepEqual(data.choices.filter(({ kind }) => kind === 'rule').map(({ value }) => value), ['social:ada']);
  assert.deepEqual([data.layout.interests, data.keeping.feedDays, data.more], [['boats'], 14, { errands: [{ id: 'r1', title: 'Call Bo' }] }]);
  assert.equal(files['notes/Note one.md'], '# Note one\n\nWords of one\n');
  const saved = Object.entries(files).find(([name]) => name.startsWith('saved/'))[1];
  assert.ok(saved.includes(post.body) && saved.includes('Your note: Mine') && saved.includes(post.sourceUrl));
  assert.ok(files['What you chose.md'].includes('- boats'));
  // The title of somebody else is no link.
  assert.match(files['History.md'], /\[Post \d \\\[x\\\]\(javascript:1\)\]\(<https:\/\/social\.example\/\d>\)/);
});

test('deleting all data leaves nothing of it, asks for the words first, and the page goes on', async (t) => {
  const { ask, adapter, dataDir, waitUntil, removed } = await launch(t);
  await adapter.callFeature(SERVER_API.state, { notes: [note('secret')] });
  await ask('backups/settings', { on: true });
  await fs.writeFile(path.join(dataDir, 'mine.txt'), 'Not of Counterphase');
  await fs.writeFile(path.join(dataDir, 'modules', 'mail.json'), JSON.stringify({ accounts: [{ id: '0123456789ab', type: 'mail', label: 'Home' }] }));
  await assert.rejects(ask('delete-all', { confirm: 'yes' }), /Type “delete everything”/);
  assert.equal((await adapter.callFeature(SERVER_API.items)).items.length, 1);

  await ask('delete-all', { confirm: 'Delete everything ' });
  const after = await waitUntil(({ replaced }) => replaced);
  assert.deepEqual([after.replaced.kind, after.replaced.ok, after.items], ['delete', true, []]);
  // The password of the account goes, and nothing is asked of its mailbox.
  assert.deepEqual(removed, ['account-0123456789ab']);
  for (const entry of await fs.readdir(dataDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) assert.equal((await fs.readFile(path.join(entry.parentPath, entry.name))).includes('secret'), false, entry.name);
  }
  assert.equal(await fs.readFile(path.join(dataDir, 'mine.txt'), 'utf8'), 'Not of Counterphase');
  await adapter.callFeature(SERVER_API.state, { notes: [note('new')] });
  assert.equal((await adapter.callFeature(SERVER_API.items)).items.length, 1);
});

test('a server that closes right after it started writes nothing afterwards, so what is deleted stays deleted', async (t) => {
  for (let i = 0; i < 5; i += 1) {
    const dataDir = await tempDir(t);
    const running = await startServer({ dataDir, port: 0, modules: [], refreshInBackground: false, onWarning: assert.fail });
    await running.close();
    const read = async () => (await fs.readdir(dataDir, { recursive: true })).sort();
    const before = await read();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(await read(), before);
  }
});

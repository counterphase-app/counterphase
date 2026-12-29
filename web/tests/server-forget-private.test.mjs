/** What became private after an AI saw it: everything made from it goes, also from the copies. The item stays. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { compressFile, decompressFile, writeBackup } from '../server/database.mjs';
import { mail } from './server-choices-helpers.mjs';
import { feedNamed, post, setUp, T0, until } from './server-edition-helpers.mjs';

const CLAUDE = { type: 'cli', cli: 'claude', model: 'default', effort: 'low' };
const AI_TABLES = ['ai_results', 'ai_signals', 'ai_state', 'based_on'];

/** Where an id still is, in the database and in every copy of it. */
async function tracesOf(id, dataDir) {
  const found = [];
  for (const name of (await fs.readdir(dataDir, { recursive: true })).filter((one) => /\.(db|db\.gz|json)$/.test(one))) {
    const file = name.replace(/\.gz$/, '.plain');
    if (file !== name) await decompressFile(path.join(dataDir, name), path.join(dataDir, file));
    if (file.endsWith('.json')) {
      const { items: _items, ...rest } = JSON.parse(await fs.readFile(path.join(dataDir, file), 'utf8'));
      if (JSON.stringify(rest).includes(id)) found.push(file);
      continue;
    }
    const db = new DatabaseSync(path.join(dataDir, file), { readOnly: true });
    for (const table of AI_TABLES) if (JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()).includes(id)) found.push(`${file} ${table}`);
    assert.equal(db.prepare('SELECT count(*) AS n FROM items WHERE id = ?').get(id).n, 1, `${file} keeps the item`);
    db.close();
    if (file !== name) await fs.rm(path.join(dataDir, file));
  }
  return found;
}

/** Both feeds read by an AI, with a signal, a finished event and a summary that was made from another item. */
async function readByAi(t) {
  const app = await setUp(t, { ai: CLAUDE, flushMs: 0 });
  for (const feed of app.feeds) await app.publish(feed, [1, 2, 3, 4].map((n) => post(feed, n, n / 10)));
  const running = await app.start();
  running.items();
  await until(() => app.feeds.every(({ title }) => app.store.readRecords('ai_results')[app.idOf(`birch ${title}1`)]?.summary), 'the AI');
  const [target, other] = [app.idOf('birch Alpha1'), app.idOf('cedar Beta2')];
  await app.store.applyChanges({ changes: [{ id: target, saved: true }, { id: target, status: 'done' }] });
  app.store.setBasis('summary', other, [other, target]);
  app.store.setBasis('conversation', 'talk-1', [target]);
  await running.call('POST /api/ai/front-page', { reason: 'new', from: running.page().id });
  running.items();
  // The safety copies: of today, from before an update, and the file of an older version.
  await new Promise((resolve) => setTimeout(resolve, 1100));
  await app.store.maintain();
  const live = path.join(app.dataDir, 'counterphase.db');
  const older = path.join(app.dataDir, 'backups', 'before-2');
  await fs.mkdir(older, { recursive: true });
  const db = new DatabaseSync(live);
  await writeBackup(db, older);
  db.close();
  await fs.rename(path.join(older, 'counterphase.backup.db'), path.join(older, 'counterphase.db'));
  // And one as they are now, compressed.
  const daily = path.join(app.dataDir, 'backups', 'daily', '1797163200000-daily');
  await fs.mkdir(daily, { recursive: true });
  await compressFile(path.join(older, 'counterphase.db'), path.join(daily, 'counterphase.db.gz'));
  const { results, signals } = { results: app.store.readRecords('ai_results'), signals: app.store.readRecords('ai_signals') };
  await fs.mkdir(path.join(older, 'modules'), { recursive: true });
  await fs.writeFile(path.join(older, 'modules', 'ai.json'), JSON.stringify({ format: 'counterphase-ai-1', results, signals, page: { id: 'x', top: [target], more: [], pool: [target] } }));
  return { ...app, running, target, other };
}

test('a mark deletes the summary, the signal, the places and what was made from it, everywhere', async (t) => {
  const { store, dataDir, model, target, other, running } = await readByAi(t);
  const before = await tracesOf(target, dataDir);
  for (const place of ['counterphase.db ai_results', 'counterphase.db ai_signals', 'counterphase.db ai_state', 'counterphase.db based_on', 'counterphase.backup.db ai_results', 'backups/before-2/counterphase.db ai_state', 'backups/before-2/modules/ai.json', 'backups/daily/1797163200000-daily/counterphase.db.plain ai_results']) assert.ok(before.includes(place), place);

  // So that nothing is read again before it is looked at.
  model.isOn = false;
  const seen = [];
  store.events.on('made-private', ({ ids, basedOn }) => seen.push({ ids, basedOn }));
  await store.choose([['mark', target, { at: T0, by: 'person' }]]);
  assert.deepEqual(await tracesOf(target, dataDir), []);
  assert.deepEqual(seen.map(({ ids }) => ids), [[target]]);
  assert.ok(seen[0].basedOn.some(({ type, id }) => type === 'conversation' && id === 'talk-1'), 'Ask will delete its conversation with this');
  assert.equal(store.readRecords('ai_results')[other]?.summary, undefined, 'the summary of the other item said something about it');
  assert.ok(Object.values(store.readRecords('ai_results')).filter(({ summary }) => summary).length > 2, 'the others stay');
  const shown = running.items().find(({ id }) => id === target);
  assert.deepEqual([shown.saved, shown.status, shown.private, shown.why], [true, 'done', { by: 'item' }, undefined], 'the item keeps what the person did');
  assert.ok(!shown.gist.startsWith('About'), 'and loses the summary');
  model.isOn = true;
});

test('a rule for a source deletes what was learnt from items that are gone too', async (t) => {
  const { store, dataDir, running, feeds, target } = await readByAi(t);
  assert.ok(store.readRecords('ai_signals')[target]);
  await store.choose([['rule', `sender:${feeds[0].url}`, { type: 'sender', value: feeds[0].url, label: 'Alpha', at: T0, by: 'person' }]]);
  assert.deepEqual(Object.values(store.readRecords('ai_signals')).filter(({ sourceKey }) => sourceKey === feeds[0].url), []);
  assert.deepEqual(await tracesOf(target, dataDir), []);
  assert.deepEqual((await running.learnt()).Alpha, undefined);
});

test('what becomes private before the results of the AI are written is never written', async (t) => {
  // The usual wait: what the AI made is in memory for some seconds.
  const app = await setUp(t, { ai: CLAUDE });
  const [alpha] = app.feeds;
  await app.publish(alpha, [1, 2, 3, 4].map((n) => post(alpha, n, n / 10)));
  const running = await app.start();
  const target = app.idOf('birch Alpha1');
  await until(() => running.items().find(({ id }) => id === target)?.summaryBy, 'the summary in memory');
  assert.equal(app.store.readRecords('ai_results')[target], undefined, 'not written yet');
  app.model.isOn = false;
  await app.store.choose([['mark', target, { at: T0, by: 'person' }]]);
  assert.equal(running.items().find(({ id }) => id === target).summaryBy, undefined);
  app.model.isOn = true;
  await running.stop();
  assert.ok(app.store.readRecords('ai_results')[app.idOf('cedar Alpha2')]?.summary, 'the others are written');
  assert.deepEqual(await tracesOf(target, app.dataDir), []);
});

test('what becomes private while the AI reads it leaves nothing behind', async (t) => {
  const app = await setUp(t, { ai: CLAUDE, flushMs: 0 });
  app.model.isOn = false;
  const [alpha] = app.feeds;
  await app.publish(alpha, [1, 2, 3, 4].map((n) => post(alpha, n, (5 - n) / 10)));
  const running = await app.start();
  running.items();
  const id = app.idOf('ember Alpha4');
  try {
    await until(() => app.model.reading.has('ember Alpha4'), 'the target to reach the model');
    await until(() => app.store.readRecords('ai_results')[id]?.state === 'sent', 'the record that it was sent');
    await app.store.choose([['mark', id, { at: T0, by: 'person' }]]);
  } finally {
    app.model.isOn = true;
  }
  await until(() => app.store.readRecords('ai_results')[app.idOf('cedar Alpha2')]?.summary, 'the answer');
  assert.deepEqual(await tracesOf(id, app.dataDir), []);
});

test('a mail that was open becomes private with a later answer in its conversation, and after a run of an older version', async (t) => {
  const app = await setUp(t, { feeds: [feedNamed('Alpha')] });
  const source = 'mail:home';
  await app.store.choose([['account', source, { ai: 'agent' }], ['rule', 'domain:two.example', { type: 'domain', value: 'two.example', label: 'two.example', at: T0, by: 'person' }]]);
  await app.store.upsertItems(source, [mail('one')]);
  const running = await app.start();
  const id = app.idOf('Letter one');
  await running.call('POST /api/ai/mattered', { id, mattered: true });
  assert.equal(app.store.privacy.isPrivate(id), false);
  await app.store.upsertItems(source, [mail('two', { sender: 'bo@two.example', thread: ['two', 'one'] })]);
  assert.equal(app.store.privacy.isPrivate(id), true);
  await running.stop();
  assert.deepEqual(await tracesOf(id, app.dataDir), []);

  // An older version does not know the choice and learns from it again.
  app.store.saveRecords({ ai_signals: { [id]: { sourceKey: source, source: 'Mail', did: 'saved', act: 'saved', value: 1, at: T0 } } });
  assert.ok((await tracesOf(id, app.dataDir)).length);
  await app.start();
  await app.store.flush();
  assert.deepEqual(await tracesOf(id, app.dataDir), []);
});

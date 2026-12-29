/** What the person highlighted is kept like a note: with its text, in the export and the backups, and deleted is deleted. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { collectExport } from '../server/commands/export.mjs';
import { openDatabaseForReading } from '../server/database.mjs';
import { createKeepModule } from '../server/modules/keep/index.mjs';
import { openMarks } from '../server/modules/reading/marks.mjs';
import { article, openKeep, T0 } from './server-keep-helpers.mjs';
import { FEED, openPaper } from './server-reading-helpers.mjs';

const idOfMark = (n) => `hl-${String(n).padStart(16, '0')}`;

async function open(t, names) {
  const keep = createKeepModule({ credentials: /** @type {any} */ ({ has: async () => false, remove: async () => {} }) });
  const app = await openPaper(t, { entries: names.map((id) => ({ id })), modules: [keep] });
  const ask = async (name, body) => {
    const answer = await app.person(`/api/${name}`, body);
    assert.ok(answer.status < 300, `${name}: ${answer.text}`);
    return answer.body;
  };
  const items = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await app.idOf(`About ${name}`)])));
  const marks = Object.fromEntries(names.map((name, n) => [name, { id: idOfMark(n + 1), item: items[name], quote: `Passage of ${name}`, before: '', note: `Thought on ${name}` }]));
  return {
    ...app, ask, items, marks,
    put: (name, more) => ask('reading/highlight', { ...marks[name], ...more }),
    remove: (name, more) => ask('reading/highlight/remove', { id: marks[name].id, ...more }),
    /** @returns {Promise<string[]>} */
    quotes: async () => (await ask('reading/highlights')).highlights.map(({ quote }) => quote.split(' ').at(-1)).sort(),
    changes: async () => (await ask('keep/changes')).changes.filter(({ kind }) => kind === 'highlight'),
    /** One backup, of now. */
    async backUp() {
      // The server makes one when it starts. This waits for that.
      await ask('keep/backups/settings', { on: true });
      await ask('keep/backups/settings', { on: false });
      await fs.rm(path.join(app.dataDir, 'backups', 'daily'), { recursive: true, force: true });
      return (await ask('keep/backups/settings', { on: true })).backups[0];
    },
    async restore(id, after = 0) {
      await ask('keep/backups/restore', { id });
      for (let tries = 0; tries < 600; tries += 1) {
        const { replaced } = (await app.person('/api/keep/backups').catch(() => null))?.body || {};
        if (replaced?.at > after) return assert.equal(replaced.ok, true);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return assert.fail('The restore took too long');
    },
  };
}

async function basesIn(dataDir) {
  const db = await openDatabaseForReading(dataDir);
  try {
    return db.prepare("SELECT id, item FROM based_on WHERE type = 'highlight' ORDER BY id").all().map(({ id, item }) => [id, item]);
  } finally {
    db.close();
  }
}

test('a restore brings highlights back, but not one that was deleted since, and private stays private', async (t) => {
  const app = await open(t, ['kept', 'deleted', 'closed', 'returned', 'newer']);
  for (const name of ['kept', 'deleted', 'closed', 'returned']) await app.put(name);
  await app.ask('reading/place', { id: app.items.kept, block: 3, progress: 0.2 });
  const backup = await app.backUp();
  const before = (await app.ask('reading/highlights')).changes;

  await app.remove('deleted', { isWish: true });
  await app.remove('returned');
  await app.put('returned');
  await app.put('newer');
  await app.put('kept', { note: 'Spoilt' });
  await app.ask('reading/place', { id: app.items.kept, block: 9, progress: 0.6 });
  assert.ok((await app.agent('/api/items')).text.includes('About closed'));
  await app.ask('choices/private', { id: app.items.closed, private: true });

  const { holds, goes, staysDeleted } = await app.ask(`keep/backups/look?id=${backup.id}`);
  assert.deepEqual([holds.highlights, staysDeleted.highlights], [3, 1]);
  assert.deepEqual([goes.highlights.titles, goes.changedHighlights.titles], [['Passage of newer'], ['Passage of kept']]);

  await app.restore(backup.id);
  assert.deepEqual(await app.quotes(), ['closed', 'kept', 'returned']);
  const { highlights, changes } = await app.ask('reading/highlights');
  assert.equal(highlights.find(({ id }) => id === app.marks.kept.id).note, 'Thought on kept');
  assert.notEqual(changes, before, 'an open page looks again');
  assert.deepEqual(await basesIn(app.dataDir), ['kept', 'closed', 'returned'].map((name) => [app.marks[name].id, app.items[name]]));
  assert.equal((await app.ask('items')).items.find(({ id }) => id === app.items.kept).readPlace.block, 9, 'where they stopped is as it is now');

  const seen = await app.agent('/api/items');
  assert.equal(seen.status, 200);
  assert.ok(seen.text.includes('About kept') && !seen.text.includes('About closed'), 'made private since');
  for (const word of ['Passage of', 'Thought on', 'Spoilt']) assert.ok(!seen.text.includes(word), word);
  assert.equal((await app.agent('/api/reading/highlights')).status, 403);

  // What the person deleted is still in “Recently changed”, and comes back from there.
  const [row] = await app.changes();
  await app.ask('keep/changes/undo', { n: row.n });
  assert.deepEqual(await app.quotes(), ['closed', 'deleted', 'kept', 'returned']);
  const { replaced } = await app.ask('keep/backups');
  await app.restore(backup.id, replaced.at);
  assert.deepEqual(await app.quotes(), ['closed', 'deleted', 'kept', 'returned'], 'it is no longer deleted');
});

test('a removed highlight is in “Recently changed”, and Undo brings it back whole in both places', async (t) => {
  const app = await open(t, ['one', 'two']);
  await app.put('one');
  await app.put('two');
  const [{ at }] = (await app.ask('reading/highlights')).highlights;
  await app.remove('two');
  assert.deepEqual(await app.changes(), [], 'it became part of a longer one, or Undo removed it');
  await app.remove('one', { isWish: true });
  const [row] = await app.changes();
  assert.deepEqual([row.label, row.title, row.by, row.undone], ['Removed the highlight', 'About one', 'person', undefined]);
  assert.equal((await app.agent('/api/keep/changes')).status, 403);
  await app.put('one');
  assert.ok((await app.changes())[0].undone, 'Undo on the page counts here too');

  await app.remove('one', { isWish: true });
  await app.ask('keep/changes/undo', { n: (await app.changes())[0].n });
  const [back] = (await app.ask('reading/highlights')).highlights;
  assert.deepEqual([back.quote, back.note, back.title, back.source, back.item], ['Passage of one', 'Thought on one', 'About one', FEED.title, app.items.one]);
  assert.ok(back.at <= at + 60_000 && (await app.changes()).every(({ undone }) => undone));
  assert.deepEqual(await basesIn(app.dataDir), [[app.marks.one.id, app.items.one]]);
});

test('the export has the highlights for programs and to read, and not what was removed', async (t) => {
  const app = await open(t, ['one', 'two']);
  await app.put('one', { quote: 'See [this](javascript:1)\n# now' });
  await app.put('two');
  await app.remove('two', { isWish: true });
  const { files } = await collectExport({ dataDir: app.dataDir });
  const data = JSON.parse(files.find(({ name }) => name === 'counterphase.json').text);
  assert.deepEqual(data.reading.highlights.map(({ id, note }) => [id, note]), [[app.marks.one.id, 'Thought on one']]);
  assert.deepEqual(data.basedOn.filter(({ type }) => type === 'highlight').map(({ id, item }) => [id, item]), [[app.marks.one.id, app.items.one]]);
  const { text } = files.find(({ name }) => name === 'Highlights.md');
  assert.equal(text, `# Highlights\n\n## [About one](<https://paper.example/one>) · ${FEED.title}\n\n> See \\[this\\](javascript:1) \\# now\n\nThought on one\n`);
  for (const file of files) assert.ok(!file.text.includes('Passage of two'), file.name);
});

test('clearing the history leaves a highlight of an item that is gone, in the backups too', async (t) => {
  const app = await openKeep(t);
  await app.feed([article('old', T0)]);
  const { id } = app.find('old');
  await app.change(id, { read: true });
  await app.live(60);
  assert.equal(app.store.hasItem(id), false);
  // Undo brought it back when its item had gone already.
  const mark = { id: idOfMark(1), item: id, quote: 'q', before: '', note: '', at: T0, title: 'old', source: '' };
  app.store.setBasis('highlight', mark.id, [id]);
  const copy = path.join(app.dataDir, 'backups', 'daily', `${T0}-daily`, 'modules', 'reading.json');
  await fs.mkdir(path.dirname(copy), { recursive: true });
  await fs.writeFile(copy, JSON.stringify({ highlights: [mark, { ...mark, id: idOfMark(2) }], places: { [id]: { block: 1, progress: 0.5 } } }));
  await app.store.clearHistory();
  const saved = JSON.parse(await fs.readFile(copy, 'utf8'));
  assert.deepEqual([saved.highlights.map((one) => one.id), saved.places], [[mark.id], {}], 'the other one is not there any more');
});

test('the highlights of a source go with it, from the backups too', async (t) => {
  const app = await open(t, ['one']);
  await app.put('one');
  await app.store.upsertItems('social:ada', [{ externalId: 'p', kind: 'social', sourceLabel: 'Ada', title: 'Post p', body: 'Xyzzy words', publishedAt: Date.now() }]);
  const item = await app.idOf('Post p');
  await app.ask('reading/highlight', { ...app.marks.one, id: idOfMark(2), item, quote: 'Xyzzy' });
  const { id } = await app.backUp();
  await app.store.removeSource('social:ada');
  const saved = await fs.readFile(path.join(app.dataDir, 'backups', 'daily', id, 'modules', 'reading.json'), 'utf8');
  assert.ok(saved.includes('Passage of one') && !saved.includes('Xyzzy'));
  assert.deepEqual(await app.quotes(), ['one']);
  assert.deepEqual(await basesIn(app.dataDir), [[app.marks.one.id, app.items.one]]);
});

test('the text stays for as long as something in it is highlighted', async (t) => {
  const app = await openKeep(t);
  await app.feed(['old', 'new', 'plain'].map((name) => article(name, T0)));
  const ids = { old: app.find('old').id, new: app.find('new').id, plain: app.find('plain').id };
  const mark = (name, n) => ({ id: idOfMark(n), item: ids[name], quote: 'q', before: '', note: '', at: T0, title: name, source: '' });
  // From before this was written down.
  let file = { highlights: [mark('old', 1), { ...mark('old', 3), item: 'broken' }] };
  const settings = /** @type {any} */ ({ read: async () => file, write: async (value) => void (file = value) });
  const marks = await openMarks(/** @type {any} */ ({ settings, store: app.store, now: () => app.clock.at }));
  await marks.putHighlight(mark('new', 2), { title: 'new', source: '' });
  await app.live(60);
  assert.deepEqual([app.store.hasItem(ids.old), app.store.hasItem(ids.new), app.store.hasItem(ids.plain)], [true, true, false]);
  await marks.removeHighlight(idOfMark(2));
  await app.live(1);
  assert.deepEqual([app.store.hasItem(ids.old), app.store.hasItem(ids.new)], [true, false]);
});

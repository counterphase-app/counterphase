/** “Recently changed”: who did what in the last 30 days, and Undo for each. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import keep from '../server/modules/keep/index.mjs';
import layout from '../server/modules/layout/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { article, DAY, openKeep, T0 } from './server-keep-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { daysAgo, rss } from './server-sources-helpers.mjs';

const told = (list) => list.map(({ label, title, count = 1, by, undone }) => [label, title, count, by, Boolean(undone)]);
const note = (id, body, more = {}) => ({ id: `note-local-${id}`, title: `Note ${id}`, body, status: 'active', ...more });
const noRequest = () => assert.fail('no request');

async function filesWith(dir, word) {
  const files = (await fs.readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  const found = [];
  for (const entry of files) if ((await fs.readFile(path.join(entry.parentPath, entry.name))).includes(word)) found.push(entry.name);
  return found;
}

test('each change says who did it, and each can be undone, whatever came later', async (t) => {
  const app = await openKeep(t);
  await app.feed(['a', 'b', 'c'].map((name) => article(name, T0)));
  const id = Object.fromEntries(['a', 'b', 'c'].map((name) => [name, app.find(name).id]));
  await app.change(id.a, { saved: true, savedBucket: 'top-picks', read: true });
  await app.change(id.a, { status: 'done' }, 'ask');
  await app.store.applyChanges({ changes: [id.b, id.c].map((one) => ({ id: one, status: 'done' })) }, { by: 'agent' });
  await app.store.applyChanges({ changes: [{ id: id.b, pinned: true }] }, { by: 'rule', because: 'Always pin Ada' });
  await app.change(id.c, { read: true });
  const list = app.store.listChanges();
  assert.deepEqual(told(list), [
    ['Pinned to Brief', 'Article b', 1, 'rule', false], ['Marked as done', 'Article b', 2, 'agent', false], ['Marked as done', 'Article a', 1, 'ask', false], ['Saved', 'Article a', 1, 'person', false],
  ], 'reading is no change');
  assert.equal(list[0].because, 'Always pin Ada');

  // The first one, while three came later.
  await app.restart();
  await app.store.undoChange(list[3].n, noRequest);
  assert.deepEqual([app.find('a').saved, app.find('a').status, app.find('a').read], [false, 'done', true]);
  await app.store.undoChange(list[1].n, noRequest);
  assert.deepEqual([app.find('b').status, app.find('c').status, app.find('b').pinned], ['active', 'active', true]);
  assert.deepEqual(told(app.store.listChanges()).map(([label, , , , undone]) => [label, undone]), [['Pinned to Brief', false], ['Marked as done', true], ['Marked as done', false], ['Saved', true]]);
  await assert.rejects(app.store.undoChange(list[1].n, noRequest), { code: 'not_found' });
});

test('something that changed again goes first, and Undo on the page counts here too', async (t) => {
  const app = await openKeep(t);
  await app.feed([article('a', T0)]);
  const { id } = app.find('a');
  await app.change(id, { status: 'later' });
  await app.change(id, { status: 'done' });
  const [second, first] = app.store.listChanges();
  assert.deepEqual([second.isBlocked, first.isBlocked], [false, true]);
  await assert.rejects(app.store.undoChange(first.n, noRequest), { code: 'conflict' });
  await app.store.undoChange(second.n, noRequest);
  assert.equal(app.find('a').status, 'later');
  await app.store.undoChange(first.n, noRequest);
  assert.equal(app.find('a').status, 'active');

  await app.change(id, { saved: true });
  await app.change(id, { saved: false });
  assert.deepEqual(told(app.store.listChanges())[0], ['Saved', 'Article a', 1, 'person', true]);
  // What an agent takes back of the person's is a change of its own.
  await app.change(id, { pinned: true });
  await app.change(id, { pinned: false }, 'agent');
  assert.deepEqual(told(app.store.listChanges()).slice(0, 2), [['Unpinned', 'Article a', 1, 'agent', false], ['Pinned to Brief', 'Article a', 1, 'person', false]]);
});

test('a deleted note comes back whole for 30 days, and is then in no file any more', async (t) => {
  const app = await openKeep(t);
  await app.feed([article('a', T0)]);
  const { id } = app.find('a');
  await app.store.applyChanges({ notes: [note(1, 'A wombat.', { pinned: true, basedOn: [id] }), note(2, 'Made of it.', { basedOn: ['note-local-1'] })] });
  await app.store.maintain();
  app.clock.at += DAY;
  const before = app.find('1');
  await app.store.applyChanges({ deletedNotes: ['note-local-1'] });
  assert.deepEqual(app.store.search('wombat'), []);
  await app.restart();
  app.clock.at += 20 * DAY;
  await app.store.undoChange(app.store.listChanges()[0].n, noRequest);
  // It was written when it was written, not when it was brought back.
  const { timestampLabel: _then, sortOrder: _there, gist: _gist, writtenAt, ...after } = app.find('1');
  assert.equal(writtenAt, before.writtenAt);
  assert.deepEqual(after, Object.fromEntries(Object.entries(before).filter(([key]) => key in after)));
  assert.deepEqual(app.store.findBasedOn('note-local-1'), [{ type: 'note', id: 'note-local-2' }]);

  await app.store.applyChanges({ deletedNotes: ['note-local-1'] });
  await app.live(29);
  assert.ok((await filesWith(app.dataDir, 'wombat')).length);
  assert.equal(app.store.listChanges().length, 1);
  await app.live(2);
  await app.store.flush();
  assert.deepEqual(app.store.listChanges(), []);
  assert.deepEqual(await filesWith(app.dataDir, 'wombat'), []);
  assert.ok(await filesWith(app.dataDir, 'Made of it'));
});

test('“Delete for good” takes a note out of every file at once', async (t) => {
  const app = await openKeep(t);
  await app.store.applyChanges({ notes: [note(1, 'First wombat.')] });
  app.clock.at += DAY;
  await app.store.applyChanges({ notes: [note(1, 'Second wombat.')] });
  await app.store.maintain();
  await app.store.applyChanges({ deletedNotes: ['note-local-1'] });
  await app.store.forgetChange(app.store.listChanges()[0].n);
  assert.deepEqual(await filesWith(app.dataDir, 'wombat'), [], 'nor what it said before');
  assert.deepEqual(app.store.listChanges(), []);
});

test('typing a note is one change, and a new note that is undone can be brought back', async (t) => {
  const app = await openKeep(t);
  for (const body of ['A', 'A quokka', 'A quokka sleeps']) {
    app.clock.at += 60_000;
    await app.store.applyChanges({ notes: [note(1, body)] });
  }
  assert.deepEqual(told(app.store.listChanges()), [['Wrote a note', 'Note 1', 1, 'person', false]]);
  app.clock.at += DAY;
  await app.store.applyChanges({ notes: [note(1, 'Changed')] });
  await app.store.undoChange(app.store.listChanges()[0].n, noRequest);
  assert.equal(app.find('1').body, 'A quokka sleeps');
  await app.store.undoChange(app.store.listChanges()[1].n, noRequest);
  assert.equal(app.find('1'), undefined);
  const [deleted] = app.store.listChanges();
  assert.equal(deleted.label, 'Deleted a note');
  await app.store.undoChange(deleted.n, noRequest);
  assert.equal(app.find('1').body, 'A quokka sleeps');
});

test('something taken out of Saved stays here for as long as that can be undone', async (t) => {
  const app = await openKeep(t);
  await app.feed([article('a', T0), article('b', T0)]);
  const [a, b] = ['a', 'b'].map((name) => app.find(name).id);
  await app.change(a, { saved: true });
  await app.live(60);
  await app.change(a, { saved: false });
  await app.live(29);
  assert.equal(app.store.getItem(b), null);
  await app.store.undoChange(app.store.listChanges()[0].n, noRequest);
  assert.equal(app.find('a').saved, true);
  await app.change(a, { saved: false });
  await app.live(33);
  assert.equal(app.store.getItem(a), null);
});

test('a failed write leaves nothing behind that did not happen', async (t) => {
  const app = await openKeep(t);
  await app.feed([article('a', T0)]);
  const { id } = app.find('a');
  await assert.rejects(app.change(id, { userNote: /** @type {any} */ ({}) }));
  await app.store.close();
  await assert.rejects(app.change(id, { saved: true }));
  assert.deepEqual(app.store.listChanges(), []);
  await app.restart();
  assert.deepEqual(app.store.listChanges(), []);
});

test('rules for privacy, modules, sources and the layout are undone on the page, and no agent sees or undoes any of it', async (t) => {
  const FEED = 'https://site.example/feed';
  const entry = `<title>Article 1</title><guid>a1</guid><link>https://site.example/1</link><pubDate>${daysAgo(1)}</pubDate>`;
  const app = await openReaders(t, { modules: [sources, layout, keep], pages: { [FEED]: rss('Site', entry) } });
  const changes = async () => (await app.person('/api/keep/changes')).body.changes;
  const undo = async (n) => {
    const answer = await app.person('/api/keep/changes/undo', { n });
    assert.equal(answer.status, 200, answer.text);
    return answer.body.changes;
  };
  await app.person('/api/sources/add', { address: FEED });
  await app.refresh();
  const id = await app.idOf('Article 1');
  await app.person('/api/choices/private', { id, private: true });
  await app.person('/api/choices/private', { id, private: true, alwaysFor: 'sender' });
  await app.switchOff('podcasts');
  await app.person('/api/layout/change', { theme: 'mocha' });
  assert.deepEqual((await changes()).map(({ label, title }) => [label, title]), [
    ['Switched to the Mocha theme', undefined],
    ['Switched off', 'Podcasts'], ['Always private', 'Site'], ['Marked as private', 'Article 1'], ['Added the source', 'Site'],
  ]);
  assert.equal((await app.agent('/api/keep/changes')).status, 403);
  assert.equal((await app.agent('/api/keep/changes/undo', { n: 1 })).status, 403);
  await app.agent('/api/layout/agent/topics', { more: ['sailing'] });
  assert.equal((await changes())[0].by, 'agent');
  const of = async (label) => (await changes()).find((one) => one.label === label).n;
  await undo(await of('Switched off'));
  assert.ok(app.store.choices.isOn('podcasts'));
  await undo(await of('Marked as private'));
  assert.equal(app.store.privacy.causeOf(id).by, 'rule');
  await undo(await of('Always private'));
  assert.equal(app.store.privacy.causeOf(id), undefined);
  const [look] = await changes();
  await undo(look.n);
  const { body: { layout: now } } = await app.person('/api/layout/state');
  assert.deepEqual(now.interests, []);

  await app.person('/api/sources/remove', { id: FEED });
  assert.equal((await app.person('/api/sources/list')).body.sources.length, 0);
  const list = await changes();
  // The person removed it, so its rows and those of its items go too, and nothing offers to bring them back.
  assert.deepEqual(list.map(({ label }) => label), ['More about “sailing”', 'Switched to the Mocha theme', 'Switched off'], 'the undone rule too, which names the source');
  // The same while the rule is still in force.
  await app.person('/api/sources/add', { address: FEED });
  await app.refresh();
  await app.person('/api/choices/private', { id: await app.idOf('Article 1'), private: true, alwaysFor: 'sender' });
  assert.ok((await changes()).some(({ label, title }) => label === 'Always private' && title === 'Site'));
  const answer = await app.person('/api/sources/remove', { id: FEED });
  assert.equal(answer.status, 200);
  assert.ok((await changes()).every(({ title }) => title !== 'Site' && title !== 'Article 1'));
  assert.equal(app.store.choices.all('rule').size, 1, 'the rule itself stays');
});

test('an agent that removes a source is named, and Undo follows it again', async (t) => {
  const FEED = 'https://site.example/feed';
  const app = await openReaders(t, { feeds: [{ url: FEED, title: 'Site' }], modules: [sources, layout, keep], pages: { [FEED]: rss('Site', '<title>A</title><guid>a</guid>') } });
  await app.agent('/api/layout/agent/sources', { remove: [FEED] });
  const { body: { changes: [row] } } = await app.person('/api/keep/changes');
  assert.deepEqual([row.label, row.title, row.by], ['Removed the source', 'Site', 'agent']);
  await app.person('/api/keep/changes/undo', { n: row.n });
  assert.equal((await app.person('/api/sources/list')).body.sources.length, 1);
  assert.ok((await app.person('/api/keep/changes')).body.changes.every(({ undone }) => undone));
});

/** What the person opened, played, saved or answered: findable for a year, for agents only when it is not private. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { createPlayback } from '../server/modules/sources/playback.mjs';
import { openSettings } from '../server/modules/sources/settings.mjs';
import { article, CAST, DAY, episode, FEED, letter, openKeep, T0 } from './server-keep-helpers.mjs';

const WORK = `mail:${'a'.repeat(12)}`;
const names = (found) => found.map(({ title }) => title.split(' ').at(-1)).sort();

async function everyFile(dir) {
  const files = (await fs.readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  return Promise.all(files.map(async (entry) => [entry.name, (await fs.readFile(path.join(entry.parentPath, entry.name))).toString('latin1')]));
}

test('opened, played and saved items are found for a year after their text is gone', async (t) => {
  const app = await openKeep(t);
  await app.feed([article('opened', T0), article('saved', T0), article('seen', T0), article('back', T0)]);
  await app.feed([episode('played', T0), ...Array.from({ length: 10 }, (_, n) => episode(`new${n}`, T0 + n + 1))], CAST);
  const id = Object.fromEntries(['opened', 'saved', 'seen', 'back', 'played'].map((name) => [name, app.find(name).id]));
  app.store.saveRecords({ ai_results: { [id.opened]: { summary: 'About a lighthouse.' } } });
  await app.change(id.opened, { read: true });
  await app.change(id.saved, { saved: true });
  await app.change(id.back, { read: true });
  await app.change(id.back, { read: false });
  app.store.noteUse(id.played, 'played', { positionSec: 300 });
  app.store.noteUse(id.played, 'played', { positionSec: 0 });
  app.clock.at += 1000;
  await app.change(id.saved, { saved: false });
  await app.change(id.saved, { saved: true });

  const find = (text, options) => app.doors.person.findKept(text, options);
  assert.deepEqual(find('article'), [], 'in the lists it is found there');
  await app.live(8);
  assert.deepEqual(names(find('article')), ['back', 'opened', 'seen'], 'still on disk');
  assert.ok(find('article').every(({ isHere }) => isHere));
  await app.change(id.saved, { saved: false });
  await app.change(id.saved, { saved: true });
  await app.live(30);
  await app.restart();
  const [one, ...rest] = find('lighthouse ada site');
  assert.equal(rest.length, 0);
  assert.deepEqual([one.title, one.sourceLabel, one.url, one.publishedAt, one.summary, one.isHere, one.did], ['Article opened', 'Site', 'https://site.example/opened', T0, 'About a lighthouse.', false, { opened: T0 }]);
  assert.deepEqual(names(find('article')), ['opened'], 'not what nobody opened');
  assert.deepEqual(find('played').map(({ did }) => did.played), [{ at: T0, positionSec: 0, durationSec: 1000, isFinished: true }]);
  assert.deepEqual(find('', { used: 'unfinished' }), []);
  assert.deepEqual(names(find('', { used: 'played' })), ['played']);

  await app.live(320);
  assert.deepEqual(names(find('article')), ['opened']);
  await app.live(20);
  assert.deepEqual(find('article'), [], 'after a year');
  assert.ok(app.store.getItem(id.saved), 'what is saved stays');
});

test('what is gone follows its door: the person finds it, agents do not', async (t) => {
  const app = await openKeep(t);
  await app.feed([article('open', T0), article('marked', T0), article('ruled', T0)]);
  for (const name of ['open', 'marked', 'ruled']) {
    const { id } = app.find(name);
    app.store.saveRecords({ ai_results: { [id]: { summary: `Made of ${name}.` } } });
    await app.change(id, { read: true });
  }
  await app.store.choose([['mark', app.find('marked').id, { at: T0, by: 'person' }]]);
  await app.live(30);
  const { doors } = app;
  assert.deepEqual(names(doors.person.findKept('article')), ['marked', 'open', 'ruled']);
  assert.deepEqual(names(doors.agents.findKept('article')), ['open', 'ruled']);
  assert.deepEqual(names(doors.phone(false).findKept('article')), ['open', 'ruled']);
  assert.notEqual(doors.person.findKept('marked')[0].summary, 'Made of marked.', 'what an AI made of it is gone');

  // The AI feature forgets its own, see server-forget-private.test.mjs.
  app.store.saveRecords({ ai_results: {} });
  // A rule that comes later counts for what is gone already.
  await app.store.choose([['rule', `sender:${FEED.url}`, { type: 'sender', value: FEED.url, label: 'Site', at: T0, by: 'person' }]]);
  assert.deepEqual(doors.agents.findKept('article'), []);
  assert.equal(doors.person.findKept('article').length, 3);
  for (const [name, text] of await everyFile(app.dataDir)) assert.ok(!text.includes('Made of ruled'), name);
  await app.store.choose([['modules', 'list', [{ id: 'feeds', on: false }]]]);
  assert.deepEqual(doors.person.findKept('article'), [], 'nor when the module is off');
});

test('mail of an account without a yes is not in the history of an agent, and an agent makes no history', async (t) => {
  const app = await openKeep(t);
  await app.mail([letter('one', T0), letter('two', T0)]);
  await app.change(app.find('one').id, { read: true });
  await app.change(app.find('two').id, { read: true }, 'agent');
  await app.live(10);
  assert.deepEqual(names(app.doors.person.findKept('', { used: 'opened' })), ['one']);
  assert.deepEqual(app.doors.person.findKept('letter').map(({ title, did }) => [title, Boolean(did)]).sort(), [['Letter one', true], ['Letter two', false]]);
  assert.deepEqual(app.doors.agents.findKept('letter'), []);
  await app.store.choose([['account', WORK, { ai: 'agent' }]]);
  assert.equal(app.doors.agents.findKept('letter').length, 2);
});

test('“Clear history” takes it out of the copies too, and what was saved stays', async (t) => {
  const app = await openKeep(t);
  await app.feed([article('zebrafish', T0), article('kept', T0)]);
  const ids = ['zebrafish', 'kept'].map((name) => app.find(name).id);
  await app.change(ids[0], { read: true });
  await app.change(ids[1], { saved: true, read: true });
  await app.live(1);
  const copy = path.join(app.dataDir, 'backups', '1-before-2.0.0');
  await fs.mkdir(copy, { recursive: true });
  await app.store.maintain();
  await fs.copyFile(path.join(app.dataDir, 'counterphase.backup.db'), path.join(copy, 'counterphase.db'));
  await app.live(30);
  const cleared = [];
  app.store.events.on('history-cleared', ({ ids: gone }) => cleared.push(...gone));
  assert.equal(app.doors.person.findKept('zebrafish').length, 1);
  assert.ok((await everyFile(app.dataDir)).some(([, text]) => text.includes('zebrafish')));

  await app.store.clearHistory();
  assert.deepEqual(cleared, [ids[0]]);
  assert.deepEqual(app.doors.person.findKept('', { used: 'opened' }), []);
  for (const [name, text] of await everyFile(app.dataDir)) assert.ok(!text.includes('zebrafish'), name);
  assert.deepEqual(app.titles(), ['kept']);
  assert.equal(app.store.getItem(ids[1]).state.read, true);
  await app.restart();
  assert.deepEqual(app.doors.person.findKept('', { used: 'opened' }), []);
});

test('a source that the person removes takes its history along', async (t) => {
  const app = await openKeep(t);
  const post = (id) => ({ externalId: id, kind: 'social', sourceLabel: 'Ada', title: `Post ${id}`, publishedAt: T0 });
  await app.store.upsertItems('social:one', [post('a')]);
  await app.change(app.find('a').id, { read: true });
  await app.live(30);
  assert.equal(app.doors.person.findKept('post').length, 1);
  await app.store.removeSource('social:one');
  assert.deepEqual(app.doors.person.findKept('post'), []);
});

test('the player says what was played, and an agent does not', async (t) => {
  const app = await openKeep(t);
  await app.feed([episode('one', T0)], CAST);
  const { id } = app.find('one');
  const file = { read: async () => null, write: async () => {} };
  const playback = createPlayback(/** @type {any} */ ({ store: app.store }), await openSettings(file));
  await playback.savePosition({ id, positionSec: 100 }, app.doors.agents, 'agent');
  await app.live(8);
  assert.equal(app.doors.person.findKept('', { used: 'played' }).length, 0);
  await playback.savePosition({ id, positionSec: 100 }, app.doors.person);
  app.clock.at += DAY;
  await app.feed(Array.from({ length: 10 }, (_, n) => episode(`n${n}`, app.clock.at)), CAST);
  assert.ok(app.titles().includes('one'));
  await playback.savePosition({ id, positionSec: 990 }, app.doors.person);
  assert.ok(!app.titles().includes('one'));
  assert.equal(app.doors.person.findKept('', { used: 'played' })[0].did.played.isFinished, true);
});

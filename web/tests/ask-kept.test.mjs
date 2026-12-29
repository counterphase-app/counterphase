/** Other AIs, and what happens with a conversation in a backup, an export and a copy. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { collectExport } from '../server/commands/export.mjs';
import { eraseFromCopies } from '../server/database.mjs';
import { readStep, talkInSteps } from '../server/modules/ask/steps.mjs';
import { openConversations } from '../server/modules/ask/book.mjs';
import { openBackups } from '../server/modules/keep/backups.mjs';
import { finish, putInPlace } from '../server/modules/keep/restore.mjs';
import { refOf, startAsk, textOf } from './ask-helpers.mjs';
import { article, openKeep, T0 } from './server-keep-helpers.mjs';

const count = (file) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return Number(db.prepare('SELECT COUNT(*) AS n FROM ask_conversations').get().n);
  } finally {
    db.close();
  }
};

test('an AI without tools gets the same ones step by step, and no memory', async (t) => {
  const asked = [];
  const app = await startAsk(t, { talk: null, ai: { askClaude: async ({ systemPrompt, prompt }) => {
    if (!systemPrompt.includes('inside Counterphase')) return { text: '{"items":[]}', tokens: [1, 1] };
    asked.push({ systemPrompt, prompt });
    if (asked.length === 1) return { text: `Sure. {"tool":"change_items","args":{"action":"save","ids":["${refOf(prompt, 'A quieter')}"]}}`, tokens: [10, 10] };
    return { text: '{"answer":"Saved."}', tokens: [10, 10] };
  } } });
  const { turn } = await app.ask('Save the one about trains', { screen: await app.screen() });
  assert.deepEqual([textOf(turn), turn.receipts[0].label], ['Saved.', 'Saved']);
  assert.match(asked[1].prompt, /You used change_items/);
  assert.doesNotMatch(asked[0].systemPrompt, /read_memory/);
});

test('an AI that never answers is stopped, and one that only writes is heard', async () => {
  const talk = { tools: [{ definition: { name: 'look', description: 'Look.', inputSchema: { type: 'object', properties: {} } }, run: async () => 'x' }], onText: () => {} };
  await assert.rejects(talkInSteps(async () => ({ text: '{"tool":"look","args":{}}' }), { systemPrompt: '', prompt: '', talk }), { kind: 'unusable' });
  assert.equal((await talkInSteps(async () => ({ text: 'Just words.' }), { systemPrompt: '', prompt: '', talk })).text, 'Just words.');
  assert.equal(readStep('{"tool": broken'), null);
});

test('conversations are in the export and in a backup, and go from the copies with what they were about', async (t) => {
  const app = await startAsk(t, { script: async ({ prompt, use }) => {
    await use('read_item', { id: refOf(prompt, 'Why small') });
    return `About [[${refOf(prompt, 'Why small')}]].`;
  } });
  const museums = await app.idOf('Why small museums');
  const { conversation } = await app.ask('What is *this*?', { screen: await app.screen('Feed', { open: museums }) });
  const { files } = await collectExport({ dataDir: app.dataDir });
  const page = files.find(({ name }) => name.startsWith('conversations/'));
  assert.match(page.text, /\*\*You:\*\* What is \\\*this\\\*\?[\s\S]*About Why small museums are growing/);
  assert.equal(JSON.parse(files[0].text).conversations[0].turns[0].text, 'What is *this*?');

  const copy = path.join(app.dataDir, 'backups', 'daily', '2026-12-14');
  await fs.mkdir(copy, { recursive: true });
  const db = new DatabaseSync(path.join(app.dataDir, 'counterphase.db'));
  db.exec(`VACUUM INTO '${path.join(copy, 'counterphase.db')}'`);
  db.close();
  assert.equal(count(path.join(copy, 'counterphase.db')), 1);
  await eraseFromCopies(app.dataDir, { ids: [], sources: [], made: [museums] });
  assert.equal(count(path.join(copy, 'counterphase.db')), 0);
  const second = (await app.ask('And this?', { screen: await app.screen('Feed', { open: museums }) })).conversation;
  await fs.rm(path.join(copy, 'counterphase.db'));
  const now = new DatabaseSync(path.join(app.dataDir, 'counterphase.db'));
  now.exec(`VACUUM INTO '${path.join(copy, 'counterphase.db')}'`);
  now.close();
  assert.equal(count(path.join(copy, 'counterphase.db')), 2);
  await app.call('ask/remove', { conversation });
  assert.equal((await app.view(conversation)).isGone, true);
  await app.until(() => count(path.join(copy, 'counterphase.db')) === 1);
  await app.call('ask/remove', { conversation: second });
  await app.until(() => count(path.join(copy, 'counterphase.db')) === 0);
});

test('a source that was taken out is not read again, and “Only these sources” means that', async (t) => {
  const answers = [];
  const app = await startAsk(t, { script: async ({ prompt, use }) => {
    const ref = refOf(prompt, 'Why small') || 'i1';
    answers.push(await use('read_item', { id: ref }), await use('search_items', { words: 'night market' }));
    return 'Read.';
  } });
  const museums = await app.idOf('Why small museums');
  const { conversation } = await app.ask('This?', { screen: { added: [museums], isOnly: true } });
  assert.match(answers[0], /14 per cent/);
  assert.equal(answers[1], 'Nothing found.');
  await app.call('ask/drop', { conversation, id: museums });
  await app.ask('Again?', { conversation });
  assert.match(answers[2], /no such item/);
  assert.match(answers[3], /night market/);
});

test('after a restart a half answer is stopped, and a restore keeps what was asked since', async (t) => {
  const app = await openKeep(t);
  app.feed([article('one', T0), article('two', T0)]);
  const openBook = () => openConversations({ store: app.store, now: () => app.clock.at, onChange: () => {} });
  let book = openBook();
  const start = (text, name) => {
    const one = book.start({ text });
    book.refOf(one, app.find(name));
    one.turns.push({ id: 't1', at: app.clock.at, viewer: '', text, state: 'working', answer: 'Half', receipts: [], cards: [], sources: [], changed: 0 });
    book.changed(one);
    return one.id;
  };
  const early = start('Asked before', 'one');
  const removed = start('Removed since', 'two');
  const backups = await openBackups({ dataDir: app.dataDir, store: { copyTo: (file) => app.store.copyTo(file) }, now: () => app.clock.at });
  await backups.daily();
  app.clock.at += 60_000;
  book.remove(removed);
  const late = start('Asked after', 'two');
  const [backup] = await backups.list();
  await app.store.close();
  await putInPlace({ dataDir: app.dataDir, backup, at: app.clock.at });
  await app.restart();
  await finish(app.dataDir);
  book = openBook();
  assert.deepEqual(book.list().map(({ id }) => id).sort(), [early, late].sort());
  assert.deepEqual([book.get(early).turns[0].state, book.get(early).turns[0].answer], ['stopped', 'Half']);
  assert.deepEqual(book.forget([app.find('two').id]), [late], 'it still knows what a conversation is about');
});

test('what Ask does says nothing about the taste of the person', async (t) => {
  const app = await startAsk(t, { script: async ({ prompt, use }) => {
    await use('change_items', { action: 'save', ids: [refOf(prompt, 'A quieter')] });
    await use('change_items', { action: 'done', ids: [refOf(prompt, 'Why small')] });
    return 'Done.';
  } });
  const learnt = () => {
    const db = new DatabaseSync(path.join(app.dataDir, 'counterphase.db'), { readOnly: true });
    const rows = db.prepare('SELECT * FROM ai_signals').all();
    db.close();
    return rows;
  };
  const { turn } = await app.ask('Save the train, the museums are done', { screen: await app.screen() });
  assert.equal(turn.receipts.length, 2);
  await app.call('items/state', { changes: [{ id: await app.idOf('The return'), saved: true }] });
  await app.until(() => learnt().length);
  assert.deepEqual(learnt().map(({ id }) => id), [await app.idOf('The return')]);
});

/** Mail in “Recently changed”, in the history, in the export, and when the person goes back to a backup. */
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

import { collectExport } from '../server/commands/export.mjs';
import { openBackups } from '../server/modules/keep/backups.mjs';
import { finish, putInPlace } from '../server/modules/keep/restore.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const letter = (uid) => ({ uid, raw: message({ From: 'Bo <bo@example.org>', Subject: `Letter ${uid}`, 'Message-ID': `<${uid}@example.org>` }, `Text ${uid}, with the word tangerine${uid}.`) });

async function open(t, { count = 3 } = {}) {
  const box = await startImap(t, { messages: Array.from({ length: count }, (_, n) => letter(n + 1)), folders: { Archive: { mark: '\\Archive' }, Trash: { mark: '\\Trash' } } });
  const dataDir = await tempDir(t);
  const options = { dataDir, changes: { retryMs: [10], answerMs: 3000, tickMs: 20 } };
  let app = await startModule(t, options);
  await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: box.port, password: PASSWORD, label: 'Home' });
  await until(() => app.store.mail.all().length === count, 'the mail');
  const { accounts: [{ id }] } = await app.call('accounts');
  return {
    box, dataDir, id, source: `mail:${id}`,
    get app() { return app; },
    async restart(between = async () => {}) {
      await app.stop();
      await app.store.close();
      await between();
      app = await startModule(t, { ...options, credentials: app.credentials, clock: app.clock });
    },
    idOf: (title) => app.store.mail.all().find((row) => row.title === title).id,
    rows: () => app.store.listChanges().map(({ label, title, undone }) => [label, title, Boolean(undone)]),
    // As “Recently changed” does it: the store asks the feature that made the change.
    undoRow: (label) => app.store.undoChange(app.store.listChanges().find((row) => row.label === label).n, ({ path: at, body }) => app.call(at.slice('/api/mail/'.length), body)),
  };
}

test('archive, bin and later are in Recently changed, each once, and Undo there reaches the mailbox', async (t) => {
  const mail = await open(t);
  const { box, idOf, rows, undoRow } = mail;
  const { app } = mail;
  await app.call('act', { ids: [idOf('Letter 1')], to: 'archive' });
  await app.call('act', { ids: [idOf('Letter 2')], to: 'bin' });
  await app.call('act', { ids: [idOf('Letter 3')], to: 'read' });
  await app.call('later', { ids: [idOf('Letter 3')], until: T0 + 3_600_000 });
  assert.deepEqual(rows(), [['Kept for later', 'Letter 3', false], ['Moved to the bin', 'Letter 2', false], ['Archived', 'Letter 1', false]]);
  await undoRow('Archived');
  assert.deepEqual(box.where('Letter 1'), ['INBOX']);
  assert.equal(rows()[2][2], true);
  await undoRow('Kept for later');
  assert.equal(app.items().find(({ title }) => title === 'Letter 3').status, 'active');
  // And the other way round: undone in Mail is undone in the list.
  const { changes } = await app.call('changes');
  await app.call('undo', { n: changes.find(({ label }) => label.startsWith('Moved “Letter 2”')).n });
  assert.deepEqual(box.where('Letter 2'), ['INBOX']);
  assert.deepEqual(rows().map(([, , undone]) => undone), [true, true, true]);
});

test('mail that comes back by itself is nothing that the person did', async (t) => {
  const { app, idOf, rows } = await open(t);
  await app.call('later', { ids: [idOf('Letter 1')], until: T0 + 1000 });
  app.clock.at += 2000;
  await until(() => app.items().find(({ title }) => title === 'Letter 1').status === 'active', 'it is back');
  assert.deepEqual(rows(), [['Kept for later', 'Letter 1', false]]);
});

test('a mailbox that refuses Undo is said, and the row can be undone again', async (t) => {
  const { app, box, idOf, rows, undoRow } = await open(t);
  await app.call('act', { ids: [idOf('Letter 1')], to: 'archive' });
  box.refuse = /^UID MOVE/;
  await assert.rejects(undoRow('Archived'), { code: 'conflict' });
  assert.ok(rows().some(([label, , undone]) => label === 'Archived' && !undone));
  box.refuse = null;
  await undoRow('Archived');
  assert.deepEqual(box.where('Letter 1'), ['INBOX']);
});

test('an answer from another program is in the history', async (t) => {
  const { app, box, id, idOf } = await open(t);
  const answered = idOf('Letter 2');
  assert.deepEqual(app.store.findKept('').length, 0);
  box.messages.find(({ uid }) => uid === 2).flags = ['\\Answered'];
  app.clock.at += 6 * 60_000;
  await app.call('check', { id });
  await until(() => app.store.findKept('').length === 0 && app.store.mail.all().some((row) => row.id === answered && row.isAnswered), 'the mark');
  box.messages.length = 0;
  app.clock.at += 6 * 60_000;
  await app.call('check', { id });
  await until(() => !app.store.hasItem(answered), 'gone from the mailbox');
  assert.deepEqual(app.store.findKept('').filter(({ did }) => did?.answered).map(({ title }) => title), ['Letter 2']);
});

test('the export has what the person did with their mail, and no second copy of the mailbox', async (t) => {
  const { app, dataDir, idOf } = await open(t);
  await app.call('act', { ids: [idOf('Letter 1')], to: 'archive' });
  const { files } = await collectExport({ dataDir });
  const { mail, more, items } = JSON.parse(files.find(({ name }) => name === 'counterphase.json').text);
  assert.deepEqual(mail.changes.map(({ kind, title, mails }) => [kind, title, mails]), [['archive', 'Letter 1', [idOf('Letter 1')]]]);
  assert.deepEqual(Object.keys(more).filter((name) => name.startsWith('mail')), []);
  assert.equal(items.length, 2);
  assert.equal(JSON.stringify(mail).includes('tangerine'), false);
});

test('going back to a backup leaves the mailbox as it is, and sends no old change', async (t) => {
  const mail = await open(t);
  const { box, dataDir, idOf } = mail;
  const backups = await openBackups({ dataDir, store: { copyTo: (file) => mail.app.store.copyTo(file) }, now: () => mail.app.clock.at });
  box.answer = (command, socket) => /^UID MOVE/.test(command) && (socket.destroy(), true);
  // It still waits when the backup is made, and has been sent and undone since.
  void mail.app.call('act', { ids: [idOf('Letter 1')], to: 'archive' }).catch(() => {});
  await until(() => mail.app.store.mail.changes.open().length === 1, 'a change that waits');
  await backups.daily();
  box.answer = undefined;
  await until(() => !mail.app.store.mail.changes.open().length, 'it is sent');
  const { changes: [{ n }] } = await mail.app.call('changes');
  await mail.app.call('undo', { n });
  await mail.app.call('act', { ids: [idOf('Letter 2')], to: 'archive' });
  const backup = (await backups.describe()).backups[0];
  const before = box.commands.length;
  await mail.restart(async () => {
    await putInPlace({ dataDir, backup: await backups.find(backup.id), at: mail.app.clock.at });
    await finish(dataDir);
  });
  const { app } = mail;
  assert.deepEqual([box.where('Letter 1'), box.where('Letter 2')], [['INBOX'], ['Archive']]);
  assert.equal(app.store.mail.changes.open().length, 0);
  assert.ok(!box.commands.slice(before).some((command) => /MOVE|COPY|STORE/.test(command)));
  assert.equal((await app.call('list?box=archive')).items.map(({ title }) => title).join(), 'Letter 2');
  assert.equal(app.store.mail.search('tangerine2').length, 1, 'the words to search by are here too');
  assert.ok((await fs.readdir(path.join(dataDir, 'modules'))).length);
});

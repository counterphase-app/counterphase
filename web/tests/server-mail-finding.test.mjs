/** Search: in what is here, and at the provider for older mail. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const DAY = 86_400_000;
const FILLER = 'An ordinary line of text about nothing much. '.repeat(40);
let next = 0;
const letter = (uid, title, text, { days = 1, from = 'Bo <bo@example.org>', flags, ...headers } = {}) => ({
  uid, flags, at: imapTime(T0 - days * DAY), raw: message({ From: from, Subject: title, 'Message-ID': `<${(next += 1)}@example.org>`, 'Content-Type': 'text/plain; charset=utf-8', ...headers }, text),
});

async function open(t, { messages = [], folders = {}, ...options } = {}) {
  const box = await startImap(t, { messages, folders: { Archive: { mark: '\\Archive', messages: [] }, Sent: { mark: '\\Sent', messages: [] }, Trash: { mark: '\\Trash', messages: [] }, ...folders } });
  const dataDir = await tempDir(t);
  const app = await startModule(t, { dataDir, changes: { retryMs: [10], answerMs: 3000, tickMs: 20 }, ...options });
  await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: box.port, password: PASSWORD, label: 'Home' });
  const { accounts: [{ id }] } = await app.call('accounts');
  const source = `mail:${id}`;
  const check = async () => {
    app.clock.at += 61 * 60_000;
    const { checkedAt } = (await app.call('accounts')).accounts[0];
    await app.call('check', { id });
    await until(async () => (await app.call('accounts')).accounts[0].checkedAt > checkedAt && app.store.mail.folders(source).find(({ role }) => role === 'archive').checkedAt >= app.clock.at, 'a check');
  };
  await check();
  const titles = ({ items }) => items.map(({ title }) => title);
  const query = (words, more = {}) => new URLSearchParams({ words, account: source, ...more });
  return { box, app, source, check, here: async (words, more) => titles(await app.call(`search?${query(words, more)}`)), ask: (words, more = {}) => app.call('search', { words, accounts: [source], ...more }), titles, query };
}

test('finds by subject, people, text and the names of files, also deep in archived mail, newest first', async (t) => {
  const { here } = await open(t, {
    messages: [letter(1, 'Kitchen plans', 'The sink moves to the window.', { days: 2 }), letter(2, 'Other', 'Nothing here.', { from: 'Zoë Fjord <zoe@fjord.example>' })],
    folders: {
      Archive: { mark: '\\Archive', messages: [letter(1, 'Old plans', `${FILLER} The word is marmalade.`, { days: 40 })] },
      Trash: { mark: '\\Trash', messages: [letter(1, 'Plans in the bin', 'plans')] },
    },
  });
  assert.deepEqual(await here('plans'), ['Kitchen plans', 'Old plans']);
  assert.deepEqual(await here('marmal'), ['Old plans'], 'a word far behind the first lines, not finished yet');
  assert.deepEqual(await here('zoe fjord'), ['Other']);
  assert.deepEqual(await here('sink window'), ['Kitchen plans']);
  assert.deepEqual(await here('" OR * NEAR( -'), []);
  assert.deepEqual(await here(''), []);
});

test('mail that the person archives here stays findable by its content', async (t) => {
  const { app, here } = await open(t, { messages: [letter(1, 'Keys', 'They hang behind the tangerine door.')] });
  const { id } = app.store.mail.all().find(({ title }) => title === 'Keys');
  assert.equal((await app.call('act', { ids: [id], to: 'archive' })).state, 'done');
  assert.deepEqual(await here('tangerine'), ['Keys']);
});

test('older mail comes from the provider when the person asks, opens whole, and stays for a month', async (t) => {
  const old = [letter(11, 'Boat shed', `${FILLER} Ask Ruben for the lantern.`, { days: 400, flags: ['\\Seen'] }), letter(12, 'Grünes Boot', 'Die Laterne hängt im Schuppen, größer als je.', { days: 500, flags: ['\\Seen'] })];
  const { box, app, check, here, ask, titles } = await open(t, { messages: [letter(1, 'New', 'The lantern is here.')], folders: { Archive: { mark: '\\Archive', messages: old }, Choir: { messages: [letter(5, 'Song', 'Lantern song.', { days: 300 })] } } });
  assert.deepEqual(await here('lantern'), ['New']);
  assert.ok(!box.commands.some((command) => command.includes('TEXT')), 'typing asks the provider nothing');
  const answer = await ask('lantern');
  assert.deepEqual([titles(answer), answer.isWhole, answer.hasMore], [['New', 'Song', 'Boat shed'], true, false]);
  assert.deepEqual(await here('lantern'), ['New', 'Song', 'Boat shed']);
  assert.deepEqual(titles(await ask('größer')), ['Grünes Boot']);
  // A part of a word is only found by the provider, and the answer keeps it.
  assert.deepEqual(titles(await ask('antern')), ['New', 'Song', 'Boat shed']);
  assert.deepEqual(await here('antern'), ['New', 'Song', 'Boat shed']);

  const { id } = app.store.mail.all().find(({ title }) => title === 'Boat shed');
  assert.match((await app.call('rest', { id })).text, /Ask Ruben for the lantern\./);
  await check();
  assert.deepEqual(await here('lantern'), ['New', 'Song', 'Boat shed'], 'a check leaves it here');
  box.folders.Archive.messages = old.slice(1);
  await check();
  assert.deepEqual(await here('lantern'), ['New', 'Song'], 'gone from the mailbox, gone here');
  app.clock.at += 31 * DAY;
  await check();
  assert.ok(!app.store.mail.all().some(({ title }) => title === 'Grünes Boot'));
});

test('old mail that was found can be moved, and back', async (t) => {
  const { box, app, ask } = await open(t, { folders: { Archive: { mark: '\\Archive', messages: [letter(11, 'Boat shed', 'lantern', { days: 400, flags: ['\\Seen'] })] } } });
  const { items: [{ id, mail }] } = await ask('lantern');
  assert.equal(mail.box, 'archive');
  const { batch } = await app.call('act', { ids: [id], to: 'inbox' });
  assert.deepEqual(box.where('Boat shed'), ['INBOX']);
  await app.call('undo', { batch });
  assert.deepEqual(box.where('Boat shed'), ['Archive']);
});

test('only where the person looks, a folder with everything once, and no more than a page at a time', async (t) => {
  const many = Array.from({ length: 60 }, (_, n) => letter(n + 1, `Lantern ${n}`, 'x', { days: 200 + n, flags: ['\\Seen'] }));
  const { box, ask, here, titles } = await open(t, { folders: { Archive: { mark: '\\All', messages: many }, Choir: { messages: [letter(5, 'Song', 'Lantern song.', { days: 300 })] } } });
  assert.deepEqual(titles(await ask('lantern', { folder: 'Choir' })), ['Song']);
  assert.deepEqual(await here('lantern', { folder: 'Choir' }), ['Song']);
  const before = box.commands.length;
  const answer = await ask('lantern');
  assert.equal(box.commands.slice(before).filter((command) => command.startsWith('EXAMINE')).length, 1);
  assert.deepEqual([answer.items.length, answer.isWhole, answer.hasMore], [50, false, true]);
  assert.equal(box.commands.filter((command) => /^(SELECT|UID (STORE|MOVE|COPY))/.test(command)).length, 0, 'a search changes nothing');
});

test('a mailbox that cannot be reached is said, and what is here still shows', async (t) => {
  const { box, ask, titles } = await open(t, { messages: [letter(1, 'New', 'The lantern is here.')] });
  box.stop();
  const answer = await ask('lantern');
  assert.deepEqual([titles(answer), answer.isWhole], [['New'], false]);
  assert.ok(answer.message);
});

test('strange questions are refused', async (t) => {
  const { ask, app, query } = await open(t);
  await assert.rejects(ask('a'), { code: 'invalid_request' });
  await assert.rejects(ask('lantern', { accounts: ['mail:other'] }), { code: 'invalid_request' });
  await assert.rejects(ask('lantern', { accounts: [] }), { code: 'invalid_request' });
  await assert.rejects(app.call(`search?${query('x', { account: 'feed:a' })}`), { code: 'invalid_request' });
});

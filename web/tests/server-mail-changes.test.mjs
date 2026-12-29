import test from 'node:test';
import assert from 'node:assert/strict';

import { openFeedStore } from '../server/feed-store.mjs';
import { openMailbox } from '../server/modules/mail/imap.mjs';
import { openPreferences } from '../server/modules/mail/preferences.mjs';
import { itemsOf, syncMailbox } from '../server/modules/mail/sync.mjs';
import { imapTime } from './mail-server.mjs';

import { message, PASSWORD, startImap, startModule, tempDir, T0, until, USER } from './server-mail-helpers.mjs';

const DAY = 86_400_000;
const FOLDERS = { Archive: { mark: '\\Archive' }, Trash: { mark: '\\Trash' }, Sent: { mark: '\\Sent' }, Choir: {} };
const letter = (uid, headers = {}, extra = {}) => ({ uid, raw: message({ From: 'Bo <bo@example.org>', Subject: `Letter ${uid}`, 'Message-ID': `<${uid}@example.org>`, ...headers }, `Text ${uid}.`), ...extra });
const ONLY_COPY = 'IMAP4rev1 AUTH=PLAIN SASL-IR UIDPLUS';
const NO_UIDPLUS = 'IMAP4rev1 AUTH=PLAIN SASL-IR';
const WITH_MOVE = 'IMAP4rev1 AUTH=PLAIN SASL-IR UIDPLUS MOVE';

async function open(t, { messages = [letter(1), letter(2)], folders = FOLDERS, capabilities = WITH_MOVE, changes = {}, ...options } = {}) {
  const box = await startImap(t, { messages, folders, capabilities });
  const dataDir = options.dataDir || (await tempDir(t));
  const app = await startModule(t, { dataDir, changes: { retryMs: [10], answerMs: 3000, tickMs: 20, ...changes }, ...options });
  await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: box.port, password: PASSWORD, label: 'Home' });
  // The first look only reads the inbox.
  app.clock.at += 6 * 60_000;
  const { accounts: [{ id }] } = await app.call('accounts');
  await app.call('check', { id });
  await until(async () => app.store.mail.folders(`mail:${id}`).some(({ role, checkedAt }) => role === 'archive' && checkedAt) || !folders.Archive, 'the first whole check');
  const idOf = (title) => app.store.mail.all().find((row) => row.title === title).id;
  const inbox = () => app.items().filter((item) => item.kind === 'mail' && item.mail.box === 'inbox').map(({ title }) => title).sort();
  const check = async () => {
    app.clock.at += 6 * 60_000;
    const { checkedAt } = (await app.call('accounts')).accounts[0];
    await until(async () => (await app.call('accounts')).accounts[0].checkedAt > checkedAt, 'a new check');
  };
  return { box, app, dataDir, idOf, inbox, check, source: `mail:${id}`, act: (title, to, more = {}) => app.call('act', { ids: [].concat(title).map(idOf), to, ...more }) };
}

test('archive, bin, move, read and back: the mailbox and the page agree, and the log says it', async (t) => {
  const { box, app, act, inbox, check, idOf } = await open(t, { messages: [letter(1), letter(2), letter(3), letter(4)] });
  assert.equal((await act('Letter 1', 'archive')).state, 'done');
  assert.equal((await act('Letter 2', 'bin')).state, 'done');
  assert.equal((await act('Letter 3', 'move', { folder: 'Choir' })).state, 'done');
  assert.equal((await act('Letter 4', 'read')).state, 'done');
  assert.deepEqual([box.where('Letter 1'), box.where('Letter 2'), box.where('Letter 3'), box.where('Letter 4')], [['Archive'], ['Trash'], ['Choir'], ['INBOX']]);
  assert.deepEqual(box.messages[0].flags, ['\\Seen']);
  assert.deepEqual(inbox(), ['Letter 4']);
  assert.equal(app.items().find(({ title }) => title === 'Letter 4').read, true);
  assert.deepEqual((await app.call('list?box=archive')).items.map(({ title }) => title), ['Letter 1']);
  const { changes } = await app.call('changes');
  assert.deepEqual(changes.map(({ label, state, canUndo }) => [label, state, canUndo]), [
    ['Marked “Letter 4” as read', 'done', true], ['Moved “Letter 3” to Choir', 'done', true], ['Moved “Letter 2” to the bin', 'done', true], ['Archived “Letter 1”', 'done', true],
  ]);
  const before = box.commands.length;
  await check();
  assert.ok(!box.commands.slice(before).some((command) => /^UID (MOVE|COPY|STORE)/.test(command)), 'nothing is sent twice');
  assert.deepEqual(inbox(), ['Letter 4']);

  // Days later, from the log.
  app.clock.at += 5 * DAY;
  for (const { n } of changes) assert.equal((await app.call('undo', { n })).state, 'done');
  assert.deepEqual(['Letter 1', 'Letter 2', 'Letter 3', 'Letter 4'].map((title) => box.where(title)), [['INBOX'], ['INBOX'], ['INBOX'], ['INBOX']]);
  assert.deepEqual(inbox(), ['Letter 1', 'Letter 2', 'Letter 3', 'Letter 4']);
  assert.equal(app.items().find(({ title }) => title === 'Letter 4').read, false);
  await assert.rejects(app.call('undo', { n: changes[0].n }), { code: 'conflict' });
  assert.ok(idOf('Letter 1'));
  assert.deepEqual(box.removed, []);
});

test('after 30 days a change is only in the log', async (t) => {
  const { app, act } = await open(t);
  await act('Letter 1', 'archive');
  app.clock.at += 31 * DAY;
  const { changes: [change] } = await app.call('changes');
  assert.equal(change.canUndo, undefined);
  await assert.rejects(app.call('undo', { n: change.n }), { code: 'conflict' });
});

const MOMENTS = [
  ['MOVE, the server never got it', WITH_MOVE, /^UID MOVE/, 'before'], ['MOVE, the answer got lost', WITH_MOVE, /^UID MOVE/, 'after'],
  ['COPY, the server never got it', ONLY_COPY, /^UID COPY/, 'before'], ['COPY, the answer got lost', ONLY_COPY, /^UID COPY/, 'after'],
  ['the mark after COPY, never got it', ONLY_COPY, /^UID STORE/, 'before'], ['the mark after COPY, the answer got lost', ONLY_COPY, /^UID STORE/, 'after'],
  ['EXPUNGE, never got it', ONLY_COPY, /^UID EXPUNGE/, 'before'], ['EXPUNGE, the answer got lost', ONLY_COPY, /^UID EXPUNGE/, 'after'],
  ['without UIDPLUS, after the copy', NO_UIDPLUS, /^UID COPY/, 'after'], ['without UIDPLUS, after the mark', NO_UIDPLUS, /^UID STORE/, 'after'],
  ['when the folder is opened', WITH_MOVE, /^SELECT/, 'after'],
];
for (const [name, capabilities, on, when] of MOMENTS) {
  for (const [kind, folder, change] of [['archive', 'Archive', {}], ['bin', 'Trash', {}], ['move', 'Choir', { folder: 'Choir' }]]) {
    test(`a connection that breaks (${name}): ${kind} happens once`, async (t) => {
      const { box, app, act, inbox, check } = await open(t, { capabilities });
      box.breakAt = { on, when };
      assert.equal((await act(['Letter 1', 'Letter 2'], kind, change)).state, 'done');
      assert.equal(box.breakAt, null, 'the connection did break');
      const whereNow = () => ['Letter 1', 'Letter 2'].map((title) => Object.entries(box.folders).flatMap(([path, { messages }]) => messages.filter(({ raw, flags = [] }) => raw.includes(`Subject: ${title}\r\n`) && !flags.includes('\\Deleted')).map(() => path)));
      assert.deepEqual(whereNow(), [[folder], [folder]]);
      assert.deepEqual(inbox(), []);
      await check();
      assert.deepEqual([whereNow(), inbox()], [[[folder], [folder]], []]);
      const { changes: [{ n }] } = await app.call('changes');
      box.breakAt = { on, when };
      assert.equal((await app.call('undo', { n })).state, 'done');
      assert.deepEqual([whereNow(), inbox()], [[['INBOX'], ['INBOX']], ['Letter 1', 'Letter 2']]);
    });
  }
}

for (const when of ['before', 'after']) {
  test(`a connection that breaks while mail is marked as read (${when})`, async (t) => {
    const { box, app, act } = await open(t);
    box.breakAt = { on: /^UID STORE/, when };
    assert.equal((await act('Letter 1', 'read')).state, 'done');
    assert.equal(box.breakAt, null);
    assert.deepEqual(box.messages.map(({ flags = [] }) => flags), [['\\Seen'], []]);
    assert.deepEqual(app.items().map(({ title, read }) => [title, read]).sort(), [['Letter 1', true], ['Letter 2', false]]);
  });
}

test('what the mailbox refuses comes back, with a word about it', async (t) => {
  const { box, app, act, inbox, check } = await open(t);
  const [first] = app.items().filter(({ title }) => title === 'Letter 1');
  await app.store.applyChanges({ changes: [{ id: first.id, pinned: true }] });
  box.refuse = /^UID (MOVE|STORE)/;
  const answer = await act('Letter 1', 'archive');
  assert.deepEqual([answer.state, answer.message], ['refused', 'Your mailbox refused this. “Letter 1” is back where it was.']);
  assert.deepEqual(inbox(), ['Letter 1', 'Letter 2']);
  assert.equal(app.items().find(({ title }) => title === 'Letter 1').pinned, true);
  assert.equal((await act('Letter 2', 'read')).state, 'refused');
  assert.equal(app.items().find(({ title }) => title === 'Letter 2').read, false);
  box.refuse = null;
  await check();
  assert.deepEqual([inbox(), box.where('Letter 1')], [['Letter 1', 'Letter 2'], ['INBOX']]);
  const { changes } = await app.call('changes');
  assert.deepEqual(changes.map(({ label, state, canUndo }) => [label, state, canUndo]), [['Not changed: “Letter 2”', 'refused', undefined], ['Not changed: “Letter 1”', 'refused', undefined]]);
});

test('a refusal that comes late waits on the page until the person has seen it', async (t) => {
  const { box, app, act, inbox } = await open(t, { changes: { answerMs: 1, retryMs: [30] } });
  box.refuse = /^UID MOVE/;
  box.breakAt = { on: /^UID MOVE/, when: 'before' };
  assert.equal((await act('Letter 1', 'archive')).state, 'waiting');
  assert.deepEqual(inbox(), ['Letter 2'], 'the page does not wait');
  await until(() => app.status().changes.refused, 'the refusal');
  assert.equal(app.status().changes.refused, 'Your mailbox refused this. “Letter 1” is back where it was.');
  assert.deepEqual(inbox(), ['Letter 1', 'Letter 2']);
  await app.call('noted', {});
  assert.deepEqual(app.status().changes, {});
});

test('a change waits through a restart, and is undone without the mailbox when it was never sent', async (t) => {
  const first = await open(t, { changes: { answerMs: 1, retryMs: [60_000] } });
  const { box, app, dataDir } = first;
  box.breakAt = { on: /^UID MOVE/, when: 'after' };
  assert.equal((await first.act('Letter 1', 'archive')).state, 'waiting');
  await until(() => box.breakAt === null && app.status().changes.waiting === 1, 'the break');
  await first.act('Letter 2', 'bin').catch(() => {});
  await app.stop();
  const again = await startModule(t, { dataDir, credentials: app.credentials, clock: app.clock, changes: { retryMs: [10], tickMs: 20 } });
  await until(async () => (await again.call('changes')).changes.every(({ state }) => state === 'done'), 'both changes');
  assert.deepEqual([box.where('Letter 1'), box.where('Letter 2')], [['Archive'], ['Trash']]);
  assert.deepEqual(box.removed, []);

});

test('one that was never sent is taken back on the spot', async (t) => {
  const { box, app, act, inbox } = await open(t, { changes: { answerMs: 1, retryMs: [60_000], tickMs: 60_000 } });
  box.breakAt = { on: /^UID MOVE/, when: 'before' };
  await act('Letter 1', 'archive');
  await until(() => app.status().changes.waiting === 1, 'the break');
  const sent = box.commands.length;
  // The first is on its way, so the second stands behind it.
  box.answer = (_command, socket) => (socket.destroy(), true);
  const { batch } = await act('Letter 2', 'archive');
  assert.deepEqual(inbox(), []);
  await app.call('undo', { batch });
  assert.deepEqual(inbox(), ['Letter 2']);
  assert.ok(!box.commands.slice(sent).some((command) => /^UID (MOVE|COPY|STORE)/.test(command)));
});

test('a mailbox without an archive gets one, also when the connection breaks, and without a bin nothing can be deleted', async (t) => {
  for (const when of ['before', 'after']) {
    const { box, act } = await open(t, { folders: { Sent: { mark: '\\Sent' } } });
    box.breakAt = { on: /^CREATE/, when };
    assert.equal((await act('Letter 1', 'archive')).state, 'done');
    assert.deepEqual([box.where('Letter 1'), Object.keys(box.folders)], [['Archive'], ['INBOX', 'Sent', 'Archive']]);
    await assert.rejects(act('Letter 2', 'bin'), { code: 'conflict' });
    assert.deepEqual(box.where('Letter 2'), ['INBOX']);
  }
});

test('a conversation goes as one, but never a message that the person has not seen', async (t) => {
  const at = (hour) => ({ at: `13-Dec-2026 0${hour}:00:00 +0000` });
  const { box, act, inbox } = await open(t, { messages: [
    letter(1, {}, at(5)), letter(2, { References: '<1@example.org>' }, at(6)), letter(3, { References: '<1@example.org>' }, at(7)), letter(4, {}, at(8)),
  ] });
  assert.equal((await act('Letter 2', 'archive')).state, 'done');
  assert.deepEqual([box.where('Letter 1'), box.where('Letter 2'), box.where('Letter 3')], [['Archive'], ['Archive'], ['INBOX']]);
  assert.deepEqual(inbox(), ['Letter 3', 'Letter 4']);
});

test('the same Message-ID on other mail never makes one disappear', async (t) => {
  const { box, act } = await open(t, {
    capabilities: ONLY_COPY,
    folders: { ...FOLDERS, Archive: { mark: '\\Archive', messages: [letter(9, { Subject: 'A trap', 'Message-ID': '<1@example.org>' })] } },
  });
  assert.equal((await act('Letter 1', 'archive')).state, 'done');
  assert.deepEqual([box.where('Letter 1'), box.where('A trap')], [['Archive'], ['Archive']]);
});

test('mail that another program took away is left alone', async (t) => {
  const { box, app, act, inbox } = await open(t);
  box.messages.splice(0, 1);
  assert.equal((await act('Letter 1', 'archive')).state, 'done');
  assert.equal((await app.call('changes')).changes[0].message, 'Another program had already taken it away.');
  assert.deepEqual(inbox(), ['Letter 2']);
});

test('only the person can ask, only for mail that is there, and never from drafts or sent mail', async (t) => {
  const { app, act } = await open(t, { folders: { ...FOLDERS, Sent: { mark: '\\Sent', messages: [letter(7)] } } });
  await assert.rejects(act('Letter 7', 'archive'), { code: 'invalid_request' });
  await assert.rejects(act('Letter 1', 'delete'), { code: 'invalid_request' });
  await assert.rejects(act('Letter 1', 'move', { folder: 'Nowhere' }), { code: 'invalid_request' });
  await assert.rejects(app.call('act', { ids: ['src-000000000000000000000000'], to: 'archive' }), { code: 'not_found' });
  for (const [name, body] of [['act', { ids: ['x'], to: 'archive' }], ['undo', { n: 1 }], ['later', { ids: ['x'], until: null }], ['noted', {}], ['changes']]) {
    await assert.rejects(async () => app.call(name, body, 'agent'), undefined, name);
  }
});

test('a refused sign-in is not tried again until a check works', async (t) => {
  const { box, app, act } = await open(t);
  box.password = 'another';
  const signIns = () => box.commands.filter((command) => command.startsWith('AUTHENTICATE')).length;
  const before = signIns();
  box.hangUp();
  app.call('act', { ids: [app.items()[0].id], to: 'archive' });
  await until(() => app.status().changes.waiting === 1, 'the refusal');
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(signIns(), before + 1);
  assert.ok(act);
});

test('later comes back by itself at its time, also after a restart and however old the mail is', async (t) => {
  const { box, app, idOf, inbox, dataDir } = await open(t, { messages: [letter(1, {}, { at: '15-Nov-2026 08:00:00 +0000' }), letter(2)] });
  const at = app.clock.at + 5 * DAY;
  await app.call('later', { ids: [idOf('Letter 1')], until: at });
  const item = () => app.items().find(({ title }) => title === 'Letter 1');
  assert.deepEqual([item().status, item().mail.until], ['later', at]);
  assert.deepEqual(box.where('Letter 1'), ['INBOX']);
  await assert.rejects(app.call('later', { ids: [idOf('Letter 1')], until: 5 }), { code: 'invalid_request' });
  await app.stop();
  app.clock.at = at + 1000;
  const again = await startModule(t, { dataDir, credentials: app.credentials, clock: app.clock, changes: { tickMs: 20 } });
  const back = () => again.items().find(({ title }) => title === 'Letter 1');
  await until(() => back()?.status === 'active', 'the mail');
  assert.equal(back().mail.until, undefined);
  again.clock.at += 10 * DAY;
  await until(async () => (await again.call('accounts')).accounts[0].checkedAt === again.clock.at, 'a check');
  assert.equal(back()?.status, 'active', 'it does not disappear because it is old');
  assert.ok(inbox);
});

test('undo gives back Later with its time, and saved mail stays saved without being in the inbox', async (t) => {
  const { app, act, idOf, inbox } = await open(t);
  const item = (title) => app.items().find((one) => one.title === title);
  const time = app.clock.at + DAY;
  await app.call('later', { ids: [idOf('Letter 1')], until: time });
  await app.store.applyChanges({ changes: [{ id: idOf('Letter 2'), saved: true }] });
  const { batch } = await act(['Letter 1', 'Letter 2'], 'archive');
  assert.equal(item('Letter 1'), undefined);
  assert.deepEqual([item('Letter 2').status, item('Letter 2').saved, item('Letter 2').mail.box], ['done', true, 'archive']);
  await app.call('undo', { batch });
  assert.deepEqual([item('Letter 1').status, item('Letter 1').mail.until, item('Letter 2').status, item('Letter 2').saved], ['later', time, 'active', true]);
  assert.deepEqual(inbox(), ['Letter 1', 'Letter 2']);
});

test('what the mailbox throws out of its bin goes here too, and a removed account leaves no log', async (t) => {
  const { box, app, act, check, source } = await open(t);
  await act('Letter 1', 'bin');
  const found = () => app.store.mail.search('Letter').length;
  assert.equal(found(), 2);
  box.folders.Trash.messages = [];
  app.clock.at += 2 * 3_600_000;
  await check();
  await until(() => found() === 1, 'the bin');
  await app.call('remove', { id: source.slice(5) });
  assert.deepEqual((await app.call('changes')).changes, []);
});

test('the choices for Mail are kept, and only known ones', async (t) => {
  const { app, dataDir } = await open(t);
  // fullInbox is the opt-in full Inbox history from 20f87e90; it starts off.
  assert.deepEqual(app.status().settings, { days: 14, done: 'archive', asksSection: true, tabMarker: true, marksRead: false, signsMail: true, asksPictures: true, attachFolders: [], signAs: '', fullInbox: false, readingViewSenders: [], readLanguages: ['en'], dismissedActions: {} });
  await app.call('settings', { days: 30, done: 'bin', tabMarker: false });
  for (const wrong of [{}, { days: 5000 }, { done: 'delete' }, { password: 'x' }, { toString: 1 }]) await assert.rejects(app.call('settings', wrong), { code: 'invalid_request' });
  await app.stop();
  const again = await startModule(t, { dataDir, credentials: app.credentials, clock: app.clock });
  assert.equal(again.status().settings.tabMarker, false);
  assert.deepEqual([again.status().settings.days, again.status().settings.done], [30, 'bin']);
});

test('section archive covers older mail in the same inbox conversation and preserves snoozed and other mail', async (t) => {
  const date = (hours) => ({ at: imapTime(T0 - hours * 3_600_000) });
  const thread = { References: '<1@example.org>' };
  const { box, app, act, idOf, check } = await open(t, {
    messages: [
      letter(1, {}, date(4)),
      letter(2, thread, date(3)),
      letter(3, thread, date(2)),
      letter(4, {}, date(1)),
    ],
  });
  await app.call('later', { ids: [idOf('Letter 1')], until: app.clock.at + DAY });
  await act('Letter 4', 'move', { folder: 'Choir' });
  const answer = await act(['Letter 3', 'Letter 4'], 'archive', { inboxOnly: true });
  assert.equal(answer.state, 'done');
  const where = () => [1, 2, 3, 4].map((n) => box.where(`Letter ${n}`));
  assert.deepEqual(where(), [['INBOX'], ['Archive'], ['Archive'], ['Choir']]);
  await check();
  assert.deepEqual(where(), [['INBOX'], ['Archive'], ['Archive'], ['Choir']]);
  await app.call('undo', { batch: answer.batch });
  assert.deepEqual(where(), [['INBOX'], ['INBOX'], ['INBOX'], ['Choir']]);
  assert.equal(app.items().find(({ title }) => title === 'Letter 1').status, 'later');
});

test('Mail first imports two weeks plus unread, starred, answered and participating conversations', async (t) => {
  const dated = (uid, days, flags, headers) => letter(uid, headers, { at: imapTime(T0 - days * DAY), flags });
  const messages = [
    dated(1, 60, ['\\Seen']), dated(2, 59, []), dated(3, 58, ['\\Seen', '\\Flagged']),
    dated(4, 57, ['\\Seen', '\\Answered']), dated(5, 56, ['\\Seen'], { References: '<reply@example.org>' }),
    dated(6, 3, ['\\Seen']),
    ...Array.from({ length: 35 }, (_, i) => dated(7 + i, 53 - i, ['\\Seen'])),
  ];
  const sent = dated(1, 55, ['\\Seen'], { 'Message-ID': '<reply@example.org>' });
  const fixture = await startImap(t, { messages, folders: { Sent: { mark: '\\Sent', messages: [sent] } } });
  const box = await openMailbox({ host: '127.0.0.1', port: fixture.port, user: USER, password: PASSWORD }, { plainLoopback: true });
  t.after(() => box.close());
  const store = await openFeedStore({ dataDir: await tempDir(t), now: () => T0 });
  const table = store.mail;
  const range = { box, table, source: 'mail:synthetic', now: T0, memory: { scanIntakeSent: true } };
  const knownInbox = () => [...table.known(range.source, 'INBOX').keys()].sort((a, b) => a - b);
  await syncMailbox({ ...range, isFirst: true, isIdle: () => assert.fail('the first check must not backfill') });
  assert.deepEqual(knownInbox(), [2, 3, 4, 5, 6]);
  assert.equal(itemsOf(table, range.source, 'Home', T0).length, 5);
  assert.deepEqual(await box.findText(['Text 1.']), [1], 'mailbox-wide search still sees mail outside the initial window');

  await syncMailbox({ ...range, isIdle: () => false });
  assert.deepEqual(knownInbox(), [2, 3, 4, 5, 6]);
  await syncMailbox({ ...range, isIdle: () => true });
  const older = knownInbox().slice(5);
  assert.deepEqual(older, Array.from({ length: 30 }, (_, i) => 12 + i));
  assert.ok(older.every((uid) => table.all().some((row) => row.role === 'inbox' && row.uid === uid && table.read(row.n).data.intakeBackfill)));
  assert.ok(itemsOf(table, range.source, 'Home', T0).some((item) => item.extra?.intakeBackfill));

  await syncMailbox({ ...range, isIdle: () => true });
  assert.equal(knownInbox().length, 41);
  await syncMailbox({ ...range, isIdle: () => false });
  assert.equal(knownInbox().length, 41, 'changing the scan window must keep older cached mail');
  fixture.messages = fixture.messages.filter(({ uid }) => uid !== 1);
  await syncMailbox({ ...range, isIdle: () => false });
  assert.ok(!knownInbox().includes(1), 'removed mail is forgotten only after checking that it has gone');

  assert.equal((await openPreferences({ read: async () => null })).get().days, 14);
  assert.equal((await openPreferences({ read: async () => ({ days: 90 }) })).get().days, 90);
});

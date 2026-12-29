/** A mail that was sent off, and then something changed: the time, the data, the account. It is held, and never lost or sent by surprise. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { DATABASE_FILE } from '../server/database.mjs';
import { createSentCopies } from '../server/modules/mail/sent-copies.mjs';
import { SURE_MS } from '../server/modules/mail/outbox.mjs';
import { ACCEPT_MS } from '../server/modules/mail/smtp.mjs';
import { inSent, letter, pause, startWriting } from './send-helpers.mjs';
import { until } from './server-mail-helpers.mjs';

const HOURS = 3_600_000;
/** Does something once, at the moment that a pretend server hears this. */
function onCommand({ commands }, what, work) {
  commands.push = function push(line) {
    if (what.test(line)) {
      delete commands.push;
      work();
    }
    return Array.prototype.push.call(this, line);
  };
}
const switchOff = (mail) => mail.store.choose([['modules', 'list', mail.store.choices.modules().map((one) => ({ ...one, on: one.on && one.id !== 'mail' }))]], { by: 'person' });
/** The database cannot write this step, so many times. */
function failStep({ outgoing }, isIt, times) {
  const { step } = outgoing;
  const seen = { failed: 0 };
  outgoing.step = (id, expected, next, at) => {
    if (isIt(next, expected) && seen.failed < times) {
      seen.failed += 1;
      throw new Error('disk full');
    }
    return step(id, expected, next, at);
  };
  return seen;
}

test('a computer that sleeps while the mailbox is asked, or while it signs in, does not send hours later', async (t) => {
  for (const where of ['mailbox', 'server']) {
    const { imap, smtp, clock, write, send, reaches, stateOf } = await startWriting(t);
    onCommand(where === 'mailbox' ? imap : smtp, where === 'mailbox' ? /SEARCH/ : /^RCPT/, () => (clock.ahead = 8 * HOURS));
    const draft = await write();
    await send(draft);
    await reaches(draft.id, 'refused');
    assert.equal(clock.ahead, 8 * HOURS);
    const { problem, text } = await stateOf(draft.id);
    assert.deepEqual([problem.kind, text], ['stopped', 'See you at nine.']);
    assert.match(problem.text, /asleep/);
    await pause(80);
    assert.equal(smtp.accepted.length, 0);
    assert.ok(!smtp.commands.includes('(text)') && inSent(imap).length === 0);
  }
});

test('a clock that is set back or forward while the mail waits: it is held', async (t) => {
  const back = await startWriting(t, { writing: { undoMs: 120 } });
  const draft = await back.write();
  await back.send(draft);
  back.clock.ahead = -HOURS;
  await back.reaches(draft.id, 'refused');
  assert.match((await back.stateOf(draft.id)).problem.text, /clock/);
  assert.equal(back.smtp.connections, 0);

  // It slept for an hour, and the clock was set back by as much.
  let slept = 0;
  const both = await startWriting(t, { writing: { undoMs: 120, steady: () => performance.now() + slept } });
  const other = await both.write();
  await both.send(other);
  slept = HOURS;
  await both.reaches(other.id, 'refused');
  assert.equal(both.smtp.connections, 0);
});

test('mail that is switched off while a mail waits, or while it signs in, sends nothing', async (t) => {
  const waiting = await startWriting(t, { writing: { undoMs: 120 } });
  const draft = await waiting.write();
  await waiting.send(draft);
  await switchOff(waiting.mail);
  await waiting.reaches(draft.id, 'refused');
  assert.match((await waiting.stateOf(draft.id)).problem.text, /switched off/);
  assert.equal(waiting.smtp.connections, 0);

  const signing = await startWriting(t);
  onCommand(signing.smtp, /^AUTH/, () => void switchOff(signing.mail));
  const other = await signing.write();
  await signing.send(other);
  await signing.reaches(other.id, 'refused');
  assert.match((await signing.stateOf(other.id)).problem.text, /switched off/);
  assert.equal(signing.smtp.accepted.length, 0);
});

test('a locked database does not stop the server: the mail goes out once when it is free again', async (t) => {
  const { smtp, write, send, reaches, dataDir } = await startWriting(t, { writing: { undoMs: 100, againMs: 50 } });
  const draft = await write();
  await send(draft);
  const other = new DatabaseSync(path.join(dataDir, DATABASE_FILE));
  other.exec('BEGIN IMMEDIATE');
  // The timer of this comes after the one that sends, which waits five seconds for the lock and then gives up.
  await pause(300);
  other.exec('ROLLBACK');
  other.close();
  await reaches(draft.id, 'sent');
  await pause(150);
  assert.equal(smtp.accepted.length, 1);
});

test('a full database at any step: no crash, no second mail, and it never stays at “Sending…”', async (t) => {
  const start = () => startWriting(t, { writing: { againMs: 30 } });
  const one = await start();
  const taking = failStep(one.mail.store.mail, ({ state }) => state === 'sending', 2);
  const draft = await one.write();
  await one.send(draft);
  await one.reaches(draft.id, 'sent');
  assert.deepEqual([taking.failed, one.smtp.accepted.length], [2, 1]);

  const two = await start();
  two.smtp.refuse.to = { 'odile@farrow.example': '550 5.1.1 nobody' };
  const failing = failStep(two.mail.store.mail, ({ state }) => state === 'refused', 3);
  const second = await two.write();
  await two.send(second);
  await two.reaches(second.id, 'refused');
  assert.match((await two.stateOf(second.id)).problem.text, /Check the address/);
  assert.equal(failing.failed, 3);

  const three = await start();
  const before = failStep(three.mail.store.mail, ({ state }) => state === 'text', 1);
  const third = await three.write();
  await three.send(third);
  await three.reaches(third.id, 'refused');
  assert.deepEqual([before.failed, three.smtp.accepted.length], [1, 0]);

  const four = await start();
  const after = failStep(four.mail.store.mail, ({ state }) => state === 'sent', 2);
  const fourth = await four.write();
  await four.send(fourth);
  await four.reaches(fourth.id, 'sent');
  await pause(100);
  assert.deepEqual([after.failed, four.smtp.accepted.length], [2, 1]);
});

test('an account that got another address while the mail waited does not send it', async (t) => {
  const { smtp, credentials, write, send, reaches, stateOf } = await startWriting(t, { writing: { undoMs: 120 } });
  const draft = await write();
  await send(draft);
  for (const [name, value] of credentials.secrets) credentials.secrets.set(name, value.replaceAll('ada@example.org', 'eva@example.org'));
  await reaches(draft.id, 'refused');
  assert.match((await stateOf(draft.id)).problem.text, /address of this account has changed/);
  assert.equal(smtp.connections, 0);
});

test('a draft from an older copy that the person changes is another mail, and its text stays', async (t) => {
  const { mail, imap, smtp, write, send, reaches, stateOf } = await startWriting(t);
  const draft = await write();
  const { outgoing } = mail.store.mail;
  const { messageId } = outgoing.get(draft.id).data;
  outgoing.step(draft.id, { from: ['draft'] }, { data: { mayBeSent: true } }, Date.now());
  const { draft: changed } = await mail.call('draft/save', { ...await stateOf(draft.id), text: 'No, at ten.' });
  assert.notEqual(outgoing.get(draft.id).data.messageId, messageId);
  // The mail as it was did go out. The next reading of the mailbox finds that.
  imap.folders.Sent.messages.push({ uid: 900, raw: letter('Saturday', { From: 'ada@example.org', 'Message-ID': messageId }) });
  await mail.call('check', {});
  await until(() => mail.store.mail.isSent(changed.account, messageId));
  assert.deepEqual([(await stateOf(draft.id)).state, (await stateOf(draft.id)).text], ['draft', 'No, at ten.']);
  // The person hears of that once, and then decides.
  const told = await send(changed);
  assert.equal(told.state, 'refused');
  assert.match(told.problem.text, /earlier version of this mail was sent/);
  assert.equal(smtp.connections, 0);
  await send(told);
  await reaches(draft.id, 'sent');
  assert.equal(smtp.accepted.length, 1);
  assert.match(smtp.accepted[0].raw, /No, at ten\./);
});

// ---- The copy in the folder for sent mail -----------------------------------------------------------------

/** Only what `createSentCopies` uses, with servers that are never reached. */
function copying(signIn, { keeps = true } = {}) {
  const row = { id: 'out-1', source: 'mail:1', state: 'sent', data: { messageId: '<1@x.example>', raw: 'raw', text: 'My only copy', copy: 'waiting', sentAt: 1 } };
  const box = { has: false, puts: 0 };
  const turns = [];
  const copies = createSentCopies({
    table: { isSent: () => box.has && !box.syncFailed, outgoing: { get: () => row, step: (_id, _from, { data }) => Object.assign(row, { data: typeof data === 'function' ? data(row.data) : { ...row.data, ...data } }) } },
    now: () => 1, alone: (_source, work) => work(), signInOf: async () => signIn, readFolder: async () => {}, onChange() {},
    after: (_ms, work) => turns.push(work()),
    visit: (_source, work) => work({
      folders: async () => [{ role: 'sent', path: 'Sent' }], open: async () => {}, makeFolder: async () => {},
      findId: async () => (box.has ? [1] : []),
      append: async () => { box.puts += 1; box.has = keeps; },
    }),
  });
  return { row, box, copies, async all() { for (let i = 0; i < turns.length; i += 1) await turns[i]; } };
}
const GMAIL = { host: 'imap.gmail.com', port: 993, user: 'a@gmail.com', password: 'x' };

test('reading at Gmail and sending elsewhere: the copy is made, because nobody else makes it', async () => {
  const { row, box, copies, all } = copying({ ...GMAIL, smtp: { host: 'out.example.org', port: 465 } });
  copies.follow(row);
  await all();
  assert.deepEqual([box.puts, row.data.copy, row.data.text], [1, 'done', '']);
});

test('a reply stays readable when the server has its Sent copy but the local sync missed it', async () => {
  const { box, row, copies, all } = copying(GMAIL);
  box.has = true;
  box.syncFailed = true;
  copies.follow(row);
  await all();
  assert.equal(row.data.copy, 'waiting');
  assert.equal(row.data.text, 'My only copy');
  box.syncFailed = false;
  copies.follow(row);
  await all();
  assert.equal(row.data.copy, 'done');
  assert.equal(box.puts, 0);
});

test('the only text is never wiped before the mailbox shows the mail', async () => {
  // Gmail puts it there itself, but does not show it.
  const slow = copying(GMAIL);
  slow.copies.follow(slow.row);
  await slow.all();
  assert.deepEqual([slow.box.puts, slow.row.data.copy, slow.row.data.text], [0, 'waiting', 'My only copy']);
  slow.box.has = true;
  slow.copies.follow(slow.row);
  await slow.all();
  assert.deepEqual([slow.row.data.copy, slow.row.data.text], ['done', '']);
  // A server that says yes and keeps nothing. It is put there once, not at every turn.
  const strange = copying({ ...GMAIL, host: 'imap.example.org' }, { keeps: false });
  strange.copies.follow(strange.row);
  await strange.all();
  assert.deepEqual([strange.box.puts, strange.row.data.copy, strange.row.data.text], [1, 'waiting', 'My only copy']);
});

test('a slow server gets the ten minutes of RFC 5321, nobody is asked before that, and the page says what it waits for', async (t) => {
  assert.equal(ACCEPT_MS, 600_000);
  assert.ok(SURE_MS > ACCEPT_MS);
  const { mail, write, send, stateOf, clock, smtp } = await startWriting(t);
  smtp.isSilent = true;
  const draft = await write();
  await send(draft);
  await until(() => mail.store.mail.outgoing.get(draft.id).state === 'text');
  assert.equal((await stateOf(draft.id)).isSlow, undefined);
  clock.ahead = 30_000;
  const shown = await stateOf(draft.id);
  assert.deepEqual([shown.state, shown.isSlow], ['sending', true]);
});

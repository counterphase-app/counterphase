/** Sending: only by the click of the person, and never twice, wherever the connection breaks. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { DATABASE_FILE } from '../server/database.mjs';
import { certificate, helpersFor, inSent, letter, pause, startWriting } from './send-helpers.mjs';
import { mimeParts, until } from './server-mail-helpers.mjs';
import { STEPS } from './smtp-server.mjs';

/** Writes what a crash would have left behind. */
function changeRow(dataDir, id, { state, version, claim, textAt }) {
  const db = new DatabaseSync(path.join(dataDir, DATABASE_FILE));
  const data = JSON.parse(String(db.prepare('SELECT data FROM mail_outgoing WHERE id = ?').get(id).data));
  db.prepare('UPDATE mail_outgoing SET state = ?, version = ?, claim = ?, data = ? WHERE id = ?').run(state, version, claim, JSON.stringify({ ...data, problem: undefined, ...(textAt ? { textAt } : {}) }), id);
  db.close();
}

test('a reply goes to the right address, in the same conversation, with a quote, and once to Sent', async (t) => {
  const { mail, imap, smtp, send, reaches } = await startWriting(t, { inbox: [letter('Boat trip', { 'Reply-To': 'Crew <crew@farrow.example>', Cc: 'Bram <bram@example.net>, ada@example.org', References: '<first@farrow.example> <second@farrow.example>' })] });
  const { draft } = await mail.call('draft', { answers: mail.items()[0].id });
  assert.equal(draft.to, 'Crew <crew@farrow.example>');
  assert.equal(draft.subject, 'Re: Boat trip');
  assert.equal(draft.reply.everyone, 'Bram <bram@example.net>');
  assert.equal(draft.reply.isElsewhere, true);
  const saved = (await mail.call('draft/save', { ...draft, text: 'Yes, with pleasure.', cc: draft.reply.everyone })).draft;
  await send(saved);
  await until(() => smtp.accepted.length === 1);
  await until(() => inSent(imap).length === 1);
  const { from, to, raw } = smtp.accepted[0];
  assert.deepEqual([from, to], ['ada@example.org', ['crew@farrow.example', 'bram@example.net']]);
  assert.match(raw, /\r\nIn-Reply-To: <boat-trip@farrow\.example>\r\n/);
  assert.match(raw, /\r\nReferences: <first@farrow\.example>\r\n <second@farrow\.example>\r\n <boat-trip@farrow\.example>\r\n/);
  assert.match(mimeParts(raw)[0].body.trimEnd().replaceAll('\r\n', '\n'), /^Yes, with pleasure\.\n\nOn .*, Odile Farrow wrote:\n> Shall we take the boat on Saturday\?\n>\n> Odile$/);
  assert.equal(inSent(imap)[0], raw);
  await until(async () => (await mail.call('list?box=sent')).items.some(({ mail: { writing } }) => !writing));
  assert.equal((await mail.call('list?box=sent')).items.length, 1);
  assert.equal(mail.items()[0].mail.isAnswered, true);
  assert.equal((await mail.call('list?box=drafts')).items.length, 0);
  await pause(150);
  assert.equal(inSent(imap).length, 1);
  await reaches(draft.id, 'sent');
});

test('a provider that keeps its own copy gets no second one', async (t) => {
  const { imap, smtp, write, send } = await startWriting(t);
  smtp.onAccepted = ({ raw }) => imap.folders.Sent.messages.push({ uid: 900, raw: Buffer.from(raw), flags: ['\\Seen'] });
  await send(await write());
  await until(() => smtp.accepted.length === 1);
  await pause(250);
  assert.equal(inSent(imap).length, 1);
  assert.ok(!imap.commands.some((one) => one.startsWith('APPEND')));
});

test('a copy whose answer was lost is not made twice, and a mailbox without a folder for it gets one', async (t) => {
  const { imap, smtp, write, send } = await startWriting(t, { folders: {} });
  imap.breakAt = { on: /^APPEND/, when: 'after' };
  await send(await write());
  await until(() => smtp.accepted.length === 1);
  await until(() => inSent(imap).length === 1);
  await pause(250);
  assert.equal(inSent(imap).length, 1);
});

/** Before the text nothing can have gone out. From then on only the mailbox or the person can tell. */
const isBeforeText = (step) => STEPS.indexOf(step) < STEPS.indexOf('text');
for (const step of STEPS.filter((one) => !['starttls', 'ehlo again'].includes(one))) {
  test(`never twice: the connection breaks at "${step}"`, async (t) => {
    const { mail, imap, smtp, write, send, reaches, stateOf } = await startWriting(t);
    smtp.breakAt = step;
    const draft = await write();
    await send(draft);
    const arrived = ['accepted', 'quit'].includes(step) ? 1 : 0;
    const expected = step === 'quit' ? 'sent' : isBeforeText(step) ? 'refused' : 'unsure';
    await reaches(draft.id, expected);
    await pause(250);
    const after = await stateOf(draft.id);
    assert.equal(after.state, expected);
    assert.equal(smtp.accepted.length, arrived);
    assert.equal(smtp.connections, 1, 'it did not try again by itself');
    if (expected === 'sent') return;
    if (expected === 'refused') {
      assert.equal(after.problem.kind, 'temporary');
      // Only another click sends it, with the same Message-ID.
      await send(after);
      await until(() => smtp.accepted.length === 1);
      return;
    }
    assert.deepEqual([after.canAsk, after.hasLooked], [true, true]);
    // A click that does not answer the question does nothing.
    assert.equal((await mail.call('send', { id: draft.id, version: after.version })).isConflict, true);
    await pause(80);
    assert.equal(smtp.connections, 1);
    if (arrived) {
      imap.folders.Sent.messages.push({ uid: 900, raw: Buffer.from(smtp.accepted[0].raw) });
      assert.equal((await mail.call('send/look', { id: draft.id })).draft.state, 'sent');
      await pause(150);
      assert.deepEqual([smtp.accepted.length, inSent(imap).length], [1, 1]);
    } else {
      await send(after, { again: true });
      await until(() => smtp.accepted.length === 1);
      await reaches(draft.id, 'sent');
    }
  });
}

for (const step of ['ehlo', 'starttls', 'ehlo again', 'password', 'data', 'end', 'accepted']) {
  test(`never twice, with encryption that starts later: the connection breaks at "${step}"`, async (t) => {
    const keys = await certificate(t);
    const { smtp, write, send, reaches } = await startWriting(t, { smtp: keys, writing: { smtpOptions: { ca: keys.cert, answerMs: 2000, acceptMs: 2000 } } });
    smtp.breakAt = step;
    const draft = await write();
    await send(draft);
    await reaches(draft.id, ['end', 'accepted'].includes(step) ? 'unsure' : 'refused');
    await pause(150);
    assert.deepEqual([smtp.connections, smtp.accepted.length], [1, step === 'accepted' ? 1 : 0]);
  });
}

test('when only the answer is lost and the mailbox has the mail, nobody is asked', async (t) => {
  const { imap, smtp, write, send, reaches } = await startWriting(t);
  smtp.onAccepted = ({ raw }) => imap.folders.Sent.messages.push({ uid: 900, raw: Buffer.from(raw) });
  smtp.breakAt = 'accepted';
  const draft = await write();
  await send(draft);
  await reaches(draft.id, 'sent');
  await pause(150);
  assert.deepEqual([smtp.accepted.length, inSent(imap).length], [1, 1]);
});

test('“Send again” looks in the mailbox first, and Undo of it does not say that nothing went out', async (t) => {
  const { mail, imap, smtp, write, send, reaches, stateOf } = await startWriting(t, { writing: { undoMs: 120 } });
  smtp.breakAt = 'accepted';
  const draft = await write();
  await send(draft);
  await reaches(draft.id, 'unsure');
  await until(async () => (await stateOf(draft.id)).canAsk);
  await send(await stateOf(draft.id), { again: true });
  assert.equal((await mail.call('send/undo', { id: draft.id })).draft.state, 'unsure');
  await send(await stateOf(draft.id), { again: true });
  // It turns up in the meantime.
  imap.folders.Sent.messages.push({ uid: 900, raw: Buffer.from(smtp.accepted[0].raw) });
  await reaches(draft.id, 'sent');
  assert.equal(smtp.accepted.length, 1);
});

test('the person can say that it arrived', async (t) => {
  const { mail, imap, smtp, write, send, reaches } = await startWriting(t);
  smtp.breakAt = 'accepted';
  const draft = await write();
  await send(draft);
  await reaches(draft.id, 'unsure');
  await mail.call('send/arrived', { id: draft.id });
  await until(() => inSent(imap).length === 1);
  assert.equal(smtp.accepted.length, 1);
});

test('Undo in the first seconds, and a second click is the same click', async (t) => {
  const { mail, smtp, write, send, stateOf, reaches } = await startWriting(t, { writing: { undoMs: 150 } });
  const draft = await write();
  const [one, two] = await Promise.all([send(draft), mail.call('send', { id: draft.id, version: draft.version })]);
  assert.equal(one.state, 'waiting');
  assert.equal(two.draft.state, 'waiting');
  assert.equal((await mail.call('send/undo', { id: draft.id })).draft.state, 'draft');
  await pause(250);
  assert.deepEqual([smtp.connections, (await stateOf(draft.id)).text], [0, 'See you at nine.']);
  const again = await stateOf(draft.id);
  await send(again);
  await send(again);
  await reaches(draft.id, 'sent');
  await send(again);
  await assert.rejects(mail.call('send/undo', { id: draft.id }), { code: 'conflict' });
  await pause(200);
  assert.equal(smtp.accepted.length, 1);
});

test('what another window changed since is not sent', async (t) => {
  const { mail, smtp, write } = await startWriting(t);
  const draft = await write();
  await mail.call('draft/save', { ...draft, text: 'Not at nine.' });
  const answer = await mail.call('send', { id: draft.id, version: draft.version });
  assert.deepEqual([answer.isConflict, answer.draft.state, answer.draft.text], [true, 'draft', 'Not at nine.']);
  await pause(100);
  assert.equal(smtp.connections, 0);
});

test('closed within the ten seconds: nothing goes out, also after a restart, and it says so', async (t) => {
  const { mail, smtp, write, send, open } = await startWriting(t, { writing: { undoMs: 5000 } });
  const draft = await write();
  await send(draft);
  await mail.stop();
  const next = await open();
  const { stateOf } = helpersFor(next);
  await pause(200);
  const after = await stateOf(draft.id);
  assert.deepEqual([after.state, after.problem.kind, after.text], ['refused', 'stopped', 'See you at nine.']);
  assert.equal(smtp.connections, 0);
  assert.deepEqual(next.status().writing.map(({ state }) => state), ['refused']);
});

test('a computer that slept does not send hours later', async (t) => {
  const { clock, smtp, write, send, reaches, stateOf } = await startWriting(t, { writing: { undoMs: 60 } });
  const draft = await write();
  await send(draft);
  clock.ahead = 8 * 3_600_000;
  await reaches(draft.id, 'refused');
  assert.match((await stateOf(draft.id)).problem.text, /asleep/);
  assert.equal(smtp.connections, 0);
});

/** A crash: the data as it was at that moment, and then another start. */
for (const [state, expected] of [['waiting', 'refused'], ['sending', 'refused'], ['text', 'unsure']]) {
  test(`a crash in "${state}" sends nothing after the restart`, async (t) => {
    const { clock, mail, smtp, write, send, open, dataDir, stateOf } = await startWriting(t, { writing: { undoMs: 5000, sureMs: 60_000 } });
    const draft = await write();
    await send(draft);
    const { version } = await stateOf(draft.id);
    await mail.stop();
    changeRow(dataDir, draft.id, { state, version, claim: 'of-the-one-that-crashed', textAt: Date.now() });
    const next = await open();
    const helpers = helpersFor(next);
    await pause(60);
    const after = await helpers.stateOf(draft.id);
    assert.equal(after.state, expected);
    if (expected === 'unsure') {
      // Another Counterphase could still be sending it. Until that is over, nobody can send it again.
      assert.equal(after.canAsk, false);
      assert.equal((await next.call('send', { id: draft.id, version: after.version, again: true })).isConflict, true);
      clock.ahead += 60_000;
      assert.equal((await helpers.stateOf(draft.id)).canAsk, true);
    }
    await pause(200);
    assert.equal(smtp.connections, 0);
  });
}

test('a crash after the server took it: the mailbox tells, and it is not sent again', async (t) => {
  const { mail, imap, smtp, write, send, open, dataDir, reaches, stateOf } = await startWriting(t);
  smtp.breakAt = 'accepted';
  const draft = await write();
  await send(draft);
  await reaches(draft.id, 'unsure');
  const { version } = await stateOf(draft.id);
  await mail.stop();
  changeRow(dataDir, draft.id, { state: 'sending', version: version + 1, claim: 'x' });
  imap.folders.Sent.messages.push({ uid: 900, raw: Buffer.from(smtp.accepted[0].raw) });
  const next = helpersFor(await open());
  await next.reaches(draft.id, 'sent');
  assert.equal(smtp.accepted.length, 1);
});

test('two servers on one folder send it once, or not at all', async (t) => {
  for (const delay of [0, 20, 60, 90, 110, 130]) {
    const { smtp, write, send, open, reaches, stateOf } = await startWriting(t, { writing: { undoMs: 90 } });
    const draft = await write();
    await send(draft);
    await pause(delay);
    const second = helpersFor(await open());
    await reaches(draft.id, 'sent', 'refused', 'unsure');
    await pause(150);
    const { state } = await stateOf(draft.id);
    assert.equal((await second.stateOf(draft.id)).state, state);
    assert.ok(smtp.accepted.length <= 1);
    if (state === 'refused') assert.equal(smtp.accepted.length, 0, 'refused means that nothing went out');
    if (smtp.accepted.length) assert.equal(state, 'sent');
  }
});

test('stopping lets a text that is on its way finish, and stops everything else', async (t) => {
  const { mail, smtp, write, send, open } = await startWriting(t);
  smtp.refuse.text = null;
  let stopping;
  smtp.onAccepted = () => (stopping = mail.stop());
  const draft = await write();
  await send(draft);
  await until(() => Boolean(stopping));
  await stopping;
  const next = helpersFor(await open());
  await next.reaches(draft.id, 'sent');
  await pause(200);
  assert.equal(smtp.accepted.length, 1);
});

// ---- What can go wrong --------------------------------------------------------------------------------

test('a wrong password, refused addresses, and a mail that is too large: nothing goes out, and the person can read why', async (t) => {
  const { smtp, write, send, reaches, stateOf } = await startWriting(t);
  const attempt = async (fields) => {
    const draft = await write(fields);
    await send(draft);
    await reaches(draft.id, 'refused');
    const { problem, text } = await stateOf(draft.id);
    assert.ok(text);
    assert.doesNotMatch(JSON.stringify(problem), /7421|unknown user/);
    return problem;
  };
  smtp.password = 'another';
  assert.equal((await attempt()).kind, 'signin');
  smtp.password = 'pa"ss \\wörd-7421';
  smtp.refuse.to = { 'bram@example.net': '550 unknown user 7421' };
  assert.match((await attempt({ to: 'odile@farrow.example, bram@example.net' })).text, /does not accept bram@example\.net.*not sent to the others/);
  assert.match((await attempt({ to: 'bram@example.net' })).text, /does not accept bram@example\.net\. Check the address\.$/);
  smtp.refuse.to = { 'bram@example.net': '450 later' };
  assert.match((await attempt({ to: 'bram@example.net' })).text, /right now/);
  smtp.refuse = { text: '552 too much' };
  assert.match((await attempt()).text, /too large/);
  smtp.refuse = { text: '554 spam 7421' };
  assert.match((await attempt()).text, /refused this mail/);
  smtp.refuse = {};
  smtp.offers = ['SIZE 100', 'AUTH PLAIN'];
  assert.match((await attempt()).text, /too large/);
  assert.equal(smtp.accepted.length, 0);
  smtp.stop();
  assert.equal((await attempt()).kind, 'temporary');
});

test('addresses and headers are checked before anything is put on its way', async (t) => {
  const { mail, smtp, write } = await startWriting(t, { writing: { undoMs: 5000 } });
  const refuses = async (fields, code = 'invalid_request') => {
    const draft = await write(fields);
    await assert.rejects(mail.call('send', { id: draft.id, version: draft.version }), { code });
  };
  await refuses({ to: '' });
  await refuses({ to: 'odile' });
  await refuses({ to: 'odile@farrow.example, nobody' });
  await refuses({ to: 'odilé@farrow.example' });
  await refuses({ to: 'a b@farrow.example' });
  await refuses({ text: ' ', subject: '' });
  const people = (from, count) => Array.from({ length: count }, (_, n) => `p${from + n}@example.net`).join(', ');
  await refuses({ to: people(0, 60), cc: people(60, 41) });
  // Who is in both gets it once, and counts once.
  const most = await write({ to: people(0, 60), cc: people(59, 41) });
  assert.equal((await mail.call('send', { id: most.id, version: most.version })).draft.state, 'waiting');
  await mail.call('send/undo', { id: most.id });
  assert.equal(smtp.connections, 0);
});

test('with mail switched off nothing is sent, and a removed account takes its drafts along', async (t) => {
  const { mail, smtp, write } = await startWriting(t);
  const draft = await write();
  await mail.store.choose([['modules', 'list', mail.store.choices.modules().map((one) => ({ ...one, on: one.on && one.id !== 'mail' }))]], { by: 'person' });
  await assert.rejects(mail.call('send', { id: draft.id, version: draft.version }), { code: 'unavailable' });
  const { accounts } = await mail.call('accounts');
  await mail.call('remove', { id: accounts[0].id });
  await assert.rejects(mail.call(`draft?id=${draft.id}`), { code: 'not_found' });
  assert.equal(smtp.connections, 0);
});

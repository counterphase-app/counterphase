/** Drafts: kept while the person types, and never lost to another window, a crash, a backup or a mark. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { collectExport } from '../server/commands/export.mjs';
import { openBackups } from '../server/modules/keep/backups.mjs';
import { finish, putInPlace } from '../server/modules/keep/restore.mjs';
import { openDoors } from '../server/door.mjs';
import { helpersFor, letter, pause, startWriting } from './send-helpers.mjs';
import { USER } from './server-mail-helpers.mjs';

const titles = async (mail, box) => (await mail.call(`list?box=${box}`)).items.map(({ title }) => title);

test('a draft is there after a crash, and an empty one is nowhere', async (t) => {
  const { mail, write, open } = await startWriting(t);
  const draft = await write({ text: 'Half a sent' });
  await mail.call('draft', {});
  assert.deepEqual(await titles(mail, 'drafts'), ['Saturday']);
  // Without stopping the first one.
  const next = await open();
  assert.equal((await next.call(`draft?id=${draft.id}`)).draft.text, 'Half a sent');
  assert.deepEqual(await titles(next, 'drafts'), ['Saturday']);
});

test('two windows: neither writes over the other, and both texts can be kept', async (t) => {
  const { mail, write, stateOf } = await startWriting(t);
  const draft = await write({ text: 'One' });
  const a = (await mail.call('draft/save', { ...draft, text: 'One and a' })).draft;
  const b = await mail.call('draft/save', { ...draft, text: 'One and b' });
  assert.deepEqual([b.isConflict, b.draft.text, b.draft.version], [true, 'One and a', a.version]);
  assert.equal((await stateOf(draft.id)).text, 'One and a');
  const other = (await mail.call('draft/save', { ...draft, text: 'One and b', asOther: true })).draft;
  assert.notEqual(other.id, draft.id);
  assert.deepEqual([(await stateOf(draft.id)).text, (await stateOf(other.id)).text], ['One and a', 'One and b']);
  // An answer that got lost, and the same save again, is no conflict.
  const again = await mail.call('draft/save', { ...draft, text: 'One and a' });
  assert.deepEqual([again.isConflict, again.draft.version], [undefined, a.version]);
});

test('an answer is started once, also from two windows, and for old mail that was kept without its headers', async (t) => {
  const { mail, imap } = await startWriting(t, { inbox: [letter('Boat trip', { 'Reply-To': 'crew@farrow.example', 'In-Reply-To': '<earlier@farrow.example>' })] });
  const [{ id }] = mail.items();
  const row = mail.store.mail.all()[0];
  const { data, ...rest } = mail.store.mail.placeOf(row.n);
  delete data.refs;
  delete data.replyTo;
  mail.store.mail.add(row.source, row.folder, [{ ...rest, data }]);
  imap.refuse = /EXAMINE/;
  await assert.rejects(mail.call('draft', { answers: id }), (err) => err.name === 'CounterphaseError');
  imap.refuse = null;
  const [one, two] = await Promise.all([mail.call('draft', { answers: id }), mail.call('draft', { answers: id })]);
  assert.equal(one.draft.id, two.draft.id);
  assert.equal(one.draft.to, 'crew@farrow.example');
  assert.deepEqual(mail.store.mail.outgoing.get(one.draft.id).data.reply.refs, ['<earlier@farrow.example>']);
});

test('an answer to mail of the person’s own goes to whom it went', async (t) => {
  const { mail } = await startWriting(t, { sent: [letter('My plan', { From: `Ada Byron <${USER}>`, To: 'Odile <odile@farrow.example>', Cc: 'bram@example.net' })] });
  const { items: [{ id }] } = await mail.call('list?box=sent');
  const { draft } = await mail.call('draft', { answers: id });
  assert.deepEqual([draft.to, draft.reply.everyone, draft.reply.isElsewhere], ['Odile <odile@farrow.example>', 'bram@example.net', false]);
});

test('a deleted draft comes back with Undo, and after a day only its id is left', async (t) => {
  const { mail, write, clock, open, stateOf } = await startWriting(t);
  const draft = await write();
  await mail.call('draft/bin', { id: draft.id });
  assert.deepEqual(await titles(mail, 'drafts'), []);
  await assert.rejects(stateOf(draft.id), { code: 'not_found' });
  await assert.rejects(mail.call('send', { id: draft.id, version: draft.version }), { code: 'not_found' });
  assert.equal((await mail.call('draft/unbin', { id: draft.id })).draft.text, 'See you at nine.');
  await mail.call('draft/bin', { id: draft.id });
  clock.ahead += 25 * 3_600_000;
  const next = await open();
  const row = next.store.mail.outgoing.get(draft.id);
  assert.deepEqual([row.state, row.data.text, row.data.to], ['gone', '', '']);
});

test('suggestions come from the mail that is here, those written to first, and never from newsletters or machines', async (t) => {
  const { mail } = await startWriting(t, {
    inbox: [letter('Boat trip'), letter('News', { From: 'Shop <shop@example.com>', 'List-Unsubscribe': '<https://example.com/x>' }), letter('Receipt', { From: 'no-reply@example.com' })],
    sent: [letter('Hello', { From: USER, To: 'Bram <bram@example.net>, ada@example.org' })],
  });
  assert.deepEqual((await mail.call('people')).people, [{ name: 'Bram', address: 'bram@example.net' }, { name: 'Odile Farrow', address: 'odile@farrow.example' }]);
});

test('an answer to private mail is private, and no agent ever sees a draft', async (t) => {
  const { mail, write } = await startWriting(t);
  const [{ id }] = mail.items();
  await mail.choose('account', { account: (await mail.call('accounts')).accounts[0].id, ai: 'agent' });
  const { draft } = await mail.call('draft', { answers: id });
  assert.equal(draft.private, undefined);
  await mail.call('draft/save', { ...draft, text: 'Between us' });
  await mail.call('private', { id, private: true });
  assert.ok((await mail.call(`draft?id=${draft.id}`)).draft.private);
  const { items: [item] } = await mail.call('list?box=drafts');
  assert.ok(item.private);
  assert.equal(openDoors(mail.store).agents.getItem(item.id), null);
  await write({ text: 'Open' });
  assert.ok(!JSON.stringify(mail.items()).includes('Between us'));
});

test('what did not go out is in “Needs you”, only for the person', async (t) => {
  const { createWriting } = await import('../server/modules/mail/writing.mjs');
  assert.equal(typeof createWriting, 'function');
  const { mail, smtp, write, send, reaches } = await startWriting(t);
  smtp.password = 'other';
  const draft = await write();
  await send(draft);
  await reaches(draft.id, 'refused');
  assert.deepEqual(mail.status().writing.map(({ state, problem }) => [state, problem.kind]), [['refused', 'signin']]);
  const { outgoingNeeds } = await import('../server/modules/mail/needs.mjs');
  assert.deepEqual(outgoingNeeds(mail.store.mail.outgoing.all()), [{ id: `mail:${draft.id}`, kind: 'mail', title: 'Saturday', detail: 'Your mail was not sent. It is in Drafts.' }]);
});

test('the export has drafts, and nothing of how they go over the wire', async (t) => {
  const { mail, write, dataDir, smtp, send, reaches } = await startWriting(t);
  await write({ text: 'Half a sent' });
  await mail.call('draft', {});
  smtp.breakAt = 'accepted';
  const unsure = await write({ subject: 'Perhaps' });
  await send(unsure);
  await reaches(unsure.id, 'unsure');
  const { files } = await collectExport({ dataDir });
  const { mail: { written }, more } = JSON.parse(files.find(({ name }) => name === 'counterphase.json').text);
  assert.deepEqual(written.map(({ subject, state, text }) => [subject, state, text]).sort(), [['Perhaps', 'unsure', 'See you at nine.'], ['Saturday', 'draft', 'Half a sent']]);
  assert.ok(written.every(({ raw }) => raw === undefined));
  assert.equal(more?.mail_outgoing, undefined);
});

test('going back to a backup: nothing is sent, a sent or deleted draft stays away, and the newest text wins', async (t) => {
  const app = await startWriting(t, { writing: { undoMs: 400 } });
  const { mail, smtp, write, send, reaches, dataDir, open, stateOf } = app;
  const clock = () => Date.now();
  const backups = await openBackups({ dataDir, store: { copyTo: (file) => mail.store.copyTo(file) }, now: clock });
  const sent = await write({ subject: 'Sent since' });
  const waiting = await write({ subject: 'Was waiting' });
  const gone = await write({ subject: 'Deleted since' });
  const changed = await write({ subject: 'Changed since', text: 'Old' });
  await send(waiting);
  await backups.daily();
  await send(sent);
  await reaches(waiting.id, 'sent');
  await reaches(sent.id, 'sent');
  await mail.call('draft/bin', { id: gone.id });
  await mail.call('draft/save', { ...changed, text: 'New' });
  assert.equal(smtp.accepted.length, 2);
  await pause(200);
  void stateOf;
  await mail.stop();
  await mail.store.close();
  await putInPlace({ dataDir, backup: await backups.find((await backups.describe()).backups[0].id), at: clock() });
  await finish(dataDir);
  const next = await open();
  const helpers = helpersFor(next);
  await pause(600);
  assert.equal(smtp.accepted.length, 2);
  assert.deepEqual(await titles(next, 'drafts'), ['Changed since']);
  assert.equal((await helpers.stateOf(changed.id)).text, 'New');
});

test('a draft that only the backup has comes back, and what was on its way there is a question', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { MAIL_TABLES } = await import('../server/modules/mail/table.mjs');
  const { keepMailNow } = await import('../server/modules/mail/restore.mjs');
  const open = (rows) => {
    const db = new DatabaseSync(':memory:');
    db.exec(MAIL_TABLES);
    for (const [id, source, state] of rows) db.prepare('INSERT INTO mail_outgoing VALUES (?, ?, ?, 3, 5, NULL, ?)').run(id, source, state, JSON.stringify({ text: id }));
    return db;
  };
  const then = open([['a', 'mail:1', 'draft'], ['b', 'mail:1', 'waiting'], ['c', 'mail:1', 'text'], ['d', 'mail:gone', 'draft'], ['e', 'mail:1', 'draft'], ['f', 'mail:1', 'waiting']]);
  const now = open([['e', 'mail:1', 'gone'], ['f', 'mail:1', 'sent'], ['g', 'mail:1', 'draft']]);
  keepMailNow(then, now, (source) => source === 'mail:gone');
  const rows = then.prepare('SELECT id, state, data FROM mail_outgoing ORDER BY id').all().map(({ id, state, data }) => [id, state, Boolean(JSON.parse(String(data)).mayBeSent)]);
  assert.deepEqual(rows, [['a', 'draft', true], ['b', 'unsure', true], ['c', 'unsure', true], ['e', 'gone', false], ['f', 'sent', false], ['g', 'draft', false]]);
});

test('a draft from an older copy is only sent when the mailbox says that it was not sent before', async (t) => {
  const { mail, imap, smtp, write, send, reaches, stateOf } = await startWriting(t);
  const draft = await write();
  const { outgoing } = mail.store.mail;
  outgoing.step(draft.id, { from: ['draft'] }, { data: { mayBeSent: true } }, Date.now());
  imap.refuse = /EXAMINE/;
  await send(await stateOf(draft.id));
  await reaches(draft.id, 'refused');
  assert.match((await stateOf(draft.id)).problem.text, /Counterphase couldn’t check your Sent folder/);
  assert.equal(smtp.connections, 0);
  imap.refuse = null;
  const { messageId } = outgoing.get(draft.id).data;
  imap.folders.Sent.messages.push({ uid: 900, raw: letter('Saturday', { 'Message-ID': messageId }) });
  await send(await stateOf(draft.id));
  await reaches(draft.id, 'sent');
  assert.equal(smtp.connections, 0);
});

test('an address for answers is named whenever one of them is not the sender', async (t) => {
  const { mail } = await startWriting(t, { inbox: [letter('Both', { 'Reply-To': 'odile@farrow.example, eve@evil.example' }), letter('Same', { 'Reply-To': 'ODILE@farrow.example' }), letter('Odd', { 'Reply-To': 'odile@evil.example/farrow.example' })] });
  const answer = async (title) => (await mail.call('draft', { answers: mail.items().find((one) => one.title === title).id })).draft;
  assert.equal((await answer('Both')).reply.isElsewhere, true);
  assert.equal((await answer('Same')).reply.isElsewhere, false);
  const odd = await answer('Odd');
  assert.equal(odd.reply.isElsewhere, true);
  await assert.rejects(mail.call('send', { id: odd.id, version: odd.version }), { code: 'invalid_request' });
});

test('whoever only wrote here never comes before somebody the person wrote to, and cannot rename them', async (t) => {
  const stranger = Array.from({ length: 12 }, (_, n) => letter(`Hello ${n}`, { From: 'Bram <bram@evil.example>' }));
  const { mail } = await startWriting(t, {
    inbox: [...stranger, letter('As Bram', { From: 'Not Bram <bram@example.net>' })],
    sent: [letter('Long ago', { From: USER, To: 'Bram <bram@example.net>' })],
  });
  assert.deepEqual((await mail.call('people')).people.slice(0, 2), [{ name: 'Bram', address: 'bram@example.net' }, { name: 'Bram', address: 'bram@evil.example' }]);
});

test('someone without a name in the mail gets the one that is known here', async (t) => {
  const { mail } = await startWriting(t, { inbox: [letter('A plan', { Cc: 'BRAM@example.net' }), letter('Another', { From: 'Bram Vale <bram@example.net>' })] });
  const { id } = mail.items().find(({ title }) => title === 'A plan');
  assert.equal((await mail.call('draft', { answers: id })).draft.reply.everyone, 'Bram Vale <BRAM@example.net>');
});

test('restore retains current mailbox Read later references and does not revive removed saves', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { MAIL_TABLES } = await import('../server/modules/mail/table.mjs');
  const { keepMailNow } = await import('../server/modules/mail/restore.mjs');
  const then = new DatabaseSync(':memory:');
  const now = new DatabaseSync(':memory:');
  try {
    then.exec(MAIL_TABLES);
    now.exec(MAIL_TABLES);
    then.prepare('INSERT INTO mail_read_later VALUES (?, ?)').run('old-mail', 'mail:fixture');
    now.prepare('INSERT INTO mail_read_later VALUES (?, ?)').run('new-mail', 'mail:fixture');
    const read = () => then.prepare('SELECT id FROM mail_read_later').all().map(({ id }) => id);
    keepMailNow(then, now, () => false);
    assert.deepEqual(read(), ['new-mail']);

    now.exec('DROP TABLE mail_read_later');
    keepMailNow(then, now, () => false);
    assert.deepEqual(read(), []);
  } finally {
    then.close();
    now.close();
  }
});

test('draft formatting is bounded, validated and kept by older clients when the text stays the same', async (t) => {
  const { mail, write, open } = await startWriting(t);
  const draft = await write({ text: 'Hi 😀 there.' });
  const { draft: formatted } = await mail.call('draft/save', { ...draft, marks: [
    { start: 0, end: 2, bold: true, html: '<img src=x>', font: 'invalid', link: 'javascript:alert(1)' },
    { start: 3, end: 4, bold: true },
    { start: 5, end: 6, link: 'https://user:password@example.invalid/' },
    { start: 6, end: 12, font: 'Georgia', link: 'https://example.invalid/?one=1&two=2' },
    ...Array.from({ length: 520 }, () => ({ start: 0, end: 99, italic: true })),
  ] });
  assert.deepEqual(formatted.marks, [
    { start: 0, end: 2, bold: true },
    { start: 6, end: 12, font: 'Georgia', link: 'https://example.invalid/?one=1&two=2' },
  ]);
  const next = await open();
  const { marks, ...oldClient } = formatted;
  const { draft: updated } = await next.call('draft/save', { ...oldClient, subject: 'Updated' });
  assert.deepEqual(updated.marks, marks);
  const { draft: cleared } = await next.call('draft/save', { ...updated, marks: [] });
  assert.equal(cleared.marks, undefined);
});

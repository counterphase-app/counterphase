import assert from 'node:assert/strict';
import test from 'node:test';

import { replyAllPeople, replyIdentities } from '../server/modules/mail/reply-all.mjs';
import { splitHeaders } from '../server/modules/mail/mime.mjs';
import { letter, startWriting } from './send-helpers.mjs';
import { PASSWORD, USER, startImap, until } from './server-mail-helpers.mjs';

const route = 'draft/reply-all';

test('known sign-in aliases are excluded and absent visible recipients stay absent', () => {
  const address = (address) => ({ name: '', address });
  const identities = replyIdentities([{ address: USER, user: 'alias@example.org' }, { user: 'login' }]);
  const from = address('sender@example.net');
  const copy = address('copy@example.net');
  assert.deepEqual(replyAllPeople({ from, to: [address('ALIAS@example.org')], cc: [copy], bcc: [address('blind@example.net')] }, [], identities, false), {
    to: [from], cc: [copy], isElsewhere: false,
  });
  assert.deepEqual(replyAllPeople({ from }, [address(USER)], identities, false), { to: [], cc: [], isElsewhere: true });
});

test('Reply all defaults to the original account and preserves Reply-To, privacy and threading when switching accounts', async (t) => {
  let inside;
  const { mail, smtp, send, reaches } = await startWriting(t, {
    modules: [{ id: 'probe', start: async (ctx) => { inside = ctx; return {}; } }],
  });
  const office = 'ada@office.example';
  const imap = await startImap(t, { messages: [{ uid: 1, raw: letter('Shared plans', {
    'Reply-To': 'crew@example.net',
    To: `${office}, ${USER.toUpperCase()}, First <first@example.net>, CREW@example.net`,
    Cc: 'FIRST@example.net, Second <second@example.net>, SECOND@example.net',
    Bcc: 'secret@example.net',
    References: '<previous@example.net>',
  }) }] });
  await mail.call('accounts', {
    type: 'mail', address: office, user: USER, password: PASSWORD,
    host: '127.0.0.1', port: imap.port, smtpHost: '127.0.0.1', smtpPort: smtp.port, ai: 'none',
  });
  await until(() => mail.items().some(({ title }) => title === 'Shared plans'));
  const item = mail.items().find(({ title }) => title === 'Shared plans');
  const otherAccount = mail.items().find(({ title }) => title === 'Boat trip').mail.account;
  // A row from an older import may have thread references without a cached Reply-To.
  const stored = mail.store.mail.all().find(({ id }) => id === item.id);
  const { data, ...place } = mail.store.mail.placeOf(stored.n);
  delete data.replyTo;
  mail.store.mail.add(place.source, place.folder, [{ ...place, data }]);
  const body = { id: item.id };
  await assert.rejects(mail.call(route, body, 'agent'), { code: 'not_allowed' });
  await assert.rejects(inside.request('POST', `/api/mail/${route}`, body, 'person'), { code: 'not_allowed' });
  const [first, second] = await Promise.all([mail.call(route, { ...body, account: otherAccount, cc: 'injected@example.net' }), mail.call(route, body)]);
  const { draft } = first;
  assert.equal(second.draft.id, draft.id);
  assert.notEqual(draft.account, otherAccount);
  assert.equal(draft.account, item.mail.account);
  assert.equal(draft.to, 'crew@example.net, First <first@example.net>');
  assert.equal(draft.cc, 'Second <second@example.net>');
  assert.equal(draft.reply.isElsewhere, true);
  assert.equal(draft.reply.all, true);
  assert.doesNotMatch(JSON.stringify(draft), /secret@example\.net|injected@example\.net/);
  assert.equal(smtp.connections, 0);
  const { draft: saved } = await mail.call('draft/save', {
    ...draft, account: otherAccount, text: 'My reply', cc: '', bcc: 'blind@example.net, crew@example.net',
  });
  assert.equal(saved.account, otherAccount);
  assert.ok(saved.private, 'a reply to private mail keeps its privacy when the sending account changes');
  assert.deepEqual((await mail.call(route, body)).draft, saved);
  await send(saved);
  await reaches(saved.id, 'sent');
  const [{ raw, to }] = smtp.accepted;
  assert.deepEqual(to, ['crew@example.net', 'first@example.net', 'blind@example.net']);
  const { headers } = splitHeaders(Buffer.from(raw, 'latin1'));
  assert.match(headers.get('from'), /ada@example\.org/);
  assert.equal(headers.get('in-reply-to'), '<shared-plans@farrow.example>');
  assert.equal(headers.get('references'), '<previous@example.net> <shared-plans@farrow.example>');
  assert.equal(headers.has('bcc'), false);
  assert.equal(headers.has('cc'), false);
});

test('Reply all to a sent message keeps visible To and Cc and preserves an existing sender reply', async (t) => {
  const { mail } = await startWriting(t, {
    inbox: [letter('Boat trip', { Cc: 'other@example.net' })],
    sent: [letter('Sent plan', {
      From: 'sending-alias@example.org', To: `First <first@example.net>, ${USER}`,
      Cc: 'Second <second@example.net>, sending-alias@example.org', 'Reply-To': 'unused@example.org', Bcc: 'secret@example.org',
    })],
  });
  const { id } = mail.items().find(({ title }) => title === 'Boat trip');
  const { draft: reply } = await mail.call('draft', { answers: id });
  assert.equal(reply.cc, '');
  const { draft: freshAll } = await mail.call(route, { id });
  assert.equal(freshAll.id, reply.id);
  assert.equal(freshAll.cc, 'other@example.net');
  const { draft: freshReply } = await mail.call('draft', { answers: id });
  assert.equal(freshReply.id, reply.id);
  assert.equal(freshReply.cc, '');
  const { draft: edited } = await mail.call('draft/save', { ...freshReply, to: 'chosen@example.net', text: 'Keep these edits.' });
  assert.deepEqual((await mail.call(route, { id })).draft, edited);

  const { items: [sent] } = await mail.call('list?box=sent');
  const { draft } = await mail.call(route, { id: sent.id });
  assert.deepEqual([draft.to, draft.cc, draft.reply.id, draft.reply.isElsewhere], [
    'First <first@example.net>', 'Second <second@example.net>', sent.id, false,
  ]);
});

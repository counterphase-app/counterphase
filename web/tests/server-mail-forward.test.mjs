import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { parseMessage, splitHeaders } from '../server/modules/mail/mime.mjs';
import { helpersFor, letter, startWriting } from './send-helpers.mjs';
import { PASSWORD, USER, startImap, until } from './server-mail-helpers.mjs';

const payload = 'Contents of the original attachment.';
const html = '<p>The harbour opens at nine.</p><img src="https://tracker.example/pixel">';
const original = ({ files = ['notes.txt', 'remove.txt'] } = {}) => letter('Harbour plans', {
  From: 'Nora <nora@farrow.example>',
  Cc: 'old-copy@example.net', Bcc: 'hidden@example.net', 'X-Private': 'never copied',
  'Reply-To': 'other@example.net', References: '<old@example.net>',
  'Content-Type': files.length ? 'multipart/mixed; boundary=part' : 'text/html',
}, files.length ? [
  '--part', 'Content-Type: text/html', '', html,
  ...files.flatMap((name) => [
    '--part', 'Content-Type: text/plain', `Content-Disposition: attachment; filename="${name}"`,
    'Content-Transfer-Encoding: base64', '', Buffer.from(payload).toString('base64'),
  ]),
  '--part--', '',
].join('\r\n') : html);

test('forward keeps its account, draft edits and selected attachments through reopen, Undo and explicit send', async (t) => {
  let inside;
  const { mail, smtp, open, send } = await startWriting(t, {
    inbox: [original()], writing: { undoMs: 220 },
    modules: [{ id: 'probe', start: async (ctx) => { inside = ctx; return {}; } }],
  });
  const [item] = mail.items();
  const body = { id: item.id };
  await assert.rejects(mail.call('draft/forward', body, 'agent'), { code: 'not_allowed' });
  await assert.rejects(inside.request('POST', '/api/mail/draft/forward', body, 'person'), { code: 'not_allowed' });
  await mail.call('private', { id: item.id, private: true });
  const { draft } = await mail.call('draft/forward', { ...body, to: 'ignored@example.net' });
  assert.equal(draft.account, item.mail.account);
  assert.equal(draft.forward.address, USER);
  assert.ok(draft.private);
  assert.deepEqual([draft.to, draft.cc, draft.text, draft.subject, draft.reply], ['', '', '', 'Fwd: Harbour plans', undefined]);
  assert.match(draft.quote.intro, /Forwarded message from Nora <nora@farrow.example>/);
  assert.match(draft.quote.text, /The harbour opens at nine/);
  assert.deepEqual(draft.files.map(({ name }) => name), ['notes.txt', 'remove.txt']);
  assert.ok((await mail.call('list?box=drafts')).items.some(({ id }) => id === draft.id));
  await assert.rejects(send(draft), { code: 'invalid_request' });

  const { draft: changed } = await mail.call('draft/save', {
    ...draft, to: 'new@example.net', subject: 'Plans for Tuesday', text: 'For your review.',
  });
  const fileId = changed.files[1].id;
  const { draft: trimmed } = await mail.call('draft/unattach', { id: draft.id, fileId });
  assert.equal(trimmed.files.length, 1);
  const restored = await mail.call('draft/reattach', { id: draft.id, fileId });
  assert.equal(restored.draft.files.length, 2);
  await mail.call('draft/unattach', { id: draft.id, fileId });

  await mail.stop();
  const next = await open();
  const reopened = helpersFor(next);
  const kept = await reopened.stateOf(draft.id);
  assert.deepEqual([kept.subject, kept.text, kept.to], ['Plans for Tuesday', 'For your review.', 'new@example.net']);
  assert.deepEqual(kept.files.map(({ name }) => name), ['notes.txt']);
  assert.equal(smtp.connections, 0);
  assert.equal((await reopened.send(kept)).state, 'waiting');
  const { draft: undone } = await next.call('send/undo', { id: kept.id });
  assert.deepEqual([undone.state, undone.files.length, undone.hasQuote], ['draft', 1, true]);
  assert.equal(smtp.connections, 0);
  await reopened.send(undone);
  await reopened.reaches(kept.id, 'sent');

  assert.equal(smtp.accepted.length, 1);
  const [{ raw, to }] = smtp.accepted;
  const { headers } = splitHeaders(Buffer.from(raw, 'latin1'));
  assert.deepEqual(to, ['new@example.net']);
  assert.equal(headers.get('from'), USER);
  assert.equal(headers.get('subject'), 'Plans for Tuesday');
  for (const header of ['cc', 'bcc', 'references', 'in-reply-to', 'reply-to', 'x-private']) assert.equal(headers.has(header), false);
  assert.doesNotMatch(raw, /tracker\.example|hidden@example\.net|remove\.txt/i);
  assert.ok(raw.includes(Buffer.from(payload).toString('base64')));
  const parsed = parseMessage(Buffer.from(raw, 'latin1'));
  assert.match(parsed.text, /For your review\.[\s\S]+Forwarded message from Nora[\s\S]+> The harbour opens at nine/);
  assert.deepEqual(parsed.attachments.map(({ name }) => name), ['notes.txt']);
});

test('failed attachment copy leaves no partial draft and offers an explicit forward without files', async (t) => {
  const { mail, imap, smtp, dataDir } = await startWriting(t, { inbox: [original()] });
  const [{ id }] = mail.items();
  // Refuse the second file after the first one was copied.
  imap.refuse = /UID FETCH .*BODY\.PEEK\[3\]/i;
  await assert.rejects(mail.call('draft/forward', { id }), { code: 'forward_attachments' });
  assert.deepEqual((await mail.call('list?box=drafts')).items, []);
  assert.deepEqual(await fs.readdir(path.join(dataDir, 'attachments')), []);
  const { draft } = await mail.call('draft/forward', { id, withoutAttachments: true });
  assert.equal(draft.forward.omittedAttachments, true);
  assert.deepEqual(draft.files, []);
  assert.equal(smtp.connections, 0);
});

test('forward defaults to the original account and accepts a deliberate switch', async (t) => {
  const { mail, smtp } = await startWriting(t);
  const officeAddress = 'ada@office.example';
  const imap = await startImap(t, { messages: [{ uid: 1, raw: original({ files: [] }) }] });
  await mail.call('accounts', {
    type: 'mail', address: officeAddress, user: USER, password: PASSWORD,
    host: '127.0.0.1', port: imap.port, smtpHost: '127.0.0.1', smtpPort: smtp.port, ai: 'none',
  });
  await until(() => mail.items().some(({ title }) => title === 'Harbour plans'));
  const item = mail.items().find(({ title }) => title === 'Harbour plans');
  const first = mail.items().find(({ title }) => title === 'Boat trip').mail.account;
  assert.notEqual(item.mail.account, first);
  const body = { id: item.id, account: first };
  const { draft } = await mail.call('draft/forward', body);
  assert.equal(draft.forward.address, officeAddress);
  assert.equal(draft.account, item.mail.account);
  const { draft: moved } = await mail.call('draft/save', { ...draft, account: first });
  assert.equal(moved.account, first);
  assert.equal(moved.forward.address, USER);
  assert.deepEqual(moved.quote, draft.quote);
  assert.match(moved.quote.intro, /From:.*Date:.*Subject: Harbour plans.*To:/s);
  const { draft: copy } = await mail.call('draft/save', { ...moved, account: item.mail.account, asOther: true });
  assert.equal(copy.forward.address, officeAddress);
});

test('a saved forward can queue offline and Cancel returns it to Drafts', async (t) => {
  const { mail, smtp, send, stateOf } = await startWriting(t, { inbox: [original({ files: [] })] });
  const [{ id }] = mail.items();
  const { draft } = await mail.call('draft/forward', { id });
  const { draft: ready } = await mail.call('draft/save', { ...draft, to: 'new@example.net' });
  smtp.offline = true;
  assert.equal((await send(ready, { whenOnline: true })).state, 'queued');
  await until(async () => (await stateOf(draft.id)).problem?.kind === 'temporary');
  const { draft: cancelled } = await mail.call('send/cancel', { id: draft.id });
  assert.deepEqual([cancelled.state, cancelled.forward.address, cancelled.to], ['draft', USER, 'new@example.net']);
  assert.equal(smtp.accepted.length, 0);
});

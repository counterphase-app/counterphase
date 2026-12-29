import assert from 'node:assert/strict';
import test from 'node:test';
import { imapTime } from './mail-server.mjs';
import { fakeCredentials, message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const MID = '<sent@fixture.example>';
const OTHER = '<root@fixture.example>';
const RECIPIENT = 'bo@fixture.example';
const SUBJECT = 'Private <fixture>';
const DAY = 86_400_000;
const letter = (uid, minutes, headers) => ({
  uid, at: imapTime(T0 + minutes * 60_000),
  raw: message({ From: RECIPIENT, To: USER, Subject: SUBJECT, 'Message-ID': `<fixture-${uid}@fixture.example>`, ...headers }),
});
const sent = letter(1, -30, { From: USER, To: RECIPIENT, 'Message-ID': MID, References: OTHER });
const form = (server, label) => ({ type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: server.port, password: PASSWORD, label });

test('private follow-ups persist, reopen, cancel and match only replies to that sent message in its account', async (t) => {
  const imap = await startImap(t, { folders: {
    Sent: { mark: '\\Sent', messages: [sent, letter(2, -20, { From: USER, To: RECIPIENT, 'Message-ID': '' })] },
  }, messages: [
    letter(3, -10, {}), // Same subject.
    letter(4, -9, { References: OTHER }), // Same thread, different branch.
    letter(5, -8, { 'In-Reply-To': MID, From: 'someone@fixture.example' }),
    letter(6, -7, { 'In-Reply-To': MID, 'Auto-Submitted': 'auto-replied' }),
    letter(7, -40, { 'In-Reply-To': MID }), // Earlier than the original.
    letter(8, -6, { 'In-Reply-To': MID, 'List-Id': '<list.fixture.example>' }),
  ] });
  const other = await startImap(t, { messages: [letter(9, -5, { 'In-Reply-To': MID })] });
  const dataDir = await tempDir(t);
  const credentials = fakeCredentials();
  let internalRequest;
  const probe = { id: 'follow-up-probe', start(ctx) { internalRequest = ctx.request; return {}; } };
  const open = () => startModule(t, { dataDir, credentials, modules: [probe] });
  let app = await open();
  const { accounts: [account] } = await app.call('accounts', form(imap, 'Private'));
  const source = `mail:${account.id}`;
  await app.call('accounts', form(other, 'Other'));
  await until(async () => {
    const { accounts } = await app.call('accounts');
    return accounts.length === 2 && accounts.every(({ state }) => state === 'ok')
      && app.store.mail.all().filter(({ role }) => role === 'sent').length === 2;
  }, 'both synthetic mailboxes');
  const original = app.store.mail.all().find(({ source: key, role, uid }) => key === source && role === 'sent' && uid === 1);
  const dueAt = T0 + 2 * DAY;
  const payload = { id: original.id, source, dueAt };

  await assert.rejects(app.call('follow-ups', { ...payload, source: 'mail:unconnected' }), { code: 'not_found' });
  const otherSource = app.store.mail.all().find((row) => row.source !== source).source;
  await assert.rejects(app.call('follow-ups', { ...payload, source: otherSource }), { code: 'not_found' });
  await assert.rejects(app.call('follow-ups', { ...payload, dueAt: T0 }), { code: 'invalid_request' });
  const inboxId = app.store.mail.all().find(({ role }) => role === 'inbox').id;
  await assert.rejects(app.call('follow-ups', { ...payload, id: inboxId }), { code: 'not_found' });
  const withoutId = app.store.mail.all().find(({ role, uid }) => role === 'sent' && uid === 2).id;
  await assert.rejects(app.call('follow-ups', { ...payload, id: withoutId }), { code: 'invalid_request' });

  const expected = [{ id: original.id, source, subject: SUBJECT, dueAt, canOpen: true }];
  assert.deepEqual(await app.call('follow-ups', payload), { followUps: expected, alreadyAnswered: false });
  assert.deepEqual((await app.call('follow-ups', payload)).followUps, expected);
  for (const by of ['agent', 'ask']) {
    await assert.rejects(app.call('follow-ups', undefined, by), { code: 'not_allowed' });
    await assert.rejects(app.call('follow-ups', { ...payload, dueAt: null }, by), { code: 'not_allowed' });
  }
  await assert.rejects(internalRequest('GET', '/api/mail/follow-ups', undefined, 'person'), { code: 'not_allowed' });
  await assert.rejects(internalRequest('POST', '/api/mail/follow-ups', payload, 'person'), { code: 'not_allowed' });
  assert.equal(JSON.stringify(app.status()).includes('followUps'), false);
  assert.equal((await app.call(`message?id=${original.id}&item=1&source=${encodeURIComponent(source)}`)).item.id, original.id);

  await app.stop();
  await app.store.close();
  app = await open();
  assert.deepEqual(await app.call('follow-ups'), { followUps: expected });
  assert.deepEqual(await app.call('follow-ups', { ...payload, dueAt: null }), { followUps: [] });
  await app.call('follow-ups', payload);

  imap.folders.INBOX.messages.push(letter(10, -3, { 'In-Reply-To': MID, References: OTHER, Subject: 'A changed subject' }));
  await app.call('check', { id: account.id });
  await until(() => !app.store.mail.followUps.list().length, 'reply observed during normal mail sync');
  assert.deepEqual(await app.call('follow-ups', payload), { followUps: [], alreadyAnswered: true });
  assert.equal(imap.commands.some((command) => /\b(MOVE|COPY|STORE|EXPUNGE|APPEND)\b/.test(command)), false);
});

test('an active follow-up keeps the original past the Sent cache window and resolves through References', async (t) => {
  const clock = { at: T0 };
  const imap = await startImap(t, { folders: { Sent: { mark: '\\Sent', messages: [sent] } } });
  const app = await startModule(t, { dataDir: await tempDir(t), clock });
  const { accounts: [account] } = await app.call('accounts', form(imap, 'Private'));
  const readSent = () => app.store.mail.all().find(({ role }) => role === 'sent');
  await until(readSent, 'original in Sent');
  const original = readSent();
  const { id, source } = original;
  const dueAt = T0 + DAY;
  await app.call('follow-ups', { id, source, dueAt });

  clock.at += 100 * DAY;
  await app.call('check', { id: account.id });
  const { followUps } = await app.call('follow-ups');
  assert.deepEqual(followUps, [{ id, source, subject: SUBJECT, dueAt, canOpen: true }]);
  assert.equal((await app.call(`message?id=${id}&item=1&source=${encodeURIComponent(source)}`)).item.id, id);

  const reply = letter(20, 0, { References: `${OTHER} ${MID}`, 'In-Reply-To': '<intermediate@fixture.example>' });
  imap.messages.push({ ...reply, at: imapTime(clock.at - 60_000) });
  await app.call('check', { id: account.id });
  await until(() => app.store.mail.followUps.list().length === 0);
  assert.deepEqual(await app.call('follow-ups'), { followUps: [] });
});

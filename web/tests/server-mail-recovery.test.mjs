import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { CounterphaseError } from '../server/errors.mjs';
import { isCopied } from '../server/modules/keep/backups.mjs';
import { fakeCredentials, message, PASSWORD, startImap, startModule, tempDir, until, USER } from './server-mail-helpers.mjs';

const inputs = (port) => ({ type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port, password: PASSWORD, label: 'Home' });
const lastMail = { uid: 1, raw: message({ From: 'Bo <bo@example.org>', To: USER, Subject: 'Synthetic mail', 'Message-ID': '<mail@example.org>' }) };

test('Mail preferences leave both account types in the registry and survive restart', async (t) => {
  const dataDir = await tempDir(t);
  const credentials = fakeCredentials();
  const box = await startImap(t, { messages: [lastMail] });
  const app = await startModule(t, { dataDir, credentials });
  const { accounts: [mail] } = await app.call('accounts', inputs(box.port));
  const { accounts } = await app.call('accounts', { type: 'calendar', ai: 'none', kind: 'file', name: 'Test.ics', text: 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n', label: 'Test' });
  await app.call('settings', { marksRead: true });
  await app.stop();
  const restarted = await startModule(t, { dataDir, credentials });
  assert.deepEqual((await restarted.call('accounts')).accounts.map(({ id }) => id), accounts.map(({ id }) => id));
  assert.equal(restarted.status().list[0].id, mail.id);
  assert.equal(restarted.status().settings.marksRead, true);
  assert.equal(restarted.items()[0].title, 'Synthetic mail');
  assert.equal(isCopied('mail-preferences.json'), false);
  assert.equal(isCopied('mail.json'), false);
});

test('restoring an overwritten registry requires confirmation and retains the original Mail identity', async (t) => {
  const dataDir = await tempDir(t);
  const credentials = fakeCredentials();
  const box = await startImap(t, { messages: [lastMail], folders: { Personal: {}, Work: {} } });
  const form = inputs(box.port);
  const app = await startModule(t, { dataDir, credentials });
  const { accounts: [original] } = await app.call('accounts', { ...form, leftOut: ['Personal', 'Work'] });
  const itemId = app.items()[0].id;
  await app.stop();
  const registry = path.join(dataDir, 'modules', 'mail.json');
  await fs.writeFile(registry, JSON.stringify({ marksRead: true, days: 30 }));
  const restarted = await startModule(t, { dataDir, credentials });
  assert.equal(restarted.status().missingAccounts, true);
  assert.deepEqual(restarted.status().list, []);
  assert.equal(restarted.status().settings.days, 30);
  const overview = await restarted.call('accounts');
  assert.equal(overview.missingAccounts, true);
  assert.deepEqual(overview.accounts, []);
  assert.equal(restarted.items()[0].id, itemId);
  const restore = { ...form, restoreMail: true, restoreFolders: ['Personal'] };
  await assert.rejects(restarted.call('accounts', { ...restore, address: 'other@example.org' }), { code: 'invalid_request' });
  await assert.rejects(restarted.call('accounts', { ...restore, password: 'incorrect' }), { code: 'invalid_request' });
  assert.equal(restarted.status().missingAccounts, true);
  assert.equal(restarted.items()[0].id, itemId);
  const { accounts: [account] } = await restarted.call('accounts', restore);
  assert.equal(account.id, original.id);
  await until(() => restarted.status().list[0].state === 'ok');
  assert.equal(restarted.items()[0].id, itemId);
  assert.equal(restarted.status().missingAccounts, undefined);
  assert.deepEqual(JSON.parse(await fs.readFile(registry, 'utf8')).accounts[0].leftOut, ['Work']);
  assert.equal(restarted.status().settings.marksRead, true);
});

test('a locked credential store leaves the saved account visible and retryable', async (t) => {
  const dataDir = await tempDir(t);
  const credentials = fakeCredentials();
  const box = await startImap(t, { messages: [lastMail] });
  const app = await startModule(t, { dataDir, credentials });
  await app.call('accounts', inputs(box.port));
  await app.stop();
  const get = credentials.get;
  credentials.get = async () => { throw new CounterphaseError('Unlock the credential store and try again.', 'key_read_failed'); };
  const restarted = await startModule(t, { dataDir, credentials });
  await until(() => restarted.status().list[0].credentialStoreUnavailable);
  assert.equal(restarted.status().list[0].state, 'waiting');
  assert.equal(restarted.items()[0].title, 'Synthetic mail');
  credentials.get = get;
  assert.equal((await restarted.call('refresh', { ids: [restarted.status().list[0].id] })).ok, true);
  assert.equal(restarted.status().list[0].credentialStoreUnavailable, undefined);
});

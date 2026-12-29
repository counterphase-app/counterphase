// Test 8 run 5: Setup once ended with the same mailbox connected twice, two account ids and every mail twice. Connecting
// is now idempotent: the same address on the same server is one account, however often or however fast it is sent.
import assert from 'node:assert/strict';
import test from 'node:test';
import { PASSWORD, startImap, USER } from './mail-server.mjs';
import { startMailPage } from './mail-page-helpers.mjs';

test('the same mailbox is never connected twice, one after the other or at once', { timeout: 60_000 }, async (t) => {
  const app = await startMailPage({ withOffice: false, hasAgent: false });
  t.after(() => app.close());
  const body = (port, label) => ({ type: 'mail', ai: 'agent', address: USER, host: '127.0.0.1', port, password: PASSWORD, label });
  const { accounts: [home] } = await app.call('mail/accounts');

  const again = await app.call('mail/accounts', body(app.home.port, 'Home again'));
  assert.deepEqual(again.accounts.map(({ id, label }) => [id, label]), [[home.id, 'Home']], 'the existing account is kept as it was');
  assert.equal(again.existing, home.id, 'the answer names the account that is connected already');
  const upper = await app.call('mail/accounts', { ...body(app.home.port, 'Home'), address: USER.toUpperCase() });
  assert.equal(upper.accounts.length, 1, 'the address is the same whatever its case');

  // A double submit: two connects of a new mailbox sent together make one account.
  const office = await startImap(t, { messages: [] });
  const both = await Promise.all([app.call('mail/accounts', body(office.port, 'Office')), app.call('mail/accounts', body(office.port, 'Office'))]);
  const { accounts } = await app.call('mail/accounts');
  assert.deepEqual(accounts.map(({ label }) => label).sort(), ['Home', 'Office'], 'one Office, not two');
  assert.ok(both.some(({ existing }) => existing === accounts.find(({ label }) => label === 'Office').id), 'the second of the two is shown the first');
});

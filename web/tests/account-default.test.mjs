/**
 * A new mail account or calendar is used in the Brief from the start; Private is the person's choice. Accounts that are in a
 * profile already keep what they have: nothing opens an account that was private or never answered. Synthetic data only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { privacyAnswer, renderChoose, renderShare } from '../src/places/settings/accountForms.js';
import { NEW_ACCOUNT_LINE } from '../src/shared/accountQuestion.js';
import { openDoors } from '../server/door.mjs';
import { fakeCredentials, message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';
import { imapTime } from './mail-server.mjs';

const letter = (uid, title) => ({ uid, at: imapTime(T0 - uid * 3_600_000), raw: message({ From: 'Ada <ada@one.example>', Subject: title, 'Message-ID': `<${title.replace(/\W/g, '')}-${uid}@one.example>` }, 'Hello there.') });
const box = (html) => ({ querySelector: () => (/name="ai"[^>]*checked/.test(html) ? { checked: true } : /name="ai"/.test(html) ? { checked: false } : null) });

test('the form starts unticked, so a new account is used in the Brief, and a tick keeps it private', () => {
  for (const parts of [['mail'], ['calendar'], ['mail', 'calendar']]) {
    const html = renderShare(parts);
    assert.match(html, /name="ai" value="none"[^>]*\/> Mark as private/);
    assert.doesNotMatch(html, /name="ai"[^>]*checked/, `${parts.join(' and ')} start as used in the Brief`);
    assert.equal(privacyAnswer(box(html)), 'agent');
    assert.match(html, /Tick to keep it private\./);
  }
  const chosenPrivate = renderShare(['mail', 'calendar'], { mail: 'none', calendar: 'none' });
  assert.match(chosenPrivate, /name="ai"[^>]*checked/, 'a private choice made before stays ticked');
  assert.equal(privacyAnswer(box(chosenPrivate)), 'none');
  assert.equal(privacyAnswer(box('')), 'none', 'a form without the box never shares');
  const found = { mail: { folders: [] } };
  assert.doesNotMatch(renderChoose({ found, parts: ['mail'] }), /name="ai"[^>]*checked/);
  assert.match(renderChoose({ found, parts: ['mail'], chosen: { mail: 'none' } }), /name="ai"[^>]*checked/);
  assert.doesNotMatch(NEW_ACCOUNT_LINE, /private by default/);
});

test('accounts already in a profile keep their choice after a restart: never answered and private stay private', async (t) => {
  // Three mailboxes: the same one is never connected twice.
  const boxes = {};
  for (const label of ['Old', 'Kept', 'Shared']) boxes[label] = await startImap(t, { messages: [letter(1, 'Results'), letter(2, 'Lunch')] });
  const dataDir = await tempDir(t);
  const credentials = fakeCredentials();
  const first = await startModule(t, { dataDir, credentials });
  const connect = (label, ai) => first.call('accounts', { type: 'mail', ai, address: USER, host: '127.0.0.1', port: boxes[label].port, password: PASSWORD, label });
  await connect('Old', 'none');
  await connect('Kept', 'none');
  await connect('Shared', 'agent');
  const sourceOf = async (app, label) => `mail:${(await app.call('accounts')).accounts.find((one) => one.label === label).id}`;
  const [old, kept, shared] = [await sourceOf(first, 'Old'), await sourceOf(first, 'Kept'), await sourceOf(first, 'Shared')];
  // An account from before the question was asked has no answer at all.
  await first.store.choose([['account', old, null]], { by: 'person' });
  assert.equal(first.store.choices.get('account', old), undefined);
  assert.equal(first.store.privacy.isSourceOpen(shared), true, 'a new account answered with the default is open');
  await first.stop();

  const again = await startModule(t, { dataDir, credentials });
  const accounts = Object.fromEntries((await again.call('accounts')).accounts.map(({ label, ai, aiAnswered }) => [label, [ai, aiAnswered]]));
  assert.deepEqual(accounts, { Old: ['none', false], Kept: ['none', true], Shared: ['agent', true] });
  assert.deepEqual([old, kept, shared].map((source) => again.store.privacy.isSourceOpen(source)), [false, false, true]);
  await until(() => again.store.mail.all().length > 0, 'the mail');
  for (const item of again.store.mail.all()) assert.equal(again.store.privacy.isPrivate(item.id), item.sourceId !== shared, `${item.title} in ${item.sourceId}`);
});

test('choosing Private for a new account still keeps it from the agents and from sorting', async (t) => {
  const imap = await startImap(t, { messages: [letter(1, 'Results')] });
  const app = await startModule(t, { dataDir: await tempDir(t) });
  await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home' });
  const source = `mail:${(await app.call('accounts')).accounts[0].id}`;
  await until(() => app.store.mail.all().length > 0, 'the mail');
  assert.equal(app.store.privacy.aiOf(source), 'none');
  assert.equal(app.store.privacy.isSourceOpen(source), false);
  for (const item of app.store.mail.all()) assert.deepEqual(app.store.privacy.causeOf(item.id), { by: 'account', from: source });
  const { job } = app.status().sorting;
  assert.deepEqual([job.state, job.reason, job.privateAccounts], ['off', 'private', 1], 'nothing of it is sent for sorting');
  const { agents, person } = openDoors(app.store);
  const ids = app.store.mail.all().map(({ id }) => id);
  assert.deepEqual([agents.seesSource(source), agents.knowsSource(source), ids.filter((id) => agents.getItem(id)).length], [false, false, 0], 'the agents see none of it');
  assert.equal(ids.filter((id) => person.getItem(id)).length, ids.length, 'the person sees all of it');
});

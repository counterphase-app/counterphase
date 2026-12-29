import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { exportData } from '../server/commands/export.mjs';
import { parseMessage } from '../server/modules/mail/mime.mjs';
import layout from '../server/modules/layout/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { article, FEED, HOME, mail, ok, openChoices, WORK } from './server-choices-helpers.mjs';
import { message } from './server-mail-helpers.mjs';

const note = (number, basedOn) => ({ id: `note-local-${number}`, title: `Note ${number}`, body: 'Text', status: 'active', ...(basedOn ? { basedOn } : {}) });

test('modules: everything with something behind it is on, the person sets the list, and an agent cannot', async (t) => {
  const { call, stop, dataDir } = await openChoices(t);
  const { modules } = await call('modules');
  assert.deepEqual(modules.map(({ id, on }) => `${id} ${on}`), ['feeds true', 'youtube true', 'social true', 'podcasts true', 'mail true', 'calendar true', 'reminders true', 'notes true', 'progress false']);
  assert.deepEqual(modules.find(({ id }) => id === 'social'), { id: 'social', on: true, ownTab: false });
  const next = modules.toReversed().map((one) => (one.id === 'podcasts' ? { ...one, on: false, ownTab: true } : one));
  for (const by of ['agent', 'ask']) await assert.rejects(call('modules', { modules: next }, by), { code: 'not_allowed' });
  for (const list of [undefined, next.slice(1), [...next, next[0]], next.map((one) => ({ ...one, on: 'yes' })), next.map((one) => ({ ...one, ownTab: true })), next.map(({ id }) => ({ id }))]) {
    await assert.rejects(call('modules', { modules: list }), { code: 'invalid_request' });
  }
  assert.deepEqual((await call('modules', { modules: next })).modules, next);
  await stop();
  const reopened = await openChoices(t, { dataDir });
  assert.deepEqual((await reopened.call('modules')).modules, next, 'kept in the database');
});

test('accounts: no answer counts as no AI, and only the person gives one', async (t) => {
  const { add, call, reasons } = await openChoices(t);
  await add(HOME, [mail('1')]);
  await add(WORK, [mail('2')]);
  assert.deepEqual(reasons(), { 'Letter 1': 'account', 'Letter 2': 'account' });
  await assert.rejects(call('account', { account: HOME.id, ai: 'agent' }, 'agent'), { code: 'not_allowed' });
  await assert.rejects(call('account', { account: 'c'.repeat(12), ai: 'agent' }), { code: 'not_found' });
  await assert.rejects(call('account', { account: HOME.id, ai: 'local' }), { code: 'invalid_request' });
  await call('account', { account: `mail:${HOME.id}`, ai: 'agent' });
  assert.deepEqual(reasons(), { 'Letter 2': 'account' });
});

test('marks: a private mail takes its conversation, notes and events along, and only the person takes it back', async (t) => {
  const { add, call, idOf, openAll, reasons, store } = await openChoices(t);
  await openAll();
  await add(HOME, [mail('1'), mail('2', { thread: ['2', '1'] }), mail('3', { title: 'Re: Letter 1', thread: ['3'] }), mail('4')]);
  // The same conversation in another account.
  await add(WORK, [mail('5', { thread: ['5', '2'] })]);
  await store.upsertItems('calendar:mail', [{ externalId: 'e', kind: 'event', sourceLabel: 'From mail', title: 'Dinner', publishedAt: 1, basedOn: [idOf('Letter 2')] }]);
  await call('account', { account: HOME.id, ai: 'agent' });
  store.choose([['account', 'calendar:mail', { ai: 'agent' }]]);
  await store.applyChanges({ notes: [note(1, [idOf('Letter 5')]), note(2, ['note-local-1']), note(3)] });
  assert.deepEqual(reasons(), {});

  const answer = await call('private', { id: idOf('Letter 1'), private: true }, 'agent');
  assert.deepEqual(answer, { ok: true, item: null, changed: [idOf('Letter 1')] }, 'an agent hears nothing about the rest');
  const all = { 'Letter 1': 'item', 'Letter 2': 'item', 'Re: Letter 1': 'item', 'Letter 5': 'item', Dinner: 'item', 'Note 1': 'item', 'Note 2': 'item' };
  assert.deepEqual(reasons(), all);

  await assert.rejects(call('private', { id: idOf('Letter 5'), private: false }, 'agent'), { code: 'not_allowed' });
  await assert.rejects(call('private', undefined, 'agent'), { code: 'not_allowed' });
  const { items, rules } = await call('private');
  assert.deepEqual([rules, items.map(({ title, by }) => [title, by])], [[], [['Letter 1', 'agent']]]);
  const back = await call('private', { id: idOf('Letter 5'), private: false });
  assert.deepEqual([back.item.title, back.item.private, back.changed.length], ['Letter 5', undefined, Object.keys(all).length], 'from any mail of the conversation');
  assert.deepEqual(reasons(), {});
});

test('rules: for a sender, a domain, a folder or a source, and what cannot be told is private', async (t) => {
  const { add, call, idOf, openAll, reasons, store } = await openChoices(t);
  await openAll();
  await add(HOME, [mail('1'), mail('2', { sender: 'bo@one.example' }), mail('3', { sender: 'cy@mail.one.example' }), mail('4', { sender: 'di@someone.example' }), mail('5', { sender: undefined, author: 'Unknown sender' })]);
  await store.recordFetch(FEED.url, [article(1), article(2)], ok);
  await store.applyChanges({ notes: [note(1)] });

  await call('private', { id: idOf('Letter 1'), private: true, alwaysFor: 'sender' });
  assert.deepEqual(reasons(), { 'Letter 1': 'rule', 'Letter 5': 'rule' });
  await call('private', { id: idOf('Letter 1'), private: false, alwaysFor: 'sender' });
  await call('private', { id: idOf('Letter 2'), private: true, alwaysFor: 'domain' });
  assert.deepEqual(Object.keys(reasons()).sort(), ['Letter 1', 'Letter 2', 'Letter 3', 'Letter 5']);
  const [rule] = (await call('private')).rules;
  assert.deepEqual([rule.type, rule.value, rule.by], ['domain', 'one.example', 'person']);
  await call('private', { rule: rule.id, private: false });
  await call('private', { id: idOf('Letter 4'), private: true, alwaysFor: 'folder' });
  assert.equal(Object.keys(reasons()).length, 5);
  await call('private', { id: idOf('Letter 4'), private: false, alwaysFor: 'folder' });
  await call('private', { id: idOf('Article 1'), private: true, alwaysFor: 'sender' });
  assert.deepEqual(reasons(), { 'Article 1': 'rule', 'Article 2': 'rule' });

  for (const alwaysFor of ['domain', 'folder', 'topic']) await assert.rejects(call('private', { id: idOf('Article 1'), private: true, alwaysFor }), { code: 'invalid_request' });
  await assert.rejects(call('private', { id: 'note-local-1', private: true, alwaysFor: 'sender' }), { code: 'invalid_request' });
  for (const body of [{}, { id: 'x' }, { id: 'x', rule: 'y', private: false }, { rule: 'y', private: true }]) await assert.rejects(call('private', body), { code: 'invalid_request' });
  await assert.rejects(call('private', { id: 'x', private: true }), { code: 'not_found' });
});

test('gone: what was made from a private mail, and a later answer in its conversation, stay private until the person says otherwise', async (t) => {
  const { add, call, idOf, openAll, reasons, stop, store, dataDir } = await openChoices(t);
  await openAll();
  await add(HOME, [mail('1'), mail('2')]);
  await store.applyChanges({ notes: [note(1, [idOf('Letter 1')]), note(2, [idOf('Letter 2')])] });
  await call('private', { id: idOf('Letter 1'), private: true });
  await add(HOME, []);
  assert.deepEqual(reasons(), { 'Note 1': 'item' });
  await stop();

  const later = await openChoices(t, { dataDir });
  await later.add(HOME, [mail('3', { title: 'Re: Letter 1', thread: ['3', '1'] }), mail('4', { title: 'Re: Letter 2', thread: ['4', '2'] })]);
  assert.deepEqual(later.reasons(), { 'Note 1': 'item', 'Re: Letter 1': 'item' });
  await later.store.removeSource(`mail:${HOME.id}`, { keepSaved: false });
  assert.deepEqual(later.reasons(), { 'Note 1': 'item' }, 'also after the account is gone');
  await later.store.applyChanges({ notes: [note(3, ['src-' + '0'.repeat(24)])] });
  assert.equal(later.reasons()['Note 3'], 'item', 'nobody knows what that was');
});

test('a message keeps the keys of its conversation, not the ids', () => {
  const { ids } = parseMessage(message({ From: 'a@b.example', Subject: 'x', 'Message-ID': '<three@b.example>', 'In-Reply-To': '<two@b.example>', References: '<one@b.example>\r\n <two@b.example>' }));
  assert.deepEqual(ids, ['<three@b.example>', '<two@b.example>', '<one@b.example>']);
});

test('an agent can suggest to switch something off, and only the person does it', async (t) => {
  const { call, features } = await openChoices(t, { modules: [sources, layout] });
  const post = (name, body, by) => features.getRoutes(`/api/layout/${name}`).POST.handle({ body, by });
  for (const body of [{}, { on: ['podcasts'] }, { off: ['progress'] }, { off: ['podcasts'], on: ['podcasts'] }, { off: ['podcasts'], why: 'Because' }]) {
    await assert.rejects(post('agent/suggest-modules', body, 'agent'), { code: 'invalid_request' });
  }
  const { body: { layout: { suggestions: [suggestion] } } } = await post('agent/suggest-modules', { off: ['podcasts'] }, 'agent');
  assert.deepEqual(suggestion.modules, { podcasts: false });
  const isOn = async () => (await call('modules')).modules.find(({ id }) => id === 'podcasts').on;
  assert.equal(await isOn(), true);
  await assert.rejects(post('suggestions/add', { id: suggestion.id }, 'agent'), { code: 'not_allowed' });
  await post('suggestions/add', { id: suggestion.id }, 'person');
  assert.equal(await isOn(), false);
});

test('an earlier version shares mail only when nothing at all is private, and an export has the choices', async (t) => {
  const { add, call, dataDir, idOf, openAll } = await openChoices(t);
  const shares = async () => JSON.parse(await fs.readFile(path.join(dataDir, 'modules', 'mcp.json'), 'utf8').catch(() => '{}')).shareMail ?? false;
  await add(HOME, [mail('1')]);
  await call('account', { account: HOME.id, ai: 'agent' });
  assert.equal(await shares(), false);
  await openAll();
  assert.equal(await shares(), true);
  await call('private', { id: idOf('Letter 1'), private: true });
  assert.equal(await shares(), false);
  const folder = path.join(dataDir, 'out');
  await exportData({ dataDir, folder });
  const { choices } = JSON.parse(await fs.readFile(path.join(folder, 'counterphase.json'), 'utf8'));
  assert.deepEqual(choices.map(({ kind, ai }) => [kind, ai]), [['account', 'agent'], ['account', 'agent'], ['mark', undefined]]);
});

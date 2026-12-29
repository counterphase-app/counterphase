/** The mark for mail that is only in Mail, such as what is archived or in a folder. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';
import { imapTime } from './mail-server.mjs';

const letter = (uid, title, from, headers = {}) => ({ uid, at: imapTime(T0 - uid * 3_600_000), raw: message({ From: from, Subject: title, 'Message-ID': `<${title.replace(/\W/g, '')}@one.example>`, ...headers }, 'Hello there.') });

async function open(t) {
  const box = await startImap(t, {
    messages: [letter(1, 'Re: Results', 'Ada <ada@one.example>', { 'In-Reply-To': '<Results@one.example>', References: '<Results@one.example>' }), letter(2, 'Other', 'Bo <bo@two.example>')],
    folders: {
      Archive: { mark: '\\Archive', messages: [letter(3, 'Results', 'Ada <ada@one.example>'), letter(4, 'Bill', 'Cy <cy@mail.two.example>')] },
      Health: { messages: [letter(5, 'Check-up', 'Di <di@three.example>')] },
    },
  });
  const app = await startModule(t, { dataDir: await tempDir(t) });
  await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: box.port, password: PASSWORD, label: 'Home' });
  const source = `mail:${(await app.call('accounts')).accounts[0].id}`;
  await app.store.choose([['account', source, { ai: 'agent' }]], { by: 'person' });
  const lists = async () => {
    const found = [];
    for (const query of [{ box: 'archive' }, { box: 'folder', account: source, folder: 'Health' }]) found.push(...(await app.call(`list?${new URLSearchParams(query)}`)).items);
    return found;
  };
  app.clock.at += 61 * 60_000;
  await app.call('check', { id: source.slice(5) });
  await until(async () => app.store.mail.all().length >= 2 && (await lists()).length === 3, 'the mail');
  const marks = async () => Object.fromEntries((await lists()).filter((item) => item.private).map((item) => [item.title, item.private.by]));
  const inbox = () => app.store.mail.all().filter(({ id }) => app.store.privacy.isPrivate(id)).map(({ title }) => title);
  const idOf = async (title) => (await lists()).find((item) => item.title === title).id;
  return { app, marks, inbox, idOf, mark: async (title, body) => app.call('private', { id: await idOf(title), ...body }) };
}

test('an archived mail takes its conversation along, also what is in the inbox, and the person takes the mark away', async (t) => {
  const { marks, inbox, mark } = await open(t);
  assert.deepEqual(await marks(), {});
  assert.deepEqual(await mark('Results', { private: true }), { private: { by: 'item' } });
  assert.deepEqual([await marks(), inbox()], [{ Results: 'item' }, ['Re: Results']]);
  assert.deepEqual(await mark('Results', { private: false }), { private: null });
  assert.deepEqual([await marks(), inbox()], [{}, []]);
});

test('an archived mail that is opened says that it is private', async (t) => {
  const { app, mark, idOf } = await open(t);
  const id = await idOf('Bill');
  assert.equal((await app.call(`message?id=${id}`)).private, undefined);
  await mark('Bill', { private: true });
  assert.deepEqual((await app.call(`message?id=${id}`)).private, { by: 'item' });
});

test('always, for a sender, a domain and a folder', async (t) => {
  const { app, marks, inbox, mark } = await open(t);
  await mark('Results', { private: true, alwaysFor: 'sender' });
  assert.deepEqual([await marks(), inbox()], [{ Results: 'rule' }, ['Re: Results']]);
  await mark('Bill', { private: true, alwaysFor: 'domain' });
  assert.deepEqual([await marks(), inbox()], [{ Results: 'rule', Bill: 'rule' }, ['Re: Results']], 'a domain is what stands behind the @, and what is below it');
  await mark('Check-up', { private: true, alwaysFor: 'folder' });
  assert.equal((await marks())['Check-up'], 'rule');
  assert.ok([...app.store.choices.all('rule').values()].some(({ type, label }) => type === 'folder' && label === 'Health'));
  assert.deepEqual(await mark('Results', { private: false }), { private: { by: 'rule' } }, 'a rule is taken away as a rule');
  for (const type of ['sender', 'domain', 'folder']) await mark({ sender: 'Results', domain: 'Bill', folder: 'Check-up' }[type], { private: false, alwaysFor: type });
  assert.deepEqual([await marks(), inbox()], [{}, []]);
});

test('anything else is refused', async (t) => {
  const { app, mark } = await open(t);
  await assert.rejects(mark('Results', {}), { code: 'invalid_request' });
  await assert.rejects(mark('Results', { private: true, alwaysFor: 'topic' }), { code: 'invalid_request' });
  await assert.rejects(app.call('private', { id: 'mail-none', private: true }), { code: 'not_found' });
});

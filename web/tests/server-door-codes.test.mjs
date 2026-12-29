/**
 * Every way to read through the agents' door, asked about mail that holds a sign-in code or a sign-in link. All data is
 * invented.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { FEEDS, letter, openKeep, T0 } from './server-keep-helpers.mjs';

const ACCOUNT = 'a'.repeat(12);
const SOURCE = `mail:${ACCOUNT}`;

/** Three mails. Other numbers each time, so that no scenario is helped by a code that another one remembered. */
function secrets(n) {
  const code = `48${n}913`;
  const alone = `73${n}201`;
  const token = `tokq7${n}zzx`;
  const plain = `kw8${n}vvd`;
  const link = `https://site.example/magic?token=${token}`;
  const other = `https://site.example/x/${plain}`;
  const mail = (name, title, body, more) => letter(`${name}${n}`, T0, { title, body, excerpt: body.replace(/\s+/g, ' '), ...more });
  return {
    code, link,
    hidden: [code, alone, token, plain],
    mails: [
      mail('both', 'Welcome to Example', `Your verification code is ${code}. Or open ${link}`, { url: link }),
      // A code on a line of its own, told only by the subject and the whole text.
      mail('alone', 'Your sign-in code', `Enter this code to sign in.\n\n${alone}`),
      // A link that only the words around it make a sign-in link.
      mail('plain', 'Hello from Example', `Click this link to sign in: ${other}`, { url: other }),
    ],
  };
}

/** One entry for every member of the door that reads. */
const READS = {
  getItem: (door, ids) => ids.map((id) => door.getItem(id)),
  findByLink: (door, ids, { link }) => door.findByLink(link),
  listItems: (door) => door.listItems(FEEDS),
  listItemsAsync: (door) => door.listItemsAsync(FEEDS),
  search: (door) => ['example', 'sign', 'code'].map((word) => door.search(word)),
  findKept: (door) => [door.findKept('example'), door.findKept('sign'), door.findKept('', { used: 'opened' })],
  listAll: (door) => [...door.listAll().values()],
  getGone: (door, ids) => ids.map((id) => door.getGone(id)),
  revision: (door) => door.revision(),
  storyCopySort: (door, ids) => ids.map((id) => door.storyCopySort(id)),
  storyLead: (door, ids) => ids.map((id) => door.storyLead(id)),
  storyMembers: (door, ids) => ids.map((id) => door.storyMembers(id)),
  words: (door) => {
    door.words.warm();
    return [door.words.size, door.words.isName('example'), [...door.words.lookup('example', true)]];
  },
  seesSource: (door) => door.seesSource(SOURCE),
  knowsSource: (door) => door.knowsSource(SOURCE),
};
const NOT_READS = ['name', 'applyChanges'];

/** Whoever can guess a few digits must not learn that they are right. */
function guesses(door, secret) {
  return [secret, secret.slice(0, 3)].flatMap((typed) => [
    ...door.findKept(typed), ...door.findKept(`example ${typed}`), ...door.findKept(`sign ${typed}`),
    ...door.search(typed), ...door.words.lookup(typed, true).keys(),
  ]);
}

async function assertNothingLeaks(door, ids, made, when) {
  assert.deepEqual(Object.keys(door).sort(), [...Object.keys(READS), ...NOT_READS].sort(), 'a new way to read has to be asked here');
  assert.deepEqual(Object.keys(door.words).sort(), ['isName', 'lookup', 'size', 'warm'], 'also a new way to read words');
  for (const [name, read] of Object.entries(READS)) {
    const answer = JSON.stringify(await read(door, ids, made)) ?? '';
    for (const secret of made.hidden) assert.ok(!answer.includes(secret), `${name} gave ${secret} ${when}: ${answer}`);
  }
  for (const secret of made.hidden) assert.deepEqual(guesses(door, secret), [], `a guess at ${secret} found something ${when}`);
}

async function open(t, n) {
  const app = await openKeep(t);
  const made = secrets(n);
  await app.store.choose([['account', SOURCE, { ai: 'agent' }]]);
  await app.mail(made.mails);
  const ids = app.doors.person.listItems(FEEDS).map(({ id }) => id);
  assert.equal(ids.length, 3);
  for (const id of ids) await app.change(id, { read: true });
  return { app, made, ids };
}

test('what has left the inbox gives an agent no code and no sign-in link, at once and after ten days', async (t) => {
  const { app, made, ids } = await open(t, 1);
  await app.mail([], { complete: true });
  assert.equal(app.store.getItem(ids[0]), null, 'the text is gone');

  for (const [days, when] of [[0, 'straight after it left'], [10, 'after ten days']]) {
    await app.live(days);
    const { person, agents } = app.doors;
    // Not an empty test: the agent may still know that these mails were there.
    assert.equal(agents.findKept('example').length, 3, when);
    assert.equal(ids.filter((id) => agents.getGone(id)).length, 3, when);
    await assertNothingLeaks(agents, ids, made, when);
    // The person's own door is as it was.
    for (const answer of [person.findKept('example'), ids.map(person.getGone), [...person.listAll().values()]]) {
      for (const secret of [...made.hidden, made.link]) assert.ok(JSON.stringify(answer).includes(secret), `the person has ${secret} ${when}`);
    }
    assert.equal(person.findKept(made.code.slice(0, 3)).length, 1, when);
  }
});

test('mail that is still here, in the lists or out of them, gives an agent no code and no sign-in link', async (t) => {
  const { app, made, ids } = await open(t, 2);
  await assertNothingLeaks(app.doors.agents, ids, made, 'in the lists');
  await app.live(10);
  assert.deepEqual(app.list(), [], 'out of the lists');
  assert.equal(app.doors.agents.findKept('example').length, 3);
  await assertNothingLeaks(app.doors.agents, ids, made, 'out of the lists');
  assert.equal(app.doors.person.getItem(ids[0]).body.length > 0, true);
  for (const secret of made.hidden) assert.ok(JSON.stringify(app.doors.person.findKept('example')).includes(secret), 'the person has it');
});

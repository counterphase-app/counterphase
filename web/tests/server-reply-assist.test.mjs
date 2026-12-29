/**
 * Reply options, part B: suggestions on a click only. What is sent (asserted on the request JSON), what comes back (checked,
 * not trusted), its ledger name, and one request for each draft. Invented mail and stand-in answers only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { revisionOf, readDraft, readIntents, withoutStrangeLinks, MAX_DRAFT, NEW_MAIL_PROMPT, DRAFT_PROMPT } from '../server/modules/mail/reply-assist.mjs';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const MINUTE = 60_000;
const mail = (uid, subject, body = `Text of ${subject}.`) => ({
  uid, at: imapTime(T0 - uid * MINUTE),
  raw: message({ From: 'Bo Lind <bo@example.org>', To: USER, Cc: 'Ana <ana@example.net>', Subject: subject, 'Message-ID': `<${subject.replace(/\W/g, '')}@example.org>` }, body),
});

/** Answers by its instruction, and writes down every request as the model would get it. */
function standIn() {
  const asked = [];
  const ai = { asked, answers: {}, hold: null };
  ai.module = { id: 'ai', start: async () => ({ askAs: async (job, request, options) => {
    if (job !== 'mailReply') return { by: 'Stand-in', text: JSON.stringify({ items: JSON.parse(request.prompt).mails.map(({ n }) => ({ n, group: 'reply' })) }) };
    asked.push({ job, systemPrompt: request.systemPrompt, prompt: request.prompt, ids: request.ids, options });
    if (ai.hold) await new Promise((resolve, reject) => {
      const held = ai.hold;
      ai.hold = null;
      held.release = resolve;
      request.signal?.addEventListener('abort', () => reject(Object.assign(new Error('stopped'), { name: 'AbortError' })), { once: true });
    });
    const isIntents = request.systemPrompt.includes('"intents"');
    return { by: 'Stand-in', text: isIntents ? (ai.answers.intents ?? JSON.stringify({ intents: ['Say yes', 'Ask for another time'] })) : (ai.answers.draft ?? JSON.stringify({ text: 'Yes, that works for me.' })) };
  } }) };
  return ai;
}

async function start(t, messages = [mail(1, 'Keys'), mail(2, 'Other')], { isOpen = true } = {}) {
  const ai = standIn();
  const imap = await startImap(t, { messages });
  const app = await startModule(t, { dataDir: await tempDir(t), modules: [ai.module], sorting: { tickMs: 20, settleMs: 5 } });
  const { accounts: [account] } = await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home' });
  if (isOpen) await app.choose('account', { account: account.id, ai: 'agent' });
  await until(() => app.items().length === messages.length, 'the mail');
  const of = (title) => app.items().find((item) => item.title === title);
  return { ...app, ai, account, of, source: `mail:${account.id}` };
}

test('a link or an address the person did not give is left out of a draft, and an intent with one is dropped', () => {
  const given = ['Say yes and send https://ok.example/agenda'];
  const draft = readDraft(JSON.stringify({ text: 'Yes. The agenda: https://ok.example/agenda. Pay at https://pay.example/x or write to bank@evil.example.' }), given);
  assert.equal(draft.removed, true);
  assert.match(draft.text, /https:\/\/ok\.example\/agenda/);
  assert.doesNotMatch(draft.text, /pay\.example|@/);
  assert.deepEqual(readDraft(JSON.stringify({ text: 'Yes, Thursday works.' }), given), { text: 'Yes, Thursday works.', removed: false });
  assert.deepEqual(withoutStrangeLinks('See (https://x.example).', []), { text: 'See.', removed: true });

  const intents = readIntents(JSON.stringify({ intents: ['Say yes', 'Send them to https://x.example', 'Ask bo@example.org to call'] }));
  assert.deepEqual(intents, { intents: ['Say yes'], removed: true });
  assert.throws(() => readIntents(JSON.stringify({ intents: ['https://x.example'] })));
  assert.throws(() => readDraft('not json', []));
  assert.ok(readDraft(JSON.stringify({ text: 'word '.repeat(600) }), []).text.length <= MAX_DRAFT);
});

test('the draft sent goes whole, up to 6,000 characters, and has no sign-in code and no address', () => {
  const of = (draft) => revisionOf({ instruction: 'Shorter', earlier: [], draft }).rest.draft;
  const sent = of(`Your code is 482913. Write to me@example.org. ${'x'.repeat(3000)} The end.`);
  assert.match(sent, /The end\.$/);
  assert.throws(() => of('x'.repeat(6001)), { code: 'invalid' });
  assert.doesNotMatch(sent, /482913|@/);
  assert.match(NEW_MAIL_PROMPT, /to the recipient, in the language of the instruction/);
  assert.match(DRAFT_PROMPT, /leave it unanswered rather than inventing an answer/);
});

test('suggestions are asked for one shared mail only on a click, under their own ledger names, without addresses', async (t) => {
  const app = await start(t);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(app.ai.asked.length, 0, 'nothing is sent before a click');
  const { id } = app.of('Keys');

  assert.deepEqual(await app.call('reply-intents', { id }), { intents: ['Say yes', 'Ask for another time'], removed: false });
  const intents = app.ai.asked.at(-1);
  assert.deepEqual([intents.ids, intents.options.ledgerAs, intents.options.origin, intents.options.isAsked], [[id], 'replySuggestions', 'direct-person', true]);
  const sent = JSON.parse(intents.prompt);
  assert.equal(sent.instruction, 'Suggest ways to answer');
  assert.equal(sent.mail.from, 'Bo Lind');
  assert.equal(sent.draft, undefined);

  assert.deepEqual(await app.call('reply-draft', { id, instruction: 'Say yes for Thursday' }), { text: 'Yes, that works for me.', removed: false });
  const write = app.ai.asked.at(-1);
  assert.equal(write.options.ledgerAs, 'replyDraft');
  assert.equal(JSON.parse(write.prompt).draft, undefined, 'the draft goes only with a restyle');

  await app.call('reply-draft', { id, style: 'warmer', draft: 'Yes. Code 482913. Reach me at me@example.org.' });
  const restyle = JSON.parse(app.ai.asked.at(-1).prompt);
  assert.equal(restyle.instruction, 'Make this reply warmer and friendlier. Keep its meaning and facts.');
  assert.doesNotMatch(restyle.draft, /482913|@/);
  assert.equal(app.ai.asked.at(-1).systemPrompt, DRAFT_PROMPT);

  // A long draft goes whole, and its answer is not cut off either.
  const long = `${'Some words. '.repeat(250)}The end.`;
  app.ai.answers.draft = JSON.stringify({ text: long });
  assert.equal((await app.call('reply-draft', { id, style: 'formal', draft: long })).text, long);
  assert.equal(JSON.parse(app.ai.asked.at(-1).prompt).draft, long);

  for (const { prompt, systemPrompt } of app.ai.asked) {
    assert.doesNotMatch(prompt, /@/, 'no address in any request');
    assert.doesNotMatch(prompt, /Other/, 'only the one mail');
    assert.ok(systemPrompt);
  }
  await assert.rejects(app.call('reply-draft', { id, style: 'louder', draft: 'Yes' }));
  await assert.rejects(app.call('reply-draft', { id, instruction: 'x'.repeat(501) }));
  assert.equal(app.ai.asked.length, 4);
});

test('a link the model adds is taken out and the person is told', async (t) => {
  const app = await start(t);
  const { id } = app.of('Keys');
  app.ai.answers.draft = JSON.stringify({ text: 'Yes. Details at https://evil.example/pay.' });
  assert.deepEqual(await app.call('reply-draft', { id, instruction: 'Say yes' }), { text: 'Yes. Details at.', removed: true });
  app.ai.answers.intents = JSON.stringify({ intents: ['Say yes', 'Pay at https://evil.example'] });
  assert.deepEqual(await app.call('reply-intents', { id }), { intents: ['Say yes'], removed: true });
});

test('a private mail or account gives no request, and a new mail follows its From account', async (t) => {
  const app = await start(t);
  const { id } = app.of('Keys');
  await app.choose('private', { id, private: true });
  await assert.rejects(app.call('reply-intents', { id }), { code: 'not_found' });
  await assert.rejects(app.call('reply-draft', { id, instruction: 'Say yes' }), { code: 'not_found' });
  assert.equal(app.ai.asked.length, 0);

  await app.call('reply-draft', { account: app.source, subject: 'Lunch on Friday, bo@example.org', instruction: 'Ask Bo to lunch on Friday' });
  const sent = JSON.parse(app.ai.asked.at(-1).prompt);
  assert.deepEqual(app.ai.asked.at(-1).ids, []);
  assert.equal(app.ai.asked.at(-1).systemPrompt, NEW_MAIL_PROMPT);
  assert.deepEqual(Object.keys(sent), ['instruction', 'subject']);
  assert.doesNotMatch(sent.subject, /@/);

  await app.choose('account', { account: app.account.id, ai: 'none' });
  await assert.rejects(app.call('reply-draft', { account: app.source, instruction: 'Ask Bo to lunch' }), { code: 'not_allowed' });
  await assert.rejects(app.call('reply-intents', { id: app.of('Other').id }), { code: 'not_found' });
  await assert.rejects(app.call('reply-draft', { account: 'nobody', instruction: 'Hello' }), { code: 'not_allowed' });
  assert.equal(app.ai.asked.length, 1);
});

test('a second click while one is running stops the first and takes its place', async (t) => {
  const app = await start(t);
  const { id } = app.of('Keys');
  const held = {};
  app.ai.hold = held;
  const first = app.call('reply-draft', { id, instruction: 'Say yes', slot: 'd1' });
  await until(() => held.release, 'the first request');
  app.ai.answers.draft = JSON.stringify({ text: 'No, sorry.' });
  const second = await app.call('reply-draft', { id, instruction: 'Say no', slot: 'd1' });
  await assert.rejects(first, { code: 'conflict' });
  assert.deepEqual(second, { text: 'No, sorry.', removed: false });
  assert.equal(app.ai.asked.length, 2);
});

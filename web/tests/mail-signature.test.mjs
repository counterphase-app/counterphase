/**
 * “Sign mail as”: the app puts the person's own name under a mail, once, and no model is sent it. Through the page's own
 * writing code and the server's routes. Invented mail and a stand-in model only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { isSignOff, signText, splitSignature } from '../src/shared/mail-signature.js';
import { renderSignatureIdea } from '../src/places/mail/signature.js';
import { renderMailSignAs } from '../src/places/mail/settings.js';
import { mailWritingSlice } from '../src/places/mail/writing.js';
import { DRAFT_PROMPT, revisionOf } from '../server/modules/mail/reply-assist.mjs';
import { closingName, suggestSignature } from '../server/modules/mail/signature.mjs';
import { openPage } from './agent-page-helpers.mjs';
import { NO_BROWSER } from './browser.mjs';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const mail = (uid, subject) => ({ uid, at: imapTime(T0 - uid * 60_000), raw: message({ From: 'Bo Lind <bo@example.org>', To: USER, Subject: subject, 'Message-ID': `<${subject}@example.org>` }, `Text of ${subject}.`) });
const sent = (uid, text) => ({ uid, at: imapTime(T0 - uid * 3_600_000), raw: message({ From: `Ada Example <${USER}>`, To: 'bo@example.org', Subject: `Sent ${uid}`, 'Message-ID': `<sent-${uid}@example.org>` }, text.replaceAll('\n', '\r\n')) });

async function start(t, { signAs = '', sentMail = [], idea = '', accounts = 1 } = {}) {
  const asked = [];
  const ai = { answer: () => 'Yes, Friday works.\n\nYours faithfully,' };
  const module = { id: 'ai', start: async () => ({ askAs: async (job, request) => {
    if (job !== 'mailReply') return { by: 'Stand-in', text: JSON.stringify({ items: JSON.parse(request.prompt).mails.map(({ n }) => ({ n, group: 'reply' })) }) };
    asked.push({ sent: JSON.parse(request.prompt), prompt: request.prompt, systemPrompt: request.systemPrompt });
    return { by: 'Stand-in', text: JSON.stringify({ text: ai.answer(asked.at(-1).sent) }) };
  } }) };
  const app = await startModule(t, { dataDir: await tempDir(t), modules: [module], sorting: { tickMs: 20, settleMs: 5 } });
  for (let n = 0; n < accounts; n += 1) {
    const imap = await startImap(t, { messages: n ? [] : [mail(1, 'Keys'), mail(2, 'Other')], folders: { Sent: { mark: '\\Sent', messages: n ? [] : sentMail } } });
    await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: n ? 'Club' : 'Home' });
  }
  const sources = app.status().list.map(({ source }) => source);
  for (const source of sources) await app.choose('account', { account: source.slice(5), ai: 'agent' });
  if (signAs) await app.call('settings', { signAs });
  await until(() => app.items().length === 2, 'the mail');
  // Sent comes in after the inbox, and the suggestion with it.
  if (idea) await until(() => app.status().list[0].signatureIdea === idea, 'the suggestion');

  const state = { mail: { details: {} }, server: { ai: { label: 'Stand-in' }, mail: app.status() }, undoStack: [], selectedId: null,
    items: app.items().map((item) => ({ ...item, mail: { ...item.mail, box: 'inbox', account: sources[0] } })) };
  const core = { state, notify() {}, setToast(words) { state.toast = words; }, guardReadOnly: () => false, ensureSelection() {}, changeMailLists() {},
    own: { activeAdapter: { callFeature: (path, body) => app.call(path.replace('/api/mail/', ''), body).catch((err) => { throw Object.assign(new Error(err.message), { code: 'rejected' }); }) } } };
  const store = mailWritingSlice(core);
  core.actions = { syncServer() { state.server = { ...state.server, mail: app.status() }; }, undoOne: (entry) => { state.undoStack = state.undoStack.filter((one) => one !== entry); entry.run(); }, ...store };
  const answer = async (title) => {
    const { id } = state.items.find((item) => item.title === title);
    await store.answerMail(id);
    return state.mail.details[id].answer;
  };
  return { ai, asked, app, state, store, sources, answer, text: (id) => state.mail.drafts[id].fields.text };
}

test('the text: after a sign-off, after a blank line, never twice', () => {
  assert.equal(signText('Yes.\n\nYours faithfully,', 'Ada'), 'Yes.\n\nYours faithfully,\nAda');
  for (const closing of ['Best', 'Cordialement', 'Viele Grüße', 'Un saludo', 'Cordiali saluti', 'Met vriendelijke groet', 'Obrigado']) assert.ok(isSignOff(closing), closing);
  assert.equal(signText('Yes, Friday works.', 'Ada\nExample Ltd'), 'Yes, Friday works.\n\nAda\nExample Ltd');
  assert.equal(signText('', 'Ada'), '\n\nAda');
  for (const text of ['Yes.\n\nBest,\nada ', 'Yes.\n\nThanks, Ada', 'Yes.\n\nBest,\nAda Example']) assert.equal(signText(text, 'Ada'), text);
  assert.equal(signText('I will bring Ada', 'Ada'), 'I will bring Ada\n\nAda', 'a name in a sentence is no signature');
  assert.deepEqual(splitSignature('\n\nAda', 'Bo\nAda'), { body: '\n\nAda', tail: '' });
});

test('a first value: learnt from sent mail, else the name on it, and nothing is added before a yes', async (t) => {
  assert.equal(closingName('Hi Bo,\n\nSee the plan.\n\nBest regards,\nAda\nHead of Boxes\n+44 20 7946 0000\n\nOn 1 Dec 2026 at 10:00, Bo wrote:\n> Cheers,\n> Bo'), 'Ada');
  assert.equal(closingName('Hi Bo,\nPerfect'), '');
  assert.equal(closingName('Best,\n+44 20 7946 0000'), '');
  assert.equal(suggestSignature({ texts: ['Fine by me.', 'Ok.\n\nBest,\nAda'], display: 'Ada Example' }), 'Ada Example', 'once is not clear');
  const { state, app, store, answer, text } = await start(t, { idea: 'Ada', sentMail: [sent(1, 'Fine.\n\nBest,\nAda'), sent(2, 'Good plan.\n\nThanks,\nAda'), sent(3, 'No, sorry.')] });
  assert.equal(app.status().list[0].signatureIdea, 'Ada');
  assert.match(renderMailSignAs(state), /Sign as “Ada”\?/);
  const id = await answer('Keys');
  assert.equal(text(id), '');
  assert.match(renderSignatureIdea(state, id), /Sign as “Ada”\?.*Use.*Change.*Not now/);
  await store.writeReply(id, 'Say yes');
  assert.equal(text(id), 'Yes, Friday works.\n\nYours faithfully,');
  await store.setSignature('', { text: 'Ada' }, { draft: id });
  assert.equal(text(id), 'Yes, Friday works.\n\nYours faithfully,\nAda');
  assert.equal(app.status().settings.signAs, 'Ada', 'it is the one setting');
  assert.equal(renderSignatureIdea(state, id), '');
});

test('the display name is suggested when no closing is clear; Not now is remembered', async (t) => {
  const { state, app, store, sources, answer } = await start(t, { idea: 'Ada Example', sentMail: [sent(1, 'Fine by me.')] });
  const id = await answer('Keys');
  assert.match(renderSignatureIdea(state, id), /Ada Example/);
  await store.setSignature(sources[0], { asked: true });
  assert.equal(renderSignatureIdea(state, id), '');
  assert.deepEqual([app.status().list[0].signatureAsked, app.status().settings.signAs], [true, '']);
});

test('the name in “Sign mail as” stands under a suggested reply, stays through two follow-ups, and is sent to no model', async (t) => {
  const { ai, asked, app, store, state, answer, text } = await start(t, { signAs: 'Ada Example' });
  const id = await answer('Keys');
  assert.equal(text(id), '\n\nAda Example', 'a mail written by hand has it from the start');
  store.saveDrafts();
  assert.equal((await app.call(`draft?id=${id}`)).draft.isFresh, true, 'and is not kept as a draft for that');
  await store.writeReply(id, 'Say yes');
  assert.equal(asked[0].systemPrompt, DRAFT_PROMPT);
  assert.equal(asked[0].sent.draft, undefined);
  assert.equal(text(id), 'Yes, Friday works.\n\nYours faithfully,\nAda Example');
  ai.answer = ({ draft }) => draft.replace('Friday works', 'Friday');
  await store.restyleReply(id, 'shorter');
  assert.equal(text(id), 'Yes, Friday.\n\nYours faithfully,\nAda Example');
  ai.answer = () => 'Yes, Friday at 14:00.';
  await store.writeReply(id, 'Add the time');
  assert.equal(text(id), 'Yes, Friday at 14:00.\n\nAda Example');
  assert.equal(asked[2].sent.draft, 'Yes, Friday.\n\nYours faithfully,');
  assert.doesNotMatch(JSON.stringify(asked), /Ada/);
  assert.equal(store.undoRewrite(id), true);
  assert.equal(text(id), 'Yes, Friday.\n\nYours faithfully,\nAda Example');

  // Taken out by hand: it stays out, also after a rewrite and in the kept draft.
  store.typeInReply(id, 'Yes, Friday.');
  await store.writeReply(id, 'Add the time');
  assert.equal(text(id), 'Yes, Friday at 14:00.');
  store.saveDrafts();
  await until(() => !state.mail.drafts[id].save, 'the save');
  assert.equal((await app.call(`draft?id=${id}`)).draft.unsigned, '1');

  const own = revisionOf({ instruction: 'Shorter', earlier: [], draft: 'Yes.\n\nAda Example\n\nPS: bring the keys', signatures: ['Ada Example'] });
  assert.doesNotMatch(JSON.stringify([own.instruction, own.rest]), /Ada/, 'nor when there is text under it');
  assert.equal(own.read(JSON.stringify({ text: own.rest.draft })).text, 'Yes.\n\nAda Example\n\nPS: bring the keys');
});

test('each account can have its own, and another From swaps it while it is untouched', async (t) => {
  const { app, state, store, sources, text } = await start(t, { signAs: 'Ada', accounts: 2 });
  await store.setSignature(sources[1], { text: 'Ada Example\nBox Club' });
  assert.deepEqual(app.status().list.map(({ signature }) => signature), [undefined, 'Ada Example\nBox Club']);
  await store.writeMail(sources[0]);
  const id = state.mail.writing;
  assert.equal(text(id), '\n\nAda');
  store.changeDraft(id, { account: sources[1] });
  assert.equal(text(id), '\n\nAda Example\nBox Club');
  store.typeInReply(id, `Hello Bo.${text(id)}`);
  store.changeDraft(id, { account: sources[0] });
  assert.equal(text(id), 'Hello Bo.\n\nAda');
  store.typeInReply(id, 'Hello Bo.\n\nAda, from the club');
  store.changeDraft(id, { account: sources[1] });
  assert.equal(text(id), 'Hello Bo.\n\nAda, from the club', 'what the person made of it stays');
});

test('with the switch off nothing is added', async (t) => {
  const { app, state, store, answer, text } = await start(t, { signAs: 'Ada' });
  const id = await answer('Keys');
  await store.setSignature('', { on: false });
  assert.equal(text(id), '', 'an empty mail loses it at once');
  await store.writeReply(id, 'Say yes');
  assert.equal(text(id), 'Yes, Friday works.\n\nYours faithfully,');
  assert.equal(renderSignatureIdea(state, id), '');
  assert.deepEqual([app.status().settings.signAs, app.status().settings.signsMail], ['Ada', false]);
  assert.match(renderMailSignAs(state), /aria-checked="false"/);
});

test('Ask is told nothing of the name, and the mail it drafts ends with it once', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const told = [];
  const { app, open } = await openPage(t, { async script({ text, systemPrompt, use }) {
    told.push(systemPrompt);
    await use('write_mail', { text: /again/.test(text) ? 'Hello Tomas,\n\nYes, Friday works.\n\nYours faithfully,' : 'Hello Tomas,\n\nYes, Thursday works.' });
    return '';
  } });
  await app.call('mail/settings', { signAs: 'Perpetua Quill', signsMail: true });
  const page = await open();
  await page.tell('tell them Thursday works');
  await page.until(() => document.getElementById('draft-text')?.value.includes('Thursday works'));
  await page.done();
  assert.equal(await page.value('draft-text'), 'Hello Tomas,\n\nYes, Thursday works.\n\nPerpetua Quill');
  // The signed draft is on the page now, and what Ask gets of the page still leaves the name out.
  await page.tell('write it again for Friday');
  await page.done();
  assert.equal(told.length, 2);
  assert.match(app.seen.join('\n'), /Yes, Thursday works/, 'it does see the draft');
  assert.match(told[1], /end replies and new mail without a name/);
  assert.deepEqual([...told, ...app.seen].join('\n').match(/.{0,80}(?:Perpetua|Quill).{0,40}/gi) || [], []);
  assert.deepEqual(page.problems, []);
});

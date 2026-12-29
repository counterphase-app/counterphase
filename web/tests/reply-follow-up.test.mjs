/**
 * A further instruction in a reply changes the draft that is there instead of starting over. What the model is sent is
 * asserted on its input, through the page's own writing code and the server's route. Invented mail and a stand-in model only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { DRAFT_PROMPT, NEW_MAIL_PROMPT, REVISE_PROMPT, revisionOf } from '../server/modules/mail/reply-assist.mjs';
import { keepMailMarks } from '../src/shared/mail-format.js';
import { renderAssist } from '../src/places/mail/replyAssist.js';
import { mailWritingSlice } from '../src/places/mail/writing.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const mail = (uid, subject) => ({ uid, at: imapTime(T0 - uid * 60_000), raw: message({ From: 'Bo Lind <bo@example.org>', To: USER, Subject: subject, 'Message-ID': `<${subject}@example.org>` }, `Text of ${subject}.`) });

/** The page's writing code on the real mail routes. Only sending is a stand-in: nothing leaves. */
async function start(t) {
  const asked = [];
  const ai = { asked, answer: () => 'Yes, Friday works.' };
  const module = { id: 'ai', start: async () => ({ askAs: async (job, request) => {
    if (job !== 'mailReply') return { by: 'Stand-in', text: JSON.stringify({ items: JSON.parse(request.prompt).mails.map(({ n }) => ({ n, group: 'reply' })) }) };
    const sent = JSON.parse(request.prompt);
    asked.push({ sent, systemPrompt: request.systemPrompt });
    return { by: 'Stand-in', text: JSON.stringify({ text: await ai.answer(sent) }) };
  } }) };
  const imap = await startImap(t, { messages: [mail(1, 'Keys'), mail(2, 'Other')] });
  const app = await startModule(t, { dataDir: await tempDir(t), modules: [module], sorting: { tickMs: 20, settleMs: 5 } });
  const { accounts: [account] } = await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home' });
  await app.choose('account', { account: account.id, ai: 'agent' });
  await until(() => app.items().length === 2, 'the mail');
  const source = `mail:${account.id}`;

  const state = { mail: { details: {} }, server: { ai: { label: 'Stand-in' }, mail: { list: [{ source, label: 'Home', ai: 'agent' }] } }, undoStack: [], selectedId: null,
    items: app.items().map((item) => ({ ...item, mail: { ...item.mail, box: 'inbox', account: source } })) };
  let lastSave = null;
  const core = { state, notify() {}, setToast(message) { state.toast = { message }; }, guardReadOnly: () => false, ensureSelection() {}, changeMailLists() {},
    own: { activeAdapter: { callFeature: async (path, body) => {
      const name = path.replace('/api/mail/', '');
      if (name === 'send') return { draft: { ...lastSave, state: 'sent', sentAt: T0 } };
      const answer = await app.call(name, body).catch((err) => { throw Object.assign(new Error(err.message), { code: 'rejected' }); });
      if (answer.draft) lastSave = answer.draft;
      return answer;
    } } } };
  const store = mailWritingSlice(core);
  core.actions = { syncServer() {}, undoOne: (entry) => { state.undoStack = state.undoStack.filter((one) => one !== entry); entry.run(); }, ...store };
  const answer = async (title) => {
    const { id } = state.items.find((item) => item.title === title);
    await store.answerMail(id);
    return state.mail.details[id].answer;
  };
  const text = (id) => state.mail.drafts[id].fields.text;
  return { ai, asked, app, state, store, core, source, answer, text };
}

test('a second instruction sends the draft as it stands, a hand edit included, and what was said before', async (t) => {
  const { ai, asked, state, store, answer, text } = await start(t);
  const id = await answer('Keys');
  assert.match(renderAssist(state, id), /placeholder="Say what to reply"/);
  await store.writeReply(id, 'Say yes to Friday');
  assert.deepEqual(Object.keys(asked[0].sent), ['instruction', 'mail'], 'the first one is what it was');
  assert.equal(asked[0].systemPrompt, DRAFT_PROMPT);
  assert.match(renderAssist(state, id), /placeholder="Say what to change"/);
  assert.match(renderAssist(state, id), /Start again/);

  const edited = 'Yes, Friday works.\n\nBring the blue boxes , please. Write to bo@example.org.';
  store.typeInReply(id, edited);
  ai.answer = ({ draft }) => draft.replace('Friday', 'Friday at 14:00');
  await store.writeReply(id, 'Add at 14:00');
  assert.equal(asked[1].systemPrompt, `${DRAFT_PROMPT} ${REVISE_PROMPT}`);
  assert.deepEqual({ ...asked[1].sent, mail: undefined }, {
    instruction: 'Add at 14:00', mail: undefined, earlierInstructions: ['Say yes to Friday'], draft: edited.replace('bo@example.org', '[address 1]'),
  });
  assert.equal(asked[1].sent.mail.subject, asked[0].sent.mail.subject);
  assert.equal(text(id), edited.replace('Friday', 'Friday at 14:00'), 'the rest is word for word, with its address');

  for (let n = 1; n <= 7; n += 1) await store.writeReply(id, `Change ${n}`);
  assert.deepEqual(asked.at(-1).sent.earlierInstructions, ['Change 1', 'Change 2', 'Change 3', 'Change 4', 'Change 5', 'Change 6']);
  assert.doesNotMatch(JSON.stringify(asked), /@/);
});

test('Start again sends neither the draft nor what was said before', async (t) => {
  const { ai, asked, state, store, answer, text } = await start(t);
  const id = await answer('Keys');
  await store.writeReply(id, 'Say yes');
  store.startReplyAgain(id);
  assert.match(renderAssist(state, id), /placeholder="Say what to reply"/);
  assert.match(renderAssist(state, id), /Keep this draft/);
  assert.equal(text(id), 'Yes, Friday works.', 'the draft stays until the new one is there');
  ai.answer = () => 'No, sorry.';
  await store.writeReply(id, 'Say no');
  assert.deepEqual(Object.keys(asked[1].sent), ['instruction', 'mail']);
  assert.equal(asked[1].systemPrompt, DRAFT_PROMPT);
  assert.equal(text(id), 'No, sorry.');
  await store.writeReply(id, 'Add a reason');
  assert.deepEqual(asked[2].sent.earlierInstructions, ['Say no']);
});

test('each rewrite is one undo, exactly, with what was said', async (t) => {
  const { ai, asked, store, answer, text, state } = await start(t);
  const id = await answer('Keys');
  await store.writeReply(id, 'Say yes');
  const marks = [{ start: 5, end: 11, bold: true }];
  await store.typeInDraft(id, 'text', 'Yes, Friday works.  Bo', marks);
  ai.answer = () => 'Hello. Yes, Friday works.  Bo! Bye.';
  await store.writeReply(id, 'Add a greeting and a goodbye');
  assert.deepEqual(state.mail.drafts[id].fields.marks, [{ start: 12, end: 18, bold: true }], 'bold stays on its word');
  await store.typeInDraft(id, 'text', 'Hello. Typed since', []);
  assert.equal(store.undoRewrite(id), false, 'what was typed since is the browser’s to take back');
  await store.typeInDraft(id, 'text', 'Hello. Yes, Friday works.  Bo! Bye.', [{ start: 12, end: 18, bold: true }]);
  assert.equal(store.undoRewrite(id), true);
  assert.deepEqual([text(id), state.mail.drafts[id].fields.marks], ['Yes, Friday works.  Bo', marks]);
  await store.writeReply(id, 'Shorter please');
  assert.deepEqual(asked.at(-1).sent.earlierInstructions, ['Say yes'], 'the instruction that was taken back is gone too');
});

test('a failure or a limit leaves the draft and says why; so does typing while it is written', async (t) => {
  const { ai, asked, state, store, answer, text } = await start(t);
  const id = await answer('Keys');
  await store.writeReply(id, 'Say yes');
  ai.answer = () => { throw Object.assign(new Error('Your monthly amount is used.'), { kind: 'limit' }); };
  store.sayReply(id, 'Add a time');
  await store.writeReply(id, 'Add a time');
  assert.equal(text(id), 'Yes, Friday works.');
  assert.match(renderAssist(state, id), /Your monthly amount is used\. Your draft is unchanged\./);
  assert.match(renderAssist(state, id), /value="Add a time"/, 'the words stay in the field');

  ai.answer = () => { store.typeInReply(id, 'My own words'); return 'Something else'; };
  await store.writeReply(id, 'Add a time');
  assert.equal(text(id), 'My own words');

  store.typeInReply(id, 'x'.repeat(6001));
  const before = asked.length;
  await store.writeReply(id, 'Add a time');
  assert.equal(asked.length, before, 'too long: nothing is sent, nothing is cut off');
  assert.equal(text(id).length, 6001);
});

test('a private mail or account sends nothing and offers nothing', async (t) => {
  const { asked, app, state, store, answer } = await start(t);
  const id = await answer('Keys');
  await store.writeReply(id, 'Say yes');
  const item = state.items.find(({ title }) => title === 'Keys');
  item.private = true;
  await store.writeReply(id, 'Add a time');
  assert.doesNotMatch(renderAssist(state, id), /assist-say|assist-fresh/);
  await app.choose('private', { id: item.id, private: true });
  await assert.rejects(app.call('reply-draft', { id: item.id, instruction: 'Add a time', draft: 'Yes', earlier: ['Say yes'] }), { code: 'not_found' });
  state.server.mail.list[0].ai = 'none';
  const other = await answer('Other');
  await store.writeReply(other, 'Say yes');
  assert.equal(asked.length, 1);
});

test('what was said ends when the reply is sent or closed, and is never in the saved draft', async (t) => {
  const { asked, app, state, store, core, answer } = await start(t);
  const id = await answer('Keys');
  await store.writeReply(id, 'Say yes, secretly');
  store.dismissDraft(id);
  await until(() => !state.mail.drafts[id].save, 'the save');
  assert.doesNotMatch(JSON.stringify(await app.call(`draft?id=${id}`)), /secretly/);
  store.revealDraft(id);
  await store.writeReply(id, 'Add a time');
  assert.equal(asked[1].sent.earlierInstructions, undefined);
  assert.equal(asked[1].sent.draft, 'Yes, Friday works.');

  const other = await answer('Other');
  store.typeInReply(other, 'Mine');
  await store.writeReply(other, 'Warmer');
  assert.equal(asked[2].sent.earlierInstructions, undefined, 'nothing of the other reply');
  core.closeWriting({ keep: state.mail.drafts[other].draft.reply.id });
  assert.ok(state.mail.drafts[other].assist.instructions);
  assert.equal(state.mail.drafts[id].assist, undefined);

  await store.sendDraft(other);
  assert.equal(state.mail.drafts[other], undefined);
  assert.equal(state.undoStack.some(({ rewrite }) => rewrite?.id === other), false);
});

test('a new message works the same; codes, addresses and pictures come back in their place', async (t) => {
  const { asked, state, store } = await start(t);
  await store.writeMail();
  const id = state.mail.writing;
  await store.writeReply(id, 'Ask Bo to lunch');
  await store.writeReply(id, 'Make it Friday');
  assert.equal(asked[1].systemPrompt, `${NEW_MAIL_PROMPT} ${REVISE_PROMPT}`);
  assert.deepEqual(asked[1].sent, { instruction: 'Make it Friday', earlierInstructions: ['Ask Bo to lunch'], draft: 'Yes, Friday works.' });

  const draft = 'Bonjour !\n\n\nYour code is 482913. \uFFFC a@x.example';
  const own = revisionOf({ instruction: 'Use b@x.example instead of a@x.example', earlier: [], draft });
  assert.equal(own.instruction, 'Use [address 2] instead of [address 1]');
  assert.doesNotMatch(own.rest.draft, /482913|@|\uFFFC/);
  assert.deepEqual(own.read(JSON.stringify({ text: own.rest.draft })), { text: draft, removed: false });
  assert.throws(() => own.read(JSON.stringify({ text: 'Write to [address 9]' })));
  assert.deepEqual(keepMailMarks('a \uFFFC b', 'c a \uFFFC d', [{ start: 2, end: 3, image: `${'a'.repeat(24)}@inline.counterphase` }]), [{ start: 4, end: 5, image: `${'a'.repeat(24)}@inline.counterphase` }]);
});

test('in the page: the draft stays while it is written, Cmd+Z and the Undo link bring it back, the full composer goes on', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const asked = [];
  let hold;
  const app = await startMailPage({ modules: [aiStandIn(async ({ systemPrompt, prompt }) => {
    const sent = JSON.parse(prompt);
    if (!systemPrompt.includes('with the whole body')) return { tokens: [10, 10], text: JSON.stringify({ items: (sent.mails || []).map(({ n }) => ({ n, group: 'reply', ask: 'Answer', line: 'A mail.' })) }) };
    asked.push(sent);
    await hold;
    return { tokens: [30, 4], text: JSON.stringify({ text: sent.draft ? `${sent.draft} See you there.` : 'Yes, I can.' }) };
  })] });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/brief`, { width: 1440, height: 900, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})` });
  const id = await page.until(() => [...document.querySelectorAll('[aria-labelledby="part-needs"] .br')].find((li) => li.textContent.includes('book stall'))?.dataset.id);
  const box = `[data-key="br-${id}"] .reply-box`;
  await page.run((id) => document.querySelector(`[data-key="br-${id}"] .btr [data-action="brief-row-reply"]`).click(), id);
  await page.until((css) => document.querySelector(`${css} #assist-say`), box);
  const read = (css = box) => page.run((css) => document.querySelector(`${css} #draft-text`)?.innerText.trim(), css);
  const is = (text, css) => app.until(async () => (await read(css)) === text);
  const say = async (words, css = box) => {
    await page.run((css) => document.querySelector(`${css} #assist-say`).focus(), css);
    await page.type(words);
    await page.press('Enter');
  };
  await say('Say yes');
  await is('Yes, I can.');

  let release;
  hold = new Promise((resolve) => { release = resolve; });
  await say('Add see you there');
  await page.until((css) => document.querySelector(`${css} .ra-busy`), box);
  assert.equal(await read(), 'Yes, I can.', 'no blank composer');
  release();
  await is('Yes, I can. See you there.');
  assert.deepEqual([asked[1].draft, asked[1].earlierInstructions], ['Yes, I can.', ['Say yes']]);

  // From the empty field, where the keyboard still is; then from the text itself.
  await page.press('z', { meta: true });
  await is('Yes, I can.');
  await say('Add it again');
  await is('Yes, I can. See you there.');
  await page.run((css) => document.querySelector(`${css} #draft-text`).focus(), box);
  await page.press('z', { ctrl: true });
  await is('Yes, I can.');
  await say('Once more');
  await is('Yes, I can. See you there.');
  await page.until(() => document.querySelector('.toast [data-action="undo"]'));
  await page.click('.toast [data-action="undo"]');
  await is('Yes, I can.');

  await page.click(`${box} [data-action="reply-box-full"]`);
  const full = '.compose:not(.reply-box)';
  await page.until((css) => location.pathname.startsWith('/mail') && document.querySelector(`${css} #assist-say`), full);
  await say('In the big one', full);
  await is('Yes, I can. See you there.', full);
  assert.deepEqual(asked.at(-1).earlierInstructions, ['Say yes'], 'the same composer, larger');
  assert.equal(app.smtp.accepted.length, 0);
  assert.deepEqual(page.problems, []);
});

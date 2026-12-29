/**
 * A new message from a real person in a conversation the person wrote in stays at least in Updates, never in Earlier,
 * whatever the sorter says, unless the person moved, lowered or archived it. Needs a reply is the sorter's call, for an
 * actual request (Astra's review, 21 Dec 2026, changed on purpose in Test 6: priority-detection forced every such reply
 * into Needs a reply). The owner's case on 21 Dec 2026: a reply to a mail he sent sat under Earlier because the sorter
 * chose that lane and was never told it answered him. Invented mail only; the model is a stand-in.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { answersPerson, isAnsweredIn } from '../server/modules/mail/conversations.mjs';
import { mailNeeds } from '../server/modules/mail/needs.mjs';
import { buildMailPrompt, SORT_PROMPT } from '../server/modules/mail/sort-prompt.mjs';
import { groupMail } from '../src/places/mail/list.js';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const MINUTE = 60_000;

test('answered means the person’s own message is the newest; a newer message from a person answers them', () => {
  const mine = { id: 'm1', role: 'sent', at: 100 };
  const theirs = { id: 'r1', role: 'inbox', at: 200 };
  assert.equal(isAnsweredIn(theirs, [mine, theirs]), false, 'their reply came after his message');
  assert.equal(answersPerson(theirs, [mine, theirs]), true);
  const again = { id: 'm2', role: 'sent', at: 300 };
  assert.equal(isAnsweredIn(theirs, [mine, theirs, again]), true, 'he answered again');
  assert.equal(answersPerson(theirs, [mine, theirs, again]), false);
  const later = { id: 'r2', role: 'inbox', at: 400 };
  assert.equal(isAnsweredIn(later, [mine, theirs, again, later]), false, 'a newer incoming message makes it unanswered again');
  assert.equal(answersPerson(later, [mine, theirs, again, later]), true);
  assert.equal(isAnsweredIn({ ...theirs, isAnswered: true }, [theirs]), true, 'the mailbox’s own flag');

  assert.equal(answersPerson(theirs, [theirs]), false, 'he never wrote in it');
  for (const data of [{ isBulk: true }, { unsubscribe: 'https://list.example/u' }, { isAutomated: true }, { from: { address: 'no-reply@shop.example' } }, { from: { address: 'notifications@forum.example' } }]) {
    assert.equal(answersPerson(theirs, [mine, theirs], data), false, JSON.stringify(data));
  }
  assert.equal(answersPerson({ id: 'm1', role: 'inbox', at: 101 }, [mine, { id: 'm1', role: 'inbox', at: 101 }]), false, 'a mail he sent to himself');
});

test('the sorter is told, with a flag only, and its rules keep such a mail in view and leave Needs a reply to requests', () => {
  const prompt = JSON.parse(buildMailPrompt([{ from: 'Bo', title: 'Re: Lunch', at: T0, text: 'Sounds good.', answersYou: true }, { from: 'Ana', title: 'Hello', at: T0, text: 'Hi.' }], T0));
  assert.equal(prompt.mails[0].answersYou, true);
  assert.equal(prompt.mails[1].answersYou, undefined);
  assert.match(SORT_PROMPT, /"answersYou": true when it is a person's answer in a conversation the person wrote in/);
  assert.match(SORT_PROMPT, /A mail with answersYou is someone answering the person: at least "recent", and "matters" only when it asks them to reply, decide or do something/);
});

// ---- End to end, with a mailbox and a sorter that files everything under Earlier -------------------

const HOME = { source: 'mail:home', label: 'Home', ai: 'agent', aiAnswered: true, state: 'ok' };
const listState = (items) => ({
  section: 'mail', statusFilter: 'active', query: '', items, visibleItems: items, place: { id: 'mail' },
  view: { density: { mail: 'balanced' }, folded: [], whole: [], batches: {} },
  server: { mail: { list: [HOME] } },
  mail: { isOn: true, account: '', lists: {}, folder: null },
});
const raw = (from, subject, id, at, { inReplyTo, to = USER, body = `Text of ${subject}.`, headers = {} } = {}) => ({
  at: imapTime(at),
  raw: message({ From: from, To: to, Subject: subject, 'Message-ID': `<${id}@example.org>`, ...(inReplyTo ? { 'In-Reply-To': `<${inReplyTo}@example.org>`, References: `<${inReplyTo}@example.org>` } : {}), ...headers }, body),
});

/** Files everything under Earlier, as the owner's sorter did, and writes down what it was sent. */
function earlierSorter() {
  const asked = [];
  const ai = { asked, isAway: false };
  ai.module = { id: 'ai', start: async () => ({ askAs: async (job, request) => {
    if (ai.isAway) throw new (await import('../server/modules/ai/errors.mjs')).AiError('limit', 'Claude Code has reached its limit.', { until: T0 + 3_600_000 });
    asked.push({ job, ...request });
    const { mails } = JSON.parse(request.prompt);
    return { by: 'Stand-in', text: JSON.stringify({ items: mails.map(({ n, subject }) => ({ n, lane: 'earlier', group: 'good', rank: 10, line: `Says ${subject}` })) }) };
  } }) };
  return ai;
}

async function mailbox(t, { isAway = false } = {}) {
  const me = `Me <${USER}>`;
  const inbox = [
    // He wrote first; Bo answered half an hour ago, without a question.
    { uid: 1, ...raw('Bo <bo@example.org>', 'Re: Lunch on Friday', 'lunch-reply', T0 - 30 * MINUTE, { inReplyTo: 'lunch', body: 'Sounds good, see you at the harbour.' }) },
    // Ana wrote, and he already answered.
    { uid: 2, ...raw('Ana <ana@example.org>', 'Boat keys', 'keys', T0 - 120 * MINUTE) },
    // The support desk's robot answered his question.
    { uid: 3, ...raw('Harbour Desk <no-reply@desk.example>', 'Re: Mooring question', 'desk-reply', T0 - 40 * MINUTE, { inReplyTo: 'mooring' }) },
    // An ordinary mail from someone he never wrote to.
    { uid: 4, ...raw('Cy <cy@example.org>', 'Photos from Sunday', 'photos', T0 - 50 * MINUTE) },
  ];
  const sent = [
    { uid: 1, ...raw(me, 'Lunch on Friday', 'lunch', T0 - 180 * MINUTE, { to: 'Bo <bo@example.org>' }) },
    { uid: 2, ...raw(me, 'Re: Boat keys', 'keys-answer', T0 - 100 * MINUTE, { to: 'Ana <ana@example.org>', inReplyTo: 'keys' }) },
    { uid: 3, ...raw(me, 'Mooring question', 'mooring', T0 - 200 * MINUTE, { to: 'desk@desk.example' }) },
  ];
  const ai = earlierSorter();
  ai.isAway = isAway;
  const imap = await startImap(t, { messages: inbox, folders: { Sent: { mark: '\\Sent', messages: sent } } });
  const app = await startModule(t, { dataDir: await tempDir(t), modules: [ai.module], sorting: { tickMs: 20, settleMs: 5 } });
  const { accounts: [account] } = await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home' });
  await app.choose('account', { account: account.id, ai: 'agent' });
  const inboxItems = () => app.items().filter((item) => item.mail?.box === 'inbox');
  const of = (title) => inboxItems().filter((item) => item.title === title).sort((a, b) => b.publishedAt - a.publishedAt)[0];
  await until(() => ['Re: Lunch on Friday', 'Boat keys', 'Re: Mooring question', 'Photos from Sunday'].every((title) => of(title)), 'the mail');
  return { app, ai, imap, of, inboxItems };
}

const sectionOf = (items, id) => groupMail(listState(items), items, T0).find((group) => group.items.some((item) => item.id === id))?.id;

test('a reply to his own mail stays in Updates even when the sorter says Earlier; answered, robot and unrelated mail do not', async (t) => {
  const { app, ai, of, inboxItems } = await mailbox(t);
  await until(() => ai.asked.length && of('Photos from Sunday').mail.lane === 'earlier', 'the sorter');
  await until(() => of('Re: Lunch on Friday').mail.lane, 'the reply placed');
  const reply = of('Re: Lunch on Friday');
  assert.equal(reply.mail.isAnswered, false);
  assert.equal(reply.mail.answersYou, true);
  assert.deepEqual([reply.mail.lane, reply.mail.group], ['earlier', 'good'], 'the sorter’s answer is kept as it was');

  // The inbox can be read before Sent. Once Sent is known the flag changes what is sent, so the sorter is asked again.
  const sentToSorter = ai.asked.flatMap(({ prompt }) => JSON.parse(prompt).mails);
  await until(() => ai.asked.flatMap(({ prompt }) => JSON.parse(prompt).mails).some(({ subject, answersYou }) => subject === 'Re: Lunch on Friday' && answersYou), 'the sorter told');
  sentToSorter.splice(0, sentToSorter.length, ...ai.asked.flatMap(({ prompt }) => JSON.parse(prompt).mails));
  assert.equal(sentToSorter.findLast(({ subject }) => subject === 'Re: Lunch on Friday')?.answersYou, true, 'the sorter was told');
  assert.ok(sentToSorter.every(({ subject, answersYou }) => subject === 'Re: Lunch on Friday' || answersYou === undefined));
  assert.ok(sentToSorter.every(({ text }) => !String(text).includes('Text of Lunch on Friday')), 'what he wrote is not sent');

  assert.equal(of('Boat keys').mail.isAnswered, true, 'he answered after Ana wrote');
  assert.equal(of('Boat keys').mail.answersYou, undefined);
  assert.equal(of('Re: Mooring question').mail.answersYou, undefined, 'a robot is not a person answering');
  assert.equal(of('Photos from Sunday').mail.answersYou, undefined);

  const items = inboxItems();
  assert.equal(sectionOf(items, reply.id), 'recent', 'in Updates: it asks nothing, so Needs a reply is not forced');
  assert.notEqual(sectionOf(items, of('Boat keys').id), 'matters');
  assert.equal(sectionOf(items, of('Photos from Sunday').id), 'earlier', 'the sorter’s Earlier still holds for ordinary mail');
  assert.deepEqual(mailNeeds(items, {}, () => true).map(({ title }) => title), [], 'the Brief lists only actual requests');
});

test('his own choices still win: lowered or moved by him, it leaves Updates; when he answers it settles; a new answer brings it back', async (t) => {
  const { app, imap, of, inboxItems } = await mailbox(t);
  await until(() => of('Re: Lunch on Friday').mail.sortState === 'model', 'the reply placed');
  const id = of('Re: Lunch on Friday').id;
  const items = inboxItems();
  const tweak = (fields) => items.map((item) => (item.id === id ? { ...item, ...fields } : item));
  assert.equal(sectionOf(tweak({}), id), 'recent');
  assert.equal(sectionOf(tweak({ lowered: true }), id), 'earlier', 'he lowered it');
  assert.equal(sectionOf(tweak({ sectionChoice: 'earlier' }), id), 'earlier', 'he moved it');

  imap.folders.Sent.messages.push({ uid: 4, ...raw(`Me <${USER}>`, 'Re: Lunch on Friday', 'lunch-answer', T0 - 10 * MINUTE, { to: 'Bo <bo@example.org>', inReplyTo: 'lunch-reply' }) });
  await app.call('check', {});
  await until(() => of('Re: Lunch on Friday').mail.isAnswered, 'his answer');
  assert.equal(of('Re: Lunch on Friday').mail.answersYou, undefined);
  assert.equal(sectionOf(inboxItems(), id), 'earlier', 'settled by his answer, the sorter’s Earlier holds');

  imap.messages.push({ uid: 5, ...raw('Bo <bo@example.org>', 'Re: Lunch on Friday', 'lunch-reply-2', T0 - 5 * MINUTE, { inReplyTo: 'lunch-answer' }) });
  let checks = 0;
  await until(async () => {
    if (checks++ % 20 === 0) await app.call('check', {}).catch(() => {});
    return of('Re: Lunch on Friday')?.mail.answersYou;
  }, 'Bo answered again');
  const fresh = of('Re: Lunch on Friday');
  assert.equal(fresh.mail.isAnswered, false);
  assert.equal(sectionOf(inboxItems(), fresh.id), 'recent');
});

test('before the sorter answers, the reply is already placed in Updates, not under Not sorted yet', async (t) => {
  const { of, inboxItems } = await mailbox(t, { isAway: true });
  await until(() => of('Re: Lunch on Friday').mail.sortState, 'a sort state');
  const reply = of('Re: Lunch on Friday');
  assert.deepEqual([reply.mail.sortState, reply.mail.lane], ['rules', 'recent']);
  assert.equal(sectionOf(inboxItems(), reply.id), 'recent');
});

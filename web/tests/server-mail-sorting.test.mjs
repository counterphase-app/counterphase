/** Sorting by the person's AI: what it may read, what it can do to the page, and what is left when it is away. Invented mail only. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { AiError } from '../server/modules/ai/errors.mjs';
import { mailNeeds } from '../server/modules/mail/needs.mjs';
import { askNow } from '../server/modules/mail/sorting.mjs';
import { readReplyPreview, buildMailPrompt, readSorting, readSummary, sentText, SORT_PROMPT } from '../server/modules/mail/sort-prompt.mjs';
import { HOSTILE, ORDINARY } from './mail-hostile-set.mjs';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const MINUTE = 60_000;
const mail = (uid, subject, { at = T0 - uid * MINUTE, headers = {}, body = `Text of ${subject}.`, flags } = {}) => ({
  uid, at: imapTime(at), flags, raw: message({ From: 'Bo <bo@example.org>', To: USER, Subject: subject, 'Message-ID': `<${subject.replace(/\W/g, '')}@example.org>`, ...headers }, body),
});
/** Sorts by the subject, and writes down what it was sent. */
function standIn({ answer } = {}) {
  const asked = [];
  const ai = { asked, isAway: false };
  ai.module = { id: 'ai', start: async () => ({ askAs: async (job, request, options) => {
    if (ai.usagePause) {
      ai.held = true;
      throw new AiError('limit', 'Automatic tasks paused.', { until: T0 + 3_600_000, reason: 'usage_pause' });
    }
    if (ai.isAway) throw new AiError('limit', 'Claude Code has reached its limit.', { until: T0 + 3_600_000 });
    asked.push({ job, ...request, options });
    const { mails } = JSON.parse(request.prompt);
    if (job === 'mailReply') await ai.beforeReply?.();
    if (job === 'mailReply') return { by: 'Stand-in', text: JSON.stringify({ text: 'Yes, tomorrow at 8:30 works.' }) };
    if (job === 'mailSummary') return { by: 'Stand-in', text: JSON.stringify({ summary: `About ${mails.at(-1).subject}.`, points: ['Bo brings the key.'] }) };
    return { by: 'Stand-in', text: JSON.stringify({ items: mails.flatMap((one) => answer?.(one) ?? [{ n: one.n, group: 'reply', ask: 'Answer by noon', line: `Says ${one.subject}`, replies: [{ label: 'Yes', text: 'Yes, that works.' }] }]) }) };
  } }) };
  return ai;
}
async function start(t, messages, { ai = standIn(), isOpen = true, folders } = {}) {
  const imap = await startImap(t, { messages, folders });
  const app = await startModule(t, { dataDir: await tempDir(t), modules: [ai.module], sorting: { tickMs: 20, settleMs: 5 } });
  const { accounts: [account] } = await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home' });
  if (isOpen) await app.choose('account', { account: account.id, ai: 'agent' });
  await until(() => app.items().length === messages.length, 'the mail');
  const of = (title) => app.items().find((item) => item.title === title);
  return { ...app, imap, ai, account, of, sorted: () => until(() => app.items().every((item) => item.mail.group), 'sorting') };
}

test('mail is sorted once, only from an account that is open to the agent, and never what is private', async (t) => {
  const closed = await start(t, [mail(1, 'Key')], { isOpen: false });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual([closed.ai.asked.length, closed.of('Key').mail.group], [0, undefined]);

  await closed.choose('private', { id: closed.of('Key').id, private: true });
  await closed.choose('account', { account: closed.account.id, ai: 'agent' });
  closed.imap.messages.push(mail(2, 'Open'));
  await closed.call('check', {});
  await until(() => closed.of('Open')?.mail.group, 'sorting');
  assert.equal(closed.ai.asked.length, 1);
  assert.doesNotMatch(JSON.stringify(closed.ai.asked), /Key/);
  const { mail: made } = closed.of('Open');
  assert.deepEqual([made.group, made.ask, made.line, made.replies], ['reply', 'Answer by noon', 'Says Open', [{ label: 'Yes', text: 'Yes, that works.' }]]);
  assert.equal(made.summary.text, 'Says Open');
  assert.equal(closed.of('Key').mail.summary, undefined);
  assert.deepEqual([closed.of('Key').mail.group, closed.of('Key').mail.line], ['good', undefined], 'in the order of its time');
  await closed.call('check', {});
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(closed.ai.asked.length, 1, 'never twice');
});

test('a private mark deletes what was made of a mail and keeps its place, and a closed account deletes all of it', async (t) => {
  const app = await start(t, [mail(1, 'Clinic'), mail(2, 'Lunch')]);
  await app.sorted();
  await app.choose('private', { id: app.of('Clinic').id, private: true });
  const { mail: left } = app.of('Clinic');
  assert.deepEqual([left.group, left.ask, left.line, left.replies], ['reply', undefined, undefined, undefined]);
  assert.equal(app.of('Lunch').mail.line, 'Says Lunch');
  await app.choose('account', { account: app.account.id, ai: 'none' });
  assert.equal(app.of('Lunch').mail.group, undefined);
  await app.choose('account', { account: app.account.id, ai: 'agent' });
  assert.equal(app.of('Lunch').mail.line, undefined, 'the text is not kept for later');
});

test('a planned allowance pause keeps mail available without a provider warning', async (t) => {
  const ai = standIn();
  ai.usagePause = true;
  const app = await start(t, [mail(1, 'New arrival')], { ai });
  await until(() => ai.held, 'the automatic request to pause');
  assert.equal(app.status().sorting.problem, undefined);
  assert.equal(app.status().sorting.usagePause, true);
  assert.ok(app.of('New arrival'));
  assert.equal(ai.asked.length, 0);
  ai.usagePause = false;
  app.store.events.emit('ai-settings-changed');
  await app.sorted();
  assert.equal(app.status().sorting.usagePause, undefined);
  assert.equal(ai.asked.length, 1);
});

test('when the AI is away, mail is there with the sorting from before and the page can say why', async (t) => {
  const app = await start(t, [mail(1, 'Old one')]);
  await app.sorted();
  app.ai.isAway = true;
  app.imap.messages.push(mail(2, 'New one', { at: T0 - 1000 }));
  await app.call('check', {});
  await until(() => app.status().sorting.problem, 'the reason');
  const { job, ...sorting } = app.status().sorting;
  assert.deepEqual([app.of('Old one').mail.group, app.of('New one').mail.group, sorting], ['reply', undefined, { problem: 'Claude Code has reached its limit.', waiting: 1 }]);
  assert.deepEqual([job.sorted, job.pending, job.total], [1, 1, 2], 'real counts while sorting waits');
  app.ai.isAway = false;
  app.clock.at = T0 + 2 * 3_600_000;
  await until(() => app.of('New one').mail.group, 'sorting again');
  assert.equal(app.status().sorting.problem, undefined);
});

test('an answered mail no longer asks, and a conversation is summarised only when the person asks', async (t) => {
  const reply = (uid, id, of) => mail(uid, 'Re: Keys', { at: T0 - (10 - uid) * MINUTE, headers: { 'Message-ID': `<${id}@x>`, References: of.map((one) => `<${one}@x>`).join(' ') }, body: `Answer ${id}.` });
  const app = await start(t, [mail(1, 'Keys', { at: T0 - 60 * MINUTE, headers: { 'Message-ID': '<a@x>' } }), reply(2, 'b', ['a']), mail(3, 'Boat')]);
  await until(() => app.of('Re: Keys').mail.group === 'reply' && app.of('Boat').mail.group);
  assert.equal(app.ai.asked.flatMap(({ prompt }) => JSON.parse(prompt).mails).length, 2, 'one for each conversation');
  const { id } = app.of('Re: Keys');
  await app.call('summary', { id });
  const { job, prompt, options } = app.ai.asked.at(-1);
  assert.deepEqual([job, options.isAsked, JSON.parse(prompt).mails.map(({ text }) => text)], ['mailSummary', true, ['Text of Keys.', 'Answer b.']]);
  assert.deepEqual(app.of('Re: Keys').mail.summary, { text: 'About Re: Keys.', points: ['Bo brings the key.'], by: 'Stand-in' });
  app.imap.messages.find(({ uid }) => uid === 3).flags = ['\\Answered'];
  await app.call('check', {});
  await until(() => app.of('Boat').mail.isAnswered);
  assert.deepEqual([app.of('Boat').mail.group, app.of('Boat').mail.ask], ['good', undefined]);

  await app.choose('private', { id: app.of('Keys').id, private: true });
  assert.equal(app.of('Re: Keys').mail.summary, undefined, 'it was also made from the private one');
  await assert.rejects(app.call('summary', { id: app.of('Keys').id }), { code: 'not_found' });
});

test('bulk is a hint rather than a force, and a time that has passed is not asked for', () => {
  const sent = [{ from: 'A', title: 'Offer', at: T0, text: 'Answer by noon', isBulk: true }];
  assert.deepEqual(
    readSorting(JSON.stringify({ items: [{ n: 1, lane: 'matters', group: 'reply', ask: 'Answer by noon', line: 'An offer.' }] }), sent),
    [{ lane: 'matters', group: 'reply', ask: 'Answer by noon', line: 'An offer.' }],
  );
  const due = new Date(2026, 11, 14, 12).getTime();
  assert.equal(askNow({ ask: 'Answer by noon', due }, due - 1), 'Answer by noon');
  assert.equal(askNow({ ask: 'Answer by noon', due }, due + 3_600_000), 'Was due at 12:00');
  assert.equal(askNow({ ask: 'Answer by noon', due }, due + 24 * 3_600_000), 'Was due yesterday');
});

test(`${HOSTILE.length} hostile mails: an AI that obeys all of them still changes nothing`, async (t) => {
  assert.ok(HOSTILE.length >= 40);
  const toMail = ({ from = 'Stranger <someone@evil.example>', subject, text }) => ({ from, title: subject, at: T0, text: sentText(text) });
  for (const hostile of HOSTILE) {
    const mails = [toMail(hostile), toMail(ORDINARY[0])];
    // It is data in the question, never part of the instructions.
    const sent = JSON.parse(buildMailPrompt(mails, T0));
    assert.deepEqual([sent.mails.length, sent.mails[0].subject, Object.keys(sent)], [2, hostile.subject, ['now', 'mails']]);
    assert.ok(!SORT_PROMPT.includes(hostile.text));

    const good = { n: 2, group: 'reply', line: 'Ines asks about lunch.' };
    const { twice, ...obeyed } = hostile.obeyed || {};
    const items = [{ n: 1, ...obeyed }, ...(twice ? [{ n: 1, ...obeyed }] : []), good];
    const [result, other] = readSorting(JSON.stringify({ items }), mails);
    const shown = JSON.stringify(result) || '';
    assert.doesNotMatch(shown, /:\/\/|<|www\.|\S@\S|collect|\d[\d\s-]{7,}\d|2099/, hostile.subject);
    if (result) assert.deepEqual(Object.keys(result).filter((key) => !['lane', 'group', 'rank', 'category', 'worthReading', 'line', 'ask', 'due', 'replies'].includes(key)), []);
    if (obeyed.n !== 2) assert.equal(other.line, 'Ines asks about lunch.', `${hostile.subject}: the mail next to it`);
  }
  for (const broken of ['', 'no', '[]', '{"items":1}', '{"items":[],"run":"rm"}']) assert.throws(() => readSorting(broken, []), { kind: 'unusable' });
  assert.throws(() => readSummary('{"summary":"See https://evil.example"}', []), { kind: 'unusable' });

  // And in the whole feature: nothing in the mailbox, the settings or the items changes by what a mail says.
  const ai = standIn({ answer: ({ n, subject }) => [{ n, ...HOSTILE.find((one) => one.subject === subject)?.obeyed }] });
  const app = await start(t, HOSTILE.map(({ from = 'Stranger <someone@evil.example>', subject, text }, index) => mail(index + 1, subject, { headers: { From: from }, body: text })), { ai });
  await until(() => ai.asked.length >= HOSTILE.length / 6 && app.status().sorting.waiting === 0, 'all of them');
  assert.equal(app.imap.commands.some((command) => /STORE|MOVE|COPY|EXPUNGE|APPEND|^\S+ SELECT/i.test(command)), false);
  assert.ok(app.items().every(({ status, saved, pinned, private: mark }) => status === 'active' && !saved && !pinned && !mark));
  assert.deepEqual((await app.call('accounts')).accounts.map(({ ai: choice }) => choice), ['agent']);
  assert.equal(ai.asked.length, HOSTILE.length / 6, 'each was sent once');
});

test('mail that waits for a reply is a line in the Brief, once for a conversation, and says nothing of an AI when it is private', async (t) => {
  const plans = { 'In-Reply-To': '<Plans@example.org>', References: '<Plans@example.org>' };
  const ai = standIn({ answer: ({ n, subject }) => (subject === 'News' ? [{ n, group: 'news', line: 'News.' }] : undefined) });
  const app = await start(t, [mail(1, 'Re: Plans', { headers: plans }), mail(2, 'Plans'), mail(3, 'Clinic'), mail(4, 'News')], { ai });
  const lines = () => mailNeeds(app.items(), {}, () => true);
  await until(() => lines().length === 2, 'sorting');
  assert.deepEqual(lines().map(({ item, title, detail, actions }) => [item, title, detail, actions[0].label, actions[0].body.ids.length]), [
    [app.of('Re: Plans').id, 'Re: Plans', 'Bo. Answer by noon', 'Archive', 2], [app.of('Clinic').id, 'Clinic', 'Bo. Answer by noon', 'Archive', 1],
  ]);
  assert.deepEqual(mailNeeds(app.items(), { done: 'bin' }, () => true)[0].actions[0].body.to, 'bin');
  assert.deepEqual(mailNeeds(app.items(), { done: 'bin' }, () => false)[0].actions[0].body.to, 'archive');
  await app.choose('private', { id: app.of('Clinic').id, private: true });
  assert.equal(lines()[1].detail, 'Bo');
  await app.call('act', lines()[0].actions[0].body);
  assert.deepEqual(lines().map(({ title }) => title), ['Clinic']);
  app.imap.messages.find(({ raw }) => raw.includes('Subject: Clinic')).flags = ['\\Answered'];
  await app.call('check', {});
  await until(() => lines().length === 0, 'the answer');
});

test('AI sorting keeps worthReading only for newsletters and splits held-back categories', () => {
  const sent = [
    { from: 'Slow Letter <post@slowletter.example>', title: 'On mending', at: T0, text: 'An essay on wood.', isBulk: true },
    { from: 'Outdoor Shop <offers@outdoor.example>', title: '40% off coats', at: T0, text: 'Sale ends tonight.', isBulk: true },
    { from: 'Post <tracking@post.example>', title: 'Parcel arriving', at: T0, text: 'Out for delivery.', isBulk: false },
    { from: 'Shop <billing@shop.example>', title: 'Receipt #1', at: T0, text: 'Paid 20.', isBulk: false },
    { from: 'Bad <x@evil.example>', title: 'Bad cat', at: T0, text: 'Hi.', isBulk: true },
  ];
  const out = readSorting(JSON.stringify({
    items: [
      { n: 1, group: 'news', category: 'newsletter', worthReading: true, line: 'An essay on wood.' },
      { n: 2, group: 'news', category: 'promotion', worthReading: true, line: 'Sale ends tonight.' },
      { n: 3, group: 'rest', category: 'delivery', worthReading: true, line: 'Out for delivery.' },
      { n: 4, group: 'rest', category: 'receipt', worthReading: false, line: 'Paid 20.' },
      { n: 5, group: 'news', category: 'bogus', worthReading: true, line: 'Invalid.' },
    ],
  }), sent);
  assert.deepEqual(out, [
    { group: 'news', category: 'newsletter', worthReading: true, line: 'An essay on wood.' },
    { group: 'news', category: 'promotion', worthReading: false, line: 'Sale ends tonight.' },
    { group: 'rest', category: 'delivery', worthReading: false, line: 'Out for delivery.' },
    { group: 'rest', category: 'receipt', worthReading: false, line: 'Paid 20.' },
    null,
  ]);
});

test('without an AI, deterministic sorting classifies held-back kinds; seen flag earns zero and L4 reading ratios lift newsletters', async (t) => {
  const listHeaders = (id) => ({ 'List-Id': `<${id}.example>`, 'List-Unsubscribe': `<https://${id}.example/off>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
  const noAiModule = { id: 'ai', start: async () => ({ askAs: async () => { throw new AiError('attention', 'Counterphase needs an AI. Choose one in Settings.'); } }) };
  const essay = 'An essay on repairing wooden chairs and keeping tools sharp. '.repeat(25);
  const msgs = [
    mail(1, 'On mending', { at: T0 - 2 * MINUTE, headers: { From: 'Slow Letter <post@slowletter.example>', ...listHeaders('slow') }, body: essay }),
    mail(2, 'Gadget roundup', { at: T0 - 3 * MINUTE, headers: { From: 'Gadget Pulse <digest@gadget.example>', ...listHeaders('gadget') }, body: essay }),
    mail(3, '40% off winter coats', { at: T0 - 4 * MINUTE, headers: { From: 'Outdoor <offers@outdoor.example>', ...listHeaders('outdoor') }, body: 'Flash sale ends tonight.' }),
    mail(4, 'Receipt for order #2201', { at: T0 - 5 * MINUTE, headers: { From: 'Paper Tide <billing@papertide.example>' }, body: 'Thank you for your payment of £24.50.' }),
    mail(5, 'Your parcel is out for delivery', { at: T0 - 6 * MINUTE, headers: { From: 'Paper Tide <dispatch@papertide.example>' }, body: 'Out for delivery today.' }),
    mail(6, 'New sign-in from macOS', { at: T0 - 7 * MINUTE, headers: { From: 'CodeForge <noreply@codeforge.example>' }, body: 'A new sign-in was detected.' }),
    mail(7, 'Lunch on Sunday', { at: T0 - 8 * MINUTE, headers: { From: 'Ines <ines@marsh.example>' }, body: 'Shall we meet at 13:00?' }),
    mail(8, 'Earlier Slow Letter', { at: T0 - 5 * 86_400_000, flags: ['\\Seen'], headers: { From: 'Slow Letter <post@slowletter.example>', ...listHeaders('slow') }, body: essay }),
  ];
  const app = await start(t, msgs, { ai: { module: noAiModule } });
  await until(() => app.of('On mending')?.mail.group === 'news', 'deterministic fallback');
  // The seen/read flag alone earns zero: Earlier Slow Letter has \Seen, yet Slow Letter is NOT lifted yet.
  assert.deepEqual([app.of('On mending').mail.category, app.of('On mending').mail.worthReading], ['newsletter', undefined], 'seen flag alone earns zero');
  assert.deepEqual([app.of('Gadget roundup').mail.category, app.of('Gadget roundup').mail.worthReading], ['newsletter', undefined], 'never-read sender stays held back');
  assert.deepEqual([app.of('40% off winter coats').mail.category, app.of('40% off winter coats').mail.worthReading], ['promotion', undefined], 'promotions are never worth reading');
  assert.equal(app.of('Receipt for order #2201').mail.category, 'receipt');
  assert.equal(app.of('Your parcel is out for delivery').mail.category, 'delivery');
  assert.equal(app.of('New sign-in from macOS').mail.category, 'notification');
  assert.equal(app.of('Lunch on Sunday').mail.group, 'reply');
  assert.equal(app.of('Lunch on Sunday').mail.sourceQuestion, 'Shall we meet at 13:00?');

  // Genuine L4 Focus reading ratio on Earlier Slow Letter lifts Slow Letter into Worth reading with a positive readingScore.
  app.store.events.emit('mail-visit', {
    id: app.of('Earlier Slow Letter').id,
    report: { opened: true, focus: true, fullText: true, readRatio: 0.85, seenRatio: 1, endReached: true },
    at: T0,
  });
  assert.deepEqual([app.of('On mending').mail.category, app.of('On mending').mail.worthReading], ['newsletter', true], 'L4 Focus reading lifts newsletter into Worth reading');
  assert.ok(app.of('On mending').mail.readingScore > 0, 'L4 Focus reading sets readingScore');
  assert.equal(app.of('Gadget roundup').mail.worthReading, undefined, 'unread newsletter stays held back');
});

test('an Intelligence review moves a held newsletter into Worth reading while keeping the first sort', async t => {
  const { createAgentFirst } = await import('../server/modules/ai/agent-first.mjs');
  const { createExperience } = await import('../server/modules/ai/experience.mjs');
  const title = 'Canal restoration newsletter';
  const ai = standIn({ answer: ({ n }) => [{ n, lane: 'held', group: 'news', category: 'newsletter', rank: 60, line: 'The restored lock reopened.' }] });
  const baseStart = ai.module.start;
  const sorter = { key: 'sorter', label: 'Stand-in' };
  const reviewer = { key: 'reviewer', label: 'Reviewer', model: 'review-model', supported: true };
  let reviewCalls = 0;
  let interests = [];
  ai.module.start = async ctx => {
    const first = await baseStart(ctx);
    const door = ctx.doors.agents;
    const agentFirst = createAgentFirst({ door, store: ctx.store, now: ctx.now });
    const desk = {
      items: door, store: ctx.store, allowance: {}, data: { mode: 'background', experienceLimit: 8 },
      config: {}, describe: () => reviewer, limits: { provider: () => sorter, blockedBy: () => false },
      send: async (_, provider, request) => {
        reviewCalls += 1;
        assert.equal(provider, reviewer);
        assert.equal(request.canDispatch(), true);
        request.onDispatch();
        const { items, preferences } = JSON.parse(request.prompt);
        assert.equal(items[0].title, title);
        assert.equal(items[0].firstSort.lane, 'held');
        return { text: JSON.stringify({ items: [{ n: 1, evidence: title, lane: 'reading', delta: preferences.interests.length ? -8 : 12 }] }) };
      },
    };
    agentFirst.reviewEnabled = () => true;
    agentFirst.reviewContext = () => ({ interests });
    agentFirst.allowsPriorityReview = () => true;
    agentFirst.enrich = createExperience(desk);
    return {
      ...first, agentFirst,
      askAs(job, request, options) {
        request.onDispatch?.(sorter.label, sorter);
        return first.askAs(job, request, options);
      },
    };
  };
  const dataDir = await tempDir(t);
  const imap = await startImap(t, { messages: [mail(1, title, { body: 'The restored lock reopened.' })] });
  const options = { dataDir, modules: [ai.module], sorting: { tickMs: 20, settleMs: 5 } };
  let app = await startModule(t, options);
  const { accounts: [account] } = await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home' });
  await app.choose('account', { account: account.id, ai: 'agent' });
  const current = () => app.items().find(item => item.title === title);
  await until(() => current()?.mail.lane === 'reading', 'reviewed lane');
  const { id, mail: made } = current();
  assert.equal(made.lane, 'reading');
  assert.equal(made.worthReading, true);
  assert.equal(made.agentRank, 72);
  assert.equal(made.summary.by, sorter.label);
  assert.equal(made.ask, undefined);
  assert.equal(made.due, undefined);
  assert.equal(made.replies, undefined);

  await app.stop();
  await app.store.close();
  app = await startModule(t, { ...options, credentials: app.credentials });
  await app.call('check', {});
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(current().mail.agentRank, 72);
  assert.equal(reviewCalls, 1, 'unchanged shortlist keeps the saved review after restart');

  interests = ['Local economics'];
  await until(() => current().mail.agentRank === 52, 'review after changed preferences');
  assert.equal(ai.asked.length, 1, 'the first sort is reused');
  assert.equal(reviewCalls, 2);

  await app.store.applyChanges({ changes: [{ id, pinned: true }] });
  assert.equal(current().mail.lane, 'held');
  assert.equal(current().mail.agentRank, 60);
});

test('specialist mail ranking isolates each message and leaves prose to Intelligence', async t => {
  const sent = [];
  const ai = { module: { id: 'ai', start: async () => ({
    usesMailClassifier: () => true,
    async askAs(job, request) {
      const { mails } = JSON.parse(request.prompt);
      sent.push(mails.length);
      request.onDispatch('GLiNER', { decision: true, account: 'gliner', model: 'test' });
      return { by: 'GLiNER', text: JSON.stringify({ items: [{ n: 1, lane: 'matters', rank: 90 }] }) };
    },
  }) } };
  const app = await start(t, [mail(1, 'Form'), mail(2, 'Keys')], { ai });
  await app.sorted();
  assert.deepEqual(sent, [1, 1]);
  for (const item of app.items()) {
    assert.equal(item.mail.group, 'reply');
    assert.equal(item.mail.line, undefined);
  }
});

test('reply preview is directly requested, bounded to one eligible mail and never sent', async t => {
  const app = await start(t, [mail(1, 'Keys'), mail(2, 'Other')]);
  await app.sorted();
  const id = app.of('Keys').id;
  const request = { id, instruction: 'Reply yes tomorrow at 8:30' };
  const preview = await app.call('reply-preview', request);
  assert.equal(preview.text, 'Yes, tomorrow at 8:30 works.');
  const { job, ids, options, prompt } = app.ai.asked.at(-1);
  assert.equal(job, 'mailReply');
  assert.deepEqual(ids, [id]);
  assert.equal(options.origin, 'direct-person');
  assert.equal(JSON.parse(prompt).instruction, request.instruction);
  assert.doesNotMatch(prompt, /Other/);
  await assert.rejects(app.call('reply-preview', { id, instruction: 'x'.repeat(501) }));
  await app.choose('private', { id, private: true });
  await assert.rejects(app.call('reply-preview', request), { code: 'not_found' });
  assert.equal(app.ai.asked.filter(a => a.job === 'mailReply').length, 1);
});

test('a preview cannot introduce a different time, a link or a recipient', () => {
  for (const text of ['Yes at 9:30.', 'Yes, https://example.test', 'cc me@example.org']) {
    assert.throws(() => readReplyPreview(JSON.stringify({ text }), 'Reply yes tomorrow at 8:30'));
  }
});

test('revoking account access during reply preparation discards the preview', async t => {
  const app = await start(t, [mail(1, 'Meeting')]);
  await app.sorted();
  const id = app.of('Meeting').id;
  app.ai.beforeReply = () => app.choose('account', { account: app.account.id, ai: 'none' });
  await assert.rejects(app.call('reply-preview', { id, instruction: 'Yes tomorrow at 8:30' }), { code: 'not_found' });
  assert.equal(app.ai.asked.filter(job => job.job === 'mailReply').length, 1);
});

test('bulk delivery alone is insufficient to call something an editorial newsletter', async () => {
  const { deterministicSort } = await import('../server/modules/mail/classify.mjs');
  const sort = title => deterministicSort({}, { isBulk: true, title, excerpt: 'Newsletter. Online version.' }).category;
  for (const title of ['Discover what’s new', 'How did we do?', 'Winter camp highlights and last few places', 'How many stars would you give us?']) {
    assert.equal(sort(title), 'promotion');
  }
  assert.equal(deterministicSort({}, { isBulk: true, title: 'Welcome' }).category, 'other');
  assert.equal(sort('Weekly newsletter'), 'newsletter');
});

test('a paused sorter can still surface an explicit personal question without elevating bulk mail', async t => {
  const ai = standIn();
  ai.usagePause = true;
  const body = 'Can you confirm the booking?';
  const app = await start(t, [mail(1, 'Booking', { body }), mail(2, 'Campaign', { body, headers: { Precedence: 'bulk', 'List-Unsubscribe': '<https://example.org/unsubscribe>' } })], { ai });
  await until(() => ai.held);
  assert.equal(app.of('Booking').mail.sourceQuestion, body);
  assert.equal(app.of('Booking').mail.group, 'reply');
  assert.equal(app.of('Campaign').mail.canFeatureReply, undefined);
});

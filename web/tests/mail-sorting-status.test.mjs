/** Mail sorting status: real counts, held never shown as sorted, a decision sorter past 200 a day, private accounts off. Invented mail only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { AiError } from '../server/modules/ai/errors.mjs';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const MINUTE = 60_000;
const mail = (uid, subject) => ({
  uid, at: imapTime(T0 - uid * MINUTE),
  raw: message({ From: 'Bo <bo@example.org>', To: USER, Subject: subject, 'Message-ID': `<m${uid}@example.org>` }, `Text of ${subject}.`),
});

/** A stand-in AI feature. `refuse` returns an error to throw, or nothing. `delay` is before the request is sent, `answering` after. */
function standIn({ pool = 'subscription', label = 'Stand-in', refuse = () => null, delay = 0, answering = 0, answer = ({ n, title }) => ({ n, group: 'good', lane: 'recent', rank: 50, line: `About ${title}` }) } = {}) {
  const ai = { asked: 0, inFlight: 0, most: 0 };
  ai.module = { id: 'ai', start: async () => ({
    usesMailClassifier: () => (pool === 'decision' ? 'jev' : false),
    sorterFor: () => ({ label, pool, used: ai.asked, limit: pool === 'decision' ? 3000 : 144 }),
    askAs: async (job, request) => {
      const problem = refuse(ai.asked);
      if (problem) throw problem;
      ai.asked += 1;
      ai.inFlight += 1;
      ai.most = Math.max(ai.most, ai.inFlight);
      try {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        request.onDispatch?.(label, { label, account: pool === 'decision' ? 'jev' : 'claude', decision: pool === 'decision' });
        // The model is working on it: sent, no answer yet.
        if (typeof answering === 'function') await answering();
        else if (answering) await new Promise((resolve) => setTimeout(resolve, answering));
        const { mails } = JSON.parse(request.prompt);
        ai.prompts = [...(ai.prompts || []), { lean: request.systemPrompt.includes('Write no line'), mails: mails.length, maxAnswerTokens: request.maxAnswerTokens }];
        return { by: label, text: JSON.stringify({ items: mails.map((one) => (request.systemPrompt.includes('Write no line') ? { n: one.n, lane: 'recent', rank: 50 } : answer(one))) }) };
      } finally {
        ai.inFlight -= 1;
      }
    },
  }) };
  return ai;
}

async function start(t, messages, { ai, isOpen = true, sorting = {} }) {
  const imap = await startImap(t, { messages });
  const app = await startModule(t, { dataDir: await tempDir(t), modules: [ai.module], sorting: { tickMs: 20, settleMs: 5, ...sorting } });
  const { accounts: [account] } = await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home' });
  if (isOpen) await app.choose('account', { account: account.id, ai: 'agent' });
  await until(() => app.items().length === messages.length, 'the mail');
  return { ...app, account, job: () => app.status().sorting.job };
}

test('a decision sorter sorts past 200 mails a day, a few at a time, and reports real counts', { timeout: 120_000 }, async (t) => {
  const messages = Array.from({ length: 210 }, (_, i) => mail(i + 1, `Note ${i + 1}`));
  const ai = standIn({ pool: 'decision', label: 'Jev', delay: 2 });
  const app = await start(t, messages, { ai });
  for (let i = 0; i < 3000 && app.job().state !== 'done'; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  const job = app.job();
  assert.deepEqual([job.state, job.sorted, job.total, job.pending, job.sorter], ['done', 210, 210, 0, 'Jev']);
  assert.equal(ai.asked, 210, 'one request per mail, none stopped at 200');
  assert.ok(ai.most > 1 && ai.most <= 4, `bounded concurrency, saw ${ai.most}`);
  assert.equal(job.allowance.pool, 'decision');
  assert.ok(app.items().every((item) => item.mail.sortState === 'model'));
});

test('mail held by the daily allowance is held, keeps waiting, and its local places are provisional', async (t) => {
  const resumesAt = T0 + 2 * 3_600_000;
  const ai = standIn({ refuse: (n) => (n >= 1 ? new AiError('limit', 'x', { daily: true, reason: 'pace', until: resumesAt, pool: 'subscription' }) : null) });
  const app = await start(t, [mail(1, 'First'), mail(2, 'Second'), mail(3, 'Third'), mail(4, 'Fourth'), mail(5, 'Fifth'), mail(6, 'Sixth'), mail(7, 'Seventh')], { ai });
  await until(() => app.job().state === 'held', 'held');
  const job = app.job();
  assert.deepEqual([job.reason, job.resumesAt, job.sorted, job.pending, job.total], ['pace', resumesAt, 6, 1, 7]);
  assert.equal(app.status().sorting.waiting, 1, 'held mail still waits');
  const states = app.items().map((item) => item.mail.sortState).sort();
  assert.deepEqual(states, ['model', 'model', 'model', 'model', 'model', 'model', 'provisional']);
  const held = app.items().find((item) => item.mail.sortState === 'provisional');
  assert.ok(held.mail.group, 'placed by local rules, marked provisional rather than sorted');
});

test('the daily limit is reported with its reset time', async (t) => {
  const resetsAt = T0 + 5 * 3_600_000;
  const ai = standIn({ refuse: () => new AiError('limit', 'x', { daily: true, reason: 'limit', until: resetsAt, pool: 'subscription' }) });
  const app = await start(t, [mail(1, 'Only')], { ai });
  await until(() => app.job().state === 'limit', 'limit');
  assert.deepEqual([app.job().reason, app.job().resetsAt, app.job().sorted, app.job().total], ['daily', resetsAt, 0, 1]);
  assert.equal(app.items()[0].mail.sortState, 'provisional');
});

test('a private account reports as off with reason private and is never sent', async (t) => {
  const ai = standIn();
  const app = await start(t, [mail(1, 'Clinic')], { ai, isOpen: false });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual([app.job().state, app.job().reason, app.job().privateAccounts, app.job().total], ['off', 'private', 1, 0]);
  assert.equal(ai.asked, 0);
  assert.equal(app.items()[0].mail.sortState, 'private');
});

test('an unsure decision is provisional with sortNote unsure and not counted as sorted; a confident routine mail is held', async (t) => {
  const ai = standIn({
    pool: 'decision', label: 'Jev',
    answer: (one) => (JSON.stringify(one).includes('Unsure') ? { n: one.n, rank: 50, lane: 'recent', unsure: true } : { n: one.n, rank: 40, lane: 'held', category: 'notification' }),
  });
  const app = await start(t, [mail(1, 'Unsure note'), mail(2, 'Routine notice')], { ai });
  await until(() => app.job().state === 'done', 'done');
  const job = app.job();
  assert.deepEqual([job.sorted, job.unsure, job.total, job.pending], [1, 1, 2, 0]);
  const unsure = app.items().find(({ title }) => title === 'Unsure note');
  assert.deepEqual([unsure.mail.sortState, unsure.mail.sortNote], ['provisional', 'unsure']);
  assert.ok(unsure.mail.group, 'placed by local rules until Intelligence settles it');
  assert.equal(unsure.mail.lane, undefined, 'the unsure lane is not used');
  const routine = app.items().find(({ title }) => title === 'Routine notice');
  assert.deepEqual([routine.mail.sortState, routine.mail.lane, routine.mail.sortNote], ['model', 'held', undefined]);
});

test('a mail request gets more time for more conversations', async (t) => {
  // With a 300 ms base, six conversations in one request get 400 ms, enough for a 350 ms answer.
  const ai = standIn({ delay: 350 });
  const six = Array.from({ length: 6 }, (_, i) => mail(i + 1, `Batch ${i + 1}`));
  const app = await start(t, six, { ai, sorting: { timeoutMs: 300 } });
  await until(() => app.job().state === 'done' && app.items().every((item) => item.mail.sortState === 'model'), 'six sorted in time');
  assert.equal(ai.asked, 1);
});

test('while more than 20 conversations wait, a subscription sorter is asked only for lanes and order', async (t) => {
  const ai = standIn();
  const app = await start(t, Array.from({ length: 25 }, (_, i) => mail(i + 1, `Item ${i + 1}`)), { ai });
  await until(() => app.job().state === 'done', 'done', 10_000);
  assert.ok(ai.prompts[0].lean, 'the first request is lean');
  assert.equal(ai.prompts[0].maxAnswerTokens, 48 + 48 * ai.prompts[0].mails);
  assert.ok(ai.prompts.some(({ lean }) => !lean), 'the last few use the full shape again');
  assert.equal(app.job().sorted, 25);
  assert.ok(app.items().every((item) => item.mail.sortState === 'model'));
});

test('conversations of a request still in flight count as pending, not failed, while the job is working', async (t) => {
  const dispatch = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const ai = standIn({ answering: () => { dispatch.resolve(); return answer.promise; } });
  const app = await start(t, [mail(1, 'One'), mail(2, 'Two'), mail(3, 'Three')], { ai });
  try {
    await dispatch.promise;
    const during = app.job();
    assert.deepEqual([during.state, during.failed, during.pending, during.sorted, during.total], ['working', 0, 3, 0, 3]);
  } finally {
    answer.resolve();
  }
  await until(() => app.job().state === 'done', 'done');
  const after = app.job();
  assert.deepEqual([after.failed, after.pending, after.sorted], [0, 0, 3]);
});

test('a done job says when it finished; other states do not', async (t) => {
  const ai = standIn();
  const app = await start(t, [mail(1, 'One'), mail(2, 'Two')], { ai });
  await until(() => app.job().state === 'done', 'done');
  const { finishedAt } = app.job();
  // The time of the newest result in the window, by the server's clock.
  assert.ok(Number.isFinite(finishedAt) && finishedAt >= T0, `finishedAt ${finishedAt}`);
});

test('an unusable Mail answer retries its item without failing the lane', async (t) => {
  let broken = true;
  const ai = standIn({ refuse: () => broken ? new AiError('unusable', 'The AI sent an answer that Counterphase could not use.') : null });
  const app = await start(t, [mail(1, 'Only')], { ai });
  await until(() => app.job().reason === 'retry', 'the item backoff');
  assert.deepEqual([app.job().state, app.job().pending, app.job().failed], ['held', 1, 0]);
  broken = false;
  app.clock.at += 2_000;
  await until(() => app.job().state === 'done', 'sorting again');
  assert.equal(app.job().sorted, 1);
});

test('a provider rate limit is still reported as rate_limit', async (t) => {
  const ai = standIn({ refuse: () => new AiError('limit', 'Too many requests.', { until: T0 + 30 * 60_000 }) });
  const app = await start(t, [mail(1, 'Only')], { ai });
  await until(() => app.job().state === 'held', 'held');
  assert.deepEqual([app.job().reason, app.job().resumesAt], ['rate_limit', T0 + 30 * 60_000]);
});

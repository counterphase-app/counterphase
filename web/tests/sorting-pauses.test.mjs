import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { AI_ATTEMPTS_TABLE, createAllowance, openAttempts } from '../server/modules/ai/attempts.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { itemRetry, retrySize } from '../server/modules/ai/item-retry.mjs';
import { createSender } from '../server/modules/ai/jobs.mjs';
import { createLimits, dayOf } from '../server/modules/ai/limits.mjs';
import { headerPill, lineText, listLine } from '../src/shared/sortingStatus.js';
import { USAGE_LEVEL_PRESETS } from '../src/shared/agentFirst.js';
import { CLAUDE, CODEX, FEED, good, setUp, until } from './server-ai-helpers.mjs';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';

const at0 = new Date(2026, 11, 20, 21).getTime();

function world(t, level = USAGE_LEVEL_PRESETS.high, { firstBacklog = false, keepMailReserve = false } = {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(AI_ATTEMPTS_TABLE);
  const state = { at: at0, ask: async () => ({ text: '[]' }) };
  const now = () => state.at;
  const ai = { key: 'codex:luna', account: 'codex', label: 'Codex', model: 'Luna', supported: true, isCli: true, ask: (request) => state.ask(request) };
  const abort = new AbortController();
  const desk = {
    data: { mode: 'background' }, config: { ai }, now, abort, describe: (one) => one,
    meter: { heldBy: () => null, overBudget: () => null },
    doors: { agents: { getItem: () => ({ id: 'sample', kind: 'reading', state: { status: 'active' } }) } },
  };
  desk.allowance = createAllowance({ attempts: openAttempts(db, (fn) => fn()), level: () => level, now, dayOf, firstBacklog: () => firstBacklog, firstDay: () => firstBacklog, getExperienceLimit: () => 24, keepMailReserve });
  desk.limits = createLimits(desk);
  desk.send = createSender(desk);
  return { desk, state, ai };
}

const send = (desk, ai, job, numbers = [], extra = {}) => desk.send(job, ai, {
  ids: [], systemPrompt: 'Synthetic sorting', prompt: JSON.stringify({ job, numbers }),
  origin: 'automatic', ...extra,
});
const statusLine = (job, now) => lineText(listLine(job, 'feed', { now }));

test('a review sign-in problem and a Mail rate limit leave Feed sorting available', async (t) => {
  const { desk, state, ai } = world(t);
  state.ask = async () => { throw new AiError('attention', 'Open Codex, sign in, then try again here.'); };
  await assert.rejects(send(desk, ai, 'read', [], { experience: true }));
  assert.equal(desk.limits.blockedBy(ai, { job: 'read', experience: true }).reason, 'auth');
  state.ask = async () => { throw new AiError('limit', 'Too many requests.'); };
  await assert.rejects(send(desk, ai, 'mail'));
  assert.equal(desk.limits.pauseOf('mail').until, at0 + 5_000);
  state.ask = async () => ({ text: '[]' });
  await send(desk, ai, 'read');
  assert.equal(desk.limits.pauseOf('read'), null);
  assert.equal(desk.limits.pauseOf('brief'), null);
});

test('provider deadline, growing fallback and manual retry use the same dispatch gate', async (t) => {
  const { desk, state, ai } = world(t);
  state.ask = async () => { throw new AiError('limit', 'Too many requests.', { until: at0 + 2_500 }); };
  await assert.rejects(send(desk, ai, 'read'));
  assert.equal(desk.limits.pauseOf('read').until, at0 + 2_500);
  state.at += 2_500;
  state.ask = async () => { throw new AiError('limit', 'Too many requests.'); };
  await assert.rejects(send(desk, ai, 'read'));
  assert.equal(desk.limits.pauseOf('read').until, state.at + 15_000);
  desk.limits.retry('read');
  state.ask = async () => ({ text: '[]' });
  await send(desk, ai, 'read');
  assert.equal(desk.limits.pauseOf('read'), null);
});

test('a new worker checks sign-in afresh and only stops again if the problem returns', async (t) => {
  const { desk, state, ai } = world(t);
  state.ask = async () => { throw new AiError('attention', 'Open Codex, sign in, then try again here.'); };
  await assert.rejects(send(desk, ai, 'read'));
  assert.equal(desk.limits.pauseOf('read').until, null);
  desk.limits = createLimits(desk);
  desk.send = createSender(desk);
  assert.equal(desk.limits.pauseOf('read'), null);
  await assert.rejects(send(desk, ai, 'read'));
  assert.equal(desk.limits.pauseOf('read').reason, 'auth');
  desk.limits.retry('read');
  state.ask = async () => ({ text: '[]' });
  await send(desk, ai, 'read');
  assert.equal(desk.limits.pauseOf('read'), null);
});

test('a spent sorting allowance keeps one request for recent personal mail on Low', async (t) => {
  const { desk, ai } = world(t, USAGE_LEVEL_PRESETS.low, { keepMailReserve: true });
  for (let n = 0; n < 23; n += 1) await send(desk, ai, 'read');
  await assert.rejects(send(desk, ai, 'read'), { daily: true });
  await assert.rejects(send(desk, ai, 'mail'), { daily: true });
  await send(desk, ai, 'mail', [], { priorityMail: true });
  assert.equal(desk.allowance.usedToday(), 24);
  await assert.rejects(send(desk, ai, 'mail', [], { priorityMail: true }), { daily: true });
  desk.allowance.retry({ today: true });
  await send(desk, ai, 'read');
  assert.equal(desk.allowance.usedToday(), 25, 'continuing today still records requests');
  assert.equal(desk.allowance.limit(ai), 24, 'the saved level stays Low');
});

test('the real Feed worker retries a malformed answer and isolates a persistently bad item', { timeout: 90_000 }, async (t) => {
  const env = await setUp(t, { config: { ai: CODEX }, options: { readCodex: async () => null }, replies: {
    codex({ prompt }) {
      const { items } = JSON.parse(prompt);
      if (items.some(({ title }) => title === 'Post 8')) return { text: '' };
      return { text: JSON.stringify({ items: items.map(({ n, text }) => ({ n, importance: 60, summary: text })) }) };
    },
  } });
  const running = await env.start();
  await running.add(...Array.from({ length: 10 }, (_, i) => i + 1));
  const at = env.clock.at;
  for (let round = 0; round < 12; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 35));
    await running.drain();
    const job = running.status({ name: 'person' }).sortingJobs.feed;
    assert.notEqual(job.state, 'failed');
    if (job.state === 'done') {
      assert.deepEqual([job.sorted, job.failed, job.pending], [9, 1, 0]);
      assert.doesNotMatch(lineText(listLine(job, 'feed')), /All 10 sorted/);
      assert.ok(env.asked.some(({ titles }) => titles?.length === 1 && titles[0] === 'Post 8'));
      return;
    }
    env.clock.at = at + (round + 1) * 5_000;
  }
  assert.fail('Feed never finished its retries');
});

// A virtual-clock simulation uses the production request gate, SQLite allowance, retry policy and UI copy.
// The driver supplies arrivals and advances time without running real network or model processes.
const scenarios = ['healthy', 'tool', 'timeout', 'malformed', 'rate with time', 'rate without time', 'sign-in lost'];

async function simulate(t, level, scenario) {
  const { desk, state, ai } = world(t, level, { firstBacklog: true, keepMailReserve: true });
  const queues = { read: Array.from({ length: 720 }, (_, n) => ({ n })), mail: Array.from({ length: 160 }, (_, n) => ({ n })) };
  const counts = { read: 0, mail: 0 };
  const sorted = { read: 0, mail: 0 };
  const waiting = { read: 0, mail: 0 };
  const seen = new Set();
  let restored = false;
  state.ask = async ({ prompt }) => {
    const { job, numbers } = JSON.parse(prompt);
    counts[job] += 1;
    const first = counts[job] === 1;
    if (scenario === 'tool' && first) throw new AiError('attention', 'Codex tried to use a disabled tool.', { reason: 'codex_tool_blocked' });
    if (scenario === 'timeout' && (first || numbers.includes(0))) throw new DOMException('Timed out', 'TimeoutError');
    if (scenario === 'malformed' && (first || numbers.includes(0))) return { text: '' };
    if (scenario === 'rate with time' && first) throw new AiError('limit', 'Too many requests.', { until: state.at + 17_000 });
    if (scenario === 'rate without time' && counts[job] <= 2) throw new AiError('limit', 'Too many requests.');
    if (scenario === 'sign-in lost' && job === 'read' && !restored) throw new AiError('attention', 'Open Codex, sign in, then try again here.');
    return { text: JSON.stringify(numbers) };
  };
  if (level.limit === 0) {
    await assert.rejects(send(desk, ai, 'read', [0]), { daily: true });
    await assert.rejects(send(desk, ai, 'mail', [0]), { daily: true });
    return { requests: [0, 0], sorted: [0, 0], waits: [0, 0], seen: 'Automatic requests are off in Settings.' };
  }
  function observe(job, stage, more = {}) {
    if (job !== 'read') return;
    const info = { state: stage, sorter: ai.label, sorted: sorted.read, pending: queues.read.length, total: 720, ...more };
    if (stage === 'queued') seen.add(headerPill({ ai: { sortingJobs: { feed: info } } }, { now: state.at }).text.replace(/ · .*/, ''));
    else seen.add(statusLine(info, state.at));
  }
  while (queues.read.length || queues.mail.length) {
    const due = [];
    for (const [job, queue] of Object.entries(queues)) {
      if (!queue.length) continue;
      const pause = desk.limits.pauseOf(job);
      if (pause) { due.push(pause.until ?? at0 + 60_000); continue; }
      const head = queue.find((item) => !(item.retryAt > state.at));
      if (!head) { due.push(Math.min(...queue.map(({ retryAt }) => retryAt))); continue; }
      const capacity = job === 'read' ? 10 : 6;
      const size = retrySize(head, capacity);
      const batch = queue.filter((item) => !(item.retryAt > state.at) && retrySize(item, capacity) === size).slice(0, size);
      observe(job, 'queued');
      let err;
      try {
        const answer = await send(desk, ai, job, batch.map(({ n }) => n));
        sorted[job] += JSON.parse(answer.text).length;
      } catch (cause) {
        err = cause;
      }
      if (err && desk.limits.pauseOf(job)) {
        const pause = desk.limits.pauseOf(job);
        const resume = pause.until ?? at0 + 60_000;
        waiting[job] += (resume - state.at) / 1000;
        observe(job, pause.until === null ? 'failed' : 'held', { reason: pause.reason, resumesAt: pause.until, ...(pause.until === null ? { message: pause.message } : {}) });
        continue;
      }
      for (const item of batch) queue.splice(queue.indexOf(item), 1);
      if (err) {
        for (const item of batch) {
          const next = itemRetry(item, batch.length, state.at);
          if (next.retryAt) queue.push({ n: item.n, ...next });
        }
      }
    }
    if (due.length && (queues.read.length === 0 || desk.limits.pauseOf('read') || queues.read.every((item) => item.retryAt > state.at))
      && (queues.mail.length === 0 || desk.limits.pauseOf('mail') || queues.mail.every((item) => item.retryAt > state.at))) {
      const next = Math.min(...due);
      for (const [job, queue] of Object.entries(queues)) {
        if (queue.length && !desk.limits.pauseOf(job)) waiting[job] += (next - state.at) / 1000;
      }
      state.at = next;
      if (scenario === 'sign-in lost' && !restored && state.at >= at0 + 60_000) {
        restored = true;
        desk.limits.retry('read');
      }
    }
  }
  if (sorted.read < 720) observe('read', 'done', { failed: 720 - sorted.read });
  return { requests: Object.values(counts), sorted: Object.values(sorted), waits: Object.values(waiting), seen: [...seen].join(' → ') };
}

for (const level of [...Object.values(USAGE_LEVEL_PRESETS), { preset: 'custom', limit: 6 }]) {
  for (const scenario of scenarios.filter((one) => one !== 'healthy' || level.limit !== 0)) {
    test(`first run: ${level.preset} / ${scenario}`, async (t) => {
      const result = await simulate(t, level, scenario);
      const poison = ['timeout', 'malformed'].includes(scenario) ? 1 : 0;
      assert.deepEqual(result.sorted, level.limit === 0 ? [0, 0] : [720 - poison, 160 - poison]);
      if (level.limit !== 0) {
        assert.equal(result.seen.includes('Sorting stopped'), scenario === 'sign-in lost');
        if (scenario === 'rate with time') assert.deepEqual(result.waits, [17, 17]);
        if (scenario === 'rate without time') assert.deepEqual(result.waits, [20, 20]);
      }
      t.diagnostic(JSON.stringify(result));
    });
  }
}

test('Sort now releases the real Feed worker immediately during a provider wait', { timeout: 60_000 }, async (t) => {
  let refusing = true;
  const env = await setUp(t, { config: { ai: CODEX }, options: { readCodex: async () => null }, replies: {
    codex() {
      if (refusing) throw new AiError('limit', 'Too many requests.', { until: at0 + 36 * 3_600_000 });
    },
  } });
  const running = await env.start();
  await running.add(1);
  for (let i = 0; i < 50 && !env.asked.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  await running.drain();
  const job = () => running.status({ name: 'person' }).sortingJobs.feed;
  assert.deepEqual([job().state, job().reason], ['held', 'rate_limit']);
  refusing = false;
  await running.call('POST /api/ai/retry', { scope: 'read' });
  await running.drain();
  assert.deepEqual([job().state, job().sorted, env.asked.length], ['done', 1, 2]);
});


test('an opened summary can be in flight while Feed sorts a new arrival', { timeout: 60_000 }, async (t) => {
  const opened = Promise.withResolvers();
  const answer = Promise.withResolvers();
  t.after(() => answer.resolve());
  const env = await setUp(t, { config: { ai: CODEX, aiFor: { sorting: CLAUDE } },
    options: { readClaude: async () => null, readCodex: async () => null },
    replies: { async codex(request) { opened.resolve(); await answer.promise; return good(request); } },
  });
  const running = await env.start();
  try {
    await running.call('POST /api/ai/settings', { mode: 'open', experienceLimit: 0 });
    await running.add(1);
    const [{ id }] = env.store.listItems([FEED]);
    await running.call('POST /api/ai/summary', { id, viewer: 'synthetic-reader' });
    await opened.promise;
    await running.call('POST /api/ai/settings', { mode: 'background' });
    await running.add(2);
    await until(() => running.summaries().some(([title, by]) => title === 'Post 2' && by === 'Claude Code'), 'Feed sorting completes while the summary waits');
    assert.equal(running.summaries().some(([title]) => title === 'Post 1'), false);
  } finally {
    answer.resolve();
  }
  await running.drain();
});


test('Mail uses its personal reserve and can continue today through the production request gate', { timeout: 90_000 }, async (t) => {
  const asked = [];
  const base = aiStandIn(({ prompt }) => {
    const mails = JSON.parse(prompt).mails;
    if (!mails) return { text: '{"items":[]}' };
    asked.push(...mails.map(({ subject }) => subject));
    return { text: JSON.stringify({ items: mails.map(({ n }) => ({ n, rank: 65, lane: 'recent', line: 'A note about the harbour.' })) }) };
  });
  const seeded = {
    ...base,
    start(ctx) {
      const at = ctx.now();
      const day = dayOf(at);
      ctx.store.saveRecords({ ai_state: {
        settings: { usageLevel: { version: 1, ...USAGE_LEVEL_PRESETS.low }, experienceLimit: 0 },
        progress: { sortersChosenAt: { [JSON.stringify(CLAUDE)]: 0 }, firstBacklog: { startedAt: at - 100, doneAt: at - 1, reason: 'sorted' } },
      } });
      for (let n = 0; n < 23; n += 1) ctx.store.aiAttempts.reserve({ id: `fixture-${n}`, day, at, limit: 24, automatic: true });
      return base.start(ctx);
    },
  };
  const app = await startMailPage({ modules: [seeded], withOffice: false, baseModules: ['choices'], home: [
    { from: 'Eli <person@example.test>', subject: 'A question about the harbour', ago: 0.5, text: 'Could you send me the map of the harbour?' },
    { from: 'Bo <another@example.test>', subject: 'An older harbour conversation', ago: 36, text: 'Write back with what you think of the harbour.' },
  ] });
  t.after(app.close);
  const job = async () => (await app.call('items')).modules.mail.sorting.job;
  await app.until(async () => (await job()).state === 'limit');
  assert.deepEqual(asked, ['A question about the harbour']);
  assert.deepEqual([(await job()).sorted, (await job()).pending], [1, 1]);
  await app.call('ai/retry', { scope: 'mail', today: true });
  await app.until(async () => (await job()).state === 'done');
  assert.deepEqual(asked, ['A question about the harbour', 'An older harbour conversation']);
  assert.equal((await job()).sorted, 2);
});

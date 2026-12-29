/**
 * The first backlog after setup: its sorting does not count against the daily automatic total, every real limit still
 * applies, and the order of spending when the total does apply. Synthetic data and stand-in models only.
 */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { AI_ATTEMPTS_TABLE, createAllowance, FIRST_BACKLOG_CEILING, openAttempts } from '../server/modules/ai/attempts.mjs';
import { checkFirstBacklog, FIRST_BACKLOG_QUIET_MS, FIRST_DAY_MS, noteSorter, sortingProgress } from '../server/modules/ai/first-day.mjs';
import { dayOf } from '../server/modules/ai/limits.mjs';
import { headerPill } from '../src/shared/sortingStatus.js';
import { CLAUDE, settle, setUp, T0 } from './server-ai-helpers.mjs';

const MINUTE = 60_000;
const CLI = { account: 'claude', key: 'claude:default', label: 'Claude Code', isCli: true };
const JEV = { account: 'jev', key: 'jev', label: 'Jev', decision: true };
const sorting = (job = 'read') => ({ job, role: 'sorting', origin: 'automatic' });
const review = { job: 'read', role: 'experience', origin: 'automatic' };
const edition = { job: 'brief', role: 'intelligence', origin: 'automatic' };
const missed = { job: 'brief', role: 'intelligence', origin: 'unknown' };

function ledger(t, { limit = 144, preset = 'custom', backlog = true, firstDay = true, waiting = { read: 0, mail: 0 }, at = new Date(2026, 11, 20, 23).getTime() } = {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(AI_ATTEMPTS_TABLE);
  const attempts = openAttempts(db, (work) => work());
  const state = { at, backlog, waiting };
  const allowance = createAllowance({
    attempts, level: () => (preset === 'custom' ? { preset, limit } : { preset, limit: preset === 'off' ? 0 : preset === 'unlimited' ? null : limit }),
    now: () => state.at, dayOf, pace: true, firstDay: () => firstDay,
    firstBacklog: () => state.backlog, waitingFor: (job) => state.waiting[job], sorterFor: () => CLI,
    getExperienceLimit: () => 24,
  });
  return { allowance, attempts, state };
}

test('the first Brief sees an empty sorting queue as pending until the initial Feed checks finish', () => {
  const now = () => T0;
  const sorter = { key: CLI.key };
  let checked = false;
  let mailSettled = true;
  const desk = {
    config: {},
    data: { sortersChosenAt: {} },
    limits: { candidates: () => [sorter] },
    now,
    calls: { firstPass: () => ({ sorted: 0, total: 0, settled: true }) },
    ctxMailFirstPass: () => ({ sorted: 1, total: 1, settled: mailSettled }),
    hasTriedAllFeeds: () => checked,
  };
  const duringChecks = sortingProgress(desk);
  assert.equal(duringChecks.firstDay, true, 'the Brief can ask before the sorting worker registers the sorter');
  assert.equal(duringChecks.settled, false);
  assert.deepEqual(desk.data.firstBacklog, { startedAt: now() });
  checked = true;
  assert.equal(sortingProgress(desk).settled, true);
  mailSettled = false;
  assert.equal(sortingProgress(desk).settled, false);
});

test('first-backlog sorting does not count against the daily total, and the status says so', (t) => {
  const { allowance } = ledger(t, { limit: 144 });
  for (let i = 0; i < 250; i += 1) {
    const slot = allowance.reserve(sorting(i % 3 ? 'read' : 'mail'), CLI);
    assert.equal(slot.ok, true, `request ${i + 1}`);
    assert.equal(slot.firstBacklog, true);
  }
  assert.equal(allowance.usedToday(), 0, 'the daily total is untouched');
  assert.equal(allowance.backlogUsed(), 250);
  assert.equal(allowance.isSpent(CLI, 'read'), false);
  assert.equal(allowance.isPaced(CLI, 'mail'), false);
  assert.equal(allowance.canReserve('fresh', CLI), true);
  assert.deepEqual(allowance.firstBacklogOf(CLI, 'read'), { used: 250, limit: FIRST_BACKLOG_CEILING });
  // Reviews and the Brief still count.
  assert.equal(allowance.reserve(review, CLI).ok, true);
  assert.equal(allowance.reserve(edition, CLI).ok, true);
  assert.equal(allowance.usedToday(), 2);
});

test('the same rule on Low and Standard, and nothing at all with the usage level Off', (t) => {
  for (const limit of [24, 72]) {
    const { allowance } = ledger(t, { limit });
    let ok = 0;
    for (let i = 0; i < 100; i += 1) ok += allowance.reserve(sorting(), CLI).ok ? 1 : 0;
    assert.equal(ok, 100, `limit ${limit}`);
    assert.equal(allowance.usedToday(), 0);
  }
  const off = ledger(t, { preset: 'off' });
  const refused = off.allowance.reserve(sorting(), CLI);
  assert.deepEqual([refused.ok, refused.reason], [false, 'limit']);
  assert.equal(off.allowance.isExempt(CLI, 'read'), false);
  assert.equal(off.allowance.backlogUsed(), 0);
});

test('a fault cannot run away: past the ceiling of 400 the daily total applies again', (t) => {
  const { allowance } = ledger(t, { limit: 24 });
  let ok = 0;
  for (let i = 0; i < 500; i += 1) ok += allowance.reserve(sorting(), CLI).ok ? 1 : 0;
  // 400 kept out of the total, then the first day's total less the editions' reserve of 1.
  assert.equal(allowance.backlogUsed(), FIRST_BACKLOG_CEILING);
  assert.equal(ok, FIRST_BACKLOG_CEILING + 23);
  assert.equal(allowance.isExempt(CLI, 'read'), false);
  assert.equal(allowance.isSpent(CLI, 'read'), true);
  assert.equal(allowance.firstBacklogOf(CLI, 'read'), null);
});

test('after the first backlog the daily total applies as before; a sorter with its own pool is unchanged', (t) => {
  const { allowance, state } = ledger(t, { limit: 24 });
  for (let i = 0; i < 10; i += 1) allowance.reserve(sorting(), CLI);
  state.backlog = false;
  let ok = 0;
  for (let i = 0; i < 40; i += 1) ok += allowance.reserve(sorting(), CLI).ok ? 1 : 0;
  assert.equal(ok, 23, 'the total less the editions\u2019 reserve on the first day');
  assert.equal(allowance.reserve(sorting(), CLI).reason, 'limit');
  const jev = ledger(t, { limit: 24 });
  assert.equal(jev.allowance.reserve(sorting(), JEV).firstBacklog, undefined);
  assert.equal(jev.allowance.poolToday('decision').used, 1);
});

test('order of spending under a daily total: reviews and the missed pass leave what sorting needs and the editions\u2019 reserve', (t) => {
  // Low: 24 a day, 40 Feed items and 12 mails wait (5 + 2 requests), the editions keep 1.
  const { allowance, state } = ledger(t, { limit: 24, backlog: false, waiting: { read: 40, mail: 12 } });
  let reviews = 0;
  for (let i = 0; i < 30; i += 1) reviews += allowance.reserve(review, CLI).ok ? 1 : 0;
  assert.equal(reviews, 24 - 8, 'reviews stop with 7 for sorting and 1 for editions left');
  const kept = allowance.reserve(missed, CLI);
  assert.deepEqual([kept.ok, kept.reason, kept.kept], [false, 'limit', true]);
  let sorted = 0;
  for (let i = 0; i < 7; i += 1) sorted += allowance.reserve(sorting(i < 5 ? 'read' : 'mail'), CLI).ok ? 1 : 0;
  assert.equal(sorted, 7, 'sorting gets its share');
  assert.equal(allowance.reserve(edition, CLI).ok, true, 'and the scheduled edition its place');
  // Once nothing waits, the missed pass may use what is left; here nothing is.
  state.waiting = { read: 0, mail: 0 };
  assert.equal(allowance.reserve(missed, CLI).ok, false);
});

test('during the first backlog reviews are not held back for sorting, which does not use the total', (t) => {
  const { allowance } = ledger(t, { limit: 24, waiting: { read: 400, mail: 100 } });
  let reviews = 0;
  for (let i = 0; i < 30; i += 1) reviews += allowance.reserve(review, CLI).ok ? 1 : 0;
  assert.equal(reviews, 23, 'up to the editions\u2019 reserve');
});

test('the first backlog ends when nothing has waited for five minutes, at the ceiling, or a day after setup', () => {
  const at0 = new Date(2026, 11, 20, 23).getTime();
  const clock = { at: at0 };
  const desk = (backlog) => ({ data: { firstBacklog: backlog }, now: () => clock.at });
  const one = desk({ startedAt: at0 });
  assert.equal(checkFirstBacklog(one, { feedWaiting: 0, mailWaiting: 0, hasLooked: true, triedAll: false }), true, 'sources not checked yet');
  assert.equal(checkFirstBacklog(one, { feedWaiting: 300, mailWaiting: 20, hasLooked: true, triedAll: true }), true);
  clock.at += 30 * MINUTE;
  assert.equal(checkFirstBacklog(one, { feedWaiting: 0, mailWaiting: 0, hasLooked: true, triedAll: true }), true, 'quiet begins');
  clock.at += 2 * MINUTE;
  assert.equal(checkFirstBacklog(one, { feedWaiting: 8, mailWaiting: 0, hasLooked: true, triedAll: true }), true, 'a late source breaks the quiet');
  clock.at += MINUTE;
  assert.equal(checkFirstBacklog(one, { feedWaiting: 0, mailWaiting: 0, hasLooked: true, triedAll: true }), true);
  clock.at += FIRST_BACKLOG_QUIET_MS;
  assert.equal(checkFirstBacklog(one, { feedWaiting: 0, mailWaiting: 0, hasLooked: true, triedAll: true }), false);
  assert.deepEqual([one.data.firstBacklog.reason, one.data.firstBacklog.doneAt], ['sorted', clock.at]);
  assert.equal(checkFirstBacklog(one, { feedWaiting: 50 }), false, 'it never begins again');

  clock.at = at0;
  const two = desk({ startedAt: at0 });
  assert.equal(checkFirstBacklog(two, { feedWaiting: 9, ceilingReached: true }), false);
  assert.equal(two.data.firstBacklog.reason, 'ceiling');
  const three = desk({ startedAt: at0 });
  clock.at = at0 + FIRST_DAY_MS;
  assert.equal(checkFirstBacklog(three, { feedWaiting: 9 }), false);
  assert.equal(three.data.firstBacklog.reason, 'time');
});

test('only the first sorter of a new profile has a first backlog', () => {
  const desk = (data, key = 'claude:default') => ({ data, now: () => 5, config: { isSettingUp: false }, limits: { candidates: () => [{ key }] } });
  const fresh = desk({ sortersChosenAt: {} });
  noteSorter(fresh);
  assert.deepEqual(fresh.data.firstBacklog, { startedAt: 5 });
  const older = desk({ results: { a: {} } });
  noteSorter(older, { isFirstStart: true });
  assert.equal(older.data.firstBacklog, undefined, 'an install with saved AI state');
  const changed = desk({ sortersChosenAt: { 'codex:default': 3 } });
  noteSorter(changed);
  assert.equal(changed.data.firstBacklog, undefined, 'a later change of sorter');
});

/** Like `until`, with room for a long backlog. */
async function until(check, what = 'condition', ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out: ${what}`);
}

test('a first backlog of 200 items on a daily total of 6 is sorted whole, shown as sorting, then the total applies', { timeout: 120_000 }, async (t) => {
  const env = await setUp(t, { config: { ai: CLAUDE } });
  const running = await env.start();
  await running.call('POST /api/ai/settings', { usageLevel: { preset: 'custom', limit: 6 } });
  const states = new Set();
  const pills = new Set();
  // A new feed starts with its latest 25 entries; later fetches add everything.
  await running.add(1);
  await running.add(...Array.from({ length: 199 }, (_, i) => i + 2));
  await until(() => {
    const now = running.status({ name: 'person' });
    const feed = now.sortingJobs.feed;
    states.add(feed.state);
    if (now.state === 'limit') states.add('top-level limit');
    const pill = headerPill({ ai: now }, { now: env.clock.at });
    if (pill) pills.add(pill.text.replace(/\d[\d,]*/g, 'n'));
    return feed.state === 'done';
  }, 'the backlog');
  await running.drain();
  const status = running.status({ name: 'person' });
  const feed = status.sortingJobs.feed;
  assert.deepEqual([feed.sorted, feed.pending], [200, 0]);
  assert.ok(!states.has('limit') && !states.has('held') && !states.has('top-level limit'), `never paused: ${[...states]}`);
  assert.ok([...pills].every((text) => /^Sorting( waits)?( ·|$)/.test(text)), `the pill says sorting, or that it waits: ${[...pills]}`);
  const sortingRequests = env.asked.filter(({ isLabels, titles }) => !isLabels && titles).length;
  assert.ok(sortingRequests >= 200 / 30, `${sortingRequests} sorting requests`);
  assert.ok(status.agentSortingUsed <= 6, `sorting left the daily total alone (${status.agentSortingUsed})`);

  // Five quiet minutes end the backlog; then new arrivals count in the total of 6 (less the editions' reserve of 1).
  assert.ok(running.status({ name: 'person' }).sortingJobs.feed.allowance.firstBacklog, 'still the first backlog');
  env.clock.at += 2000;
  running.status({ name: 'person' });
  env.clock.at += FIRST_BACKLOG_QUIET_MS + MINUTE;
  assert.equal(running.status({ name: 'person' }).sortingJobs.feed.allowance.firstBacklog, undefined, 'the first backlog is over');
  const before = (await running.call('GET /api/ai/choices')).daily.used;
  for (let round = 0; round < 8; round += 1) {
    await running.add(1000 + round);
    env.clock.at += 2000;
    await settle(60);
    await running.drain();
  }
  const after = (await running.call('GET /api/ai/choices')).daily.used;
  assert.ok(after > before, 'sorting counts again after the first backlog');
  assert.ok(after <= 6);
});

test('the plan-share pause still holds sorting during the first backlog', { timeout: 60_000 }, async (t) => {
  const env = await setUp(t, { config: { ai: CLAUDE }, options: { readClaude: async () => [{ name: 'week', used: 0.8, resetsAt: T0 + 3_600_000 }] } });
  const running = await env.start();
  await running.call('POST /api/ai/settings', { usageLevel: { preset: 'high' } });
  await running.add(1, 2, 3);
  await until(() => running.status().state === 'paused', 'the plan-share pause');
  await settle(200);
  const status = running.status({ name: 'person' });
  assert.equal(env.asked.length, 0, 'nothing was sent');
  assert.equal(status.sortingJobs.feed.allowance.firstBacklog.used, 0, 'while the first backlog goes on');
  assert.deepEqual([status.sortingJobs.feed.state, status.sortingJobs.feed.reason], ['held', 'usage_pause']);
});

test('the Mail job, which asks for its sorter, can be read while the first backlog is checked', { timeout: 60_000 }, async (t) => {
  const holder = {};
  const env = await setUp(t, { config: { ai: CLAUDE }, context: { mailSortingJob: () => ({ pending: holder.running?.sorterFor('mail')?.firstBacklog ? 3 : 0 }) } });
  const running = await env.start();
  holder.running = running;
  await running.call('POST /api/ai/settings', { usageLevel: { preset: 'high' } });
  env.clock.at += 2000;
  const sorter = running.sorterFor('mail');
  assert.deepEqual(sorter.firstBacklog, { used: 0, limit: FIRST_BACKLOG_CEILING });
  assert.equal(running.status({ name: 'person' }).sortingJobs.feed.allowance.firstBacklog.limit, FIRST_BACKLOG_CEILING);
});

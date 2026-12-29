/**
 * Usage Run 10 — daily comparison bands, Brief states, one shared counter across web/Mac/phone,
 * midnight reset, and end-to-end privacy + exhaustion checks. Synthetic fixtures only.
 */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { AI_ATTEMPTS_TABLE, createAllowance, openAttempts } from '../server/modules/ai/attempts.mjs';
import { dayOf } from '../server/modules/ai/limits.mjs';
import {
  BANDS,
  HIGH_SHARE,
  LOW_SHARE,
  bandOf,
  compareDailyUsage,
} from '../server/modules/ai/usage-10/comparison.mjs';
import {
  BOTH_ROLES_WITHOUT_AI_TOKEN,
  DAILY_LIMIT_TOKEN,
  USAGE_COUNTS_TOKEN,
  createBriefState,
  roleSetupAgainToken,
  roleWarningToken,
} from '../server/modules/ai/usage-10/brief-state.mjs';
import { createSharedUsageCounter } from '../server/modules/ai/usage-10/counter-contract.mjs';
import { CLAUDE, FEED, ok, setUp, T0, until } from './server-ai-helpers.mjs';

const FIXED_NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

const CONFIG = Object.freeze({
  origin: 'automatic',
  role: 'sorting',
  job: 'read',
  provider: 'claude',
  model: 'haiku',
  scope: 'brief',
  settingsVersion: 'v1',
});

const counts = (tokensReported, extra = {}) => ({
  automaticRequests: 24,
  limit: 24,
  tokensReported,
  unreportedRequests: 0,
  ...extra,
});

const day = (number, tokensReported, { hourlyTokens, complete = true, missing = false, config = CONFIG, counts: dayCounts } = {}) => ({
  day: `2026-12-${String(number).padStart(2, '0')}`,
  config,
  complete,
  missing,
  counts: dayCounts || counts(tokensReported),
  hourlyTokens: hourlyTokens || Array.from({ length: 24 }, () => Math.floor(tokensReported / 24)),
});

const baselineOf = (tokens) => Array.from({ length: 7 }, (_, index) => day(9 + index, tokens));

// ---- 1. Daily comparison bands ---------------------------------------------------------------

test('comparison: a completed day is Low, Normal or High against the preceding 7 complete days', () => {
  assert.deepEqual(BANDS, ['Low', 'Normal', 'High']);
  assert.equal(LOW_SHARE, 0.75);
  assert.equal(HIGH_SHARE, 1.25);
  assert.equal(bandOf(0.749), 'Low');
  assert.equal(bandOf(0.75), 'Normal');
  assert.equal(bandOf(1), 'Normal');
  assert.equal(bandOf(1.25), 'Normal');
  assert.equal(bandOf(1.251), 'High');
  assert.equal(bandOf(Number.NaN), null);

  const baselineDays = baselineOf(1000);
  assert.equal(compareDailyUsage({ today: day(16, 700), baselineDays }).band, 'Low');
  assert.equal(compareDailyUsage({ today: day(16, 750), baselineDays }).band, 'Normal');
  assert.equal(compareDailyUsage({ today: day(16, 1250), baselineDays }).band, 'Normal');
  assert.equal(compareDailyUsage({ today: day(16, 1251), baselineDays }).band, 'High');
});

test('comparison: a partial today compares the same elapsed hours using hourly totals', () => {
  const baselineHours = Array.from({ length: 24 }, (_, hour) => (hour < 4 ? 100 : 0));
  const baselineDays = baselineOf(400).map((one) => ({ ...one, hourlyTokens: baselineHours }));

  const todayHours = (total) => Array.from({ length: 24 }, (_, hour) => (hour < 4 ? Math.floor(total / 4) : 0));
  const partial = (total) => day(16, total, { complete: false, hourlyTokens: todayHours(total) });

  assert.equal(compareDailyUsage({ today: partial(280), baselineDays, elapsedHours: 4 }).band, 'Low');
  assert.equal(compareDailyUsage({ today: partial(300), baselineDays, elapsedHours: 4 }).band, 'Normal');
  assert.equal(compareDailyUsage({ today: partial(500), baselineDays, elapsedHours: 4 }).band, 'Normal');
  assert.equal(compareDailyUsage({ today: partial(504), baselineDays, elapsedHours: 4 }).band, 'High');
});

test('comparison: counts alone for insufficient history, missing data, zero baseline, and no elapsed hours', () => {
  assert.deepEqual(compareDailyUsage({ today: day(16, 700), baselineDays: baselineOf(1000).slice(0, 6) }), {
    mode: 'counts', reason: 'insufficient-history', counts: counts(700),
  });

  assert.deepEqual(compareDailyUsage({ today: day(16, 700), baselineDays: baselineOf(0) }), {
    mode: 'counts', reason: 'zero-baseline', counts: counts(700),
  });

  assert.deepEqual(compareDailyUsage({
    today: day(16, 700),
    baselineDays: baselineOf(1000).map((one, index) => (index === 3 ? { ...one, missing: true } : one)),
  }), { mode: 'counts', reason: 'missing-data', counts: counts(700) });

  assert.deepEqual(compareDailyUsage({ today: day(16, 700, { complete: false }), baselineDays: baselineOf(1000), elapsedHours: 0 }), {
    mode: 'counts', reason: 'elapsed-hours-zero', counts: counts(700),
  });
});

test('comparison: only days with the same configuration form the baseline', () => {
  const matching = baselineOf(1000);
  const otherConfig = day(20, 90_000, { config: { ...CONFIG, provider: 'codex' } });
  // The three non-matching days must not shift the mean away from 1000.
  const baselineDays = [day(8, 999), ...matching, otherConfig, day(21, 80_000, { config: { ...CONFIG, role: 'intelligence' } })];
  const result = compareDailyUsage({ today: day(16, 700), baselineDays });
  assert.equal(result.mode, 'band');
  assert.equal(result.band, 'Low');
  assert.equal(result.baselineMean, 1000);
});

// ---- 2. Brief states -------------------------------------------------------------------------

test('brief state: daily limit line appears once and is cleared on renewed capacity', () => {
  const state = createBriefState({ now: () => FIXED_NOW, dayOf: () => '2026-12-16' });
  assert.equal(state.dailyLimitLineVisible(), false);

  state.recordDailyLimitHit();
  state.recordDailyLimitHit();
  assert.equal(state.dailyLimitLineVisible(), true);
  assert.deepEqual(state.visibleTokens(), [DAILY_LIMIT_TOKEN]);
  assert.equal(state.withoutAiIndicatorVisible(), false);

  state.recordCapacityRenewed();
  assert.equal(state.dailyLimitLineVisible(), false);
  assert.deepEqual(state.visibleTokens(), []);
});

test('brief state: midnight clears the daily limit line without manual renewal', () => {
  const clock = { at: Date.UTC(2026, 11, 16, 23, 59, 0) };
  const state = createBriefState({ now: () => clock.at, dayOf });
  state.recordDailyLimitHit();
  assert.equal(state.dailyLimitLineVisible(), true);

  clock.at = Date.UTC(2026, 11, 17, 0, 1, 0);
  assert.equal(state.dailyLimitLineVisible(), false);
  assert.deepEqual(state.visibleTokens(), []);
});

test('brief state: per-role outage and exhaustion are distinct from the daily limit', () => {
  const state = createBriefState({ now: () => FIXED_NOW, dayOf: () => '2026-12-16' });
  state.setRoleFailure('sorting', 'outage');

  const tokens = state.visibleTokens();
  assert.ok(tokens.includes(roleWarningToken('sorting', 'outage')));
  assert.ok(tokens.includes(roleSetupAgainToken('sorting')));
  assert.ok(!tokens.includes(DAILY_LIMIT_TOKEN));
  assert.ok(!tokens.includes(BOTH_ROLES_WITHOUT_AI_TOKEN));
  assert.equal(state.withoutAiIndicatorVisible(), false);

  state.setRoleFailure('intelligence', 'exhaustion');
  const bothDown = state.visibleTokens();
  assert.ok(bothDown.includes(BOTH_ROLES_WITHOUT_AI_TOKEN));
  assert.ok(bothDown.includes(roleWarningToken('intelligence', 'exhaustion')));
  assert.ok(bothDown.includes(roleSetupAgainToken('intelligence')));
  assert.equal(state.withoutAiIndicatorVisible(), true);

  const withCounts = state.visibleTokens({ withCounts: true });
  assert.ok(withCounts.includes(USAGE_COUNTS_TOKEN));

  state.recordDailyLimitHit();
  const combined = state.visibleTokens();
  assert.ok(combined.includes(DAILY_LIMIT_TOKEN), 'daily limit still has its own line');
  assert.ok(combined.includes(roleWarningToken('sorting', 'outage')), 'role failure keeps its own line');
});

// ---- 3. One counter shared by web, Mac and phone -------------------------------------------------

function openCounterAttempts() {
  const db = new DatabaseSync(':memory:');
  db.exec(AI_ATTEMPTS_TABLE);
  const attempts = openAttempts(db, (work) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw err;
    }
  });
  return { db, attempts };
}

test('paced allowance saves capacity for later arrivals and restarts with the same ledger', () => {
  const { db, attempts } = openCounterAttempts();
  try {
    let at = new Date(2026, 11, 16).getTime();
    let level = { preset: 'custom', limit: 4 };
    const makeAllowance = () => createAllowance({ attempts, level: () => level, now: () => at, pace: true });
    let allowance = makeAllowance();
    assert.equal(allowance.reserve({ origin: 'automatic', job: 'read' }).ok, true);
    allowance = makeAllowance();
    assert.equal(allowance.reserve({ origin: 'automatic', job: 'mail' }).reason, 'pace');
    assert.equal(allowance.reserve({ origin: 'direct-person' }).ok, true);
    at = new Date(2026, 11, 16, 23).getTime();
    for (let i = 0; i < 3; i += 1) {
      assert.equal(allowance.reserve({ origin: 'automatic' }).ok, true);
    }
    assert.equal(allowance.reserve({ origin: 'automatic' }).reason, 'limit');
    at = new Date(2026, 11, 17).getTime();
    assert.equal(allowance.usedToday(), 0);
    level = { preset: 'off', limit: 0 };
    assert.equal(allowance.reserve({ origin: 'automatic' }).ok, false);
    level = { preset: 'unlimited', limit: null };
    assert.equal(allowance.reserve({ origin: 'automatic' }).ok, true);
    assert.equal(allowance.reserve({ origin: 'automatic' }).ok, true);
  } finally {
    db.close();
  }
});

test('counter contract: web, Mac and phone reserve from the same durable counter', () => {
  const { db, attempts } = openCounterAttempts();
  try {
    const clock = { at: FIXED_NOW };
    let sequence = 0;
    const counter = createSharedUsageCounter({
      attempts,
      level: () => ({ version: 1, preset: 'standard', limit: 24 }),
      now: () => clock.at,
      newId: () => `usage-10-${String(++sequence).padStart(3, '0')}`,
    });

    assert.deepEqual(counter.surfaces, ['web', 'mac', 'phone']);
    for (const surface of ['web', 'mac', 'phone']) {
      assert.equal(counter.reserve(surface, { origin: 'automatic', share: 'fresh' }).ok, true, `${surface} reservation succeeds`);
    }
    assert.equal(counter.usedToday(), 3);
    assert.equal(counter.remainingToday(), 21);
    assert.equal(counter.day(), '2026-12-16');
    assert.throws(() => counter.reserve('watch', {}), /Unknown Counterphase surface/);
  } finally {
    db.close();
  }
});

test('counter contract: exhaustion denies the next reservation and midnight resets capacity', () => {
  const { db, attempts } = openCounterAttempts();
  try {
    const clock = { at: Date.UTC(2026, 11, 16, 23, 58, 0) };
    let sequence = 0;
    const counter = createSharedUsageCounter({
      attempts,
      level: () => ({ version: 1, preset: 'custom', limit: 2 }),
      now: () => clock.at,
      newId: () => `usage-10-${String(++sequence).padStart(3, '0')}`,
    });

    assert.equal(counter.reserve('web', { origin: 'automatic', share: 'fresh' }).ok, true);
    assert.equal(counter.reserve('mac', { origin: 'automatic', share: 'fresh' }).ok, true);
    assert.equal(counter.remainingToday(), 0);

    const denied = counter.reserve('phone', { origin: 'automatic', share: 'fresh' });
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, 'limit');

    clock.at = Date.UTC(2026, 11, 17, 0, 1, 0);
    assert.equal(counter.day(), '2026-12-17');
    assert.equal(counter.usedToday(), 0);
    assert.equal(counter.remainingToday(), 2);
    assert.equal(counter.reserve('phone', { origin: 'automatic', share: 'fresh' }).ok, true);
    assert.equal(counter.usedToday(), 1);
  } finally {
    db.close();
  }
});

// ---- 4. End-to-end privacy + exhaustion ---------------------------------------------------------

test('end-to-end privacy: a private synthetic item is never sent to the model', async (t) => {
  const PRIVATE_MARKER = 'PRIV_MARKER_USAGE_10_7f3a';
  const { start, store, asked } = await setUp(t, {
    config: { ai: CLAUDE, mode: 'background', usageLevel: { version: 1, preset: 'standard', limit: 24 } },
    replies: { claude: ({ prompt }) => ({
      text: JSON.stringify({ items: JSON.parse(prompt).items.map(({ n, text }) => ({ n, importance: 50, summary: text })) }),
    }) },
  });

  await store.recordFetch(FEED.url, [
    { guid: 'usage-10-priv', url: 'https://x.example/usage-10-priv', title: `${PRIVATE_MARKER} secret draft`, author: '', excerpt: '', body: 'Synthetic private body.', publishedAt: T0 - 60_000 },
    { guid: 'usage-10-public', url: 'https://x.example/usage-10-public', title: 'Public run 10 piece', author: '', excerpt: '', body: 'Synthetic public body.', publishedAt: T0 - 120_000 },
  ], ok);

  const items = store.listItems([FEED]);
  const privateItem = items.find((item) => item.title.includes(PRIVATE_MARKER));
  assert.ok(privateItem, 'private synthetic item exists');
  await store.choose([['mark', privateItem.id, { private: true }]]);

  const running = await start();
  await running.call('POST /api/ai/front-page', { section: 'feed', reason: 'new', seen: [] });

  // Let the entire sorting round finish before teardown. setUp registers
  // stop() first, so this final check also sees calls completed during shutdown.
  t.after(() => {
    const sentTitles = asked.flatMap((one) => one.titles);
    assert.ok(sentTitles.includes('Public run 10 piece'), 'public synthetic item was sent');
    assert.ok(!sentTitles.some((title) => title.includes(PRIVATE_MARKER)), 'private marker never reached the model');
  });
  await until(() => running.summaries().some(([title]) => title === 'Public run 10 piece'));
  await running.drain();
});

test('Feed pacing leaves room for Mail and scheduled Briefs within the daily cap', () => {
  const { db, attempts } = openCounterAttempts();
  try {
    const allowance = createAllowance({ attempts, level: () => ({ limit: 24 }), now: () => new Date(2026, 11, 16).getTime(), pace: true });
    const run = job => allowance.reserve({ origin: 'automatic', job });
    for (let i = 0; i < 6; i++) assert.ok(run('read').ok);
    assert.equal(run('read').reason, 'pace');
    assert.ok(run('mail').ok);
    assert.ok(run('mail').ok);
    assert.equal(run('mail').reason, 'pace');
    for (let i = 8; i < 24; i++) assert.ok(run('brief').ok);
    assert.equal(run('brief').reason, 'limit');
  } finally {
    db.close();
  }
});

test('a scheduled edition can use remaining backlog capacity exactly once per slot charged', () => {
  const { db, attempts } = openCounterAttempts();
  try {
    const allowance = createAllowance({ attempts, level: () => ({ limit: 4 }), hasBacklog: () => true });
    const run = job => allowance.reserve({ job, origin: 'automatic' });
    for (let i = 0; i < 3; i++) assert.ok(run('read').ok);
    assert.equal(run('mail').reason, 'limit');
    assert.ok(run('brief').ok);
    assert.equal(allowance.canReserve('catchUp'), false);
    assert.equal(run('brief').reason, 'limit');
  } finally {
    db.close();
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  BudgetError,
  createBudget,
  estimateMonthlyCost,
  normaliseBudgetState,
} from '../server/modules/x/budget.mjs';

test('monthly estimate scales with people batches and topics at twice a day', () => {
  const empty = estimateMonthlyCost({ peopleCount: 0, topicCount: 0 });
  assert.equal(empty.perMonthUsd, 0);
  assert.equal(empty.runsPerDay, 0);

  const oneBatch = estimateMonthlyCost({ peopleCount: 12, topicCount: 1 });
  assert.equal(oneBatch.batches, 1);
  assert.equal(oneBatch.topics, 1);
  assert.equal(oneBatch.runsPerDay, 4);
  assert.equal(oneBatch.perCycleUsd, 0.35);
  assert.equal(oneBatch.perMonthUsd, 21);

  const recent = estimateMonthlyCost({ peopleCount: 20, topicCount: 0, recentCosts: [0.10, 0.14] });
  assert.equal(recent.isFromRecent, true);
  assert.equal(recent.perCycleUsd, 0.12);
  assert.equal(recent.perMonthUsd, 7.2);
});

test('warning triggers at 80% and stops cleanly at 100%', async () => {
  let nowMs = Date.parse('2026-12-14T10:00:00Z');
  const state = normaliseBudgetState({ limitUsd: 1 }, nowMs);
  const budget = createBudget({ state, save: async () => {}, now: () => nowMs });

  assert.equal(budget.status().isWarning, false);
  assert.equal(budget.status().isStopped, false);

  // 3 runs of $0.20 = $0.60 (60%) -> no warning
  for (let i = 0; i < 3; i += 1) {
    const slot = await budget.reserve('people');
    await slot.settle({ actualCostUsd: 0.20 });
  }
  assert.equal(budget.status().spentUsd, 0.60);
  assert.equal(budget.status().isWarning, false);

  // 4th run -> $0.80 (80%) -> warning on, not stopped
  const fourth = await budget.reserve('people');
  await fourth.settle({ actualCostUsd: 0.20 });
  assert.equal(budget.status().spentUsd, 0.80);
  assert.equal(budget.status().isWarning, true);
  assert.equal(budget.status().isStopped, false);

  // 5th run -> $1.00 (100%) -> stopped
  const fifth = await budget.reserve('people');
  await fifth.settle({ actualCostUsd: 0.20 });
  assert.equal(budget.status().spentUsd, 1.00);
  assert.equal(budget.status().isStopped, true);
  assert.equal(budget.status().isWarning, false);

  // 6th run is rejected
  await assert.rejects(() => budget.reserve('people'), (err) => err instanceof BudgetError && err.kind === 'limit');
});

test('limit holds across a restart (persisted before send)', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-x-budget-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'x-budget.json');
  const nowMs = Date.parse('2026-12-14T10:00:00Z');

  const load = async () => {
    try {
      return normaliseBudgetState(JSON.parse(await fs.readFile(file, 'utf8')), nowMs);
    } catch {
      return normaliseBudgetState({ limitUsd: 1 }, nowMs);
    }
  };
  const makeSave = (state) => async () => fs.writeFile(file, JSON.stringify(state), 'utf8');

  // Instance 1 reserves 5 runs ($1.00) and crashes before settling the last one
  const state1 = await load();
  const budget1 = createBudget({ state: state1, save: makeSave(state1), now: () => nowMs });
  for (let i = 0; i < 4; i += 1) {
    const slot = await budget1.reserve('people');
    await slot.settle({ actualCostUsd: 0.20 });
  }
  await budget1.reserve('people'); // intentionally unsettled ("crash")

  // Instance 2 restarts from disk: limit still holds!
  const state2 = await load();
  const budget2 = createBudget({ state: state2, save: makeSave(state2), now: () => nowMs });
  assert.equal(budget2.status().spentUsd, 1.00);
  assert.equal(budget2.status().isStopped, true);
  await assert.rejects(() => budget2.reserve('people'), (err) => err instanceof BudgetError && err.kind === 'limit');
});

test('two concurrent requests cannot both pass when only one fits', async () => {
  const nowMs = Date.parse('2026-12-14T10:00:00Z');
  const state = normaliseBudgetState({ limitUsd: 1, month: '2026-12', spentUsd: 0.80, runs: 4 }, nowMs);
  const save = async () => new Promise((r) => setTimeout(r, 15));
  const budget = createBudget({ state, save, now: () => nowMs });

  const results = await Promise.allSettled([
    budget.reserve('people'),
    budget.reserve('people'),
  ]);
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason instanceof BudgetError);
  assert.equal(budget.status().spentUsd, 1.00);
});

test('answer naming no cost keeps the estimate, never zero', async () => {
  const nowMs = Date.parse('2026-12-14T10:00:00Z');
  const state = normaliseBudgetState({ limitUsd: 1 }, nowMs);
  const budget = createBudget({ state, save: async () => {}, now: () => nowMs });

  const slot1 = await budget.reserve('people');
  await slot1.settle({ actualCostUsd: null });
  assert.equal(budget.status().spentUsd, 0.20);
  assert.equal(budget.status().estimatedRuns, 1);
  assert.equal(budget.status().reportedRuns, 0);

  const slot2 = await budget.reserve('topic');
  await slot2.settle({ actualCostUsd: 0 }); // The limit retains its estimate even when xAI reports zero.
  assert.equal(budget.status().spentUsd, 0.35);
  assert.equal(budget.status().estimatedRuns, 2);

  // Free failure (e.g. 401 before billing) does release the reservation
  const slot3 = await budget.reserve('people');
  await slot3.settle({ free: true });
  assert.equal(budget.status().spentUsd, 0.35);
  assert.equal(budget.status().runs, 2);
  assert.equal(budget.status().reportedRuns, 1);
  assert.equal(budget.status().reportedUsd, 0);
});

test('budget resets cleanly on the 1st of the next month', async () => {
  let nowMs = Date.parse('2026-12-31T23:59:00Z');
  const state = normaliseBudgetState({ limitUsd: 1, month: '2026-12', spentUsd: 1.00, runs: 5 }, nowMs);
  const budget = createBudget({ state, save: async () => {}, now: () => nowMs });
  assert.equal(budget.status().isStopped, true);

  nowMs = Date.parse('2027-01-01T00:00:01Z');
  assert.equal(budget.status().month, '2027-01');
  assert.equal(budget.status().spentUsd, 0);
  assert.equal(budget.status().isStopped, false);
  const slot = await budget.reserve('people');
  await slot.settle({ actualCostUsd: 0.18 });
  assert.equal(budget.status().spentUsd, 0.18);
});

test('a clock that is wrong for a while gives no second limit, and a dear look-up is expected again', async () => {
  let at = Date.parse('2026-12-31T23:59:00Z');
  const state = normaliseBudgetState({ limitUsd: 1 }, at);
  const open = () => createBudget({ state, save: async () => {}, now: () => at });
  const budget = open();
  const slot = await budget.reserve('people');
  at = Date.parse('2027-01-02T00:00:00Z');
  assert.equal(budget.status().spentUsd, 0, 'a new month');
  await slot.settle({ actualCostUsd: 0.9 });
  assert.equal(budget.status().spentUsd, 0, 'it belongs to the month in which it was sent');
  assert.equal(budget.status().reportedRuns, 0);
  at = Date.parse('2026-12-31T23:59:30Z');
  assert.equal(budget.status().spentUsd, 0.9);
  const restored = normaliseBudgetState(JSON.parse(JSON.stringify(state)), at);
  assert.equal(restored.spentUsd, 0.9, 'also after a restart');
  assert.equal(restored.reportedUsd, 0.9);
  assert.equal(restored.reportedRuns, 1);
  assert.equal(budget.canAfford('topic'), false);
  at = Date.parse('2027-01-02T00:00:00Z');
  await (await budget.reserve('topic')).settle();
  assert.equal(budget.canAfford('topic'), false, 'the last one cost 0.90, so 0.10 is not enough');
});

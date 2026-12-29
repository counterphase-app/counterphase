import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';

import { AI_ATTEMPTS_TABLE, createAllowance, openAttempts } from '../server/modules/ai/attempts.mjs';
import { dayOf } from '../server/modules/ai/limits.mjs';
import { PRESETS } from '../server/modules/ai/usage-level.mjs';

function inOne(db) {
  return (work) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw err;
    }
  };
}

function openTestDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(AI_ATTEMPTS_TABLE);
  return db;
}

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-ai-attempts-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('presets: custom limit 3 refuses 4th, off (0) refuses 1st, unlimited allows 100 and counts them', async () => {
  await withTempDir(async (dir) => {
    const db = openTestDb(path.join(dir, 'presets.db'));
    try {
      const attempts = openAttempts(db, inOne(db));
      const fixedNow = new Date(2026, 11, 16, 10, 0, 0).getTime();
      const today = dayOf(fixedNow);

      // Off (0) refuses the very first automatic request
      let current = { preset: 'off', limit: PRESETS.off };
      const allowance = createAllowance({ attempts, level: () => current, now: () => fixedNow, dayOf });
      const offRes = allowance.reserve({ job: 'read', role: 'sorting', origin: 'automatic' });
      assert.equal(offRes.ok, false);
      assert.equal(offRes.reason, 'limit');
      assert.equal(offRes.used, 0);
      assert.equal(offRes.limit, 0);
      assert.deepEqual(attempts.usedOn(today), { automatic: 0, direct: 0 });

      // Limit 3 allows 3 automatic requests and refuses the 4th
      current = { preset: 'custom', limit: 3 };
      for (let i = 1; i <= 3; i += 1) {
        const res = allowance.reserve({ job: 'read', role: 'sorting', origin: 'automatic' });
        assert.equal(res.ok, true);
        assert.equal(res.used, i);
        assert.equal(res.limit, 3);
      }
      const fourth = allowance.reserve({ job: 'read', role: 'sorting', origin: 'automatic' });
      assert.equal(fourth.ok, false);
      assert.equal(fourth.reason, 'limit');
      assert.equal(fourth.used, 3);
      assert.equal(fourth.limit, 3);
      assert.deepEqual(attempts.usedOn(today), { automatic: 3, direct: 0 });

      // Unlimited allows 100 additional requests (and counts them all)
      const nextDayNow = new Date(2026, 11, 17, 10, 0, 0).getTime();
      const nextDay = dayOf(nextDayNow);
      current = { preset: 'unlimited', limit: PRESETS.unlimited };
      const unlimitedAllowance = createAllowance({ attempts, level: () => current, now: () => nextDayNow, dayOf });
      for (let i = 1; i <= 100; i += 1) {
        const res = unlimitedAllowance.reserve({ job: 'mail', role: 'sorting', origin: 'automatic' });
        assert.equal(res.ok, true);
        assert.equal(res.used, i);
        assert.equal(res.limit, null);
      }
      assert.deepEqual(attempts.usedOn(nextDay), { automatic: 100, direct: 0 });
    } finally {
      db.close();
    }
  });
});

test('direct requests are never refused and do not consume automatic slots', async () => {
  await withTempDir(async (dir) => {
    const db = openTestDb(path.join(dir, 'direct.db'));
    try {
      const attempts = openAttempts(db, inOne(db));
      const fixedNow = new Date(2026, 11, 16, 11, 0, 0).getTime();
      const today = dayOf(fixedNow);

      // Even under Off (limit 0), direct-person requests succeed
      const offAllowance = createAllowance({
        attempts,
        level: () => ({ preset: 'off', limit: 0 }),
        now: () => fixedNow,
        dayOf,
      });
      const d1 = offAllowance.reserve({ job: 'ask', role: 'intelligence', origin: 'direct-person' });
      const d2 = offAllowance.reserve({ job: 'search', role: 'intelligence', origin: 'direct-person' });
      assert.equal(d1.ok, true);
      assert.equal(d1.used, 0);
      assert.equal(d2.ok, true);
      assert.equal(d2.used, 0);
      assert.deepEqual(attempts.usedOn(today), { automatic: 0, direct: 2 });

      // With limit 1, automatic still gets its full slot after direct requests
      const oneAllowance = createAllowance({
        attempts,
        level: () => ({ preset: 'custom', limit: 1 }),
        now: () => fixedNow,
        dayOf,
      });
      const auto1 = oneAllowance.reserve({ job: 'read', role: 'sorting', origin: 'automatic' });
      assert.equal(auto1.ok, true);
      assert.equal(auto1.used, 1);

      // Automatic limit is full, yet direct request is still allowed
      const d3 = oneAllowance.reserve({ job: 'ask', role: 'intelligence', origin: 'direct-person' });
      assert.equal(d3.ok, true);
      assert.equal(d3.used, 1);
      assert.deepEqual(attempts.usedOn(today), { automatic: 1, direct: 3 });

      const auto2 = oneAllowance.reserve({ job: 'read', role: 'sorting', origin: 'automatic' });
      assert.equal(auto2.ok, false);
      assert.equal(auto2.reason, 'limit');
    } finally {
      db.close();
    }
  });
});

test('agent and unknown origins count as automatic', async () => {
  await withTempDir(async (dir) => {
    const db = openTestDb(path.join(dir, 'origins.db'));
    try {
      const attempts = openAttempts(db, inOne(db));
      const fixedNow = new Date(2026, 11, 16, 12, 0, 0).getTime();
      const today = dayOf(fixedNow);
      const allowance = createAllowance({
        attempts,
        level: () => ({ preset: 'custom', limit: 2 }),
        now: () => fixedNow,
        dayOf,
      });

      const r1 = allowance.reserve({ job: 'read', role: 'sorting', origin: 'agent' });
      const r2 = allowance.reserve({ job: 'read', role: 'sorting', origin: 'unknown' });
      const r3 = allowance.reserve({ job: 'read', role: 'sorting' });

      assert.equal(r1.ok, true);
      assert.equal(r1.used, 1);
      assert.equal(r2.ok, true);
      assert.equal(r2.used, 2);
      assert.equal(r3.ok, false);
      assert.equal(r3.reason, 'limit');
      assert.deepEqual(attempts.usedOn(today), { automatic: 2, direct: 0 });
    } finally {
      db.close();
    }
  });
});

test('reserving the same id twice uses one slot and marks repeated', async () => {
  await withTempDir(async (dir) => {
    const db = openTestDb(path.join(dir, 'idempotent.db'));
    try {
      const attempts = openAttempts(db, inOne(db));
      const fixedNow = new Date(2026, 11, 16, 13, 0, 0).getTime();
      const today = dayOf(fixedNow);
      const allowance = createAllowance({
        attempts,
        level: () => ({ preset: 'custom', limit: 1 }),
        now: () => fixedNow,
        dayOf,
      });

      const first = allowance.reserve({ id: 'req-same-1', job: 'brief', role: 'intelligence', origin: 'automatic' });
      assert.equal(first.ok, true);
      assert.equal(first.used, 1);
      assert.equal(first.repeated, undefined);

      // Even though limit 1 is now reached, replaying the exact same id returns repeated without consuming a second slot
      const second = allowance.reserve({ id: 'req-same-1', job: 'brief', role: 'intelligence', origin: 'automatic' });
      assert.equal(second.ok, true);
      assert.equal(second.used, 1);
      assert.equal(second.repeated, true);

      const rows = db.prepare('SELECT COUNT(*) AS n FROM ai_attempts').get().n;
      assert.equal(rows, 1);
      assert.deepEqual(attempts.usedOn(today), { automatic: 1, direct: 0 });
    } finally {
      db.close();
    }
  });
});

test('race: two separate DatabaseSync connections on the same file with limit 1 allow exactly one', async () => {
  await withTempDir(async (dir) => {
    const dbFile = path.join(dir, 'race.db');
    const initDb = openTestDb(dbFile);
    initDb.close();

    // 1. Interleaved calls across two separate connections in this process
    const dbA = new DatabaseSync(dbFile);
    const dbB = new DatabaseSync(dbFile);
    dbA.exec('PRAGMA busy_timeout = 5000;');
    dbB.exec('PRAGMA busy_timeout = 5000;');
    try {
      const attemptsA = openAttempts(dbA, inOne(dbA));
      const attemptsB = openAttempts(dbB, inOne(dbB));
      const at = new Date(2026, 11, 16, 14, 0, 0).getTime();
      const day = dayOf(at);

      const resA = attemptsA.reserve({ id: 'dev-a-1', day, at, limit: 1, automatic: true, job: 'read', role: 'sorting', origin: 'automatic' });
      const resB = attemptsB.reserve({ id: 'dev-b-1', day, at, limit: 1, automatic: true, job: 'read', role: 'sorting', origin: 'automatic' });
      const resA2 = attemptsA.reserve({ id: 'dev-a-2', day, at, limit: 1, automatic: true, job: 'read', role: 'sorting', origin: 'automatic' });

      const oks = [resA, resB, resA2].filter((r) => r.ok);
      assert.equal(oks.length, 1);
      assert.equal(dbA.prepare('SELECT COUNT(*) AS n FROM ai_attempts WHERE day = ?').get(day).n, 1);
      assert.equal(dbB.prepare('SELECT COUNT(*) AS n FROM ai_attempts WHERE day = ?').get(day).n, 1);
    } finally {
      dbA.close();
      dbB.close();
    }

    // 2. Concurrent race across two worker threads with separate DatabaseSync connections and PRAGMA busy_timeout
    const raceFile = path.join(dir, 'race-concurrent.db');
    const setup = openTestDb(raceFile);
    setup.close();

    const attemptsModuleUrl = new URL('../server/modules/ai/attempts.mjs', import.meta.url).href;
    const shared = new SharedArrayBuffer(8);
    const barrier = new Int32Array(shared);
    const workerCode = `
      import { DatabaseSync } from 'node:sqlite';
      import { parentPort, workerData } from 'node:worker_threads';
      const { openAttempts } = await import(workerData.moduleUrl);
      const db = new DatabaseSync(workerData.dbFile);
      db.exec('PRAGMA busy_timeout = 5000;');
      const inOne = (work) => {
        db.exec('BEGIN IMMEDIATE');
        try {
          const result = work();
          db.exec('COMMIT');
          return result;
        } catch (err) {
          if (db.isTransaction) db.exec('ROLLBACK');
          throw err;
        }
      };
      const attempts = openAttempts(db, inOne);
      const barrier = new Int32Array(workerData.shared);
      Atomics.add(barrier, 0, 1);
      Atomics.notify(barrier, 0);
      Atomics.wait(barrier, 1, 0);
      const result = attempts.reserve({
        id: workerData.id,
        day: workerData.day,
        at: workerData.at,
        limit: 1,
        automatic: true,
        job: 'read',
        role: 'sorting',
        origin: 'automatic',
      });
      db.close();
      parentPort.postMessage(result);
    `;

    const at = new Date(2026, 11, 16, 14, 5, 0).getTime();
    const day = dayOf(at);
    const spawnWorker = (id) => new Promise((resolve, reject) => {
      const worker = new Worker(workerCode, {
        eval: true,
        workerData: { moduleUrl: attemptsModuleUrl, dbFile: raceFile, shared, id, day, at },
      });
      worker.once('message', resolve);
      worker.once('error', reject);
    });

    const p1 = spawnWorker('worker-1');
    const p2 = spawnWorker('worker-2');

    // Wait until both workers have opened their connections and prepared statements, then release simultaneously
    while (Atomics.load(barrier, 0) < 2) {
      Atomics.wait(barrier, 0, Atomics.load(barrier, 0), 50);
    }
    Atomics.store(barrier, 1, 1);
    Atomics.notify(barrier, 1);

    const results = await Promise.all([p1, p2]);
    assert.equal(results.filter((r) => r.ok).length, 1);
    assert.equal(results.filter((r) => !r.ok && r.reason === 'limit').length, 1);

    const checkDb = new DatabaseSync(raceFile);
    try {
      const count = checkDb.prepare('SELECT COUNT(*) AS n FROM ai_attempts').get().n;
      assert.equal(count, 1);
    } finally {
      checkDb.close();
    }
  });
});

test('crash: closing db after reserve without settle preserves the used slot across reopen', async () => {
  await withTempDir(async (dir) => {
    const dbFile = path.join(dir, 'crash.db');
    const at = new Date(2026, 11, 16, 15, 0, 0).getTime();
    const day = dayOf(at);

    const db1 = openTestDb(dbFile);
    const attempts1 = openAttempts(db1, inOne(db1));
    const reserved = attempts1.reserve({
      id: 'crash-req-1',
      day,
      at,
      limit: 1,
      automatic: true,
      job: 'read',
      role: 'sorting',
      origin: 'automatic',
    });
    assert.equal(reserved.ok, true);
    assert.equal(reserved.used, 1);
    // Simulate process crash before settle
    db1.close();

    const db2 = openTestDb(dbFile);
    try {
      const attempts2 = openAttempts(db2, inOne(db2));
      assert.deepEqual(attempts2.usedOn(day), { automatic: 1, direct: 0 });
      const row = db2.prepare('SELECT state, day FROM ai_attempts WHERE id = ?').get('crash-req-1');
      assert.equal(row.state, 'reserved');
      assert.equal(row.day, day);

      const next = attempts2.reserve({
        id: 'crash-req-2',
        day,
        at: at + 1000,
        limit: 1,
        automatic: true,
        job: 'read',
        role: 'sorting',
        origin: 'automatic',
      });
      assert.equal(next.ok, false);
      assert.equal(next.reason, 'limit');
      assert.equal(next.used, 1);
    } finally {
      db2.close();
    }
  });
});

test('failed write: throwing inOne returns { ok: false, reason: "storage" } and never throws', async () => {
  await withTempDir(async (dir) => {
    const db = openTestDb(path.join(dir, 'storage-fail.db'));
    try {
      const failingAttempts = openAttempts(db, () => {
        throw new Error('disk full');
      });
      const allowance = createAllowance({
        attempts: failingAttempts,
        level: () => ({ preset: 'standard', limit: PRESETS.standard }),
        now: () => new Date(2026, 11, 16, 16, 0, 0).getTime(),
        dayOf,
      });

      const res = allowance.reserve({ job: 'read', role: 'sorting', origin: 'automatic' });
      assert.deepEqual(res, { ok: false, reason: 'storage' });
      assert.doesNotThrow(() => allowance.settle('missing-id', { outcome: 'failed' }));
      assert.equal(allowance.settle('missing-id', { outcome: 'failed' }), false);
    } finally {
      db.close();
    }
  });
});

test('midnight: reserve at 23:59:30 and settle at 00:00:10 keeps first day and starts next day at 0', async () => {
  await withTempDir(async (dir) => {
    const db = openTestDb(path.join(dir, 'midnight.db'));
    try {
      const attempts = openAttempts(db, inOne(db));
      let clock = new Date(2026, 11, 16, 23, 59, 30).getTime();
      const firstDay = dayOf(clock);

      const allowance = createAllowance({
        attempts,
        level: () => ({ preset: 'custom', limit: 2 }),
        now: () => clock,
        dayOf,
      });

      const reserved = allowance.reserve({ id: 'mid-1', job: 'brief', role: 'intelligence', origin: 'automatic' });
      assert.equal(reserved.ok, true);
      assert.equal(reserved.used, 1);

      // Advance local clock across midnight to 00:00:10 the next day
      clock = new Date(2026, 11, 17, 0, 0, 10).getTime();
      const secondDay = dayOf(clock);
      assert.notEqual(firstDay, secondDay);

      allowance.settle('mid-1', { outcome: 'answered', tokens: { in: 120, out: 45 }, cost: 0.002 });

      const row = db.prepare('SELECT day, state FROM ai_attempts WHERE id = ?').get('mid-1');
      assert.equal(row.day, firstDay);
      assert.equal(row.state, 'answered');

      assert.deepEqual(attempts.usedOn(firstDay), { automatic: 1, direct: 0 });
      assert.deepEqual(attempts.usedOn(secondDay), { automatic: 0, direct: 0 });

      const nextDayReserve = allowance.reserve({ id: 'mid-2', job: 'brief', role: 'intelligence', origin: 'automatic' });
      assert.equal(nextDayReserve.ok, true);
      assert.equal(nextDayReserve.used, 1);
      assert.deepEqual(attempts.usedOn(secondDay), { automatic: 1, direct: 0 });
    } finally {
      db.close();
    }
  });
});

test('lowering the limit below used count refuses next request and preserves existing count', async () => {
  await withTempDir(async (dir) => {
    const db = openTestDb(path.join(dir, 'lower-limit.db'));
    try {
      const attempts = openAttempts(db, inOne(db));
      const fixedNow = new Date(2026, 11, 16, 17, 0, 0).getTime();
      const today = dayOf(fixedNow);
      let current = { preset: 'low', limit: 8 };
      const allowance = createAllowance({ attempts, level: () => current, now: () => fixedNow, dayOf });

      for (let i = 1; i <= 5; i += 1) {
        const res = allowance.reserve({ job: 'read', role: 'sorting', origin: 'automatic' });
        assert.equal(res.ok, true);
        assert.equal(res.used, i);
      }

      // Lower limit to 3 after 5 slots are already used
      current = { preset: 'custom', limit: 3 };
      const refused = allowance.reserve({ job: 'read', role: 'sorting', origin: 'automatic' });
      assert.equal(refused.ok, false);
      assert.equal(refused.reason, 'limit');
      assert.equal(refused.used, 5);
      assert.equal(refused.limit, 3);
      assert.deepEqual(attempts.usedOn(today), { automatic: 5, direct: 0 });
    } finally {
      db.close();
    }
  });
});

test('settle only once and failed/unknown outcomes never refund a slot', async () => {
  await withTempDir(async (dir) => {
    const db = openTestDb(path.join(dir, 'settle-once.db'));
    try {
      const attempts = openAttempts(db, inOne(db));
      const at = new Date(2026, 11, 16, 18, 0, 0).getTime();
      const day = dayOf(at);

      attempts.reserve({ id: 's-1', day, at, limit: 3, automatic: true, job: 'read', role: 'sorting', origin: 'automatic' });
      attempts.reserve({ id: 's-2', day, at, limit: 3, automatic: true, job: 'read', role: 'sorting', origin: 'automatic' });
      attempts.reserve({ id: 's-3', day, at, limit: 3, automatic: true, job: 'read', role: 'sorting', origin: 'automatic' });

      const firstSettle = attempts.settle('s-1', { outcome: 'answered', tokens: { in: 10, out: 20 }, cost: 0.001 });
      assert.equal(firstSettle, true);

      // Second settle with different outcome, tokens and cost must be ignored
      const secondSettle = attempts.settle('s-1', { outcome: 'failed', tokens: { in: 999, out: 999 }, cost: 99 });
      assert.equal(secondSettle, false);

      const row1 = db.prepare('SELECT state, data FROM ai_attempts WHERE id = ?').get('s-1');
      assert.equal(row1.state, 'answered');
      assert.deepEqual(JSON.parse(row1.data), {
        job: 'read',
        role: 'sorting',
        origin: 'automatic',
        tokens: { in: 10, out: 20 },
        cost: 0.001,
      });

      // Failed and unknown settlements remain counted and never delete rows
      assert.equal(attempts.settle('s-2', { outcome: 'failed', cost: 0 }), true);
      assert.equal(attempts.settle('s-3', { outcome: 'unknown' }), true);
      assert.deepEqual(attempts.usedOn(day), { automatic: 3, direct: 0 });
      const fourth = attempts.reserve({ id: 's-4', day, at, limit: 3, automatic: true, job: 'read', role: 'sorting', origin: 'automatic' });
      assert.equal(fourth.ok, false);
      assert.equal(fourth.reason, 'limit');
    } finally {
      db.close();
    }
  });
});

test('stored data never contains prompt or content fields', async () => {
  await withTempDir(async (dir) => {
    const db = openTestDb(path.join(dir, 'privacy.db'));
    try {
      const attempts = openAttempts(db, inOne(db));
      const fixedNow = new Date(2026, 11, 16, 19, 0, 0).getTime();
      const allowance = createAllowance({
        attempts,
        level: () => ({ preset: 'standard', limit: PRESETS.standard }),
        now: () => fixedNow,
        dayOf,
      });

      const reserved = allowance.reserve({
        id: 'priv-1',
        job: 'mail',
        role: 'sorting',
        origin: 'automatic',
        prompt: 'SYNTHETIC SECRET PROMPT',
        content: 'SYNTHETIC EMAIL CONTENT',
        messages: [{ role: 'user', text: 'SYNTHETIC BODY' }],
      });
      assert.equal(reserved.ok, true);

      allowance.settle('priv-1', {
        outcome: 'answered',
        tokens: { in: 50, out: 12 },
        cost: 0.0005,
        prompt: 'LEAKED PROMPT',
        content: 'LEAKED CONTENT',
      });

      const row = db.prepare('SELECT data FROM ai_attempts WHERE id = ?').get('priv-1');
      const data = JSON.parse(row.data);
      assert.deepEqual(Object.keys(data).sort(), ['cost', 'job', 'origin', 'role', 'tokens']);
      assert.equal(row.data.includes('SYNTHETIC'), false);
      assert.equal(row.data.includes('LEAKED'), false);
      assert.equal('prompt' in data, false);
      assert.equal('content' in data, false);
    } finally {
      db.close();
    }
  });
});

test('prune deletes rows strictly before beforeDay and keeps boundary and later days', async () => {
  await withTempDir(async (dir) => {
    const db = openTestDb(path.join(dir, 'prune.db'));
    try {
      const attempts = openAttempts(db, inOne(db));
      const base = new Date(2026, 11, 14, 9, 0, 0).getTime();

      attempts.reserve({ id: 'd1', day: '2026-12-14', at: base, limit: 10, automatic: true, job: 'read', role: 'sorting', origin: 'automatic' });
      attempts.reserve({ id: 'd2', day: '2026-12-15', at: base + 86_400_000, limit: 10, automatic: false, job: 'ask', role: 'intelligence', origin: 'direct-person' });
      attempts.reserve({ id: 'd3', day: '2026-12-16', at: base + 2 * 86_400_000, limit: 10, automatic: true, job: 'read', role: 'sorting', origin: 'automatic' });
      attempts.reserve({ id: 'd4', day: '2026-12-17', at: base + 3 * 86_400_000, limit: 10, automatic: true, job: 'brief', role: 'intelligence', origin: 'automatic' });

      const removed = attempts.prune('2026-12-16');
      assert.equal(removed, 2);

      assert.deepEqual(attempts.usedOn('2026-12-14'), { automatic: 0, direct: 0 });
      assert.deepEqual(attempts.usedOn('2026-12-15'), { automatic: 0, direct: 0 });
      assert.deepEqual(attempts.usedOn('2026-12-16'), { automatic: 1, direct: 0 });
      assert.deepEqual(attempts.usedOn('2026-12-17'), { automatic: 1, direct: 0 });
    } finally {
      db.close();
    }
  });
});

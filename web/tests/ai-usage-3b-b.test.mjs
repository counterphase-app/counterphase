import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';

import { CONFIG_FORMAT } from '../server/config.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { AI_ATTEMPTS_TABLE, createAllowance, openAttempts } from '../server/modules/ai/attempts.mjs';
import { createCatchUp } from '../server/modules/ai/catch-up.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createSender, DAILY_LIMIT_MESSAGE } from '../server/modules/ai/jobs.mjs';
import { dayOf } from '../server/modules/ai/limits.mjs';
import { JsonFile } from '../server/storage.mjs';
import { startFeature } from './server-door-helpers.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const FIXED_NOW = new Date(2026, 11, 16, 12, 0, 0).getTime();
const CLAUDE = { type: 'cli', cli: 'claude', model: 'default' };
const LONG = 'A synthetic paragraph describing a fictional harbor timetable and weather forecast.';
const FEEDS = ['Alpha', 'Beta', 'Gamma', 'Delta'].map((title) => ({
  url: `https://${title.toLowerCase()}.example/feed`,
  title,
}));

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, limitMs = 6000) {
  const stop = Date.now() + limitMs;
  while (Date.now() < stop) {
    if (await check()) return;
    await pause(10);
  }
  assert.fail('Timed out waiting for condition');
}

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

async function withDesk(initialLevel, fn, { initialBacklog = false, startAt = FIXED_NOW } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-usage-3b-b-'));
  const db = openTestDb(path.join(dir, 'attempts.sqlite'));
  try {
    let currentLevel = initialLevel;
    let backlog = initialBacklog;
    let currentAt = startAt;
    let seq = 0;
    const now = () => currentAt;
    const attempts = openAttempts(db, inOne(db));
    const allowance = createAllowance({
      attempts,
      level: () => currentLevel,
      now,
      newId: () => `attempt-${String(++seq).padStart(4, '0')}`,
      hasBacklog: () => backlog,
    });
    const meter = { begin: async () => () => {} };
    const doors = { agents: { getItem: () => ({ id: 'item-1', title: 'Synthetic item' }) } };
    const abort = new AbortController();
    const desk = { doors, abort, meter, allowance };
    const send = createSender(desk);
    desk.send = send;
    await fn({
      db,
      desk,
      send,
      attempts,
      allowance,
      now,
      day: () => dayOf(currentAt),
      setLevel: (next) => { currentLevel = next; },
      setBacklog: (next) => { backlog = Boolean(next); },
      setNow: (next) => { currentAt = next; },
    });
  } finally {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function setUpAi(t, { clock = { at: FIXED_NOW }, saved, reply } = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-usage-3b-b-ai-'));
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  // Feed retention defaults to 7 days (+ 3 grace days); raise it to 30 so 20- and 30-day-old archive items stay stored.
  store.setLimits({ feedDays: 30 });
  const started = [];
  t.after(async () => {
    for (const running of started) {
      if (!running.stopped) {
        running.stopped = true;
        await running.stop();
      }
    }
    store.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const config = { format: CONFIG_FORMAT, ai: CLAUDE, aiFor: {}, aiBackup: null, aiBudget: null, feeds: FEEDS };
  const calls = [];
  const ask = async (request) => {
    const { items } = JSON.parse(request.prompt.slice(request.prompt.indexOf('{')));
    const callIndex = calls.length;
    calls.push(items.map((item) => item.title));
    const answered = reply
      ? await reply(items, request, callIndex)
      : items.map(({ n, title }) => ({ n, importance: 50, summary: `Summary for ${title}.` }));
    return { text: JSON.stringify({ items: answered }) };
  };

  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  const file = path.join(dataDir, 'modules', 'ai.json');
  if (saved) await fs.writeFile(file, JSON.stringify(saved));

  let seq = 0;
  const publish = async (feedIndex, entries) => {
    const at = clock.at;
    const feed = FEEDS[feedIndex % FEEDS.length];
    const ok = { lastAttemptAt: at, lastSuccessAt: at, nextAttemptAt: at + 1, failures: 0, error: null };
    return store.recordFetch(feed.url, entries.map((entry) => {
      const id = ++seq;
      const guid = entry.guid || entry.externalId || `ext-${id}`;
      return {
        guid,
        url: entry.url || `${feed.url}/${id}`,
        kind: entry.kind || 'reading',
        title: entry.title,
        excerpt: entry.excerpt || LONG,
        body: entry.body || LONG,
        publishedAt: entry.publishedAt ?? at,
      };
    }), ok);
  };

  const start = async () => {
    const running = await startFeature(
      createAiModule({ askClaude: ask, askLocal: ask, tickMs: 5, quietMs: 0, minBatch: 1, settleMs: 0 }),
      {
        dataDir,
        store,
        readConfig: async () => structuredClone(config),
        getFeeds: async () => FEEDS,
        now,
        settings: new JsonFile(file, { now }),
        onWarning() {},
      },
    );
    running.stopped = false;
    const origStop = running.stop;
    running.stop = async () => {
      if (running.stopped) return;
      running.stopped = true;
      await origStop();
    };
    started.push(running);
    return running;
  };

  return { dataDir, store, clock, calls, publish, start };
}

const REQUEST = { ids: ['item-1'], systemPrompt: 'sys', prompt: 'hello' };
const okAi = { ask: async () => ({ text: 'ok', tokens: [10, 2] }) };

test('standard with a backlog gives 6 catch-up and 18 fresh; no backlog gives fresh 24; mid-day start with 10 left gives 3 catch-up', async () => {
  await withDesk({ preset: 'standard', limit: 24 }, async ({ send, attempts, allowance, day }) => {
    assert.equal(allowance.catchUpPlacesToday(), 6);
    for (let i = 0; i < 6; i += 1) {
      await send('read', okAi, { ...REQUEST, origin: 'automatic', share: 'catchUp' });
    }
    await assert.rejects(
      () => send('read', okAi, { ...REQUEST, origin: 'automatic', share: 'catchUp' }),
      (err) => err instanceof AiError && err.daily === true && err.reason === 'limit' && err.message === DAILY_LIMIT_MESSAGE,
    );
    for (let i = 0; i < 18; i += 1) {
      await send('read', okAi, { ...REQUEST, origin: 'automatic', share: 'fresh' });
    }
    await assert.rejects(
      () => send('read', okAi, { ...REQUEST, origin: 'automatic', share: 'fresh' }),
      (err) => err instanceof AiError && err.daily === true && err.reason === 'limit',
    );
    assert.deepEqual(attempts.usedByShare(day()), { automatic: 24, fresh: 18, catchUp: 6, direct: 0 });
  }, { initialBacklog: true });

  await withDesk({ preset: 'standard', limit: 24 }, async ({ send, attempts, day }) => {
    for (let i = 0; i < 24; i += 1) {
      await send('read', okAi, { ...REQUEST, origin: 'automatic', share: 'fresh' });
    }
    await assert.rejects(
      () => send('read', okAi, { ...REQUEST, origin: 'automatic', share: 'fresh' }),
      (err) => err instanceof AiError && err.daily === true && err.reason === 'limit',
    );
    assert.deepEqual(attempts.usedByShare(day()), { automatic: 24, fresh: 24, catchUp: 0, direct: 0 });
  }, { initialBacklog: false });

  await withDesk({ preset: 'standard', limit: 24 }, async ({ send, attempts, allowance, day, setBacklog }) => {
    for (let i = 0; i < 14; i += 1) {
      await send('read', okAi, { ...REQUEST, origin: 'automatic', share: 'fresh' });
    }
    // Backlog starts mid-day with 10 places left: ceil(10 / 4) = 3 catch-up places.
    setBacklog(true);
    assert.equal(allowance.catchUpPlacesToday(), 3);
    for (let i = 0; i < 3; i += 1) {
      await send('read', okAi, { ...REQUEST, origin: 'automatic', share: 'catchUp' });
    }
    await assert.rejects(
      () => send('read', okAi, { ...REQUEST, origin: 'automatic', share: 'catchUp' }),
      (err) => err instanceof AiError && err.daily === true && err.reason === 'limit',
    );
    for (let i = 0; i < 7; i += 1) {
      await send('read', okAi, { ...REQUEST, origin: 'automatic', share: 'fresh' });
    }
    await assert.rejects(
      () => send('read', okAi, { ...REQUEST, origin: 'automatic', share: 'fresh' }),
      (err) => err instanceof AiError && err.daily === true && err.reason === 'limit',
    );
    assert.deepEqual(attempts.usedByShare(day()), { automatic: 24, fresh: 21, catchUp: 3, direct: 0 });
  }, { initialBacklog: false });
});

test('two reservations racing for the last place: exactly one succeeds', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-usage-3b-b-race-'));
  try {
    const raceFile = path.join(dir, 'race.sqlite');
    const setup = openTestDb(raceFile);
    const day = dayOf(FIXED_NOW);
    const seed = openAttempts(setup, inOne(setup));
    // Limit 4 with backlog: 3 fresh + 1 catch-up. Use 2 fresh so 1 fresh and 1 catch-up remain.
    assert.equal(seed.reserve({ id: 'seed-1', day, at: FIXED_NOW, limit: 4, automatic: true, share: 'fresh', hasBacklog: true }).ok, true);
    assert.equal(seed.reserve({ id: 'seed-2', day, at: FIXED_NOW, limit: 4, automatic: true, share: 'fresh', hasBacklog: true }).ok, true);
    setup.close();

    const attemptsModuleUrl = new URL('../server/modules/ai/attempts.mjs', import.meta.url).href;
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
        limit: 4,
        automatic: true,
        job: 'read',
        role: 'sorting',
        origin: 'automatic',
        share: workerData.share,
        hasBacklog: true,
      });
      db.close();
      parentPort.postMessage(result);
    `;

    async function runRace(share, prefix) {
      const shared = new SharedArrayBuffer(8);
      const barrier = new Int32Array(shared);
      const spawn = (id) => new Promise((resolve, reject) => {
        const worker = new Worker(workerCode, {
          eval: true,
          workerData: { moduleUrl: attemptsModuleUrl, dbFile: raceFile, shared, id, day, at: FIXED_NOW, share },
        });
        worker.once('message', resolve);
        worker.once('error', reject);
      });
      const p1 = spawn(`${prefix}-1`);
      const p2 = spawn(`${prefix}-2`);
      while (Atomics.load(barrier, 0) < 2) {
        Atomics.wait(barrier, 0, Atomics.load(barrier, 0), 50);
      }
      Atomics.store(barrier, 1, 1);
      Atomics.notify(barrier, 1);
      return Promise.all([p1, p2]);
    }

    const freshResults = await runRace('fresh', 'fresh-race');
    assert.equal(freshResults.filter((r) => r.ok).length, 1);
    assert.equal(freshResults.filter((r) => !r.ok && r.reason === 'limit').length, 1);

    const catchUpResults = await runRace('catchUp', 'catchup-race');
    assert.equal(catchUpResults.filter((r) => r.ok).length, 1);
    assert.equal(catchUpResults.filter((r) => !r.ok && r.reason === 'limit').length, 1);

    const checkDb = new DatabaseSync(raceFile);
    try {
      const checkAttempts = openAttempts(checkDb, inOne(checkDb));
      assert.deepEqual(checkAttempts.usedByShare(day), { automatic: 4, fresh: 3, catchUp: 1, direct: 0 });
    } finally {
      checkDb.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a partial answer covering 3 of 8 marks only those 3 judged', async (t) => {
  // Pure queue verification.
  const synthetic = Array.from({ length: 8 }, (_, i) => ({ id: `syn-${i + 1}`, kind: 'reading', title: `Synthetic ${i + 1}` }));
  let persisted = null;
  const queue = createCatchUp({
    items: () => synthetic,
    load: () => persisted,
    save: (next) => { persisted = next; },
    now: () => FIXED_NOW,
  });
  queue.start({ at: FIXED_NOW });
  const batch = queue.next(8);
  assert.equal(batch.length, 8);
  queue.judged(batch.slice(0, 3).map(({ id }) => id));
  assert.deepEqual(persisted.judgedIds, ['syn-1', 'syn-2', 'syn-3']);
  assert.equal(persisted.cursor, 3);
  assert.deepEqual(queue.next(8).map(({ id }) => id), ['syn-4', 'syn-5', 'syn-6', 'syn-7', 'syn-8']);

  // End-to-end AI module verification: 8 old backlog items, first call only answers 3 of 8.
  let firstCallTitles = null;
  const { calls, publish, start, store } = await setUpAi(t, {
    saved: { format: 'counterphase-ai-1', usageLevel: { version: 1, preset: 'standard', limit: 24 } },
    reply: (items, _req, callIndex) => {
      if (callIndex === 0) {
        firstCallTitles = items.map((item) => item.title);
        return items.slice(0, 3).map(({ n, title }) => ({ n, importance: 55, summary: `Partial ${title}.` }));
      }
      return items.map(({ n, title }) => ({ n, importance: 55, summary: `Complete ${title}.` }));
    },
  });

  const oldAt = FIXED_NOW - 20 * DAY_MS;
  await publish(0, Array.from({ length: 8 }, (_, i) => ({
    externalId: `partial-${i + 1}`,
    title: `Backlog ${i + 1}`,
    publishedAt: oldAt - i * 60_000,
  })));

  const running = await start();
  await until(() => calls.length >= 2 && store.readRecords('ai_state')?.progress?.catchUp?.active === false);
  assert.equal(firstCallTitles.length, 8);
  // The second call must cover the 5 items omitted from the partial answer and not repeat the 3 already judged.
  const answeredFirst = new Set(firstCallTitles.slice(0, 3));
  const omittedFirst = firstCallTitles.slice(3);
  assert.equal(calls[1].length, 5);
  for (const title of omittedFirst) assert.ok(calls[1].includes(title), `${title} retried after partial answer`);
  for (const title of calls[1]) assert.equal(answeredFirst.has(title), false, `${title} was already judged`);
  assert.equal(store.readRecords('ai_state').progress.catchUp.judgedIds.length, 8);
  await running.stop();
});

test('midnight gives new places, and the queue goes on', async (t) => {
  const clock = { at: new Date(2026, 11, 16, 23, 55, 0).getTime() };
  const { calls, publish, start, store } = await setUpAi(t, {
    clock,
    // Limit 4 -> ceil(4 / 4) = 1 catch-up place per day (8 items per day).
    saved: { format: 'counterphase-ai-1', usageLevel: { version: 1, preset: 'custom', limit: 4 } },
  });

  const oldAt = clock.at - 20 * DAY_MS;
  for (let i = 0; i < 24; i += 1) {
    await publish(i % FEEDS.length, [{ externalId: `mid-${i + 1}`, title: `Archive ${i + 1}`, publishedAt: oldAt - i * 60_000 }]);
  }

  const running = await start();
  const dayOne = dayOf(clock.at);
  await until(() => store.aiAttempts.usedByShare(dayOne).catchUp === 1 && calls.length === 1);
  await pause(60);
  assert.equal(calls.length, 1, 'stops after using day 1 catch-up share');
  assert.equal(calls[0].length, 8);
  assert.equal(store.readRecords('ai_state').progress.catchUp.active, true);

  // Cross midnight into the next local day.
  clock.at += 10 * 60_000;
  const dayTwo = dayOf(clock.at);
  assert.notEqual(dayTwo, dayOne);
  await until(() => store.aiAttempts.usedByShare(dayTwo).catchUp === 1 && calls.length === 2);
  await pause(60);
  assert.equal(calls.length, 2, 'stops after using day 2 catch-up share');
  assert.equal(calls[1].length, 8);
  assert.equal(new Set([...calls[0], ...calls[1]]).size, 16, 'day 2 continues without repeating day 1 items');
  await running.stop();
});

test('repeated launches and a restart resume the queue at its cursor and never double it', async (t) => {
  const clock = { at: new Date(2026, 11, 16, 23, 55, 0).getTime() };
  const { calls, publish, start, store } = await setUpAi(t, {
    clock,
    saved: { format: 'counterphase-ai-1', usageLevel: { version: 1, preset: 'custom', limit: 4 } },
  });

  const oldAt = clock.at - 20 * DAY_MS;
  for (let i = 0; i < 20; i += 1) {
    await publish(i % FEEDS.length, [{ externalId: `res-${i + 1}`, title: `Resume ${i + 1}`, publishedAt: oldAt - i * 60_000 }]);
  }

  // First launch uses day 1's 1 catch-up place (8 items) and persists cursor at 8.
  const firstRun = await start();
  await until(() => calls.length === 1 && store.readRecords('ai_state')?.progress?.catchUp?.judgedIds?.length === 8);
  await firstRun.stop();

  const afterFirst = store.readRecords('ai_state').progress.catchUp;
  assert.equal(afterFirst.active, true);
  assert.equal(afterFirst.cursor, 8);
  assert.equal(afterFirst.queue.length, 20);
  assert.equal(new Set(afterFirst.queue).size, 20);

  // Repeated launch on the same day must resume without doubling the queue or sending extra calls.
  const secondRun = await start();
  await pause(80);
  await secondRun.stop();

  const afterSecond = store.readRecords('ai_state').progress.catchUp;
  assert.equal(calls.length, 1);
  assert.equal(afterSecond.cursor, 8);
  assert.equal(afterSecond.queue.length, 20);
  assert.equal(new Set(afterSecond.queue).size, 20);

  // Restart after midnight resumes from cursor 8 and processes the next 8 items with no duplicates.
  clock.at += 10 * 60_000;
  const thirdRun = await start();
  await until(() => calls.length === 2 && store.readRecords('ai_state')?.progress?.catchUp?.judgedIds?.length === 16);
  await thirdRun.stop();

  const afterThird = store.readRecords('ai_state').progress.catchUp;
  assert.equal(afterThird.cursor, 16);
  assert.equal(afterThird.queue.length, 20);
  assert.equal(new Set([...calls[0], ...calls[1]]).size, 16);
});

test('late imports are reached', async (t) => {
  // Pure queue verification for onItemsAdded mid-run.
  const list = Array.from({ length: 4 }, (_, i) => ({ id: `init-${i + 1}`, kind: 'reading', title: `Init ${i + 1}` }));
  let persisted = null;
  const queue = createCatchUp({
    items: () => list,
    load: () => persisted,
    save: (next) => { persisted = next; },
    now: () => FIXED_NOW,
  });
  queue.start({ at: FIXED_NOW });
  const firstTwo = queue.next(2);
  queue.judged(firstTwo.map(({ id }) => id));
  list.push({ id: 'late-1', kind: 'reading', title: 'Late 1' });
  queue.onItemsAdded({ at: FIXED_NOW + 1000 });
  const rest = queue.next(8);
  assert.deepEqual(rest.map(({ id }) => id), ['init-3', 'init-4', 'late-1']);

  // End-to-end verification: import an old item while catch-up is mid-run.
  let releaseFirst;
  let firstStarted;
  const firstStartedPromise = new Promise((resolve) => { firstStarted = resolve; });
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });

  const { calls, publish, start, store } = await setUpAi(t, {
    saved: { format: 'counterphase-ai-1', usageLevel: { version: 1, preset: 'standard', limit: 24 } },
    reply: async (items, _req, callIndex) => {
      if (callIndex === 0) {
        firstStarted();
        await firstGate;
      }
      return items.map(({ n, title }) => ({ n, importance: 50, summary: `Summary ${title}.` }));
    },
  });

  const oldAt = FIXED_NOW - 20 * DAY_MS;
  await publish(0, Array.from({ length: 10 }, (_, i) => ({
    externalId: `early-${i + 1}`,
    title: `Early archive ${i + 1}`,
    publishedAt: oldAt - i * 60_000,
  })));

  const running = await start();
  await firstStartedPromise;
  await publish(1, [{
    externalId: 'late-import-1',
    title: 'Late imported archive piece',
    publishedAt: FIXED_NOW - 25 * DAY_MS,
  }]);
  releaseFirst();

  await until(() => calls.flat().includes('Late imported archive piece'));
  await until(() => store.readRecords('ai_state')?.progress?.catchUp?.active === false);
  assert.equal(new Set(calls.flat()).size, 11);
  assert.ok(calls.flat().includes('Late imported archive piece'));
  await running.stop();
});

test('a 30-day-old permitted item is sent in a catch-up batch; a private one never is', async (t) => {
  const { calls, publish, start, store } = await setUpAi(t, {
    saved: { format: 'counterphase-ai-1', usageLevel: { version: 1, preset: 'standard', limit: 24 } },
  });

  const thirtyDaysAgo = FIXED_NOW - 30 * DAY_MS;
  await publish(0, [
    { externalId: 'old-public', title: 'Thirty day old public essay', publishedAt: thirtyDaysAgo },
    { externalId: 'old-private', title: 'Thirty day old private draft', publishedAt: thirtyDaysAgo - 60_000 },
  ]);

  const allItems = store.listAll(() => 'feeds');
  const privateItem = allItems.find((item) => item.title === 'Thirty day old private draft');
  assert.ok(privateItem, 'private item exists in store');
  await store.choose([['mark', privateItem.id, { private: true }]]);

  const running = await start();
  await until(() => calls.flat().includes('Thirty day old public essay') && store.readRecords('ai_state')?.progress?.catchUp?.active === false);
  await pause(60);

  const sentTitles = calls.flat();
  assert.ok(sentTitles.includes('Thirty day old public essay'), '30-day-old permitted item was sent');
  assert.equal(sentTitles.includes('Thirty day old private draft'), false, 'private item was never sent');
  assert.deepEqual(store.aiAttempts.usedByShare(dayOf(FIXED_NOW)), { automatic: 1, fresh: 0, catchUp: 1, direct: 0 });
  await running.stop();
});

test('catch-up forget removes private IDs from queue, judgedIds, and lastScannedId while keeping cursor aligned', () => {
  let saved = null;
  const privateIds = new Set();
  const items = [
    { id: 'item-1', kind: 'reading', title: 'First' },
    { id: 'item-2', kind: 'reading', title: 'Second' },
    { id: 'item-3', kind: 'reading', title: 'Third' },
    { id: 'item-4', kind: 'reading', title: 'Fourth' },
  ];
  const queue = createCatchUp({
    items: () => items,
    isAllowed: (item) => !privateIds.has(item.id),
    load: () => saved,
    save: (nextState) => { saved = nextState; },
    now: () => FIXED_NOW,
  });

  queue.start({ at: FIXED_NOW });
  const batch = queue.next(2);
  assert.deepEqual(batch.map(({ id }) => id), ['item-1', 'item-2']);
  queue.judged(['item-1', 'item-2']);
  assert.equal(saved.cursor, 2);
  assert.equal(saved.lastScannedId, 'item-4');

  privateIds.add('item-1');
  privateIds.add('item-4');
  const changed = queue.forget((id) => privateIds.has(id));
  assert.equal(changed, true);
  assert.deepEqual(saved.queue, ['item-2', 'item-3']);
  assert.deepEqual(saved.judgedIds, ['item-2']);
  assert.equal(saved.cursor, 1);
  assert.equal(saved.lastScannedId, null);
  assert.equal(saved.scanCursor, 0);
  assert.deepEqual(queue.next(4).map(({ id }) => id), ['item-3']);
  assert.equal(saved.lastScannedId, null);
});

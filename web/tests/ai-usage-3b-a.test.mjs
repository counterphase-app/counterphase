import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { CONFIG_FORMAT } from '../server/config.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { AI_ATTEMPTS_TABLE, createAllowance, openAttempts } from '../server/modules/ai/attempts.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createSender, DAILY_LIMIT_MESSAGE } from '../server/modules/ai/jobs.mjs';
import { dayOf } from '../server/modules/ai/limits.mjs';
import { estimateTokens, MAX_OUTPUT_TOKENS, packBatch } from '../server/modules/ai/pack.mjs';
import { migrateUsageLevel, PRESETS } from '../server/modules/ai/usage-level.mjs';
import { settingOf, SETTINGS } from '../server/modules/layout/settings/table.mjs';
import { JsonFile } from '../server/storage.mjs';
import { renderAiSettings } from '../src/places/settings/aiSettings.js';
import { formatUsageLine } from '../counterphase.mjs';
import { startFeature } from './server-door-helpers.mjs';

const execFileAsync = promisify(execFile);
const WEB_DIR = path.resolve(import.meta.dirname, '..');
const CLI_PATH = path.join(WEB_DIR, 'counterphase.mjs');

const FIXED_NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const FEED_A = { url: 'https://a.example/feed', title: 'Alpha', topic: 'Design' };
const CLAUDE = { type: 'cli', cli: 'claude', model: 'default' };
const LONG = 'A synthetic paragraph about something that happened in a fictional seaside town last week.';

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

function openDesk(file, level, now) {
  const db = openTestDb(file);
  const attempts = openAttempts(db, inOne(db));
  const allowance = createAllowance({ attempts, level: () => level, now });
  const desk = {
    doors: { agents: { getItem: () => ({ id: 'item-1', title: 'Synthetic item' }) } },
    abort: new AbortController(),
    meter: { begin: async () => () => {} },
    allowance,
  };
  return { db, attempts, send: createSender(desk) };
}

async function until(check, message = 'condition') {
  for (let i = 0; i < 400; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`Timed out: ${message}`);
}

const entry = (n) => ({
  guid: `g-${n}`,
  url: `https://x.example/${n}`,
  title: `Synthetic Post ${n}`,
  author: '',
  excerpt: LONG,
  body: `${LONG} Item number ${n}.`,
  publishedAt: FIXED_NOW - n * 60_000,
});

const fetchOk = { lastAttemptAt: FIXED_NOW, lastSuccessAt: FIXED_NOW, nextAttemptAt: FIXED_NOW + 1, failures: 0, error: null };

test('packBatch: caps at 8 items, stops at token bound, routes oversize items, preserves order', () => {
  assert.equal(MAX_OUTPUT_TOKENS, 768);

  const serialise = (list) => `INSTRUCTIONS|SCHEMA|${JSON.stringify(list)}`;

  // 1. At most 8 items even when all are tiny.
  const twelve = Array.from({ length: 12 }, (_, i) => ({ id: `i${i + 1}`, text: 'short' }));
  const capped = packBatch(twelve, serialise);
  assert.equal(capped.batch.length, 8);
  assert.deepEqual(capped.batch.map((x) => x.id), ['i1', 'i2', 'i3', 'i4', 'i5', 'i6', 'i7', 'i8']);
  assert.deepEqual(capped.oversize, []);
  assert.ok(estimateTokens(serialise(capped.batch)) <= 4096);

  // 2. Stops at the token bound while preserving order (does not skip a medium item to grab a later small item).
  const bounded = [
    { id: 'a', text: 'x'.repeat(120) },
    { id: 'b', text: 'x'.repeat(120) },
    { id: 'c', text: 'x'.repeat(120) },
    { id: 'd', text: 'y' },
  ];
  const bound = estimateTokens(serialise([bounded[0], bounded[1]]));
  const stopped = packBatch(bounded, serialise, { maxItems: 8, maxInputTokens: bound });
  assert.deepEqual(stopped.batch.map((x) => x.id), ['a', 'b']);
  assert.deepEqual(stopped.oversize, []);
  assert.ok(estimateTokens(serialise(stopped.batch)) <= bound);

  // 3. An item too big alone goes to oversize (both at the start and in the middle) and is never sent.
  const huge1 = { id: 'huge-first', text: 'z'.repeat(15_000) };
  const small1 = { id: 's1', text: 'alpha' };
  const huge2 = { id: 'huge-mid', text: 'z'.repeat(15_000) };
  const small2 = { id: 's2', text: 'beta' };
  const packed = packBatch([huge1, small1, huge2, small2], serialise, { maxItems: 8, maxInputTokens: 4096 });
  assert.deepEqual(packed.batch.map((x) => x.id), ['s1', 's2']);
  assert.deepEqual(packed.oversize.map((x) => x.id), ['huge-first', 'huge-mid']);
  assert.ok(estimateTokens(serialise(packed.batch)) <= 4096);

  // 4. Multi-byte UTF-8 text is measured by UTF-8 byte length (3 bytes per char), not char count.
  const cjk = { id: 'cjk', text: '日'.repeat(500) }; // 1500 UTF-8 bytes => 500+ tokens
  const cjkPacked = packBatch([cjk], serialise, { maxItems: 8, maxInputTokens: 400 });
  assert.deepEqual(cjkPacked.batch, []);
  assert.deepEqual(cjkPacked.oversize.map((x) => x.id), ['cjk']);
});

test('dailyItems=1 does not restrict automatic sorting batches under Standard', async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-usage-3b-a-mod-')));
  const started = [];
  t.after(async () => {
    for (const r of started.splice(0)) await r.stop();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  await fs.mkdir(path.join(dir, 'modules'), { recursive: true });
  const now = () => FIXED_NOW;
  const config = { format: CONFIG_FORMAT, ai: CLAUDE, interests: { status: 'chosen', topics: ['Design'] }, accounts: null, feeds: [FEED_A] };
  const store = await openFeedStore({ dataDir: dir, now });
  const calls = [];
  const askClaude = async (request) => {
    const input = JSON.parse(request.prompt);
    calls.push(input.items.length);
    return {
      text: JSON.stringify({ items: input.items.map(({ n }) => ({ n, importance: 50, summary: `Summary ${n}.` })) }),
      tokens: [300, 100],
    };
  };
  const running = await startFeature(
    createAiModule({ askClaude, tickMs: 5, quietMs: 0, minBatch: 1 }),
    {
      dataDir: dir,
      store,
      readConfig: async () => structuredClone(config),
      getFeeds: async () => [FEED_A],
      now,
      settings: new JsonFile(path.join(dir, 'modules', 'ai.json'), { now }),
      onWarning: () => {},
    },
  );
  started.push(running);
  const callRoute = (route, body) => running.routes.find((r) => `${r.method} ${r.path}` === route).handle({ body, by: 'person' }).then((r) => r.body);

  await callRoute('POST /api/ai/settings', { dailyItems: 1, usageLevel: { preset: 'standard' } });
  await store.recordFetch(FEED_A.url, Array.from({ length: 18 }, (_, i) => entry(i + 1)), fetchOk);

  await until(() => calls.length >= 2, 'at least 2 automatic sorting calls despite dailyItems=1');
  assert.ok(calls.every((count) => count <= 10), `every packed batch has at most 10 items, got ${JSON.stringify(calls)}`);

});

test('current Standard and legacy Standard enforce their persisted caps across ledger restarts', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-usage-3b-a-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  assert.equal(PRESETS.standard, 72);
  const day = dayOf(FIXED_NOW);
  const req = { ids: ['item-1'], systemPrompt: 'sys', prompt: 'sort', origin: 'automatic' };

  for (const [preset, limit] of [['standard', 72], ['custom', 24]]) {
    const file = path.join(dir, `${preset}.sqlite`);
    const saved = { usageLevel: { version: 1, preset: 'standard', limit } };
    assert.deepEqual(migrateUsageLevel(saved), { version: 1, preset, limit });
    const open = () => openDesk(file, migrateUsageLevel(saved), () => FIXED_NOW);
    let providerCalls = 0;
    const ai = {
      ask: async () => {
        providerCalls += 1;
        return { text: 'ok', tokens: [120, 30] };
      },
    };
    const first = open();
    try {
      for (let i = 0; i < 24; i += 1) {
        assert.equal((await first.send('read', ai, req)).text, 'ok');
      }
    } finally {
      first.db.close();
    }
    const resumed = open();
    try {
      assert.deepEqual(resumed.attempts.usedOn(day), { automatic: 24, direct: 0 });
      for (let i = 24; i < limit; i += 1) {
        assert.equal((await resumed.send('read', ai, req)).text, 'ok');
      }
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await assert.rejects(() => resumed.send('read', ai, req), (err) => {
          assert.ok(err instanceof AiError);
          assert.equal(err.kind, 'limit');
          assert.equal(err.daily, true);
          assert.equal(err.reason, 'limit');
          assert.equal(err.message, DAILY_LIMIT_MESSAGE);
          return true;
        });
      }
      assert.equal(providerCalls, limit);
      assert.deepEqual(resumed.attempts.usedOn(day), { automatic: limit, direct: 0 });
    } finally {
      resumed.db.close();
    }

    const reopened = open();
    try {
      await assert.rejects(() => reopened.send('read', ai, req), { kind: 'limit', reason: 'limit' });
      assert.equal(providerCalls, limit);
      assert.deepEqual(reopened.attempts.usedOn(day), { automatic: limit, direct: 0 });
    } finally {
      reopened.db.close();
    }
  }
});

test('settings table omits aiDailyItems while /api/ai/status still returns dailyItems', async (t) => {
  assert.equal(SETTINGS.some((item) => item.id === 'aiDailyItems'), false);
  assert.equal(settingOf('aiDailyItems'), undefined);

  const html = renderAiSettings({
    status: { state: 'ready', mode: 'background', label: 'Claude Code', model: 'haiku', usedToday: 3, dailyItems: 75, openedToday: 2, dailyOpened: 100, message: 'Fine' },
    learnt: [],
    failed: 0,
  });
  assert.equal(html.includes('id="ai-limit"'), false);
  assert.equal(html.includes('in the background,'), false);

  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-usage-3b-a-status-')));
  const started = [];
  t.after(async () => {
    for (const r of started.splice(0)) await r.stop();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  await fs.mkdir(path.join(dir, 'modules'), { recursive: true });
  const now = () => FIXED_NOW;
  const config = { format: CONFIG_FORMAT, ai: CLAUDE, interests: { status: 'chosen', topics: [] }, accounts: null, feeds: [FEED_A] };
  const store = await openFeedStore({ dataDir: dir, now });
  const running = await startFeature(
    createAiModule({ askClaude: async () => ({ text: '{"items":[]}' }), tickMs: 60_000, quietMs: 60_000, minBatch: 1 }),
    {
      dataDir: dir,
      store,
      readConfig: async () => structuredClone(config),
      getFeeds: async () => [FEED_A],
      now,
      settings: new JsonFile(path.join(dir, 'modules', 'ai.json'), { now }),
      onWarning: () => {},
    },
  );
  started.push(running);
  const callRoute = (route, body) => running.routes.find((r) => `${r.method} ${r.path}` === route).handle({ body, by: 'person' }).then((r) => r.body);

  await callRoute('POST /api/ai/settings', { dailyItems: 42 });
  const statusRes = await callRoute('GET /api/ai/status');
  assert.equal(statusRes.status.dailyItems, 42);
});

test('counterphase usage reads synthetic data folder read-only, prints one line and --json', async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-usage-3b-a-cli-')));
  const emptyDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-usage-3b-a-empty-')));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(emptyDir, { recursive: true, force: true });
  });

  const today = dayOf(Date.now());
  const store = await openFeedStore({ dataDir: dir });
  store.saveRecords({
    ai_state: {
      settings: { mode: 'background', dailyItems: 60, dailyOpened: 100, usageLevel: { version: 1, preset: 'standard', limit: 24 } },
      [`usage-${today}`]: {
        claude: {
          sorting: { calls: 5, in: 10_000, out: 2_345, cost: 0, estimated: 2 },
        },
      },
    },
  });
  for (let i = 1; i <= 5; i += 1) {
    const res = store.aiAttempts.reserve({
      id: `req-${i}`,
      day: today,
      at: Date.now(),
      limit: 24,
      automatic: true,
      job: 'read',
      role: 'sorting',
      origin: 'automatic',
    });
    assert.equal(res.ok, true);
    store.aiAttempts.settle(`req-${i}`, { outcome: 'answered' });
  }
  await store.close();

  const env = { ...process.env, COUNTERPHASE_DATA_DIR: dir };
  const { stdout: textOut } = await execFileAsync(process.execPath, [CLI_PATH, 'usage'], { env });
  assert.equal(textOut.trim(), '5 of 24 automatic requests · 12,345 tokens reported · 2 requests unreported');
  assert.equal(textOut.trim().split('\n').length, 1);

  const { stdout: jsonOut } = await execFileAsync(process.execPath, [CLI_PATH, 'usage', '--json'], { env });
  const parsed = JSON.parse(jsonOut);
  assert.equal(parsed.used, 5);
  assert.equal(parsed.limit, 24);
  assert.equal(parsed.tokens, 12345);
  assert.equal(parsed.unreported, 2);
  assert.equal(parsed.preset, 'custom');
  assert.equal(parsed.day, today);

  // Unlimited formatting omits "of {limit}" and formats thousands with commas.
  assert.equal(
    formatUsageLine({ used: 1200, limit: null, tokens: 987654, unreported: 1005 }),
    '1,200 automatic requests · 987,654 tokens reported · 1,005 requests unreported',
  );

  // Empty data folder: strictly read-only, creates no files.
  const { stdout: emptyOut } = await execFileAsync(process.execPath, [CLI_PATH, 'usage'], {
    env: { ...process.env, COUNTERPHASE_DATA_DIR: emptyDir },
  });
  assert.equal(emptyOut.trim(), '0 of 24 automatic requests · 0 tokens reported · 0 requests unreported');
  assert.deepEqual(await fs.readdir(emptyDir), []);
});

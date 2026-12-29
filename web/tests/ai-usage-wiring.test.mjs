import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { createAgentFirst } from '../server/modules/ai/agent-first.mjs';
import { AI_ATTEMPTS_TABLE, createAllowance, openAttempts } from '../server/modules/ai/attempts.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { createAsk, createSender, DAILY_LIMIT_MESSAGE } from '../server/modules/ai/jobs.mjs';
import { dayOf } from '../server/modules/ai/limits.mjs';

const FIXED_NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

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

async function withDesk(initialLevel, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-ai-wiring-'));
  const db = openTestDb(path.join(dir, 'attempts.sqlite'));
  try {
    let currentLevel = initialLevel;
    let seq = 0;
    const now = () => FIXED_NOW;
    const attempts = openAttempts(db, inOne(db));
    const allowance = createAllowance({
      attempts,
      level: () => currentLevel,
      now,
      newId: () => `attempt-${String(++seq).padStart(4, '0')}`,
    });
    const meter = {
      begin: async () => () => {},
    };
    const doors = {
      agents: { getItem: () => ({ id: 'item-1', title: 'Synthetic item' }) },
    };
    const abort = new AbortController();
    const desk = { doors, abort, meter, allowance };
    const send = createSender(desk);
    desk.send = send;
    const readRows = () => db.prepare('SELECT id, day, automatic, state, data FROM ai_attempts ORDER BY id ASC').all();
    await fn({
      db,
      desk,
      send,
      attempts,
      allowance,
      now,
      day: dayOf(FIXED_NOW),
      setLevel: (next) => { currentLevel = next; },
      readRows,
    });
  } finally {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const REQUEST = { ids: ['item-1'], systemPrompt: 'sys', prompt: 'hello' };

test('limit 2: two sends succeed, third throws daily limit AiError and provider is asked only twice', async () => {
  await withDesk({ preset: 'custom', limit: 2 }, async ({ send, attempts, day, readRows }) => {
    let asked = 0;
    const ai = {
      ask: async () => {
        asked += 1;
        return { text: 'ok', tokens: [10, 2] };
      },
    };

    const first = await send('read', ai, REQUEST);
    const second = await send('read', ai, REQUEST);
    assert.equal(first.text, 'ok');
    assert.equal(second.text, 'ok');

    await assert.rejects(
      () => send('read', ai, REQUEST),
      (err) => {
        assert.ok(err instanceof AiError);
        assert.equal(err.kind, 'limit');
        assert.equal(err.daily, true);
        assert.equal(err.reason, 'limit');
        assert.equal(err.message, DAILY_LIMIT_MESSAGE);
        return true;
      },
    );

    assert.equal(asked, 2);
    assert.deepEqual(attempts.usedOn(day), { automatic: 2, direct: 0 });
    const rows = readRows();
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => row.state === 'answered'));
  });
});

test('direct-person origin is never refused even at limit 0', async () => {
  await withDesk({ preset: 'off', limit: 0 }, async ({ send, attempts, day }) => {
    let asked = 0;
    const ai = {
      ask: async () => {
        asked += 1;
        return { text: 'ok', tokens: [10, 2] };
      },
    };

    const answer = await send('ask', ai, { ...REQUEST, origin: 'direct-person' });
    assert.equal(answer.text, 'ok');
    assert.equal(asked, 1);
    assert.deepEqual(attempts.usedOn(day), { automatic: 0, direct: 1 });
  });
});

test('unlimited (limit null) allows 30 sends and records usedOn = 30', async () => {
  await withDesk({ preset: 'unlimited', limit: null }, async ({ send, attempts, day }) => {
    let asked = 0;
    const ai = {
      ask: async () => {
        asked += 1;
        return { text: 'ok', tokens: [10, 2] };
      },
    };

    for (let i = 0; i < 30; i += 1) {
      const answer = await send('read', ai, REQUEST);
      assert.equal(answer.text, 'ok');
    }

    assert.equal(asked, 30);
    assert.deepEqual(attempts.usedOn(day), { automatic: 30, direct: 0 });
  });
});

test('failed provider call (AiError unusable) keeps its slot with state failed and no refund', async () => {
  await withDesk({ preset: 'custom', limit: 2 }, async ({ send, attempts, day, readRows }) => {
    const ai = {
      ask: async () => {
        throw new AiError('unusable', 'Garbled answer.');
      },
    };

    await assert.rejects(
      () => send('read', ai, REQUEST),
      (err) => err instanceof AiError && err.kind === 'unusable',
    );

    assert.deepEqual(attempts.usedOn(day), { automatic: 1, direct: 0 });
    const rows = readRows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].state, 'failed');
  });
});

test('AbortError settles slot as unknown and does not refund', async () => {
  await withDesk({ preset: 'custom', limit: 2 }, async ({ send, attempts, day, readRows }) => {
    const ai = {
      ask: async () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      },
    };

    await assert.rejects(
      () => send('read', ai, REQUEST),
      (err) => err.name === 'AbortError',
    );

    assert.deepEqual(attempts.usedOn(day), { automatic: 1, direct: 0 });
    const rows = readRows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].state, 'unknown');
  });
});

test('tool steps via talkInSteps charge one slot per provider ask', async () => {
  await withDesk({ preset: 'custom', limit: 5 }, async ({ send, attempts, day }) => {
    let asked = 0;
    const streamed = [];
    const ai = {
      ask: async () => {
        asked += 1;
        return { text: JSON.stringify({ answer: 'Direct synthetic answer.' }), tokens: [10, 2] };
      },
    };

    const answer = await send('ask', ai, {
      ...REQUEST,
      talk: {
        tools: [
          {
            definition: {
              name: 'lookup',
              description: 'Synthetic lookup tool',
              inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
            },
            run: async () => ({ ok: true }),
          },
        ],
        onText: (chunk) => streamed.push(chunk),
      },
    });

    assert.equal(answer.text, 'Direct synthetic answer.');
    assert.deepEqual(streamed, ['Direct synthetic answer.']);
    assert.equal(asked, 1);
    assert.equal(attempts.usedOn(day).automatic, asked);
  });
});

test('createAsk backup after temporary error uses two slots (one per provider ask)', async () => {
  await withDesk({ preset: 'custom', limit: 5 }, async ({ desk, attempts, day, readRows }) => {
    let askedA = 0;
    let askedB = 0;
    const aiA = {
      key: 'provider-a',
      label: 'Provider A',
      supported: true,
      ask: async () => {
        askedA += 1;
        throw new AiError('temporary', 'Busy right now.');
      },
    };
    const aiB = {
      key: 'provider-b',
      label: 'Provider B',
      supported: true,
      ask: async () => {
        askedB += 1;
        return { text: 'from backup', tokens: [10, 2] };
      },
    };

    const askDesk = {
      ...desk,
      limits: {
        provider: () => aiA,
        candidates: () => [aiA, aiB],
        blockedBy: () => null,
      },
      saved: { saveSoon: () => {} },
      store: { touch: () => {} },
    };

    const ask = createAsk(askDesk);
    const result = await ask('brief', REQUEST, { origin: 'automatic' });

    assert.deepEqual(result, { text: 'from backup', by: 'Provider B' });
    assert.equal(askedA, 1);
    assert.equal(askedB, 1);
    assert.deepEqual(attempts.usedOn(day), { automatic: 2, direct: 0 });
    const rows = readRows();
    assert.deepEqual(rows.map((r) => r.state), ['failed', 'answered']);
  });
});

test('cache hit in agentFirst.run charges 0 slots and skips provider ask', async () => {
  await withDesk({ preset: 'custom', limit: 5 }, async ({ send, allowance, attempts, day, now }) => {
    let asked = 0;
    const ai = {
      ask: async () => {
        asked += 1;
        return { text: 'cached-value', tokens: [10, 2] };
      },
    };

    const agentFirst = createAgentFirst({ now, allowance });

    const first = await agentFirst.run({
      area: 'brief',
      job: 'brief',
      cacheKey: 'brief-1',
      contentKey: 'hash-1',
      ask: async () => (await send('brief', ai, REQUEST)).text,
      fallback: () => 'fallback',
    });
    assert.equal(first.source, 'agent');
    assert.equal(first.value, 'cached-value');
    assert.equal(asked, 1);
    assert.equal(attempts.usedOn(day).automatic, 1);

    const second = await agentFirst.run({
      area: 'brief',
      job: 'brief',
      cacheKey: 'brief-1',
      contentKey: 'hash-1',
      ask: async () => (await send('brief', ai, REQUEST)).text,
      fallback: () => 'fallback',
    });
    assert.equal(second.source, 'cache');
    assert.equal(second.value, 'cached-value');
    assert.equal(asked, 1);
    assert.equal(attempts.usedOn(day).automatic, 1);
  });
});

test('agentFirst with allowance tracks db usage, enforces limits, treats unlimited as Infinity, and Off as over budget', async () => {
  await withDesk({ preset: 'custom', limit: 2 }, async ({ send, allowance, now, setLevel }) => {
    let changes = 0;
    const ai = { ask: async () => ({ text: 'ok', tokens: [10, 2] }) };
    const agentFirst = createAgentFirst({
      now,
      allowance,
      onChange: () => { changes += 1; },
    });

    assert.equal(agentFirst.callsToday(), 0);
    assert.equal(agentFirst.budget(), 2);
    assert.equal(agentFirst.isOverBudget(), false);

    // Outer recordCall / refundCall are no-ops on counts, only triggering onChange.
    agentFirst.recordCall('read');
    agentFirst.refundCall('read');
    assert.equal(agentFirst.callsToday(), 0);
    assert.equal(changes, 2);

    await send('read', ai, REQUEST);
    assert.equal(agentFirst.callsToday(), 1);
    assert.equal(agentFirst.isOverBudget(), false);

    await send('read', ai, REQUEST);
    assert.equal(agentFirst.callsToday(), 2);
    assert.equal(agentFirst.isOverBudget(), true);

    // Unlimited: never over budget.
    setLevel({ preset: 'unlimited', limit: null });
    assert.equal(agentFirst.budget(), Infinity);
    assert.equal(agentFirst.isOverBudget(), false);

    // Off (0): always over budget, run falls back with 'off'.
    setLevel({ preset: 'off', limit: 0 });
    assert.equal(agentFirst.budget(), 0);
    assert.equal(agentFirst.isOverBudget(), true);
    const offRun = await agentFirst.run({
      area: 'brief',
      job: 'brief',
      ask: async () => 'should-not-run',
      fallback: () => 'local-off',
    });
    assert.equal(offRun.source, 'fallback');
    assert.equal(offRun.reason, 'off');

    // Daily AiError thrown inside run() falls back with 'budget'.
    setLevel({ preset: 'custom', limit: 5 });
    const dailyFallback = await agentFirst.run({
      area: 'brief',
      job: 'brief',
      ask: async () => {
        throw new AiError('limit', DAILY_LIMIT_MESSAGE, { daily: true, reason: 'limit' });
      },
      fallback: () => 'local-budget',
    });
    assert.equal(dailyFallback.source, 'fallback');
    assert.equal(dailyFallback.reason, 'budget');
  });
});

test('storage failure during reserve throws daily limit AiError without calling provider', async () => {
  const failingAttempts = {
    reserve: () => { throw new Error('SQLITE_BUSY'); },
    settle: () => false,
    usedOn: () => { throw new Error('SQLITE_BUSY'); },
    prune: () => 0,
  };
  const allowance = createAllowance({
    attempts: failingAttempts,
    level: () => ({ preset: 'standard', limit: 25 }),
    now: () => FIXED_NOW,
  });
  assert.equal(allowance.usedToday(), 0);

  let asked = 0;
  const ai = {
    ask: async () => {
      asked += 1;
      return { text: 'ok', tokens: [10, 2] };
    },
  };
  const send = createSender({
    doors: { agents: { getItem: () => ({ id: 'item-1' }) } },
    abort: new AbortController(),
    meter: { begin: async () => () => {} },
    allowance,
  });

  await assert.rejects(
    () => send('read', ai, REQUEST),
    (err) => {
      assert.ok(err instanceof AiError);
      assert.equal(err.kind, 'limit');
      assert.equal(err.daily, true);
      assert.equal(err.reason, 'storage');
      assert.equal(err.message, DAILY_LIMIT_MESSAGE);
      return true;
    },
  );
  assert.equal(asked, 0);
});

test('the daily notice counts automatic attempts across providers and clears when raised', async () => {
  await withDesk({ preset: 'custom', limit: 2 }, async ({ send, allowance, now, setLevel }) => {
    const first = createAgentFirst({ now, allowance });
    const ask = async () => ({ text: 'ok' });
    await send('brief', { account: 'claude', ask }, REQUEST);
    await send('ask', { account: 'codex', ask }, { ...REQUEST, origin: 'direct-person' });
    assert.equal(first.fallbackSummary().budgetUsedUp, false);
    await send('brief', { account: 'codex', ask }, REQUEST);
    assert.match(first.fallbackSummary().budgetLine, /2 automatic requests today across all models/);
    setLevel({ preset: 'custom', limit: 3 });
    assert.equal(first.fallbackSummary().budgetUsedUp, false);
  });
});

test('Codex Ask sends structured decisions through Counterphase and rejects invalid arguments', async () => {
  await withDesk({ preset: 'custom', limit: 1 }, async ({ send, allowance }) => {
    const added = [];
    const talk = { onText() {}, tools: [{
      definition: { name: 'add_reminder', description: 'Add reminder', inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } },
      run: async ({ title }) => { added.push(title); return 'ok'; },
    }] };
    const request = { ...REQUEST, origin: 'direct-person', talk };
    const codex = { account: 'codex', async ask({ codexOutputSchema, prompt }) {
      assert.deepEqual(codexOutputSchema.properties.operation.enum, ['answer', 'add_reminder']);
      return { text: JSON.stringify(prompt.includes('<done>') ? { operation: 'answer', value: 'Added.' } : { operation: 'add_reminder', value: '{"title":"Eggs"}' }) };
    } };
    assert.equal((await send('ask', codex, request)).text, 'Added.');
    for (const text of ['{"operation":"add_reminder","value":"invalid"}', '{"operation":"shell","value":"{}"}']) {
      await assert.rejects(send('ask', { ...codex, ask: async () => ({ text }) }, request), { kind: 'unusable' });
    }
    assert.deepEqual(added, ['Eggs']);
    assert.equal(allowance.usedToday(), 0);
  });
});

test('sender shutdown waits for a provider and its meter even if the caller stopped waiting', async () => {
  const abort = new AbortController();
  const entered = Promise.withResolvers();
  const cleanup = Promise.withResolvers();
  const events = [];
  const send = createSender({
    doors: { agents: { getItem: () => ({ id: 'item-1' }) } },
    abort,
    meter: { begin: async () => (_answer, error) => events.push(error?.name) },
  });
  const ai = { ask: async ({ signal }) => {
    entered.resolve();
    await cleanup.promise;
    signal.throwIfAborted();
  } };
  const request = assert.rejects(send('read', ai, REQUEST), { name: 'AbortError' });
  await entered.promise;
  abort.abort();
  const closing = send.finished().then(() => events.push('closed'));
  await Promise.resolve();
  assert.deepEqual(events, []);
  cleanup.resolve();
  await closing;
  await request;
  assert.deepEqual(events, ['AbortError', 'closed']);
});

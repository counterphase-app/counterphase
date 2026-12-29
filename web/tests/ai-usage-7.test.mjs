import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { bindKey, askCloud, SERVICES } from '../server/modules/ai/cloud.mjs';
import { readTokens } from '../server/modules/ai/claude-code.mjs';
import { readCodexTurns } from '../server/modules/ai/codex.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { createMeter } from '../server/modules/ai/meter.mjs';
import { createRoutes } from '../server/modules/ai/routes.mjs';
import { createUsage } from '../server/modules/ai/usage.mjs';
import { dayOf } from '../server/modules/ai/limits.mjs';
import { askLocalModel } from '../server/modules/ai/local-model.mjs';
import { accumulateTurnUsage, normalizeUsage } from '../server/modules/ai/usage-normalize.mjs';
import { formatUsageLine, readUsageSummary } from '../counterphase.mjs';

const FIXED_NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

/** A local HTTP server that returns JSON from `handler(req, body)`. */
async function withHttpServer(t, handler) {
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    let status = 200;
    let answer = {};
    try {
      [status, answer] = await handler(req, body) || [200, {}];
    } catch {
      status = 500;
      answer = {};
    }
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(typeof answer === 'string' ? answer : JSON.stringify(answer));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}` };
}

test('normalizeUsage: Anthropic and Claude add cache fields once, never twice', () => {
  assert.deepEqual(
    normalizeUsage('anthropic', { model: 'claude-haiku-5-5', usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 10, cache_read_input_tokens: 20 } }),
    { reported: true, partial: false, inputTokens: 130, outputTokens: 50, totalTokens: 180, tokens: [130, 50], model: 'claude-haiku-5-5' },
  );
  assert.deepEqual(
    readTokens({ input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 10, cache_read_input_tokens: 20 }),
    [130, 50],
  );
  assert.equal(readTokens({ cache_read_input_tokens: 20 }), undefined);
});

test('normalizeUsage: OpenAI and Codex never add cached or reasoning tokens again', () => {
  assert.deepEqual(
    normalizeUsage('openai', {
      model: 'gpt-6-luna',
      usage: { prompt_tokens: 100, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 30 }, completion_tokens_details: { reasoning_tokens: 20 }, total_tokens: 150 },
    }),
    { reported: true, partial: false, inputTokens: 100, outputTokens: 50, totalTokens: 150, tokens: [100, 50], model: 'gpt-6-luna' },
  );
  assert.deepEqual(
    normalizeUsage('codex', { usage: { input_tokens: 120, output_tokens: 30, cached_input_tokens: 40, reasoning_output_tokens: 10 } }),
    { reported: true, partial: false, inputTokens: 120, outputTokens: 30, totalTokens: 150, tokens: [120, 30] },
  );
  // A provider total is preferred only when it is not smaller than the parts.
  assert.deepEqual(
    normalizeUsage('openai', { usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 90 } }),
    { reported: true, partial: false, inputTokens: 100, outputTokens: 50, totalTokens: 150, tokens: [100, 50] },
  );
});

test('normalizeUsage: Google adds thoughts to candidates once and prefers totalTokenCount', () => {
  assert.deepEqual(
    normalizeUsage('google', { modelVersion: 'gemini-4-neon', usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, thoughtsTokenCount: 20, totalTokenCount: 170 } }),
    { reported: true, partial: false, inputTokens: 100, outputTokens: 70, totalTokens: 170, tokens: [100, 70], model: 'gemini-4-neon' },
  );
  // A missing candidate count does not fabricate output from thoughts alone.
  assert.deepEqual(
    normalizeUsage('google', { usageMetadata: { promptTokenCount: 100, thoughtsTokenCount: 20 } }),
    { reported: false, partial: true, inputTokens: 100 },
  );
});

test('normalizeUsage: Ollama and LM Studio read their own fields', () => {
  assert.deepEqual(
    normalizeUsage('ollama', { model: 'llama3', prompt_eval_count: 11, eval_count: 4 }),
    { reported: true, partial: false, inputTokens: 11, outputTokens: 4, totalTokens: 15, tokens: [11, 4], model: 'llama3' },
  );
  assert.deepEqual(
    normalizeUsage('lmstudio', { model: 'local-model', usage: { prompt_tokens: 12, completion_tokens: 6 } }),
    { reported: true, partial: false, inputTokens: 12, outputTokens: 6, totalTokens: 18, tokens: [12, 6], model: 'local-model' },
  );
});

test('normalizeUsage: partial, cost-only, missing, and invalid reports', () => {
  assert.deepEqual(normalizeUsage('openai', { usage: { total_tokens: 500 } }), { reported: true, partial: true, totalTokens: 500 });
  assert.deepEqual(normalizeUsage('openai', { usage: { prompt_tokens: 100 } }), { reported: false, partial: true, inputTokens: 100 });
  assert.deepEqual(normalizeUsage('openrouter', { usage: { cost: 0.0042 } }), { reported: false, partial: false, cost: 0.0042 });
  assert.deepEqual(normalizeUsage('openai', { usage: { prompt_tokens: -5, completion_tokens: NaN, total_tokens: Infinity } }), { reported: false, partial: false });
  assert.deepEqual(normalizeUsage('openai', {}), { reported: false, partial: false });
  assert.deepEqual(normalizeUsage('openai', null), { reported: false, partial: false });
  assert.deepEqual(normalizeUsage('openai', { usage: null }), { reported: false, partial: false });
});

test('accumulateTurnUsage: distinct turns are summed, duplicates are not double-counted', () => {
  const events = [
    { type: 'turn.completed', turn_id: 'turn-1', usage: { input_tokens: 10, output_tokens: 5 } },
    { type: 'turn.completed', turn_id: 'turn-1', usage: { input_tokens: 10, output_tokens: 5 } },
    { type: 'turn.completed', turn_id: 'turn-2', usage: { input_tokens: 20, output_tokens: 8, cached_input_tokens: 100 } },
    { type: 'turn.completed', turn_id: 'turn-3', usage: { total_tokens: 50 } },
  ];
  assert.deepEqual(readCodexTurns(events), { reported: true, partial: false, inputTokens: 30, outputTokens: 13, totalTokens: 93, tokens: [30, 13] });
  assert.deepEqual(accumulateTurnUsage([{ id: 'x', usage: { input_tokens: 1, output_tokens: 1 } }, { id: 'x', usage: { input_tokens: 1, output_tokens: 1 } }]), { reported: true, partial: false, inputTokens: 1, outputTokens: 1, totalTokens: 2, tokens: [1, 1] });
  assert.deepEqual(accumulateTurnUsage([{ turn_id: 'a' }], 'codex'), { reported: false, partial: true });
  assert.deepEqual(accumulateTurnUsage([], 'codex'), { reported: false, partial: false });
});

test('askCloud reports cached, reasoning, total, cost-only, total-only, and missing usage', async (t) => {
  let reply = {};
  const { url } = await withHttpServer(t, async (req) => {
    if (req.method === 'GET') return [200, { data: [] }];
    return [200, reply];
  });
  const services = Object.fromEntries(Object.entries(SERVICES).map(([id, service]) => [id, { ...service, address: url }]));
  const ask = (provider) => askCloud({
    provider, model: 'model-1', systemPrompt: 'Sort these.', prompt: 'the article text', schema: {}, signal: new AbortController().signal, services,
    getKey: async () => (provider === 'custom' ? bindKey(url, 'key') : 'key'), ...(provider === 'custom' ? { address: url } : {}),
  });

  reply = { content: [{ type: 'text', text: 'yes' }], usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 10, cache_read_input_tokens: 20 } };
  const anthropic = await ask('anthropic');
  assert.deepEqual(anthropic.tokens, [130, 50]);
  assert.equal(anthropic.usage.totalTokens, 180);

  reply = { choices: [{ message: { content: 'yes' } }], usage: { prompt_tokens: 100, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 30 }, completion_tokens_details: { reasoning_tokens: 20 }, total_tokens: 150 } };
  const openai = await ask('openai');
  assert.deepEqual(openai.tokens, [100, 50]);
  assert.equal(openai.usage.totalTokens, 150);

  reply = { candidates: [{ content: { parts: [{ text: 'yes' }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, thoughtsTokenCount: 20, totalTokenCount: 170 } };
  const google = await ask('google');
  assert.deepEqual(google.tokens, [100, 70]);
  assert.equal(google.usage.totalTokens, 170);

  reply = { choices: [{ message: { content: 'yes' } }], usage: { cost: 0.0042 } };
  const openrouter = await ask('openrouter');
  assert.equal(openrouter.tokens, undefined);
  assert.equal(openrouter.cost, 0.0042);
  assert.equal(openrouter.usage.reported, false);
  assert.equal(openrouter.usage.cost, 0.0042);

  reply = { choices: [{ message: { content: 'yes' } }], usage: { total_tokens: 500 } };
  const customTotal = await ask('custom');
  assert.equal(customTotal.tokens, undefined);
  assert.equal(customTotal.usage.reported, true);
  assert.equal(customTotal.usage.partial, true);
  assert.equal(customTotal.usage.totalTokens, 500);

  reply = { choices: [{ message: { content: 'yes' } }] };
  const customMissing = await ask('custom');
  assert.equal(customMissing.tokens, undefined);
  assert.equal(customMissing.usage.reported, false);
  assert.equal(customMissing.usage.partial, false);
});

test('askLocalModel reports Ollama and LM Studio usage, and keeps missing usage unreported', async (t) => {
  let reply = {};
  const { url } = await withHttpServer(t, async (req) => {
    if (req.method === 'GET') {
      if (req.url === '/api/tags') return [200, { models: [{ name: 'model-1' }] }];
      if (req.url === '/v1/models') return [200, { data: [{ id: 'model-1' }] }];
      return [404, {}];
    }
    return [200, reply];
  });
  const port = new URL(url).port;
  const servers = {
    ollama: { label: 'Ollama', port, path: '/api/tags', names: (doc) => doc?.models?.map((model) => model?.name) },
    lmstudio: { label: 'LM Studio', port, path: '/v1/models', names: (doc) => doc?.data?.map((model) => model?.id) },
  };
  const ask = (server) => askLocalModel({ server, model: 'model-1', systemPrompt: 'Sort these.', prompt: 'the article text', signal: new AbortController().signal, servers });

  reply = { message: { content: 'yes' }, prompt_eval_count: 11, eval_count: 4, model: 'model-1' };
  const ollama = await ask('ollama');
  assert.deepEqual(ollama.tokens, [11, 4]);
  assert.equal(ollama.usage.totalTokens, 15);
  assert.equal(ollama.model, 'model-1');

  reply = { choices: [{ message: { content: 'yes' } }], usage: { prompt_tokens: 12, completion_tokens: 6 }, model: 'model-1' };
  const lmstudio = await ask('lmstudio');
  assert.deepEqual(lmstudio.tokens, [12, 6]);
  assert.equal(lmstudio.usage.totalTokens, 18);

  reply = { message: { content: 'yes' } };
  const missing = await ask('ollama');
  assert.equal(missing.tokens, undefined);
  assert.equal(missing.usage.reported, false);
});

function meterDesk({ price } = {}) {
  const data = { days: {}, windows: {} };
  const desk = {
    data,
    now: () => FIXED_NOW,
    abort: new AbortController(),
    config: {},
    saved: { save: async () => {}, saveSoon: () => {} },
    meter: null,
  };
  desk.meter = createMeter(desk);
  return desk;
}

test('meter settles cost-only, total-only, and missing reports accurately', async () => {
  const desk = meterDesk();
  const meter = desk.meter;
  const prefix = `usage-${dayOf(FIXED_NOW)}`;
  const meta = { job: 'read', role: 'sorting', origin: 'automatic' };

  const costOnly = await meter.begin({ account: 'openrouter', model: 'model-1', price: [1, 2] }, 'sorting', 300, meta);
  costOnly({ text: 'yes', cost: 0.002, usage: { reported: false, partial: false, cost: 0.002 } });
  let report = meter.report(prefix);
  assert.equal(report.calls, 1);
  assert.equal(report.totalTokens, 0);
  assert.equal(report.unreported, 1);
  assert.equal(report.reported, 0);
  assert.equal(report.cost, 0.002);
  assert.deepEqual(meter.total(prefix), { calls: 1, tokens: 0, cost: 0.002, estimated: 0 });

  const totalOnly = await meter.begin({ account: 'openai', model: 'model-1', price: null }, 'sorting', 300, meta);
  totalOnly({ text: 'yes', usage: { reported: true, partial: true, totalTokens: 500 } });
  report = meter.report(prefix);
  assert.equal(report.calls, 2);
  assert.equal(report.totalTokens, 500);
  assert.equal(report.unreported, 1, 'cost-only stays unreported');
  assert.equal(report.reported, 1, 'total-only is reported');
  assert.deepEqual(meter.total(prefix), { calls: 2, tokens: 500, cost: 0.002, estimated: 1 });

  const missing = await meter.begin({ account: 'openai', model: 'model-1', price: null }, 'sorting', 300, meta);
  missing({ text: 'yes' });
  report = meter.report(prefix);
  assert.equal(report.calls, 3);
  assert.equal(report.unreported, 2, 'cost-only and missing are both unreported');
  assert.equal(report.reported, 1);
});

test('meter breakdowns are by origin, role, job, provider, and actual model, with no content', async () => {
  const desk = meterDesk();
  const meter = desk.meter;
  const prefix = `usage-${dayOf(FIXED_NOW)}`;
  const settle = await meter.begin({ account: 'openai', model: 'provisional-model', price: null }, 'sorting', 300, { job: 'read', role: 'sorting', origin: 'automatic' });
  settle({ text: 'yes', tokens: [100, 20], model: 'actual-model' });
  const report = meter.report(prefix);
  const bucket = { calls: 1, inputTokens: 100, outputTokens: 20, totalTokens: 120, reported: 1, unreported: 0, cost: 0, estimatedCost: 0 };
  assert.deepEqual(report.byOrigin, { automatic: bucket });
  assert.deepEqual(report.byRole, { sorting: bucket });
  assert.deepEqual(report.byJob, { read: bucket });
  assert.deepEqual(report.byProvider, { openai: bucket });
  assert.deepEqual(report.byModel, { 'actual-model': bucket });
  assert.equal(Object.hasOwn(report.byModel['actual-model'], 'content'), false);
  assert.equal(JSON.stringify(report).includes('yes'), false, 'no item content is recorded');
});

test('legacy meter entries fall back to estimated for unreported', () => {
  const desk = meterDesk();
  const meter = desk.meter;
  const prefix = `usage-${dayOf(FIXED_NOW)}`;
  desk.data.days[prefix] = { claude: { sorting: { calls: 5, in: 10_000, out: 2_345, cost: 0, estimated: 2 } } };
  assert.deepEqual(meter.total(prefix), { calls: 5, tokens: 12_345, cost: 0, estimated: 2 });
  const report = meter.report(prefix);
  assert.equal(report.totalTokens, 12_345);
  assert.equal(report.unreported, 2);
  assert.equal(report.reported, 3);
});

test('usage.overview keeps its existing keys and adds today and month reports', async () => {
  const desk = meterDesk();
  const meter = desk.meter;
  const ai = { account: 'openai', label: 'OpenAI', supported: true };
  const usageDesk = {
    data: desk.data,
    now: () => FIXED_NOW,
    config: { ai, aiFor: {}, aiBackup: null },
    meter,
    describe: (one) => (one ? { id: one.account, label: one.label, kind: 'key', supported: true } : undefined),
    limits: { blockedBy: () => null },
    agentFirst: { savedToday: () => 0, metrics: () => ({ calls: { savedByJob: {} } }) },
  };
  const usage = createUsage(usageDesk);
  const overview = usage.overview();
  assert.ok(Array.isArray(overview.ais));
  assert.ok(Array.isArray(overview.uses));
  assert.ok(overview.saved);
  assert.deepEqual(overview.today, meter.report(`usage-${dayOf(FIXED_NOW)}`));
  assert.deepEqual(overview.month, meter.report(meter.month()));
});

test('GET /api/ai/metrics adds usage without dropping agent-first fields', async () => {
  const routes = createRoutes({
    store: {},
    now: () => FIXED_NOW,
    data: {},
    readConfig: async () => ({}),
    agentFirst: { metrics: () => ({ calls: { savedByJob: { brief: 3 } } }) },
    usage: { overview: () => ({ today: { calls: 1 }, month: {} }) },
  });
  const route = routes.find(({ path }) => path === '/api/ai/metrics');
  const { body } = await route.handle({});
  assert.equal(body.ok, true);
  assert.deepEqual(body.calls, { savedByJob: { brief: 3 } });
  assert.deepEqual(body.usage, { today: { calls: 1 }, month: {} });
});

test('counterphase usage reports cost-only and missing rows as unreported, and legacy rows as estimated', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-usage-7-cli-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = await openFeedStore({ dataDir: dir, now: () => FIXED_NOW });
  const today = dayOf(FIXED_NOW);
  store.saveRecords({
    ai_state: {
      settings: { mode: 'background', dailyItems: 60, dailyOpened: 100, usageLevel: { version: 1, preset: 'standard', limit: 24 } },
      [`usage-${today}`]: {
        claude: { sorting: { calls: 5, in: 10_000, out: 2_345, cost: 0, estimated: 2 } },
        openrouter: { sorting: { calls: 1, in: 0, out: 0, cost: 0.0042, estimated: 0, unreported: 1 } },
        openai: { sorting: { calls: 1, in: 0, out: 0, cost: 0, estimated: 1, unreported: 1 } },
      },
    },
  });
  await store.close();

  const summary = await readUsageSummary({ dataDir: dir, now: () => FIXED_NOW });
  assert.equal(summary.day, today);
  assert.equal(summary.preset, 'custom', 'preserves the former Standard limit');
  assert.equal(summary.used, 0);
  assert.equal(summary.limit, 24);
  assert.equal(summary.tokens, 12_345, 'legacy in+out plus new zero-token rows');
  assert.equal(summary.unreported, 4, 'legacy estimated plus cost-only and missing rows');
  assert.equal(
    formatUsageLine({ used: 7, limit: 24, tokens: 12_345, unreported: 4 }),
    '7 of 24 automatic requests · 12,345 tokens reported · 4 requests unreported',
  );
});

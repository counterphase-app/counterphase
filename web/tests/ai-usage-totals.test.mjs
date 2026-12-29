/**
 * Running AI usage totals (Today + Since <date>) surviving pruning, day rollover, missing usage,
 * backfill for existing profiles, person-only boundary, and widget/Settings rendering.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createMeter, LIFETIME_KEY, restoreLifetime } from '../server/modules/ai/meter.mjs';
import { createUsage } from '../server/modules/ai/usage.mjs';
import { createSaved, readSaved } from '../server/modules/ai/saved.mjs';
import { normalizeUsage } from '../server/modules/ai/usage-normalize.mjs';
import { compactTokens, formatSinceDay, renderAiWidget, renderUsage } from '../src/panel/aiUsage.js';

function memoryStore(initial = {}) {
  const tables = { ai_state: {}, ai_results: {}, ai_signals: {}, taste_choices: {}, local_labels: {}, label_rules: {}, label_priorities: {}, ...initial };
  return {
    tables,
    readRecords: (name) => ({ ...(tables[name] || {}) }),
    saveRecords: (patch) => {
      for (const [k, v] of Object.entries(patch)) tables[k] = structuredClone(v);
    },
    cleanBasis: () => {},
    touch: () => {},
  };
}

function makeDesk({ store, clock, data }) {
  const desk = {
    store,
    data,
    now: () => clock.ms,
    abort: new AbortController(),
    config: { ai: { type: 'claude', model: 'haiku' }, aiFor: {}, aiBackup: null, aiBackupFor: {} },
    describe: () => ({ account: 'claude', label: 'Claude Code', model: 'haiku', supported: true, staysLocal: false, isBilled: false }),
    limits: { blockedBy: () => null, provider: () => ({ account: 'claude', label: 'Claude Code', supported: true }) },
    events: { forgetOldEvents: () => {} },
    taste: { tables: () => ({}) },
    progressFlushMs: 0,
  };
  desk.saved = createSaved(desk);
  desk.meter = createMeter(desk);
  desk.usage = createUsage(desk);
  return desk;
}

test('today and lifetime totals record provider usage blocks, handle missing usage, roll over days, and survive pruning + reload', async () => {
  const clock = { ms: new Date(2026, 11, 14, 10, 0, 0).getTime() }; // 2026-12-14 local
  const store = memoryStore();
  const { data } = await readSaved({ store, settings: { read: async () => null }, now: () => clock.ms });
  const desk = makeDesk({ store, clock, data });
  const ai = { account: 'claude', label: 'Claude Code', model: 'haiku', isBilled: false };

  // 1. Stand-in Claude Code usage block (input + cached + output) under Sorting role
  const claudeUsage = normalizeUsage('claude', {
    model: 'claude-haiku-4-5',
    usage: { input_tokens: 1_000, cache_read_input_tokens: 500, output_tokens: 200 },
  });
  const end1 = await desk.meter.begin(ai, 'sorting', 4000, { role: 'sorting', job: 'read', origin: 'automatic' });
  end1({ text: 'ok', model: claudeUsage.model, tokens: claudeUsage.tokens, usage: claudeUsage });

  // 2. Stand-in Codex/OpenAI usage block under Intelligence role
  const codexUsage = normalizeUsage('codex', {
    model: 'gpt-6-luna',
    usage: { prompt_tokens: 2_000, completion_tokens: 300 },
  });
  const end2 = await desk.meter.begin(ai, 'brief', 6000, { role: 'intelligence', job: 'brief', origin: 'automatic' });
  end2({ text: 'ok', model: codexUsage.model, tokens: codexUsage.tokens, usage: codexUsage });

  // 3. Missing-usage answer: request counted as unreported, zero tokens estimated
  const end3 = await desk.meter.begin(ai, 'ask', 1000, { role: 'intelligence', job: 'ask', origin: 'direct' });
  end3({ text: 'ok' });

  const day1 = desk.usage.overview({ isPerson: true });
  assert.equal(day1.today.calls, 3);
  assert.equal(day1.today.inputTokens, 3_500);
  assert.equal(day1.today.outputTokens, 500);
  assert.equal(day1.today.totalTokens, 4_000);
  assert.equal(day1.today.unreported, 1);

  assert.equal(day1.lifetime.since, '2026-12-14');
  assert.equal(day1.lifetime.calls, 3);
  assert.equal(day1.lifetime.inputTokens, 3_500);
  assert.equal(day1.lifetime.outputTokens, 500);
  assert.equal(day1.lifetime.totalTokens, 4_000);
  assert.equal(day1.lifetime.unreported, 1);
  assert.equal(day1.lifetime.byRole.sorting.calls, 1);
  assert.equal(day1.lifetime.byRole.sorting.totalTokens, 1_700);
  assert.equal(day1.lifetime.byRole.intelligence.calls, 2);
  assert.equal(day1.lifetime.byRole.intelligence.totalTokens, 2_300);
  assert.equal(day1.lifetime.byRole.intelligence.unreported, 1);

  // Person-only: non-person overview never exposes today or lifetime token figures
  const agentView = desk.usage.overview({ isPerson: false });
  assert.equal(agentView.today, undefined);
  assert.equal(agentView.lifetime, undefined);

  // 4. Day rollover (next local day: 2026-12-15)
  clock.ms = new Date(2026, 11, 15, 9, 0, 0).getTime();
  const afterRollover = desk.usage.overview({ isPerson: true });
  assert.equal(afterRollover.today.calls, 0);
  assert.equal(afterRollover.today.totalTokens, 0);
  assert.equal(afterRollover.lifetime.since, '2026-12-14');
  assert.equal(afterRollover.lifetime.calls, 3);
  assert.equal(afterRollover.lifetime.totalTokens, 4_000);

  const end4 = await desk.meter.begin(ai, 'sorting', 2000, { role: 'sorting', job: 'mail', origin: 'automatic' });
  const day2Usage = normalizeUsage('anthropic', { usage: { input_tokens: 800, output_tokens: 200 } });
  end4({ text: 'ok', tokens: day2Usage.tokens, usage: day2Usage });

  // 5. Advance 90 days so meter.prune() deletes all old usage-YYYY-MM-DD records, save and reload
  clock.ms = new Date(2027, 2, 20, 12, 0, 0).getTime();
  desk.meter.prune();
  assert.deepEqual(Object.keys(desk.data.days), [], 'old day records were pruned');
  await desk.saved.save();
  assert.ok(store.tables.ai_state[LIFETIME_KEY], 'lifetime counter persisted as its own ai_state key');

  const reloaded = await readSaved({ store, settings: { read: async () => null }, now: () => clock.ms });
  const desk2 = makeDesk({ store, clock, data: reloaded.data });
  const survived = desk2.usage.overview({ isPerson: true });
  assert.equal(survived.today.calls, 0);
  assert.equal(survived.lifetime.since, '2026-12-14');
  assert.equal(survived.lifetime.calls, 4);
  assert.equal(survived.lifetime.inputTokens, 4_300);
  assert.equal(survived.lifetime.outputTokens, 700);
  assert.equal(survived.lifetime.totalTokens, 5_000);
  assert.equal(survived.lifetime.unreported, 1);
  assert.equal(survived.lifetime.byRole.sorting.calls, 2);
  assert.equal(survived.lifetime.byRole.sorting.totalTokens, 2_700);
});

test('existing profiles without a lifetime counter backfill from earliest remaining day record', () => {
  const legacyDays = {
    'usage-2026-12-18': {
      claude: {
        sorting: { calls: 10, in: 5000, out: 1000, cost: 0, estimated: 0, unreported: 0, by: { role: { sorting: { calls: 10, inputTokens: 5000, outputTokens: 1000, totalTokens: 6000, reported: 10, unreported: 0, cost: 0 } } } },
      },
    },
    'usage-2026-12-14': {
      claude: {
        brief: { calls: 2, in: 3000, out: 500, cost: 0, estimated: 0, unreported: 1, by: { role: { intelligence: { calls: 2, inputTokens: 3000, outputTokens: 500, totalTokens: 3500, reported: 1, unreported: 1, cost: 0 } } } },
      },
    },
  };
  const life = restoreLifetime(undefined, legacyDays);
  assert.equal(life.since, '2026-12-14');
  assert.equal(life.calls, 12);
  assert.equal(life.inputTokens, 8000);
  assert.equal(life.outputTokens, 1500);
  assert.equal(life.totalTokens, 9500);
  assert.equal(life.unreported, 1);
  assert.equal(life.byRole.sorting.calls, 10);
  assert.equal(life.byRole.intelligence.calls, 2);
});

test('Glance widget and Settings usage render compact Today + Since lines, hover full totals, missing-count note, and role split', () => {
  assert.equal(compactTokens(950), '950');
  assert.equal(compactTokens(1_240_000), '1.2M');
  assert.equal(compactTokens(18_420_000), '18.4M');
  assert.equal(formatSinceDay('2026-12-14', new Date(2026, 11, 22).getTime()), '14 Dec');

  const usage = {
    ais: [{ id: 'claude', label: 'Claude Code', kind: 'plan', today: { calls: 258, cost: 0 }, month: { calls: 4310, cost: 0 } }],
    uses: [],
    today: {
      calls: 258,
      inputTokens: 1_000_000,
      outputTokens: 200_000,
      totalTokens: 1_200_000,
      unreported: 0,
      cost: 0,
      byRole: {
        sorting: { calls: 200, inputTokens: 800_000, outputTokens: 100_000, totalTokens: 900_000, unreported: 0 },
        intelligence: { calls: 58, inputTokens: 200_000, outputTokens: 100_000, totalTokens: 300_000, unreported: 0 },
      },
    },
    lifetime: {
      since: '2026-12-14',
      calls: 4310,
      inputTokens: 15_000_000,
      outputTokens: 3_400_000,
      totalTokens: 18_400_000,
      unreported: 2,
      cost: 0,
      byRole: {
        sorting: { calls: 3500, inputTokens: 12_000_000, outputTokens: 2_000_000, totalTokens: 14_000_000, unreported: 0 },
        intelligence: { calls: 810, inputTokens: 3_000_000, outputTokens: 1_400_000, totalTokens: 4_400_000, unreported: 2 },
      },
    },
  };

  const widgetHtml = renderAiWidget({ server: { ai: { usage } } });
  assert.match(widgetHtml, /Today: 258 requests · 1\.2M tokens/);
  assert.match(widgetHtml, /Since 14 Dec: 4,310 requests · 18\.4M tokens \(some not counted\)/);
  assert.match(widgetHtml, /title="Today: 258 requests · 1,200,000 tokens \(1,000,000 in, 200,000 out\)"/);
  assert.match(widgetHtml, /title="Since 14 Dec: 4,310 requests · 18,400,000 tokens \(15,000,000 in, 3,400,000 out\) · 2 requests without counts"/);
  assert.doesNotMatch(widgetHtml, /<h4>By role<\/h4>/, 'compact widget omits per-role split');

  const expandedHtml = renderUsage(usage, { isShort: false });
  assert.match(expandedHtml, /<h4>By role<\/h4>/);
  assert.match(expandedHtml, /Sorting[\s\S]*Today: 200 requests · 900k tokens[\s\S]*Since 14 Dec: 3,500 requests · 14M tokens/);
  assert.match(expandedHtml, /Intelligence[\s\S]*Today: 58 requests · 300k tokens[\s\S]*Since 14 Dec: 810 requests · 4\.4M tokens \(some not counted\)/);
});

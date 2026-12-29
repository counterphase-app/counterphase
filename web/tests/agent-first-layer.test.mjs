/**
 * Step 0: Shared agent-first sorting layer — batch & content-hash cache, daily call budget,
 * fast / slow / absent / over-budget fake agent fallbacks, quiet FALLBACK_NOTE, local
 * calls/day + time-to-Brief metrics, and privacy gate. Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BUDGET_EXHAUSTED_COMPACT,
  BUDGET_EXHAUSTED_NOTE,
  contentHash,
  createAgentFirst,
  DEFAULT_AGENT_TIMEOUT_MS,
  DEFAULT_DAILY_CALL_BUDGET,
  FALLBACK_NOTE,
  FALLBACK_TOOLTIP,
  filterPublicForAgent,
  formatAgentSortingBudget,
  isItemOpenForAgent,
} from '../server/modules/ai/agent-first.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { renderAiNotice, renderFallbackMeta } from '../src/places/brief/views.js';
import { plainWhy, whyOf } from '../src/shared/parts.js';
import { renderAiSettings } from '../src/places/settings/aiSettings.js';
import { SETTINGS } from '../src/places/settings/table.js';
import { CLAUDE, setUp, T0, until } from './server-ai-helpers.mjs';

const DAY_MS = 86_400_000;

const synthItem = (id, extra = {}) => ({
  id,
  kind: 'reading',
  title: `Synthetic story ${id}`,
  excerpt: `Excerpt for ${id}`,
  body: `Body text for ${id} about harbour boats and timber joinery.`,
  author: 'Alex Finch',
  sourceLabel: 'Alder Press',
  publishedAt: T0 - 60_000,
  ...extra,
});

test('batch & cache: sends only new or changed items by id + content hash', async () => {
  const clock = { at: T0 };
  const data = { agentSortingBudget: 10 };
  const layer = createAgentFirst({ now: () => clock.at, data, timeoutMs: 200 });
  const sentBatches = [];

  const runBatch = (items) => layer.run({
    area: 'feed',
    job: 'read',
    scope: 'feed-sort',
    items,
    ask: async ({ pending }) => {
      sentBatches.push(pending.map(({ item }) => item.id));
      const out = new Map();
      for (const { item, hash } of pending) {
        const value = { score: 75, by: 'fake-agent' };
        layer.setCached('feed-sort', item.id, hash, value);
        out.set(item.id, value);
      }
      return out;
    },
    fallback: () => 'fallback-rules',
  });

  const a = synthItem('item-a');
  const b = synthItem('item-b');

  // First pass: both items are new -> sent in 1 call.
  const first = await runBatch([a, b]);
  assert.equal(first.source, 'agent');
  assert.deepEqual(sentBatches, [['item-a', 'item-b']]);
  assert.equal(layer.callsToday(), 1);

  // Second pass with unchanged items -> 100% cache hit, 0 new calls.
  const second = await runBatch([a, b]);
  assert.equal(second.source, 'cache');
  assert.equal(second.cached.size, 2);
  assert.equal(sentBatches.length, 1);
  assert.equal(layer.callsToday(), 1);

  // Third pass: item-b changed content + item-c is new -> only b and c sent.
  const bChanged = synthItem('item-b', { body: 'Updated synthetic body content.' });
  const c = synthItem('item-c');
  assert.notEqual(contentHash(b), contentHash(bChanged));
  const third = await runBatch([a, bChanged, c]);
  assert.equal(third.source, 'agent');
  assert.equal(third.cached.has('item-a'), true);
  assert.deepEqual(sentBatches[1], ['item-b', 'item-c']);
  assert.equal(layer.callsToday(), 2);
});

test('fake agent modes: fast succeeds; slow, absent, and over-budget fall back immediately with FALLBACK_NOTE', async () => {
  const clock = { at: T0 };
  let agentMode = 'fast';
  const data = { agentSortingBudget: 2 };
  const layer = createAgentFirst({
    now: () => clock.at,
    data,
    hasAi: () => agentMode !== 'absent',
    timeoutMs: 40,
  });

  const invoke = (items, force = false) => layer.run({
    area: 'brief',
    job: 'read',
    scope: 'brief-sort',
    items,
    force,
    ask: async ({ pending, signal }) => {
      if (agentMode === 'slow') {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 500);
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          }, { once: true });
        });
      }
      return { sorted: pending.map(({ item }) => item.id), by: 'fast-agent' };
    },
    fallback: ({ reason, allowed }) => ({ sorted: allowed.map((i) => i.id).reverse(), by: `rules:${reason}` }),
  });

  // 1. Fast agent succeeds (call 1 of 2).
  const fastRes = await invoke([synthItem('f1'), synthItem('f2')], true);
  assert.equal(fastRes.source, 'agent');
  assert.equal(fastRes.fallback, null);
  assert.equal(layer.fallbackFor('brief'), null);
  assert.equal(layer.callsToday(), 1);

  // 2. Slow agent exceeds timeout -> aborts & falls back at once (call 2 of 2).
  agentMode = 'slow';
  const tStart = Date.now();
  const slowRes = await invoke([synthItem('s1'), synthItem('s2')], true);
  const elapsed = Date.now() - tStart;
  assert.equal(slowRes.source, 'fallback');
  assert.equal(slowRes.reason, 'slow');
  assert.equal(slowRes.value.by, 'rules:slow');
  assert.equal(slowRes.fallback.note, FALLBACK_NOTE);
  assert.equal(slowRes.fallback.tooltip, FALLBACK_TOOLTIP);
  assert.ok(elapsed < 350, `expected immediate timeout fallback, took ${elapsed}ms`);

  // 3. Over budget (2 of 2 used) -> falls back immediately with zero agent call.
  agentMode = 'fast';
  const overRes = await invoke([synthItem('o1')], true);
  assert.equal(overRes.source, 'fallback');
  assert.equal(overRes.reason, 'budget');
  assert.equal(overRes.fallback.note, FALLBACK_NOTE);
  assert.equal(overRes.fallback.budgetUsedUp, true);
  assert.equal(overRes.fallback.budgetLine, BUDGET_EXHAUSTED_NOTE);
  assert.equal(overRes.fallback.compact, BUDGET_EXHAUSTED_COMPACT);

  // Next day resets budget, then absent agent falls back immediately with 0 calls.
  clock.at += DAY_MS;
  assert.equal(layer.callsToday(), 0);
  assert.equal(layer.fallbackSummary().budgetUsedUp, false, 'yesterday’s fallback cannot exhaust today’s budget');
  agentMode = 'absent';
  const absentRes = await invoke([synthItem('a1')], true);
  assert.equal(absentRes.source, 'fallback');
  assert.equal(absentRes.reason, 'absent');
  assert.equal(absentRes.fallback.note, FALLBACK_NOTE);
  assert.equal(layer.callsToday(), 0);

  // When agent returns and succeeds, fallback clears.
  agentMode = 'fast';
  const recovered = await invoke([synthItem('r1')], true);
  assert.equal(recovered.source, 'agent');
  assert.equal(layer.fallbackFor('brief'), null);
});

test('privacy gate: private, No AI, notes, and door-hidden items are never sent to the agent', async () => {
  const privateItem = synthItem('priv-1', { title: 'Private medical bill', private: { by: 'item' } });
  const noAiItem = synthItem('noai-1', { title: 'No AI account item', noAi: true });
  const noAiFlagItem = synthItem('noai-2', { title: 'Account set to none', ai: 'none' });
  const noteItem = synthItem('note-1', { kind: 'note', title: 'Personal diary note' });
  const doorBlocked = synthItem('door-1', { title: 'Blocked by agents door' });
  const publicItem = synthItem('pub-1', { title: 'Public harbour article' });

  const openIds = new Set(['pub-1', 'priv-1', 'noai-1', 'noai-2', 'note-1']);
  const fakeDoor = { getItem: (id) => (openIds.has(id) ? { id } : null) };

  assert.equal(isItemOpenForAgent(privateItem, { door: fakeDoor }), false);
  assert.equal(isItemOpenForAgent(noAiItem, { door: fakeDoor }), false);
  assert.equal(isItemOpenForAgent(noAiFlagItem, { door: fakeDoor }), false);
  assert.equal(isItemOpenForAgent(noteItem, { door: fakeDoor }), false);
  assert.equal(isItemOpenForAgent(doorBlocked, { door: fakeDoor }), false);
  assert.equal(isItemOpenForAgent(publicItem, { door: fakeDoor }), true);

  const { allowed, blocked } = filterPublicForAgent(
    [privateItem, noAiItem, noAiFlagItem, noteItem, doorBlocked, publicItem],
    { door: fakeDoor },
  );
  assert.deepEqual(allowed.map((i) => i.id), ['pub-1']);
  assert.equal(blocked.length, 5);

  const layer = createAgentFirst({ door: fakeDoor });
  const seenByAgent = [];
  await layer.run({
    area: 'feed',
    job: 'read',
    items: [privateItem, noAiItem, noAiFlagItem, noteItem, doorBlocked, publicItem],
    ask: async ({ pending }) => {
      seenByAgent.push(...pending.map(({ item }) => item.id));
      return { ok: true };
    },
    fallback: () => null,
  });
  assert.deepEqual(seenByAgent, ['pub-1'], 'only the single public item reaches the agent');

  // Marking a cached item private purges it from cache immediately.
  layer.setCached('feed', 'pub-1', contentHash(publicItem), { score: 80 });
  assert.ok(layer.getCached('feed', 'pub-1', contentHash(publicItem)));
  openIds.delete('pub-1');
  layer.pruneUnavailable(fakeDoor);
  assert.equal(layer.getCached('feed', 'pub-1', contentHash(publicItem)), undefined);
});

test('daily budget persists in person settings, stops background calls at limit, and exposes local metrics', async (t) => {
  const { start, clock, asked } = await setUp(t, { config: { ai: CLAUDE }, options: { settleMs: 0 } });
  let running = await start();

  // Default budget and timeout are exposed cleanly.
  assert.equal(DEFAULT_DAILY_CALL_BUDGET, 24);
  assert.equal(DEFAULT_AGENT_TIMEOUT_MS, 12_000);
  assert.equal(running.status({ name: 'person' }).agentSortingBudget, DEFAULT_DAILY_CALL_BUDGET);

  // Person updates daily call budget to 1 via /api/ai/settings.
  const updated = await running.call('POST /api/ai/settings', { agentSortingBudget: 1 });
  assert.equal(updated.status.agentSortingBudget, 1);
  await assert.rejects(
    running.call('POST /api/ai/settings', { agentSortingBudget: 201 }),
    { message: 'Check the setting and try again.' },
  );

  // First item uses the 1 allowed call; second item hits budget and falls back.
  await running.add(1);
  await until(() => running.summaries().length === 1);
  assert.equal(asked.length, 1);

  await running.add(2);
  await until(() => running.status({ name: 'person' }).fallback?.active === true);
  assert.equal(asked.length, 1, 'budget limit stops extra background sorting calls');
  const personStatus = running.status({ name: 'person' });
  assert.equal(personStatus.fallback.note, FALLBACK_NOTE);
  assert.equal(personStatus.fallback.budgetUsedUp, true);

  // Local metrics endpoint reports calls today and time-to-Brief (no network).
  const metrics = await running.call('GET /api/ai/metrics');
  assert.equal(metrics.ok, true);
  assert.equal(metrics.calls.today, 1);
  assert.equal(metrics.calls.budget, 1);
  assert.equal(metrics.calls.remaining, 0);
  assert.ok(metrics.timeToBrief.count >= 1, 'time-to-Brief recorded on Brief commit');
  assert.ok(Number.isFinite(metrics.timeToBrief.lastMs));

  // Agent door does not receive private metrics/fallback/budget fields in status.
  const agentStatus = running.status({ name: 'agents' });
  assert.equal(agentStatus.metrics, undefined);
  assert.equal(agentStatus.agentSortingBudget, undefined);

  // Budget and usage persist across server restart.
  await running.stop();
  running = await start();
  assert.equal(running.status({ name: 'person' }).agentSortingBudget, 1);
  assert.equal(running.status({ name: 'person' }).agentSortingUsed, 1);

  // Next day resets daily calls.
  clock.at += DAY_MS;
  assert.equal(running.status({ name: 'person' }).agentSortingUsed, 0);
});

test('Comms-approved words: FALLBACK_NOTE, budget formatting, Settings row and Brief notice', () => {
  assert.equal(FALLBACK_NOTE, 'Sorted without your agent.');
  assert.equal(FALLBACK_TOOLTIP, 'Your agent wasn’t available or today’s limit was reached, so Counterphase used its own rules.');
  assert.equal(formatAgentSortingBudget(0), 'Off');
  assert.equal(formatAgentSortingBudget(1), 'Once a day');
  assert.equal(formatAgentSortingBudget(24), 'Up to 24 times a day');

  const setting = SETTINGS.find((row) => row.id === 'ai.sortingBudget');
  assert.ok(setting, 'Agent sorting setting exists in Settings → Your AI & usage');
  assert.equal(setting.title, 'Automatic requests');
  assert.match(setting.note, /reported use reaches 75% of a plan limit/);

  const quietHtml = renderFallbackMeta({ state: 'ready', fallback: { active: true, budgetUsedUp: false, note: FALLBACK_NOTE, tooltip: FALLBACK_TOOLTIP } });
  assert.ok(quietHtml.includes(FALLBACK_NOTE));
  assert.ok(quietHtml.includes(FALLBACK_TOOLTIP));
  assert.ok(quietHtml.includes('fallback-meta'));

  const fallback = { active: true, budgetUsedUp: true, budgetLine: 'Old budget copy', budgetCompact: 'Old compact copy' };
  const budgetCopy = `${BUDGET_EXHAUSTED_NOTE} Ask is counted separately.`;
  const budgetHtml = renderAiNotice({ state: 'ready', fallback });
  assert.equal(budgetHtml.split(budgetCopy).length - 1, 1);
  assert.match(budgetHtml, /data-action="open-ai-daily">Change limit/);
  assert.doesNotMatch(budgetHtml, /Old budget copy|Old compact copy/);
  const withAlert = renderAiNotice({ state: 'limit', fallback }, { aiAlert: { kind: 'rate_limit' } });
  assert.equal(withAlert.split(budgetCopy).length - 1, 1);
  assert.equal(withAlert.split('Change limit').length - 1, 1);
  assert.match(renderAiNotice({ state: 'unsupported', message: 'Choose another model.', fallback }), /Choose another model\./);

  const off = { agentSortingBudget: 0, fallback: { budgetUsedUp: false } };
  assert.equal(renderAiNotice({ ...off, state: 'ready' }), '');
  const offHtml = renderAiNotice({ ...off, state: 'limit' });
  assert.match(offHtml, /Automatic requests are off\. New items are placed by simple rules\. Ask is counted separately\./);
  assert.match(offHtml, /data-action="open-ai-daily">Change limit/);
  assert.ok(!offHtml.includes(BUDGET_EXHAUSTED_NOTE));

  const settingsHtml = renderAiSettings({
    status: {
      state: 'ready', mode: 'background', message: 'Ready.', dailyItems: 60, usedToday: 0,
      openedToday: 0, dailyOpened: 100, agentSortingBudget: 24, agentSortingUsed: 24,
      fallback: { active: true, budgetUsedUp: true },
      usage: { ais: [] },
    },
    learnt: [],
    failed: 0,
  });
  assert.ok(settingsHtml.includes('Automatic requests'));
  assert.ok(settingsHtml.includes('Low (24 a day)'));
  assert.match(settingsHtml, /id="ai-daily-summary">24 of 24 automatic requests</);
  assert.ok(!settingsHtml.includes(BUDGET_EXHAUSTED_NOTE));
});

test('feed reasons require reading evidence whether or not the agent is available', () => {
  const lifted = { id: 'a1', kind: 'reading', sourceLabel: 'Craft Journal', priority: 'lifted',
    sortedByAgentAt: T0, summaryBy: 'Claude Code', alsoIn: [{ source: 'Morning Gazette' }] };
  for (const active of [true, false]) {
    const state = { server: { ai: { fallback: { active } } } };
    assert.equal(plainWhy(lifted, state), '');
    for (const why of ['New from Craft Journal.', 'Matches your reading picks', 'In two of your sources.']) {
      assert.equal(whyOf(state, { ...lifted, why, whyLearnt: true }), '');
    }
    const learned = { ...lifted, why: 'You often save items from Craft Journal.', whyLearnt: true };
    assert.equal(whyOf(state, learned), learned.why);
    assert.equal(whyOf(state, { ...learned, whyLearnt: false }), '');
    assert.equal(whyOf(state, { ...learned, whyGoal: true }), '');
    assert.equal(whyOf(state, { ...learned, private: true }), '');
    assert.equal(whyOf(state, { ...learned, localLabel: { localOnly: true } }), '');
  }
});

// Test 8.1: a tester reads off how many fresh Brief editions were written. The meter counts a request under its own
// ledger name, and Settings shows it as “Brief edition, on return”, apart from the scheduled ones.
import assert from 'node:assert/strict';
import test from 'node:test';

import { renderSpending } from '../src/places/settings/spending.js';

test('Settings names the fresh Brief edition apart from the scheduled ones, with its number of requests', () => {
  const day = (byJob) => ({ day: '2026-12-22', calls: 3, inputTokens: 30, outputTokens: 9, totalTokens: 39, byJob });
  const html = renderSpending({ ais: [], uses: [], history: [day({
    brief: { calls: 2, inputTokens: 20, outputTokens: 6, totalTokens: 26 },
    briefOnReturn: { calls: 1, inputTokens: 10, outputTokens: 3, totalTokens: 13 },
  })] });
  assert.match(html, /<th scope="row">Brief edition<\/th><td>2<\/td>/);
  assert.match(html, /<th scope="row">Brief edition, on return<\/th><td>1<\/td>/);
});

test('the meter counts a fresh Brief edition under its own name, and the scheduled ones as Brief', async () => {
  const { createMeter } = await import('../server/modules/ai/meter.mjs');
  const at = Date.UTC(2026, 11, 22, 9);
  const desk = { data: { days: {}, windows: {} }, now: () => at, abort: new AbortController(), config: {}, saved: { save: async () => {}, saveSoon: () => {} } };
  desk.meter = createMeter(desk);
  const ai = { account: 'claude', model: 'm', price: null };
  const answer = { text: '{}', usage: { reported: true, partial: false, inputTokens: 10, outputTokens: 3 } };
  (await desk.meter.begin(ai, 'brief', 100, { job: 'brief', role: 'intelligence', origin: 'automatic' }))(answer);
  (await desk.meter.begin(ai, 'brief', 100, { job: 'brief', role: 'intelligence', origin: 'automatic', ledgerAs: 'briefOnReturn' }))(answer);
  (await desk.meter.begin(ai, 'brief', 100, { job: 'brief', role: 'intelligence', origin: 'automatic' }))(answer);
  const { byJob, byOrigin } = desk.meter.report(`usage-${new Date(at).toISOString().slice(0, 10)}`);
  assert.equal(byJob.brief.calls, 2);
  assert.equal(byJob.briefOnReturn.calls, 1);
  assert.equal(byOrigin.automatic.calls, 3, 'all three stay automatic');
});

test('Settings names reply suggestions and reply drafts apart, with their number of requests', () => {
  const html = renderSpending({ ais: [], uses: [], history: [{ day: '2026-12-22', calls: 5, inputTokens: 50, outputTokens: 15, totalTokens: 65, byJob: {
    replySuggestions: { calls: 2, inputTokens: 20, outputTokens: 6, totalTokens: 26 },
    replyDraft: { calls: 3, inputTokens: 30, outputTokens: 9, totalTokens: 39 },
  } }] });
  assert.match(html, /<th scope="row">Reply suggestions<\/th><td>2<\/td>/);
  assert.match(html, /<th scope="row">Reply draft<\/th><td>3<\/td>/);
});

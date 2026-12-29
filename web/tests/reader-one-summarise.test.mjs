// Test 6 (real run): an opened article showed Summarise twice, in the toolbar and under the title. One control only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderAiSummary } from '../src/reader/aiSummary.js';

test('with no summary yet, the summary block adds no second Summarise button', () => {
  const state = { isServerMode: true, isReadOnly: false, server: { ai: { ok: true } }, summaryWait: null, summaryExpanded: null };
  const item = { id: 'a1', kind: 'reading', title: 'A title' };
  const html = renderAiSummary(state, item);
  assert.doesNotMatch(html, /Summarise/);
  assert.doesNotMatch(html, /data-action="summary-longer"/);
});

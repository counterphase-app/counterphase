// Test 6 (CTO's run): Longer on an article the site declined did nothing at all for 30 seconds.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderAiSummary } from '../src/reader/aiSummary.js';

const base = { isServerMode: true, isReadOnly: false, server: { ai: { ok: true } }, summaryExpanded: null, summaryWait: null, articles: {} };
const item = { id: 'nyt', kind: 'reading', title: 'Is this how the Lords ends?', excerpt: 'A short opening paragraph.', overview: 'The plan would end lifelong peerages.' };
const withSummary = (state) => ({ ...state, isServerMode: true });

test('an article whose text could not be fetched shows no Longer, only a quiet note', () => {
  const html = renderAiSummary(withSummary({ ...base, articles: { nyt: { state: 'failed', reason: 'declined' } } }), item);
  assert.doesNotMatch(html, /data-action="summary-longer"/);
  assert.match(html, /Only the opening is available\./);
});

test('when Longer finds nothing more to write, it says so instead of doing nothing', () => {
  const html = renderAiSummary(withSummary({ ...base, summaryExpanded: 'nyt', summaryWait: { id: 'nyt', state: 'none', detail: true } }), item);
  assert.doesNotMatch(html, /data-action="summary-longer"/);
  assert.match(html, /Only the opening is available\./);
});

test('a fetched article keeps Longer', () => {
  const html = renderAiSummary(withSummary({ ...base, articles: { nyt: { state: 'ready' } } }), item);
  assert.match(html, /data-action="summary-longer"/);
});

test('a failed ordinary summary of an opened item shows a quiet failure and never the Longer failure', () => {
  const bare = { id: 'reg', kind: 'reading', title: 'Chip industry raking in cash' };
  const html = renderAiSummary({ ...base, summaryWait: { id: 'reg', state: 'failed', detail: false } }, bare);
  assert.match(html, /class="ai-sum is-quiet"/);
  assert.match(html, /A summary could not be written\./);
  assert.doesNotMatch(html, /A longer summary could not be written\./);
  const after = renderAiSummary({ ...base, summaryExpanded: 'reg', summaryWait: { id: 'reg', state: 'failed', detail: true } }, { ...bare, overview: 'Chip makers earned 81% more.' });
  assert.match(after, /A longer summary could not be written\./, 'after a Longer press the failure is still said');
});

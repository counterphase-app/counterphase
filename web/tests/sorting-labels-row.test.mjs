// The Activity row "What items are about" (labels for learning), from sortingJobs.labels. Synthetic jobs only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { labelsRow, sortingJobsOf } from '../src/shared/sortingStatus.js';
import { activityJobs } from '../src/design/production.js';

const NOW = new Date(2026, 11, 20, 21, 0).getTime();
const job = (extra) => ({ labelled: 412, total: 720, pending: 308, failed: 0, model: 'Claude Haiku', ...extra });

test('each state of the labels row says what it waits for and how far it is', () => {
  const detail = (extra) => labelsRow(job(extra), { now: NOW }).detail;
  assert.equal(detail({ state: 'held', reason: 'sorting_first' }), 'Waiting for sorting to finish · 412 of 720 labelled');
  assert.equal(detail({ state: 'held', reason: 'brief_first' }), 'Waiting for your Brief · 412 of 720 labelled');
  assert.equal(detail({ state: 'working' }), 'Labelling · 412 of 720, starting with items you used');
  assert.equal(detail({ state: 'held', reason: 'learning_paused' }), 'You paused learning');
  const midnight = new Date(2026, 11, 21).getTime();
  assert.equal(detail({ state: 'limit', reason: 'kept', resetsAt: midnight }), 'Paused until 00:00 · 412 of 720 labelled. The rest is kept for sorting.', 'stopped while part of the day is kept back');
  assert.equal(detail({ state: 'limit', reason: 'daily', resetsAt: midnight }), 'Paused until 00:00 · 412 of 720 labelled. Today’s limit is used.', 'only when the total is used');
  assert.equal(detail({ state: 'held', reason: 'retry', resumesAt: NOW + 5_000 }), 'Labelling · 412 of 720, starting with items you used');
  const signIn = { state: 'failed', reason: 'auth', message: 'Open Claude Code, sign in, then try again here.' };
  assert.equal(detail(signIn), signIn.message);
  assert.equal(labelsRow(job(signIn), { now: NOW }).action, 'Try again');
  assert.equal(detail({ state: 'done', labelled: 720, pending: 0 }), 'All 720 labelled');
  assert.equal(detail({ state: 'done', labelled: 700, pending: 0, failed: 20 }), '700 of 720 labelled', 'not "All" while some are left without labels');
  assert.equal(detail({ state: 'off', reason: 'learning_off' }), 'Off · Learning is off in Settings.');
  assert.equal(detail({ state: 'off', reason: 'no_model' }), 'Off · No model is chosen.');
  assert.equal(labelsRow(job({ state: 'working' }), { now: NOW }).title, 'What items are about');
  assert.deepEqual(labelsRow(job({ state: 'working' }), { now: NOW }).notes, ['Labelled by Claude Haiku']);
  assert.equal(labelsRow(null, { now: NOW }), null);
});

test('Activity shows the row only when the server reports the job', () => {
  const state = (labels) => ({ server: { ai: { sortingJobs: { ...(labels ? { labels } : {}) } } }, section: 'feed' });
  assert.equal(sortingJobsOf(state(null).server).labels, null);
  const titles = (labels) => activityJobs(state(labels), { now: NOW }).map(({ title }) => title);
  assert.ok(!titles(null).includes('What items are about'));
  assert.ok(titles(job({ state: 'done' })).includes('What items are about'));
});

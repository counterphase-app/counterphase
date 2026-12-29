// Finding 59: "Not sorted yet 9, newest first" left the person guessing. The heading says what is happening to those
// items, from the server's sorting job. Invented data only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createLanes } from '../server/modules/ai/lanes.mjs';
import { renderStories } from '../src/places/feed/story-view.js';
import { unsortedHeading, whyNotNow } from '../src/shared/sortingStatus.js';

const NOW = new Date(2026, 11, 22, 15, 0).getTime();
const at = (hour, minute = 0) => new Date(2026, 11, 22, hour, minute).getTime();
const say = (job, { shown = 9, held = 0, kind = 'feed' } = {}) => {
  const { title, detail, isWorking, action } = unsortedHeading(job && { sorter: 'Codex', pending: 9, failed: 0, unsure: 0, ...job }, kind, { shown, held, now: NOW });
  return [[title, detail].filter(Boolean).join(' | '), action?.label ?? null, isWorking];
};

test('sorting, waiting its turn, and waiting for a retry', () => {
  assert.deepEqual(say({ state: 'working' }), ['Sorting 9 now | newest first', null, true]);
  assert.deepEqual(say({ state: 'working', pending: 7 }, { shown: 7 }), ['Sorting 7 now | newest first', null, true]);
  assert.deepEqual(say({ state: 'working', failed: 2, pending: 7 }), ['Sorting 7 now | 2 could not be placed and are left for you', null, true]);
  assert.deepEqual(say({ state: 'queued', reason: 'fair' }), ['9 waiting to be sorted | after your mail', null, false]);
  assert.deepEqual(say({ state: 'held', reason: 'fair', resumesAt: at(15, 1) }), ['9 waiting to be sorted | after your mail', null, false]);
  assert.deepEqual(say({ state: 'queued', reason: 'fair' }, { kind: 'mail' }), ['9 waiting to be sorted | after your Feed', null, false]);
  assert.deepEqual(say({ state: 'queued', nextAt: at(15, 4) }), ['9 waiting to be sorted | next round in about 4 minutes', 'Sort now', false]);
  assert.deepEqual(say({ state: 'queued', nextAt: NOW + 10_000 }), ['9 waiting to be sorted | next round in under a minute', 'Sort now', false]);
  assert.deepEqual(say({ state: 'queued' }), ['9 waiting to be sorted | waiting for the next round', 'Sort now', false], 'no time is made up');
  assert.deepEqual(say({ state: 'queued', failed: 1, unsure: 2, pending: 6, nextAt: at(15, 4) }),
    ['6 waiting to be sorted | next round in about 4 minutes · 1 could not be placed and is left for you · 2 waiting for a second look', 'Sort now', false]);
  assert.deepEqual(say({ state: 'held', reason: 'retry', resumesAt: at(15, 1) }), ['9 waiting to be sorted | tried again in under a minute', null, false]);
});

test('a pause says why, until when, and what the person can do', () => {
  const cases = [
    [{ state: 'held', reason: 'offline', resumesAt: at(15, 5) }, 'Sorting is paused until 15:05: | Codex is not answering', 'Sort now'],
    [{ state: 'held', reason: 'rate_limit', resumesAt: at(21) }, 'Sorting is paused until 21:00: | Codex asked Counterphase to slow down', 'Sort now'],
    [{ state: 'held', reason: 'pace', resumesAt: at(16) }, 'Sorting is paused until 16:00: | today’s requests are spread over the day', 'Sort now'],
    [{ state: 'held', reason: 'usage_pause', resumesAt: at(21) }, 'Sorting is paused until 21:00: | Counterphase keeps part of your AI allowance free', 'Sort now'],
    [{ state: 'held', reason: 'usage_pause', resumesAt: at(21), usagePause: { exhausted: true, provider: 'Codex' } }, 'Sorting is paused until 21:00: | your Codex subscription has no allowance left', 'Open AI settings'],
    [{ state: 'held', reason: 'credit', resumesAt: at(21) }, 'Sorting is paused until 21:00: | your spending limit is reached', 'See usage'],
    [{ state: 'limit', reason: 'daily', resetsAt: new Date(2026, 11, 23).getTime() }, 'Sorting is paused until midnight: | today’s limit is used', 'Keep sorting today'],
    [{ state: 'limit', reason: 'ceiling', resetsAt: new Date(2026, 11, 23).getTime() }, 'Sorting is paused until midnight: | the sorter’s daily limit is used', 'See usage'],
    [{ state: 'failed', reason: 'auth', resumesAt: null }, 'Sorting is paused: | Codex needs you to sign in', 'Try again'],
    [{ state: 'failed', reason: 'program', resumesAt: null }, 'Sorting is paused: | Codex is missing or needs an update on this computer', 'Try again'],
    [{ state: 'failed', reason: 'plan', resumesAt: null }, 'Sorting is paused: | your plan does not include the chosen model', 'Try again'],
    [{ state: 'failed', reason: 'something new', resumesAt: null }, 'Sorting is paused: | Codex returned an error', 'Try again'],
    [{ state: 'failed', reason: 'no_sorter', resumesAt: null }, 'Sorting is paused: | no AI is set up', 'Set up'],
    [{ state: 'off', reason: 'no_sorter' }, 'Not sorted: | no AI is set up', 'Set up'],
  ];
  for (const [job, words, action] of cases) assert.deepEqual(say(job), [words, action, false], `${job.state} ${job.reason}`);
});

test('what stays after sorting, and rows that wait for Update list', () => {
  assert.equal(say({ state: 'done', pending: 0, failed: 9 })[0], '9 could not be sorted | Codex gave no usable answer · left for you');
  assert.equal(say({ state: 'done', pending: 0, unsure: 9 })[0], '9 not sorted | Codex was not sure, a second look follows');
  assert.equal(say({ state: 'done', pending: 0, unsure: 9, unsureStays: true })[0], '9 not sorted | Codex was not sure where they belong · left for you');
  assert.equal(say({ state: 'working' }, { held: 3 })[0], 'Sorting 9 now | 3 sorted, waiting for Update list');
  assert.equal(say({ state: 'done', pending: 0 }, { shown: 0, held: 3 })[0], '3 sorted, waiting for Update list');
  assert.equal(say(null)[0], 'Not sorted yet | 9, newest first', 'a server that does not say');
});

test('the Feed section shows it, with its button, and is gone at zero', () => {
  const items = (waiting) => Array.from({ length: 24 }, (_, i) => ({
    id: `s${i}`, kind: 'reading', title: `Story ${i}`, sourceLabel: `Source ${i}`, sourceId: `src${i}`, publishedAt: NOW - i * 60_000, url: `https://example.org/${i}`,
    ...(i < waiting ? { sortState: 'pending', feedPlace: { place: 'waiting', rank: i } } : { sortState: 'model', sortedByAgentAt: NOW, feedPlace: { place: 'pick', rank: i } }),
  }));
  const draw = (waiting, job) => renderStories({ visibleItems: items(waiting), section: 'feed', view: { whole: [] }, flow: { desktopLook: 'priority' }, feed: {},
    server: { ai: { sortingJobs: { feed: { sorter: 'Codex', sorted: 24 - waiting, total: 24, failed: 0, unsure: 0, pending: waiting, ...job } } } }, interests: [], query: '' });
  const heading = (html) => html.match(/<section class="priority-unsorted"[\s\S]*?<\/h2>/)?.[0];
  const text = (html) => heading(html).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  const working = draw(9, { state: 'working' });
  assert.equal(text(working), 'Sorting 9 now · newest first');
  assert.match(heading(working), /class="sp1"/);
  const failed = draw(9, { state: 'failed', reason: 'auth', resumesAt: null });
  assert.equal(text(failed), 'Sorting is paused: Codex needs you to sign inTry again');
  assert.match(heading(failed), /data-action="retry-sorting" data-id="sort-retry" data-kind="feed"/);
  assert.doesNotMatch(draw(0, { state: 'done' }), /priority-unsorted/);
});

test('the server knows when Feed waits only for Mail', async () => {
  const cli = { account: 'claude', isCli: true };
  const lanes = createLanes({ now: () => NOW });
  const mail = await Promise.all([1, 2, 3].map(() => lanes.acquire(cli, 'mail')));
  const feed = lanes.acquire(cli, 'read');
  assert.deepEqual([lanes.isBehind(cli, 'read'), lanes.isBehind(cli, 'mail')], [true, false]);
  mail[0]();
  (await feed)();
  assert.equal(lanes.isBehind(cli, 'read'), false);
});

test('Sort now starts only the next round, and says why when nothing can start', () => {
  const items = Array.from({ length: 3 }, (_, i) => ({ id: `s${i}`, kind: 'reading', title: `Story ${i}`, sourceLabel: 'Source', sourceId: 'src', publishedAt: NOW - i * 60_000, url: `https://example.org/${i}`, sortState: 'pending', feedPlace: { place: 'waiting', rank: i } }));
  const html = renderStories({ visibleItems: items, section: 'feed', view: { whole: [] }, flow: { desktopLook: 'priority' }, feed: {}, interests: [], query: '',
    server: { ai: { sortingJobs: { feed: { state: 'queued', sorter: 'Codex', sorted: 0, total: 3, pending: 3 } } } } });
  assert.match(html, /data-action="sort-now" data-id="sort-now" data-kind="feed">Sort now</);
  const why = (job) => whyNotNow(job && { sorter: 'Codex', ...job }, NOW);
  assert.equal(why({ state: 'queued' }), null);
  assert.equal(why({ state: 'working' }), 'Sorting is already running.');
  assert.equal(why({ state: 'done' }), 'Nothing is waiting to be sorted.');
  assert.equal(why(null), 'Sorting is off.');
  assert.equal(why({ state: 'held', reason: 'pace', resumesAt: at(16) }), 'Not sorted now: today’s requests are spread over the day. Sorting continues at 16:00.');
  assert.equal(why({ state: 'failed', reason: 'auth', resumesAt: null }), 'Not sorted now: Codex needs you to sign in.');
});

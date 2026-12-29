/**
 * Default 75% subscription pause wording, day-aware resume times, shared Feed / first-Brief bar / Brief wording,
 * custom limit vs default limit, 100% exhausted allowance, and "Sort now" 60-second lift with the stand-in meter.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { renderSortingLine } from '../src/design/sortingViews.js';
import { renderFirstBriefBar } from '../src/frame/banners.js';
import { renderBoardBrief, renderBrief } from '../src/places/brief/views.js';
import { formatResumeWhen, listLine } from '../src/shared/sortingStatus.js';
import { CLAUDE, entry, FEED, ok, setUp } from './server-ai-helpers.mjs';

// Tue 22 Dec 2026 12:37 local time (matching the CTO's 12:37 first-use run).
const TUE_1237 = new Date(2026, 11, 22, 12, 37, 0, 0).getTime();
const TUE_1800 = new Date(2026, 11, 22, 18, 0, 0, 0).getTime();
const WED_1100 = new Date(2026, 11, 23, 11, 0, 0, 0).getTime();
const THU_1100 = new Date(2026, 11, 24, 11, 0, 0, 0).getTime();
const NEXT_TUE_1100 = new Date(2026, 11, 29, 11, 0, 0, 0).getTime();

async function until(check, what = 'condition', ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Timed out: ${what}`);
}

function pageStateFrom(status, { firstRun = true, edition = {} } = {}) {
  const feedJob = status.sortingJobs?.feed;
  const total = feedJob?.total || 481;
  const sorted = feedJob?.sorted || 0;
  return {
    isServerMode: true,
    ready: true,
    section: 'today',
    statusFilter: 'active',
    query: '',
    items: [],
    start: { isOpen: false },
    firstBriefPreparation: TUE_1237 - 60_000,
    firstBriefOpened: false,
    firstBriefBarDismissed: false,
    firstBriefShortcutsSeen: false,
    server: {
      ai: status,
      mail: { list: [], accounts: 0 },
      brief: {
        edition: {
          state: 'waiting',
          paragraphs: [],
          slots: [],
          ...(firstRun ? { firstRun: { state: 'waitingForSorting', sorted, total, feed: { sorted, total }, waitUntil: TUE_1237 + 240_000 } } : {}),
          ...edition,
        },
      },
      layout: { sections: ['today', 'feed', 'mail'] },
    },
  };
}

test('formatResumeWhen includes weekday when not today and date when a week or more ahead', () => {
  assert.equal(formatResumeWhen(TUE_1800, TUE_1237), 'at 18:00');
  assert.equal(formatResumeWhen(WED_1100, TUE_1237), 'Wednesday at 11:00');
  assert.equal(formatResumeWhen(THU_1100, TUE_1237), 'Thursday at 11:00');
  assert.equal(formatResumeWhen(NEXT_TUE_1100, TUE_1237), 'Tuesday 29 Dec at 11:00');
});

test('brand-new profile past default 75% pause: truthful wording, weekday, Sort now + Change the limit, identical in Feed, first-Brief bar and Brief, and returns to progress when resumed', async (t) => {
  const windows = [{ name: 'week', used: 0.75, resetsAt: THU_1100 }];
  const env = await setUp(t, {
    config: { ai: CLAUDE },
    options: { readClaude: async () => windows },
  });
  env.clock.at = TUE_1237;
  const clockNow = env.clock.at;
  const running = await env.start();
  await running.add(1, 2, 3);
  await until(() => running.status({ name: 'person' }).sortingJobs?.feed?.reason === 'usage_pause', 'default 75% pause');
  assert.equal(env.asked.length, 0, 'nothing sent while paused by meter');

  const status75 = running.status({ name: 'person' });
  const feedJob75 = status75.sortingJobs.feed;
  assert.equal(status75.subscriptionPauseChosen, false, 'brand-new profile has not set a custom limit');
  assert.deepEqual(feedJob75.usagePause, {
    provider: 'Claude',
    window: 'week',
    usedPercent: 75,
    limitPercent: 75,
    isCustomLimit: false,
    isBilled: false,
    exhausted: false,
  });

  // (a) + (b) Feed sorting line at exactly 75% (default)
  const line75 = listLine(feedJob75, 'feed', { now: clockNow });
  assert.equal(line75.title, 'Sorting is paused.');
  assert.equal(
    line75.detail,
    '0 of 3 sorted. Your Claude subscription has used 75% of this week’s allowance, and Counterphase stops there by default so it never uses it all. It resumes Thursday at 11:00.',
  );
  assert.doesNotMatch(line75.detail, /limit you set/i);
  assert.deepEqual(line75.action, { label: 'Sort now', target: 'sort-retry' });
  assert.deepEqual(line75.secondaryAction, { label: 'Change the limit', target: 'ai.pause' });

  const feedHtml = renderSortingLine(line75, 'feed');
  assert.match(feedHtml, /data-action="retry-sorting" data-id="sort-retry"[^>]*>Sort now</);
  assert.match(feedHtml, /data-action="open-setting" data-id="ai\.pause"[^>]*>Change the limit</);

  // (c) First-Brief bar matches Feed (NO "about N minutes")
  const state75 = pageStateFrom(status75);
  const barHtml = renderFirstBriefBar(state75, clockNow);
  assert.match(barHtml, /data-first-brief-bar="paused"/);
  assert.match(barHtml, /Sorting is paused\./);
  assert.match(barHtml, /Your Claude subscription has used 75% of this week’s allowance, and Counterphase stops there by default so it never uses it all\. It resumes Thursday at 11:00\./);
  assert.doesNotMatch(barHtml, /about \d+ minute/);
  assert.match(barHtml, /data-action="retry-sorting" data-id="sort-retry"[^>]*>Sort now</);
  assert.match(barHtml, /data-action="open-setting" data-id="ai\.pause"[^>]*>Change the limit</);

  // (c) Brief place (firstRun AND board without paragraphs) matches Feed
  const firstRunBriefHtml = renderBrief(state75, true, clockNow);
  assert.match(firstRunBriefHtml, /Sorting is paused\./);
  assert.match(firstRunBriefHtml, /Your Claude subscription has used 75% of this week’s allowance, and Counterphase stops there by default so it never uses it all\. It resumes Thursday at 11:00\./);
  assert.match(firstRunBriefHtml, /data-action="retry-sorting" data-id="sort-retry"[^>]*>Sort now</);
  assert.match(firstRunBriefHtml, /data-action="open-setting" data-id="ai\.pause"[^>]*>Change the limit</);

  const boardBriefHtml = renderBoardBrief(pageStateFrom(status75, { firstRun: false }), clockNow);
  assert.match(boardBriefHtml, /Your Claude subscription has used 75% of this week’s allowance, and Counterphase stops there by default so it never uses it all\. It resumes Thursday at 11:00\./);
  assert.match(boardBriefHtml, /data-action="open-setting" data-id="ai\.pause"[^>]*>Change the limit</);

  // Already past 75% (e.g. 82%) on default 75% -> names both 82% used and 75% default stop
  const line82 = listLine({ ...feedJob75, usagePause: { ...feedJob75.usagePause, usedPercent: 82 } }, 'feed', { now: clockNow });
  assert.equal(
    line82.detail,
    '0 of 3 sorted. Your Claude subscription has used 82% of this week’s allowance, and Counterphase stops at 75% by default so it never uses it all. It resumes Thursday at 11:00.',
  );

  // (c) When sorting resumes, first-Brief bar and Brief place return to progress wording
  const resumedState = pageStateFrom({
    ...status75,
    sortingJobs: { ...status75.sortingJobs, feed: { ...feedJob75, state: 'working', reason: undefined, sorted: 1, total: 300, pending: 299 } },
  });
  const resumedBar = renderFirstBriefBar(resumedState, clockNow);
  assert.match(resumedBar, /data-first-brief-bar="preparing"/);
  assert.match(resumedBar, /Preparing your first Brief/);
  assert.match(resumedBar, /about \d+ minute/);
  const resumedBrief = renderBrief(resumedState, true);
  assert.match(resumedBrief, /It is written once the newest items are sorted\./);
  assert.doesNotMatch(resumedBrief, /Sorting is paused/);

  // (d) "Sort now" (POST /api/ai/retry) lifts usage_pause for 60s, then meter pause re-engages after 60s
  await running.call('POST /api/ai/retry', { scope: 'read' });
  await until(() => env.asked.length > 0 && running.status({ name: 'person' }).sortingJobs?.feed?.state === 'done', 'Sort now dispatches during 60s lift');
  // Advance past the 60s manual bypass window and add new unsorted items -> meter pause applies again.
  env.clock.at += 61_000;
  env.store.recordFetch(
    FEED.url,
    [4, 5, 6].map((n) => ({ ...entry(n), publishedAt: env.clock.at - n * 1000 })),
    { ...ok, lastAttemptAt: env.clock.at, lastSuccessAt: env.clock.at },
  );
  await until(() => running.status({ name: 'person' }).sortingJobs?.feed?.reason === 'usage_pause', 'pause returns after 60s');
  assert.equal(env.asked.length, 1, 'no new request sent once 60s Sort now lift expires');
});

test('custom limit says "the limit you set", and 100% exhausted says no allowance left without Sort now', async (t) => {
  let windows = [{ name: 'week', used: 0.85, resetsAt: WED_1100 }];
  const env = await setUp(t, {
    config: { ai: CLAUDE },
    options: { readClaude: async () => windows },
  });
  env.clock.at = TUE_1237;
  const clockNow = env.clock.at;
  const running = await env.start();
  await running.call('POST /api/ai/settings', { subscriptionPausePercent: 80 });
  await running.add(1, 2);
  await until(() => running.status({ name: 'person' }).sortingJobs?.feed?.reason === 'usage_pause', 'custom 80% pause');

  const customStatus = running.status({ name: 'person' });
  assert.equal(customStatus.subscriptionPauseChosen, true);
  const customLine = listLine(customStatus.sortingJobs.feed, 'feed', { now: clockNow });
  assert.equal(
    customLine.detail,
    '0 of 2 sorted. Your Claude subscription has used 85% of this week’s allowance, past the 80% limit you set. It resumes Wednesday at 11:00.',
  );
  assert.deepEqual(customLine.action, { label: 'Sort now', target: 'sort-retry' });
  assert.deepEqual(customLine.secondaryAction, { label: 'Change the limit', target: 'ai.pause' });

  // 100% exhausted (no allowance left): honest wording, no false "default 75%" claim, no Sort now
  windows = [{ name: 'week', used: 1, resetsAt: THU_1100 }];
  const env100 = await setUp(t, {
    config: { ai: CLAUDE },
    options: { readClaude: async () => windows },
  });
  env100.clock.at = TUE_1237;
  const run100 = await env100.start();
  await run100.add(1, 2);
  await until(() => run100.status({ name: 'person' }).sortingJobs?.feed?.reason === 'usage_pause', '100% exhausted pause');

  const line100 = listLine(run100.status({ name: 'person' }).sortingJobs.feed, 'feed', { now: clockNow });
  assert.equal(
    line100.detail,
    '0 of 2 sorted. Your Claude subscription has no allowance left for this week. It resumes Thursday at 11:00.',
  );
  assert.deepEqual(line100.action, { label: 'Open AI settings', target: 'ai.use' });
  assert.equal(line100.secondaryAction, undefined);
});

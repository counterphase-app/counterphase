/**
 * First Brief thin-edition and pause/restart guards (synthetic data and stand-in models only):
 * 1. A pause or server restart never lets the first edition write prematurely with only a tiny fraction sorted.
 * 2. An edition written while under half of its sorting window was sorted is rewritten once when sorting completes,
 *    within the existing per-slot attempts (2), and the Brief page takes the replacement quietly.
 * 3. While writing or sorting is paused, the Brief shows the pause line and the picks, never a thin lead as the Brief.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createAiModule } from '../server/modules/ai/index.mjs';
import brief from '../server/modules/brief/index.mjs';
import { createEditions, FIRST_EDITION_WAIT_MS } from '../server/modules/brief/editions.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { MODULES } from '../server/modules/index.mjs';
import { renderFirstBriefBar } from '../src/frame/banners.js';
import { observeSorting, resetSortingWatch } from '../src/frame/sortingWatch.js';
import { renderBoardBrief, renderBrief } from '../src/places/brief/views.js';
import { listLine, sortingJobsOf } from '../src/shared/sortingStatus.js';
import { CHROME, openBrowser } from './browser.mjs';
import { BROWSER_FLAGS } from './design-pairs.mjs';
import { letter } from './mail-page-helpers.mjs';
import { PASSWORD, startImap, USER } from './mail-server.mjs';
import { CLAUDE, entry, FEED, good, ok } from './server-ai-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const TUE_1230 = new Date(2026, 11, 22, 12, 30, 0, 0).getTime();
const THU_1100 = new Date(2026, 11, 24, 11, 0, 0, 0).getTime();

function editionsFixture(t, { progress, saved = {}, items: initialItems, writerText } = {}) {
  const items = initialItems || [
    { id: 'minor', kind: 'reading', status: 'active', title: 'Minor post', sourceLabel: 'Small Blog', gist: 'Minor update about a local bench.', publishedAt: TUE_1230 - 3_600_000, extra: {} },
    { id: 'major', kind: 'reading', status: 'active', title: 'Priority report', sourceLabel: 'Main Journal', gist: 'Major energy grid decision announced for Friday.', publishedAt: TUE_1230 - 1_800_000, extra: {} },
  ];
  const d = { at: TUE_1230, calls: [], saved, items, progress, blocker: null, failNext: false, memory: null };
  const ctx = {
    now: () => d.at,
    store: { touch() {} },
    canWriteEdition: () => true,
    editionBlocker: () => d.blocker,
    editionPaused: () => Boolean(d.blocker),
    editionCache: () => ({ read: () => d.memory, write: (v) => { d.memory = v; } }),
    doors: {
      agents: { getItem: (id) => d.items.find((item) => item.id === id) || null },
      person: { getItem: (id) => d.items.find((item) => item.id === id) || null },
    },
    listView: async () => d.items,
    sortingProgress: () => d.progress,
    askAi: async (_job, request) => {
      const rows = JSON.parse(request.prompt).items;
      d.calls.push(rows);
      request.onDispatch('Stand-in');
      if (d.failNext) {
        d.failNext = false;
        throw new Error('Synthetic writer error');
      }
      const pick = writerText ? writerText(rows, d.calls.length) : {
        text: rows[0].text,
        items: [rows[0].n],
      };
      return { text: JSON.stringify({ sections: [{ section: 'news', text: pick.text, items: pick.items }] }) };
    },
  };
  d.start = () => {
    const worker = createEditions(ctx, d.saved, async () => {});
    t.after(() => worker.stop());
    d.worker = worker;
  };
  d.start();
  d.run = async () => {
    d.worker.wake();
    await d.worker.finished();
    return d.worker.read();
  };
  return d;
}

test('1a. pause and restart never expire the first-edition sorting wait and never write with 9 of 505 sorted', async (t) => {
  const pausedProgress = {
    firstDay: true,
    settled: false,
    paused: true,
    windowDone: false,
    backlogDone: false,
    feed: { sorted: 9, total: 100, settled: false, paused: true, window: { sorted: 9, total: 505, pending: 496, done: false } },
  };
  // Even if a prior run persisted an old firstEditionWaitFrom, a pause or restart must not let it fire.
  const d = editionsFixture(t, {
    progress: pausedProgress,
    saved: { firstEditionWaitFrom: TUE_1230 - 15 * 60_000 },
  });

  // First check while sorting is paused: does not write even past 4 minutes.
  let read = await d.run();
  assert.equal(d.calls.length, 0);
  assert.equal(read.state, 'waiting');
  assert.equal(read.firstRun?.state, 'waitingForSorting');

  // Advance 12 minutes while paused: still does not write.
  d.at += 12 * 60_000;
  read = await d.run();
  assert.equal(d.calls.length, 0, 'paused time never expires the 4-minute wait ceiling');

  // Simulate server restart after the pause: still waits while paused and after unpausing until newest items sort.
  await d.worker.stop();
  d.start();
  d.at += 10 * 60_000;
  read = await d.run();
  assert.equal(d.calls.length, 0, 'restart while paused still waits');

  // Pause lifts: sorting is actively working (9 of 100 in 48h, 9 of 505 total). Must NOT write immediately!
  d.progress = {
    firstDay: true,
    settled: false,
    paused: false,
    windowDone: false,
    backlogDone: false,
    feed: { sorted: 9, total: 100, settled: false, paused: false, window: { sorted: 9, total: 505, pending: 496, done: false } },
  };
  read = await d.run();
  assert.equal(d.calls.length, 0, 'raising the limit starts active wait fresh, never writes immediately with 9 of 505');
  assert.equal(read.firstRun?.state, 'waitingForSorting');

  // Halfway through active wait (2 minutes), still waiting.
  d.at += 2 * 60_000;
  read = await d.run();
  assert.equal(d.calls.length, 0);

  // Newest items finish sorting: now the first edition is written.
  d.progress = {
    firstDay: true,
    settled: true,
    paused: false,
    windowDone: true,
    backlogDone: false,
    feed: { sorted: 100, total: 100, settled: true, paused: false, window: { sorted: 505, total: 505, pending: 0, done: true } },
  };
  read = await d.run();
  assert.equal(d.calls.length, 1);
  assert.equal(read.state, 'ready');
  assert.equal(read.thin, undefined, 'full sort produces a normal, non-thin edition');
});

test('1b. stand-in server: restart with Claude at 77% and slow limit check sends zero sorting or Brief calls until limit is raised', async (t) => {
  let sortCalls = 0;
  let briefCalls = 0;
  let usageReads = 0;
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const readClaude = async () => {
    usageReads += 1;
    // Simulate real Claude CLI latency so concurrent callers overlap on startup/restart.
    await delay(80);
    return [{ name: 'week', used: 0.77, resetsAt: Date.now() + 24 * 3_600_000 }];
  };
  const makeAi = () => createAiModule({
    readClaude,
    askClaude: async (request) => {
      if (request.schema?.properties?.sections) {
        briefCalls += 1;
        const { items } = JSON.parse(request.prompt);
        return { text: JSON.stringify({ sections: [{ section: 'news', text: items[0].text, items: [items[0].n] }] }) };
      }
      sortCalls += 1;
      return good(request);
    },
  });

  const seededEntries = Array.from({ length: 8 }, (_, i) => ({
    ...entry(i + 1),
    publishedAt: Date.now() - i * 3_600_000,
    title: `Story ${i + 1}`,
    excerpt: `Report number ${i + 1} covers the harbour timetable update.`,
    body: `Report number ${i + 1} covers the harbour timetable update.`,
  }));

  const app = await openReaders(t, {
    modules: [makeAi(), brief],
    ai: CLAUDE,
    feeds: [FEED],
    seed: (store) => store.recordFetch(FEED.url, seededEntries, ok),
  });

  // Trigger usage + items concurrently on initial start while readClaude is still in flight.
  await Promise.all([app.person('/api/ai/usage'), app.person('/api/items')]);
  await delay(150);
  const beforeRestart = (await app.person('/api/items')).body;
  assert.equal(sortCalls, 0, 'no sorting while Claude is at 77% (default 75% pause)');
  assert.equal(briefCalls, 0, 'no Brief edition written while paused at 77%');
  assert.equal(beforeRestart.modules.brief.edition.paragraphs.length, 0);
  assert.equal(beforeRestart.modules.ai.sortingJobs.feed.reason, 'usage_pause');
  await app.close();

  // Restart server on the same dataDir and hammer usage + items concurrently during the slow readClaude window.
  const reopened = await openReaders(t, {
    dataDir: app.dataDir,
    modules: [makeAi(), brief],
    ai: CLAUDE,
    feeds: [FEED],
  });
  await Promise.all([
    reopened.person('/api/ai/usage'),
    reopened.person('/api/items'),
    reopened.person('/api/items'),
  ]);
  await delay(200);
  const afterRestart = (await reopened.person('/api/items')).body;
  assert.equal(sortCalls, 0, 'restart with slow readClaude never leaks a sorting batch');
  assert.equal(briefCalls, 0, 'restart with slow readClaude never leaks a thin Brief edition');
  assert.equal(afterRestart.modules.brief.edition.paragraphs.length, 0);
  assert.ok(usageReads >= 2, 'restart re-checked limits afresh');

  // Raise the limit above 77%: sorting runs and completes, then the first Brief is written once.
  const raised = await reopened.person('/api/ai/settings', { subscriptionPausePercent: 90 });
  assert.equal(raised.status, 200);
  for (let i = 0; i < 120; i += 1) {
    const snap = (await reopened.person('/api/items')).body;
    if (snap.modules.brief.edition.paragraphs?.length && snap.modules.ai.sortingJobs.feed.state === 'done') break;
    await delay(50);
  }
  const finalSnap = (await reopened.person('/api/items')).body;
  assert.equal(finalSnap.modules.ai.sortingJobs.feed.state, 'done');
  assert.equal(finalSnap.modules.brief.edition.paragraphs.length, 1);
  assert.equal(briefCalls, 1, 'exactly one full first edition after raising the limit');
});

test('1c. feeds with items only older than 48 hours still wait for sorting instead of treating 0 of 0 as settled', async (t) => {
  let sortCalls = 0;
  let briefCalls = 0;
  let releaseSort;
  const sortGate = new Promise((resolve) => { releaseSort = resolve; });
  t.after(() => releaseSort());
  const ai = createAiModule({
    askClaude: async (request) => {
      if (request.schema?.properties?.sections) {
        briefCalls += 1;
        const { items } = JSON.parse(request.prompt);
        return { text: JSON.stringify({ sections: [{ section: 'news', text: items[0].text, items: [items[0].n] }] }) };
      }
      sortCalls += 1;
      await sortGate;
      return good(request);
    },
  });
  const fourDaysAgo = Date.now() - 4 * 24 * 3_600_000;
  const app = await openReaders(t, {
    modules: [ai, brief],
    ai: CLAUDE,
    feeds: [FEED],
    seed: (store) => store.recordFetch(FEED.url, [
      { ...entry(1), publishedAt: fourDaysAgo, title: 'Weekly digest', excerpt: 'Weekly harbour engineering summary.', body: 'Weekly harbour engineering summary.' },
      { ...entry(2), publishedAt: fourDaysAgo - 3_600_000, title: 'Grid memo', excerpt: 'Grid storage update from three regions.', body: 'Grid storage update from three regions.' },
    ], ok),
  });
  // While sorting is held in flight, Brief must wait rather than treating 0 items in 48h as settled.
  for (let i = 0; i < 40 && sortCalls === 0; i += 1) await new Promise((r) => setTimeout(r, 25));
  const waiting = (await app.person('/api/items')).body.modules.brief.edition;
  assert.equal(briefCalls, 0, 'does not write before older-than-48h window items finish sorting');
  assert.equal(waiting.paragraphs.length, 0);
  releaseSort();
  for (let i = 0; i < 100 && briefCalls === 0; i += 1) {
    await app.person('/api/items');
    await new Promise((r) => setTimeout(r, 30));
  }
  const done = (await app.person('/api/items')).body.modules.brief.edition;
  assert.equal(briefCalls, 1);
  assert.equal(done.paragraphs.length, 1);
  assert.equal(done.thin, undefined);
});

test('2. an edition written while under half its window was sorted is rewritten once when sorting completes, within the 2 per-slot attempts', async (t) => {
  const d = editionsFixture(t, {
    progress: {
      firstDay: true,
      settled: false,
      paused: false,
      windowDone: false,
      backlogDone: false,
      feed: { sorted: 9, total: 100, settled: false, paused: false, window: { sorted: 9, total: 505, pending: 496, done: false } },
    },
    writerText: (rows, callNum) => (callNum === 1
      ? { text: 'Minor update about a local bench.', items: [rows.find((r) => r.title === 'Minor post').n] }
      : { text: 'Major energy grid decision announced for Friday.', items: [rows.find((r) => r.title === 'Priority report').n] }),
  });

  // Active 4-minute ceiling fires while only 9 of 505 items are sorted -> thin edition (attempt 1 of 2).
  await d.run();
  d.at += FIRST_EDITION_WAIT_MS;
  const thin = await d.run();
  assert.equal(d.calls.length, 1);
  assert.equal(thin.state, 'ready');
  assert.equal(thin.thin, true, 'edition written with 9/505 (< half) is marked thin');
  assert.equal(thin.paragraphs[0].text, 'Minor update about a local bench.');
  assert.equal(d.saved.editionAttempts.count, 1);
  assert.deepEqual(d.saved.thinEdition, { slot: thin.slot, sorted: 9, total: 505, rewritten: false });

  // Sorting makes partial progress (250/505, still pending): does NOT rewrite yet.
  d.progress = {
    firstDay: true,
    settled: false,
    paused: false,
    windowDone: false,
    backlogDone: false,
    feed: { sorted: 250, total: 100, settled: false, paused: false, window: { sorted: 250, total: 505, pending: 255, done: false } },
  };
  await d.run();
  assert.equal(d.calls.length, 1);

  // Sorting completes (all 505 sorted, even before 5-minute backlogDone): rewrites ONCE within the same slot.
  d.progress = {
    firstDay: true,
    settled: true,
    paused: false,
    windowDone: true,
    backlogDone: false,
    feed: { sorted: 100, total: 100, settled: true, paused: false, window: { sorted: 505, total: 505, pending: 0, done: true } },
  };
  const rewritten = await d.run();
  assert.equal(d.calls.length, 2, 'rewritten once when sorting completed');
  assert.equal(rewritten.state, 'ready');
  assert.equal(rewritten.thin, undefined, 'rewritten full edition is no longer thin');
  assert.equal(rewritten.paragraphs[0].text, 'Major energy grid decision announced for Friday.');
  assert.equal(rewritten.history.length, 0, 'stale thin lead is replaced, not kept in history');
  assert.equal(d.saved.editionAttempts.count, 2, 'stays within existing 2 attempts per slot');
  assert.equal(d.saved.thinEdition.rewritten, true);

  // Subsequent wakes (including when backlogDone later flips true) never trigger another rewrite.
  d.progress = { ...d.progress, backlogDone: true };
  await d.run();
  await d.run();
  assert.equal(d.calls.length, 2, 'never rewrites a second time');
});

test('2b. thin-edition rewrite never exceeds the 2 per-slot attempts and a failed rewrite keeps the edition without looping', async (t) => {
  // Case A: attempt 1 failed, attempt 2 succeeded while thin -> must NOT spend a 3rd attempt or mark state deferred.
  const a = editionsFixture(t, {
    progress: {
      firstDay: false,
      settled: true,
      paused: false,
      windowDone: false,
      feed: { sorted: 10, total: 10, settled: true, paused: false, window: { sorted: 10, total: 100, pending: 90, done: false } },
    },
  });
  a.failNext = true;
  await a.run();
  assert.equal(a.saved.editionAttempts.count, 1);
  a.at += 3000;
  const secondTry = await a.run();
  assert.equal(secondTry.state, 'ready');
  assert.equal(secondTry.thin, true);
  assert.equal(a.saved.editionAttempts.count, 2);

  // Sorting finishes -> attempts(slot) is already 2, so no 3rd attempt and state stays ready.
  a.progress = {
    firstDay: false,
    settled: true,
    paused: false,
    windowDone: true,
    feed: { sorted: 10, total: 10, settled: true, paused: false, window: { sorted: 100, total: 100, pending: 0, done: true } },
  };
  const after = await a.run();
  assert.equal(a.calls.length, 2, 'never exceeds 2 attempts in a slot');
  assert.equal(after.state, 'ready', 'keeps existing edition ready rather than flipping to deferred');

  // Case B: attempt 1 succeeded thin, attempt 2 (rewrite) fails -> keeps existing edition and never loops.
  const b = editionsFixture(t, {
    progress: {
      firstDay: false,
      settled: true,
      paused: false,
      windowDone: false,
      feed: { sorted: 10, total: 10, settled: true, paused: false, window: { sorted: 10, total: 100, pending: 90, done: false } },
    },
  });
  await b.run();
  assert.equal(b.calls.length, 1);
  b.progress = {
    firstDay: false,
    settled: true,
    paused: false,
    windowDone: true,
    feed: { sorted: 10, total: 10, settled: true, paused: false, window: { sorted: 100, total: 100, pending: 0, done: true } },
  };
  b.failNext = true;
  const kept = await b.run();
  assert.equal(b.calls.length, 2);
  assert.equal(kept.state, 'ready');
  assert.equal(kept.paragraphs.length, 1);
  assert.equal(b.saved.thinEdition.rewritten, true);
  b.at += 20 * 60_000;
  await b.run();
  assert.equal(b.calls.length, 2, 'failed rewrite is not retried in a loop');
});

test('3. while writing is paused the Brief shows the pause line and picks, never a thin lead, and takes a rewritten lead quietly', (t) => {
  // The fixtures are dated: the Brief must read the same clock, on whatever day this runs.
  t.mock.timers.enable({ apis: ['Date'], now: TUE_1230 });
  const usagePause = {
    provider: 'Claude',
    window: 'week',
    usedPercent: 77,
    limitPercent: 75,
    isCustomLimit: false,
    isBilled: false,
    exhausted: false,
  };
  const items = [
    {
      id: 'm1',
      kind: 'mail',
      status: 'active',
      title: 'Friday contract sign-off',
      sourceLabel: 'Nadia Lind',
      sourceId: 'mail:work',
      author: 'Nadia Lind',
      body: 'Hi, can you confirm the Friday contract sign-off before 17:00?',
      publishedAt: TUE_1230 - 1_800_000,
      mail: { box: 'inbox', account: 'mail:work', group: 'reply', lane: 'matters', sortState: 'model', answersYou: true, canFeatureReply: true, from: 'Nadia Lind <nadia@example.test>', sourceQuestion: 'Can you confirm the Friday contract sign-off?', sourceDeadline: { at: TUE_1230 + 4 * 3_600_000, passage: 'before 17:00' }, line: 'Can you confirm the Friday sign-off?' },
    },
    {
      id: 'f1',
      kind: 'reading',
      status: 'active',
      title: 'Minor bench repaint',
      sourceLabel: 'Small Blog',
      gist: 'Minor update about a local bench.',
      publishedAt: TUE_1230 - 3_600_000,
      priority: 'lifted',
      feedPlace: { place: 'pick', rank: 1 },
    },
    {
      id: 'f2',
      kind: 'reading',
      status: 'active',
      title: 'Energy grid decision',
      sourceLabel: 'Main Journal',
      gist: 'Major energy grid decision announced for Friday.',
      publishedAt: TUE_1230 - 900_000,
      priority: 'lifted',
      feedPlace: { place: 'lead', rank: 0 },
    },
  ];
  const makeState = ({ edition, pausedFeed = true } = {}) => ({
    isServerMode: true,
    ready: true,
    section: 'today',
    statusFilter: 'active',
    query: '',
    items,
    start: { isOpen: false },
    firstBriefPreparation: TUE_1230 - 60_000,
    firstBriefOpened: false,
    firstBriefBarDismissed: false,
    firstBriefShortcutsSeen: false,
    view: {},
    feed: {},
    mail: {},
    chosen: { modules: [] },
    server: {
      ai: {
        sortingJobs: {
          feed: pausedFeed
            ? { state: 'held', reason: 'usage_pause', resumesAt: THU_1100, sorted: 9, total: 505, pending: 496, sorter: 'Claude Code', usagePause }
            : { state: 'done', sorted: 505, total: 505, pending: 0, sorter: 'Claude Code' },
        },
      },
      mail: { list: [{ id: 'work', name: 'Work', source: 'mail:work', address: 'me@example.test', ai: 'agent' }], accounts: 1 },
      brief: { edition: { slots: [TUE_1230], history: [], ...edition } },
      layout: { sections: ['today', 'feed', 'mail'] },
    },
  });

  // 3a. Brand-new profile paused during firstRun: shows the Board with the pause line AND picks (not empty spinner).
  const firstRunPaused = renderBrief(makeState({
    edition: {
      state: 'waiting',
      paragraphs: [],
      firstRun: { state: 'waitingForSorting', sorted: 0, total: 505, waitUntil: TUE_1230 + 240_000 },
    },
  }), true, TUE_1230);
  assert.match(firstRunPaused, /class="bd-status"/, 'pause line rendered on the Brief board');
  assert.match(firstRunPaused, /Sorting is paused\./);
  assert.match(firstRunPaused, /77% of this week’s allowance, and Counterphase stops at 75% by default/);
  assert.match(firstRunPaused, /Thursday at 11:00/);
  assert.match(firstRunPaused, /Friday contract sign-off/, 'Waiting for you pick is shown while paused');
  assert.match(firstRunPaused, /Energy grid decision/, 'Worth opening pick is shown while paused');
  assert.doesNotMatch(firstRunPaused, /first-run-brief/, 'does not hide picks behind the empty first-run screen while paused');

  // 3b. Real server paused state (state: 'paused', reason: 'usage_pause', problem + writingPaused, paragraphs: []).
  const serverPaused = renderBoardBrief(makeState({
    edition: {
      state: 'paused',
      reason: 'usage_pause',
      problem: 'Your Claude subscription has used 77% of this week’s allowance, and Counterphase stops at 75% by default so it never uses it all. Background work is paused.',
      resumesAt: THU_1100,
      canRetry: true,
      writingPaused: { reason: 'usage_pause', until: THU_1100, usagePause },
      paragraphs: [],
    },
  }), TUE_1230);
  assert.match(serverPaused, /class="bd-status"/);
  assert.match(serverPaused, /Sorting is paused\./);
  assert.match(serverPaused, /data-action="open-setting" data-id="ai\.pause"[^>]*>Change the limit</);
  assert.doesNotMatch(serverPaused, /brief-edition-retry/, 'never offers generic Try again for a usage pause');
  assert.match(serverPaused, /Energy grid decision/, 'picks stay visible');

  // 3c. Thin edition while writing is paused: NEVER presents the thin lead as the Brief; shows pause line + picks.
  const thinState = makeState({
    edition: {
      state: 'ready',
      slot: TUE_1230,
      at: TUE_1230,
      writer: 'Claude Code',
      thin: true,
      writingPaused: { reason: 'usage_pause', until: THU_1100, usagePause },
      paragraphs: [{ section: 'news', text: 'Minor update about a local bench.', ids: ['f1'] }],
    },
  });
  const thinHtml = renderBoardBrief(thinState, TUE_1230);
  assert.doesNotMatch(thinHtml, /<section class="bl\b/, 'thin lead is never presented as the Brief while paused');
  assert.match(thinHtml, /class="bd-status"/, 'pause line is shown instead of the thin lead');
  assert.match(thinHtml, /Sorting is paused\./);
  assert.match(thinHtml, /Friday contract sign-off/, 'Waiting for you picks are shown');
  assert.match(thinHtml, /Energy grid decision/, 'Worth opening picks are shown');
  // First-Brief bar also does not announce "Your first Brief is ready" for a thin edition while paused.
  const barHtml = renderFirstBriefBar(thinState, TUE_1230);
  assert.match(barHtml, /data-first-brief-bar="paused"/);
  assert.doesNotMatch(barHtml, /Your first Brief is ready/);

  // 3d. Rewritten full edition after pause clears: page takes the new lead quietly alongside the picks.
  const fullHtml = renderBoardBrief(makeState({
    pausedFeed: false,
    edition: {
      state: 'ready',
      slot: TUE_1230,
      at: TUE_1230 + 240_000,
      writer: 'Claude Code',
      paragraphs: [{ section: 'news', text: 'Major energy grid decision announced for Friday.', ids: ['f2'] }],
    },
  }), TUE_1230 + 240_000);
  assert.match(fullHtml, /<section class="bl\b/, 'full rewritten edition renders as the lead');
  assert.match(fullHtml, /Major energy grid decision announced for Friday\./);
  assert.doesNotMatch(fullHtml, /class="bd-status"|Sorting is paused/);
  assert.match(fullHtml, /Friday contract sign-off/);
});

test('4. (a) Brief firstRun reports the live sorted count instead of a stale 0 of 233, and clears firstRun when writing is paused', async (t) => {
  const d = editionsFixture(t, {
    progress: {
      firstDay: true,
      settled: false,
      paused: false,
      windowDone: false,
      backlogDone: false,
      feed: { sorted: 0, total: 233, settled: false, paused: false, window: { sorted: 0, total: 233, pending: 233, done: false } },
    },
  });
  let read = await d.run();
  assert.equal(read.firstRun?.sorted, 0);
  assert.equal(read.firstRun?.total, 233);

  // Sorting progresses without another wake: read() still reports the true live sorted count.
  d.progress = {
    firstDay: true,
    settled: false,
    paused: false,
    windowDone: false,
    backlogDone: false,
    feed: { sorted: 147, total: 233, settled: false, paused: false, window: { sorted: 147, total: 233, pending: 86, done: false } },
  };
  read = d.worker.read();
  assert.equal(read.firstRun?.sorted, 147);
  assert.equal(read.firstRun?.total, 233);

  // Once writing itself is paused (e.g. after sorting finishes), firstRun is replaced by the writing-paused state.
  d.progress = {
    firstDay: true,
    settled: true,
    paused: false,
    windowDone: true,
    backlogDone: true,
    feed: { sorted: 233, total: 233, settled: true, paused: false, window: { sorted: 233, total: 233, pending: 0, done: true } },
  };
  d.blocker = {
    until: THU_1100,
    reason: 'usage_pause',
    message: 'Your Claude subscription has used 77% of this week’s allowance, and Counterphase stops at 75% by default so it never uses it all. Background work is paused.',
    usagePause: { provider: 'Claude', window: 'week', usedPercent: 77, limitPercent: 75, isCustomLimit: false, isBilled: false, exhausted: false },
  };
  read = await d.run();
  assert.equal(read.firstRun, undefined, 'never stuck on firstRun when writing is paused');
  assert.equal(read.state, 'paused');
  assert.equal(read.writingPaused?.reason, 'usage_pause');
  assert.equal(read.writingPaused?.usagePause?.usedPercent, 77);
});

test('5. (b & d) when writing is paused after sorting finishes, Brief and first-Brief bar use Feed pause words + Change the limit (ai.pause), and ready bar shows Your first Brief is ready · Open', () => {
  resetSortingWatch();
  const usagePause = {
    provider: 'Claude',
    window: 'week',
    usedPercent: 77,
    limitPercent: 75,
    isCustomLimit: false,
    isBilled: false,
    exhausted: false,
  };
  const state = {
    isServerMode: true,
    ready: true,
    section: 'today',
    statusFilter: 'active',
    query: '',
    items: [
      { id: 'f1', kind: 'reading', status: 'active', title: 'Harbour upgrade', sourceLabel: 'Port News', gist: 'Harbour cranes are upgraded.', publishedAt: TUE_1230 - 3_600_000, priority: 'lifted', feedPlace: { place: 'lead', rank: 0 } },
    ],
    start: { isOpen: false },
    firstBriefPreparation: TUE_1230 - 60_000,
    firstBriefOpened: false,
    firstBriefBarDismissed: false,
    firstBriefShortcutsSeen: false,
    view: {},
    feed: {},
    mail: {},
    chosen: { modules: [] },
    server: {
      ai: {
        sortingJobs: {
          feed: { state: 'done', sorted: 233, total: 233, pending: 0, sorter: 'Claude Code' },
          mail: { state: 'done', sorted: 18, total: 18, pending: 0, sorter: 'Claude Code' },
        },
      },
      mail: { list: [], accounts: 0 },
      brief: {
        edition: {
          state: 'paused',
          reason: 'usage_pause',
          resumesAt: THU_1100,
          canRetry: true,
          writingPaused: { reason: 'usage_pause', until: THU_1100, usagePause },
          paragraphs: [],
          slots: [TUE_1230],
          history: [],
        },
      },
      layout: { sections: ['today', 'feed', 'mail'] },
    },
  };
  const briefHtml = renderBoardBrief(state, TUE_1230);
  assert.match(briefHtml, /Brief writing is paused\. Your Claude subscription has used 77% of this week’s allowance, and Counterphase stops at 75% by default so it never uses it all\. It resumes Thursday at 11:00\./);
  assert.match(briefHtml, /data-action="open-setting" data-id="ai\.pause"[^>]*>Change the limit</);
  assert.match(briefHtml, /data-action="retry-sorting" data-id="sort-retry" data-kind="brief"[^>]*>Write now</);
  assert.match(briefHtml, /Harbour upgrade/, 'picks remain visible');

  const barHtml = renderFirstBriefBar(state, TUE_1230);
  assert.match(barHtml, /data-first-brief-bar="paused"/);
  assert.match(barHtml, /Brief writing is paused\./);
  assert.match(barHtml, /Your Claude subscription has used 77% of this week’s allowance, and Counterphase stops at 75% by default so it never uses it all\. It resumes Thursday at 11:00\./);
  assert.match(barHtml, /data-action="open-setting" data-id="ai\.pause"[^>]*>Change the limit</);
  assert.doesNotMatch(barHtml, /about \d+ minute/);

  // (d) Even without firstBriefPreparation in browser prefs, transitioning from firstRun to ready renders "Your first Brief is ready · Open".
  const waitingNoPref = {
    ...state,
    firstBriefPreparation: 0,
    server: {
      ...state.server,
      brief: { edition: { state: 'waiting', firstRun: { state: 'writing', sorted: 233, total: 233 }, paragraphs: [] } },
    },
  };
  observeSorting(waitingNoPref, { now: TUE_1230 });
  const readyNoPref = {
    ...waitingNoPref,
    server: {
      ...state.server,
      brief: { edition: { state: 'ready', paragraphs: [{ section: 'news', text: 'Harbour cranes are upgraded.', ids: ['f1'] }] } },
    },
  };
  observeSorting(readyNoPref, { now: TUE_1230 + 2000 });
  const readyBar = renderFirstBriefBar(readyNoPref, TUE_1230 + 3000);
  assert.match(readyBar, /data-first-brief-bar="ready"/);
  assert.match(readyBar, /Your first Brief is ready<\/b> · <button type="button" class="fb-open" data-action="open-first-brief">Open<\/button>/);
  resetSortingWatch();
});

test('6. (c) stand-in AI + Mail + Brief: one "Sort now" lifts pause for Feed, Mail AND first Brief until that one edition exists, then re-engages immediately', async (t) => {
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const counts = { feed: 0, mail: 0, brief: 0 };
  const imap = await startImap(null, {
    messages: [
      letter({
        from: 'Nadia Corwell <nadia@corwell.example>',
        subject: 'Friday workshop headcount',
        ago: 2,
        text: 'Hello, can you confirm the Friday workshop headcount before noon? We need final numbers for the hall.',
      }, 0),
    ],
  });
  t.after(() => imap.stop());

  const ai = createAiModule({
    tickMs: 50,
    quietMs: 0,
    minBatch: 1,
    settleMs: 0,
    readClaude: async () => [{ name: 'week', used: 0.77, resetsAt: Date.now() + 24 * 3_600_000 }],
    askClaude: async (request) => {
      if (request.schema?.properties?.sections) {
        counts.brief += 1;
        const { items } = JSON.parse(request.prompt);
        return { text: JSON.stringify({ sections: [{ section: items[0].section, text: items[0].text, items: [items[0].n] }] }) };
      }
      const parsed = JSON.parse(request.prompt);
      if (parsed.mails) {
        counts.mail += 1;
        return {
          text: JSON.stringify({
            items: parsed.mails.map(({ n }) => ({
              n,
              group: 'reply',
              ask: 'Confirm headcount',
              line: 'Nadia asked for the Friday workshop headcount before noon.',
              replies: [{ label: 'Confirm 18', text: 'Confirmed, 18 people for Friday.' }],
            })),
          }),
        };
      }
      counts.feed += 1;
      return good(request);
    },
  });
  const mail = createMailModule({
    credentials: fakeCredentials(),
    tickMs: 50,
    imapOptions: { plainLoopback: true },
    sorting: { tickMs: 50, settleMs: 25 },
  });

  const app = await openReaders(t, {
    modules: [ai, mail, brief],
    ai: CLAUDE,
    feeds: [FEED],
    seed: (store) => store.recordFetch(FEED.url, [
      { ...entry(1), publishedAt: Date.now() - 2 * 3_600_000, title: 'Harbour solar ferry launch', excerpt: 'The new electric harbour ferry enters service on Monday.', body: 'The new electric harbour ferry enters service on Monday.' },
      { ...entry(2), publishedAt: Date.now() - 3 * 3_600_000, title: 'Canal bridge schedule', excerpt: 'Canal bridge maintenance runs through Thursday evening.', body: 'Canal bridge maintenance runs through Thursday evening.' },
    ], ok),
  });

  // Connect stand-in mailbox with AI enabled.
  const added = await app.person('/api/mail/accounts', {
    type: 'mail', ai: 'agent', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Work',
  });
  assert.equal(added.status, 200);

  // Wait for mailbox sync + meter check; while paused at 77%, nothing sorts and no Brief is written.
  for (let i = 0; i < 80; i += 1) {
    const snap = (await app.person('/api/items')).body;
    if (snap.modules.ai.sortingJobs.feed.reason === 'usage_pause' && snap.items.some((one) => one.kind === 'mail')) break;
    await delay(50);
  }
  await delay(200);
  assert.deepEqual(counts, { feed: 0, mail: 0, brief: 0 }, 'nothing runs while paused past 75%');

  // ONE press of "Sort now" (Feed's scope: 'read'): lifts Feed, Mail AND first Brief, and returns the result line.
  const retried = await app.person('/api/ai/retry', { scope: 'read' });
  assert.equal(retried.status, 200);
  assert.equal(retried.body.lifted, 'first-brief');
  assert.match(retried.body.message, /Pause lifted for Feed, Mail and your first Brief\. The pause applies again once your first Brief is ready\./);
  // While active, listLine carries the lift note too.
  const liftedJobs = sortingJobsOf({
    ai: { liftedForFirstBrief: true, sortingJobs: { feed: { state: 'working', sorted: 1, total: 2 }, mail: { state: 'working', sorted: 0, total: 1 } } },
  });
  assert.match(listLine(liftedJobs.feed, 'feed').note, /The pause applies again once your first Brief is ready/);
  assert.match(listLine(liftedJobs.mail, 'mail').note, /The pause applies again once your first Brief is ready/);

  // Wait for Feed, Mail AND first Brief to all finish from that ONE press.
  for (let i = 0; i < 160; i += 1) {
    const snap = (await app.person('/api/items')).body;
    if (counts.feed >= 1 && counts.mail >= 1 && snap.modules.brief.edition.paragraphs?.length) break;
    await delay(50);
  }
  const afterBrief = (await app.person('/api/items')).body;
  assert.ok(counts.feed >= 1, 'Feed sorted from the one Sort now press');
  assert.ok(counts.mail >= 1, 'Mail sorted from the SAME Sort now press (no second press needed)');
  assert.equal(counts.brief, 1, 'first Brief written from the same Sort now press');
  assert.equal(afterBrief.modules.brief.edition.paragraphs.length, 1);
  assert.equal(afterBrief.modules.ai.liftedForFirstBrief, undefined, 'lift clears immediately once first Brief exists');

  // Immediately after the first Brief exists, the 75% pause applies again to new arrivals!
  const feedCallsBefore = counts.feed;
  app.store.recordFetch(FEED.url, [
    { ...entry(1), publishedAt: Date.now() - 2 * 3_600_000, title: 'Harbour solar ferry launch', excerpt: 'The new electric harbour ferry enters service on Monday.', body: 'The new electric harbour ferry enters service on Monday.' },
    { ...entry(2), publishedAt: Date.now() - 3 * 3_600_000, title: 'Canal bridge schedule', excerpt: 'Canal bridge maintenance runs through Thursday evening.', body: 'Canal bridge maintenance runs through Thursday evening.' },
    { ...entry(3), publishedAt: Date.now() - 10_000, title: 'Fresh arrival after Brief', excerpt: 'A new item arriving right after the first Brief.', body: 'A new item arriving right after the first Brief.' },
  ], ok);
  await delay(250);
  const afterNewItem = (await app.person('/api/items')).body;
  assert.equal(counts.feed, feedCallsBefore, 'pause re-engaged immediately after first Brief: new arrival is not sorted');
  assert.equal(afterNewItem.modules.ai.sortingJobs.feed.reason, 'usage_pause');
});

test('7. (b & c & d) headless Chrome on shipped server: Change the limit opens Manage focused on subscription pause, Sort now shows result line and first-Brief bar offers Open', { skip: !CHROME, timeout: 60_000 }, async (t) => {
  const ai = createAiModule({
    tickMs: 50,
    quietMs: 0,
    minBatch: 1,
    settleMs: 0,
    credentials: fakeCredentials(),
    detect: async () => ({ clis: [{ id: 'claude', label: 'Claude Code', version: '2.0.0', signedIn: true, models: ['sonnet'] }], local: [] }),
    readClaude: async () => [{ name: 'week', used: 0.77, resetsAt: Date.now() + 24 * 3_600_000 }],
    askClaude: async (request) => {
      if (request.schema?.properties?.sections) {
        const { items } = JSON.parse(request.prompt);
        return { text: JSON.stringify({ sections: [{ section: items[0].section, text: items[0].text, items: [items[0].n] }] }) };
      }
      return good(request);
    },
  });
  const kept = MODULES.filter(({ id }) => !['ai', 'brief', 'mail', 'calendar', 'phone'].includes(id));
  const app = await openReaders(t, {
    modules: [ai, brief, ...kept],
    ai: CLAUDE,
    feeds: [FEED],
    seed: (store) => store.recordFetch(FEED.url, [
      { ...entry(1), publishedAt: Date.now() - 2 * 3_600_000, title: 'Harbour solar ferry launch', excerpt: 'The new electric harbour ferry enters service on Monday.', body: 'The new electric harbour ferry enters service on Monday.' },
      { ...entry(2), publishedAt: Date.now() - 3 * 3_600_000, title: 'Canal bridge schedule', excerpt: 'Canal bridge maintenance runs through Thursday evening.', body: 'Canal bridge maintenance runs through Thursday evening.' },
    ], ok),
  });
  // Wait for meter check to engage the 75% pause before opening the browser.
  for (let i = 0; i < 80; i += 1) {
    const snap = (await app.person('/api/items')).body;
    if (snap.modules.ai.sortingJobs.feed.reason === 'usage_pause') break;
    await new Promise((r) => setTimeout(r, 50));
  }

  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/feed`, {
    width: 1280,
    height: 800,
    before: `
      sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});
      localStorage.setItem('counterphase.web.view.v1', JSON.stringify({
        firstBriefPreparation: Date.now() - 30000,
        firstBriefOpened: false,
        firstBriefBarDismissed: false,
      }));
    `,
  });

  try {
    // 1. Feed and first-Brief bar both show the pause with "Change the limit" pointing to ai.pause.
    await page.until(() => document.querySelector('[data-first-brief-bar="paused"] [data-id="ai.pause"]'));
    await page.click('[data-first-brief-bar="paused"] [data-id="ai.pause"]');
    // 2. Clicking "Change the limit" opens the Manage dialog focused directly on #ai-subscription-pause.
    await page.until(() => document.querySelector('.ai-dialog #ai-subscription-pause'));
    const focusedId = await page.run(() => document.activeElement?.id);
    assert.equal(focusedId, 'ai-subscription-pause', 'Change the limit lands directly on the subscription pause control');
    await page.click('#ai-close');
    await page.until(() => !document.querySelector('.ai-dialog'));

    // 3. Return to Feed and click "Sort now": shows the result toast, finishes sorting + first Brief,
    //    and first-Brief bar transitions to "Your first Brief is ready · Open".
    await page.click('[data-action="nav"][data-section="feed"]');
    await page.until(() => document.querySelector('[data-first-brief-bar="paused"] [data-action="retry-sorting"]'));
    await page.click('[data-first-brief-bar="paused"] [data-action="retry-sorting"]');
    await page.until(() => /Pause lifted for Feed, Mail and your first Brief/.test(document.querySelector('.toast')?.textContent || ''));
    await page.until(() => document.querySelector('[data-first-brief-bar="ready"]'), 20_000);
    const readyText = await page.run(() => document.querySelector('[data-first-brief-bar="ready"]')?.textContent.replace(/\s+/g, ' ').trim());
    assert.match(readyText, /Your first Brief is ready · Open/);
    await page.click('[data-action="open-first-brief"]');
    await page.until(() => document.querySelector('[data-action="nav"][data-section="today"][aria-current="page"]'));
    await page.until(() => !document.querySelector('[data-first-brief-bar]'));
  } finally {
    await page.close();
  }
});

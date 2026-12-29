import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { CONFIG_FORMAT } from '../server/config.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { createCatchUp } from '../server/modules/ai/catch-up.mjs';
import { scoreItem } from '../server/modules/ai/catch-up-rank.mjs';
import { forgetInCatchUp } from '../server/modules/ai/forget.mjs';
import { dayOf } from '../server/modules/ai/limits.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { JsonFile } from '../server/storage.mjs';
import { startFeature } from './server-door-helpers.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const FIXED_NOW = new Date(2026, 11, 16, 12, 0, 0).getTime();
const CLAUDE = { type: 'cli', cli: 'claude', model: 'default' };
const LONG = 'A synthetic paragraph describing a fictional harbor timetable and lighthouse log.';
const SUBJECTS = [
  'maritime navigation beacons', 'botanical garden glasshouses', 'ceramic kiln glazing', 'mountain railway viaducts',
  'acoustic concert hall woodwork', 'coastal tide gauges', 'historic clocktower gears', 'orchard grafting techniques',
  'glacier meltwater hydrology', 'wooden boatbuilding joinery', 'alpine weather stations', 'woven tapestry looms',
  'bridge suspension cables', 'desert solar concentrators', 'subterranean limestone caves', 'river lock hydraulics',
  'arctic icebreaker hulls', 'vintage letterpress type', 'tidal turbine blades', 'urban rainwater cisterns',
];
const FEEDS = ['Alpha', 'Beta', 'Gamma', 'Delta'].map((title) => ({
  url: `https://${title.toLowerCase()}.example/feed`,
  title,
}));

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, limitMs = 6000) {
  const stop = Date.now() + limitMs;
  while (Date.now() < stop) {
    if (await check()) return;
    await pause(10);
  }
  assert.fail('Timed out waiting for condition');
}

async function setUpAi(t, { clock = { at: FIXED_NOW }, saved, rules, reply } = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-rank-3c-wiring-'));
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  store.setLimits({ feedDays: 30 });
  const started = [];
  t.after(async () => {
    for (const running of started) {
      if (!running.stopped) {
        running.stopped = true;
        await running.stop();
      }
    }
    store.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const config = { format: CONFIG_FORMAT, ai: CLAUDE, aiFor: {}, aiBackup: null, aiBudget: null, feeds: FEEDS };
  const calls = [];
  const ask = async (request) => {
    const { items } = JSON.parse(request.prompt.slice(request.prompt.indexOf('{')));
    const callIndex = calls.length;
    calls.push(items.map((item) => item.title));
    const answered = reply
      ? await reply(items, request, callIndex)
      : items.map(({ n, title }) => ({ n, importance: 50, summary: `Summary for ${title}.` }));
    return { text: typeof answered === 'string' ? answered : JSON.stringify({ items: answered }) };
  };

  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  const file = path.join(dataDir, 'modules', 'ai.json');
  if (saved) await fs.writeFile(file, JSON.stringify(saved));
  if (rules) await fs.writeFile(path.join(dataDir, 'rules.jsonc'), JSON.stringify(rules, null, 2));

  let seq = 0;
  const publish = async (feedIndex, entries) => {
    const at = clock.at;
    const feed = FEEDS[feedIndex % FEEDS.length];
    const ok = { lastAttemptAt: at, lastSuccessAt: at, nextAttemptAt: at + 1, failures: 0, error: null };
    return store.recordFetch(feed.url, entries.map((entry) => {
      const id = ++seq;
      const guid = entry.guid || entry.externalId || `ext-${id}`;
      return {
        guid,
        url: entry.url || `${feed.url}/${id}`,
        kind: entry.kind || 'reading',
        title: entry.title,
        excerpt: entry.excerpt || LONG,
        body: entry.body || LONG,
        publishedAt: entry.publishedAt ?? at,
      };
    }), ok);
  };

  const start = async () => {
    const running = await startFeature(
      createAiModule({ askClaude: ask, askLocal: ask, tickMs: 5, quietMs: 0, minBatch: 1, settleMs: 0 }),
      {
        dataDir,
        store,
        readConfig: async () => structuredClone(config),
        getFeeds: async () => FEEDS,
        now,
        settings: new JsonFile(file, { now }),
        onWarning() {},
      },
    );
    running.stopped = false;
    const origStop = running.stop;
    running.stop = async () => {
      if (running.stopped) return;
      running.stopped = true;
      await origStop();
    };
    started.push(running);
    return running;
  };

  return { dataDir, store, clock, calls, publish, start };
}

test('with 20 old stored items where 3 match a goal, the first catch-up batch contains all 3 goal matches and never nominates a private item', async (t) => {
  const clock = { at: FIXED_NOW };
  const { calls, publish, start, store } = await setUpAi(t, {
    clock,
    // Limit 4 -> 1 catch-up batch (8 items) on day 1.
    saved: { format: 'counterphase-ai-1', usageLevel: { version: 1, preset: 'custom', limit: 4 } },
    rules: {
      counterphase: 1,
      goals: [
        {
          id: 'goal-astronomy',
          text: 'more astronomy',
          enabled: true,
          topics: [{ name: 'astronomy', delta: 24 }],
        },
      ],
      exceptions: [],
    },
  });

  const oldAt = clock.at - 15 * DAY_MS;
  // 17 ordinary old items published first (newer than the goal matches, so plain sync order would pick them first).
  for (let i = 0; i < 17; i += 1) {
    const subject = SUBJECTS[i % SUBJECTS.length];
    await publish(i % FEEDS.length, [{
      externalId: `plain-${i + 1}`,
      title: `Field notes on ${subject} #${i + 1}`,
      excerpt: `Synthetic field report covering ${subject} inspection number ${i + 1}.`,
      body: `Synthetic field report covering ${subject} inspection number ${i + 1}.`,
      publishedAt: oldAt - i * 60_000,
    }]);
  }
  // 3 older goal-matching items at the tail of sync order.
  const goalTitles = [
    'Astronomy observatory tracks faint comet trail',
    'Astronomy mirror polishing reaches final stage',
    'Astronomy radio array logs new pulsar timing',
  ];
  const goalBodies = [
    'Synthetic astronomy report about optical comet trajectory and night-sky photometry.',
    'Synthetic astronomy report about borosilicate telescope mirror grinding tolerances.',
    'Synthetic astronomy report about radio interferometer millisecond pulsar pulses.',
  ];
  for (let i = 0; i < goalTitles.length; i += 1) {
    await publish(i % FEEDS.length, [{
      externalId: `goal-match-${i + 1}`,
      title: goalTitles[i],
      excerpt: goalBodies[i],
      body: goalBodies[i],
      publishedAt: oldAt - (5 + i) * DAY_MS,
    }]);
  }
  // Plus a private goal-matching item that must never be nominated or sent.
  await publish(0, [{
    externalId: 'priv-astronomy',
    title: 'Astronomy private notebook draft',
    excerpt: 'Synthetic private astronomy note about eyepiece filters that must stay off limits.',
    body: 'Synthetic private astronomy note about eyepiece filters that must stay off limits.',
    publishedAt: oldAt,
  }]);

  const privateItem = store.listAll(() => 'feeds').find((item) => item.title === 'Astronomy private notebook draft');
  assert.ok(privateItem, 'private item exists in store');
  await store.choose([['mark', privateItem.id, { private: true }]]);

  const running = await start();
  await until(() => calls.length === 1 && store.readRecords('ai_state')?.progress?.catchUp?.judgedIds?.length === 8);
  await pause(60);
  await running.stop();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, 8);
  for (const title of goalTitles) {
    assert.ok(calls[0].includes(title), `first catch-up batch must contain goal match "${title}"`);
  }
  assert.equal(calls[0].includes('Astronomy private notebook draft'), false, 'private item must never be nominated');
  const persistedCatchUp = store.readRecords('ai_state').progress.catchUp;
  assert.equal(JSON.stringify(persistedCatchUp).includes(privateItem.id), false, 'private ID never leaks into catch-up state');
});

test('a restart keeps the nomination cursor and continues rotating without resetting', async (t) => {
  const clock = { at: new Date(2026, 11, 16, 23, 55, 0).getTime() };
  const { calls, publish, start, store } = await setUpAi(t, {
    clock,
    saved: { format: 'counterphase-ai-1', usageLevel: { version: 1, preset: 'custom', limit: 4 } },
  });

  const oldAt = clock.at - 18 * DAY_MS;
  for (let i = 0; i < 20; i += 1) {
    const subject = SUBJECTS[i % SUBJECTS.length];
    await publish(i % FEEDS.length, [{
      externalId: `rot-${i + 1}`,
      title: `Archived dossier on ${subject} (${i + 1})`,
      excerpt: `Synthetic archival entry examining ${subject} measurements for station ${i + 1}.`,
      body: `Synthetic archival entry examining ${subject} measurements for station ${i + 1}.`,
      publishedAt: oldAt - i * 60_000,
    }]);
  }

  // First launch runs day 1's catch-up batch and persists nominationCursor + carry.
  const firstRun = await start();
  await until(() => calls.length === 1 && store.readRecords('ai_state')?.progress?.catchUp?.judgedIds?.length === 8);
  await firstRun.stop();

  const afterFirst = store.readRecords('ai_state').progress.catchUp;
  assert.ok(afterFirst.nominationCursor, 'nominationCursor persisted in ai_state');
  assert.ok(afterFirst.nominationCursor.rotatingIndex >= 1, 'rotatingIndex advanced on first batch');
  assert.ok(afterFirst.nominationCursor.olderTurn >= 1, 'olderTurn advanced on first batch');
  assert.ok(afterFirst.carry && typeof afterFirst.carry === 'object', 'carry persisted in ai_state');

  // Restart on the same day keeps the exact nominationCursor without advancing or resetting it.
  const secondRun = await start();
  await pause(80);
  await secondRun.stop();

  const afterSecond = store.readRecords('ai_state').progress.catchUp;
  assert.deepEqual(afterSecond.nominationCursor, afterFirst.nominationCursor, 'same-day restart keeps nominationCursor');
  assert.deepEqual(afterSecond.carry, afterFirst.carry, 'same-day restart keeps carry');

  // Restart after midnight resumes with the saved nominationCursor and advances it further.
  clock.at += 10 * 60_000;
  const thirdRun = await start();
  await until(() => calls.length === 2 && store.readRecords('ai_state')?.progress?.catchUp?.judgedIds?.length === 16);
  await thirdRun.stop();

  const afterThird = store.readRecords('ai_state').progress.catchUp;
  assert.ok(
    afterThird.nominationCursor.rotatingIndex > afterFirst.nominationCursor.rotatingIndex,
    'rotatingIndex continues advancing after restart',
  );
  assert.ok(
    afterThird.nominationCursor.olderTurn > afterFirst.nominationCursor.olderTurn,
    'olderTurn continues advancing after restart',
  );
  assert.equal(new Set([...calls[0], ...calls[1]]).size, 16, 'no duplicate items across restart');
});

test('forgetting a private item removes it from carry, queue, judgedIds, and lastScannedId', () => {
  // 1. Array carry containing a private ID.
  let savedArray = {
    active: true,
    cursor: 1,
    scanCursor: 3,
    lastScannedId: 'priv-item',
    queue: ['ok-1', 'priv-item', 'ok-2'],
    judgedIds: ['ok-1', 'priv-item'],
    lastSeenAt: FIXED_NOW,
    hasSynced: true,
    startedAt: FIXED_NOW,
    nominationCursor: { rotatingIndex: 2, olderTurn: 4 },
    carry: ['priv-item', 'ok-2'],
  };
  const qArray = createCatchUp({
    items: () => [{ id: 'ok-1' }, { id: 'ok-2' }],
    load: () => savedArray,
    save: (nextState) => { savedArray = nextState; },
    now: () => FIXED_NOW,
  });
  assert.equal(qArray.forget((id) => id === 'priv-item'), true);
  assert.deepEqual(savedArray.carry, ['ok-2']);
  assert.deepEqual(savedArray.queue, ['ok-1', 'ok-2']);
  assert.deepEqual(savedArray.judgedIds, ['ok-1']);
  assert.equal(savedArray.lastScannedId, null);
  assert.deepEqual(savedArray.nominationCursor, { rotatingIndex: 2, olderTurn: 4 });

  // 2. Object carry containing nested ID lists/keys alongside numeric quota counts.
  let savedObj = {
    active: true,
    cursor: 0,
    scanCursor: 2,
    lastScannedId: 'ok-2',
    queue: ['priv-carry', 'ok-2'],
    judgedIds: [],
    lastSeenAt: FIXED_NOW,
    hasSynced: true,
    startedAt: FIXED_NOW,
    nominationCursor: { rotatingIndex: 1, olderTurn: 2 },
    carry: {
      bestAllAges: 0,
      older: 1,
      uncertain: 0,
      rotating: 0,
      ids: ['priv-carry', 'ok-2'],
    },
  };
  const qObj = createCatchUp({
    items: () => [{ id: 'ok-2' }],
    load: () => savedObj,
    save: (nextState) => { savedObj = nextState; },
    now: () => FIXED_NOW,
  });
  assert.equal(qObj.forget((id) => id === 'priv-carry'), true);
  assert.deepEqual(savedObj.carry, {
    bestAllAges: 0,
    older: 1,
    uncertain: 0,
    rotating: 0,
    ids: ['ok-2'],
  });
  assert.equal(JSON.stringify(savedObj).includes('priv-carry'), false);

  // 3. Persisted-state helper `forgetInCatchUp` also scrubs carry in place.
  const rawPersisted = {
    queue: ['priv-in-place', 'ok-3'],
    cursor: 1,
    judgedIds: ['priv-in-place'],
    lastScannedId: 'ok-3',
    carry: { older: 1, ids: ['priv-in-place', 'ok-3'] },
  };
  forgetInCatchUp(rawPersisted, (id) => id === 'priv-in-place');
  assert.deepEqual(rawPersisted.carry, { older: 1, ids: ['ok-3'] });
  assert.equal(JSON.stringify(rawPersisted).includes('priv-in-place'), false);
});

test('ranking caches scored candidates until the scanned set or cues change and only ranks scanned unjudged items', () => {
  const list = Array.from({ length: 12 }, (_, i) => ({
    id: `cand-${String(i + 1).padStart(2, '0')}`,
    kind: 'reading',
    feedUrl: `https://feed-${(i % 3) + 1}.example/rss`,
    title: i === 10 ? 'Astronomy special edition' : `Routine update ${i + 1}`,
    publishedAt: FIXED_NOW - (10 + i) * DAY_MS,
  }));

  const scoredBatches = [];
  let activeInterests = [];
  const spyScore = (item, cues) => {
    scoredBatches[scoredBatches.length - 1].push(item.id);
    return scoreItem(item, cues);
  };

  let persisted = null;
  const queue = createCatchUp({
    items: () => list,
    cues: () => ({ interests: activeInterests, scoreItem: spyScore }),
    load: () => persisted,
    save: (nextState) => { persisted = nextState; },
    now: () => FIXED_NOW,
  });

  queue.start({ at: FIXED_NOW });

  // First hasWork() ranks the 12 scanned unjudged candidates once.
  scoredBatches.push([]);
  assert.equal(queue.hasWork(), true);
  assert.equal(scoredBatches[0].length, 12);

  // Calling next(4) immediately with the same scanned set and cues hits the cache (0 new scoreItem calls).
  scoredBatches.push([]);
  const firstBatch = queue.next(4);
  assert.equal(firstBatch.length, 4);
  assert.equal(scoredBatches[1].length, 0, 'next() reused cached ranking');

  // Changing cues invalidates the cache and promotes the matching item.
  activeInterests = ['astronomy'];
  scoredBatches.push([]);
  const afterCuesChange = queue.next(4);
  assert.equal(scoredBatches[2].length, 12, 'changing cues recomputed ranking');
  assert.equal(afterCuesChange[0].id, 'cand-11', 'astronomy item promoted first after cue change');

  // Judging 4 items invalidates the cache and only scores the 8 remaining unjudged candidates.
  const judgedIds = afterCuesChange.map(({ id }) => id);
  queue.judged(judgedIds);
  scoredBatches.push([]);
  const secondBatch = queue.next(4);
  assert.equal(secondBatch.length, 4);
  assert.equal(scoredBatches[3].length, 8, 'only remaining unjudged candidates were ranked');
  for (const id of judgedIds) {
    assert.equal(scoredBatches[3].includes(id), false, `already-judged ${id} was not ranked again`);
  }
});

test('catch-up retries only omitted or invalid items once across restarts, with explicit recovery', async (t) => {
  const { calls, publish, start, store, clock } = await setUpAi(t, {
    saved: { format: 'counterphase-ai-1', usageLevel: { version: 1, preset: 'custom', limit: 4 } },
    reply: (items, _request, call) => items.flatMap(({ n, title, text }) => {
      if (call === 0 && title === 'Omitted') return [];
      return [{ n, importance: 50, summary: title === 'Invalid' && call < 2 ? null : text }];
    }),
  });
  await publish(0, ['Grounded', 'Omitted', 'Invalid'].map((title) => ({
    title, body: `The fictional harbour log records a lighthouse inspection for ${title.toLowerCase()}.`,
    publishedAt: clock.at - 16 * DAY_MS,
  })));
  const id = (title) => store.listItems(FEEDS).find((item) => item.title === title).id;
  const result = (title) => store.readRecords('ai_results')[id(title)];
  const first = await start();
  await until(() => result('Grounded')?.state === 'ok');
  await first.stop();
  clock.at += DAY_MS;
  const second = await start();
  await until(() => result('Omitted')?.state === 'ok');
  await second.stop();
  clock.at += DAY_MS;
  const third = await start();
  await pause(100);
  assert.deepEqual(calls.map((titles) => [...titles].sort()), [
    ['Grounded', 'Invalid', 'Omitted'], ['Invalid', 'Omitted'],
  ]);
  assert.equal(result('Invalid')?.state, 'failed');
  assert.equal(result('Invalid').summary, undefined);
  assert.equal(result('Grounded').summary, 'The fictional harbour log records a lighthouse inspection for grounded.');
  assert.equal(result('Omitted').summary, 'The fictional harbour log records a lighthouse inspection for omitted.');
  assert.deepEqual([2, 1, 0].map((daysAgo) =>
    store.aiAttempts.usedByShare(dayOf(clock.at - daysAgo * DAY_MS)).catchUp), [1, 1, 0]);
  const retry = third.routes.find(({ path }) => path === '/api/ai/retry');
  await retry.handle({ body: {}, by: 'person' });
  await until(() => result('Invalid')?.state === 'ok');
  assert.deepEqual(calls.slice(2), [['Invalid']]);
  assert.equal(store.aiAttempts.usedByShare(dayOf(clock.at)).catchUp, 1);
});

for (const scenario of ['invalid entries', 'malformed JSON', 'privacy change']) {
  test(`wholly unusable catch-up stays bounded after ${scenario}`, async (t) => {
    const makePrivate = scenario === 'privacy change';
    const { calls, publish, start, store, clock } = await setUpAi(t, {
      saved: { format: 'counterphase-ai-1', usageLevel: { version: 1, preset: 'custom', limit: 4 } },
      reply: (items) => scenario === 'malformed JSON'
        ? 'Incomplete JSON response'
        : items.map(({ n }) => ({ n, importance: 50, summary: null })),
    });
    await publish(0, [{ title: 'Tide gauge report', publishedAt: clock.at - 16 * DAY_MS }]);
    const { id } = store.listItems(FEEDS)[0];
    const first = await start();
    await until(() => store.readRecords('ai_results')[id]?.catchUpFailures === 1);
    if (makePrivate) {
      assert.equal(store.readRecords('ai_results')[id]?.catchUpFailures, 1);
      await store.choose([['mark', id, { private: true }]]);
      await until(() => !store.readRecords('ai_results')[id]);
    }
    await first.stop();
    clock.at += DAY_MS;
    const second = await start();
    if (!makePrivate) await until(() => store.readRecords('ai_results')[id]?.catchUpFailures === 2);
    await pause(80);
    await second.stop();
    clock.at += DAY_MS;
    const third = await start();
    if (!makePrivate) await until(() => store.readRecords('ai_results')[id]?.catchUpFailures === 3);
    await pause(80);
    await third.stop();
    assert.equal(calls.length, makePrivate ? 1 : 3);
    assert.deepEqual([2, 1, 0].map((daysAgo) =>
      store.aiAttempts.usedByShare(dayOf(clock.at - daysAgo * DAY_MS)).catchUp), [1, makePrivate ? 0 : 1, makePrivate ? 0 : 1]);
    if (makePrivate) {
      assert.equal(store.readRecords('ai_results')[id], undefined);
      assert.equal(JSON.stringify(store.readRecords('ai_state').progress.catchUp).includes(id), false);
    }
  });
}

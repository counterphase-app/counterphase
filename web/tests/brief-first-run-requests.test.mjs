/**
 * The Brief's requests during the first run: the "You might have missed" pass asks at most once an hour and backs off
 * after a failure, and the first edition is written once, then once more when the first backlog is sorted. Stand-in
 * models and invented mail only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { startModules } from '../server/module-host.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createBriefModule } from '../server/modules/brief/index.mjs';
import { createEditions } from '../server/modules/brief/editions.mjs';
import { MISSED_PROMPT } from '../server/modules/brief/missed-engine.mjs';
import choices from '../server/modules/choices/index.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { createMessagesModule } from '../server/modules/messages/index.mjs';
import { createPeopleModule } from '../server/modules/people/index.mjs';
import { createRemindersModule } from '../server/modules/reminders/index.mjs';
import { createRulesModule } from '../server/modules/rules/index.mjs';
import { createWorkModule } from '../server/modules/work/index.mjs';
import { fakeCredentials, tempDir } from './server-mail-helpers.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = Date.parse('2026-12-15T23:00:00Z');
const ACC = 'mail:acctfirst001';
const CODEX = { type: 'cli', cli: 'codex', model: 'default' };
const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

/** The Brief with every module it reads, a Codex stand-in, and a clock the test moves. */
async function world(t, { missedAnswer } = {}) {
  const dataDir = await tempDir(t);
  const clock = { at: T0 };
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  const doors = openDoors(store);
  const asked = { missed: 0, other: 0 };
  const aiMod = createAiModule({
    credentials: fakeCredentials(),
    tickMs: 60_000,
    quietMs: 60_000,
    askCodex: async ({ systemPrompt, prompt }) => {
      if (systemPrompt === MISSED_PROMPT) {
        asked.missed += 1;
        if (missedAnswer) return missedAnswer();
        const mail = JSON.parse(prompt).items.find((one) => one.source === 'mail');
        return { text: JSON.stringify({ picks: mail ? [{ items: [mail.n], title: 'A quote waits for an answer.', detail: 'Due tomorrow.' }] : [] }) };
      }
      asked.other += 1;
      return { text: '{}' };
    },
  });
  const modules = await startModules(
    [choices, aiMod, createPeopleModule(), createRulesModule(), createRemindersModule(), createBriefModule(), createWorkModule(), createMessagesModule(), createCalendarModule()],
    { dataDir, store, doors, now, readConfig: async () => ({ feeds: [], ai: CODEX }), getFeeds: async () => [], fetchFn: async () => { throw new Error('no network'); }, onWarning: () => {} },
  );
  t.after(async () => {
    await modules.stop();
    await store.close();
  });
  await store.choose([['account', ACC, { ai: 'agent' }]]);
  let n = 0;
  /** New mail, as the first sync and sorting bring it in. */
  const arrive = (count) => store.upsertItems(ACC, Array.from({ length: count }, () => {
    n += 1;
    return {
      externalId: `m${n}`, kind: 'mail', sourceLabel: 'Home', title: `Quote ${n} of £${100 + n} due tomorrow`,
      author: `Sender ${n} <s${n}@example.org>`, sender: `s${n}@example.org`, folder: 'INBOX', thread: [`t${n}`],
      body: `Please confirm quote ${n} by tomorrow.`, publishedAt: clock.at - (2 + n) * MINUTE,
    };
  }), { complete: false });
  /** The person's page asks for what is new: every status read wakes the Brief. */
  const look = async () => {
    modules.decorate(doors.person.listItems([]));
    modules.status(doors.person);
    await settle();
  };
  return { clock, asked, arrive, look };
}

test('during the first run the missed pass asks once, not on every minute and every new mail (24 requests in 16 minutes before)', async (t) => {
  const w = await world(t);
  await w.arrive(3);
  for (let minute = 0; minute <= 16; minute += 1) {
    if (minute % 2) await w.arrive(2);
    await w.look();
    w.clock.at += MINUTE;
  }
  await w.look();
  assert.equal(w.asked.missed, 1, `one request in 16 minutes, saw ${w.asked.missed}`);
  // An hour later, with new mail, it may ask again: once.
  w.clock.at = T0 + HOUR + 5 * MINUTE;
  await w.arrive(1);
  await w.look();
  await w.look();
  assert.equal(w.asked.missed, 2);
});

test('a failing missed pass retries with back-off and never loops', async (t) => {
  const w = await world(t, { missedAnswer: () => ({ text: 'not json' }) });
  await w.arrive(2);
  // Three hours, a look every minute, new mail every ten.
  for (let minute = 0; minute < 180; minute += 1) {
    if (minute % 10 === 0) await w.arrive(1);
    await w.look();
    w.clock.at += MINUTE;
  }
  // At 0, then after 10, 30 and 120 minutes: 0, 10, 40, 160.
  assert.equal(w.asked.missed, 4, `back-off 10, 30, 120 minutes, saw ${w.asked.missed}`);
});

function editionsWorld(t, progress, { fail = () => false } = {}) {
  const items = [{ id: 'r', kind: 'reading', status: 'active', title: 'Ferry', gist: 'The ferry will run later.', extra: {} }];
  const d = { at: new Date(2026, 11, 15, 23).getTime(), calls: 0, saved: {}, progress };
  const ctx = {
    now: () => d.at, store: { touch() {} }, canWriteEdition: () => true,
    doors: { agents: { getItem: (id) => items.find((item) => item.id === id) } },
    listView: async () => items,
    sortingProgress: () => d.progress,
    askAi: async (_job, request) => {
      d.calls += 1;
      request.onDispatch();
      if (fail(d.calls)) throw new Error('The writer did not answer.');
      return { text: JSON.stringify({ sections: [{ section: 'news', text: 'The ferry will run later.', items: [1] }] }) };
    },
  };
  d.worker = createEditions(ctx, d.saved, async () => {});
  t.after(() => d.worker.stop());
  d.run = async () => { d.worker.wake(); await d.worker.finished(); return d.worker.read(); };
  return d;
}

test('the first edition is written once, then once more when the first backlog is sorted, and not again in that slot', async (t) => {
  const d = editionsWorld(t, { firstDay: true, settled: true, backlogDone: false, feed: { sorted: 300, total: 720 } });
  await d.run();
  assert.equal(d.calls, 1, 'written when enough is sorted');
  for (let i = 0; i < 20; i += 1) {
    d.at += MINUTE;
    await d.run();
  }
  assert.equal(d.calls, 1, 'not again while the backlog is sorted, whatever arrives');
  d.progress = { ...d.progress, backlogDone: true, feed: { sorted: 720, total: 720 } };
  for (let i = 0; i < 20; i += 1) {
    d.at += MINUTE;
    await d.run();
  }
  assert.equal(d.calls, 2, 'once more when the first backlog is sorted');
  assert.equal((await d.run()).state, 'ready');
});

test('a failed rewrite of the first edition keeps the first one and is not tried again', async (t) => {
  const d = editionsWorld(t, { firstDay: true, settled: true, backlogDone: false }, { fail: (n) => n === 2 });
  await d.run();
  d.progress = { ...d.progress, backlogDone: true };
  for (let i = 0; i < 30; i += 1) {
    d.at += MINUTE;
    await d.run();
  }
  assert.equal(d.calls, 2);
  const read = await d.run();
  assert.equal(read.state, 'ready');
  assert.equal(read.paragraphs.length, 1);
});

test('a profile without a first backlog writes its first edition once', async (t) => {
  const d = editionsWorld(t, { firstDay: true, settled: true, backlogDone: null });
  for (let i = 0; i < 10; i += 1) {
    await d.run();
    d.at += MINUTE;
  }
  assert.equal(d.calls, 1);
});

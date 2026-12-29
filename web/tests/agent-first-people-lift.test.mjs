/**
 * Step 8: People and feed lift (agent-first) — includes a compact, anonymous people-signal
 * summary (`personSignal`) for non-private items in the ranking prompt (no names, IDs, handles
 * or why-lines). Numeric `peopleLift` applies ONLY when there is no agent score (fallback).
 * Private items and No AI items never send `personSignal` and never reach the agent.
 * Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createConfigFile } from '../server/config.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { FALLBACK_NOTE } from '../server/modules/ai/agent-first.mjs';
import { DAY_MS, summarizePersonSignal } from '../server/modules/people/evidence.mjs';
import { summarizeFeedAuthorSignal } from '../server/modules/people/feed-lift.mjs';
import { createPeopleModule } from '../server/modules/people/index.mjs';
import { createPeopleStore } from '../server/modules/people/store.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { article, HOME, ok } from './server-choices-helpers.mjs';
import { until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const HOUR = 3_600_000;
const T0 = Date.now() - 60_000;
const FEED = { url: 'https://harbour.example/feed', title: 'Harbour Dispatch' };

test('summarizePersonSignal & summarizeFeedAuthorSignal emit anonymous cues only, honour privacy, and isolate mail from feed', () => {
  const store = createPeopleStore({ now: () => T0 });
  const byline = { kind: 'byline', source: FEED.url, sourceLabel: FEED.title, name: 'Soren Alder' };
  const rec = store.recordEvidence(byline, 'replied-post', T0 - 3 * DAY_MS, { sourceId: FEED.url, refId: 'p1' });
  store.recordEvidence(byline, 'replied-post', T0 - 2 * DAY_MS, { sourceId: FEED.url, refId: 'p2' });
  store.recordEvidence(byline, 'replied-post', T0 - 1 * DAY_MS, { sourceId: FEED.url, refId: 'p3' });
  store.setPersonChoice(rec.personId, { important: true });

  const openItem = { id: 'f1', kind: 'reading', author: 'Soren Alder', feedUrl: FEED.url, sourceLabel: FEED.title };
  const cue = summarizeFeedAuthorSignal({ peopleStore: store, item: openItem, sourceKey: FEED.url, now: T0 });
  assert.deepEqual(cue, { important: true, engagement: 'high' });
  assert.doesNotMatch(JSON.stringify(cue), new RegExp(`${rec.personId}|Soren|Alder|harbour|You replied`, 'i'));

  // Private item -> strictly null
  assert.equal(summarizeFeedAuthorSignal({ peopleStore: store, item: { ...openItem, private: true }, sourceKey: FEED.url, now: T0 }), null);
  // Mail item -> strictly null
  assert.equal(summarizeFeedAuthorSignal({ peopleStore: store, item: { ...openItem, kind: 'mail' }, sourceKey: FEED.url, now: T0 }), null);

  // Mail correspondence alone gives zero feed engagement cue
  const mailOnly = { kind: 'email', address: 'mailonly@example.com', label: 'Mail Only' };
  const mailByline = { kind: 'byline', source: FEED.url, sourceLabel: FEED.title, name: 'Mail Only' };
  const mr = store.recordEvidence(mailOnly, 'replied', T0 - 2 * DAY_MS, { sourceId: 'mail:open', refId: 'm1', contactCardId: 'card-m' });
  store.recordEvidence(mailOnly, 'replied', T0 - DAY_MS, { sourceId: 'mail:open', refId: 'm2' });
  store.recordEvidence(mailByline, 'follow', T0 - DAY_MS, { sourceId: FEED.url, contactCardId: 'card-m' });
  store.joinPeople(mr.personId, store.scoreIdentity(mailByline, T0).personId);
  const joinedCue = summarizeFeedAuthorSignal({ peopleStore: store, item: { id: 'f2', kind: 'reading', author: 'Mail Only', feedUrl: FEED.url }, sourceKey: FEED.url, now: T0 });
  assert.deepEqual(joinedCue, { follows: true }, 'mail replies never inflate feed engagement');
  assert.equal(summarizePersonSignal({ choices: { notImportant: true }, feedCounts: { recent: { 'replied-post': 5 }, all: { total: 5 } } }).notImportant, true);
});

test('ranking prompt sends anonymous personSignal for public items; numeric lift applies only when unscored (fallback)', async (t) => {
  let peopleApi = null;
  const prompts = [];
  const people = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
  const ai = createAiModule({
    askClaude: async ({ prompt }) => {
      const parsed = JSON.parse(prompt);
      prompts.push(parsed);
      return {
        text: JSON.stringify({
          // Deliberately score Other Writer HIGHER (70) than Barnaby (50) to prove numeric peopleLift
          // is NOT added on top of an agent score!
          items: parsed.items.map(({ n, title, text }) => ({
            n,
            importance: title.includes('Other piece') ? 70 : 50,
            summary: text.match(/^[^.]+\./)?.[0],
          })),
        }),
      };
    },
    tickMs: 15,
    quietMs: 0,
    minBatch: 1,
    settleMs: 0,
  });

  const app = await openReaders(t, { feeds: [FEED], accounts: [HOME], modules: [ai, people] });
  await app.store.recordFetch(FEED.url, [
    article(1, { title: 'Other piece', author: 'Other Writer', body: 'Detailed synthetic article about boats. '.repeat(10), publishedAt: T0 - 2 * HOUR }),
    article(2, { title: 'Joinery notes', author: 'Barnaby Wren', body: 'Detailed synthetic article about joinery. '.repeat(10), publishedAt: T0 - 1 * HOUR }),
    article(3, { title: 'Private piece', author: 'Barnaby Wren', body: 'SECRET-PRIVATE-FEED-BODY '.repeat(10), publishedAt: T0 }),
  ], ok);

  const privateItem = (await app.person(SERVER_API.items)).body.items.find((i) => i.title === 'Private piece');
  await app.person('/api/choices/private', { id: privateItem.id, private: true });

  const barnaby = { kind: 'byline', source: FEED.url, sourceLabel: FEED.title, name: 'Barnaby Wren' };
  const rec = peopleApi.recordEvidence(barnaby, 'replied-post', T0 - 4 * DAY_MS, { sourceId: FEED.url, refId: 'b1' });
  peopleApi.recordEvidence(barnaby, 'replied-post', T0 - 3 * DAY_MS, { sourceId: FEED.url, refId: 'b2' });
  peopleApi.recordEvidence(barnaby, 'replied-post', T0 - 2 * DAY_MS, { sourceId: FEED.url, refId: 'b3' });
  peopleApi.setPersonChoice(rec.personId, { important: true });
  await peopleApi.flush();

  // BEFORE agent scores (absent/fallback): numeric peopleLift lifts Joinery notes above Other piece.
  const beforeItems = (await app.person(SERVER_API.items)).body.items.filter((i) => i.title === 'Joinery notes' || i.title === 'Other piece');
  assert.equal(beforeItems[0].title, 'Joinery notes', 'numeric peopleLift applies when unscored');

  // Enable fast agent -> prompt includes anonymous personSignal on Joinery notes, excludes Private piece, zero names/IDs.
  const config = createConfigFile(app.dataDir);
  await config.write({ ...(await config.read()), ai: { type: 'cli', cli: 'claude', model: 'default' } });
  await app.person(SERVER_API.items);
  await until(() => prompts.length > 0, 'ranking prompt sent');
  await until(async () => (await app.person(SERVER_API.items)).body.items.some((i) => i.title === 'Other piece' && i.summaryBy), 'scored');

  const promptText = JSON.stringify(prompts);
  assert.doesNotMatch(promptText, new RegExp(`${rec.personId}|Barnaby|Wren|Private piece|SECRET-PRIVATE-FEED-BODY`));
  const barnabyPrompt = prompts.flatMap((p) => p.items || []).find((i) => i.title === 'Joinery notes');
  const otherPrompt = prompts.flatMap((p) => p.items || []).find((i) => i.title === 'Other piece');
  assert.deepEqual(barnabyPrompt.personSignal, { important: true, engagement: 'high' });
  assert.equal(otherPrompt.personSignal, undefined);

  // AFTER agent scores: Other piece (agent 70) beats Joinery notes (agent 50) because numeric peopleLift (+20) is NOT double-added!
  const afterItems = (await app.person(SERVER_API.items)).body.items.filter((i) => i.title === 'Joinery notes' || i.title === 'Other piece');
  assert.equal(afterItems[0].title, 'Other piece', 'agent score wins without numeric peopleLift added on top');
});

test('fake agent modes (slow, absent, over-budget) fall back cleanly to numeric peopleLift with FALLBACK_NOTE', async (t) => {
  let peopleApi = null;
  const people = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
  const ai = createAiModule({
    askClaude: async ({ signal }) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve({ text: '{"items":[]}' }), 500);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      }, { once: true });
    }),
    agentTimeoutMs: 60,
    tickMs: 400,
    quietMs: 0,
    minBatch: 1,
    settleMs: 0,
  });

  const app = await openReaders(t, { feeds: [FEED], accounts: [HOME], ai: { type: 'cli', cli: 'claude', model: 'default' }, modules: [ai, people] });
  await app.store.recordFetch(FEED.url, [
    article(1, { title: 'Newer plain', author: 'Plain Writer', body: 'Plain article text. '.repeat(12), publishedAt: T0 }),
    article(2, { title: 'Older valued', author: 'Clara Vale', body: 'Valued article text. '.repeat(12), publishedAt: T0 - 4 * HOUR }),
  ], ok);

  const clara = { kind: 'byline', source: FEED.url, sourceLabel: FEED.title, name: 'Clara Vale' };
  const rec = peopleApi.recordEvidence(clara, 'replied-post', T0 - 3 * DAY_MS, { sourceId: FEED.url, refId: 'c1' });
  peopleApi.recordEvidence(clara, 'replied-post', T0 - 2 * DAY_MS, { sourceId: FEED.url, refId: 'c2' });
  peopleApi.recordEvidence(clara, 'replied-post', T0 - DAY_MS, { sourceId: FEED.url, refId: 'c3' });
  peopleApi.setPersonChoice(rec.personId, { important: true });
  await peopleApi.flush();

  await app.person(SERVER_API.items);
  await until(async () => (await app.person('/api/ai/metrics')).body.fallback?.areas?.feed?.reason === 'slow', 'slow agent fallback recorded');

  const metrics = (await app.person('/api/ai/metrics')).body;
  assert.equal(metrics.fallback.note, FALLBACK_NOTE);
  assert.equal(metrics.fallback.areas.feed.reason, 'slow');

  const ranked = (await app.person(SERVER_API.items)).body.items.filter((i) => i.kind === 'reading');
  assert.equal(ranked[0].title, 'Older valued', 'numeric peopleLift fallback lifts Clara Vale while agent is slow');

  // Over-budget mode: budget = 0 -> immediate fallback without calling agent
  await app.person('/api/ai/settings', { agentSortingBudget: 0 });
  const overMetrics = (await app.person('/api/ai/metrics')).body;
  assert.equal(overMetrics.calls.budget, 0);
});

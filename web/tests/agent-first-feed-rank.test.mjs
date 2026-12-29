/**
 * Step 9: Feed rank (agent-first) — passes compact habits, people cues and goal summaries
 * into SYSTEM_PROMPT so the agent's importance sets the rank directly. Local habits, goalPoints
 * and peopleLift apply ONLY when an item is unscored or private, while keeping the
 * confirmed-friend guard in order.mjs.
 * Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createConfigFile } from '../server/config.mjs';
import { FALLBACK_NOTE } from '../server/modules/ai/agent-first.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { buildPrompt, SYSTEM_PROMPT } from '../server/modules/ai/prompt.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import { DAY_MS } from '../server/modules/people/evidence.mjs';
import { createPeopleModule } from '../server/modules/people/index.mjs';
import { createRulesModule } from '../server/modules/rules/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { article, HOME, ok } from './server-choices-helpers.mjs';
import { until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const HOUR = 3_600_000;
const T0 = Date.now() - 60_000;

const CRAFT_FEED = { url: 'https://craft.example/feed', title: 'Craft Journal', topic: 'Design' };
const WIRE_FEED = { url: 'https://wire.example/feed', title: 'Daily Wire', topic: 'News' };
const FRIEND_FEED = { url: 'https://friends.example/feed', title: 'Friends Notes', topic: 'Community' };

test('SYSTEM_PROMPT and buildPrompt carry compact habits, goals and anonymous personSignal in one pass', () => {
  assert.match(SYSTEM_PROMPT, /habits:/);
  assert.match(SYSTEM_PROMPT, /goals:/);
  assert.match(SYSTEM_PROMPT, /personSignal/);

  const built = JSON.parse(buildPrompt(
    [{ kind: 'reading', source: 'Craft Journal', title: 'Timber joinery', text: 'Long essay.', personSignal: { important: true, engagement: 'high' } }],
    { interests: ['Design'], less: ['Gossip'], goals: ['less news, more design'], habits: { often: ['Craft Journal'], seldom: ['Daily Wire'] } },
  ));
  assert.deepEqual(built.habits, { often: ['Craft Journal'], seldom: ['Daily Wire'] });
  assert.deepEqual(built.goals, ['less news, more design']);
  assert.deepEqual(built.items[0].personSignal, { important: true, engagement: 'high' });
});

test('agent importance sets feed rank without adding numeric habits/goalPoints/peopleLift; confirmed-friend guard stays active', async (t) => {
  let peopleApi = null;
  const prompts = [];
  const people = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
  const ai = createAiModule({
    askClaude: async ({ prompt }) => {
      const parsed = JSON.parse(prompt);
      prompts.push(parsed);
      return {
        text: JSON.stringify({
          items: parsed.items.map(({ n, title, text, fromFriend }) => ({
            n,
            // Deliberately score Daily Wire HIGHER (85) than Craft Journal (45) even though Craft has strong local
            // habits + goals, proving numeric habits/goalPoints do NOT override agent importance.
            // Score confirmed friend sharing news low (15) to verify the confirmed-friend guard still protects it!
            importance: title.includes('Wire lead') ? 85 : fromFriend ? 15 : 45,
            summary: text.match(/^[^.]+\./u)?.[0],
          })),
        }),
      };
    },
    tickMs: 15,
    quietMs: 0,
    minBatch: 1,
    settleMs: 0,
  });

  const app = await openReaders(t, {
    feeds: [CRAFT_FEED, WIRE_FEED, FRIEND_FEED],
    accounts: [HOME],
    modules: [ai, people, createLayoutModule(), createRulesModule()],
  });

  // Seed Craft Journal items and save 6 of them so strong local habit builds for Craft Journal.
  await app.store.recordFetch(CRAFT_FEED.url, [
    ...Array.from({ length: 6 }, (_, i) => article(10 + i, { title: `Craft study ${i}`, body: 'Craft article text. '.repeat(12), publishedAt: T0 - (10 + i) * HOUR })),
    article(20, { title: 'Craft fresh', body: 'Fresh craft article about hand planes. '.repeat(12), publishedAt: T0 - 1 * HOUR }),
  ], ok);
  // Seed Daily Wire items and dismiss 6 of them so strong negative local habit builds for Daily Wire.
  await app.store.recordFetch(WIRE_FEED.url, [
    ...Array.from({ length: 6 }, (_, i) => article(30 + i, { title: `Wire item ${i}`, body: 'Wire news text. '.repeat(12), publishedAt: T0 - (10 + i) * HOUR })),
    article(40, { title: 'Wire lead', body: 'Important breaking report on harbour rail. '.repeat(12), publishedAt: T0 - 2 * HOUR }),
  ], ok);
  // Seed confirmed friend sharing news + a private item that must never enter prompts or habits.
  await app.store.recordFetch(FRIEND_FEED.url, [
    article(50, { title: 'Breaking news: ferry timetable', author: 'Claire Brook', body: 'Sharing local news update about ferries. '.repeat(10), publishedAt: T0 - 3 * HOUR }),
    article(51, { title: 'Secret medical note', author: 'Dr Private', body: 'PRIVATE-RANK-TOKEN '.repeat(10), publishedAt: T0 - 1 * HOUR }),
  ], ok);

  const initialItems = (await app.person(SERVER_API.items)).body.items;
  const craftOldIds = initialItems.filter((i) => i.title.startsWith('Craft study')).map((i) => i.id);
  const wireOldIds = initialItems.filter((i) => i.title.startsWith('Wire item')).map((i) => i.id);
  const privateItem = initialItems.find((i) => i.title === 'Secret medical note');
  await app.person('/api/choices/private', { id: privateItem.id, private: true });
  await app.person(SERVER_API.state, {
    changes: [
      ...craftOldIds.map((id) => ({ id, saved: true, status: 'done' })),
      ...wireOldIds.map((id) => ({ id, status: 'done' })),
    ],
  });

  // Confirm Claire Brook as family/friend and confirm goal "less news, more from my friends"
  const claire = peopleApi.recordEvidence({ kind: 'byline', source: FRIEND_FEED.url, sourceLabel: FRIEND_FEED.title, name: 'Claire Brook' }, 'read-post', T0 - 2 * DAY_MS, { refId: 'f1' });
  peopleApi.setPersonChoice(claire.personId, { family: true });
  await peopleApi.flush();
  assert.equal((await app.person('/api/ai/goals/confirm', { text: 'less news, more from my friends' })).status, 200);

  // BEFORE agent scores (fallback): local habits + goals put Craft fresh above Wire lead!
  const unscored = (await app.person(SERVER_API.items)).body.items.filter((i) => i.status === 'active' && !i.private);
  assert.ok(
    unscored.findIndex((i) => i.title === 'Craft fresh') < unscored.findIndex((i) => i.title === 'Wire lead'),
    'unscored fallback uses local habits and goalPoints',
  );

  // Enable fast agent -> ONE pass receives habits, goals and anonymous fromFriend/personSignal cues.
  const config = createConfigFile(app.dataDir);
  await config.write({ ...(await config.read()), ai: { type: 'cli', cli: 'claude', model: 'default' } });
  await app.person(SERVER_API.items);
  await until(async () => {
    const items = (await app.person(SERVER_API.items)).body.items;
    return items.some((i) => i.title === 'Wire lead' && i.summaryBy)
      && items.some((i) => i.title === 'Craft fresh' && i.summaryBy)
      && items.some((i) => i.title === 'Breaking news: ferry timetable' && i.summaryBy);
  }, 'agent scored all active public items');

  const promptBlob = JSON.stringify(prompts);
  assert.ok(prompts.some((p) => p.habits?.often?.includes('Craft Journal') && p.habits?.seldom?.includes('Daily Wire')), 'habits sent to agent');
  assert.ok(prompts.some((p) => p.goals?.includes('less news, more from my friends')), 'approved goals sent to agent');
  assert.ok(prompts.flatMap((p) => p.items || []).some((i) => i.title === 'Breaking news: ferry timetable' && i.fromFriend === true), 'anonymous friend cue sent');
  assert.doesNotMatch(promptBlob, new RegExp(`${claire.personId}|Claire Brook|Secret medical note|PRIVATE-RANK-TOKEN`), 'privacy gate blocks private items and person names/IDs');

  // AFTER agent scores: Wire lead (agent 85) beats Craft fresh (agent 45) because local habits/goalPoints are NOT added on top!
  // AND Breaking news: ferry timetable (fromFriend, agent 15) is still protected by the confirmed-friend guard above Craft fresh (45)!
  const scored = (await app.person(SERVER_API.items)).body.items.filter((i) => i.status === 'active' && !i.private);
  const wireIdx = scored.findIndex((i) => i.title === 'Wire lead');
  const craftIdx = scored.findIndex((i) => i.title === 'Craft fresh');
  const friendIdx = scored.findIndex((i) => i.title === 'Breaking news: ferry timetable');
  assert.ok(wireIdx < craftIdx, 'agent importance sets feed rank without numeric habits overriding it');
  assert.ok(friendIdx < craftIdx, 'confirmed-friend guard still protects friend sharing news even when agent scored it 15');
});

test('fake agent modes (absent, slow, over-budget) fall back cleanly to local habits and goalPoints with FALLBACK_NOTE', async (t) => {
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

  const app = await openReaders(t, {
    feeds: [CRAFT_FEED, WIRE_FEED],
    accounts: [HOME],
    ai: { type: 'cli', cli: 'claude', model: 'default' },
    modules: [ai, createLayoutModule(), createRulesModule()],
  });
  await app.store.recordFetch(CRAFT_FEED.url, [
    ...Array.from({ length: 5 }, (_, i) => article(100 + i, { title: `Saved craft ${i}`, body: 'Craft body. '.repeat(12), publishedAt: T0 - (8 + i) * HOUR })),
    article(110, { title: 'Craft candidate', body: 'Craft body. '.repeat(12), publishedAt: T0 - 3 * HOUR }),
  ], ok);
  await app.store.recordFetch(WIRE_FEED.url, [
    article(120, { title: 'Wire candidate', body: 'Wire body. '.repeat(12), publishedAt: T0 - 1 * HOUR }),
  ], ok);

  const craftOld = (await app.person(SERVER_API.items)).body.items.filter((i) => i.title.startsWith('Saved craft')).map((i) => i.id);
  await app.person(SERVER_API.state, { changes: craftOld.map((id) => ({ id, saved: true, status: 'done' })) });

  await app.person(SERVER_API.items);
  await until(async () => (await app.person('/api/ai/metrics')).body.fallback?.areas?.feed?.reason === 'slow', 'slow fallback');
  assert.equal((await app.person('/api/ai/metrics')).body.fallback.note, FALLBACK_NOTE);

  const fallbackOrder = (await app.person(SERVER_API.items)).body.items.filter((i) => i.status === 'active');
  assert.equal(fallbackOrder[0].title, 'Craft candidate', 'fallback uses local habits when agent is slow');
});

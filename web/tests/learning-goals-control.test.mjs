/**
 * End-to-end tests for L6: local goals with preview, precedence, local-only privacy,
 * versioned JSONC overrides with validation + 50-revision Undo, guarded agent controls,
 * Turn learning off keeping rules/goals, and Reset learning clearing everything learnt.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createConfigFile } from '../server/config.mjs';
import { createServerClient } from '../server/mcp/client.mjs';
import { createTools } from '../server/mcp/tools.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { describeGoal, parsePlainGoal } from '../server/modules/ai/goals.mjs';
import { MAX_OVERRIDE_REVISIONS, validateAlgorithmOverride, validatePeopleOverride, validateRulesOverride } from '../server/modules/ai/overrides.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import { createPeopleModule } from '../server/modules/people/index.mjs';
import { DAY_MS } from '../server/modules/people/evidence.mjs';
import reading from '../server/modules/reading/index.mjs';
import { createRulesModule } from '../server/modules/rules/index.mjs';
import { CLOSED } from '../src/agent/owner.js';
import { FORMS, PRESS } from '../src/agent/table.js';
import { approveAgent, testAgent } from './approved-agent.mjs';
import { NO_BROWSER } from './browser.mjs';
import { openServerPage } from './page-helpers.mjs';
import { ok } from './server-choices-helpers.mjs';
import { until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const HOUR = 3_600_000;
const T0 = Date.now() - 60_000;

const makeItem = (guid, title, publishedAt, extra = {}) => ({
  guid,
  url: `https://synthetic.example/${guid}`,
  title,
  author: extra.author || 'Staff Writer',
  excerpt: extra.excerpt || 'Synthetic excerpt.',
  body: extra.body || extra.excerpt || 'Synthetic body text.',
  publishedAt,
  ...extra,
});

const NEWS_FEED_A = { url: 'https://wire.example/feed', title: 'Daily News Wire', topic: 'News' };
const NEWS_FEED_B = { url: 'https://gazette.example/feed', title: 'Morning Gazette', topic: 'News' };
const FRIEND_FEED = { url: 'https://notes.example/feed', title: 'Community Notes', topic: 'Community' };
const DESIGN_FEED = { url: 'https://craft.example/feed', title: 'Craft Journal', topic: 'Design' };

function readDbTable(dataDir, table) {
  const db = new DatabaseSync(path.join(dataDir, 'counterphase.db'), { readOnly: true });
  try {
    return db.prepare(`SELECT * FROM ${table}`).all();
  } finally {
    db.close();
  }
}

async function seedGoalScenario(app, peopleApi) {
  // 6 general news items across 2 news feeds (recent so they dominate the Brief before the goal)
  await app.store.recordFetch(NEWS_FEED_A.url, [
    makeItem('n1', 'Breaking news update one', T0 - 1 * HOUR, { author: 'News Desk', excerpt: 'General news report one.' }),
    makeItem('n2', 'Breaking news update two', T0 - 2 * HOUR, { author: 'News Desk', excerpt: 'General news report two.' }),
    makeItem('n3', 'Breaking news update three', T0 - 3 * HOUR, { author: 'News Desk', excerpt: 'General news report three.' }),
  ], ok);
  await app.store.recordFetch(NEWS_FEED_B.url, [
    makeItem('n4', 'World news roundup four', T0 - 1.5 * HOUR, { author: 'World Staff', excerpt: 'General news report four.' }),
    makeItem('n5', 'World news roundup five', T0 - 2.5 * HOUR, { author: 'World Staff', excerpt: 'General news report five.' }),
    makeItem('n6', 'World news roundup six', T0 - 3.5 * HOUR, { author: 'World Staff', excerpt: 'General news report six.' }),
  ], ok);

  // 4 items from confirmed friends (slightly older so they sit lower BEFORE the goal).
  // One friend item explicitly shares NEWS to prove "a friend sharing news counts as a friend"!
  await app.store.recordFetch(FRIEND_FEED.url, [
    makeItem('f1', 'Weekend harbour walk photos', T0 - 14 * HOUR, { author: 'Claire Brook', excerpt: 'Sunny afternoon by the river.' }),
    makeItem('f2', 'Breaking news: local ferry timetable changes', T0 - 15 * HOUR, { author: 'Claire Brook', excerpt: 'Sharing this local news update for everyone.' }),
    makeItem('f3', 'New studio bench build', T0 - 16 * HOUR, { author: 'Sam Vale', excerpt: 'Finished the timber joinery today.' }),
    makeItem('f4', 'Autumn coffee roast notes', T0 - 17 * HOUR, { author: 'Sam Vale', excerpt: 'Light roast from Ethiopia.' }),
  ], ok);

  // Extra general design items so Brief has > 15 total candidates
  await app.store.recordFetch(DESIGN_FEED.url, Array.from({ length: 8 }, (_, idx) =>
    makeItem(`d${idx + 1}`, `Typography craft study ${idx + 1}`, T0 - (4 + idx) * HOUR, { author: `Editor ${idx + 1}`, excerpt: 'Notes on type layout and grid proportions.' }),
  ), ok);

  // Register Claire Brook (confirmed family/friend) and Sam Vale (confirmed important/friend) in local People store
  const claire = peopleApi.recordEvidence({ kind: 'byline', source: FRIEND_FEED.url, sourceLabel: FRIEND_FEED.title, name: 'Claire Brook' }, 'read-post', T0 - 3 * DAY_MS, { refId: 'r1' });
  const sam = peopleApi.recordEvidence({ kind: 'byline', source: FRIEND_FEED.url, sourceLabel: FRIEND_FEED.title, name: 'Sam Vale' }, 'read-post', T0 - 2 * DAY_MS, { refId: 'r2' });
  peopleApi.setPersonChoice(claire.personId, { family: true });
  peopleApi.setPersonChoice(sam.personId, { important: true });
  await peopleApi.flush();

  return { claireId: claire.personId, samId: sam.personId };
}

// ---- 1. Goals with preview ("less news, more from my friends") ------------------------------------

test('Goal preview ("less news, more from my friends"): Brief friends/news limits, friend sharing news, Feed access, confirm only', async (t) => {
  let peopleApi = null;
  const ai = createAiModule({ askCloud: async () => { throw new Error('Goals must never call cloud'); } });
  const people = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
  const app = await openReaders(t, {
    feeds: [NEWS_FEED_A, NEWS_FEED_B, FRIEND_FEED, DESIGN_FEED],
    modules: [ai, people, createLayoutModule(), createRulesModule()],
  });
  await seedGoalScenario(app, peopleApi);

  // Preview is strictly read-only and does NOT save anything yet
  const previewRes = await app.person('/api/ai/goals/preview', { text: 'I want less news, more from my friends' });
  assert.equal(previewRes.status, 200);
  const { preview, goals } = previewRes.body;
  assert.equal(goals.goals.length, 0, 'preview must not apply the goal');
  assert.equal(preview.goal.brief.friendsPlaces, 4);
  assert.equal(preview.goal.brief.maxOtherNews, 2);
  assert.ok(preview.goal.exceptions.some((e) => e.kind === 'friend_shares_news'));
  assert.equal(
    preview.summary,
    'Up to 4 Brief places for confirmed friends. At most 2 for other news. A friend sharing news counts as a friend.',
    'plain-words goal summary omits internal numeric weights',
  );

  // Preview shows who qualifies
  const qualifiedNames = preview.qualifyingPeople.map((p) => p.name).sort();
  assert.deepEqual(qualifiedNames, ['Claire Brook', 'Sam Vale']);

  // Brief preview: up to 4 confirmed friend items (including friend sharing news!), at most 2 other news
  const afterBriefFriends = preview.brief.after.filter((item) => item.isFriend);
  const afterBriefOtherNews = preview.brief.after.filter((item) => item.isOtherNews);
  assert.equal(afterBriefFriends.length, 4, 'all 4 friend items reserved in Brief');
  assert.ok(afterBriefFriends.some((item) => item.title.includes('local ferry timetable')), 'friend sharing news counts as a friend');
  assert.ok(afterBriefOtherNews.length <= 2, `at most 2 other news in Brief (got ${afterBriefOtherNews.length})`);
  assert.ok(preview.brief.removed.length > 0 || preview.brief.moved.length > 0, 'Brief preview shows movements');
  assert.ok(preview.feed.movedUp.length > 0 && preview.feed.movedDown.length > 0, 'Feed preview shows items moving up and down');

  // Confirm applies the goal and persists to rules.jsonc
  const confirmRes = await app.person('/api/ai/goals/confirm', { goal: preview.goal });
  assert.equal(confirmRes.status, 200);
  assert.equal(confirmRes.body.goals.goals.length, 1);
  const rulesJsonc = await fs.readFile(path.join(app.dataDir, 'rules.jsonc'), 'utf8');
  assert.match(rulesJsonc, /"counterphase": 1/);
  assert.match(rulesJsonc, /less news, more from my friends/i);

  // All 6 general news items remain accessible in Feed (never hidden!)
  const feedItems = (await app.person('/api/items')).body.items;
  const allNews = feedItems.filter((item) => item.sourceLabel === NEWS_FEED_A.title || item.sourceLabel === NEWS_FEED_B.title);
  assert.equal(allNews.length, 6, 'all news stays accessible in Feed');
  assert.ok(allNews.every((item) => !item.hiddenBy && !item.lowered), 'goals never hide items in Feed');
});

// ---- 2. Precedence: Privacy > Rules & explicit More/Less > Approved goals > Habits ---------------

test('Precedence (Astra line 44): privacy > rules & explicit More/Less > approved goals > habits; points cannot reverse a wish', async (t) => {
  let peopleApi = null;
  const ai = createAiModule({ askCloud: async () => { throw new Error('no cloud'); } });
  const people = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
  const app = await openReaders(t, {
    feeds: [NEWS_FEED_A, FRIEND_FEED],
    modules: [reading, ai, people, createLayoutModule(), createRulesModule()],
  });

  // Create heavy positive habit (+40ish) on NEWS_FEED_A by marking multiple items saved/mattered across days
  await app.store.recordFetch(NEWS_FEED_A.url, [
    makeItem('h1', 'Old wire report 1', T0 - 5 * DAY_MS),
    makeItem('h2', 'Old wire report 2', T0 - 4 * DAY_MS),
    makeItem('h3', 'Old wire report 3', T0 - 3 * DAY_MS),
    makeItem('h4', 'Old wire report 4', T0 - 2 * DAY_MS),
    makeItem('news-now', 'Fresh general news report', T0 - 1 * HOUR, { author: 'Wire Desk', excerpt: 'General news today.' }),
    makeItem('news-wanted', 'Urgent harbour bridge news', T0 - 1 * HOUR, { author: 'Wire Desk', excerpt: 'General news about harbour bridge.' }),
    makeItem('news-private', 'Private wire item', T0 - 1 * HOUR, { author: 'Wire Desk', excerpt: 'Private news item.' }),
  ], ok);
  await app.store.recordFetch(FRIEND_FEED.url, [
    makeItem('friend-now', 'Claire weekend note', T0 - 1 * HOUR, { author: 'Claire Brook', excerpt: 'Hello from the coast.' }),
    makeItem('friend-less', 'Claire muted topic crypto note', T0 - 1 * HOUR, { author: 'Claire Brook', excerpt: 'Talking about crypto tokens.' }),
  ], ok);

  const allItems = app.doors.person.listItems([NEWS_FEED_A, FRIEND_FEED]);
  const byTitle = (title) => allItems.find((i) => i.title === title);

  // Build strong habit for NEWS_FEED_A
  for (const title of ['Old wire report 1', 'Old wire report 2', 'Old wire report 3', 'Old wire report 4']) {
    const id = byTitle(title).id;
    await app.person('/api/state', { changes: [{ id, saved: true, read: true }] });
    await app.person('/api/ai/mattered', { id });
  }

  // Register Claire as confirmed friend
  const claire = peopleApi.recordEvidence({ kind: 'byline', source: FRIEND_FEED.url, sourceLabel: FRIEND_FEED.title, name: 'Claire Brook' }, 'read-post', T0 - 2 * DAY_MS, { refId: 'p1' });
  peopleApi.setPersonChoice(claire.personId, { family: true });
  await peopleApi.flush();

  // Privacy: mark news-private as private
  await app.person('/api/choices/private', { id: byTitle('Private wire item').id, private: true });
  // Explicit choices: More about "harbour bridge" and Less about "crypto"
  await app.person('/api/layout/change', { interests: ['harbour bridge'], less: ['crypto'] });
  // Approved goal: "less news, more from my friends"
  await app.person('/api/ai/goals/confirm', { text: 'less news, more from my friends' });

  const ordered = (await app.person('/api/items')).body.items;
  const pos = (title) => ordered.findIndex((i) => i.title === title);
  const itemOf = (title) => ordered.find((i) => i.title === title);

  // 1. Privacy wins: private item gets no goal or habit why
  assert.equal(itemOf('Private wire item').whyGoal, undefined);
  assert.equal(itemOf('Private wire item').whyLearnt, undefined);

  // 2. Explicit Less wins over positive friend goal: Claire's crypto item is lowered below normal items
  assert.equal(itemOf('Claire muted topic crypto note').lowered, true, 'explicit Less beats positive friend goal');
  assert.ok(pos('Claire muted topic crypto note') > pos('Fresh general news report'), 'lowered item stays at bottom');

  // 3. Explicit More/wanted topic wins over negative "less news" goal: wanted news beats regular news!
  assert.ok(pos('Urgent harbour bridge news') < pos('Fresh general news report'), 'explicit wanted topic beats less-news goal');

  // 4. Approved goal beats strong learnt habit (+40 on Daily News Wire): Claire beats Fresh general news report!
  assert.ok(pos('Claire weekend note') < pos('Fresh general news report'), 'approved goal beats learnt habit points');
});

// ---- 3. Local-only privacy: goals never appear in cloud prompts, agent tools, or logs ------------

test('Goals stay local: never in cloud prompts, agent tool outputs, agent API, or logs', async (t) => {
  const cloudPrompts = [];
  const warnings = [];
  let peopleApi = null;
  const ai = createAiModule({
    askClaude: async ({ systemPrompt, prompt }) => {
      cloudPrompts.push(`${systemPrompt}\n${prompt}`);
      return {
        text: JSON.stringify({
          items: [{ n: 1, importance: 60, summary: 'A synthetic summary.', why: 'Relevant.' }],
          events: [],
        }),
      };
    },
    tickMs: 60_000,
    quietMs: 0,
    minBatch: 1,
  });
  const people = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
  const app = await openReaders(t, {
    feeds: [NEWS_FEED_A, FRIEND_FEED],
    ai: { type: 'cli', cli: 'claude', model: 'default' },
    modules: [ai, people, createLayoutModule(), createRulesModule()],
  });

  await app.store.recordFetch(NEWS_FEED_A.url, [
    makeItem('g1', 'Morning bulletin on city parks', T0 - HOUR, { author: 'Wire Desk', body: 'A detailed report about city parks opening new paths this spring for visitors and cyclists.' }),
  ], ok);
  await app.store.recordFetch(FRIEND_FEED.url, [
    makeItem('g2', 'Notes on ceramic glaze', T0 - 2 * HOUR, { author: 'Claire Brook', body: 'Trying a stoneware glaze recipe in the home kiln this week.' }),
  ], ok);
  const claire = peopleApi.recordEvidence({ kind: 'byline', source: FRIEND_FEED.url, sourceLabel: FRIEND_FEED.title, name: 'Claire Brook' }, 'read-post', T0 - 2 * DAY_MS, { refId: 'l1' });
  peopleApi.setPersonChoice(claire.personId, { family: true });
  await peopleApi.flush();

  const CANARY = 'xylophone';
  await app.person('/api/ai/goals/confirm', { text: `less ${CANARY}, more from my friends` });

  // Trigger a cloud summary/scoring request by opening an item
  const firstId = app.doors.person.listItems([NEWS_FEED_A, FRIEND_FEED])[0].id;
  await app.person('/api/ai/summary', { id: firstId, viewer: 'viewer-12345678' });
  await until(() => cloudPrompts.length > 0, 5000);

  // 1. Cloud prompts contain ZERO goal text, canary, or friend names
  for (const sent of cloudPrompts) {
    assert.ok(!sent.toLowerCase().includes(CANARY), 'cloud prompt must not contain local goal canary');
    assert.ok(!sent.includes('your goal'), 'cloud prompt must not mention local goals');
    assert.ok(!sent.includes('Claire Brook'), 'cloud prompt must not contain people names');
  }

  // 2. Agent API endpoints refuse person-only goal/override reads & strip goal reasons from items/status
  assert.equal((await app.agent('/api/ai/goals')).status, 403);
  assert.equal((await app.agent('/api/ai/goals/preview', { text: 'less news' })).status, 403);
  assert.equal((await app.agent('/api/ai/goals/confirm', { text: 'less news' })).status, 403);
  assert.equal((await app.agent('/api/ai/overrides')).status, 403);
  assert.equal((await app.agent('/api/ai/overrides/save', { file: 'rules.jsonc', text: '{}' })).status, 403);
  assert.equal((await app.agent('/api/ai/overrides/undo', {})).status, 403);

  const agentStatus = JSON.stringify((await app.agent('/api/ai/status')).body);
  assert.ok(!agentStatus.includes(CANARY) && !agentStatus.includes('"goals"') && !agentStatus.includes('"overrides"'), 'agent status must not expose goals or overrides');

  const agentItems = JSON.stringify((await app.agent('/api/items')).body);
  assert.ok(!agentItems.toLowerCase().includes(CANARY) && !agentItems.includes('whyGoal') && !agentItems.includes('your goal'), 'agent /api/items must strip goal why lines');

  // 3. MCP tools never output stored local goals
  await approveAgent(app.dataDir);
  const client = createServerClient({ dataDir: app.dataDir, startCommand: 'counterphase serve', whoIsIt: testAgent });
  const tools = createTools({ client });
  const runTool = async (name, args = {}) => (await tools.find((one) => one.definition.name === name).run(args)).join('\n');

  for (const [toolName, args] of [['feed_overview', {}], ['list_items', {}], ['list_settings', {}]]) {
    const output = await runTool(toolName, args);
    assert.ok(!output.toLowerCase().includes(CANARY), `MCP tool ${toolName} must not leak local goal`);
    assert.ok(!output.includes('your goal'), `MCP tool ${toolName} must not leak goal why`);
  }

  // 4. Server logs/warnings contain ZERO local goal text
  const allWarnings = [...warnings, ...(app.warnings || [])].join('\n');
  assert.ok(!allWarnings.toLowerCase().includes(CANARY), 'server warnings/logs must not contain local goal text');
});

// ---- 4. Versioned JSONC overrides: validation, last-good fallback, 50-revision Undo --------------

test('JSONC overrides: validates ranges, references & conflicts, keeps last good on error, and supports 50-revision Undo', async (t) => {
  let peopleApi = null;
  const ai = createAiModule({ askCloud: async () => { throw new Error('no cloud'); } });
  const people = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
  const app = await openReaders(t, { feeds: [FRIEND_FEED], modules: [ai, people] });

  const claire = peopleApi.recordEvidence({ kind: 'byline', source: FRIEND_FEED.url, sourceLabel: FRIEND_FEED.title, name: 'Claire Brook' }, 'read-post', T0 - 2 * DAY_MS, { refId: 'o1' });
  await peopleApi.flush();

  // Valid algorithm.jsonc with comments
  const goodAlg = `// Custom weights\n{\n  "counterphase": 1,\n  "weights": { "page": { "items": 12 } }\n}\n`;
  assert.equal((await app.person('/api/ai/overrides/save', { file: 'algorithm.jsonc', text: goodAlg })).status, 200);

  // Range error rejected -> last good version (items: 12) stays intact!
  const badRange = `{"counterphase":1,"weights":{"page":{"items":999}}}`;
  const rangeRes = await app.person('/api/ai/overrides/save', { file: 'algorithm.jsonc', text: badRange });
  assert.equal(rangeRes.status, 400);
  assert.match(rangeRes.body.message, /1 to 50/);

  // Conflict error rejected (leastTop > top) -> last good version stays intact!
  const badConflict = `{"counterphase":1,"weights":{"page":{"top":2,"leastTop":5}}}`;
  const conflictRes = await app.person('/api/ai/overrides/save', { file: 'algorithm.jsonc', text: badConflict });
  assert.equal(conflictRes.status, 400);
  assert.match(conflictRes.body.message, /conflict/i);

  // Disk corruption + reload -> last good version stays active and error is shown!
  await fs.writeFile(path.join(app.dataDir, 'algorithm.jsonc'), '{ broken jsonc', 'utf8');
  const reloadRes = await app.person('/api/ai/overrides/reload', {});
  assert.equal(reloadRes.status, 200);
  assert.ok(reloadRes.body.errors['algorithm.jsonc'].length > 0, 'broken file error surfaced');
  assert.match(reloadRes.body.overrides.files['algorithm.jsonc'].text, /"items": 12/, 'last good version kept');

  // people.jsonc: opaque ID valid; email/name key rejected; unknown person ID rejected; conflicting important+notImportant rejected
  const goodPeople = `{"counterphase":1,"preferences":{"${claire.personId}":{"friend":true,"important":true}}}`;
  assert.equal((await app.person('/api/ai/overrides/save', { file: 'people.jsonc', text: goodPeople })).status, 200);
  assert.equal((await app.person('/api/ai/overrides/save', { file: 'people.jsonc', text: '{"counterphase":1,"preferences":{"claire@example.com":{"important":true}}}' })).status, 400);
  assert.equal((await app.person('/api/ai/overrides/save', { file: 'people.jsonc', text: '{"counterphase":1,"preferences":{"per-deadbeefdeadbeef":{"important":true}}}' })).status, 400);
  assert.equal((await app.person('/api/ai/overrides/save', { file: 'people.jsonc', text: `{"counterphase":1,"preferences":{"${claire.personId}":{"important":true,"notImportant":true}}}` })).status, 400);

  // rules.jsonc: opposing topic deltas conflict & unknown exception goalId reference rejected
  const opposingRules = JSON.stringify({
    counterphase: 1,
    goals: [
      { id: 'goal-a', text: 'more news', enabled: true, topics: [{ name: 'news', delta: 10 }] },
      { id: 'goal-b', text: 'less news', enabled: true, topics: [{ name: 'news', delta: -10 }] },
    ],
  });
  assert.equal((await app.person('/api/ai/overrides/save', { file: 'rules.jsonc', text: opposingRules })).status, 400);
  const badRefRules = JSON.stringify({
    counterphase: 1,
    goals: [],
    exceptions: [{ id: 'exc-1', goalId: 'goal-missing', kind: 'topic', value: 'weather' }],
  });
  assert.equal((await app.person('/api/ai/overrides/save', { file: 'rules.jsonc', text: badRefRules })).status, 400);

  // Undo for the last 50 settings revisions!
  // Save 52 revisions changing page.items between 10 and 20
  for (let i = 1; i <= MAX_OVERRIDE_REVISIONS + 2; i += 1) {
    const items = 10 + (i % 11);
    const res = await app.person('/api/ai/overrides/save', {
      file: 'algorithm.jsonc',
      text: `{"counterphase":1,"weights":{"page":{"items":${items}}}}`,
      label: `Revision ${i}`,
    });
    assert.equal(res.status, 200);
  }
  const beforeUndo = (await app.person('/api/ai/overrides')).body.overrides;
  assert.equal(beforeUndo.revisionCount, MAX_OVERRIDE_REVISIONS, 'keeps exactly the last 50 settings revisions');

  // Undo all 50 revisions cleanly
  for (let i = MAX_OVERRIDE_REVISIONS; i >= 1; i -= 1) {
    const res = await app.person('/api/ai/overrides/undo', {});
    assert.equal(res.status, 200);
    assert.equal(res.body.remaining, i - 1);
  }
  const emptyUndo = await app.person('/api/ai/overrides/undo', {});
  assert.equal(emptyUndo.status, 409, '51st undo cleanly reports nothing left');
});

test('describeGoal applies Comms plain-words templates verbatim (plural, singular, zero, and example)', () => {
  const example = parsePlainGoal('less news, more from my friends');
  assert.equal(
    describeGoal(example),
    'Up to 4 Brief places for confirmed friends. At most 2 for other news. A friend sharing news counts as a friend.',
  );
  // Singular and zero forms
  assert.equal(
    describeGoal({
      id: 'goal-1',
      text: 'single friend and no news',
      brief: { friendsPlaces: 1, maxOtherNews: 0, explorePlaces: 1 },
      people: [{ group: 'friends', delta: 16 }],
      topics: [{ name: 'news', delta: -18 }],
    }),
    'Up to 1 Brief place for confirmed friends. No other news in the Brief. 1 discovery place in the Brief.',
  );
  // Discovery turned off + topic/source/person without Brief rules
  assert.equal(
    describeGoal({
      id: 'goal-2',
      text: 'more design, less crypto',
      brief: { explorePlaces: 0 },
      topics: [{ name: 'design', delta: 16 }, { name: 'crypto', delta: -16 }],
      sources: [{ sourceKey: 'https://craft.example/feed', label: 'Craft Journal', delta: 16 }],
      people: [{ group: 'family', delta: 16 }],
    }),
    'Discovery in the Brief turned off. Show more design. Show less crypto. Show more from Craft Journal. Show more from confirmed family.',
  );
  // Plural discovery places
  assert.equal(
    describeGoal({ id: 'goal-3', text: 'more discovery', brief: { explorePlaces: 3 } }),
    '3 discovery places in the Brief.',
  );
});

// ---- 5. Security & spending guard: no setting can widen access or raise spending limits ----------

test('No override or goal can widen access or raise spending limits', () => {
  const forbiddenPayloads = [
    [validateAlgorithmOverride, '{"counterphase":1,"dailyItems":5000}'],
    [validateAlgorithmOverride, '{"counterphase":1,"aiBudget":{"monthly":999}}'],
    [validateAlgorithmOverride, '{"counterphase":1,"weights":{"spending":100}}'],
    [validateAlgorithmOverride, '{"counterphase":1,"agentAccess":"summary"}'],
    [validateAlgorithmOverride, '{"counterphase":1,"allowCloud":true}'],
    [validateRulesOverride, '{"counterphase":1,"limitUsd":100}'],
    [validateRulesOverride, '{"counterphase":1,"goals":[{"id":"goal-1","text":"hi","private":false}]}'],
    [validatePeopleOverride, '{"counterphase":1,"agentAccess":"summary","preferences":{}}'],
    [validatePeopleOverride, '{"counterphase":1,"shareWithAgent":true,"preferences":{}}'],
  ];
  for (const [fn, payload] of forbiddenPayloads) {
    assert.throws(() => fn(payload), /widen access or raise spending limits/i, payload);
  }
  for (const badGoal of [
    'increase my monthly spending limit to 100',
    'give agent access to private mail',
    'bypass privacy and enable cloud',
  ]) {
    assert.throws(() => parsePlainGoal(badGoal), /widen access or raise spending limits/i, badGoal);
  }
});

// ---- 6. Guarded agent controls + Turn learning off keeps rules and goals -------------------------

test('Guarded agent may propose goals/overrides via routes & MCP, only person confirms; Turn learning off keeps rules and goals', async (t) => {
  let peopleApi = null;
  const ai = createAiModule({ askCloud: async () => { throw new Error('no cloud'); } });
  const people = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
  const app = await openReaders(t, {
    feeds: [NEWS_FEED_A, FRIEND_FEED],
    modules: [reading, ai, people, createLayoutModule(), createRulesModule()],
  });
  await app.store.recordFetch(NEWS_FEED_A.url, [
    makeItem('a1', 'News item alpha', T0 - HOUR, { author: 'Desk', excerpt: 'General news.' }),
  ], ok);
  await app.store.recordFetch(FRIEND_FEED.url, [
    makeItem('a2', 'Claire note beta', T0 - 2 * HOUR, { author: 'Claire Brook', excerpt: 'Personal note.' }),
  ], ok);
  const claire = peopleApi.recordEvidence({ kind: 'byline', source: FRIEND_FEED.url, sourceLabel: FRIEND_FEED.title, name: 'Claire Brook' }, 'read-post', T0 - 2 * DAY_MS, { refId: 'g1' });
  peopleApi.setPersonChoice(claire.personId, { family: true });
  await peopleApi.flush();

  // Check agent/table.js classification: propose = asks, confirm = person, Forget everything removed!
  assert.equal(PRESS['propose-goal'], 'asks');
  assert.equal(FORMS['goal-form'], 'asks');
  assert.equal(PRESS['confirm-goal'], 'person');
  assert.equal(PRESS['confirm-override'], 'person');
  assert.equal(PRESS['undo-override'], 'person');
  assert.equal(PRESS['reset-learning'], 'person');
  assert.equal(PRESS['manage-learning'], undefined, 'Forget everything action removed');
  assert.match(CLOSED, /\.alg-goals/);

  // Agent proposes a goal via MCP tool `propose_goal`
  await approveAgent(app.dataDir);
  const client = createServerClient({ dataDir: app.dataDir, startCommand: 'counterphase serve', whoIsIt: testAgent });
  const tools = createTools({ client });
  const proposeGoalOut = (await tools.find((one) => one.definition.name === 'propose_goal').run({ goal: 'less news, more from my friends' })).join('\n');
  assert.match(proposeGoalOut, /Proposed, not applied/);

  // Goal is NOT active yet until person confirms!
  const beforeConfirm = (await app.person('/api/ai/goals')).body.goals;
  assert.equal(beforeConfirm.goals.length, 0);
  assert.equal(beforeConfirm.proposals.length, 1);

  // Agent also proposes an override via MCP tool `propose_override`
  const proposeOverrideOut = (await tools.find((one) => one.definition.name === 'propose_override').run({
    file: 'algorithm.jsonc',
    text: '{"counterphase":1,"weights":{"page":{"items":14}}}',
    note: 'Slightly calmer Brief',
  })).join('\n');
  assert.match(proposeOverrideOut, /Proposed edit to algorithm\.jsonc, not applied/);
  assert.equal((await app.person('/api/ai/overrides')).body.overrides.proposals.length, 1);

  // Agent cannot confirm either proposal
  assert.equal((await app.agent('/api/ai/goals/confirm', { proposalId: beforeConfirm.proposals[0].id })).status, 403);
  assert.equal((await app.agent('/api/ai/overrides/confirm', { proposalId: (await app.person('/api/ai/overrides')).body.overrides.proposals[0].id })).status, 403);

  // Person confirms the proposed goal
  const confirmed = await app.person('/api/ai/goals/confirm', { proposalId: beforeConfirm.proposals[0].id });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.goals.goals.length, 1);

  // Turn learning OFF -> habits stop, while explicit rules and approved goals STAY active!
  await app.person('/api/ai/learning/off', { off: true });
  const afterOffItems = (await app.person('/api/items')).body.items;
  const claireIdx = afterOffItems.findIndex((i) => i.title === 'Claire note beta');
  const newsIdx = afterOffItems.findIndex((i) => i.title === 'News item alpha');
  assert.ok(claireIdx < newsIdx, 'approved goal still lifts confirmed friend above news when learning is off');
  assert.equal((await app.person('/api/ai/goals')).body.goals.goals.length, 1, 'approved goal persists with learning off');
});

// ---- 7. End-to-end Reset learning clears learnt signals, taste, people evidence & local labels ----

test('Reset learning end-to-end: clears learnt signals, taste, people evidence & local labels; keeps explicit choices, label rules & goals; UI removes Forget everything', async (t) => {
  let peopleApi = null;
  const ai = createAiModule({ askCloud: async () => { throw new Error('no cloud'); } });
  const people = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
  const app = await openReaders(t, {
    feeds: [NEWS_FEED_A, FRIEND_FEED],
    modules: [reading, ai, people, createLayoutModule(), createRulesModule()],
  });

  // 1. Seed items that trigger local labels + learnt signals + taste
  await app.store.recordFetch(NEWS_FEED_A.url, [
    makeItem('r1', 'Quarterly roadmap sprint planning', T0 - 3 * DAY_MS, { author: 'Alex Stone', excerpt: 'Product roadmap deliverables and sprint review.' }),
    makeItem('r2', 'Quarterly roadmap budget meeting', T0 - 2 * DAY_MS, { author: 'Alex Stone', excerpt: 'Sprint planning and stakeholder meeting.' }),
    makeItem('r3', 'Quarterly roadmap release notes', T0 - 1 * DAY_MS, { author: 'Alex Stone', excerpt: 'Sprint deliverables for next week.' }),
  ], ok);
  await app.store.recordFetch(FRIEND_FEED.url, [
    makeItem('r4', 'Claire pottery workshop', T0 - 2 * HOUR, { author: 'Claire Brook', excerpt: 'New mugs from the studio.' }),
  ], ok);

  const items = app.doors.person.listItems([NEWS_FEED_A, FRIEND_FEED]);
  for (const item of items.filter((i) => i.sourceLabel === NEWS_FEED_A.title)) {
    await app.person('/api/state', { changes: [{ id: item.id, saved: true, read: true }] });
    await app.person('/api/ai/mattered', { id: item.id });
  }

  // 2. Add a taste correction, explicit label rule, local goal, and people evidence + explicit choice
  const tasteBefore = (await app.person('/api/ai/taste')).body.taste;
  assert.ok(tasteBefore.lines.length > 0, 'learnt taste lines present before Reset');
  await app.person('/api/ai/taste/wrong', { id: tasteBefore.lines[0].id, wrong: true });
  await app.person('/api/ai/labels/rules', { matchType: 'sender', value: 'sam@example.com', label: 'family' });
  await app.person('/api/ai/goals/confirm', { text: 'less news, more from my friends' });

  // People: Claire has explicit family choice + evidence + Y1 missedNotImportant; Alex has behavioural evidence + missedNotImportant ONLY
  const claire = peopleApi.recordEvidence({ kind: 'byline', source: FRIEND_FEED.url, sourceLabel: FRIEND_FEED.title, name: 'Claire Brook' }, 'read-post', T0 - 2 * DAY_MS, { refId: 'e1' });
  peopleApi.recordEvidence({ kind: 'byline', source: FRIEND_FEED.url, sourceLabel: FRIEND_FEED.title, name: 'Claire Brook' }, 'read-post', T0 - DAY_MS, { refId: 'e2' });
  peopleApi.recordEvidence({ kind: 'byline', source: FRIEND_FEED.url, sourceLabel: FRIEND_FEED.title, name: 'Claire Brook' }, 'read-post', T0, { refId: 'e3' });
  peopleApi.setPersonChoice(claire.personId, { family: true });
  const claireMissed = peopleApi.recordMissedNotImportant(
    { kind: 'byline', source: FRIEND_FEED.url, sourceLabel: FRIEND_FEED.title, name: 'Claire Brook' },
    { at: T0, sourceId: FRIEND_FEED.url },
  );
  assert.equal(claireMissed.recorded, true, 'Y1 missedNotImportant recorded for Claire');

  const alex = peopleApi.recordEvidence({ kind: 'byline', source: NEWS_FEED_A.url, sourceLabel: NEWS_FEED_A.title, name: 'Alex Stone' }, 'read-post', T0 - 2 * DAY_MS, { refId: 'a1' });
  peopleApi.recordEvidence({ kind: 'byline', source: NEWS_FEED_A.url, sourceLabel: NEWS_FEED_A.title, name: 'Alex Stone' }, 'read-post', T0 - DAY_MS, { refId: 'a2' });
  peopleApi.recordEvidence({ kind: 'byline', source: NEWS_FEED_A.url, sourceLabel: NEWS_FEED_A.title, name: 'Alex Stone' }, 'read-post', T0, { refId: 'a3' });
  const alexMissed = peopleApi.recordMissedNotImportant(
    { kind: 'byline', source: NEWS_FEED_A.url, sourceLabel: NEWS_FEED_A.title, name: 'Alex Stone' },
    { at: T0, sourceId: NEWS_FEED_A.url },
  );
  assert.equal(alexMissed.recorded, true, 'Y1 missedNotImportant recorded for Alex');
  await peopleApi.flush();

  // Verify ALL four learnt stores (including Y1 missedNotImportant) are populated before Reset
  assert.ok(readDbTable(app.dataDir, 'ai_signals').length > 0, 'ai_signals populated');
  assert.ok(readDbTable(app.dataDir, 'taste_things').length > 0 || readDbTable(app.dataDir, 'taste_choices').length > 0, 'taste populated');
  assert.ok(readDbTable(app.dataDir, 'local_labels').length > 0, 'local_labels populated');
  assert.equal((await app.person('/api/people/list')).body.people.people.length, 2, 'two people present before Reset');
  assert.equal(peopleApi.scorePerson(claire.personId).missedNotImportant, 1, 'Claire missedNotImportant present before Reset');
  assert.equal(peopleApi.scorePerson(alex.personId).missedNotImportant, 1, 'Alex missedNotImportant present before Reset');

  if (!NO_BROWSER) {
    // Open Settings → Your algorithm in a real browser: verify Forget everything is GONE, then use Reset dialog!
    const page = await openServerPage(t, app, '/settings#you.learning');
    await page.until(() => document.querySelector('#setting-you\\.learningReset'));
    assert.equal(await page.run(() => Boolean(document.querySelector('#taste-manage'))), false, 'Forget everything button is removed');
    assert.equal(await page.run(() => document.body.innerText.includes('Forget everything')), false, 'Forget everything text is gone');

    // Click Reset learning -> confirmation dialog opens with exact Comms wording and one ink main action (not red)
    await page.click('[data-action="reset-learning"]');
    await page.until(() => document.querySelector('.reset-learning-dialog[open]'));
    const dialogText = await page.run(() => document.querySelector('.reset-learning-dialog').innerText);
    assert.match(dialogText, /Reset everything Counterphase has learnt\?/);
    assert.match(dialogText, /Forgotten:\s*learnt signals, taste, what Counterphase has learnt about people, and local labels\./);
    assert.match(dialogText, /Stays:\s*your choices, rules, label rules, goals, topics, More\/Less and saved items\./);
    assert.equal(dialogText.includes('Your topics, rules, More/Less and saved items stay.'), false, 'no repeated stays sentence');
    assert.equal(await page.run(() => document.querySelectorAll('.reset-learning-dialog .btn.is-first').length), 1, 'confirm button is the one main action');
    assert.equal(await page.run(() => document.querySelector('#reset-learning-confirm').classList.contains('is-danger')), false, 'confirm button is ink, not red');

    // Confirm Reset learning!
    await page.click('#reset-learning-confirm');
    await page.until(() => !document.querySelector('.reset-learning-dialog'));
    assert.deepEqual(page.problems, []);
  } else {
    assert.equal((await app.person('/api/ai/learning/reset', {})).status, 200);
  }
  await peopleApi.flush();

  // Verify ALL four learnt stores are completely cleared!
  assert.equal(readDbTable(app.dataDir, 'ai_signals').length, 0, 'learnt signals cleared');
  assert.equal(readDbTable(app.dataDir, 'taste_choices').length, 0, 'taste choices cleared');
  assert.equal(readDbTable(app.dataDir, 'taste_links').length, 0, 'taste links cleared');
  assert.equal((await app.person('/api/ai/taste')).body.taste.lines.length, 0, 'taste lines cleared');
  assert.equal(readDbTable(app.dataDir, 'local_labels').length, 0, 'local labels cleared');

  const peopleAfter = (await app.person('/api/people/list')).body.people.people;
  assert.equal(peopleAfter.length, 1, 'behavioural-only person removed; explicit-choice person kept');
  assert.equal(peopleAfter[0].name, 'Claire Brook');
  assert.equal(peopleAfter[0].choices.family, true, 'explicit family choice stays');
  assert.equal(peopleAfter[0].scores.feed.items, 0, 'Claire behavioural evidence cleared');
  assert.equal(peopleApi.scorePerson(claire.personId).missedNotImportant, 0, 'Claire Y1 missedNotImportant cleared by Reset');
  assert.equal(peopleApi.scorePerson(alex.personId), null, 'Alex removed along with missedNotImportant');
  assert.ok(
    Object.values(peopleApi.store.getData().identities).every((ident) => !ident.missedNotImportant?.length),
    'no identity retains Y1 missedNotImportant after Reset',
  );

  // Verify explicit label rules AND approved goals STAY!
  const labelsAfter = (await app.person('/api/ai/labels')).body.labels;
  assert.equal(labelsAfter.total, 0, 'local labels empty');
  assert.equal(labelsAfter.rules.length, 1, 'explicit label rules stay');
  assert.equal((await app.person('/api/ai/goals')).body.goals.goals.length, 1, 'approved goals stay');
});

test('only the personal Feed gets matching confirmed topic evidence', async (t) => {
  const app = await openReaders(t, {
    feeds: [DESIGN_FEED],
    modules: [createAiModule({ askCloud: async () => { throw new Error('unexpected cloud request'); } }), createLayoutModule(), createRulesModule()],
  });
  await app.store.recordFetch(DESIGN_FEED.url, [makeItem('design', 'Design for small rooms', T0)], ok);
  const personal = async () => (await app.person('/api/items')).body.items[0];
  assert.equal((await personal()).priorityInterest, undefined);
  assert.equal((await app.person('/api/ai/goals/confirm', { text: 'more design' })).status, 200);
  assert.equal((await personal()).priorityInterest?.toLowerCase(), 'design');
  assert.equal((await app.agent('/api/items')).body.items[0].priorityInterest, undefined);
});

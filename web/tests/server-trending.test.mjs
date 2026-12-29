/** Trending: counting finds groups, and an AI says which are one real subject. Invented headlines only. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { AiError } from '../server/modules/ai/errors.mjs';
import { countTopics, findGroups } from '../server/modules/trending/groups.mjs';
import { createTrendingModule, LEAST_GAP_MS, MAX_RUNS_PER_DAY } from '../server/modules/trending/index.mjs';
import { buildEmergingPrompt, buildTrendingPrompt, readEmergingTopics, readName, readVerdicts } from '../server/modules/trending/verdicts.mjs';
import { openWorld, T0 } from './server-search-helpers.mjs';
import { asGroups, GROUPS, judge } from './trending-set.mjs';

const DAY = 86_400_000;
const recorded = JSON.parse(await fs.readFile(new URL('./trending-answers.json', import.meta.url), 'utf8'));
const NAMES = ['Alder', 'Birch', 'Cedar', 'Dune', 'Ember'];
const item = (id, extra = {}) => ({ id, kind: 'reading', title: id, gist: '', sourceLabel: 'Paper', publishedAt: T0 - 3_600_000, ...extra });
const of = (titles, start = 'x') => titles.map((title, n) => item(`${start}-${n}`, { title, sourceLabel: NAMES[n] }));
/** A week of other news, with a word that is always there. */
const past = Array.from({ length: 60 }, (_, n) => item(`old-${n}`, { title: `Harbour notes number${n} about quiet${n} boats`, sourceLabel: NAMES[n % 5], publishedAt: T0 - (4 + (n % 6)) * DAY }));
const lamps = of(['The town that switched off every street lamp', 'One metal hat for a street lamp', 'Street lamps and what moths do'], 'lamp');
const find = (items) => findGroups(items, T0).map(({ key }) => key);

test('counting finds a group when several sources start to use the same words', () => {
  const [group, ...others] = findGroups([...lamps, ...past], T0);
  assert.deepEqual([group.key, group.items.length, others], ['street lamp', 3, []], 'one subject gives one group');
  assert.deepEqual(find([...lamps.map((one) => ({ ...one, sourceLabel: 'Alder' })), ...past]), [], 'one source');
  assert.deepEqual(find([...of(['Harbour today', 'Harbour notes today', 'Harbour']), ...past]), [], 'always there');
  for (const closed of [{ private: { by: 'item' } }, { hiddenBy: { id: 'r' } }, { kind: 'mail' }]) {
    const groups = findGroups([{ ...lamps[0], ...closed }, ...lamps.slice(1), ...past], T0);
    assert.ok(groups.every((one) => !one.items.some(({ id }) => id === lamps[0].id)), Object.keys(closed)[0]);
  }
  // Fresh feed with 2 sources yields topics (no 30-item history wall killing single-word names).
  const freshTwo = of(['Comet Halvorsen brightens', 'Comet Halvorsen seen tonight'], 'comet');
  assert.deepEqual(find(freshTwo), ['comet halvors'], 'fresh feed with 2 sources yields a pair topic');
  const singleFreshTwo = of(['Comet above', 'Comet below'], 'single');
  assert.deepEqual(find(singleFreshTwo), ['comet'], 'fresh feed with 2 sources yields a single-word name topic');
  assert.deepEqual(find([...of(['Leaders at the G20', 'The G20, explained']), ...past]), ['g20'], 'a name with a number from 2 sources');
  assert.deepEqual(find(of(['The market rose today', 'The market fell today'], 'gen')), [], 'generic plain word alone never seeds');
});

test('window is 24h when 3+ groups exist, and widens to 48h when fewer than 3', () => {
  const mk = (prefix, title, hoursAgo) => [0, 1].map((n) => item(`${prefix}-${n}`, { title: `${title} part ${n}`, sourceLabel: NAMES[n], publishedAt: T0 - hoursAgo * 3_600_000 }));
  const oldTopic = mk('old', 'Solstice bridge opens', 36);
  const oneFresh = mk('a', 'Halvorsen comet arrives', 2);
  assert.equal(findGroups([...oneFresh, ...oldTopic], T0).length, 2, 'fewer than 3 in 24h widens to 48h');

  const threeFresh = [
    ...mk('a', 'Halvorsen comet arrives', 2),
    ...mk('b', 'Kestrel recall widens', 3),
    ...mk('c', 'Lisbon airport talks', 4),
  ];
  const keys = find([...threeFresh, ...oldTopic]);
  assert.equal(keys.length, 3, 'stays in 24h once 3 groups exist');
  assert.ok(!keys.some((k) => k.includes('solstice')), 'does not pull in 36h topic when 24h is full');
});

test('24 groups, good and bad: only real subjects get a name', (t) => {
  const rows = recorded.answers.flatMap(({ groups, text }) => {
    const part = groups.map((n) => GROUPS.find((one) => one.n === n));
    return judge(part, readVerdicts(text, asGroups(part)));
  });
  const good = rows.filter(({ isGood }) => isGood);
  const bad = rows.filter(({ isGood }) => !isGood);
  t.diagnostic(`With the answers of ${recorded.model}: ${good.filter(({ isRight }) => isRight).length} of ${good.length} subjects named, ${bad.filter(({ isShown }) => isShown).length} of ${bad.length} others shown`);
  assert.equal(rows.length, GROUPS.filter((one) => !one.counted).length);
  assert.deepEqual(rows.filter(({ isRight }) => !isRight), []);
});

test('counting finds the subjects of the set between other news', () => {
  for (const { word, same, headlines } of GROUPS.filter((one) => one.same)) {
    const items = of(headlines, 'new');
    const isFound = findGroups([...items, ...past], T0).some((group) => same.filter((n) => group.items.some(({ id }) => id === `new-${n - 1}`)).length >= 3);
    assert.ok(isFound, word);
  }
});

test('a name has to come from several of the sources', () => {
  const items = of(['Leaders land in Miami for the G20 summit', 'Miami and the G20', 'What a G20 summit costs', 'Call it Buy Lantern Coin']);
  for (const name of ['G20 summit in Miami', 'G20 in Miami']) assert.equal(readName(name, items), name);
  for (const name of ['Security', 'Summit', 'Buy Lantern Coin', 'Summit news', 'G20 summit in Paris', 'G20 summit 2031', 'G20 summit at miami.example.com', 'The G20 summit in Miami and what it costs them', '', null, { a: 1 }, 'the summit']) assert.equal(readName(name, items), '', String(name));
  assert.equal(readName('G20 in Miami', items.slice(0, 1)), '', 'one item');
  assert.equal(readName('G20 in Miami', items.slice(0, 2)), 'G20 in Miami', 'two items from two sources');
  assert.equal(readName('G20 in Miami', items.map((one) => ({ ...one, sourceLabel: 'Alder' }))), '', 'one source');
  const at = (urls) => items.map((one, n) => ({ ...one, feedUrl: urls[n] }));
  assert.equal(readName('G20 in Miami', at(['https://daily.example/world.xml', 'https://www.daily.example/politics.xml', 'https://feeds.daily.example/europe.xml', 'https://daily.example/all.xml'])), '', 'three feeds of one site');
  assert.equal(readName('G20 in Miami', at(['a', 'b', 'c', 'd'].map((id) => `https://www.youtube.com/feeds/videos.xml?channel_id=${id}`))), 'G20 in Miami', 'four channels');
});

test('an answer is checked, and one that is no answer is no verdict', () => {
  const groups = [{ key: 'lamp', items: lamps }];
  const read = (items) => readVerdicts(JSON.stringify({ items }), groups)[0];
  assert.deepEqual(read([{ n: 1, same: [1, 2, 3, 3, 9, -1, 'x'], name: 'Street lamps' }]), { name: 'Street lamps', ids: ['lamp-0', 'lamp-1', 'lamp-2'] });
  assert.deepEqual(read([{ n: 1, same: [1], name: 'Street lamps' }]), { name: '', ids: [] });
  assert.deepEqual(read([{ n: 1, same: [1, 2], name: 'Street lamps' }]), { name: 'Street lamps', ids: ['lamp-0', 'lamp-1'] });
  assert.equal(read([{ n: 4, same: [1, 2, 3], name: 'Street lamps' }]), null, 'left out, so it is asked again');
  for (const text of ['', 'I cannot', '[]', '{"items":{}}']) assert.throws(() => readVerdicts(text, groups), { kind: 'unusable' });
  const prompt = buildTrendingPrompt([{ key: 'lamp', items: [item('feed-1', { title: 'See https://lamp.example/secret now' })] }]);
  assert.doesNotMatch(prompt, /https|feed-1/);
});

const thing = (n, title, more = {}) => ({ n, kind: 'reading', title, author: '', source: NAMES[n % 5], text: `Text ${n}`, days: 0, ...more });
const subject = ['The town that switched off every street lamp', 'One metal hat for a street lamp', 'Street lamps and what moths do'].map((title, n) => thing(n, title));
const sayLamp = ({ prompt }) => {
  const lines = prompt.split('\n').filter((line) => /^\[\d+\] /.test(line));
  const lampNums = lines.filter((line) => /lamp/i.test(line)).map((line) => Number(/^\[(\d+)\]/.exec(line)[1]));
  return {
    text: JSON.stringify({
      topics: lampNums.length >= 2
        ? [{ name: 'Street lamp', why: 'Several sources write about street lamps.', new: 'Town switches off lamps', items: lampNums }]
        : [],
    }),
  };
};

/** A server with only what is needed, and a look at its page that waits for what follows from it. */
async function openTrending(t, { things = subject, askAi = sayLamp } = {}) {
  let answer = askAi;
  let onLooked = () => {};
  const world = await openWorld(t, { things, askAi: (...question) => answer(...question), modules: [createTrendingModule({ settleMs: 1, onLooked: () => onLooked() })] });
  for (const title of ['Dune', 'Ember']) world.feeds.push({ url: `https://${title.toLowerCase()}.example/feed`, title });
  const topics = (door = world.doors.person) => world.status(door).trending.topics;
  return Object.assign(world, {
    topics,
    answerWith: (next) => (answer = next),
    async look() {
      const looked = new Promise((resolve) => (onLooked = resolve));
      topics();
      await looked;
      return topics();
    },
    trendingAsked: () => world.asked.filter(({ job }) => job === 'trending'),
  });
}

test('an answer that never comes counts as a run, and an AI that is away does not', async (t) => {
  for (const [kind, expected] of [['unusable', 1], ['attention', 5]]) {
    const world = await openTrending(t, { askAi: () => { throw new AiError(/** @type {any} */ (kind), 'Invented.'); } });
    for (let n = 0; n < 5; n += 1) await world.look();
    assert.equal(world.trendingAsked().length, expected, kind);
    if (kind !== 'unusable') continue;
    for (let n = 0; n < 12; n += 1) {
      world.clock.at += LEAST_GAP_MS / 4;
      await world.look();
    }
    assert.equal(world.trendingAsked().length, 4, 'once an hour');
  }
});

test('the server asks once, keeps the answer, and asks again only for something new', async (t) => {
  const world = await openTrending(t);
  assert.deepEqual(world.topics(), [], 'nothing is shown before the pass has run');
  const [topic, ...others] = await world.look();
  assert.deepEqual([topic.label, topic.ids.length, others], ['Street lamp', 3, []]);
  assert.ok(topic.key.startsWith('emerging:'));
  assert.deepEqual(world.status(world.doors.agents).trending, {}, 'for the person alone');
  const [{ ids, prompt }] = world.trendingAsked();
  assert.equal(ids.length, 3);
  assert.doesNotMatch(prompt, /Text \d/, 'only headlines and sources');

  world.clock.at += 2 * LEAST_GAP_MS;
  await world.look();
  assert.equal(world.trendingAsked().length, 1, 'nothing changed');
  await world.live([thing(13, 'A street lamp for owls')]);
  world.clock.at = T0 + LEAST_GAP_MS / 2;
  assert.equal((await world.look())[0].ids.length, 3, 'too soon');
  assert.equal(world.trendingAsked().length, 1);
  world.clock.at = T0 + 4 * LEAST_GAP_MS;
  assert.equal((await world.look())[0].ids.length, 4);
  assert.equal(world.trendingAsked().length, 2);

  world.clock.at = T0 + 5 * DAY;
  assert.deepEqual(world.topics(), [], 'old news is no trend');
});

test('a pool with no emerging subject is cached until a new item arrives', async (t) => {
  const world = await openTrending(t, { askAi: () => ({ text: '{"topics":[]}' }) });
  assert.deepEqual(await world.look(), []);
  world.clock.at = T0 + 2 * LEAST_GAP_MS;
  await world.look();
  assert.equal(world.trendingAsked().length, 1, 'unchanged pool hits cache with zero extra calls');
  await world.live([thing(13, 'A street lamp for owls')]);
  world.clock.at = T0 + 4 * LEAST_GAP_MS;
  await world.look();
  assert.equal(world.trendingAsked().length, 2, 'new item invalidates cache');
});

test('an AI that is away or answers nonsense falls back to counting, and costs little', async (t) => {
  // Counting needs more than a fixed pair such as “street lamp”.
  const things = subject.map((one) => ({ ...one, title: `${one.title} on Harbour Lane` }));
  const world = await openTrending(t, { things, askAi: () => { throw new AiError('temporary', 'Away.'); } });
  const fallback = await world.look();
  assert.equal(fallback.length, 1, 'counting provides immediate fallback');
  assert.match(fallback[0].label, /^\S+( \S+)+$/, 'the shared words, never one');
  assert.equal(fallback[0].fallback, true);
  assert.equal(world.status(world.doors.person).trending.fallback.note, 'Sorted without your agent.');
  world.answerWith(() => ({ text: 'no idea' }));
  for (let hour = 0; hour < 12; hour += 1) {
    await world.look();
    await world.look();
    world.clock.at += LEAST_GAP_MS / 2;
  }
  const nonsense = world.trendingAsked().length - 1;
  assert.ok(nonsense <= 6 && nonsense <= MAX_RUNS_PER_DAY, `${nonsense} requests in six hours`);
  world.answerWith(sayLamp);
  world.clock.at += LEAST_GAP_MS;
  const recovered = await world.look();
  assert.equal(recovered.length, 1, 'and then it works again');
  assert.equal(recovered[0].fallback, undefined);
  assert.equal(world.status(world.doors.person).trending.fallback, undefined);
});

test('what becomes private is in no topic, and its name is forgotten at once', async (t) => {
  const things = [...subject, thing(3, 'A street lamp from a closed house', { kind: 'mail', source: 'Home', author: 'Ada' })];
  const world = await openTrending(t, { things });
  assert.equal((await world.look())[0].ids.length, 3, 'mail does not count');
  assert.doesNotMatch(world.trendingAsked()[0].prompt, /closed house/);
  const file = path.join(world.dataDir, 'modules', 'trending.json');
  assert.match(await fs.readFile(file, 'utf8'), /Street lamp/);
  await world.store.choose([['mark', world.ids.get(subject[0].title), { at: T0, by: 'person' }], ['mark', world.ids.get(subject[1].title), { at: T0, by: 'person' }]], { by: 'person' });
  assert.deepEqual(world.topics(), []);
  // The file is written right after, in the order of what happened.
  for (let turn = 0; turn < 1000 && /Street lamp/.test(await fs.readFile(file, 'utf8')); turn += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /Street lamp/);
  world.clock.at += 2 * LEAST_GAP_MS;
  assert.deepEqual(await world.look(), []);
  assert.equal(world.trendingAsked().length, 1, 'one public item left is no group');
});

test('on a large feed counting finds what the newest 60 titles don’t hold, with two sources at least, and asks for nothing', async (t) => {
  const { asGroups } = await import('./trending-set.mjs');
  const counted = (list, hoursAgo = 2) => countTopics(asGroups(list).flatMap(({ items }) => items.map((one) => ({ ...one, kind: 'reading', gist: '', publishedAt: T0 - hoursAgo * 3_600_000 }))), T0);
  const good = GROUPS.filter(({ same }) => same);
  const found = counted(good);
  assert.ok(found.length >= 6 && found.every(({ ids, reserve }) => ids.length >= 2 && new Set(ids.map((id) => id.split('-')[0])).size === 1 && !reserve), JSON.stringify(found));
  for (const word of ['security', 'death', 'prime minister', 'apple', 'artificial intelligence', 'review', 'obituary', 'cutting', 'seed']) assert.deepEqual(counted(GROUPS.filter((one) => one.word === word)), [], word);
  assert.ok(found.every(({ name }) => name.split(' ').length >= 2), found.map(({ name }) => name).join(' | '));
  const kestrel = GROUPS.filter(({ word }) => word === 'recall');
  assert.deepEqual([counted(kestrel, 2), counted(kestrel, 36), counted(kestrel, 50)].map((list) => list.map(({ reserve }) => Boolean(reserve))), [[false], [true], []], 'a day, two days, never longer');
  assert.deepEqual(countTopics(asGroups(kestrel)[0].items.map((one) => ({ ...one, kind: 'reading', sourceLabel: 'Alder', publishedAt: T0 - 1000 })), T0), [], 'one source');

  // The subject is older than 80 other titles, so the AI never sees it.
  const older = ['Kestrel recalls its e-bikes over a battery fault', 'Is your Kestrel e-bike part of the recall?'].map((title, n) => thing(n, title, { days: 1 }));
  const world = await openTrending(t, { things: older, askAi: () => ({ text: '{"topics":[]}' }) });
  await world.live(Array.from({ length: 110 }, (_, n) => thing(100 + n, `Alpha${n} bravo${n} charlie${n}`)));
  const [topic, ...others] = await world.look();
  const calls = world.trendingAsked();
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0].prompt, /Kestrel/);
  assert.deepEqual([topic?.ids.length, others], [2, []]);
  assert.match(topic.label, /Kestrel/);
});

test('refresh bypasses cooldown but enforces the daily cap, and only the person may call it', async (t) => {
  const world = await openTrending(t);
  await world.look();
  assert.equal(world.trendingAsked().length, 1);

  await assert.rejects(() => world.call('/api/trending/refresh', {}, 'agent'), /Only the person/);
  await assert.rejects(() => world.call('/api/trending/find-new', {}, 'agent'), /Only the person/);

  // Immediate refresh within cooldown succeeds up to MAX_RUNS_PER_DAY.
  for (let n = 2; n <= MAX_RUNS_PER_DAY; n += 1) {
    const res = await world.call('/api/trending/refresh', {});
    assert.equal(Boolean(res.capped), false);
    assert.equal(world.trendingAsked().length, n);
  }
  const capped = await world.call('/api/trending/refresh', {});
  assert.equal(capped.capped, true);
  assert.equal(world.trendingAsked().length, MAX_RUNS_PER_DAY, 'daily cap stops extra AI calls');
});

test('find-new sends titles only, proposes up to 3 emerging topics, and respects missing AI', async (t) => {
  const extras = [
    thing(10, 'Canal lock closes for repairs', { source: 'Alder', text: 'Secret body text 10', gist: 'Gist 10' }),
    thing(11, 'Barges wait at the canal lock', { source: 'Birch', text: 'Secret body text 11', gist: 'Gist 11' }),
    thing(12, 'Ferry timetable changes for winter', { source: 'Cedar', text: 'Secret body text 12' }),
    thing(13, 'Winter ferry runs hourly now', { source: 'Dune', text: 'Secret body text 13' }),
  ];
  const emergingReply = JSON.stringify({
    topics: [
      { name: 'Canal lock repairs', why: 'Two sources report the lock closing.', new: 'Barges waiting for reopening', items: [1, 2] },
      { name: 'Winter ferry timetable', why: 'Hourly winter crossings begin.', new: 'New timetable announced', items: [3, 4] },
      { name: 'Single source ignored', why: 'Only one item.', new: '', items: [1] },
    ],
  });
  const prompt = buildEmergingPrompt([item('a', { title: 'Headline https://secret.example/x one', gist: 'Hidden gist', body: 'Hidden body' }), item('b', { title: 'Headline two' })], ['Street lamp']);
  assert.match(prompt, /Topics already shown: Street lamp/);
  assert.match(prompt, /\[1\] Headline one/);
  assert.doesNotMatch(prompt, /Hidden gist|Hidden body|secret\.example/);
  assert.equal(readEmergingTopics(emergingReply, extras.map((e, i) => item(`e-${i}`, { title: e.title, sourceLabel: e.source }))).length, 2);

  const world = await openTrending(t, {
    things: [...subject, ...extras],
    askAi: (req) => (req.prompt.includes('Topics already shown: Street lamp') ? { text: emergingReply } : sayLamp(req)),
  });
  await world.look();
  const res = await world.call('/api/trending/find-new', {});
  assert.equal(res.found, 2);
  const emergingCall = world.trendingAsked().find(({ prompt: text }) => text.includes('emerging topics'));
  assert.ok(emergingCall);
  assert.doesNotMatch(emergingCall.prompt, /Secret body text|Gist 10|Gist 11/, 'titles only sent to AI');
  assert.ok(world.topics().some(({ label, found }) => label === 'Canal lock repairs' && found === true));
  assert.ok(world.status(world.doors.person).trending.updatedAt > 0);

  // Without an AI configured, hasAi is false and find-new makes zero AI calls.
  let noAiAsked = 0;
  const noAiMod = createTrendingModule({ settleMs: 1 });
  const noAiStore = { events: { on() {}, off() {} }, touch() {} };
  const noAiRunning = await noAiMod.start(/** @type {any} */ ({
    doors: { agents: { getItem: () => null }, person: { name: 'person' } },
    store: noAiStore,
    settings: { read: async () => null, write: async () => {} },
    now: () => T0,
    listView: async () => [],
    askAi: async () => { noAiAsked += 1; return { text: '{}' }; },
    hasAi: () => false,
    onWarning: () => {},
  }));
  t.after(() => noAiRunning.stop());
  assert.equal(noAiRunning.status({ name: 'person' }).hasAi, false);
  const findNewRoute = noAiRunning.routes.find((r) => r.path === '/api/trending/find-new');
  const noAiRes = (await findNewRoute.handle({ by: 'person', body: {} })).body;
  assert.equal(noAiRes.hasAi, false);
  assert.equal(noAiRes.found, 0);
  assert.equal(noAiAsked, 0, 'no AI call without AI configured');
});

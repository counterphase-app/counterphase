/**
 * Feed Priority on first use and with history (Test 6, Astra's review of fix/priority-detection, 21 Dec 2026):
 * - the model judges from the first batch, so its good picks reach the top without a stated preference;
 * - repeated finishes and saves of a source count as evidence; a single play or a quiet show does not, it is a clue
 *   for the model;
 * - one decision per story (src/shared/feed-decision.js): three leads, a few varied picks, other good choices under Show
 *   more, weak items under Lower priority. An empty top over hundreds of items is a fault.
 * Synthetic data only; the model is a stand-in. Changed on purpose from priority-detection's version.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  behaviourEvidence, ENGAGED_POINTS, showStats, signalPoints, SOURCE_FLOOR, sourceClues, sourceEngagement,
} from '../server/modules/ai/source-evidence.mjs';
import { GOOD_LINE, LEADS, PICKS } from '../src/shared/feed-decision.js';
import { EMPTY_TOP_FAULT, priorityTiers } from '../src/places/feed/priority-tiers.js';
import { renderEmptyTop } from '../src/places/feed/story-view.js';
import { CLAUDE, ok, setUp, T0, until } from './server-ai-helpers.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// ---- What counts as engagement -----------------------------------------------------------------

test('finishes and saves count, a substantial read a little, a start or a bare open nothing, an unopened dismissal against', () => {
  const at = T0;
  const signal = (did, extra = {}) => ({ sourceKey: 'https://show.example/feed', source: 'History Hour', did, at: at - DAY, ...extra });
  assert.equal(signalPoints(signal('finished')), 2);
  assert.equal(signalPoints(signal('saved')), 2);
  assert.equal(signalPoints(signal('read')), 1.5);
  assert.equal(signalPoints(signal('opened')), 0);
  assert.equal(signalPoints(signal('glanced', { visit: { opened: true } })), 0);
  // The owner's real case: 4.5 minutes of a two-hour episode is a start, not a reason to promote the show.
  assert.equal(signalPoints(signal('glanced', { visit: { playedRatio: 0.0353 } })), 0);
  assert.equal(signalPoints(signal('glanced', { visit: { playedRatio: 0.9 } })), 2, 'most of an episode is a finish');
  assert.equal(signalPoints(signal('dismissed')), -1);
  assert.equal(signalPoints(signal('dismissed', { visit: { opened: true } })), 0);
  assert.equal(signalPoints(signal('opened', { feedback: { wish: 'less', at } })), -3);

  const engagement = sourceEngagement({
    a: signal('finished'), b: signal('saved'),
    c: { ...signal('opened'), sourceKey: 'https://wire.example/feed' },
    d: { ...signal('glanced', { visit: { playedRatio: 0.2 } }), sourceKey: 'https://wire.example/feed' },
    e: { ...signal('saved'), sourceKey: 'mail:home' },
    f: { ...signal('finished'), sourceKey: 'https://old.example/feed', at: at - 200 * DAY },
  }, at);
  assert.equal(engagement.get('https://show.example/feed'), 4);
  assert.equal(engagement.has('https://wire.example/feed'), false, 'opening and starting say nothing yet');
  assert.equal(engagement.has('mail:home'), false, 'mail never counts here');
  assert.equal(engagement.has('https://old.example/feed'), false, 'what was done long ago says little now');
  assert.equal(ENGAGED_POINTS, 4, 'two finishes or saves');
});

test('the evidence: a new item from a source finished again and again, and nothing else; a quiet show is a clue', () => {
  const at = T0;
  const key = (name) => `https://${name}.example/feed`;
  const episodes = (name, count, kind = 'podcast') => Array.from({ length: count }, (_, n) => ({ id: `${name}-${n}`, kind, status: 'active', publishedAt: at - (n * 14 * DAY) / count - HOUR, feed: key(name) }));
  const items = [...episodes('history', 4), ...episodes('daily', 14), ...episodes('quiet', 3)];
  const shows = showStats(items, (item) => item.feed, at);
  const engagement = new Map([[key('history'), 4], [key('wire'), 6], [key('once'), 2]]);
  const context = (name, extra = {}) => ({ sourceKey: key(name), score: 10, engagement, isLearningOn: true, at, ...extra });
  const [newest, older] = items.filter(({ feed }) => feed === key('history'));

  assert.deepEqual(behaviourEvidence(newest, context('history')), { kind: 'source', score: SOURCE_FLOOR, why: 'New episode of a show you keep listening to.' });
  assert.equal(behaviourEvidence(older, context('history')), null, 'only new episodes');
  assert.equal(behaviourEvidence(items.find(({ feed }) => feed === key('quiet')), context('quiet')), null, 'a quiet show alone is not evidence');
  assert.equal(behaviourEvidence({ ...newest, feed: key('once') }, context('once')), null, 'one finish is not enough');
  assert.equal(behaviourEvidence({ ...newest, status: 'done' }, context('history')), null);
  const article = { id: 'wire-1', kind: 'reading', status: 'active', publishedAt: at - HOUR };
  assert.equal(behaviourEvidence(article, context('wire', { score: 10 })), null, 'a low score on an article can mean advertising');
  assert.equal(behaviourEvidence(article, context('wire', { score: 35 })).why, 'New from a source you often read to the end.');
  assert.equal(behaviourEvidence(article, context('wire', { score: 35, isLearningOn: false })), null, 'with learning off, behaviour does not count');
  assert.equal(behaviourEvidence(newest, context('history', { score: 72 })).score, 72);

  assert.deepEqual(sourceClues({ kind: 'podcast', sourceKey: key('quiet'), isFollowed: true }, { engagement, shows }), { cadence: 'rare' });
  assert.deepEqual(sourceClues({ kind: 'podcast', sourceKey: key('daily'), isFollowed: true }, { engagement, shows }), {});
  assert.deepEqual(sourceClues({ kind: 'podcast', sourceKey: key('history'), isFollowed: true }, { engagement, shows }), { engagement: 'repeated', cadence: 'rare' });
  assert.deepEqual(sourceClues({ kind: 'reading', sourceKey: key('once') }, { engagement, shows }), { engagement: 'some' });
});

// ---- The decision ------------------------------------------------------------------------------

const NOW = Date.UTC(2026, 11, 21, 10);
let seq = 0;
const story = (fields = {}) => ({
  id: `p${++seq}`, kind: 'reading', status: 'active', title: `Coastal report ${seq}`, sourceLabel: `Source ${seq}`,
  publishedAt: NOW - seq * 60_000, sortState: 'model', sortedByAgentAt: NOW, ...fields,
});
const ids = (list) => list.map((entry) => (entry.item || entry).id);
const top = ({ first, knowing }) => [...ids(first), ...ids(knowing)];

/** A new person: hundreds sorted, a few rated above the line with a concrete reason, no interests, no history. */
function firstUse() {
  const good = Array.from({ length: 40 }, (_, n) => story({ sourceLabel: `Paper ${n % 20}`, score: 40 + (n % 25), why: 'A concrete development.' }));
  const strong = [story({ sourceLabel: 'History Hour', kind: 'podcast', score: 74, why: 'New episode on the fall of Constantinople.' })];
  const low = Array.from({ length: 560 }, (_, n) => story({ score: 8 + (n % 25) }));
  return { good, strong, low, all: [...low, ...good, ...strong] };
}

test('on first use the model’s good picks reach a short top with their reasons; the rest is out of the way', () => {
  const { good, strong, low, all } = firstUse();
  for (const amount of ['calm', 'balanced', 'more']) {
    const tiers = priorityTiers(all, [], { amount });
    assert.equal(top(tiers).length, LEADS + PICKS[amount], amount);
    assert.equal(ids(tiers.first)[0], strong[0].id, `${amount}: the strongest leads`);
    assert.ok(low.every((item) => !top(tiers).includes(item.id)), `${amount}: nothing rated below the line is raised`);
    assert.ok(tiers.more.length > 0 && tiers.more.every((item) => item.score >= GOOD_LINE[amount]), `${amount}: other good choices under Show more`);
    assert.ok(tiers.lower.every((item) => item.score < GOOD_LINE[amount]), `${amount}: only weak items under Lower priority`);
    assert.equal(top(tiers).length + tiers.more.length + tiers.lower.length, all.length);
  }
  const { first } = priorityTiers(all, [], { amount: 'balanced' });
  assert.equal(first[0].importance.reason, 'New episode on the fall of Constantinople.');
  assert.equal(new Set(first.map(({ item }) => item.sourceLabel)).size, first.length, 'one lead per source');
});

test('nothing is raised that the person put aside, private items, old items; unsorted items only stand in while nothing is sorted', () => {
  const lowered = story({ lowered: true, score: 70 });
  const privateOne = story({ private: true, score: 70 });
  const waiting = story({ sortState: 'provisional', sortedByAgentAt: undefined });
  const old = story({ sortState: 'outside', sortedByAgentAt: undefined });
  const favourites = [1, 2, 3, 4, 5, 6].map(() => story({ sourceLabel: 'Workshop Journal', priorityEvidence: { kind: 'favourite', score: 62 } }));
  const papers = Array.from({ length: 12 }, (_, n) => story({ sourceLabel: `Paper ${n}`, score: 50, why: 'A concrete new development.' }));
  const tiers = priorityTiers([lowered, privateOne, waiting, old, ...favourites, ...papers], [], { amount: 'balanced' });
  const raised = top(tiers);
  assert.equal(raised.filter((id) => favourites.some((item) => item.id === id)).length, 4, 'a favourite source keeps to its share');
  for (const item of [lowered, privateOne, waiting, old]) assert.ok(!raised.includes(item.id), item.id);
  assert.deepEqual(ids(tiers.unsorted), [waiting.id]);

  const fresh = [1, 2, 3, 4, 5, 6, 7].map((n) => story({ sortState: 'provisional', sortedByAgentAt: undefined, sourceLabel: `Show ${n % 3}` }));
  const start = priorityTiers(fresh, [], { amount: 'balanced' });
  assert.equal(start.first.length, 0, 'an unsorted item never leads');
  assert.equal(start.knowing.length, 3, 'the newest of each followed source stands in');
  assert.equal(start.unsorted.length, 4);
});

test('evidence leads over an equally rated model pick, and a match below the line is not evidence', () => {
  const rated = Array.from({ length: 6 }, (_, n) => story({ sourceLabel: `Paper ${n}`, score: 62, why: 'A concrete development.' }));
  const show = story({ kind: 'podcast', sourceLabel: 'History Hour', score: 45, priorityEvidence: { kind: 'source', score: 55, why: 'New episode of a show you keep listening to.' } });
  const weakMatch = story({ sourceLabel: 'Journal', score: 30, priorityEvidence: { kind: 'goal', score: 30, why: 'Mentions the launch.' } });
  const tiers = priorityTiers([...rated, show, weakMatch], [], { amount: 'balanced' });
  assert.equal(ids(tiers.first)[0], show.id);
  assert.equal(tiers.first[0].importance.reason, 'New episode of a show you keep listening to.');
  assert.ok(ids(tiers.lower).includes(weakMatch.id));
});

test('a model rating without a reason the person could read waits under Show more, never on top', () => {
  const bare = story({ score: 75 });
  const explained = story({ score: 55, why: 'The council publishes its new timetable.' });
  const unrated = story({ sortState: 'rules', sortedByAgentAt: undefined });
  const tiers = priorityTiers([bare, explained, unrated], [], { amount: 'balanced' });
  assert.ok(ids(tiers.more).includes(bare.id), 'a bare 75 is a good choice, not a top one');
  assert.deepEqual(top(tiers).sort(), [explained.id, unrated.id].sort(), 'a reason, or local rules without any rating, may be on top');
  assert.equal(tiers.first.find(({ item }) => item.id === explained.id)?.importance.reason, 'The council publishes its new timetable.');
});

test('nothing on top over a few items is a quiet day; over hundreds it is a fault that says what to do', () => {
  assert.equal(renderEmptyTop(1), '<p class="priority-empty-top mute">Nothing stands out right now. 1 item below.</p>');
  assert.match(renderEmptyTop(EMPTY_TOP_FAULT - 1), /Nothing stands out right now\. 39 items below\./);
  const fault = renderEmptyTop(624);
  assert.match(fault, /role="status"/);
  assert.match(fault, /None of the 624 items below stood out\. Counterphase doesn’t know enough about what you like yet\./);
  assert.match(fault, /<button type="button" class="b sst-act" data-action="open-setting" data-id="you">Choose what you like<\/button>/);
});

// ---- On the server, with a synthetic upgraded profile --------------------------------------------

const HISTORY = { url: 'https://history.example/feed', title: 'History Hour', module: 'podcasts' };
const QUIET = { url: 'https://quiet.example/feed', title: 'Tech Weekly', module: 'podcasts' };
const DAILY = { url: 'https://daily.example/feed', title: 'Morning Wire', module: 'podcasts' };
const WIRE = { url: 'https://wire.example/feed', title: 'Harbour Gazette' };
const FEEDS = [HISTORY, QUIET, DAILY, WIRE];
const episode = (feed, n, every, kind = 'podcast') => ({
  guid: `${feed.title}-${n}`, url: `${new URL(feed.url).origin}/${n}`, title: `${feed.title} episode ${n}`, author: '', excerpt: '', kind,
  body: `A full conversation about a subject, number ${n}, with guests and a long discussion of the details.`, publishedAt: T0 - HOUR - n * every,
});

async function profile(t, { learningOff = false } = {}) {
  // The sorter says what it said on the owner's profile: nothing stands out, articles a little better than episodes.
  const h = await setUp(t, {
    config: { ai: CLAUDE, feeds: FEEDS },
    options: { labelTickMs: 60_000, summaryTickMs: 60_000 },
    context: { getFeeds: async () => FEEDS },
    replies: { claude: ({ prompt }) => ({ text: JSON.stringify({ items: (JSON.parse(prompt).items || []).map(({ n, source }) => ({ n, importance: source === WIRE.title ? 35 : 12 })) }) }) },
  });
  const app = await h.start();
  await h.store.recordFetch(HISTORY.url, [0, 1, 2, 3].map((n) => episode(HISTORY, n, 3.5 * DAY)), ok);
  await h.store.recordFetch(QUIET.url, [0, 1, 2].map((n) => episode(QUIET, n, 4 * DAY)), ok);
  await h.store.recordFetch(DAILY.url, Array.from({ length: 13 }, (_, n) => episode(DAILY, n, DAY)), ok);
  await h.store.recordFetch(WIRE.url, Array.from({ length: 12 }, (_, n) => episode(WIRE, n, 8 * HOUR, 'reading')), ok);
  // The first look at a source keeps only its newest entries. This profile has them all.
  for (let n = 0; n < 8; n += 1) await h.store.backfillFeed(FEEDS.map(({ url }) => url));
  const all = () => h.store.listItems(FEEDS);
  await until(() => Object.values(h.store.readRecords('ai_results')).filter((r) => r.state === 'ok').length === all().length, 'everything sorted');
  if (learningOff) await app.call('POST /api/ai/learning/off', { off: true });
  const id = (feed, n) => all().find(({ title }) => title === `${feed.title} episode ${n}`).id;
  return { h, app, all, id };
}

test('an upgraded profile without interests: a show and a paper he finishes again and again reach the top, a single play does not', async (t) => {
  const { h, app, all, id } = await profile(t);
  // Long-standing history: he finished two History Hour episodes, saved and finished Harbour Gazette articles, and
  // started one Tech Weekly episode.
  for (const n of [2, 3]) await app.call('POST /api/ai/visit', { id: id(HISTORY, n), opened: true, playedRatio: 0.95, userInitiated: true, durationKnown: true });
  await app.call('POST /api/ai/visit', { id: id(QUIET, 2), opened: true, playedRatio: 0.04, userInitiated: true, durationKnown: true });
  await h.store.applyChanges({ changes: [{ id: id(WIRE, 9), saved: true }] });
  await app.call('POST /api/ai/visit', { id: id(WIRE, 10), opened: true, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true });
  const shown = app.decorate(all(), app.doors.person);
  const evidence = (feed, n) => shown.find((item) => item.id === id(feed, n)).priorityEvidence;

  assert.deepEqual(evidence(HISTORY, 0), { kind: 'source', score: 55, why: 'New episode of a show you keep listening to.' });
  assert.equal(evidence(HISTORY, 1), undefined, 'not new');
  assert.equal(evidence(QUIET, 0), undefined, 'one start and a quiet show: a clue for the model, not evidence');
  assert.equal(evidence(DAILY, 0), undefined, 'a daily show he never plays');
  assert.equal(evidence(WIRE, 0)?.kind, 'source');
  assert.equal(evidence(WIRE, 11), undefined, 'older than three days');

  // The server sends its decision with each item; the Feed shows it as it is.
  assert.ok(shown.every((item) => item.feedPlace?.place), 'one decision for every story');
  const tiers = priorityTiers(shown, [], { amount: 'balanced' });
  const raised = top(tiers);
  for (const [feed, n] of [[HISTORY, 0], [WIRE, 0]]) assert.ok(raised.includes(id(feed, n)), `${feed.title} ${n} is on top`);
  assert.ok(!raised.includes(id(DAILY, 0)), 'rated 12, below the line');
  // The Brief highlights only what is on top.
  assert.ok(shown.filter((item) => item.pagePlace != null).every((item) => raised.includes(item.id)), 'every Brief pick is on top');
});

test('with learning off behaviour does not count; the agents never see the evidence or the decision’s reasons', async (t) => {
  const { app, all, id } = await profile(t);
  assert.ok(app.decorate(all(), app.doors.agents).every((item) => item.priorityEvidence === undefined && item.belowLine === undefined && item.feedPlace === undefined));
  for (const n of [2, 3]) await app.call('POST /api/ai/visit', { id: id(HISTORY, n), opened: true, playedRatio: 0.95, userInitiated: true, durationKnown: true });
  assert.equal(app.decorate(all(), app.doors.person).find((item) => item.id === id(HISTORY, 0)).priorityEvidence?.kind, 'source');
  await app.call('POST /api/ai/learning/off', { off: true });
  assert.equal(app.decorate(all(), app.doors.person).find((item) => item.id === id(HISTORY, 0)).priorityEvidence, undefined);
});

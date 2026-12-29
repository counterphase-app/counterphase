/** Test 6: before the model has run, a local reason comes from the item's own words, never from a show's standard description. Synthetic data only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { whyOf } from '../src/shared/parts.js';
import { computeInterestMatches, withOwnText } from '../src/state/interests.js';
import { entry, FEED, ok, setUp } from './server-ai-helpers.mjs';

// The shape of the run: every episode of one show ends with the same description, which names business and economics.
const STANDARD = 'The Daily World Podcast brings you the news as it happens. Politics, economics, climate, business, technology, health: we cover it all with expert analysis.';
const episodes = [
  'Floods close roads across the north of the country.',
  'A ceasefire holds for a second night.',
  'On business and economics: the new port does not add up, say its owners.',
];
const TOPIC = 'Business and economics';

test('withOwnText drops what a source repeats on every item and keeps what an item says itself', () => {
  const items = episodes.map((own, n) => ({ id: `e${n}`, sourceId: 'daily-world', title: `Episode ${n}`, body: `${own} ${STANDARD}` }));
  const own = withOwnText(items);
  assert.deepEqual(own.map(({ body }) => body), episodes);
  // One item alone, or another source with the same words: nothing to compare, nothing dropped.
  assert.equal(withOwnText([items[0]])[0], items[0]);
  const other = { id: 'o1', sourceId: 'elsewhere', title: 'Other', body: STANDARD };
  assert.equal(withOwnText([items[0], other])[1], other);
  // What Feed shows as the reason before sorting has run (shared/parts.js whyOf): only the episode that says it.
  const interestMatchesById = computeInterestMatches(items, [TOPIC]);
  assert.deepEqual(items.map((item) => whyOf({ interestMatchesById, feed: {} }, { ...item, kind: 'podcast' })), ['', '', `Matches your interest in ${TOPIC}.`]);
});

test('the server gives no "Matches your interest" from a show’s standard description before the model runs', async (t) => {
  // The server already leaves out broad topics such as Business and economics; a specific one meets the same words.
  const topic = 'Climate technology';
  const own = [...episodes.slice(0, 2), 'New climate technology lets a town store a winter of heat.'];
  const h = await setUp(t);
  const app = await h.start();
  h.store.events.emit('topics-changed', { by: 'person', interests: [topic], less: [] });
  await h.store.recordFetch(FEED.url, own.map((text, n) => ({ ...entry(n + 1), body: `${text} ${STANDARD}` })), ok);
  const shown = app.decorate(h.store.listItems([FEED]), app.doors.person).sort((a, b) => a.title.localeCompare(b.title));
  assert.deepEqual(shown.map((item) => item.priorityEvidence?.why || ''), ['', '', `Matches your interest in ${topic}.`]);
});

// Test 6 (CTO's run): the Priorities preview read the typed sentence back ("Show more i love history podcasts…").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePlainGoal } from '../server/modules/ai/goals.mjs';
import { goalLists } from '../src/places/start/views.js';

const TYPED = 'I love history podcasts, British politics and how tech companies make money. Less celebrity news and shopping deals.';

test('the local parser splits on commas and "and", drops lead-ins, and keeps the typed sentence for the sorter', () => {
  const goal = parsePlainGoal(TYPED, { feeds: [{ url: 'https://example.org/rih', title: 'The Rest Is History' }] });
  assert.deepEqual(goal.topics.map(({ name, delta }) => [name, Math.sign(delta)]), [
    ['history podcasts', 1], ['british politics', 1], ['how tech companies make money', 1], ['celebrity news', -1], ['shopping deals', -1],
  ]);
  assert.equal(goal.text, TYPED, 'the person\u2019s own sentence is kept');
});

test('setup shows back what it understood as More and Less, capitalised', () => {
  const goal = parsePlainGoal(TYPED, {});
  assert.equal(goalLists(goal), 'More: History podcasts · British politics · How tech companies make money. Less: Celebrity news · Shopping deals.');
});

test('plain sentences stay whole, preserve wording, split on lines, and never turn a plain word into a source', () => {
  const sentence = 'Never miss mail from family and friends that needs an answer, or anything with a deadline. I follow space and science discoveries. I want to know how Apple and other tech companies make money. Less celebrity news and fewer shopping deals.';
  const feeds = [
    { url: 'https://phys.org/rss-feed/space-news/', title: 'Phys.org Space' },
    { url: 'https://appleinsider.com/rss/news/', title: 'AppleInsider' },
    { url: 'https://www.nature.com/nature.rss', title: 'Nature' },
  ];
  const goal = parsePlainGoal(sentence, { feeds });
  assert.equal(goal.sources, undefined, 'plain words like "space" or "Apple" must not match feed titles');
  assert.deepEqual(goal.topics.map(({ name, delta }) => [name, Math.sign(delta)]), [
    ['mail from family and friends that needs an answer', 1],
    ['anything with a deadline', 1],
    ['space', 1],
    ['science discoveries', 1],
    ['how apple and other tech companies make money', 1],
    ['celebrity news', -1],
    ['shopping deals', -1],
  ]);
  assert.equal(
    goalLists(goal),
    'More: Mail from family and friends that needs an answer · Anything with a deadline · Space · Science discoveries · How Apple and other tech companies make money. Less: Celebrity news · Shopping deals.',
  );

  // Line breaks separate priorities cleanly even without full stops or commas.
  const multiLine = parsePlainGoal('Climate policy\nLocal theatre\nLess crypto hype', { feeds });
  assert.deepEqual(multiLine.topics.map(({ name, delta }) => [name, Math.sign(delta)]), [
    ['climate policy', 1],
    ['local theatre', 1],
    ['crypto hype', -1],
  ]);
});

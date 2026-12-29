import test from 'node:test';
import assert from 'node:assert/strict';

import { parsePeopleAnswer, parseTopicAnswer } from '../server/modules/x/parser.mjs';

const nowMs = Date.parse('2026-12-14T12:00:00Z');

function post(id, minutesAgo, handle = 'alpha', kind = 'post') {
  return {
    url: `https://x.com/${handle}/status/${id}`,
    time: new Date(nowMs - minutesAgo * 60_000).toISOString(),
    text: 'A synthetic post with enough context.',
    kind,
  };
}

function envelope(answer, cited) {
  return {
    citations: cited.map(({ url }) => url),
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }],
  };
}

test('people select the newest distinct eligible posts per account in any input order', () => {
  const originals = Array.from({ length: 8 }, (_, i) => post(100 + i, 20 - i));
  const shared = post(200, 30, 'outside', 'repost');
  const other = post(201, 35, 'beta');
  const reply = post(300, 1, 'alpha', 'reply');
  const bare = { ...post(301, 2, 'alpha', 'reply'), text: 'Yes' };
  const stale = post(302, 600, 'alpha');
  const outside = post(303, 3, 'outside');
  const uncited = post(304, 4);
  const duplicate = { ...originals[7], url: originals[7].url.replace('x.com', 'twitter.com') };
  const cited = [...originals, shared, other, reply, bare, stale, outside];
  const rows = [...originals, shared, reply, bare, stale, outside, uncited, duplicate];
  const shuffled = [...rows.filter((_, i) => i % 2), ...rows.filter((_, i) => i % 2 === 0)];
  for (const [index, posts] of [rows, [...rows].reverse(), shuffled].entries()) {
    const people = [{ handle: 'alpha', posts }, { handle: 'beta', posts: [shared, other] }];
    if (index === 1) people.reverse();
    const result = parsePeopleAnswer(envelope({ people }, cited), {
      batch: ['alpha', 'beta'], nowMs, maxAgeMs: 60 * 60_000, leaveOutReplies: true,
    });
    assert.deepEqual(result.people.map(({ posts }) => posts.map(({ id }) => id)), [
      ['107', '106', '105'], ['200', '201'],
    ]);
    assert.equal(result.people[1].posts[0].repostedBy, 'beta');
    assert.equal(result.repliesLeftOut, 2);
  }
});

test('topic cap keeps provider-selected notable posts in provider order', () => {
  // As the schema asks: a notable post names its author, and one that does not is not shown.
  const notable = (id, minutesAgo) => ({ ...post(id, minutesAgo), author_handle: 'alpha' });
  const nameless = post(400, 40);
  const older = notable(401, 30);
  const middle = notable(402, 20);
  const newest = notable(403, 10);
  const uncited = notable(404, 5);
  const raw = envelope({
    headline: 'Synthetic topic',
    notable_posts: [nameless, uncited, older, older, middle, newest],
  }, [nameless, older, middle, newest]);
  const result = parseTopicAnswer(raw, { nowMs, maxPosts: 2 });
  assert.deepEqual(result.posts.map(({ id }) => id), ['401', '402']);
});

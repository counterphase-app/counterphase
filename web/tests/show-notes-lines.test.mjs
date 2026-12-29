import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed } from '../server/feed-parser.mjs';
import { chaptersFromNotes, notesWithoutChapters } from '../src/player/chapters.js';

// Marc, Test 7: podcast show notes ran together as one paragraph, with the chapter times inline.

const feed = (description) => parseFeed(Buffer.from(`<?xml version="1.0"?><rss version="2.0"><channel><title>Show</title>
<item><title>Episode</title><guid>e1</guid><description>${description}</description><enclosure url="https://show.example/e1.mp3" type="audio/mpeg"/></item>
</channel></rss>`), { contentType: 'application/rss+xml', url: 'https://show.example/feed' }).entries[0];

test('plain-text notes keep their lines and paragraphs; HTML notes are unchanged', () => {
  const plain = feed('The keeper checks the clock.\nThe workshop keeps a record &amp; a log.\n\n00:00 At the clock\n05:10 By the water\n10:00 At the quay');
  assert.equal(plain.body, 'The keeper checks the clock.\nThe workshop keeps a record & a log.\n\n00:00 At the clock\n05:10 By the water\n10:00 At the quay');
  assert.deepEqual(chaptersFromNotes(plain.body, 3600).map(({ startSec }) => startSec), [0, 310, 600]);
  assert.equal(feed('&lt;p&gt;Para one.&lt;/p&gt;&lt;p&gt;Para two.&lt;/p&gt;').body, 'Para one.\n\nPara two.');
});

test('notes stored as one line still give chapters as jump points and the rest as prose', () => {
  const body = 'Chapters: (00:00) Welcome (12:40) The tide tables (31:20) Letters from listeners. Thanks for listening, see you next week.';
  assert.deepEqual(chaptersFromNotes(body, 3600), [
    { startSec: 0, title: 'Welcome' },
    { startSec: 760, title: 'The tide tables' },
    { startSec: 1880, title: 'Letters from listeners.' },
  ]);
  assert.equal(notesWithoutChapters('Intro words. 00:00 Intro 05:10 Topic 10:00 End', 3600), 'Intro words.');
  // Times in a sentence are not chapters.
  assert.deepEqual(chaptersFromNotes('Meet at 10:30 by the quay, or 11:00, or 11:30 at the latest.', 3600), []);
  // Times that do not rise are not a chapter list.
  assert.deepEqual(chaptersFromNotes('Recorded 10:00 then 05:00 then 01:00 again', 3600), []);
});

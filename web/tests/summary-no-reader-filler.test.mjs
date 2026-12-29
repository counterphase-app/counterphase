// Test 6 (CTO's run): AI summaries opened with filler about the reader. They must state the fact directly.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OVERVIEW_RULE, readOverview, readSummaryText } from '../server/modules/ai/overview.mjs';

const title = 'Lords reform plan published';
const source = "The prime minister's plan to replace the Lords would end lifelong peerages. Jonah got the keys and will drop them back next week. An Oxford survey found falling trust.";

test('a lead-in about the reader is stripped and the fact kept, capitalised', () => {
  assert.equal(readSummaryText("You may want to note that the prime minister's plan would end lifelong peerages.", source, 220), "The prime minister's plan would end lifelong peerages.");
  assert.equal(readSummaryText('You may find it notable that an Oxford survey found falling trust.', source, 220), 'An Oxford survey found falling trust.');
  assert.equal(readOverview('You may want to note that Jonah got the keys and will drop them back next week.', title, source), 'Jonah got the keys and will drop them back next week.');
});

test('filler that describes what the reader has is refused; plain statements to the reader still pass', () => {
  assert.equal(readSummaryText('You have a reply from Jonah saying he got the keys.', source, 220), '');
  assert.equal(readSummaryText('You get a short note from Ewan Slate saying the photos are up.', source, 220), '');
  assert.equal(readSummaryText("You'll see the plan would end lifelong peerages.", source, 220), '');
  assert.equal(readSummaryText('You can borrow the keys from Jonah next week.', source, 220), 'You can borrow the keys from Jonah next week.');
});

test('the prompt asks for the plain fact and names the openers to avoid', () => {
  assert.match(OVERVIEW_RULE, /stating the item's main facts directly/);
  assert.match(OVERVIEW_RULE, /Never open with a phrase about the reader/);
  assert.doesNotMatch(OVERVIEW_RULE, /written to the person \("you"\)/);
});

test('an answer a little over the limit keeps its whole sentences that fit instead of being refused', () => {
  // Test 6 (real Sonnet): a 226-character summary against the 220 limit was refused twice.
  const salt = "Salt drove Baltic trade from the 1200s to the 1500s, with Lübeck's merchants controlling supply from Lüneburg until cheaper French bay salt broke their hold in the 1400s. This shaped the fortunes of towns that grew rich on it.";
  const text = 'Salt drove Baltic trade from the 1200s to the 1500s. Lübeck merchants controlled supply from Lüneburg until cheaper French bay salt broke their hold in the 1400s, and towns that grew rich on it declined.';
  assert.equal(salt.length, 226);
  assert.equal(readSummaryText(salt, text, 220), "Salt drove Baltic trade from the 1200s to the 1500s, with Lübeck's merchants controlling supply from Lüneburg until cheaper French bay salt broke their hold in the 1400s.");
  assert.equal(readSummaryText('A'.repeat(230), text, 220), '', 'one sentence over the limit is still refused');
});

test('a summary answer whose last string was left open is read, not thrown away', async () => {
  const { parseSummaryAnswer } = await import('../server/modules/ai/item-summaries.mjs');
  // Real Sonnet answer shape (Test 6): the closing quote of the last overview is missing.
  const raw = '{"items":[{"n":1,"overview":"A reader edited the error messages to read \\"Religious error\\".}]}';
  assert.equal(parseSummaryAnswer(raw).items[0].overview, 'A reader edited the error messages to read "Religious error".');
  assert.deepEqual(parseSummaryAnswer('{"items":[]}'), { items: [] });
  assert.throws(() => parseSummaryAnswer('not json'));
});

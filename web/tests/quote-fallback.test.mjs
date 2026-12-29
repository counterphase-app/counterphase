/** Mastodon's "RE: <address>" line of a quote post is never shown or read as the post's words. Invented posts only. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { openFeedStore } from '../server/feed-store.mjs';
import { feedRowContent } from '../src/places/feed/design-row.js';
import { catchUpText } from '../src/places/feed/catchUpView.js';
import { splitQuoteLine, withoutQuoteFallback } from '../src/shared/quoteFallback.js';
import { renderQuoting } from '../src/shared/quotingMark.js';

const QUOTED = 'https://far.example/@odo/77';
const WORDS = 'His book about the lock keepers is out today, and chapter one is a delight for anyone who has waited at a gate.';
const toot = (message, more = {}) => ({
  externalId: 'a', kind: 'social', sourceLabel: '@ada@harbour.example', author: 'Ada Quay', url: 'https://harbour.example/@ada/30',
  title: `RE: ${QUOTED} ${WORDS}`.slice(0, 109) + '…', excerpt: '…rest', body: message, publishedAt: Date.now() - 3600_000,
  extra: { network: 'Mastodon', handle: '@ada@harbour.example', postText: message }, ...more,
});

test('the line goes from the title, the second line and the words, and the address stays for the reader', () => {
  const clean = withoutQuoteFallback(toot(`RE: ${QUOTED}\n\n${WORDS}`));
  assert.ok(clean.title.startsWith('His book about the lock keepers') && clean.title.endsWith('…'), clean.title);
  assert.ok(clean.excerpt.startsWith('…') && WORDS.endsWith(clean.excerpt.slice(1)), clean.excerpt);
  assert.equal(clean.body, WORDS);
  assert.equal(clean.extra.postText, WORDS);
  assert.equal(clean.extra.quotedUrl, QUOTED);
  assert.equal(withoutQuoteFallback(clean), clean, 'a second time changes nothing');
});

test('a person’s own "Re:" stays', () => {
  for (const words of [`Re: ${QUOTED} is wrong`, `I wrote RE: ${QUOTED} by hand`, 'RE: https://gazette.example/story is worth it', 'RE: your question', `Agreed.\n\nRE: ${QUOTED}`]) {
    const entry = toot(words);
    assert.equal(withoutQuoteFallback(entry), entry, words);
  }
  const article = { kind: 'reading', url: 'https://gazette.example/story', title: `RE: ${QUOTED}`, body: `RE: ${QUOTED}` };
  assert.equal(withoutQuoteFallback(article), article);
  assert.deepEqual(splitQuoteLine('RE: https://odd.example/x/1 Yes.', { isQuote: true }), { words: 'Yes.', address: 'https://odd.example/x/1' });
});

test('a quote with no words of its own says whom it quotes, once', () => {
  const clean = withoutQuoteFallback(toot(`RE: ${QUOTED}`, { excerpt: '' }));
  assert.deepEqual([clean.title, clean.body, clean.excerpt, clean.extra.postText], ['Quoting @odo', 'Quoting @odo', 'Quoting @odo', undefined]);
  assert.equal(renderQuoting(clean), '');
});

test('the store hands out clean posts, to new ones and to those it kept before, and rows say whom they quote', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'quote-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  let store = await openFeedStore({ dataDir });
  await store.upsertItems('social:mastodon:harbour.example:ada', [toot(`RE: ${QUOTED}\n\n${WORDS}`)]);
  const read = () => store.listItems([]).find((item) => item.kind === 'social');
  const item = read();
  assert.doesNotMatch(JSON.stringify([item.title, item.gist, item.body, item.extra.postText]), /RE:|far\.example/);
  assert.equal(item.extra.quotedUrl, QUOTED);
  assert.equal(feedRowContent(item).title, WORDS);
  assert.equal(catchUpText(item).post, WORDS);
  assert.match(renderQuoting(item), /class="quoting">[\s\S]*Quoting @odo<\/span>/);
  await store.close();
  store = await openFeedStore({ dataDir });
  assert.equal(read().body, WORDS);
  await store.close();
});

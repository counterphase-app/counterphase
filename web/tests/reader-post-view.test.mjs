/** A post opened in the reader is a post, wherever it is opened from. Invented people, servers and words only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createDestinations } from '../server/modules/reading/destinations.mjs';
import { renderLinkPage } from '../src/reader/linkReader.js';
import { isNetworkPost, renderPostCard } from '../src/reader/postCard.js';
import { splitQuoteLine } from '../src/shared/quoteFallback.js';

const QUOTED = 'https://harbour.example/@odo/77';
const post = (more = {}) => ({
  id: 'p1', kind: 'social', title: 'RE: The lock book is…', author: 'Ada Quay', sourceLabel: 'Ada Quay', sourceUrl: 'https://tide.example/@ada/12',
  body: `RE: ${QUOTED}\n\nThe lock book is out. #locks`, publishedAt: Date.now() - 3600_000, avatarInitials: 'AQ', avatarTone: 'teal',
  extra: { network: 'Mastodon', handle: '@ada@tide.example', postText: `RE: ${QUOTED}\n\nThe lock book is out. #locks` }, ...more,
});
const card = (item) => renderPostCard({ items: [item] }, item, { avatar: '' });
const words = (html) => /<div class="post-words[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1].replace(/<[^>]+>/g, '') || '';

test('a quote post says the quoted writer and server, never a bare "RE:" line', () => {
  const html = card(post());
  assert.equal(words(html), 'The lock book is out. #locks');
  assert.match(html, /<a class="post-quote-row" data-open-browser href="https:\/\/harbour\.example\/@odo\/77"[^>]*><b>Quoted post<\/b><span><bdi>@odo@harbour\.example<\/bdi><\/span>/);
  assert.doesNotMatch(html, /RE:|<h1/);
});

test('a quoted post that came with the feed is a card inside, with its pictures, and replaces the row', () => {
  const item = post({ post: { quote: { author: 'Odo Pier', handle: '@odo@harbour.example', text: 'Chapter one is free.', url: QUOTED, hasPicture: true, hasAvatar: true } } });
  const html = card(item);
  assert.match(html, /<blockquote class="post-quote">[\s\S]*Odo Pier[\s\S]*Chapter one is free\.[\s\S]*data-part="post-quote"/);
  assert.match(html, /class="post-quote-open" data-open-browser/);
  assert.doesNotMatch(html, /post-quote-row|RE:/);
});

test('a Bluesky quote with no comment does not repeat the quoted words above the card', () => {
  const html = card(post({ sourceUrl: 'https://bsky.app/profile/did:plc:ada/post/a1', body: 'Quoting Odo Pier:\nChapter one is free.', extra: { network: 'Bluesky', handle: '@ada.example' },
    post: { quote: { author: 'Odo Pier', handle: '@odo.example', text: 'Chapter one is free.' } } }));
  assert.equal(words(html), '');
  assert.equal(html.match(/Chapter one is free\./g).length, 1);
});

test('only a line that points at a post is taken as a quote', () => {
  for (const text of ['RE: https://gazette.example/story and more', 'RE: your question about locks']) assert.deepEqual(splitQuoteLine(text), { words: text, address: '' });
  assert.deepEqual(splitQuoteLine(`Agreed.\n\nQT: ${QUOTED}`, { isQuote: true }), { words: 'Agreed.', address: QUOTED });
});

test('a link-only post is still a post', () => {
  assert.equal(isNetworkPost(post({ body: 'https://gazette.example/story', extra: { network: 'Mastodon' } })), true);
  assert.equal(isNetworkPost({ kind: 'reading', sourceUrl: 'https://gazette.example/story' }), false);
});

test('a Feed post opened as a link is the post, and a post page is named by its address, not by its server’s title', () => {
  const item = post();
  const mine = renderLinkPage({ url: item.sourceUrl, item, ownPost: true, original: true, answer: { state: 'ready', url: item.sourceUrl } }, { view: { items: [item] } });
  assert.match(mine, /class="post-card"[\s\S]*Ada Quay/);
  assert.doesNotMatch(mine, /<h1|only opens in your browser|RE:/);
  const other = renderLinkPage({ url: QUOTED, answer: { state: 'browser', site: 'The Tide Table Podcast', url: QUOTED } });
  assert.doesNotMatch(other, /Tide Table Podcast/);
});

test('the reading view of a link draws one picture where the page gave two crops of it', async () => {
  const blocks = [{ type: 'picture', n: 0, alt: '' }, { type: 'picture', n: 1, alt: '' }, { type: 'p', runs: [{ text: 'The gates held.' }] }];
  const pictures = ['https://img.example/lock.jpg?w=1200', 'https://img.example/lock.jpg?w=400'];
  const answer = await createDestinations({ now: Date.now }, async (url) => ({ state: 'ready', final: url, article: { blocks, pictures } })).get('https://gazette.example/locks');
  assert.deepEqual(answer.blocks.map(({ duplicate }) => Boolean(duplicate)), [false, true, false]);
});

test('a signed-in person has Like, Boost and Reply under the post in the reader', () => {
  const item = post();
  const state = { items: [item], isServerMode: true, social: { drafts: {}, notes: {}, pressed: {} }, server: { socialActions: { mastodon: { server: 'tide.example', handle: '@me@tide.example' } } } };
  const html = renderPostCard(state, item, { avatar: '' });
  assert.match(html, /data-action="social-like"[\s\S]*data-action="social-boost"[\s\S]*data-action="social-reply"/);
});

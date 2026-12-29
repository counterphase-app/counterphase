/**
 * Focus for Feed articles: the button in the reader's top row and the key that mail has, the whole article with its
 * pictures (said while it is fetched), and nothing of the sort for a video. Everything here is invented.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { offersFocus } from '../src/reader/article.js';
import { NO_BROWSER } from './browser.mjs';
import { openPaperPages, PICTURE, png } from './server-reading-helpers.mjs';

const ARTICLE = { id: 'a', kind: 'reading', title: 'Tide tables', body: 'The committee met.', sourceUrl: 'https://paper.example/tides' };
const state = (more = {}) => ({ isReadOnly: false, articles: {}, ...more });

test('Focus is offered for text, and never for a video or an episode', () => {
  assert.equal(offersFocus(state(), ARTICLE), true);
  assert.equal(offersFocus(state(), { ...ARTICLE, body: '' }), true, 'the text can still be fetched');
  assert.equal(offersFocus(state({ articles: { a: { state: 'paid' } } }), { ...ARTICLE, body: '' }), false);
  assert.equal(offersFocus(state(), { ...ARTICLE, itemType: 'newsletter' }), true);
  assert.equal(offersFocus(state(), { ...ARTICLE, itemType: 'video' }), false);
  assert.equal(offersFocus(state(), { ...ARTICLE, itemType: 'podcast' }), false);
  assert.equal(offersFocus(state(), { ...ARTICLE, kind: 'video' }), false);
  assert.equal(offersFocus(state({ isReadOnly: true }), ARTICLE), false);
  const post = { id: 'p', kind: 'social', body: 'Worth a read https://paper.example/tides', sourceUrl: 'https://social.example/@a/1' };
  assert.equal(offersFocus(state(), post), false);
  assert.equal(offersFocus(state({ articles: { p: { state: 'ready', blocks: [{ type: 'p', runs: [{ text: 'Whole.' }] }] } } }), post), true);
});

const LEAD = 'https://pics.example/harbour.png';
const LINE = 'The ferry leaves at seven and nobody on the quay is in a hurry to be anywhere else at all. ';
const PAGE = `<article><h1>About boat</h1><p>${LINE.repeat(4)}</p><figure><img src="${PICTURE}" alt="A boat at the quay"></figure>${`<p>${LINE.repeat(4)}</p>`.repeat(24)}<p>The last line of the whole article.</p></article>`;
const later = (answer, ms) => async () => { await new Promise((resolve) => setTimeout(resolve, ms)); return answer; };

test('a Feed article has Focus in its top row, with the whole text and its pictures', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const { page: openPage } = await openPaperPages(t, {
    entries: [{ id: 'boat' }, { id: 'other', hoursAgo: 2, more: `<media:content medium="image" url="${LEAD}"/>` }],
    pages: {
      'https://paper.example/boat': later({ status: 200, headers: { 'content-type': 'text/html' }, body: PAGE }, 2500),
      'https://paper.example/other': { headers: { 'content-type': 'text/html' }, body: PAGE.replace('About boat', 'About other') },
      [PICTURE]: () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: png() }),
      [LEAD]: () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: png(800, 500) }),
    },
  });
  const shots = process.env.SHOTS;
  if (shots) await fs.mkdir(shots, { recursive: true });
  const tab = await openPage('/feed', { width: 1440, height: 900 });
  const open = (title) => [...document.querySelectorAll('.open[data-action="select-item"], .item, [data-action="select-item"]')].find((one) => one.textContent.includes(title)).click();
  await tab.run(open, 'About boat');
  await tab.until(() => document.querySelector('[data-reader-toolbar] [data-action="open-focus"], .commands [data-action="open-focus"]'));
  const row = await tab.run(() => {
    const button = document.querySelector('.detail-col [data-action="open-focus"]');
    return [button.closest('[data-reader-toolbar], .commands') !== null, button.title, document.querySelectorAll('.detail-col [data-action="open-focus"]').length];
  });
  assert.deepEqual(row, [true, 'Read only the text (T)', 1]);
  if (shots) await tab.picture(path.join(shots, 'focus-article-reader.png'));

  // T, as in mail. The article is still on its way: the excerpt stands, and Focus says so first.
  await tab.press('t');
  await tab.until(() => document.querySelector('.focus')?.textContent.includes('Fetching the whole article…'));
  assert.ok(await tab.run(() => document.querySelector('.focus .linked-line').compareDocumentPosition(document.querySelector('.focus .article-text')) & Node.DOCUMENT_POSITION_FOLLOWING));
  await tab.until(() => document.querySelector('.focus .prose.is-whole')?.textContent.includes('The last line of the whole article.'));
  await tab.until(() => document.querySelector('.focus .article-picture img')?.naturalWidth > 0);
  if (shots) await tab.picture(path.join(shots, 'focus-article.png'));
  await tab.press('Escape');
  await tab.until(() => !document.querySelector('.focus'));

  // A narrow window keeps the row within its width; what has no room is under “…”.
  await tab.resize(390, 844, true);
  await tab.until(() => document.querySelector('[data-reader-toolbar] [data-action="open-focus"]'));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const narrow = await tab.run(() => {
    const bar = document.querySelector('[data-reader-toolbar]');
    const button = bar.querySelector('[data-action="open-focus"]');
    return { overflows: bar.scrollWidth - bar.clientWidth, folded: button.hasAttribute('data-overflowed'), shown: button.getClientRects().length > 0 };
  });
  assert.ok(narrow.overflows <= 1 && narrow.folded !== narrow.shown, JSON.stringify(narrow));
  assert.deepEqual(tab.problems.filter((problem) => !problem.includes('/api/ai/')), []);

  // The list of one kind has the older reader: the same button in its top row, and no second one under it.
  const read = await openPage('/feed/read', { width: 1440, height: 900 });
  await read.run(open, 'About other');
  await read.until(() => document.querySelector('.detail-col .prose.is-whole'));
  await read.until(() => document.querySelector('.detail-col [data-action="open-focus"]'));
  assert.deepEqual(await read.run(() => [document.querySelectorAll('.detail-col [data-action="open-focus"]').length, document.querySelector('.article-line [data-action="open-focus"]')]), [1, null]);
  await read.click('.detail-col [data-action="open-focus"]');
  await read.until(() => document.querySelector('.focus .prose.is-whole')?.textContent.includes('The last line of the whole article.'));
  // The picture that opens the article in the reader opens it in Focus too.
  await read.until(() => document.querySelector('.focus .reader-picture img')?.naturalWidth > 0 && document.querySelector('.focus .article-picture img')?.naturalWidth > 0);
});

const TUBE = { url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012', title: 'Invented channel', module: 'youtube' };
const tube = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="y" xmlns:media="m"><title>Invented channel</title><entry><id>v</id><yt:videoId>abcdefghijk</yt:videoId><title>A film of a boat</title><link rel="alternate" href="https://www.youtube.com/watch?v=abcdefghijk"/><published>${new Date(Date.now() - 3600_000).toISOString()}</published><media:group><media:description>Words below it</media:description></media:group></entry></feed>`;

test('a video has no Focus button, and T does nothing on it', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const { page: openPage } = await openPaperPages(t, { feeds: [TUBE], entries: [], pages: { [TUBE.url]: tube } });
  const tab = await openPage('/feed', { width: 1440, height: 900 });
  await tab.run(() => [...document.querySelectorAll('[data-action="select-item"], .item')].find((one) => one.textContent.includes('A film of a boat')).click());
  await tab.until(() => document.querySelector('.detail-col.type-video [data-reader-toolbar]'));
  assert.equal(await tab.run(() => document.querySelector('.detail-col [data-action="open-focus"]')), null);
  await tab.press('t');
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(await tab.run(() => document.querySelector('.focus')), null);
});

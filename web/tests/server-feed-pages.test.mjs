/** The Feed of a whole server, in a real browser. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { parseFeed } from '../server/feed-parser.mjs';
import { NO_BROWSER } from './browser.mjs';
import { FEED, openPaperPages, paper, PICTURE } from './server-reading-helpers.mjs';

const skip = NO_BROWSER;
const titles = () => [...document.querySelectorAll('.priority-list [data-action="select-item"]')].map((el) => (el.querySelector('.ttl, .r-t, h2, h3, .item-title') || el).textContent.trim());

test('loading the page again keeps the edition, and what is new waits for the person', { skip }, async (t) => {
  const entries = ['one', 'two', 'three'].map((id, n) => ({ id, hoursAgo: n + 2 }));
  const paperPages = await openPaperPages(t, { entries });
  const page = await paperPages.page();
  const before = await page.run(titles);
  assert.deepEqual(before, ['About one', 'About two', 'About three']);

  const { entries: next } = parseFeed(Buffer.from(paper([{ id: 'fresh', hoursAgo: 0 }, ...entries])), { url: FEED.url });
  await paperPages.store.recordFetch(FEED.url, next, { lastSuccessAt: Date.now() });
  await page.reload();
  await page.until(() => document.querySelector('[data-action="show-new-in-feed"]') && document.querySelector('.priority-list [data-action="select-item"]'));
  assert.deepEqual(await page.run(titles), before);
  assert.equal(await page.run(() => document.querySelector('[data-action="show-new-in-feed"]').textContent.trim()), 'Show 1 new item');
  await page.click('[data-action="show-new-in-feed"]');
  await page.until(() => !document.querySelector('[data-action="show-new-in-feed"]') && document.querySelectorAll('.priority-list [data-action="select-item"]').length === 4);
  assert.deepEqual(await page.run(titles), ['About fresh', 'About one', 'About two', 'About three']);
});

test('supplied media appears in the lead card and the opened reader without external browser requests', { skip }, async (t) => {
  const { page: open, asked } = await openPaperPages(t, { entries: [{ id: 'boat', more: `<media:content medium="image" url="${PICTURE}"/>` }, { id: 'plain', hoursAgo: 3 }] });
  const page = await open();
  const lead = '.priority-list [data-picture].is-shown img';
  const reader = '.reader-picture.is-shown img';
  const picture = (selector) => {
    const image = document.querySelector(selector);
    return image && { src: image.currentSrc, width: image.naturalWidth, height: image.naturalHeight };
  };
  const supplied = await page.until(picture, lead);
  assert.deepEqual([supplied.width, supplied.height], [640, 400]);
  assert.equal(asked(PICTURE), 1);
  assert.equal(await page.run(() => [...document.querySelectorAll('.priority-list [data-picture].is-shown')].length), 1);

  await page.run(() => {
    const row = [...document.querySelectorAll('.priority-list [data-action="select-item"]')].find((el) => el.textContent.includes('About boat'));
    row?.click();
  });
  assert.deepEqual(await page.until(picture, reader), supplied);
  assert.equal(await page.run(() => document.querySelector('.ahd h1, .detail-title')?.textContent.trim()), 'About boat');
  const external = await page.run(() => performance.getEntriesByType('resource').map(({ name }) => new URL(name))
    .filter(({ protocol, origin }) => /^https?:$/.test(protocol) && origin !== location.origin).map(({ href }) => href));
  assert.deepEqual(external, []);
  assert.deepEqual(page.problems.filter((problem) => !problem.includes('/api/ai/')), []);
});

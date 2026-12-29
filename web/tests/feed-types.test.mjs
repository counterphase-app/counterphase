import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { parseFeed } from '../server/feed-parser.mjs';
import { siteOf } from '../server/modules/reading/icons.mjs';
import { feedImportance, feedTitle } from '../src/shared/importance.js';
import { itemType } from '../src/shared/itemType.js';
import { timeWords } from '../src/shared/itemTime.js';
import { feedSummary, renderTypeRow } from '../src/places/feed/type-row.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPanelTab, sortFeed } from './page-helpers.mjs';
import layout from '../server/modules/layout/index.mjs';
import reading from '../server/modules/reading/index.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { PICTURE, png } from './server-reading-helpers.mjs';

const now = Date.now();
const samples = [
  { kind: 'reading', title: 'Harbour authority opens consultation - Gazette', sourceLabel: 'Gazette', gist: 'Harbour authority opens consultation - Gazette' },
  { kind: 'podcast', title: 'Where the river changed course', sourceLabel: 'Field Recordings', durationSec: 600 },
  { kind: 'video', title: 'Restoring an old printing press', sourceLabel: 'Workshop', author: 'Workshop', picture: PICTURE },
  { kind: 'mail', title: 'The weekend reading list', sourceLabel: 'Sunday Pages', extra: { edition: 'Issue 21' }, newsletter: true },
  { kind: 'social', title: 'Ignore the generated title', author: 'Dana Lee', sourceLabel: 'Bluesky', extra: { handle: '@dana.example', network: 'Bluesky' }, body: 'The bookshop is open again. The new shelf is just inside the door.' },
].map((item, index) => ({ id: `item-${index}`, externalId: `example-${index}`, publishedAt: now - (index + 1) * 3600_000, status: 'active', ...item }));

test('presentation type uses evidence while retaining existing kinds', () => {
  assert.deepEqual(samples.map(itemType), ['article', 'podcast', 'video', 'newsletter', 'post']);
  assert.equal(itemType({ kind: 'social', body: 'https://www.reuters.com/world/' }), 'article');
  assert.equal(itemType({ kind: 'social', body: 'My thoughts https://www.reuters.com/world/' }), 'post');
  assert.equal(itemType({ kind: 'reading', url: 'https://vimeo.com/76979871' }), 'video');
  assert.equal(itemType({ kind: 'reading', url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' }), 'video');
  assert.equal(itemType({ kind: 'reading', url: 'https://www.youtube.com/@NASA' }), 'article');
  assert.equal(itemType({ kind: 'mail', mail: { category: 'promotion' } }), 'article');
});

test('RSS uses episode and show artwork and identifies video pages', () => {
  const address = 'https://example.org/feed';
  const { entries } = parseFeed(Buffer.from(`<rss><channel><title>Test</title><itunes:image href="https://example.org/show.jpg"/>
    <item><title>Episode one</title><itunes:image href="https://example.org/episode.jpg"/><enclosure url="https://example.org/one.mp3" type="audio/mpeg"/></item>
    <item><title>Note with duration only</title><itunes:duration>04:00:00</itunes:duration></item>
    <item><title>Video</title><link>https://vimeo.com/76979871</link></item>
    <item><title>Two formats</title><enclosure url="https://example.org/both.mp4" type="video/mp4"/><enclosure url="https://example.org/both.mp3" type="audio/mpeg"/></item>
  </channel></rss>`), { url: address });
  assert.deepEqual(entries.map(({ kind, picture }) => [kind, picture]), [
    ['podcast', 'https://example.org/episode.jpg'], [undefined, undefined], ['video', undefined], ['podcast', 'https://example.org/show.jpg'],
  ]);
  assert.equal(entries[3].media.watchUrl, 'https://example.org/both.mp4');
});

test('short dates, publisher labels, and ranking evidence', () => {
  const article = samples[0];
  const title = feedTitle(article);
  assert.equal(title, 'Harbour authority opens consultation');
  assert.equal(feedSummary(article, title), '');
  assert.equal(timeWords(now - 9 * 60_000, now), '9 min ago');
  assert.equal(timeWords(new Date(2026, 11, 18, 9).valueOf(), new Date(2026, 11, 19, 12).valueOf()), 'Yesterday');
  assert.equal(siteOf({ url: 'https://news.google.com/rss/articles/wrapped', publisher: 'https://www.reuters.com' }), 'https://www.reuters.com');
  assert.equal(siteOf({ url: 'https://birchtree.me/blog/example/', feedUrl: 'https://mastodon.social/@matt.rss' }), 'https://birchtree.me');
  const importance = feedImportance(article, 0, ['harbour authority']);
  assert.equal(importance.tier, 'first');
  assert.match(importance.reason, /harbour authority/i);
  assert.deepEqual(importance.evidence, [article.id, 'interest:harbour authority']);
  assert.equal(feedImportance(article, 0, ['woodwork']).tier, 'second');
  assert.equal(feedImportance({ ...article, private: true }, 0, ['harbour authority']).tier, 'second');
});

test('mixed rows handle sparse media, long episodes, long posts and bidirectional text', () => {
  const state = { isServerMode: true, podcast: { playingId: 'long' }, selectedId: 'long' };
  const rows = [
    ...samples,
    { ...samples[1], id: 'long', durationSec: 14400, positionSec: 13680, hasPicture: true, media: { url: 'https://example.org/long.mp3' } },
    { ...samples[4], id: 'arabic', body: 'النهر والمدينة '.repeat(35) },
  ];
  const newsletter = { ...samples[3], hasPicture: true };
  const hero = (item) => renderTypeRow(state, item, {}, { layout: 'hero' });
  assert.match(hero(newsletter), /class="type-picture"/);
  assert.doesNotMatch(hero({ ...newsletter, private: true }), /class="type-picture"/);
  assert.match(renderTypeRow(state, newsletter), /class="type-sheet"/);
  const rendered = Array.from({ length: 200 }, (_, index) => renderTypeRow(state, rows[index % rows.length])).join('');
  assert.equal((rendered.match(/data-feed-type=/g) || []).length, 200);
  assert.match(rendered, /aria-label="Pause Where the river changed course"/);
  assert.match(rendered, /dir="auto">النهر والمدينة/);
  assert.doesNotMatch(rendered, /Ignore the generated title/);
  assert.doesNotMatch(renderTypeRow(state, samples[2]), /type-length/);
  assert.doesNotMatch(renderTypeRow(state, samples[0]), /type-picture/);
});

test('running Feed renders Priority, Newest and Saved at desktop and phone sizes', { skip: NO_BROWSER, timeout: 45000 }, async (t) => {
  const audio = { ...samples[1], picture: PICTURE, media: { url: 'https://example.org/episode.mp3', mimeType: 'audio/mpeg', durationSec: 600 } };
  const first = { ...samples[0], title: 'Restoring access to the harbour authority archive', picture: PICTURE };
  const priorityPost = { ...samples[4], body: 'The harbour authority let us see the original maps this morning.', picture: PICTURE };
  const priorityAudio = { ...audio, title: 'What the harbour authority heard' };
  const fixture = await openReaders(t, {
    accounts: [], modules: [layout, reading], pages: { [PICTURE]: { status: 200, headers: { 'content-type': 'image/png' }, body: png(960, 480) } },
    seed: async (store) => store.upsertItems('saved:feed-types', [first, priorityAudio, samples[2], priorityPost]),
  });
  const { body: { items } } = await fixture.person('/api/items');
  assert.equal((await fixture.person('/api/layout/change', { interests: ['harbour authority'] })).status, 200);
  assert.equal((await fixture.person('/api/items/state', { changes: items.filter((item) => item.kind !== 'video').map(({ id }) => ({ id, pinned: true })) })).status, 200);
  const pinned = (await fixture.person('/api/items')).body.items.filter((item) => item.pinned);
  assert.equal(pinned.length, 3);
  assert.equal((await fixture.person('/api/layout/state')).body.layout.interests[0], 'harbour authority');
  const browser = await openBrowser();
  t.after(() => browser.close());
  const output = process.env.FEED_COMPARE_DIR;
  if (output) await fs.mkdir(output, { recursive: true });
  for (const width of [1440, 390]) {
    const page = await browser.page(fixture.origin + '/feed', {
      width, height: width === 390 ? 844 : 900,
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(fixture.token)})`,
    });
    await page.until(() => document.querySelectorAll('.lp [data-feed-type]').length === 4);
    await sortFeed(page, 'priority');
    await page.until(() => document.querySelectorAll('.lp .pcs [data-feed-type]').length >= 3);
    assert.deepEqual(await page.run(() => [...document.querySelectorAll('.lp [data-feed-type]')].map(row => [
      row.dataset.feedType, row.classList.contains('hero') ? 'hero' : row.classList.contains('half') ? 'half' : 'row',
    ])), [['article', 'hero'], ['podcast', 'half'], ['post', 'half'], ['video', 'row']]);
    for (const type of ['article', 'podcast', 'post']) {
      await page.run(type => document.querySelector(`.lp .pcs [data-feed-type="${type}"]`).scrollIntoView({ block: 'center' }), type);
      await page.until(type => document.querySelector(`.lp .pcs [data-feed-type="${type}"] .pi img`)?.naturalWidth > 0, type);
    }
    assert.deepEqual(await page.run(() => {
      const cover = document.querySelector('.lp .pcs .cvr').getBoundingClientRect();
      return [Math.abs(cover.width - cover.height) <= 1, document.documentElement.scrollWidth <= innerWidth];
    }), [true, true]);
    if (output) await page.picture(path.join(output, `${width}-app-priority.png`));
    await sortFeed(page, 'list');
    await page.run(() => document.querySelector('.lp').scrollTop = 0);
    if (output) await page.picture(path.join(output, `${width}-app-newest.png`));
    for (const theme of ['light', 'paper', 'black', 'graphite']) {
      const fits = await page.run((theme) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.style.fontSize = '120%';
        return [...document.querySelectorAll('.lp .src1')].every((row) => row.scrollWidth <= row.clientWidth + 1)
          && document.documentElement.scrollWidth <= innerWidth;
      }, theme);
      assert.ok(fits, `${theme} at ${width}px with enlarged text`);
    }
    await page.run(() => {
      document.documentElement.style.removeProperty('font-size');
      document.documentElement.dataset.theme = 'light';
    });
    // What is saved stays in the Feed with its bookmark filled, and stands in Library.
    const bookmark = (on) => page.until((pressed) => document.querySelector('.lp [data-feed-type="article"] [data-action="save"]')?.getAttribute('aria-pressed') === pressed, String(on));
    await page.run(() => document.querySelector('.lp [data-feed-type="article"] [data-action="save"]').click());
    await bookmark(true);
    await page.click('.toast [data-action="undo"]');
    await bookmark(false);
    await page.run(() => document.querySelector('.lp [data-feed-type="article"] [data-action="save"]').click());
    await bookmark(true);
    await page.click('.feed-saved[data-action="open-library"]');
    await page.until(() => document.querySelectorAll('.lp [data-feed-type]').length === 1 && document.querySelector('[data-library-list="saved"] [data-feed-type="article"]'));
    if (output) await page.picture(path.join(output, `${width}-app-saved.png`));
    if (width === 1440) {
      await page.click('.lp [data-feed-type="article"] .open');
      await page.until(() => document.querySelector('.route-feed-reader .detail-title'));
      await openPanelTab(page, 'summary');
      const selector = '[data-pane="panel"]';
      await page.until(selector => {
        const grip = document.querySelector(selector);
        return document.querySelector('.app-root').dataset.panel === 'open' && !grip?.hidden && grip.hasAttribute('aria-valuemax');
      }, selector);
      assert.match(await page.run(() => document.querySelector('#panel-body .cx')?.textContent || ''), /Related[\s\S]*What the harbour authority heard/);
      await page.run(selector => document.querySelector(selector).focus(), selector);
      await page.press('End');
      const widest = await page.run(selector => {
        const grip = document.querySelector(selector);
        return grip.getAttribute('aria-valuenow') === grip.getAttribute('aria-valuemax')
          && document.documentElement.scrollWidth <= innerWidth;
      }, selector);
      assert.ok(widest);
      const { x, y, width } = await page.run(selector => {
        const grip = document.querySelector(selector);
        const box = grip.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: Number(grip.getAttribute('aria-valuenow')) };
      }, selector);
      await page.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
      await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 48, y, button: 'left', buttons: 1 });
      await page.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 48, y, button: 'left', clickCount: 1 });
      assert.equal(await page.run(selector => Number(document.querySelector(selector).getAttribute('aria-valuenow')), selector), width - 48);
      await page.click('.panel [aria-label="Close the side panel"]');
      await page.until(selector => document.querySelector('.app-root').dataset.panel === 'closed' && document.querySelector(selector).hidden, selector);
    }
    await page.close();
    const article = items.find(({ kind }) => kind === 'reading');
    assert.equal((await fixture.person('/api/items/state', { changes: [{ id: article.id, saved: false }] })).status, 200);
  }
});

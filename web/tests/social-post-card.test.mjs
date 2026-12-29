/**
 * Marc: a post from Mastodon, X or Bluesky reads as a post, not as an article. Invented accounts, on a pretend internet:
 * one header row, text of 17 to 18px, links, a grid of pictures that open larger, a link card, a quoted post, counts, a
 * thread, and pictures only through this server. Agents hear nothing new.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import ask from '../server/modules/ask/index.mjs';
import { NO_BROWSER } from './browser.mjs';
import { openPaperPages, png } from './server-reading-helpers.mjs';
import { daysAgo } from './server-sources-helpers.mjs';

const DID = 'did:plc:kelp';
const author = { did: DID, handle: 'kelp.example', displayName: 'Kelp Watch', avatar: 'https://cdn.example/kelp.png' };
const skeet = (id, text, more = {}) => ({ post: {
  uri: `at://${DID}/app.bsky.feed.post/${id}`, author, record: { text, createdAt: daysAgo(0.1) }, indexedAt: daysAgo(0.1), ...more,
} });
const status = (id, content, more = {}) => ({
  id, created_at: daysAgo(0.2), url: `https://harbour.example/@ada/${id}`, content: `<p>${content}</p>`,
  account: { username: 'ada', acct: 'ada', display_name: 'Ada Quay' }, media_attachments: [], ...more,
});
const picture = { body: png(900, 600), headers: { 'content-type': 'image/png' } };

test('a post is a card with its header, pictures, link card, quote, counts and thread', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const { page: open, idOf, person, internet, refresh } = await openPaperPages(t, {
    entries: [],
    modules: [ask],
    pages: {
      'https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile': author,
      'https://harbour.example/api/v1/accounts/lookup': { id: '7', username: 'ada', display_name: 'Ada Quay' },
      'https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed': { feed: [
        skeet('photos', 'Kelp counts with @tide.example today #lowtide', {
          replyCount: 1, repostCount: 12, likeCount: 1204,
          embed: { $type: 'app.bsky.embed.recordWithMedia#view',
            media: { images: [1, 2, 3].map((n) => ({ alt: `Kelp bed ${n}`, thumb: `https://cdn.example/t${n}.png`, fullsize: `https://cdn.example/f${n}.png` })) },
            record: { record: { uri: 'at://did:plc:tide/app.bsky.feed.post/q', author: { did: 'did:plc:tide', handle: 'tide.example', displayName: 'Tide Desk' }, value: { text: 'Low water at noon.' } } } },
        }),
        skeet('shared', 'Worth reading: https://gazette.example/kelp', {
          embed: { $type: 'app.bsky.embed.external#view', external: { uri: 'https://gazette.example/kelp', title: 'The kelp returns', thumb: 'https://cdn.example/card.png' } },
        }),
      ] },
      'https://harbour.example/api/v1/accounts/7/statuses': [
        status('12', 'Second part of the lock story', { in_reply_to_id: '11', in_reply_to_account_id: '7' }),
        status('11', 'First part of the lock story'),
        { ...status('20', ''), reblog: status('19', 'A boosted note', { account: { username: 'bo', acct: 'bo@far.example', display_name: 'Bo Ferry' } }) },
      ],
      ...Object.fromEntries(['t1', 't2', 't3', 'f2', 'card', 'kelp'].map((name) => [`https://cdn.example/${name}.png`, picture])),
    },
  });
  for (const address of ['https://bsky.app/profile/kelp.example', '@ada@harbour.example']) assert.equal((await person('/api/sources/add', { address })).status, 200);
  await refresh();
  const photos = await idOf('Kelp counts with @tide.example today #lowtide');
  assert.ok(photos, 'the posts are here');
  const { items } = (await person('/api/items')).body;
  assert.doesNotMatch(JSON.stringify(items), /cdn\.example/, 'the page never hears where a picture is');

  for (const size of [{ width: 1440, height: 1000 }, { width: 390, height: 844, isDark: true }]) {
    const page = await open(`/feed?item=${photos}`, size);
    await page.until(() => document.querySelectorAll('.post-grid.has-3 img').length === 3);
    const seen = await page.run(() => {
      const card = document.querySelector('.post-card');
      const words = card.querySelector('.post-words');
      const row = [...card.querySelectorAll('.post-from > *')].map((one) => one.getBoundingClientRect());
      return {
        size: Number.parseFloat(getComputedStyle(words).fontSize), weight: getComputedStyle(words).fontWeight,
        width: card.getBoundingClientRect().width, fits: card.scrollWidth <= card.clientWidth + 1,
        oneRow: Math.max(...row.map(({ top }) => top)) < Math.min(...row.map(({ bottom }) => bottom)),
        head: card.querySelector('.post-who').textContent.replace(/\s+/g, ' ').trim(),
        network: card.querySelector('.origin-mark').getAttribute('aria-label'),
        links: [...words.querySelectorAll('a')].map((a) => a.href),
        quote: card.querySelector('.post-quote').innerText, counts: card.querySelector('.post-counts').innerText,
        original: card.querySelector('.post-actions').textContent.trim(), summary: Boolean(document.querySelector('.detail-col .ai-sum')),
        ask: Boolean(document.querySelector('.detail-col .qr')),
      };
    });
    assert.ok(seen.size >= 17 && seen.size <= 18, `${seen.size}px`);
    assert.equal(seen.weight, '400');
    assert.ok(seen.width <= 600 && seen.fits && seen.oneRow, JSON.stringify(seen));
    assert.match(seen.head, /Kelp Watch\s*@kelp\.example/);
    assert.equal(seen.network, 'Bluesky');
    assert.deepEqual(seen.links, ['https://bsky.app/profile/tide.example', 'https://bsky.app/hashtag/lowtide']);
    assert.match(seen.quote, /Tide Desk[\s\S]*Low water at noon\./);
    assert.match(seen.counts, /1 reply[\s\S]*12 reposts[\s\S]*1,204 likes/);
    assert.equal(seen.original, 'Open on Bluesky');
    assert.equal(seen.summary, false);
    assert.equal(seen.ask, true);

    await page.click('.post-cell[data-at="1"]');
    await page.until(() => document.querySelector('.post-lightbox[open] img')?.alt === 'Kelp bed 2');
    await page.press('Escape');
    await page.until(() => !document.querySelector('.post-lightbox'));
    assert.deepEqual(page.problems, []);
    await page.close();
  }
  assert.ok(internet.requests.some(({ url }) => url === 'https://cdn.example/f2.png'), 'the larger picture is asked for only when it is opened');
  assert.ok(!internet.requests.some(({ url }) => url === 'https://cdn.example/f1.png'));

  const shared = items.find((item) => item.sourceUrl?.endsWith('/shared')).id;
  const second = items.find((item) => item.sourceUrl?.endsWith('/12')).id;
  const boost = items.find((item) => item.sourceUrl?.endsWith('/19')).id;
  const page = await open(`/feed?item=${shared}`, { width: 1440, height: 1000 });
  await page.until(() => document.querySelector('.post-link .is-shown'));
  assert.deepEqual(await page.run(() => [document.querySelector('.post-link .linked-title').textContent, document.querySelector('.post-link .linked-source').textContent, document.querySelector('.post-words').textContent.trim()]),
    ['The kelp returns', 'gazette.example', 'Worth reading:']);
  await page.close();
  const thread = await open(`/feed?item=${second}`, { width: 1440, height: 1000 });
  await thread.until(() => document.querySelectorAll('.is-stacked > .post-card').length === 2);
  assert.match(await thread.run(() => document.querySelector('.is-stacked').innerText), /First part[\s\S]*Second part/);
  assert.notEqual(await thread.run(() => getComputedStyle(document.querySelector('.is-stacked > .post-card'), '::before').width), 'auto', 'a line joins them');
  await thread.close();
  const boosted = await open(`/feed?item=${boost}`, { width: 1440, height: 1000 });
  await boosted.until(() => document.querySelector('.post-reposted'));
  assert.deepEqual(await boosted.run(() => [document.querySelector('.post-reposted').textContent.trim(), document.querySelector('.post-who').textContent.replace(/\s+/g, ' ').trim()]), ['Reposted by Ada Quay', 'Bo Ferry@bo@far.example']);
  await boosted.close();
});

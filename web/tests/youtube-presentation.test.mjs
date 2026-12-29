import assert from 'node:assert/strict';
import test from 'node:test';

import { isYouTubeVideo, youtubePreview } from '../src/shared/youtubePresentation.js';
import { NO_BROWSER } from './browser.mjs';
import { openPaperPages, PICTURE } from './server-reading-helpers.mjs';

const feedUrl = 'https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv';
const title = 'A better way to restore a footpath';
const channel = 'The Alder Valley Footpath Restoration and Conservation Channel';
const summary = 'The team tests how different surfaces hold up through a wet winter.';
const description = `Support the channel on Patreon: https://www.patreon.com/example
https://promo.example/very-long-offer
Use code ALDER for a discount: https://offer.example

${summary}

00:22 First walk`;

test('YouTube identity comes from the module or a video link on a YouTube host', () => {
  const video = (sourceUrl, fields) => ({ kind: 'video', sourceUrl, ...fields });
  for (const url of [
    'https://www.youtube.com/watch?v=abcdef01234',
    'https://m.youtube.com/shorts/abcdef01234',
    'https://youtu.be/abcdef01234?t=12',
    'https://www.youtube-nocookie.com/embed/abcdef01234',
  ]) assert.ok(isYouTubeVideo(video(url)), url);
  assert.ok(isYouTubeVideo(video(undefined, { module: 'youtube' })));
  for (const url of [
    'https://youtube.com.example.org/watch?v=abcdef01234',
    'https://vimeo.com/abcdef01234',
    'https://youtube.com@vimeo.com/watch?v=abcdef01234',
    'https://www.youtube.com/about',
  ]) assert.equal(isYouTubeVideo(video(url)), false, url);
  assert.equal(isYouTubeVideo({ kind: 'social', sourceUrl: 'https://youtu.be/abcdef01234' }), false);
});

test('a preview skips promotion and chapters, prefers a distinct summary and leaves the body intact', () => {
  const item = { title, body: description, overview: 'Looking at three paths.', summaryBy: 'fixture' };
  assert.equal(youtubePreview(item), item.overview);
  assert.equal(youtubePreview(item, item.overview), summary);
  assert.equal(youtubePreview({ ...item, private: true }), summary);
  // An ungrounded gist not present in the body is ignored in favour of the cleaned description.
  assert.equal(youtubePreview({ title, body: description, gist: 'Looking at three paths.', summaryBy: 'fixture' }), summary);
  assert.equal(youtubePreview({ body: 'This video has no description.' }), '');
  assert.equal(youtubePreview({ body: 'Website: https://example.com\nFollow me: https://example.org' }), '');
  assert.equal(item.body, description);
});

test('YouTube Feed and reader identity fit at desktop and phone widths in light and dark themes', { skip: NO_BROWSER }, async (t) => {
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
    <title>${channel}</title><author><name>${channel}</name></author>
    <entry><id>yt:video:abcdef01234</id><yt:videoId>abcdef01234</yt:videoId><title>${title}</title>
    <link href="https://www.youtube.com/watch?v=abcdef01234"/>
    <published>${new Date(Date.now() - 3_600_000).toISOString()}</published>
    <media:group><media:description>${description}</media:description><media:thumbnail url="${PICTURE}"/></media:group></entry>
    </feed>`;
  const { page, person, internet } = await openPaperPages(t, { feeds: [{ url: feedUrl, title: channel }], pages: { [feedUrl]: atom } });
  assert.equal((await person('/api/sources/favourites', { name: channel, on: true })).status, 200);
  for (const [width, height, isDark] of [[1280, 864, false], [390, 844, true]]) {
    const tab = await page('/feed', { width, height, isDark });
    for (const view of ['cards', 'list']) {
      await tab.click(`[data-action="feed-presentation"][data-view="${view}"]`);
      await tab.until((v) => document.querySelector(`[data-action="feed-presentation"][data-view="${v}"]`)?.getAttribute('aria-pressed') === 'true', view);
      const rowSelector = '.lp [data-feed-type="video"]';
      await tab.until((row) => document.querySelector(row), rowSelector);
      const result = await tab.run((row, theme) => {
        document.documentElement.dataset.theme = theme;
        const entry = document.querySelector(row);
        return {
          kind: entry.querySelector('.ty1.c-video')?.textContent.trim(),
          hasStar: Boolean(entry.querySelector('[title="Favourite"] svg')),
          text: entry.innerText,
          noOverflow: entry.scrollWidth <= entry.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth,
        };
      }, rowSelector, isDark ? 'black' : 'light');
      assert.equal(result.kind, 'Video');
      assert.ok(result.hasStar && result.noOverflow, JSON.stringify({ width, view, result }));
      assert.ok(result.text.includes(title) && result.text.includes(channel), JSON.stringify({ width, view, result }));
      assert.doesNotMatch(result.text, /Patreon|promo\.example|Use code|First walk/);
    }
    await tab.click('.lp [data-feed-type="video"] .open');
    await tab.until(() => document.querySelector('.route-feed-reader .rd.k-video .detail-title'));
    const identity = await tab.run(() => {
      const reader = document.querySelector('.route-feed-reader .rd.k-video');
      return {
        title: reader.querySelector('.detail-title')?.textContent.trim(),
        channel: reader.querySelector('.vch > b')?.textContent.trim(),
        provider: reader.querySelector('.src1.w')?.textContent.includes('YouTube'),
        starred: reader.querySelector('.vch [data-action="star-source"]')?.getAttribute('aria-pressed'),
        original: reader.querySelector('[aria-label="Open original"]')?.getAttribute('href'),
      };
    });
    assert.deepEqual(identity, { title, channel, provider: true, starred: 'true', original: 'https://www.youtube.com/watch?v=abcdef01234' }, 'reader identity at ' + width);
    assert.deepEqual(await tab.run(() => {
      const link = document.querySelector('.route-feed-reader .detail-body a[href^="https://www.patreon.com/"]');
      return link && [link.href, link.textContent];
    }), ['https://www.patreon.com/example', 'patreon.com']);
    assert.equal(await tab.run(() => Boolean(document.querySelector('iframe[src*="youtube"]'))), false);
    await tab.close();
  }
  assert.ok(internet.requests.every(({ url }) => url === feedUrl || url === PICTURE));
});

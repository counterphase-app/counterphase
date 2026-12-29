import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { playableOf } from '../src/player/playable.js';
import { isArticle } from '../src/reader/article.js';

import { NO_BROWSER } from './browser.mjs';
import { clickMediaTarget } from './media-click.mjs';
import { sortFeed } from './page-helpers.mjs';
import { until } from './server-edition-helpers.mjs';
import { openPaperPages, PICTURE } from './server-reading-helpers.mjs';

const title = 'The quiet work of keeping time';
const article = 'At the end of the quay, the clock keeps the same time as the tide tables. ';
const silent = `Object.defineProperties(HTMLMediaElement.prototype, {
  src: { set() {}, get() { return ''; } },
  paused: { get() { return !this.playing; } },
  readyState: { get() { return 4; } },
  load: { value() {} },
  play: { value() {
    window.readerPlayCount = (window.readerPlayCount || 0) + 1;
    this.playing = true;
    setTimeout(() => this.dispatchEvent(new Event('playing')));
    return Promise.resolve();
  } },
  pause: { value() { this.playing = false; } },
});`;

test('media links and enclosures keep their Feed type when opened from older reading items', () => {
  const state = { isServerMode: true };
  const video = { kind: 'reading', sourceUrl: 'https://www.youtube.com/watch?v=a1B2-c3_D4e' };
  assert.deepEqual(playableOf(video, state), { by: 'youtube', src: 'a1B2-c3_D4e' });
  assert.equal(isArticle(video), false);
  const audio = { kind: 'reading', media: { mimeType: 'audio/mpeg', url: 'https://paper.example/audio.mp3' } };
  assert.deepEqual(playableOf(audio, state), { by: 'audio', src: audio.media.url });
});

test('typed Feed readers open on desktop without starting media', { skip: NO_BROWSER }, async (t) => {
  const now = Date.now();
  const seeds = [
    ['reading', title, [article.repeat(4), article.repeat(3), 'وصلت العبّارة إلى الميناء قبل حلول المساء.'].join('\n\n'), { picture: PICTURE }],
    ['podcast', 'The shape of silence', '0:00 Introduction\n2:10 The field recorder\n4:00 Listening back\n\n' + article.repeat(55), {
      picture: PICTURE, media: { url: 'https://paper.example/episode.mp3', mimeType: 'audio/mpeg', durationSec: 960 },
    }],
    ['video', 'A walk along the harbour', '0:00 At the harbour\n1:10 The ferry\n2:00 The lighthouse', {
      picture: PICTURE, media: { url: 'https://paper.example/harbour.mp4', mimeType: 'video/mp4', durationSec: 240 },
    }],
    ['social', 'Field notes', 'The first ferry was late today. It gave everyone on the quay time to hear the birds.', {
      picture: PICTURE, extra: { handle: '@rosa', link: { url: 'https://paper.example/notes', title: 'Notes from the harbour' } },
    }],
  ];
  const shots = process.env.COUNTERPHASE_TYPED_READER_SHOTS;
  if (shots) await fs.mkdir(shots, { recursive: true });
  const app = await openPaperPages(t, {
    entries: [],
    seed: async (store) => {
      for (const [kind, title, body, extra] of seeds) {
        await store.upsertItems(`social:invented:${kind}`, [{
          externalId: kind, kind, title, body, excerpt: body.slice(0, 110),
          sourceLabel: 'The Harbour Journal', author: 'Rosa Bell', url: `https://paper.example/${kind}`,
          publishedAt: now - (kind === 'reading' ? 3600_000 : 7200_000), ...extra,
        }]);
      }
    },
  });
  for (const [kind, title] of seeds) {
    const id = await app.idOf(title);
    assert.ok(id, title);
    const tab = await app.page('/feed', { width: 1440, height: 900, before: silent });
    await sortFeed(tab, 'list');
    const wasRead = async () => (await app.person('/api/items')).body.items.find((item) => item.id === id).read;
    if (kind === 'reading') {
      // The initially selected row renders the article in place while retaining the unopened address.
      assert.ok(await tab.run(() => document.querySelector('.route-feed-reader .article-text')));
      assert.equal(await tab.run(() => document.querySelector('.route-feed-reader button')?.textContent.trim() === 'Open item'), false);
      assert.equal(await tab.run(() => location.search), '');
      assert.equal(await wasRead(), false);
      await tab.until(() => document.querySelector('.route-feed-reader .article-news'));
      assert.equal(app.asked('https://paper.example/reading'), 1);
    }
    await clickMediaTarget(tab, `.lp .open[data-action="select-item"][data-id="${id}"]`);
    await tab.until((kind) => document.querySelector(`.typed-reader.kind-${kind}`), kind);
    assert.equal(await tab.run(() => window.readerPlayCount || 0), 0);
    if (kind === 'reading') await until(wasRead, 'explicit selection marks the article read');
    assert.equal(await tab.run(() => document.querySelector('.detail-col [data-action="close-detail"]').getClientRects().length), 0);
    assert.ok(await tab.run(() => document.querySelector('.detail-col .source-link-pill, .detail-col [data-action="toggle-publisher"]')?.matches('a[href], [aria-label="Open original"]')));
    if (kind === 'podcast') {
      assert.equal(await tab.run(() => document.querySelectorAll('.episode-panel .episode-cover').length), 1);
      await tab.until(() => document.querySelector('.episode-cover.is-shown img'));
      assert.equal(await tab.run(() => document.querySelector('.episode-panel [data-action="pod-play"]').offsetWidth), 66);
    }
    await tab.run(() => document.fonts.ready.then(() => true));
    const screen = kind === 'reading' ? 'article' : kind === 'social' ? 'post' : kind;
    if (shots) await tab.picture(path.join(shots, `1440-${screen}-open-app.png`));
    if (kind === 'podcast') {
      await tab.click('.episode-panel [data-action="pod-play"]');
      await tab.until(() => document.querySelector('.episode-panel [data-action="pod-play"]')?.getAttribute('aria-label') === 'Pause');
      await tab.until(() => document.querySelector('.now-playing.is-open-item'));
      if (shots) await tab.picture(path.join(shots, '1440-podcast-playing-app.png'));
      await tab.run(() => { document.querySelector('.detail-col').scrollTop = 700; });
      await tab.until(() => document.querySelector('.now-playing.is-audio:not(.is-open-item)'));
    }
    await tab.close();

    if (shots) {
      const phone = await app.page(`/feed?item=${encodeURIComponent(id)}`, { width: 390, height: 844, before: silent });
      await phone.until((kind) => document.querySelector(`[data-mobile-detail="open"] .typed-reader.kind-${kind}`), kind);
      const part = kind === 'podcast' ? 'playing' : 'open';
      if (kind === 'podcast') {
        await clickMediaTarget(phone, '.episode-panel [data-action="pod-play"]');
        await phone.until(() => document.querySelector('.episode-panel [data-action="pod-play"]')?.getAttribute('aria-label') === 'Pause');
        await phone.run(() => { document.querySelector('.detail-col').scrollTop = 0; });
      }
      await phone.run(() => document.fonts.ready.then(() => true));
      await phone.picture(path.join(shots, `390-${screen}-${part}-app.png`));
      await phone.close();
    }
  }
});

test('an opening article figure replaces the Feed cover but later figures do not', async () => {
  const { renderReaderPicture } = await import('../src/reader/pictures.js');
  const { renderBlocks } = await import('../src/reader/article.js');
  const item = { id: 'quay', kind: 'reading', hasPicture: true };
  const picture = { type: 'picture', n: 0, alt: 'Boat', caption: 'At the quay' };
  const text = { type: 'p', runs: [{ text: 'A ferry.' }] };
  const full = { state: 'ready', blocks: [picture, text] };
  const html = renderReaderPicture(item, full) + renderBlocks(full, item);
  assert.equal(html.match(/data-picture=/g).length, 1);
  assert.match(html, /At the quay/);
  assert.match(renderReaderPicture(item, { state: 'loading' }), /reader-picture/);
  assert.match(renderReaderPicture(item, { state: 'ready', blocks: [text, picture] }), /reader-picture/);
});

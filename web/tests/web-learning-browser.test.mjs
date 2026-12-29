import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import ai from '../server/modules/ai/index.mjs';
import reading from '../server/modules/reading/index.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

test('opening and reading in the web pane sends bounded evidence to the worker', { skip: NO_BROWSER, timeout: 65_000 }, async (t) => {
  const url = 'https://reading.example/rss';
  const link = 'https://reading.example/harbour';
  const title = 'Harbour opens';
  const body = 'The harbour opened early after volunteers cleared the ramp. The first ferry left the pier shortly afterwards.';
  const fixture = await openReaders(t, {
    accounts: [],
    feeds: [{ url, title: 'Harbour Journal' }],
    pages: {
      [url]: `<rss version="2.0"><channel><title>Harbour Journal</title><item><guid>harbour</guid><title>${title}</title><link>${link}</link><pubDate>${new Date().toUTCString()}</pubDate><description>${body}</description></item></channel></rss>`,
      [link]: `<html><head><title>${title}</title></head><body><article><p>${body}</p></article></body></html>`,
    },
    modules: [ai, reading],
  });
  await fixture.refresh();
  const id = await fixture.idOf(title);
  assert.ok(id);
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND'] });
  t.after(() => browser.close());
  const page = await browser.page(fixture.origin + '/feed', {
    width: 1440, height: 900,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(fixture.token)});
      window.visitRequests = [];
      const browserFetch = window.fetch.bind(window);
      window.fetch = (url, options) => {
        if (String(url).endsWith('/api/ai/visit')) {
          const report = JSON.parse(options.body);
          return browserFetch(url, options).then(response => {
            window.visitRequests.push({ report, status: response.status });
            return response;
          });
        }
        return browserFetch(url, options);
      };`,
  });
  try {
    await page.until(() => document.querySelector('[data-menu=feedOptions]'));
    await page.run(() => document.querySelector('[data-menu=feedOptions]').focus());
    await page.press('Enter');
    const index = await page.until(() => [...document.querySelectorAll('[role=menuitemradio]')]
      .find((button) => button.textContent.trim() === 'Overview')?.dataset.index);
    await page.click(`[role=menuitemradio][data-index="${index}"]`);
    const row = `[data-action="select-item"][data-id="${id}"]`;
    await page.until((css) => document.querySelector(css), row);
    await page.until(() => document.querySelector('.feed-preview .article-text'));
    // The click as the agent's hands make it: the page's own module, so the whole action counts as the agent's.
    await page.run(async (css) => {
      const { agentAction } = await import('/src/shared/agentAction.js');
      agentAction(document.querySelector('.app-root'), () => document.querySelector(css).click());
    }, row);
    await page.until(() => document.querySelector('.detail-col:not(.feed-preview) .article-text'));
    await page.run(() => window.dispatchEvent(new Event('pagehide')));
    assert.deepEqual(await page.run(() => window.visitRequests), []);
    await page.click(row);
    await page.until(() => document.querySelector('.detail-col:not(.feed-preview) .article-text'));
    await new Promise((resolve) => setTimeout(resolve, 14_000));
    await page.run(() => window.dispatchEvent(new Event('pagehide')));
    const result = await page.until(() => window.visitRequests.at(-1));
    assert.equal(result.status, 200);
    assert.equal(result.report.id, id);
    assert.equal(result.report.reader, true);
    assert.ok(result.report.readRatio >= 0.3);
    assert.ok(result.report.seenRatio >= 0.3);
    assert.equal('body' in result.report, false);
    // Signals are written to the database together, a few seconds later.
    const did = () => fixture.store.readRecords('ai_signals')[id]?.did;
    await until(() => ['read', 'finished'].includes(did()), 'the reading is stored');
  } finally {
    await page.close();
  }
});

function wavOf(seconds) {
  const rate = 8000;
  const size = seconds * rate * 2;
  const wav = Buffer.alloc(44 + size);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + size, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  return wav.toString('base64');
}

test('native audio and video playback teach later Feed rank through the local worker', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const radio = 'https://radio.example/rss';
  const other = 'https://other.example/rss';
  const entry = (title, age, enclosure = '') => `<item><guid>${title}</guid><title>${title}</title>
    <link>https://radio.example/item/${encodeURIComponent(title)}</link>
    <pubDate>${new Date(Date.now() - age * 3600_000).toUTCString()}</pubDate>
    <description>Field recordings from the wharf.</description>${enclosure}</item>`;
  const rss = (title, items) => `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>${title}</title>${items.join('')}</channel></rss>`;
  const audioFile = '<enclosure url="https://radio.example/tone.wav" type="audio/wav"/><itunes:duration>4</itunes:duration>';
  const videoFile = '<enclosure url="https://radio.example/clip.mp4" type="video/mp4"/>';
  const fixture = await openReaders(t, {
    accounts: [], modules: [ai, reading],
    feeds: [{ url: radio, title: 'Quayside recordings' }, { url: other, title: 'Other bulletin' }],
    pages: {
      [radio]: rss('Quayside recordings', [
        entry('Wharf at dawn', 2),
        entry('Morning recording', 3, audioFile),
        entry('Evening recording', 4, audioFile),
        entry('Flood gate footage', 5, videoFile),
      ]),
      [other]: rss('Other bulletin', [entry('Lighthouse inspection', 1)]),
    },
  });
  await fixture.refresh();
  const candidate = await fixture.idOf('Wharf at dawn');
  const competitor = await fixture.idOf('Lighthouse inspection');
  const order = async () => (await fixture.person('/api/items')).body.items.map(({ id }) => id);
  const before = await order();
  assert.ok(candidate && competitor && before.indexOf(candidate) > before.indexOf(competitor));

  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND'] });
  t.after(() => browser.close());
  const video = await readFile(new URL('./fixtures/web-learning-clip.mp4', import.meta.url));
  const beforeScript = `
    sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(fixture.token)});
    const media = {
      'https://radio.example/tone.wav': 'data:audio/wav;base64,${wavOf(4)}',
      'https://radio.example/clip.mp4': 'data:video/mp4;base64,${video.toString('base64')}',
    };
    const nativeSrc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
    Object.defineProperty(HTMLMediaElement.prototype, 'src', {
      ...nativeSrc,
      set(value) {
        if (value in media) window.learningMedia = this;
        nativeSrc.set.call(this, media[value] || value);
      },
    });
    window.learningVisits = [];
    const browserFetch = window.fetch.bind(window);
    window.fetch = async (url, options) => {
      const response = await browserFetch(url, options);
      if (String(url).endsWith('/api/ai/visit') && response.ok) window.learningVisits.push(JSON.parse(options.body));
      return response;
    };`;

  const episodePlay = '.detail-col .episode-panel [data-action="pod-play"]';
  for (const [index, title] of ['Morning recording', 'Evening recording', 'Flood gate footage'].entries()) {
    const id = await fixture.idOf(title);
    assert.ok(id);
    const page = await browser.page(`${fixture.origin}/feed?item=${id}`, { width: 1440, height: 900, before: beforeScript });
    try {
      const play = `${episodePlay}, .detail-col .video-start`;
      await page.until((selector) => document.querySelector(selector), play);
      await page.click(play);
      await page.until(() => window.learningMedia?.currentTime > 0.7);
      if (index === 0) {
        await page.click(episodePlay);
        const first = await page.until(() => window.learningVisits.find(({ playedRatio }) => playedRatio > 0));
        assert.ok(first.playedRatio < 0.4);
        await page.run(() => { window.learningMedia.currentTime = 2; });
        await page.until(() => window.learningMedia.currentTime === 2 && !window.learningMedia.seeking);
        await page.click(episodePlay);
      }
      const report = await page.until(() => window.learningVisits.find(({ playedRatio }) => playedRatio >= 0.5));
      assert.equal(report.id, id);
      if (index === 0) assert.ok(report.playedRatio < 0.8, 'the skipped section did not count as played');
    } finally {
      await page.close();
    }
  }
  const after = await order();
  assert.ok(after.indexOf(candidate) < after.indexOf(competitor), 'a different item from the trained source moved ahead');
  const played = () => Object.values(fixture.store.readRecords('ai_signals')).filter(({ visit }) => visit?.playedRatio >= 0.5);
  await until(() => played().length === 3, 'all three plays are stored');
});

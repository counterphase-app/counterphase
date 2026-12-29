import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createConfigFile, CONFIG_FORMAT } from '../server/config.mjs';
import { startServer } from '../server/run-server.mjs';
import { createAskModule } from '../server/modules/ask/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { computeClearance } from '../src/player/clearance.js';
import { cornerFacingCentre } from '../src/player/grip.js';
import { isPortraitVideo, isYouTubeShort } from '../src/player/playable.js';
import {
  LANDSCAPE_SIZES,
  PORTRAIT_SIZES,
  desktopLimits,
  narrowVideoSize,
  nearestSnap,
  sizeForPreset,
  stepSnap,
  validateStoredLayout,
} from '../src/player/size.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { clickMediaTarget, openFeedMediaItem } from './media-click.mjs';

const inBrowser = { skip: NO_BROWSER, timeout: 90_000 };

const intersects = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

// ---- Unit tests ------------------------------------------------------------------------------------

test('snap sizes and height caps for landscape and portrait', () => {
  assert.deepEqual(LANDSCAPE_SIZES, { S: 320, M: 480, L: 640 });
  assert.deepEqual(PORTRAIT_SIZES, { S: 200, M: 280, L: 360 });

  const vp1280 = { width: 1280, height: 900 };
  assert.deepEqual(sizeForPreset('S', vp1280, 'landscape'), { width: 320, height: 180 });
  assert.deepEqual(sizeForPreset('M', vp1280, 'landscape'), { width: 480, height: 270 });
  assert.deepEqual(sizeForPreset('L', vp1280, 'landscape'), { width: 640, height: 360 });

  // At 1280x900, 40% height cap = 360px -> portrait width follows from cap (360 * 9/16 = 202px).
  const portrait1280 = desktopLimits(vp1280, 'portrait');
  assert.ok(portrait1280.maxWidth <= 203, JSON.stringify(portrait1280));
  const pM1280 = sizeForPreset('M', vp1280, 'portrait');
  assert.ok(pM1280.height <= Math.ceil(900 * 0.40) + 1, JSON.stringify(pM1280));

  // On a taller desktop viewport (1440x1400), portrait S/M/L fit up to 40% height (560px -> 315px width).
  const vpTall = { width: 1440, height: 1600 };
  assert.deepEqual(sizeForPreset('S', vpTall, 'portrait'), { width: 200, height: 356 });
  assert.deepEqual(sizeForPreset('M', vpTall, 'portrait'), { width: 280, height: 498 });
  assert.deepEqual(sizeForPreset('L', vpTall, 'portrait'), { width: 360, height: 640 });

  assert.equal(nearestSnap(350, vp1280, 'landscape'), 'S');
  assert.equal(nearestSnap(460, vp1280, 'landscape'), 'M');
  assert.equal(nearestSnap(590, vp1280, 'landscape'), 'L');
  assert.equal(stepSnap('S', 1), 'M');
  assert.equal(stepSnap('M', 1), 'L');
  assert.equal(stepSnap('L', 1), 'L');
  assert.equal(stepSnap('L', -1), 'M');
  assert.equal(stepSnap('S', -1), 'S');

  // Narrow <=860 height cap is 33%.
  const n700 = narrowVideoSize({ width: 700, height: 900 }, 'landscape');
  assert.ok(n700.height <= Math.floor(900 * 0.33) + 1 && n700.width <= 700 - 32, JSON.stringify(n700));
  const n390p = narrowVideoSize({ width: 390, height: 844 }, 'portrait');
  assert.ok(n390p.height <= Math.floor(844 * 0.33) + 1 && n390p.width < n390p.height, JSON.stringify(n390p));
});

test('stored layout is reset when it no longer fits the viewport', () => {
  const big = { width: 1440, height: 900 };
  const small = { width: 960, height: 700 };

  assert.deepEqual(validateStoredLayout({ size: 'L', left: 100, top: 100 }, big, 'landscape'), { size: 'L', left: 100, top: 100 });
  // At 960x700, 50% width = 480 < 640 (L), so stored L must reset.
  assert.equal(validateStoredLayout({ size: 'L', left: 100, top: 100 }, small, 'landscape'), null);
  // Stored position off the right edge must reset (1100 + 480 = 1580 > 1440).
  assert.equal(validateStoredLayout({ size: 'M', left: 1100, top: 100 }, big, 'landscape'), null);
  // Stored position above grip clearance must reset.
  assert.equal(validateStoredLayout({ size: 'M', left: 100, top: 4 }, big, 'landscape'), null);
  // Invalid size name resets.
  assert.equal(validateStoredLayout({ size: 'XL' }, big, 'landscape'), null);
});

test('portrait detection identifies Shorts URLs, metadata height > width, and video intrinsic dimensions', () => {
  const id = 'a1B2-c3_D4e';
  assert.equal(isYouTubeShort(`https://www.youtube.com/shorts/${id}`), true);
  assert.equal(isYouTubeShort(`https://m.youtube.com/shorts/${id}?feature=share`), true);
  assert.equal(isYouTubeShort(`https://www.youtube.com/watch?v=${id}`), false);

  assert.equal(isPortraitVideo({ sourceUrl: `https://www.youtube.com/shorts/${id}` }), true);
  assert.equal(isPortraitVideo({ media: { url: 'https://cdn.example/v.mp4', width: 720, height: 1280 } }), true);
  assert.equal(isPortraitVideo({ extra: { oembed: { width: 315, height: 560 } } }), true);
  assert.equal(isPortraitVideo({ media: { url: 'https://cdn.example/v.mp4' } }, { videoWidth: 1080, videoHeight: 1920 }), true);

  assert.equal(isPortraitVideo({ sourceUrl: `https://www.youtube.com/watch?v=${id}` }), false);
  assert.equal(isPortraitVideo({ media: { url: 'https://cdn.example/v.mp4', width: 1920, height: 1080 } }), false);
  assert.equal(isPortraitVideo({ media: { url: 'https://cdn.example/v.mp4' } }, { videoWidth: 1280, videoHeight: 720 }), false);
});

test('corner facing centre and mic clearance math', () => {
  const vp = { width: 1280, height: 900 };
  assert.equal(cornerFacingCentre({ left: 780, top: 550, width: 480, height: 270 }, vp), 'nw');
  assert.equal(cornerFacingCentre({ left: 20, top: 550, width: 480, height: 270 }, vp), 'ne');
  assert.equal(cornerFacingCentre({ left: 780, top: 40, width: 480, height: 270 }, vp), 'sw');
  assert.equal(cornerFacingCentre({ left: 20, top: 40, width: 480, height: 270 }, vp), 'se');

  const clear = computeClearance({
    viewport: vp,
    barRect: { top: 848, bottom: 900, left: 200, right: 1234, width: 1034, height: 52 },
    videoRect: { top: 560, bottom: 830, left: 738, right: 1218, width: 480, height: 270 },
    gripTop: 538,
    dock: 'bottom',
    isNarrow: false,
  });
  // Mic bottom edge = 900 - 538 + 12 = 374px from bottom -> top of mic is 12px above grip!
  assert.equal(clear.micBottom, 374);
  assert.equal(clear.micRight, 62);
});

// ---- Real browser tests ----------------------------------------------------------------------------

async function openPlayerApp(t, { width, height, portrait = false } = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-mini-player-'));
  const feed = 'https://garden.example/feed';
  const entry = (title, url) => `<item><guid>${title}</guid><title>${title}</title><description>${'Reading paragraph for layout verification. '.repeat(120)}</description><pubDate>${new Date(Date.now() - 3600e3).toUTCString()}</pubDate><enclosure url="${url}" type="video/mp4"/></item>`;
  await createConfigFile(dataDir).write({
    format: CONFIG_FORMAT,
    ai: { type: 'local', provider: 'ollama', model: 'qwen3:8b', url: 'http://127.0.0.1:11434' },
    interests: { status: 'chosen', topics: [] },
    accounts: 'later',
    feeds: [{ url: feed, title: 'Garden Films' }],
  });
  const body = Buffer.from(`<rss version="2.0"><channel><title>Garden Films</title>${entry('A flower opens', 'https://cdn.example/a.mp4')}${entry('Morning rain', 'https://cdn.example/b.mp4')}</channel></rss>`);
  const server = await startServer({ dataDir, port: 0, modules: [sources, createAskModule()], fetchFn: async (url) => ({ status: 200, url: String(url), headers: {}, body }) });
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(async () => {
    await browser.close();
    await server.close();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  });
  const vw = portrait ? 720 : 1280;
  const vh = portrait ? 1280 : 720;
  const page = await browser.page(server.url, {
    width,
    height,
    before: `Object.defineProperties(HTMLMediaElement.prototype, {
      src: { set() { this.setAttribute('src', ''); }, get() { return this.getAttribute('src'); } },
      readyState: { get() { return 4; } },
      paused: { get() { return !this.isOn; } },
      play: { value: async function () { this.isOn = true; this.dispatchEvent(new Event('loadedmetadata')); this.dispatchEvent(new Event('playing')); } },
      pause: { value() { this.isOn = false; this.dispatchEvent(new Event('pause')); } },
      load: { value() { this.isOn = false; } },
    });
    Object.defineProperties(HTMLVideoElement.prototype, {
      videoWidth: { get() { return ${vw}; } },
      videoHeight: { get() { return ${vh}; } },
    });`,
  });
  return page;
}

async function startMiniVideo(page, isNarrow) {
  await openFeedMediaItem(page);
  await clickMediaTarget(page, '.video-start');
  await page.until(() => document.querySelector('.app-root').dataset.video === 'item');
  if (isNarrow) {
    await clickMediaTarget(page, '.detail-col [data-action="close-detail"]');
    await page.until(() => location.pathname === '/feed' && !location.search);
  } else {
    await clickMediaTarget(page, 'nav [data-action="nav"][data-section="today"]');
    await page.until(() => location.pathname === '/brief');
  }
  await page.until(() => document.querySelector('.app-root').dataset.video === 'small'
    && !document.querySelector('.video-stage').hidden && getComputedStyle(document.querySelector('.video-stage')).visibility === 'visible');
  await page.until(() => document.querySelector('.agent-bar'));
}

test('video and audio controls have no floating mic at 1280, 700, and 390', inBrowser, async (t) => {
  for (const [width, height] of [[1280, 900], [700, 900], [390, 844]]) {
    const page = await openPlayerApp(t, { width, height });
    await startMiniVideo(page, width <= 860);
    assert.equal(await page.run(() => Boolean(document.querySelector('.agent-talk'))), false);
    assert.ok(await page.run(() => [...document.querySelectorAll('.now-playing button')]
      .filter(button => button.getClientRects().length).length >= 4));
    await clickMediaTarget(page, '[data-video-control="minimise"]');
    await page.until(() => document.querySelector('.app-root').dataset.video === 'minimised');
    await page.until(() => document.querySelector('[data-show-video]'));
    assert.equal(await page.run(() => Boolean(document.querySelector('.agent-talk'))), false);
  }
});

test('Close and Minimise are visible at 700x900 and 390, reading column stays clear, and Minimise/Close work', inBrowser, async (t) => {
  for (const [width, height] of [[700, 900], [390, 844]]) {
    const page = await openPlayerApp(t, { width, height });
    await startMiniVideo(page, true);

    const metrics = await page.run(() => {
      const rectOf = (sel) => {
        const r = document.querySelector(sel).getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
      };
      return {
        close: rectOf('[data-part="player"] [data-video-control="close"]'),
        min: rectOf('[data-part="player"] [data-video-control="minimise"]'),
        exp: rectOf('[data-part="player"] [data-video-control="expand"]'),
        stage: rectOf('.video-stage'),
        col: rectOf('.route-feed-reader .reader-in, .feed-col'),
        vh: window.innerHeight,
        vw: window.innerWidth,
      };
    });

    for (const [name, r] of [['close', metrics.close], ['minimise', metrics.min], ['expand', metrics.exp]]) {
      assert.ok(r.width >= 30 && r.height >= 30 && r.left >= 0 && r.right <= metrics.vw && r.top >= 0 && r.bottom <= metrics.vh, `${name} visible at ${width}x${height}: ${JSON.stringify(r)}`);
    }
    assert.equal(intersects(metrics.close, metrics.min) || intersects(metrics.close, metrics.exp) || intersects(metrics.min, metrics.exp), false, `video controls do not overlap at ${width}x${height}`);
    assert.ok(metrics.stage.height <= Math.ceil(height * 0.33) + 2, `height cap 33% at ${width}x${height}: ${metrics.stage.height}`);
    // Reading/list column does not extend behind the player by more than the player's own height (in fact it sits above it).
    const covered = Math.max(0, metrics.col.bottom - metrics.stage.top);
    assert.ok(covered <= metrics.stage.height, `column covered (${covered}) <= player height (${metrics.stage.height}) at ${width}x${height}`);

    // Minimise keeps playback running and shows "Show video"
    const sizeBefore = { width: Math.round(metrics.stage.width), height: Math.round(metrics.stage.height) };
    await clickMediaTarget(page, '[data-video-control="minimise"]');
    await page.until(() => document.querySelector('.app-root').dataset.video === 'minimised');
    assert.equal(await page.run(() => document.querySelector('.video-stage video').paused), false, 'playback continues when minimised');
    await clickMediaTarget(page, '[data-show-video]');
    await page.until(() => document.querySelector('.app-root').dataset.video === 'small');
    const sizeAfter = await page.run(() => {
      const r = document.querySelector('.video-stage').getBoundingClientRect();
      return { width: Math.round(r.width), height: Math.round(r.height) };
    });
    assert.deepEqual(sizeAfter, sizeBefore, 'Show video restores the same size');

    // Close stops playback, removes player, offers Undo toast, and Undo restores
    await clickMediaTarget(page, '[data-video-control="close"]');
    await page.until(() => document.querySelector('.video-stage').hidden);
    assert.equal(await page.run(() => document.querySelector('.video-stage video').paused), true, 'Close stops playback');
    await page.until(() => document.querySelector('.toast .toast-undo'));
    await clickMediaTarget(page, '.toast .toast-undo');
    await page.until(() => !document.querySelector('.video-stage').hidden);
  }
});

test('Glance fits the landscape picture and the portrait dock keeps its 9:16 frame', inBrowser, async (t) => {
  const page = await openPlayerApp(t, { width: 1280, height: 900 });
  await startMiniVideo(page, false);
  assert.ok(await page.run(() => {
    const picture = document.querySelector('.video-stage').getBoundingClientRect();
    const slot = document.querySelector('.now-card .video-small').getBoundingClientRect();
    return picture.width >= 200 && picture.left === slot.left && picture.width === slot.width && picture.height === slot.height;
  }));

  const shortPage = await openPlayerApp(t, { width: 390, height: 844, portrait: true });
  await startMiniVideo(shortPage, true);
  const shortBox = await shortPage.run(() => {
    const r = document.querySelector('.video-stage').getBoundingClientRect();
    return { width: r.width, height: r.height, orient: document.querySelector('.video-stage').dataset.orientation };
  });
  assert.equal(shortBox.orient, 'portrait');
  assert.ok(shortBox.height > shortBox.width && Math.abs(shortBox.width / shortBox.height - 9 / 16) < 0.03, JSON.stringify(shortBox));
});

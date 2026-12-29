/** Video mini player clearance: never covers a reply composer, send button, Undo send box, or toast at 1440×900 and 1100×800, panel open or closed. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { computeClearance, pickMiniPlacement } from '../src/player/clearance.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';
import { stubYouTube } from './video-keeps-playing.test.mjs';

const overlaps = (a, b) => Boolean(a && b && a.width > 0 && b.width > 0 && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom);

test('pickMiniPlacement moves out of the way of composers, send/undo controls and toasts', () => {
  const miniSize = { width: 380, height: 280 };

  // Clear screen -> stays in default bottom-right.
  assert.deepEqual(
    pickMiniPlacement({ viewport: { width: 1440, height: 900 }, miniSize, obstacles: [] }),
    { corner: 'br', customTop: null },
  );

  // Mail reply / Undo send in bottom-right at 1100x800 with a toast in bottom-left -> moves to bottom-left (toast lifts cleanly above it).
  const mailUndo = { left: 455, top: 516, right: 1029, bottom: 660 };
  const filterMail = { left: 20, top: 120, right: 240, bottom: 160 };
  const toast = { left: 20, top: 728, right: 200, bottom: 776, width: 180, height: 48 };
  assert.deepEqual(
    pickMiniPlacement({ viewport: { width: 1100, height: 800 }, miniSize, obstacles: [mailUndo, filterMail], toastRect: toast }),
    { corner: 'bl', customTop: null },
  );

  // Toast clearance lifts the toast cleanly above a bottom-left mini player, but does NOT lift it for a top-left mini player.
  const blClear = computeClearance({
    viewport: { width: 1100, height: 800 },
    videoRect: { left: 20, top: 500, right: 400, bottom: 780, width: 380, height: 280 },
    dock: 'bottom',
    isNarrow: false,
  });
  assert.equal(blClear.toastBottom, 312);
  const tlClear = computeClearance({
    viewport: { width: 1100, height: 800 },
    videoRect: { left: 20, top: 76, right: 400, bottom: 356, width: 380, height: 280 },
    dock: 'bottom',
    isNarrow: false,
  });
  assert.equal(tlClear.toastBottom, null);

  // Wide Brief reply composer across bottom-left and bottom-right -> moves to top-right.
  const wideBriefReply = { left: 100, top: 520, right: 980, bottom: 720 };
  assert.deepEqual(
    pickMiniPlacement({ viewport: { width: 1100, height: 800 }, miniSize, obstacles: [wideBriefReply] }),
    { corner: 'tr', customTop: null },
  );

  // Composer occupying right side from top to bottom + filter on top-left -> moves to bottom-left.
  const tallRight = { left: 430, top: 90, right: 1050, bottom: 760 };
  assert.deepEqual(
    pickMiniPlacement({ viewport: { width: 1100, height: 800 }, miniSize, obstacles: [tallRight, filterMail] }),
    { corner: 'bl', customTop: null },
  );
});

const feedUrl = 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012';
const youtubeFeed = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <title>Harbour Films</title><author><name>Harbour Films</name></author>
  <entry><id>yt:video:abcdef01234</id><yt:videoId>abcdef01234</yt:videoId><title>Tide clock workshop tour</title>
    <link href="https://www.youtube.com/watch?v=abcdef01234"/><published>${new Date(Date.now() - 3_600_000).toISOString()}</published>
    <media:group><media:description>Inside the tide clock studio.</media:description></media:group></entry></feed>`;

async function measure(page) {
  return page.run(() => {
    const rect = (el) => {
      if (!el || !el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') return null;
      const b = el.getBoundingClientRect();
      return b.width && b.height ? { left: Math.round(b.left), top: Math.round(b.top), right: Math.round(b.right), bottom: Math.round(b.bottom), width: Math.round(b.width), height: Math.round(b.height) } : null;
    };
    const mini = [...document.querySelectorAll('.now-video')].map(rect).find(Boolean) || null;
    const stage = rect(document.querySelector('.video-stage:not([hidden])'));
    const editor = rect(document.querySelector('mail-body-editor, .bo-reply textarea, .wy-reply textarea'));
    const sendBtn = rect(document.querySelector('[data-action="draft-send"], [data-action="brief-reply-send"]'));
    const undoBox = rect(document.querySelector('.compose-state.is-going, [data-action="draft-unsend"]'));
    const toast = rect(document.querySelector('.toast'));
    return {
      vw: innerWidth, vh: innerHeight,
      panel: document.querySelector('.app-root')?.dataset.panel,
      corner: document.querySelector('.app-root')?.dataset.videoCorner || null,
      mini, stage, editor, sendBtn, undoBox, toast,
    };
  });
}

function assertClear(snap, label, { expectMini = true, targets = [] } = {}) {
  if (expectMini) assert.ok(snap.mini, `${label}: mini player should be visible`);
  if (snap.mini) {
    assert.ok(
      snap.mini.left >= 0 && snap.mini.top >= 0 && snap.mini.right <= snap.vw && snap.mini.bottom <= snap.vh,
      `${label}: mini card overflows viewport (${snap.vw}x${snap.vh}): ${JSON.stringify(snap.mini)}`,
    );
  }
  if (snap.stage) {
    assert.ok(
      snap.stage.left >= 0 && snap.stage.top >= 0 && snap.stage.right <= snap.vw && snap.stage.bottom <= snap.vh,
      `${label}: video stage overflows viewport (${snap.vw}x${snap.vh}): ${JSON.stringify(snap.stage)}`,
    );
    if (snap.mini) {
      assert.ok(
        snap.stage.left >= snap.mini.left - 1 && snap.stage.right <= snap.mini.right + 1
          && snap.stage.top >= snap.mini.top - 1 && snap.stage.bottom <= snap.mini.bottom + 1,
        `${label}: video stage overflows mini card: ${JSON.stringify({ stage: snap.stage, mini: snap.mini })}`,
      );
    }
  }
  for (const name of targets) {
    assert.ok(snap[name], `${label}: ${name} should be visible`);
    if (snap.mini) assert.equal(overlaps(snap.mini, snap[name]), false, `${label}: mini overlaps ${name}: ${JSON.stringify({ mini: snap.mini, [name]: snap[name] })}`);
    if (snap.stage) assert.equal(overlaps(snap.stage, snap[name]), false, `${label}: stage overlaps ${name}: ${JSON.stringify({ stage: snap.stage, [name]: snap[name] })}`);
  }
  if (snap.toast && snap.mini) {
    assert.equal(overlaps(snap.mini, snap.toast), false, `${label}: mini overlaps toast: ${JSON.stringify({ mini: snap.mini, toast: snap.toast })}`);
  }
  if (snap.toast && snap.stage) {
    assert.equal(overlaps(snap.stage, snap.toast), false, `${label}: stage overlaps toast: ${JSON.stringify({ stage: snap.stage, toast: snap.toast })}`);
  }
}

test('headless browser: mini player never covers Mail reply, Undo send, Brief reply, or toasts at 1440x900 and 1100x800 (panel open & closed)', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const desk = await startMailPage({
    withOffice: false,
    config: { feeds: [{ url: feedUrl, title: 'Harbour Films' }] },
    fetchFn: async (url) => ({ status: 200, url: String(url), headers: { 'content-type': 'application/atom+xml' }, body: Buffer.from(youtubeFeed) }),
  });
  t.after(() => desk.close());

  const browser = await openBrowser();
  t.after(() => browser.close());
  const before = `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(desk.token)});`;
  const page = await browser.page(`${desk.origin}/feed`, { width: 1440, height: 900, before });
  await stubYouTube(page);

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const setPanel = async (wantOpen) => {
    const isOpen = await page.run(() => document.querySelector('.app-root')?.dataset.panel === 'open');
    if (isOpen !== wantOpen) {
      await page.click('.hd [data-action="toggle-panel"]');
      await page.until((w) => document.querySelector('.app-root')?.dataset.panel === (w ? 'open' : 'closed'), wantOpen);
      await wait(250);
    }
  };

  // Start the video in Feed, then close the side panel so the floating mini player is active.
  await page.until(() => document.querySelector('[data-part="list"] [data-action="select-item"]'));
  await page.click('[data-part="list"] [data-action="select-item"]');
  await page.until(() => document.querySelector('.video-slot .video-start'));
  await page.click('.video-slot .video-start');
  await page.until(() => document.querySelector('.video-stage iframe'));
  await setPanel(false);

  // Switch to Mail -> open first mail -> click Reply.
  await page.click('.hd [data-action="nav"][data-section="mail"]');
  await page.until(() => document.querySelector('[data-part="list"] [data-action="select-item"]'));
  await page.click('[data-part="list"] [data-action="select-item"]');
  await page.until(() => document.querySelector('[data-action="mail-answer"]'));
  await page.click('[data-action="mail-answer"]');
  await page.until(() => document.querySelector('mail-body-editor') && document.querySelector('[data-action="draft-send"]'));
  await wait(350);

  // 1. Mail reply at 1440x900 (panel closed & open)
  assertClear(await measure(page), 'Mail reply 1440 closed', { expectMini: true, targets: ['editor', 'sendBtn'] });
  await setPanel(true);
  assertClear(await measure(page), 'Mail reply 1440 open', { expectMini: false, targets: ['editor', 'sendBtn'] });
  await setPanel(false);

  // 2. Mail reply at 1100x800 (panel closed & open)
  await page.call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false });
  await wait(350);
  assertClear(await measure(page), 'Mail reply 1100 closed', { expectMini: true, targets: ['editor', 'sendBtn'] });
  await setPanel(true);
  assertClear(await measure(page), 'Mail reply 1100 open', { expectMini: false, targets: ['editor', 'sendBtn'] });
  await setPanel(false);

  // 3. Click Send -> check Undo send box + Sending toast at 1100x800 and 1440x900 (panel closed & open)
  await page.run(() => {
    const ed = document.querySelector('mail-body-editor');
    const target = ed.shadowRoot?.querySelector('[contenteditable]') || ed.querySelector('[contenteditable]') || ed;
    target.focus();
    target.textContent = 'Yes, I can take the afternoon stall!';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await wait(200);
  await page.click('[data-action="draft-send"]');
  await page.until(() => document.querySelector('[data-action="draft-unsend"]'));
  await wait(350);
  assertClear(await measure(page), 'Mail undo 1100 closed', { expectMini: true, targets: ['undoBox'] });
  await setPanel(true);
  assertClear(await measure(page), 'Mail undo 1100 open', { expectMini: false, targets: ['undoBox'] });
  await setPanel(false);

  await page.call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await wait(350);
  assertClear(await measure(page), 'Mail undo 1440 closed', { expectMini: true, targets: ['undoBox'] });
  await setPanel(true);
  assertClear(await measure(page), 'Mail undo 1440 open', { expectMini: false, targets: ['undoBox'] });
  await setPanel(false);

  // 4. Undo send, navigate to Brief, open an in-place reply, and verify clearance at 1440x900 and 1100x800 (panel closed & open).
  await page.click('[data-action="draft-unsend"]');
  await wait(250);
  await page.click('.hd [data-action="nav"][data-section="today"]');
  await page.until(() => document.querySelector('.br, [data-action="brief-reply"], [data-action="brief-edition-reply"]'));
  // Open a Brief mail row to reveal its in-place reply composer (.bo-reply) or click Reply directly.
  const directReply = await page.run(() => Boolean(document.querySelector('[data-action="brief-reply"], [data-action="brief-edition-reply"]')));
  if (directReply) {
    await page.click('[data-action="brief-reply"], [data-action="brief-edition-reply"]');
  } else {
    await page.click('.br[data-kind="mail"], .br');
  }
  await page.until(() => document.querySelector('.bo-reply mail-body-editor, .bo-reply textarea, .wy-reply textarea'));
  await wait(350);
  assertClear(await measure(page), 'Brief reply 1440 closed', { expectMini: true, targets: ['editor'] });
  await setPanel(true);
  assertClear(await measure(page), 'Brief reply 1440 open', { expectMini: false, targets: ['editor'] });
  await setPanel(false);

  await page.call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false });
  await wait(350);
  assertClear(await measure(page), 'Brief reply 1100 closed', { expectMini: true, targets: ['editor'] });
  await setPanel(true);
  assertClear(await measure(page), 'Brief reply 1100 open', { expectMini: false, targets: ['editor'] });
  assert.deepEqual(page.problems.filter((p) => !/favicon/.test(p)), []);
});

const directFeedUrl = 'https://harbour.example/video.xml';
const directRss = `<rss version="2.0"><channel><title>Harbour Direct</title>
  <item><guid>walk-1</guid><title>A walk along the harbour wall</title><description>Morning tide film.</description>
  <pubDate>${new Date(Date.now() - 3_600_000).toUTCString()}</pubDate>
  <enclosure url="https://media.example/walk.mp4" type="video/mp4"/></item></channel></rss>`;

test('headless browser: software video stays fully inside viewport and clear of composer when opening another item and toggling side panel at 1440, 1280 and 1100', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const desk = await startMailPage({
    withOffice: false,
    config: { feeds: [{ url: directFeedUrl, title: 'Harbour Direct' }] },
    fetchFn: async (url) => ({ status: 200, url: String(url), headers: { 'content-type': 'application/rss+xml' }, body: Buffer.from(directRss) }),
  });
  t.after(() => desk.close());

  const browser = await openBrowser();
  t.after(() => browser.close());
  const before = `
    sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(desk.token)});
    Object.defineProperties(HTMLMediaElement.prototype, {
      src: { set(v) { this.setAttribute('src', v); }, get() { return this.getAttribute('src') || ''; } },
      readyState: { get() { return 4; } },
      paused: { get() { return !this._playing; } },
      play: { value: async function () { this._playing = true; this.dispatchEvent(new Event('loadedmetadata')); this.dispatchEvent(new Event('playing')); } },
      pause: { value() { this._playing = false; this.dispatchEvent(new Event('pause')); } },
      load: { value() { this._playing = false; } },
    });
    Object.defineProperties(HTMLVideoElement.prototype, {
      videoWidth: { get() { return 1280; } },
      videoHeight: { get() { return 720; } },
    });
  `;
  const page = await browser.page(`${desk.origin}/feed`, { width: 1440, height: 900, before });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const setPanel = async (wantOpen) => {
    const isOpen = await page.run(() => document.querySelector('.app-root')?.dataset.panel === 'open');
    if (isOpen !== wantOpen) {
      await page.click('.hd [data-action="toggle-panel"]');
      await page.until((w) => document.querySelector('.app-root')?.dataset.panel === (w ? 'open' : 'closed'), wantOpen);
      await wait(300);
    }
  };

  // 1. Play a direct software video in Feed, ensure side panel is open.
  await page.until(() => document.querySelector('[data-part="list"] [data-action="select-item"]'));
  await page.click('[data-part="list"] [data-action="select-item"]');
  await page.until(() => document.querySelector('.video-slot .video-start'));
  await page.click('.video-slot .video-start');
  await page.until(() => document.querySelector('.video-stage video[src]'));
  await setPanel(true);

  // 2. Open another item (Mail) and open its Reply composer while side panel is open.
  await page.click('.hd [data-action="nav"][data-section="mail"]');
  await page.until(() => document.querySelector('[data-part="list"] [data-action="select-item"]'));
  await page.click('[data-part="list"] [data-action="select-item"]');
  await page.until(() => document.querySelector('[data-action="mail-answer"]'));
  await page.click('[data-action="mail-answer"]');
  await page.until(() => document.querySelector('mail-body-editor') && document.querySelector('[data-action="draft-send"]'));
  await wait(300);

  // 3. Close side panel, then check all four edges & composer clearance at 1440, 1280, and 1100, toggling panel open/closed while playing.
  for (const [width, height] of [[1440, 900], [1280, 800], [1100, 800]]) {
    await page.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await wait(250);
    await setPanel(false);
    const closed = await measure(page);
    assert.ok(closed.stage, `${width}x${height} closed: video stage must be visible`);
    assertClear(closed, `Software video ${width}x${height} closed`, { expectMini: true, targets: ['editor', 'sendBtn'] });
    assert.equal(await page.run(() => !document.querySelector('.video-stage video').paused), true, `${width}x${height} closed: still playing`);

    await setPanel(true);
    const open = await measure(page);
    assertClear(open, `Software video ${width}x${height} open`, { expectMini: false, targets: ['editor', 'sendBtn'] });
    assert.equal(await page.run(() => !document.querySelector('.video-stage video').paused), true, `${width}x${height} open: still playing`);

    await setPanel(false);
    const reclosed = await measure(page);
    assert.ok(reclosed.stage, `${width}x${height} re-closed: video stage must be visible`);
    assertClear(reclosed, `Software video ${width}x${height} re-closed`, { expectMini: true, targets: ['editor', 'sendBtn'] });
  }
  assert.deepEqual(page.problems.filter((p) => !/favicon/.test(p)), []);
});

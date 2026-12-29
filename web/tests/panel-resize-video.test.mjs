/**
 * Shipped-server browser tests for resizable side panel & Now playing video expand:
 * - Inner edge separator (role=separator, focusable, aria-valuemin/max/now) drags to resize side panel,
 *   resizes via keyboard arrows/Home/End, resets on double-click/Enter, and persists across reload.
 * - Max width is ~45% of window while respecting list & reader minimums at 1280 wide (Feed & Mail).
 * - Now playing YouTube video fills the panel width at 16:9 as the panel widens, and Glance widgets
 *   (Calendar, Reminders, Weather) reflow cleanly into balanced columns without stretching oddly.
 * - Now playing widget's Expand control opens the video large in the reader area, and Back to mini player
 *   returns seamlessly to the previous place/item with video back in the side panel.
 * - What plays in Glance keeps playing, in the same frame, while the panel scrolls, changes tab or is resized.
 * Synthetic data and offline YouTube stand-in only.
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { CHROME, openBrowser } from './browser.mjs';
import { BROWSER_FLAGS } from './design-pairs.mjs';
import { MAILS, STORIES, startParityWorld } from './production-parity-fixture.mjs';
import { standInForYouTube, videoHasState } from './video-stand-in.mjs';

const SHOTS = process.env.PANEL_RESIZE_SHOTS || '';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const YT_STORIES = STORIES.map((story) => story.itemType === 'video'
  ? {
    ...story,
    title: 'Harbour lock gates: winter overhaul walkthrough',
    sourceLabel: 'Canal Works',
    sourceUrl: 'https://www.youtube.com/watch?v=a1B2-c3_D4e',
    media: { url: 'https://www.youtube.com/watch?v=a1B2-c3_D4e', mimeType: 'text/html', durationSec: 840, width: 1280, height: 720 },
  }
  : story);

async function visible(page, selector, { click = false, text = '', timeout = 12_000 } = {}) {
  const deadline = Date.now() + timeout;
  do {
    const found = await page.run((css, words, press) => {
      const node = [...document.querySelectorAll(css)].find((one) => one.getClientRects().length
        && getComputedStyle(one).visibility === 'visible' && (!words || one.textContent.includes(words)));
      if (node && press) node.click();
      return Boolean(node);
    }, selector, text, click);
    if (found) return;
    await pause(60);
  } while (Date.now() < deadline);
  throw new Error(`Missing visible ${selector}${text ? ` with "${text}"` : ''}`);
}

async function shot(page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await pause(250);
  await page.picture(path.join(SHOTS, `${name}.png`));
}

const grip = '.pane-handle[data-pane="panel"]';

async function measureLayout(page) {
  return page.run((selector) => {
    const rect = (el) => {
      if (!el || !el.getClientRects().length) return null;
      const r = el.getBoundingClientRect();
      return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
    };
    const handle = document.querySelector(selector);
    const panel = document.querySelector('.panel');
    const list = document.querySelector('.feed-col.is-list');
    const reader = document.querySelector('.detail-col');
    const slot = document.querySelector('.now-card .video-small');
    const stage = document.querySelector('.video-stage');
    const widgets = [...document.querySelectorAll('.route-design-glance .gd > .wd')].map((el) => ({
      id: el.dataset.widget,
      ...rect(el),
      overflow: el.scrollWidth > el.clientWidth + 2,
    }));
    const panelTrack = panel ? Math.round(panel.getBoundingClientRect().width + parseFloat(getComputedStyle(panel).marginRight || '0')) : 0;
    return {
      viewport: innerWidth,
      docOverflow: document.documentElement.scrollWidth > innerWidth + 1,
      panelTrack,
      panel: rect(panel),
      list: rect(list),
      reader: rect(reader),
      slot: rect(slot),
      stage: stage && !stage.hidden && stage.style.visibility !== 'hidden' ? rect(stage) : null,
      videoAt: document.querySelector('.app-root')?.dataset.video || '',
      place: document.querySelector('.app-root')?.dataset.place || '',
      handle: handle ? {
        hidden: handle.hidden,
        role: handle.getAttribute('role'),
        tabindex: handle.getAttribute('tabindex'),
        min: Number(handle.getAttribute('aria-valuemin')),
        max: Number(handle.getAttribute('aria-valuemax')),
        now: Number(handle.getAttribute('aria-valuenow')),
      } : null,
      widgets,
    };
  }, grip);
}

async function dragPanelGrip(page, deltaX, doubleClick = false) {
  const point = await page.run((selector) => {
    const handle = document.querySelector(selector);
    const r = handle.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if (document.elementFromPoint(x, y) !== handle) throw new Error('Panel resize handle is not reachable by pointer');
    return { x, y };
  }, grip);
  const mouse = (type, x, buttons, clickCount) => page.call('Input.dispatchMouseEvent', {
    type, x, y: point.y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount,
  });
  await mouse('mouseMoved', point.x, 0, 0);
  await mouse('mousePressed', point.x, 1, 1);
  if (deltaX) {
    // Move in two steps so pointer capture & ResizeObserver run smoothly across iframes.
    await mouse('mouseMoved', point.x + Math.round(deltaX / 2), 1, 1);
    await mouse('mouseMoved', point.x + deltaX, 1, 1);
  }
  await mouse('mouseReleased', point.x + deltaX, 0, 1);
  if (doubleClick) {
    await mouse('mousePressed', point.x, 1, 2);
    await mouse('mouseReleased', point.x, 0, 2);
  }
  await pause(150);
}

test('side panel resizes by drag and keyboard up to 45%, persists across reload, keeps 16:9 video & reflowed widgets, respects 1280 minimums, and expands video to reader with way back', { skip: !CHROME, timeout: 180_000 }, async (t) => {
  const server = await startParityWorld(t, { mails: MAILS, stories: YT_STORIES });
  await server.call('brief/choices', { gettingStartedHidden: true });
  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());

  const page = await browser.page('about:blank', {
    width: 1440,
    height: 900,
    before: `if (location.origin === ${JSON.stringify(server.origin)}) {
      if (!sessionStorage.getItem('__paneTestInit')) {
        localStorage.removeItem('counterphase.web.pane-widths.v1');
        sessionStorage.setItem('__paneTestInit', '1');
      }
      sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});
    }`,
  });
  await standInForYouTube(page);

  try {
    await page.goTo(`${server.origin}/feed`);
    await visible(page, '.route-design-header .hd');
    // Start playing the YouTube video, then switch to an article so it plays in Glance's Now playing widget.
    await visible(page, '.lp [data-feed-type="video"] [data-action="select-item"]', { click: true });
    await visible(page, '.detail-col .video-start', { click: true });
    await page.until(videoHasState, 1);
    await page.until(() => document.querySelector('.app-root')?.dataset.video === 'item');
    await visible(page, '.lp [data-feed-type="article"] [data-action="select-item"]', { click: true });
    await page.until(() => document.querySelector('.app-root')?.dataset.video === 'small');
    await visible(page, '.route-design-glance .now-card .video-small');
    await page.until(() => {
      const stage = document.querySelector('.video-stage');
      return stage && !stage.hidden && stage.style.visibility !== 'hidden' && stage.getBoundingClientRect().width >= 200;
    });

    // Width 1: Default (360px) on 1440x900
    const atDefault = await measureLayout(page);
    assert.equal(atDefault.handle.hidden, false);
    assert.equal(atDefault.handle.role, 'separator');
    assert.equal(atDefault.handle.tabindex, '0');
    assert.equal(atDefault.handle.min, 340);
    assert.equal(atDefault.handle.max, Math.round(1440 * 0.45));
    assert.equal(atDefault.panelTrack, 360);
    assert.equal(atDefault.handle.now, 360);
    assert.equal(atDefault.docOverflow, false);
    await shot(page, 'panel-width-360');

    // Width 2: Drag inner edge left by 160px -> 520px
    await dragPanelGrip(page, -160);
    await page.until(() => Math.abs(document.querySelector('.video-stage').getBoundingClientRect().width - document.querySelector('.now-card .video-small').getBoundingClientRect().width) <= 2);
    const atMedium = await measureLayout(page);
    assert.equal(atMedium.panelTrack, 520);
    assert.equal(atMedium.handle.now, 520);
    assert.ok(atMedium.slot.width > atDefault.slot.width + 130, `video slot grew (${atDefault.slot.width} -> ${atMedium.slot.width})`);
    assert.ok(Math.abs(atMedium.stage.width - atMedium.slot.width) <= 2 && Math.abs(atMedium.stage.height - atMedium.slot.height) <= 2, 'live video stage matches resized slot');
    const ratioMedium = atMedium.stage.width / atMedium.stage.height;
    assert.ok(Math.abs(ratioMedium - 16 / 9) < 0.04, `video keeps 16:9 at 520px (${atMedium.stage.width}x${atMedium.stage.height}, ratio=${ratioMedium.toFixed(3)})`);
    // Calendar & Reminders reflow cleanly into two columns without stretching or overflowing.
    const monthMed = atMedium.widgets.find((w) => w.id === 'month');
    const tasksMed = atMedium.widgets.find((w) => w.id === 'tasks');
    assert.ok(monthMed && tasksMed, 'Calendar and Reminders widgets present');
    assert.ok(monthMed.width < atMedium.panel.width * 0.6 && tasksMed.width < atMedium.panel.width * 0.6, 'widgets reflow into 2 balanced columns');
    for (const w of atMedium.widgets) assert.equal(w.overflow, false, `widget ${w.id} has no horizontal overflow at 520px`);
    await shot(page, 'panel-width-520');

    // Width 3: Keyboard resize (focus separator + End -> max 45% = 648px)
    await page.run((selector) => document.querySelector(selector).focus(), grip);
    await page.press('End');
    await pause(150);
    await page.until(() => Math.abs(document.querySelector('.video-stage').getBoundingClientRect().width - document.querySelector('.now-card .video-small').getBoundingClientRect().width) <= 2);
    const atWide = await measureLayout(page);
    assert.equal(atWide.panelTrack, 648);
    assert.equal(atWide.handle.now, 648);
    const ratioWide = atWide.stage.width / atWide.stage.height;
    assert.ok(Math.abs(ratioWide - 16 / 9) < 0.04, `video keeps 16:9 at 648px (${atWide.stage.width}x${atWide.stage.height}, ratio=${ratioWide.toFixed(3)})`);
    assert.ok(atWide.list.width >= 420 && atWide.reader.width >= 320, `1440 wide keeps list (${atWide.list.width}) & reader (${atWide.reader.width}) minimums`);
    assert.equal(atWide.docOverflow, false);
    await page.run(() => document.activeElement?.blur?.());
    await shot(page, 'panel-width-648');

    // Persistence after reload: opening the panel restores the saved 648px width.
    await page.reload();
    await visible(page, '.route-design-header .hd');
    if (await page.run(() => document.querySelector('.app-root')?.dataset.panel !== 'open')) {
      await visible(page, '.route-design-header .hd .panel-toggle', { click: true });
    }
    await visible(page, '.route-design-glance .panel');
    const afterReload = await measureLayout(page);
    assert.equal(afterReload.panelTrack, 648);
    assert.equal(afterReload.handle.now, 648);

    // Minimums respected at 1280 wide (Feed List and Mail List).
    await page.resize(1280, 800);
    await pause(150);
    const feed1280 = await measureLayout(page);
    assert.ok(feed1280.list.width >= 420, `1280 Feed list keeps min 420px (got ${feed1280.list.width})`);
    assert.ok(feed1280.reader.width >= 320, `1280 Feed reader keeps min 320px (got ${feed1280.reader.width})`);
    assert.ok(feed1280.panelTrack <= 540 && feed1280.panelTrack >= 340, `1280 Feed panel clamped cleanly (${feed1280.panelTrack})`);
    assert.equal(feed1280.docOverflow, false);

    // Switch to Mail at 1280 wide: Mail list >= 380 and Mail reader >= 400 respected!
    await visible(page, '.route-design-header .nav [data-section="mail"]', { click: true });
    await visible(page, '.feed-col.is-list');
    await pause(150);
    const mail1280 = await measureLayout(page);
    assert.ok(mail1280.list.width >= 380, `1280 Mail list keeps min 380px (got ${mail1280.list.width})`);
    assert.ok(mail1280.reader.width >= 400, `1280 Mail reader keeps min 400px (got ${mail1280.reader.width})`);
    assert.ok(mail1280.panelTrack <= 500 && mail1280.panelTrack >= 340, `1280 Mail panel clamped cleanly (${mail1280.panelTrack})`);
    assert.equal(mail1280.docOverflow, false);

    // Double-click separator resets panel width back to default 360px.
    await page.resize(1440, 900);
    await pause(150);
    await dragPanelGrip(page, 0, true);
    const afterReset = await measureLayout(page);
    assert.equal(afterReset.panelTrack, 360);
    assert.equal(afterReset.handle.now, 360);

    // Expand control in Now playing widget opens the video large in the reader area, with a way back to Mail!
    await visible(page, '.route-design-header .nav [data-section="feed"]', { click: true });
    await visible(page, '.lp [data-feed-type="video"] [data-action="select-item"]', { click: true });
    await visible(page, '.detail-col .video-start', { click: true });
    await page.until(videoHasState, 1);
    await visible(page, '.route-design-header .nav [data-section="mail"]', { click: true });
    await page.until(() => document.querySelector('.app-root')?.dataset.video === 'small');
    const miniStageBefore = await page.run(() => document.querySelector('.video-stage').getBoundingClientRect().toJSON());

    await visible(page, '.now-card [data-video-control="expand-reader"]', { click: true });
    await page.until(() => document.querySelector('.app-root')?.dataset.video === 'item');
    await visible(page, '.video-reader-tools [data-video-control="mini-back"]');
    const expandedStage = await page.run(() => document.querySelector('.video-stage').getBoundingClientRect().toJSON());
    assert.ok(expandedStage.width > miniStageBefore.width + 150, `expanded reader video (${Math.round(expandedStage.width)}px) is much larger than mini (${Math.round(miniStageBefore.width)}px)`);
    assert.ok(Math.abs(expandedStage.width / expandedStage.height - 16 / 9) < 0.04, 'expanded reader video keeps 16:9');
    await shot(page, 'video-expanded-reader');

    // Way back: clicking "Back to mini player" returns to Mail with video back in the side panel!
    await visible(page, '.video-reader-tools [data-video-control="mini-back"]', { click: true });
    await page.until(() => document.querySelector('.app-root')?.dataset.place === 'mail' && document.querySelector('.app-root')?.dataset.video === 'small');
    await visible(page, '.now-card [data-video-control="expand-reader"]');

    assert.deepEqual(page.problems.filter((p) => !/pics\.example|favicon/.test(p)), [], 'no console/runtime errors');
  } finally {
    await page.close();
  }
});

/** Audio without a sound file: it plays when asked and stops when asked. */
const FAKE_AUDIO = `Object.defineProperties(HTMLAudioElement.prototype, {
  src: { set(value) { this.fakeSrc = value; }, get() { return this.fakeSrc || ''; } },
  readyState: { get() { return 4; } }, duration: { get() { return 960; } },
  paused: { get() { return !this.isOn; } }, load: { value() { this.isOn = false; } },
  play: { value() { this.isOn = true; window.sound = this; queueMicrotask(() => this.dispatchEvent(new Event('playing'))); return Promise.resolve(); } },
  pause: { value() { this.isOn = false; window.soundStops = (window.soundStops || 0) + 1; this.dispatchEvent(new Event('pause')); } },
});`;

test('what plays in the side panel plays on in the same frame while the panel scrolls, changes tab and is resized', { skip: !CHROME, timeout: 120_000 }, async (t) => {
  const server = await startParityWorld(t, { mails: MAILS, stories: YT_STORIES });
  await server.call('brief/choices', { gettingStartedHidden: true });
  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());
  const page = await browser.page('about:blank', {
    width: 1440,
    height: 900,
    before: `${FAKE_AUDIO}
    if (location.origin === ${JSON.stringify(server.origin)}) sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});`,
  });
  const requests = await standInForYouTube(page);
  await page.goTo(`${server.origin}/feed`);
  await visible(page, '.lp [data-feed-type="video"] [data-action="select-item"]', { click: true });
  await visible(page, '.detail-col .video-start', { click: true });
  await page.until(videoHasState, 1);
  await visible(page, '.lp [data-feed-type="article"] [data-action="select-item"]', { click: true });
  await visible(page, '.route-design-glance .now-card .video-small');
  await page.until(() => document.querySelector('.app-root').dataset.video === 'small');
  await page.run(() => { window.firstFrame = document.querySelector('.video-stage iframe'); });

  const scrollPanel = async (toEnd) => {
    await page.run((end) => {
      const body = document.querySelector('.panel-body');
      body.scrollTop = end ? body.scrollHeight : 0;
    }, toEnd);
    await pause(400);
    return page.run(() => {
      const body = document.querySelector('.panel-body');
      const card = document.querySelector('[data-widget="playing"]').getBoundingClientRect();
      return { scrolled: body.scrollTop, fromTop: Math.round(card.top - body.getBoundingClientRect().top) };
    });
  };
  const playsOn = async (when) => {
    // Longer than the stand-in takes to report its state.
    await pause(1100);
    assert.deepEqual(await page.run(() => ({
      sameFrame: window.firstFrame.isConnected && document.querySelector('.video-stage iframe') === window.firstFrame,
      state: window.videoEvents.at(-1).info.playerState,
      everPaused: window.videoEvents.some(({ info }) => info?.playerState === 2),
      button: document.querySelector('[data-part="panel"] .now-video .now-play').getAttribute('aria-label'),
    })), { sameFrame: true, state: 1, everPaused: false, button: 'Pause' }, when);
    assert.equal(requests.length, 1, `${when}: the frame was not loaded again`);
  };
  const stageShown = () => page.run(() => document.querySelector('.video-stage').style.visibility !== 'hidden');

  // A tall panel keeps the card at its top.
  const pinned = await scrollPanel(true);
  assert.ok(pinned.scrolled > 20, `the panel scrolls (${pinned.scrolled})`);
  assert.equal(pinned.fromTop, 6, 'Now playing stays at the top');
  assert.equal(await stageShown(), true);
  await playsOn('scrolled to the end, pinned');
  await dragPanelGrip(page, -60);
  await playsOn('resized while scrolled');
  await scrollPanel(false);

  // A low window has no room for that: the card scrolls away and plays on.
  await page.resize(1440, 560);
  await pause(300);
  const away = await scrollPanel(true);
  assert.ok(away.fromTop < -100, `the card scrolls away (${away.fromTop})`);
  await playsOn('scrolled out of view');
  await scrollPanel(false);
  assert.equal(await stageShown(), true, 'the picture is back');
  await playsOn('scrolled back');
  await page.resize(1440, 900);

  for (const tab of ['tracking', 'summary', 'ask', 'glance']) {
    await visible(page, `#panel-tab-${tab}`, { click: true });
    await visible(page, `#panel-tab-${tab}[aria-selected="true"]`);
    await playsOn(`on the ${tab} tab`);
  }

  // A podcast in the same card, which the top bar plays too.
  await visible(page, '.lp [data-feed-type="podcast"] [data-action="select-item"]', { click: true });
  await visible(page, '.detail-col [data-action="pod-play"]', { click: true });
  await page.until(() => window.sound && !window.sound.paused && document.querySelector('[data-widget="playing"] .now-card.is-roomy'));
  await page.run(() => { window.soundStops = 0; });
  await scrollPanel(true);
  await dragPanelGrip(page, 40);
  await visible(page, '#panel-tab-ask', { click: true });
  await visible(page, '#panel-tab-glance', { click: true });
  await pause(300);
  assert.deepEqual(await page.run(() => [window.sound.paused, window.soundStops, document.querySelector('.top-player .rail-pp').getAttribute('aria-label')]), [false, 0, 'Pause']);
});

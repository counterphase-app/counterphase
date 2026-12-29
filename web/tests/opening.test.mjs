/** First-launch opening animation: starfield, hyperspace reveal, skip, reduced motion, readiness hold and cleanup. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createStaticServer } from '../serve.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';

const skip = NO_BROWSER;

let server = null;
let browser = null;
let origin = '';

test.before(async () => {
  if (skip) return;
  server = createStaticServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await openBrowser();
});

test.after(async () => {
  if (browser) await browser.close();
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

async function openOpeningPage(t, options = {}) {
  const page = await browser.page(`${origin}/`, { isDark: false, reduceMotion: false, ...options });
  t.after(() => page.close());
  await page.run(async () => {
    await new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/src/places/start/opening.css';
      link.onload = resolve;
      link.onerror = () => reject(new Error('opening.css did not load'));
      document.head.appendChild(link);
    });
    window.__opening = await import('/src/places/start/opening.js');
  });
  return page;
}

test('opening animation plays end-to-end, covers once, restores focus, and leaves nothing behind', { skip }, async (t) => {
  const page = await openOpeningPage(t, { width: 1440, height: 900, isDark: false, reduceMotion: false });

  const result = await page.run(async () => {
    const opener = document.createElement('button');
    opener.id = 'opening-opener';
    opener.textContent = 'Start';
    document.body.appendChild(opener);
    opener.focus();

    let coveredCount = 0;
    let seenDuring = null;
    const startedAt = performance.now();

    await window.__opening.playOpening({
      onCovered() {
        coveredCount += 1;
        const overlay = document.querySelector('.opening');
        const canvas = overlay?.querySelector('canvas');
        const skipBtn = overlay?.querySelector('.opening-skip');
        const stage = overlay?.querySelector('[role="img"]');
        const bg = overlay ? getComputedStyle(overlay).backgroundColor : '';
        seenDuring = {
          hasOverlay: Boolean(overlay),
          hasCanvas: Boolean(canvas),
          canvasAriaHidden: canvas?.getAttribute('aria-hidden'),
          canvasDprCapped: canvas ? canvas.width <= Math.ceil(window.innerWidth * 2) + 2 : false,
          stageLabel: stage?.getAttribute('aria-label'),
          roleImgCount: overlay ? overlay.querySelectorAll('[role="img"]').length : 0,
          skipText: skipBtn?.textContent,
          skipVisible: Boolean(skipBtn && skipBtn.getClientRects().length),
          bg,
        };
      },
    });

    const elapsedMs = performance.now() - startedAt;
    const leftover = Boolean(document.querySelector('.opening'));
    const focusRestored = document.activeElement === opener;
    opener.remove();
    return { coveredCount, seenDuring, elapsedMs, leftover, focusRestored };
  });

  assert.equal(result.coveredCount, 1);
  assert.equal(result.seenDuring.hasOverlay, true);
  assert.equal(result.seenDuring.hasCanvas, true);
  assert.equal(result.seenDuring.canvasAriaHidden, 'true');
  assert.equal(result.seenDuring.canvasDprCapped, true);
  assert.equal(result.seenDuring.stageLabel, 'Counterphase');
  assert.equal(result.seenDuring.roleImgCount, 1);
  assert.equal(result.seenDuring.skipText, 'Skip');
  assert.equal(result.seenDuring.skipVisible, true);
  assert.equal(result.seenDuring.bg, 'rgb(5, 5, 10)', 'near-black background even in light mode');
  assert.ok(result.elapsedMs >= 3400 && result.elapsedMs < 5500, `expected ~4s duration, got ${result.elapsedMs}ms`);
  assert.equal(result.leftover, false);
  assert.equal(result.focusRestored, true);
  assert.deepEqual(page.problems, []);
});

test('Escape skips to the fade at once and restores focus to body when the prior element is gone', { skip }, async (t) => {
  const page = await openOpeningPage(t, { width: 1280, height: 800, reduceMotion: false });

  await page.run(() => {
    const temp = document.createElement('button');
    temp.textContent = 'Finish setup';
    document.body.appendChild(temp);
    temp.focus();
    window.__skipState = { covered: 0, done: false, elapsed: 0 };
    const startedAt = performance.now();
    window.__opening
      .playOpening({
        onCovered() {
          window.__skipState.covered += 1;
          temp.remove();
        },
      })
      .then(() => {
        window.__skipState.done = true;
        window.__skipState.elapsed = performance.now() - startedAt;
        window.__skipState.activeTag = document.activeElement?.tagName;
      });
  });

  await page.until(() => document.querySelector('.opening'));
  await page.press('Escape');
  await page.until(() => window.__skipState.done);

  const state = await page.run(() => ({ ...window.__skipState, leftover: Boolean(document.querySelector('.opening')) }));
  assert.equal(state.covered, 1);
  assert.equal(state.leftover, false);
  assert.ok(state.elapsed < 1500, `expected quick skip fade, got ${state.elapsed}ms`);
  assert.equal(state.activeTag, 'BODY');
  assert.deepEqual(page.problems, []);
});

test('reduced motion draws no canvas, holds the logo briefly, and calls onCovered once', { skip }, async (t) => {
  const page = await openOpeningPage(t, { width: 1440, height: 900, reduceMotion: true });

  const result = await page.run(async () => {
    let covered = 0;
    let during = null;
    const startedAt = performance.now();
    await window.__opening.playOpening({
      onCovered() {
        covered += 1;
        const overlay = document.querySelector('.opening');
        during = {
          hasCanvas: Boolean(overlay?.querySelector('canvas')),
          hasLogo: Boolean(overlay?.querySelector('.brand-mark')),
          name: overlay?.querySelector('.opening-name')?.textContent,
          bg: overlay ? getComputedStyle(overlay).backgroundColor : '',
        };
      },
    });
    return {
      covered,
      during,
      elapsed: performance.now() - startedAt,
      leftover: Boolean(document.querySelector('.opening')),
    };
  });

  assert.equal(result.covered, 1);
  assert.equal(result.during.hasCanvas, false);
  assert.equal(result.during.hasLogo, true);
  assert.equal(result.during.name, 'Counterphase');
  assert.equal(result.during.bg, 'rgb(5, 5, 10)');
  assert.ok(result.elapsed >= 850 && result.elapsed < 2200, `expected ~1.35s reduced motion, got ${result.elapsed}ms`);
  assert.equal(result.leftover, false);
  assert.deepEqual(page.problems, []);
});

test('isReady returning false holds at the logo and then gives up after the cap', { skip }, async (t) => {
  const page = await openOpeningPage(t, { width: 1024, height: 768, reduceMotion: true });

  const result = await page.run(async () => {
    let checks = 0;
    const startedAt = performance.now();
    await window.__opening.playOpening({
      isReady() {
        checks += 1;
        return false;
      },
    });
    return {
      checks,
      elapsed: performance.now() - startedAt,
      leftover: Boolean(document.querySelector('.opening')),
    };
  });

  assert.ok(result.checks >= 2, 'polls isReady while holding');
  // 900ms reduced hold + 2500ms cap + 450ms fade = ~3850ms.
  assert.ok(result.elapsed >= 3300 && result.elapsed < 5000, `expected hold cap around 3.85s, got ${result.elapsed}ms`);
  assert.equal(result.leftover, false);
  assert.deepEqual(page.problems, []);
});

test('isReady false in full motion holds past the reveal and finishes once ready turns true', { skip }, async (t) => {
  const page = await openOpeningPage(t, { width: 1280, height: 720, reduceMotion: false });

  const result = await page.run(async () => {
    let ready = false;
    setTimeout(() => { ready = true; }, 4200);
    const startedAt = performance.now();
    await window.__opening.playOpening({ isReady: () => ready });
    return { elapsed: performance.now() - startedAt, leftover: Boolean(document.querySelector('.opening')) };
  });

  assert.ok(result.elapsed >= 4200 && result.elapsed < 5600, `expected wait until ready at 4.2s + fade, got ${result.elapsed}ms`);
  assert.equal(result.leftover, false);
  assert.deepEqual(page.problems, []);
});

test('handles resize, throwing callbacks, and deterministic random without blocking', { skip }, async (t) => {
  const page = await openOpeningPage(t, { width: 390, height: 844, isPhone: true, reduceMotion: false });

  // Throwing onCovered must tear down immediately and never reject or leave the overlay behind.
  const thrown = await page.run(async () => {
    await window.__opening.playOpening({
      onCovered() {
        throw new Error('boom');
      },
    });
    return { leftover: Boolean(document.querySelector('.opening')) };
  });
  assert.equal(thrown.leftover, false);

  // Two runs with the same seeded random draw identical initial frames.
  const samePixels = await page.run(async () => {
    function captureFirstFrame() {
      let seed = 12345;
      const seeded = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      let dataUrl = '';
      const promise = window.__opening.playOpening({
        random: seeded,
        onCovered() {
          const canvas = document.querySelector('.opening canvas');
          dataUrl = canvas ? canvas.toDataURL('image/png') : '';
          throw new Error('stop after frame 0');
        },
      });
      return promise.then(() => dataUrl);
    }
    const first = await captureFirstFrame();
    const second = await captureFirstFrame();
    return Boolean(first) && first === second;
  });
  assert.equal(samePixels, true);

  // Resize while active and click Skip button to finish cleanly.
  await page.run(() => {
    window.__resizeDone = false;
    window.__opening.playOpening().then(() => { window.__resizeDone = true; });
  });
  await page.until(() => document.querySelector('.opening canvas'));
  await page.resize(320, 568, true);
  const resized = await page.run(() => {
    const canvas = document.querySelector('.opening canvas');
    return canvas ? { width: canvas.width, height: canvas.height } : null;
  });
  assert.ok(resized && resized.width >= 320 && resized.height >= 568);
  await page.click('.opening-skip');
  await page.until(() => window.__resizeDone);
  assert.equal(await page.run(() => Boolean(document.querySelector('.opening'))), false);
  assert.deepEqual(page.problems, []);
});

test('finishing setup with prefers-reduced-motion skips the full-screen intro completely', { skip }, async (t) => {
  const page = await openOpeningPage(t, { width: 1440, height: 900, reduceMotion: true });
  const result = await page.run(async () => {
    const { startActions } = await import('/src/places/start/actions.js');
    let finished = 0;
    let sawOverlay = false;
    const observer = new MutationObserver(() => {
      if (document.querySelector('.opening')) sawOverlay = true;
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const store = {
      beginStart: async () => true,
      finishStart: () => { finished += 1; },
      getState: () => ({ start: { isAgain: false, isOpen: false }, items: [] }),
    };
    await startActions['start-begin']({ store, hooks: {} });
    await new Promise((resolve) => setTimeout(resolve, 100));
    observer.disconnect();
    return { finished, sawOverlay, hasOverlay: Boolean(document.querySelector('.opening')) };
  });
  assert.deepEqual(result, { finished: 1, sawOverlay: false, hasOverlay: false });
  assert.deepEqual(page.problems, []);
});

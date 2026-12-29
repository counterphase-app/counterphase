/**
 * Top-bar layout rules and compact audio player on the shipped server:
 * - Fixed gaps between every top-bar control; place tabs (.nav) are never cut, wrapped or pushed.
 * - Yield order: player title shrinks first -> Find collapses to its icon -> Sorting pill collapses to icon
 *   -> player yields secondary controls, and at narrow widths reduces to cover + pause.
 * - Pill shows cover, single-line title using available room, elapsed & remaining time, −15, pause, +30.
 * - Clicking the pill opens the full player popover with chapters, transcript (when declared) and queue.
 * - Verified at 1280, 1440, 1728 (plus 1080 narrow) with panel open & closed, with Sorting + Update notice,
 *   and in light & dark themes. No two top-bar elements overlap or touch, and nothing is clipped.
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { CHROME, openBrowser } from './browser.mjs';
import { BROWSER_FLAGS } from './design-pairs.mjs';
import { LONG_STORIES, MAILS, startParityWorld } from './production-parity-fixture.mjs';

const SHOTS = process.env.TOP_PLAYER_SHOTS || '';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SILENT_MEDIA = `
(() => {
  Object.defineProperties(HTMLMediaElement.prototype, {
    src: { set(v) { this.__src = v || ''; }, get() { return this.__src || ''; } },
    readyState: { get() { return 4; } },
    duration: { get() { return 960; } },
    currentTime: {
      get() { return this.__at || 0; },
      set(v) {
        this.__at = Number(v) || 0;
        this.dispatchEvent(new Event('timeupdate'));
        this.dispatchEvent(new Event('seeked'));
      },
    },
    paused: { get() { return !this.__on; } },
    ended: { get() { return false; } },
    load: { value() { this.__on = false; } },
    play: {
      value() {
        this.__on = true;
        window.__lastAudio = this;
        queueMicrotask(() => {
          this.dispatchEvent(new Event('playing'));
          this.dispatchEvent(new Event('timeupdate'));
        });
        return Promise.resolve();
      },
    },
    pause: {
      value() {
        this.__on = false;
        this.dispatchEvent(new Event('pause'));
      },
    },
  });
})();
`;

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

const shows = (page, selector) => page.run((css) => [...document.querySelectorAll(css)].some((node) => node.getClientRects().length), selector);

async function measureHeader(page) {
  return page.run(() => {
    const isVis = (el) => Boolean(el && el.getClientRects().length && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden');
    const rect = (el) => {
      if (!isVis(el)) return null;
      const r = el.getBoundingClientRect();
      return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
    };
    const hd = document.querySelector('.route-design-header .hd');
    const brand = hd?.querySelector(':scope > .brand');
    const nav = hd?.querySelector(':scope > .nav');
    const navButtons = [...(nav?.querySelectorAll('button') || [])];
    const row = hd?.querySelector(':scope > .row');
    const rowChildren = [...(row?.children || [])].filter(isVis).map((el) => ({
      cls: el.className,
      ...rect(el),
      clipped: !el.classList.contains('top-player') && !el.classList.contains('sp-pill') && el.scrollWidth > el.clientWidth + 2,
    }));
    const player = hd?.querySelector('.rail-play.top-player');
    const cover = player?.querySelector('.top-player-open .lgo');
    const title = player?.querySelector('.top-player-title');
    const time = player?.querySelector('.top-player-time');
    const left = player?.querySelector('.top-player-left');
    const skips = [...(player?.querySelectorAll('.top-player-skip') || [])].filter(isVis).map((b) => ({ delta: b.dataset.delta, ...rect(b) }));
    const pp = player?.querySelector('.rail-pp');
    const find = hd?.querySelector('.find');
    const findKb = find?.querySelector('.kb');
    const toggle = hd?.querySelector('.panel-toggle');
    const gear = hd?.querySelector('.hd-settings');
    return {
      viewport: innerWidth,
      hd: rect(hd),
      brand: brand ? { ...rect(brand), clipped: brand.scrollWidth > brand.clientWidth + 2 } : null,
      nav: rect(nav),
      navButtons: navButtons.map((b) => ({ text: b.textContent.trim(), ...rect(b), clipped: b.scrollWidth > b.clientWidth + 2 })),
      row: rect(row),
      rowChildren,
      find: rect(find),
      findKb: rect(findKb),
      player: rect(player),
      cover: rect(cover),
      title: isVis(title) ? { ...rect(title), scrollWidth: title.scrollWidth, clientWidth: title.clientWidth, text: title.textContent } : null,
      time: isVis(time) ? { ...rect(time), text: time.textContent } : null,
      left: isVis(left) ? { ...rect(left), text: left.textContent } : null,
      skips,
      pp: rect(pp),
      toggle: rect(toggle),
      gear: rect(gear),
    };
  });
}

function assertNoCollisions(m, label, { expectFullPlayer = false, expectCoverPauseOnly = false } = {}) {
  assert.ok(m.hd && m.brand && m.nav && m.row && m.player && m.cover && m.pp && m.find && m.toggle && m.gear, `${label}: all top-bar controls present`);
  assert.equal(m.navButtons.length, 4, `${label}: all 4 nav items present`);
  assert.equal(m.brand.clipped, false, `${label}: brand not clipped`);
  // Place tabs stay on one line, never cut, wrapped, or pushed.
  const firstTop = m.navButtons[0].top;
  for (const btn of m.navButtons) {
    assert.ok(Math.abs(btn.top - firstTop) <= 2, `${label}: nav item "${btn.text}" wrapped (${btn.top} vs ${firstTop})`);
    assert.ok(btn.height <= 46, `${label}: nav item "${btn.text}" wrapped internally (height ${btn.height})`);
    assert.equal(btn.clipped, false, `${label}: nav item "${btn.text}" clipped`);
  }
  assert.ok(m.nav.height <= 54, `${label}: nav bar single line (height ${m.nav.height})`);
  assert.ok(m.hd.height <= 74, `${label}: header single line (height ${m.hd.height})`);

  // Positive gaps between brand -> nav -> first right-side control, and between EVERY pair in .hd > .row.
  assert.ok(m.brand.left >= 0, `${label}: brand inside left edge`);
  assert.ok(m.nav.left - m.brand.right >= 8, `${label}: gap between brand (${m.brand.right}) and nav (${m.nav.left})`);
  assert.ok(m.rowChildren.length >= 4, `${label}: expected right-bar children`);
  const firstRight = m.rowChildren[0];
  assert.ok(firstRight.left - m.nav.right >= 8, `${label}: nav (${m.nav.right}) touches/overlaps first right tool (${firstRight.left})`);
  for (let i = 1; i < m.rowChildren.length; i += 1) {
    const prev = m.rowChildren[i - 1];
    const curr = m.rowChildren[i];
    const gap = curr.left - prev.right;
    assert.ok(gap >= 8, `${label}: "${prev.cls}" (${prev.right}) touches/overlaps "${curr.cls}" (${curr.left}), gap=${gap}`);
    assert.ok(Math.abs(curr.top + curr.height / 2 - (prev.top + prev.height / 2)) <= 4, `${label}: vertical alignment between "${prev.cls}" and "${curr.cls}"`);
  }
  for (const child of m.rowChildren) {
    assert.ok(child.right <= m.viewport, `${label}: "${child.cls}" overflows viewport (${child.right} > ${m.viewport})`);
    assert.equal(child.clipped, false, `${label}: "${child.cls}" clipped`);
  }
  if (m.findKb) {
    assert.ok(m.findKb.right <= m.find.right, `${label}: ⌘K badge stays inside Find field`);
    assert.ok(m.player.left - m.findKb.right >= 8, `${label}: ⌘K badge (${m.findKb.right}) does not touch player (${m.player.left})`);
  }

  // Player internal geometry.
  assert.ok(m.cover.left >= m.player.left && m.pp.right <= m.player.right + 1, `${label}: cover and play/pause inside pill`);
  if (expectFullPlayer) {
    assert.ok(m.title && m.title.width >= 60 && m.title.height <= 22, `${label}: single-line title uses room (${JSON.stringify(m.title)})`);
    assert.ok(m.time && m.left, `${label}: elapsed (${m.time?.text}) and remaining (${m.left?.text}) both visible`);
    assert.equal(m.skips.length, 2, `${label}: -15 and +30 skip buttons visible`);
    assert.ok(m.time.right <= m.left.left && m.left.right <= m.skips[0].left + 2, `${label}: times do not overlap skip controls`);
    assert.ok(m.skips[0].right <= m.pp.left + 1 && m.pp.right <= m.skips[1].left + 1 && m.skips[1].right <= m.player.right + 1, `${label}: skip/pause order fits cleanly`);
  }
  if (expectCoverPauseOnly) {
    assert.equal(m.title, null, `${label}: title hidden at narrow width`);
    assert.equal(m.time, null, `${label}: elapsed time hidden at narrow width`);
    assert.equal(m.skips.length, 0, `${label}: skip buttons hidden at narrow width`);
    assert.ok(m.player.width <= 90, `${label}: narrow pill reduced to cover + pause (${m.player.width}px)`);
  }
}

async function shot(page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await pause(200);
  await page.picture(path.join(SHOTS, `${name}.png`));
}

async function chooseTheme(page, label, themeId) {
  for (let attempt = 0; attempt < 3 && await page.run(() => document.documentElement.dataset.theme) !== themeId; attempt += 1) {
    await visible(page, '.hd [data-menu="phone-places"]', { click: true });
    await visible(page, '.route-design-profile [role="menuitemradio"]', { click: true, text: label });
    await page.press('Escape');
    // Blur so screenshots reflect resting visual state without leftover keyboard focus rings.
    await page.run(() => document.activeElement?.blur?.());
    await pause(200);
  }
  assert.equal(await page.run(() => document.documentElement.dataset.theme), themeId, `theme switched to ${label} (${themeId})`);
}

/** Inject synthetic Sorting status pill + Update notice pill into .hd > .row to test crowded yield rules. */
async function setCrowdedPills(page, { sorting = false, update = false }) {
  await page.run((wantSorting, wantUpdate) => {
    const row = document.querySelector('.route-design-header .hd > .row');
    if (!row) return;
    row.querySelector('.sp-pill[data-test-synthetic]')?.remove();
    row.querySelector('.upd-wrap[data-test-synthetic]')?.remove();
    const find = row.querySelector('.find');
    if (wantUpdate) {
      const wrap = document.createElement('span');
      wrap.className = 'upd-wrap';
      wrap.dataset.testSynthetic = 'true';
      wrap.innerHTML = '<button type="button" class="upd-pill"><span class="upd-dot" aria-hidden="true"></span><span>Update 0.9.4</span></button>';
      row.insertBefore(wrap, find);
    }
    if (wantSorting) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'pill sp-pill t-work';
      pill.dataset.testSynthetic = 'true';
      pill.innerHTML = '<span class="sp1" aria-hidden="true"></span><span class="lb">Sorting · 12 of 40</span>';
      row.insertBefore(pill, row.firstChild);
    }
  }, sorting, update);
  await pause(100);
}

test('top bar keeps fixed gaps, un-clipped nav, full player controls, popover queue/chapters, and deterministic yield at 1280, 1440, 1728 and 1080', { skip: !CHROME, timeout: 180_000 }, async (t) => {
  const server = await startParityWorld(t, { mails: MAILS, stories: LONG_STORIES });
  await server.call('brief/choices', { gettingStartedHidden: true });
  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());

  const page = await browser.page(null, {
    width: 1440,
    height: 900,
    isDark: false,
    before: `${SILENT_MEDIA}
      if (location.origin === ${JSON.stringify(server.origin)}) {
        sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});
        localStorage.setItem('counterphase.web.view.v1', JSON.stringify({ mailLookedAt: Date.now() - 4 * 3600_000 }));
      }`,
  });
  try {
    await page.goTo(`${server.origin}/feed`);
    await visible(page, '.route-design-header .hd');
    await chooseTheme(page, 'Paper', 'light');
    await visible(page, '.route-design-header .nav .mail-new-count');

    // Start playing a podcast episode and set position to 2:15 (remaining -13:45).
    await visible(page, '.lp [data-feed-type="podcast"] [data-action="select-item"]', { click: true });
    await visible(page, '.detail-col [data-action="pod-play"]', { click: true });
    await page.until(() => window.__lastAudio && !window.__lastAudio.paused);
    await page.run(() => { window.__lastAudio.currentTime = 135; });
    await visible(page, '.route-design-header .hd .rail-play.top-player');
    await page.until(() => document.querySelector('.route-design-header .hd .top-player-time')?.textContent === '2:15');
    await page.until(() => document.querySelector('.route-design-header .hd .top-player-left')?.textContent === '-13:45');

    // Verify top-bar skip −15 / +30 buttons seek playback directly and update both times.
    await visible(page, '.route-design-header .hd .top-player [data-action="pod-skip"][data-delta="-15"]', { click: true });
    await page.until(() => document.querySelector('.route-design-header .hd .top-player-time')?.textContent === '2:00');
    await page.until(() => document.querySelector('.route-design-header .hd .top-player-left')?.textContent === '-14:00');
    await visible(page, '.route-design-header .hd .top-player [data-action="pod-skip"][data-delta="30"]', { click: true });
    await page.until(() => document.querySelector('.route-design-header .hd .top-player-time')?.textContent === '2:30');
    await page.until(() => document.querySelector('.route-design-header .hd .top-player-left')?.textContent === '-13:30');

    // Side panel tabs (Tracking, Ask, Context) have NO audio strip and ZERO top-bar layout shift.
    const onGlance = await measureHeader(page);
    assertNoCollisions(onGlance, '1440 light Glance', { expectFullPlayer: true });
    for (const [tab, sel] of [['tracking', '.is-tracking'], ['ask', '.is-ask'], ['summary', '.is-summary']]) {
      await visible(page, `[data-part="panel"] [role="tab"][data-tab="${tab}"]`, { click: true });
      await visible(page, `[data-part="panel"] ${sel}`);
      assert.equal(await shows(page, '[data-part="panel"] .now-strip'), false, `strip absent from ${tab}`);
      const m = await measureHeader(page);
      assert.deepEqual(m.player, onGlance.player, `zero player shift Glance -> ${tab}`);
      assert.deepEqual(m.nav, onGlance.nav, `zero nav shift Glance -> ${tab}`);
    }

    // Popover opened from top-bar pill has artwork, chapters, and queue.
    await visible(page, '.route-design-header .hd .top-player-open', { click: true });
    await visible(page, '.pop.player-pill-pop [data-do="chapters"]', { click: true });
    await visible(page, '.pop.player-pill-pop .pill-chapter-list .cue-row');
    await visible(page, '.pop.player-pill-pop [data-do="queue"]', { click: true });
    await visible(page, '.pop.player-pill-pop .pill-queue-list');
    await shot(page, 'popover-1440-light');
    await page.press('Escape');
    // Blur so screenshots reflect resting visual state without leftover keyboard focus rings.
    await page.run(() => document.activeElement?.blur?.());

    // Check 1280, 1440, 1728 wide — panel open AND closed — plain AND with Sorting + Update notice.
    const WIDTHS = [
      { width: 1280, height: 800 },
      { width: 1440, height: 900 },
      { width: 1728, height: 1000 },
    ];
    for (const { width, height } of WIDTHS) {
      await page.resize(width, height);
      await setCrowdedPills(page, { sorting: false, update: false });
      // Panel open
      const mOpen = await measureHeader(page);
      assertNoCollisions(mOpen, `${width} panel-open player`, { expectFullPlayer: true });
      if (width === 1280) await shot(page, 'topbar-1280-light-open');
      if (width === 1440) await shot(page, 'topbar-1440-light-open');
      if (width === 1728) await shot(page, 'topbar-1728-light-open');

      // With Sorting status + Update notice ALSO in the top bar (panel open)
      await setCrowdedPills(page, { sorting: true, update: true });
      const mCrowded = await measureHeader(page);
      assertNoCollisions(mCrowded, `${width} panel-open crowded`, { expectFullPlayer: width >= 1440 });
      await shot(page, `topbar-${width}-light-crowded`);

      // Close panel -> verify zero shift & zero collisions
      await setCrowdedPills(page, { sorting: false, update: false });
      await visible(page, '[data-part="panel"] [aria-label="Close the side panel"]', { click: true });
      await page.until(() => document.querySelector('.app-root')?.dataset.panel === 'closed');
      const mClosed = await measureHeader(page);
      assertNoCollisions(mClosed, `${width} panel-closed player`, { expectFullPlayer: true });
      assert.deepEqual(mClosed.player, mOpen.player, `${width}: zero player shift on closing panel`);
      assert.deepEqual(mClosed.nav, mOpen.nav, `${width}: zero nav shift on closing panel`);
      if (width === 1280) await shot(page, 'topbar-1280-light-closed');

      // Reopen panel for next width
      await visible(page, '.route-design-header .hd .panel-toggle', { click: true });
      await page.until(() => document.querySelector('.app-root')?.dataset.panel === 'open');
    }

    // Narrow desktop (1080 wide): pill reduces cleanly to cover + pause with zero collisions (even with Sorting + Update).
    await page.resize(1080, 800);
    await setCrowdedPills(page, { sorting: false, update: false });
    assertNoCollisions(await measureHeader(page), '1080 narrow player', { expectCoverPauseOnly: true });
    await setCrowdedPills(page, { sorting: true, update: true });
    assertNoCollisions(await measureHeader(page), '1080 narrow crowded', { expectCoverPauseOnly: true });
    await shot(page, 'topbar-1080-light-narrow');
    await setCrowdedPills(page, { sorting: false, update: false });

    // Dark theme verification at 1280 and 1440 (plain and crowded).
    await page.resize(1440, 900);
    await chooseTheme(page, 'Ink', 'black');
    assertNoCollisions(await measureHeader(page), '1440 dark player', { expectFullPlayer: true });
    await shot(page, 'topbar-1440-dark');
    await page.resize(1280, 800);
    assertNoCollisions(await measureHeader(page), '1280 dark player', { expectFullPlayer: true });
    await shot(page, 'topbar-1280-dark');
    await setCrowdedPills(page, { sorting: true, update: true });
    assertNoCollisions(await measureHeader(page), '1280 dark crowded');
    await shot(page, 'topbar-1280-dark-crowded');
    await setCrowdedPills(page, { sorting: false, update: false });

    // Play/pause from top bar toggles playback without opening a closed panel.
    if (await page.run(() => document.querySelector('.app-root')?.dataset.panel === 'open')) {
      await visible(page, '[data-part="panel"] [aria-label="Close the side panel"]', { click: true });
      await page.until(() => document.querySelector('.app-root')?.dataset.panel === 'closed');
    }
    await visible(page, '.route-design-header .hd .top-player [data-action="pod-play"][aria-label="Pause"]', { click: true });
    await page.until(() => window.__lastAudio.paused);
    assert.equal(await page.run(() => document.querySelector('.app-root')?.dataset.panel), 'closed');
    await visible(page, '.route-design-header .hd .top-player [data-action="pod-play"][aria-label="Play"]', { click: true });
    await page.until(() => !window.__lastAudio.paused);

    // Visible across every place (Brief, Mail, Agenda, and non-designed Settings).
    await page.resize(1440, 900);
    for (const section of ['today', 'mail', 'event']) {
      await visible(page, `.route-design-header .nav [data-action="nav"][data-section="${section}"]`, { click: true });
      await visible(page, '.route-design-header .hd .rail-play.top-player');
      assertNoCollisions(await measureHeader(page), `1440 dark ${section}`, { expectFullPlayer: true });
    }
    await visible(page, '.route-design-header .hd .hd-settings', { click: true });
    await visible(page, '.route-design-profile [role="menuitem"]', { click: true, text: 'Settings' });
    await visible(page, 'header.menu .rail-play.top-player');

    assert.deepEqual(page.problems.filter((p) => !/pics\.example|favicon/.test(p)), [], 'no console/runtime errors');
  } finally {
    await page.close();
  }
});

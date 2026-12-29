// Playback on the side, with a synthetic episode that really plays offline (see audio-host.mjs).
// Where the panel fits beside the page (from 1020 px): starting playback opens Glance with the Now playing card and no
// bar over the page; with the panel closed the rail carries what plays; Context and Ask show a strip at their top.
// Narrower windows and phones keep the bar. Focus, the open item and scroll positions stay when the panel opens by itself.
// With PLAYER_SHOTS=<folder>, every state is pictured in Mist and Paper at 1440×900, 1100×800 and 390×844.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { hasOpenssl, startAudioHost, withAudio } from './audio-host.mjs';
import { CHROME, openBrowser } from './browser.mjs';
import { BROWSER_FLAGS } from './design-pairs.mjs';
import { startParityWorld } from './production-parity-fixture.mjs';

const THEME_IDS = { Mist: 'paper', Ink: 'black', Paper: 'light' };
const SHOTS = process.env.PLAYER_SHOTS || '';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// Counts the page's media elements so the test can ask the real element whether it plays. Nothing is simulated.
const WATCH_MEDIA = `{
  const Real = window.Audio;
  window.__media = [];
  window.Audio = function Audio(...args) { const media = new Real(...args); window.__media.push(media); return media; };
  window.Audio.prototype = Real.prototype;
}`;
const BAR = '.route-design-player .pb';
const CARD = '.route-design-glance .now-card';
// With the panel closed there is no rail (design of 21 December): what plays waits in the top bar.
const RAIL = '.route-design-header .hd .rail-play';
const STRIP = '[data-part="panel"] .now-strip';

async function visible(page, selector, { click = false, text = '', timeout = 8000 } = {}) {
  const deadline = Date.now() + timeout;
  do {
    const found = await page.run((css, words, press) => {
      const node = [...document.querySelectorAll(css)].find(one => one.getClientRects().length
        && getComputedStyle(one).visibility === 'visible' && (!words || one.textContent.includes(words)));
      if (node && press) node.click();
      return Boolean(node);
    }, selector, text, click);
    if (found) return;
    await pause(80);
  } while (Date.now() < deadline);
  throw new Error(`Missing visible ${selector}${text ? ` with "${text}"` : ''}`);
}
const shows = (page, selector) => page.run(css => [...document.querySelectorAll(css)].some(node => node.getClientRects().length), selector);
const panelOpen = page => page.run(() => document.querySelector('.app-root').dataset.panel === 'open' || Boolean(document.querySelector('.route-design-glance')));
const media = page => page.run(() => { const one = window.__media.find(item => item.src); return one ? { paused: one.paused, at: one.currentTime } : null; });
async function until(page, check, label, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (check(await media(page))) return; await pause(100); }
  throw new Error(`Waited too long: ${label} (${JSON.stringify(await media(page))})`);
}
const playing = page => until(page, state => state && !state.paused && state.at > 0.2, 'playing');
const paused = page => until(page, state => state?.paused, 'paused');

/** Pause and play again from the control the page shows now; playback must go on from where it was. */
async function pauseAndResume(page, container, label) {
  await visible(page, `${container} [data-action="pod-play"][aria-label="Pause"]`, { click: true });
  await paused(page);
  const { at } = await media(page);
  await visible(page, `${container} [data-action="pod-play"][aria-label="Play"]`, { click: true });
  await until(page, state => state && !state.paused && state.at >= at, `${label}: playing again`);
}

async function go(page, section) {
  await page.run(() => [...document.querySelectorAll('[data-action="close-detail"]')].find(node => node.getClientRects().length)?.click());
  await visible(page, `[data-action="nav"][data-section="${section}"]`, { click: true });
  await pause(500);
}

async function openGlance(page, phone) {
  if (phone) {
    await visible(page, '.route-design-tabs [data-action="toggle-panel"]', { click: true });
    await visible(page, '[role="menuitem"]', { click: true, text: 'Glance' });
  } else {
    await visible(page, '.hd .panel-toggle', { click: true });
    await visible(page, '.ask .ah [data-tab="glance"], [role="tab"][data-tab="glance"]', { click: true });
  }
  await visible(page, CARD);
}
const closePanel = page => visible(page, '[data-part="panel"] [aria-label="Close the side panel"]', { click: true });

async function chooseTheme(page, theme) {
  await pause(1200);
  for (let attempt = 0; attempt < 3 && await page.run(() => document.documentElement.dataset.theme) !== THEME_IDS[theme]; attempt += 1) {
    await visible(page, '.hd [data-menu="phone-places"]', { click: true });
    await visible(page, '.route-design-profile [role="menuitemradio"]', { click: true, text: theme });
    await page.press('Escape');
    await pause(500);
  }
  assert.equal(await page.run(() => document.documentElement.dataset.theme), THEME_IDS[theme]);
}

/** A picture of the state, only when asked for (PLAYER_SHOTS). */
async function picture(page, name, width, height, theme) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await pause(400);
  await page.picture(path.join(SHOTS, `${name}-${width}x${height}-${theme.toLowerCase()}.png`));
}

async function openWorld(t, browser, width, height, theme) {
  const server = await startParityWorld(t, {});
  await server.call('brief/choices', { gettingStartedHidden: true });
  const page = await browser.page(null, { width, height, isDark: theme === 'Ink', before: `${WATCH_MEDIA}
    if (location.origin !== ${JSON.stringify(server.origin)}) throw Error('Unexpected origin');
    sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});` });
  await page.goTo(`${server.origin}/feed`);
  await visible(page, '.route-design.app', { timeout: 15000 });
  await chooseTheme(page, theme);
  if (await page.run(() => Boolean(document.querySelector('.route-design-glance')))) await closePanel(page);
  return { server, page };
}

/** Where the person is: what has the focus, what is open, and how far each column is scrolled. */
const whereNow = page => page.run(() => {
  const active = document.activeElement;
  const scrolled = [...document.querySelectorAll('[data-part="list"] .sc, [data-part="list"] .feed-col, .detail-col')]
    .filter(node => node.scrollHeight > node.clientHeight).map(node => Math.round(node.scrollTop));
  return {
    focus: active ? `${active.closest('[data-part]')?.dataset.part}:${active.dataset.action || active.tagName}` : '',
    selected: document.querySelector('.lp [data-feed-type].on [data-action="select-item"]')?.dataset.id
      || document.querySelector('.lp .on [data-id]')?.dataset.id || '',
    scrolled,
  };
});

/** Where the columns stand: the rail's player must not move them. */
const layoutNow = page => page.run(() => ['[data-part="list"] > *', '.detail-col', '.route-design-rail'].map(css => {
  const box = document.querySelector(css)?.getBoundingClientRect();
  return box ? [css, Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)].join(' ') : `${css} none`;
}));

async function startFromFeed(page) {
  await visible(page, '.lp [data-feed-type="podcast"] [data-action="select-item"]', { click: true });
  await visible(page, '.detail-col [data-action="pod-play"]');
  // The list a little down, so that a jump would show.
  await page.run(() => { for (const list of document.querySelectorAll('[data-part="list"] .sc, [data-part="list"] .feed-col')) list.scrollTop = Math.min(60, list.scrollHeight - list.clientHeight); });
  // Started from the keyboard, so that the focus is where the person is.
  await page.run(() => [...document.querySelectorAll('.detail-col [data-action="pod-play"]')].find(node => node.getClientRects().length).focus());
  const before = { ...await whereNow(page), layout: await layoutNow(page) };
  await page.press('Enter');
  await playing(page);
  return before;
}

async function savesNote(server, page, when, words, label) {
  await page.run(text => { document.querySelector('.passage-note textarea').value = text; }, words);
  await visible(page, '.passage-note [type="submit"]', { click: true });
  await playing(page);
  const deadline = Date.now() + 8000;
  let note = '';
  while (Date.now() < deadline && !note.includes(words)) {
    note = (await server.call('items')).items.find(item => item.title === 'Listening to the tide')?.userNote || '';
    if (!note.includes(words)) await pause(150);
  }
  assert.match(note, new RegExp(`\\[${when}\\] ${words}`), `${label}: the note keeps its moment`);
}

const SIDE_RUNS = SHOTS ? [[1440, 900, 'Mist'], [1440, 900, 'Paper'], [1100, 800, 'Mist'], [1100, 800, 'Paper']] : [[1440, 900, 'Mist'], [1100, 800, 'Paper']];
const PHONE_RUNS = SHOTS ? [[390, 844, 'Mist'], [390, 844, 'Paper']] : [[390, 844, 'Ink']];

test('where the panel fits beside the page, what plays is on the side and never over it', { skip: !CHROME || !hasOpenssl(), timeout: 900000 }, async t => {
  const audio = await startAudioHost(t);
  const browser = await openBrowser({ flags: withAudio(BROWSER_FLAGS, audio) });
  t.after(() => browser.close());
  for (const [width, height, theme] of SIDE_RUNS) {
    const label = `${width} ${theme}`;
    const { server, page } = await openWorld(t, browser, width, height, theme);
    const shot = name => picture(page, name, width, height, theme);
    try {
      assert.equal(await panelOpen(page), false, `${label}: the panel starts closed`);

      // Feed, panel closed: starting opens Glance with the card, and nothing covers the page.
      const before = await startFromFeed(page);
      await visible(page, CARD);
      assert.equal(await shows(page, BAR), false, `${label}: no bar beside Glance`);
      const { layout, ...where } = before;
      assert.deepEqual(await whereNow(page), where, `${label}: focus, open item and scroll stay when the panel opens by itself`);
      const titleFits = await page.run(css => {
        const card = document.querySelector(css);
        const title = card.querySelector('.now-title b');
        const original = title.textContent;
        try {
          title.textContent = original.repeat(12);
          const edge = title.getBoundingClientRect().right;
          const play = card.querySelector('[data-action="pod-play"]').getBoundingClientRect().left;
          // Glance's card clamps the title to two lines (Test 7, D2), so a long one is cut by height there.
          return edge <= play && (title.scrollWidth > title.clientWidth || title.scrollHeight > title.clientHeight + 1);
        } finally {
          title.textContent = original;
        }
      }, CARD);
      assert.ok(titleFits, `${label}: a long episode title truncates before the play button`);
      await shot('feed-glance-opened-by-playback');
      // Halfway, so that the rail's ring shows.
      await page.run(css => {
        const scrubber = document.querySelector(`${css} .pod-scrubber`);
        scrubber.value = String(Number(scrubber.max) / 2);
        for (const type of ['input', 'change']) scrubber.dispatchEvent(new Event(type, { bubbles: true }));
      }, CARD);
      await until(page, state => state && state.at > 400, 'halfway');

      // Closed by the person: the rail carries it; no bar; play and pause from the rail; the panel stays closed.
      await closePanel(page);
      await visible(page, RAIL);
      assert.deepEqual(await layoutNow(page), layout, `${label}: the rail's player moves nothing on the page`);
      const ring = await page.run(css => parseFloat(document.querySelector(css).style.getPropertyValue('--p')), RAIL);
      assert.ok(ring > 45 && ring < 60, `${label}: the ring shows how far it is (${ring}%)`);
      assert.equal(await shows(page, BAR), false, `${label}: no bar with the panel closed`);
      assert.equal(await page.run(css => document.querySelector(`${css} .rail-art`).getAttribute('aria-label'), RAIL), 'Listening to the tide');
      assert.equal(await page.run(css => document.querySelector(`${css} .rail-art`).title, RAIL), 'Listening to the tide');
      await pauseAndResume(page, RAIL, `${label} rail`);
      assert.equal(await panelOpen(page), false, `${label}: the rail plays without opening the panel`);
      await shot('feed-panel-closed-rail');

      // The rail stays in the same place of the layout, also across places; playback goes on.
      for (const section of ['mail', 'today', 'event']) {
        await go(page, section);
        await visible(page, RAIL);
        assert.equal(await shows(page, BAR), false, `${label} ${section}: no bar`);
        assert.equal(await panelOpen(page), false, `${label} ${section}: closed by the person, the panel stays closed`);
        await playing(page);
        await shot(`${section === 'today' ? 'brief' : section === 'event' ? 'agenda' : section}-panel-closed-rail`);
      }
      await go(page, 'mail');
      await pauseAndResume(page, RAIL, `${label} Mail rail`);

      // Context and Ask keep only their own content (no audio strip); the top-bar player stays available and opens Glance via its popover.
      await go(page, 'feed');
      await visible(page, '.lp [data-feed-type="podcast"] [data-action="select-item"]', { click: true });
      await visible(page, '.hd .panel-toggle', { click: true });
      await visible(page, '.ask .ah [data-tab="summary"], [role="tab"][data-tab="summary"]', { click: true });
      assert.equal(await shows(page, STRIP), false, `${label}: no audio strip in Context`);
      assert.equal(await shows(page, BAR), false, `${label}: no bar beside Context`);
      assert.equal(await shows(page, CARD), false, `${label}: Context keeps its tab`);
      await visible(page, RAIL);
      await pauseAndResume(page, RAIL, `${label} Context top-bar player`);
      await shot('feed-context-top-player');
      if (await shows(page, '[data-part="panel"] [role="tab"][data-tab="ask"]')) {
        await visible(page, '[data-part="panel"] [role="tab"][data-tab="ask"]', { click: true });
        assert.equal(await shows(page, STRIP), false, `${label}: no audio strip in Ask`);
        assert.equal(await shows(page, BAR), false, `${label}: no bar beside Ask`);
        await visible(page, RAIL);
        await shot('feed-ask-top-player');
      }
      await visible(page, `${RAIL} .rail-art`, { click: true });
      await visible(page, '.pop.player-pill-pop [data-do="glance"]', { click: true });
      await visible(page, CARD);
      await pauseAndResume(page, CARD, `${label} Glance card`);

      // The card keeps what the bar had; a timed note opens right under it, at its width.
      for (const control of ['[data-delta="-15"]', '[data-delta="30"]', '[data-menu="speed"]', '[data-menu="sleep"]', '[data-action="add-item-note"]', '[data-action="pod-close"]', '.pod-scrubber']) {
        assert.ok(await shows(page, `${CARD} ${control}`), `${label}: the card has ${control}`);
      }
      const when = await page.run(css => document.querySelector(`${css} [data-pod-position]`).textContent, CARD);
      await visible(page, `${CARD} [data-action="add-item-note"]`, { click: true });
      await visible(page, '.passage-note textarea');
      assert.match(await page.run(() => document.querySelector('.passage-note').textContent), new RegExp(`Note at ${when}`));
      const fit = await page.run(css => {
        const card = document.querySelector(css).getBoundingClientRect();
        const note = document.querySelector('.passage-note').getBoundingClientRect();
        return { width: Math.round(note.width - card.width), left: Math.round(note.left - card.left), under: note.top >= card.bottom };
      }, CARD);
      assert.deepEqual(fit, { width: 0, left: 0, under: true }, `${label}: the note beside the card, at its width`);
      await shot('glance-card-note');
      await savesNote(server, page, when, 'Compare the tide tables', label);

      // Reload: the episode keeps its place, and Continue goes on from there; no bar after it.
      await visible(page, `${CARD} [data-action="pod-play"][aria-label="Pause"]`, { click: true });
      await paused(page);
      const { at } = await media(page);
      await pause(1500);
      await page.reload();
      await visible(page, '.route-design.app', { timeout: 15000 });
      if (await panelOpen(page)) await closePanel(page);
      await go(page, 'feed');
      await visible(page, '.lp [data-feed-type="podcast"] [data-action="select-item"]', { click: true });
      await visible(page, '.detail-col [data-action="pod-play"][aria-label="Continue"]', { click: true, timeout: 12000 });
      await until(page, state => state && !state.paused && state.at >= at - 2, `${label}: resumed after reload`);
      await visible(page, CARD);
      assert.equal(await shows(page, BAR), false, `${label}: no bar after reload`);

      // Stop from the card: the player goes; started again by the person, Glance opens again even after a close.
      await closePanel(page);
      await visible(page, RAIL);
      await openGlance(page, false);
      await visible(page, `${CARD} [data-action="pod-close"]`, { click: true });
      await page.run(() => new Promise(resolve => setTimeout(resolve, 300)));
      assert.equal(await shows(page, CARD), false, `${label}: Stop ends the card`);
      await closePanel(page);
      await visible(page, '.detail-col [data-action="pod-play"]', { click: true });
      await playing(page);
      await visible(page, CARD);
      assert.deepEqual(page.problems, [], `${label}: no page errors`);
    } finally { await page.close(); }
  }
});

test('on a phone and on a window too narrow for the panel beside the page, the bar stays', { skip: !CHROME || !hasOpenssl(), timeout: 600000 }, async t => {
  const audio = await startAudioHost(t);
  const browser = await openBrowser({ flags: withAudio(BROWSER_FLAGS, audio) });
  t.after(() => browser.close());
  for (const [width, height, theme] of [...PHONE_RUNS, [900, 800, 'Mist']]) {
    const phone = width < 760;
    const label = `${width} ${theme}`;
    const { server, page } = await openWorld(t, browser, width, height, theme);
    const shot = name => picture(page, name, width, height, theme);
    try {
      await visible(page, '.lp [data-feed-type="podcast"] [data-action="select-item"]', { click: true });
      await visible(page, '.detail-col [data-action="pod-play"]', { click: true });
      await playing(page);
      await pause(300);
      assert.equal(await panelOpen(page), false, `${label}: the panel does not open by itself`);

      await go(page, 'mail');
      await visible(page, BAR);
      assert.equal(await shows(page, RAIL), false, `${label}: nothing on the rail`);
      await pauseAndResume(page, BAR, `${label} Mail bar`);
      await shot('mail-bar');

      await openGlance(page, phone);
      assert.equal(await shows(page, BAR), phone, `${label}: the bar beside Glance`);
      assert.equal(await shows(page, STRIP), false, `${label}: no strip`);
      await pauseAndResume(page, CARD, `${label} Glance card`);
      await shot('glance-card');
      await closePanel(page);

      await go(page, 'today');
      await visible(page, BAR);
      // A note from the bar keeps the moment it was opened, while playback goes on.
      const when = await page.run(css => document.querySelector(`${css} [data-pod-position]`).textContent, BAR);
      await visible(page, `${BAR} [data-action="add-item-note"]`, { click: true });
      await visible(page, '.passage-note textarea');
      assert.match(await page.run(() => document.querySelector('.passage-note').textContent), new RegExp(`Note at ${when}`));
      await shot('brief-bar-note');
      await pause(1200);
      await savesNote(server, page, when, 'Compare the tide tables', label);
      assert.deepEqual(page.problems, [], `${label}: no page errors`);
    } finally { await page.close(); }
  }
});

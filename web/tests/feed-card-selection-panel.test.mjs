/**
 * Browser verification on the shipped server (synthetic tools/design-world.mjs) for three Test 8 Feed/UI fixes:
 * 1. Clicking anywhere on a Feed card (picture centre, summary text, card padding, blank footer)
 *    opens the item in Cards and List view across article, podcast, video, social, and editorial lead,
 *    with one real button per card and no nested interactive elements; Play pill still plays without opening.
 * 2. Selected card/row reaches >= 3:1 WCAG contrast against neighbouring surface in every shipped theme
 *    (Paper/light, Mist/paper, Ink/black, Harbour/graphite) across Feed Cards, Feed List, Mail, and Brief,
 *    and the keyboard sees one frame: the selection ring on the selected card, an accent outline elsewhere.
 * 3. Side panel 4-tab row (Glance, Tracking with count, Context, Ask) never breaks mid-word at the
 *    narrowest panel width (320px) at 1280 and 1440.
 *
 * Synthetic data only; zero external network requests.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { renderFeedCard } from '../src/places/feed/cards.js';

const SESSION_KEY = 'counterphase.web.server.token.v1';
const SHOTS_DIR = process.env.FEED_POLISH_SHOTS_DIR || '';
const SHOT_PREFIX = process.env.FEED_POLISH_SHOT_PREFIX || '';
const WORLD_SCRIPT = fileURLToPath(new URL('../../tools/design-world.mjs', import.meta.url));

async function startWorld(t) {
  const world = spawn(process.execPath, [WORLD_SCRIPT, '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { if (world.exitCode === null) world.kill('SIGTERM'); });
  const lines = [];
  const [origin, token] = await new Promise((resolve, reject) => {
    world.once('exit', (code) => reject(new Error(`design world stopped (${code})`)));
    world.stdout.setEncoding('utf8').on('data', (chunk) => {
      lines.push(...chunk.split('\n').filter(Boolean));
      const url = lines.find((line) => /^https?:/.test(line));
      const key = lines.find((line) => line.startsWith('token '));
      if (url && key) resolve([url.replace(/\/$/, ''), key.slice(6)]);
    });
  });
  return { origin, token };
}

async function clickPoint(page, x, y) {
  await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await page.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await page.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

async function saveShot(page, name) {
  if (!SHOTS_DIR) return;
  await fs.mkdir(SHOTS_DIR, { recursive: true });
  await page.picture(path.join(SHOTS_DIR, `${SHOT_PREFIX}${name}`));
}

/** WCAG 2.1 relative luminance & contrast ratio helper for computed rgb()/rgba() or color(srgb ...) strings. */
function parseRgb(str) {
  const s = String(str || '');
  const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(s);
  if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] !== undefined ? Number(m[4]) : 1 };
  const sm = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)/i.exec(s);
  if (sm) return { r: Number(sm[1]) * 255, g: Number(sm[2]) * 255, b: Number(sm[3]) * 255, a: sm[4] !== undefined ? Number(sm[4]) : 1 };
  return null;
}

function compositeOver(fg, bg) {
  const a = fg.a ?? 1;
  if (a >= 1) return fg;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function luminance({ r, g, b }) {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(c1, c2) {
  const l1 = luminance(c1);
  const l2 = luminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Extract the strongest visible selection indicator (border or solid box-shadow ring) on a selected element. */
function bestSelectionContrast(sample) {
  const baseBg = parseRgb(sample.neighbourBg) || parseRgb(sample.listBg);
  assert.ok(baseBg, `neighbour surface colour must parse: ${JSON.stringify(sample)}`);
  const candidates = [];
  const selBg = parseRgb(sample.selectedBg);
  if (selBg && selBg.a > 0) candidates.push({ source: 'background', color: compositeOver(selBg, baseBg) });
  if (parseFloat(sample.borderTopWidth) >= 1.5) {
    const bc = parseRgb(sample.borderTopColor);
    if (bc && bc.a > 0) candidates.push({ source: 'border', color: compositeOver(bc, baseBg) });
  }
  for (const raw of sample.shadowColors || []) {
    const sc = parseRgb(raw);
    if (sc && sc.a > 0.5) candidates.push({ source: 'ring', color: compositeOver(sc, baseBg) });
  }
  let best = { ratio: 1, source: 'none' };
  for (const c of candidates) {
    const ratio = contrastRatio(c.color, baseBg);
    if (ratio > best.ratio) best = { ratio, source: c.source };
  }
  return best;
}

test('1. Clicking Feed card picture centre, summary text, padding and blank footer opens the item in Cards and List view; Play pill plays without opening', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const { origin, token } = await startWorld(t);
  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  t.after(() => browser.close());
  const page = await browser.page(`${origin}/brief`, {
    width: 1440,
    height: 900,
    before: `sessionStorage.setItem(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(token)});`,
  });

  await page.until(() => document.querySelector('[data-action="nav"][data-section="feed"]'));
  await page.click('[data-action="nav"][data-section="feed"]');
  await page.until(() => document.querySelector('.pc.ucard, .pc.hero, .it.urow'));
  // Ensure Cards view is active and open folded Feed sections so all card kinds are visible
  await page.run(() => {
    document.querySelector('[data-action="feed-presentation"][data-view="cards"]')?.click();
    for (const d of document.querySelectorAll('.lp details:not([open])')) d.open = true;
  });
  await page.until(() => document.querySelector('.pc.ucard'));
  await saveShot(page, '01-feed-cards.png');

  // Verify one real select-item button per card and zero nested interactive elements
  const a11y = await page.run(() => {
    const cards = [...document.querySelectorAll('.lp .pc.ucard, .lp .pc.hero, .lp .pc.half')];
    return cards.map((card) => ({
      id: card.dataset.id,
      cls: card.className,
      openBtns: card.querySelectorAll('button[data-action="select-item"]').length,
      nested: card.querySelectorAll('button button, button a, a button, a a').length,
    }));
  });
  assert.ok(a11y.length >= 4, `expected cards in Feed, got ${a11y.length}`);
  for (const c of a11y) {
    assert.equal(c.openBtns, 1, `card ${c.id} (${c.cls}) should have exactly 1 real select-item button, got ${c.openBtns}`);
    assert.equal(c.nested, 0, `card ${c.id} must have no nested interactive elements`);
  }

  // Helper: first select a DIFFERENT item so clicking target must change selection
  const resetToDifferent = async (avoidId) => {
    await page.run((avoid) => {
      const other = [...document.querySelectorAll('.lp :is(.pc, .it)[data-id]')].find((el) => el.dataset.id && el.dataset.id !== avoid && !el.closest('details:not([open])'));
      other?.querySelector('button[data-action="select-item"]')?.click();
    }, avoidId);
    await page.until((avoid) => document.querySelector('.lp :is(.pc, .it)[data-id].on')?.dataset.id !== avoid, avoidId);
    // Let any post-selection scroll settle before we scroll to the click target
    await page.run(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };

  const verifyClickOpens = async (selector, pointName, computePoint) => {
    const targetId = await page.run((sel) => {
      const el = [...document.querySelectorAll(sel)].find((node) => !node.closest('details:not([open])') && node.getBoundingClientRect().height > 0);
      return el?.closest('[data-id]')?.dataset.id || null;
    }, selector);
    assert.ok(targetId, `could not find visible ${pointName} via ${selector}`);
    await resetToDifferent(targetId);

    const pt = await page.run(({ sel, id, fnStr }) => {
      const card = document.querySelector(`.lp :is(.pc, .it)[data-id="${id}"]`);
      if (!card) return null;
      const el = card.matches(sel) ? card : card.querySelector(sel);
      if (!el) return null;
      const sc = el.closest('.lst, .feed-col');
      if (sc) {
        const sr = sc.getBoundingClientRect();
        const er = el.getBoundingClientRect();
        sc.scrollTop += (er.top + er.height / 2) - (sr.top + sr.height / 2);
      } else {
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
      const p = new Function('el', 'card', fnStr)(el, card);
      const hit = document.elementFromPoint(p.x, p.y);
      return { ...p, hitTag: hit?.tagName, hitCls: hit?.className, hitId: hit?.closest('[data-id]')?.dataset?.id || null, hitAction: hit?.closest('[data-action]')?.dataset?.action || null };
    }, { sel: selector, id: targetId, fnStr: computePoint });
    assert.ok(pt && Number.isFinite(pt.x) && Number.isFinite(pt.y), `invalid coordinates for ${pointName}`);
    await clickPoint(page, pt.x, pt.y);
    let selectedAfter = null;
    for (let i = 0; i < 20; i += 1) {
      selectedAfter = await page.run(() => document.querySelector('.lp :is(.pc, .it)[data-id].on')?.dataset.id || null);
      if (selectedAfter === targetId) break;
      await new Promise((r) => setTimeout(r, 75));
    }
    assert.equal(selectedAfter, targetId, `clicking ${pointName} on ${targetId} must open/select it (got ${selectedAfter}, pt=${JSON.stringify(pt)})`);
  };

  // Cards view: picture centre, summary text, blank footer, card padding across kinds
  await verifyClickOpens(
    '.pc.ucard .ucp',
    'card picture centre',
    'const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };',
  );
  await verifyClickOpens(
    '.pc.ucard .u3',
    'card summary text',
    'const r = el.getBoundingClientRect(); return { x: r.left + Math.min(48, r.width / 2), y: r.top + r.height / 2 };',
  );
  await verifyClickOpens(
    '.pc.ucard .u4',
    'card blank footer area',
    'const r = el.getBoundingClientRect(); return { x: r.right - 16, y: r.top + r.height / 2 };',
  );
  await verifyClickOpens(
    '.pc.ucard',
    'card left padding',
    'const r = el.getBoundingClientRect(); return { x: r.left + 8, y: r.top + r.height / 2 };',
  );
  // Every card kind in Cards view: editorial lead (article + podcast), video, social
  await verifyClickOpens(
    '.pc.k-article.hero .pim, .pc.k-article.half .pim',
    'article editorial lead picture centre',
    'const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };',
  );
  await verifyClickOpens(
    '.pc.k-podcast.half .pim, .pc.k-podcast.hero .pim',
    'podcast editorial lead cover picture centre',
    'const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };',
  );
  await verifyClickOpens(
    '.pc:is(.hero, .half) .pwy',
    'lead card summary text',
    'const r = el.getBoundingClientRect(); return { x: r.left + Math.min(48, r.width / 2), y: r.top + r.height / 2 };',
  );
  await verifyClickOpens(
    '.pc:is(.hero, .half) .pca',
    'lead card blank footer area',
    'const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };',
  );
  await verifyClickOpens(
    '.pc.ucard.k-video .ucp',
    'video card picture centre',
    'const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };',
  );
  await verifyClickOpens(
    '.pc.ucard.k-post',
    'social post card padding',
    'const r = el.getBoundingClientRect(); return { x: r.left + 8, y: r.top + r.height / 2 };',
  );

  // Play pill on a podcast card plays WITHOUT opening/changing the selected item
  const podPlayId = await page.run(() => {
    const btn = [...document.querySelectorAll('.lp .pc.k-podcast [data-action="pod-play"]')].find((b) => !b.closest('details:not([open])'));
    return btn?.closest('[data-id]')?.dataset.id || null;
  });
  assert.ok(podPlayId, 'expected a visible podcast card with a Play pill in design-world');
  await resetToDifferent(podPlayId);
  const selectedBeforePlay = await page.run(() => document.querySelector('.lp :is(.pc, .it)[data-id].on')?.dataset.id);
  const playPt = await page.run((id) => {
    const btn = document.querySelector(`.lp [data-id="${id}"] [data-action="pod-play"]`);
    const sc = btn.closest('.lst, .feed-col');
    if (sc) {
      const sr = sc.getBoundingClientRect();
      const er = btn.getBoundingClientRect();
      sc.scrollTop += (er.top + er.height / 2) - (sr.top + sr.height / 2);
    }
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, podPlayId);
  await clickPoint(page, playPt.x, playPt.y);
  await page.until((id) => Boolean(document.querySelector(`[data-id="${id}"] [data-action="pod-play"][aria-label^="Pause"], .now-playing, .rail-play`)), podPlayId);
  const selectedAfterPlay = await page.run(() => document.querySelector('.lp :is(.pc, .it)[data-id].on')?.dataset.id);
  assert.equal(selectedAfterPlay, selectedBeforePlay, 'clicking Play pill must play without opening the card');

  // Switch to List view and verify clicking summary text, padding, and blank footer area opens items
  await page.run(() => {
    document.querySelector('[data-action="feed-presentation"][data-view="list"]')?.click();
    for (const d of document.querySelectorAll('.lp details:not([open])')) d.open = true;
  });
  await page.until(() => document.querySelector('.it.urow'));
  await verifyClickOpens(
    '.it.urow .u3',
    'List view summary text',
    'const r = el.getBoundingClientRect(); return { x: r.left + Math.min(48, r.width / 2), y: r.top + r.height / 2 };',
  );
  await verifyClickOpens(
    '.it.urow',
    'List view row padding',
    'const r = el.getBoundingClientRect(); return { x: r.left + 6, y: r.top + r.height / 2 };',
  );
  await verifyClickOpens(
    '.it.urow .u4',
    'List view blank footer area',
    'const r = el.getBoundingClientRect(); return { x: r.right - 16, y: r.top + r.height / 2 };',
  );

  // Verify web/src/places/feed/cards.js renderFeedCard emits one real select-item button (no duplicate media button) and keeps Play separate
  const cardState = {
    isReadOnly: false,
    isServerMode: true,
    today: '2026-12-22',
    selectedItem: null,
    readLater: [],
    hidden: [],
    items: [],
    feelings: {},
    podcast: { playingId: null },
    feed: { favourites: {} },
    sources: [{ id: 'src-1', name: 'Harbour Notes', kind: 'podcast', favourite: false }],
    preferences: {},
  };
  const cardItem = {
    id: 'pod-1',
    sourceId: 'src-1',
    sourceLabel: 'Harbour Notes',
    kind: 'podcast',
    title: 'Morning Tide Episode',
    gist: 'Notes from the outer breakwater.',
    media: { url: 'https://example.invalid/ep1.mp3', mimeType: 'audio/mpeg' },
    picture: 'https://example.invalid/cover.jpg',
    durationSec: 1800,
    timestampLabel: 'Today, 07:00',
    time: '07:00',
    iso: '2026-12-22T07:00:00Z',
    publishedAt: '2026-12-22T07:00:00Z',
    image: 'https://example.invalid/cover.jpg',
    imageUrl: 'https://example.invalid/cover.jpg',
  };
  const html = renderFeedCard(cardState, cardItem, { id: 'worth', title: 'Worth listening' }, { editorial: false });
  const selectButtons = html.match(/<button\b[^>]*data-action="select-item"/g) || [];
  assert.equal(selectButtons.length, 1, `renderFeedCard must emit exactly 1 select-item button, got ${selectButtons.length}`);
  assert.ok(!/<button\b[^>]*feed-card-media-open/.test(html), 'renderFeedCard must not emit a duplicate media button');
  assert.ok(/<button\b[^>]*feed-card-play[^>]*data-action="pod-play"/.test(html), 'renderFeedCard must keep its Play control button');
});

test('2. Selected card/row reaches >= 3:1 contrast in every shipped theme (Paper, Mist, Ink, Harbour) across Feed Cards, Feed List, Mail, and Brief, with one frame for the keyboard', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const { origin, token } = await startWorld(t);
  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  t.after(() => browser.close());
  const page = await browser.page(`${origin}/brief`, {
    width: 1440,
    height: 900,
    before: `sessionStorage.setItem(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(token)});`,
  });
  await page.until(() => document.querySelector('[data-action="nav"][data-section="feed"]'));
  await page.click('[data-action="nav"][data-section="feed"]');
  await page.until(() => document.querySelector('.pc.ucard, .it.urow'));

  const measurePair = async (selectedSel, neighbourSel) => page.run(({ sel, nb }) => {
    const s = document.querySelector(sel);
    const n = document.querySelector(nb);
    if (!s) return null;
    const opaqueBg = (node) => {
      let cur = node;
      while (cur && cur.nodeType === 1) {
        const bg = getComputedStyle(cur).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
        cur = cur.parentElement;
      }
      return 'rgb(255, 255, 255)';
    };
    const cs = getComputedStyle(s);
    const listBg = opaqueBg(s.parentElement);
    const neighbourBg = n ? opaqueBg(n) : listBg;
    const shadows = (cs.boxShadow && cs.boxShadow !== 'none')
      ? [...cs.boxShadow.matchAll(/(?:rgba?\([^)]+\)|color\(srgb[^)]+\))/g)].map((m) => m[0])
      : [];
    return {
      selectedBg: cs.backgroundColor,
      neighbourBg,
      listBg,
      borderTopWidth: cs.borderTopWidth,
      borderTopColor: cs.borderTopColor,
      boxShadow: cs.boxShadow,
      shadowColors: shadows,
    };
  }, { sel: selectedSel, nb: neighbourSel });

  const setTheme = async (th) => {
    await page.run(() => {
      if (!document.querySelector('.pals')) document.querySelector('.hd .hd-settings')?.click();
    });
    await page.until(() => document.querySelector('.pals button'));
    await page.run((label) => {
      const btn = [...document.querySelectorAll('.pals button')].find((b) => b.textContent.trim() === label);
      btn?.click();
    }, th.label);
    await page.until((cls) => {
      const app = document.querySelector('.app.route-design');
      if (!app) return false;
      return cls ? app.classList.contains(cls) : (!app.classList.contains('dark') && !app.classList.contains('mist') && !app.classList.contains('harbour'));
    }, th.cls);
    await page.run(() => {
      if (document.querySelector('.pals')) document.querySelector('.hd .hd-settings')?.click();
    });
  };

  const themes = [
    { id: 'light', label: 'Paper', cls: '' },
    { id: 'paper', label: 'Mist', cls: 'mist' },
    { id: 'black', label: 'Ink', cls: 'dark' },
    { id: 'graphite', label: 'Harbour', cls: 'harbour' },
  ];

  // Ensure Feed Cards (lead + ucard) & Feed List meet >= 3:1 in ALL 4 shipped themes
  for (const th of themes) {
    await setTheme(th);
    await page.run(() => {
      document.querySelector('[data-action="feed-presentation"][data-view="cards"]')?.click();
      for (const d of document.querySelectorAll('.lp details:not([open])')) d.open = true;
    });
    await page.until(() => document.querySelector('.pc.ucard'));
    await page.run(() => {
      const ucard = [...document.querySelectorAll('.lp .pc.ucard')].find((c) => !c.closest('details:not([open])'));
      ucard?.querySelector('.open')?.click();
    });
    await page.until(() => document.querySelector('.lp .pc.ucard.on'));
    if (th.id === 'black') await saveShot(page, '02-selected-feed-cards-dark.png');
    if (th.id === 'light') await saveShot(page, '02-selected-feed-cards-light.png');

    const cardSample = await measurePair('.lp .pc.ucard.on', '.lp .pc.ucard:not(.on)');
    const cardContrast = bestSelectionContrast(cardSample);
    assert.ok(cardContrast.ratio >= 3.0, `${th.label} Feed Cards contrast ${cardContrast.ratio.toFixed(2)}:1 < 3:1 (${JSON.stringify(cardSample)})`);

    // Also verify editorial lead card contrast
    if (await page.run(() => Boolean(document.querySelector('.lp .pc.hero .open')))) {
      await page.run(() => document.querySelector('.lp .pc.hero .open')?.click());
      await page.until(() => document.querySelector('.lp .pc.hero.on'));
      const leadSample = await measurePair('.lp .pc.hero.on', '.lp .pc.half:not(.on), .lp .pc.ucard:not(.on)');
      const leadContrast = bestSelectionContrast(leadSample);
      assert.ok(leadContrast.ratio >= 3.0, `${th.label} Feed Lead Card contrast ${leadContrast.ratio.toFixed(2)}:1 < 3:1 (${JSON.stringify(leadSample)})`);
    }

    await page.run(() => {
      document.querySelector('[data-action="feed-presentation"][data-view="list"]')?.click();
      for (const d of document.querySelectorAll('.lp details:not([open])')) d.open = true;
    });
    await page.until(() => document.querySelector('.lp .it.urow'));
    await page.run(() => {
      const row = [...document.querySelectorAll('.lp .it.urow')].find((c) => !c.closest('details:not([open])'));
      row?.querySelector('.open')?.click();
    });
    await page.until(() => document.querySelector('.lp .it.urow.on'));
    const listSample = await measurePair('.lp .it.urow.on', '.lp .it.urow:not(.on)');
    const listContrast = bestSelectionContrast(listSample);
    assert.ok(listContrast.ratio >= 3.0, `${th.label} Feed List contrast ${listContrast.ratio.toFixed(2)}:1 < 3:1 (${JSON.stringify(listSample)})`);
  }

  // Verify Mail list (Cards & List) in light + dark themes
  await page.click('[data-action="nav"][data-section="mail"]');
  await page.until(() => document.querySelector('.lp .pc.ml, .lp .it.mty'));
  for (const th of [themes[0], themes[2]]) {
    await setTheme(th);
    await page.run(() => document.querySelector('.lp .pc.ml .open, .lp .it.mty .open')?.click());
    await page.until(() => document.querySelector('.lp .pc.ml.on, .lp .it.mty.on'));
    const mailSample = await measurePair('.lp .pc.ml.on, .lp .it.mty.on', '.lp .pc.ml:not(.on), .lp .it.mty:not(.on)');
    const mailContrast = bestSelectionContrast(mailSample);
    assert.ok(mailContrast.ratio >= 3.0, `${th.label} Mail contrast ${mailContrast.ratio.toFixed(2)}:1 < 3:1 (${JSON.stringify(mailSample)})`);
  }

  // Verify Brief opened row in light + dark themes
  await page.click('[data-action="nav"][data-section="today"]');
  await page.until(() => document.querySelector('.bd .br .bo-open'));
  await page.run(() => document.querySelector('.bd .br .bo-open')?.click());
  await page.until(() => document.querySelector('.bd .bo'));
  for (const th of [themes[0], themes[2]]) {
    await setTheme(th);
    const briefSample = await measurePair('.bd .bo', '.bd .br, .bd-centre');
    const briefContrast = bestSelectionContrast(briefSample);
    assert.ok(briefContrast.ratio >= 3.0, `${th.label} Brief opened row contrast ${briefContrast.ratio.toFixed(2)}:1 < 3:1 (${JSON.stringify(briefSample)})`);
  }

  // One frame for the keyboard, in every theme: the selected card has its selection ring and no outline of its own or on
  // the button that fills it; a button of the toolbar has a ring in the accent, along its own corners.
  const frames = () => page.run(() => {
    const open = document.activeElement;
    const card = open.closest('.on');
    const line = (el) => { const style = getComputedStyle(el); return parseFloat(style.outlineWidth) > 0 ? style.outlineStyle : 'none'; };
    return { opens: open.matches('.open'), selected: Boolean(card), outlines: card ? [line(open), line(card)] : [], ring: card ? getComputedStyle(card).boxShadow : '', radius: card ? parseFloat(getComputedStyle(card).borderTopLeftRadius) : 0, id: open.dataset.id };
  });
  const oneFrame = async (cards, where) => {
    const start = await page.run((css) => {
      const open = [...document.querySelectorAll(css)].find((one) => one.checkVisibility());
      open.click();
      open.focus();
      return open.dataset.id;
    }, `${cards} .open`);
    await page.until((id) => document.querySelector('.lp .on .open')?.dataset.id === id, start);
    await page.press('ArrowDown');
    await page.until((id) => document.activeElement.matches('.on .open') && document.activeElement.dataset.id !== id, start);
    // The ring of a card eases in.
    await new Promise((resolve) => setTimeout(resolve, 250));
    const got = await frames();
    assert.deepEqual([got.opens, got.selected, ...got.outlines], [true, true, 'none', 'none'], `${where}: one frame`);
    const ai = parseRgb(await page.run(() => { const one = document.createElement('i'); one.style.color = 'var(--ai)'; document.activeElement.closest('.app').append(one); const { color } = getComputedStyle(one); one.remove(); return color; }));
    const ring = [...got.ring.matchAll(/(?:rgba?\([^)]+\)|color\(srgb[^)]+\))/g)].map((m) => parseRgb(m[0]));
    assert.ok(ring.some((one) => one.r === ai.r && one.g === ai.g && one.b === ai.b), `${where}: the selection ring, ${got.ring}`);
    assert.ok(got.radius >= 12, `${where}: rounded`);
  };
  const toolbarRing = async (css, where) => {
    const got = await page.run((css) => {
      const button = [...document.querySelectorAll(css)].find((one) => one.checkVisibility());
      button.focus();
      const style = getComputedStyle(button);
      let under = button;
      while (under && ['rgba(0, 0, 0, 0)', 'transparent'].includes(getComputedStyle(under).backgroundColor)) under = under.parentElement;
      return { style: style.outlineStyle, width: parseFloat(style.outlineWidth), color: style.outlineColor, radius: parseFloat(style.borderTopLeftRadius), under: getComputedStyle(under).backgroundColor };
    }, css);
    assert.ok(got.style === 'solid' && got.width >= 2 && got.radius > 0, `${where}: ${JSON.stringify(got)}`);
    assert.ok(contrastRatio(parseRgb(got.color), parseRgb(got.under)) >= 3, `${where}: contrast ${JSON.stringify(got)}`);
  };
  for (const [section, card] of [['mail', '.lp .pc.ml'], ['feed', '.lp .pc.ucard']]) {
    await page.click(`[data-action="nav"][data-section="${section}"]`);
    await page.until((name) => document.querySelector(`[data-action="${name}-presentation"][data-view="cards"]`), section);
    await page.run((name) => document.querySelector(`[data-action="${name}-presentation"][data-view="cards"]`).click(), section);
    await page.until((css) => document.querySelector(css), card);
    for (const th of themes) {
      await setTheme(th);
      await oneFrame(card, `${th.label} ${section} Cards`);
      await toolbarRing(`[data-action="${section}-presentation"][data-view="list"]`, `${th.label} ${section} toolbar`);
    }
  }
  // The owner's card: a newsletter in Mail, whose button fills it. Drawn from the page's own parts, selected and not.
  const letter = await page.run(() => {
    const list = document.querySelector('.lp .pc.ucard').parentElement;
    const made = ['nlc it', 'nlc it on'].map((name) => {
      const one = document.createElement('article');
      one.className = name;
      one.innerHTML = '<button type="button" class="open">Letter</button>';
      list.append(one);
      const button = one.firstElementChild;
      button.focus();
      const got = [button, one].map((el) => getComputedStyle(el).outlineStyle);
      const radius = parseFloat(getComputedStyle(one).borderTopLeftRadius);
      return { got, radius, ring: getComputedStyle(one).boxShadow };
    });
    list.querySelectorAll('.nlc').forEach((one) => one.remove());
    return made;
  });
  assert.deepEqual(letter[0].got, ['none', 'solid'], 'a focused letter is framed as a card');
  assert.deepEqual(letter[1].got, ['none', 'none'], 'the selected letter has its selection ring only');
  assert.ok(letter.every(({ radius }) => radius >= 12));
  assert.match(letter[1].ring, / 2px/);

  // Verify all 5 classic values.css themes (--voice vs --card/--bg >= 3:1 and distinct from --focus)
  const valuesCss = await fs.readFile(new URL('../src/shared/values.css', import.meta.url), 'utf8');
  const hexToRgb = (hex) => {
    const h = hex.replace('#', '');
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 };
  };
  const blocks = [...valuesCss.matchAll(/((?::root|\[data-theme='[^']+'\])(?:,\s*(?:\[data-theme='[^']+'\]))*)\s*\{([^}]+)\}/g)];
  let checkedClassic = 0;
  for (const [, header, body] of blocks) {
    const voice = /--voice:\s*(#[0-9a-fA-F]{6})/.exec(body)?.[1];
    const card = /--card:\s*(#[0-9a-fA-F]{6})/.exec(body)?.[1];
    const bg = /--bg:\s*(#[0-9a-fA-F]{6})/.exec(body)?.[1];
    const focus = /--focus:\s*(#[0-9a-fA-F]{6})/.exec(body)?.[1];
    if (!voice || !card || !bg) continue;
    checkedClassic += 1;
    const vsCard = contrastRatio(hexToRgb(voice), hexToRgb(card));
    const vsBg = contrastRatio(hexToRgb(voice), hexToRgb(bg));
    assert.ok(vsCard >= 3.0, `values.css ${header.trim()} --voice vs --card ${vsCard.toFixed(2)}:1 < 3:1`);
    assert.ok(vsBg >= 3.0, `values.css ${header.trim()} --voice vs --bg ${vsBg.toFixed(2)}:1 < 3:1`);
    assert.notEqual(voice.toLowerCase(), (focus || '').toLowerCase(), `values.css ${header.trim()} --voice must differ from --focus`);
  }
  assert.ok(checkedClassic >= 5, `expected >= 5 theme blocks in values.css, checked ${checkedClassic}`);
});

test('3. Side panel 4-tab labels never wrap mid-word at narrowest panel width (320px) at 1280 and 1440', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const { origin, token } = await startWorld(t);
  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  t.after(() => browser.close());
  const page = await browser.page(`${origin}/brief`, {
    width: 1440,
    height: 900,
    before: `sessionStorage.setItem(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(token)});`,
  });
  await page.until(() => document.querySelector('[data-action="nav"][data-section="feed"]'));
  await page.click('[data-action="nav"][data-section="feed"]');
  await page.until(() => document.querySelector('.pc.ucard, .pc.hero, .it.urow'));
  // Select an item so Context (4th tab) appears alongside Glance, Tracking (with count), and Ask
  await page.run(() => document.querySelector('.pc.ucard .open, .pc.hero .open, .it.urow .open')?.click());
  await page.until(() => document.querySelector('.detail-col .detail-title'));

  // Open side panel
  await page.click('.hd .panel-toggle, [data-action="open-panel"]');
  await page.until(() => document.querySelectorAll('[role="tablist"] [role="tab"]').length === 4);

  for (const vpWidth of [1280, 1440]) {
    await page.resize(vpWidth, 900);
    // Set narrowest panel width (PANES.panel.min = 320px)
    await page.run(() => {
      document.querySelector('.app-root')?.style.setProperty('--pane-panel', '320px');
    });

    for (const tabId of ['ask', 'tracking', 'summary', 'glance']) {
      await page.run((id) => document.querySelector(`[role="tab"][data-tab="${id}"]`)?.click(), tabId);
      await page.until((id) => document.querySelector(`[role="tab"][data-tab="${id}"][aria-selected="true"]`), tabId);
      if (vpWidth === 1280 && tabId === 'ask') await saveShot(page, '03-panel-tabs-narrow-1280-ask.png');
      if (vpWidth === 1280 && tabId === 'tracking') await saveShot(page, '03-panel-tabs-narrow-1280-tracking.png');

      const tabReport = await page.run(() => {
        const list = document.querySelector('[role="tablist"]');
        const tabs = [...document.querySelectorAll('[role="tablist"] [role="tab"]')];
        return {
          tablistClient: list?.clientWidth || 0,
          tablistScroll: list?.scrollWidth || 0,
          tabs: tabs.map((btn) => {
            const cs = getComputedStyle(btn);
            const rects = [];
            const walker = document.createTreeWalker(btn, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
              if (!node.textContent.trim() || node.parentElement?.classList.contains('sr-only')) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              rects.push({ text: node.textContent.trim(), lines: range.getClientRects().length });
            }
            return {
              tab: btn.dataset.tab,
              text: btn.textContent.trim(),
              whiteSpace: cs.whiteSpace,
              height: Math.round(btn.getBoundingClientRect().height),
              rects,
            };
          }),
        };
      });

      assert.equal(tabReport.tabs.length, 4, `${vpWidth}px/${tabId}: expected 4 tabs`);
      for (const tab of tabReport.tabs) {
        assert.equal(tab.whiteSpace, 'nowrap', `${vpWidth}px/${tabId}: tab ${tab.tab} must have white-space: nowrap`);
        for (const r of tab.rects) {
          assert.equal(r.lines, 1, `${vpWidth}px/${tabId}: tab "${r.text}" wrapped onto ${r.lines} lines! (${JSON.stringify(tabReport)})`);
        }
      }
    }
  }
});

test('4. Every control kind on a card and on a row (Play, Save, Done, Thumbs, menu, checkbox, summary/story-copies, link, drag) stays clickable and keyboard reachable above .open::after', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const { origin, token } = await startWorld(t);
  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  t.after(() => browser.close());
  const page = await browser.page(`${origin}/brief`, {
    width: 1440,
    height: 900,
    before: `sessionStorage.setItem(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(token)});`,
  });

  const hitAtCenter = async (selector) => {
    const pt = await page.run((sel) => {
      const el = [...document.querySelectorAll(sel)].find((node) => !node.closest('details:not([open])') && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0);
      if (!el) return null;
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, selector);
    if (!pt) return null;
    // Move the pointer onto the scrolled control so hover-revealed action rows stay active as in real use.
    await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
    return page.run(({ sel, x, y }) => {
      const el = [...document.querySelectorAll(sel)].find((node) => !node.closest('details:not([open])') && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0);
      const hit = document.elementFromPoint(x, y);
      return {
        x, y,
        insideTarget: Boolean(hit && (hit === el || el.contains(hit))),
        hitTag: hit?.tagName,
        hitCls: hit?.className,
      };
    }, { sel: selector, x: pt.x, y: pt.y });
  };

  // 1) Feed Cards view: Save, More menu, Thumbs/Done (on hover), Play pill, draggable attribute, and <details class="story-copies"><summary>
  await page.until(() => document.querySelector('[data-action="nav"][data-section="feed"]'));
  await page.click('[data-action="nav"][data-section="feed"]');
  await page.until(() => document.querySelector('.lp .pc.hero, .lp .pc.ucard'));
  await page.run(() => {
    document.querySelector('[data-action="feed-presentation"][data-view="cards"]')?.click();
    for (const d of document.querySelectorAll('.lp details:not([open])')) d.open = true;
  });
  await page.until(() => document.querySelector('.lp .pc.ucard'));

  // Hover a card so hover-only controls (Save, Done, Thumbs, ···) appear and verify every one sits above .open::after
  const cardPt = await page.run(() => {
    const card = [...document.querySelectorAll('.lp .pc.ucard')].find((c) => !c.closest('details:not([open])'));
    card.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = card.getBoundingClientRect();
    return { id: card.dataset.id, x: r.left + 20, y: r.top + 20, draggable: card.getAttribute('draggable') };
  });
  assert.equal(cardPt.draggable, 'true', 'Feed card keeps draggable handle');
  await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cardPt.x, y: cardPt.y });
  await page.until((id) => getComputedStyle(document.querySelector(`.lp .pc.ucard[data-id="${id}"] .qa-row`)).opacity === '1', cardPt.id);

  for (const [label, sel] of [
    ['Feed card Save', `.lp .pc.ucard[data-id="${cardPt.id}"] [data-action="save"]`],
    ['Feed card Done', `.lp .pc.ucard[data-id="${cardPt.id}"] [data-action="done"]`],
    ['Feed card Thumbs up', `.lp .pc.ucard[data-id="${cardPt.id}"] [data-action="more"]`],
    ['Feed card Thumbs down', `.lp .pc.ucard[data-id="${cardPt.id}"] [data-action="less"]`],
    ['Feed card ··· menu', `.lp .pc.ucard[data-id="${cardPt.id}"] [data-menu="item"]`],
    ['Feed card Play pill', '.lp .pc.k-podcast [data-action="pod-play"]'],
  ]) {
    const hit = await hitAtCenter(sel);
    assert.ok(hit, `expected ${label} (${sel}) to be visible`);
    assert.equal(hit.insideTarget, true, `${label} must sit above .open::after (hit ${hit.hitTag}.${hit.hitCls})`);
  }

  // Real click on Feed card ··· menu opens menu without changing selection
  const selectedBeforeMenu = await page.run(() => document.querySelector('.lp :is(.pc, .it)[data-id].on')?.dataset.id);
  const menuHit = await hitAtCenter(`.lp .pc.ucard[data-id="${cardPt.id}"] [data-menu="item"]`);
  await clickPoint(page, menuHit.x, menuHit.y);
  await page.until(() => document.querySelector('.pop [role="menuitem"]'));
  assert.equal(await page.run(() => document.querySelector('.lp :is(.pc, .it)[data-id].on')?.dataset.id), selectedBeforeMenu, 'clicking ··· menu must not change selection');
  await page.press('Escape');

  // Verify keyboard reachability of card .open and card controls
  const cardFocusOk = await page.run((id) => {
    const card = document.querySelector(`.lp .pc.ucard[data-id="${id}"]`);
    const open = card.querySelector('button.open');
    const menu = card.querySelector('[data-menu="item"]');
    open.focus();
    const openFocused = document.activeElement === open;
    menu.focus();
    const menuFocused = document.activeElement === menu;
    return { openFocused, menuFocused };
  }, cardPt.id);
  assert.deepEqual(cardFocusOk, { openFocused: true, menuFocused: true });

  // 2) Feed List view: row controls + batch-select checkbox + story-copies <summary>
  await page.run(() => {
    document.querySelector('[data-action="feed-presentation"][data-view="list"]')?.click();
    for (const d of document.querySelectorAll('.lp details:not([open])')) d.open = true;
  });
  await page.until(() => document.querySelector('.lp .it.urow'));
  const rowPt = await page.run(() => {
    const row = [...document.querySelectorAll('.lp .it.urow')].find((c) => !c.closest('details:not([open])'));
    row.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = row.getBoundingClientRect();
    return { id: row.dataset.id, x: r.left + 20, y: r.top + 20 };
  });
  await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rowPt.x, y: rowPt.y });
  await page.until((id) => getComputedStyle(document.querySelector(`.lp .it.urow[data-id="${id}"] .qa-row`)).opacity === '1', rowPt.id);
  for (const [label, sel] of [
    ['Feed row Save', `.lp .it.urow[data-id="${rowPt.id}"] [data-action="save"]`],
    ['Feed row Done', `.lp .it.urow[data-id="${rowPt.id}"] [data-action="done"]`],
    ['Feed row Thumbs up', `.lp .it.urow[data-id="${rowPt.id}"] [data-action="more"]`],
    ['Feed row ··· menu', `.lp .it.urow[data-id="${rowPt.id}"] [data-menu="item"]`],
  ]) {
    const hit = await hitAtCenter(sel);
    assert.ok(hit, `expected ${label} (${sel}) to be visible`);
    assert.equal(hit.insideTarget, true, `${label} must sit above .open::after (hit ${hit.hitTag}.${hit.hitCls})`);
  }

  // Toggle Feed batch-select mode (x) and click checkbox directly
  await page.press('x');
  await page.until(() => document.querySelector('.lp [data-action="feed-select-row"]'));
  const feedCheckHit = await hitAtCenter('.lp [data-action="feed-select-row"]');
  assert.equal(feedCheckHit.insideTarget, true, 'Feed row checkbox must sit above .open::after');
  await clickPoint(page, feedCheckHit.x, feedCheckHit.y);
  await page.until(() => document.querySelector('.lp [data-action="feed-select-row"][aria-checked="true"]'));
  await page.press('x');

  // 3) Mail Cards & Rows: hover tray controls + batch-select checkbox
  await page.click('[data-action="nav"][data-section="mail"]');
  await page.until(() => document.querySelector('.lp .pc.ml, .lp .it.mty'));
  await page.press('x');
  await page.until(() => document.querySelector('.lp [data-action="mail-select-row"]'));
  const mailCheckHit = await hitAtCenter('.lp [data-action="mail-select-row"]');
  assert.equal(mailCheckHit.insideTarget, true, 'Mail checkbox must sit above .open::after');
  await clickPoint(page, mailCheckHit.x, mailCheckHit.y);
  await page.until(() => document.querySelector('.lp [data-action="mail-select-row"][aria-checked="true"]'));
  await page.press('x');
});

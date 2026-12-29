/** Test 8, decisions 1, 2, 3 and 5: the one-page Brief's row budget, columns, header, row tray and acting in place. Synthetic data only. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { BOARD, MINIMAL, budgetRange, budgetStyle, chromeOf, heightFor, minimalRows, renderBoardHeader, rowBudget, rowsHeight, rowSteps, splitBudget } from '../src/places/brief/board.js';
import { tickClock, toNextMinute } from '../src/places/brief/clock.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { hasOpenssl, startAudioHost } from './audio-host.mjs';

const HEIGHTS = [3, 4, 4, 6, 7, 9, 9];

/**
 * The Brief measures an opened card and draws the rows again in a later frame, so a button can still move.
 * A click is sent only when its target stands still, as a person would do it.
 */
async function clickStill(page, css) {
  await page.until((css) => new Promise((resolve) => {
    const place = () => {
      const box = [...document.querySelectorAll(css)].find((one) => one.getClientRects().length)?.getBoundingClientRect();
      return box ? `${box.x} ${box.y}` : '';
    };
    const before = place();
    setTimeout(() => resolve(before !== '' && before === place()), 100);
  }), css);
  await page.click(css);
}

test('the row budget follows the window height, one subtraction and one division', () => {
  // With the lead: 900 holds six rows, the mock's 1440 × 900.
  const lead = { lead: true };
  assert.deepEqual([700, 760, 800, 900, 1000, 1200, 2000].map((h) => rowBudget(h, lead)), HEIGHTS);
  assert.equal(rowBudget(900, lead), 6);
  assert.equal(rowBudget(760, lead), Math.floor((760 - BOARD.top - BOARD.bottom - BOARD.lead - 2 * BOARD.heading) / BOARD.row));
  // Below the shortest laptop window the page scrolls rather than losing rows.
  assert.equal(BOARD.minHeight, 680);
  assert.equal(rowBudget(500, lead), rowBudget(680, lead));
  // Getting started, while it shows, is counted too, so it is on screen without scrolling.
  assert.equal(rowBudget(900, { lead: true, setup: true }), rowBudget(900 - BOARD.setup, lead));
  // Without a lead there is room for more; a status line or a third heading takes some back.
  assert.ok(rowBudget(900, { lead: false }) > rowBudget(900, lead));
  assert.ok(rowBudget(900, { lead: true, status: true }) <= rowBudget(900, lead));
  assert.ok(rowBudget(900, { lead: true, headings: 1 }) <= rowBudget(900, lead));
  // Never more than nine.
  assert.equal(rowBudget(5000, { lead: false }), BOARD.maxRows);
  // heightFor is the threshold: one pixel less holds one row fewer.
  for (const above of [lead, { lead: false }, { lead: true, status: true, headings: 1 }]) {
    for (const n of budgetRange(above).slice(1)) {
      assert.equal(rowBudget(heightFor(n, above), above), n, `${n} rows at ${heightFor(n, above)}`);
      assert.equal(rowBudget(heightFor(n, above) - 1, above), n - 1);
    }
  }
});

test('the budget is shared between Waiting for you and Worth opening as the mock shows', () => {
  assert.deepEqual(splitBudget(6, 4, 12), { waiting: 3, worth: 3 });
  assert.deepEqual(splitBudget(9, 4, 12), { waiting: 4, worth: 5 });
  assert.deepEqual(splitBudget(3, 4, 12), { waiting: 2, worth: 1 });
  assert.deepEqual(splitBudget(2, 4, 12), { waiting: 1, worth: 1 });
  // The mails the lead names always have their rows in Waiting for you, also in a short window and past four.
  assert.deepEqual(splitBudget(3, 6, 12, 3), { waiting: 2, worth: 1 });
  assert.deepEqual(splitBudget(9, 6, 12, 5), { waiting: 5, worth: 4 });
  assert.deepEqual(splitBudget(2, 6, 12, 3), { waiting: 1, worth: 1 });
  // With nothing in the Feed's top, Waiting for you has every row.
  assert.deepEqual(splitBudget(3, 6, 0, 3), { waiting: 3, worth: 0 });
  // Worth opening keeps one row whenever the Feed's top has items, however many mails the lead names.
  assert.deepEqual(splitBudget(4, 6, 12, 4), { waiting: 3, worth: 1 });
  // Spare whole rows go first to Worth opening until it has three, then to Waiting for you.
  assert.deepEqual(splitBudget(5, 6, 12), { waiting: 2, worth: 3 });
  // Test 8.1: the lead names four mails; from five rows Worth opening still keeps two, below that one.
  assert.deepEqual(splitBudget(5, 4, 5, 4), { waiting: 3, worth: 2 });
  assert.deepEqual(splitBudget(4, 4, 5, 4), { waiting: 3, worth: 1 });
  assert.deepEqual(splitBudget(5, 4, 1, 4), { waiting: 4, worth: 1 });
  assert.deepEqual(splitBudget(7, 6, 12), { waiting: 4, worth: 3 });
  assert.deepEqual(splitBudget(8, 6, 12), { waiting: 4, worth: 4 });
  // Never more rows than the budget.
  for (let n = 0; n <= 9; n += 1) { const { waiting, worth } = splitBudget(n, 4, 12); assert.ok(waiting + worth <= Math.max(n, 0), `${n}`); }
  // A short section gives its room to the other.
  assert.deepEqual(splitBudget(6, 1, 12), { waiting: 1, worth: 5 });
  assert.deepEqual(splitBudget(6, 4, 1), { waiting: 4, worth: 1 });
  assert.deepEqual(splitBudget(6, 0, 0), { waiting: 0, worth: 0 });
  // A row once shown stays shown in a taller window.
  for (let n = 3; n < 9; n += 1) {
    const now = splitBudget(n, 4, 12);
    const next = splitBudget(n + 1, 4, 12);
    assert.ok(next.waiting >= now.waiting && next.worth >= now.worth, `${n} → ${n + 1}`);
  }
  const steps = rowSteps({ lead: true, waiting: 4, worth: 12 });
  assert.deepEqual(steps.waiting.length, 4);
  assert.deepEqual(steps.worth.length, 5, 'never more than five worth opening');
  assert.ok(steps.waiting.every((n, i, all) => i === 0 || n >= all[i - 1]));
});

test('the height rules are written once with the page and match the budget', () => {
  const above = { lead: true };
  const css = budgetStyle(above);
  const scope = `.bd[data-above="${chromeOf(above)}"]`;
  for (const n of budgetRange(above).slice(1)) {
    // The rules ask the rows' box, which has the height the lead leaves in the window, not the window itself.
    assert.ok(css.includes(`@container rows (min-height: ${rowsHeight(n, above) - 1}px){${scope} .br[data-n="${n}"]{display:grid}`), `rule for ${n}`);
  }
  assert.doesNotMatch(css, /max-height|script/);
  // A section whose first row needs a taller window shows with that row, never as a heading over no rows.
  for (const n of budgetRange(above).slice(1)) assert.ok(css.includes(`${scope} .bd-sec[data-n="${n}"]{display:block}`), `section rule for ${n}`);
  // The cards the Brief raised itself (a clash, a security notice) are counted, each one budgeted line.
  assert.equal(chromeOf({ lead: false, others: 2 }), 2 * BOARD.other);
  assert.ok(rowBudget(900, { lead: true, others: 1 }) < rowBudget(900, { lead: true }));
});

test('the header shows date and time, and weather only for a chosen place, never asking for one', () => {
  const now = new Date(2026, 11, 21, 9, 41).getTime();
  const hour = (h, degrees, sky) => ({ at: new Date(2026, 11, 21, h).getTime(), degrees, sky, isDay: true });
  const weather = { place: 'Selby Quay', hours: [hour(9, 3.2, 'rain')], ahead: [hour(12, 5, 'cloudy'), hour(15, 6, 'clear')], tomorrow: { high: 7, low: 2, sky: 'clear', isDay: true } };
  const without = renderBoardHeader({ server: { brief: { choices: {}, weather } }, panel: { order: [] } }, now);
  assert.match(without, /class="bh-date"[^>]*>Monday 21 December</);
  assert.match(without, /data-brief-clock>09:41</);
  assert.doesNotMatch(without, /class="bw"|place|weather|location/i);
  const withPlace = renderBoardHeader({ server: { brief: { choices: { place: { name: 'Selby Quay' } }, weather } }, panel: { order: ['weather'] } }, now);
  assert.match(withPlace, /class="bw" data-action="brief-weather"[^>]*aria-label="Weather in Selby Quay: 3°, Rain"/);
  assert.equal((withPlace.match(/class="bw-h"/g) || []).length, 2);
  assert.match(withPlace, /Tomorrow[\s\S]*<b>7°<\/b> <i>2°<\/i>/);
});

test('the clock changes only its own text node, on the minute', () => {
  const text = { nodeType: 3, nodeValue: '09:41' };
  const clockNode = { firstChild: text, set textContent(value) { throw new Error(`replaced with ${value}`); } };
  const root = { querySelectorAll: (css) => (css === '[data-brief-clock]' ? [clockNode] : []) };
  tickClock(root, new Date(2026, 11, 21, 9, 42).getTime());
  assert.equal(text.nodeValue, '09:42');
  assert.equal(clockNode.firstChild, text, 'the same text node');
  assert.equal(toNextMinute(new Date(2026, 11, 21, 9, 42, 30).getTime()), 30_005);
});

/** The made-up world of tools/design-world.mjs: two accounts, three calendars, reminders, a mixed feed, a place. */
async function openBoard(t, { width = 1440, height = 900, flags = [], before = '' } = {}) {
  const world = spawn(process.execPath, [fileURLToPath(new URL('../../tools/design-world.mjs', import.meta.url)), '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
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
  const browser = await openBrowser({ flags });
  t.after(() => browser.close());
  const page = await browser.page(`${origin}/brief`, {
    width, height, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)});${before}`,
  });
  await page.until(() => [...document.querySelectorAll('[aria-labelledby="part-needs"] .br')].filter((li) => li.getClientRects().length).length >= 2
    && document.querySelector('.bd-left') && document.querySelector('.bd-side'));
  return { page };
}

const visibleRows = (css) => [...document.querySelectorAll(css)].filter((li) => li.getClientRects().length).map((li) => li.dataset.id);

test('three columns from 1240 px of board, two below; the hover tray never covers the text; rows open and act in place', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const { page } = await openBoard(t);
  const columns = () => page.run(() => getComputedStyle(document.querySelector('.bd-cols')).gridTemplateColumns.split(' ').length);
  const boardWidth = () => page.run(() => document.querySelector('.bd-in').getBoundingClientRect().width);
  assert.equal(await columns(), 3);
  // The rule is the board's own width: find the window width at which the board is 1240 wide.
  const edge = Math.round(1440 - (await boardWidth()) + 1240);
  await page.resize(edge, 900);
  assert.equal(Math.round(await boardWidth()), 1240);
  assert.equal(await columns(), 3, 'three columns at 1240');
  await page.resize(edge - 1, 900);
  assert.equal(await columns(), 2, 'two columns at 1239');
  await page.resize(1440, 900);
  // At rest the page does not scroll, from a short laptop window up, in three columns and in two; no column runs past the bottom.
  const fits = () => page.run(() => {
    const memo = document.querySelector('.memo.bd-memo');
    const floor = memo.getBoundingClientRect().bottom - parseFloat(getComputedStyle(memo).paddingBottom) + 1;
    const over = ['.bd-left', '.bd-centre', '.bd-side', '.bd > :last-child'].filter((css) => (document.querySelector(css)?.getBoundingClientRect().bottom ?? 0) > floor);
    const info = ['.bd-left', '.bd-centre', '.bd-side', '.bd > :last-child'].map((css) => `${css} ${Math.round(document.querySelector(css)?.getBoundingClientRect().bottom)}`).join(', ') + ` floor ${Math.round(floor)} | ` + (document.querySelector('.bd-side')?.innerText.replace(/\s+/g, ' ').slice(0, 300) || '');
    return { scrolls: memo.scrollHeight > memo.clientHeight + 1, over, ...(over.length ? { info } : {}) };
  });
  for (const [width, height] of [[1440, 1000], [1440, 900], [1440, 800], [1440, 740], [1440, 700], [1440, 680], [1100, 1000], [1100, 900], [1100, 800], [1100, 760], [1100, 700], [1100, 680]]) {
    await page.resize(width, height);
    { const got = await fits(); assert.deepEqual({ scrolls: got.scrolls, over: got.over }, { scrolls: false, over: [] }, `${width} × ${height}: ${got.info}`); }
  }
  await page.resize(1440, 900);

  // Hover and focus: the tray takes the time's place in line 1 and covers neither the name nor lines 2 and 3.
  const rows = await page.run(visibleRows, '.bd .br');
  assert.ok(rows.length >= 4);
  for (const id of rows) {
    // The world is still sorting and summarising, so the page can be drawn again under the pointer: move until it holds.
    for (let tries = 0; tries < 5; tries += 1) {
      const where = await page.run((id) => {
        const row = document.querySelector(`.bd .br[data-id="${CSS.escape(id)}"]`);
        if (!row?.getClientRects().length) return null;
        row.scrollIntoView({ block: 'nearest' });
        const box = row.querySelector('.bl2').getBoundingClientRect();
        return { x: box.left + 10, y: box.top + box.height / 2 };
      }, id);
      if (!where) break;
      await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: where.x + tries, y: where.y });
      if (await page.run((id) => document.querySelector(`.bd .br[data-id="${CSS.escape(id)}"]`)?.matches(':hover'), id)) break;
    }
    if (!(await page.run((id) => document.querySelector(`.bd .br[data-id="${CSS.escape(id)}"]`)?.getClientRects().length, id))) continue;
    const check = await page.run((id) => {
      const row = document.querySelector(`.bd .br[data-id="${CSS.escape(id)}"]`);
      const rect = (el) => el && el.getClientRects().length ? el.getBoundingClientRect() : null;
      const tray = rect(row.querySelector('.btr'));
      const meets = (a, b) => a && b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const line1 = rect(row.querySelector('.bl1'));
      return {
        hovered: row.matches(':hover'), tray: Boolean(tray), time: Boolean(rect(row.querySelector('.bl1 time'))),
        inLine1: tray && tray.top >= line1.top - 6 && tray.bottom <= line1.bottom + 6,
        covers: ['.bl1 > b', '.bl2', '.bl3'].filter((css) => meets(tray, rect(row.querySelector(css)))),
        inRow: tray && tray.right <= row.getBoundingClientRect().right + 1,
      };
    }, id);
    assert.equal(check.hovered, true, `${id} hovered`);
    assert.deepEqual(check, { hovered: true, tray: true, time: false, inLine1: true, covers: [], inRow: true }, id);
  }
  await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
  await page.run((id) => document.querySelector(`.bd .br[data-id="${CSS.escape(id)}"] .bo-open`).focus(), rows[0]);
  assert.equal(await page.run((id) => Boolean(document.querySelector(`.bd .br[data-id="${CSS.escape(id)}"] .btr`).getClientRects().length), rows[0]), true, 'the tray shows for the keyboard too');

  // A mail opens in place with Send, Later and Archive, a reply ready, and a way on to Mail.
  const [mail] = await page.run(visibleRows, '[aria-labelledby="part-needs"] .br[data-kind="mail"]');
  await page.click(`.bd .br[data-id="${mail}"] .bo-open`);
  const sheet = `.bd .bo[data-open][data-id="${mail}"]`;
  await page.until((css) => document.querySelector(css), sheet);
  assert.deepEqual(await page.run((css) => [...document.querySelectorAll(`${css} .bo-acts button`)].map((b) => b.textContent.trim()), sheet), ['Send', 'Later', 'Archive', 'Ask', 'Open in Mail']);
  await page.until((css) => document.querySelector(`${css} .reply-box #draft-text`), sheet);
  assert.equal(await page.run(() => location.pathname), '/brief');
  // Later offers the times Mail offers.
  await page.click(`${sheet} [data-menu="mailLater"]`);
  await page.until(() => document.querySelector('[role="menu"] [role="menuitem"]'));
  await page.press('Escape');
  // Escape on the sheet closes it; Enter opens it again.
  await page.run((css) => document.querySelector(`${css} .bd-x`).focus(), sheet);
  await page.press('Escape');
  await page.until((id) => !document.querySelector(`.bd .bo[data-open][data-id="${id}"]`) && document.querySelector(`.bd .br[data-id="${id}"]`), mail);
  await page.run((id) => document.querySelector(`.bd .br[data-id="${CSS.escape(id)}"] .bo-open`).focus(), mail);
  await page.press('Enter');
  await page.until((css) => document.querySelector(css), sheet);
  // Archive from the open row: gone at once, before anything is drawn again, and archived in Mail.
  assert.equal(await page.run((css) => { document.querySelector(`${css} [data-action="brief-row-done"]`).click(); return document.querySelector(css); }, sheet), null);
  await page.until((id) => !document.querySelector(`.bd [data-id="${id}"]`), mail);

  // A feed row opens in place with Read, Save and Done; Save marks it, Done takes it out at once.
  const feedRows = await page.run(visibleRows, '[aria-labelledby="part-picks"] .br[data-kind="feed"]');
  assert.ok(feedRows.length >= 1, 'a feed row to open');
  const [story] = feedRows;
  await page.click(`.bd .br[data-id="${story}"] .bo-open`);
  const feedSheet = `.bd .bo[data-open][data-id="${story}"]`;
  await page.until((css) => document.querySelector(css), feedSheet);
  assert.deepEqual(await page.run((css) => [...document.querySelectorAll(`${css} .bo-acts button`)].map((b) => b.textContent.trim()).slice(0, 3), feedSheet), ['Read', 'Save', 'Done']);
  await page.click(`${feedSheet} [data-action="brief-row-save"]`);
  await page.until((css) => document.querySelector(`${css} [data-action="brief-row-save"]`)?.getAttribute('aria-pressed') === 'true', feedSheet);
  assert.equal(await page.run((css) => { document.querySelector(`${css} [data-action="brief-row-done"]`).click(); return document.querySelector(css); }, feedSheet), null);
  await page.until((id) => !document.querySelector(`.bd [data-id="${id}"]`), story);
  assert.equal(await page.run(() => location.pathname), '/brief');

  // Read goes to the item in its list, selected; Back to Brief comes back.
  const [next] = await page.run(visibleRows, '[aria-labelledby="part-picks"] .br[data-kind="feed"]');
  if (next) {
    await clickStill(page, `.bd .br[data-id="${next}"] .bo-open`);
    await page.until((id) => document.querySelector(`.bd .bo[data-open][data-id="${id}"]`), next);
    await clickStill(page, `.bd .bo[data-open][data-id="${next}"] [data-action="brief-row-go"]`);
    await page.until(() => location.pathname !== '/brief');
    await page.until((id) => document.querySelector(`.lp [data-id="${id}"]:is(.on, .is-selected), .lp .on [data-id="${id}"], .lp [aria-current="true"][data-id="${id}"]`) || document.querySelector('.detail-col:not(.is-empty)'), next);
    await page.click('[data-action="back-to-brief"]');
    await page.until(() => location.pathname === '/brief' && document.querySelector('.bd .bh'));
  }
  assert.deepEqual(page.problems, []);
});

test('a tile plays its episode in the mini player, and a video in the side panel that keeps playing in the corner', { skip: NO_BROWSER || !hasOpenssl(), timeout: 180_000 }, async (t) => {
  // The world's episodes live at https://media.example, which audio-host.mjs serves from this computer.
  const host = await startAudioHost(t);
  const { page } = await openBoard(t, { flags: host.flags, before: `window.__media = [];
    window.Audio = new Proxy(window.Audio, { construct(target, args, next) { const el = Reflect.construct(target, args, next); window.__media.push(el); return el; } });` });
  // The video is one the person started yesterday, so it is the tile to continue; the podcast comes with the Brief.
  await page.until(() => document.querySelector('.mt-pill.p-podcast'));
  await page.run(async () => {
    const token = sessionStorage.getItem('counterphase.web.server.token.v1');
    const call = (path, body) => fetch(path, { method: body ? 'POST' : 'GET', headers: { 'X-Counterphase-Token': token, 'Content-Type': 'application/json', Accept: 'application/json' }, body: body && JSON.stringify(body) }).then((answer) => answer.json());
    const { items } = await call('/api/items');
    const film = items.find((item) => item.title === 'A walk along the harbour wall');
    await call('/api/sources/position', { id: film.id, positionSec: 60 });
  });
  await page.until(() => document.querySelector('.mt-pill.p-video'));
  const look = () => page.run(() => {
    const media = [...window.__media, ...document.querySelectorAll('video')];
    const at = (tag) => media.filter((one) => one.tagName === tag && one.currentSrc).map((one) => ({ playing: !one.paused, time: one.currentTime }))[0] || null;
    const live = [...document.querySelectorAll('.now-card')].find((one) => one.getClientRects().length);
    const stage = document.querySelector('.video-stage')?.getBoundingClientRect();
    return {
      audio: at('AUDIO'), video: at('VIDEO'), panel: document.querySelector('.app-root').dataset.panel, where: document.querySelector('.app-root').dataset.video || '',
      nowIn: live ? (live.closest('[data-part="panel"]') ? 'panel' : 'page') : '', nowVideo: Boolean(live?.classList.contains('now-video')),
      tiles: [...document.querySelectorAll('.mt2')].map((one) => one.querySelector('.mt-pill')?.textContent.trim() + (one.textContent.includes('In the mini player') ? ' · mini' : '')),
      corner: stage ? [Math.round(stage.left), Math.round(stage.top), Math.round(stage.width), Math.round(stage.right), Math.round(stage.bottom)] : null,
      viewport: [innerWidth, innerHeight],
    };
  });
  const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // The video: it plays in the side panel.
  await page.run(() => document.querySelector('.mt-pill.p-video').click());
  await page.until(() => [...document.querySelectorAll('video')].some((one) => !one.paused && one.currentTime > 1));
  let now = await look();
  assert.deepEqual({ video: now.video.playing, panel: now.panel, nowIn: now.nowIn, nowVideo: now.nowVideo }, { video: true, panel: 'open', nowIn: 'panel', nowVideo: true });
  assert.ok(now.tiles.some((one) => one === 'Pause · mini'), now.tiles.join(' | '));

  // Another item opens from the Brief: the video plays on beside it; with the panel closed it moves to a clear corner inside the window.
  await page.run(() => [...document.querySelectorAll('.bd .br')].find((row) => row.getClientRects().length).querySelector('.bo-open').click());
  await page.until(() => document.querySelector('.bo[data-open] [data-action="brief-row-go"]'));
  await page.run(() => document.querySelector('.bo[data-open] [data-action="brief-row-go"]').click());
  await page.until(() => location.pathname !== '/brief');
  await page.click('[data-action="toggle-panel"]');
  await page.until(() => document.querySelector('.app-root').dataset.panel === 'closed');
  await later(800);
  now = await look();
  assert.equal(now.video.playing, true, 'still playing');
  assert.equal(now.where, 'small', 'in the mini player');
  assert.ok(
    now.corner && now.corner[0] >= 0 && now.corner[1] >= 0 && now.corner[2] >= 200
      && now.corner[3] <= now.viewport[0] && now.corner[4] <= now.viewport[1],
    `fully inside the window in a corner: ${now.corner} within ${now.viewport}`,
  );

  // Back in the Brief, the podcast: it really plays (its clock moves) in the mini player, and the video gives way.
  await page.run(() => [...document.querySelectorAll('[data-action="back-to-brief"]')].find((one) => one.getClientRects().length).click());
  await page.until(() => location.pathname === '/brief' && document.querySelector('.mt-pill.p-podcast'));
  await page.run(() => document.querySelector('.mt-pill.p-podcast').click());
  await page.until(() => window.__media.some((one) => !one.paused && one.currentTime > 1));
  now = await look();
  const heard = now.audio.time;
  await later(1500);
  now = await look();
  assert.equal(now.audio.playing, true);
  assert.ok(now.audio.time > heard + 0.5, `the episode moves on: ${heard} → ${now.audio.time}`);
  assert.equal(now.video?.playing ?? false, false, 'one thing plays at a time');
  assert.ok(now.nowIn, 'the player shows it');
  assert.ok(now.tiles.includes('Pause · mini'), now.tiles.join(' | '));
});


test('Waiting and Worth opening sheets fit the live Brief at both laptop sizes', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const { page } = await openBoard(t);
  for (const [width, height] of [[1440, 900], [1280, 800]]) {
    await page.resize(width, height);
    for (const [section, expected] of [
      ['part-needs', ['Send', 'Later', 'Archive', 'Ask', 'Open in Mail']],
      ['part-picks', ['Read', 'Save', 'Done']],
    ]) {
      const group = '[aria-labelledby="' + section + '"]';
      await page.until((group) => [...document.querySelectorAll(group + ' .bo-open')].some(button => button.checkVisibility()), group);
      await clickStill(page, group + ' .bo-open');
      const sheet = group + ' .bo[data-open]';
      await page.until(sheet => document.querySelector(sheet + ' .bo-acts button')?.checkVisibility(), sheet);
      const layout = await page.run((sheet) => {
        const panel = document.querySelector(sheet);
        const memo = panel.closest('.bd-memo');
        const bounds = panel.getBoundingClientRect();
        // The column scrolls when the sheet is taller than its room; nothing of the sheet falls outside its border.
        const spilled = [...panel.querySelectorAll('.bo-body *')].some(one => one.getBoundingClientRect().bottom > bounds.bottom + 1);
        const actions = [...panel.querySelectorAll('.bo-acts button')].map(button => {
          button.scrollIntoView({ block: 'nearest' });
          const box = button.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return { name: button.textContent.trim(), reachable: Boolean(button.contains(hit)) };
        });
        return { path: location.pathname, scroll: memo.scrollHeight - memo.clientHeight, spilled, actions };
      }, sheet);
      const where = section + ' at ' + width + ' × ' + height;
      assert.equal(layout.path, '/brief', where);
      assert.ok(layout.scroll <= 1, where + ' page scrolls: ' + layout.scroll);
      assert.equal(layout.spilled, false, where + ' outside the sheet');
      assert.deepEqual(layout.actions.slice(0, expected.length), expected.map(name => ({ name, reachable: true })), where);
      await clickStill(page, sheet + ' .bd-x');
      await page.until(sheet => !document.querySelector(sheet), sheet);
    }
  }

  // The owner's case: Getting started at the foot, a short window, and Reply pressed. Send comes into view, the whole
  // reply can be reached by wheel and keys, and nothing of it lies outside its card or under Getting started.
  for (const [width, height] of [[1280, 740], [1440, 830]]) {
    const where = `${width} × ${height}`;
    await page.resize(width, height);
    await page.until(() => document.querySelector('details[data-key="brief-setup"]')?.checkVisibility());
    const id = await page.until(() => [...document.querySelectorAll('[aria-labelledby="part-needs"] .br[data-kind="mail"]')].find((row) => row.checkVisibility())?.dataset.id);
    await page.run((id) => document.querySelector(`.br[data-id="${id}"] [data-action="brief-row-reply"]`).click(), id);
    const card = `.bo[data-id="${id}"]`;
    const send = `${card} [data-action="brief-row-send"]`;
    const hits = (css) => page.run((css) => {
      const box = document.querySelector(css).getBoundingClientRect();
      return document.querySelector(css).contains(document.elementFromPoint(box.left + box.width / 2, box.bottom - 3));
    }, css);
    await page.until((css) => document.activeElement?.matches(`${css} #draft-text`), card);
    await page.until((css) => {
      const button = document.querySelector(css);
      const box = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.left + box.width / 2, box.bottom - 3));
    }, send);
    const got = await page.run((css) => {
      const card = document.querySelector(css);
      const edge = card.getBoundingClientRect();
      const rows = card.closest('.bd-rowsbox');
      const outside = [...card.querySelectorAll('.reply-box, .reply-box *, .bo-acts, .bo-acts *')].filter((one) => {
        const box = one.getBoundingClientRect();
        return box.width && !one.closest('mail-body-editor *') && (box.bottom > edge.bottom + 1 || box.top < edge.top - 1 || box.right > edge.right + 1);
      }).map((one) => one.className || one.tagName);
      const memo = card.closest('.bd-memo');
      return {
        outside, editor: card.querySelector('#draft-text').offsetHeight,
        overBar: rows.getBoundingClientRect().bottom > document.querySelector('details[data-key="brief-setup"]').getBoundingClientRect().top + 1,
        page: memo.scrollHeight - memo.clientHeight, taller: rows.scrollHeight > rows.clientHeight + 1,
        count: [...document.querySelectorAll('[aria-labelledby="part-needs"] .bd-count .bd-c')].find((one) => one.checkVisibility())?.textContent,
      };
    }, card);
    assert.deepEqual(got.outside, [], where);
    assert.ok(got.editor >= 120, `${where}: the editor is ${got.editor} high`);
    assert.equal(got.overBar, false, `${where}: under Getting started`);
    assert.ok(got.page <= 1, `${where}: the page scrolls ${got.page}`);
    assert.doesNotMatch(got.count, /^0 of/, where);
    if (height === 740) assert.equal(got.taller, true, `${where}: the case is a card taller than its room`);
    if (got.taller) {
      // Up to its first line by the wheel, and down again to Send by the keyboard.
      const at = await page.run((css) => { const box = document.querySelector(css).closest('.bd-rowsbox').getBoundingClientRect(); return { x: box.left + 30, y: box.top + 40 }; }, card);
      await page.call('Input.dispatchMouseEvent', { type: 'mouseWheel', ...at, deltaX: 0, deltaY: -2000 });
      await page.until((css) => document.querySelector(css).closest('.bd-rowsbox').scrollTop === 0, card);
      await page.run((css) => document.querySelector(`${css} .bd-x`).focus(), card);
      for (let n = 0; n < 6 && !(await hits(send)); n += 1) {
        await page.press('PageDown');
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      assert.equal(await hits(send), true, `${where}: Send is reached with Page Down`);
    }
    await page.run((css) => { document.querySelector(css).addEventListener('click', (event) => { event.stopImmediatePropagation(); event.preventDefault(); globalThis.sendClicked = true; }, { capture: true, once: true }); globalThis.sendClicked = false; }, send);
    await page.click(send);
    assert.equal(await page.run(() => globalThis.sendClicked), true, `${where}: the click lands on Send`);
    await page.click(`${card} .bd-x`);
    await page.until((css) => !document.querySelector(css), card);
  }
  assert.deepEqual(page.problems, []);
});

test('Minimal keeps a few rows of each part, and never cuts a pin, mail due today or the open row', () => {
  const now = new Date(2026, 11, 22, 9, 0).getTime();
  const mail = (id, at) => ({ id, kind: 'mail', body: '', mail: at ? { sourceDeadline: { at } } : {} });
  const waiting = [mail('a'), mail('b'), mail('c'), mail('today', new Date(2026, 11, 22, 17, 0).getTime()), mail('later', new Date(2026, 11, 28).getTime())];
  const worth = [{ id: 'w1' }, { id: 'w2' }, { id: 'w3' }, { id: 'pin', pinned: true }];
  const ids = (rows) => rows.map(({ id }) => id);
  const got = minimalRows({ briefOpenId: 'w3' }, { waiting, worth, fromMail: [mail('f1'), mail('f2')] }, now);
  assert.deepEqual([ids(got.waiting), ids(got.worth), ids(got.fromMail)], [['a', 'today'], ['w3', 'pin'], ['f1']]);
  assert.deepEqual(ids(minimalRows({}, { waiting }, now).waiting), ['a', 'today']);
  assert.deepEqual(ids(minimalRows({}, { worth }, now).worth), ['w1', 'pin']);
});

test('the Brief follows “Show: Minimal · Balanced · More”, and every part keeps its way to the rest', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const { page } = await openBoard(t, { height: 1000 });
  const parts = () => page.run(() => {
    const seen = (css) => [...document.querySelectorAll(css)].filter((one) => one.getClientRects().length).length;
    const has = (id) => Boolean(document.querySelector(`[aria-labelledby="${id}"] .bd-all`));
    return {
      waiting: seen('[aria-labelledby="part-needs"] .br'), worth: seen('[aria-labelledby="part-picks"] .br'),
      trending: seen('.bd-trend .tr'), media: seen('.mt2'), social: seen('.so'), reminders: seen('.bd-rem .ck'),
      links: [has('part-needs'), has('part-picks')],
    };
  });
  const choose = async (label) => {
    await page.click('[data-menu="briefOptions"]');
    await page.until(() => document.querySelector('.pop-seg'));
    await page.run((name) => [...document.querySelectorAll('.pop-seg button')].find((button) => button.textContent === name).click(), label);
  };
  const balanced = await parts();
  await choose('Minimal');
  await page.until(() => document.querySelectorAll('.mt2').length <= 2);
  const minimal = await parts();
  // A mail that is due today stays beside the two, so Waiting for you is at most three in this world.
  assert.ok(minimal.waiting >= 1 && minimal.waiting <= 3 && minimal.waiting <= balanced.waiting, JSON.stringify({ balanced, minimal }));
  for (const [part, most] of Object.entries({ worth: MINIMAL.worth, trending: MINIMAL.trending, media: MINIMAL.media, social: MINIMAL.social, reminders: MINIMAL.reminders })) {
    assert.ok(minimal[part] <= most, `${part}: ${JSON.stringify({ balanced, minimal })}`);
  }
  assert.ok(balanced.waiting > minimal.waiting && balanced.media > minimal.media, JSON.stringify({ balanced, minimal }));
  assert.deepEqual(minimal.links, [true, true]);
  await choose('More');
  await page.until((count) => document.querySelectorAll('.mt2').length === count, balanced.media);
  assert.deepEqual(await parts(), balanced, 'Show more is what the window holds, as Balanced is');
  console.log('BOARD', JSON.stringify({ balanced, minimal }));
});

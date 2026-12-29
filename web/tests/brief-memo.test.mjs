import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { serverIndexHtml } from '../server/live-server.mjs';
import { createStaticServer } from '../serve.mjs';
import { memoOf, renderMemo } from '../src/places/brief/memo.js';
import { CHROME, openBrowser } from './browser.mjs';

const HOUR = 3_600_000;
const now = Date.now();
const publishedAt = now - HOUR;
const item = (id, title, fields = {}) => ({
  id, title, status: 'active', kind: 'reading', priority: 'normal', author: '', body: '', gist: '',
  sourceLabel: '', avatarInitials: '', avatarTone: 'teal', timestampLabel: 'Today', chips: [],
  sourceUrl: `https://${id}.example/story`, publishedAt, sortOrder: 1, ...fields,
});
const evidence = (source, quote, phrases = []) => ({ type: 'article', source, phrases, passages: [{ quote }] });
const ferry = ['winter night ferry', 'crossing from wharf nine'];
const crossing = item('ferry', 'A later crossing from Wharf Nine', {
  sourceLabel: 'Quayside Journal', author: 'Ada Vale',
  storyEvidence: evidence('quayside', 'The last winter sailing leaves forty minutes later on Mondays and Thursdays.', ferry),
});
const cyclists = item('cycle', 'Space for cycles on the night ferry', {
  author: 'Kit Rowan', sourceLabel: 'The Wharf Gazette',
  storyEvidence: evidence('wharf', 'Six spaces on the final boat will stay open for people without a reservation.', ferry),
});
const walk = item('walk', 'The lock cottages along the canal', {
  kind: 'podcast', sourceLabel: 'Footpath Radio', media: { url: 'https://footpath.example/canal.mp3' },
  transcript: [{ text: 'Two of the old lock cottages are visible from the towpath.' }],
  storyEvidence: { type: 'transcript', source: 'footpath', passages: [{ quote: 'Two of the old lock cottages are visible from the towpath.', speaker: 'Nell Hart', timeSec: 42 }] },
});
const garden = item('garden', 'A rain garden at Cedar Court', {
  sourceLabel: 'Plot Notes', gist: 'A planted basin catches rain from the community hall roof.', summaryBy: 'fixture',
});
const film = item('film', 'Making seed trays from offcuts', {
  kind: 'video', sourceLabel: 'Small Workshop',
  storyEvidence: evidence('workshop', 'A narrow slot holds each corner together without glue.'),
});
const feed = [garden, cyclists, walk, crossing, film];

test('memo uses existing groups and favourite order, keeping each perspective attributed and opening its own source', () => {
  const secret = { ...crossing, id: 'private', private: true };
  const local = { ...crossing, id: 'local', localLabel: { localOnly: true } };
  const hidden = { ...crossing, id: 'hidden', hiddenBy: 'rule' };
  const lowered = { ...crossing, id: 'lowered', lowered: true };
  const state = { feed: { favourites: ['Quayside Journal'] }, isReadOnly: true };
  const { stories, later } = memoOf(state, [...feed, secret, local, hidden, lowered]);
  assert.deepEqual(stories.map((group) => group.map(({ id }) => id)), [['ferry', 'cycle'], ['garden'], ['walk']]);
  assert.deepEqual(later.map(({ id }) => id), ['film', 'private', 'local', 'hidden', 'lowered']);
  const html = renderMemo(state, stories, '');
  assert.match(html, /data-id="ferry".*Ada Vale[\s\S]*forty minutes later[\s\S]*data-id="cycle".*Kit Rowan/);
  assert.match(html, /AI summary · <\/span>A planted basin/);
  assert.doesNotMatch(html, /data-action="(?:pod-play|story-play-excerpt|open-menu)"/);
});

test('offline Brief trial opens sources and retains actions across laptop and narrow layouts', { skip: !CHROME }, async (t) => {
  const event = item('event', 'Review the library proof', { kind: 'event', extra: { startsAt: Math.max(new Date(now).setHours(0, 0, 0, 0), now - 60_000), endsAt: now + HOUR, place: 'Print room' } });
  const letter = item('letter', 'The February seed list', { kind: 'mail', author: 'Pip at Seed Library',
    mail: { box: 'inbox', group: 'news', category: 'newsletter', account: 'mail:trial', worthReading: true } });
  const snapshot = {
    format: 'counterphase-server-snapshot-1', revision: 'trial', briefDateLabel: 'Friday 18 December',
    items: [...feed, event, letter], checks: [], needs: [
      { id: 'task-a', kind: 'reminder', open: 'event', title: 'Confirm the library booking', detail: 'Before noon' },
      { id: 'task-b', kind: 'reminder', open: 'event', title: 'Collect the hall keys', detail: 'From the library desk' },
    ],
    chosen: { modules: [{ id: 'reminders', on: true }] },
    modules: {
      ai: { state: 'ready', frontPage: { id: 'trial', preparing: false, top: [garden.id, cyclists.id, walk.id], more: [crossing.id, film.id] } },
      sources: { favourites: ['Quayside Journal'] },
      mail: { accounts: 1, list: [{ source: 'mail:trial', label: 'Trial Mail', ai: 'agent', state: 'ok' }] },
      reminders: { done: [], open: [{ id: 'keys', title: 'Return the greenhouse keys', due: 'Tomorrow' }] },
      brief: { greeting: 'Good afternoon', choices: { place: 'Cedar Court', unit: 'c' },
        weather: { place: 'Cedar Court', hours: [{ degrees: 8, sky: 'cloudy', isDay: true }] } },
    },
  };
  const assets = createStaticServer();
  const index = serverIndexHtml(await readFile(new URL('../index.html', import.meta.url), 'utf8'));
  const server = createServer((req, res) => {
    if (req.url === '/brief') {
      res.writeHead(200, { 'content-type': 'text/html' }).end(index);
    } else if (req.url === '/src/state/serverMode.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end('export const SERVER_MODE = { enabled: true };');
    } else if (req.url.startsWith('/api/')) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(req.url.startsWith('/api/items') ? snapshot : { ok: true }));
    } else {
      assets.emit('request', req, res);
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const host = `127.0.0.1:${server.address().port}`;
  const browser = await openBrowser({ flags: [
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-quic',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND',
    '--proxy-server=http://trial-proxy.invalid:1', `--proxy-bypass-list=<-loopback>;${host}`,
  ] });
  t.after(() => browser.close());
  const screenshots = process.env.BRIEF_SCREENSHOTS;
  if (screenshots) await mkdir(screenshots, { recursive: true });
  for (const [width, height] of [[1280, 900], [390, 844], [320, 800]]) {
    for (const theme of ['light', 'paper', 'black', 'graphite']) {
      const isDark = theme === 'black' || theme === 'graphite';
      const page = await browser.page(`http://${host}/brief`, {
        width, height, isDark, before: `sessionStorage.setItem('counterphase.web.server.token.v1', 'trial'); localStorage.setItem('counterphase.web.theme.v1', '${theme}')`,
      });
      try {
        await page.until(() => Boolean(document.querySelector('.brief-paper')));
      } catch (error) {
        throw new Error(`${error.message}\n${await page.run(() => document.body.innerText.slice(0, 800))}\n${page.problems.slice(0, 6).join('\n')}`);
      }
      assert.deepEqual(await page.run(() => [...document.querySelectorAll('.brief-memo-list > li:first-child .brief-citation')].map(({ dataset }) => dataset.id)), ['ferry', 'cycle']);
      assert.equal(await page.run(() => document.documentElement.dataset.theme), theme);
      const layout = await page.run(() => {
        const lead = document.querySelector('.brief-lead').getBoundingClientRect();
        const next = document.querySelector('.brief-follow-ups').getBoundingClientRect();
        const paper = document.querySelector('.brief-paper').getBoundingClientRect();
        const rail = document.querySelector('.brief-rail').getBoundingClientRect();
        const column = document.querySelector('.feed-col');
        return {
          paired: next.left >= lead.right,
          below: rail.top >= paper.bottom,
          centred: Math.abs(paper.left + paper.right - 2 * column.getBoundingClientRect().left - column.clientWidth) < 4,
          overflow: column.scrollWidth > column.clientWidth,
        };
      });
      assert.deepEqual(layout, { paired: width >= 1280, below: true, centred: true, overflow: false });
      assert.match(await page.run(() => document.querySelector('.brief-rail').textContent), /8° Cloudy[\s\S]*Print room[\s\S]*Return the greenhouse keys[\s\S]*Making seed trays[\s\S]*February seed list/);
      if (screenshots && width !== 320) await page.picture(path.join(screenshots, `brief-${width}-${theme}.png`));
      await page.click('.brief-citation[data-id="cycle"]');
      await page.until(() => location.pathname.startsWith('/feed'));
      assert.equal(await page.run(() => Boolean(document.querySelector('[data-action="back-to-brief"]'))), true);
      await page.run(() => history.back());
      await page.until(() => Boolean(document.querySelector('.brief-paper')));
      assert.match(await page.run(() => document.querySelector('#item-walk .brief-formats').innerText), /Read transcript[\s\S]*Listen[\s\S]*Play from 0:42/);
      assert.deepEqual(page.problems, []);
      await page.close();
    }
  }

  snapshot.items.push(item('post', 'Towpath update', { kind: 'social', author: 'Kit Rowan', body: 'The eastern towpath is open again.' }));
  const slots = [[7, 0], [12, 30], [18, 0]].map(([hours, minutes]) => new Date(now).setHours(hours, minutes, 0, 0));
  snapshot.modules.brief.edition = {
    slots, slot: slots[1], cutoff: slots[1] - 360000, writer: 'Synthetic writer',
    history: [{ slot: slots[0], at: slots[0], paragraphs: [{ section: 'news', text: 'The early ferry is on time.', ids: ['ferry'] }] }],
    state: 'ready', at: now, paragraphs: [
      { section: 'day', text: 'The library proof is due in the print room.', ids: ['event'] },
      { section: 'mail', text: 'Pip sent the February seed list.', ids: ['letter'] },
      { section: 'news', text: 'The last ferry runs later, with six spaces held for cyclists.', ids: ['ferry', 'cycle'] },
      { section: 'media', text: 'Two lock cottages remain visible from the towpath.', ids: ['walk'] },
      { section: 'social', text: 'Kit Rowan reports that the eastern towpath has reopened.', ids: ['post'] },
    ],
  };
  for (const [width,theme] of [1280,320].flatMap(w => ['light','paper','black','graphite'].map(t => [w,t]))) {
    const page = await browser.page(`http://${host}/brief`, {
      width, height: 850, isDark: ['graphite','black'].includes(theme),
      before: `sessionStorage.setItem('counterphase.web.server.token.v1','trial'); localStorage.setItem('counterphase.web.theme.v1','${theme}')`,
    });
    await page.until(() => document.querySelector('.written-edition'));
    assert.deepEqual(await page.run(() => [
      document.querySelectorAll('.edition-copy').length, document.querySelectorAll('.brief .item-card').length,
      document.querySelector('.feed-col').scrollWidth > document.querySelector('.feed-col').clientWidth,
    ]), [5,0,false]);
    assert.equal(await page.run(() => document.querySelector('.edition-line .now-weather').offsetWidth > 0), true);
    assert.equal(await page.run(() => document.documentElement.dataset.theme), theme);
    if (screenshots) await page.picture(path.join(screenshots, `edition-${width}-${theme}.png`));
    await page.run(() => document.querySelector('.edition-copy [data-id="cycle"]').scrollIntoView({block:'center'}));
    await page.click('.edition-copy [data-id="cycle"]');
    await page.until(() => location.pathname.startsWith('/feed'));
    assert.deepEqual(page.problems, []);
    await page.close();
  }

  const phase6 = process.env.PHASE6_CAPTURES;
  const written = snapshot.modules.brief.edition;
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    for (const status of ['ready', 'writing', 'unavailable']) {
      snapshot.modules.brief.edition = { ...written, state: status, stale: status !== 'ready' };
      const page = await browser.page(`http://${host}/brief`, { width, height,
        before: "sessionStorage.setItem('counterphase.web.server.token.v1','trial'); localStorage.setItem('counterphase.web.theme.v1','light')" });
      await page.until(() => document.querySelectorAll('.edition-copy').length === 5);
      if (phase6) await page.picture(path.join(phase6, `brief-full-${status}-${width}.png`));
      if (status === 'ready') {
        await page.click(`[data-slot="${slots[0]}"]`);
        await page.until(() => document.querySelector('.edition-copy').textContent.includes('early ferry'));
        assert.equal(await page.run(() => document.querySelector('[data-action="brief-edition-slot"]:disabled').textContent), '18:00');
        await page.click(`[data-slot="${slots[1]}"]`);
        await page.until(() => document.querySelectorAll('.edition-copy').length === 5);
      }
      await page.close();
    }
  }
  for (const status of ['writing', 'off', 'empty', 'unavailable']) {
    snapshot.modules.brief.edition = {state: status};
    const page = await browser.page(`http://${host}/brief`, { width: 390, height: 844,
      before: "sessionStorage.setItem('counterphase.web.server.token.v1','trial')",
    });
    await page.until(() => document.querySelector('.edition-status'));
    assert.equal(await page.run(() => Boolean(document.querySelector('.edition-status svg'))), status === 'writing');
    assert.equal(await page.run(() => document.querySelectorAll('.brief .item-card, .edition-copy').length), 0);
    await page.click('.written-edition [data-section="feed"]');
    await page.until(() => location.pathname.startsWith('/feed'));
    await page.close();
  }
});

/**
 * Pictures in lists stay put while the app works in the background (owner's report, 22 December 2026: "the images in the
 * social list keep blinking"). A real browser with motion on, a stand-in picture server that counts, invented data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import layout from '../server/modules/layout/index.mjs';
import { renderSenderMark } from '../src/places/mail/rows.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPaper, png } from './server-reading-helpers.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const pic = (name) => `https://pics.example/${name}.png`;
const NETWORKS = ['X', 'Bluesky', 'Mastodon'];
const START = Date.now();

const post = (n, more = {}) => ({
  externalId: `post-${n}`, url: `https://paper.example/post-${n}`, kind: 'social', itemType: 'post', title: `Post ${n}`, author: `Author ${n}`, sourceLabel: `Author ${n}`,
  body: `Words of post ${n} about the harbour.`, publishedAt: START - n * 7 * MINUTE, picture: pic(`post-${n}`),
  extra: { network: NETWORKS[n % 3], handle: `@author${n}`, avatar: pic(`face-${n}`) }, ...more,
});
const POSTS = Array.from({ length: 12 }, (_, n) => post(n + 1));
const MEDIA = [
  { externalId: 'article', kind: 'reading', itemType: 'article', title: 'The harbour clock', sourceLabel: 'Harbour Journal', picture: pic('article') },
  { externalId: 'podcast', kind: 'podcast', itemType: 'podcast', title: 'Listening to the tide', sourceLabel: 'The Long Tide', picture: pic('podcast'), media: { url: 'https://paper.example/tide.mp3', mimeType: 'audio/mpeg', durationSec: 2760 } },
  { externalId: 'video', kind: 'video', itemType: 'video', title: 'Along the harbour wall', author: 'Slow Boats', sourceLabel: 'Slow Boats', picture: pic('video'), media: { url: 'https://paper.example/walk.mp4', mimeType: 'video/mp4', durationSec: 1104, width: 1280, height: 720 } },
].map((item, n) => ({ author: 'Rosa Bell', body: 'The keeper checks the clock.', url: `https://paper.example/${item.externalId}`, publishedAt: START - (n + 1) * 5 * MINUTE, ...item }));
const NAMES = ['new', ...MEDIA.map(({ externalId }) => externalId), ...POSTS.flatMap((_, n) => [`post-${n + 1}`, `face-${n + 1}`]), 'post-new', 'face-new'];

/** In the page before it starts: its clock and its once-a-minute work are in the test's hands, and picture requests are counted. */
const BEFORE = `(() => {
  const now = Date.now; let ahead = 0; const minutes = [];
  Date.now = () => now() + ahead;
  const every = window.setInterval;
  window.setInterval = (work, ms, ...rest) => { if (ms === 60000) minutes.push(work); return every(work, ms, ...rest); };
  window.passMinute = () => { ahead += 60000; for (const work of minutes) work(); };
  const real = window.fetch; window.asked = [];
  window.fetch = (...args) => { const url = String(args[0]?.url || args[0]); if (url.includes('/reading/picture')) window.asked.push(url); return real(...args); };
})();`;

/** Runs in the page: counts what happens to the pictures of the rows that are there now. */
function watch(touched) {
  const root = document.querySelector('[data-part="list"]');
  const idle = (image) => !touched.some((words) => image.closest('article, li, button')?.textContent.includes(words));
  const images = [...root.querySelectorAll('[data-picture] img')].filter(idle);
  const places = images.map((image) => image.closest('[data-picture]'));
  const seen = { made: 0, regrouped: 0, moved: 0, faded: 0, lost: 0, changes: 0, samples: 0, stop: false, kinds: images.map((image) => image.closest('[data-feed-type]')?.className.match(/k-\w+/)?.[0]) };
  const keys = places.map((place) => place.dataset.key);
  const known = new Set(images);
  // Sorting puts a post in another section of the page. There it is drawn anew, which nobody may see either.
  const sectionOf = (one) => one.closest('section, details, .priority-list')?.className;
  const sections = new Map(places.map((place) => [place.dataset.picture, sectionOf(place)]));
  new MutationObserver((changes) => {
    seen.changes += changes.length;
    for (const { addedNodes } of changes) for (const node of addedNodes) {
      for (const image of node.nodeType === 1 ? [node, ...node.querySelectorAll('img')].filter((one) => one.matches('[data-picture] img')) : []) {
        const id = image.closest('[data-picture]')?.dataset.picture;
        if (known.has(image)) seen.moved += 1;
        else if (places.some((place) => place.dataset.picture === id)) seen[sectionOf(image) === sections.get(id) ? 'made' : 'regrouped'] += 1;
      }
    }
  }).observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
  root.addEventListener('animationstart', ({ target }) => { if (known.has(target)) seen.faded += 1; }, true);
  const look = () => {
    seen.samples += 1;
    const now = new Map([...root.querySelectorAll('[data-picture]')].map((place) => [place.dataset.key, place.querySelector('img')]));
    for (const key of keys) if (!now.get(key) || Number(getComputedStyle(now.get(key)).opacity) < 1) seen.lost += 1;
    if (!seen.stop) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
  window.askedBefore = window.asked.length;
  window.seen = seen;
  return images.length;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('background work leaves the pictures of untouched rows alone', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const job = { state: 'working', sorted: 0, total: 400, pending: 400 };
  const app = await openPaper(t, {
    entries: [], pages: Object.fromEntries(NAMES.map((name, n) => [pic(name), { status: 200, headers: { 'content-type': 'image/png' }, body: png(900, 600, [900, 600], [[40 + n * 5, 90, 120]]) }])),
    modules: [layout, { id: 'ai', start: async () => ({ status: () => ({ state: 'ready', mode: 'background', sortingJobs: { feed: { ...job } } }) }) }],
    seed: async (store) => {
      await store.upsertItems('saved:posts', POSTS);
      await store.upsertItems('saved:media', MEDIA);
    },
  });
  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  t.after(() => browser.close());
  await app.person('/api/items');
  const open = (address) => browser.page(`${app.origin}${address}`, { width: 1440, height: 1600, reduceMotion: false, before: `${BEFORE}sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})` });
  const results = {};
  let round = 0;

  /** Half a minute of work behind an open list, at speed. Each round changes, moves and takes away other posts. */
  async function check(name, address, view) {
    round += 1;
    const [exact, moved, gone] = [round + 5, 12, round];
    const page = await open(address);
    if (view) await page.click(`[data-action="feed-presentation"][data-view="${view}"]`);
    await page.until(() => document.querySelectorAll('[data-part="list"] [data-picture] img').length > 1);
    await wait(700);
    const watched = await page.run(watch, [exact, moved, gone].map((n) => `post ${n} about`));
    const poll = async () => { await page.run(() => void document.dispatchEvent(new Event('visibilitychange'))); await wait(60); };
    let quiet = 0;
    for (let n = 1; n <= 20; n += 1) {
      Object.assign(job, { sorted: job.sorted + 3, pending: job.pending - 3 });
      await poll();
      if (n === 5) quiet = await page.run(() => window.seen.changes);
      if (n === 6 || n === 14) await page.run(() => window.passMinute());
      // The exact words of a post on X come in, one post is new, one turns out not to exist, and one has another time.
      if (n === 9) await app.store.upsertItems('saved:posts', [post(exact, { body: `The exact words ${round}, on post ${exact} about it.` })]);
      if (n === 12) await app.store.upsertItems('saved:posts', [post(100 + round, { publishedAt: START + round * 1000, picture: pic('post-new'), extra: { network: 'X', handle: '@new', avatar: pic('face-new') } })]);
      if (n === 15) await app.store.removeSource('saved:posts', { only: (item) => item.body.includes(`post ${gone} about`), keepSaved: false });
      if (n === 17) await app.store.upsertItems('saved:posts', [post(moved, { publishedAt: START - round * 1000 })]);
    }
    await wait(500);
    const seen = await page.run(() => {
      window.seen.stop = true;
      const counts = {};
      for (const url of window.asked) counts[url] = (counts[url] || 0) + 1;
      return { ...window.seen, most: Math.max(...Object.values(counts)), sorting: document.body.innerText.match(/Sorting · \d+ of \d+/)?.[0], text: document.querySelector('[data-part="list"]').innerText };
    });
    const { text, kinds: _kinds, stop: _stop, ...numbers } = seen;
    t.diagnostic(`${name}: ${watched} pictures, changes from 5 sorting ticks ${quiet}, ${JSON.stringify(numbers)}`);
    results[name] = { ...seen, watched, quiet, exact: text.includes(`The exact words ${round},`), gone: !text.includes(`post ${gone} about`) };
    return page;
  }
  const cards = await check('Social cards', '/feed/social', 'cards');
  // Rows that are drawn anew show a picture that was here before in their very first frame.
  const again = await cards.run(() => {
    const ids = () => [...document.querySelectorAll('[data-part="list"] [data-picture][data-part="avatar"]')];
    const known = new Set(ids().filter((one) => one.querySelector('img')).map((one) => one.dataset.picture));
    const nodes = new Set(ids());
    document.querySelector('[data-action="feed-presentation"][data-view="list"]').click();
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
      const now = ids().filter((one) => known.has(one.dataset.picture));
      resolve({ drawnAnew: now.filter((one) => !nodes.has(one)).length, without: now.filter((one) => !one.querySelector('img')).length, fading: now.filter((one) => one.querySelector('img')?.getAnimations().length).length });
    })));
  });
  await cards.close();
  await (await check('Social list', '/feed/social', 'list')).close();
  await (await check('Feed cards', '/feed', 'cards')).close();
  await (await check('Listen & watch', '/feed/listen', 'list')).close();
  const last = await check('Brief', '/', '');
  const morphed = await last.run(checkMorph, renderSenderMark({ id: 'mail-1', kind: 'mail', author: 'Noor Halden', extra: { avatar: 'yes' }, mail: { from: 'noor@quay.example' } }, true));
  t.diagnostic(JSON.stringify({ again, morphed }));

  for (const [name, seen] of Object.entries(results)) {
    assert.ok(seen.watched && seen.samples > 30, name);
    assert.deepEqual({ made: seen.made, moved: seen.moved, faded: seen.faded, lost: seen.lost, most: seen.most, quiet: seen.quiet }, { made: 0, moved: 0, faded: 0, lost: 0, most: 1, quiet: 0 }, name);
    assert.ok(seen.sorting && seen.gone, name);
  }
  assert.ok(results['Social cards'].exact && results['Social list'].exact, 'the exact words came in');
  assert.ok(again.drawnAnew > 5, JSON.stringify(again));
  assert.deepEqual([again.without, again.fading], [0, 0]);
  // The server fetches a picture once for each of its two sizes: a lead card has the large one, a row the small one.
  for (const name of NAMES) assert.ok(app.asked(pic(name)) <= (name.startsWith('face-') ? 1 : 2), name);
  for (const kind of ['k-article', 'k-podcast', 'k-video', 'k-post']) assert.ok(results['Feed cards'].kinds.includes(kind), `${kind}: ${results['Feed cards'].kinds}`);
  assert.deepEqual(morphed, { wrong: [], tooMany: [], face: true });
});

/** Runs in the page: any new order gives the right page and moves only as many rows as it must; a sender's picture stays. */
async function checkMorph(sender) {
  const { morph } = await import('/src/shared/morph.js');
  const host = document.body.appendChild(document.createElement('div'));
  const row = (id) => `\n<article data-key="${id}">${id}</article>`;
  const wrong = [];
  const tooMany = [];
  for (const [from, to, most] of [
    ['abcdef', 'bcdef', 0], ['abcdef', 'xabcdef', 0], ['abcdef', 'fabcde', 1], ['abcdef', 'bcdefa', 1], ['abcdef', 'acxbdf', 1], ['abcdef', 'fedcba', 5], ['ab.cd', 'cd.ab', 2], ['.ab', 'ab.', 0], ['a.b.c', 'c.a', 1],
  ]) {
    const html = (order) => [...order].map((id) => (id === '.' ? '<p>between</p>' : row(id))).join('');
    morph(host, html(from));
    const before = Object.fromEntries([...host.querySelectorAll('article')].map((one) => [one.dataset.key, one]));
    const watcher = new MutationObserver(() => {});
    watcher.observe(host, { childList: true });
    morph(host, html(to));
    const moves = watcher.takeRecords().flatMap(({ addedNodes }) => [...addedNodes]).filter((one) => Object.values(before).includes(one)).length;
    watcher.disconnect();
    if (host.innerHTML !== html(to) || [...host.querySelectorAll('article')].some((one) => before[one.dataset.key] && before[one.dataset.key] !== one)) wrong.push(`${from} ${to} ${host.innerHTML}`);
    if (moves > most) tooMany.push(`${from} ${to} ${moves}`);
  }
  const mail = (words) => `<article data-key="mail">${sender}<b>${words}</b></article>`;
  morph(host, mail('12 min ago'));
  const image = new Image();
  host.querySelector('[data-picture]').replaceChildren(image);
  morph(host, mail('13 min ago'));
  const face = image.isConnected && host.textContent.includes('13 min');
  host.remove();
  return { wrong, tooMany, face };
}

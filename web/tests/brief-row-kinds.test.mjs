/**
 * Finding 75: the Brief's rows say at a glance what they are (a disc on the avatar and a word, in the kind's colour), mark
 * what came since the person last looked, and show one row for each author. Invented data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { BOARD, renderBriefRow } from '../src/places/brief/board.js';
import { onePerSource } from '../src/places/brief/picks.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';

const HOUR = 3_600_000;
const state = { items: [], felt: {}, isServerMode: true, isReadOnly: false, server: { mail: { list: [{ source: 'mail:a', label: 'Home' }, { source: 'mail:b', label: 'Office' }] } }, mail: { details: {}, drafts: {} }, feed: {}, shortcuts: {} };
const one = (kind, more = {}) => ({ id: `${kind}-1`, kind, status: 'active', title: 'A title', sourceLabel: 'Quay Courier', author: 'Rosa Bell', publishedAt: Date.now() - HOUR, extra: {}, ...more });

test('every kind has its disc and its word, and a post names its network', () => {
  const kinds = {
    'c-article': [one('reading'), 'Article'], 'c-podcast': [one('podcast'), 'Podcast'], 'c-video': [one('video'), 'Video'], 'c-newsletter': [one('reading', { itemType: 'newsletter' }), 'Newsletter'],
    'c-post n-x': [one('social', { extra: { network: 'X' } }), 'X'], 'c-post n-bluesky': [one('social', { extra: { network: 'Bluesky' } }), 'Bluesky'], 'c-post n-mastodon': [one('social', { extra: { network: 'Mastodon' } }), 'Mastodon'],
    'c-post': [one('social'), 'Post'],
  };
  for (const [name, [item, word]] of Object.entries(kinds)) {
    const html = renderBriefRow(state, item);
    assert.match(html, new RegExp(`<span class="bkb ${name}" aria-hidden="true">`), name);
    assert.match(html, new RegExp(`<span class="bk ${name}">.*?${word}</span>`), name);
  }
  const mail = renderBriefRow(state, one('mail', { author: 'Ines <ines@marlow.example>', mail: { box: 'inbox', account: 'mail:b' } }), { isNew: true });
  assert.match(mail, /class="bkb c-mail idc-2"/, 'the disc has the colour of the account');
  assert.match(mail, /<span class="bk-mail">Mail<\/span><span class="acct"/);
  assert.match(mail, /aria-label="New, Ines: /);
});

test('one row for each author: the first stays, and a pin holds its author’s place', () => {
  const list = [{ id: 1, by: 'a' }, { id: 2, by: 'a' }, { id: 3, by: 'b' }, { id: 4, by: 'b', pin: true }];
  assert.deepEqual(onePerSource(list, ({ by }) => by, ({ pin }) => pin).map(({ id }) => id), [1, 4]);
});

const words = 'The keeper checks the harbour clock each morning and writes the time in a book by the door. ';
const post = (network, author, handle, title) => ({ kind: 'social', itemType: 'post', author, sourceLabel: author, title, body: title, extra: { network, handle } });
const STORIES = {
  article: { kind: 'reading', itemType: 'article', sourceLabel: 'Harbour Journal', author: 'Rosa Bell', title: 'The new harbour clock keeps its own time', score: 96 },
  first: { ...post('X', 'Milan Okafor', '@milan', 'The footbridge opens on Saturday at nine, with music on the quay.'), score: 94 },
  again: { ...post('X', 'Milan Okafor', '@milan', 'Bring a coat on Saturday, the wind on the bridge is strong.'), score: 92 },
  letter: { kind: 'reading', itemType: 'newsletter', sourceLabel: 'Quay Dispatch', author: 'Hana Voss', title: 'Dispatch from the quay: the winter ferry returns', score: 90 },
  bluesky: { ...post('Bluesky', 'Noor Halden', '@noor.example', 'The winter ferry timetable is up. The 07:10 is gone and the 07:40 stays.'), score: 86 },
  mastodon: { ...post('Mastodon', 'Edda Lind', '@edda@quay.example', 'The harbour clock runs three minutes fast again. It is the cold.'), score: 84 },
};

test('new rows are marked until they are seen, one author has one row, and no row is taller', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  let store;
  const add = (...names) => store.upsertItems('saved:kinds', names.map((name) => {
    const { score: _, ...story } = STORIES[name];
    return { body: words.repeat(8), ...story, externalId: name, url: `https://paper.example/${name}`, publishedAt: Date.now() - (100 - STORIES[name].score) * 60_000 };
  }));
  const ask = ({ prompt }) => {
    const { mails, items } = JSON.parse(prompt);
    const made = mails ? mails.map(({ n, subject }) => ({ n, group: /Kitchen/.test(subject) ? 'reply' : 'good', line: 'A short line about this mail.' }))
      : (items || []).map(({ n, title, text }) => ({ n, importance: Object.values(STORIES).find((story) => `${title} ${text}`.includes(story.title))?.score ?? 20, why: 'The quay you follow has news.' }));
    return { tokens: [10, 10], text: JSON.stringify({ items: made }) };
  };
  const app = await startMailPage({ modules: [aiStandIn(ask), { id: 'kinds-seed', async start(ctx) { store = ctx.store; await add('article', 'first', 'again', 'letter'); return {}; } }] });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/brief`, { width: 1440, height: 1100, isDark: true, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});` });
  const rows = () => page.run(() => [...document.querySelectorAll('[aria-labelledby="part-picks"] .br')].filter((row) => row.getClientRects().length).map((row) => ({
    name: row.querySelector('.bl1 > b').textContent, isNew: row.classList.contains('is-new'), height: row.getBoundingClientRect().height, tip: row.querySelector('.bo-open').title,
    fill: getComputedStyle(row, '::before').opacity, title: Math.round(row.querySelector('.bl2').getBoundingClientRect().left), disc: getComputedStyle(row.querySelector('.bkb')).backgroundColor,
  })));
  const count = (n) => page.until((n) => [...document.querySelectorAll('[aria-labelledby="part-picks"] .br')].filter((row) => row.getClientRects().length).length === n, n);
  await count(3);
  const before = await rows();
  assert.deepEqual(before.map(({ name }) => name).sort(), ['Harbour Journal', 'Milan Okafor', 'Quay Dispatch'], 'the second post by one author waits in the Feed');
  assert.ok(before.every(({ isNew }) => !isNew), 'on the first Brief of a browser nothing is New');
  const kept = () => page.run(() => JSON.parse(localStorage.getItem('counterphase.web.view.v1') || '{}')['brief.seenRows'] || null);
  await page.until(() => JSON.parse(localStorage.getItem('counterphase.web.view.v1') || '{}')['brief.seenRows']);

  await add('bluesky', 'mastodon');
  await app.call('refresh', {}).catch(() => {});
  await count(5);
  await page.until(() => document.querySelectorAll('[aria-labelledby="part-picks"] .br.is-new').length === 2);
  if (process.env.BRIEF_KINDS_PICTURE) {
    await new Promise((resolve) => setTimeout(resolve, 900));
    await page.picture(process.env.BRIEF_KINDS_PICTURE);
  }
  const during = await rows();
  assert.deepEqual(during.filter(({ isNew }) => isNew).map(({ name }) => name).sort(), ['Edda Lind', 'Noor Halden']);
  assert.ok(during.every(({ height, title }) => height === BOARD.row && title === before[0].title), JSON.stringify(during));
  assert.equal(new Set(during.map(({ disc }) => disc)).size, 5, 'each kind and network has its own colour');

  // Seen for a few seconds: the marks go, no row moves, and a reload does not bring them back.
  await page.until(() => !document.querySelector('.bd .br.is-new'));
  await page.until(() => [...document.querySelectorAll('.bd .br')].every((row) => getComputedStyle(row, '::before').opacity === '0'));
  assert.deepEqual((await rows()).map(({ name }) => name), during.map(({ name }) => name));
  assert.ok((await kept()).length >= 5);
  // The words of a whole row are not a tooltip over the next one.
  await page.run(() => document.querySelector('[aria-labelledby="part-picks"] .bo-open').dispatchEvent(new PointerEvent('pointerover', { bubbles: true })));
  assert.equal((await rows())[0].tip, '');

  // "Tint cards by kind" off: the same signs and words in one plain colour.
  await page.run(() => { const key = 'counterphase.web.view.v1'; localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), feedTintsCards: false })); });
  await page.reload();
  await count(5);
  const plain = await rows();
  assert.ok(plain.every(({ isNew }) => !isNew), 'not New again');
  assert.equal(new Set(plain.map(({ disc }) => disc)).size, 1);
  assert.deepEqual(page.problems, []);
});

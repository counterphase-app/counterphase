/**
 * Feed cards by kind (owner's request, 22 December 2026): video, podcast and social cards differ from articles by shape first
 * and by a light tint second, and each social network has its own quiet accent. One invented mixed feed in a real browser.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import layout from '../server/modules/layout/index.mjs';
import { learn } from '../server/modules/ai/habits.mjs';
import { behaviourEvidence } from '../server/modules/ai/source-evidence.mjs';
import { renderDesignFeedRow } from '../src/places/feed/design-row.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { sortFeed } from './page-helpers.mjs';
import { openPaper, png } from './server-reading-helpers.mjs';

const SHOTS = process.env.FEED_KINDS_SHOTS || '';
const HOUR = 3_600_000;
const pic = (name) => `https://pics.example/${name}.png`;
const PICTURES = Object.fromEntries([
  ['wall', [[44, 86, 112], [196, 150, 96], [90, 120, 104]], [1280, 720]], ['tide', [[92, 40, 84], [214, 120, 90], [60, 70, 120]], [600, 600]],
  ['clock', [[170, 130, 70], [70, 100, 120], [120, 70, 60]], [900, 600]], ['quay', [[60, 110, 130], [200, 180, 140], [80, 90, 70]], [900, 600]],
].map(([name, colours, size]) => [pic(name), { status: 200, headers: { 'content-type': 'image/png' }, body: png(...size, size, colours) }]));

const words = 'The keeper checks the harbour clock each morning and writes the time in a book by the door.';
const post = (network, author, handle, body, more = {}) => ({
  kind: 'social', itemType: 'post', title: `${author} on ${network}`, author, sourceLabel: author, body, ...more, extra: { network, handle, ...more.extra },
});
const ITEMS = [
  { kind: 'reading', itemType: 'article', title: 'The new harbour clock keeps its own time', sourceLabel: 'Harbour Journal', picture: pic('clock') },
  { kind: 'video', itemType: 'video', title: 'A walk along the harbour wall', author: 'Slow Boats', sourceLabel: 'Slow Boats', picture: pic('wall'), media: { url: 'https://paper.example/walk.mp4', mimeType: 'video/mp4', durationSec: 1104, width: 1280, height: 720 } },
  post('Bluesky', 'Noor Halden', '@noor.example', 'The new winter ferry timetable is up. The 07:10 is gone and the 07:40 stays, so plan your mornings.'),
  { kind: 'podcast', itemType: 'podcast', title: 'Listening to the tide: what the old tables got right', author: 'Ines Marlow', sourceLabel: 'The Long Tide', picture: pic('tide'), media: { url: 'https://paper.example/tide.mp3', mimeType: 'audio/mpeg', durationSec: 2760 } },
  post('X', 'Milan Okafor', '@milan', 'The footbridge opens on Saturday at nine.', { picture: pic('quay') }),
  post('Mastodon', 'Rosa Bell', '@rosa@quay.example', 'The harbour clock runs three minutes fast again. The keeper says it is the cold, and that it will sort itself out by March.'),
  { kind: 'reading', itemType: 'article', title: 'Council agrees money for quay lighting', sourceLabel: 'The Estuary Post' },
  { kind: 'video', itemType: 'video', title: 'Rowing the estuary at dawn', author: 'Estuary Rowing', sourceLabel: 'Estuary Rowing', media: { url: 'https://paper.example/row.mp4', mimeType: 'video/mp4', durationSec: 486, width: 1280, height: 720 } },
  { kind: 'podcast', itemType: 'podcast', title: 'Three legs and a pot of glue', author: 'Odile Farrow', sourceLabel: 'Mending Hour', media: { url: 'https://paper.example/glue.mp3', mimeType: 'audio/mpeg', durationSec: 1920 } },
];
const THEMES = [['light', ''], ['paper', 'mist'], ['black', 'dark'], ['graphite', 'harbour']];
// The first article is the open one, on the selection's own surface.
const KINDS = { article: '.k-article:not(.on)', video: '.k-video', podcast: '.k-podcast', x: '.n-x', bluesky: '.n-bluesky', mastodon: '.n-mastodon' };

/** Runs in the page: the text and marks of every kind of card or row against the surface painted behind them. */
function measureInks(kinds, row) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const paint = (colours) => { canvas.clearRect(0, 0, 1, 1); for (const one of colours) { canvas.fillStyle = one; canvas.fillRect(0, 0, 1, 1); } return [...canvas.getImageData(0, 0, 1, 1).data]; };
  const light = ([r, g, b]) => [r, g, b].map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const behind = (node) => { const all = []; for (let one = node; one; one = one.parentElement) all.unshift(getComputedStyle(one).backgroundColor); return all; };
  const ratio = (node, under = behind(node)) => { const [a, b] = [light(paint([...under, getComputedStyle(node).color])), light(paint(under))].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05); };
  const found = {};
  for (const [kind, css] of Object.entries(kinds)) {
    const card = document.querySelector(`.lp ${row}${css}`);
    found[kind] = { surface: paint(behind(card)).join(), inks: [...card.querySelectorAll('.u1 > *, .u1 b, .u2, .u3, .plb, .mt-next')].filter((one) => one.getClientRects().length && one.textContent.trim()).map((one) => [one.className || one.tagName, ratio(one)]) };
  }
  return found;
}

test('video, podcast and social cards stand out from articles by shape and by a quiet tint, in every theme', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const app = await openPaper(t, {
    entries: [], pages: PICTURES,
    modules: [layout, { id: 'synthetic-summaries', async start() { return { decorate: (items) => items.map((item) => ({ ...item, summaryBy: 'Fixture', gist: words })) }; } }],
    seed: (store) => store.upsertItems('saved:kinds', ITEMS.map((item, index) => ({
      externalId: `kind-${index}`, url: `https://paper.example/kind-${index}`, author: 'Rosa Bell', body: words, publishedAt: Date.now() - (index + 1) * HOUR, ...item,
    }))),
  });
  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  t.after(() => browser.close());
  const open = (address, { before = '', ...size } = {}) => browser.page(`${app.origin}${address}`, { width: 1440, height: 900, ...size,
    before: `${before};sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});
      Object.defineProperties(HTMLMediaElement.prototype, { src: { set() {}, get() { return ''; } }, load: { value() {} },
        play: { value() { this.dispatchEvent(new Event('playing')); return Promise.resolve(); } }, pause: { value() { this.dispatchEvent(new Event('pause')); } } });` });
  // Pictures wait until the test lets them come.
  const page = await open('/feed', { before: `(() => { const real = window.fetch; const wait = new Promise((go) => { window.letPicturesCome = go; });
    window.fetch = async (...args) => { if (String(args[0]?.url || args[0]).includes('/reading/picture')) await wait; return real(...args); }; })()` });
  const view = async (name) => {
    await page.click(`[data-action="feed-presentation"][data-view="${name}"]`);
    await page.until((css) => document.querySelectorAll(css).length === 9, name === 'cards' ? '.lp .pc.ucard' : '.lp .it.urow');
  };
  /** Every shipped theme, by the class the page itself puts on its surfaces. */
  const inThemes = async (check) => {
    for (const [id, palette] of THEMES) {
      await page.run((name) => { for (const one of document.querySelectorAll('.app')) { one.classList.remove('dark', 'mist', 'harbour'); if (name) one.classList.add(name); } }, palette);
      await check(id);
    }
    await page.run(() => { for (const one of document.querySelectorAll('.app')) one.classList.remove('dark', 'mist', 'harbour'); });
  };
  await page.until(() => document.querySelector('.lp [data-feed-type]'));
  // Newest first, so that every item is a plain card in one mixed list. The server keeps it for the other pages.
  await sortFeed(page, 'list');
  await view('cards');

  // Before its picture is there, a video card already has its full height.
  const shape = () => page.run((kinds) => Object.fromEntries(Object.entries(kinds).map(([kind, css]) => {
    const card = document.querySelector(`.lp .pc.ucard${css}`);
    const [box, art] = [card, card.querySelector('.ucp')].map((one) => one?.getBoundingClientRect());
    return [kind, { height: Math.round(box.height), width: box.width, art: art && [art.width, art.height], summary: Boolean(card.querySelector('.u3, .why')), badge: Boolean(card.querySelector('.uplay')), length: card.querySelector('.du')?.textContent || '' }];
  })), KINDS);
  const early = await shape();
  assert.equal(await page.run(() => document.querySelectorAll('.lp .ucp .is-shown').length), 0);
  await page.run(() => window.letPicturesCome());
  for (const css of ['.k-video', '.k-podcast']) {
    await page.until((one) => { const art = document.querySelector(`.lp .ucard${one} .pi`); art.scrollIntoView({ block: 'center' }); return art.matches('.is-shown'); }, css);
  }
  const cards = await shape();
  t.diagnostic(`card heights: ${JSON.stringify(Object.fromEntries(Object.entries(cards).map(([kind, { height }]) => [kind, height])))} at ${cards.article.width}px`);
  assert.equal(early.video.height, cards.video.height, 'no shift when the picture comes');
  assert.ok(cards.video.height > cards.article.height && cards.podcast.height > cards.article.height, JSON.stringify(cards));
  assert.ok(cards.video.height <= cards.article.height * 2.2, `a video is only a bit taller: ${JSON.stringify(cards)}`);
  assert.ok(Math.abs(cards.video.art[0] - (cards.video.width - 2)) < 1.5, 'the picture is as wide as the card');
  const wide = (width, height) => Math.abs(height - Math.min(width * 9 / 21, 188)) < 1;
  assert.ok(wide(...cards.video.art), `21:9, at most 188px: ${cards.video.art}`);
  assert.ok(cards.video.badge && cards.video.length);
  assert.deepEqual(cards.podcast.art, [96, 96]);
  for (const kind of ['x', 'bluesky', 'mastodon']) {
    assert.ok(cards[kind].height < cards.article.height, `${kind}: ${JSON.stringify(cards[kind])}`);
    assert.equal(cards[kind].summary, false);
  }
  assert.ok(cards.article.summary);
  // Without a picture both keep their shape, with initials in its place.
  const bare = await page.run(() => ['.k-video', '.k-podcast'].map((css) => {
    const art = [...document.querySelectorAll(`.lp .ucard${css}`)].find((one) => !one.querySelector('[data-picture].is-shown')).querySelector('.ucp');
    const box = art.getBoundingClientRect();
    return { size: [box.width, box.height], words: art.querySelector('.pi-tile').textContent };
  }));
  assert.ok(wide(...bare[0].size) && bare[1].size[0] === bare[1].size[1] && bare.every((one) => one.words), JSON.stringify(bare));

  // Five kinds, five surfaces beside the plain one, and everything on them is readable.
  for (const [name, row] of [['cards', '.pc.ucard'], ['list', '.it.urow']]) {
    await view(name);
    await inThemes(async (theme) => {
      const found = await page.run(measureInks, KINDS, row);
      assert.equal(new Set(Object.values(found).map(({ surface }) => surface)).size, 6, `${theme} ${name}: ${JSON.stringify(Object.entries(found).map(([kind, { surface }]) => [kind, surface]))}`);
      const low = Object.entries(found).flatMap(([kind, { inks }]) => inks.filter(([, ratio]) => ratio < 4.5).map(([what, ratio]) => `${kind} ${what} ${ratio.toFixed(2)}`));
      assert.deepEqual(low, [], `${theme} ${name}`);
    });
  }
  const list = await page.run(() => Object.fromEntries(['.k-article', '.n-bluesky'].map((css) => {
    const row = document.querySelector(`.lp .it.urow${css}`);
    return [css, { bar: getComputedStyle(row.querySelector('.rr.u'), '::before').width, lines: Math.round(row.querySelector('.u2').clientHeight / parseFloat(getComputedStyle(row.querySelector('.u2')).lineHeight)), summary: Boolean(row.querySelector('.u3, .why')) }];
  })));
  assert.equal(list['.n-bluesky'].bar, '3px');
  assert.notEqual(list['.k-article'].bar, '3px');
  assert.ok(list['.n-bluesky'].lines <= 2 && !list['.n-bluesky'].summary, JSON.stringify(list));
  await view('cards');

  // Listen plays from the card and does not open it; Up next queues.
  assert.match(await page.run(() => document.querySelector('.lp .ucard.k-podcast .plb').innerText), /^Listen · 46 min$/);
  // The list may still put its scroll place back after the change of view: press once the button stands still.
  await page.until(async () => {
    const top = () => document.querySelector('.lp .ucard.k-podcast .mt-next')?.getBoundingClientRect().top;
    document.querySelector('.lp .ucard.k-podcast').scrollIntoView({ block: 'center' });
    const before = top();
    await new Promise((resolve) => setTimeout(resolve, 200));
    return before === top();
  });
  await page.click('.lp .ucard.k-podcast .mt-next');
  await page.until(() => document.querySelector('.lp .ucard.k-podcast .mt-next')?.getAttribute('aria-pressed') === 'true');
  await page.click('.lp .ucard.k-podcast [data-action="pod-play"]');
  await page.until(() => /^Pause/.test(document.querySelector('.lp .ucard.k-podcast .plb')?.innerText));
  assert.equal(await page.run(() => document.querySelector('.lp .ucard.k-podcast').classList.contains('on')), false);
  await page.click('.lp .ucard.k-podcast [data-action="pod-play"]');

  // The buttons of a video card come on its first line, under the picture.
  await page.run(() => document.querySelector('.lp .ucard.k-video .open').focus());
  const menu = await page.run(() => { const card = document.querySelector('.lp .ucard.k-video'); const [button, line, art] = ['.qa-menu', '.uch', '.ucp'].map((css) => card.querySelector(css).getBoundingClientRect()); return { below: button.top >= art.bottom - 1, off: Math.abs((button.top + button.bottom) / 2 - (line.top + line.bottom) / 2) }; });
  assert.ok(menu.below && menu.off <= 4, JSON.stringify(menu));

  // Selection wins on every tinted card, in every theme; the keyboard has its own outline on the others.
  for (const css of ['.n-mastodon', '.n-bluesky', '.n-x', '.k-video', '.k-podcast']) {
    await page.run((one) => document.querySelector(`.lp .ucard${one} .open`).click(), css);
    await page.until((one) => document.querySelector(`.lp .ucard${one}.on`), css);
    await inThemes(async (theme) => {
      const seen = await page.run((one) => {
        const card = document.querySelector(`.lp .ucard${one}.on`);
        const probe = document.createElement('i');
        card.append(probe);
        const as = (value) => { probe.style.color = value; return getComputedStyle(probe).color; };
        const style = getComputedStyle(card);
        const result = { ring: style.boxShadow.startsWith(`${as('var(--ai)')} 0px 0px 0px 1px`), border: style.borderTopColor === as('var(--ai)'), surface: style.backgroundColor === as('color-mix(in srgb, var(--ai) 8%, var(--r))'), hue: as('var(--k)') !== as('var(--ai)') };
        probe.remove();
        return result;
      }, css);
      assert.deepEqual(seen, { ring: true, border: true, surface: true, hue: true }, `${theme} ${css}`);
    });
  }
  await page.press('Shift');
  await page.run(() => document.querySelector('.lp .ucard.n-mastodon .open').focus());
  assert.equal(await page.run(() => getComputedStyle(document.querySelector('.lp .ucard.n-mastodon')).outlineStyle), 'solid');

  // The switch: neutral surfaces, the same shapes.
  const flat = await open('/settings#modules.cardTints');
  // The page scrolls to the setting while it opens, so the switch itself is pressed, not a point.
  const turn = async (to) => {
    await flat.until(() => document.getElementById('setting-modules.cardTints')?.matches('.is-target'));
    await flat.run(() => document.getElementById('control-modules.cardTints').click());
    await flat.until((wanted) => document.getElementById('control-modules.cardTints').getAttribute('aria-checked') === wanted, to);
  };
  await turn('false');
  await flat.goTo(`${app.origin}/feed`);
  await flat.until(() => document.querySelectorAll('.lp .pc.ucard').length === 9);
  const off = await flat.run((kinds) => Object.fromEntries(Object.entries(kinds).map(([kind, css]) => { const card = document.querySelector(`.lp .ucard${css}`); return [kind, [getComputedStyle(card).backgroundColor, getComputedStyle(card).borderTopColor, Math.round(card.getBoundingClientRect().height)]]; })), KINDS);
  for (const [kind, [surface, border, height]] of Object.entries(off)) {
    assert.deepEqual([surface, border], off.article.slice(0, 2), kind);
    assert.ok(Math.abs(height - cards[kind].height) <= 1, `${kind} keeps its shape: ${height}, was ${cards[kind].height}`);
  }

  await flat.goTo(`${app.origin}/settings#modules.cardTints`);
  await turn('true');

  // Phone width, and the narrowest column.
  const phone = await open('/feed', { width: 390, height: 844 });
  await phone.until(() => document.querySelectorAll('.lp .pc.ucard').length === 9);
  const spills = () => phone.run(() => [...(document.documentElement.scrollWidth > innerWidth ? ['page'] : []), ...[...document.querySelectorAll('.lp .pc.ucard')].flatMap((card) => {
    const edge = card.getBoundingClientRect();
    return [...card.querySelectorAll('.ucp, .uch, .u2, .u3, .u4, .plb, .mt-next')].filter((one) => { const box = one.getBoundingClientRect(); return box.width && (box.right > edge.right + 0.5 || box.left < edge.left - 0.5); }).map((one) => `${card.className}: ${one.className}`);
  })]);
  assert.deepEqual(await spills(), []);
  const covered = await phone.run(() => [...document.querySelectorAll('.lp .pc.ucard:not(.k-article)')].flatMap((card) => {
    const buttons = [...card.querySelectorAll('.sv2, .qa-menu')].map((one) => one.getBoundingClientRect()).filter(({ width }) => width);
    return [...card.querySelectorAll('.u1 > *')].filter((one) => { const box = one.getBoundingClientRect(); return box.width && buttons.some((button) => box.right > button.left + 1 && box.left < button.right - 1); }).map((one) => one.textContent);
  }));
  assert.deepEqual(covered, [], 'the buttons of a phone card cover none of line 1');
  await phone.run(() => document.querySelectorAll('.lp .pc.ucard').forEach((card) => { card.style.width = '260px'; }));
  assert.deepEqual(await spills(), [], 'at 260px');
  if (SHOTS) {
    // Two places in the same list, so that together they show every kind.
    for (const [id, css, past] of [['light', '.k-video', -14], ['black', '.k-podcast', -14]]) {
      assert.equal((await app.person('/api/layout/change', { theme: id })).status, 200);
      const shot = await open('/feed');
      await shot.until(() => document.querySelectorAll('.lp .pc.ucard').length === 9);
      // The page may still put its own scroll place back while it loads, so this is asked until the picture is there.
      const scrolled = (one, by) => {
        const card = document.querySelector(`.lp .ucard${one}`);
        let scroller = card.parentElement;
        while (scroller.scrollHeight <= scroller.clientHeight || !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
        scroller.scrollTop += card.getBoundingClientRect().top - scroller.getBoundingClientRect().top + by;
        return card.querySelector('.pi.is-shown');
      };
      await shot.until(scrolled, css, past);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await shot.until(scrolled, css, past);
      await shot.picture(path.join(SHOTS, `cards-${id}.png`));
    }
  }
  assert.deepEqual([...page.problems, ...flat.problems, ...phone.problems], []);
});

test('a post says why it is here in Cards and List, because the opened post does not always', () => {
  const item = { id: 'p1', kind: 'social', itemType: 'post', title: 'Noor on Bluesky', author: 'Noor Halden', sourceLabel: 'Noor Halden', body: 'The winter timetable is up.', extra: { network: 'Bluesky' }, priorityEvidence: { kind: 'interest', score: 60, why: 'Matches your interest in ferries.' } };
  for (const presentation of ['cards', 'list']) {
    const draw = (reason) => renderDesignFeedRow({ items: [item], felt: {}, isServerMode: true, feed: { favourites: [], presentation } }, item, { reason });
    assert.match(draw(item.priorityEvidence.why), /class="why"[\s\S]*Matches your interest in ferries\./, presentation);
    assert.doesNotMatch(draw(''), /class="why"/, presentation);
  }
});

test('"Why this" is one quiet line inside the card, along the words of a post', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const reason = 'New from a source you often read, which writes about the harbour, its ferries, its clock and the people who look after all of them.';
  const kinds = [ITEMS[0], ITEMS[1], ITEMS[3], ITEMS[2], ITEMS[4], ITEMS[5]];
  // Each kind once under Don't miss and once under Worth knowing.
  const seeded = [...kinds, ...kinds].map((item, n) => ({ body: words, author: 'Rosa Bell', ...item, title: `${item.title} ${n}`, sourceLabel: `${item.sourceLabel} ${n}`, externalId: `why-${n}`, url: `https://paper.example/why-${n}`, publishedAt: Date.now() - (n + 1) * HOUR }));
  const app = await openPaper(t, {
    entries: [], pages: PICTURES,
    modules: [layout, { id: 'synthetic-order', async start() { return { decorate: (items) => items.map((item) => {
      const n = Number(item.sourceUrl?.split('-').at(-1) ?? item.url?.split('-').at(-1));
      return { ...item, sortState: 'model', score: 80, feedPlace: { place: n < kinds.length ? 'lead' : 'pick', rank: n, reason, evidence: 'source' }, priorityEvidence: { kind: 'source', score: 80, why: reason } };
    }) }; } }],
    seed: (store) => store.upsertItems('saved:why', seeded),
  });
  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  t.after(() => browser.close());
  for (const width of [320, 1440]) {
    const page = await browser.page(`${app.origin}/feed`, { width, height: 1000, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})` });
    await page.until(() => document.querySelector('.lp [data-feed-type]'));
    if (width > 600) await page.click('[data-action="feed-presentation"][data-view="cards"]');
    await page.until(() => document.querySelectorAll('.lp .pc[data-feed-type] .why').length === 12);
    for (const theme of ['', 'dark']) {
      const seen = await page.run((name) => {
        for (const one of document.querySelectorAll('.app')) { one.classList.remove('dark'); if (name) one.classList.add(name); }
        return [...document.querySelectorAll('.lp .pc[data-feed-type]')].map((card) => {
          const [line, title] = [card.querySelector('.why'), card.querySelector('h3')];
          const [edge, box, head] = [card, line, title].map((one) => one.getBoundingClientRect());
          const [style, label] = [line, line.querySelector('.ai-more')].map((one) => getComputedStyle(one));
          return {
            name: card.className, network: card.className.match(/n-(\w+)/)?.[1], lead: !card.classList.contains('ucard'), post: card.matches('.k-post'), gaps: [box.left - edge.left, edge.right - box.right, box.top - edge.top, edge.bottom - box.bottom],
            under: box.top - head.bottom, along: box.left - head.left, tall: box.height, title: line.title, cut: line.scrollWidth > line.clientWidth && style.textOverflow === 'ellipsis',
            look: [style.fontSize, style.color, label.fontSize, label.color].join(), smaller: parseFloat(style.fontSize) < parseFloat(getComputedStyle(title).fontSize),
          };
        });
      }, theme);
      assert.equal(seen.filter(({ lead }) => lead).length, 6);
      for (const one of seen) {
        const about = `${width} ${theme} ${JSON.stringify(one)}`;
        assert.ok(one.gaps.every((gap) => gap >= 11), about);
        assert.ok(one.under >= 0 && one.tall < 22 && one.smaller, about);
        assert.equal(one.title, reason, about);
        assert.ok(one.cut, about);
        if (one.post) assert.ok(Math.abs(one.along) < 1, about);
      }
      assert.equal(new Set(seen.map(({ look }) => look)).size, 1, `one look: ${[...new Set(seen.map(({ look }) => look))]}`);
      const [size, colour, labelSize, labelColour] = seen[0].look.split(/,(?! )/);
      assert.deepEqual([labelSize, labelColour], [size, colour], 'the label and the reason match');
    }
    assert.deepEqual(page.problems, []);
    await page.close();
  }
});

test('a post is read, never "to the end" or finished', () => {
  const at = Date.now();
  const evidence = (kind) => behaviourEvidence({ id: 'a', kind, status: 'active', publishedAt: at - HOUR }, { sourceKey: 's', score: 40, engagement: new Map([['s', 9]]), isLearningOn: true, at }).why;
  assert.equal(evidence('social'), 'New from a source you often read.');
  assert.equal(evidence('reading'), 'New from a source you often read to the end.');
  const lessons = learn(Object.fromEntries(Array.from({ length: 8 }, (_, n) => [`i${n}`, { sourceKey: 's', source: 'Quay', did: 'finished', at: at - (n % 4) * 24 * HOUR }])), at);
  assert.deepEqual(['social', 'reading'].map((kind) => lessons.why('s', '', { kind })), ['You often read items from Quay.', 'You often finish items from Quay.']);
});

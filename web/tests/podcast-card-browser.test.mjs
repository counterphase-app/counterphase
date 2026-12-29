/** Marc: "▶ 37 min left" stood on three lines on a narrow card, and the source's name was cut to "Nova…". Invented shows. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { NO_BROWSER } from './browser.mjs';
import { FEED, openPaperPages, paper } from './server-reading-helpers.mjs';

const SHOW = 'Nova Harbour Radio';
const episode = (id, title, hoursAgo) => ({ id, title, hoursAgo, more: `<itunes:duration>3600</itunes:duration><enclosure url="https://paper.example/${id}.mp3" type="audio/mpeg" length="9"/>` });

test('the play pill stays on one line and the source keeps its name on a narrow podcast card', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const feed = { ...FEED, title: SHOW };
  const { page: open, idOf, person } = await openPaperPages(t, {
    feeds: [feed],
    pages: { [FEED.url]: paper([episode('tide', 'The tide comes in', 1), episode('lock', 'The lock keeper', 2), episode('pier', 'A night on the pier', 3)]).replaceAll(FEED.title, SHOW) },
  });
  const ids = await Promise.all(['The tide comes in', 'The lock keeper', 'A night on the pier'].map(idOf));
  for (const id of ids) assert.equal((await person('/api/sources/position', { id, positionSec: 1380 })).status, 200);

  const page = await open('/feed', { width: 1440, height: 1000 });
  await page.until(() => document.querySelector('.pc.k-podcast .plb'));
  const seen = [];
  for (const width of [560, 420, 320, 240, 210]) {
    const cards = await page.run((width) => {
      // Below 240px only the plain card is measured: the lead cards are never that narrow.
      const found = [...document.querySelectorAll(width < 240 ? '.pc.k-podcast.ucard' : '.pc.k-podcast')];
      for (const card of found) { card.style.width = `${width}px`; card.style.justifySelf = 'start'; }
      return found.map((card) => {
        const pill = card.querySelector('.plb');
        const bar = card.querySelector('.item-progress');
        const range = document.createRange();
        range.selectNodeContents(pill);
        const lines = new Set([...range.getClientRects()].filter((one) => one.width > 1 && one.height > 12).map(({ bottom }) => Math.round(bottom / 8)));
        const [a, b, edge] = [pill, bar, card].map((one) => one.getBoundingClientRect());
        return { shared: card.matches('.ucard'), width: edge.width, words: pill.innerText.trim(), tall: a.height, lines: lines.size, bar: b.width,
          beside: b.left >= a.right && b.top < a.bottom && b.bottom > a.top, inside: b.right <= edge.right && card.scrollWidth <= card.clientWidth + 1 };
      });
    }, width);
    assert.ok(cards.length, 'there are podcast cards');
    seen.push(...cards.map((card) => ({ asked: width, ...card })));
  }
  for (const card of seen) {
    const about = JSON.stringify(card);
    assert.ok(card.tall <= 34 && /^37 min( left)?$/.test(card.words), about);
    assert.ok(card.beside && card.inside && card.bar >= 40, about);
    if (card.asked >= 420) assert.equal(card.words, '37 min left', about);
    if (card.asked === (card.shared ? 210 : 240)) assert.equal(card.words, '37 min', about);
  }
  assert.ok(seen.some(({ shared }) => shared), 'the plain card is among them');

  // With the pointer or the keyboard on a narrow card: the row of buttons is in the "…" menu and the name is whole.
  const focused = await page.run(() => {
    const card = document.querySelector('.pc.k-podcast.ucard');
    card.style.width = '320px';
    card.querySelector('.open').focus();
    const name = card.querySelector('.u1 > .nm');
    const shown = (one) => Boolean(one?.getClientRects().length);
    return { name: name.textContent, whole: name.scrollWidth <= name.clientWidth, row: shown(card.querySelector('.qa-row')), save: shown(card.querySelector('.sv2')), menu: shown(card.querySelector('.qa-menu')) };
  });
  assert.deepEqual(focused, { name: SHOW, whole: true, row: false, save: false, menu: true });
  await page.click('.pc.k-podcast.ucard .qa-menu');
  await page.until(() => /Save/.test(document.querySelector('[role="menu"]')?.innerText || ''));
  assert.match(await page.run(() => document.querySelector('[role="menu"]').innerText), /More like this[\s\S]*Less like this|Done/);
  assert.deepEqual(page.problems, []);
});

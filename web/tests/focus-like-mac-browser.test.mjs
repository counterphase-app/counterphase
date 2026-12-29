/**
 * Focus as in the Mac app, in the real page: entered from a Feed article and from a mail (its Focus button and T, which
 * replaced Reading view), with the timer, the sound, a highlight and a note beside the text and in the Library, and back
 * to the same item and place with Escape. The measures are those of FocusReaderView.swift. Invented data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { CHROME, openBrowser } from './browser.mjs';
import { BROWSER_FLAGS } from './design-pairs.mjs';
import { startMailPage } from './mail-page-helpers.mjs';
import { FEED, paper, png } from './server-reading-helpers.mjs';

const LINE = 'The lock keeper opens the north gate at dawn and the barges wait in a line along the towpath. ';
const ARTICLE = `<article><h1>About canal</h1>${`<p>${LINE.repeat(4)}</p>`.repeat(20)}</article>`;
const NEWSLETTER = {
  from: 'Tidewater Gazette <gazette@tidewater.example>', subject: 'Long winter harbour dispatch', ago: 1,
  headers: { 'List-Id': '<gazette.tidewater.example>', 'List-Unsubscribe': '<https://tidewater.example/off>' },
  html: `<table role="presentation" width="100%" bgcolor="#f2f0ea"><tr><td align="center"><table role="presentation" width="600" bgcolor="#ffffff" style="width:600px"><tr><td style="padding:24px 32px;font-family:Georgia,serif"><h1>Long winter harbour dispatch</h1><p>Issue 91</p><img src="https://pics.example/harbour.png" width="320" height="180" alt="Harbour quay photo">${Array.from({ length: 16 }, (_, n) => `<p style="color:#5522aa;font-family:Comic Sans MS,cursive;background:#ffeeaa">Section ${n + 1}: The harbour keeper checks the tide tables each morning and records the height of the winter swell along the stone quay.</p>`).join('')}</td></tr></table></td></tr></table>`,
};
const PLAIN = { from: 'Odile Farrow <odile@farrow.example>', subject: 'Friday book stall', ago: 3, text: 'Morning!\n\nCould you take 13:00 to 16:00 on Friday?\n\nOdile' };

const choose = (id) => [...document.querySelectorAll('[data-action="select-item"]')].find((one) => one.dataset.id === id).click();
const pickWords = (from, to) => {
  const walk = document.createTreeWalker([...document.querySelectorAll('.focus article .prose p')].filter((one) => one.textContent.length > 60)[1], NodeFilter.SHOW_TEXT);
  const words = walk.nextNode();
  const range = document.createRange();
  range.setStart(words, from);
  range.setEnd(words, to);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
  return range.toString();
};
const measures = () => {
  const box = (css) => document.querySelector(css).getBoundingClientRect();
  const look = (css) => getComputedStyle(document.querySelector(css));
  const column = box('.focus article');
  const room = box('.focus-page');
  return {
    bar: box('.focus-head').height, progress: box('.focus-progress').height,
    size: look('.focus .prose p').fontSize, line: parseFloat(look('.focus .prose p').lineHeight) / parseFloat(look('.focus .prose p').fontSize),
    title: parseFloat(look('.focus h1').fontSize) / parseFloat(look('.focus .prose p').fontSize),
    column: Math.round(column.width - 56), offCentre: Math.abs(column.left + column.width / 2 - (room.left + room.width / 2)),
    font: look('.focus .prose p').fontFamily, ground: look('.focus').backgroundColor, ink: look('.focus .prose p').color,
    isUnderTitle: box('.focus-from').top >= box('.focus h1').bottom - 1,
    sideways: document.querySelector('.focus-scroll').scrollWidth - document.querySelector('.focus-scroll').clientWidth,
    barFits: [...document.querySelectorAll('.focus-head > *, .focus-tools > *')].filter((one) => one.getClientRects().length).every((one) => one.getBoundingClientRect().right <= innerWidth + 1 && one.getBoundingClientRect().left >= 0),
  };
};

test('Focus from an article and from a mail: timer, sound, highlight and note, and back to the same place', { skip: !CHROME, timeout: 180_000 }, async (t) => {
  const pages = { [FEED.url]: ['application/rss+xml', paper([{ id: 'canal' }])], 'https://paper.example/canal': ['text/html', ARTICLE] };
  const server = await startMailPage({
    withOffice: false, draftsOnly: true, home: [NEWSLETTER, PLAIN], config: { feeds: [{ ...FEED, module: 'rss' }] },
    fetchFn: async (url) => {
      const [type, body] = pages[String(url)] || (/pics\.example/.test(url) ? ['image/png', png(320, 180)] : []);
      return { status: body ? 200 : 404, url: String(url), headers: type ? { 'content-type': type } : {}, body: Buffer.from(body || '') };
    },
  });
  t.after(() => server.close());
  await server.call(SERVER_API.refresh.replace('/api/', ''), {});
  const idOf = async (title) => (await server.call('items')).items.find((one) => one.title === title)?.id;
  const canal = await server.until(() => idOf('About canal'));
  const letter = await server.until(() => idOf(NEWSLETTER.subject));
  const plain = await server.until(() => idOf(PLAIN.subject));

  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());
  const tab = await browser.page(`${server.origin}/feed`, {
    width: 1440, height: 900, before: `if (location.origin === ${JSON.stringify(server.origin)}) sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});`,
  });
  await tab.until((id) => document.querySelector(`[data-action="select-item"][data-id="${id}"]`), canal);
  await tab.run(choose, canal);
  await tab.until(() => document.querySelector('.detail-col .is-whole'));

  // From an article.
  await tab.press('f');
  await tab.until(() => document.querySelector('.focus .prose.is-whole'));
  const wide = await tab.run(measures);
  assert.deepEqual([wide.bar, wide.progress, wide.size, wide.isUnderTitle, wide.sideways, wide.barFits], [52, 2, '19px', true, 0, true], JSON.stringify(wide));
  assert.ok(Math.abs(wide.column - 19 * 31.5) <= 1 && wide.offCentre <= 1, JSON.stringify(wide));
  assert.ok(Math.abs(wide.line - 1.785) < 0.02 && Math.abs(wide.title - 1.55) < 0.02, JSON.stringify(wide));
  assert.match(wide.font, /^"?New York/);

  await tab.click('.focus-timer-go');
  await tab.until(() => document.querySelector('.focus-timer.is-on') && /^24:5\d$/.test(document.querySelector('[data-focus-clock]').textContent));
  await tab.click('.focus-timer-go');
  await tab.until(() => !document.querySelector('.focus-timer.is-on'));
  const paused = await tab.run(() => document.querySelector('[data-focus-clock]').textContent);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal(await tab.run(() => document.querySelector('[data-focus-clock]').textContent), paused, 'a paused timer stands still');

  await tab.click('.focus-sound');
  await tab.click('.focus-pop [data-noise="grey"]');
  await tab.until(() => document.querySelector('.focus-sound.is-on')?.textContent.trim() === 'Grey noise');
  await tab.click('.focus-pop [data-noise="off"]');
  await tab.until(() => document.querySelector('.focus-sound:not(.is-on)')?.textContent.trim() === 'Sound');
  await tab.press('Escape');
  await tab.until(() => !document.querySelector('.focus-pop'));
  assert.ok(await tab.run(() => document.querySelector('.focus')), 'Escape closes the window first');
  // The key does the same as the window.
  await tab.press('s');
  await tab.until(() => document.querySelector('.focus-sound.is-on'));
  await tab.press('s');
  await tab.until(() => !document.querySelector('.focus-sound.is-on'));

  const quote = await tab.run(pickWords, 4, 15);
  await tab.press('h');
  await tab.press('n');
  await tab.until(() => document.activeElement.matches('.focus-drawer textarea'));
  await tab.type('Ask about the dawn opening.');
  await tab.press('Enter', { meta: true });
  await tab.until(() => /Ask about the dawn opening/.test(document.querySelector('.focus-drawer')?.innerText) && !document.querySelector('.focus-drawer textarea'));
  assert.equal(await tab.run(() => document.querySelector('.focus-drawer .passage q').textContent), quote);
  const beside = await tab.run(() => ({ drawer: document.querySelector('.focus-drawer').getBoundingClientRect().width, page: document.querySelector('.focus-page').getBoundingClientRect().width }));
  assert.deepEqual(beside, { drawer: 300, page: 1140 });
  assert.ok((await tab.run(measures)).offCentre <= 1, 'the column is centred in the room that is left');

  // Every theme gives Focus its own ground and ink, with enough between them.
  const grounds = new Set();
  for (const theme of ['light', 'paper', 'black', 'graphite']) {
    // The press of Settings › Appearance, without leaving Focus.
    await tab.run((name) => {
      const press = Object.assign(document.createElement('button'), { type: 'button' });
      Object.assign(press.dataset, { action: 'settings-theme', id: name });
      document.querySelector('.app-root').append(press);
      press.click();
      press.remove();
    }, theme);
    await tab.until((name) => document.documentElement.dataset.theme === name, theme);
    const { ground, ink } = await tab.run(measures);
    grounds.add(ground);
    const light = (colour) => colour.match(/[\d.]+/g).slice(0, 3).map((one) => { const part = one / 255; return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4; }).reduce((sum, one, n) => sum + one * [0.2126, 0.7152, 0.0722][n], 0);
    const [low, high] = [light(ground), light(ink)].sort((a, b) => a - b);
    assert.ok((high + 0.05) / (low + 0.05) >= 7, `${theme}: ${ink} on ${ground}`);
  }
  assert.equal(grounds.size, 4, [...grounds].join(' '));

  // A phone keeps one line in the bar, and nothing goes sideways.
  await tab.press('d');
  await tab.resize(390, 844, true);
  const narrow = await tab.run(measures);
  assert.deepEqual([narrow.sideways, narrow.barFits, narrow.size], [0, true, '19px'], JSON.stringify(narrow));
  await tab.resize(1440, 900, false);

  // Escape goes back to the article, at the paragraph that was being read.
  await tab.run(() => document.querySelectorAll('.focus article .prose p')[10].scrollIntoView({ block: 'start' }));
  await tab.until(() => /% · \d+ min left|% · less/.test(document.querySelector('[data-focus-left]').textContent));
  await tab.press('Escape');
  await tab.until(() => !document.querySelector('.focus'));
  assert.equal(await tab.run(() => new URL(location.href).searchParams.get('item')), canal);
  await tab.until(() => document.querySelector('.detail-col').scrollTop > 400);

  // From a mail: its button, with only the text of it.
  await tab.goTo(`${server.origin}/mail`);
  await tab.until((id) => document.querySelector(`[data-action="select-item"][data-id="${id}"]`), letter);
  await tab.run(choose, letter);
  await tab.until(() => document.querySelector('.rd iframe.mail-frame')?.getBoundingClientRect().height > 700);
  assert.equal(await tab.run(() => document.querySelector('[data-action="mail-reading-view"]')), null);
  await tab.run((id) => {
    document.querySelector('.route-mail-reader').scrollTop = 420;
    document.querySelector(`[data-action="open-focus"][data-id="${id}"]`).scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, letter);
  await new Promise((resolve) => setTimeout(resolve, 100));
  // The place at the press itself: bringing the button into view can move the page a little.
  await tab.run(() => addEventListener('pointerdown', () => { window.placeInMail ??= document.querySelector('.route-mail-reader').scrollTop; }, { capture: true }));
  await tab.click(`[data-action="open-focus"][data-id="${letter}"]`);
  await tab.until(() => document.querySelectorAll('.focus .prose p').length >= 16);
  const mail = await tab.run(measures);
  assert.deepEqual([mail.size, mail.column, mail.sideways], ['19px', wide.column, 0], JSON.stringify(mail));
  assert.equal(mail.font, wide.font);
  assert.deepEqual(await tab.run(() => [document.querySelectorAll('.focus iframe, .focus .prose [style]').length, document.querySelectorAll('.focus h1').length, document.querySelector('.focus article').innerText.match(/Long winter harbour dispatch/g).length]), [0, 1, 1]);
  await tab.click('.focus article [data-action="mail-pictures"]');
  await tab.until(() => document.querySelector('.focus .prose img.mail-picture')?.src.startsWith('data:image/png'));
  await tab.click('.focus .prose img.mail-picture');
  await tab.until(() => document.querySelector('.focus-lightbox[open] img')?.alt === 'Harbour quay photo');
  await tab.press('Escape');
  await tab.until(() => !document.querySelector('.focus-lightbox'));
  assert.ok(await tab.run(() => document.querySelector('.focus')), 'Escape closes the picture first');

  await tab.press('t');
  await tab.until(() => document.querySelector('.focus-timer.is-on'));
  await tab.press('t');
  await tab.until(() => !document.querySelector('.focus-timer.is-on'));
  const mailQuote = await tab.run(pickWords, 0, 10);
  await tab.press('h');
  await tab.press('n');
  await tab.until(() => document.activeElement.matches('.focus-drawer textarea'));
  await tab.type('Compare with last winter.');
  await tab.press('Enter', { meta: true });
  await tab.until(() => /Compare with last winter/.test(document.querySelector('.focus-drawer')?.innerText));
  assert.equal(await tab.run(() => document.querySelector('.focus-drawer .passage q').textContent), mailQuote);
  await tab.press('Escape');
  await tab.until(() => !document.querySelector('.focus') && document.querySelector('.rd iframe.mail-frame'));
  await tab.until(() => Math.abs(document.querySelector('.route-mail-reader').scrollTop - window.placeInMail) < 2).catch(async (error) => { throw new Error(`${error.message} ${await tab.run(() => [document.querySelector('.route-mail-reader').scrollTop, window.placeInMail])}`); });
  assert.ok(await tab.run(() => window.placeInMail) > 200);
  assert.equal(await tab.run(() => document.querySelector('.rd .detail-title').textContent.trim()), NEWSLETTER.subject);

  // T opens it too, and a plain mail has the same screen.
  await tab.run(choose, plain);
  await tab.until((title) => document.querySelector('.rd .detail-title')?.textContent.trim() === title, PLAIN.subject);
  await tab.press('t');
  await tab.until(() => /13:00 to 16:00/.test(document.querySelector('.focus .prose')?.textContent));
  await tab.press('Escape');
  await tab.until(() => !document.querySelector('.focus'));

  // The same highlights and notes are in the Library.
  await tab.goTo(`${server.origin}/library?tab=notes`);
  await tab.until(() => document.querySelector('[data-library-list="notes"]') || [...document.querySelectorAll('[role="tab"], button')].find((one) => /^Notes & highlights/.test(one.textContent.trim()))?.click());
  await tab.until(() => document.querySelectorAll('[data-library-list="notes"] .passages-of').length === 2);
  const kept = await tab.run(() => document.querySelector('[data-library-list="notes"]').innerText);
  for (const words of [quote, mailQuote, 'Ask about the dawn opening.', 'Compare with last winter.']) assert.ok(kept.includes(words), words);
  assert.deepEqual(tab.problems.filter((problem) => !problem.includes('/api/ai/')), []);
});

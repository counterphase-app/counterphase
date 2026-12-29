/** Focus shows only the text or only the video, and has the keyboard to itself. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { FOCUS_KEYS, focusKey } from '../src/reader/focus/keys.js';
import { NO_BROWSER } from './browser.mjs';
import { openPaperPages } from './server-reading-helpers.mjs';

const LINE = 'The ferry leaves at seven and nobody on the quay is in a hurry to be anywhere else at all. ';
const page = (id) => ({ headers: { 'content-type': 'text/html' }, body: `<article><h1>About ${id}</h1>${`<p>${LINE.repeat(4)}</p>`.repeat(24)}</article>` });
const TUBE = { url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012', title: 'Invented channel', module: 'youtube' };
const tube = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="y" xmlns:media="m"><title>Invented channel</title><entry><id>v</id><yt:videoId>abcdefghijk</yt:videoId><title>A film of a boat</title><link rel="alternate" href="https://www.youtube.com/watch?v=abcdefghijk"/><published>${new Date(Date.now() - 9 * 3600_000).toISOString()}</published><media:group><media:description>Long words below it</media:description></media:group></entry></feed>`;
const open = (title) => [...document.querySelectorAll('.open[data-action="select-item"], .item')].find((item) => item.textContent.includes(title)).click();

test('each key of Focus stands once, and other keys do nothing there', () => {
  const state = { selectedItem: { kind: 'reading' }, isServerMode: true };
  const all = FOCUS_KEYS.filter(({ when }) => !when || when(state)).flatMap(({ keys }) => keys);
  assert.equal(new Set(all).size, all.length);
  for (const key of ['q', 'b', 'p', 'l', 'x', 'w', 'y', '1', ',']) assert.equal(focusKey(key, state), null, key);
  for (const key of [' ', 'ArrowDown', 'PageUp', 'Tab']) assert.equal(focusKey(key, state), 'browser', key);
});

for (const width of [1440, 390]) {
  test(`Focus keeps the place, advances, counts down and returns to the selected detail at ${width}px`, { skip: NO_BROWSER }, async (t) => {
    const names = ['one', 'two', 'three'];
    const { page: openPage, person, idOf } = await openPaperPages(t, {
      entries: names.map((id, n) => ({ id, hoursAgo: n + 1 })), pages: Object.fromEntries(names.map((id) => [`https://paper.example/${id}`, page(id)])),
    });
    const tab = await openPage('/feed', { width, height: 900 });
    if (width < 860) assert.equal(await tab.run(() => document.querySelector('.detail-col')?.checkVisibility() ?? false), false);
    await tab.run(open, 'About one');
    await tab.until(() => document.querySelector('.detail-title')?.textContent === 'About one');
    await tab.until(() => document.querySelector('.detail-col .is-whole'));
    await tab.run(() => document.querySelector('.detail-col').scrollTo(0, 1600));
    await tab.until(() => Number(document.querySelector('.detail-col').style.getPropertyValue('--read')) > 0.2);

    await tab.press('f');
    await tab.until(() => document.querySelector('.focus .prose.is-whole') && document.querySelector('.focus-scroll').scrollTop > 500);
    assert.ok((await tab.run(() => document.querySelector('.focus-scroll').scrollTop)) > 500, 'the same paragraph');
    assert.equal(await tab.run(() => document.querySelector('.detail-col')), null, 'the text is there once');
    assert.ok(await tab.run(() => document.querySelector('.shell').inert));
    assert.equal(await tab.run(() => document.activeElement.className), 'focus-scroll');

    // A slip of the hand changes nothing.
    for (const key of ['q', 'p', 'l']) await tab.press(key);
    const item = (await person('/api/items')).body.items.find(({ title }) => title === 'About one');
    assert.deepEqual([item.saved, item.pinned, item.status], [false, false, 'active']);

    const size = () => parseFloat(getComputedStyle(document.querySelector('.focus .prose p')).fontSize);
    const before = await tab.run(size);
    await tab.press('>');
    assert.ok((await tab.run(size)) > before);

    await tab.press('t');
    await tab.until(() => /^24:5\d$/.test(document.querySelector('[data-focus-clock]').textContent));
    await tab.press('j');
    await tab.until(() => document.querySelector('.focus h1').textContent === 'About two');
    await tab.until(() => document.querySelector('.focus-scroll').scrollTop === 0 && document.querySelector('.focus .prose.is-whole'));
    await tab.press('e');
    await tab.until(() => document.querySelector('.focus h1').textContent === 'About three');
    assert.equal((await person('/api/items')).body.items.find(({ id }) => id === item.id).status, 'active');
    const two = await idOf('About two');
    for (let i = 0; i < 100 && (await person('/api/items')).body.items.find(({ id }) => id === two).status !== 'done'; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal((await person('/api/items')).body.items.find(({ id }) => id === two).status, 'done');

    await tab.press('Escape');
    await tab.until(() => !document.querySelector('.focus') && document.querySelector('.detail-title').textContent === 'About three');
    assert.ok(!(await tab.run(() => document.querySelector('.shell').inert)));
    assert.ok(await tab.run(() => document.querySelector('.detail-col').getClientRects().length > 0 && !document.querySelector('.detail-col').closest('[inert]')));
    assert.equal(await tab.run(() => new URL(location.href).searchParams.get('item')), await idOf('About three'));
    if (width < 860) {
      await tab.press('Escape');
      await tab.until(() => document.querySelector('.app-root').dataset.mobileDetail === 'closed');
      assert.equal(await tab.run(() => new URL(location.href).searchParams.get('item')), null);
    }
    assert.deepEqual(tab.problems.filter((problem) => !problem.includes('/api/ai/')), []);
  });
}

test('a video in Focus is the video and its name, with a place that is large enough for YouTube', { skip: NO_BROWSER }, async (t) => {
  const { page: openPage } = await openPaperPages(t, { feeds: [TUBE], pages: { [TUBE.url]: tube } });
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const tab = await openPage('/feed', size);
    await tab.run(open, 'A film of a boat');
    await tab.until(() => document.querySelector('.video-slot'));
    await tab.press('f');
    await tab.until(() => document.querySelector('.focus .video-slot'));
    const [box, text] = await tab.run(() => {
      const { width, height } = document.querySelector('.focus .video-slot').getBoundingClientRect();
      return [{ width, height }, document.querySelector('.focus').innerText];
    });
    assert.ok(box.width >= 200 && box.height >= 200, JSON.stringify(box));
    assert.ok(text.includes('A film of a boat') && !text.includes('Long words below it'));
  }
});

test('Saved navigates the displayed order and clears the reader when filters have no matches', { skip: NO_BROWSER }, async (t) => {
  const entries = ['newest', 'middle', 'oldest'].map((id, n) => ({ id, hoursAgo: n + 1, ...(id === 'oldest' ? { text: LINE.repeat(180) } : {}) }));
  const { page: openPage, person } = await openPaperPages(t, {
    entries, pages: Object.fromEntries(entries.map(({ id }) => [`https://paper.example/${id}`, page(id)])),
  });
  const items = (await person('/api/items')).body.items;
  assert.equal(items.length, 3);
  const saved = await person('/api/items/state', { changes: items.map(({ id }) => ({ id, saved: true, savedBucket: 'top-picks' })) });
  assert.equal(saved.status, 200);
  const tab = await openPage('/saved');
  await tab.until(() => location.pathname === '/library');
  const rows = () => [...document.querySelectorAll('[data-library-list="saved"] .lib-row h3')].map(({ textContent }) => textContent.trim());
  await tab.until(() => document.querySelectorAll('[data-library-list="saved"] .lib-row').length === 3);
  assert.deepEqual(await tab.run(rows), ['About newest', 'About middle', 'About oldest']);
  await tab.run(open, 'About newest');
  await tab.press('ArrowDown');
  await tab.until(() => document.querySelector('.detail-title')?.textContent === 'About middle');
  await tab.press('f');
  await tab.until(() => document.querySelector('.focus-next')?.textContent === 'Next: About oldest');
  await tab.press('k');
  await tab.until(() => document.querySelector('.focus h1')?.textContent === 'About newest');
  await tab.press('Escape');
  const filter = (value) => {
    const input = document.querySelector('#search-input');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.blur();
  };
  await tab.run(filter, 'middle');
  await tab.until(() => document.querySelector('.detail-title')?.textContent === 'About middle');
  await tab.run(filter, 'no-such-saved-story');
  await tab.until(() => document.querySelector('.detail-col.is-empty') && document.body.textContent.includes('No saved items match your filter'));
  assert.deepEqual(await tab.run(rows), []);
  await tab.press('ArrowDown');
  await tab.press('f');
  assert.equal(await tab.run(() => Boolean(document.querySelector('.focus'))), false);
  await tab.run(filter, 'middle');
  await tab.until(() => document.querySelector('.detail-title')?.textContent === 'About middle');
});

test('article Focus keeps the reading passage and exposes appearance, progress and notes on wide and narrow screens', { skip: NO_BROWSER }, async (t) => {
  const title = 'The last ferry home';
  const text = `<article><h1>${title}</h1>${Array.from({ length: 18 }, (_, index) =>
    `${index % 4 === 0 ? `<h2>${['The crossing', 'Approaching the island', 'The night watch', 'Before first light', 'A place to land'][index / 4]}</h2>` : ''}<p>At berth ${index + 1}, the last ferry waits for the tide. When the water reaches the lowest step, the crew casts off and steers into the channel. From the deck, the island looks close enough to touch. The crossing still takes the better part of an hour.</p>`).join('')}</article>`;
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const { page: openPage } = await openPaperPages(t, {
      entries: [{ id: 'ferry', title }], pages: { 'https://paper.example/ferry': { headers: { 'content-type': 'text/html' }, body: text } },
    });
    const narrow = size.width < 500;
    const tab = await openPage('/feed', size);
    await tab.run(open, title);
    await tab.until(() => document.querySelector('.detail-col .is-whole'));
    const goToPassage = () => document.querySelector('.article-text [data-block="8"]').scrollIntoView();
    const visibleBlock = () => {
      const column = document.querySelector('.focus-scroll, .detail-col');
      const stickyBottom = [...column.querySelectorAll('.reader-head, .reader-back, .commands, [data-reader-toolbar], .vtbr')].filter((el) => getComputedStyle(el).position === 'sticky')
        .reduce((bottom, el) => Math.max(bottom, el.getBoundingClientRect().bottom), column.getBoundingClientRect().top);
      return Number([...column.querySelectorAll('.article-text [data-block]')].find((el) => el.getBoundingClientRect().bottom > stickyBottom + 8)?.dataset.block);
    };
    await tab.press('f');
    await tab.until(() => document.querySelector('.focus .is-whole'));
    await tab.click('.focus [data-action="open-text-look"]');
    await tab.until(() => document.activeElement.closest('.look-pop'));
    await tab.click('.look-pop [data-face="sans"]');
    await tab.until(() => document.querySelector('.focus article.font-sans'));
    await tab.press('Escape');
    assert.doesNotMatch(await tab.run(() => getComputedStyle(document.querySelector('.focus .prose p')).fontFamily), /serif 4/i);
    assert.ok(await tab.run(() => document.querySelector('.focus-scroll').scrollWidth === document.querySelector('.focus-scroll').clientWidth));
    const screenshots = process.env.COUNTERPHASE_READER_SCREENSHOTS;
    if (screenshots) {
      await tab.run(() => {
        document.querySelector('[data-action="dismiss-toast"]')?.click();
        document.querySelector('.focus-scroll').focus({ preventScroll: true });
      });
      await tab.picture(`${screenshots}/focus-${narrow ? 'narrow' : 'wide'}.png`);
    }

    await tab.run(goToPassage);
    await tab.until(() => Number(document.querySelector('[role="progressbar"][aria-label="Reading progress"]').ariaValueNow) > 10);
    const before = await tab.run(visibleBlock);
    await tab.press('>');
    await tab.run(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await tab.run(visibleBlock), before);
    await tab.press('Escape');
    await tab.run(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await tab.run(visibleBlock), before);
    if (narrow) {
      await tab.press('Escape');
      await tab.until(() => document.querySelector('.app-root').dataset.mobileDetail === 'closed');
      await tab.run(open, title);
      await tab.until(() => document.querySelector('.detail-col').scrollTop > 250);
    }
    await tab.press('f');
    await tab.run(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await tab.run(visibleBlock), before);
    await tab.run(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('.focus .prose [data-block="8"]'));
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    });
    await tab.press('h');
    await tab.press('d');
    await tab.until(() => document.querySelector('.focus-drawer .passage'));
    await tab.click('.focus-drawer [data-action="note-highlight"]');
    await tab.until(() => document.activeElement.matches('.passage-note textarea'));
    await tab.run(() => document.activeElement.select());
    await tab.type('Check the tide tables.');
    await tab.press('Enter', { meta: true });
    await tab.until(() => document.querySelector('.focus-drawer .passage-own')?.textContent === 'Check the tide tables.');
    assert.equal(await tab.run(() => document.querySelector('.passage-note')), null);
    if (narrow) {
      await tab.run(() => { document.querySelector('.focus-scroll').scrollTop = 0; });
      await tab.click('.focus-drawer [data-action="open-highlight"]');
      await tab.until(() => !document.querySelector('.focus-drawer'));
      assert.equal(await tab.run(() => document.activeElement.className), 'focus-scroll');
      await tab.until(() => {
        const column = document.querySelector('.focus-scroll');
        const frame = column.getBoundingClientRect();
        const passage = column.querySelector('[data-block="8"]').getBoundingClientRect();
        return passage.top >= frame.top && passage.top < frame.bottom;
      });
    }
    await tab.close();
  }
});

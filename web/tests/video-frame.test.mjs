/**
 * Marc: most videos had a black box around a small picture. The frame is 16:9 and the picture fills it, the best picture
 * of the same host is used, and a poor picture gets a smaller frame. Invented videos on a pretend internet.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { NO_BROWSER } from './browser.mjs';
import { FEED, openPaperPages, paper, png } from './server-reading-helpers.mjs';

const channelUrl = 'https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv';
const host = 'https://i.ytimg.com/vi';
const entry = (id, title, hours) => `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><title>${title}</title>
  <link href="https://www.youtube.com/watch?v=${id}"/><published>${new Date(Date.now() - hours * 3_600_000).toISOString()}</published>
  <media:group><media:thumbnail url="${host}/${id}/hqdefault.jpg" width="480" height="360"/></media:group></entry>`;
const atom = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <title>Alder Valley Paths</title>${entry('sharp012345', 'Restoring a footpath', 1)}${entry('older012345', 'Gravel or stone', 2)}</feed>`;
const answer = (...size) => () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: png(...size) });
// The 4:3 picture: an eighth of black, the picture itself, an eighth of black.
const withBars = answer(480, 360, [480, 360], [[0, 0, 0], ...Array(6).fill([190, 60, 40]), [0, 0, 0]]);

test('a video frame is 16:9, filled by its picture, and smaller when the picture is poor', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const { page: open, idOf, asked } = await openPaperPages(t, {
    feeds: [{ url: channelUrl, title: 'Alder Valley Paths' }, FEED],
    pages: {
      [channelUrl]: atom,
      [FEED.url]: paper([{ id: 'tiny', title: 'A tiny still', more: '<enclosure url="https://paper.example/tiny.mp4" type="video/mp4" length="9"/><media:thumbnail url="https://pics.example/tiny.png"/>' }]),
      [`${host}/sharp012345/maxresdefault.jpg`]: answer(1280, 720),
      [`${host}/sharp012345/mqdefault.jpg`]: answer(320, 180),
      [`${host}/sharp012345/hqdefault.jpg`]: withBars,
      [`${host}/older012345/hqdefault.jpg`]: withBars,
      'https://pics.example/tiny.png': answer(240, 180),
    },
  });
  const cases = [
    { id: await idOf('Restoring a footpath'), natural: 1280, atMost: Infinity },
    { id: await idOf('Gravel or stone'), natural: 480, atMost: 640 },
    { id: await idOf('A tiny still'), natural: 240, atMost: 480 },
  ];
  assert.ok(cases.every(({ id }) => id), 'the videos are here');
  const frame = (page) => page.run(() => {
    const slot = document.querySelector('.detail-col .video-slot');
    const image = slot.querySelector('.video-poster img');
    const [box, picture, room] = [slot, image, slot.parentElement].map((one) => one.getBoundingClientRect());
    return {
      width: box.width, ratio: box.width / box.height, natural: image.naturalWidth, fit: getComputedStyle(image).objectFit, room: room.width,
      filled: Math.abs(picture.width - box.width) < 1 && Math.abs(picture.height - box.height) < 1,
      middle: Math.abs(box.left + box.right - room.left - room.right) < 2, black: getComputedStyle(slot).backgroundColor === 'rgb(0, 0, 0)',
    };
  });
  for (const size of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    for (const { id, natural, atMost } of cases) {
      const page = await open(`/feed?item=${id}`, size);
      await page.until(() => document.querySelector('.detail-col .video-poster.is-shown img'));
      const seen = await frame(page);
      const about = JSON.stringify({ size, natural, seen });
      assert.equal(seen.natural, natural, about);
      assert.ok(Math.abs(seen.ratio - 16 / 9) < 0.02, about);
      assert.ok(seen.fit === 'cover' && seen.filled && seen.middle && !seen.black, about);
      assert.ok(seen.width <= atMost + 1 && seen.width >= Math.min(atMost, seen.room, size.height * 0.56 * 16 / 9) - 1, about);
      // The page is drawn again: the frame keeps its size.
      await page.run((id) => document.querySelector(`.detail-col [data-action="save"][data-id="${id}"], [data-action="save"][data-id="${id}"]`)?.click(), id);
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.ok(Math.abs((await frame(page)).width - seen.width) < 1, `drawn again ${about}`);
      assert.deepEqual(page.problems, []);
    }
  }
  assert.equal(asked(`${host}/sharp012345/hqdefault.jpg`), 0, 'the better picture of the same host is enough');
  for (const path of ['/feed', '/brief']) {
    const page = await open(path, { width: 1440, height: 1000 });
    await page.until(() => document.querySelector('[data-picture].is-shown:not([data-part]) img'));
    const stills = await page.run(() => [...document.querySelectorAll('[data-picture].is-shown:not([data-part], [data-size="icon"]) img')].map((image) => {
      const { width, height } = image.getBoundingClientRect();
      return { width, height, fit: getComputedStyle(image).objectFit, natural: image.naturalWidth, large: image.parentElement.dataset.size === 'large', at: image.parentElement.className,
        // A video card of the Feed has its own shape: a wide picture, 21:9 and never over 188px (e99770ff).
        onCard: Boolean(image.closest('.ucard.fk.k-video > .ucp')), card: image.closest('.ucard')?.getBoundingClientRect().width };
    }).filter(({ width }) => width));
    assert.ok(stills.length, path);
    assert.equal(stills.some(({ onCard }) => onCard), path === '/feed', path);
    for (const still of stills) {
      const shaped = still.onCard ? Math.abs(still.height - Math.min(still.width * 9 / 21, 188)) < 1 : Math.abs(still.width / still.height - 16 / 9) < 0.05;
      assert.ok(still.fit === 'cover' && shaped, `${path} ${JSON.stringify(still)}`);
      // The card's picture is at the card's full width, however good it is. Elsewhere a poor picture stays small.
      if (still.onCard) assert.ok(Math.abs(still.width - still.card) <= 2, `${path} ${JSON.stringify(still)}`);
      else if (still.large && still.natural < 640) assert.ok(still.width <= Math.min(still.natural * 2, 640) + 1, `${path} ${JSON.stringify(still)}`);
    }
  }
});

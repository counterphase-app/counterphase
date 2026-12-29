/** Test 7, B4: a YouTube video keeps playing in the mini player when another item opens. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { NO_BROWSER } from './browser.mjs';
import { openPaperPages, PICTURE } from './server-reading-helpers.mjs';

const feedUrl = 'https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv';
const channel = 'Alder Valley Paths';
const entry = (id, title, hours) => `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><title>${title}</title>
  <link href="https://www.youtube.com/watch?v=${id}"/><published>${new Date(Date.now() - hours * 3_600_000).toISOString()}</published>
  <media:group><media:description>A walk on the path, filmed in winter.</media:description><media:thumbnail url="${PICTURE}"/></media:group></entry>`;
const atom = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <title>${channel}</title><author><name>${channel}</name></author>
  ${entry('abcdef01234', 'Restoring a footpath', 1)}${entry('bcdefa01234', 'Gravel or stone', 2)}</feed>`;

/**
 * Stands in for YouTube's embedded player, so that nothing goes to YouTube. It answers the messages Counterphase sends
 * with `enablejsapi`: ready, then playing; a pause or play command changes the state it reports.
 */
const STUB = `<!doctype html><title>stub</title><body style="margin:0;background:#123"><script>
let state = 1, time = 0, n = 0;
const tell = (info) => parent.postMessage(JSON.stringify({ event: 'infoDelivery', info }), '*');
addEventListener('message', ({ data }) => {
  const m = JSON.parse(data);
  if (m.event === 'listening') { parent.postMessage(JSON.stringify({ event: 'onReady' }), '*'); tell({ playerState: state, duration: 300, currentTime: time }); }
  if (m.event === 'command' && m.func === 'pauseVideo') { state = 2; tell({ playerState: 2 }); }
  if (m.event === 'command' && m.func === 'playVideo') { state = 1; tell({ playerState: 1 }); }
  if (m.event === 'command' && m.func === 'pauseVideo') window.paused = (window.paused || 0) + 1;
});
setInterval(() => { if (state === 1) { time += 0.25; tell({ playerState: 1, currentTime: time }); } }, 250);
</script></body>`;

export async function stubYouTube(page) {
  await page.call('Fetch.enable', { patterns: [{ urlPattern: 'https://www.youtube-nocookie.com/*' }] });
  page.on('Fetch.requestPaused', ({ requestId }) => page.call('Fetch.fulfillRequest', {
    requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html' }], body: Buffer.from(STUB).toString('base64'),
  }).catch(() => {}));
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('a playing YouTube video moves to the mini player when another item opens, and keeps playing', { skip: NO_BROWSER }, async (t) => {
  const { page } = await openPaperPages(t, { feeds: [{ url: feedUrl, title: channel }], pages: { [feedUrl]: atom } });
  const tab = await page('/feed', { width: 1440, height: 900 });
  await stubYouTube(tab);
  const open = (title) => tab.run((title) => [...document.querySelectorAll('[data-action="select-item"]')].find((b) => b.textContent.includes(title))?.click(), title);
  const look = () => tab.run(() => {
    const stage = document.querySelector('.video-stage');
    const box = stage.getBoundingClientRect();
    const live = [...document.querySelectorAll('.now-video')].find((one) => one.getClientRects().length && one.getBoundingClientRect().width);
    return {
      video: document.querySelector('.app-root').dataset.video,
      shown: !stage.hidden && stage.style.visibility !== 'hidden' && box.width >= 200 && box.height >= 200 && box.bottom <= innerHeight && box.right <= innerWidth,
      sameFrame: stage.querySelector('iframe')?.dataset.mark === 'first',
      playing: live?.querySelector('[data-action="pod-play"]')?.getAttribute('aria-label') === 'Pause',
      inPanel: Boolean(live?.closest('[data-part="panel"]')),
      box: [Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)],
    };
  });


  await open('Restoring a footpath');
  await tab.until(() => document.querySelector('.video-slot .video-start'));
  await tab.click('.video-slot .video-start');
  await tab.until(() => document.querySelector('.video-stage iframe') && document.querySelector('.video-reader-tools [aria-label="Pause"]'));
  await tab.run(() => { document.querySelector('.video-stage iframe').dataset.mark = 'first'; });
  const tools = await tab.run(() => {
    const bar = document.querySelector('.video-reader-tools');
    const mini = bar.querySelector('[data-video-control="mini"]');
    return { mini: mini && mini.getBoundingClientRect().width > 0 ? mini.textContent.trim() : '', bars: bar.querySelectorAll('.now-timeline, .pod-scrubber, progress').length };
  });
  assert.deepEqual(tools, { mini: 'Mini player', bars: 0 }, 'a visible Mini player button, and no second progress bar under YouTube\'s own');

  // Playing opens Glance; Marc had the panel closed.
  await tab.until(() => document.querySelector('.app-root').dataset.panel);
  if (await tab.run(() => document.querySelector('.app-root').dataset.panel === 'open')) await tab.click('[data-action="toggle-panel"]');
  await tab.until(() => document.querySelector('.app-root').dataset.panel === 'closed');
  await wait(300);
  assert.equal((await look()).video, 'item');
  await open('Gravel or stone');
  await tab.until(() => document.querySelector('.app-root').dataset.video === 'small');
  await wait(600);
  let now = await look();
  assert.deepEqual({ ...now, box: undefined }, { video: 'small', shown: true, sameFrame: true, playing: true, inPanel: false, box: undefined }, `in the corner: ${now.box}`);
  assert.ok(now.box[0] > 900 && now.box[1] > 450, `in the bottom right corner: ${now.box}`);

  // With the panel open, it plays on in the panel and fills the card width without wasted side margins (Test 7, D2).
  await tab.click('[data-action="toggle-panel"]');
  await tab.until(() => document.querySelector('.app-root').dataset.panel === 'open');
  await wait(600);
  now = await look();
  assert.deepEqual({ ...now, box: undefined }, { video: 'small', shown: true, sameFrame: true, playing: true, inPanel: true, box: undefined });
  const sideFill = await tab.run(() => {
    const body = document.querySelector('[data-part="panel"] [data-widget="playing"] .wb');
    const stage = document.querySelector('.video-stage');
    return { bodyWidth: Math.round(body.getBoundingClientRect().width), stageWidth: Math.round(stage.getBoundingClientRect().width) };
  });
  assert.ok(sideFill.bodyWidth - sideFill.stageWidth <= 4, `side video fills card width: ${JSON.stringify(sideFill)}`);

  // From its own item, the button sends it to the mini player, and its place there brings it back.
  await open('Restoring a footpath');
  await tab.until(() => document.querySelector('.app-root').dataset.video === 'item');
  await tab.click('.video-reader-tools [data-video-control="mini"]');
  await tab.until(() => document.querySelector('.app-root').dataset.video === 'small');
  await wait(400);
  now = await look();
  assert.equal(now.shown && now.sameFrame && now.playing, true, JSON.stringify(now));
  assert.match(await tab.run(() => document.querySelector('.video-slot .video-in-mini')?.textContent || ''), /Playing in the mini player/);
  await tab.click('.video-slot .video-in-mini');
  await tab.until(() => document.querySelector('.app-root').dataset.video === 'item');
  now = await look();
  assert.equal(now.shown && now.sameFrame && now.playing, true, JSON.stringify(now));
  assert.deepEqual(tab.problems.filter((p) => !/pics\.example|favicon/.test(p)), []);
});

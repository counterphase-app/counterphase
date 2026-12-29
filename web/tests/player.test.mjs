import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createConfigFile, CONFIG_FORMAT } from '../server/config.mjs';
import { startServer } from '../server/run-server.mjs';
import choices from '../server/modules/choices/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { createServerAdapter, openServerSession } from '../src/adapter/serverAdapter.js';
import { createDemoAdapter } from '../src/adapter/demoAdapter.js';
import { createAudioPlayer } from '../src/player/audioPlayer.js';
import { playableOf, youtubeId, youtubeWatchUrl } from '../src/player/playable.js';
import { createStore } from '../src/state/store.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { clickMediaTarget, openFeedMediaItem } from './media-click.mjs';
import { openDemo } from './page-helpers.mjs';
import { renderVideo } from '../src/player/views.js';
import { windowAddress } from '../src/player/youtubeWindow.js';
import { playerFrameUrl, youtubeEmbedUrl, YOUTUBE_ORIGIN } from '../src/player/youtube.js';
import { standInForYouTube, videoHasState } from './video-stand-in.mjs';

const inBrowser = { skip: NO_BROWSER, timeout: 120_000 };
const PODCASTS = ['pod-patient-pour', 'pod-compost-myths'];

test('only a real YouTube video is played with the player of YouTube', () => {
  const id = 'a1B2-c3_D4e';
  for (const address of [`https://www.youtube.com/watch?v=${id}&t=3`, `https://youtu.be/${id}?x=1`, `https://m.youtube.com/shorts/${id}`, `https://youtube.com/live/${id}`, `https://www.youtube-nocookie.com/embed/${id}`, `http://youtube.com/watch?v=${id}`]) assert.equal(youtubeId(address), id, address);
  for (const address of [`https://user@www.youtube.com/watch?v=${id}`, `https://youtu.be:8080/${id}`, `https://youtu.be/${id}/extra`, `https://youtube.com.evil.example/watch?v=${id}`, 'https://www.youtube.com/watch?v=abc', `https://www.youtube.com/watch?v=${id}%22x`, 'https://www.youtube.com/@name', 'nothing', undefined]) {
    assert.equal(youtubeId(address), null, String(address));
  }
  const server = { isServerMode: true };
  assert.deepEqual(playableOf({ kind: 'video', sourceUrl: `https://youtu.be/${id}` }, server), { by: 'youtube', src: id });
  assert.deepEqual(playableOf({ kind: 'video', media: { url: 'https://cdn.example/a.mp4' } }, server), { by: 'video', src: 'https://cdn.example/a.mp4' });
  assert.equal(playableOf({ kind: 'video', sourceUrl: 'https://films.example/1' }, server), null);
  assert.equal(playableOf({ kind: 'podcast' }, server), null);
  assert.equal(playableOf({ kind: 'reading' }, server), null);
});

test('privacy-enhanced embed addresses contain only the video id, app origin and playback settings', () => {
  const id = 'a1B2-c3_D4e';
  const origin = 'http://127.0.0.1:5182';
  const address = youtubeEmbedUrl(id, { position: 39.8, origin });
  assert.equal(address.origin, YOUTUBE_ORIGIN);
  assert.equal(address.pathname, `/embed/${id}`);
  assert.deepEqual(Object.fromEntries(address.searchParams), {
    enablejsapi: '1', autoplay: '1', playsinline: '1', rel: '0', start: '39', origin,
  });
  assert.equal(youtubeEmbedUrl('../watch?v=abc'), null);
  assert.equal(youtubeWatchUrl(id), `https://www.youtube.com/watch?v=${id}`);
  assert.equal(youtubeWatchUrl('nonsense'), null);
});

const memory = () => {
  const kept = new Map();
  return { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: (key) => kept.delete(key) };
};

test('the queue plays on, skips what is gone and is kept in the browser', async () => {
  const themeStorage = memory();
  const store = createStore(createDemoAdapter(), { themeStorage });
  await store.init();
  const [one, two] = PODCASTS;
  const podcast = () => store.getState().podcast;
  store.togglePodcastPlay(one);
  store.queuePodcast(two);
  store.queuePodcast(two);
  assert.deepEqual(podcast().queue, [two], 'once, however often it is added');
  store.queuePodcast('mail-harbour-dental');
  assert.deepEqual(podcast().queue, [two], 'only what can be played');

  const again = createStore(createDemoAdapter(), { themeStorage });
  await again.init();
  assert.deepEqual(again.getState().podcast.queue, [two]);

  store.seekPodcast(one, 1e9);
  store.tickPodcast(1);
  assert.deepEqual([podcast().playingId, podcast().queue], [two, []], 'the end of one starts the next');
  store.unqueuePodcast();
  store.playNext();
  assert.equal(podcast().playingId, two, 'an empty queue changes nothing');
});

/** What an audio or video element and the YouTube player have in common. */
class PretendMedia extends EventTarget {
  paused = true; ended = false; seeking = false; readyState = 0; currentTime = 0; duration = NaN; playbackRate = 1; defaultPlaybackRate = 1; src = null;
  getAttribute() { return this.src; }
  removeAttribute() { this.src = null; }
  load() { this.paused = true; this.readyState = 0; }
  async play() { this.paused = false; }
  pause() { this.paused = true; this.send('pause'); }
  send(name) { this.dispatchEvent(new Event(name)); }
  ready(at) { this.readyState = 4; this.currentTime = at; this.send('playing'); this.send('timeupdate'); }
}

test('a video takes over from an episode, and each keeps its position', () => {
  const items = [
    { id: 'a', kind: 'podcast', title: 'A', positionSec: 4, media: { url: 'https://cdn.example/a.mp3' } },
    { id: 'v', kind: 'video', title: 'V', sourceUrl: 'https://youtu.be/a1B2-c3_D4e' },
  ];
  const state = { isServerMode: true, items, podcast: { playingId: null, currentId: null, speed: 1.5, seekSeq: 0, loading: false } };
  const listeners = [];
  const put = (change) => { Object.assign(state.podcast, change); listeners.forEach((tell) => tell(state)); };
  const store = {
    getState: () => state, subscribe: (tell) => listeners.push(tell),
    togglePodcastPlay: (id) => put({ playingId: state.podcast.playingId === id ? null : id, currentId: id }),
    reportPodcast: (id, { stopped, positionSec, problem }) => {
      if (problem !== undefined) state.podcast.problem = problem;
      if (positionSec !== undefined) items.find((item) => item.id === id).positionSec = positionSec;
      if (stopped && state.podcast.playingId === id) put({ playingId: null });
    },
    playNext() {},
  };
  const saved = [];
  const [audio, video] = [new PretendMedia(), new PretendMedia()];
  createAudioPlayer({ store, audio, mediaFor: ({ by }) => (by === 'youtube' ? video : null), mediaSession: undefined, savePosition: (...args) => saved.push(args) });

  store.togglePodcastPlay('a');
  audio.ready(30);
  store.togglePodcastPlay('v');
  assert.deepEqual([audio.src, video.src, video.paused, video.playbackRate, saved], [null, 'a1B2-c3_D4e', false, 1.5, [['a', 30]]]);
  video.ready(12);
  audio.send('pause');
  assert.equal(state.podcast.playingId, 'v', 'what played before has no say any more');
  video.pause();
  assert.deepEqual([state.podcast.playingId, saved.at(-1)], [null, ['v', 12]]);
  video.paused = false;
  video.ready(13);
  assert.equal(state.podcast.playingId, 'v', 'the button of the video itself also counts');
  video.pause();
  video.error = { code: 2 };
  video.send('error');
  assert.equal(state.podcast.problem, null, 'a transport error leaves a paused video alone');
  assert.equal(video.src, 'a1B2-c3_D4e');
  video.readyState = 0;
  video.currentTime = 0;
  store.togglePodcastPlay('v');
  assert.equal(video.currentTime, 13, 'Play reloads the paused video at its saved position');
  video.error = { code: 2 };
  video.send('error');
  assert.equal(state.podcast.problem, 'This video is unavailable.', 'a playback error is still reported');
});

test('an episode plays on while the person looks at everything else', inBrowser, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page(`/feed/listen?item=${PODCASTS[0]}`);
  const barIsVisible = () => Boolean(document.querySelector('.now-playing')?.getClientRects().length);
  await page.click('.podcast-player [data-action="pod-play"]');
  assert.equal(await page.run(barIsVisible), false, 'the open episode has its own buttons');
  for (const [key, place] of [['1', 'brief'], ['2', 'mail'], [',', 'settings']]) {
    await page.press(key);
    await page.until((id) => document.querySelector('.app-root').dataset.place === id, place);
    assert.equal(await page.run(barIsVisible), true, place);
  }
  await page.press('P', { shift: true });
  await page.until(() => document.querySelector('.now-play').ariaLabel === 'Play');
  await page.click('.now-skip[data-delta="30"]');
  await page.click('.now-title');
  await page.until((id) => document.querySelector('.detail-col .podcast-player') && location.search.includes(id), PODCASTS[0]);
  await page.press('1');
  await page.click('.now-playing [data-action="pod-close"]');
  assert.equal(await page.run(barIsVisible), false);
});

/** A real server with one invented video. Nothing is fetched: the video element only pretends. */
async function openVideo(t, size) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-player-'));
  const feed = 'https://garden.example/feed';
  const entry = (title) => `<item><guid>${title}</guid><title>${title}</title><description>${'Words about it. '.repeat(300)}</description><pubDate>${new Date(Date.now() - 3600e3).toUTCString()}</pubDate><enclosure url="https://cdn.example/a.mp4" type="video/mp4"/></item>`;
  await createConfigFile(dataDir).write({ format: CONFIG_FORMAT, ai: { type: 'none' }, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds: [{ url: feed, title: 'Garden Films' }] });
  const body = Buffer.from(`<rss version="2.0"><channel><title>Garden Films</title>${entry('A flower opens')}${entry('Rain')}</channel></rss>`);
  const server = await startServer({ dataDir, port: 0, modules: [sources], fetchFn: async (url) => ({ status: 200, url: String(url), headers: {}, body }) });
  const browser = await openBrowser();
  t.after(async () => {
    await browser.close();
    await server.close();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  });
  const page = await browser.page(server.url, {
    ...size,
    before: `Object.defineProperties(HTMLMediaElement.prototype, {
      src: { set() { this.setAttribute('src', ''); }, get() { return this.getAttribute('src'); } }, readyState: { get() { return 4; } }, paused: { get() { return !this.isOn; } },
      play: { value: async function () { this.isOn = true; this.dispatchEvent(new Event('playing')); } },
      pause: { value() { this.isOn = false; this.dispatchEvent(new Event('pause')); } }, load: { value() { this.isOn = false; } } })`,
  });
  return page;
}

const where = () => {
  const box = document.querySelector('.video-stage').getBoundingClientRect();
  const bar = document.querySelector('.now-playing')?.getBoundingClientRect();
  return { at: document.querySelector('.app-root').dataset.video, width: box.width, height: box.height, isAboveBar: Boolean(bar?.height) && box.bottom <= bar.bottom && box.top >= 0 };
};
const isAt = (place) => document.querySelector('.app-root').dataset.video === place;

test('a direct video keeps playing when leaving its item and keeps the same player', inBrowser, async (t) => {
  const page = await openVideo(t, { width: 1440, height: 900 });
  await openFeedMediaItem(page);
  await clickMediaTarget(page, '.video-start');
  await page.until(isAt, 'item');
  await page.run(() => { document.querySelector('.video-stage video').dataset.mark = 'the same'; });
  // Scrolled out of view it is still the open item's video: no mini player, and it goes on.
  await page.run(() => { document.querySelector('.detail-col').scrollTop = 700; });
  await page.until(() => /inset/.test(document.querySelector('.video-stage').style.clipPath));
  assert.deepEqual(await page.run(() => [document.querySelector('.app-root').dataset.video, document.querySelector('.video-stage video').paused]), ['item', false]);
  await page.run(() => { document.querySelector('.detail-col').scrollTop = 0; });
  await page.until(isAt, 'item');
  for (const key of ['1', '4', ',']) {
    await page.press(key);
    await page.until(isAt, 'small');
    const small = await page.run(where);
    assert.ok(small.width >= 200 && small.height >= 120 && small.isAboveBar, JSON.stringify(small));
  }
  assert.deepEqual(await page.run(() => [document.querySelector('.video-stage video').dataset.mark, document.querySelector('.video-stage video').paused]), ['the same', false]);
  await page.click('.now-title');
  await page.until(isAt, 'item');
  // A modal on top of the reader takes precedence over its video.
  await page.run(() => {
    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    dialog.showModal();
    window.dispatchEvent(new Event('resize'));
  });
  await page.until(() => getComputedStyle(document.querySelector('.video-stage')).visibility === 'hidden');
  await page.run(() => {
    document.querySelector('dialog:modal').remove();
    window.dispatchEvent(new Event('resize'));
  });
  await page.until(isAt, 'item');
  assert.equal(await page.run(() => document.querySelector('.video-stage video').dataset.mark), 'the same');
});

test('the panel rail restores the small picture in Glance without replacing the video', inBrowser, async (t) => {
  const page = await openVideo(t, { width: 1440, height: 900 });
  await openFeedMediaItem(page);
  await clickMediaTarget(page, '.video-start');
  await page.until(isAt, 'item');
  await page.run(() => { window.originalVideo = document.querySelector('.video-stage video'); });
  await page.press('1');
  await page.until(isAt, 'small');
  await clickMediaTarget(page, '.route-design-glance [data-action="toggle-panel"]');
  await page.until(() => document.querySelector('.rail-play'));
  await clickMediaTarget(page, '.rail-play [data-action="reopen-video"]');
  await page.until(() => getComputedStyle(document.querySelector('.video-stage')).visibility === 'visible');
  assert.ok(await page.run(() => window.originalVideo === document.querySelector('.video-stage video') && !window.originalVideo.paused));
});

test('on a phone the small picture has its own room and covers nothing', inBrowser, async (t) => {
  const page = await openVideo(t, { width: 390, height: 844 });
  await openFeedMediaItem(page);
  await clickMediaTarget(page, '.video-start');
  await page.until(isAt, 'item');
  await clickMediaTarget(page, '.detail-col [data-action="close-detail"]');
  await page.until(isAt, 'small');
  const [list, video, tabs] = await page.run(() => ['.route-design > .lp, .feed-col', '.video-stage', '.route-design-tabs .tab, .tabs'].map((name) => { const { top, bottom } = document.querySelector(name).getBoundingClientRect(); return [top, bottom]; }));
  assert.ok(list[1] <= video[0] + 1 && video[1] <= tabs[0], JSON.stringify([list, video, tabs]));
  // Back led to the list, not to the item again.
  assert.equal(await page.run(() => location.search), '');
  await page.click('.now-playing [data-video-control="close"]');
  await page.until(() => document.querySelector('.video-stage').hidden);
});

const POD_FEED = 'https://audio.example/feed';
const CHANNEL = `https://www.youtube.com/feeds/videos.xml?channel_id=UC${'x'.repeat(22)}`;
const channel = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="y"><title>Open Films</title><entry><id>1</id><yt:videoId>a1B2-c3_D4e</yt:videoId><title>A film</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=a1B2-c3_D4e"/><published>${new Date(Date.now() - 3600e3).toISOString()}</published></entry></feed>`;

/** A whole server with one invented YouTube channel. */
async function openChannel(t, dataDir, { podcast = false } = {}) {
  if (!dataDir) {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-channel-'));
    t.after(() => fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }));
    await createConfigFile(dataDir).write({ format: CONFIG_FORMAT, ai: { type: 'none' }, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds: [{ url: CHANNEL, title: 'Open Films' }, ...(podcast ? [{ url: POD_FEED, title: 'Garden Radio' }] : [])] });
  }
  const fetched = [];
  const pod = `<rss version="2.0"><channel><title>Garden Radio</title><item><guid>radio</guid><title>First broadcast</title>
    <description>A conversation from the garden shed.</description><pubDate>${new Date(Date.now() - 7200e3).toUTCString()}</pubDate>
    <enclosure url="https://audio.example/show.mp3" type="audio/mpeg"/></item></channel></rss>`;
  const server = await startServer({ dataDir, port: 0, modules: [sources, choices], fetchFn: async (url) => { fetched.push(String(url)); return { status: 200, url: String(url), headers: {}, body: Buffer.from(String(url) === POD_FEED ? pod : channel) }; } });
  t.after(() => server.close());
  return { dataDir, server, fetched };
}

async function openClient({ server }) {
  const { origin, hash } = new URL(server.url);
  const fetchFn = (pathname, options = {}) => fetch(`${origin}${pathname}`, { ...options, headers: { ...options.headers, ...(options.method === 'POST' && { Origin: origin }) } });
  const adapter = createServerAdapter({ token: await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn }), fetchFn });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  for (let i = 0; i < 200 && !store.getState().items.length; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    await store.syncServer();
  }
  return { store, ask: adapter.callFeature };
}

test('the page knows the modules that were chosen on the server', async (t) => {
  const { store } = await openClient(await openChannel(t));
  const { chosen, places } = store.getState();
  assert.equal(chosen.modules.find(({ id }) => id === 'youtube').on, true);
  assert.ok(places.some(({ id }) => id === 'feed'));
  await store.setModules(chosen.modules.map((module) => (module.id === 'youtube' ? { ...module, ownTab: true } : module)));
  await store.syncServer();
  assert.equal(store.getState().chosen.modules.find(({ id }) => id === 'youtube').ownTab, true);
  // The web shell always keeps video in Feed, even with a saved desktop tab preference.
  assert.deepEqual(store.getState().places.map(({ id }) => id), ['brief', 'feed', 'mail', 'calendar', 'saved']);
  assert.ok(store.getState().places.find(({ id }) => id === 'feed').sections.includes('video'));
});

test('the server keeps the position of a video, unless its module is off', async (t) => {
  const first = await openChannel(t);
  const { store, ask } = await openClient(first);
  const { id } = store.getState().items[0];
  await ask('/api/sources/position', { id, positionSec: 61.5, watched: true });
  await store.setModules(store.getState().chosen.modules.map((module) => (module.id === 'youtube' ? { ...module, on: false } : module)));
  await assert.rejects(ask('/api/sources/position', { id, positionSec: 90 }), undefined, 'what is off is out of reach');
  await store.setModules(store.getState().chosen.modules.map((module) => (module.id === 'youtube' ? { ...module, on: true } : module)));
  await first.server.close();
  const again = await openClient(await openChannel(t, first.dataDir));
  assert.equal(again.store.getState().items[0].positionSec, 61);
  assert.equal(again.store.getState().items[0].watched, true);
});

const noNetwork = ['--disable-site-isolation-trials', '--disable-background-networking',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'];
const shotsDir = process.env.VIDEO_SHOTS;

test('the page only embeds YouTube after Play, and the same frame follows the reader to Glance and back', inBrowser, async (t) => {
  const { server, fetched } = await openChannel(t);
  const { headers } = await fetch(new URL('/', server.url));
  assert.match(headers.get('content-security-policy'), /; frame-src https: http:\/\/localhost:\d+;/);
  const browser = await openBrowser({ flags: noNetwork });
  t.after(() => browser.close());
  const page = await browser.page('about:blank');
  const requests = await standInForYouTube(page);
  await page.goTo(server.url);
  await openFeedMediaItem(page);
  assert.equal(requests.length, 0);
  assert.equal(await page.run(() => document.querySelector('.video-stage iframe') !== null), false);
  await page.run(() => addEventListener('click', (event) => {
    const link = event.target.closest('a'); if (link) { event.preventDefault(); window.opened = link.href; }
  }, true));
  await page.press('w');
  assert.equal(await page.run(() => window.opened), 'https://www.youtube.com/watch?v=a1B2-c3_D4e');
  await clickMediaTarget(page, '.video-start');
  await page.until(videoHasState, 1);
  await page.until(isAt, 'item');
  assert.match(requests[0], /^http:\/\/localhost:\d+\/youtube-frame\/a1B2-c3_D4e\?/);
  assert.deepEqual([...new Set(fetched)], [CHANNEL]);
  await page.run(() => { window.originalFrame = document.querySelector('.video-stage iframe'); });
  if (shotsDir) await page.picture(path.join(shotsDir, 'video-desktop-reader.png'));
  await clickMediaTarget(page, 'nav [data-action="nav"][data-section="today"]');
  await page.until(isAt, 'small');
  await page.until(videoHasState, 1);
  const small = await page.run(() => {
    const frame = document.querySelector('.video-stage iframe');
    const slot = document.querySelector('.now-card .video-small');
    return { same: frame === window.originalFrame, picture: frame.getBoundingClientRect().toJSON(), slot: slot.getBoundingClientRect().toJSON() };
  });
  assert.ok(small.same && small.picture.height >= 200 && small.picture.width >= 200
    && Math.abs(small.picture.left - small.slot.left) <= 1, JSON.stringify(small));
  if (shotsDir) await page.picture(path.join(shotsDir, 'video-desktop-mini.png'));
  await clickMediaTarget(page, '.now-card .now-play');
  await page.until(videoHasState, 2);
  await clickMediaTarget(page, '.now-card .now-play');
  await page.until(videoHasState, 1);
  await clickMediaTarget(page, '.now-card [data-video-control="return"]');
  await page.until(isAt, 'item');
  assert.equal(requests.length, 1);
  assert.ok(await page.run(() => window.originalFrame === document.querySelector('.video-stage iframe')));
  await clickMediaTarget(page, '#panel-tab-summary');
  await page.run(() => {
    const reader = document.querySelector('.detail-col');
    reader.querySelector('.detail-body').style.minHeight = '1200px';
    reader.scrollTop = 650;
  });
  await page.until(() => /inset/.test(window.originalFrame.closest('.video-stage').style.clipPath));
  assert.equal(await page.run(isAt, 'item'), true);
  assert.equal(requests.length, 1);
});

test('on a phone YouTube continues in the dock, closes with Escape and restores its saved position', inBrowser, async (t) => {
  const opened = await openChannel(t);
  const { store, ask } = await openClient(opened);
  const id = store.getState().items[0].id;
  await ask('/api/sources/position', { id, positionSec: 43 });
  await opened.server.close();
  const again = await openChannel(t, opened.dataDir);
  const browser = await openBrowser({ flags: noNetwork });
  t.after(() => browser.close());
  const page = await browser.page('about:blank', { width: 390, height: 844 });
  const requests = await standInForYouTube(page);
  await page.goTo(again.server.url);
  await openFeedMediaItem(page);
  await clickMediaTarget(page, '.video-start');
  await page.until(videoHasState, 1);
  await page.until(isAt, 'item');
  assert.equal(new URL(requests[0]).searchParams.get('start'), '43');
  if (shotsDir) await page.picture(path.join(shotsDir, 'video-phone-reader.png'));
  await clickMediaTarget(page, '.detail-col [data-action="close-detail"]');
  await page.until(isAt, 'small');
  await page.until(() => getComputedStyle(document.querySelector('.video-stage')).visibility === 'visible');
  assert.equal(requests.length, 1);
  if (shotsDir) await page.picture(path.join(shotsDir, 'video-phone-mini.png'));
  await clickMediaTarget(page, '[data-part="player"] .now-play');
  await page.until(videoHasState, 2);
  await page.press('Escape');
  await page.until(() => !document.querySelector('.video-stage iframe'));
  assert.equal(await page.run(() => document.querySelector('.now-video') === null), true);
  assert.ok(await page.run(() => document.activeElement.matches('.route-design-tabs nav .on')));
});


test('YouTube and podcast playback take turns and a nearly finished video remains watched', inBrowser, async (t) => {
  const opened = await openChannel(t, undefined, { podcast: true });
  const { store, ask } = await openClient(opened);
  const videoId = store.getState().items.find(item => item.kind === 'video').id;
  await ask('/api/sources/position', { id: videoId, positionSec: 115 });
  await opened.server.close();
  const { server } = await openChannel(t, opened.dataDir);
  const browser = await openBrowser({ flags: noNetwork });
  t.after(() => browser.close());
  const page = await browser.page('about:blank', { before: `
    Object.defineProperties(HTMLAudioElement.prototype, {
      src: { set() { this.setAttribute('src', ''); } },
      readyState: { get() { return 4; } },
      paused: { get() { return !this.isOn; } },
      play: { value: async function () {
        window.activePodcast = this;
        window.videoAtPodcastStart = !!document.querySelector('.video-stage iframe');
        this.isOn = true;
        this.dispatchEvent(new Event('playing'));
      } },
      pause: { value() { this.isOn = false; this.dispatchEvent(new Event('pause')); } },
      load: { value() { this.isOn = false; } },
    });
  ` });
  const requests = await standInForYouTube(page);
  await page.goTo(server.url);
  await page.until(() => document.title === 'Brief · Counterphase');
  await page.goTo(new URL('/feed/listen', server.url).href);
  // Listen & watch is one list of episodes and videos (design of 21 December): open the episode.
  await clickMediaTarget(page, '[data-part="list"] :is(.lp, .feed-col) [data-feed-type="podcast"] [data-action="select-item"]');
  await clickMediaTarget(page, '.detail-col .episode-panel [data-action="pod-play"]');
  await page.until(() => window.activePodcast && !window.activePodcast.paused);
  await clickMediaTarget(page, '[data-part="list"] [data-feed-type="video"] [data-action="select-item"]');
  await clickMediaTarget(page, '.video-start');
  await page.until(videoHasState, 1);
  assert.equal(await page.run(() => window.activePodcast.paused), true);
  await page.until(() => document.querySelector('.detail-col')?.textContent.includes('Watched'));
  await clickMediaTarget(page, '[data-part="list"] [data-feed-type="podcast"] [data-action="select-item"]');
  await clickMediaTarget(page, '.detail-col .episode-panel [data-action="pod-play"]');
  await page.until(() => window.activePodcast && !window.activePodcast.paused);
  assert.equal(await page.run(() => window.videoAtPodcastStart), false);
  assert.equal(requests.length, 1);
  await page.reload();
  await page.goTo(new URL('/feed/watch', server.url).href);
  await clickMediaTarget(page, '[data-part="list"] [data-feed-type="video"] [data-action="select-item"]');
  await page.until(() => document.querySelector('.detail-col')?.textContent.includes('Watched'));
});

test('article, post and sandboxed mail links offer Play in the current tab first', inBrowser, async (t) => {
  const { server } = await openChannel(t);
  const browser = await openBrowser({ flags: noNetwork });
  t.after(() => browser.close());
  const page = await browser.page('about:blank');
  const requests = await standInForYouTube(page);
  await page.goTo(server.url);
  await openFeedMediaItem(page);
  const fixtureUrl = 'https://youtu.be/b2C3-d4_E5f';
  for (const source of ['article', 'post', 'mail']) {
    await page.run(async (source, href) => {
      const body = document.querySelector('.detail-col .detail-body');
      body.querySelector('[data-test-link]')?.remove();
      const fixture = document.createElement('div');
      fixture.dataset.testLink = source;
      body.prepend(fixture);
      if (source === 'article') {
        const { renderBlocks } = await import('/src/reader/article.js');
        fixture.innerHTML = renderBlocks({ blocks: [{ type: 'p', runs: [{ text: 'A linked film', link: href }] }] }, { id: 'article' });
      } else if (source === 'post') {
        const { renderPostText } = await import('/src/player/views.js');
        fixture.innerHTML = renderPostText({ body: href });
      } else {
        const { syncMailFrames } = await import('/src/places/mail/frame.js');
        const iframe = document.createElement('iframe');
        Object.assign(iframe, { className: 'mail-frame', srcdoc: `<a href="${href}">A film in a message</a>` });
        iframe.setAttribute('sandbox', 'allow-same-origin');
        fixture.append(iframe);
        syncMailFrames(document.querySelector('.app-root'), { theme: 'paper', mail: { details: {} } });
      }
    }, source, fixtureUrl);
    if (source === 'mail') {
      await page.until(() => document.querySelector('[data-test-link] iframe')?.contentDocument?.querySelector('a'));
      await page.run(() => document.querySelector('[data-test-link] iframe').contentDocument.querySelector('a').focus());
      await page.press('Enter');
    } else await clickMediaTarget(page, '[data-test-link] a');
    await page.until(() => document.querySelector('.now-card [aria-label="Play"]'));
    assert.equal(requests.length, 0);
    assert.equal(await page.run(() => document.querySelector('.video-stage iframe') !== null), false);
    await clickMediaTarget(page, '.now-card [data-video-control="close"]');
  }
});

test('an offline play request explains how to retry without creating an embed', inBrowser, async (t) => {
  const { server } = await openChannel(t);
  const browser = await openBrowser({ flags: noNetwork });
  t.after(() => browser.close());
  const page = await browser.page('about:blank');
  const requests = await standInForYouTube(page);
  await page.goTo(server.url);
  await openFeedMediaItem(page);
  await page.run(() => Object.defineProperty(navigator, 'onLine', { value: false }));
  await clickMediaTarget(page, '.video-start');
  await page.until(() => document.querySelector('.detail-col .video-status')?.textContent.includes('You’re offline'));
  assert.equal(requests.length, 0);
});

test('YouTube owner restrictions show an explicit way to open the original', inBrowser, async (t) => {
  const { server } = await openChannel(t);
  const browser = await openBrowser({ flags: noNetwork });
  t.after(() => browser.close());
  const page = await browser.page('about:blank');
  await standInForYouTube(page, { error: 150 });
  await page.goTo(server.url);
  await openFeedMediaItem(page);
  await clickMediaTarget(page, '.video-start');
  await page.until(() => document.querySelector('.detail-col .video-status')?.textContent.includes('only plays on YouTube'));
  assert.equal(await page.run(() => document.querySelector('.detail-col .video-status button').textContent.trim()), 'Play in a window');
  await page.run(() => { window.open = (...args) => { window.opened = args; }; });
  await clickMediaTarget(page, '.detail-col .video-status button');
  const [address, target, features] = await page.run(() => window.opened);
  assert.deepEqual([address, target], ['https://www.youtube.com/watch?v=a1B2-c3_D4e', '_blank']);
  // Never wider than the screen, which is small for a page without a window of its own.
  assert.match(features, /^popup,noopener,noreferrer,resizable=yes,width=\d{3},height=\d{3}$/);
  assert.equal(await page.run(() => document.querySelector('.video-stage iframe') === null), true);
});

test('a paused mini player survives a late provider error and reloads on Play', inBrowser, async (t) => {
  const { server } = await openChannel(t);
  const browser = await openBrowser({ flags: noNetwork });
  t.after(() => browser.close());
  const page = await browser.page('about:blank');
  const requests = await standInForYouTube(page, { pausedError: 5 });
  await page.goTo(server.url);
  await openFeedMediaItem(page);
  await clickMediaTarget(page, '.video-start');
  await page.until(videoHasState, 1);
  await clickMediaTarget(page, 'nav [data-action="nav"][data-section="today"]');
  await page.until(isAt, 'small');
  await clickMediaTarget(page, '.now-card .now-play');
  await page.until(() => window.videoEvents.some(({ event }) => event === 'onError'));
  assert.equal(requests.length, 1, 'the paused player makes no new request');
  assert.equal(await page.run(() => document.querySelector('.video-status')), null);
  await clickMediaTarget(page, '.now-card .now-play');
  await page.until(videoHasState, 1);
  assert.equal(requests.length, 2, 'Play asks for a fresh stream');
});

test('the YouTube embed starts at the saved position and applies a seek made while loading', inBrowser, async (t) => {
  const { server } = await openChannel(t);
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(() => browser.close());
  const page = await browser.page(server.url);
  const { start, time, seeks } = await page.run(async () => {
    const { YouTubeMedia } = await import('/src/player/youtube.js');
    const frameOrigin = `http://localhost:${location.port}`;
    let start;
    const commands = [];
    // Keep the iframe detached. Its messages come from a synthetic window.
    const media = new YouTubeMedia({ append(frame) {
      start = new URL(frame.src).searchParams.get('start');
      Object.defineProperty(frame, 'contentWindow', { value: window });
    } });
    const post = window.postMessage;
    window.postMessage = (message, origin) => {
      if (origin === frameOrigin) commands.push(JSON.parse(message));
    };
    try {
      media.src = 'a1B2-c3_D4e';
      media.currentTime = 40;
      await media.play();
      media.currentTime = 25;
      dispatchEvent(new MessageEvent('message', {
        origin: frameOrigin, source: window,
        data: JSON.stringify({ info: { playerState: 1, currentTime: 40, duration: 120 } }),
      }));
      return { start, time: media.currentTime, seeks: commands.filter((command) => command.func === 'seekTo').map((command) => command.args) };
    } finally {
      media.load();
      window.postMessage = post;
    }
  });
  assert.deepEqual({ start, time, seeks }, { start: '40', time: 25, seeks: [[25, true]] });
});

test('BBC Media Selector podcast enclosures request a secure redirect chain', () => {
  const path = '/mediaselector/6/redir/version/2.0/mediaset/audio-nondrm-download-rss-low/proto/http/vpid/p0ptyrtw.mp3';
  const device = { isServerMode: true };
  const from = (host) => playableOf({ kind: 'podcast', media: { url: `https://${host}${path}` } }, device)?.src;
  assert.equal(from('open.live.bbc.co.uk'), `https://open.live.bbc.co.uk${path.replace('/proto/http/', '/proto/https/')}`);
  assert.equal(from('mirror.example.org'), `https://mirror.example.org${path}`);
});

test('at 127.0.0.1 the player stands in a frame of this server under localhost, which holds nothing but YouTube', async (t) => {
  const embed = youtubeEmbedUrl('a1B2-c3_D4e', { origin: 'http://127.0.0.1:4100' });
  assert.equal(playerFrameUrl(embed, { protocol: 'http:', hostname: '127.0.0.1', port: '4100' }).href,
    `http://localhost:4100/youtube-frame/a1B2-c3_D4e${embed.search}`);
  assert.equal(playerFrameUrl(embed, { protocol: 'https:', hostname: 'reader.example', port: '' }), embed);

  const { server } = await openChannel(t);
  const { port } = new URL(server.url);
  const get = (path) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path, headers: { host: `localhost:${port}` } }, (res) => {
    let body = '';
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject));
  const frame = await get('/youtube-frame/a1B2-c3_D4e?enablejsapi=1');
  assert.equal(frame.status, 200);
  assert.match(frame.headers['content-security-policy'], new RegExp(`^default-src 'none'; script-src 'sha256-[^']+'; frame-src https://www\\.youtube-nocookie\\.com; .*frame-ancestors http://127\\.0\\.0\\.1:${port}$`));
  assert.equal(frame.headers['set-cookie'], undefined);
  assert.equal((await get('/youtube-frame/short')).status, 307);
  assert.equal((await get('/')).status, 307);
});

test('“Play in a window” opens youtube.com where the person got to, and is the way to play when they choose it', async (t) => {
  const opened = await openChannel(t);
  const { store } = await openClient(opened);
  const id = store.getState().items[0].id;
  const opens = [];
  const before = globalThis.open;
  globalThis.open = (...args) => { opens.push(args); };
  t.after(() => { globalThis.open = before; });
  assert.equal(store.getState().podcast.youtubeInWindow, false);
  assert.match(renderVideo(store.getState(), store.getState().items[0]), /data-action="pod-window"[^>]*>.*?Play in a window/s);
  store.playInWindow(id);
  assert.equal(opens[0][0], 'https://www.youtube.com/watch?v=a1B2-c3_D4e');
  assert.equal(opens[0][2], 'popup,noopener,noreferrer,resizable=yes,width=960,height=600');
  store.setYouTubeInWindow(true);
  store.togglePodcastPlay(id);
  assert.equal(opens.length, 2);
  assert.equal(store.getState().podcast.playingId, null);
  store.togglePodcastPlay(id, { isAuto: true });
  assert.equal(opens.length, 2);
  assert.equal(windowAddress('a1B2-c3_D4e', { positionSec: 43, durationSec: 300 }), 'https://www.youtube.com/watch?v=a1B2-c3_D4e&t=43s');
});
